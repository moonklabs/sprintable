"""story 5082 (PO 12-01) — an agent that reports how the TEAM's work stands gets the progress card, and is told when a report-shaped message got none. On a real database and the real HTTP routes.

Red when: a REPORT (two or more list lines that each point at ONE object, or three or more different objects) of stories other members hold has no `under_refs` · two objects named in passing inside one sentence get one · an object the sender cannot see is pointed at (or counts for the
two) · the stories GIVEN to the agent lose their card (the old rule stays whatever the shape) · a «#N» the PR ledger shares (dev 12-01: linked PRs 5064 · 5074 … and the stories carry the same numbers) is not lifted to the story and so makes no card · the answer of a report-shaped send that got no
card has no `progress_card` hint · a send that got the card / carries blocks / is a person's carries it."""
from __future__ import annotations

import pytest

from tests.test_4846_ac14_room_reads_realdb import _as
from tests.test_4846_org_chat_rooms_realdb import (  # noqa: F401 — fixtures used by name
    _REAL_DB_URL,
    _dispose_global_engine_after_test,
    _world,
)
from tests.test_5063_under_refs_realdb import _data, _hints, _send, _story, _tok

pytestmark = [
    pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요"),
    pytest.mark.anyio,
]


@pytest.fixture
def anyio_backend():
    return "asyncio"


def _ptr(*ids):
    return [{"kind": "story", "ref": str(i)} for i in ids]


async def test_two_list_lines_that_each_point_at_one_team_story_get_the_card():
    engine, Session, w = await _world()
    try:
        a = await _story(Session, w, w.p1, assignee=w.h_b, title="A")
        b = await _story(Session, w, w.p1, assignee=w.h_b, title="B")
        r = await _send(Session, w, "agent_participant", f"남은 일:\n1. 카드 빌더 {_tok('story', a)} 마무리\n2. 단추 {_tok('story', b)} 고침\n끝.")
        body = _data(r)
        assert body["under_refs"] == _ptr(a, b) and body["unfurl"] is None, body
        assert not [h for h in (_hints(r) or []) if h["code"] == "progress_card"]  # (it got the card: nothing to tell)
    finally:
        await engine.dispose()


async def test_three_different_team_stories_anywhere_in_the_words_get_the_card():
    engine, Session, w = await _world()
    try:
        ids = [await _story(Session, w, w.p1, assignee=w.h_b, title=t) for t in "ABC"]
        r = await _send(Session, w, "agent_participant", f"{_tok('story', ids[0])} 는 끝났고 {_tok('story', ids[1])} 는 리뷰 중이며 {_tok('story', ids[2])} 는 시작 전인.")
        assert _data(r)["under_refs"] == _ptr(*ids)
    finally:
        await engine.dispose()


async def test_two_team_stories_named_in_passing_in_one_sentence_get_no_card_and_no_hint():
    engine, Session, w = await _world()
    try:
        a = await _story(Session, w, w.p1, assignee=w.h_b)
        b = await _story(Session, w, w.p1, assignee=w.h_b)
        r = await _send(Session, w, "agent_participant", f"{_tok('story', a)} 랑 {_tok('story', b)} 좀 봐 주길 바라는.")
        body = _data(r)
        assert body["under_refs"] is None, body
        assert not (_hints(r) or []), _hints(r)  # (not the shape of a report: nothing to say)
    finally:
        await engine.dispose()


async def test_a_team_story_the_sender_cannot_see_is_left_out_of_the_card_and_of_the_count():
    engine, Session, w = await _world()
    try:
        a = await _story(Session, w, w.p1, assignee=w.h_b)
        b = await _story(Session, w, w.p1, assignee=w.h_b)
        hidden = await _story(Session, w, w.p2, assignee=w.h_b)  # the agent has no access to P2
        r = await _send(Session, w, "agent_participant", f"1. {_tok('story', a)}\n2. {_tok('story', hidden)}\n3. {_tok('story', b)}")
        assert _data(r)["under_refs"] == _ptr(a, b)
        only_one = await _send(Session, w, "agent_participant", f"1. {_tok('story', a)}\n2. {_tok('story', hidden)}")
        assert _data(only_one)["under_refs"] is None  # (one visible object is no card)
    finally:
        await engine.dispose()


async def test_the_stories_given_to_the_agent_keep_their_card_in_any_shape_and_a_report_may_mix_mine_and_the_teams():
    engine, Session, w = await _world()
    try:
        m1 = await _story(Session, w, w.p1, assignee=w.g_p)
        m2 = await _story(Session, w, w.p1, assignee=w.g_p)
        t1 = await _story(Session, w, w.p1, assignee=w.h_b)
        r = await _send(Session, w, "agent_participant", f"{_tok('story', m1)} 와 {_tok('story', m2)} 를 하는 중인.")  # (two given, named in passing: as before)
        assert _data(r)["under_refs"] == _ptr(m1, m2)
        mixed = await _send(Session, w, "agent_participant", f"1. {_tok('story', m1)}\n2. {_tok('story', t1)}")  # (one of mine and one of the team's, as a report)
        assert _data(mixed)["under_refs"] == _ptr(m1, t1)
    finally:
        await engine.dispose()


async def test_a_number_the_pr_ledger_shares_is_lifted_and_the_report_gets_its_card():
    """the dev shape: the stories 5074 · 5079 and the linked pull requests 5074 · 5079 carry the same numbers — no card ever came (the bare numbers were not lifted)."""
    from tests.test_2629_bare_story_ref_promotion import _seed_pr_link

    engine, Session, w = await _world()
    try:
        a = await _story(Session, w, w.p1, assignee=w.h_b, number=5074, title="이벤트 카드 모양 빌더")
        b = await _story(Session, w, w.p1, assignee=w.h_b, number=5079, title="폰에서 44")
        elsewhere = await _story(Session, w, w.p1, assignee=w.h_b, number=3, title="그 PR이 이어진 장")
        async with Session() as s:
            await _seed_pr_link(s, w.org, elsewhere, repo_full_name="moonklabs/sprintable", pr_number=5074)
            await _seed_pr_link(s, w.org, elsewhere, repo_full_name="moonklabs/sprintable", pr_number=5079)
        r = await _send(Session, w, "agent_participant", "남은 작업:\n1. 카드 빌더 #5074 마무리\n2. 폰 단추 #5079 고침\n끝.")
        body = _data(r)
        assert body["under_refs"] == _ptr(a, b), body
    finally:
        await engine.dispose()


async def test_a_report_shaped_send_that_got_no_card_is_told_and_the_other_sends_are_not():
    engine, Session, w = await _world()
    try:
        hidden1 = await _story(Session, w, w.p2, assignee=w.h_b)
        hidden2 = await _story(Session, w, w.p2, assignee=w.h_b)
        report = f"진행:\n- {_tok('story', hidden1)}\n- {_tok('story', hidden2)}"
        r = await _send(Session, w, "agent_participant", report)  # (two list lines · the agent may not see them: no card)
        assert _data(r)["under_refs"] is None
        assert [h for h in (_hints(r) or []) if h["code"] == "progress_card"], _hints(r)
        # the words that named bare numbers no story has: a report-shaped list is told the same way
        r2 = await _send(Session, w, "agent_participant", "진행:\n- 카드 #9901 마무리\n- 단추 #9902 고침")
        assert [h for h in (_hints(r2) or []) if h["code"] == "progress_card"], _hints(r2)
        # a person's send · a send that carries blocks: no hint
        person = await _send(Session, w, "participant", report)
        assert not (_hints(person) or [])
        with_blocks = await _send(Session, w, "agent_participant", report, {"blocks": [{"type": "text", "text": "x"}]})
        assert not [h for h in (_hints(with_blocks) or []) if h["code"] == "progress_card"]
    finally:
        await engine.dispose()


def test_the_report_shape_reads_the_real_messages_of_the_po_to_the_teacher():
    """the four texts the PO sent the teacher on 12-01 (kept in ~/.sprintable-shared/mirko/5082/samples/ — the PO's words only); here their SHAPE: the numbers stand in front of Korean particles («#5074를» · «#5081로»), the way people write them."""
    from app.services.chat_agent_help import progress_report_shape

    remaining = "남은 둘:\n1. 조직 카드 틀 빌더 #5064 — 블록 고르기 · 표 · 차트까지 dev에 올라가 있는.\n2. 이벤트 카드 모양 빌더 #5074 — #5064 닫히면 같은 담당이 바로 잡는.\n\n셈 밖으로 도는 것 하나: 차트 결함 #5077 — 마무리 검사 중인."
    four_hours = "지금 하는 것:\n- #5079 폰에서 단추를 44 크기로 키움\n- #5080 이벤트를 지울 수 있게(짓는 중).\n닫은 것: #5078 — 엉뚱한 안내가 붙던 것을 고침. 마지막 장 #5074를 병합했는."
    closing = "마지막 #5074를 dev에서 재고 닫았는.\n\n이번에 찾은 것: 서버가 단추를 거절할 때 «HTTP 400» 숫자만 뜨는 것. 이건 #5081로 열어 고치는 중인."
    why_not = "제품 결함인. 까닭 둘을 코드와 제 보고 글로 잼 — #5082로 열었고, 미르코가 마무리 중인 #5079 바로 다음에 잡는."
    assert progress_report_shape(remaining) is True  # (three different stories — one list line on its own)
    assert progress_report_shape(four_hours) is True  # (two list lines, one story each · and two more in the sentences)
    assert progress_report_shape(closing) is False  # (two stories named in sentences)
    assert progress_report_shape(why_not) is False  # (two stories named in a sentence)
    assert progress_report_shape("색은 #74747c 로 한다") is False and progress_report_shape("행 #12 와 #13") is False


def test_the_report_shape_is_not_fooled_by_code_a_table_of_row_numbers_or_pull_request_numbers():
    """codex 12-01: a fenced block / a table of «#1 #2 #3» row numbers / «- PR #5074» lines are no report of stories — the hint must not fire on them (the promoter's own reading of a pull request's number is reused)."""
    from app.services.chat_agent_help import progress_card_hint, progress_report_shape

    fenced = "예시:\n```\n- #1 첫째\n- #2 둘째\n- #3 셋째\n```"
    table = "| 번호 | 이름 |\n|---|---|\n| #1 | 가 |\n| #2 | 나 |\n| #3 | 다 |"
    prs = "병합한 것:\n- PR #5074\n- PR #5079"
    inline = "예: `#5074` 와 `#5079` 와 `#5080`"
    for text in (fenced, table, prs, inline):
        assert progress_report_shape(text) is False, text
        assert progress_card_hint(text) is None, text
    assert progress_report_shape("남은 일:\n- 카드 #5074\n- 단추 #5079") is True  # (the shape itself still reads)


def test_a_number_inside_a_links_label_with_brackets_of_its_own_is_the_links_not_a_third_object():
    """codex 12-01: `[[Feature #1] A](entity:story:…)` — the label holds brackets, the «#1» in it belongs to the link: two links and no bare number is no report."""
    from app.services.chat_agent_help import progress_card_hint, progress_report_shape

    a = "11111111-1111-4111-8111-111111111111"
    b = "22222222-2222-4222-8222-222222222222"
    text = f"[[Feature #1] A](entity:story:{a}) and [B](entity:story:{b})"
    assert progress_report_shape(text) is False and progress_card_hint(text) is None
    assert progress_report_shape(f"[[F #1] A](entity:story:{a}) and [B](entity:story:{b}) and #7777") is True  # (a third object: a real bare number after the links)
