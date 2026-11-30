"""story 5061 (K1) — `sprintable_send_chat_message` takes `blocks` (mock-based payload wiring, like test_5c29454b).

Red when: `blocks` is not forwarded top-level · a message with no content AND no blocks is sent · blocks alone (empty content) is refused · the answer does not say how many blocks the room drew · the tool's description does
not say, in its first line, that it sends progress / tables · a message without blocks changes (no `blocks` key · no `blocks_drawn`).
"""
from __future__ import annotations

import json
from unittest.mock import AsyncMock, patch

import pytest

from sprintable_mcp.tools import chat as chat_mod
from sprintable_mcp.tools.chat import SendChatInput, send_chat_message

_BLOCKS = [{"type": "header", "text": "Today"}, {"type": "progress", "items": [{"label": "a", "status": "done"}]}]


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.mark.anyio
async def test_blocks_are_forwarded_top_level_and_the_answer_says_how_many_were_drawn():
    args = SendChatInput(conversation_id="conv-1", blocks=_BLOCKS)  # no content: the server fills the summary
    reply = {"data": {"id": "m1", "content": "Today\n2 items", "blocks": _BLOCKS}}
    with patch.object(chat_mod.client, "post_full", new=AsyncMock(return_value=reply)) as m:
        result = await send_chat_message(args)
        _, kwargs = m.call_args
        assert kwargs["json"]["blocks"] == _BLOCKS and kwargs["json"]["content"] == ""
        body = json.loads(result[0].text)
        assert body["blocks_drawn"] == 2 and body["blocks"] == _BLOCKS


@pytest.mark.anyio
async def test_a_message_without_blocks_is_unchanged():
    args = SendChatInput(conversation_id="conv-1", content="hi")
    with patch.object(chat_mod.client, "post_full", new=AsyncMock(return_value={"data": {"id": "m1", "blocks": None}})) as m:
        result = await send_chat_message(args)
        _, kwargs = m.call_args
        assert "blocks" not in kwargs["json"]
        assert "blocks_drawn" not in json.loads(result[0].text)


@pytest.mark.anyio
async def test_neither_content_nor_blocks_is_not_sent():
    args = SendChatInput(conversation_id="conv-1")
    with patch.object(chat_mod.client, "post_full", new=AsyncMock(return_value={"data": {"id": "m1"}})) as m:
        result = await send_chat_message(args)
        assert not m.called and "Error" in result[0].text


@pytest.mark.anyio
async def test_the_first_line_of_the_description_says_progress_and_tables_go_by_blocks():
    from sprintable_mcp.server import _TOOL_DEFS

    desc = next(d for d in _TOOL_DEFS if d[0] == "sprintable_send_chat_message")[1]
    first = desc.split(". conversation_id")[0]
    assert "blocks" in first and "진행" in first and "표" in first, first
