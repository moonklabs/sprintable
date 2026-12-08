"""Judge a run_fleet.sh run: merges the fleet's shards into <prefix>.swarm.json (agent_swarm.py's shape, so capacity_report.py
judges the people's side exactly as before), then adds the fleet's own checks.

    python3 fleet_report.py <OUT>/<label> [--cores 4] [--soak]

Fleet checks:
- every agent connected: in the steady part of the run (after the ramp) the streams open ≥ 99 % of agents, and no stream was refused;
- the load generator itself was not the bottleneck: each shard's CPU ≤ 70 % of a core and event-loop lag p99 ≤ 50 ms (otherwise the
  run measured the generator, and is not a result either way);
- server CPU: all containers together, averaged over the steady part, ≤ 70 % of the machine (--cores);
- with --soak: backend memory in the last quarter of the run ≤ 1.1 × the second quarter (no growth).
"""
from __future__ import annotations

import glob
import json
import re
import statistics
import subprocess
import sys
from pathlib import Path


def pct(xs: list[float], p: float) -> float | None:
    if not xs:
        return None
    s = sorted(xs)
    return round(s[min(len(s) - 1, int(p / 100 * len(s)))], 1)


def mem_mb(s: str) -> float:
    m = re.match(r"([\d.]+)\s*([KMG]i?B)", s)
    if not m:
        return 0.0
    return float(m.group(1)) * {"KiB": 1 / 1024, "MiB": 1, "GiB": 1024, "KB": 1 / 1000, "MB": 1, "GB": 1000}[m.group(2)]


def merge(prefix: str, room_rate: float) -> dict:
    shards = [json.load(open(p)) for p in sorted(glob.glob(f"{prefix}.fleet-*.json"))]
    if not shards:
        raise SystemExit(f"no {prefix}.fleet-*.json")
    raw: dict[str, list[float]] = {}
    status: dict[str, dict[str, int]] = {}
    for s in shards:
        for k, v in s["raw"].items():
            raw.setdefault(k, []).extend(v)
        for k, c in s["status"].items():
            d = status.setdefault(k, {})
            for code, n in c.items():
                d[code] = d.get(code, 0) + n
    duration, ramp = max(s["duration_s"] for s in shards), max(s["ramp_s"] for s in shards)
    swarm = {
        "agents": sum(s["agents"] for s in shards), "working": sum(s["working"] for s in shards),
        "msg_rate": round(sum(s["msg_rate"] for s in shards), 3), "room_msg_rate": room_rate,
        "duration_s": round(duration - ramp / 2, 1),  # agents start sending as they connect: the ramp counts half
        "sse": {"open_at_end": sum(s["sse"]["open_at_end"] for s in shards), "open_peak": sum(s["sse"]["open_peak"] for s in shards),
                "events": sum(s["sse"]["events"] for s in shards), "ends": {}},
        "chat": {"loop": "open", "inflight_peak": max(s["chat"]["inflight_peak"] for s in shards),
                 "unfinished_at_end": sum(s["chat"]["unfinished_at_end"] for s in shards)},
        "endpoints": {},
    }
    for name, xs in sorted(raw.items()):
        ok = sum(n for code, n in status[name].items() if code.startswith("2"))
        swarm["endpoints"][name] = {"n": len(xs), "ok": ok, "status": status[name], "p50": pct(xs, 50), "p95": pct(xs, 95),
                                    "p99": pct(xs, 99), "max": max(xs), "mean": round(statistics.fmean(xs), 1)}
    json.dump(swarm, open(f"{prefix}.swarm.json", "w"))
    return {"shards": shards, "ramp": ramp, "duration": duration, "swarm": swarm}


def samples(path: str) -> list[dict]:
    rows = []
    try:
        lines = open(path).read().splitlines()
    except OSError:
        return rows
    for line in lines:
        parts = line.split(" | ")
        try:
            ts = int(parts[0])
        except (ValueError, IndexError):
            continue
        cpu, mem = {}, {}
        for name, c, m in re.findall(r"(\S+-(?:backend|realtime|db|frontend)-1) ([\d.]+)% (\S+) /", line):
            role = name.rsplit("-", 2)[-2]
            cpu[role], mem[role] = float(c), mem_mb(m)
        rows.append({"ts": ts, "cpu": cpu, "mem": mem})
    return rows


def main() -> int:
    args = sys.argv[1:]
    prefix = args[0]
    cores = float(args[args.index("--cores") + 1]) if "--cores" in args else 4.0
    soak = "--soak" in args
    meta = json.load(open(f"{prefix}.meta.json"))
    m = merge(prefix, meta["room_msg_rate"])
    swarm, shards = m["swarm"], m["shards"]
    here = Path(__file__).parent
    people = subprocess.run([sys.executable, str(here / "capacity_report.py"), prefix], capture_output=True, text=True)
    lines = [ln for ln in people.stdout.splitlines() if ln.strip()]
    ok = people.returncode == 0

    def check(name: str, passed: bool, detail: str) -> None:
        nonlocal ok
        ok &= passed
        lines.append(f"{'PASS' if passed else 'FAIL'}  {name}  —  {detail}")

    t_steady = m["ramp"] + 30
    opens = [row[1] for s in shards for row in s["series"] if row[0] >= t_steady]
    per_t: dict[float, int] = {}
    for s in shards:
        for t, op, *_ in s["series"]:
            if t >= t_steady:
                per_t[round(t / 5) * 5] = per_t.get(round(t / 5) * 5, 0) + op
    open_min = min(per_t.values()) if per_t else 0
    refused = sum(n for code, n in swarm["endpoints"].get("sse_connect", {}).get("status", {}).items() if not code.startswith("2"))
    check("every agent connected", bool(opens) and open_min >= 0.99 * swarm["agents"] and refused == 0,
          f"agents={swarm['agents']} steady open min={open_min} peak={swarm['sse']['open_peak']} refused/failed connects={refused} "
          f"connects={swarm['endpoints'].get('sse_connect', {}).get('n')}")
    gen = [(s["shard"], s["generator"]["cpu_pct"], pct(s["generator"]["lag_ms"], 99)) for s in shards]
    check("the load generator kept up", all(c <= 70 and (l or 0) <= 50 for _, c, l in gen), f"shard (cpu %, loop lag p99 ms): {gen}")

    # the two UI browsers of run_fleet.sh UI=1 (absent in older runs: no line)
    def probe(kind: str):
        # an empty or broken file = the browser never got that far (e.g. Page.goto timed out under load): a FAIL, not a crash
        try:
            return json.load(open(f"{prefix}.{kind}.json"))
        except (OSError, ValueError):
            return None

    has_type, has_send = Path(f"{prefix}.type.json").exists(), Path(f"{prefix}.send.json").exists()  # absent in older runs: no line
    ty, sdj = probe("type"), probe("send")
    if has_type and ty is None:
        check("typing in a room: key → next paint p95 ≤ 200 ms", False, f"no result — the browser never opened the room (see {Path(prefix).name}.log)")
    elif ty is not None:
        it = ty["interactions"]
        # Event Timing records only inputs ≥ 16 ms (browser_probe.py INIT): n=0 means every key painted within 16 ms
        check("typing in a room: key → next paint p95 ≤ 200 ms", (it["p95"] or 0) <= 200,
              f"inputs ≥ 16 ms n={it['n']} p50={it['p50']} p95={it['p95']} max={it['max']} ms · main thread busy {ty['main_thread_busy_pct']['TaskDuration']}% · "
              f"long tasks {ty['longtask']['n']} (max {ty['longtask']['max']} ms)")
    if has_send and sdj is None:
        check("a person's own message on screen p95 ≤ 1000 ms", False, f"no result — the browser never opened the room (see {Path(prefix).name}.log)")
    elif sdj is not None:
        sd = sdj["send"]
        check("a person's own message on screen p95 ≤ 1000 ms", sd["n"] >= 20 and sd["timeouts"] == 0 and (sd["shown"]["p95"] or 0) <= 1000,
              f"n={sd['n']} timeouts={sd['timeouts']} Enter→on screen p50={sd['shown']['p50']} p95={sd['shown']['p95']} max={sd['shown']['max']} ms · "
              f"Enter→stored n={sd['stored']['n']} p50={sd['stored']['p50']} p95={sd['stored']['p95']} ms")

    rows = [r for r in samples(f"{prefix}.samples") if r["cpu"]]
    if rows:
        t0 = rows[0]["ts"]
        steady = [r for r in rows if r["ts"] - t0 >= t_steady] or rows
        total = [sum(r["cpu"].values()) for r in steady]
        be = [r["cpu"].get("backend", 0) for r in steady]
        db = [r["cpu"].get("db", 0) for r in steady]
        rt = [r["cpu"]["realtime"] for r in steady if "realtime" in r["cpu"]]  # the streams' own process (compose.laptop-split.yml)
        rt_part = f" · realtime {statistics.fmean(rt):.0f}% of one core (max {max(rt):.0f})" if rt else ""
        mach = statistics.fmean(total) / cores
        check("server CPU ≤ 70 % of the machine", mach <= 70,
              f"all containers {mach:.0f}% of {cores:g} cores · backend {statistics.fmean(be):.0f}% of one core (max {max(be):.0f}){rt_part} · db {statistics.fmean(db):.0f}% · n={len(steady)}")
        bmem = [r["mem"].get("backend", 0) for r in steady]
        q = max(1, len(bmem) // 4)
        grow = statistics.fmean(bmem[-q:]) / max(1.0, statistics.fmean(bmem[q : 2 * q] or bmem[:q]))
        detail = f"backend {bmem[0]:.0f} → {bmem[-1]:.0f} MB (max {max(bmem):.0f}) · db max {max(r['mem'].get('db', 0) for r in steady):.0f} MB · last quarter / second quarter = {grow:.2f}"
        if soak:
            check("backend memory not growing", grow <= 1.1, detail)
        else:
            lines.append(f"INFO  memory  —  {detail}")
    else:
        check("server samples present", False, f"no {prefix}.samples")
    for ln in lines:
        print(ln)
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
