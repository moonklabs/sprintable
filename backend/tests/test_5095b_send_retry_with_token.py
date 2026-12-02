"""story 5095 (B) — the MCP side: a token per send, and ONE more send of it when the answer did not come back — only against a server that said it takes an agent's token, and only inside the budget.
Pure mocks, no database. Each case goes red when the change is taken out."""
from __future__ import annotations

import asyncio
import json
import re
from unittest.mock import AsyncMock, patch

import httpx
import pytest

from sprintable_mcp.api_client import SprintableApiError, SprintableClient
from sprintable_mcp.tools import chat as chat_mod
from sprintable_mcp.tools.chat import SendChatInput, send_chat_message

_NONCE_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")  # the server's own pattern (SendMessageRequest.client_nonce)


@pytest.fixture
def anyio_backend():
    return "asyncio"


def _p(result) -> dict:
    return json.loads(result[0].text.split("\n", 1)[1]) if result[0].text.startswith("Error") else json.loads(result[0].text)


def _args():
    return SendChatInput(conversation_id="conv-1", content="hi")


def _clock(*values: float):
    """a monotonic clock that gives these values in turn and then keeps the last one (an exhausted iterator would raise inside asyncio and hide a second send that never ran)"""
    seq = list(values)

    def _now() -> float:
        return seq.pop(0) if len(seq) > 1 else seq[0]

    return _now


def _server(says: bool):
    return patch.object(SprintableClient, "_server_agent_send_nonce", says)


OK = {"data": {"id": "m1", "conversation_id": "conv-1", "content": "hi"}}


async def test_a_server_that_did_not_say_it_takes_a_token_gets_none_and_no_second_send():
    post = AsyncMock(side_effect=httpx.ReadTimeout(""))
    with _server(False), patch.object(chat_mod.client, "post_full", post):
        p = _p(await send_chat_message(_args()))
    assert post.await_count == 1 and "client_nonce" not in post.await_args.kwargs["json"]
    assert "이미 저장했을 수 있어요" in p["hint"]


async def test_a_lost_answer_is_sent_once_more_with_the_same_token_and_the_second_answer_is_the_answer():
    post = AsyncMock(side_effect=[httpx.ReadTimeout(""), OK])
    with _server(True), patch.object(chat_mod.client, "post_full", post):
        result = await send_chat_message(_args())
    assert post.await_count == 2
    first, second = (c.kwargs["json"] for c in post.await_args_list)
    assert first["client_nonce"] == second["client_nonce"] and _NONCE_RE.match(first["client_nonce"])
    assert first == second
    assert not result[0].text.startswith("Error") and json.loads(result[0].text)["id"] == "m1"


async def test_each_send_has_its_own_token():
    post = AsyncMock(return_value=OK)
    with _server(True), patch.object(chat_mod.client, "post_full", post):
        await send_chat_message(_args())
        await send_chat_message(_args())
    tokens = [c.kwargs["json"]["client_nonce"] for c in post.await_args_list]
    assert len(tokens) == 2 and tokens[0] != tokens[1]


async def test_a_send_that_worked_is_sent_once():
    post = AsyncMock(return_value=OK)
    with _server(True), patch.object(chat_mod.client, "post_full", post):
        await send_chat_message(_args())
    assert post.await_count == 1


async def test_two_failures_end_in_the_honest_error_with_its_hint_after_exactly_two_sends():
    post = AsyncMock(side_effect=[httpx.ReadTimeout(""), httpx.RemoteProtocolError("")])
    with _server(True), patch.object(chat_mod.client, "post_full", post):
        p = _p(await send_chat_message(_args()))
    assert post.await_count == 2
    assert p["message"] == "RemoteProtocolError" and "이미 저장했을 수 있어요" in p["hint"]


@pytest.mark.parametrize("first", [
    httpx.ConnectError(""), httpx.ConnectTimeout(""), httpx.PoolTimeout(""),   # the request never went out
    SprintableApiError(403, "FORBIDDEN: no", {"error": {"code": "FORBIDDEN"}}, code="FORBIDDEN"),   # the app judged it
    SprintableApiError(423, "CIRCUIT_BREAKER_OPEN: paused", {"detail": {"code": "CIRCUIT_BREAKER_OPEN"}}, code="CIRCUIT_BREAKER_OPEN"),
    SprintableApiError(500, "HTTP_500: event dispatch failed", {"error": {"code": "HTTP_500"}}, code="HTTP_500"),   # before the commit
])
async def test_a_failure_that_is_not_an_unknown_outcome_is_never_sent_again(first):
    post = AsyncMock(side_effect=first)
    with _server(True), patch.object(chat_mod.client, "post_full", post):
        await send_chat_message(_args())
    assert post.await_count == 1


@pytest.mark.parametrize("first", [
    httpx.ReadTimeout(""), httpx.RemoteProtocolError(""), httpx.ReadError(""),
    SprintableApiError(502, "Sprintable API 502", "", code=None),                                                    # the front's answer
    SprintableApiError(500, "INTERNAL_ERROR: x", {"error": {"code": "INTERNAL_ERROR"}}, code="INTERNAL_ERROR"),    # may be after the commit
])
async def test_an_unknown_outcome_is_sent_once_more(first):
    post = AsyncMock(side_effect=[first, OK])
    with _server(True), patch.object(chat_mod.client, "post_full", post):
        await send_chat_message(_args())
    assert post.await_count == 2


async def test_the_second_send_gets_only_what_is_left_of_the_budget():
    seen: list[float] = []
    real_wait_for = asyncio.wait_for

    async def _spy(coro, timeout):
        seen.append(timeout)
        return await real_wait_for(coro, timeout)

    clock = _clock(100.0, 130.0)  # the first try began at 100 and failed at 130 → 25 s of 55 s left
    post = AsyncMock(side_effect=[httpx.ReadTimeout(""), OK])
    with _server(True), patch.object(chat_mod.client, "post_full", post), patch.object(chat_mod.asyncio, "wait_for", _spy), patch.object(chat_mod.time, "monotonic", clock):
        await send_chat_message(_args())
    assert len(seen) == 1 and seen[0] == pytest.approx(25.0)


async def test_less_than_five_seconds_left_means_no_second_send():
    clock = _clock(100.0, 152.0)  # 52 s used → 3 s left
    post = AsyncMock(side_effect=httpx.ReadTimeout(""))
    with _server(True), patch.object(chat_mod.client, "post_full", post), patch.object(chat_mod.time, "monotonic", clock):
        p = _p(await send_chat_message(_args()))
    assert post.await_count == 1 and "이미 저장했을 수 있어요" in p["hint"]


async def test_a_second_send_that_outlasts_the_rest_of_the_budget_is_cut_and_told_honestly():
    async def _slow(*a, **k):
        await asyncio.sleep(5)

    calls = {"n": 0}

    async def _post(path, json=None):
        calls["n"] += 1
        if calls["n"] == 1:
            raise httpx.ReadTimeout("")
        await asyncio.sleep(5)

    with _server(True), patch.object(chat_mod.client, "post_full", _post), patch.object(chat_mod, "SEND_TOTAL_BUDGET_S", 0.3), patch.object(chat_mod, "SEND_MIN_RETRY_S", 0.01):
        p = _p(await send_chat_message(_args()))
    assert calls["n"] == 2 and p["message"] == "TimeoutError" and "이미 저장했을 수 있어요" in p["hint"]


# ── the capability: read from /auth/me, only an explicit true counts ───────────────────────────

@pytest.mark.parametrize("answer,expected", [({"agent_send_nonce": True}, True), ({}, False), ({"agent_send_nonce": "true"}, False), ({"agent_send_nonce": False}, False), ({"agent_send_nonce": 1}, False)])
async def test_the_client_reads_the_capability_from_auth_me_and_only_an_explicit_true_counts(answer, expected):
    c = SprintableClient()
    c._base_url, c._api_key = "http://x", "k"
    with patch.object(SprintableClient, "_auth_me", AsyncMock(return_value={"member_id": "m", "org_id": "o", **answer})):
        await c.resolve_auth_context()
    assert c.agent_send_nonce is expected


async def test_a_client_that_has_not_read_it_says_no():
    assert SprintableClient().agent_send_nonce is False


def test_the_server_says_it_by_default_in_its_auth_me_answer():
    from app.routers.auth import AuthMeResponse

    assert AuthMeResponse.model_fields["agent_send_nonce"].default is True


@pytest.mark.parametrize("answer,expected", [({"agent_send_nonce": True}, True), ({}, False), ({"agent_send_nonce": "true"}, False), ({"agent_send_nonce": 1}, False)])
async def test_the_per_key_http_check_reads_the_capability_too(answer, expected):
    c = SprintableClient()
    key = f"k-{expected}-{id(answer)}-{answer}"
    with patch.object(SprintableClient, "_auth_me", AsyncMock(return_value={"member_id": "m", "org_id": "o", **answer})):
        await c.ensure_auth_context(key)
    assert c.agent_send_nonce is expected
