"""story 5063 (K3) — the pure parts: the stored pointers' shape, the hints, the promoter's new words, and what a client of the MCP server reads first.

Red when: a pointer list outside the shape is accepted (kind · UUID · repeats · 2..8) · a numbered question gets no hint / an unquestioned list or a lone line gets one · the lifted-number hint misses a title with brackets · the words of a pull request
(«PR number» · «pull request» · «merge request» · the Korean words) or of a row («row» · «줄») no longer keep a number from being lifted, or «진행 #5» stops being lifted · a numbering column of a table no longer keeps its cells · the server's
first 512 characters no longer name the cards · the send tool and the list of forms lose `alwaysLoad` · the send tool's first line loses the words of the cards.
"""
from __future__ import annotations

import uuid

import pytest

from app.services.chat_agent_help import lifted_number_hint, normalize_under_refs, numbered_options_hint, send_hints
from app.services.story_ref_promoter import extract_bare_story_ref_candidates

A, B, C = (str(uuid.uuid4()) for _ in range(3))


@pytest.fixture
def anyio_backend():
    return "asyncio"


def test_pointers_keep_only_kind_and_ref_and_must_be_two_to_eight_without_repeats():
    assert normalize_under_refs([{"kind": "story", "ref": A, "title": "x"}, {"kind": "task", "ref": B}]) == [{"kind": "story", "ref": A}, {"kind": "task", "ref": B}]
    assert normalize_under_refs([{"kind": "story", "ref": A}]) is None  # one is no list
    assert normalize_under_refs([{"kind": "story", "ref": A}] * 2) is None  # a repeat
    assert normalize_under_refs([{"kind": "doc", "ref": A}, {"kind": "story", "ref": B}]) is None  # not a work item
    assert normalize_under_refs([{"kind": "story", "ref": A.upper()}, {"kind": "story", "ref": B}]) is None  # not the plain stored form
    assert normalize_under_refs([{"kind": "story", "ref": "nope"}, {"kind": "story", "ref": B}]) is None
    assert normalize_under_refs([{"kind": "story", "ref": str(uuid.uuid4())} for _ in range(9)]) is None
    assert normalize_under_refs("x") is None and normalize_under_refs(None) is None


@pytest.mark.parametrize("text", [
    "어느 쪽으로 갈까요?\n1. 한 번에\n2. 나눠서",
    "Which one?\n1) a\n2) b\n3) c",
    "고르세요\n① 첫째\n② 둘째",
    "Pick:\nA. one\nB. two",
    "결정이 필요해요 — 어느 걸로?\n- 1. x\n- 2. y",
])
def test_a_question_that_lists_options_gets_the_choices_hint(text):
    h = numbered_options_hint(text)
    assert h is not None and h["code"] == "use_choices" and "choices" in h["text"]


@pytest.mark.parametrize("text", ["", "한 줄 글", "1. 완료\n2. 확인", "어느 쪽이 좋을까요?", "어느 쪽? 1. 하나만", "어느 쪽이 좋을까요?\n1. 하나만"])
def test_a_list_without_a_question_or_a_question_without_a_list_gets_none(text):
    assert numbered_options_hint(text) is None


def test_the_lifted_hint_reads_a_title_with_brackets_and_only_the_numbers_the_server_lifted():
    sid = uuid.uuid4()
    other = uuid.uuid4()
    content = f"look [#763 \\[P0\\] 제목 \\(x\\)](entity:story:{sid}) and [#9 written by the agent](entity:story:{other})"
    h = lifted_number_hint(content, {sid})
    assert h is not None and [x["number"] for x in h["lifted"]] == ["#763"] and h["lifted"][0]["story"] == str(sid)
    assert lifted_number_hint(content, set()) is None
    assert lifted_number_hint("no tokens", {sid}) is None


def test_hints_only_for_an_agents_own_words():
    q = "어느 쪽? \n1. a\n2. b"
    assert [h["code"] for h in send_hints(content=q, sender_is_agent=True, has_blocks=False, auto_story_ids=set())] == ["use_choices"]
    assert send_hints(content=q, sender_is_agent=False, has_blocks=False, auto_story_ids=set()) == []
    assert send_hints(content=q, sender_is_agent=True, has_blocks=True, auto_story_ids=set()) == []


@pytest.mark.parametrize("content", [
    "PR 번호 «#763» · 표 줄 «#9 · #13»",
    "PR number #5", "pull request #5", "the Pull-Request #5", "merge request #4", "MR #4",
    "풀 리퀘스트 #7", "풀리퀘 #7", "머지 요청 #7", "row #3", "line #3", "한 줄 #3", "표 행 #3",
    "| 번호 | 제목 |\n|---|---|\n| #9 | a |\n| #13 | b |",
    "| No. | 제목 |\n|---|---|\n| #9 | a |",
])
def test_the_number_of_a_pull_request_or_a_row_is_not_a_story_candidate(content):
    assert extract_bare_story_ref_candidates(content) == [], content


@pytest.mark.parametrize("content,numbers", [
    ("진행 #5 와 마감 #6", [5, 6]),  # «진행» ends in «행» — it is not the word «row»
    ("deadline #4", [4]),  # «line» inside a word
    ("장 #763 을 봤어", [763]),
    ("| 장 | 제목 |\n|---|---|\n| #9 | a |", [9]),  # a column that is not a row number
    ("| 번호 | 제목 |\n|---|---|\n| 항목 #9 | a |", [9]),  # the cell is more than the number
])
def test_what_is_a_story_is_still_lifted(content, numbers):
    assert [n for _, _, n in extract_bare_story_ref_candidates(content)] == numbers, content


def test_the_servers_first_512_characters_name_the_cards():
    from sprintable_mcp.server import mcp

    head = (mcp.instructions or "")[:512]
    for word in ("CARD", "progress", "choices", "button", "preset", "send_chat_message"):
        assert word in head, (word, head)


def test_the_send_tool_and_the_list_of_forms_are_loaded_from_the_start_and_the_send_tool_names_the_cards_first():
    from sprintable_mcp import server

    for name in ("sprintable_send_chat_message", "sprintable_list_chat_presets", "sprintable_show_in_chat"):
        assert server._TOOL_META[name] == {"anthropic/alwaysLoad": True}, name
    doc = next(d for n, d, _c, _f in server._TOOL_DEFS if n == "sprintable_send_chat_message")
    first = doc.split("—", 2)[1] if "—" in doc else doc
    for word in ("진행 보고", "선택지", "표", "카드"):
        assert word in first[:80], (word, first[:80])


@pytest.mark.anyio
async def test_a_person_is_refused_before_anything_is_read():
    """the chooser itself — not only its caller — refuses a person's words (it touches no database for them)"""
    from types import SimpleNamespace

    from app.services.chat_agent_help import choose_under_refs

    a, b = uuid.uuid4(), uuid.uuid4()
    content = f"[x](entity:story:{a}) [y](entity:story:{b})"
    refs = [{"target_type": "story", "target_id": str(a)}, {"target_type": "story", "target_id": str(b)}]
    assert await choose_under_refs(None, org_id=uuid.uuid4(), sender=SimpleNamespace(type="human", id=uuid.uuid4()), content=content, resolved_refs=refs) is None


def _promoter_work(content: str) -> tuple[int, int]:
    """(Python lines the promoter's own code executed, characters it handed to its look-back regexes) for ONE call of `extract_bare_story_ref_candidates` — a count of WORK, not of seconds: the same on a fast machine and a slow one."""
    import sys

    from app.services import story_ref_promoter as sp

    class Counting:
        def __init__(self, rx):
            self.rx, self.chars = rx, 0

        def search(self, text, *a):
            self.chars += len(text)
            return self.rx.search(text, *a)

        def match(self, text, *a):
            self.chars += len(text)
            return self.rx.match(text, *a)

    pr, chain = Counting(sp._PR_PREFIX_RE), Counting(sp._NUMBER_CHAIN_RE)
    lines = [0]
    target = sp.__file__

    def tracer(frame, event, arg):
        if frame.f_code.co_filename != target:
            return None
        def local(frame, event, arg):
            if event == "line":
                lines[0] += 1
            return local
        return local

    saved = (sp._PR_PREFIX_RE, sp._NUMBER_CHAIN_RE)
    sp._PR_PREFIX_RE, sp._NUMBER_CHAIN_RE = pr, chain
    sys.settrace(tracer)
    try:
        extract_bare_story_ref_candidates(content)
    finally:
        sys.settrace(None)
        sp._PR_PREFIX_RE, sp._NUMBER_CHAIN_RE = saved
    return lines[0], pr.chars + chain.chars


def _linear(work: dict[int, int], per_item_max: int) -> None:
    """work(n) ≤ per_item_max · n, and doubling n doubles the work (about 2×, never the 4× of a quadratic)"""
    ns = sorted(work)
    for n in ns:
        assert work[n] <= per_item_max * n, (n, work)
    for small, big in zip(ns, ns[1:]):
        ratio = work[big] / work[small]
        assert 1.6 <= ratio <= 2.5, (small, big, ratio, work)


def test_the_promoters_work_grows_linearly_with_the_number_of_numbers_not_with_their_square():
    """codex 11-30 (HIGH): the look-back walked the whole text before every «#N» — a thousand «#1 · #2 · …» took ~18 s. The work per number is bounded now (a window · a step cap · no copy of the text before it). Judged by the amount of WORK the
    promoter does — lines of its own code run · characters handed to its regexes — never by the clock (a wall-clock limit flaked on the CI machine, 11-30)."""
    chain_lines: dict[int, int] = {}
    chain_chars: dict[int, int] = {}
    for n in (500, 1000, 2000):
        chain_lines[n], chain_chars[n] = _promoter_work(" · ".join(f"#{i}" for i in range(1, n + 1)))
    _linear(chain_lines, 120)
    _linear(chain_chars, 5000)
    table_lines: dict[int, int] = {}
    for rows in (500, 1000, 2000):
        table_lines[rows], _ = _promoter_work("| 번호 | 제목 |\n|---|---|\n" + "\n".join(f"| #{i} | a |" for i in range(1, rows + 1)))
    _linear(table_lines, 2500)


def test_a_row_longer_than_the_cap_is_no_table_row_and_costs_a_constant_amount():
    lines, _ = _promoter_work("| " + "x" * 5000 + " | #5 |")
    assert lines < 80, lines  # no walk up a table
    assert [n for _, _, n in extract_bare_story_ref_candidates("| " + "x" * 5000 + " | #5 |")] == [5]  # lifted as before


def test_a_chain_still_holds_back_a_row_list_within_the_window():
    assert extract_bare_story_ref_candidates("표 줄 #9 · #13 · #21") == []
    assert [n for _, _, n in extract_bare_story_ref_candidates("마감 #9 · #13")] == [9, 13]


# ── AC7 (PO 11-30): a «#N» inside an ADDRESS is the address's own fragment, never a story
def _numbers(content: str) -> list[int]:
    return [n for _, _, n in extract_bare_story_ref_candidates(content)]


def test_a_number_inside_an_address_is_not_a_story_candidate():
    assert _numbers("see https://github.com/o/r/issues/5#12 for it") == []
    assert _numbers("see [the page](https://example.com/a#15) for it") == []
    assert _numbers("http://host/p#3") == []
    # (not inside one: the very same digits on their own are still candidates)
    assert _numbers("see #12 for it") == [12]
    assert _numbers("https://example.com/a is old — look at #15") == [15]


def test_a_number_after_a_closed_address_is_a_candidate_and_one_inside_a_very_long_address_is_left_alone():
    """codex 11-30: «(https://x.com/a)#12» — the number FOLLOWS the closed address; and an address longer than the look-back window must not let its fragment be taken for a story"""
    assert _numbers("see (https://x.com/a)#12 now") == [12]
    assert _numbers("see [the page](https://x.com/a)#12") == [12]
    assert _numbers("see [the page](https://x.com/a#15) now") == []  # (inside the address's own brackets: the fragment)
    assert _numbers("https://example.com/?q=" + "a" * 400 + "#12") == []  # (the scheme is far behind the window — the number is left alone, never rewritten inside the address)


def test_an_address_far_back_does_not_hide_a_number_after_a_space():
    assert _numbers("https://example.com/" + "a" * 400 + " then #9") == [9]
    assert _numbers("https://example.com/a \u2014 and #9") == [9]


# ── AC7 note (PO 11-30): a list that merely NAMES «선택지» is no question — no `use_choices` hint without something that asks
def test_an_instruction_list_that_only_names_choices_is_not_a_question():
    from app.services.chat_agent_help import numbered_options_hint

    instruction = "다음 지시:\n1. 대본 고침 후 선택지 블록 확인\n2. 결정 요청 카드 시험\n3. option 이름 정리\n끝."
    assert numbered_options_hint(instruction) is None
    # (PO 11-30, a real line: circled numbers · no question mark · the noun «선택» used for what a word MEANS · «고칠지는 군 판단» — an instruction list, not a question)
    circled = "다음을 해 주세요:\n\u2460 대본 고침 \u2014 \u00ab선택\u00bb 낱말은 선택지가 아니라 뜻을 말하는 자리\n\u2461 시험에 이 꼴도 넣기\n고칠지는 군 판단."
    assert numbered_options_hint(circled) is None
    assert numbered_options_hint("\u2460 a\n\u2461 b\n어느 쪽이 좋을까요") is not None  # (the same circled list WITH a question is still a question)
    for asking in ("What are the options\n1. A\n2. B", "결정이 필요한가요\n1. A\n2. B", "어느 쪽으로 갈까요\n1. a\n2. b", "하나 고르세요\n1. a\n2. b", "방향을 선택해 주세요\n1. a\n2. b", "Which one?\n1. a\n2. b", "A or B?\n1. a\n2. b", "결정 부탁드립니다\n1. a\n2. b"):
        assert numbered_options_hint(asking) is not None, asking
