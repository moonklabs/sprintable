"""usage: recovery.py <run prefix> <restart second> — the design's «서버 재시작 뒤 회복» criterion for a run that restarted the server
(run.sh RESTART_AFTER): every agent connected again within 60 s of the restart. Reads the agents' open-stream series (agent_fleet.py
`series`: [seconds since the fleet started, open streams, ok, bad], one row every 5 s per shard) and prints PASS/FAIL lines like
fleet_report.py. The people's side of the criterion («그동안 사람 기준 유지») is the people's checks in the same report: the window holds
the restart, so they already include it.

Judged per shard, worst shard counts: the restart must have dropped the shard's streams (its lowest point in the 60 s after the
restart below 99 %), and "back" is the first sample AFTER that lowest point at >= 99 % — a sample taken before the stop reached the
streams is not a recovery. The restart second is when run.sh asked for it; the stop itself takes a few seconds, which counts against
the 60 s (as it would for a person waiting).
Exit 1 on FAIL."""
from __future__ import annotations

import glob
import json
import sys

LIMIT_S = 60.0
FULL = 0.99


def judge(series: list, agents: int, t_restart: float) -> tuple[float | None, int]:
    after = [(t, op) for t, op, *_ in series if t >= t_restart]
    within = [(t, op) for t, op in after if t <= t_restart + LIMIT_S]
    if not within:
        return None, agents
    t_low, low = min(within, key=lambda r: r[1])
    if low >= FULL * agents:
        return None, low                                   # never dropped
    back = next((t for t, op in after if t > t_low and op >= FULL * agents), None)
    return (None if back is None else back - t_restart), low


def main() -> int:
    prefix, t_restart = sys.argv[1], float(sys.argv[2])
    shards = [json.load(open(p)) for p in sorted(glob.glob(f"{prefix}.fleet-*.json"))]
    if not shards:
        print(f"FAIL  every agent back within {LIMIT_S:.0f} s of a server restart  —  no fleet results at {prefix}.fleet-*.json")
        return 1
    rows = [(s["agents"], *judge(s["series"], s["agents"], t_restart)) for s in shards]
    agents = sum(a for a, _took, _low in rows)
    low_total = sum(low for _a, _took, low in rows)
    dropped = all(low < FULL * a for a, _took, low in rows)
    tooks = [took for _a, took, _low in rows]
    worst = None if any(t is None for t in tooks) else max(tooks)
    passed = dropped and worst is not None and worst <= LIMIT_S
    detail = (f"restart at fleet second {t_restart:.0f} · open streams fell to {low_total} of {agents} (sum of each shard's lowest) · "
              f"worst shard back to 99 % after {'never' if worst is None else f'{worst:.0f} s'} (5 s resolution; per shard "
              f"{['never' if t is None else round(t) for t in tooks]})")
    if not dropped:
        detail += " — a shard's streams never dropped: the restart did not happen or did not reach them"
    print(f"{'PASS' if passed else 'FAIL'}  every agent back within {LIMIT_S:.0f} s of a server restart  —  {detail}")
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
