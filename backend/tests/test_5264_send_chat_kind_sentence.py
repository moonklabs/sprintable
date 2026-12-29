"""story 5264 (PO 12-28 ①): a bare agent does not know our lane's habit of marking a status line `ack` and a closing report `result`. The host sends a message that wants an answer
again once when the receiving agent's turn only READ — and it cannot tell a kind-less status line from a question (it never guesses from the words). So the sender must be told where an
agent looks: the tool's own description, and the `message_kind` argument where it fills the form. (The head of this description is pinned by 5242 AC4 — the form sentence in the first 200 characters — and 5100 — the report words inside the first 400 — so the sentence goes right after those and stays inside the first 650.)

Red when: the sentence leaves the description or moves past character 650 · the opening `[조직] ` the surface test pins changes · it names a kind the tool does not take (`ack` · `result`)
· the `message_kind` argument stops saying the same thing."""
from __future__ import annotations

from sprintable_mcp import server
from sprintable_mcp.tools.chat import SendChatInput

TOOL = "sprintable_send_chat_message"
SENTENCE = "상태 · 진행 글은 message_kind를 ack, 끝 보고는 result로 보낸다. 안 달면 받는 에이전트가 읽기만 했을 때 그 글이 한 번 더 갈 수 있다."


def _doc(name: str) -> str:
    return next(d for n, d, _c, _f in server._TOOL_DEFS if n == name)


def test_the_send_tool_says_right_after_the_report_words_to_send_status_as_ack_and_the_closing_report_as_result():
    doc = _doc(TOOL)
    assert doc.startswith("[조직] "), doc[:40]  # (the surface test pins this opening)
    at = doc.find(SENTENCE)
    assert at >= 0, "the sentence is not in the description"
    assert at + len(SENTENCE) <= 650, f"the sentence ends at character {at + len(SENTENCE)} — past the first 650"
    assert doc.find("여러 항목의 상태 · 진행 · 수치") < at, "it follows the report words (the 5100 · 5242 pins keep those where they are)"


def test_the_kinds_the_sentence_names_are_kinds_the_tool_takes_and_the_argument_says_it_too():
    allowed = SendChatInput.model_fields["message_kind"].annotation
    for kind in ("ack", "result"):
        assert kind in str(allowed), (kind, allowed)
        SendChatInput(conversation_id="11111111-2222-4333-8444-555555555555", content="x", message_kind=kind)  # accepted as given
    desc = SendChatInput.model_fields["message_kind"].description or ""
    assert "상태 · 진행 글은 ack, 끝 보고는 result" in desc and "한 번 더 갈 수 있다" in desc


def test_a_progress_card_goes_out_marked_ack_so_a_reader_that_only_read_is_not_handed_it_again(monkeypatch):
    """codex (5264): the tool we recommend for status reports built its message with no kind at all, so the host could not tell it from a question."""
    import asyncio

    from sprintable_mcp.tools import progress_report as pr

    seen: list[SendChatInput] = []

    async def fake_send(args):
        seen.append(args)
        return []

    monkeypatch.setattr(pr, "send_chat_message", fake_send)
    args = pr.SendProgressReportInput(conversation_id="11111111-2222-4333-8444-555555555555", headline="h", items=[{"label": "a", "status": "done"}])
    asyncio.run(pr.send_progress_report(args))
    assert len(seen) == 1 and seen[0].message_kind == "ack", [getattr(x, "message_kind", None) for x in seen]
