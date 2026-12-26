"""story 5242 AC4 — what the product tells a BARE agent about the INPUT CARD (the `form` block). Measured 12-26 on a throwaway develop server (the 5059/5245 probe kit, ten phrasings of «get a date and a note from me»):
Claude Code used the card 10 of 10, Codex 4 of 10 — the other six asked in plain words (or answered nowhere in the room). The sentence that names the card was only deep inside the `blocks` parameter's own description;
a client that reads the tool's first lines meets it late. The tool's description now opens with it. Pure text rules, no database; each case goes red when the sentence is taken out."""
from __future__ import annotations

from sprintable_mcp import server

SEND_DOC = next(d for n, d, _c, _f in server._TOOL_DEFS if n == "sprintable_send_chat_message")
FIRST_LINE = SEND_DOC[:200]  # (a tool list may show only the head of a description)


def test_the_description_opens_with_the_ask_a_person_for_values_with_a_form_card_sentence():
    assert FIRST_LINE.startswith("[조직] "), FIRST_LINE  # (the organisation tag stays first — the form sentence is the first sentence after it)
    sentence = FIRST_LINE.split(". ")[0]
    for word in ("사람", "날짜", "값", "물어야", "글로 되묻지 말고", "blocks", "form", "한 장"):
        assert word in sentence, (word, sentence)


def test_the_sentence_names_the_five_kinds_so_the_agent_need_not_guess():
    sentence = FIRST_LINE.split(". ")[0]
    for kind in ("text", "date", "check", "multi", "slider"):
        assert kind in sentence, (kind, sentence)


def test_the_head_also_says_how_many_fields_and_how_the_answer_comes_back():
    # (codex 12-26: a head that names the card but not where the person's values arrive leaves the agent to find it deep in the `blocks` parameter)
    sentence = FIRST_LINE[: FIRST_LINE.index("block_answer.values") + 20] if "block_answer.values" in FIRST_LINE else FIRST_LINE
    for word in ("1~10", "block_answer.values"):
        assert word in sentence, (word, FIRST_LINE)


def test_the_progress_report_sentence_that_used_to_open_the_description_is_kept_right_after():
    assert "여러 항목의 상태 · 진행 · 수치" in SEND_DOC[:400]
    assert SEND_DOC.index("글로 되묻지 말고") < SEND_DOC.index("여러 항목의 상태")


def test_the_deep_form_sentence_in_the_blocks_parameter_is_still_there_for_the_how():
    from sprintable_mcp.tools.chat import SendChatInput

    desc = SendChatInput.model_fields["blocks"].description or ""
    assert "{type:\"form\"" in desc and "block_answer.values" in desc
