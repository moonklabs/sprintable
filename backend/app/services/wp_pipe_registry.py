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
from typing import Awaitable, Callable, Protocol

from app.services.wp_pipe import Counters, PipeLimit, PipeMachine, PipeModelError, StepResult, limits

logger = logging.getLogger(__name__)

CAP_LEN = 32  # the capability: the first binary message of a connected socket
MAX_MESSAGE = 65540  # one outer record at most (u32 length + the largest padded ciphertext); a bigger message closes the pipe
PREAUTH_WAIT_S = 5.0  # a socket that is connected but has not sent its capability by now is closed
REFUSAL_DELAY_S = 0.3  # every refusal (before or after the upgrade) takes at least this long: the cause cannot be timed
SWEEP_S = 0.5  # how often the clock looks at every pipe — a limit acts at its ms, the close follows within this
ROLES = ("a", "h")  # a = the app (phone · another computer) · h = the host (the main computer)


class Conn(Protocol):
    """what the registry needs of a socket — a starlette WebSocket in the route, a fake in the machine tests"""

    async def receive(self) -> dict: ...
    async def send_bytes(self, data: bytes) -> None: ...
    async def close(self, code: int = 1000) -> None: ...


@dataclass
class _Side:
    principal: str  # who may take this role (an opaque key: the device id)
    cap_hash: bytes  # SHA-256 of the capability (the capability itself is never stored)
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
    machine: PipeMachine
    sides: dict[str, _Side]
    to: dict[str, _Direction]  # to["h"] = what is on its way to the host
    paired: asyncio.Event = field(default_factory=asyncio.Event)
    done: asyncio.Event = field(default_factory=asyncio.Event)  # set once, by the step that closes the pipe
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
    def __init__(self, clock: Callable[[], float] = time.monotonic, *, proc_epoch: bytes | None = None, sweep_s: float = SWEEP_S) -> None:
        self.proc_epoch = proc_epoch if proc_epoch is not None else secrets.token_bytes(8)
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
    def offer(self, *, org_id: str, principals: dict[str, str], cap_hashes: dict[str, bytes]) -> bytes:
        """a new pipe in OFFERED; returns its `pipe_id`. `PipeLimit` when the pipe budget is full. Must run inside the event loop (it arms the clock)."""
        if set(principals) != set(ROLES) or set(cap_hashes) != set(ROLES) or any(len(h) != 32 for h in cap_hashes.values()):
            raise ValueError("both roles need a principal and a 32-byte capability hash")
        self._ensure_sweeper()
        machine = PipeMachine(self.counters, self._now())  # raises PipeLimit
        pipe_id = self.proc_epoch + secrets.token_bytes(8)
        self._pipes[pipe_id] = _Pipe(
            pipe_id=pipe_id, org_id=org_id, machine=machine,
            sides={r: _Side(principals[r], cap_hashes[r]) for r in ROLES},
            to={r: _Direction() for r in ROLES},
        )
        return pipe_id

    def _ensure_sweeper(self) -> None:
        if self._sweeper is None or self._sweeper.done():
            self._sweeper = asyncio.get_running_loop().create_task(self._sweep())

    async def _sweep(self) -> None:
        while True:
            await asyncio.sleep(self._sweep_s)
            self._sweep_once()  # the loop's variables live in that call only: the coroutine's frame outlives every sleep and would keep the last pipe it saw

    def _sweep_once(self) -> None:
        now = self._now()
        for pipe in list(self._pipes.values()):
            if pipe.machine.closed:
                continue
            self._after(pipe, pipe.machine.tick(now), "timeout")

    # ── a connect (the route calls these in order) ──
    def preauth_enter(self, ip: str) -> bool:
        """one more unauthenticated socket from `ip`: False when `ip` already holds `preauthPerIp`"""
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

    def find(self, pipe_id: bytes, org_id: str, principal: str) -> tuple[_Pipe, str] | None:
        """the pipe and the role this principal may take — None for anything else (a pipe that is not here, another process's id, another
        organization, a principal that has no role, a pipe that is closed): the caller cannot tell which"""
        pipe = self._pipes.get(pipe_id)
        found: tuple[_Pipe, str] | None = None
        if pipe is not None and pipe_id[:8] == self.proc_epoch and not pipe.machine.closed and hmac.compare_digest(pipe.org_id.encode(), org_id.encode()):
            for role in ROLES:
                if hmac.compare_digest(pipe.sides[role].principal.encode(), principal.encode()):
                    found = (pipe, role)
                    break
        return found

    def claim(self, pipe: _Pipe, role: str, cap: bytes, conn: Conn) -> bool:
        """the capability is right and the role is free → the connect is taken (the machine moves to HALF or PAIRED), in one step; anything
        else is a rejected connect (the machine is told, the pipe is not touched). Returns whether the connect was taken."""
        side = pipe.sides[role]
        if pipe.machine.closed:
            return False
        right = len(cap) == CAP_LEN and hmac.compare_digest(hashlib.sha256(cap).digest(), side.cap_hash)
        event = ("connect_a" if role == "a" else "connect_h") if (right and side.conn is None) else "connect_rejected"
        try:
            res = self._step(pipe, event, "timeout")  # the machine decides (a full half budget · a limit that came first), and an end it causes is carried out here
        except PipeModelError:
            return False
        if res.event != event or event == "connect_rejected" or "close_zero_bytes" in res.out or res.state == "CLOSED":
            return False
        side.conn = conn
        if res.state == "PAIRED":
            pipe.paired.set()
        return True

    # ── a taken connect lives here until the pipe is over ──
    async def serve(self, pipe: _Pipe, role: str) -> None:
        """called by the route after `claim` took the connect: starts the side's reader (and, once, the other direction's writer) and returns
        when the pipe is over. If the caller is cancelled (the process is going down) the pipe is closed on the way out. Never raises."""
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
    def drop_device(self, principal: str) -> int:
        """the device was revoked: every pipe it may take a role in is closed at once. Returns how many."""
        n = 0
        for pipe in list(self._pipes.values()):
            if any(s.principal == principal for s in pipe.sides.values()) and not pipe.machine.closed:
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
                self._close_conn(conn)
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
        """the process is going down (or a test is over): every pipe is closed, the clock stops"""
        for pipe in list(self._pipes.values()):
            self._drop(pipe, "process_restart", "restart")
        if self._sweeper is not None:
            self._sweeper.cancel()
            # done, not merely asked to stop: nothing of this registry outlives the call. The reference stays set while we wait, so an `offer` that
            # comes in meanwhile does not start a second sweeper that nobody would stop.
            await asyncio.gather(self._sweeper, return_exceptions=True)
            self._sweeper = None
        self._preauth.clear()  # the process is going down: the sockets still waiting for their capability go with it
        if self._bg:
            await asyncio.gather(*list(self._bg), return_exceptions=True)


# the one registry of this process
_registry: PipeRegistry | None = None


def registry() -> PipeRegistry:
    global _registry
    if _registry is None:
        _registry = PipeRegistry()
    return _registry


def reset_registry_for_tests(value: PipeRegistry | None = None) -> None:
    global _registry
    _registry = value


Authenticate = Callable[[dict[str, str]], Awaitable[tuple[str, str] | None]]
