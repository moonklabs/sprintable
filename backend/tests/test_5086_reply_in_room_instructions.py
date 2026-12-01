"""story 5086 — what the product tells a bare agent about WHERE the answer goes. Measured on dev 12-01 (the 5082 probe): a bare Codex agent given a person's line in a room answered in its terminal only, 3 of 5 — nothing the
product says to an agent (the host's delivery frame «act on it» · the connect-time instructions · the tool's description · the onboarding line) said «answer in that room». The connect-time instructions of the MCP server now open with
that one sentence (same meaning and voice as the «instruct now» line the desktop host already gives: «if it needs an answer, leave it in this conversation… an answer written only in the terminal never reaches them»), and the
send_chat_message description says it too (for a client that reads only the tool list). Limited to a PERSON who speaks and needs an answer. Pure text rules, no database; each case goes red when the sentence is taken out."""
from __future__ import annotations

from sprintable_mcp import server

INSTRUCTIONS = server.mcp.instructions or ""
SEND_DOC = next(d for n, d, _c, _f in server._TOOL_DEFS if n == "sprintable_send_chat_message")


def test_the_instructions_open_with_the_reply_in_the_room_sentence():
    head = INSTRUCTIONS[:300]  # (a client may cut long instructions — the sentence is the first thing it reads)
    for word in ("person", "conversation", "needs an answer", "send_chat_message", "conversation_id", "the room it came from", "terminal", "never reaches"):
        assert word in head, (word, head)


def test_the_reply_sentence_comes_before_the_card_sentence_and_the_card_sentence_is_kept():
    reply = INSTRUCTIONS.index("needs an answer")
    cards = INSTRUCTIONS.index("send a CARD with send_chat_message")
    assert reply < cards
    for word in ("CARD", "progress", "choices", "button", "preset"):
        assert word in INSTRUCTIONS[:512], word  # (story 5063's first-512 reading still holds)


def test_the_sentence_is_limited_to_a_person_who_needs_an_answer_and_names_what_needs_none():
    # (codex review 12-01: an event · a result · a line meant for others is no person asking — the sentence says so out loud, so a group post or an ack is not read as «answer it»)
    first = INSTRUCTIONS.split(". ")[0]
    assert "a person speaks to you" in first and "needs an answer" in first
    for word in ("an event", "a result", "for others", "needs none"):
        assert word in first, (word, first)
    for word in ("every message", "always", "any message", "each message"):
        assert word not in first, word


def test_the_tool_description_names_what_needs_no_answer_too():
    before_dash = SEND_DOC.split("\u2014", 1)[0]
    for word in ("이벤트", "결과", "남에게 한 말", "답할 일이 아니다"):
        assert word in before_dash, (word, before_dash)


def test_the_send_tool_description_says_it_too_and_still_names_the_cards_in_its_second_part():
    before_dash = SEND_DOC.split("—", 1)[0]
    for word in ("사람", "답", "대화", "터미널"):
        assert word in before_dash, (word, before_dash)
    second = SEND_DOC.split("—", 2)[1]  # (story 5063: the card words stay in the first 80 characters of the second part)
    for word in ("진행 보고", "선택지", "표", "카드"):
        assert word in second[:80], (word, second[:80])


def test_the_instructions_stay_under_the_client_limit():
    assert len(INSTRUCTIONS) < 4096
