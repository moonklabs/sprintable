"""Judge a run_capacity.sh run against the pass criteria: prints one line per check (PASS/FAIL) and the numbers behind it.

    python3 backend/scripts/loadtest/capacity_report.py <OUT>/<label>

Criteria (one server, one organization, 20 agents + 100 people):
- menu navigation (click → new screen painted, the real browser) p95 ≤ 200 ms;
- API p95 ≤ 300 ms: what the people's tabs waited on (through the web app) and what the agents waited on (REST, straight to the backend);
- no errors: every response a 2xx, every stream accepted;
- the chat room's tab: main thread busy ≤ 20 % on average, and not growing over the window (last 15 s sample ≤ first × 1.5 + 5 points);
- an agent's message on the people's screen: from when its send was due to painted in the room tab, p95 ≤ 1000 ms (what a person
  feels of the agents' sends — the agents themselves don't feel msg_post).
Every check also needs enough samples behind it: a check over nothing would pass vacuously (no requests → «no errors»), so too few
samples is a FAIL of its own, not a pass.
"""
from __future__ import annotations

import json
import sys


def load(path: str) -> dict | None:
    try:
        return json.load(open(path))
    except (OSError, json.JSONDecodeError):
        return None


def main(prefix: str) -> int:
    swarm, tabs, menu, room = (load(f"{prefix}.{k}.json") for k in ("swarm", "tabs", "menu", "room"))
    checks: list[tuple[str, bool, str]] = []

    def enough(what: str, n: int | None, need: float) -> None:
        if (n or 0) < need:
            checks.append((f"samples: {what}", False, f"n={n} < {round(need)} — the check above it would pass over too little"))
    if menu:
        n = menu["nav"]
        enough("menu clicks", n["n"], 20)
        checks.append(("menu navigation p95 ≤ 200 ms", (n["p95"] or 1e9) <= 200 and not n["timeouts"], f"n={n['n']} p50={n['p50']} p95={n['p95']} max={n['max']} timeouts={n['timeouts']} busy={menu['main_thread_busy_pct']['TaskDuration']}%"))
    if tabs:
        api = tabs["api_all"]
        enough("people's API calls", api["n"], 500)
        checks.append(("people's API p95 ≤ 300 ms", (api["p95"] or 1e9) <= 300, f"n={api['n']} ({api['per_s']}/s) p50={api['p50']} p95={api['p95']} p99={api['p99']}"))
        slow = sorted(((k, v["p95"]) for k, v in tabs["endpoints"].items() if k.startswith(("api ", "page"))), key=lambda kv: -(kv[1] or 0))[:4]
        checks.append(("people: no errors", tabs["errors"] == 0, f"errors={tabs['errors']} stream peak={tabs['stream']['open_peak']} ends={tabs['stream']['ends']} slowest p95={slow}"))
        refused = sum(v for k, v in tabs["endpoints"].get("stream_connect", {}).get("status", {}).items() if not k.startswith("2"))
        checks.append(("people: every stream accepted", refused == 0, f"refused={refused} frames/tab/s={tabs['stream']['frames_per_tab_s']} frames={tabs['stream']['frames']}"))
    if swarm:
        rest = [v for k, v in swarm["endpoints"].items() if k not in ("sse_connect", "probe_ping")]
        worst = max((v["p95"] or 0) for v in rest) if rest else None
        errs = sum(v["n"] - v["ok"] for v in swarm["endpoints"].values())
        checks.append(("agents' API p95 ≤ 300 ms", worst is not None and worst <= 300, " ".join(f"{k}={v['p95']}" for k, v in swarm["endpoints"].items())))
        msgs = swarm["endpoints"].get("msg_post", {}).get("n")
        chat = swarm.get("chat", {})
        if swarm.get("msg_rate"):
            enough("messages posted", msgs, 0.8 * swarm["msg_rate"] * (swarm["duration_s"] - 5))
        unfinished = chat.get("unfinished_at_end", 0)
        checks.append(("agents: no errors", errs == 0 and unfinished <= max(2, 0.05 * (msgs or 0)),
                       f"errors={errs} unfinished at end={unfinished} sse peak={swarm['sse']['open_peak']} msgs={msgs} loop={chat.get('loop', 'closed')} "
                       f"inflight peak={chat.get('inflight_peak')} msg_post service p95={swarm['endpoints'].get('msg_post_service', {}).get('p95')}"))
    if room:
        busy = room["main_thread_busy_pct"]["TaskDuration"]
        series = [s["busy_pct"] for s in room["busy_series"]]
        growing = len(series) >= 2 and series[-1] > series[0] * 1.5 + 5
        enough("room tab busy samples", len(series), 4)
        enough("stream frames the room tab got", sum((room["sse_received"].get("events") or {}).values()), 10)
        checks.append(("room tab busy ≤ 20 % and not growing", busy <= 20 and not growing, f"avg={busy}% series={series} frames={room['sse_received']}"))
        d = room.get("delivery")
        if d is None:
            checks.append(("agent message on screen p95 ≤ 1000 ms", False, "the room probe predates the delivery timing (rerun with the current browser_probe.py)"))
        else:
            got, shown = d["received"], d["painted"]
            if swarm and swarm.get("msg_rate"):
                # a fleet run (fleet_report.py) spreads its messages over every person's room: the tab sees its own room's share
                enough("agent messages seen in the room tab", got["n"], 0.5 * swarm.get("room_msg_rate", swarm["msg_rate"]) * room["seconds"])
            enough("agent messages painted / received", shown["n"], 0.9 * (got["n"] or 0))
            checks.append(("agent message on screen p95 ≤ 1000 ms", (shown["p95"] or 1e9) <= 1000,
                           f"due→painted n={shown['n']} p50={shown['p50']} p95={shown['p95']} max={shown['max']} · due→stream n={got['n']} p50={got['p50']} p95={got['p95']}"))
    ok = True
    for name, passed, detail in checks:
        ok &= passed
        print(f"{'PASS' if passed else 'FAIL'}  {name}  —  {detail}")
    missing = [k for k, v in zip(("swarm", "tabs", "menu", "room"), (swarm, tabs, menu, room)) if v is None]
    if missing:
        print(f"MISSING {missing}")
        ok = False
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1]))
