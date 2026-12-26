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


# ── story 5245 (AC3): move ONE line of a progress card without sending the card again ──


def test_patch_is_a_third_way_alone_and_its_entries_are_the_contract():
    one = {"block": 1, "item": 0, "status": "done"}
    assert UpdateChatMessageInput(conversation_id="c", message_id="m", patch=[one]).patch[0].status == "done"
    for kw in (
        {"patch": [one], "blocks": [{"type": "divider"}]},
        {"patch": [one], "preset": "progress_report", "values": {"title": "t"}},
        {"patch": [one], "values": {}},
        {"patch": []},
        {"patch": [{"block": 1, "item": 0}]},  # says nothing
        {"patch": [{"block": 1, "item": 0, "percent": 101}]},
        {"patch": [{"block": 1, "item": 0, "percent": True}]},
        {"patch": [{"block": 1, "item": 0, "status": "finished"}]},
        {"patch": [{"block": -1, "item": 0, "status": "done"}]},
        {"patch": [{"block": 1, "item": 0, "label": "a new label"}]},  # (nothing but status · percent · detail of a line)
        {"patch": [{"block": 1, "item": 0, "status": "done", "project_id": "p"}]},  # (the tool-level `project_id` is not a word of an ENTRY: the server refuses it, so the tool does first)
        {"patch": [{"block": 1, "item": 0, "status": "done"}] * 21},  # (the advertised maximum)
        {"patch": []},  # (the advertised minimum: the schema the client reads says at least one, so the validator must say the same)
        {"patch": [one], "blocks": []},  # (an EMPTY list / name is still «also sent»: it would be left out of the payload and the patch applied)
        {"patch": [one], "preset": ""},
        {"patch": [one], "values": {}},
    ):
        with pytest.raises(ValidationError):
            UpdateChatMessageInput(conversation_id="c", message_id="m", **kw)


@pytest.mark.anyio
async def test_a_patch_goes_to_the_patch_route_as_given_and_nothing_else_rides_with_it():
    reply = {"id": "m1", "blocks": [{"type": "progress", "items": [{"label": "a", "status": "done", "percent": 100}]}], "preset": None, "updated": {"n": 3, "at": "2026-12-25T00:00:00+00:00"}}
    with patch.object(chat_mod.client, "patch", new=AsyncMock(return_value=dict(reply))) as m:
        result = await update_chat_message(UpdateChatMessageInput(
            conversation_id="c1", message_id="m1", patch=[{"block": 0, "item": 0, "status": "done", "percent": 100}, {"block": 0, "item": 1, "detail": "x"}]))
        assert m.call_args.args[0] == "/api/v2/conversations/c1/messages/m1"
        assert m.call_args.kwargs["json"] == {"patch": [{"block": 0, "item": 0, "status": "done", "percent": 100}, {"block": 0, "item": 1, "detail": "x"}]}  # (no `blocks` · `preset` · empty keys)
        assert json.loads(result[0].text)["updated"]["n"] == 3


def test_the_tool_text_tells_an_agent_it_may_move_one_line_by_patch():
    from sprintable_mcp.server import _TOOL_DEFS

    desc = next(d for d in _TOOL_DEFS if d[0] == "sprintable_update_chat_message")[1]
    for word in ("patch", "한 줄", "block", "item", "status", "percent"):
        assert word in desc, word
    assert "patch" in (update_chat_message.__doc__ or "")
    field = UpdateChatMessageInput.model_fields["patch"].description or ""
    assert "한 줄" in field and "0부터" in field and "20" in field



def test_the_schema_a_client_reads_says_what_the_validator_enforces_for_patch():
    """A client builds its call from the JSON schema: «at least one entry, at most 20» must be IN the schema, not only in the validator behind it."""
    one_of = UpdateChatMessageInput.model_json_schema()["properties"]["patch"]["anyOf"]
    array = next(b for b in one_of if b.get("type") == "array")
    assert (array["minItems"], array["maxItems"]) == (1, 20)
    entry = UpdateChatMessageInput.model_json_schema()["$defs"]["ProgressItemPatchInput"]
    assert entry["additionalProperties"] is False and "project_id" not in entry["properties"]


def test_the_schema_of_one_patch_entry_says_it_needs_a_change_field_that_is_not_null():
    """An entry with only `block` and `item` is refused by the validator («status · percent · detail 중 하나»); the schema must say so too, or a client builds a call that can only fail."""
    entry = UpdateChatMessageInput.model_json_schema()["$defs"]["ProgressItemPatchInput"]
    needs = {tuple(b["required"]): b["properties"] for b in entry["anyOf"]}
    assert set(needs) == {("status",), ("percent",), ("detail",)}
    assert needs[("status",)]["status"] == {"type": "string"}
    assert needs[("percent",)]["percent"] == {"type": "integer"}
    assert needs[("detail",)]["detail"] == {"type": "string"}
    for bare in ({"block": 0, "item": 0}, {"block": 0, "item": 0, "status": None}):
        with pytest.raises(ValueError):
            UpdateChatMessageInput(conversation_id="c", message_id="m", patch=[bare])
