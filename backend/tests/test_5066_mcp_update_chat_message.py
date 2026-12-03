"""story 5066 (K5c-2) — `sprintable_update_chat_message` (MCP): PATCH wiring. No database.

Red when: the new blocks / the form + values are not forwarded to `PATCH …/messages/{id}` · blocks and a form are both accepted · neither is accepted · values without a form is accepted · the answer does not say how many blocks the room
draws · a backend refusal (409 answered block · 403 not the sender · 422) is swallowed instead of reaching the agent · the tool is not in the registry / not described.
"""
from __future__ import annotations

import json
from unittest.mock import AsyncMock, patch

import pytest
from pydantic import ValidationError

from sprintable_mcp.tools import chat as chat_mod
from sprintable_mcp.tools.chat import UpdateChatMessageInput, update_chat_message


@pytest.fixture
def anyio_backend():
    return "asyncio"


def test_exactly_one_way_to_say_the_new_card():
    UpdateChatMessageInput(conversation_id="c", message_id="m", blocks=[{"type": "divider"}])
    UpdateChatMessageInput(conversation_id="c", message_id="m", preset="progress_report", values={"title": "t"})
    for kw in ({"blocks": [{"type": "divider"}], "preset": "progress_report"}, {}, {"values": {"title": "t"}}, {"blocks": []}):
        with pytest.raises(ValidationError):
            UpdateChatMessageInput(conversation_id="c", message_id="m", **kw)
    with pytest.raises(ValidationError):  # (undeclared words are refused like everywhere — story 2412)
        UpdateChatMessageInput(conversation_id="c", message_id="m", blocks=[{"type": "divider"}], content="other words")


@pytest.mark.anyio
async def test_the_new_blocks_or_the_form_go_to_the_patch_route_and_the_answer_counts_the_blocks():
    reply = {"id": "m1", "blocks": [{"type": "header", "text": "t"}, {"type": "divider"}], "preset": None, "updated": {"n": 2, "at": "2026-11-30T00:00:00+00:00"}}
    with patch.object(chat_mod.client, "patch", new=AsyncMock(return_value=dict(reply))) as m:
        result = await update_chat_message(UpdateChatMessageInput(conversation_id="c1", message_id="m1", blocks=[{"type": "header", "text": "t"}, {"type": "divider"}]))
        assert m.call_args.args[0] == "/api/v2/conversations/c1/messages/m1" and m.call_args.kwargs["json"] == {"blocks": [{"type": "header", "text": "t"}, {"type": "divider"}]}
        body = json.loads(result[0].text)
        assert body["blocks_drawn"] == 2 and body["updated"]["n"] == 2
    with patch.object(chat_mod.client, "patch", new=AsyncMock(return_value=dict(reply))) as m:
        await update_chat_message(UpdateChatMessageInput(conversation_id="c1", message_id="m1", preset="progress_report", values={"title": "t"}))
        assert m.call_args.kwargs["json"] == {"preset": "progress_report", "values": {"title": "t"}}  # (no `blocks` key beside a form)


@pytest.mark.anyio
async def test_a_refusal_of_the_server_reaches_the_agent():
    with patch.object(chat_mod.client, "patch", new=AsyncMock(side_effect=RuntimeError("409: A block that has been answered must stay where it is"))):
        result = await update_chat_message(UpdateChatMessageInput(conversation_id="c1", message_id="m1", blocks=[{"type": "divider"}]))
        assert "Error" in result[0].text and "answered" in result[0].text


def test_the_tool_is_registered_and_described():
    from sprintable_mcp.server import _TOOL_DEFS

    desc = next(d for d in _TOOL_DEFS if d[0] == "sprintable_update_chat_message")[1]
    for word in ("같은 자리", "깨움", "내가 보낸", "409"):
        assert word in desc, word
    send = next(d for d in _TOOL_DEFS if d[0] == "sprintable_send_chat_message")[1]
    assert send  # (unchanged)
