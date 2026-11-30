"""story 5064 (K4) — the MCP side of the organisation's own forms: an agent HEARS that its form went out as words, and the tools say that organisation forms exist.

Red when: the answer of `sprintable_send_chat_message` loses the server's `preset_degraded` (a form that could no longer be spread sent as words — the sender would never learn why) · a send without it grows the key ·
the tool texts stop saying that organisation forms are `org.<name>` / that a broken one is marked / that one is told when it was degraded.
"""
from __future__ import annotations

import json
from unittest.mock import AsyncMock, patch

import pytest

from sprintable_mcp.tools import chat as chat_mod
from sprintable_mcp.tools.chat import ListChatPresetsInput, SendChatInput, UpdateChatMessageInput, list_chat_presets, send_chat_message, update_chat_message


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.mark.anyio
async def test_the_sender_hears_preset_degraded_and_a_normal_send_has_no_such_key():
    args = SendChatInput(conversation_id="conv-1", preset="org.release_note", values={"title": "v1"})
    degraded = {"data": {"id": "m1", "content": "v1", "blocks": [{"type": "header", "text": "v1"}]}, "preset_degraded": {"reason": "block 3 (map) is no longer supported"}}
    with patch.object(chat_mod.client, "post_full", new=AsyncMock(return_value=degraded)):
        out = json.loads((await send_chat_message(args))[0].text)
    assert out["preset_degraded"] == {"reason": "block 3 (map) is no longer supported"}
    with patch.object(chat_mod.client, "post_full", new=AsyncMock(return_value={"data": {"id": "m2", "content": "hi"}})):
        out2 = json.loads((await send_chat_message(SendChatInput(conversation_id="conv-1", content="hi")))[0].text)
    assert "preset_degraded" not in out2


@pytest.mark.anyio
async def test_the_list_answer_keeps_the_organisation_forms_and_their_broken_mark():
    raw = [{"name": "progress_report", "source": "builtin"}, {"name": "org.release_note", "source": "org", "broken": True, "broken_reason": "block 3 (map) is no longer supported"}]
    with patch.object(chat_mod.client, "get", new=AsyncMock(return_value=raw)):
        out = json.loads((await list_chat_presets(ListChatPresetsInput()))[0].text)
    assert out[0]["source"] == "builtin"
    assert out[1]["name"] == "org.release_note" and out[1]["source"] == "org" and out[1]["broken"] is True and out[1]["broken_reason"]


@pytest.mark.anyio
async def test_an_update_hears_preset_degraded_too():
    args = UpdateChatMessageInput(conversation_id="conv-1", message_id="m1", preset="org.release_note", values={"title": "v2"})
    body = {"id": "m1", "blocks": [{"type": "header", "text": "v2"}], "preset": "org.release_note", "preset_degraded": {"reason": "block 3 (map) is no longer supported"}}
    with patch.object(chat_mod.client, "patch", new=AsyncMock(return_value=body)):
        out = json.loads((await update_chat_message(args))[0].text)
    assert out["preset_degraded"] == {"reason": "block 3 (map) is no longer supported"}
    assert out["blocks_drawn"] == 1


def test_the_tool_texts_tell_an_agent_that_organisation_forms_exist_and_what_a_broken_one_does():
    import sprintable_mcp.server as srv

    send_desc = SendChatInput.model_fields["preset"].description or ""
    upd_desc = UpdateChatMessageInput.model_fields["preset"].description or ""
    for text in (send_desc, upd_desc):
        assert "org." in text and "preset_degraded" in text, text
    assert "org." in (list_chat_presets.__doc__ or "") and "broken" in (list_chat_presets.__doc__ or "")
    entry = next(t for t in srv._TOOL_DEFS if t[0] == "sprintable_list_chat_presets")
    assert "org." in entry[1] and "broken" in entry[1], entry[1]
