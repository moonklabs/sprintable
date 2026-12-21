"""[SID:5153 session exchange 10b-1] the guard's core, the claim gate and the start rule — no route · no database · no product caller of `offer`.

THE FIRST LINE OF THE REVIEW CHECKLIST (PO 12-08): a pipe is claimable only while the guard's last look at it is at most one period + 1 s old, and the gap that is left is
«after a revocation ≤ one period + 1 s · a byte channel only · no session · the next check closes it». Every test here goes RED when the line it holds is taken out:
  - `verified_at` / `VERIFY_VALID_MS` in `claim` · `guard_apply` closing the pipes that are not alive · the staleness gate (`_guard_gate`) in offer / find / find_by_ticket / claim
  - the ticket living in the phone side only (`find_by_ticket`) · the waiting-socket bounds · `cancel` · the guard's batched kick · the typed answer (a failed round touches nothing)
  - the worker rule (`worker_count` · `pipe_line_allowed` · main.py using it for both gates) · the static scan of deployment configuration.
"""
from __future__ import annotations

import asyncio
import hashlib
import os
import re
import sys

import pytest

from app.services import wp_pipe_guard as guardmod
from app.services import wp_pipe_registry as regmod

pytestmark = pytest.mark.asyncio

HASHES = {"a": hashlib.sha256(b"cap-a").digest(), "h": hashlib.sha256(b"cap-h").digest()}
CAPS = {"a": b"cap-a", "h": b"cap-h"}
CAP32 = {"a": b"A" * 32, "h": b"H" * 32}  # a real claim needs a 32-byte capability
HASH32 = {r: hashlib.sha256(c).digest() for r, c in CAP32.items()}
TICKET = b"T" * 32
TICKET_HASH = hashlib.sha256(TICKET).digest()


def ident(n: int = 1, **kw) -> regmod.PairIdentity:
    base = dict(org_id="org1", member_id="m1", phone_key_id=f"phone{n}", setup_id=f"comp{n}", pairing_id=f"pair{n}", pairing_generation=0, device_generation=0)
    base.update(kw)
    return regmod.PairIdentity(**base)


class Clock:
    def __init__(self) -> None:
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t

    def advance(self, ms: float) -> None:
        self.t += ms / 1000


class FakeConn:
    def __init__(self) -> None:
        self.closed_with: list = []

    async def receive(self) -> dict:
        await asyncio.sleep(3600)
        return {}

    async def send_bytes(self, data: bytes) -> None:
        pass

    async def close(self, code: int = 1000) -> None:
        self.closed_with.append(code)


def guarded(clock=None, **kw):
    clock = clock or Clock()
    reg = regmod.PipeRegistry(clock=clock, sweep_s=3600, quotas=regmod.NO_SLOT_QUOTAS, guard_required=True, **kw)
    return reg, clock


def apply(reg, asked, alive) -> None:
    """an answer that arrives at once: the question was put now"""
    reg.guard_apply(reg._now(), asked, alive)


def ready(reg) -> None:
    """a guard round that succeeded with nothing to look at: the registry takes offers"""
    apply(reg, set(), set())


def offer(reg, n: int = 1, *, identity=None, ticket_hash=TICKET_HASH):
    return reg.offer(org_id="org1", member_id="m1", principals={"a": ("phone", f"phone{n}"), "h": ("computer", f"comp{n}")}, cap_hashes=HASH32,
                     ticket_hash=ticket_hash, identity=identity if identity is not None else ident(n))


# ══ the claim gate: first look, and a look that is not too old ═══════════════════════════════════════════════════════════════════════════════


async def test_a_pipe_is_not_claimable_before_the_guard_verified_it():
    reg, _ = guarded()
    ready(reg)
    pid = offer(reg)
    pipe = reg._pipes[pid]
    assert reg.claim(pipe, "a", CAP32["a"], FakeConn()) is False  # the right capability, but nobody has looked at this pipe yet
    assert reg.refused == {"not_verified": 1}
    assert pipe.sides["a"].conn is None and pipe.machine.state == "OFFERED"  # a refusal that spends nothing: the machine and the side are untouched
    apply(reg, {pid}, {pid})  # the guard looks: the database still says the same pairing
    assert reg.claim(pipe, "a", CAP32["a"], FakeConn()) is True  # the same capability, the same ticket: the phone's second try goes through
    await reg.aclose()


async def test_a_pair_revoked_before_the_first_check_is_not_claimable():
    """PO: «첫 점검 前 짝 폐기 → claim 거절»"""
    reg, _ = guarded()
    ready(reg)
    pid = offer(reg)
    pipe = reg._pipes[pid]
    apply(reg, {pid}, set())  # the first look finds the pairing gone
    assert pipe.machine.closed and reg.closed_words == {"pair_changed": 1}
    assert reg.claim(pipe, "a", CAP32["a"], FakeConn()) is False
    assert reg.find_by_ticket(pid, TICKET_HASH) is None and reg.open_pipes == 0
    await reg.aclose()


async def test_a_stale_verification_is_refused_by_claim():
    reg, clock = guarded()
    ready(reg)
    pid = offer(reg)
    pipe = reg._pipes[pid]
    apply(reg, {pid}, {pid})
    clock.advance(regmod.VERIFY_VALID_MS)  # exactly one period + 1 s old: still counts
    apply(reg, set(), set())  # (the guard is alive: only THIS pipe's look ages — it was not asked about this round)
    assert reg.claim(pipe, "a", CAP32["a"], FakeConn()) is True
    reg2, clock2 = guarded()
    ready(reg2)
    pid2 = offer(reg2)
    pipe2 = reg2._pipes[pid2]
    apply(reg2, {pid2}, {pid2})
    clock2.advance(regmod.VERIFY_VALID_MS + 1)  # one ms older: refused, and refreshing the look makes it claimable again
    apply(reg2, set(), set())
    assert reg2.claim(pipe2, "a", CAP32["a"], FakeConn()) is False and reg2.refused == {"not_verified": 1}
    apply(reg2, {pid2}, {pid2})
    assert reg2.claim(pipe2, "a", CAP32["a"], FakeConn()) is True
    await reg.aclose()
    await reg2.aclose()


async def test_a_generation_change_between_verify_and_claim_is_closed_by_the_next_check_and_no_byte_flows():
    """the gap, as numbers: verified → (the pairing moves in the database) → claim is taken (a byte channel only) → the next check closes it and nothing was ever copied"""
    reg, clock = guarded()
    ready(reg)
    pid = offer(reg)
    pipe = reg._pipes[pid]
    apply(reg, {pid}, {pid})
    clock.advance(1000)  # inside the window: the pairing changed in the database meanwhile, nobody has looked yet
    conn_a, conn_h = FakeConn(), FakeConn()
    assert reg.claim(pipe, "a", CAP32["a"], conn_a) and reg.claim(pipe, "h", CAP32["h"], conn_h)  # both ends are taken: a byte channel
    assert pipe.paired.is_set()
    clock.advance(1000)
    apply(reg, {pid}, set())  # the next check: the identity no longer holds
    await asyncio.sleep(0)
    assert pipe.machine.closed and reg.closed_words == {"pair_changed": 1} and reg.open_pipes == 0
    assert all(d.size == 0 and not d.queue for d in pipe.to.values())  # not one byte was ever waiting in either direction
    assert conn_a.closed_with == [1000] and conn_h.closed_with == [1000]
    await reg.aclose()


async def test_a_round_asks_only_about_pipes_that_existed_and_leaves_a_later_offer_for_the_next_round():
    reg, _ = guarded()
    ready(reg)
    p1 = offer(reg, 1)
    asked = {pid for pid, _ in reg.guard_snapshot()[1]}
    p2 = offer(reg, 2)  # offered after the question was put
    apply(reg, asked, {p1})
    assert reg._pipes[p1].verified_at is not None
    assert reg._pipes[p2].verified_at is None and not reg._pipes[p2].machine.closed
    await reg.aclose()


# ══ the registry shuts itself when the guard stops ═══════════════════════════════════════════════════════════════════════════════════════════


async def test_offers_are_refused_before_the_guards_first_success():
    reg, _ = guarded()
    with pytest.raises(regmod.RegistryNotReady):
        offer(reg)
    assert reg.offer_refused == {"guard_not_ready": 1} and reg.open_pipes == 0 and reg._sweeper is None
    ready(reg)
    offer(reg)
    await reg.aclose()


async def test_two_missed_periods_close_every_pipe_and_refuse_new_offers():
    reg, clock = guarded()
    ready(reg)
    pids = [offer(reg, n) for n in (1, 2, 3)]
    for pid in pids:
        apply(reg, {pid}, {pid})
    clock.advance(regmod.GUARD_STALE_MS)  # exactly two periods: still fine
    offer(reg, 4)
    clock.advance(1)  # one ms more: the next offer finds the guard stale
    with pytest.raises(regmod.RegistryNotReady):
        offer(reg, 5)
    assert reg.open_pipes == 0 and reg.closed_words == {"guard_stale": 4}
    assert reg.offer_refused == {"guard_stale": 1}
    ready(reg)  # a round that succeeds opens the registry again
    offer(reg, 6)
    await reg.aclose()


async def test_a_stale_guard_is_detected_by_the_next_find_and_claim_even_without_any_clock_task():
    """no sweeper runs (`sweep_s` is an hour) and no guard task exists: the staleness check is in the calls themselves"""
    for which in ("find", "find_by_ticket", "claim"):
        reg, clock = guarded()
        ready(reg)
        pid = offer(reg)
        pipe = reg._pipes[pid]
        apply(reg, {pid}, {pid})
        clock.advance(regmod.GUARD_STALE_MS + 1)
        if which == "find":
            assert reg.find(pid, "org1", "computer", "comp1") is None
        elif which == "find_by_ticket":
            assert reg.find_by_ticket(pid, TICKET_HASH) is None
        else:
            assert reg.claim(pipe, "a", CAP32["a"], FakeConn()) is False
        assert reg.open_pipes == 0 and reg.closed_words == {"guard_stale": 1}, which
        await reg.aclose()


async def test_a_long_pause_of_the_event_loop_closes_everything_and_the_next_round_reopens():
    """the price of failing closed: a pause longer than two periods takes the pipes down — stated, and recoverable by the next successful round"""
    reg, clock = guarded()
    ready(reg)
    offer(reg)
    clock.advance(60_000)  # a minute of nothing
    with pytest.raises(regmod.RegistryNotReady):
        offer(reg, 2)
    assert reg.open_pipes == 0
    ready(reg)
    offer(reg, 3)
    await reg.aclose()


# ══ the ticket lives in the phone side only ══════════════════════════════════════════════════════════════════════════════════════════════════


async def test_a_ticket_finds_its_own_pipe_and_only_the_phone_role():
    reg, _ = guarded()
    ready(reg)
    pid = offer(reg)
    found = reg.find_by_ticket(pid, TICKET_HASH)
    assert found is not None and found[1] == "a" and found[0].pipe_id == pid
    await reg.aclose()


async def test_a_ticket_is_not_a_host_credential():
    reg, _ = guarded()
    ready(reg)
    pid = offer(reg)
    pipe = reg._pipes[pid]
    assert pipe.sides["h"].ticket_hash is None  # the host side has no ticket at all
    for wrong in (HASH32["h"], HASH32["a"], hashlib.sha256(b"x").digest(), b"", b"\x00" * 31, b"\x00" * 33):
        assert reg.find_by_ticket(pid, wrong) is None
    await reg.aclose()


async def test_a_ticket_of_pipe_a_does_not_open_pipe_b():
    reg, _ = guarded()
    ready(reg)
    a = offer(reg, 1, ticket_hash=hashlib.sha256(b"ticket-a").digest())
    b = offer(reg, 2, ticket_hash=hashlib.sha256(b"ticket-b").digest())
    assert reg.find_by_ticket(a, hashlib.sha256(b"ticket-b").digest()) is None
    assert reg.find_by_ticket(b, hashlib.sha256(b"ticket-a").digest()) is None
    assert reg.find_by_ticket(a, hashlib.sha256(b"ticket-a").digest()) is not None
    # a pipe id of another process or one that is not here
    assert reg.find_by_ticket(b"\x00" * 16, hashlib.sha256(b"ticket-a").digest()) is None
    await reg.aclose()


async def test_a_wrong_capability_does_not_burn_the_ticket_and_a_used_ticket_is_refused():
    reg, _ = guarded()
    ready(reg)
    pid = offer(reg)
    apply(reg, {pid}, {pid})
    pipe, role = reg.find_by_ticket(pid, TICKET_HASH)
    assert reg.claim(pipe, role, b"W" * 32, FakeConn()) is False  # a wrong capability
    assert reg.find_by_ticket(pid, TICKET_HASH) is not None  # the ticket is still good: the real phone can still come
    assert reg.claim(pipe, role, CAP32["a"], FakeConn()) is True
    assert reg.claim(pipe, role, CAP32["a"], FakeConn()) is False  # the phone side is taken: a second connect with the same ticket and capability is refused
    await reg.aclose()


async def test_two_valid_connects_with_the_same_ticket_exactly_one_claims_and_a_wrong_one_does_not_decide_it():
    reg, _ = guarded()
    ready(reg)
    pid = offer(reg)
    apply(reg, {pid}, {pid})

    async def connect(cap: bytes) -> bool:
        await asyncio.sleep(0)
        found = reg.find_by_ticket(pid, TICKET_HASH)
        if found is None:
            return False
        pipe, role = found
        return reg.claim(pipe, role, cap, FakeConn())

    results = await asyncio.gather(connect(CAP32["a"]), connect(b"W" * 32), connect(CAP32["a"]))
    assert sorted(results) == [False, False, True]
    await reg.aclose()


# ══ waiting sockets are bounded ══════════════════════════════════════════════════════════════════════════════════════════════════════════════


async def test_waiting_sockets_are_bounded_per_pipe_role_and_globally_and_a_refusal_changes_nothing(monkeypatch):
    reg, _ = guarded()
    ready(reg)
    pid = offer(reg)
    key = (pid, "a")
    conns = [FakeConn() for _ in range(regmod.PENDING_PER_PIPE_ROLE)]
    assert all(reg.pending_add(c, key) for c in conns)
    over = FakeConn()
    assert reg.pending_add(over, key) is False  # the third waiting socket for this pipe and role
    assert reg.refused == {"pending_full": 1} and reg.open_pipes == 1 and reg._pipes[pid].machine.state == "OFFERED"
    assert reg.pending_add(FakeConn(), (pid, "h")) is True  # another role of the same pipe is its own count
    reg.pending_discard(conns[0])
    assert reg.pending_add(over, key) is True  # a discarded socket gives its place back
    monkeypatch.setattr(regmod, "PENDING_GLOBAL", len(reg._pending))  # the whole-process bound is reached
    assert reg.pending_add(FakeConn(), (b"x" * 16, "a")) is False
    assert reg.refused == {"pending_full": 2}
    await reg.aclose()
    assert reg._pending == set() and reg._pending_by_key == {} and reg._pending_keys == {}


async def test_the_waiting_bookkeeping_returns_to_zero_when_every_socket_is_discarded():
    reg, _ = guarded()
    ready(reg)
    pid = offer(reg)
    cs = [FakeConn(), FakeConn()]
    for c in cs:
        reg.pending_add(c, (pid, "a"))
    for c in cs:
        reg.pending_discard(c)
        reg.pending_discard(c)  # twice: harmless
    assert reg._pending == set() and reg._pending_by_key == {} and reg._pending_keys == {}
    await reg.aclose()


# ══ cancel ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════


async def test_cancel_is_idempotent_gives_everything_back_and_is_counted_as_cancelled():
    reg, _ = guarded()
    ready(reg)
    zero = reg.counters.as_dict()
    pid = offer(reg)
    assert reg.cancel(pid) is True
    assert reg.cancel(pid) is False and reg.cancel(b"\x00" * 16) is False
    assert reg.open_pipes == 0 and reg.counters.as_dict() == zero and reg.closed_words == {"cancelled": 1}
    await reg.aclose()


# ══ what the registry says about its refusals ═════════════════════════════════════════════════════════════════════════════════════════════════


async def test_refusal_reasons_are_counted_without_any_secret():
    reg, clock = guarded()
    with pytest.raises(regmod.RegistryNotReady):
        offer(reg)
    ready(reg)
    pid = offer(reg)
    pipe = reg._pipes[pid]
    reg.claim(pipe, "a", CAP32["a"], FakeConn())  # not verified
    apply(reg, {pid}, {pid})
    reg.claim(pipe, "a", b"W" * 32, FakeConn())  # wrong capability
    reg.pending_add(FakeConn(), (pid, "a"))
    reg.pending_add(FakeConn(), (pid, "a"))
    reg.pending_add(FakeConn(), (pid, "a"))  # full
    words = reg.refusals()
    assert words == {"offer:guard_not_ready": 1, "connect:not_verified": 1, "connect:bad_cap": 1, "connect:pending_full": 1}
    blob = repr(words)
    assert re.fullmatch(r"[a-z_:{}\d', ]+", blob)  # words and counts only
    for secret in (CAP32["a"], CAP32["h"], TICKET, pid.hex().encode(), b"org1", b"phone1"):
        assert secret.decode("latin-1") not in blob
    await reg.aclose()


async def test_a_guarded_registry_needs_the_ticket_and_the_identity_and_an_unguarded_one_does_not():
    reg, _ = guarded()
    ready(reg)
    with pytest.raises(ValueError):
        reg.offer(org_id="org1", member_id="m1", principals={"a": ("phone", "p"), "h": ("computer", "c")}, cap_hashes=HASH32)
    with pytest.raises(ValueError):
        offer(reg, ticket_hash=b"short")
    with pytest.raises(ValueError):
        reg.offer(org_id="org1", member_id="m1", principals={"a": ("phone", "p"), "h": ("computer", "c")}, cap_hashes=HASH32, ticket_hash=TICKET_HASH)  # no identity
    assert reg.open_pipes == 0
    plain = regmod.PipeRegistry(quotas=regmod.NO_SLOT_QUOTAS)  # the measurement / test registry
    plain.offer(org_id="org1", member_id="m1", principals={"a": ("phone", "p"), "h": ("computer", "c")}, cap_hashes=HASH32)
    with pytest.raises(ValueError):
        plain.offer(org_id="org1", member_id="m1", principals={"a": ("phone", "p2"), "h": ("computer", "c2")}, cap_hashes=HASH32, ticket_hash=b"short")
    await reg.aclose()
    await plain.aclose()


async def test_the_process_registry_is_built_guarded():
    regmod.reset_registry_for_tests(None)
    try:
        assert regmod.registry().guard_required is True
    finally:
        await regmod.registry().aclose()
        regmod.reset_registry_for_tests(None)


# ══ the guard loop ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════


class Counting:
    def __init__(self, answer=None) -> None:
        self.calls: list[list] = []
        self.answer = answer

    async def __call__(self, asked):
        self.calls.append([pid for pid, _ in asked])
        if callable(self.answer):
            return await self.answer(asked)
        return guardmod.Alive(frozenset(pid for pid, _ in asked))


async def test_a_round_marks_the_alive_and_closes_the_others():
    reg = regmod.PipeRegistry(quotas=regmod.NO_SLOT_QUOTAS, guard_required=True)
    apply(reg, set(), set())
    p1, p2 = offer(reg, 1), offer(reg, 2)
    q = Counting(lambda asked: _alive_only(asked, p1))
    g = guardmod.PipeGuard(reg, q)
    assert await g.round() is True
    assert reg._pipes[p1].verified_at is not None and p2 not in reg._pipes and reg.closed_words == {"pair_changed": 1}
    await reg.aclose()


async def _alive_only(asked, keep):
    return guardmod.Alive(frozenset({keep}))


@pytest.mark.parametrize("how", ["raises", "failed", "timeout", "garbage"])
async def test_a_failed_round_touches_nothing_and_is_counted_by_word(how):
    reg = regmod.PipeRegistry(quotas=regmod.NO_SLOT_QUOTAS, guard_required=True)
    apply(reg, set(), set())
    pid = offer(reg)
    before = reg._guard_ok_at

    async def answer(asked):
        if how == "raises":
            raise RuntimeError("the database said no: secret-value-123")
        if how == "failed":
            return guardmod.Failed("replica")
        if how == "timeout":
            await asyncio.sleep(3600)
        return object()

    g = guardmod.PipeGuard(reg, Counting(answer), deadline_s=0.05)
    assert await g.round() is False
    assert not reg._pipes[pid].machine.closed and reg._pipes[pid].verified_at is None and reg._guard_ok_at == before  # a failure is never read as «nobody is alive»
    word = {"raises": "error", "failed": "replica", "timeout": "timeout", "garbage": "bad_answer"}[how]
    assert g.failures == {word: 1}
    await reg.aclose()


async def until(cond, limit: float = 5.0) -> None:
    """wait for a condition by looking, never by guessing a duration (a loaded CI machine is slow, not wrong)"""
    t = asyncio.get_running_loop().time() + limit
    while not cond():
        assert asyncio.get_running_loop().time() < t, "the condition never came"
        await asyncio.sleep(0.005)


@pytest.mark.parametrize("n", [1, 8, 64])
async def test_n_offers_in_one_period_cost_at_most_one_extra_guard_query(n):
    reg = regmod.PipeRegistry(quotas=regmod.NO_SLOT_QUOTAS, guard_required=True)
    q = Counting()
    g = guardmod.PipeGuard(reg, q, period_s=30)  # no regular round comes during this test: every extra query is a kick's
    g.start()
    await until(lambda: g.empty_rounds == 1)  # the first regular round runs at once (nothing is open: it asks the database nothing)
    pids = [offer(reg, i + 1) for i in range(n)]
    for _ in pids:
        g.kick()  # N wake-ups with no yield between them
    await until(lambda: len(q.calls) == 1)
    await asyncio.sleep(0.05)  # a second extra round, if one were wrongly made, would show here
    assert len(q.calls) == 1 and g.queries == 1  # ONE extra statement for all N offers
    assert set(q.calls[0]) == set(pids)  # and it asked about EVERY pipe offered
    assert all(reg._pipes[p].verified_at is not None for p in pids)
    await g.aclose()
    await reg.aclose()


async def test_a_kick_after_the_extra_round_waits_for_the_regular_one():
    reg = regmod.PipeRegistry(quotas=regmod.NO_SLOT_QUOTAS, guard_required=True)
    q = Counting()
    g = guardmod.PipeGuard(reg, q, period_s=0.4)
    g.start()
    await until(lambda: g.empty_rounds == 1)
    t0 = len(q.calls)
    offer(reg, 1)
    g.kick()
    await until(lambda: len(q.calls) == t0 + 1)
    p2 = offer(reg, 2)
    g.kick()  # the extra round of this period is spent
    await until(lambda: len(q.calls) >= t0 + 2)  # the regular round comes (within the period) and looks at it
    assert p2 in q.calls[t0 + 1] and g.queries <= t0 + 3
    await g.aclose()
    await reg.aclose()


async def test_a_second_kick_in_the_same_period_makes_no_round():
    reg = regmod.PipeRegistry(quotas=regmod.NO_SLOT_QUOTAS, guard_required=True)
    q = Counting()
    g = guardmod.PipeGuard(reg, q, period_s=30)  # the regular round of this period is far away
    g.start()
    await until(lambda: g.empty_rounds == 1)
    offer(reg, 1)
    g.kick()
    await until(lambda: len(q.calls) == 1)
    offer(reg, 2)
    g.kick()
    await asyncio.sleep(0.1)
    assert len(q.calls) == 1  # the extra round of this period was spent: the second pipe waits for the regular one
    await g.aclose()
    await reg.aclose()


async def test_a_late_answer_is_worth_what_the_question_was_worth_and_claim_refuses_it():
    """FINDING 1 of the code review: the stamp is the moment the question was PUT; an answer that comes after a slow query or a paused loop does not buy a fresh look"""
    reg, clock = guarded()
    apply(reg, set(), set())
    pid = offer(reg)
    pipe = reg._pipes[pid]

    async def slow(asked):
        clock.advance(regmod.VERIFY_VALID_MS + 1000)  # the query takes 7 s (still inside two periods: the guard itself is fine)
        return guardmod.Alive(frozenset(p for p, _ in asked))

    g = guardmod.PipeGuard(reg, slow, deadline_s=5, clock=clock)
    clock.advance(1000)  # (so that the question's moment is newer than the guard's last success: the test can tell the stamps apart)
    t0 = reg._now()
    assert await g.round() is True
    assert pipe.verified_at == t0 and reg._now() - t0 > regmod.VERIFY_VALID_MS and not pipe.machine.closed  # stamped with the moment the question was put
    assert reg.claim(pipe, "a", CAP32["a"], FakeConn()) is False and reg.refused == {"not_verified": 1}
    assert reg._guard_ok_at == t0  # and the guard's own freshness counts from the question too, never backwards
    apply(reg, {pid}, {pid})
    assert reg.claim(pipe, "a", CAP32["a"], FakeConn()) is True
    await reg.aclose()


async def test_an_older_round_never_makes_a_pipe_or_the_guard_look_older_than_a_newer_one():
    reg, clock = guarded()
    apply(reg, set(), set())
    pid = offer(reg)
    clock.advance(2000)
    reg.guard_apply(reg._now(), {pid}, {pid})  # the newer round answers first
    newer = reg._pipes[pid].verified_at
    reg.guard_apply(reg._now() - 1500, {pid}, {pid})  # the older one arrives after it
    assert reg._pipes[pid].verified_at == newer
    await reg.aclose()


async def test_the_clock_enforces_the_guards_two_periods_even_when_bytes_keep_flowing():
    """FINDING 2: no offer · find · claim comes, only the sweeper runs"""
    reg, clock = guarded()
    apply(reg, set(), set())
    pid = offer(reg)
    apply(reg, {pid}, {pid})
    reg._sweep_once()
    assert reg.open_pipes == 1  # a fresh guard: the clock leaves it
    clock.advance(regmod.GUARD_STALE_MS + 1)
    reg._sweep_once()
    assert reg.open_pipes == 0 and reg.closed_words == {"guard_stale": 1}
    await reg.aclose()


async def test_the_sweeper_survives_a_round_that_raises():
    reg = regmod.PipeRegistry(sweep_s=0.01, quotas=regmod.NO_SLOT_QUOTAS)
    calls = {"n": 0}

    def bad():
        calls["n"] += 1
        raise RuntimeError("one bad round")

    reg._sweep_once = bad  # type: ignore[method-assign]
    reg.offer(org_id="o", member_id="m", principals={"a": ("phone", "p"), "h": ("computer", "c")}, cap_hashes=HASH32)  # an offer starts the clock
    await until(lambda: calls["n"] >= 3)  # it kept going after the first failure
    assert reg._sweeper is not None and not reg._sweeper.done()
    del reg._sweep_once
    await reg.aclose()


async def test_fail_closed_finishes_its_job_the_next_time_even_when_a_pipe_would_not_close(monkeypatch):
    """FINDING 3: a pipe whose close step raised is closed by the next gate call, not left open for good; waiting sockets are closed too"""
    reg, clock = guarded()
    apply(reg, set(), set())
    pid = offer(reg)
    pipe = reg._pipes[pid]
    waiting = FakeConn()
    assert reg.pending_add(waiting, (pid, "a"))
    real = reg._drop
    state = {"n": 0}

    def flaky(p, event, word):
        state["n"] += 1
        if state["n"] == 1:
            raise RuntimeError("the close step failed once")
        return real(p, event, word)

    monkeypatch.setattr(reg, "_drop", flaky)
    reg.fail_closed()
    assert not pipe.machine.closed  # the first try failed
    await asyncio.sleep(0)
    assert waiting.closed_with  # the waiting socket was closed anyway
    with pytest.raises(regmod.RegistryNotReady):
        offer(reg, 2)  # the gate finds a pipe left over and finishes the shut-down first
    assert pipe.machine.closed and reg.open_pipes == 0
    await reg.aclose()


async def test_a_valid_capability_after_the_pipe_closed_is_counted_once_as_pipe_closed():
    reg, _ = guarded()
    apply(reg, set(), set())
    pid = offer(reg)
    pipe = reg._pipes[pid]
    apply(reg, {pid}, {pid})
    reg.cancel(pid)
    assert reg.claim(pipe, "a", CAP32["a"], FakeConn()) is False
    assert reg.refused == {"pipe_closed": 1}
    await reg.aclose()


async def test_adding_the_same_waiting_socket_again_is_the_same_place_even_at_the_bound():
    reg, _ = guarded()
    apply(reg, set(), set())
    pid = offer(reg)
    key = (pid, "a")
    conns = [FakeConn() for _ in range(regmod.PENDING_PER_PIPE_ROLE)]
    assert all(reg.pending_add(c, key) for c in conns)
    assert reg.pending_add(conns[0], key) is True and reg.refused == {}
    await reg.aclose()


async def test_a_second_start_returns_the_loop_that_runs_and_aclose_stops_it():
    reg = regmod.PipeRegistry(guard_required=True)
    g = guardmod.PipeGuard(reg, Counting(), period_s=30)
    t1 = g.start()
    t2 = g.start()
    assert t1 is t2
    await until(lambda: g.rounds >= 1)
    await g.aclose()
    assert t1.done() and g.rounds == 1
    await reg.aclose()


async def test_a_database_error_text_reaches_neither_the_log_nor_a_counter(caplog):
    reg = regmod.PipeRegistry(quotas=regmod.NO_SLOT_QUOTAS, guard_required=True)
    apply(reg, set(), set())
    offer(reg)

    async def boom(asked):
        raise RuntimeError("password=secret-value-123 row=(org1,m1)")

    g = guardmod.PipeGuard(reg, boom)
    with caplog.at_level("DEBUG"):
        assert await g.round() is False
    text = caplog.text + repr(g.failures)
    assert "secret-value-123" not in text and "org1" not in text and "RuntimeError" in caplog.text and g.failures == {"error": 1}
    assert all(r.exc_info is None for r in caplog.records)  # no traceback (it would carry the message)
    # a Failed(...) whose «reason» is text of the query's own is counted under a fixed word
    async def sneaky(asked):
        return guardmod.Failed("value=secret-value-123")

    g2 = guardmod.PipeGuard(reg, sneaky)
    assert await g2.round() is False and g2.failures == {"bad_reason": 1}
    await reg.aclose()


async def test_a_hung_query_is_a_missed_period_and_the_registry_closes_itself_after_two():
    clock = Clock()
    reg = regmod.PipeRegistry(clock=clock, sweep_s=3600, quotas=regmod.NO_SLOT_QUOTAS, guard_required=True)
    apply(reg, set(), set())
    offer(reg)

    async def hang(asked):
        await asyncio.sleep(3600)

    g = guardmod.PipeGuard(reg, hang, deadline_s=0.02, clock=clock)
    assert await g.round() is False and g.failures == {"timeout": 1}
    clock.advance(regmod.GUARD_STALE_MS + 1)
    with pytest.raises(regmod.RegistryNotReady):
        offer(reg, 2)
    assert reg.open_pipes == 0
    await reg.aclose()


async def test_aclose_of_the_guard_cancels_and_awaits_its_loop():
    reg = regmod.PipeRegistry(guard_required=True)
    g = guardmod.PipeGuard(reg, Counting(), period_s=0.05)
    task = g.start()
    await asyncio.sleep(0.02)
    await g.aclose()
    assert task.done() and g._task is None
    n = len(g._reg.guard_snapshot()[1])
    await asyncio.sleep(0.12)
    assert g.rounds >= 1 and len(g._reg.guard_snapshot()[1]) == n  # nothing runs any more
    await reg.aclose()


async def test_a_guard_loop_that_dies_is_started_once_more_and_not_a_third_time(monkeypatch):
    reg = regmod.PipeRegistry(guard_required=True)
    g = guardmod.PipeGuard(reg, Counting(), period_s=0.05)
    deaths = {"n": 0}
    real = g.round

    async def dying():
        deaths["n"] += 1
        raise RuntimeError("the loop itself broke")

    monkeypatch.setattr(g, "round", dying)
    g.start()
    for _ in range(60):
        await asyncio.sleep(0.01)
        if deaths["n"] >= 2:
            break
    await asyncio.sleep(0.15)
    assert deaths["n"] == 2  # the first run and ONE restart
    monkeypatch.setattr(g, "round", real)
    await g.aclose()
    await reg.aclose()


# ══ the start rule ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════


@pytest.mark.parametrize("argv, env, expected", [
    ([], {}, 1),
    (["uvicorn", "app.main:app", "--port", "8000"], {}, 1),
    (["uvicorn", "app.main:app", "--workers", "2"], {}, 2),
    (["uvicorn", "app.main:app", "--workers=4"], {}, 4),
    (["uvicorn", "app.main:app", "-w", "3"], {}, 3),
    (["uvicorn", "app.main:app", "-w3"], {}, 3),
    ([], {"WEB_CONCURRENCY": "2"}, 2),
    ([], {"UVICORN_WORKERS": "5"}, 5),
    (["uvicorn", "--workers", "1"], {"WEB_CONCURRENCY": "3"}, 3),  # the largest wins
    ([], {"WEB_CONCURRENCY": "1", "UVICORN_WORKERS": "1"}, 1),
    ([], {"GUNICORN_CMD_ARGS": "--workers 2"}, 2),
    ([], {"GUNICORN_CMD_ARGS": "--workers=4 --bind 0.0.0.0:8000"}, 4),
    ([], {"GUNICORN_CMD_ARGS": "-w3"}, 3),
    (["gunicorn", "app.main:app", "-k", "uvicorn.workers.UvicornWorker"], {}, None),  # no explicit count: the default config file may set it
    (["gunicorn", "-w=2", "app.main:app"], {}, 2),
    (["gunicorn", "-w2", "app.main:app"], {}, 2),
    (["gunicorn", "-w", "1", "app.main:app"], {}, 1),
    (["gunicorn", "-cfoo.py", "-w", "1", "app.main:app"], {}, None),
    (["gunicorn", "-c=foo.py", "-w", "1", "app.main:app"], {}, None),
    (["uvicorn", "app.main:app", "-w=2"], {}, 2),
    (["gunicorn", "app.main:app", "-w", "2"], {}, 2),
    (["gunicorn", "-c", "gunicorn.conf.py", "app.main:app"], {}, None),  # a configuration file may set `workers`: unreadable
    (["gunicorn", "--config=g.py", "app.main:app"], {}, None),
    ([], {"GUNICORN_CMD_ARGS": "--workers 'unterminated"}, None),
    (["uvicorn", "--workers", "1", "--workers", "3"], {}, 3),  # given twice: the largest
    ([], {"WEB_CONCURRENCY": "many"}, None),  # unknown
    ([], {"WEB_CONCURRENCY": ""}, None),
    ([], {"UVICORN_WORKERS": "0"}, None),
    (["uvicorn", "--workers"], {}, None),
    (["uvicorn", "--workers", "x"], {}, None),
])
async def test_the_worker_count_is_read_from_the_command_and_the_two_environment_variables(argv, env, expected):
    assert guardmod.worker_count(argv, env) == expected


async def test_two_workers_means_no_route_no_registry():
    assert guardmod.pipe_line_allowed(True, ["uvicorn"], {}) is True
    assert guardmod.pipe_line_allowed(False, ["uvicorn"], {}) is False  # the flag is off
    assert guardmod.pipe_line_allowed(True, ["uvicorn", "--workers", "2"], {}) is False
    assert guardmod.pipe_line_allowed(True, ["uvicorn"], {"WEB_CONCURRENCY": "2"}) is False
    assert guardmod.pipe_line_allowed(True, ["uvicorn"], {"UVICORN_WORKERS": "x"}) is False  # unknown is not one


async def test_main_uses_the_one_worker_rule_for_both_the_route_and_the_shutdown(monkeypatch):
    """the gates in main.py go through `_wp_pipe_line_on` (the flag alone is not enough) — and the function really follows the worker count"""
    from app import main as appmain
    from app.core.config import settings

    src = open(appmain.__file__, encoding="utf-8").read()
    assert src.count("_wp_pipe_line_on()") == 4 and not re.search(r"\bif\s+settings\.wp_pipe_enabled\s*:", src)  # the definition's own `def` line + the three gates (startup · route · shutdown); the flag alone gates nothing
    monkeypatch.setattr(settings, "wp_pipe_enabled", True)
    monkeypatch.setattr(sys, "argv", ["uvicorn", "app.main:app"])
    monkeypatch.delenv("WEB_CONCURRENCY", raising=False)
    monkeypatch.delenv("UVICORN_WORKERS", raising=False)
    assert appmain._wp_pipe_line_on() is True
    monkeypatch.setenv("WEB_CONCURRENCY", "2")
    assert appmain._wp_pipe_line_on() is False


# ══ the flag lives only where the shared server is configured ═══════════════════════════════════════════════════════════════════════════════


REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SCAN_GLOBS = ("cloudbuild*.y*ml", "**/cloudbuild*.y*ml", "docker-compose*.y*ml", "**/docker-compose*.y*ml", "**/compose*.y*ml", ".github/**/*.y*ml", ".github/**/*.sh", "deploy/**/*")
ALLOWED = re.compile(r"^deploy/vm/env/[^/]+\.ya?ml$")
SKIP_SUFFIX = (".md", ".txt", ".png", ".jpg", ".svg", ".lock")
SKIP_DIRS = ("node_modules/", ".git/", ".venv/", "venv/")
FLAG = re.compile(r"WP_PIPE_ENABLED", re.I)


def _skip(rel: str) -> bool:
    return rel.endswith(SKIP_SUFFIX) or ALLOWED.match(rel) is not None or any(("/" + rel).find("/" + d) >= 0 for d in SKIP_DIRS)


def scan_for_flag(root: str) -> list[str]:
    """every deployment-configuration file under `root` that mentions the flag outside `deploy/vm/env/*.yaml` (any case; comments included for yaml · compose · scripts — a
    configuration that merely names the flag is a configuration that may set it). Dockerfiles (every `Dockerfile*` anywhere): only an ENV / ARG instruction counts (any case,
    continuation lines joined) — a comment that names it is not a setting."""
    import glob

    found: set[str] = set()
    for pattern in SCAN_GLOBS:
        for path in glob.glob(os.path.join(root, pattern), recursive=True):
            rel = os.path.relpath(path, root).replace(os.sep, "/")
            if not os.path.isfile(path) or _skip(rel):
                continue
            try:
                text = open(path, encoding="utf-8").read()
            except (UnicodeDecodeError, OSError):
                continue
            if FLAG.search(text):
                found.add(rel)
    for dirpath, dirnames, filenames in os.walk(root):
        rel_dir = os.path.relpath(dirpath, root).replace(os.sep, "/") + "/"
        dirnames[:] = [d for d in dirnames if d not in (".git", "node_modules", ".venv", "venv")]
        for name in filenames:
            if not name.lower().startswith("dockerfile") and not name.lower().endswith(".dockerfile"):
                continue
            rel = os.path.normpath(os.path.join(rel_dir, name)).replace(os.sep, "/")
            try:
                text = open(os.path.join(dirpath, name), encoding="utf-8").read()
            except (UnicodeDecodeError, OSError):
                continue
            joined = re.sub(r"\\\s*\n", " ", text)  # a backslash at the end of a line continues the instruction
            for line in joined.splitlines():
                if re.match(r"\s*(ENV|ARG)\b", line, re.I) and FLAG.search(line):
                    found.add(rel)
    return sorted(found)


async def test_wp_pipe_enabled_is_only_in_the_vm_env_files():
    assert os.path.isdir(os.path.join(REPO, "deploy", "vm", "env")), "the allowed place must exist or this scan is vacuous"
    assert scan_for_flag(REPO) == []


async def test_the_scan_itself_finds_a_flag_where_it_must_not_be_and_allows_the_vm_env(tmp_path):
    (tmp_path / "deploy" / "vm" / "env").mkdir(parents=True)
    (tmp_path / "deploy" / "vm" / "env" / "dev.yaml").write_text("WP_PIPE_ENABLED: 'true'\n")
    (tmp_path / "backend").mkdir()
    assert scan_for_flag(str(tmp_path)) == []
    (tmp_path / "cloudbuild.yaml").write_text("env: WP_PIPE_ENABLED=true\n")
    (tmp_path / "deploy" / "vm" / "compose.yml").write_text("environment:\n  - WP_PIPE_ENABLED=1\n")
    (tmp_path / ".github" / "workflows").mkdir(parents=True)
    (tmp_path / ".github" / "workflows" / "ci.yml").write_text("WP_PIPE_ENABLED: 1\n")
    (tmp_path / "backend" / "Dockerfile").write_text("# WP_PIPE_ENABLED only named in a comment\nENV WP_PIPE_ENABLED=1\n")
    assert scan_for_flag(str(tmp_path)) == [".github/workflows/ci.yml", "backend/Dockerfile", "cloudbuild.yaml", "deploy/vm/compose.yml"]
    # the other places a flag can hide: another Dockerfile name, a lower-case instruction, a continued line, a nested workflow, a comment-only mention
    (tmp_path / "backend" / "Dockerfile").write_text("# WP_PIPE_ENABLED only named in a comment\n")
    assert scan_for_flag(str(tmp_path)) == [".github/workflows/ci.yml", "cloudbuild.yaml", "deploy/vm/compose.yml"]
    (tmp_path / "infra").mkdir()
    (tmp_path / "infra" / "Dockerfile.worker").write_text("env FOO=1 \\\n    WP_PIPE_ENABLED=1\n")
    (tmp_path / ".github" / "workflows" / "nested").mkdir()
    (tmp_path / ".github" / "workflows" / "nested" / "deep.yaml").write_text("x: wp_pipe_enabled\n")
    assert scan_for_flag(str(tmp_path)) == [".github/workflows/ci.yml", ".github/workflows/nested/deep.yaml", "cloudbuild.yaml", "deploy/vm/compose.yml", "infra/Dockerfile.worker"]
