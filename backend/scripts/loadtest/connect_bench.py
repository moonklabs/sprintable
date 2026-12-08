# /// script
# requires-python = ">=3.11"
# dependencies = ["httpx>=0.27"]
# ///
"""What one agent connection costs the server: open N agent streams (GET /api/v2/agent/stream), each read until its first frame, then
closed — at a fixed rate. Run it on an otherwise idle server and read the backend's CPU before and after (--cpu-file: the uvicorn
process's /proc/<pid>/stat, mounted or copied in) to get CPU milliseconds per connect + disconnect.

  python connect_bench.py --creds c.json --base http://backend:8000 --count 300 --rate 10 [--skip 0]
"""
from __future__ import annotations

import argparse
import asyncio
import json
import time

import httpx


async def one(client: httpx.AsyncClient, base: str, key: str, out: list, hold: float) -> None:
    t = time.perf_counter()
    try:
        async with client.stream("GET", f"{base}/api/v2/agent/stream", headers={"Authorization": f"Bearer {key}", "Accept": "text/event-stream"}) as r:
            first = None
            async for line in r.aiter_lines():
                if line.startswith("event:") or line.startswith("data:"):
                    first = (time.perf_counter() - t) * 1000
                    break
            if hold:
                await asyncio.sleep(hold)
            out.append(("ok" if r.status_code == 200 and first is not None else f"http{r.status_code}", first))
    except Exception as e:  # noqa: BLE001
        out.append((type(e).__name__, None))


async def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--creds", required=True)
    p.add_argument("--base", default="http://backend:8000")
    p.add_argument("--count", type=int, default=300)
    p.add_argument("--rate", type=float, default=10.0, help="connects per second")
    p.add_argument("--skip", type=int, default=0, help="start at this agent (use fresh ones for a first-connect run)")
    p.add_argument("--hold", type=float, default=0.0, help="seconds each stream stays open after its first frame")
    a = p.parse_args()
    c = json.load(open(a.creds))
    keys = [ag["api_key"] for g in c["groups"] for ag in g["agents"]][a.skip:a.skip + a.count]
    out: list = []
    t0 = time.perf_counter()
    async with httpx.AsyncClient(timeout=httpx.Timeout(60, read=60), limits=httpx.Limits(max_connections=None, max_keepalive_connections=0)) as client:
        tasks = []
        for i, k in enumerate(keys):
            await asyncio.sleep(max(0.0, t0 + i / a.rate - time.perf_counter()))
            tasks.append(asyncio.create_task(one(client, a.base, k, out, a.hold)))
        await asyncio.gather(*tasks)
    firsts = sorted(f for s, f in out if f is not None)
    status: dict = {}
    for s, _ in out:
        status[s] = status.get(s, 0) + 1
    q = lambda f: round(firsts[min(len(firsts) - 1, int(f * len(firsts)))], 1) if firsts else None  # noqa: E731
    print(json.dumps({"count": len(keys), "rate": a.rate, "wall_s": round(time.perf_counter() - t0, 1), "status": status,
                      "first_frame_ms": {"p50": q(0.5), "p95": q(0.95), "max": firsts[-1] if firsts else None}}))


if __name__ == "__main__":
    asyncio.run(main())
