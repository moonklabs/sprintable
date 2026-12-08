"""[SID:5153 · before the flag is turned on · item 2] WebSocket SIZE limits of the one server process — measured on a real uvicorn, never guessed.

    python scripts/wp_ws_limits_measure.py run [--only M1,M2,M3a,M3b,M3c,M3d,M3e,M4] [--out FILE.json]

The server's start command is ONE line (backend/Dockerfile:68) and its WebSocket settings (`--ws-max-size` · `--ws-max-queue` ·
`--ws-per-message-deflate`) are the SAME for every WebSocket route of the process: the chat hub (`/ws/chat/{agent_id}`, app/routers/ws_chat.py) and the
work-space pipe (`/wp/v1/pipe/{id}`, app/routers/wp_pipe.py). So a value that is right for one has to be right for the other; this script measures both
on the same candidates.

What runs here: a separate server process (`serve`) with the REAL pipe route + registry (the device-token lookup is a stub: no database) and, for the
chat side, a STAND-IN route whose receive is the same call as the real hub's (`websocket.receive_text()`, ws_chat.py:423) — the chat hub itself needs a
database. Everything is on loopback on one Mac: no TLS, no front door (Caddy), no real network. Memory is macOS `footprint` of the server process.

  M1  the biggest line the chat socket gets: the content cap (128 KiB) × how a client writes the line (JS `JSON.stringify` keeps Hangul · emoji as they are;
      Python `json.dumps` escapes them: 2× for Hangul, 3× for emoji)
  M2  the biggest message the pipe gets: from the wire table (one outer record) and the registry's own limit
  M3a memory of an idle socket: 256 chat sockets · 128 paired pipes (256 sockets), compression on / off
  M3b one connection that sends frames of its maximum size at a pipe that has no partner yet: the most the process holds, per candidate (size, queue)
  M3c the chat side on the same candidates: round-trip time of small lines, a burst of 50 in order, the biggest lines (accepted or closed)
  M3e the ceiling: 16 attackers of one address at once, same measurement
  M3d what compression saves on text-like data (repo files as a proxy — NOT real chat) · on a pipe record (random bytes) · what it costs in time
  M4  a frame over the limit closes ONLY its own connection (pipe and chat); the others keep flowing; memory comes back
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import socket
import subprocess
import sys
import time
import uuid
import zlib
from pathlib import Path

HERE = Path(__file__).resolve().parent
BACKEND = HERE.parent
sys.path.insert(0, str(HERE))
from fastapi import WebSocket, WebSocketDisconnect  # noqa: E402  module level: `from __future__ import annotations` makes FastAPI look the annotation up in the module's globals
import wp_pipe_measure as base  # noqa: E402  http · wait_ready · warm · new_pipe · open_side · open_pair · Server.rss_mib

MiB = 1 << 20
KiB = 1 << 10
DEFAULT_MAX_SIZE = 16 * MiB  # uvicorn's own default (--ws-max-size)
CONFIG: dict = {}


# ───────────────────────────── the server process ─────────────────────────────
def serve(port: int, ws_max_size: int | None, ws_max_queue: int | None, deflate: bool) -> None:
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
    regmod.reset_registry_for_tests(regmod.PipeRegistry(quotas=regmod.NO_SLOT_QUOTAS))  # the measurements open the whole budget for one owner on purpose  # the one replaced piece of the pipe route: no database
    app = FastAPI()
    app.include_router(route.router)

    @app.post("/_m/offer")
    async def offer(org: str = "org1", a: str = "devA", h: str = "devH"):  # measurement-only; the product has no such route
        caps = {"a": os.urandom(32), "h": os.urandom(32)}
        try:
            pid = regmod.registry().offer(org_id=org, member_id="member1", principals={"a": ("phone", a), "h": ("computer", h)}, cap_hashes={r: hashlib.sha256(c).digest() for r, c in caps.items()})
        except Exception as e:  # PipeLimit
            return {"ok": False, "why": type(e).__name__}
        return {"ok": True, "pipe": pid.hex(), "cap_a": caps["a"].hex(), "cap_h": caps["h"].hex()}

    @app.get("/_m/stat")
    async def stat():
        reg = regmod.registry()
        return {"pid": os.getpid(), "fds": len(os.listdir("/dev/fd")), "loop_tasks": len(asyncio.all_tasks()), "uvicorn_config": CONFIG,
                **reg.snapshot(), "closed": dict(reg.closed_words), "refused": dict(reg.refused)}

    @app.websocket("/ws/chat-standin")
    async def chat_standin(ws: WebSocket) -> None:  # the receive is the real hub's call (ws_chat.py:423); the answer is the byte length it got
        await ws.accept()
        try:
            while True:
                raw = await ws.receive_text()
                await ws.send_text(str(len(raw.encode())))
        except WebSocketDisconnect:
            return

    kw: dict = {"ws_per_message_deflate": deflate}
    if ws_max_size is not None:
        kw["ws_max_size"] = ws_max_size
    if ws_max_queue is not None:
        kw["ws_max_queue"] = ws_max_queue
    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning", lifespan="off", timeout_graceful_shutdown=5, **kw)
    config.load()
    CONFIG.update({"ws": config.ws, "ws_impl": config.ws_protocol_class.__module__, "ws_max_size": config.ws_max_size, "ws_max_queue": config.ws_max_queue,
                   "ws_per_message_deflate": config.ws_per_message_deflate, "ws_ping_interval": config.ws_ping_interval, "ws_ping_timeout": config.ws_ping_timeout})
    uvicorn.Server(config).run()


class Srv(base.Server):
    def __init__(self, ws_max_size: int | None = None, ws_max_queue: int | None = None, deflate: bool = True) -> None:
        s = socket.socket()
        s.bind(("127.0.0.1", 0))
        self.port = s.getsockname()[1]
        s.close()
        cmd = [sys.executable, str(Path(__file__).resolve()), "serve", "--port", str(self.port), "--deflate", "1" if deflate else "0"]
        if ws_max_size is not None:
            cmd += ["--ws-max-size", str(ws_max_size)]
        if ws_max_queue is not None:
            cmd += ["--ws-max-queue", str(ws_max_queue)]
        self.proc = subprocess.Popen(cmd, cwd=str(BACKEND), env={**os.environ, "PYTHONPATH": str(BACKEND)}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


async def chat_connect(srv: Srv):
    import websockets

    return await websockets.connect(f"ws://127.0.0.1:{srv.port}/ws/chat-standin", max_size=None, ping_interval=None)


def close_info(e: BaseException) -> str:
    r = getattr(e, "rcvd", None)
    if r is not None:
        return f"{r.code} {r.reason}".strip()
    return f"{getattr(e, 'code', None)} {getattr(e, 'reason', '')}".strip()


def pct(xs: list, p: float) -> float:
    xs = sorted(xs)
    return round(xs[min(len(xs) - 1, int(p * len(xs)))], 2)


def show(row: dict) -> dict:
    print(row, flush=True)
    return row


# ───────────────────────────── M1 · M2 (no server needed) ─────────────────────────────
def m1(out: dict) -> None:
    sys.path.insert(0, str(BACKEND))
    try:
        from app.models.conversation import MESSAGE_CONTENT_MAX_BYTES as cap
        src = "app/models/conversation.py MESSAGE_CONTENT_MAX_BYTES"
    except Exception as e:  # the model import needs the app's settings; the constant is written there as 128 * 1024
        cap, src = 128 * 1024, f"128 * 1024 (the model import failed here: {type(e).__name__})"
    conv = str(uuid.uuid4())
    rows = []
    for name, ch in (("ASCII (1 B/char)", "a"), ("Hangul (3 B/char)", "가"), ("emoji (4 B/char)", "😀")):
        content = ch * (cap // len(ch.encode()))
        for who, ea, sep in (("JS JSON.stringify (apps/web channel page)", False, (",", ":")), ("Python json.dumps default", True, None)):
            kwargs = {"ensure_ascii": ea}
            if sep:
                kwargs["separators"] = sep
            for shape, obj in (("{content}", {"content": content}), ("{content, conversation_id}", {"content": content, "conversation_id": conv})):
                line = json.dumps(obj, **kwargs)
                rows.append(show({"content": name, "client": who, "shape": shape, "content_bytes": len(content.encode()), "line_bytes": len(line.encode()),
                                  "line_KiB": round(len(line.encode()) / KiB, 1), "x_cap": round(len(line.encode()) / cap, 2)}))
    out["M1_chat_biggest_line"] = {"content_cap_bytes": cap, "source": src, "rows": rows,
        "note": "the cap is on the message CONTENT at write time (the API answers 422 message_too_long); the socket line itself has no length check. Worst line = the largest line_bytes above."}


def m2(out: dict) -> None:
    sys.path.insert(0, str(BACKEND))
    from app.services import wp_pipe_registry as regmod

    wire = None
    for cand in (Path.home() / "sprintable-lanes/qasim/5153/contracts/wp-wire-table.json", BACKEND.parent / "contracts/wp-wire-table.json"):
        if cand.exists():
            wire = (cand, json.loads(cand.read_text())["record"])
            break
    row = {"registry_MAX_MESSAGE": regmod.MAX_MESSAGE}
    if wire:
        rec = wire[1]
        biggest = max(rec["paddingBuckets"])
        row.update({"wire_table": str(wire[0]), "largest_padding_bucket": biggest, "tag_bytes": rec["tagBytes"], "outer_length_bytes": rec["outerLengthBytes"],
                    "one_outer_record_bytes": rec["outerLengthBytes"] + biggest + rec["tagBytes"], "frameMax_in_table": rec["frameMax"]})
        row["registry_limit_equals_one_outer_record"] = row["one_outer_record_bytes"] == regmod.MAX_MESSAGE
    out["M2_pipe_biggest_message"] = show(row)


# ───────────────────────────── M3a · idle memory per socket ─────────────────────────────
async def m3a(out: dict) -> None:
    rows = []
    for kind in ("chat", "pipe"):
        for deflate in (True, False):
            srv = Srv(None, None, deflate)
            conns: list = []
            try:
                await base.wait_ready(srv.port)
                await base.warm(srv)
                b = srv.rss_mib()
                if kind == "chat":
                    for _ in range(256):
                        c = await chat_connect(srv)
                        await c.send(json.dumps({"content": "x" * 1500}))
                        await c.recv()
                        conns.append(c)
                else:
                    for _ in range(128):
                        _, a, h = await base.open_pair(srv)
                        conns += [a, h]
                await asyncio.sleep(1.0)
                after = srv.rss_mib()
                rows.append(show({"route": kind, "per_message_deflate": deflate, "sockets": len(conns), "memory_before_MiB": b, "memory_after_MiB": after,
                                  "delta_MiB": round(after - b, 1), "KiB_per_socket": round((after - b) * KiB / len(conns), 1)}))
            finally:
                for c in conns:
                    try:
                        c.transport.abort()
                    except Exception:
                        pass
                srv.stop()
    out["M3a_idle_memory"] = {"rows": rows, "note": "chat sockets each sent and got back one 1.5 KB line (so a compression context, if any, exists); pipe sockets are idle after the pair"}


# ───────────────────────────── M3b · the most one connection makes the process hold before a pair ─────────────────────────────
CANDIDATES = [  # one factor at a time around the proposed 512 KiB · plus the current defaults
    ("current defaults", None, None, True),
    ("size 1 MiB · queue 32", 1 * MiB, None, True),
    ("size 512 KiB · queue 32", 512 * KiB, None, True),
    ("size 256 KiB · queue 32", 256 * KiB, None, True),
    ("size 512 KiB · queue 8", 512 * KiB, 8, True),
    ("size 512 KiB · queue 4", 512 * KiB, 4, True),
    ("size 512 KiB · queue 2", 512 * KiB, 2, True),
    ("size 512 KiB · queue 32 · deflate off", 512 * KiB, None, False),
]


async def m3b(out: dict) -> None:
    rows = []
    for label, size, queue, deflate in CANDIDATES:
        srv = Srv(size, queue, deflate)
        try:
            await base.wait_ready(srv.port)
            await base.warm(srv)
            cfg = (await base.http(srv.port, "GET", "/_m/stat"))["uvicorn_config"]
            b = srv.rss_mib()
            p = await base.new_pipe(srv)
            # the host never comes; the capability is sent, then only frames. The attacker's client does NOT compress (compression=None: it does not
            # offer deflate) — it would otherwise spend its own seconds compressing random bytes and send little; a real attacker would not.
            import websockets

            a = await websockets.connect(f"ws://127.0.0.1:{srv.port}/wp/v1/pipe/{p['pipe']}", additional_headers={"Authorization": "Bearer org1:devA"},
                                         max_size=None, ping_interval=None, compression=None)
            await a.send(bytes.fromhex(p["cap_a"]))
            eff = (size or DEFAULT_MAX_SIZE) - 64  # the biggest frame the transport lets through
            payload = os.urandom(eff)
            sent = 0
            closed = None
            t0 = time.monotonic()

            async def push() -> None:
                nonlocal sent, closed
                try:
                    while True:
                        await a.send(payload)
                        sent += eff
                except Exception as e:
                    closed = f"{type(e).__name__}: {close_info(e) if hasattr(e, 'rcvd') else str(e)[:60]} · at {round(time.monotonic() - t0, 1)} s"

            t = asyncio.create_task(push())
            peak = b
            for _ in range(16):
                await asyncio.sleep(0.25)
                peak = max(peak, srv.rss_mib())
            t.cancel()
            try:
                a.transport.abort()
            except Exception:
                pass
            await asyncio.sleep(1.5)
            after = srv.rss_mib()
            bound =((cfg["ws_max_queue"] or 0) + 1) * (cfg["ws_max_size"] or 0) / MiB
            rows.append(show({"candidate": label, "ws_impl": cfg.get("ws_impl"), "ws_max_size": cfg["ws_max_size"], "ws_max_queue": cfg["ws_max_queue"],
                              "deflate": cfg["ws_per_message_deflate"], "frame_B": eff, "client_sent_MiB": round(sent / MiB, 1), "memory_baseline_MiB": b,
                              "memory_peak_MiB": peak, "peak_delta_MiB": round(peak - b, 1), "after_close_MiB": after, "after_close_delta_MiB": round(after - b, 1),
                              "(queue+1) x size_MiB": round(bound, 1), "client_saw": closed}))
        finally:
            srv.stop()
    out["M3b_one_connection_before_pair"] = {"rows": rows, "per_address": "up to 16 unauthenticated sockets of one address (table limits.preauthPerIp) and 64 half-open pipes can each do this at once: multiply the per-connection peak by them for a ceiling",
        "note": "one attacker connection, random bytes (not compressible), frames of (ws_max_size − 64) B; 4 s of sampling every 0.25 s"}



async def m3e(out: dict) -> None:
    """the ceiling: the 16 unauthenticated sockets one address may hold (table limits.preauthPerIp), every one sending a biggest frame at the same time."""
    import websockets

    rows = []
    for label, size, queue in (("current defaults", None, None), ("size 512 KiB · queue 8", 512 * KiB, 8)):
        srv = Srv(size, queue, True)
        conns: list = []
        try:
            await base.wait_ready(srv.port)
            await base.warm(srv)
            b = srv.rss_mib()
            eff = (size or DEFAULT_MAX_SIZE) - 64
            payload = os.urandom(eff)
            pipes = [await base.new_pipe(srv) for _ in range(16)]
            for p in pipes:
                c = await websockets.connect(f"ws://127.0.0.1:{srv.port}/wp/v1/pipe/{p['pipe']}", additional_headers={"Authorization": "Bearer org1:devA"},
                                             max_size=None, ping_interval=None, compression=None)
                await c.send(bytes.fromhex(p["cap_a"]))
                conns.append(c)

            async def go(c) -> None:
                try:
                    for _ in range(3):
                        await c.send(payload)
                except Exception:
                    pass

            tasks = [asyncio.create_task(go(c)) for c in conns]
            peak = b
            for _ in range(16):
                await asyncio.sleep(0.25)
                peak = max(peak, srv.rss_mib())
            for t in tasks:
                t.cancel()
            await asyncio.sleep(1.5)
            after = srv.rss_mib()
            rows.append(show({"candidate": label, "attackers": 16, "frame_B": eff, "memory_baseline_MiB": b, "memory_peak_MiB": peak, "peak_delta_MiB": round(peak - b, 1),
                              "after_close_delta_MiB": round(after - b, 1), "container_limit_MiB (deploy/vm/compose.yml backend mem_limit)": 800}))
        finally:
            for c in conns:
                try:
                    c.transport.abort()
                except Exception:
                    pass
            srv.stop()
    out["M3e_sixteen_attackers_one_address"] = {"rows": rows, "note": "each attacker: capability, then up to 3 frames of (ws_max_size − 64) B uncompressed; the pipe closes at the first frame"}


# ───────────────────────────── M3c · the chat side on the same candidates ─────────────────────────────
async def m3c(out: dict) -> None:
    import websockets

    rows = []
    small = json.dumps({"content": "가" * 300}, ensure_ascii=False)  # ~1 KB
    four_k = json.dumps({"content": "a" * 4000})
    js_max = json.dumps({"content": "a" * (128 * KiB)}, separators=(",", ":"))  # the content cap, as a JS client writes it (ASCII)
    py_worst = json.dumps({"content": "😀" * (128 * KiB // 4)})  # the content cap as 4-byte emoji, written by Python json.dumps (3× the bytes)
    for label, size, queue, deflate in CANDIDATES:
        srv = Srv(size, queue, deflate)
        try:
            await base.wait_ready(srv.port)
            await base.warm(srv)
            c = await chat_connect(srv)
            rtt = []
            for _ in range(200):
                t0 = time.perf_counter()
                await c.send(small)
                await c.recv()
                rtt.append((time.perf_counter() - t0) * 1000)
            expect = str(len(four_k.encode()))
            t0 = time.perf_counter()
            for _ in range(50):
                await c.send(four_k)
            got = [await asyncio.wait_for(c.recv(), 10) for _ in range(50)]
            burst_ms = round((time.perf_counter() - t0) * 1000, 1)
            ordered_ok = all(g == expect for g in got)
            await c.close()
            res = {}
            for name, line in (("JS-written content cap (ASCII)", js_max), ("Python-written 4-byte-char content cap", py_worst)):
                cc = await chat_connect(srv)
                try:
                    await cc.send(line)
                    ans = await asyncio.wait_for(cc.recv(), 10)
                    res[name] = {"line_bytes": len(line.encode()), "result": "accepted" if ans == str(len(line.encode())) else f"odd answer {ans}"}
                except websockets.ConnectionClosed as e:
                    res[name] = {"line_bytes": len(line.encode()), "result": f"closed {close_info(e)}"}
                finally:
                    cc.transport.abort()
            rows.append(show({"candidate": label, "rtt_ms_p50_1KB_line": pct(rtt, 0.5), "rtt_ms_p99": pct(rtt, 0.99), "burst_50x4KB_ms": burst_ms, "burst_all_answered_in_order": ordered_ok,
                              "biggest_lines": res}))
        finally:
            srv.stop()
    out["M3c_chat_on_the_candidates"] = {"rows": rows, "note": "stand-in route (same receive call as the hub, no database); loopback, so latency shows only the transport + compression cost"}


# ───────────────────────────── M3d · what compression buys ─────────────────────────────
def m3d(out: dict) -> None:
    def deflate(b: bytes) -> tuple[int, float]:
        t0 = time.perf_counter()
        c = zlib.compressobj(6, zlib.DEFLATED, -15)  # what a per-message-deflate frame does (raw deflate, 32 KiB window, default level)
        n = len(c.compress(b) + c.flush(zlib.Z_SYNC_FLUSH))
        return n, (time.perf_counter() - t0) * 1000

    samples = {}
    for name, path in (("Korean prose (design doc)", Path.home() / ".sprintable-shared/qasim/5153/server-line-1-design-v1.md"),
                       ("English prose (repo README)", BACKEND.parent / "README.md"),
                       ("JSON (contract table)", BACKEND / "app/services/wp-pipe-state-table.json")):
        if path.exists():
            samples[name] = path.read_bytes()
    samples["random bytes (a sealed pipe record)"] = os.urandom(65540)
    rows = []
    for name, data in samples.items():
        for want in (4 * KiB, 64 * KiB):
            is_random = name.startswith("random")
            d = os.urandom(want) if is_random else (data[:want] if len(data) >= want else (data * (want // len(data) + 1))[:want])
            n, ms = deflate(d)
            rows.append(show({"data": name, "input_B": len(d), "compressed_B": n, "ratio": round(n / len(d), 3), "ms": round(ms, 2),
                              "repeated_to_fit": (not is_random) and len(data) < want}))
    big = os.urandom(128 * KiB)
    n, ms = deflate(big)
    rows.append(show({"data": "random bytes 128 KiB", "input_B": len(big), "compressed_B": n, "ratio": round(n / len(big), 3), "ms": round(ms, 2)}))
    out["M3d_compression"] = {"rows": rows, "note": "repo files are a PROXY for chat text — the ratio of real chat is not measured here; `repeated_to_fit` true means the file is shorter than the sample and was repeated (ratio then too good)"}


# ───────────────────────────── M4 · a frame over the limit closes only its own connection ─────────────────────────────
async def m4(out: dict) -> None:
    import websockets

    size, queue = 512 * KiB, 8
    srv = Srv(size, queue, True)
    res: dict = {"setting": f"ws_max_size={size} ws_max_queue={queue} deflate on"}
    try:
        await base.wait_ready(srv.port)
        await base.warm(srv)
        healthy = [await base.open_pair(srv) for _ in range(2)]
        chat_ok = await chat_connect(srv)
        b = srv.rss_mib()

        async def flows() -> dict:
            r = {}
            for i, (_, a, h) in enumerate(healthy):
                await a.send(b"x" * 100)
                r[f"pipe{i}"] = len(await asyncio.wait_for(h.recv(), 5)) == 100
            await chat_ok.send("hi")
            r["chat"] = await asyncio.wait_for(chat_ok.recv(), 5) == "2"
            return r

        res["flows_before"] = await flows()
        stat0 = await base.http(srv.port, "GET", "/_m/stat")

        async def closes(conn, limit: float = 20.0) -> str:
            t0 = time.monotonic()
            try:
                await asyncio.wait_for(conn.recv(), limit)
                return "still open (got a message)"
            except websockets.ConnectionClosed as e:
                return f"closed {close_info(e)} after {round(time.monotonic() - t0, 1)} s"
            except asyncio.TimeoutError:
                return f"still open (no close in {limit} s)"

        cases = {}
        for name, n in (("pipe frame = ws_max_size + 1", size + 1), ("pipe frame 65,541 B (over the registry's limit, under ws_max_size)", 65541), ("pipe frame 65,540 B (the normal maximum)", 65540)):
            _, a, h = await base.open_pair(srv)
            try:
                await a.send(os.urandom(n))
            except websockets.ConnectionClosed:
                pass
            if n == 65540:
                got = await asyncio.wait_for(h.recv(), 5)
                cases[name] = {"peer_received_bytes": len(got), "sender": "still open" if a.close_code is None else f"closed {a.close_code}"}
            else:
                cases[name] = {"sender": await closes(a), "peer": await closes(h)}
            a.transport.abort()
            h.transport.abort()
            cases[name]["flows_after"] = await flows()
        cc = await chat_connect(srv)
        try:
            await cc.send("y" * (size + 1))
        except websockets.ConnectionClosed:
            pass
        cases["chat line = ws_max_size + 1"] = {"sender": await closes(cc), "flows_after": await flows()}
        cc.transport.abort()
        await asyncio.sleep(2.0)
        stat1 = await base.http(srv.port, "GET", "/_m/stat")
        res["cases"] = cases
        res["pipes_before_after"] = [stat0["pipes"], stat1["pipes"]]
        res["pipe_close_words"] = stat1.get("closed")
        res["memory_baseline_MiB"] = b
        res["memory_after_MiB"] = srv.rss_mib()
        for _, a, h in healthy:
            a.transport.abort()
            h.transport.abort()
        chat_ok.transport.abort()
    finally:
        srv.stop()
    out["M4_over_limit_closes_only_its_own"] = show(res)


# ───────────────────────────── the driver ─────────────────────────────
async def run(only: set[str], out_file: str | None) -> None:
    import uvicorn
    import websockets

    out: dict = {"machine": os.uname().machine + " " + os.uname().sysname, "ncpu": os.cpu_count(), "label": "local · Mac · loopback · no database · no TLS · stand-in chat route",
                 "python": sys.version.split()[0], "uvicorn": uvicorn.__version__, "websockets": websockets.__version__,
                 "start_command_when_measured": "uvicorn app.main:app --host 0.0.0.0 --port 8000 --timeout-graceful-shutdown 5   (backend/Dockerfile, before this change: every ws setting at uvicorn's default)"}
    for key, fn in (("M1", m1), ("M2", m2), ("M3a", m3a), ("M3b", m3b), ("M3c", m3c), ("M3d", m3d), ("M3e", m3e), ("M4", m4)):
        if key in only:
            print(f"── {key} ──", flush=True)
            r = fn(out)
            if asyncio.iscoroutine(r):
                await r
            if out_file:  # written after each part: a part that fails does not lose the ones before
                Path(out_file).write_text(json.dumps(out, indent=1, ensure_ascii=False))
    print("done", flush=True)


def main() -> None:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("serve")
    s.add_argument("--port", type=int, required=True)
    s.add_argument("--ws-max-size", type=int)
    s.add_argument("--ws-max-queue", type=int)
    s.add_argument("--deflate", default="1")
    r = sub.add_parser("run")
    r.add_argument("--only", default="M1,M2,M3a,M3b,M3c,M3d,M3e,M4")
    r.add_argument("--out")
    a = ap.parse_args()
    if a.cmd == "serve":
        serve(a.port, a.ws_max_size, a.ws_max_queue, a.deflate == "1")
    else:
        import resource

        soft, hard = resource.getrlimit(resource.RLIMIT_NOFILE)
        resource.setrlimit(resource.RLIMIT_NOFILE, (min(hard, 8192) if hard != resource.RLIM_INFINITY else 8192, hard))
        asyncio.run(run(set(a.only.split(",")), a.out))


if __name__ == "__main__":
    main()
