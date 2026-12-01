"""story 5078 — the `use_choices` send hint reads a numbered list + a word that ASKS. The bare stem «고르» sat in the asking words, so a report or a split that merely NAMED a feature — «블록 고르기» · «고르개» — got «send it as a choices block» (PO 12-01: two of the PO's own messages). Only the forms that ask the person to pick are asking now;
the names and the modifier forms («고르기 · 고르개 · 고른 · 고르는») are not. Pure text rules, no database. Each case goes red on the old pattern (the bare stem)."""
from __future__ import annotations

import pytest

from app.services.chat_agent_help import numbered_options_hint

# the shapes of the two real messages (the PO's words are not kept here — the shape is: a numbered list of two or more lines, the stem inside a name, and no other asking word)
REPORT_WITH_A_FEATURE_NAME = "남은 작업 보고드립니다:\n1. 블록 고르기 화면 마무리\n2. 방 카드 차트 이름 · 값\n3. 시험 보강\n끝."
SPLIT_WITH_A_PART_NAME = "가름 셋입니다:\n① 고르개 부품 모양 정리\n② 부품 표 정리\n③ 시험 정리\n각자 맡아 진행합니다."


@pytest.mark.parametrize("text", [
    REPORT_WITH_A_FEATURE_NAME,
    SPLIT_WITH_A_PART_NAME,
    "정리 목록:\n1. 고른 항목 표시 고침\n2. 고르는 동작 시험\n끝.",
    "- 1. 색 고르기 단추\n- 2. 날짜 고르개\n구현을 마쳤습니다.",
    # (the modifier forms: «고르시는 분» · «골라 주는 기능» · «골라 보는 화면» · «골라야 하는 항목» describe a thing, they ask nobody)
    "안내 목록:\n1. 고르시는 분께 드리는 안내\n2. 골라 주는 기능 이름 정리\n끝.",
    "정리:\n1. 골라 보는 화면 문구\n2. 골라야 하는 항목 목록 정리\n끝.",
    # (a report that says what WAS done: «알려드린 결과» · «고른 뒤 저장된 값» · and «고르실 분 · 고르실 때» modify a noun)
    "작업 보고:\n1. 골라서 알려드린 결과\n2. 검증 완료\n끝.",
    "처리 결과:\n1. 고른 뒤 저장된 값\n2. 고른 뒤 표시된 화면\n끝.",
    "안내 목록:\n1. 고르실 분께 드리는 안내\n2. 고르실 때 유의사항\n끝.",
])
def test_a_numbered_list_that_only_names_the_stem_is_no_question(text):
    assert numbered_options_hint(text) is None


@pytest.mark.parametrize("asking", [
    "하나 고르세요\n1. a\n2. b",
    "어떤 것으로 하시겠어요 — 고르시겠어요\n1. a\n2. b",
    "1~3 중에 고르실 것을 알려 주세요\n1. a\n2. b",  # (the AC's own wording: «1~3 중에 고르실»)
    "골라 주세요\n1. a\n2. b",
    "골라주세요\n1. a\n2. b",
    "골라야 합니다\n1. a\n2. b",
    "하나만 고르십시오\n1. a\n2. b",
    "하나만 고르라고 합니다\n1. a\n2. b",
    "어느 것을 고를지 알려 주세요\n1. a\n2. b",
    "무엇을 고를까\n1. a\n2. b",
    "Pick one\n1. a\n2. b",
    "어느 쪽을 고르시겠어요\n1. a\n2. b",
    "고르겠습니까\n1. a\n2. b",
    "고른 뒤 알려 주세요\n1. a\n2. b",
    "골라서 알려 주세요\n1. a\n2. b",
    "골라 보세요\n1. a\n2. b",
    "골라 주시겠어요\n1. a\n2. b",
    "고르시는지 알려 주세요\n1. a\n2. b",
    "골라 주는지 알려 주세요\n1. a\n2. b",
    "골라 보는지 알려 주세요\n1. a\n2. b",
    "골라야 하는지 알려 주세요\n1. a\n2. b",
    "골라야 할까\n1. a\n2. b",
    "골라서 알려줘\n1. a\n2. b",
    "고른 뒤에 알려 주세요\n1. a\n2. b",
    "이건 괜찮을까?\n1. a\n2. b",
])
def test_a_real_question_that_lists_options_still_gets_the_hint(asking):
    h = numbered_options_hint(asking)
    assert h is not None and h["code"] == "use_choices", asking


def test_the_name_and_the_question_in_one_text_is_still_a_question():
    # a report that names the feature AND asks the person to pick keeps the hint (the question is what counts, not the name)
    text = "블록 고르기 화면 두 안입니다. 하나 골라 주세요\n1. 안 하나\n2. 안 둘"
    assert numbered_options_hint(text) is not None
