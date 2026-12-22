"""[SID:5153 AC0 · server line 1] The work-space pipe over REAL sockets: a real uvicorn server (this process's loop), the real connect route, the
real registry, a websockets client. Only two things are replaced: the device-token lookup (no database) and the registry's clock (a fake one the
test moves, so «120 s of silence» costs no wait). What this pins: a pipe copies bytes both ways and reads none once paired (before the pair it reads one frame, only to close on early data) · every refusal looks the same ·
a refused connect changes nothing · a close gives every resource back exactly once · the budgets hold · the route is not there while the flag is off.
"""

import asyncio
import hashlib
import os
import socket

import pytest
import uvicorn
import websockets
from fastapi import FastAPI, WebSocket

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
    def __init__(self, reg: regmod.PipeRegistry, port: int, clock: FakeClock, kinds: dict[str, str]) -> None:
        self.reg, self.port, self.clock, self.kinds = reg, port, clock, kinds

    def url(self, pipe_id: bytes | str) -> str:
        h = pipe_id.hex() if isinstance(pipe_id, bytes) else pipe_id
        return f"ws://127.0.0.1:{self.port}/wp/v1/pipe/{h}"

    def offer(self, org="org1", a="devA", h="devH"):
        caps = {"a": os.urandom(32), "h": os.urandom(32)}
        self.kinds[a], self.kinds[h] = "phone", "computer"  # what the stub credential answers for these ids (the route takes the kind from how the caller authenticated)
        pid = self.reg.offer(org_id=org, member_id="member1", principals={"a": ("phone", a), "h": ("computer", h)}, cap_hashes={r: hashlib.sha256(c).digest() for r, c in caps.items()})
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
    reg = regmod.PipeRegistry(clock=clock, sweep_s=0.02, quotas=regmod.NO_SLOT_QUOTAS)  # these tests open many pipes for one owner on purpose; the quotas have their own file
    regmod.reset_registry_for_tests(reg)

    kinds: dict[str, str] = {}

    async def fake_credential(header):
        if not header or not header.lower().startswith("bearer "):
            return None
        org, _, dev = header[7:].partition(":")
        return (org, kinds.get(dev, "computer"), dev) if dev and not dev.startswith("revoked") else None

    monkeypatch.setattr(route, "_credential", fake_credential)
    monkeypatch.setattr(route, "REFUSAL_DELAY_S", 0.05)
    app = FastAPI()
    app.include_router(route.router)

    @app.websocket("/other/echo")  # a stand-in for every other WebSocket route (the chat hub): the compression refusal must be the pipe's alone
    async def other(ws: WebSocket):
        await ws.accept()
        await ws.close()

    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    sock.listen(256)
    server = uvicorn.Server(uvicorn.Config(app, log_level="error", lifespan="off", ws="app.core.ws_protocol:PipeAwareWebSocketProtocol"))  # the protocol the Dockerfile CMD names
    task = asyncio.create_task(server.serve(sockets=[sock]))
    while not server.started:
        await asyncio.sleep(0.01)
    yield Rig(reg, sock.getsockname()[1], clock, kinds)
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


async def test_a_paired_pipe_copies_bytes_both_ways_exactly(rig):
    pid, caps = rig.offer()
    a = await rig.connect(pid, "org1:devA", caps["a"])
    await rig.settle()
    assert rig.reg.counters.as_dict() == {"pipes": 1, "half": 1, "buffers": 0, "timers": 1}
    h = await rig.connect(pid, "org1:devH", caps["h"])
    await a.send(b"first-from-app")  # the pair is made: now a client may speak
    assert await asyncio.wait_for(h.recv(), 3) == b"first-from-app"
    await h.send(b"\x00\x01reply")
    assert await asyncio.wait_for(a.recv(), 3) == b"\x00\x01reply"
    big = os.urandom(65540)
    await a.send(big)
    assert await asyncio.wait_for(h.recv(), 3) == big
    await a.close()
    await rig.settle()
    assert rig.reg.counters.as_dict() == ZERO and rig.reg.open_pipes == 0


@pytest.mark.parametrize("frame", [b"early-from-app", "a text frame", b"", os.urandom(65540)])
async def test_a_data_frame_before_the_pair_closes_the_pipe_and_the_registry_lets_it_go(rig, frame):
    """PO 12-07: a client sends nothing before PAIRED. The server reads ONE frame to notice it: nothing is kept, the pipe ends, the word is early_data"""
    pid, caps = rig.offer()
    a = await rig.connect(pid, "org1:devA", caps["a"])
    await rig.settle()
    assert rig.reg.counters.as_dict() == {"pipes": 1, "half": 1, "buffers": 0, "timers": 1}
    await a.send(frame)
    await rig.settle()
    assert rig.reg.counters.as_dict() == ZERO and rig.reg.open_pipes == 0
    assert rig.reg.closed_words == {"early_data": 1}
    with pytest.raises(websockets.ConnectionClosed):
        await asyncio.wait_for(a.recv(), 3)
    with pytest.raises(websockets.exceptions.InvalidStatus):  # the pipe is gone: the same 404 as any unknown pipe
        await rig.connect(pid, "org1:devH", caps["h"])


async def test_a_burst_of_data_frames_before_the_pair_still_ends_in_one_close_and_gives_everything_back(rig):
    """a client that ignores the rule and sends a burst: the registry reads ONE frame and closes; the frames the transport had queued behind it
    do not open a second close, a second release or a counter that stays up (how many the transport may queue is the server's `ws_max_queue`)"""
    pid, caps = rig.offer()
    a = await rig.connect(pid, "org1:devA", caps["a"])
    await rig.settle()
    for _ in range(64):
        try:
            await a.send(os.urandom(2048))
        except websockets.ConnectionClosed:
            break  # the pipe was already closed under the burst: fine
    await rig.settle()
    assert rig.reg.counters.as_dict() == ZERO and rig.reg.open_pipes == 0
    assert rig.reg.closed_words == {"early_data": 1}


async def test_a_side_that_leaves_before_the_pair_gives_its_slot_back_at_once_not_at_the_offer_window(rig):
    pid, caps = rig.offer()
    a = await rig.connect(pid, "org1:devA", caps["a"])
    await rig.settle()
    assert rig.reg.counters.as_dict() == {"pipes": 1, "half": 1, "buffers": 0, "timers": 1}
    await a.close()
    await rig.settle()  # the fake clock did not move: no window ended — the server saw the side leave
    assert rig.reg.counters.as_dict() == ZERO and rig.reg.open_pipes == 0
    assert rig.reg.closed_words == {"peer_drop": 1}


async def test_the_side_that_waited_for_the_pair_sends_its_first_record_after_it_and_it_is_copied(rig):
    """the host connects first and waits; the app connects second and speaks; the host answers — the host's first frame was read by the
    pre-pair read and must reach the app, in order"""
    pid, caps = rig.offer()
    h = await rig.connect(pid, "org1:devH", caps["h"])
    await rig.settle()
    a = await rig.connect(pid, "org1:devA", caps["a"])
    await a.send(b"M1")
    assert await asyncio.wait_for(h.recv(), 3) == b"M1"
    await h.send(b"M2")
    await h.send(b"M2b")
    assert await asyncio.wait_for(a.recv(), 3) == b"M2"
    assert await asyncio.wait_for(a.recv(), 3) == b"M2b"
    await h.close()
    await rig.settle()
    assert rig.reg.counters.as_dict() == ZERO


async def test_a_frame_before_the_pair_from_the_second_role_closes_it_the_same_way(rig):
    pid, caps = rig.offer()
    h = await rig.connect(pid, "org1:devH", caps["h"])
    await rig.settle()
    await h.send(b"x")
    await rig.settle()
    assert rig.reg.counters.as_dict() == ZERO and rig.reg.closed_words == {"early_data": 1}


async def test_every_refusal_before_the_upgrade_is_the_same_404_with_an_empty_body(rig):
    pid, caps = rig.offer(org="org1")
    other_process = bytes(8) + pid[8:]
    closed_pid, closed_caps = rig.offer(a="devC", h="devD")
    rig.reg.drop_device("phone", "devC")  # closes that one pipe: the one named below is a closed pipe, the first is open
    cases = {
        "not hex": ("zz" * 16, "org1:devA"),
        "short": ("ab" * 8, "org1:devA"),
        "unknown pipe": (os.urandom(16).hex(), "org1:devA"),
        "another process's id": (other_process.hex(), "org1:devA"),
        "closed pipe": (closed_pid.hex(), "org1:devA"),
        "no token": (pid.hex(), None),
        "a revoked device": (pid.hex(), "org1:revoked1"),
        "another organization": (pid.hex(), "org2:devA"),
        "the right device of the open pipe, but the pipe is gone": (closed_pid.hex(), "org1:devC"),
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
    assert rig.reg.open_pipes == 1  # the open pipe was never touched by any of the refusals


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
    assert rig.reg.counters.as_dict() == ZERO  # the side that left was seen at once: nothing waits for the offer window
    with pytest.raises(websockets.exceptions.InvalidStatus):  # the pipe is closed now: the same 404 as any other, found before the upgrade
        await rig.connect(pid, "org1:devH", caps["h"])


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
    h.transport.pause_reading()  # the host reads nothing: what goes to it piles up, first in the kernel and the transport, then in the server's own queue
    chunk = os.urandom(60000)

    async def push() -> None:
        while True:  # keep sending: the sender itself blocks once the server stops reading
            await a.send(chunk)

    sender = asyncio.create_task(push())
    try:

        def state() -> tuple[bool, int]:
            return (any(p.full for p in rig.reg._pipes.values()), sum(d.size for p in rig.reg._pipes.values() for d in p.to.values()))

        # How much the server holds is not a fixed number while the kernel still takes data: a direction is «full» from the moment its queue reaches the limit until it is EMPTY
        # (reading resumes only then), and while it is full the writer keeps moving whole messages into the transport, so the queue shrinks by one message at a time. The state this test
        # is about is the SETTLED one: full, and the queue not changing (the writer is stuck holding the message the transport will not take). A slow runner takes longer to get there.
        peak = 0
        seen_full = False  # a direction is marked full only when its queue reached the limit: seeing the mark proves the limit was reached (a sample may miss the exact peak)
        still = 0
        last = None
        for _ in range(1200):  # 0.05 s each: up to a minute
            await asyncio.sleep(0.05)
            cur = state()
            peak = max(peak, cur[1])
            seen_full = seen_full or cur[0]
            still = still + 1 if (cur[0] and cur == last) else 0
            last = cur
            if still >= 30:  # full and unchanged for 1.5 s
                break
        full, queued = state()
        assert full and still >= 30, "the pipe never settled into «full, and the queue not changing»"
        assert rig.reg.counters.buffers == 1
        # the limit was reached (the full mark), the queue never held more than the limit plus the one message that crossed it, and what is held now is at least the message the writer
        # is stuck on — reading from the app stopped, so nothing is added while it is stuck
        assert seen_full and peak < L["directionBufferBytes"] + 65541
        assert len(chunk) <= queued <= peak
        rig.clock.move(L["stalledMs"] - 1)
        await rig.settle()
        assert rig.reg.counters.pipes == 1
        rig.clock.move(1)
        await rig.settle(10)
        assert rig.reg.counters.as_dict() == ZERO and rig.reg.closed_words == {"stalled": 1}
    finally:
        sender.cancel()
        for c in (a, h):  # the paused host never answers a close handshake: drop the sockets so the server can stop (also when an assertion above failed)
            c.transport.abort()


async def test_drop_device_closes_every_pipe_of_that_device_at_once_and_only_those(rig):
    p1, c1 = rig.offer(a="devA", h="devH")
    p2, c2 = rig.offer(a="devB", h="devH")
    p3, c3 = rig.offer(a="devB", h="devK")
    assert rig.reg.drop_device("computer", "devH") == 2
    assert rig.reg.counters.pipes == 1 and rig.reg.open_pipes == 1
    assert rig.reg.drop_device("computer", "devH") == 0


async def test_the_budgets_hold_pipes_256_half_64_and_a_full_budget_fails_without_leaking(rig):
    ids = [rig.offer()[0] for _ in range(L["pipes"])]
    with pytest.raises(PipeLimit):
        rig.offer()
    assert rig.reg.counters.pipes == L["pipes"] and rig.reg.open_pipes == L["pipes"]
    rig.reg.drop_device("phone", "devA")
    assert rig.reg.counters.as_dict() == ZERO and rig.reg.open_pipes == 0 and len(ids) == L["pipes"]


async def test_the_17th_unauthenticated_socket_from_one_address_is_refused_and_the_slots_come_back(rig, monkeypatch):
    """The 16 are spread over pipes, as many to a (pipe, role) as may wait there: more on one of them are refused at once and leave after the refusal delay, so a slow machine counted fewer than 16.
    And none of them runs out of its wait while the others are opened."""
    monkeypatch.setattr(route, "PREAUTH_WAIT_S", 60.0)
    cap, each = L["preauthPerIp"], regmod.PENDING_PER_PIPE_ROLE
    pids = [rig.offer()[0] for _ in range(-(-cap // each))]
    held = [await rig.connect(pids[i // each]) for i in range(cap)]
    assert rig.reg.snapshot()["preauth"] == cap and rig.reg.refused == {}  # every one of them is waiting
    fresh, _ = rig.offer()  # nobody waits on this one: only the address is full
    with pytest.raises(websockets.exceptions.InvalidStatus) as e:
        await rig.connect(fresh)
    assert e.value.response.status_code == 404 and rig.reg.refused == {"preauth_cap": 1}
    for c in held:
        await c.close()
    for _ in range(1000):
        if rig.reg.snapshot()["preauth"] == 0:
            break
        await asyncio.sleep(0.01)
    assert rig.reg.snapshot()["preauth"] == 0
    again = await rig.connect(fresh)
    assert rig.reg.snapshot()["preauth"] == 1
    await again.close()


async def test_a_refused_socket_still_counts_for_its_address_until_it_is_closed(rig, monkeypatch):
    """or one address could keep opening sockets that will be refused, without end. The refusal delay is a door the test opens itself, so no speed of the machine matters."""
    monkeypatch.setattr(route, "PREAUTH_WAIT_S", 60.0)
    let_go = asyncio.Event()

    async def delay(_started: float) -> None:
        await let_go.wait()

    monkeypatch.setattr(route, "_floor", delay)
    waiting = regmod.PENDING_PER_PIPE_ROLE
    pid, _ = rig.offer()
    held = [await rig.connect(pid) for _ in range(waiting)]
    extra = await rig.connect(pid)  # accepted, but no place to wait in
    for _ in range(1000):
        if rig.reg.refused:
            break
        await asyncio.sleep(0.01)
    assert rig.reg.refused == {"pending_full": 1} and len(rig.reg._pending) == waiting
    await rig.settle()
    assert rig.reg.snapshot()["preauth"] == waiting + 1  # refused, not closed yet: counted
    let_go.set()
    with pytest.raises(websockets.exceptions.ConnectionClosed) as e:
        await asyncio.wait_for(extra.recv(), 10)
    assert e.value.rcvd is not None and e.value.rcvd.code == 1000
    for _ in range(1000):
        if rig.reg.snapshot()["preauth"] == waiting:
            break
        await asyncio.sleep(0.01)
    assert rig.reg.snapshot()["preauth"] == waiting and len(rig.reg._pending) == waiting  # closed: its count went back, the others wait on
    for c in held:
        await c.close()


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


async def test_a_token_lookup_that_fails_or_takes_too_long_is_the_same_404_and_never_a_500(rig, monkeypatch):
    pid, caps = rig.offer()

    async def boom(header):
        raise RuntimeError("the database is gone")

    async def slow(header):
        await asyncio.sleep(5)
        return ("org1", "phone", "devA")

    monkeypatch.setattr(route, "LOOKUP_BUDGET_S", 0.1)
    seen = set()
    for lookup in (boom, slow):
        monkeypatch.setattr(route, "_credential", lookup)
        with pytest.raises(websockets.exceptions.InvalidStatus) as e:
            await websockets.connect(rig.url(pid), additional_headers={"Authorization": "Bearer org1:devA"})
        seen.add((e.value.response.status_code, bytes(e.value.response.body)))
    assert seen == {(404, b"")} and rig.reg.refused == {"lookup_failed": 2} and rig.reg.snapshot()["preauth"] == 0


async def test_when_both_directions_are_full_and_one_drains_the_stall_limit_still_runs_for_the_other(rig):
    pid, caps = rig.offer()
    a = await websockets.connect(rig.url(pid), additional_headers={"Authorization": "Bearer org1:devA"}, max_size=None)
    h = await websockets.connect(rig.url(pid), additional_headers={"Authorization": "Bearer org1:devH"}, max_size=None)
    await a.send(caps["a"])
    await h.send(caps["h"])
    await rig.settle()
    a.transport.pause_reading()
    h.transport.pause_reading()
    chunk = os.urandom(60000)

    async def push(c):
        while True:
            await c.send(chunk)

    senders = [asyncio.create_task(push(a)), asyncio.create_task(push(h))]
    for _ in range(300):
        await asyncio.sleep(0.05)
        pipe = next(iter(rig.reg._pipes.values()))
        if len(pipe.full) == 2:
            break
    assert len(pipe.full) == 2  # both directions are full: the machine heard «over» once
    for t in senders:
        t.cancel()
    h.transport.resume_reading()  # the host reads again: its direction drains, the app's stays full

    async def consume():
        while True:
            await h.recv()

    eater = asyncio.create_task(consume())
    for _ in range(300):
        await asyncio.sleep(0.05)
        if len(pipe.full) == 1:
            break
    assert len(pipe.full) == 1 and rig.reg.counters.buffers == 1
    rig.clock.move(L["stalledMs"] - 1)
    await rig.settle()
    assert rig.reg.counters.pipes == 1
    rig.clock.move(1)
    await rig.settle(10)
    assert rig.reg.counters.as_dict() == ZERO and rig.reg.closed_words == {"stalled": 1}
    eater.cancel()
    for c in (a, h):
        c.transport.abort()


async def test_a_drain_that_happens_after_the_stall_limit_closes_the_pipe_in_the_registry_too(rig):
    pid, caps = rig.offer()
    a = await websockets.connect(rig.url(pid), additional_headers={"Authorization": "Bearer org1:devA"}, max_size=None)
    h = await websockets.connect(rig.url(pid), additional_headers={"Authorization": "Bearer org1:devH"}, max_size=None)
    await a.send(caps["a"])
    await h.send(caps["h"])
    await rig.settle()
    h.transport.pause_reading()
    chunk = os.urandom(60000)

    async def push():
        while True:
            await a.send(chunk)

    sender = asyncio.create_task(push())
    for _ in range(300):
        await asyncio.sleep(0.05)
        if rig.reg.counters.buffers == 1 and next(iter(rig.reg._pipes.values())).full:
            break
    sender.cancel()
    pipe = next(iter(rig.reg._pipes.values()))
    rig.reg._sweeper.cancel()  # nobody looks at the clock: only the writer's own «drained» step can find the limit over
    rig.clock.move(L["stalledMs"] + 1)
    h.transport.resume_reading()

    async def consume():
        while True:
            await h.recv()

    eater = asyncio.create_task(consume())
    for _ in range(300):
        await asyncio.sleep(0.05)
        if rig.reg.open_pipes == 0:
            break
    eater.cancel()
    assert rig.reg.open_pipes == 0 and pipe.machine.closed and pipe.done.is_set()  # not «closed in the machine, still in the map»
    assert rig.reg.counters.as_dict() == ZERO
    for c in (a, h):
        c.transport.abort()


async def test_a_clock_that_steps_back_is_held_at_its_latest_reading_and_the_sweeper_lives(rig):
    pid, a, h = await pair(rig)
    rig.clock.move(5000)
    await rig.settle()  # the sweeper reads 5000
    rig.clock.t -= 3.0  # the injected clock goes back 3 s
    await rig.settle(10)
    assert rig.reg._sweeper is not None and not rig.reg._sweeper.done() and rig.reg.counters.pipes == 1
    assert rig.reg._now() >= 5000


def test_the_route_is_registered_exactly_when_the_flag_is_on_in_the_real_app():
    import subprocess
    import sys

    code = "from app.main import app; print(any(getattr(r, 'path', '').startswith('/wp/v1/pipe/') for r in app.routes))  # a top-level route: not under a mount or a prefix (the compression refusal in app/core/ws_protocol.py matches the path as it arrives)"
    for flag, expect in (("false", "False"), ("true", "True")):
        out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=120, cwd=os.path.dirname(os.path.dirname(os.path.abspath(__file__))), env={**os.environ, "WP_PIPE_ENABLED": flag, "PYTHONPATH": "."})
        assert out.stdout.strip().splitlines()[-1] == expect, out.stderr[-500:]


async def test_offer_refuses_a_malformed_registration(rig):
    ok = {r: hashlib.sha256(b"x").digest() for r in "ah"}
    good = {"a": ("phone", "x"), "h": ("computer", "y")}
    for principals, hashes in (({"a": ("phone", "x")}, ok), (good, {"a": ok["a"]}), (good, {"a": b"short", "h": ok["h"]}), ({**good, "z": ("phone", "q")}, ok),
                               ({"a": "x", "h": "y"}, ok),  # a bare id, no kind
                               ({"a": ("computer", "x"), "h": ("computer", "y")}, ok),  # the app role takes a phone only
                               ({"a": ("phone", "x"), "h": ("phone", "y")}, ok),  # the host role takes a computer only
                               ({"a": ("phone", ""), "h": ("computer", "y")}, ok)):  # an empty id
        with pytest.raises(ValueError):
            rig.reg.offer(org_id="o", member_id="m", principals=principals, cap_hashes=hashes)
    with pytest.raises(ValueError):
        rig.reg.offer(org_id="o", member_id="", principals=good, cap_hashes=ok)  # no person
    assert rig.reg.counters.as_dict() == ZERO and rig.reg.open_pipes == 0


async def test_the_process_going_down_forgets_the_sockets_still_waiting_for_their_capability(rig):
    assert rig.reg.preauth_enter("203.0.113.9") and rig.reg.snapshot()["preauth"] == 1
    await rig.reg.aclose()
    assert rig.reg.snapshot()["preauth"] == 0


async def test_the_65th_half_open_pipe_refuses_the_connect_at_once_and_keeps_its_role_free(rig):
    offered = [rig.offer(a=f"a{i}") for i in range(L["half"] + 1)]
    firsts = [await rig.connect(pid, f"org1:a{i}", caps["a"]) for i, (pid, caps) in enumerate(offered[: L["half"]])]
    await rig.settle(10)
    assert rig.reg.counters.half == L["half"]
    pid, caps = offered[L["half"]]
    over = await rig.connect(pid, f"org1:a{L['half']}", caps["a"])  # the half budget is full: this connect is refused, not parked for 15 s
    with pytest.raises(websockets.exceptions.ConnectionClosed) as e:
        await asyncio.wait_for(over.recv(), 3)
    assert e.value.rcvd is not None and e.value.rcvd.code == 1000
    assert rig.reg.counters.half == L["half"]
    assert all(s.conn is None for s in rig.reg._pipes[pid].sides.values())  # nothing took the role
    assert rig.reg.drop_device("phone", "a0") == 1  # one half-open pipe ends (its device was revoked): a slot is free
    assert rig.reg.counters.half == L["half"] - 1
    again = await rig.connect(pid, f"org1:a{L['half']}", caps["a"])  # the same capability works now
    await rig.settle(10)
    assert rig.reg.counters.half == L["half"] and rig.reg._pipes[pid].sides["a"].conn is not None
    for c in firsts[1:] + [again]:
        c.transport.abort()


async def test_a_capability_that_arrives_after_the_offer_window_finds_the_pipe_closed_and_the_registry_lets_it_go(rig):
    pid, caps = rig.offer()
    c = await rig.connect(pid, "org1:devA")  # upgraded: the pipe is found, the capability is not sent yet
    await rig.settle()
    rig.reg._sweeper.cancel()  # nobody looks at the clock but the connect itself
    rig.clock.move(L["offeredHalfTimeoutMs"] + 1)
    await c.send(caps["a"])
    with pytest.raises(websockets.exceptions.ConnectionClosed):
        await asyncio.wait_for(c.recv(), 3)
    await rig.settle(10)
    assert rig.reg.open_pipes == 0 and rig.reg.counters.as_dict() == ZERO and rig.reg.closed_words == {"timeout": 1}


async def test_closed_pipes_are_not_kept_alive_by_the_sweeper(rig):
    """found by a 10,000-cycle count (one closed pipe left per 1,000): the sweeper's loop variable kept the last pipe it had seen, for as long as it slept"""
    import gc

    for _ in range(8):
        pid, caps = rig.offer()
        a = await rig.connect(pid, "org1:devA", caps["a"])
        h = await rig.connect(pid, "org1:devH", caps["h"])
        await a.send(b"x")
        await asyncio.wait_for(h.recv(), 3)
        await a.close()
        await h.close()
        await rig.settle(4)  # the sweeper (every 0.02 s here) runs while the pipe is still in the map, then the pipe closes
    await rig.settle(10)
    gc.collect()
    alive = [o for o in gc.get_objects() if type(o).__name__ == "_Pipe"]
    assert rig.reg.open_pipes == 0 and alive == []


async def test_aclose_returns_only_after_the_cancelled_sweeper_is_done(rig):
    """the sweeper holds the registry: when `aclose()` returns it must be finished, not merely asked to stop"""
    pid, _ = rig.offer()  # starts the sweeper
    sweeper = rig.reg._sweeper
    assert sweeper is not None and not sweeper.done()
    await rig.reg.aclose()
    assert sweeper.done() and rig.reg._sweeper is None


async def test_an_offer_while_the_registry_is_closing_is_refused_and_starts_no_second_sweeper(rig):
    """(before session exchange 10a this test held that the late offer was TAKEN and only its sweeper was not duplicated — the pipe it made stayed after `aclose`)"""
    rig.offer()  # starts the sweeper
    first = rig.reg._sweeper
    closing = asyncio.get_running_loop().create_task(rig.reg.aclose())
    await asyncio.sleep(0)  # aclose runs up to the wait for the cancelled sweeper
    with pytest.raises(regmod.RegistryClosing):
        rig.offer()
    await closing
    assert first.done() and rig.reg._sweeper is None and rig.reg.open_pipes == 0


async def test_a_socket_that_was_accepted_but_has_not_sent_its_capability_is_closed_when_the_registry_closes(rig):
    """the process going down must not leave a connected socket waiting out its 5 s: the route handed it to the registry, which closes it"""
    pid, caps = rig.offer()
    c = await rig.connect(pid)  # accepted; no capability sent
    await rig.settle()
    assert rig.reg.snapshot()["preauth"] == 1 and len(rig.reg._pending) == 1
    await rig.reg.aclose()
    with pytest.raises(websockets.exceptions.ConnectionClosed):
        await asyncio.wait_for(c.recv(), 2)
    await rig.settle()
    assert rig.reg._pending == set() and rig.reg.snapshot()["preauth"] == 0


async def test_a_socket_the_registry_would_not_hold_is_counted_by_its_own_word_not_as_a_bad_capability(rig, monkeypatch):
    pid, caps = rig.offer()
    monkeypatch.setattr(regmod, "PENDING_GLOBAL", 0)  # the waiting-socket bound is full: the registry refuses to hold this one and counts WHY
    c = await rig.connect(pid, cap=caps["a"])
    with pytest.raises(websockets.exceptions.ConnectionClosed):
        await asyncio.wait_for(c.recv(), 2)
    await rig.settle()
    assert rig.reg.refused == {"pending_full": 1} and rig.reg.snapshot()["preauth"] == 0


# ───────────────────────── [SID:5153 · 10b-3b-ii] the phone's connect door: its ticket in the Authorization header, judged from memory ─────────────────────────
# The header form was chosen by measurement on the iOS simulator (SocketRocket 0.7.1) and the Android emulator (OkHttp 4.9.2) — both carry `Authorization` to the upgrade untouched.


def offer_with_ticket(rig: Rig, org="org1"):
    ticket = os.urandom(32)
    caps = {"a": os.urandom(32), "h": os.urandom(32)}
    rig.kinds["devH"] = "computer"
    pid = rig.reg.offer(org_id=org, member_id="member1", principals={"a": ("phone", "devA"), "h": ("computer", "devH")},
                        cap_hashes={r: hashlib.sha256(c).digest() for r, c in caps.items()}, ticket_hash=hashlib.sha256(ticket).digest())
    return pid, caps, ticket


async def phone_connect(rig: Rig, pid, ticket: bytes, cap: bytes | None):
    c = await websockets.connect(rig.url(pid), additional_headers={"Authorization": "Bearer " + ticket.hex()}, max_size=None)
    if cap is not None:
        await c.send(cap)
    return c


@pytest.fixture
def credential_calls(monkeypatch):
    """counts every device-token lookup (the only place the route touches the database) — the phone's path must leave it at 0"""
    calls = []
    real = route._credential

    async def counting(header):
        calls.append(header)
        return await real(header)

    monkeypatch.setattr(route, "_credential", counting)
    return calls


async def test_a_phone_with_its_ticket_pairs_with_the_computer_and_bytes_go_both_ways_without_one_database_lookup(rig, credential_calls):
    pid, caps, ticket = offer_with_ticket(rig)
    a = await phone_connect(rig, pid, ticket, caps["a"])
    assert credential_calls == []  # the phone's connect read no database line
    h = await rig.connect(pid, "org1:devH", caps["h"])
    await rig.settle()
    assert len(credential_calls) == 1  # only the computer's token was looked up
    await a.send(b"from phone")
    assert await asyncio.wait_for(h.recv(), 3) == b"from phone"
    await h.send(b"from computer")
    assert await asyncio.wait_for(a.recv(), 3) == b"from computer"
    await a.close()
    await h.close()


async def test_every_pre_upgrade_failure_of_the_ticket_path_is_the_same_404_as_the_device_path_and_reads_no_database(rig, credential_calls):
    pid, caps, ticket = offer_with_ticket(rig)
    other_pid, other_caps, other_ticket = offer_with_ticket(rig)
    closed_pid, closed_caps, closed_ticket = offer_with_ticket(rig)
    rig.reg.drop_device("phone", "devA")  # closes BOTH of the phone's pipes: «pid» and «other_pid» are gone now; the one made next is the only open pipe
    live_pid, live_caps, live_ticket = offer_with_ticket(rig)
    rig.kinds["devA"] = "phone"
    cases = {
        "the right ticket of a closed pipe": (pid.hex(), "Bearer " + ticket.hex()),
        "the ticket of another pipe": (live_pid.hex(), "Bearer " + other_ticket.hex()),
        "a random ticket": (live_pid.hex(), "Bearer " + os.urandom(32).hex()),
        "a ticket for an unknown pipe": (os.urandom(16).hex(), "Bearer " + live_ticket.hex()),
        "another process's pipe id": ((bytes(8) + live_pid[8:]).hex(), "Bearer " + live_ticket.hex()),
        "an upper-case ticket (not a ticket shape: judged as a device token)": (live_pid.hex(), "Bearer " + live_ticket.hex().upper()),
        "a ticket with a short body": (live_pid.hex(), "Bearer " + live_ticket.hex()[:62]),
        "a ticket with an odd-length body": (live_pid.hex(), "Bearer " + live_ticket.hex()[:63]),
        "a ticket without the bearer word": (live_pid.hex(), live_ticket.hex()),
        "a ticket under another scheme": (live_pid.hex(), "Digest " + live_ticket.hex()),  # 7 characters like «Bearer »: only the scheme word tells it from a ticket
        "a ticket with a long body": (live_pid.hex(), "Bearer " + live_ticket.hex() + "00"),
        "no header": (live_pid.hex(), None),
        "the ticket only in the query": (live_pid.hex() + "?ticket=" + live_ticket.hex(), None),
        "a device token on a pipe it has no role in": (live_pid.hex(), "Bearer org1:stranger"),
    }
    seen = set()
    for name, (target, header) in cases.items():
        url = rig.url(target.split("?")[0]) + ("?" + target.split("?")[1] if "?" in target else "")
        with pytest.raises(websockets.exceptions.InvalidStatus) as e:
            await websockets.connect(url, additional_headers={"Authorization": header} if header else {})
        r = e.value.response
        seen.add((r.status_code, bytes(r.body), tuple(sorted((k.lower(), v) for k, v in r.headers.raw_items() if k.lower() in ("cache-control", "content-length")))))
        assert name
    assert len(seen) == 1 and next(iter(seen))[:2] == (404, b"")
    assert rig.reg.open_pipes == 1  # the one open pipe was never touched
    assert not any(h and h.lower().startswith("bearer ") and len(h) == 7 + 64 and h[7:].islower() for h in credential_calls)  # no ticket-shaped header went to the device-token lookup
    assert ("Bearer " + live_ticket.hex()[:62]) in credential_calls and ("Bearer " + live_ticket.hex()[:63]) in credential_calls  # and anything that is NOT the ticket shape is judged as a device token, as before


async def test_the_ticket_path_refusal_takes_at_least_the_floor_of_time(rig, monkeypatch):
    pid, caps, ticket = offer_with_ticket(rig)
    monkeypatch.setattr(route, "REFUSAL_DELAY_S", 0.3)
    loop = asyncio.get_running_loop()
    t0 = loop.time()
    with pytest.raises(websockets.exceptions.InvalidStatus):
        await websockets.connect(rig.url(pid), additional_headers={"Authorization": "Bearer " + os.urandom(32).hex()})
    assert loop.time() - t0 >= 0.29


async def test_a_wrong_capability_does_not_burn_the_ticket(rig):
    pid, caps, ticket = offer_with_ticket(rig)
    for bad in (os.urandom(32), os.urandom(31), b"", caps["h"]):
        c = await phone_connect(rig, pid, ticket, bad)
        with pytest.raises(websockets.exceptions.ConnectionClosed) as e:
            await asyncio.wait_for(c.recv(), 3)
        assert e.value.rcvd is not None and e.value.rcvd.code == 1000 and e.value.rcvd.reason == ""
    assert rig.reg.counters.as_dict() == {"pipes": 1, "half": 0, "buffers": 0, "timers": 1}
    a = await phone_connect(rig, pid, ticket, caps["a"])  # the same ticket with the right capability still opens it
    await rig.settle()
    assert rig.reg.counters.half == 1
    await a.close()


async def test_two_valid_connects_with_one_ticket_exactly_one_claims(rig):
    pid, caps, ticket = offer_with_ticket(rig)
    first, second = await asyncio.gather(phone_connect(rig, pid, ticket, caps["a"]), phone_connect(rig, pid, ticket, caps["a"]))
    await rig.settle(10)
    assert rig.reg.counters.half == 1  # one took the phone side
    outcomes = []
    for c in (first, second):
        try:
            await asyncio.wait_for(c.recv(), 0.5)
            outcomes.append("data")
        except asyncio.TimeoutError:
            outcomes.append("held")
        except websockets.exceptions.ConnectionClosed as e:
            assert e.rcvd is not None and e.rcvd.code == 1000 and e.rcvd.reason == ""
            outcomes.append("closed")
    assert sorted(outcomes) == ["closed", "held"]
    for c in (first, second):
        await c.close()


async def test_a_used_ticket_is_refused_after_the_pipe_has_ended_and_while_it_lives(rig):
    pid, caps, ticket = offer_with_ticket(rig)
    a = await phone_connect(rig, pid, ticket, caps["a"])
    await rig.settle()
    again = await phone_connect(rig, pid, ticket, caps["a"])  # the phone side is taken: closed, nothing changes
    with pytest.raises(websockets.exceptions.ConnectionClosed):
        await asyncio.wait_for(again.recv(), 3)
    assert rig.reg.counters.half == 1
    await a.close()
    for _ in range(50):
        if rig.reg.open_pipes == 0:
            break
        await asyncio.sleep(0.05)
    assert rig.reg.open_pipes == 0
    with pytest.raises(websockets.exceptions.InvalidStatus) as e:
        await websockets.connect(rig.url(pid), additional_headers={"Authorization": "Bearer " + ticket.hex()})
    assert e.value.response.status_code == 404 and bytes(e.value.response.body) == b""


async def test_a_ticket_is_not_a_host_credential_and_a_ticket_of_pipe_a_does_not_open_pipe_b(rig):
    pid, caps, ticket = offer_with_ticket(rig)
    pid_b, caps_b, ticket_b = offer_with_ticket(rig)
    host_cap_with_the_ticket = await phone_connect(rig, pid, ticket, caps["h"])  # the ticket only ever claims the phone side: the host's capability does not fit it
    with pytest.raises(websockets.exceptions.ConnectionClosed):
        await asyncio.wait_for(host_cap_with_the_ticket.recv(), 3)
    with pytest.raises(websockets.exceptions.InvalidStatus) as e:
        await websockets.connect(rig.url(pid_b), additional_headers={"Authorization": "Bearer " + ticket.hex()})
    assert e.value.response.status_code == 404
    assert rig.reg.counters.half == 0 and rig.reg.open_pipes == 2


async def test_a_device_token_shaped_like_a_ticket_never_leaks_into_the_phone_path_and_is_the_same_404(rig, monkeypatch):
    pid, caps, ticket = offer_with_ticket(rig)
    looked_up = []

    async def accept_anything(header):  # even a lookup that would accept EVERY header as the computer's own device
        looked_up.append(header)
        return ("org1", "computer", "devH")

    monkeypatch.setattr(route, "_credential", accept_anything)
    lookalike = os.urandom(32).hex()  # 64 lower-case hex: the shape of a ticket, not the hash of this pipe's one
    with pytest.raises(websockets.exceptions.InvalidStatus) as e:
        await websockets.connect(rig.url(pid), additional_headers={"Authorization": "Bearer " + lookalike})
    assert e.value.response.status_code == 404 and bytes(e.value.response.body) == b""
    assert looked_up == []  # judged as a ticket, found nothing, and never handed on as a device token


def test_a_real_device_token_can_never_have_the_ticket_shape():
    import secrets

    from app.services.desktop_relay import TOKEN_PREFIX

    assert TOKEN_PREFIX == "sdt_" and not set(TOKEN_PREFIX) <= set("0123456789abcdef")  # `s` `t` `_` are no hex digits: the prefix alone rules every device token out
    for _ in range(2000):
        token = TOKEN_PREFIX + secrets.token_urlsafe(32)  # exactly how `issue_device_token` makes one
        assert route._ticket_of("Bearer " + token) is None and len(token) != 64


async def test_a_ticket_and_a_capability_never_appear_in_logs_errors_or_metrics(rig, caplog):
    import logging

    caplog.set_level(logging.DEBUG)
    pid, caps, ticket = offer_with_ticket(rig)
    secrets_ = [ticket.hex(), caps["a"].hex(), caps["h"].hex(), (hashlib.sha256(ticket).hexdigest())]
    wrong = os.urandom(32)
    bad = await phone_connect(rig, pid, ticket, wrong)
    with pytest.raises(websockets.exceptions.ConnectionClosed):
        await asyncio.wait_for(bad.recv(), 3)
    with pytest.raises(websockets.exceptions.InvalidStatus):
        await websockets.connect(rig.url(pid), additional_headers={"Authorization": "Bearer " + wrong.hex()})
    a = await phone_connect(rig, pid, ticket, caps["a"])
    await rig.settle()
    secrets_ += [wrong.hex()]
    await a.close()
    for _ in range(50):  # the pipe's end is what makes the registry log
        if rig.reg.open_pipes == 0:
            break
        await asyncio.sleep(0.05)
    # everything OUR code logged (the websockets library's own wire trace — both the test client's and uvicorn's — prints headers at DEBUG and is not ours; production runs at INFO)
    ours = "\n".join(r.getMessage() for r in caplog.records if not r.name.startswith("websockets"))
    assert "wp_pipe closed" in ours  # the capture did see our own log lines
    seen_text = ours + repr(rig.reg.snapshot()) + repr(rig.reg.refused) + repr(rig.reg.counters.as_dict())
    for s in secrets_:
        assert s not in seen_text
    assert "Bearer" not in ours


async def test_the_pipe_refuses_a_compression_offer_on_both_ways_in_and_every_other_route_still_negotiates(rig):
    """Android's OkHttp offers `permessage-deflate` on every upgrade and React Native cannot turn it off. The pipe carries only encrypted bytes: its 101 answer must carry NO
    `Sec-WebSocket-Extensions`, for a phone (ticket) and for a computer (device token); the chat hub's route is untouched (PO ruling 2026-12-09)."""
    from app.core.ws_protocol import PIPE_PATH_PREFIX

    assert route.router.routes[0].path.startswith(PIPE_PATH_PREFIX)  # the class and the route agree on where the pipe lives
    pid, caps, ticket = offer_with_ticket(rig)
    offer = {"Sec-WebSocket-Extensions": "permessage-deflate"}  # the shape OkHttp sends, set by hand
    a = await websockets.connect(rig.url(pid), additional_headers={"Authorization": "Bearer " + ticket.hex(), **offer}, compression=None, max_size=None)
    h = await websockets.connect(rig.url(pid), additional_headers={"Authorization": "Bearer org1:devH", **offer}, compression=None, max_size=None)
    assert "Sec-WebSocket-Extensions" not in a.response.headers and "Sec-WebSocket-Extensions" not in h.response.headers
    await a.send(caps["a"])
    await h.send(caps["h"])
    await rig.settle()
    await a.send(b"x" * 4000)  # and it still works, uncompressed
    assert await asyncio.wait_for(h.recv(), 3) == b"x" * 4000
    # and the library's own client, which offers compression by default, ends with none negotiated
    pid2, caps2, ticket2 = offer_with_ticket(rig)
    d = await websockets.connect(rig.url(pid2), additional_headers={"Authorization": "Bearer " + ticket2.hex()}, max_size=None)
    assert list(d.protocol.extensions) == []
    # the same pipe reached by a path that is spelled differently (percent-escaped letters, a query): decoded the way the router decodes it, so it is the pipe's and refuses too
    for spelled in (rig.url(pid2).replace("/wp/", "/%77p/"), rig.url(pid2).replace("/pipe/", "/%70ipe/"), rig.url(pid2) + "?x=1"):
        pid3, caps3, ticket3 = offer_with_ticket(rig)
        spelled = spelled.replace(pid2.hex(), pid3.hex())
        e = await websockets.connect(spelled, additional_headers={"Authorization": "Bearer " + ticket3.hex(), **offer}, compression=None, max_size=None)
        assert "Sec-WebSocket-Extensions" not in e.response.headers, spelled
        await e.close()
    # the contrast: any other route accepts the same offer
    other = await websockets.connect(f"ws://127.0.0.1:{rig.port}/other/echo")  # the same default client: here the server DOES settle on permessage-deflate
    assert [type(x).__name__ for x in other.protocol.extensions] == ["PerMessageDeflate"] and "Sec-WebSocket-Extensions" in other.response.headers
    for c in (a, h, d, other):
        await c.close()


def test_the_compression_refusal_recognises_every_spelling_the_router_sends_to_the_pipe_and_nothing_else():
    from app.core.ws_protocol import is_pipe_target

    pid = "ab" * 16
    for yes in (f"/wp/v1/pipe/{pid}", f"/wp/v1/pipe/{pid}?x=1", f"/%77p/v1/pipe/{pid}", f"/wp/v1/%70ipe/{pid}", f"/wp/v1/pipe/{pid[:-1]}%61", f"/wp/v1/pipe%2F{pid}"):  # the last: uvicorn decodes the whole path, so an escaped slash IS the pipe's slash
        assert is_pipe_target(yes), yes
    assert is_pipe_target(f"/wp/v1/pipe/{pid}/")  # a deliberate false positive: a trailing slash is a 404 at the router (exact match, no redirect), but refusing compression there costs nothing
    for no in ("/ws", "/api/v2/chat/ws", "/wp/v1/pipes/x", "/wp/v1/pipe", "/x/wp/v1/pipe/" + pid, "//wp/v1/pipe/" + pid, "/WP/v1/pipe/" + pid, "/wp/v1/pipe?/" + pid, ""):
        assert not is_pipe_target(no), no  # none of these reaches the pipe route (Starlette matches the decoded path literally, with case, and does not fold slashes or dots)
