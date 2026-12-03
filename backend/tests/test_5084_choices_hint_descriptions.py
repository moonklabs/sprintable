"""story 5084 — the `use_choices` send hint reads a numbered list + words that ASK. Two things made a plain description read as a question (after 5078 fixed the names):
  1. the bare endings «가요 · 나요» and bare words «어느 · 중에 · 어떻게 · 어떤 · 무엇 · what|which|how|should» counted as asking by themselves — «PO 지시를 따라가요» · «중에서 하나는 끝났어요» · «어떻게 하는지 설명 드려요» · «how it works» are statements;
  2. a «?» that opens a query string («?project_id=<id> · ?scope=org») or sits inside a code span counted as a question mark.
A real question — a «?» at the end of a sentence · «고르세요» · «골라 주세요» · «어느 쪽으로 할까요» · «할지 알려 주세요» · «선택해 주세요» · «Pick one» — still gets the hint. Pure text rules, no database; every case goes red on the old pattern."""
from __future__ import annotations

import pytest

from app.services.chat_agent_help import numbered_options_hint

# the SHAPE of the real ruling the PO sent on 12-01 (numbered lines · «어느 프로젝트를 풀지» as a description · a «?project_id» query string and «?scope=org» in the words · NO question) — its own text is kept in the shared folder, not here
THE_RULING_SHAPE = (
    "가름 — 군 안 그대로 + 덧붙임:\n"
    "ⓐ 풀기 = 그 프로젝트 묶음 행 전 단계 한 번에 지움 — 받음.\n"
    "ⓓ 적용 창 안 풀기 단추 — 받음 + 덧붙임 둘:\n"
    " (1) 고르개에 적용됨 표시 — 409는 N곳만 말하니 관리자가 어느 프로젝트를 풀지 찾을 수 있게.\n"
    " (2) 서버 길은 범위를 늘 밝힘: ?project_id=<id> 또는 ?scope=org(조직 전체 행만) · 둘 다 없으면 400.\n"
    "NEXT: 짓기."
)

# the SHAPE of the PO's own message of 12-01 19:3xZ (a real send that got the wrong hint on dev): circled-number lines + «-는지» statements («옮겨 주는지 · 셌는지 · 불렀다 실패했는지») — a request to MEASURE, no question mark, no choice asked
THE_MEASURING_REQUEST_SHAPE = (
    "재 줄 것(파일:줄 · 짓지 않음):\n"
    "① 진짜 호스트 길에서 터미널로만 답하면 호스트가 그 답을 방으로 옮겨 주는지(옮기면 사람이 봄 · 안 옮기면 못 봄).\n"
    "② 5063 탐침 때 같은 판이 몇이었고 어떻게 셌는지.\n"
    "③ codex 판의 mcpCalls에서 send를 아예 안 불렀는지 · 불렀다 실패했는지.\n"
    "NEXT: 한 줄씩 → 가름."
)

DESCRIPTIONS = [
    THE_RULING_SHAPE,
    THE_MEASURING_REQUEST_SHAPE,
    "처리 순서:\n1. 힌트 판정을 고침\n2. 시험은 PO 지시를 따라가요\n끝.",
    "진행 정리:\n1. 화면 마무리\n2. 알림 줄이 위로 올라가요\n3. 흐름이 다음 칸으로 나가요\n끝.",
    "보고:\n1. 셋 중에서 하나는 끝났어요\n2. 나머지는 진행 중이에요\n끝.",
    "설명:\n1. 어떻게 하는지 설명 드려요\n2. 어떤 값이 오는지 표로 정리했어요\n3. 무엇이 바뀌었는지 적었어요\n끝.",
    "notes:\n1. how it works is in the doc\n2. which one runs first is fixed\n3. what we ship is below\n4. we should not wait",
    "- 1. 어느 쪽이든 같은 값이 나와요\n- 2. 선택된 값은 그대로 저장해요\n끝.",
    # (a «?» inside a code span or a link address is no question mark)
    "정리:\n1. 주소는 `?id=1&x=2` 꼴이에요\n2. 식은 `a ? b : c` 로 읽어요\n끝.",
    "정리:\n1. [문서](https://example.com/a?doc=1) 를 봐요\n2. 두 번째 줄\n끝.",
    # (the review of 12-01: a noun that ends in «지» · a past «선택해 주었던» · «Pick-up» · the bare ending «나요» of a plain verb)
    "목록:\n1. 페이지 알려 주세요 화면 문구 정리\n2. 두 번째 줄\n끝.",
    "목록:\n1. 선택해 주었던 값 표시\n2. 결정해 주었던 값 표시\n끝.",
    "notes:\n1. Pick-up time is fixed\n2. Drop-off time is fixed\n3. Pick up the keys at the desk",
    "진행:\n1. 일이 곧 끝나요\n2. 화면에 값이 나타나요\n3. 알림이 나가요\n끝.",
    "진행:\n1. 이 부분은 나중에 할까 해요\n2. 저 부분은 지금 해요\n끝.",
    # (the second review of 12-01: UI copy a report only quotes · a connective «정해 주고» · a past «알려 준 결과 / 말씀해 주었던»)
    "화면 정리:\n1. 버튼 문구는 \u201c진행하시겠어요\u201d로 표시됩니다\n2. 닫기 문구는 \"계속할까요\" 입니다\n끝.",
    "처리:\n1. 범위를 정해 주고 저장했다\n2. 값을 정해 주었다\n끝.",
    "처리:\n1. 이 값을 쓸지 알려 준 결과 정리\n2. 쓸지 말씀해 주었던 내용 정리\n끝.",
]


@pytest.mark.parametrize("text", DESCRIPTIONS)
def test_a_numbered_description_with_bare_words_and_endings_is_no_question(text):
    assert numbered_options_hint(text) is None, text


QUESTIONS = [
    "어느 쪽으로 할까요\n1. a\n2. b",
    "어느 쪽이 좋아요?\n1. a\n2. b",
    "이 중에서 하나를 고르세요\n1. a\n2. b",
    "골라 주세요\n1. a\n2. b",
    "어떻게 할지 알려 주세요\n1. a\n2. b",
    "무엇으로 갈지 말씀 주세요\n1. a\n2. b",
    "하나를 선택해 주세요\n1. a\n2. b",
    "하나를 선택하세요\n1. a\n2. b",
    "결정해 주세요\n1. a\n2. b",
    "Pick one\n1. a\n2. b",
    "Choose:\n1. a\n2. b",
    "Please choose one of these:\n1. a\n2. b",
    "which one do you want?\n1. a\n2. b",
    "가요?\n1. a\n2. b",
    "이쪽으로 가요?\n1. a\n2. b",
    "1. a\n2. b\n어느 쪽이 좋을까요",
    "1. a\n2. b\n어떻게 할까?",
    "결정이 필요한가요\n1. a\n2. b",
    "What are the options\n1. a\n2. b",
    "Should we ship now\n1. a\n2. b",
    "이게 맞는가요\n1. a\n2. b",
    "결정 부탁드립니다\n1. a\n2. b",
    "어느 안으로 진행하시겠어요\n1. a\n2. b",
    "어느 안으로 할지 정해 주세요\n1. a\n2. b",
    "어떤 걸로 할까\n1. a\n2. b",
    "Would you like A or B\n1. a\n2. b",
    "A or B?Pick one\n1. a\n2. b",
    "1. a\n2. b\n어느 쪽이 맞는지 알려 주세요",
    "선택 바랍니다\n1. a\n2. b",
    "어느 안으로 할지 말해 주세요\n1. a\n2. b",
    "어느 안으로 할지\t알려 주세요\n1. a\n2. b",
    "1. a\n2. b\n어느 쪽이 좋을까\t",
    "Pick A or B\n1. a\n2. b",
    "Which one do you want\n1. a\n2. b",
    "Will you choose one\n1. a\n2. b",
]


@pytest.mark.parametrize("text", QUESTIONS)
def test_a_real_question_that_lists_options_still_gets_the_hint(text):
    h = numbered_options_hint(text)
    assert h is not None and h["code"] == "use_choices", text


@pytest.mark.parametrize("text", [
    "선택해 주는 기능 이름 정리\n1. a\n2. b",   # (a feature NAME: «-는»)
    "결과를 알려 주었는지 확인했어요\n1. a\n2. b",  # (a past report)
])
def test_names_and_past_reports_stay_no_question(text):
    assert numbered_options_hint(text) is None, text


def test_a_question_mark_that_ends_a_sentence_still_counts_beside_a_query_string():
    # the query string is skipped, the real question mark after it is not
    text = "1. ?project_id=1 로 부릅니다\n2. ?scope=org 도 됩니다\n둘 중 무엇이 맞을까?"
    assert numbered_options_hint(text) is not None


def test_a_long_blank_run_does_not_make_the_check_slow():
    # (the review of 12-01: «\\s*» after a line start ate the whole blank suffix from every line start — a quadratic worst case)
    import time

    text = "1. a\n2. b\n" + "Pick\n" * 3000 + "\n" * 20000
    t0 = time.perf_counter()
    numbered_options_hint(text)
    assert time.perf_counter() - t0 < 5.0
