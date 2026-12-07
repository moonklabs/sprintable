"""usage: recovery.py <run prefix> <restart second> — the design's «서버 재시작 뒤 회복» criterion for a run that restarted the server
(run.sh RESTART_AFTER): every agent connected again within 60 s of the restart. Reads the agents' open-stream series (agent_fleet.py
`series`: [seconds since the fleet started, open streams, ok, bad], one row every 5 s per shard) and prints PASS/FAIL lines like
fleet_report.py. The people's side of the criterion («그동안 사람 기준 유지») is the people's checks in the same report: the window holds
the restart, so they already include it.
Exit 1 on FAIL."""
from __future__ import annotations

import glob
import json
import sys

LIMIT_S = 60.0


def main() -> int:
    prefix, t_restart = sys.argv[1], float(sys.argv[2])
    shards = [json.load(open(p)) for p in sorted(glob.glob(f"{prefix}.fleet-*.json"))]
    agents = sum(s["agents"] for s in shards)
    per_t: dict[int, int] = {}
    for s in shards:
        for t, op, *_ in s["series"]:
            per_t[round(t / 5) * 5] = per_t.get(round(t / 5) * 5, 0) + op
    after = sorted((t, n) for t, n in per_t.items() if t >= t_restart)
    dip = min((n for _t, n in after[:6]), default=agents)        # the drop the restart caused (first 30 s after it)
    back = next((t for t, n in after if n >= 0.99 * agents and t > t_restart), None)
    took = None if back is None else back - t_restart
    passed = took is not None and took <= LIMIT_S and dip < agents   # dip < agents: the restart really dropped the streams
    detail = (f"restart at fleet second {t_restart:.0f} · open streams fell to {dip} of {agents} · back to 99 % after "
              f"{'never' if took is None else f'{took:.0f} s'} (5 s resolution)")
    if dip >= agents:
        detail += " — the streams never dropped: the restart did not happen or did not reach them"
    print(f"{'PASS' if passed else 'FAIL'}  every agent back within {LIMIT_S:.0f} s of a server restart  —  {detail}")
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
