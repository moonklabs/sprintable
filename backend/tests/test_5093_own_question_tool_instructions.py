"""story 5093 — what the product tells a bare agent about ASKING a person. Measured on dev 12-01 (probe v3 · decision shape): 2 of 10 bare Claude runs, told «ask me», used Claude Code's own question tool (AskUserQuestion) — no Sprintable tool
called, nothing in the room. The connect-time instructions of the MCP server now carry a third sentence (after story 5086's «answer in that room» and story 5063's card sentence): a FACT and a WAY — «your own question tool does not reach a
person here — to ask a person to choose, send a choices card with send_chat_message, or use request_decision» — and the send_chat_message description says it in its first parenthesis. Pure text rules, no database; each case goes red when the words are taken out."""
from __future__ import annotations

from sprintable_mcp import server

INSTRUCTIONS = server.mcp.instructions or ""
SEND_DOC = next(d for n, d, _c, _f in server._TOOL_DEFS if n == "sprintable_send_chat_message")


def _sentence_with(word: str) -> str:
    return next(s for s in INSTRUCTIONS.split(". ") if word in s)


def test_one_sentence_holds_the_fact_and_the_way_together():
    s = _sentence_with("AskUserQuestion")
    for word in ("does not reach a person", "choices card", "send_chat_message", "request_decision"):
        assert word in s, (word, s)


def test_it_states_a_fact_and_a_way_and_does_not_forbid_anything():
    import re

    s = _sentence_with("AskUserQuestion")
    # (whole words and the forms a ban takes — a plain substring would hit «never» inside another word and miss «don't» · «must use»)
    assert not re.search(r"\b(never|must|forbid\w*|prohibit\w*|banned?|avoid)\b|\bdo not\b|\bdon't\b|\bshould not\b|\u26d4", s.lower()), s


def test_it_comes_after_the_reply_and_card_sentences_and_leaves_the_first_512_characters_alone():
    sentence_start = INSTRUCTIONS.index(_sentence_with("AskUserQuestion"))
    assert INSTRUCTIONS.index("needs an answer") < INSTRUCTIONS.index("send a CARD with send_chat_message") < sentence_start
    assert sentence_start > 512  # (the WHOLE sentence starts after the first 512 characters — not only its first word) — (story 5063: the card words — CARD · progress · choices · button · preset — still sit inside the first 512)
    for word in ("CARD", "progress", "choices", "button", "preset"):
        assert word in INSTRUCTIONS[:512], word


def test_the_instructions_stay_inside_the_characters_claude_code_keeps():
    assert len(INSTRUCTIONS) < 2048


def test_the_send_tool_description_says_it_in_its_first_parenthesis_and_keeps_its_card_words_in_the_second_part():
    before_dash = SEND_DOC.split("—", 1)[0]
    for word in ("AskUserQuestion", "선택지 카드", "request_decision", "닿지 않"):  # (the tool name · the way · and the Korean FACT «닿지 않…»)
        assert word in before_dash, (word, before_dash)
    second = SEND_DOC.split("—", 2)[1]  # (story 5063: the card words stay in the first 80 characters of the second part)
    for word in ("진행 보고", "선택지", "표", "카드"):
        assert word in second[:80], (word, second[:80])


def test_the_request_decision_tool_still_says_it_replaces_the_own_question_tool():
    doc = next(d for n, d, _c, _f in server._TOOL_DEFS if n == "sprintable_request_decision")
    assert "AskUserQuestion" in doc
