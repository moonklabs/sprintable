"""story 5089 (PO 12-01) — a story is LINKED ONCE in a message.

Measured on 12-01 (after 5082 lifted the bare «#N» of an agent's words): the same number four times became four long title links (54 → 506 characters), an explicit link of the story plus its bare number kept both,
and `hash_numbers_lifted` listed the same story once per link. Now: of the bare numbers of one story only the FIRST (in the order of the words) becomes the link — the rest stay `#N` as written — and a bare number of a
story whose link is ALREADY in the words (typed by the sender, or lifted just before) is left alone. The rule reads the words, so a message written again (an edit) does not grow. The hint lists one line per story.
(The sample tokens below are what the server's own `promote_bare_story_refs` / `build_reference_token` made — never an escape typed by hand.)"""
from __future__ import annotations

import os

import pytest

_REAL_DB_URL = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")

pytestmark = [
    pytest.mark.skipif(not _REAL_DB_URL, reason="통합 테스트는 실 PG(PARITY/ALEMBIC_DATABASE_URL) 필요"),
    pytest.mark.anyio,
]

TITLE24 = "[에이전트 답] 맨 Codex 에이전트가 방으로 답하지 않고 자기 터미널에만 답함 (5회 중 3회)"  # (a title with brackets and parentheses: the escape of the token is exercised)


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture(autouse=True)
async def _dispose_global_engine_after_test():
    yield
    from app.core.database import engine as _global_engine
    await _global_engine.dispose()


async def _world(s):
    from tests.test_2629_bare_story_ref_promotion import _seed_org_project, _seed_story
    org, project = await _seed_org_project(s)
    s24 = await _seed_story(s, org.id, project.id, number=24, title=TITLE24)
    s25 = await _seed_story(s, org.id, project.id, number=25, title="두 번째 장")
    return org, project, s24, s25


async def _promote(s, org, project, content):
    from app.services.story_ref_promoter import promote_bare_story_refs
    return await promote_bare_story_refs(s, org_id=org.id, project_id=project.id, content=content)


def _token(story):
    from app.services.reference_token import build_reference_token
    return build_reference_token("story", story.id, f"#{story.story_number} {story.title}")


def _count(text: str, story) -> int:
    return text.count(f"](entity:story:{story.id})")


async def test_the_same_number_four_times_is_linked_once_the_rest_stay_as_written():
    from tests.test_2629_bare_story_ref_promotion import _session_factory
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            org, project, s24, _ = await _world(s)
            content = "#24 시작했어요. #24 는 진행 중이고, 막힘은 #24 에서 풀렸어요. 끝나면 #24 닫아요."
            out, ids = await _promote(s, org, project, content)
            assert ids == {s24.id}
            assert _count(out, s24) == 1
            assert out == content.replace("#24", _token(s24), 1)  # the FIRST in the words is the link · the other three are exactly what was written
            assert len(out) < len(content) + len(_token(s24))  # (the words did not grow by four links)
    finally:
        await engine.dispose()


async def test_a_link_of_the_story_already_in_the_words_keeps_its_bare_number_as_written_in_either_order():
    from tests.test_2629_bare_story_ref_promotion import _session_factory
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            org, project, s24, _ = await _world(s)
            typed = _token(s24).replace("#24 ", "", 1)  # (the sender's own link of the story: the server's own token without the lifted «#24 » head — never an escape typed by hand)
            for content in (f"{typed} 이야기인데 #24 도 같이 봐 주세요.", f"#24 먼저 그리고 {typed} 나중에."):
                out, ids = await _promote(s, org, project, content)
                assert out == content, content  # (nothing lifted: the link is already there)
                assert ids == set()  # (and nothing «auto»: the sender's link stays the sender's)
    finally:
        await engine.dispose()


async def test_different_numbers_are_linked_once_each_and_their_repeats_stay_short():
    from tests.test_2629_bare_story_ref_promotion import _session_factory
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            org, project, s24, s25 = await _world(s)
            content = "#24 와 #25 그리고 #24 · #25 다시."
            out, ids = await _promote(s, org, project, content)
            assert ids == {s24.id, s25.id}
            assert _count(out, s24) == 1 and _count(out, s25) == 1
            assert out == content.replace("#24", _token(s24), 1).replace("#25", _token(s25), 1)
    finally:
        await engine.dispose()


async def test_writing_the_words_again_does_not_grow_them_an_edit_is_idempotent():
    from tests.test_2629_bare_story_ref_promotion import _session_factory
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            org, project, s24, _ = await _world(s)
            once, _ids = await _promote(s, org, project, "#24 하고 #24 그리고 #24")
            twice, ids2 = await _promote(s, org, project, once)
            assert twice == once  # (its own link is «already there»: the bare numbers left are not lifted again)
            assert ids2 == set()
            assert _count(twice, s24) == 1
    finally:
        await engine.dispose()


async def test_a_story_lifted_from_a_repo_hash_is_already_linked_so_its_bare_number_stays_as_written():
    from tests.test_2629_bare_story_ref_promotion import _seed_pr_link, _seed_story, _session_factory
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            org, project, s24, _ = await _world(s)
            linked = await _seed_story(s, org.id, project.id, number=999, title="플러그인 정리 작업")
            await _seed_pr_link(s, org.id, linked.id, repo_full_name="moonklabs/sprintable-agent-plugins", pr_number=46)
            content = "sprintable-agent-plugins #46 확인하고 #999 도 봐 주세요 그리고 #24 도."
            out, ids = await _promote(s, org, project, content)
            assert ids == {linked.id, s24.id}
            assert _count(out, linked) == 1  # (the repo#N lift made the link; the bare #999 of the SAME story stays as written)
            assert "#999 도 봐 주세요" in out and _count(out, s24) == 1
    finally:
        await engine.dispose()


async def test_a_token_inside_a_code_span_counts_as_the_link_already_in_the_words():
    from tests.test_2629_bare_story_ref_promotion import _session_factory
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            org, project, s24, _ = await _world(s)
            content = f"예시: `{_token(s24)}` 그리고 #24 는 그대로."
            out, ids = await _promote(s, org, project, content)
            # (the parser stores a token inside a code span as the sender's own reference too: the story is «there» — the bare number is left as written, as with a token outside code)
            assert out == content and ids == set()
    finally:
        await engine.dispose()


async def test_the_hint_lists_one_line_per_story():
    from app.services.chat_agent_help import lifted_number_hint
    from tests.test_2629_bare_story_ref_promotion import _session_factory
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            org, project, s24, s25 = await _world(s)
            out, ids = await _promote(s, org, project, "#24 와 #25 그리고 #24 · #25 다시.")
            hint = lifted_number_hint(out, ids)
            assert hint is not None
            assert [x["story"] for x in hint["lifted"]] == [str(s24.id), str(s25.id)]  # (two stories: two lines — and the SAME story linked twice by hand is one line too)
            doubled = f"{_token(s24)} 와 {_token(s24)}"
            h2 = lifted_number_hint(doubled, {s24.id})
            assert h2 is not None and [x["story"] for x in h2["lifted"]] == [str(s24.id)]
    finally:
        await engine.dispose()


async def test_a_number_that_is_no_story_of_this_project_is_left_as_before():
    from tests.test_2629_bare_story_ref_promotion import _session_factory
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            org, project, s24, _ = await _world(s)
            content = "#9999 는 없는 번호이고 #24 는 있어요 그리고 #9999 다시."
            out, ids = await _promote(s, org, project, content)
            assert ids == {s24.id}
            assert out == content.replace("#24", _token(s24), 1)
    finally:
        await engine.dispose()
