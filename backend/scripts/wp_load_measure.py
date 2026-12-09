"""[SID:5153 · 10b-3c] LOAD numbers of the work-space pipe — measured, local (Mac · loopback · a disposable Postgres for the guard query), never guessed.

    python scripts/wp_load_measure.py seats [--ns 16,64,128,256] [--seconds 20] [--out FILE.json]

Every number printed is labelled «LOCAL · MAC»: it is this machine's, not the dev server's (the exchange that makes a pipe in dev is not there yet).

  seats   what N live PAIRED pipes with FULL frames (65,540 bytes, both directions, as fast as the flow control lets) cost a pipe process: memory (macOS `footprint`,
          not `ps`), event-loop lag, CPU seconds, integrity of every byte — against the container's 800 MiB. The server is `wp_pipe_measure.py serve` started with the
          Dockerfile CMD's own WebSocket settings (`--ws app.core.ws_protocol:PipeAwareWebSocketProtocol --ws-max-size 524288 --ws-max-queue 8`). Two loads: SATURATED
          (each direction sends back to back) and PACED (one full frame per direction per second).
          Fails when: baseline + growth at N=256 exceeds 640 MiB (80 % of 800) · growth exceeds 400 MiB · loop lag p99 over 100 ms (paced) · any byte differs.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import math
import os
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import wp_pipe_measure as pm  # noqa: E402  (the same server process and helpers the first measurement used)

WS_CLASS = "app.core.ws_protocol:PipeAwareWebSocketProtocol"
CMD_SETTINGS = {"ws_max_size": 524288, "ws_max_queue": 8, "ws_class": WS_CLASS}  # backend/Dockerfile CMD
FRAME = 65540  # the pipe's biggest message (registry MAX_MESSAGE)
CONTAINER_MIB = 800  # deploy/vm/compose.yml mem_limit of the backend container
LIMITS = {"total_mib": 0.8 * CONTAINER_MIB, "growth_mib": 400.0, "lag_p99_ms": 100.0}


def cpu_seconds(pid: int) -> float:
    out = subprocess.run(["ps", "-o", "cputime=", "-p", str(pid)], capture_output=True, text=True).stdout.strip()
    if not out:
        return -1.0
    parts = out.replace("-", ":").split(":")
    secs = 0.0
    for p in parts:
        secs = secs * 60 + float(p)
    return round(secs, 2)


def real_app_baseline_mib() -> float:
    """the resident memory of a process that has only imported the real app (`app.main`; no lifespan, no database connection, no pipe) — the baseline the 256 pipes add to"""
    code = "import app.main, time; print('up', flush=True); time.sleep(30)"
    proc = subprocess.Popen([sys.executable, "-c", code], cwd=str(pm.BACKEND), env={**os.environ, "PYTHONPATH": str(pm.BACKEND), "WP_PIPE_ENABLED": "false"}, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
    try:
        assert proc.stdout.readline().strip() == "up"
        time.sleep(1.0)
        fake = type("S", (), {"proc": proc, "rss_mib": pm.Server.rss_mib})()
        return fake.rss_mib()
    finally:
        proc.kill()


async def pump(a, h, seconds: float, paced: bool, counters: dict, rate: float = 1.0) -> None:
    """both directions at once between the two ends of ONE pair: every frame is a full frame, 8 bytes of counter + a body that must come out the same"""
    body = os.urandom(FRAME - 8)  # random bytes: what an encrypted record looks like (nothing to compress)
    stop = time.monotonic() + seconds

    async def send(ws, tag: int) -> None:
        n = 0
        while time.monotonic() < stop:
            try:
                await ws.send(n.to_bytes(8, "big") + body)
            except Exception as e:  # the server closed this pipe (a stalled direction): counted, not hidden — with the close code the server gave and how long into the run
                counters["closed"] += 1
                rc = getattr(e, "rcvd", None) or getattr(e, "sent", None)
                cause = e.__cause__ or e.__context__
                key = f"{type(e).__name__}/{getattr(rc, 'code', None)}/{getattr(rc, 'reason', None)}/cause={type(cause).__name__}:{getattr(cause, 'errno', '')}:{str(cause)[:50]}"
                counters.setdefault("why", {})
                counters["why"][key] = counters["why"].get(key, 0) + 1
                counters.setdefault("first_close_s", round(time.monotonic() - (stop - seconds), 1))
                return
            n += 1
            counters["sent"] += 1
            counters["sent_by"][tag] += 1
            if paced:
                await asyncio.sleep(1.0 / rate)

    async def recv(ws, source: int) -> None:
        """`source` is the end whose frames arrive here: every frame of one direction must come out, in order, whole"""
        expect = 0
        while True:
            try:
                m = await asyncio.wait_for(ws.recv(), 3.0 if not paced else 4.0)
            except asyncio.TimeoutError:
                return  # the quiet that ends a run: the sender stopped and the last frame came
            except Exception as e:  # noqa: BLE001 — a closed connection or a protocol error is NOT a quiet end: counted by kind and failed in the verdict
                counters["recv_errors"] += 1
                counters.setdefault("recv_error_kinds", {})
                counters["recv_error_kinds"][type(e).__name__] = counters["recv_error_kinds"].get(type(e).__name__, 0) + 1
                return
            if int.from_bytes(m[:8], "big") != expect or m[8:] != body:
                counters["bad"] += 1
            expect += 1
            counters["got"] += 1
            counters["got_from"][source] += 1

    await asyncio.gather(send(a, 0), send(h, 1), recv(a, 1), recv(h, 0))


async def drive(port: int, n: int, seconds: float, paced: bool, rate: float) -> None:
    """ONE DRIVER PROCESS of a split load: opens its own `n` pairs on the server, says «ready», waits for a line on stdin, pumps both ends of every pair, prints its counters as one JSON line"""
    import types

    srv = types.SimpleNamespace(port=port)
    pairs = []
    for i in range(0, n, 4):  # (4 at a time per driver: 4 drivers together open as many at once as the single driver's 16)
        pairs += await asyncio.gather(*[pm.open_pair(srv) for _ in range(min(4, n - i))])
    print("ready", flush=True)
    await asyncio.get_running_loop().run_in_executor(None, sys.stdin.readline)
    counters = {"sent": 0, "got": 0, "bad": 0, "closed": 0, "recv_errors": 0, "sent_by": [0, 0], "got_from": [0, 0]}
    await asyncio.gather(*[pump(a, h, seconds, paced, counters, rate) for _, a, h in pairs])
    print(json.dumps(counters), flush=True)
    for _, a, h in pairs:
        for ws in (a, h):
            try:
                await ws.close()
            except Exception:  # noqa: BLE001 — already closed by the server in a failing run
                pass


def merge(into: dict, other: dict) -> None:
    for k in ("sent", "got", "bad", "closed", "recv_errors"):
        into[k] += other.get(k, 0)
    for k in ("sent_by", "got_from"):
        into[k] = [x + y for x, y in zip(into[k], other[k])]
    for k in ("why", "recv_error_kinds"):
        for kk, v in (other.get(k) or {}).items():
            into.setdefault(k, {})
            into[k][kk] = into[k].get(kk, 0) + v
    if "first_close_s" in other:
        into["first_close_s"] = min(into.get("first_close_s", 1e9), other["first_close_s"])


async def one(n: int, paced: bool, seconds: float, queue: int | None = None, rate: float = 1.0, drivers: int = 1) -> dict:
    srv = pm.Server(**{**CMD_SETTINGS, **({"ws_max_queue": queue} if queue is not None else {})})
    res: dict = {"ws_max_queue": queue if queue is not None else CMD_SETTINGS["ws_max_queue"], "n": n, "load": f"paced ({rate:g} full frame(s) per direction per second)" if paced else "saturated (back to back, both directions)", "driver_processes": drivers}
    try:
        await pm.wait_ready(srv.port)
        await pm.warm(srv)
        base = await pm.snap(srv, "baseline")
        res["server_baseline_mib"] = base["rss_mib"]
        pairs = []
        kids = []
        if drivers > 1:
            share = [n // drivers + (1 if k < n % drivers else 0) for k in range(drivers)]
            for k in range(drivers):
                kids.append(subprocess.Popen([sys.executable, str(Path(__file__).resolve()), "drive", "--port", str(srv.port), "--pairs", str(share[k]), "--seconds", str(seconds), "--rate", str(rate)] + (["--paced"] if paced else []),
                                             cwd=str(pm.BACKEND), env={**os.environ, "PYTHONPATH": str(pm.BACKEND)}, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True))
            for kid in kids:
                line = await asyncio.get_running_loop().run_in_executor(None, kid.stdout.readline)
                if line.strip() != "ready":
                    raise RuntimeError("a driver process did not get ready")
        else:
            for i in range(0, n, 16):
                pairs += await asyncio.gather(*[pm.open_pair(srv) for _ in range(min(16, n - i))])
        await asyncio.sleep(1.0)
        idle = await pm.snap(srv, "paired idle")
        res["idle_growth_mib"] = round(idle["rss_mib"] - base["rss_mib"], 1)
        await pm.http(srv.port, "GET", "/_m/lag?start=1&reset=1")
        await asyncio.sleep(0.2)
        await pm.http(srv.port, "GET", "/_m/lag?reset=1")
        cpu0, t0 = cpu_seconds(srv.proc.pid), time.monotonic()
        st_before = await pm.http(srv.port, "GET", "/_m/stat")
        counters = {"sent": 0, "got": 0, "bad": 0, "closed": 0, "recv_errors": 0, "sent_by": [0, 0], "got_from": [0, 0]}
        peak = idle["rss_mib"]

        async def watch() -> None:
            nonlocal peak
            while True:
                await asyncio.sleep(2.0)
                peak = max(peak, srv.rss_mib())

        w = asyncio.create_task(watch())
        if kids:
            for kid in kids:
                kid.stdin.write("go\n")
                kid.stdin.flush()
            for kid in kids:
                out = await asyncio.get_running_loop().run_in_executor(None, kid.stdout.readline)
                merge(counters, json.loads(out))
        else:
            await asyncio.gather(*[pump(a, h, seconds, paced, counters, rate) for _, a, h in pairs])
        sampler_error = None
        if w.done() and not w.cancelled():
            sampler_error = f"{type(w.exception()).__name__}: {w.exception()}"  # the sampler died during the load: the peak is incomplete
        w.cancel()
        try:
            await w
        except asyncio.CancelledError:
            pass
        except Exception as e:  # noqa: BLE001
            sampler_error = sampler_error or f"{type(e).__name__}: {e}"
        res["sampler_error"] = sampler_error
        wall = time.monotonic() - t0
        lag = await pm.http(srv.port, "GET", "/_m/lag")
        busy = await pm.snap(srv, "after load")
        st_end = await pm.http(srv.port, "GET", "/_m/stat")
        res["closed_words"] = st_end.get("closed")  # why the registry ended pipes (its own words)
        before_words = st_before.get("closed") or {}
        res["server_closed_during_load"] = {k: v - before_words.get(k, 0) for k, v in (st_end.get("closed") or {}).items() if v - before_words.get(k, 0)}  # the registry's own count, apart from what the client saw
        res["drop_exceptions"] = st_end.get("drop_exceptions")  # the exception behind a «transport» end
        peak = max(peak, busy["rss_mib"])
        res.update({
            "loaded_peak_mib": peak, "loaded_growth_mib": round(peak - base["rss_mib"], 1),
            "server_cpu_s": round(cpu_seconds(srv.proc.pid) - cpu0, 1), "wall_s": round(wall, 1),
            "closed_by_server": counters["closed"], "close_causes_seen_by_the_client": counters.get("why"), "first_close_after_s": counters.get("first_close_s"), "frames_sent": counters["sent"], "frames_received": counters["got"], "bad_frames": counters["bad"],
            "receive_errors": counters["recv_errors"], "receive_error_kinds": counters.get("recv_error_kinds"), "frames_missing_a_to_h": counters["sent_by"][0] - counters["got_from"][0], "frames_missing_h_to_a": counters["sent_by"][1] - counters["got_from"][1],
            "throughput_mib_s": round(counters["got"] * FRAME / 1048576 / seconds, 1),  # over the sending window (the run itself also waits a few seconds for the last frames)
            "loop_lag": lag, "pipes_open": busy["pipes"],
        })
        for _, a, h in pairs:
            await a.close()
            await h.close()
        for kid in kids:
            kid.wait(timeout=60)
        after = await pm.settle(srv)
        res["after_close_mib"] = after["rss_mib"]
        res["after_close_pipes"] = after["pipes"]
    finally:
        srv.stop()
    return res


async def seats(ns: list[int], seconds: float, out_path: str | None, only_saturated: bool = False, rate10: bool = False, drivers: int = 1) -> None:
    out: dict = {"where": "LOCAL · MAC (loopback · this machine's CPU and memory — not the dev server's)", "settings": CMD_SETTINGS, "frame_bytes": FRAME, "limits": LIMITS}
    out["app_main_imported_baseline_mib"] = real_app_baseline_mib()
    print("real-app baseline (app.main imported, idle):", out["app_main_imported_baseline_mib"], "MiB", flush=True)
    runs = []
    plan = [(False, n, None) for n in ns] + [(True, n, None) for n in (64, 128, 256) if n in ns or True] + [(False, n, 2) for n in (64, 128, 256)]  # saturated ladder · paced · the lever: ws_max_queue 2
    if only_saturated:
        plan = [(False, n, None) for n in ns]
    plan = [(p, n, q, 1.0) for p, n, q in plan]
    if rate10:
        plan = [(True, n, None, 10.0) for n in ns]
    for paced, n, queue, rate in plan:
        r = await one(n, paced, seconds, queue, rate, drivers)
        runs.append(r)
        print(json.dumps(r), flush=True)
    out["runs"] = runs
    base = out["app_main_imported_baseline_mib"]
    verdict = []
    for r in runs:
        total = base + r["loaded_growth_mib"]  # (footprint gives 0.1 MiB steps: the numbers are already at their own resolution; the limits compare the same numbers that are printed)
        fails = []
        if total > LIMITS["total_mib"]:
            fails.append(f"baseline+growth {total:.0f} MiB > {LIMITS['total_mib']:.0f}")
        if r["loaded_growth_mib"] > LIMITS["growth_mib"]:
            fails.append(f"growth {r['loaded_growth_mib']} MiB > {LIMITS['growth_mib']:.0f}")
        p99 = r["loop_lag"].get("p99_ms")
        if p99 is None or p99 > LIMITS["lag_p99_ms"]:  # (no number = no claim: fails)
            fails.append(f"lag p99 {p99} ms > {LIMITS['lag_p99_ms']:.0f}")
        if r["bad_frames"]:
            fails.append(f"{r['bad_frames']} bad frames")
        if r.get("sampler_error"):
            fails.append(f"the memory sampler failed during the load, the peak is incomplete: {r['sampler_error']}")
        if r["receive_errors"]:
            fails.append(f"{r['receive_errors']} receive errors that are not a quiet end: {r['receive_error_kinds']}")
        if r["frames_sent"] <= 0 or r["frames_received"] <= 0:
            fails.append("no frames were sent or received: an empty load proves nothing")
        if r.get("server_closed_during_load"):
            fails.append(f"the server closed pipes during the load: {r['server_closed_during_load']}")
        if r["frames_missing_a_to_h"] or r["frames_missing_h_to_a"]:
            fails.append(f"frames sent but not received (a→h {r['frames_missing_a_to_h']}, h→a {r['frames_missing_h_to_a']})")
        if r["after_close_pipes"] != 0:
            fails.append("pipes not released")
        if r.get("closed_by_server"):
            fails.append(f"{r['closed_by_server']} ends closed by the server")
        verdict.append({"queue": r["ws_max_queue"], "n": r["n"], "load": r["load"].split(" ")[0], "baseline_plus_growth_mib": round(total, 1), "result": "FAIL: " + "; ".join(fails) if fails else "pass"})
    out["verdict"] = verdict
    for v in verdict:
        print(v, flush=True)
    if out_path:
        Path(out_path).write_text(json.dumps(out, indent=1))
    if any(v["result"] != "pass" for v in verdict):
        sys.exit(1)  # (a ladder is meant to show where it fails: the exit status says that at least one run did — the table is in the output)


def raise_driver_fd_limit() -> None:
    """the DRIVER holds two sockets per pair: macOS's default soft limit (256) is the driver's own wall at 128 pairs — not the server's. The server process raises its own (wp_pipe_measure.serve)."""
    import resource

    soft, hard = resource.getrlimit(resource.RLIMIT_NOFILE)
    resource.setrlimit(resource.RLIMIT_NOFILE, (min(hard, 8192) if hard != resource.RLIM_INFINITY else 8192, hard))


def main() -> None:
    raise_driver_fd_limit()
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("seats")
    s.add_argument("--ns", default="16,32,64,96,128,192,256")
    s.add_argument("--seconds", type=float, default=15.0)
    s.add_argument("--out")
    s.add_argument("--only-saturated", action="store_true")
    s.add_argument("--drivers", type=int, default=1, help="split the client side over this many processes (pairs shared out evenly) — tells a driver's one core from a server limit")
    d = sub.add_parser("drive")
    d.add_argument("--port", type=int, required=True)
    d.add_argument("--pairs", type=int, required=True)
    d.add_argument("--seconds", type=float, required=True)
    d.add_argument("--rate", type=float, default=1.0)
    d.add_argument("--paced", action="store_true")
    s.add_argument("--rate10", action="store_true", help="paced at 10 full frames per direction per second (a heavy but realistic steady load)")
    a = ap.parse_args()
    if a.cmd == "drive":
        asyncio.run(drive(a.port, a.pairs, a.seconds, a.paced, a.rate))
        return
    ns = [int(x) for x in a.ns.split(",")]
    if a.drivers < 1 or a.drivers > min(ns):
        sys.exit("refused: --drivers must be between 1 and the smallest N")
    if not math.isfinite(a.seconds) or a.seconds <= 0 or not ns or min(ns) <= 0:
        sys.exit("refused: --seconds and every N must be positive (an empty load proves nothing)")
    if max(ns) > 256:
        sys.exit("refused: N cannot be more than 256 pairs (the registry's pipe budget): the 257th offer is refused by design")
    if a.cmd == "seats":
        asyncio.run(seats([int(x) for x in a.ns.split(",")], a.seconds, a.out, a.only_saturated, a.rate10, a.drivers))


if __name__ == "__main__":
    main()
