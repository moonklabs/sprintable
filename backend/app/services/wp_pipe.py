"""[SID:5153 AC0 · server line 1] The work-space pipe's STATE MACHINE on the server — the twin of the phone-repository model
(`desktop-host/src/wp/wp-pipe-model.ts`): pure, no I/O, no clock of its own. One table (`wp-pipe-state-table.json`, the same bytes as
sprintable-mobile `contracts/wp-pipe-state-table.json` — both repos pin its sha256, so an edit on one side only is RED) and one scenario
file (`contracts/wp-pipe-scenarios.json`, the same bytes in both repos) drive the model here and there.

What it is: state × event → next state · outputs · resource change, plus ONE timer slot (the table's `timer` column):
  · armed once, when the pipe is OFFERED, as the offer WINDOW (`offeredHalfTimeoutMs`); HALF never re-arms it
  · swapped, in the same slot, to the paired SILENCE limit (`pairedSilenceMs`) when the pipe becomes PAIRED; every copied byte pushes it
  · the stall count («the buffer has been full for `stalledMs`») runs next to it; of two limits the one that was over FIRST closes the
    pipe, and on the same ms the stall (the more specific cause) wins
  · given back, with everything else the pipe holds, in ONE step at CLOSED (`release_all`, exactly once); after CLOSED nothing is looked
    at, not even the clock
The time rule (table `timeRule`): a SILENCE acts at D (a tick) — an event that arrives at exactly D arrived first; a WINDOW is over at D+1.
An event that arrives after a limit was due finds the pipe closed by it (the limit's answer comes back, the event is not read).
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

TABLE_FILE = Path(__file__).resolve().parent / "wp-pipe-state-table.json"


@lru_cache(maxsize=1)
def table() -> dict[str, Any]:
    return json.loads(TABLE_FILE.read_text(encoding="utf-8"))


def limits() -> dict[str, int]:
    return table()["limits"]


class PipeLimit(Exception):
    """the pipe budget is full (`limits.pipes`): the caller answers the uniform failure"""


class PipeModelError(Exception):
    """a caller's mistake the machine refuses to read quietly: an event that cannot happen in this state (`unreachable`), a clock that
    goes back or is not a whole number of ms, a start time that is not one"""


@dataclass
class Counters:
    pipes: int = 0
    half: int = 0
    buffers: int = 0
    timers: int = 0

    def as_dict(self) -> dict[str, int]:
        return {"pipes": self.pipes, "half": self.half, "buffers": self.buffers, "timers": self.timers}


@dataclass(frozen=True)
class StepResult:
    state: str
    out: tuple[str, ...]
    event: str = ""  # the event the table was asked about: the caller's own, or the limit that came first (`timeout` · `buffer_stalled`)


def _max_clock() -> int:
    lim = limits()
    return 2**53 - 1 - max(lim["offeredHalfTimeoutMs"], lim["pairedSilenceMs"], lim["stalledMs"]) - 2


def _ok_clock(n: object) -> bool:
    return isinstance(n, int) and not isinstance(n, bool) and 0 <= n <= _max_clock()


class PipeMachine:
    def __init__(self, counters: Counters, now_ms: int = 0) -> None:
        if not _ok_clock(now_ms):
            raise PipeModelError("the start time is a whole, non-negative number of milliseconds")
        if counters.pipes >= limits()["pipes"]:
            raise PipeLimit("pipe_limit")
        self.state = "OFFERED"
        self.c = counters
        self._closed = False
        self._releases = 0
        self._roles: set[str] = set()
        self._held = {"pipe": True, "half": False, "buffers": False, "timer": True}
        self._last = now_ms
        self._deadline = now_ms + limits()["offeredHalfTimeoutMs"]
        self._timer_kind = "window"
        self._full_since: int | None = None
        counters.pipes += 1
        counters.timers += 1

    # ── what a caller may read ──
    @property
    def closed(self) -> bool:
        return self._closed

    @property
    def release_count(self) -> int:
        return self._releases

    @property
    def holds(self) -> dict[str, bool]:
        return dict(self._held)

    @property
    def next_due_ms(self) -> int | None:
        """the first ms at which a TICK would close the pipe (None once closed): what the caller's timer is armed for"""
        if self._closed:
            return None
        lim = limits()
        timeout_at = self._deadline + 1 if self._timer_kind == "window" else self._deadline
        if self._full_since is None:
            return timeout_at
        return min(timeout_at, self._full_since + lim["stalledMs"])

    # ── the clock ──
    def _move_clock(self, now_ms: int) -> None:
        if not _ok_clock(now_ms) or now_ms < self._last:
            raise PipeModelError("the clock goes forward only, in whole milliseconds")
        self._last = now_ms

    def _due(self, now: int, strict: bool) -> str | None:
        """which limit is over at `now`, if any: a WINDOW at deadline + 1; a SILENCE at the deadline (a tick) or one ms later (an event, `strict`)."""
        def first(at: int, window: bool) -> int:
            return at + 1 if (window or strict) else at

        stalled_at = float("inf") if self._full_since is None else first(self._full_since + limits()["stalledMs"], False)
        timeout_at = first(self._deadline, self._timer_kind == "window")
        if now < stalled_at and now < timeout_at:
            return None
        return "buffer_stalled" if stalled_at <= timeout_at else "timeout"

    def tick(self, now_ms: int) -> StepResult:
        """the clock moves to `now_ms` (never backwards); if a limit is due the matching event is applied. After CLOSED nothing is looked at."""
        if self._closed:
            return StepResult("CLOSED", ())
        self._move_clock(now_ms)
        due = self._due(now_ms, False)
        return self._apply(due, now_ms) if due is not None else StepResult(self.state, ())

    def step(self, event: str, now_ms: int | None = None) -> StepResult:
        """one event. `connect_a` / `connect_h` mean a connect that passed every check; anything that fails a check is `connect_rejected`.
        An event that arrives after a limit was due finds the pipe closed by that limit: the limit's answer is returned, the event is not read."""
        if self._closed:
            return StepResult("CLOSED", self._closed_output(event))
        if now_ms is not None:
            self._move_clock(now_ms)
            due = self._due(now_ms, True)
            if due is not None:
                return self._apply(due, now_ms)
        return self._apply(event, self._last)

    # ── the table ──
    def _apply(self, event: str, now: int) -> StepResult:
        t = table()
        ev = event
        if ev in t.get("unreachable", {}).get(self.state, []):
            raise PipeModelError(f"unreachable: {ev} in {self.state}")
        if ev in ("connect_a", "connect_h"):
            role = "a" if ev == "connect_a" else "h"
            # the same role twice (a spent capability) and a full «half» budget are rejected connects
            if role in self._roles or (self.state == "OFFERED" and self.c.half >= limits()["half"]):
                ev = "connect_rejected"
            elif self.state == "PAIRED":
                ev = "connect_rejected"
            else:
                self._roles.add(role)
        cell = t["table"].get(self.state, {}).get(ev)
        if cell is None:
            raise PipeModelError(f"no cell for {self.state} x {ev}")
        out = list(cell["out"])
        delta = cell["delta"]
        if delta.get("half"):
            self.c.half += delta["half"]
            self._held["half"] = delta["half"] > 0
        if delta.get("buffers"):
            self.c.buffers += delta["buffers"]
            self._held["buffers"] = delta["buffers"] > 0
        if cell["timer"] == "swap:paired":
            self._timer_kind = "silence"
            self._deadline = now + limits()["pairedSilenceMs"]
        elif cell["timer"] == "reset":
            self._deadline = now + limits()["pairedSilenceMs"]
        if ev == "buffer_over" and cell["next"] == "PAIRED" and self._full_since is None:
            self._full_since = now
        if ev == "buffer_drained":
            self._full_since = None
        self.state = cell["next"]
        if "release_all" in out:
            self._release_all()
        return StepResult(self.state, tuple(out), event)

    def _closed_output(self, ev: str) -> tuple[str, ...]:
        closed = table()["table"]["CLOSED"]
        return tuple((closed.get(ev) or closed["late"])["out"])

    def _release_all(self) -> None:
        """the one place resources go back — the first call sets the closed flag, later calls change nothing"""
        if self._closed:
            return
        self._closed = True
        self._releases += 1
        if self._held["half"]:
            self.c.half -= 1
            self._held["half"] = False
        if self._held["buffers"]:
            self.c.buffers -= 1
            self._held["buffers"] = False
        if self._held["timer"]:
            self.c.timers -= 1
            self._held["timer"] = False
        if self._held["pipe"]:
            self.c.pipes -= 1
            self._held["pipe"] = False
