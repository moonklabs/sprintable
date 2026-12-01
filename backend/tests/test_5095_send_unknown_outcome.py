"""story 5095 — a send whose answer never came back must not be told as an empty «UNKNOWN».
Measured on dev 12-01: `sprintable_send_chat_message` answered `Error: {"code": "UNKNOWN", "message": ""}` while the server HAD saved the message; the agent believed the error, sent it again, and the room held it twice.
Cause (read + reproduced): `err()` put `str(exc)` into the message — an httpx transport exception (read timeout · connection gone · …) has no text. Now an exception with no text is told by its CLASS NAME (logged too), and a send whose request WAS made but
whose answer did not come back says «the server may have saved it — read the room's latest messages before sending again». An answer the server DID give (an error status) and a failure before the request (validation) say nothing of the kind.
Pure text rules + mocks, no database; each case goes red when the change is taken out."""
from __future__ import annotations

import json
import logging
from unittest.mock import AsyncMock, patch

import httpx
import pytest

from sprintable_mcp.api_client import SprintableApiError
from sprintable_mcp.response import err
from sprintable_mcp.tools import chat as chat_mod
from sprintable_mcp.tools.chat import SendChatInput, send_chat_message


@pytest.fixture
def anyio_backend():
    return "asyncio"


def _payload(result) -> dict:
    return json.loads(result[0].text.split("\n", 1)[1])


@pytest.mark.parametrize("exc", [
    httpx.ReadTimeout(""), httpx.ConnectTimeout(""), httpx.WriteTimeout(""), httpx.PoolTimeout(""), httpx.RemoteProtocolError(""), httpx.ReadError(""), TimeoutError(),
])
def test_an_exception_with_no_text_is_told_by_its_class_name_never_by_an_empty_message(exc):
    result = err(exc)
    p = _payload(result)
    assert p["code"] == "UNKNOWN"
    assert p["message"] == type(exc).__name__ and p["message"] != ""
    assert result[0].text.startswith(f"Error: {type(exc).__name__}\n")  # (the first line a fleet parser reads)


def test_an_exception_with_text_and_an_api_error_are_unchanged():
    assert _payload(err(ValueError("content is empty")))["message"] == "content is empty"
    assert err(ValueError("content is empty"))[0].text.startswith("Error: content is empty\n")
    api = SprintableApiError(409, "already there", {"detail": "x"}, code="CONFLICT")
    p = _payload(err(api))
    assert p["code"] == "CONFLICT" and p["message"] == "already there"


def test_a_text_less_exception_is_logged_by_its_class_name_and_one_with_text_is_not_logged_at_all(caplog):
    with caplog.at_level(logging.WARNING, logger="sprintable_mcp.response"):
        err(httpx.ReadTimeout(""))
        err(ValueError("a plain bad argument"))  # (story 5095 review: every validation error must not become a warning)
    logged = [r.getMessage() for r in caplog.records]
    assert len(logged) == 1 and "ReadTimeout" in logged[0]


def test_the_text_of_an_exception_is_never_logged(caplog):
    secret = httpx.ReadTimeout("https://secret.example/path?key=sk_live_abc")
    secret.mcp_hint = None  # (it has text, so nothing is logged by err() — and what a caller logs is the class name only: see the send test)
    with caplog.at_level(logging.WARNING):
        err(secret)
    assert "sk_live_abc" not in " ".join(r.getMessage() for r in caplog.records)


def test_a_hint_the_caller_hung_on_the_exception_is_carried_in_the_json_block():
    hinted = httpx.ReadTimeout("")
    hinted.mcp_hint = "do this now"
    assert _payload(err(hinted))["hint"] == "do this now"
    assert "hint" not in _payload(err(httpx.ReadTimeout("")))


@pytest.mark.anyio
@pytest.mark.parametrize("exc", [httpx.ReadTimeout(""), httpx.RemoteProtocolError(""), httpx.ConnectTimeout("")])
async def test_a_send_whose_request_was_made_and_whose_answer_did_not_come_back_says_the_message_may_be_saved(exc, caplog):
    args = SendChatInput(conversation_id="conv-1", content="hi")
    with patch.object(chat_mod.client, "post_full", new=AsyncMock(side_effect=exc)) as m, caplog.at_level(logging.WARNING, logger="sprintable_mcp.tools.chat"):
        result = await send_chat_message(args)
    assert m.await_count == 1
    p = _payload(result)
    assert p["message"] == type(exc).__name__
    assert "이미 저장했을 수 있어요" in p["hint"] and "sprintable_list_chat_messages" in p["hint"]
    logged = [r.getMessage() for r in caplog.records]
    assert any(type(exc).__name__ in r.getMessage() and "may be saved" in r.getMessage() for r in caplog.records)
    assert len(logged) == 1, logged  # (one line for one failure — not one from err() and one from the send)
    assert "sk_live" not in " ".join(logged)


@pytest.mark.anyio
async def test_an_answer_the_server_gave_is_not_told_as_unknown():
    args = SendChatInput(conversation_id="conv-1", content="hi")
    refused = SprintableApiError(403, "Not a participant", {"detail": "Not a participant"}, code="FORBIDDEN")
    with patch.object(chat_mod.client, "post_full", new=AsyncMock(side_effect=refused)):
        p = _payload(await send_chat_message(args))
    assert p["code"] == "FORBIDDEN" and "hint" not in p


@pytest.mark.anyio
async def test_a_failure_before_the_request_is_not_told_as_unknown_either():
    args = SendChatInput(conversation_id="conv-1")  # nothing to send: refused before any request
    with patch.object(chat_mod.client, "post_full", new=AsyncMock(return_value={"data": {"id": "m1"}})) as m:
        result = await send_chat_message(args)
    assert m.await_count == 0
    assert "hint" not in _payload(result)


@pytest.mark.anyio
async def test_a_send_that_worked_is_unchanged():
    args = SendChatInput(conversation_id="conv-1", content="hi")
    with patch.object(chat_mod.client, "post_full", new=AsyncMock(return_value={"data": {"id": "m1", "content": "hi"}})):
        result = await send_chat_message(args)
    assert json.loads(result[0].text)["id"] == "m1"


@pytest.mark.anyio
async def test_a_reply_is_checked_on_the_message_it_answers_not_in_the_rooms_latest_list():
    args = SendChatInput(conversation_id="conv-1", content="hi", reply_thread_id="m-root")
    with patch.object(chat_mod.client, "post_full", new=AsyncMock(side_effect=httpx.ReadTimeout(""))):
        p = _payload(await send_chat_message(args))
    assert "이미 저장했을 수 있어요" in p["hint"] and "sprintable_get_chat_message" in p["hint"] and "reply_count" in p["hint"]
    assert "sprintable_list_chat_messages" not in p["hint"]


@pytest.mark.anyio
async def test_a_path_refused_before_any_request_is_not_told_as_unknown():
    from sprintable_mcp.api_client import UnsafeRequestPath

    args = SendChatInput(conversation_id="conv-1", content="hi")
    with patch.object(chat_mod.client, "post_full", new=AsyncMock(side_effect=UnsafeRequestPath("/api/v2/conversations/../messages"))):
        p = _payload(await send_chat_message(args))
    assert "hint" not in p
