"""[SID:5153 AC0 · server line 1] The work-space pipe's REGISTRY — the pipes this one process holds, their sockets, the byte copy between the
two ends and the clock that closes them. The state machine is `wp_pipe.PipeMachine` (the table's twin); this file only does what the table
leaves to I/O.

ONE PROCESS (PO: the shared server is one process): the pipe state lives in this process's memory only, and a pipe whose peer is not in this
process is closed, never left hanging. At start the process makes a random `proc_epoch` (8 bytes); a `pipe_id` is `proc_epoch ‖ random(8)`,
so a connect that names another process's pipe (or one from before a restart) is refused like every other refusal.

The server reads NO record: it copies bytes. Before the pipe is PAIRED it reads a connected socket only to see a data frame (`early_data`: the
pipe closes, nothing is kept — a client sends nothing before PAIRED, PO 12-07) or a disconnect (`peer_drop`, at once). The registry reads ONE
frame there; a frame the transport has already queued before the registry reads it (up to `ws_max_queue` messages of `ws_max_size`) is the
server's own setting, to be bounded in the start command before the flag is turned on, and goes when the pipe closes.

Everything that changes a pipe runs between awaits (one event loop, no lock): the machine's step, the counters and the registry map move
together, so «the one step that first sets `closed` gives everything back» is one uninterrupted piece of code.

A CLOSED REGISTRY STAYS CLOSED (session exchange 10a): `aclose()` sets `_closing` as its very first line, before any await, and never clears it.
From then on every way in refuses on the flag ALONE, not because the map happens to be empty — `offer` (`RegistryClosing`), `find`, `claim`, `preauth_enter`,
`pending_add`, the clock (`_ensure_sweeper` · `_sweep_once`) — so nothing of this registry outlives the call. A socket the route accepted but that has not sent its
capability yet is held in `_pending`; `aclose` closes it. Before this, an `offer` that came in while `aclose` waited (or after it returned) was taken: a pipe stayed, and with it a clock
task nobody would stop (measured 12-08: four of four late offers were taken). Nothing called `offer` yet, so it never fired; the first caller
would have made it real.

WHO MAY TAKE A ROLE is a typed principal `(kind, id)`: the app role `a` is a `phone` (a phone key), the host role `h` is a `computer` (a desktop
setup). The caller that authenticated the connect names the kind it authenticated as, so an id of one kind never matches a role of the other
(a phone key id and a setup id are both UUIDs).

A PIPE IS CLAIMABLE ONLY AFTER THE GUARD LOOKED AT IT (session exchange 10b-1; `guard_required` — the process registry is built with it on): the guard (`wp_pipe_guard`)
re-reads the database truth every period and tells the registry which pipes' pairing identity (`PairIdentity`: org · person · phone key · computer · pairing row · the
two generations) still holds. `verified_at` is the time of the last such check OF THAT PIPE; `claim` takes a connect only while it is at most one period + 1 s old
(`VERIFY_VALID_MS`), and the registry shuts itself on its own when the guard has not succeeded for two periods (`fail_closed`: every pipe closed, no new offer) — checked
by the next offer / find / claim as well as by the clock, so a dead clock task does not switch the check off. What is left is the gap the design states in numbers:
«after a revocation ≤ one period + 1 s (6 s) the pipe may still be claimed as a byte channel only · no session · the next check closes it». The registry never reads the
database itself (the phone connect path stays «0 database lines»); the real authority is the exchange (10c), under a lock.

A SLOT PER OWNER (provisional): the global budget (`pipes` 256 · `half` 64) is one pool, so one phone, one person, one computer or one
organization opening pipes over and over would take every slot for the 15 s each is held. `offer` also refuses an owner that already holds its share
(`SLOT_QUOTAS`). The numbers are reasoned upper bounds, not measurements — session exchange 10b measures them under load and the PO fixes them.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import logging
import secrets
import time
from collections import deque
from dataclasses import dataclass, field
from typing import Callable, Protocol

from app.services.wp_pipe import Counters, PipeLimit, PipeMachine, PipeModelError, StepResult, limits

logger = logging.getLogger(__name__)

CAP_LEN = 32  # the capability: the first binary message of a connected socket
MAX_MESSAGE = 65540  # one outer record at most (u32 length + the largest padded ciphertext); a bigger message closes the pipe
PREAUTH_WAIT_S = 5.0  # a socket that is connected but has not sent its capability by now is closed
REFUSAL_DELAY_S = 0.3  # every refusal (before or after the upgrade) takes at least this long: the cause cannot be timed
SWEEP_S = 0.5  # how often the clock looks at every pipe — a limit acts at its ms, the close follows within this
ROLES = ("a", "h")  # a = the app (a phone) · h = the host (the main computer)
KINDS = {"a": "phone", "h": "computer"}  # the kind of principal each role takes (another computer as the app is a later design piece: no pairing record exists for it)
Principal = tuple[str, str]  # (kind, id)

# PROVISIONAL — «reasoned upper bounds, not measured» (PO 12-08: kept as such until the 10b load test fixes them). Live pipes one owner may hold at once:
#   phone 2 = the pipe in use + one while a replacement is set up (S9) · member 4 = a person's phones (≤ 2) × 2 · computer 8 = the phones paired with it
#   opening inside the same 15 s window · org 64 = a quarter of the global 256, so one organization cannot fill the pool.
SLOT_QUOTAS = {"phone": 2, "member": 4, "computer": 8, "org": 64}
# PROVISIONAL too (10b-3 fixes them by load): sockets the route accepted that have not sent their capability yet — per (pipe, role) and for the whole process
PENDING_PER_PIPE_ROLE = 2
PENDING_GLOBAL = 512
GUARD_PERIOD_MS = 5000  # how often the guard looks (the design's «≤ 5 s»)
VERIFY_VALID_MS = GUARD_PERIOD_MS + 1000  # a pipe's last check counts for one period + 1 s
GUARD_STALE_MS = 2 * GUARD_PERIOD_MS  # no successful check for two periods: the registry shuts itself
NO_SLOT_QUOTAS = {k: 1_000_000 for k in SLOT_QUOTAS}  # for tests and measurements that open many pipes on purpose


class RegistryClosing(Exception):
    """this process is going down (`aclose` has begun): no new pipe, no new connect — the caller answers «server going down»"""


class RegistryNotReady(Exception):
    """the guard has not succeeded yet (start) or not for two periods (`fail_closed`): no new pipe until it does — the caller answers «not now»"""


class SlotLimit(PipeLimit):
    """one owner (a phone key · a person · a computer · an organization) already holds its share of pipes; `.which` names the owner kind (a word, never an id)"""

    def __init__(self, which: str) -> None:
        super().__init__(which)
        self.which = which


class Conn(Protocol):
    """what the registry needs of a socket — a starlette WebSocket in the route, a fake in the machine tests"""

    async def receive(self) -> dict: ...
    async def send_bytes(self, data: bytes) -> None: ...
    async def close(self, code: int = 1000) -> None: ...


@dataclass(frozen=True)
class PairIdentity:
    """the pairing a pipe was offered under, as the database said it at offer time: the guard compares it with the database every period. Both generations are the
    server's own counters (a trigger raises them when the pairing or the key changes identity — removed, re-paired, another owner, revoked)."""

    org_id: str
    member_id: str
    phone_key_id: str
    setup_id: str
    pairing_id: str
    pairing_generation: int
    device_generation: int


@dataclass
class _Side:
    principal: Principal  # who may take this role: (kind, id) — the kind is fixed by the role (`KINDS`), the id is a phone key id or a desktop setup id
    cap_hash: bytes  # SHA-256 of the capability (the capability itself is never stored)
    ticket_hash: bytes | None = None  # the phone side only: SHA-256 of the connect ticket (the pre-upgrade credential; never stored in the clear, never in the database)
    conn: Conn | None = None
    task: asyncio.Task | None = None


@dataclass
class _Direction:
    """the bytes waiting to go to ONE side (≤ `directionBufferBytes` + one message)"""

    queue: deque = field(default_factory=deque)
    size: int = 0
    full: bool = False
    resume: asyncio.Event = field(default_factory=asyncio.Event)
    wake: asyncio.Event = field(default_factory=asyncio.Event)


@dataclass
class _Pipe:
    pipe_id: bytes
    org_id: str
    member_id: str  # the person the pipe was offered for (a slot owner)
    machine: PipeMachine
    sides: dict[str, _Side]
    to: dict[str, _Direction]  # to["h"] = what is on its way to the host
    paired: asyncio.Event = field(default_factory=asyncio.Event)
    done: asyncio.Event = field(default_factory=asyncio.Event)  # set once, by the step that closes the pipe
    identity: PairIdentity | None = None  # what the guard checks (None only for registries built without a guard)
    verified_at: int | None = None  # registry ms of the last guard check of THIS pipe that held (None = not looked at yet)
    full: set = field(default_factory=set)  # the sides whose incoming direction is full: the machine hears «over» when the first one fills and «drained» when the last one empties
    tasks: list = field(default_factory=list)  # the reader and writer tasks of this pipe (cancelled when it closes)
    word: str = ""


def now_ms_from(clock: Callable[[], float]) -> Callable[[], int]:
    start = clock()
    last = 0

    def now() -> int:
        nonlocal last
        last = max(last, round((clock() - start) * 1000))  # whole ms, forward only — a clock that steps back is held at the latest reading
        return last

    return now


class PipeRegistry:
    def __init__(self, clock: Callable[[], float] = time.monotonic, *, proc_epoch: bytes | None = None, sweep_s: float = SWEEP_S, quotas: dict[str, int] | None = None,
                 guard_required: bool = False) -> None:
        self.proc_epoch = proc_epoch if proc_epoch is not None else secrets.token_bytes(8)
        self.guard_required = guard_required  # on: a pipe needs a PairIdentity and a ticket, is claimable only after the guard looked at it, and the registry shuts itself when the guard stops
        self._guard_ok_at: int | None = None  # registry ms of the last successful guard round (None = none yet)
        self._pending_by_key: dict[tuple, int] = {}
        self._pending_keys: dict = {}  # socket -> its (pipe, role) key, so a discard gives the right count back
        self._quotas = dict(SLOT_QUOTAS if quotas is None else quotas)
        self._closing = False  # set by the first line of `aclose`, never cleared: a closed registry stays closed
        self._pending: set = set()  # sockets the route accepted that have not sent their capability yet (the route holds them; `aclose` closes them)
        self.offer_refused: dict[str, int] = {}  # offers refused, by word (`closing` · `quota_<owner>` · `pipes_full`)
        self.counters = Counters()
        self._now = now_ms_from(clock)
        self._pipes: dict[bytes, _Pipe] = {}
        self._preauth: dict[str, int] = {}
        self._sweep_s = sweep_s
        self._sweeper: asyncio.Task | None = None
        self._bg: set[asyncio.Task] = set()  # the socket closes in flight
        self.refused: dict[str, int] = {}  # connects refused, by word (never an id, a token or an address)
        self.closed_words: dict[str, int] = {}  # how many pipes ended for each reason (words only — never an id, a token or a value)

    # ── diagnostics (numbers only) ──
    @property
    def open_pipes(self) -> int:
        return len(self._pipes)

    def snapshot(self) -> dict[str, int]:
        return {**self.counters.as_dict(), "registered": len(self._pipes), "preauth": sum(self._preauth.values()), "tasks": sum(1 for p in self._pipes.values() for s in p.sides.values() if s.task is not None and not s.task.done())}

    # ── offer: the ONLY way a pipe comes to be (a function — the session exchange calls it; there is no route) ──
    def offer(self, *, org_id: str, member_id: str, principals: dict[str, Principal], cap_hashes: dict[str, bytes],
              ticket_hash: bytes | None = None, identity: PairIdentity | None = None) -> bytes:
        """a new pipe in OFFERED; returns its `pipe_id`. `RegistryClosing` when the process is going down · `SlotLimit` when this owner holds its share ·
        `PipeLimit` when the pipe budget is full · `RegistryNotReady` when the guard has not succeeded (guard_required) · `ValueError` for a malformed registration.
        Must run inside the event loop (it arms the clock).
        The order is the point: every refusal comes BEFORE any pipe state is made (a refusal only counts itself in `offer_refused`), and the clock is armed last; if
        anything after the machine was made fails, the pipe is ended again, so a failed offer leaves no pipe, no counter and no task."""
        loop = asyncio.get_running_loop()  # no loop: fail before anything exists
        if self._closing:
            self._refuse("closing")
            raise RegistryClosing()
        if self.guard_required:
            why = self._guard_gate()
            if why is not None:
                self._refuse(why)
                raise RegistryNotReady(why)
            if not (isinstance(ticket_hash, bytes) and len(ticket_hash) == 32 and isinstance(identity, PairIdentity)):
                raise ValueError("a guarded registry needs the phone's ticket hash (32 bytes) and the pairing identity")
        if ticket_hash is not None and not (isinstance(ticket_hash, bytes) and len(ticket_hash) == 32):
            raise ValueError("the ticket hash must be 32 bytes")
        if (set(principals) != set(ROLES) or set(cap_hashes) != set(ROLES) or any(not (isinstance(h, bytes) and len(h) == 32) for h in cap_hashes.values())
                or not isinstance(org_id, str) or not org_id or not isinstance(member_id, str) or not member_id
                or any(not (isinstance(p, tuple) and len(p) == 2 and p[0] == KINDS[r] and isinstance(p[1], str) and p[1]) for r, p in principals.items())):
            raise ValueError("both roles need a principal of their kind ((phone, id) · (computer, id)) and a 32-byte capability hash (bytes), and the organization and the person need an id (str)")
        which = self._over_quota(org_id, member_id, principals)
        if which is not None:
            self._refuse(f"quota_{which}")
            raise SlotLimit(which)
        try:
            created_at = self._now()  # read once: the rollback below uses this value and never reads the clock again (a clock that fails must not keep the counts)
            machine = PipeMachine(self.counters, created_at)  # raises PipeLimit
        except PipeLimit:
            self._refuse("pipes_full")
            raise
        pipe: _Pipe | None = None
        try:  # the machine is already counted: whatever fails from here on, give everything back before the error goes on
            pipe_id = self.proc_epoch + secrets.token_bytes(8)
            pipe = _Pipe(
                pipe_id=pipe_id, org_id=org_id, member_id=member_id, machine=machine,
                sides={r: _Side(principals[r], cap_hashes[r], ticket_hash if r == "a" else None) for r in ROLES},
                to={r: _Direction() for r in ROLES},
                identity=identity,
            )
            self._pipes[pipe_id] = pipe
            self._ensure_sweeper(loop)
        except BaseException:
            res = machine.step("process_restart", created_at)  # the one step that gives the counts back — with the time the machine was made at: no clock read on the way out
            if pipe is not None and pipe.pipe_id in self._pipes:
                self._after(pipe, res, "restart")  # registered: also leave the map (the machine has just closed itself; `_after` is what a close does around it)
            raise
        return pipe_id

    def _refuse(self, word: str) -> None:
        self.offer_refused[word] = self.offer_refused.get(word, 0) + 1

    def _connect_refused(self, word: str) -> None:
        self.refused[word] = self.refused.get(word, 0) + 1

    def refusals(self) -> dict[str, int]:
        """every refusal counted so far, by WORD (offers `offer:<word>` · connects `connect:<word>`) — a word is never an id, a token, a capability or an address"""
        return {**{f"offer:{k}": v for k, v in self.offer_refused.items()}, **{f"connect:{k}": v for k, v in self.refused.items()}}

    # ── the guard's side (the guard is `wp_pipe_guard.PipeGuard`; the registry never reads the database itself) ──
    def _guard_gate(self) -> str | None:
        """None = the guard is fine (or not required) · a word when it is not: `guard_not_ready` (no successful round yet) or `guard_stale` (none for two periods —
        then every pipe is closed on the spot: the registry shuts itself, whatever happened to the guard task or to the clock task)"""
        if not self.guard_required:
            return None
        if self._guard_ok_at is None:
            if self._pipes:  # a shut-down that did not finish (a pipe that would not close): finish it now — `fail_closed` is idempotent
                self.fail_closed()
            return "guard_not_ready"
        if self._now() - self._guard_ok_at > GUARD_STALE_MS:
            self.fail_closed()
            return "guard_stale"
        return None

    def fail_closed(self) -> int:
        """the guard is gone (two periods without a successful round): every open pipe is closed and no offer is taken until a round succeeds again. Returns how many pipes."""
        self._guard_ok_at = None  # not ready from here until a round succeeds; while a pipe is left, the next gate call finishes the job (see `_guard_gate`)
        n = 0
        for pipe in list(self._pipes.values()):
            if not pipe.machine.closed:
                try:
                    self._drop(pipe, "process_restart", "guard_stale")
                    n += 1
                except Exception:
                    logger.exception("wp_pipe fail_closed: a pipe did not close cleanly")
        for conn in list(self._pending):  # the sockets still waiting for a capability would be refused anyway; they do not have to wait out their seconds
            try:
                self._close_conn(conn)
            except Exception:
                logger.exception("wp_pipe fail_closed: a waiting socket did not close cleanly")
        return n

    def guard_snapshot(self) -> tuple[int, list[tuple[bytes, PairIdentity]]]:
        """the moment the question is put (registry ms) and the open pipes the guard must look at, each with the identity it was offered under"""
        return self._now(), [(pid, p.identity) for pid, p in self._pipes.items() if p.identity is not None and not p.machine.closed]

    def guard_apply(self, asked_at: int, asked: set[bytes], alive: set[bytes]) -> None:
        """a guard round that SUCCEEDED (a failed round never calls this). Of the pipes it asked about and that are still open: those in `alive` (the database still says the
        same pairing identity) are marked looked-at; the others are closed (`pair_changed`). Pipes offered after the question was asked are not in `asked` and are left for the next
        round. THE TIME STAMPED IS WHEN THE QUESTION WAS PUT (`asked_at`), never when the answer was applied: the database was read at some moment after the question, so the
        stamp is the safe, earlier side — an answer that arrives late (a slow query, a paused event loop) is simply worth less, and `claim` refuses a look older than one period + 1 s.
        The round also counts as the guard being fine, from the same moment."""
        if self._guard_ok_at is None or asked_at > self._guard_ok_at:
            self._guard_ok_at = asked_at  # (never backwards: a late round must not make the guard look older than a newer one)
        for pid in asked:
            pipe = self._pipes.get(pid)
            if pipe is None or pipe.machine.closed:
                continue
            if pid in alive:
                if pipe.verified_at is None or asked_at > pipe.verified_at:
                    pipe.verified_at = asked_at
            else:
                self._drop(pipe, "drop_device", "pair_changed")

    def host_pending(self, pipe_id: bytes) -> bool:
        """a read only: the pipe is open and its HOST side has not been taken yet — the host stream's box keeps (and resends) a frame for exactly that long"""
        pipe = self._pipes.get(pipe_id)
        return pipe is not None and not pipe.machine.closed and not self._closing and pipe.sides["h"].conn is None

    def cancel(self, pipe_id: bytes) -> bool:
        """end a pipe that was offered but must not be used (the exchange could not be recorded): idempotent, synchronous, gives everything back. Returns whether a pipe was ended."""
        pipe = self._pipes.get(pipe_id)
        if pipe is None or pipe.machine.closed:
            return False
        self._drop(pipe, "process_restart", "cancelled")
        return True

    def _over_quota(self, org_id: str, member_id: str, principals: dict[str, Principal]) -> str | None:
        """the first owner kind that already holds its share (None = room): counted from the live pipes (≤ the global budget), so there is no second counter to drift"""
        held = {"phone": 0, "member": 0, "computer": 0, "org": 0}
        for p in self._pipes.values():
            if p.machine.closed:
                continue
            held["org"] += p.org_id == org_id
            held["member"] += p.member_id == member_id
            held["phone"] += p.sides["a"].principal == principals["a"]
            held["computer"] += p.sides["h"].principal == principals["h"]
        for which in ("phone", "member", "computer", "org"):
            if held[which] >= self._quotas[which]:
                return which
        return None

    def _ensure_sweeper(self, loop: asyncio.AbstractEventLoop) -> None:
        if self._closing:  # never start a clock for a registry that is going down
            return
        if self._sweeper is None or self._sweeper.done():
            coro = self._sweep()
            try:
                self._sweeper = loop.create_task(coro)
            except BaseException:
                coro.close()  # a coroutine that never got a task must not be left un-awaited
                raise

    async def _sweep(self) -> None:
        while True:
            await asyncio.sleep(self._sweep_s)
            try:
                self._sweep_once()  # the loop's variables live in that call only: the coroutine's frame outlives every sleep and would keep the last pipe it saw
            except Exception:  # one bad round must not stop the clock: the next one comes after `sweep_s`
                logger.exception("wp_pipe sweep: a round failed")

    def _sweep_once(self) -> None:
        if self._closing:
            return
        if self.guard_required and self._guard_gate() is not None:  # the clock enforces the guard's two periods too: continuous bytes on an open pipe must not outlive a dead guard
            return
        now = self._now()
        for pipe in list(self._pipes.values()):
            if pipe.machine.closed:
                continue
            self._after(pipe, pipe.machine.tick(now), "timeout")

    # ── a connect (the route calls these in order) ──
    def preauth_enter(self, ip: str) -> bool:
        """one more unauthenticated socket from `ip`: False when `ip` already holds `preauthPerIp`"""
        if self._closing:  # the process is going down: no new unauthenticated socket (it would be counted after `aclose` cleared the table)
            return False
        n = self._preauth.get(ip, 0)
        if n >= limits()["preauthPerIp"]:
            return False
        self._preauth[ip] = n + 1
        return True

    def preauth_leave(self, ip: str) -> None:
        n = self._preauth.get(ip, 0)
        if n <= 1:
            self._preauth.pop(ip, None)
        else:
            self._preauth[ip] = n - 1

    def pending_add(self, conn: Conn, key: tuple | None = None) -> bool:
        """the route accepted a socket that has not sent its capability yet: the registry knows it, so `aclose` can close it. False when the registry is going down or the
        waiting-socket bounds are full (per `key` = (pipe, role) ≤ `PENDING_PER_PIPE_ROLE` · whole process ≤ `PENDING_GLOBAL`) — the route closes it itself, the same way as any
        other refusal, and nothing about any pipe changes (one aggregate counter)."""
        if self._closing:
            self._connect_refused("closing")
            return False
        if conn in self._pending:
            return True  # the same socket again is the same place
        if len(self._pending) >= PENDING_GLOBAL or (key is not None and self._pending_by_key.get(key, 0) >= PENDING_PER_PIPE_ROLE):
            self._connect_refused("pending_full")
            return False
        self._pending.add(conn)
        if key is not None:
            self._pending_by_key[key] = self._pending_by_key.get(key, 0) + 1
            self._pending_keys[conn] = key
        return True

    def pending_discard(self, conn: Conn) -> None:
        if conn in self._pending:
            self._pending.discard(conn)
            key = self._pending_keys.pop(conn, None)
            if key is not None:
                n = self._pending_by_key.get(key, 0)
                if n <= 1:
                    self._pending_by_key.pop(key, None)
                else:
                    self._pending_by_key[key] = n - 1

    def find(self, pipe_id: bytes, org_id: str, kind: str, ident: str) -> tuple[_Pipe, str] | None:
        """the pipe and the role this principal may take — None for anything else (a pipe that is not here, another process's id, another
        organization, a principal that has no role or whose KIND is not the role's, a pipe that is closed, a registry that is going down): the
        caller cannot tell which. `kind` is what the caller authenticated as, never a value the client sent."""
        pipe = self._pipes.get(pipe_id)
        found: tuple[_Pipe, str] | None = None
        if self._guard_gate() is not None:
            return None
        if not self._closing and pipe is not None and pipe_id[:8] == self.proc_epoch and not pipe.machine.closed and hmac.compare_digest(pipe.org_id.encode(), org_id.encode()):
            for role in ROLES:
                pk, pid = pipe.sides[role].principal
                if hmac.compare_digest(pk.encode(), kind.encode()) and hmac.compare_digest(pid.encode(), ident.encode()):
                    found = (pipe, role)
                    break
        return found

    def find_by_ticket(self, pipe_id: bytes, ticket_hash: bytes) -> tuple[_Pipe, str] | None:
        """the phone's way in (no database): the pipe whose PHONE side holds this ticket hash — the ticket lives in that side only, so it can never open the host role, another
        pipe, or a pipe that is closed. None for anything else (the caller cannot tell which). A ticket is not spent here: it is spent by the phone side being claimed."""
        pipe = self._pipes.get(pipe_id)
        if self._closing or self._guard_gate() is not None or pipe is None or pipe_id[:8] != self.proc_epoch or pipe.machine.closed:
            return None
        mine = pipe.sides["a"].ticket_hash
        if mine is None or len(ticket_hash) != 32 or not hmac.compare_digest(mine, ticket_hash):
            return None
        return (pipe, "a")

    def claim(self, pipe: _Pipe, role: str, cap: bytes, conn: Conn) -> bool:
        """the capability is right and the role is free → the connect is taken (the machine moves to HALF or PAIRED), in one step; anything
        else is a rejected connect (the machine is told, the pipe is not touched). Returns whether the connect was taken."""
        side = pipe.sides[role]
        if self._closing:
            self._connect_refused("closing")
            return False
        if pipe.machine.closed:
            self._connect_refused("pipe_closed")
            return False
        if self.guard_required:
            if self._guard_gate() is not None:
                self._connect_refused("guard_stale")
                return False
            if pipe.verified_at is None or self._now() - pipe.verified_at > VERIFY_VALID_MS:  # not looked at yet, or the look is older than a period + 1 s: a refusal that spends nothing (the ticket and the machine are untouched; the phone tries again)
                self._connect_refused("not_verified")
                return False
        right = len(cap) == CAP_LEN and hmac.compare_digest(hashlib.sha256(cap).digest(), side.cap_hash)
        event = ("connect_a" if role == "a" else "connect_h") if (right and side.conn is None) else "connect_rejected"
        try:
            res = self._step(pipe, event, "timeout")  # the machine decides (a full half budget · a limit that came first), and an end it causes is carried out here
        except PipeModelError:
            self._connect_refused("bad_cap")
            return False
        if res.event != event or event == "connect_rejected" or "close_zero_bytes" in res.out or res.state == "CLOSED":
            self._connect_refused("bad_cap")
            return False
        side.conn = conn
        if res.state == "PAIRED":
            pipe.paired.set()
        return True

    # ── a taken connect lives here until the pipe is over ──
    async def serve(self, pipe: _Pipe, role: str) -> None:
        """called by the route after `claim` took the connect: starts the side's reader (and, once, the other direction's writer) and returns
        when the pipe is over. If the caller is cancelled (the process is going down) the pipe is closed on the way out. Never raises."""
        if pipe.machine.closed:  # the pipe ended (or the registry did) between the claim and here: nothing to start
            return
        loop = asyncio.get_running_loop()
        other = "h" if role == "a" else "a"
        task = loop.create_task(self._run_side(pipe, role, other))
        pipe.sides[role].task = task
        pipe.tasks.append(task)
        try:
            await pipe.done.wait()
        finally:
            if not pipe.machine.closed:
                self._drop(pipe, "peer_drop", "cancelled")
            pipe.sides[role].task = None

    async def _run_side(self, pipe: _Pipe, role: str, other: str) -> None:
        try:
            conn = pipe.sides[role].conn
            assert conn is not None
            first: dict | None = None
            if not pipe.paired.is_set():
                # before PAIRED the server reads only to see a side leave or a data frame — nothing is kept or copied. A client sends
                # nothing before PAIRED (PO 12-07), so the registry holds at most ONE frame before the pair (the transport's own queue is `ws_max_queue`).
                first = await conn.receive()
                if pipe.machine.closed:
                    return
                if first.get("type") == "websocket.disconnect":
                    self._drop(pipe, "peer_drop", "peer_drop")
                    return
                if not pipe.paired.is_set():  # still before the pair: the frame is early data, the pipe ends
                    self._drop(pipe, "early_data", "early_data")
                    return
                # the pair came while this read was waiting: the frame is the side's first record (a client that waited for its peer)
            writer = asyncio.get_running_loop().create_task(self._writer(pipe, other))
            pipe.tasks.append(writer)
            await self._reader(pipe, role, other, first)
        except asyncio.CancelledError:
            raise
        except Exception:  # a transport that failed is the end of the pipe, not of the server
            self._drop(pipe, "peer_drop", "transport")

    async def _reader(self, pipe: _Pipe, role: str, other: str, first: dict | None = None) -> None:
        conn = pipe.sides[role].conn
        assert conn is not None
        d = pipe.to[other]
        limit = limits()["directionBufferBytes"]
        pending = first
        while not pipe.machine.closed:
            if pending is not None:
                msg, pending = pending, None
            elif d.full:  # the other side is slow: read nothing until it has room again (the transport's own queue holds the rest back)
                await d.resume.wait()
                continue
            else:
                msg = await conn.receive()
            kind = msg.get("type")
            if kind == "websocket.disconnect":
                self._drop(pipe, "peer_drop", "peer_drop")
                return
            data = msg.get("bytes")
            if kind != "websocket.receive" or data is None or len(data) > MAX_MESSAGE:  # a text frame · a message too big: the pipe ends
                self._drop(pipe, "peer_drop", "oversize" if data is not None else "protocol")
                return
            if pipe.machine.closed:
                return
            if self._step(pipe, "bytes", "timeout").state == "CLOSED":  # a limit was over before this byte: the limit came first
                return
            d.queue.append(data)
            d.size += len(data)
            d.wake.set()
            if d.size >= limit and not d.full:
                d.full = True
                d.resume.clear()
                pipe.full.add(other)
                if len(pipe.full) == 1 and self._step(pipe, "buffer_over", "timeout").state == "CLOSED":
                    return

    async def _writer(self, pipe: _Pipe, role: str) -> None:
        d = pipe.to[role]
        conn = pipe.sides[role].conn
        assert conn is not None
        try:
            while not pipe.machine.closed:
                while not d.queue:
                    d.wake.clear()
                    await d.wake.wait()
                    if pipe.machine.closed:
                        return
                data = d.queue[0]
                await conn.send_bytes(data)
                if not d.queue:  # the pipe closed while this write was in flight
                    return
                d.queue.popleft()
                d.size -= len(data)
                if d.full and d.size == 0:
                    d.full = False
                    pipe.full.discard(role)
                    d.resume.set()
                    if not pipe.full and self._step(pipe, "buffer_drained", "timeout").state == "CLOSED":
                        return
        except asyncio.CancelledError:
            raise
        except Exception:
            self._drop(pipe, "peer_drop", "transport")

    # ── the end: ONE place gives everything back (synchronous: nothing can slip in between) ──
    def drop_device(self, kind: str, ident: str) -> int:
        """the device (a phone key or a computer) was revoked: every pipe it may take a role in is closed at once. Returns how many."""
        n = 0
        for pipe in list(self._pipes.values()):
            if any(s.principal == (kind, ident) for s in pipe.sides.values()) and not pipe.machine.closed:
                self._drop(pipe, "drop_device", "drop_device")
                n += 1
        return n

    def _drop(self, pipe: _Pipe, event: str, word: str) -> None:
        if not pipe.machine.closed:
            self._step(pipe, event, word)

    def _step(self, pipe: _Pipe, event: str, word: str) -> StepResult:
        """one event to the machine, and the end of the pipe if that step closed it (whatever the event: a limit that came first closes it too)"""
        res = pipe.machine.step(event, self._now())
        self._after(pipe, res, word)
        return res

    def _after(self, pipe: _Pipe, res: StepResult, word: str) -> None:
        if "release_all" not in res.out or pipe.word:
            return
        # the reason is what the machine did, not what the caller guessed: a limit that came first closes the pipe whatever event arrived
        word = {"timeout": "timeout", "buffer_stalled": "stalled"}.get(res.event, word)
        pipe.word = word  # the step that saw `release_all` does the rest, once
        self._pipes.pop(pipe.pipe_id, None)
        self.closed_words[word] = self.closed_words.get(word, 0) + 1
        for d in pipe.to.values():
            d.queue.clear()
            d.size = 0
            d.resume.set()
            d.wake.set()
        pipe.paired.set()
        pipe.done.set()
        me = asyncio.current_task()
        tasks, pipe.tasks = pipe.tasks, []  # the pipe lets go of its tasks (a cancelled task keeps its traceback, which keeps the pipe)
        for t in tasks:
            if t is not me and not t.done():
                t.cancel()
        pipe.full.clear()
        for side in pipe.sides.values():
            conn, side.conn = side.conn, None
            if conn is not None:
                try:
                    self._close_conn(conn)  # each side on its own: one that cannot be scheduled must not leave its sibling open
                except Exception:
                    logger.exception("wp_pipe: a socket close could not be scheduled")
        logger.info("wp_pipe closed word=%s", word)  # a word only — never an id, a capability, a token or an address

    def _close_conn(self, conn: Conn) -> None:
        async def _go() -> None:
            try:
                await asyncio.wait_for(conn.close(1000), 5.0)
            except Exception:
                pass

        t = asyncio.get_running_loop().create_task(_go())
        self._bg.add(t)
        t.add_done_callback(self._bg.discard)

    async def aclose(self) -> None:
        """the process is going down (or a test is over): every pipe is closed, the clock stops, and the registry stays closed for good. One failing step never
        stops the rest: every pipe, the clock, the sockets still waiting for a capability and the socket closes are all dealt with, and what failed is logged."""
        self._closing = True  # FIRST, before any await: every way in refuses from this line on (an `offer` that came in during the waits below used to be taken)
        for pipe in list(self._pipes.values()):
            try:
                self._drop(pipe, "process_restart", "restart")
            except Exception:
                logger.exception("wp_pipe aclose: a pipe did not close cleanly")
        waiting, self._pending = list(self._pending), set()
        self._pending_by_key.clear()
        self._pending_keys.clear()
        for conn in waiting:
            try:
                self._close_conn(conn)
            except Exception:
                logger.exception("wp_pipe aclose: a waiting socket did not close cleanly")
        try:
            if self._sweeper is not None:
                self._sweeper.cancel()
                # done, not merely asked to stop: nothing of this registry outlives the call. `_ensure_sweeper` starts none while closing.
                await asyncio.gather(self._sweeper, return_exceptions=True)
        finally:
            self._sweeper = None
            self._preauth.clear()  # the process is going down: the sockets still waiting for their capability go with it (`preauth_enter` takes no new one)
        if self._bg:
            await asyncio.gather(*list(self._bg), return_exceptions=True)


# the one registry of this process
_registry: PipeRegistry | None = None


def registry() -> PipeRegistry:
    global _registry
    if _registry is None:
        _registry = PipeRegistry(guard_required=True)  # the process registry never takes a pipe without the guard (tests and measurements build their own)
    return _registry


def reset_registry_for_tests(value: PipeRegistry | None = None) -> None:
    global _registry
    _registry = value
