"""[SID:5153 session exchange 10a] the pipe registry before it has a caller: a CLOSED REGISTRY STAYS CLOSED · a role takes only a principal of its own kind · one owner cannot
take every slot. No route · no database · no caller of `offer` in the product (the registry is driven directly with a fake clock).

Every test here goes RED when the line it holds is taken out:
  - the `_closing` first line of `aclose` (and each way in that checks it) — the late offers of the gap, measured 12-08: four of four were taken before this;
  - the KIND in `find` (a phone key id and a setup id are both UUIDs);
  - the slot check, and the order in `offer` (every refusal before anything is made · the clock armed last).
"""
from __future__ import annotations

import asyncio
import hashlib

import pytest

from app.services import wp_pipe_registry as regmod
from app.services.wp_pipe import limits

pytestmark = pytest.mark.asyncio

HASHES = {"a": hashlib.sha256(b"a").digest(), "h": hashlib.sha256(b"h").digest()}
ZERO_TASKS_WORD = "_sweep"


def offer(reg, *, org="org1", member="m1", phone="phone1", computer="comp1"):
    return reg.offer(org_id=org, member_id=member, principals={"a": ("phone", phone), "h": ("computer", computer)}, cap_hashes=HASHES)


def sweepers() -> list:
    return [t for t in asyncio.all_tasks() if not t.done() and ZERO_TASKS_WORD in repr(t.get_coro())]


async def gone(reg) -> None:
    """what «nothing of this registry outlives the call» means, as numbers"""
    await asyncio.sleep(0)
    assert reg.open_pipes == 0
    assert reg.snapshot()["tasks"] == 0 and reg.snapshot()["preauth"] == 0
    assert reg._sweeper is None or reg._sweeper.done()
    assert sweepers() == []
    assert not reg._bg


# ── a closed registry stays closed ────────────────────────────────────────────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("yields", [0, 1, 2, 3])
async def test_an_offer_that_comes_while_aclose_waits_or_after_it_is_refused_and_leaves_nothing(yields):
    """the four cells measured 12-08 (scratchpad repro_gap): the late offer after 0 · 1 · 2 yields of `aclose`, and after it returned (3)"""
    reg = regmod.PipeRegistry()
    offer(reg)  # a first pipe: the clock exists
    outcome: dict = {}

    async def late():
        for _ in range(yields):
            await asyncio.sleep(0)
        try:
            outcome["pid"] = offer(reg, phone="phone2", computer="comp2")
        except regmod.RegistryClosing:
            outcome["closing"] = True

    t = asyncio.get_running_loop().create_task(late())
    await reg.aclose()
    await t
    assert outcome == {"closing": True}
    await gone(reg)
    assert reg.offer_refused == {"closing": 1}


async def test_a_closed_registry_takes_no_offer_no_find_no_claim_no_new_unauthenticated_socket():
    reg = regmod.PipeRegistry()
    pid = offer(reg)
    found = reg.find(pid, "org1", "phone", "phone1")
    assert found is not None
    pipe, role = found
    await reg.aclose()
    with pytest.raises(regmod.RegistryClosing):
        offer(reg)
    assert reg.find(pid, "org1", "phone", "phone1") is None
    assert reg.claim(pipe, role, b"\x00" * 32, object()) is False  # type: ignore[arg-type]
    assert reg.preauth_enter("203.0.113.9") is False and reg.snapshot()["preauth"] == 0
    await gone(reg)


async def test_closing_twice_is_harmless_and_the_registry_never_reopens():
    reg = regmod.PipeRegistry()
    offer(reg)
    await reg.aclose()
    await reg.aclose()
    with pytest.raises(regmod.RegistryClosing):
        offer(reg)
    await gone(reg)


async def test_the_clock_does_not_start_for_an_offer_that_was_refused():
    """the order of `offer`: a refusal (closing · malformed · owner share · budget) comes before the clock is armed — a refused offer makes no task"""
    reg = regmod.PipeRegistry(quotas={**regmod.SLOT_QUOTAS, "phone": 0})
    with pytest.raises(regmod.SlotLimit):
        offer(reg)
    with pytest.raises(ValueError):
        reg.offer(org_id="o", member_id="m", principals={"a": "x", "h": "y"}, cap_hashes=HASHES)  # type: ignore[dict-item]
    assert reg._sweeper is None and sweepers() == [] and reg.open_pipes == 0
    closing = regmod.PipeRegistry()
    await closing.aclose()
    with pytest.raises(regmod.RegistryClosing):
        offer(closing)
    assert closing._sweeper is None and sweepers() == []


async def test_a_serve_that_comes_after_the_pipe_ended_starts_nothing():
    reg = regmod.PipeRegistry()
    pid = offer(reg)
    pipe, role = reg.find(pid, "org1", "phone", "phone1")  # type: ignore[misc]
    await reg.aclose()
    await asyncio.wait_for(reg.serve(pipe, role), 1)
    assert pipe.tasks == [] and pipe.sides[role].task is None
    await gone(reg)


async def test_offer_outside_an_event_loop_fails_before_anything_exists():
    reg = regmod.PipeRegistry()
    coro = asyncio.to_thread(lambda: offer(reg))  # a thread with no running loop
    with pytest.raises(RuntimeError):
        await coro
    assert reg.open_pipes == 0 and reg.counters.as_dict() == regmod.PipeRegistry().counters.as_dict()


# ── a role takes only a principal of its own kind ─────────────────────────────────────────────────────────────────────────────────────────────


async def test_an_id_of_one_kind_never_takes_the_role_of_the_other():
    """a phone key id and a setup id are both UUIDs: even when they are the same string, the kind the caller authenticated as decides the role"""
    reg = regmod.PipeRegistry()
    same = "7f1c2a9e-0000-4000-8000-000000000001"
    pid = offer(reg, phone=same, computer=same)
    assert reg.find(pid, "org1", "phone", same)[1] == "a"  # type: ignore[index]
    assert reg.find(pid, "org1", "computer", same)[1] == "h"  # type: ignore[index]
    assert reg.find(pid, "org1", "tablet", same) is None
    other = offer(reg, phone="phone9", computer="comp9")
    assert reg.find(other, "org1", "computer", "phone9") is None  # a computer credential carrying a phone's id
    assert reg.find(other, "org1", "phone", "comp9") is None  # and the other way
    assert reg.find(other, "org2", "phone", "phone9") is None  # another organization
    await reg.aclose()


@pytest.mark.parametrize("principals", [
    {"a": "x", "h": "y"},
    {"a": ("computer", "x"), "h": ("computer", "y")},
    {"a": ("phone", "x"), "h": ("phone", "y")},
    {"a": ("phone", "x"), "h": ("computer", "")},
    {"a": ("phone", "x", "z"), "h": ("computer", "y")},
])
async def test_offer_refuses_a_principal_that_is_not_of_the_kind_its_role_takes(principals):
    reg = regmod.PipeRegistry()
    with pytest.raises(ValueError):
        reg.offer(org_id="o", member_id="m", principals=principals, cap_hashes=HASHES)
    assert reg.open_pipes == 0
    await reg.aclose()


async def test_drop_device_names_the_kind():
    reg = regmod.PipeRegistry()
    same = "same-id"
    p1 = offer(reg, phone=same, computer="c1")
    p2 = offer(reg, phone="p2", computer=same)
    assert reg.drop_device("phone", same) == 1  # only the pipe where it is the phone
    assert reg.find(p1, "org1", "phone", same) is None and reg.find(p2, "org1", "computer", same) is not None
    await reg.aclose()


# ── one owner cannot take every slot ──────────────────────────────────────────────────────────────────────────────────────────────────────────


async def test_the_provisional_numbers_are_the_ones_the_design_gives():
    """PROVISIONAL (reasoned upper bounds): if one changes, the design text and the 10b load test change with it"""
    assert regmod.SLOT_QUOTAS == {"phone": 2, "member": 4, "computer": 8, "org": 64}
    assert regmod.SLOT_QUOTAS["org"] * 4 == limits()["pipes"]  # a quarter of the pool


async def test_each_owner_kind_stops_at_its_own_share_and_only_that_owner():
    reg = regmod.PipeRegistry()
    # one phone key: 2
    for _ in range(2):
        offer(reg, phone="pA", computer=f"c{_}", member=f"m{_}", org="o1")
    with pytest.raises(regmod.SlotLimit) as e:
        offer(reg, phone="pA", computer="cX", member="mX", org="o1")
    assert e.value.which == "phone"
    offer(reg, phone="pB", computer="cX", member="mX", org="o1")  # another phone is not held back
    # one person: 4 (the phones differ)
    reg2 = regmod.PipeRegistry()
    for i in range(4):
        offer(reg2, phone=f"p{i}", computer=f"c{i}", member="mA")
    with pytest.raises(regmod.SlotLimit) as e:
        offer(reg2, phone="p9", computer="c9", member="mA")
    assert e.value.which == "member"
    offer(reg2, phone="p9", computer="c9", member="mB")
    # one computer: 8 (the phones and people differ)
    reg3 = regmod.PipeRegistry()
    for i in range(8):
        offer(reg3, phone=f"p{i}", computer="cH", member=f"m{i}")
    with pytest.raises(regmod.SlotLimit) as e:
        offer(reg3, phone="p9", computer="cH", member="m9")
    assert e.value.which == "computer"
    offer(reg3, phone="p9", computer="cOther", member="m9")
    # one organization: 64 (every owner below its own share)
    reg4 = regmod.PipeRegistry()
    for i in range(64):
        offer(reg4, phone=f"p{i}", computer=f"c{i}", member=f"m{i}", org="big")
    with pytest.raises(regmod.SlotLimit) as e:
        offer(reg4, phone="p99", computer="c99", member="m99", org="big")
    assert e.value.which == "org"
    offer(reg4, phone="p99", computer="c99", member="m99", org="small")  # another organization still has room
    for r in (reg, reg2, reg3, reg4):
        await r.aclose()


async def test_a_refused_offer_changes_nothing_and_a_closed_pipe_gives_its_slot_back():
    reg = regmod.PipeRegistry()
    pids = [offer(reg, phone="pA", computer=f"c{i}", member=f"m{i}") for i in range(2)]
    before = (reg.counters.as_dict(), reg.open_pipes, reg.snapshot()["tasks"])
    for _ in range(3):
        with pytest.raises(regmod.SlotLimit):
            offer(reg, phone="pA", computer="cZ", member="mZ")
    assert (reg.counters.as_dict(), reg.open_pipes, reg.snapshot()["tasks"]) == before
    assert reg.offer_refused == {"quota_phone": 3}
    assert reg.drop_device("computer", "c0") == 1  # one of the two ends: the slot comes back
    offer(reg, phone="pA", computer="cZ", member="mZ")
    assert pids  # (kept: the ids are only there to show both were taken)
    await reg.aclose()


async def test_the_global_budget_still_answers_pipe_limit_and_is_counted_apart():
    reg = regmod.PipeRegistry(quotas=regmod.NO_SLOT_QUOTAS)
    for i in range(limits()["pipes"]):
        offer(reg, phone=f"p{i}", computer=f"c{i}", member=f"m{i}")
    clock, tasks, counters = reg._sweeper, len(asyncio.all_tasks()), reg.counters.as_dict()
    with pytest.raises(regmod.PipeLimit) as e:
        offer(reg, phone="px", computer="cx", member="mx")
    assert not isinstance(e.value, regmod.SlotLimit)
    assert reg._sweeper is clock and len(asyncio.all_tasks()) == tasks and reg.counters.as_dict() == counters  # the refused offer made no task and moved no counter
    assert reg.offer_refused == {"pipes_full": 1} and reg.open_pipes == limits()["pipes"]
    await reg.aclose()


# ── what `offer` takes, and what it leaves when something fails after the machine was made ──────────────────────────────────────────────────────


@pytest.mark.parametrize("bad", [
    {"a": "x" * 32, "h": hashlib.sha256(b"h").digest()},  # a 32-character str is not a 32-byte hash: compare_digest(bytes, str) would raise inside the route
    {"a": bytearray(32), "h": hashlib.sha256(b"h").digest()},
    {"a": hashlib.sha256(b"a").digest(), "h": None},
])
async def test_a_capability_hash_must_be_exactly_32_bytes_of_bytes(bad):
    reg = regmod.PipeRegistry()
    with pytest.raises(ValueError):
        reg.offer(org_id="o", member_id="m", principals={"a": ("phone", "p"), "h": ("computer", "c")}, cap_hashes=bad)  # type: ignore[arg-type]
    assert reg.open_pipes == 0 and reg._sweeper is None
    await reg.aclose()


@pytest.mark.parametrize("org", [None, 7, b"org1", "", __import__("uuid").uuid4()])
async def test_the_organization_id_must_be_a_non_empty_str(org):
    """a UUID object and its str would be two different owners to the quota and `find` would raise on `.encode()`: only the one spelling is taken"""
    reg = regmod.PipeRegistry()
    with pytest.raises(ValueError):
        reg.offer(org_id=org, member_id="m", principals={"a": ("phone", "p"), "h": ("computer", "c")}, cap_hashes=HASHES)  # type: ignore[arg-type]
    assert reg.open_pipes == 0
    await reg.aclose()


async def test_an_offer_that_fails_after_the_machine_was_made_leaves_no_pipe_and_no_count(monkeypatch):
    reg = regmod.PipeRegistry()
    zero = reg.counters.as_dict()

    def boom(loop):
        raise RuntimeError("the clock could not start")

    monkeypatch.setattr(reg, "_ensure_sweeper", boom)
    with pytest.raises(RuntimeError):
        offer(reg)
    assert reg.open_pipes == 0 and reg.counters.as_dict() == zero and reg._sweeper is None
    assert reg.snapshot()["tasks"] == 0
    await reg.aclose()


# ── the flag alone refuses (no reliance on the map being empty) ───────────────────────────────────────────────────────────────────────────────────


async def test_with_the_flag_set_a_live_pipe_cannot_be_found_or_claimed_and_no_clock_starts_or_acts():
    clock = {"t": 0.0}
    reg = regmod.PipeRegistry(clock=lambda: clock["t"], sweep_s=3600)
    cap = b"\x07" * 32
    hashes = {"a": hashlib.sha256(cap).digest(), "h": hashlib.sha256(b"\x08" * 32).digest()}
    spare = reg.offer(org_id="org1", member_id="m1", principals={"a": ("phone", "phone2"), "h": ("computer", "comp2")}, cap_hashes=hashes)
    spare_pipe, spare_role = reg.find(spare, "org1", "phone", "phone2")  # type: ignore[misc]
    assert reg.claim(spare_pipe, spare_role, cap, object()) is True  # type: ignore[arg-type]  # the capability IS right: only the flag can make the next claim fail
    pid = reg.offer(org_id="org1", member_id="m1", principals={"a": ("phone", "phone1"), "h": ("computer", "comp1")}, cap_hashes=hashes)
    pipe, role = reg.find(pid, "org1", "phone", "phone1")  # type: ignore[misc]
    reg._closing = True  # the flag and nothing else: the pipe is still in the map, the clock still exists
    assert reg.find(pid, "org1", "phone", "phone1") is None
    assert reg.claim(pipe, role, cap, object()) is False  # type: ignore[arg-type]  # the same right capability
    assert reg.pending_add(object()) is False and reg.preauth_enter("203.0.113.9") is False  # type: ignore[arg-type]
    reg._sweeper.cancel()  # type: ignore[union-attr]
    await asyncio.gather(reg._sweeper, return_exceptions=True)  # type: ignore[arg-type]
    reg._sweeper = None
    reg._ensure_sweeper(asyncio.get_running_loop())
    assert reg._sweeper is None  # no clock for a registry that is going down
    clock["t"] += 10_000  # far past every limit: a clock that acted would close the pipe
    reg._sweep_once()
    assert not pipe.machine.closed
    reg._closing = False
    await reg.aclose()


# ── sockets that wait for their capability, and a shutdown that does not stop at the first failure ────────────────────────────────────────────────


class FakeConn:
    def __init__(self):
        self.closed_with = []

    async def receive(self):  # pragma: no cover - never read here
        await asyncio.sleep(3600)

    async def send_bytes(self, data):  # pragma: no cover
        pass

    async def close(self, code: int = 1000):
        self.closed_with.append(code)


async def test_aclose_closes_the_sockets_that_were_accepted_but_have_not_sent_their_capability():
    reg = regmod.PipeRegistry()
    waiting, other = FakeConn(), FakeConn()
    assert reg.pending_add(waiting) and reg.pending_add(other)
    reg.pending_discard(other)  # one of them sent its capability (the route let go of it)
    await reg.aclose()
    assert waiting.closed_with == [1000] and other.closed_with == []
    assert reg._pending == set()
    assert reg.pending_add(FakeConn()) is False  # a socket accepted after the call is not held either: the route closes it
    await gone(reg)


async def test_one_failing_step_does_not_stop_the_shutdown(monkeypatch):
    reg = regmod.PipeRegistry()
    for i in range(3):
        offer(reg, phone=f"p{i}", computer=f"c{i}", member=f"m{i}")
    assert reg.preauth_enter("203.0.113.9")
    real = reg._close_conn
    calls = []

    def flaky(conn):
        calls.append(1)
        if len(calls) == 1:
            raise RuntimeError("could not schedule the close")
        real(conn)

    for pipe in reg._pipes.values():
        for side in pipe.sides.values():
            side.conn = FakeConn()  # type: ignore[assignment]
    monkeypatch.setattr(reg, "_close_conn", flaky)
    await reg.aclose()  # does not raise
    assert len(calls) >= 3  # it kept going after the first failure
    await gone(reg)


async def test_one_waiting_socket_that_cannot_be_closed_does_not_leave_the_others_open(monkeypatch):
    reg = regmod.PipeRegistry()
    conns = [FakeConn() for _ in range(3)]
    for c in conns:
        assert reg.pending_add(c)
    real, calls = reg._close_conn, []

    def flaky(conn):
        calls.append(conn)
        if len(calls) == 1:
            raise RuntimeError("could not schedule the close")
        real(conn)

    monkeypatch.setattr(reg, "_close_conn", flaky)
    await reg.aclose()
    assert len(calls) == 3 and reg._pending == set()  # all three were tried and none is kept
    assert sum(1 for c in conns if c.closed_with == [1000]) == 2  # the two that could be scheduled were closed
    await gone(reg)


async def test_a_pipe_whose_one_side_cannot_be_closed_still_closes_the_other_side_and_everything_else(monkeypatch):
    reg = regmod.PipeRegistry()
    pid = offer(reg)
    pipe = reg._pipes[pid]
    a, h = FakeConn(), FakeConn()
    pipe.sides["a"].conn, pipe.sides["h"].conn = a, h  # type: ignore[assignment]
    real, calls = reg._close_conn, []

    def flaky(conn):
        calls.append(conn)
        if len(calls) == 1:
            raise RuntimeError("could not schedule the close")
        real(conn)

    monkeypatch.setattr(reg, "_close_conn", flaky)
    reg.drop_device("phone", "phone1")
    assert len(calls) == 2  # both sides were tried
    assert reg.open_pipes == 0 and pipe.sides["a"].conn is None and pipe.sides["h"].conn is None and pipe.machine.closed
    await reg.aclose()
    assert (a.closed_with, h.closed_with).count([1000]) == 1  # the one that could be scheduled was closed


@pytest.mark.parametrize("where", ["token", "pipe_object", "insert", "sweeper"])
async def test_an_offer_that_fails_anywhere_after_the_machine_was_made_returns_every_count(monkeypatch, where):
    reg = regmod.PipeRegistry()
    zero = reg.counters.as_dict()
    loop = asyncio.get_running_loop()
    if where == "sweeper":  # the pipe IS registered when the clock cannot start (`loop.create_task` raises): the way back out must leave the map too
        monkeypatch.setattr(loop, "create_task", lambda coro, **kw: (_ for _ in ()).throw(RuntimeError("cannot create a task")), raising=False)
    elif where == "token":
        monkeypatch.setattr(regmod.secrets, "token_bytes", lambda n: (_ for _ in ()).throw(RuntimeError("no entropy")))
    elif where == "pipe_object":
        monkeypatch.setattr(regmod, "_Pipe", lambda **kw: (_ for _ in ()).throw(RuntimeError("cannot build")))
    else:
        class Full(dict):
            def __setitem__(self, k, v):
                raise RuntimeError("cannot insert")

        monkeypatch.setattr(reg, "_pipes", Full())
    with pytest.raises(RuntimeError):
        offer(reg)
    assert reg.open_pipes == 0 and reg.counters.as_dict() == zero and reg._sweeper is None
    assert reg.closed_words == {"restart": 1} if where == "sweeper" else reg.closed_words == {}  # a registered pipe that is taken back is counted as one end; one that never was, as none
    monkeypatch.undo()
    offer(reg)  # the registry still works after the failure (a second offer is taken)
    assert reg.open_pipes == 1
    await reg.aclose()


async def test_the_rollback_of_a_failed_offer_does_not_read_the_clock_again():
    """a clock that fails after the machine was made must not keep its counts: the rollback reuses the time the machine was made at"""
    state = {"explode": False}

    def clock():
        if state["explode"]:
            raise RuntimeError("the clock failed")
        return 0.0

    reg = regmod.PipeRegistry(clock=clock)
    zero = reg.counters.as_dict()
    real = regmod.secrets.token_bytes

    def token(n):
        state["explode"] = True  # from here every clock read raises; then this step itself fails
        raise RuntimeError("no entropy")

    regmod.secrets.token_bytes = token
    try:
        with pytest.raises(RuntimeError, match="no entropy"):
            offer(reg)
    finally:
        regmod.secrets.token_bytes = real
        state["explode"] = False
    assert reg.counters.as_dict() == zero and reg.open_pipes == 0
    await reg.aclose()


async def test_the_rollback_of_a_registered_pipe_does_not_read_the_clock_either():
    """the same rule for the branch AFTER the pipe is in the map: a clock that fails while the clock task cannot start must not keep the counts"""
    state = {"explode": False}

    def clock():
        if state["explode"]:
            raise RuntimeError("the clock failed")
        return 0.0

    reg = regmod.PipeRegistry(clock=clock)
    zero = reg.counters.as_dict()
    loop = asyncio.get_running_loop()
    real = loop.create_task

    def no_task(coro, **kw):
        state["explode"] = True  # from here every clock read raises
        coro.close()
        raise RuntimeError("cannot create a task")

    loop.create_task = no_task  # type: ignore[method-assign]
    try:
        with pytest.raises(RuntimeError, match="cannot create a task"):
            offer(reg)
    finally:
        loop.create_task = real  # type: ignore[method-assign]
        state["explode"] = False
    assert reg.counters.as_dict() == zero and reg.open_pipes == 0 and reg._sweeper is None
    await reg.aclose()


async def test_a_coroutine_that_never_got_a_task_is_closed_not_left_unawaited(recwarn):
    import gc

    reg = regmod.PipeRegistry()
    loop = asyncio.get_running_loop()
    real = loop.create_task
    loop.create_task = lambda coro, **kw: (_ for _ in ()).throw(RuntimeError("no task"))  # type: ignore[method-assign]
    try:
        with pytest.raises(RuntimeError):
            offer(reg)
    finally:
        loop.create_task = real  # type: ignore[method-assign]
    gc.collect()
    assert not [w for w in recwarn.list if "never awaited" in str(w.message)]
    await reg.aclose()
