"""Every schedule, up to a bound, of the REAL `presence_events._Coalesced` (the 1-second merge of presence and «working» frames).

usage (from backend/):  uv run python scripts/verify/coalesced_schedules.py [--offers N] [--mutants] [--quick]

What it promises (docs/scale-test-100-people-2000-agents-log.md, A안: «늦어지는 시간의 상한(1초)과 최종 상태가 결국 도착한다»):
  P1 bounded delay   every change goes out in a frame that STARTS within SCENT_WINDOW_SEC of the change
  P2 last state      once changes stop, what the receiver shows is the last change (nothing dropped, no older frame lands last)
  P3 rate            frames for one key start at least SCENT_WINDOW_SEC apart (the merge actually merges)

How: the class runs unmodified on an asyncio loop whose clock is virtual (the loop jumps to the next timer instead of waiting), so
one schedule takes microseconds and is exactly repeatable. A schedule = when each change happens (a grid of GRID-second steps over
HORIZON seconds, several changes may share an instant) × how long each frame's send takes (SEND_TIMES, chosen per frame). Two
publishers, as in the code:
  presence  `_merge_presence` merges the changes; the send is synchronous (`_publish_presence` → `_send_presence` pushes to local
            queues without awaiting), so a frame lands the instant it starts.
  working   `_merge_working` keeps only the room; the send READS the current working list when it starts (Redis, then the database)
            and pushes it when done (`_send_conversation_working`), so a send takes time and two sends can overlap.
The receiver applies frames in the order they land.

Exit 0 when every property holds in every schedule; 1 with the shortest counterexample per (publisher, property) otherwise.
--mutants re-runs the check on known-broken copies of the class (each must be caught) — proof the check can fail.
Scope: one key; changes on the grid only (ties at one instant run in the order they were scheduled); send times from SEND_TIMES;
no cancellation, no exceptions in the send, no clock going backwards. Not covered: the cross-process notice (NOTIFY) before the
window, the web tab's handling of a frame.
"""
from __future__ import annotations

import argparse
import asyncio
import inspect
import itertools
import os
import sys
import textwrap
from dataclasses import dataclass, field

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))   # backend/

from app.services import presence_events  # noqa: E402
from app.services.presence_events import SCENT_WINDOW_SEC as W, _Coalesced, _merge_presence, _merge_working  # noqa: E402

GRID = 0.25
HORIZON = 2.0
SEND_TIMES = (0.0, 1.5)        # a send that is instant, and one slower than the window (seen under load: reads of seconds)
EPS = 1e-9


class _VirtualSelector:
    """The loop's selector, but `select(timeout)` moves the virtual clock forward by `timeout` instead of waiting."""

    def __init__(self, real, clock):
        self._real, self._clock = real, clock

    def select(self, timeout=None):
        if timeout:
            self._clock[0] += timeout
        return []

    def __getattr__(self, name):
        return getattr(self._real, name)


def _virtual_loop():
    loop = asyncio.new_event_loop()
    clock = [0.0]
    loop._selector = _VirtualSelector(loop._selector, clock)   # noqa: SLF001 — test harness drives the stdlib loop's private selector
    loop.time = lambda: clock[0]
    return loop, clock


@dataclass
class Frame:
    start: float
    landed_seq: int = -1
    landed_at: float = -1.0
    content: int = -1          # the newest change the frame carries (presence: merged value; working: the list read at start)


@dataclass
class Run:
    offers: list[float]
    sends: list[float]
    frames: list[Frame] = field(default_factory=list)


def run_one(cls, mode: str, offers: list[float], sends: list[float]) -> Run:
    loop, clock = _virtual_loop()
    run = Run(offers, sends)
    truth = [-1]               # the working list «now» (index of the last change made)
    seq = [0]

    async def publish(_key, item):
        f = Frame(start=clock[0])
        run.frames.append(f)
        d = sends[min(len(run.frames) - 1, len(sends) - 1)]
        if mode == "presence":
            merged = dict(item)
            merged.pop(None, False)
            f.content = max((c["v"] for c in merged.values()), default=-1)
        else:
            f.content = truth[0]
            if d:
                await asyncio.sleep(d)
        f.landed_at, f.landed_seq = clock[0], seq[0]
        seq[0] += 1

    merge = _merge_presence if mode == "presence" else _merge_working
    coal = cls(publish, merge, clock=lambda: clock[0])

    def change(i):
        truth[0] = i
        item = [{"member_id": "m", "v": i}] if mode == "presence" else ("org", "room")
        loop.create_task(coal.offer("k", item))

    def changes_at(idxs):
        for i in idxs:
            change(i)

    async def main():
        # one callback per instant, its changes in index order: timers due at the same instant run in heap order, not in the order
        # they were scheduled, so separate callbacks would make change 2 happen before change 1
        for t, group in itertools.groupby(enumerate(offers), key=lambda x: x[1]):
            loop.call_at(t, changes_at, [i for i, _t in group])
        await asyncio.sleep(HORIZON + 4 * W + 2 * max(SEND_TIMES) + len(offers) * (W + max(SEND_TIMES)))

    try:
        loop.run_until_complete(main())
    finally:
        loop.close()
    return run


def check(run: Run) -> list[str]:
    bad = []
    for i, t in enumerate(run.offers):            # P1
        if not any(f.start >= t - EPS and f.start <= t + W + EPS and f.content >= i for f in run.frames):
            bad.append(f"P1 change {i} at {t:.2f}s did not go out within {W:g}s")
            break
    landed = sorted((f for f in run.frames if f.landed_seq >= 0), key=lambda f: f.landed_seq)   # P2
    last = len(run.offers) - 1
    shown = landed[-1].content if landed else -1
    if run.offers and shown != last:
        bad.append(f"P2 the receiver ends on change {shown}, the last change was {last}")
    starts = sorted(f.start for f in run.frames)   # P3
    for a, b in zip(starts, starts[1:]):
        if b - a < W - EPS:
            bad.append(f"P3 two frames started {b - a:.2f}s apart")
            break
    return bad


def schedules(n_max: int):
    grid = [round(GRID * k, 6) for k in range(int(HORIZON / GRID) + 1)]
    for n in range(1, n_max + 1):
        for offers in itertools.combinations_with_replacement(grid, n):
            yield list(offers)


def explore(cls, mode: str, n_max: int, stop_at_first: bool = False):
    found: dict[str, tuple] = {}
    count = 0
    send_choices = SEND_TIMES if mode == "working" else (0.0,)
    for offers in schedules(n_max):
        for sends in itertools.product(send_choices, repeat=len(offers) + 1):
            count += 1
            for msg in check(run_one(cls, mode, offers, list(sends))):
                prop = msg[:2]
                size = (len(offers), sum(1 for s in sends if s))
                if prop not in found or size < found[prop][0]:
                    found[prop] = (size, offers, list(sends), msg)
            if stop_at_first and found:
                return count, found
    return count, found


def tell(mode, prop, offers, sends, msg, run):
    print(f"  [{mode}] {msg}")
    print("    steps:")
    events = [(t, f"change {i} made (the caller sets the state, then calls offer)") for i, t in enumerate(offers)]
    for k, f in enumerate(run.frames):
        what = "frame carries change" if mode == "presence" else "frame reads the working list = change"
        events.append((f.start, f"frame {k} starts — {what} {f.content}" + (f", its send takes {sends[min(k, len(sends) - 1)]:g}s" if mode == "working" else "")))
        if f.landed_seq >= 0:
            events.append((f.landed_at + 1e-6, f"frame {k} lands at the tab (#{f.landed_seq + 1} to land) — tab now shows change {f.content}"))
    for t, e in sorted(events, key=lambda x: x[0]):
        print(f"      t={t:5.2f}s  {e}")


KNOWN = {   # (publisher, property) the CURRENT code breaks, reported as findings — not hidden: printed as KNOWN on every run
    ("working", "P2"): "finding 2026-12-08: a «working» send that read the list earlier and is slow (> the window) lands AFTER a later, "
                       "faster send, so the room shows the stale list until its next change. _Coalesced orders frame starts, not "
                       "landings, and _send_conversation_working reads the list before its awaits (Redis, database)",
}

MUTANTS = {   # each is a plausible wrong edit of the class; the check must catch every one
    "no timer guard (publish inline while a merged frame is pending)": ("if key not in self._timers and now -", "if now -"),
    "flush drops the merged changes": ("item = self._pending.pop(key, None)", "self._pending.pop(key, None); item = {}"),
    "flush waits two windows": ("self._last.get(key, now) + SCENT_WINDOW_SEC - now", "self._last.get(key, now) + 2 * SCENT_WINDOW_SEC - now"),
    "no merge (every change its own frame)": ("if key not in self._timers and now - self._last.get(key, -1e9) >= SCENT_WINDOW_SEC:", "if True:"),
}


def mutant(name):
    old, new = MUTANTS[name]
    src = textwrap.dedent(inspect.getsource(_Coalesced))
    assert old in src, f"mutant «{name}» no longer applies — the class changed; update MUTANTS"
    ns = dict(vars(presence_events))
    exec(compile(src.replace(old, new), f"<mutant {name}>", "exec"), ns)   # noqa: S102 — a broken copy of our own class, by design
    return ns["_Coalesced"]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--offers", type=int, default=4, help="most changes per schedule (default 4)")
    ap.add_argument("--quick", action="store_true", help="--offers 3")
    ap.add_argument("--mutants", action="store_true", help="also show each known-broken copy is caught")
    a = ap.parse_args()
    n = 3 if a.quick else a.offers
    print(f"_Coalesced: every schedule of up to {n} changes on a {GRID:g}s grid over {HORIZON:g}s, sends of {SEND_TIMES} s, window {W:g}s")
    failed = False
    broken_now = set()
    for mode in ("presence", "working"):
        count, found = explore(_Coalesced, mode, n)
        print(f"{mode}: {count} schedules — " + ("every property holds" if not found else f"{len(found)} propert{'y' if len(found) == 1 else 'ies'} broken"))
        for prop, (_size, offers, sends, msg) in sorted(found.items()):
            broken_now.add((mode, prop))
            known = (mode, prop) in KNOWN
            failed |= not known
            print(f"  {'KNOWN' if known else 'NEW'}  {KNOWN.get((mode, prop), 'not a known finding — a real break or a modeling error; see the skill')}")
            tell(mode, prop, offers, sends, msg, run_one(_Coalesced, mode, offers, sends))
    for key in sorted(set(KNOWN) - broken_now):
        print(f"  FIXED?  {key} is listed as a known finding but holds now — confirm the fix, then remove it from KNOWN")
    if a.mutants:
        print("mutants (each must break a property the real class keeps):")
        for name in MUTANTS:
            try:
                cls = mutant(name)
            except AssertionError as e:
                failed = True
                print(f"  STALE  {e}")
                continue
            caught = {}
            for mode in ("presence", "working"):
                _c, found = explore(cls, mode, min(n, 3))
                caught.update({f"{mode} {p}": v[3] for p, v in found.items() if (mode, p) not in broken_now})
            ok = bool(caught)
            failed |= not ok
            print(f"  {'caught' if ok else 'MISSED'}  {name}: " + ("; ".join(f"{k}: {v}" for k, v in sorted(caught.items())[:3]) or "no property broke"))
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
