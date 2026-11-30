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


def test_the_promoter_does_work_that_is_bounded_per_number_not_per_message():
    """codex 11-30 (HIGH): the look-back walked the whole text before every «#N» — a thousand «#1 · #2 · …» took ~18 s. Now the work per number is bounded (a window · a step cap · no copy of the text before it)."""
    import time

    chain = " · ".join(f"#{i}" for i in range(1, 4001))
    t0 = time.perf_counter()
    found = extract_bare_story_ref_candidates(chain)
    chain_s = time.perf_counter() - t0
    assert len(found) == 4000 and chain_s < 2.0, (len(found), chain_s)
    table = "| 번호 | 제목 |\n|---|---|\n" + "\n".join(f"| #{i} | a |" for i in range(1, 3001))
    t0 = time.perf_counter()
    extract_bare_story_ref_candidates(table)
    table_s = time.perf_counter() - t0
    assert table_s < 3.0, table_s
    long_line = "| " + "x" * 5000 + " | #5 |"
    t0 = time.perf_counter()
    assert [n for _, _, n in extract_bare_story_ref_candidates(long_line)] == [5]  # a row longer than the cap is no table row: lifted as before
    assert time.perf_counter() - t0 < 1.0


def test_a_chain_still_holds_back_a_row_list_within_the_window():
    assert extract_bare_story_ref_candidates("표 줄 #9 · #13 · #21") == []
    assert [n for _, _, n in extract_bare_story_ref_candidates("마감 #9 · #13")] == [9, 13]
