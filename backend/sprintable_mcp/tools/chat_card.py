"""story 5034 (C4 step 4) — 「보여 줘」: show an object in a chat room as a card.

The agent names ONLY a kind and a reference (and, optionally, one short sentence); the server decides what the card is and posts it as the agent's message when the agent can see the object. When it cannot — or the
object does not exist; the two are not told apart — the answer is the same 404 «Target not found» (no list of who can see it, no hint). The room's people see a refused card drawn by THEIR rights.
"""
from __future__ import annotations

from typing import Literal

from mcp.types import TextContent
from pydantic import Field

from ..api_client import client
from ..response import err, ok
from .chat import ConversationScopedInput


# story 5059 (D): the one line that rides beside an object's `reference_token` in what a read tool answers (get_story · get_doc) — the SERVER already shows an agent's reference under its words as a card, so the way to «show» an object
# is to put the token in the message as it is. Additive (a new key beside the token); one sentence, no tool name to pick.
REFERENCE_HINT = "To show this to the people in a chat room, put `reference_token` in your message as it is — the room draws it as a card under your words. Do not retype its text."


def with_reference_hint(data):
    """`data` (a read tool's answer) with `reference_hint` beside its `reference_token` — only when the answer is an object that HAS a token; anything else comes back untouched."""
    if isinstance(data, dict) and data.get("reference_token") and "reference_hint" not in data:
        return {**data, "reference_hint": REFERENCE_HINT}
    return data


class ShowInChatInput(ConversationScopedInput):
    kind: Literal["story", "epic", "task", "sprint", "doc", "artifact", "hypothesis", "evidence", "kanban", "deploy"]
    ref: str = Field(description="The object's id (a UUID). For kind `kanban` it is the SPRINT's id (the card is that sprint's board). For kind `deploy` it is an AGENT's member id (the card shows whether that agent is in THIS room's project and lets a person with the right put it in / take it out).")
    note: str | None = Field(default=None, max_length=200, description="One short sentence to go with the card (optional).")


async def show_in_chat(args: ShowInChatInput) -> list[TextContent]:
    """Show a story · epic · task · sprint · doc · artifact · hypothesis · evidence (or a sprint's board, kind `kanban`, or one agent's project membership, kind `deploy`) in this conversation as a card the people in the room can open."""
    payload: dict = {"kind": args.kind, "ref": args.ref}
    if args.note:
        payload["note"] = args.note
    try:
        data = await client.post(f"/api/v2/conversations/{args.conversation_id}/card", json=payload)
    except Exception as exc:
        return err(exc)
    return ok(data if isinstance(data, dict) else {})
