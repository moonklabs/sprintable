"""story 5100 — a report that is words where a card would read better: the send answer's hint (F1 numbers · F3 a long list · F4 the example), pure text rules, no database.

Measured 12-02 (the PO agent's report to a person, 02:27Z · its words below, as sent): a goal · «45 of 50» · 90% · four dash lines with no story number went out as plain words and the send answer had NO hint — the old judge
(`progress_report_shape`) counts story / task OBJECTS and the words have none. Red when: that real text gets no `report_card` hint · two list lines with numbers (a % · a counting word) stop being a report · a long list (≥ 8 lines
or ≥ 400 characters, ≥ 3 list lines) stops being one · words that ASK (a question · a choice) get the hint · a fenced block that lists numbers is read as a report · a message that already carries blocks / a person's words /
a message the server attached a progress card to / a message with numbered options of a question gets a card hint · the hint no longer shows the example (a headline in `content`, the matter in `blocks`).
"""
from __future__ import annotations

from app.services.chat_agent_help import (
    CARD_EXAMPLE, long_report_shape, numeric_report_shape, progress_card_hint, progress_report_shape, report_card_hint, send_hints,
)

# the PO agent's report of 12-02 02:27Z, content as sent (471 characters · 7 lines · 4 dash lines · no story number · the numbers only in the first line)
PO_REPORT = (
    "선생님, 목표는 «챗 우선 UI 짓기» — 사람과 에이전트가 채팅방 하나에서 일을 주고받는 화면으로 다시 짓는 것이고, 그 에픽이 지금 50장 중 45장 닫혀 진척 90%인(오늘 새로 찾아 붙인 결함까지 분모에 넣은 셈 · 오늘 닫은 것 25).\n"
    "지금 붙은 일 넷과 닫힐 때:\n"
    "- 로그인 · 비밀번호 화면 단추가 데스크톱에서도 폰 크기로 커지던 것 — dev에 올리는 중 · 20~30분 안에 재서 닫음.\n"
    "- 바쁠 때 시간초과로 흔들려 다른 고침들의 병합 · 배포를 막던 시험 — 고침 병합 · 다음 PR 검사에서 통과만 보면 닫음.\n"
    "- 에이전트가 보내기 오류 때 같은 글을 두 번 남기던 것 — 미르코군 둘째 고침 병합 대기 · 한 시간 남짓.\n"
    "- 옛 단추 부품 260여 개가 데스크톱에서도 폰 크기인 것 — 디디군 고침 검토 중 · 한두 시간.\n"
    "남은 하나는 앱 PR의 맥 줄 대기를 줄이는 일(카디르군 몫 · 쉬는 레인이라 멈춰 있음)인."
)


def _codes(content, **kw):
    args = dict(content=content, sender_is_agent=True, has_blocks=False, auto_story_ids=set())
    args.update(kw)
    return [h["code"] for h in send_hints(**args)]


def test_the_real_report_that_had_no_hint_now_gets_the_report_card_hint():
    assert len(PO_REPORT) >= 400 and sum(1 for ln in PO_REPORT.split("\n") if ln.strip()) < 8  # (it is long by CHARACTERS, not by lines — the shape the old judge and the numbers rule both miss)
    assert progress_report_shape(PO_REPORT) is False  # the old judge: no story object in it
    assert numeric_report_shape(PO_REPORT) is False  # no list line with a % or a counted number — the numbers sit in the first line
    assert long_report_shape(PO_REPORT) is True
    assert _codes(PO_REPORT) == ["report_card"]


def test_two_list_lines_with_numbers_are_a_status_report_whatever_they_are_about():
    assert numeric_report_shape("진척:\n- 로그인 화면 90%\n- 시험 41건 통과\n- 막힘 없음") is True
    assert numeric_report_shape("Status:\n- done 3 items 100%\n- review 5건") is True
    assert numeric_report_shape("- 시험 41건 통과\n- 막힘 없음") is False  # one numbered line is not a report
    assert numeric_report_shape("진척 90% · 시험 41건 · 변이 25개") is False  # numbers in one line, no list
    assert numeric_report_shape("| 항목 | 값 |\n| a | 90% |\n| b | 80% |") is False  # a table has its own card


def test_a_long_list_is_a_report_by_the_screens_own_measure_and_a_short_or_unlisted_text_is_not():
    eight_lines = "\n".join(["머리말"] + [f"- 항목 {i}" for i in range(1, 8)])  # 8 non-empty lines · 7 list lines · under 400 chars
    assert long_report_shape(eight_lines) is True
    by_chars = "시작.\n" + "\n".join(f"- {'가' * 140}" for _ in range(3))  # 3 list lines · over 400 chars
    assert len(by_chars) >= 400 and long_report_shape(by_chars) is True
    assert long_report_shape("머리말\n- 가\n- 나\n- 다") is False  # short
    assert long_report_shape("가" * 600) is False  # long prose with no list
    assert long_report_shape("머리말\n- 가\n- 나\n" + "가" * 500) is False  # long, but only two list lines


def test_words_that_ask_get_no_card_hint_however_long_their_list_is():
    asking = "이번 주 배포를 어떻게 할까요?\n- 한 번에 다 하기: 30분이면 끝남\n- 나눠서 하기: 2회 · 하루씩\n- 다음 주로 미루기: 위험 0건\n" + "가" * 300
    assert report_card_hint(asking) is None
    assert report_card_hint("진행 알려 드릴게요 — 어느 쪽을 먼저 볼지 골라 주세요.\n- 시험 41건 통과\n- 변이 25개 통과") is None


def test_a_fenced_block_or_a_code_span_that_lists_numbers_is_no_report():
    fenced = "로그 일부:\n```\n- 시험 41건 통과\n- 변이 25개 통과\n- 90%\n```\n"
    assert numeric_report_shape(fenced) is False and long_report_shape(fenced) is False and report_card_hint(fenced) is None


def test_who_gets_the_hint_agents_only_and_only_without_blocks_or_a_card_the_server_attached():
    assert _codes(PO_REPORT, sender_is_agent=False) == []  # a person's words
    assert _codes(PO_REPORT, has_blocks=True) == []  # the agent already sent a card
    assert _codes(PO_REPORT, has_under_refs=True) == []  # the server attached a progress card
    # one card hint at most: the objects' own first
    three_objects = "진행:\n- #5095 병합 대기\n- #5093 완료\n- #5091 완료"
    assert _codes(three_objects) == ["progress_card"]
    assert "report_card" not in _codes(three_objects)


def test_numbered_options_of_a_question_keep_their_own_hint_and_get_no_report_card():
    q = "어느 쪽으로 할까요?\n1. 한 번에 다 하기 (30분)\n2. 나눠서 하기 (2회)\n3. 다음 주로 미루기 (0건)"
    assert _codes(q) == ["use_choices"]


def test_plain_words_stay_hintless():
    for text in ("확인했어요.", "이 프로젝트에 장이 몇 개 있어?", "시험은 41건 통과했고 변이는 25개 잡혔어요.", "오늘 한 일: 로그인 화면을 고쳤어요."):
        assert _codes(text) == [], text


def test_the_hint_shows_how_the_headline_in_content_and_the_matter_in_blocks():
    h = report_card_hint(PO_REPORT)
    assert h is not None and h["code"] == "report_card"
    assert CARD_EXAMPLE in h["text"]
    assert 'content="<one headline line>"' in CARD_EXAMPLE and '"type":"progress"' in CARD_EXAMPLE and '"type":"stat"' in CARD_EXAMPLE and "progress_report" in CARD_EXAMPLE
    assert "one short headline line" in h["text"]
    assert "your headline line shows above it" in h["text"]  # (5101: the room shows an agent's words above its card — the hint says so)
    # the objects' own hint carries the same example (the agent that wrote story numbers learns the direct way too)
    obj = progress_card_hint("진행:\n- #5095 병합 대기\n- #5093 완료\n- #5091 완료")
    assert obj is not None and CARD_EXAMPLE in obj["text"]


def test_the_long_report_measure_is_the_screens_own_not_a_copy_that_can_drift():
    """the web folds an agent's message at ≥ 8 non-empty lines or ≥ 400 characters (apps/web/src/lib/chat-report-density.ts); the hint means the same words — a change on either side must be made on both"""
    import re
    from pathlib import Path

    from app.services.chat_agent_help import REPORT_DENSITY_MIN_CHARS, REPORT_DENSITY_MIN_LINES

    ts = (Path(__file__).resolve().parents[2] / "apps" / "web" / "src" / "lib" / "chat-report-density.ts").read_text(encoding="utf-8")
    lines = int(re.search(r"export const REPORT_DENSITY_MIN_LINES\s*=\s*(\d+)", ts).group(1))
    chars = int(re.search(r"export const REPORT_DENSITY_MIN_CHARS\s*=\s*(\d+)", ts).group(1))
    assert (REPORT_DENSITY_MIN_LINES, REPORT_DENSITY_MIN_CHARS) == (lines, chars)


def test_the_example_an_agent_copies_is_accepted_by_the_servers_own_block_validator():
    """codex 12-02: the first example said `"status":"done|active|pending|blocked"` — a pipe string the server refuses (one exact word). The blocks of the example now come from a structure the server's `normalize_blocks` accepts, and the hint says which words a status takes."""
    from app.services.chat_agent_help import CARD_EXAMPLE_BLOCKS
    from app.services.chat_blocks import normalize_blocks

    made = normalize_blocks(CARD_EXAMPLE_BLOCKS)
    assert [b["type"] for b in made] == ["stat", "progress"]
    assert '"status":"done"' in CARD_EXAMPLE and "done|active|pending|blocked" not in CARD_EXAMPLE
    assert "pending | active | done | blocked" in CARD_EXAMPLE


def test_other_list_markers_and_counting_units_are_read_too():
    for bullet in ("▪", "–", "·", "•", "◦"):
        assert numeric_report_shape(f"진척:\n{bullet} 로그인 화면 90%\n{bullet} 시험 41건 통과") is True, bullet
    assert numeric_report_shape("1) 시험 41건 통과\n2) 변이 25개") is True
    assert numeric_report_shape("걸린 시간:\n- 배포 30분\n- 검증 2시간") is True
    assert numeric_report_shape("비용:\n- 서버 5000원\n- 도구 12달러") is True
    assert numeric_report_shape("- 본문 120줄\n- 시험 40줄") is True


def test_a_word_that_only_starts_like_a_unit_is_not_a_count():
    assert numeric_report_shape("- 3개발자 합류\n- 2건물 점검") is False  # «3개발자» (developers) · «2건물» (buildings) are not counts
    assert numeric_report_shape("- 5개월 걸림\n- 2건설사 접촉") is False  # months · construction firms
    assert numeric_report_shape("- 3건이 닫힘\n- 2개가 남음") is True  # a particle after the unit is still a count
    # every word the unit's boundary names, ALONE in both lines (one word does not hide behind another)
    for word in ("개발", "개월", "건물", "건설", "건강", "명령", "명단", "명확", "장면", "장소", "장애", "장점", "번역", "번호"):
        assert numeric_report_shape(f"- 3{word}\n- 2{word}") is False, word


def test_a_code_span_that_lists_numbers_is_no_report_either():
    span = "로그: `- 시험 41건 통과` 와 `- 변이 25개` 만 봤어요\n- 막힘 없음"
    assert numeric_report_shape(span) is False


def test_the_long_measure_counts_the_way_the_web_does_an_emoji_is_two():
    from app.services.chat_agent_help import REPORT_DENSITY_MIN_CHARS

    # 3 list lines, 399 code points but 401 UTF-16 units (2 emoji outside the BMP) — the web folds it, so the hint says «report» too
    body = "- a\n- b\n- c\n"
    filler = "x" * (REPORT_DENSITY_MIN_CHARS - 1 - len(body) - 2) + "\U0001f600\U0001f600"
    text = body + filler
    assert len(text) == REPORT_DENSITY_MIN_CHARS - 1  # (code points: under the limit)
    assert long_report_shape(text) is True
