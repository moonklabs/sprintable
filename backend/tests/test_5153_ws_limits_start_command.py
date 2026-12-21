"""[SID:5153 · before the flag is turned on · item 2] The container's start command sets the WebSocket size limits — and a frame over them closes
ONLY its own connection.

`backend/Dockerfile`'s CMD is read as it stands, its arguments are parsed by uvicorn's OWN command-line parser, and the resulting WebSocket settings
(`ws_max_size` · `ws_max_queue` · `ws_per_message_deflate`) run a real uvicorn server in this process with the real pipe route + registry and a stand-in
chat route (the real hub needs a database; the stand-in makes the same receive call). If the CMD line goes back to uvicorn's defaults (16 MiB · 32
queued) these tests are RED: a 1 MiB frame is then accepted.

What the numbers are measured from: backend/scripts/wp_ws_limits_measure.py (the results are in the PR that added this file). The bounds below are the
REQUIREMENTS, written here from the measurement, not copied from the CMD:
  · the biggest line a NORMAL client writes is 393,290 B (a 128 KiB message content of 4-byte characters, written by a client that escapes them as \\uXXXX;
    a line padded or escaped beyond what any normal encoder writes — every ASCII letter as \\u0061, blank padding — is refused, on purpose) — it must pass
  · the pipe's biggest message is 65,540 B (one outer record) — it must pass
  · a frame of 1 MiB or more must be refused: one address may hold 16 unauthenticated sockets, so 16 MiB is the most it can make the process hold at once
"""

import asyncio
import hashlib
import inspect
import json
import os
import re
import socket
import uuid
from pathlib import Path

import pytest
import uvicorn
import websockets
from fastapi import FastAPI, WebSocket, WebSocketDisconnect

from app.models.conversation import MESSAGE_CONTENT_MAX_BYTES
from app.routers import wp_pipe as route
from app.services import wp_pipe_registry as regmod

DOCKERFILE = Path(__file__).resolve().parents[1] / "Dockerfile"
MiB = 1 << 20
MUST_REFUSE_AT = 1 * MiB
WORST_NORMAL_CHAT_LINE = len(json.dumps({"content": "😀" * (MESSAGE_CONTENT_MAX_BYTES // 4), "conversation_id": str(uuid.uuid4())}).encode())
PIPE_BIGGEST_MESSAGE = regmod.MAX_MESSAGE


def cmd_arguments() -> list[str]:
    """the last CMD line of backend/Dockerfile — the exec form, a JSON array on one line."""
    lines = [ln for ln in DOCKERFILE.read_text().splitlines() if ln.startswith("CMD ")]
    assert lines, "backend/Dockerfile has no CMD line"
    cmd = json.loads(lines[-1][len("CMD "):])
    assert cmd[0] == "uvicorn", cmd
    return cmd[1:]


def ws_settings() -> dict:
    """what uvicorn's own parser makes of the CMD's arguments — only the WebSocket settings (the host · port · app are the test's own)."""
    from uvicorn.main import main as uvicorn_cli

    with uvicorn_cli.make_context("uvicorn", cmd_arguments(), auto_envvar_prefix=None) as ctx:  # no UVICORN_* environment variable can change it
        params = dict(ctx.params)
    wanted = set(inspect.signature(uvicorn.Config.__init__).parameters)
    return {k: v for k, v in params.items() if k.startswith("ws") and k in wanted and v is not None}


class Rig:
    def __init__(self, reg: regmod.PipeRegistry, port: int) -> None:
        self.reg, self.port = reg, port

    def offer(self):
        caps = {"a": os.urandom(32), "h": os.urandom(32)}
        pid = self.reg.offer(org_id="org1", member_id="member1", principals={"a": ("phone", "devA"), "h": ("computer", "devH")}, cap_hashes={r: hashlib.sha256(c).digest() for r, c in caps.items()})
        return pid, caps

    async def pair(self):
        pid, caps = self.offer()
        url = f"ws://127.0.0.1:{self.port}/wp/v1/pipe/{pid.hex()}"
        a = await websockets.connect(url, additional_headers={"Authorization": "Bearer org1:devA"}, max_size=None)
        h = await websockets.connect(url, additional_headers={"Authorization": "Bearer org1:devH"}, max_size=None)
        await a.send(caps["a"])
        await h.send(caps["h"])
        await asyncio.sleep(0.2)
        return a, h

    async def chat(self):
        return await websockets.connect(f"ws://127.0.0.1:{self.port}/ws/chat-standin", max_size=None)


@pytest.fixture
async def rig(monkeypatch):
    reg = regmod.PipeRegistry(quotas=regmod.NO_SLOT_QUOTAS)
    regmod.reset_registry_for_tests(reg)

    async def fake_credential(header):
        if not header or not header.lower().startswith("bearer "):
            return None
        org, _, dev = header[7:].partition(":")
        return (org, "computer" if dev == "devH" else "phone", dev) if dev else None

    monkeypatch.setattr(route, "_credential", fake_credential)
    app = FastAPI()
    app.include_router(route.router)

    @app.websocket("/ws/chat-standin")
    async def chat_standin(ws: WebSocket) -> None:  # the real hub's receive (ws_chat.py) is `await websocket.receive_text()`; the answer is the byte length
        await ws.accept()
        try:
            while True:
                raw = await ws.receive_text()
                await ws.send_text(str(len(raw.encode())))
        except WebSocketDisconnect:
            return

    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    sock.listen(64)
    server = uvicorn.Server(uvicorn.Config(app, log_level="error", lifespan="off", **ws_settings()))
    task = asyncio.create_task(server.serve(sockets=[sock]))
    while not server.started:
        await asyncio.sleep(0.01)
    yield Rig(reg, sock.getsockname()[1])
    await reg.aclose()
    server.should_exit = True
    try:
        await asyncio.wait_for(asyncio.shield(task), 3)
    except asyncio.TimeoutError:  # a client the test left open: the server may not wait for it
        server.force_exit = True
        await asyncio.wait_for(task, 10)
    regmod.reset_registry_for_tests(None)


async def closed_with(conn, limit: float = 10.0):
    """the close code the connection ends with (None if it is still open after `limit` seconds)."""
    try:
        await asyncio.wait_for(conn.recv(), limit)
    except websockets.ConnectionClosed as e:
        r = getattr(e, "rcvd", None)
        return r.code if r is not None else getattr(e, "code", None)
    except asyncio.TimeoutError:
        return None
    return "a message"


async def everything_still_flows(rig: Rig, pairs, chat) -> None:
    for a, h in pairs:
        await a.send(b"x" * 100)
        assert len(await asyncio.wait_for(h.recv(), 10)) == 100
    await chat.send("hi")
    assert await asyncio.wait_for(chat.recv(), 10) == "2"


def test_the_start_command_gives_the_limits_the_measurements_chose():
    s = ws_settings()
    assert s.get("ws_max_size") is not None, "the CMD does not set --ws-max-size: uvicorn's default (16 MiB) applies"
    assert s["ws_max_size"] >= int(WORST_NORMAL_CHAT_LINE * 1.25), (s, WORST_NORMAL_CHAT_LINE)  # room over the biggest normal chat line
    assert s["ws_max_size"] < MUST_REFUSE_AT, s
    assert s.get("ws_max_queue") is not None and s["ws_max_queue"] <= 8, s
    assert PIPE_BIGGEST_MESSAGE < s["ws_max_size"]  # the registry's own limit is the tighter one for a pipe


def test_the_requirement_numbers_are_the_measured_ones():
    assert PIPE_BIGGEST_MESSAGE == 65540
    assert MESSAGE_CONTENT_MAX_BYTES == 128 * 1024
    assert 393_000 < WORST_NORMAL_CHAT_LINE < 394_000, WORST_NORMAL_CHAT_LINE


async def test_the_biggest_normal_chat_line_and_the_biggest_pipe_message_pass(rig):
    chat = await rig.chat()
    line = json.dumps({"content": "😀" * (MESSAGE_CONTENT_MAX_BYTES // 4)})  # json.dumps escapes every emoji as 12 bytes
    assert len(line.encode()) > 380_000
    await chat.send(line)
    assert await asyncio.wait_for(chat.recv(), 10) == str(len(line.encode()))
    a, h = await rig.pair()
    await a.send(os.urandom(PIPE_BIGGEST_MESSAGE))
    assert len(await asyncio.wait_for(h.recv(), 10)) == PIPE_BIGGEST_MESSAGE
    for c in (chat, a, h):
        c.transport.abort()


async def test_a_chat_line_of_1_mib_closes_only_that_socket(rig):
    pairs = [await rig.pair() for _ in range(2)]
    ok = await rig.chat()
    over = await rig.chat()
    await over.send("y" * MUST_REFUSE_AT)
    assert await closed_with(over) == 1009
    await everything_still_flows(rig, pairs, ok)
    for a, h in pairs:
        a.transport.abort()
        h.transport.abort()
    ok.transport.abort()


async def test_a_pipe_frame_of_1_mib_closes_only_that_connection_and_the_others_keep_flowing(rig):
    pairs = [await rig.pair() for _ in range(2)]
    ok = await rig.chat()
    a, h = await rig.pair()  # the pair that gets the frame
    await a.send(os.urandom(MUST_REFUSE_AT))
    assert await closed_with(a) == 1009
    await everything_still_flows(rig, pairs, ok)
    for x, y in pairs:
        x.transport.abort()
        y.transport.abort()
    h.transport.abort()
    ok.transport.abort()


async def test_a_pipe_message_over_the_registry_limit_but_under_the_ws_limit_closes_that_pipe_only(rig):
    pairs = [await rig.pair() for _ in range(2)]
    ok = await rig.chat()
    a, h = await rig.pair()
    await a.send(os.urandom(PIPE_BIGGEST_MESSAGE + 1))
    assert await closed_with(a) is not None  # closed by the registry (its own limit), not left open
    assert await closed_with(h) is not None
    await everything_still_flows(rig, pairs, ok)
    for x, y in pairs:
        x.transport.abort()
        y.transport.abort()
    ok.transport.abort()


def test_the_cmd_line_is_one_json_array_with_the_flags_in_it():
    text = DOCKERFILE.read_text()
    assert re.search(r'^CMD \["uvicorn", "app\.main:app", .*"--ws-max-size", "\d+", "--ws-max-queue", "\d+"\]$', text, re.M), "CMD line is not the expected one-line array"


def test_the_start_command_names_the_protocol_that_refuses_compression_on_the_pipe_route():
    assert ws_settings().get("ws") == "app.core.ws_protocol:PipeAwareWebSocketProtocol", "the CMD does not select the pipe-aware WebSocket protocol (the pipe route would negotiate compression)"
    assert ws_settings().get("ws_per_message_deflate", True) is True  # every other route keeps uvicorn's default
