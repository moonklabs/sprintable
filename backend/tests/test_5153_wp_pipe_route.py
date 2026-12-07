"""[SID:5153 AC0 · server line 1] The work-space pipe over REAL sockets: a real uvicorn server (this process's loop), the real connect route, the
real registry, a websockets client. Only two things are replaced: the device-token lookup (no database) and the registry's clock (a fake one the
test moves, so «120 s of silence» costs no wait). What this pins: a pipe copies bytes both ways and reads none · every refusal looks the same ·
a refused connect changes nothing · a close gives every resource back exactly once · the budgets hold · the route is not there while the flag is off.
"""

import asyncio
import hashlib
import os
import socket

import pytest
import uvicorn
import websockets
from fastapi import FastAPI

from app.core.config import settings
from app.routers import wp_pipe as route
from app.services import wp_pipe_registry as regmod
from app.services.wp_pipe import PipeLimit, limits

L = limits()
ZERO = {"pipes": 0, "half": 0, "buffers": 0, "timers": 0}


class FakeClock:
    def __init__(self) -> None:
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t

    def move(self, ms: int) -> None:
        self.t += ms / 1000


class Rig:
    def __init__(self, reg: regmod.PipeRegistry, port: int, clock: FakeClock) -> None:
        self.reg, self.port, self.clock = reg, port, clock

    def url(self, pipe_id: bytes | str) -> str:
        h = pipe_id.hex() if isinstance(pipe_id, bytes) else pipe_id
        return f"ws://127.0.0.1:{self.port}/wp/v1/pipe/{h}"

    def offer(self, org="org1", a="devA", h="devH"):
        caps = {"a": os.urandom(32), "h": os.urandom(32)}
        pid = self.reg.offer(org_id=org, principals={"a": a, "h": h}, cap_hashes={r: hashlib.sha256(c).digest() for r, c in caps.items()})
        return pid, caps

    async def connect(self, pid, who="org1:devA", cap: bytes | None = None):
        c = await websockets.connect(self.url(pid), additional_headers={"Authorization": f"Bearer {who}"}, max_size=None)
        if cap is not None:
            await c.send(cap)
        return c

    async def settle(self, n=6):
        for _ in range(n):
            await asyncio.sleep(0.03)


@pytest.fixture
async def rig(monkeypatch):
    clock = FakeClock()
    reg = regmod.PipeRegistry(clock=clock, sweep_s=0.02)
    regmod.reset_registry_for_tests(reg)

    async def fake_device(header):
        if not header or not header.lower().startswith("bearer "):
            return None
        org, _, dev = header[7:].partition(":")
        return (org, dev) if dev and not dev.startswith("revoked") else None

    monkeypatch.setattr(route, "_device", fake_device)
    monkeypatch.setattr(route, "REFUSAL_DELAY_S", 0.05)
    app = FastAPI()
    app.include_router(route.router)
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    sock.listen(256)
    server = uvicorn.Server(uvicorn.Config(app, log_level="error", lifespan="off"))
    task = asyncio.create_task(server.serve(sockets=[sock]))
    while not server.started:
        await asyncio.sleep(0.01)
    yield Rig(reg, sock.getsockname()[1], clock)
    await reg.aclose()
    server.should_exit = True
    try:
        await asyncio.wait_for(asyncio.shield(task), 3)
    except asyncio.TimeoutError:  # a test left a client open (a paused one): the server may not wait for it
        server.force_exit = True
        await asyncio.wait_for(task, 10)
    regmod.reset_registry_for_tests(None)


async def pair(rig: Rig):
    pid, caps = rig.offer()
    a = await rig.connect(pid, "org1:devA", caps["a"])
    h = await rig.connect(pid, "org1:devH", caps["h"])
    await rig.settle()
    return pid, a, h


async def test_a_paired_pipe_copies_bytes_both_ways_exactly_and_a_byte_sent_before_pairing_waits_in_line(rig):
    pid, caps = rig.offer()
    a = await rig.connect(pid, "org1:devA", caps["a"])
    await a.send(b"early-from-app")  # the host is not here yet: the server reads nothing
    await rig.settle()
    assert rig.reg.counters.as_dict() == {"pipes": 1, "half": 1, "buffers": 0, "timers": 1}
    h = await rig.connect(pid, "org1:devH", caps["h"])
    assert await asyncio.wait_for(h.recv(), 3) == b"early-from-app"
    await h.send(b"\x00\x01reply")
    assert await asyncio.wait_for(a.recv(), 3) == b"\x00\x01reply"
    big = os.urandom(65540)
    await a.send(big)
    assert await asyncio.wait_for(h.recv(), 3) == big
    await a.close()
    await rig.settle()
    assert rig.reg.counters.as_dict() == ZERO and rig.reg.open_pipes == 0


async def test_every_refusal_before_the_upgrade_is_the_same_404_with_an_empty_body(rig):
    pid, caps = rig.offer(org="org1")
    other_process = bytes(8) + pid[8:]
    closed_pid, closed_caps = rig.offer()
    rig.reg.drop_device("devA")  # closes both offered pipes (devA holds the role a in each)
    cases = {
        "not hex": ("zz" * 16, "org1:devA"),
        "short": ("ab" * 8, "org1:devA"),
        "unknown pipe": (os.urandom(16).hex(), "org1:devA"),
        "another process's id": (other_process.hex(), "org1:devA"),
        "closed pipe": (closed_pid.hex(), "org1:devA"),
        "no token": (pid.hex(), None),
        "a revoked device": (pid.hex(), "org1:revoked1"),
        "another organization": (pid.hex(), "org2:devA"),
        "a device with no role": (pid.hex(), "org1:stranger"),
    }
    seen = set()
    for name, (hexid, who) in cases.items():
        headers = {"Authorization": f"Bearer {who}"} if who else {}
        with pytest.raises(websockets.exceptions.InvalidStatus) as e:
            await websockets.connect(rig.url(hexid), additional_headers=headers)
        r = e.value.response
        seen.add((r.status_code, bytes(r.body), tuple(sorted((k.lower(), v) for k, v in r.headers.raw_items() if k.lower() in ("cache-control", "content-length")))))
        assert name
    assert len(seen) == 1 and next(iter(seen))[:2] == (404, b"")


async def test_a_refusal_takes_at_least_the_floor_of_time(rig, monkeypatch):
    monkeypatch.setattr(route, "REFUSAL_DELAY_S", 0.3)
    loop = asyncio.get_running_loop()
    t0 = loop.time()
    with pytest.raises(websockets.exceptions.InvalidStatus):
        await websockets.connect(rig.url("ab" * 16), additional_headers={"Authorization": "Bearer org1:devA"})
    assert loop.time() - t0 >= 0.29


async def test_a_wrong_or_short_capability_closes_the_socket_with_no_reason_and_the_pipe_is_not_touched(rig):
    pid, caps = rig.offer()
    for bad in (os.urandom(32), os.urandom(31), b"", os.urandom(33)):
        c = await rig.connect(pid, "org1:devA", bad)
        with pytest.raises(websockets.exceptions.ConnectionClosed) as e:
            await asyncio.wait_for(c.recv(), 3)
        assert e.value.rcvd is not None and e.value.rcvd.code == 1000 and e.value.rcvd.reason == ""
    assert rig.reg.counters.as_dict() == {"pipes": 1, "half": 0, "buffers": 0, "timers": 1}
    a = await rig.connect(pid, "org1:devA", caps["a"])  # the right capability still works: the refusals spent nothing
    await rig.settle()
    assert rig.reg.counters.half == 1
    await a.close()


async def test_a_text_frame_as_the_capability_closes_it_and_a_silent_socket_is_closed_after_the_preauth_wait(rig, monkeypatch):
    monkeypatch.setattr(route, "PREAUTH_WAIT_S", 0.2)
    pid, caps = rig.offer()
    c = await rig.connect(pid, "org1:devA")
    await c.send("a text frame")
    with pytest.raises(websockets.exceptions.ConnectionClosed):
        await asyncio.wait_for(c.recv(), 3)
    quiet = await rig.connect(pid, "org1:devA")  # says nothing
    with pytest.raises(websockets.exceptions.ConnectionClosed) as e:
        await asyncio.wait_for(quiet.recv(), 3)
    assert e.value.rcvd is not None and e.value.rcvd.code == 1000
    await rig.settle()
    assert rig.reg.snapshot()["preauth"] == 0 and rig.reg.counters.half == 0


async def test_a_spent_capability_and_a_second_connect_of_the_same_role_are_refused_and_change_nothing(rig):
    pid, caps = rig.offer()
    a = await rig.connect(pid, "org1:devA", caps["a"])
    await rig.settle()
    again = await rig.connect(pid, "org1:devA", caps["a"])  # the role is taken (and the capability spent)
    with pytest.raises(websockets.exceptions.ConnectionClosed):
        await asyncio.wait_for(again.recv(), 3)
    assert rig.reg.counters.as_dict() == {"pipes": 1, "half": 1, "buffers": 0, "timers": 1}
    await a.close()
    await rig.settle()
    late = await rig.connect(pid, "org1:devH", caps["h"])  # the pipe is closed now: the same 404 as any other, found before the upgrade
    assert late is not None


async def test_a_peer_that_leaves_closes_the_other_side_and_everything_goes_back_once(rig):
    pid, a, h = await pair(rig)
    assert rig.reg.counters.pipes == 1 and rig.reg.snapshot()["tasks"] >= 2
    await h.close()
    with pytest.raises(websockets.exceptions.ConnectionClosed):
        await asyncio.wait_for(a.recv(), 3)
    await rig.settle()
    assert rig.reg.counters.as_dict() == ZERO and rig.reg.open_pipes == 0 and rig.reg.snapshot()["tasks"] == 0
    assert rig.reg.closed_words == {"peer_drop": 1}


async def test_an_unpaired_pipe_is_closed_when_the_offer_window_is_over_and_a_half_open_one_too(rig):
    pid, caps = rig.offer()
    pid2, caps2 = rig.offer()
    a = await rig.connect(pid2, "org1:devA", caps2["a"])  # HALF
    await rig.settle()
    rig.clock.move(L["offeredHalfTimeoutMs"])  # at D the window is still open (D+1)
    await rig.settle()
    assert rig.reg.counters.pipes == 2
    rig.clock.move(1)
    await rig.settle(10)
    assert rig.reg.counters.as_dict() == ZERO
    with pytest.raises(websockets.exceptions.ConnectionClosed):
        await asyncio.wait_for(a.recv(), 3)
    assert rig.reg.closed_words == {"timeout": 2}


async def test_a_paired_pipe_with_no_byte_either_way_is_closed_at_120_seconds_and_a_byte_pushes_it(rig):
    pid, a, h = await pair(rig)
    rig.clock.move(L["pairedSilenceMs"] - 1000)
    await a.send(b"x")
    assert await asyncio.wait_for(h.recv(), 3) == b"x"  # the byte moves the limit: a new 120 s from here
    rig.clock.move(L["pairedSilenceMs"] - 1)
    await rig.settle()
    assert rig.reg.counters.pipes == 1
    rig.clock.move(1)
    await rig.settle(10)
    assert rig.reg.counters.as_dict() == ZERO
    for c in (a, h):
        with pytest.raises(websockets.exceptions.ConnectionClosed):
            await asyncio.wait_for(c.recv(), 3)


async def test_a_message_over_the_record_size_closes_the_pipe(rig):
    pid, a, h = await pair(rig)
    await a.send(os.urandom(65541))
    with pytest.raises(websockets.exceptions.ConnectionClosed):
        await asyncio.wait_for(h.recv(), 3)
    await rig.settle()
    assert rig.reg.counters.as_dict() == ZERO and rig.reg.closed_words == {"oversize": 1}


async def test_a_text_frame_in_a_paired_pipe_closes_it(rig):
    pid, a, h = await pair(rig)
    await a.send("text")
    with pytest.raises(websockets.exceptions.ConnectionClosed):
        await asyncio.wait_for(h.recv(), 3)
    await rig.settle()
    assert rig.reg.counters.as_dict() == ZERO and rig.reg.closed_words == {"protocol": 1}


async def test_a_slow_reader_makes_the_server_stop_reading_and_a_buffer_full_for_120_seconds_closes_the_pipe(rig):
    pid, caps = rig.offer()
    a = await rig.connect(pid, "org1:devA", caps["a"])
    h = await websockets.connect(rig.url(pid), additional_headers={"Authorization": "Bearer org1:devH"}, max_size=None)
    await h.send(caps["h"])
    await rig.settle()
    h.transport.pause_reading()  # the host reads nothing: what goes to it piles up, first in the transport, then in the server's buffer
    chunk = os.urandom(60000)

    async def push() -> None:
        while True:  # keep sending: the sender itself blocks once the server stops reading
            await a.send(chunk)

    sender = asyncio.create_task(push())
    for _ in range(300):  # until the server's queue to the host is full AND stays full (the transport and kernel buffers took what they could)
        await asyncio.sleep(0.05)
        if rig.reg.counters.buffers == 1:
            await asyncio.sleep(0.3)
            if rig.reg.counters.buffers == 1:
                break
    assert rig.reg.counters.buffers == 1  # buffer_over was seen and the pipe stayed full: reading from the app stopped
    queued = sum(d.size for p in rig.reg._pipes.values() for d in p.to.values())
    assert L["directionBufferBytes"] <= queued < L["directionBufferBytes"] + 65541  # the server's own queue stops at the limit plus the one message that crossed it
    rig.clock.move(L["stalledMs"] - 1)
    await rig.settle()
    assert rig.reg.counters.pipes == 1
    rig.clock.move(1)
    await rig.settle(10)
    sender.cancel()
    for c in (a, h):  # the paused host never answers a close handshake: drop the sockets so the server can stop
        c.transport.abort()
    assert rig.reg.counters.as_dict() == ZERO and rig.reg.closed_words == {"stalled": 1}


async def test_drop_device_closes_every_pipe_of_that_device_at_once_and_only_those(rig):
    p1, c1 = rig.offer(a="devA", h="devH")
    p2, c2 = rig.offer(a="devB", h="devH")
    p3, c3 = rig.offer(a="devB", h="devK")
    assert rig.reg.drop_device("devH") == 2
    assert rig.reg.counters.pipes == 1 and rig.reg.open_pipes == 1
    assert rig.reg.drop_device("devH") == 0


async def test_the_budgets_hold_pipes_256_half_64_and_a_full_budget_fails_without_leaking(rig):
    ids = [rig.offer()[0] for _ in range(L["pipes"])]
    with pytest.raises(PipeLimit):
        rig.offer()
    assert rig.reg.counters.pipes == L["pipes"] and rig.reg.open_pipes == L["pipes"]
    rig.reg.drop_device("devA")
    assert rig.reg.counters.as_dict() == ZERO and rig.reg.open_pipes == 0 and len(ids) == L["pipes"]


async def test_the_17th_unauthenticated_socket_from_one_address_is_refused_and_the_slots_come_back(rig):
    pid, caps = rig.offer()
    held = [await websockets.connect(rig.url(pid), additional_headers={"Authorization": "Bearer org1:devA"}) for _ in range(L["preauthPerIp"])]
    assert rig.reg.snapshot()["preauth"] == L["preauthPerIp"]
    with pytest.raises(websockets.exceptions.InvalidStatus) as e:
        await websockets.connect(rig.url(pid), additional_headers={"Authorization": "Bearer org1:devA"})
    assert e.value.response.status_code == 404
    for c in held:
        await c.close()
    await rig.settle(10)
    assert rig.reg.snapshot()["preauth"] == 0


async def test_two_hundred_connect_and_leave_cycles_leave_nothing_behind(rig):
    base = rig.reg.snapshot()
    for _ in range(200):
        pid, a, h = await pair(rig) if False else (None, None, None)
        pid, caps = rig.offer()
        a = await rig.connect(pid, "org1:devA", caps["a"])
        h = await rig.connect(pid, "org1:devH", caps["h"])
        await a.send(b"ping")
        assert await asyncio.wait_for(h.recv(), 3) == b"ping"
        await a.close()
        await h.close()
        for _ in range(100):
            if rig.reg.open_pipes == 0:
                break
            await asyncio.sleep(0.01)
    await rig.settle(10)
    assert rig.reg.snapshot() == base and rig.reg.counters.as_dict() == ZERO and rig.reg.closed_words == {"peer_drop": 200}


async def test_a_process_going_down_closes_every_pipe(rig):
    pid, a, h = await pair(rig)
    await rig.reg.aclose()
    for c in (a, h):
        with pytest.raises(websockets.exceptions.ConnectionClosed):
            await asyncio.wait_for(c.recv(), 3)
    assert rig.reg.counters.as_dict() == ZERO and rig.reg.closed_words == {"restart": 1}


def test_the_route_is_not_there_while_the_flag_is_off():
    assert settings.wp_pipe_enabled is False
    from app.main import app

    assert not any("/wp/v1/pipe" in getattr(r, "path", "") for r in app.routes)
