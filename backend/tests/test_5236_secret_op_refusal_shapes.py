"""[SID:5236] the refusals of the agent-key rules, as the server's error envelope really answers them: `contracts/secret-op-refusal-shapes-v1.json`.

The connected-window keys screen reads these answers, and its tests take the SAME file for the answers they fake — so a screen test can no longer invent a shape the server never sends (the first real walk, 12-28:
the tests faked `code = the word`, the server answers `code = FORBIDDEN` with the word in `message`, and the screen kept waiting on the wrong field). This test is the server's side: it runs the real exception
handler over the real exceptions the key rules raise and compares the answer, word for word, with the file. RED when the server's answer changes (the file must then change, and with it the screen's tests) or when the file
changes without the server.

No database: the handler and the rule's own exceptions are called directly.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest
from starlette.requests import Request

from app.main import http_exception_handler
from app.services import gateway_agent_keys as gak
from app.services import gateway_secret_op as gso

CONTRACT = Path(__file__).resolve().parents[2] / "contracts" / "secret-op-refusal-shapes-v1.json"
SHAPES = json.loads(CONTRACT.read_text(encoding="utf8"))["shapes"]
pytestmark = pytest.mark.anyio


@pytest.fixture
def anyio_backend():
    return "asyncio"


def _request() -> Request:
    return Request({"type": "http", "method": "POST", "path": "/api/v2/agents/x/api-keys", "headers": [], "query_string": b""})


async def _answer(exc) -> tuple[int, dict]:
    r = await http_exception_handler(_request(), exc)
    return r.status_code, json.loads(r.body)


def test_the_file_names_exactly_the_words_the_rules_have():
    assert set(SHAPES) == {"needs_approval", "not_authorized", "forbidden", "rate_limited"}
    assert SHAPES["needs_approval"]["error"]["code"] == gso.NEEDS_APPROVAL
    for name, word in (("not_authorized", gso.NOT_AUTHORIZED), ("forbidden", gso.FORBIDDEN), ("rate_limited", gso.RATE_LIMITED)):
        assert SHAPES[name]["error"]["message"] == word, name


async def test_a_plain_refusal_is_the_status_generic_code_with_the_word_in_the_message():
    for name, word, status in (("not_authorized", gso.NOT_AUTHORIZED, 403), ("forbidden", gso.FORBIDDEN, 403), ("rate_limited", gso.RATE_LIMITED, 429)):
        got_status, body = await _answer(gak._word(gso.SecretOpError(word, status)))
        assert (got_status, body["error"]) == (SHAPES[name]["status"], SHAPES[name]["error"]), name
        assert body["data"] is None and body["meta"] is None


async def test_round_one_carries_its_word_as_the_code_with_the_handle_and_the_number():
    status, body = await _answer(gak.needs_approval("h" * 22, "4821"))
    want = SHAPES["needs_approval"]
    assert status == want["status"]
    assert set(body["error"]) == set(want["error"])
    assert (body["error"]["code"], body["error"]["message"]) == (want["error"]["code"], want["error"]["message"])
    assert (body["error"]["request_handle"], body["error"]["confirm_code"]) == ("h" * 22, "4821")
