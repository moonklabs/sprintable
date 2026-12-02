"""story 5100 (second PR) — a STATUS list sent as plain words: lines that carry a state word (done · in-progress · 완료 · 진행 중 …) or a «label: N» count.

Measured 12-02 on the v4 baseline (dev without the 5100 hint): the merged hint (F1 numbers with a unit · F3 a long list) fired for 7 of 10 bare Codex «numbers» answers and for 0 of 10 bare Claude answers — Claude writes «- backlog: 1» (no unit) and
«- <title> — done» (no number): a status list of 4 to 6 short lines, under the screen's «long report» measure. Red when: those real wordings get no `report_card` hint · fewer than 4 such lines is a report · plain list lines without a state or a
count are · words that ASK are · a fenced block that lists states is read as a report · a send with blocks / a person's words / a progress card the server attached gets the hint · the objects' own hint stops coming first.
"""
from __future__ import annotations

from app.services.chat_agent_help import report_card_hint, send_hints, status_list_shape

# bare Claude, «numbers» (baseline trials 1 · 2): counts by state, no unit
CLAUDE_NUMBERS = "상태별 장 개수:\n- backlog: 1\n- ready-for-dev: 0\n- in-progress: 1\n- in-review: 1\n- done: 1\n\n총 4개."
# bare Claude, «today» (baseline trial 1): a title and its state, no number
CLAUDE_TODAY = (
    "오늘 프로젝트 활동입니다. 제 대시보드에는 담당 중인 장·할 일이 없어요.\n"
    "- 프로브 장 4 온보딩 문구 — done\n- 프로브 장 2 알림 설정 버그 — in-review\n- 프로브 장 1 결제 화면 정리 — in-progress\n- 프로브 장 3 검색 속도 개선 — backlog"
)


def _codes(content, **kw):
    args = dict(content=content, sender_is_agent=True, has_blocks=False, auto_story_ids=set())
    args.update(kw)
    return [h["code"] for h in send_hints(**args)]


def test_the_wordings_bare_claude_really_used_get_the_hint_now():
    assert status_list_shape(CLAUDE_NUMBERS) is True
    assert status_list_shape(CLAUDE_TODAY) is True
    assert _codes(CLAUDE_NUMBERS) == ["report_card"]
    assert _codes(CLAUDE_TODAY) == ["report_card"]


def test_korean_state_words_and_label_numbers_count_the_same():
    ko = "스토리 현황:\n- 백로그 1개\n- 진행 중\n- 검토 중\n- 완료\n- 막힘"
    assert status_list_shape(ko) is True
    assert status_list_shape("현황\n- 결제: 3\n- 알림: 0\n- 검색: 2\n- 로그인: 1") is True  # «label: N»
    assert status_list_shape("현황\n- 결제： 3\n- 알림： 0\n- 검색： 2\n- 로그인： 1") is True  # full-width colon


def test_a_label_number_before_a_separator_counts_too():
    assert status_list_shape("현황\n- 결제: 3 · 지연 없음\n- 알림: 2, 하나 남음\n- 검색: 1/4\n- 로그인: 5 · 완료 예정") is True
    assert status_list_shape("현황\n- 결제: 3개를 봤고\n- 알림: 두 개\n- 검색: 1\n- 로그인: 안 봄") is False  # a number followed by words (no separator) is a sentence, not a count


def test_fewer_than_four_status_lines_is_no_report():
    assert status_list_shape("- a: 1\n- b: 2\n- c: 3") is False
    assert status_list_shape("- 로그인 — done\n- 검색 — blocked\n- 결제 — pending") is False
    assert status_list_shape("- a: 1\n- b: 2\n- c: 3\n- 그냥 한 줄") is False  # three that count and one that does not


def test_list_lines_without_a_state_or_a_count_are_not_a_status_list():
    steps = "이렇게 하세요:\n- 저장소를 받는다\n- 의존을 설치한다\n- 시험을 돌린다\n- 결과를 본다"
    assert status_list_shape(steps) is False
    assert report_card_hint(steps) is None


def test_words_that_ask_get_no_hint_and_code_is_not_read():
    asking = "어느 쪽으로 할까요?\n- 한 번에: done 처리\n- 나눠서: pending 유지\n- 미루기: blocked 표시\n- 취소: backlog로"
    assert report_card_hint(asking) is None
    fenced = "로그:\n```\n- a: 1\n- b: 2\n- c: 3\n- d: 4\n```\n"
    assert status_list_shape(fenced) is False


def test_who_gets_the_hint_agents_only_without_blocks_or_a_card_and_the_objects_hint_first():
    assert _codes(CLAUDE_NUMBERS, sender_is_agent=False) == []
    assert _codes(CLAUDE_NUMBERS, has_blocks=True) == []
    assert _codes(CLAUDE_NUMBERS, has_under_refs=True) == []
    objects = "진행:\n- #5095 병합 대기 — done\n- #5093 완료 — done\n- #5091 완료 — done\n- #5100 — in-progress"
    assert _codes(objects) == ["progress_card"]  # the objects' own hint first (one card hint at most)


def test_a_plain_short_answer_stays_hintless():
    for text in ("총 4개예요.", "done 처리했어요.", "- 한 줄\n- 두 줄", "상태는 in-progress예요."):
        assert _codes(text) == [], text


def test_a_state_word_inside_prose_is_not_a_state():
    """codex 12-02: «pending migration» · «blocked by …» · «대기업» · «완료되지 않은» — four such lines are instructions or a review, not a status list"""
    prose = (
        "리뷰 메모:\n- pending migration 먼저 확인\n- blocked by the auth bug 인지 보기\n- 대기업 고객 문의 정리\n- 완료되지 않은 항목 다시 열기\n- 대기실 예약 확인"
    )
    assert status_list_shape(prose) is False
    assert report_card_hint(prose) is None
    assert status_list_shape("- done with the review of the plan\n- todo list cleanup\n- in progress notes\n- backlog grooming agenda") is False


def test_a_state_word_in_the_states_place_counts():
    ends = "현황:\n- 결제 화면 — done\n- 알림 — (in-review)\n- 검색 — Blocked.\n- 온보딩 — 완료됨"  # exactly four: every one of them has to count
    assert status_list_shape(ends) is True
    assert status_list_shape("현황:\n- 결제 — in progress\n- 알림 — Pending\n- 검색 — todo\n- 로그인 — ready for dev") is True
    labels = "현황:\n- done: 결제 화면\n- **in-progress** — 알림\n- backlog 1개\n- 완료 — 로그인\n- 1) 막힘: 검색"
    assert status_list_shape(labels) is True
    ko_tail = "현황:\n- 결제: 대기 중\n- 알림: 진행 중\n- 검색: 검토 중\n- 로그인: 보류예요"
    assert status_list_shape(ko_tail) is True


def test_a_word_that_merely_ends_like_a_state_is_not_one():
    assert status_list_shape("점검:\n- 결과는 undone\n- 목록은 unblocked\n- 항목은 predone\n- 분류는 sub-todo") is False


def test_korean_words_that_only_start_like_a_state_are_not_one():
    """four lines, every one of them Korean prose that begins with or contains a state's letters — each has to be read as prose, none of them may hide behind another"""
    lines = "메모:\n- 대기업 고객 문의 정리\n- 대기실 예약 확인\n- 완료되지 않은 항목 다시 열기\n- 보류 사유 설명 보기"
    assert status_list_shape(lines) is False
