"""[SID:5153 session exchange 10b-3a] the host stream: the service, its route, the guard's part in it and the switch that keeps all of it off — no database here (the SQL is in `test_5153_wp_pipe_db_realdb`).

THE CONDITIONS OF THE PO (12-08) AND WHAT HOLDS THEM:
  ① while the flag is off nothing runs: the route is the same answer as for a path that is not there, and no guard task exists   → `test_flag_off_*`
  ② a server with no open pipe and no open stream asks the database NOTHING (still takes offers)                                   → `test_a_quiet_server_*`
  ③ the guard's answer stays typed: a failed round never reads as «nobody is alive» — for the streams too                            → `test_a_failed_round_*` (+ the SQL half in the real-DB file)
Every test goes RED when the line it holds is taken out (mutation list in the PR).
"""
from __future__ import annotations

import asyncio
import re

import httpx
import pytest
from fastapi import FastAPI

from app.routers import wp_host_stream as route
from app.services import wp_host_streams as hs
from app.services import wp_pipe_guard as guardmod
from app.services import wp_pipe_registry as regmod
from app.services import wp_pipe_wiring as wiring
from tests.test_5153_wp_guard_core import CAP32, Clock, FakeConn, apply, guarded, offer, ready, until

pytestmark = pytest.mark.asyncio


@pytest.fixture(autouse=True)
def _no_wiring_state_leaks():
    yield
    wiring._streams = None  # the route tests set the service by hand; none of it may outlive its test
    wiring._guard = None

CAP_H = b"H" * 32
X_ID = b"X" * 32


def service(clock=None, **kw):
    reg, clock = guarded(clock)
    ready(reg)
    svc = hs.HostStreams(reg, clock=clock, **kw)
    svc.guard_apply(svc._now_ms(), set(), set())  # a round succeeded: streams may open
    return reg, svc, clock


def pid_of(reg, n: int) -> bytes:
    return offer(reg, n)


def put(svc, reg, n: int, setup: str | None = None) -> bytes:
    pid = pid_of(reg, n)
    svc.put(setup or f"comp{n}", pid, CAP_H, X_ID)
    return pid


# ══ one computer, one consumer ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════


async def test_a_second_stream_of_the_same_setup_supersedes_the_first():
    reg, svc, _ = service()
    first = svc.open("comp1", "tok1")
    second = svc.open("comp1", "tok2")
    assert first.closed and first.last_word == "superseded" and not second.closed
    assert svc.drain(first) == [hs.SUPERSEDED]  # the old line is told, once, then it ends
    assert svc.drain(first) == []
    assert svc._streams["comp1"] is second and svc.snapshot()["streams"] == 1
    svc.release(first)  # the old route finishing must not remove the new owner
    assert svc._streams["comp1"] is second
    await reg.aclose()


async def test_two_setups_never_see_each_others_frames():
    reg, svc, _ = service()
    a, b = svc.open("comp1", "t1"), svc.open("comp2", "t2")
    put(svc, reg, 1)
    assert len(svc.drain(a)) == 1 and svc.drain(b) == []
    put(svc, reg, 2)
    assert svc.drain(a) == [] and len(svc.drain(b)) == 1
    await reg.aclose()


# ══ the box: what is kept, what is sent again, what is never sent ═════════════════════════════════════════════════════════════════════════════


async def test_a_frame_is_at_most_256_bytes_and_carries_only_the_three_values():
    frame = hs.encode_offer(b"P" * 16, CAP_H, X_ID)
    assert len(frame) <= hs.FRAME_MAX and frame.startswith(b"event: wp_offer\ndata: ")
    assert set(re.findall(rb'"(\w+)":', frame)) == {b"pipe_id", b"cap_host", b"x_id"}
    with pytest.raises(ValueError):
        hs.encode_offer(b"P" * 16, b"H" * 200, X_ID)


async def test_phone_first_stream_drops_before_host_claim_one_resend():
    reg, svc, _ = service()
    s1 = svc.open("comp1", "t1")
    pid = put(svc, reg, 1)
    assert len(svc.drain(s1)) == 1 and svc.drain(s1) == []  # sent once down this connection
    svc.drop(s1, "disconnected")
    svc.release(s1)
    s2 = svc.open("comp1", "t1b")  # the computer comes back: the host side was never taken
    again = svc.drain(s2)
    assert len(again) == 1 and pid.hex().encode() in again[0]
    assert svc.drain(s2) == []  # once per connection
    await reg.aclose()


async def test_no_resend_after_host_claim_or_expiry_or_a_closed_pipe():
    reg, svc, clock = service()
    s1 = svc.open("comp1", "t1")
    p_claimed, p_closed, p_old = put(svc, reg, 1), None, None
    svc.put("comp1", p2 := offer(reg, 2), CAP_H, X_ID)
    p_closed = p2
    svc.drain(s1)
    reg._pipes[p_claimed].sides["h"].conn = FakeConn()  # the host side was taken
    reg.cancel(p_closed)  # a pipe that ended
    s2 = svc.open("comp1", "t1b")
    assert svc.drain(s2) == [] and svc.box_size("comp1") == 0  # neither is sent again, and the box let go of both
    p_old = offer(reg, 3)
    svc.put("comp1", p_old, CAP_H, X_ID)
    clock.advance((hs.OFFER_WINDOW_S + 1) * 1000)  # the 15-second window is over
    svc.guard_apply(svc._now_ms(), set(), set())  # (the guard kept looking meanwhile)
    s3 = svc.open("comp1", "t1c")
    assert svc.drain(s3) == [] and svc.box_size("comp1") == 0
    await reg.aclose()


async def test_overflow_refuses_the_offer_not_the_frame():
    reg, svc, _ = service()
    s = svc.open("comp1", "t1")
    for n in range(hs.BOX_MAX):
        svc.put("comp1", offer(reg, n + 1), CAP_H, X_ID)
    pid9 = offer(reg, 9)
    with pytest.raises(hs.BoxFull):
        svc.put("comp1", pid9, CAP_H, X_ID)
    assert svc.refused == {"box_full": 1} and svc.box_size("comp1") == hs.BOX_MAX
    assert len(svc.drain(s)) == hs.BOX_MAX  # every frame that was accepted is delivered — none was dropped to make room
    await reg.aclose()


async def test_a_setup_without_a_live_stream_cannot_be_offered_to():
    reg, svc, _ = service()
    with pytest.raises(hs.NoStream):
        svc.put("comp1", offer(reg, 1), CAP_H, X_ID)
    s = svc.open("comp1", "t1")
    svc.drop(s, "disconnected")
    with pytest.raises(hs.NoStream):  # a stream that ended is not a stream
        svc.put("comp1", offer(reg, 2), CAP_H, X_ID)
    assert svc.refused == {"no_stream": 2}
    await reg.aclose()


async def test_the_process_holds_at_most_its_streams_but_a_replacement_is_not_a_new_one():
    reg, svc, _ = service(streams_max=2)
    svc.open("c1", "t"), svc.open("c2", "t")
    with pytest.raises(hs.StreamLimit):
        svc.open("c3", "t")
    svc.open("c2", "t2")  # the same computer again: it takes its own place, not a third
    assert svc.snapshot()["streams"] == 2 and svc.refused == {"streams_full": 1}
    await reg.aclose()


# ══ the guard's part: a revoked token closes ITS stream; a guard that stopped closes them all ════════════════════════════════════════════════


async def test_the_guard_asks_about_the_exact_token_row_of_each_stream():
    reg, svc, _ = service()
    svc.open("comp1", "tokA"), svc.open("comp2", "tokB")
    _, asked = svc.guard_snapshot()
    assert sorted(asked) == [("comp1", "tokA"), ("comp2", "tokB")]
    await reg.aclose()


async def test_a_stream_the_database_does_not_vouch_for_ends_with_access_revoked_and_the_others_live():
    reg, svc, clock = service()
    s1, s2 = svc.open("comp1", "tokA"), svc.open("comp2", "tokB")
    svc.guard_apply(svc._now_ms(), {("comp1", "tokA"), ("comp2", "tokB")}, {("comp2", "tokB")})
    assert s1.closed and s1.last_word == "access_changed" and not s2.closed
    out = svc.drain(s1)
    assert len(out) == 1 and out[0].startswith(b"event: access_revoked") and b'"reason":"access_changed"' in out[0]
    with pytest.raises(hs.NoStream):
        svc.put("comp1", offer(reg, 1), CAP_H, X_ID)  # its computer now has no stream: an offer for it is refused
    await reg.aclose()


async def test_a_stream_opened_with_a_token_closes_when_that_token_is_revoked_even_if_another_token_lives():
    """the registry side of it: the guard asks `(setup, token)` PAIRS; a rotation changes the token id, so a stream of the old token is not vouched for — the SQL half is in the real-DB file"""
    reg, svc, _ = service()
    old = svc.open("comp1", "tok-old")
    _, asked = svc.guard_snapshot()
    assert asked == [("comp1", "tok-old")]
    svc.guard_apply(svc._now_ms(), set(asked), set())  # the database vouched for no stream: the new token's row is not this stream's
    assert old.closed
    new = svc.open("comp1", "tok-new")
    assert not new.closed
    await reg.aclose()


async def test_two_missed_periods_close_every_stream_and_none_opens_until_a_round_succeeds_again():
    reg, svc, clock = service()
    s = svc.open("comp1", "t1")
    clock.advance(guardmod.GUARD_PERIOD_S * 1000 * 2 + 1)
    svc.tick(s)  # the quiet stream looks at the clock
    assert s.closed and s.last_word == "guard_stale"
    with pytest.raises(hs.StreamUnavailable) as e:
        svc.open("comp1", "t1")
    assert e.value.word == "guard_not_ready"  # it needs a round again, and not the old stamp
    svc.guard_apply(svc._now_ms(), set(), set())
    assert not svc.open("comp1", "t1").closed
    await reg.aclose()


async def test_no_stream_opens_before_the_guards_first_success():
    reg, _ = guarded()
    ready(reg)
    svc = hs.HostStreams(reg)
    with pytest.raises(hs.StreamUnavailable) as e:
        svc.open("comp1", "t1")
    assert e.value.word == "guard_not_ready" and svc.refused == {"guard_not_ready": 1}
    await reg.aclose()


async def test_aclose_ends_every_stream_with_the_restart_word():
    reg, svc, _ = service()
    s = svc.open("comp1", "t1")
    await svc.aclose()
    assert s.closed and s.last_word == "process_restart" and svc.snapshot() == {"streams": 0, "boxed": 0}
    await reg.aclose()


# ══ the guard round with streams ══════════════════════════════════════════════════════════════════════════════════════════════════════════════


class Q:
    def __init__(self, answer=None) -> None:
        self.calls: list[tuple] = []
        self.answer = answer

    async def __call__(self, asked, streams=()):
        self.calls.append(([pid for pid, _ in asked], list(streams)))
        if self.answer is not None:
            return await self.answer(asked, streams) if asyncio.iscoroutinefunction(self.answer) else self.answer
        return guardmod.Alive(frozenset(pid for pid, _ in asked), frozenset(streams))


async def test_one_round_asks_the_pipes_and_the_streams_in_one_call_and_applies_both():
    reg, svc, _ = service()
    q = Q(answer=guardmod.Alive(frozenset(), frozenset({("comp2", "tB")})))
    g = guardmod.PipeGuard(reg, q, streams=svc)
    s1, s2 = svc.open("comp1", "tA"), svc.open("comp2", "tB")
    pid = offer(reg, 7)
    assert await g.round() is True
    assert len(q.calls) == 1 and q.calls[0][0] == [pid] and sorted(q.calls[0][1]) == [("comp1", "tA"), ("comp2", "tB")]
    assert s1.closed and not s2.closed and pid not in reg._pipes  # the pipe was not vouched for either: closed
    await reg.aclose()


async def test_a_failed_round_never_ends_a_stream_and_never_stamps_the_streams_clock():
    """(the third condition) a round that did not run is not read as «nobody is alive» — for the streams as for the pipes"""
    reg, svc, clock = service()
    s = svc.open("comp1", "t1")
    stamp = svc._ok_ms
    clock.advance(1000)
    for ans in (guardmod.Failed("replica"), guardmod.Failed("no_sentinel"), guardmod.Failed("error"), object()):
        g = guardmod.PipeGuard(reg, Q(answer=ans), streams=svc)
        assert await g.round() is False
        assert not s.closed and svc._ok_ms == stamp
    await reg.aclose()


async def test_an_empty_alive_answer_closes_exactly_the_streams_it_was_asked_about():
    reg, svc, _ = service()
    s = svc.open("comp1", "t1")
    g = guardmod.PipeGuard(reg, Q(answer=guardmod.Alive(frozenset(), frozenset())), streams=svc)
    assert await g.round() is True and s.closed  # a real, empty answer: this stream is not vouched for
    later = svc.open("comp1", "t1")  # opened AFTER that question: it is not in that answer, so it is left for the next round
    assert not later.closed
    await reg.aclose()


async def test_an_answer_speaks_only_about_the_stream_that_was_asked_about():
    """FINDING 1 of the code review: the statement takes time; a stream that was replaced meanwhile (superseded, or opened with a rotated token) is not the one the answer is about"""
    reg, svc, _ = service()
    old = svc.open("comp1", "tokA")
    asked_at, asked = svc.guard_snapshot()  # the question is put: (comp1, tokA)
    new = svc.open("comp1", "tokB")  # …and while the statement runs the computer comes back with a new token
    svc.guard_apply(asked_at, set(asked), set())  # the old answer: «tokA is not vouched for»
    assert old.closed and old.last_word == "superseded" and not new.closed  # the new owner is not closed by an answer about its predecessor
    # the other way: an answer that vouches for tokA does not vouch for tokB — and a revoked tokB is still found by the next round
    svc.guard_apply(asked_at, set(asked), {("comp1", "tokA")})
    assert not new.closed
    _, asked2 = svc.guard_snapshot()
    assert asked2 == [("comp1", "tokB")]
    svc.guard_apply(svc._now_ms(), set(asked2), set())
    assert new.closed and new.last_word == "access_changed"
    await reg.aclose()


async def test_a_box_of_a_computer_that_left_is_swept_by_the_guards_next_round_not_kept_for_ever():
    """FINDING 2: nothing may keep a plaintext capability past its window because no stream operation happened to touch the box"""
    reg, svc, clock = service()
    s = svc.open("comp1", "t1")
    put(svc, reg, 1)
    svc.drop(s, "disconnected")
    svc.release(s)
    assert svc.snapshot()["boxed"] == 1  # still inside its 15-second window: kept (a quick comeback is resent the frame)
    clock.advance((hs.OFFER_WINDOW_S + 1) * 1000)
    svc.guard_apply(svc._now_ms(), set(), set())  # a guard round — an empty one is enough
    assert svc.snapshot()["boxed"] == 0 and svc._box == {}
    await reg.aclose()


async def test_a_failed_round_still_lets_go_of_expired_frames_and_stamps_nothing():
    """the last review: a long outage of the database must not keep an expired plaintext capability resident — the sweep is local, needs no answer, and is no sign of a good round"""
    reg, svc, clock = service()
    s = svc.open("comp1", "t1")
    pid = put(svc, reg, 1)
    svc.drop(s, "disconnected")
    svc.release(s)
    stamp, ok = svc._ok_ms, reg._guard_ok_at
    clock.advance((hs.OFFER_WINDOW_S + 1) * 1000)
    g = guardmod.PipeGuard(reg, Q(answer=guardmod.Failed("error")), streams=svc)
    assert await g.round() is False
    assert svc.snapshot()["boxed"] == 0 and svc._ok_ms == stamp and reg._guard_ok_at == ok  # swept, and nothing was vouched for
    await reg.aclose()


async def test_a_round_that_asked_nothing_still_sweeps_the_boxes():
    reg, svc, clock = service()
    s = svc.open("comp1", "t1")
    pid = put(svc, reg, 1)
    svc.drop(s, "disconnected")
    svc.release(s)
    reg.cancel(pid)  # nothing is open any more: the round has nothing to ask
    clock.advance((hs.OFFER_WINDOW_S + 1) * 1000)
    g = guardmod.PipeGuard(reg, Q(), streams=svc)
    assert await g.round() is True and g.empty_rounds == 1 and svc.snapshot()["boxed"] == 0
    await reg.aclose()


# ══ condition ②: a quiet server asks the database nothing ═════════════════════════════════════════════════════════════════════════════════════


async def test_a_quiet_server_costs_the_database_no_statement_and_still_takes_offers():
    reg = regmod.PipeRegistry(quotas=regmod.NO_SLOT_QUOTAS, guard_required=True)
    svc = hs.HostStreams(reg)
    q = Q()
    g = guardmod.PipeGuard(reg, q, streams=svc, period_s=0.02)
    g.start()
    await until(lambda: g.empty_rounds >= 5)  # several periods with nothing open
    assert q.calls == [] and g.queries == 0  # not one statement
    assert reg._guard_gate() is None  # yet the registry is ready: an offer is taken
    pid = offer(reg, 1)
    g.kick()
    await until(lambda: len(q.calls) == 1)  # the pipe that came is looked at BEFORE it can be claimed
    assert q.calls[0][0] == [pid] and reg._pipes[pid].verified_at is not None
    await g.aclose()
    await reg.aclose()


async def test_an_open_stream_is_work_for_the_guard_and_a_closed_one_is_not():
    reg = regmod.PipeRegistry(quotas=regmod.NO_SLOT_QUOTAS, guard_required=True)
    svc = hs.HostStreams(reg)
    q = Q()
    g = guardmod.PipeGuard(reg, q, streams=svc, period_s=30)
    assert await g.round() is True and q.calls == [] and g.empty_rounds == 1
    s = svc.open("comp1", "t1")
    assert await g.round() is True and len(q.calls) == 1  # a stream alone makes the round a real one
    svc.drop(s, "disconnected")
    assert await g.round() is True and len(q.calls) == 1 and g.empty_rounds == 2
    await reg.aclose()


# ══ the route: the line, the slow reader, the refusals ═════════════════════════════════════════════════════════════════════════════════════════


class Wire:
    """a fake ASGI peer: records what the response sends; `receive` waits until told the client left"""

    def __init__(self, *, slow: bool = False) -> None:
        self.sent: list[dict] = []
        self.left = asyncio.Event()
        self.slow = slow

    async def receive(self) -> dict:
        await self.left.wait()
        return {"type": "http.disconnect"}

    async def send(self, msg: dict) -> None:
        if self.slow and msg["type"] == "http.response.body":
            await asyncio.sleep(3600)  # a reader that takes no bytes
        self.sent.append(msg)

    def body(self) -> bytes:
        return b"".join(m.get("body", b"") for m in self.sent if m["type"] == "http.response.body")


async def test_the_line_opens_with_a_first_byte_carries_the_frame_and_ends_with_the_final_one():
    reg, svc, _ = service()
    st = svc.open("comp1", "t1")
    w = Wire()
    task = asyncio.get_running_loop().create_task(route.HostStreamResponse(svc, st)({}, w.receive, w.send))
    await until(lambda: w.body().startswith(b": open\n\n"))
    start = w.sent[0]
    assert start["status"] == 200 and (b"content-type", b"text/event-stream; charset=utf-8") in start["headers"] and (b"cache-control", b"no-store") in start["headers"]
    pid = put(svc, reg, 1)
    await until(lambda: b"event: wp_offer" in w.body() and pid.hex().encode() in w.body())
    svc.open("comp1", "t2")  # a newer stream of the same computer
    await asyncio.wait_for(task, 3)
    assert w.body().endswith(hs.SUPERSEDED) and w.sent[-1].get("more_body") is False
    await reg.aclose()


async def test_a_reader_that_leaves_ends_the_stream_and_frees_its_place():
    reg, svc, _ = service()
    st = svc.open("comp1", "t1")
    w = Wire()
    task = asyncio.get_running_loop().create_task(route.HostStreamResponse(svc, st)({}, w.receive, w.send))
    await until(lambda: w.sent)
    w.left.set()
    await asyncio.wait_for(task, 3)
    assert svc.snapshot()["streams"] == 0 and svc.closed_words == {"disconnected": 1}
    await reg.aclose()


async def test_a_stream_that_does_not_read_is_closed_and_memory_stays_bounded(monkeypatch):
    """the PO's bound: a computer that stops reading is closed after the stall time and what it held goes with it (the whole process: 64 streams, 8 frames each)"""
    monkeypatch.setattr(route, "WRITE_STALL_S", 0.05)
    reg, svc, clock = service()
    tasks, wires = [], []
    for n in range(hs.STREAMS_MAX):
        st = svc.open(f"comp{n}", f"t{n}")
        w = Wire(slow=True)
        wires.append(w)
        tasks.append(asyncio.get_running_loop().create_task(route.HostStreamResponse(svc, st)({}, w.receive, w.send)))
    for n in range(hs.STREAMS_MAX):
        for k in range(3):  # (the registry's own budget is 256 pipes: 64 computers × 3 frames; a box holds at most 8 per computer, `test_overflow_refuses_the_offer_not_the_frame`)
            svc.put(f"comp{n}", offer(reg, 1000 + n * 10 + k), CAP_H, X_ID)
    assert svc.snapshot()["boxed"] == hs.STREAMS_MAX * 3
    await asyncio.wait_for(asyncio.gather(*tasks), 5)
    assert svc.snapshot()["streams"] == 0 and svc.closed_words == {"write_stalled": hs.STREAMS_MAX}
    clock.advance((hs.OFFER_WINDOW_S + 1) * 1000)
    svc.guard_apply(svc._now_ms(), set(), set())
    assert svc.snapshot()["boxed"] == 0  # and what the stalled computers held is let go when its window is over
    await reg.aclose()


@pytest.mark.parametrize("stall_on", ["start", "last"])
async def test_the_head_and_the_last_chunk_are_bounded_like_every_frame(monkeypatch, stall_on):
    """FINDING 4: a reader that blocks the head or the closing chunk must not hold the response (and its watcher task and place) for ever"""
    monkeypatch.setattr(route, "WRITE_STALL_S", 0.05)
    reg, svc, _ = service()
    st = svc.open("comp1", "t1")
    w = Wire()
    real = w.send

    async def send(msg):
        if (stall_on == "start" and msg["type"] == "http.response.start") or (stall_on == "last" and msg["type"] == "http.response.body" and msg.get("more_body") is False):
            await asyncio.sleep(3600)
        await real(msg)

    task = asyncio.get_running_loop().create_task(route.HostStreamResponse(svc, st)({}, w.receive, send))
    if stall_on == "last":
        await until(lambda: w.sent)
        svc.open("comp1", "t2")  # the line ends: the last chunk is the blocked one
    await asyncio.wait_for(task, 3)
    if stall_on == "start":
        assert svc.snapshot()["streams"] == 0 and svc.closed_words == {"write_stalled": 1}
    else:
        assert svc.snapshot()["streams"] == 1 and svc.closed_words == {"superseded": 1}  # (the new owner stays; the old line was counted once, for its first reason)
    await reg.aclose()


async def test_a_stream_of_a_service_whose_guard_stopped_is_closed_by_its_own_quiet_tick(monkeypatch):
    monkeypatch.setattr(hs, "TICK_S", 0.02)
    monkeypatch.setattr(route, "TICK_S", 0.02)
    reg, svc, clock = service()
    st = svc.open("comp1", "t1")
    w = Wire()
    task = asyncio.get_running_loop().create_task(route.HostStreamResponse(svc, st)({}, w.receive, w.send))
    await until(lambda: w.sent)
    clock.advance(guardmod.GUARD_PERIOD_S * 1000 * 2 + 1)
    await asyncio.wait_for(task, 3)
    assert b"event: access_revoked" in w.body() and b'"reason":"guard_stale"' in w.body()
    await reg.aclose()


def _app(svc) -> FastAPI:
    wiring._streams = svc
    app = FastAPI()
    app.include_router(route.router)
    return app


async def _get(app, path="/api/v2/desktop/relay/wp/stream", headers=None) -> httpx.Response:
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as c:
        return await c.get(path, headers=headers or {})


async def test_every_refusal_of_a_caller_without_a_live_token_is_the_answer_for_a_path_that_is_not_there(monkeypatch):
    reg, svc, _ = service()
    app = _app(svc)
    gone = await _get(app, "/api/v2/desktop/relay/wp/no-such-thing")
    assert gone.status_code == 404

    async def nobody(_h):
        return None

    async def broken(_h):
        raise RuntimeError("the database said no: secret-value-123")

    async def slow(_h):
        await asyncio.sleep(3600)

    monkeypatch.setattr(route, "LOOKUP_BUDGET_S", 0.05)
    seen = set()
    for lookup in (nobody, broken, slow):
        monkeypatch.setattr(route, "_host", lookup)
        r = await _get(app, headers={"Authorization": "Bearer sdt_x"})
        seen.add((r.status_code, r.content, r.headers["content-type"], r.headers["content-length"]))
    assert seen == {(gone.status_code, gone.content, gone.headers["content-type"], gone.headers["content-length"])}  # byte for byte
    wiring._streams = None
    r = await _get(app, headers={"Authorization": "Bearer sdt_x"})  # a service that is not there (a request between startup and the wiring): the same
    assert (r.status_code, r.content) == (gone.status_code, gone.content)
    await reg.aclose()


async def test_a_computer_with_a_live_token_is_told_the_truth_about_a_limit(monkeypatch):
    reg, svc, _ = service(streams_max=1)
    svc.open("other", "t")
    app = _app(svc)

    async def live(_h):
        return ("comp1", "tok1")

    monkeypatch.setattr(route, "_host", live)
    r = await _get(app, headers={"Authorization": "Bearer sdt_x"})
    assert r.status_code == 429 and r.content == b"" and r.headers["cache-control"] == "no-store"
    svc2 = hs.HostStreams(reg)  # the guard has not succeeded: nothing opens
    r = await _get(_app(svc2), headers={"Authorization": "Bearer sdt_x"})
    assert r.status_code == 503 and r.content == b"" and r.headers["retry-after"] == "5"
    await reg.aclose()


# ══ condition ①: the switch is off → nothing runs ═════════════════════════════════════════════════════════════════════════════════════════════


def test_flag_off_the_route_is_not_registered_and_answers_like_any_missing_path():
    from fastapi.testclient import TestClient

    from app.core.config import settings
    from app.main import app

    assert settings.wp_pipe_enabled is False
    assert not any("relay/wp/stream" in getattr(r, "path", "") for r in app.routes)
    c = TestClient(app, raise_server_exceptions=False)
    a = c.get("/api/v2/desktop/relay/wp/stream", headers={"Authorization": "Bearer sdt_x"})
    b = c.get("/api/v2/desktop/relay/wp/no-such-thing", headers={"Authorization": "Bearer sdt_x"})
    assert (a.status_code, a.content, a.headers["content-type"]) == (b.status_code, b.content, b.headers["content-type"]) and a.status_code == 404


def test_flag_off_no_guard_task_and_no_stream_service_exist():
    assert wiring.guard() is None and wiring.guard_task() is None and wiring.host_streams() is None
    src = open(__import__("app.main", fromlist=["x"]).__file__, encoding="utf-8").read()
    # the only place the line is started is behind `_wp_pipe_line_on()`, and every statement that follows it in that block is indented under it
    m = re.search(r"\n(?P<ind> +)if _wp_pipe_line_on\(\):[^\n]*\n(?P<body>(?:(?P=ind) {4}[^\n]*\n|\n)+)", src)
    blocks = re.findall(r"\n( +)if _wp_pipe_line_on\(\):[^\n]*\n((?:\1 {4}[^\n]*\n|\n)+)", src)
    assert m is not None and sum("_wp_wiring_start.start()" in body for _, body in blocks) == 1 and src.count("_wp_wiring_start.start()") == 1 and src.count("_wp_wiring.stop()") == 1
    assert sum("_wp_wiring.stop()" in body for _, body in blocks) == 1


async def test_flag_on_the_wiring_runs_one_guard_task_and_leaves_none_behind():
    regmod.reset_registry_for_tests(None)
    q = Q()
    try:
        g = await wiring.start(query=q)
        assert await wiring.start(query=q) is g  # a second start is the same guard
        task = wiring.guard_task()
        assert task is not None and not task.done() and wiring.host_streams() is not None
        await until(lambda: g.empty_rounds >= 1)
        assert q.calls == []  # and a quiet server asks nothing
        await wiring.stop()
        assert task.done() and wiring.guard() is None and wiring.guard_task() is None and wiring.host_streams() is None
    finally:
        regmod.reset_registry_for_tests(None)


async def test_a_start_that_fails_leaves_no_state_and_no_task(monkeypatch):
    """FINDING 5: nothing half-made is published — no globals, no guard task; the route then answers like a missing path"""
    regmod.reset_registry_for_tests(None)

    def boom(self):
        self._task = asyncio.get_running_loop().create_task(self.run())  # the loop was made, then something after it failed
        raise RuntimeError("cannot start")

    monkeypatch.setattr(guardmod.PipeGuard, "start", boom)
    try:
        before = {t for t in asyncio.all_tasks()}
        with pytest.raises(RuntimeError):
            await wiring.start(query=Q())
        assert wiring.guard() is None and wiring.host_streams() is None and wiring.guard_task() is None
        await asyncio.sleep(0)
        assert {t for t in asyncio.all_tasks() if not t.done()} <= before  # the half-made loop was cancelled and awaited
        app = FastAPI()
        app.include_router(route.router)
        r = await _get(app, headers={"Authorization": "Bearer sdt_x"})
        assert r.status_code == 404
    finally:
        regmod.reset_registry_for_tests(None)


async def test_the_line_is_valid_http_on_a_real_server_with_no_declared_length(monkeypatch):
    """FINDING 3: the fake peer of the other tests accepts any byte sequence; a real server (h11) refuses body bytes after `Content-Length: 0`. The head must declare no length and the frames must arrive chunked."""
    import uvicorn

    reg, svc, _ = service()
    wiring._streams = svc

    async def live(_h):
        return ("comp1", "tok1")

    monkeypatch.setattr(route, "_host", live)
    app = FastAPI()
    app.include_router(route.router)
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=0, log_level="warning", lifespan="off"))
    serving = asyncio.get_running_loop().create_task(server.serve())
    try:
        await until(lambda: server.started)
        port = server.servers[0].sockets[0].getsockname()[1]
        reader, writer = await asyncio.open_connection("127.0.0.1", port)
        writer.write(b"GET /api/v2/desktop/relay/wp/stream HTTP/1.1\r\nHost: t\r\nAuthorization: Bearer sdt_x\r\n\r\n")
        head = (await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), 3)).lower()
        assert head.startswith(b"http/1.1 200") and b"content-length" not in head and b"transfer-encoding: chunked" in head
        assert b"content-type: text/event-stream" in head and b"cache-control: no-store" in head
        buf = b""
        while b": open" not in buf:
            buf += await asyncio.wait_for(reader.read(1024), 3)
        pid = put(svc, reg, 1)
        while pid.hex().encode() not in buf:
            buf += await asyncio.wait_for(reader.read(1024), 3)
        assert b"event: wp_offer" in buf
        svc.open("comp1", "tok2")  # superseded: the line ends cleanly (the last chunk), the socket is closed by the server
        while not buf.endswith(b"0\r\n\r\n"):
            chunk = await asyncio.wait_for(reader.read(1024), 3)
            assert chunk, "the server closed the line without its last chunk"
            buf += chunk
        assert b"event: superseded" in buf
        writer.close()
    finally:
        server.should_exit = True
        await asyncio.wait_for(serving, 5)
        await reg.aclose()


def test_the_legacy_relay_stream_and_the_command_queue_know_nothing_of_the_host_stream():
    import app.routers.desktop_relay as legacy

    legacy_src = open(legacy.__file__, encoding="utf-8").read()
    assert "wp_offer" not in legacy_src and "wp_host_streams" not in legacy_src and "wp_pipe" not in legacy_src
    mine = open(route.__file__, encoding="utf-8").read() + open(hs.__file__, encoding="utf-8").read()
    assert not re.search(r"commands_to_send|DesktopCommand|relay_command|enqueue", mine), "the host stream reads and writes no relay command row"
