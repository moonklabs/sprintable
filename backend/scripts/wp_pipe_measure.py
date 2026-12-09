"""[SID:5153 AC0 · server line 1] Resource NUMBERS of the work-space pipe's server side — measured on a real uvicorn process, never guessed.

    python scripts/wp_pipe_measure.py run [--only 1,2,3,4,5,6] [--out FILE.json]

`run` starts a SEPARATE server process (`serve`, below) on a loopback port and drives it with real WebSocket clients; every number is read from
that process (its resident memory by `ps`; its open files · tasks · pipes by the script's own `/_m/stat`). The server process is the real
route (`app.routers.wp_pipe`) + the real registry, with ONE difference: the device-token lookup is a stub that accepts «Bearer org:device»
(no database in the loop), and the two control paths `/_m/*` (make a pipe · read the numbers) exist ONLY in this script's own app — the product
has no route that makes a pipe (`PipeRegistry.offer` is a function only; PO 12-07 ruling), so a number from the shared dev server has to wait
for the session exchange that calls `offer`. What these numbers are NOT: the database lookup of a device token (a connect pays it once), TLS and
the front door (Caddy), a real network (loopback has no loss) — each is named next to its number.

  1  cost of an open pipe: memory · files · tasks at 16 / 64 / 128 / 256 paired idle pipes, and 64 pipes with a full direction buffer
  2  a paired pipe that falls silent (both ends keep their sockets): when it is released, and do the numbers come back to the baseline
  3  a frozen peer (SIGSTOP of the client process — the kernel keeps answering TCP, the app does not: an APPROXIMATION of a half-open peer)
  4  1,000 connect/leave cycles and 1,000 refused connects: do the numbers come back (a leak shows as a slope)
  5  the budgets: 257th pipe · 65th half-open pipe · 17th unauthenticated socket of one address — refused, and nothing leaks
  6  bytes pushed at a pipe that has no partner yet (the registry reads ONE frame and closes: what the transport has queued by then, and by which setting)
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
BACKEND = HERE.parent


# ───────────────────────────── the server process ─────────────────────────────
CONFIG: dict = {}


def serve(port: int, ws_max_size: int | None, ws_max_queue: int | None, ws_class: str | None = None) -> None:
    sys.path.insert(0, str(BACKEND))
    import resource

    soft, hard = resource.getrlimit(resource.RLIMIT_NOFILE)
    resource.setrlimit(resource.RLIMIT_NOFILE, (min(hard, 8192) if hard != resource.RLIM_INFINITY else 8192, hard))
    import uvicorn
    from fastapi import FastAPI

    from app.routers import wp_pipe as route
    from app.services import wp_pipe_registry as regmod

    async def stub_credential(header):
        if not header or not header.lower().startswith("bearer "):
            return None
        org, _, dev = header[7:].partition(":")
        return (org, "computer" if dev.startswith("devH") else "phone", dev) if dev else None

    route._credential = stub_credential
    regmod.reset_registry_for_tests(regmod.PipeRegistry(quotas=regmod.NO_SLOT_QUOTAS))  # the measurements open the whole budget for one owner on purpose  # the one replaced piece: no database
    app = FastAPI()
    app.include_router(route.router)

    # measurement-only: the exception (if any) behind each pipe end — the registry turns a failed transport into the word «transport» and keeps nothing else
    drop_exceptions: dict = {}
    _orig_drop = regmod.PipeRegistry._drop

    def _noting_drop(self, pipe, *a, **kw):
        exc = sys.exc_info()[1]
        if exc is not None:
            key = f"{type(exc).__name__}:{getattr(exc, 'errno', '')}:{str(exc)[:60]}"
            drop_exceptions[key] = drop_exceptions.get(key, 0) + 1
        return _orig_drop(self, pipe, *a, **kw)

    regmod.PipeRegistry._drop = _noting_drop

    @app.post("/_m/offer")
    async def offer(org: str = "org1", a: str = "devA", h: str = "devH"):  # measurement-only; the product has no such route
        caps = {"a": os.urandom(32), "h": os.urandom(32)}
        try:
            pid = regmod.registry().offer(org_id=org, member_id="member1", principals={"a": ("phone", a), "h": ("computer", h)}, cap_hashes={r: hashlib.sha256(c).digest() for r, c in caps.items()})
        except Exception as e:  # PipeLimit
            return {"ok": False, "why": type(e).__name__}
        return {"ok": True, "pipe": pid.hex(), "cap_a": caps["a"].hex(), "cap_h": caps["h"].hex()}

    lag: dict = {"task": None, "samples": []}

    @app.get("/_m/lag")
    async def lag_stat(start: int = 0, reset: int = 0):
        """event-loop lag: a task that sleeps 10 ms and records how late it woke (3c: the loop-delay of a loaded pipe process). `start=1` begins sampling; `reset=1` clears the samples after reading"""
        loop = asyncio.get_running_loop()

        async def sampler() -> None:
            while True:
                t0 = loop.time()
                await asyncio.sleep(0.01)
                if len(lag["samples"]) < 400_000:
                    lag["samples"].append(max(0.0, loop.time() - t0 - 0.01))

        if start and lag["task"] is None:
            lag["task"] = loop.create_task(sampler())
        xs = sorted(lag["samples"])
        out = {"n": len(xs)}
        if xs:
            out.update({"p50_ms": round(xs[len(xs) // 2] * 1000, 1), "p99_ms": round(xs[int(len(xs) * 0.99)] * 1000, 1), "max_ms": round(xs[-1] * 1000, 1)})
        if reset:
            lag["samples"].clear()
        return out

    @app.get("/_m/stat")
    async def stat(gc_count: int = 0):
        import gc

        reg = regmod.registry()
        mine: dict = {}
        if gc_count:
            gc.collect()
            names = ("_Pipe", "PipeMachine", "_Direction", "_Side")
            mine = {n: 0 for n in names}
            total = 0
            for o in gc.get_objects():
                total += 1
                n = type(o).__name__
                if n in mine:
                    mine[n] += 1
            mine["gc_objects_total"] = total
        return {"own_objects": mine,
            "pid": os.getpid(), "fds": len(os.listdir("/dev/fd")), "loop_tasks": len(asyncio.all_tasks()),
            "threads": __import__("threading").active_count(), "uvicorn_config": CONFIG, **reg.snapshot(), "closed": dict(reg.closed_words), "refused": dict(reg.refused), "drop_exceptions": dict(drop_exceptions),
        }

    kw: dict = {}
    if ws_max_size is not None:
        kw["ws_max_size"] = ws_max_size
    if ws_max_queue is not None:
        kw["ws_max_queue"] = ws_max_queue
    if ws_class is not None:
        kw["ws"] = ws_class  # the protocol class the Dockerfile CMD names (the pipe route then refuses compression, as in production)
    # the container's start command is `uvicorn app.main:app --host 0.0.0.0 --port 8000 --timeout-graceful-shutdown 5` (backend/Dockerfile:68; no
    # override in deploy/ or the workflows: one worker, every ws setting at uvicorn's default). Here the same settings, on loopback; only the app is the
    # route alone (not `app.main:app`), so absolute memory is lower than the real server's — the per-pipe numbers are differences and carry over.
    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning", lifespan="off", timeout_graceful_shutdown=5, **kw)
    CONFIG.update({"ws": config.ws, "ws_max_size": config.ws_max_size, "ws_max_queue": config.ws_max_queue, "ws_ping_interval": config.ws_ping_interval, "ws_ping_timeout": config.ws_ping_timeout, "workers": config.workers, "timeout_graceful_shutdown": config.timeout_graceful_shutdown, "loop": config.loop, "http": config.http})
    uvicorn.Server(config).run()


# ───────────────────────────── a frozen-peer client process ─────────────────────────────
def hold(port: int, pipe: str, cap_a: str, cap_h: str) -> None:
    import websockets

    async def go() -> None:
        url = f"ws://127.0.0.1:{port}/wp/v1/pipe/{pipe}"
        a = await websockets.connect(url, additional_headers={"Authorization": "Bearer org1:devA"})
        h = await websockets.connect(url, additional_headers={"Authorization": "Bearer org1:devH"})
        await a.send(bytes.fromhex(cap_a))
        await h.send(bytes.fromhex(cap_h))
        print("held", flush=True)
        await asyncio.sleep(3600)

    asyncio.run(go())


# ───────────────────────────── the driver ─────────────────────────────
class Server:
    def __init__(self, ws_max_size: int | None = None, ws_max_queue: int | None = None, ws_class: str | None = None) -> None:
        s = socket.socket()
        s.bind(("127.0.0.1", 0))
        self.port = s.getsockname()[1]
        s.close()
        cmd = [sys.executable, str(Path(__file__).resolve()), "serve", "--port", str(self.port)]
        if ws_class is not None:
            cmd += ["--ws-class", ws_class]
        if ws_max_size is not None:
            cmd += ["--ws-max-size", str(ws_max_size)]
        if ws_max_queue is not None:
            cmd += ["--ws-max-queue", str(ws_max_queue)]
        self.proc = subprocess.Popen(cmd, cwd=str(BACKEND), env={**os.environ, "PYTHONPATH": str(BACKEND)}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def stop(self) -> None:
        self.proc.send_signal(signal.SIGTERM)
        try:
            self.proc.wait(10)
        except subprocess.TimeoutExpired:
            self.proc.kill()

    def rss_mib(self) -> float:
        """the process's memory in MiB — macOS `footprint` (dirty + compressed pages). `ps` RSS is NOT used: on macOS it drops by tens of MiB
        when an idle process's pages are compressed, which looks like a release and is not."""
        out = subprocess.run(["footprint", "-p", str(self.proc.pid)], capture_output=True, text=True).stdout
        for line in out.splitlines():
            if "Footprint:" in line:
                num, unit = line.split("Footprint:")[1].split()[:2]
                f = float(num)
                return round(f / 1024 if unit.upper().startswith("K") else f * 1024 if unit.upper().startswith("G") else f, 1)
        raise RuntimeError("footprint gave no number for the server process: the memory measurement failed and nothing is claimed (no fallback to ps)")


async def http(port: int, method: str, path: str) -> dict:
    r, w = await asyncio.open_connection("127.0.0.1", port)
    w.write(f"{method} {path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Length: 0\r\n\r\n".encode())
    await w.drain()
    raw = await r.read()
    w.close()
    return json.loads(raw.split(b"\r\n\r\n", 1)[1].decode() or "{}") if b"\r\n\r\n" in raw else {}


async def wait_ready(port: int) -> None:
    for _ in range(100):
        try:
            return await http(port, "GET", "/_m/stat") and None
        except OSError:
            await asyncio.sleep(0.1)
    raise RuntimeError("the measurement server did not start")


async def snap(srv: Server, label: str, gc_count: bool = False) -> dict:
    st = await http(srv.port, "GET", "/_m/stat?gc_count=1" if gc_count else "/_m/stat")
    return {"own_objects": st.get("own_objects"), "uvicorn_config": st.get("uvicorn_config"), "label": label, "rss_mib": srv.rss_mib(), "fds": st["fds"], "tasks": st["loop_tasks"], "pipes": st["pipes"], "half": st["half"], "buffers": st["buffers"], "timers": st["timers"], "registered": st["registered"], "preauth": st["preauth"], "closed": st["closed"], "refused": st["refused"]}


async def settle(srv: Server, until_pipes_zero: bool = True, limit_s: float = 20.0) -> dict:
    t0 = time.monotonic()
    while True:
        st = await snap(srv, "settle")
        if (not until_pipes_zero or (st["pipes"] == 0 and st["registered"] == 0)) or time.monotonic() - t0 > limit_s:
            return st
        await asyncio.sleep(0.25)


async def new_pipe(srv: Server) -> dict:
    return await http(srv.port, "POST", "/_m/offer")


async def open_side(srv: Server, pipe: dict, role: str, send_cap: bool = True):
    import websockets

    who = "devA" if role == "a" else "devH"
    c = await websockets.connect(f"ws://127.0.0.1:{srv.port}/wp/v1/pipe/{pipe['pipe']}", additional_headers={"Authorization": f"Bearer org1:{who}"}, max_size=None, ping_interval=None)
    if send_cap:
        await c.send(bytes.fromhex(pipe[f"cap_{role}"]))
    return c


async def open_pair(srv: Server):
    p = await new_pipe(srv)
    return p, await open_side(srv, p, "a"), await open_side(srv, p, "h")


def row(d: dict) -> str:
    return f"{d['label']}: memory {d['rss_mib']} MiB · fds {d['fds']} · tasks {d['tasks']} · pipes {d['pipes']} half {d['half']} buffers {d['buffers']} timers {d['timers']}"


async def warm(srv: Server) -> None:
    for _ in range(3):
        p, a, h = await open_pair(srv)
        await a.send(b"x")
        await h.recv()
        await a.close()
        await h.close()
    await settle(srv)


async def m1(out: dict) -> None:
    srv = Server()
    try:
        await wait_ready(srv.port)
        await warm(srv)
        base = await snap(srv, "baseline")
        res = [base]
        print(row(base), flush=True)
        for n in (16, 64, 128, 256):
            pairs = [await open_pair(srv) for _ in range(n)]
            await asyncio.sleep(1.0)
            s = await snap(srv, f"{n} paired idle")
            s["per_pipe_kib"] = round((s["rss_mib"] - base["rss_mib"]) * 1024 / n, 1)
            s["per_pipe_fds"] = round((s["fds"] - base["fds"]) / n, 2)
            s["per_pipe_tasks"] = round((s["tasks"] - base["tasks"]) / n, 2)
            res.append(s)
            print(row(s), "· per pipe", s["per_pipe_kib"], "KiB", s["per_pipe_fds"], "fds", s["per_pipe_tasks"], "tasks", flush=True)
            for _, a, h in pairs:
                await a.close()
                await h.close()
            after = await settle(srv)
            after["label"] = f"after closing {n}"
            res.append(after)
            print(row(after), flush=True)
        out["1_cost_of_an_open_pipe"] = res
    finally:
        srv.stop()
    out["1b_full_buffer_default_ws_queue"] = await full_buffers(None)
    out["1c_full_buffer_ws_max_queue_2"] = await full_buffers(2)


async def full_buffers(ws_max_queue: int | None) -> list:
    srv = Server(None, ws_max_queue)
    res = []
    try:
        await wait_ready(srv.port)
        await warm(srv)
        base = await snap(srv, "baseline")
        n = 64
        pairs = [await open_pair(srv) for _ in range(n)]
        for _, a, h in pairs:
            h.transport.pause_reading()
        chunk = os.urandom(60000)

        async def push(c) -> None:
            try:
                while True:
                    await c.send(chunk)
            except Exception:
                pass

        senders = [asyncio.create_task(push(a)) for _, a, _ in pairs]
        await asyncio.sleep(8.0)
        s_ = await snap(srv, f"{n} pipes, one direction full (host paused, app pushing 60,000 B messages) · ws_max_queue={'default 32' if ws_max_queue is None else ws_max_queue}")
        s_["per_pipe_kib"] = round((s_["rss_mib"] - base["rss_mib"]) * 1024 / n, 1)
        res.append(base)
        res.append(s_)
        print(row(s_), "· per pipe", s_["per_pipe_kib"], "KiB", flush=True)
        for t in senders:
            t.cancel()
        for _, a, h in pairs:
            a.transport.abort()
            h.transport.abort()
        after = await settle(srv)
        after["label"] = "after the full-buffer pipes were dropped"
        res.append(after)
        print(row(after), flush=True)
    finally:
        srv.stop()
    return res


async def m2(out: dict) -> None:
    srv = Server()
    try:
        await wait_ready(srv.port)
        await warm(srv)
        base = await snap(srv, "baseline")
        n = 16
        pairs = [await open_pair(srv) for _ in range(n)]
        t0 = time.monotonic()
        series = []
        released = None
        last_row = 0.0
        while time.monotonic() - t0 < 140:
            await asyncio.sleep(1)
            st = await http(srv.port, "GET", "/_m/stat")
            now_s = time.monotonic() - t0
            if now_s - last_row >= 20:
                last_row = now_s
                s = await snap(srv, f"t+{round(now_s)}s")
                series.append(s)
                print(row(s), flush=True)
            if st["pipes"] == 0 and released is None:
                released = round(now_s, 1)
                break
        fin = await settle(srv)
        out["2_silent_paired_release"] = {"pipes": n, "silent_limit_s": 120, "all_released_at_s(polled every 1 s)": released, "baseline": base, "series": series, "final": fin}
        print("released by", released, "s ·", row(fin), flush=True)
        for _, a, h in pairs:
            a.transport.abort()
            h.transport.abort()
    finally:
        srv.stop()


async def m3(out: dict) -> None:
    srv = Server()
    child = None
    try:
        await wait_ready(srv.port)
        await warm(srv)
        base = await snap(srv, "baseline")
        p = await new_pipe(srv)
        child = subprocess.Popen([sys.executable, str(Path(__file__).resolve()), "hold", "--port", str(srv.port), "--pipe", p["pipe"], "--cap-a", p["cap_a"], "--cap-h", p["cap_h"]], cwd=str(BACKEND), env={**os.environ, "PYTHONPATH": str(BACKEND)}, stdout=subprocess.PIPE)
        assert child.stdout is not None and child.stdout.readline().strip() == b"held"
        await asyncio.sleep(1.0)
        up = await snap(srv, "paired, client process running")
        child.send_signal(signal.SIGSTOP)
        t0 = time.monotonic()
        gone = None
        while time.monotonic() - t0 < 150:
            await asyncio.sleep(2)
            s = await snap(srv, "x")
            if s["pipes"] == 0:
                gone = round(time.monotonic() - t0, 1)
                break
        child.send_signal(signal.SIGCONT)
        fin = await settle(srv)
        out["3_frozen_peer_approximation"] = {"note": "APPROXIMATION: a stopped process still has its TCP stack ACKing; a pulled cable or a lost NAT mapping differs", "server_ping_interval_s": 20, "server_ping_timeout_s": 20, "pipe_limit_s": 120, "released_after_s": gone, "baseline": base, "up": up, "final": fin}
        print("frozen peer: released after", gone, "s (transport ping 20+20 s vs the pipe's own 120 s) ·", row(fin), flush=True)
    finally:
        if child is not None:
            child.kill()
        srv.stop()


async def m4(out: dict) -> None:
    srv = Server()
    try:
        await wait_ready(srv.port)
        await warm(srv)
        base = await snap(srv, "baseline")
        series = [base]
        for i in range(1, 1001):
            p, a, h = await open_pair(srv)
            await a.send(b"ping")
            await h.recv()
            await a.close()
            await h.close()
            if i % 250 == 0:
                await settle(srv)
                s = await snap(srv, f"after {i} cycles", gc_count=True)
                series.append(s)
                print(row(s), "· own objects", s["own_objects"], flush=True)
        # refused connects: a wrong capability (an upgrade then a close) and an unknown pipe (a 404), 12 at a time (the per-address budget is 16)
        import websockets

        p = await new_pipe(srv)
        sem = asyncio.Semaphore(12)

        async def refuse(i: int) -> None:
            async with sem:
                try:
                    if i % 2:
                        c = await websockets.connect(f"ws://127.0.0.1:{srv.port}/wp/v1/pipe/{p['pipe']}", additional_headers={"Authorization": "Bearer org1:devA"}, ping_interval=None)
                        await c.send(os.urandom(32))
                        await c.recv()
                    else:
                        await websockets.connect(f"ws://127.0.0.1:{srv.port}/wp/v1/pipe/{os.urandom(16).hex()}", additional_headers={"Authorization": "Bearer org1:devA"})
                except Exception:
                    pass

        refused = []
        for k in range(4):
            await asyncio.gather(*[refuse(i) for i in range(250)])
            await settle(srv, until_pipes_zero=False)
            s = await snap(srv, f"after {(k + 1) * 250} refused connects", gc_count=True)
            refused.append(s)
            print(row(s), "· refused", s["refused"], "· own objects", s["own_objects"], flush=True)
        out["4_leaks"] = {"cycles": series, "refused": refused}
    finally:
        srv.stop()


async def m5(out: dict) -> None:
    srv = Server()
    res: dict = {}
    try:
        await wait_ready(srv.port)
        await warm(srv)
        base = await snap(srv, "baseline")
        import websockets

        pipes = []
        for _ in range(256):
            r = await new_pipe(srv)
            assert r["ok"]
            pipes.append(r)
        over = await new_pipe(srv)
        res["pipe_257"] = {"offer_ok": over["ok"], "why": over.get("why")}
        s = await snap(srv, "256 offered")
        res["after_257_offer"] = s
        socks = []
        results = []
        for i in range(65):
            c = await open_side(srv, pipes[i], "a")
            socks.append(c)
        await asyncio.sleep(1.0)
        s = await snap(srv, "65 first sides sent a capability")
        res["half_budget"] = {"half_counter": s["half"], "expected": 64, "the_65th_was_closed": socks[64].close_code is not None or None}
        print("half", s["half"], "pipes", s["pipes"], flush=True)
        for c in socks:
            c.transport.abort()
        await settle(srv, until_pipes_zero=False)
        # the 17th unauthenticated socket of one address
        held = []
        for i in range(16):
            held.append(await open_side(srv, pipes[100 + i], "h", send_cap=False))
        status17 = None
        try:
            await websockets.connect(f"ws://127.0.0.1:{srv.port}/wp/v1/pipe/{pipes[120]['pipe']}", additional_headers={"Authorization": "Bearer org1:devH"})
        except websockets.exceptions.InvalidStatus as e:
            status17 = e.response.status_code
        res["preauth_17th_http_status"] = status17
        for c in held:
            c.transport.abort()
        await asyncio.sleep(1.0)
        # drop everything: every pipe still offered has to time out (15 s window), so measure that return too
        t0 = time.monotonic()
        fin = await settle(srv, limit_s=40)
        res["offer_window_release_s"] = round(time.monotonic() - t0, 1)
        res["baseline"] = base
        res["final"] = fin
        print("257th offer ok:", over["ok"], "· 17th preauth status:", status17, "· back to zero after", res["offer_window_release_s"], "s ·", row(fin), flush=True)
        out["5_budgets"] = res
    finally:
        srv.stop()


async def m6(out: dict) -> None:
    results = []
    for label, ws_max_size, ws_max_queue, msg in (
        ("defaults · 65,540 B records", None, None, 65540),
        ("defaults · 1 MiB messages", None, None, 1 << 20),
        ("defaults · 16 MiB messages", None, None, (1 << 24) - 1024),
        ("ws_max_size=65,540 · 65,540 B records", 65540, None, 65540),
    ):
        srv = Server(ws_max_size, ws_max_queue)
        try:
            await wait_ready(srv.port)
            await warm(srv)
            base = await snap(srv, "baseline")
            p = await new_pipe(srv)
            a = await open_side(srv, p, "a")  # the host never comes
            payload = os.urandom(msg)
            sent = 0
            closed = None
            t_start = time.monotonic()

            async def push() -> None:
                nonlocal sent, closed
                try:
                    while True:
                        await a.send(payload)
                        sent += msg
                except Exception as e:
                    closed = f"{type(e).__name__}: {str(e)[:90]} · at {round(time.monotonic() - t_start, 1)} s"

            t = asyncio.create_task(push())
            peak = base["rss_mib"]
            samples = []
            sent_by_second: list = []
            for _ in range(6):  # about 6 s: the offer window (15 s) is not over yet — a pipe that ends does so at its first frame
                await asyncio.sleep(1.0)
                r = srv.rss_mib()
                peak = max(peak, r)
                samples.append(r)
                sent_by_second.append(round(sent / (1 << 20), 1))
            t.cancel()
            row6 = {"case": label, "message_bytes": msg, "client_bytes_accepted_by_its_own_send_MiB": round(sent / (1 << 20), 1), "memory_baseline_MiB": base["rss_mib"], "memory_peak_MiB": peak, "memory_delta_MiB": round(peak - base["rss_mib"], 1), "memory_by_second_MiB": samples, "client_sent_by_second_MiB": sent_by_second, "connection_closed_during_push": closed, "server_after": await snap(srv, "after")}
            results.append(row6)
            print(row6, flush=True)
            a.transport.abort()
        finally:
            srv.stop()
    out["6_bytes_before_pairing"] = {"note": "PO 12-07 rule: a client sends nothing before PAIRED. The server reads ONE frame of a connected side before the pair (the table's `early_data` cell): the pipe closes at it and nothing is kept, so the REGISTRY holds one frame; what the transport has already queued by then (up to ws_max_queue messages of up to ws_max_size, server-wide settings) is what a client can still make the process hold for that moment — the open item to bound in the start command before the flag is turned on", "cases": results}


async def run(only: set[str], out_file: str | None) -> None:
    out: dict = {"machine": os.uname().machine + " " + os.uname().sysname, "ncpu": os.cpu_count(), "label": "local · Mac · loopback · no database · no TLS", "python": sys.version.split()[0]}
    import uvicorn
    import websockets

    out["uvicorn"] = uvicorn.__version__
    out["websockets"] = websockets.__version__
    out["start_command"] = "uvicorn app.main:app --host 0.0.0.0 --port 8000 --timeout-graceful-shutdown 5   (backend/Dockerfile as it was when this was measured, every ws setting at uvicorn's default; the ws size limits were set afterwards — see scripts/wp_ws_limits_measure.py. Other start paths without them: docker-compose.yml, the CI E2E job, the retired deploy_realtime_gce.sh)"
    print("start command (container):", out["start_command"], flush=True)
    for key, fn in (("1", m1), ("2", m2), ("3", m3), ("4", m4), ("5", m5), ("6", m6)):
        if key in only:
            print(f"── measurement {key} ──", flush=True)
            await fn(out)
    if out_file:
        Path(out_file).write_text(json.dumps(out, indent=1, ensure_ascii=False))
        print("written", out_file)


def main() -> None:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("serve")
    s.add_argument("--port", type=int, required=True)
    s.add_argument("--ws-max-size", type=int)
    s.add_argument("--ws-max-queue", type=int)
    s.add_argument("--ws-class")
    h = sub.add_parser("hold")
    h.add_argument("--port", type=int, required=True)
    h.add_argument("--pipe", required=True)
    h.add_argument("--cap-a", required=True)
    h.add_argument("--cap-h", required=True)
    r = sub.add_parser("run")
    r.add_argument("--only", default="1,2,3,4,5,6")
    r.add_argument("--out")
    a = ap.parse_args()
    if a.cmd == "serve":
        serve(a.port, a.ws_max_size, a.ws_max_queue, a.ws_class)
    elif a.cmd == "hold":
        hold(a.port, a.pipe, a.cap_a, a.cap_h)
    else:
        import resource

        soft, hard = resource.getrlimit(resource.RLIMIT_NOFILE)
        resource.setrlimit(resource.RLIMIT_NOFILE, (min(hard, 8192) if hard != resource.RLIM_INFINITY else 8192, hard))
        asyncio.run(run(set(a.only.split(",")), a.out))


if __name__ == "__main__":
    main()
