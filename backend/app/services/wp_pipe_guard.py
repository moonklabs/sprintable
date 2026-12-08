"""[SID:5153 · session exchange 10b-1] The pipe GUARD's core and the start rule of the pipe line.

THE GUARD (`PipeGuard`): every period (`GUARD_PERIOD_S`, 5 s) it asks ONE question about every open pipe — «does the database still say the pairing identity this pipe
was offered under?» — through an injected `query` (10b-2 brings the real SQL: primary only, one transaction, `SET LOCAL statement_timeout`, a sentinel row). The answer is typed:
`Alive(pipe_ids)` (the query ran, on the primary, and these pipes' identities hold) or `Failed(reason)` (it did not run: an exception, a timeout, a replica, no sentinel — never
read as «nobody is alive»). Only an `Alive` round touches the registry (`guard_apply`: the pipes named are marked looked-at, the other pipes asked about are closed); a `Failed`
round touches nothing — the registry shuts itself when no round has succeeded for two periods (`PipeRegistry.fail_closed`, checked by the next offer / find / claim as well as by the
clock, so a dead guard task cannot switch the check off).

A wake-up after an offer is BATCHED (`kick`): one extra round looks at every pipe not yet looked at; kicks that come while it waits, or after it ran in the same period, fold
into the regular round. So N offers in one period cost at most ONE extra query beyond the regular one (the PO's bound).

THE START RULE (`pipe_line_allowed`): the pipe's state lives in ONE process's memory (design v3 §5), so the line is not switched on when more than one worker would run: the worker count is
read from the start command (`--workers N` · `--workers=N` · `-w N`) and from the two environment variables uvicorn itself reads (`WEB_CONCURRENCY` · `UVICORN_WORKERS`); a value that
cannot be read as a whole number ≥ 1 counts as «unknown» and the line stays off (the safe side).
"""

from __future__ import annotations

import asyncio
import logging
import shlex
import time
from dataclasses import dataclass
from typing import Awaitable, Callable, Mapping, Sequence

from app.services.wp_pipe_registry import GUARD_PERIOD_MS, PairIdentity, PipeRegistry

logger = logging.getLogger(__name__)

GUARD_PERIOD_S = GUARD_PERIOD_MS / 1000
QUERY_DEADLINE_S = 3.0  # the outer deadline of one round (the real query also carries its own `SET LOCAL statement_timeout`)


@dataclass(frozen=True)
class Alive:
    """the query ran on the primary; these pipes' identities still hold in the database (an EMPTY set is a real answer: none of them does)"""

    pipe_ids: frozenset
    streams: frozenset = frozenset()  # the host streams, as `(setup id, token id)` PAIRS, whose exact token row and computer still hold (an empty set is a real answer here too)


@dataclass(frozen=True)
class Failed:
    """the query did not run to an answer — a word for the log and the counters, never a value"""

    reason: str


# the words a failed round may be counted under — a reason outside this set is counted as `bad_reason`, so a query can never put text of its own (a value from the database) into a counter
FAIL_WORDS = frozenset({"timeout", "error", "replica", "no_sentinel", "bad_answer", "bad_reason", "unavailable"})

Query = Callable[..., Awaitable["Alive | Failed"]]  # (asked pipes) — or (asked pipes, asked streams) when the guard has a streams service


class PipeGuard:
    def __init__(self, registry: PipeRegistry, query: Query, *, streams=None, period_s: float = GUARD_PERIOD_S, clock: Callable[[], float] = time.monotonic,
                 deadline_s: float = QUERY_DEADLINE_S) -> None:
        self._reg = registry
        self._streams = streams  # the host-stream service (`wp_host_streams.HostStreams`) — asked in the SAME round, in the SAME statement
        self._query = query
        self._period = period_s
        self._clock = clock
        self._deadline = deadline_s
        self._wake: asyncio.Event | None = None
        self._task: asyncio.Task | None = None
        self._stopping = False
        self.rounds = 0
        self.queries = 0  # statements actually put to the database
        self.empty_rounds = 0  # rounds with nothing to ask (no open pipe, no open stream): no statement — a quiet server asks the database nothing
        self.failures: dict[str, int] = {}  # failed rounds by word

    # ── one round ──
    async def round(self) -> bool:
        """ask once and apply the answer. Returns whether the round succeeded (an `Alive` answer was applied)."""
        asked_at, asked = self._reg.guard_snapshot()  # the moment the question is put: the stamp of whatever the answer confirms (a late answer is worth less, never more)
        s_at, s_asked = self._streams.guard_snapshot() if self._streams is not None else (asked_at, [])
        self.rounds += 1
        if not asked and not s_asked:
            # NOTHING TO ASK (no open pipe, no open stream): the round is fine without a statement — there is no identity a database could contradict, and a quiet server must not cost the database a
            # query every period (PO 12-08). The registry's clock is stamped as for any good round (offers are taken); the first pipe offered after this is looked at by the kick's extra round
            # BEFORE it can be claimed (`verified_at`), so no pipe ever rests on a round that asked nothing.
            self.empty_rounds += 1
            self._reg.guard_apply(asked_at, set(), set())
            if self._streams is not None:
                self._streams.guard_apply(s_at, set(), set())
            return True
        self.queries += 1
        try:
            call = self._query(asked, s_asked) if self._streams is not None else self._query(asked)
            ans = await asyncio.wait_for(call, self._deadline)
        except asyncio.CancelledError:
            raise
        except asyncio.TimeoutError:
            ans = Failed("timeout")
        except Exception as exc:
            logger.error("wp_pipe guard: the query raised (%s)", type(exc).__name__)  # the CLASS only: the text and the traceback of a database error may carry values
            ans = Failed("error")
        if isinstance(ans, Alive):
            self._reg.guard_apply(asked_at, {pid for pid, _ in asked}, set(ans.pipe_ids))
            if self._streams is not None:
                self._streams.guard_apply(s_at, set(s_asked), set(ans.streams))
            return True
        reason = "bad_answer"
        if isinstance(ans, Failed):
            reason = ans.reason if isinstance(ans.reason, str) and ans.reason in FAIL_WORDS else "bad_reason"
        self.failures[reason] = self.failures.get(reason, 0) + 1
        if self._streams is not None:
            self._streams.sweep()  # a LOCAL clean-up that needs no answer: an outage of the database must not keep an expired plaintext capability in memory (it stamps nothing and closes nothing)
        return False

    # ── the loop ──
    def kick(self) -> None:
        """an offer was made: look at it soon — folded into one extra round per period"""
        if self._wake is not None:
            self._wake.set()

    async def run(self) -> None:
        """a regular round at once (the registry takes no offer before the first success), then one every period; a kick may add ONE extra round between two regular ones"""
        self._wake = asyncio.Event()
        last_regular: float | None = None
        extra_used = False
        while not self._stopping:
            due = 0.0 if last_regular is None else max(0.0, self._period - (self._clock() - last_regular))
            woke = False
            if due > 0:
                try:
                    await asyncio.wait_for(self._wake.wait(), due)
                    woke = True
                except asyncio.TimeoutError:
                    pass
            if self._stopping:
                return
            if woke:
                self._wake.clear()
                if extra_used:
                    continue  # the extra round of this period was spent: the pipes that asked are looked at by the regular round
                extra_used = True
            else:
                self._wake.clear()
                last_regular = self._clock()
                extra_used = False
            await self.round()

    def start(self) -> asyncio.Task:
        """start the loop as a supervised task: if it dies it is logged and started once more (the registry shuts itself meanwhile if two periods pass without a round)"""
        if self._task is not None and not self._task.done():
            return self._task  # one loop only: a second start returns the one that runs
        loop = asyncio.get_running_loop()
        self._stopping = False
        self._task = loop.create_task(self.run())
        self._task.add_done_callback(self._on_done)
        return self._task

    def _on_done(self, task: asyncio.Task) -> None:
        if self._stopping or task.cancelled():
            return
        exc = task.exception()
        logger.error("wp_pipe guard: the loop ended (%s)", type(exc).__name__ if exc else "returned")
        if not getattr(self, "_restarted", False):
            self._restarted = True  # once: a loop that keeps dying is left to the registry's own two-period rule
            try:
                self.start()
            except Exception:
                logger.exception("wp_pipe guard: could not restart the loop")

    async def aclose(self) -> None:
        """cancel the loop and wait until it is gone"""
        self._stopping = True
        if self._wake is not None:
            self._wake.set()
        if self._task is not None:
            self._task.cancel()
            await asyncio.gather(self._task, return_exceptions=True)
            self._task = None


# ── the start rule ──


def worker_count(argv: Sequence[str], env: Mapping[str, str]) -> int | None:
    """how many worker processes this start would run: the largest of `--workers N` / `--workers=N` / `-w N` in the command and of `WEB_CONCURRENCY` / `UVICORN_WORKERS`
    (the two variables uvicorn reads for it); 1 when none is given. None when a value is there but cannot be read as a whole number ≥ 1 — «unknown»"""
    seen: list[str] = []
    args = list(argv)
    gunicorn = any("gunicorn" in a for a in args) or "GUNICORN_CMD_ARGS" in env
    if "GUNICORN_CMD_ARGS" in env:  # gunicorn reads more options from here and they win over the command line
        try:
            args += shlex.split(env["GUNICORN_CMD_ARGS"])
        except ValueError:
            return None
    if gunicorn and any(a in ("-c", "--config") or a.startswith("--config=") or (a.startswith("-c") and not a.startswith("--")) for a in args):
        return None  # a gunicorn configuration file may set `workers`: not readable here, so unknown
    explicit = False
    for i, a in enumerate(args):
        if a in ("--workers", "-w"):
            explicit = True
            seen.append(args[i + 1] if i + 1 < len(args) else "")  # the option without a value: unreadable
        elif a.startswith("--workers="):
            explicit = True
            seen.append(a.split("=", 1)[1])
        elif a.startswith("-w") and not a.startswith("--") and len(a) > 2:
            explicit = True
            seen.append(a[2:].lstrip("="))  # `-w2` and `-w=2`
    if gunicorn and not explicit:
        return None  # gunicorn loads `gunicorn.conf.py` from its working directory by itself, and that file may set `workers`: only an explicit `-w` / `--workers` makes the count certain
    for name in ("WEB_CONCURRENCY", "UVICORN_WORKERS"):
        if name in env:
            seen.append(env[name])
    best = 1
    for v in seen:
        v = v.strip()
        if not v.isdigit() or int(v) < 1:
            return None
        best = max(best, int(v))
    return best


def pipe_line_allowed(enabled: bool, argv: Sequence[str], env: Mapping[str, str]) -> bool:
    """the pipe line (route · registry · guard) is on only when the flag is on AND exactly one worker is certain"""
    return bool(enabled) and worker_count(argv, env) == 1
