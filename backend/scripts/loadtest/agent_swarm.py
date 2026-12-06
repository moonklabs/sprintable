# /// script
# requires-python = ">=3.11"
# dependencies = ["httpx>=0.27"]
# ///
"""Agent swarm load test: N agents of one org, each the way a connected agent behaves.

Each simulated agent:
- holds `GET /api/v2/agent/stream` (SSE) and reconnects when the server ends it (the 300 s lifespan);
- every --rest-interval seconds (±50% jitter) makes one REST call on a NEW connection, as the MCP client does
  (sprintable_mcp/api_client.py opens a fresh httpx.AsyncClient per request): heartbeat PATCH or a read;
- with --msg-rate, agents of one shared room (which can include a human, --human-member-id) post chat messages,
  so every message fans out to every participant's stream: the "agents are active" load.

Two probes, separate from the swarm, measure what a user waits on:
- `GET /api/v2/ping` (no auth, no DB): event-loop lag of the single uvicorn process;
- an authenticated read with a dedicated probe agent key: auth + pool + handler.

Agents connect over --ramp seconds (0 = all at once, a reconnect herd). Prints one JSON summary on stdout.

    uv run backend/scripts/loadtest/agent_swarm.py --creds creds.json --agents 50 --duration 60
"""
from __future__ import annotations

import argparse
import asyncio
import json
import random
import statistics
import time
from collections import Counter, defaultdict

import httpx

REST_MIX = [
    ("heartbeat", "PATCH", lambda c, a: f"/api/v2/team-members/{a['agent_id']}/heartbeat"),
    ("stories_list", "GET", lambda c, a: f"/api/v2/stories?project_id={c['project_id']}"),
    ("tasks_list", "GET", lambda c, a: "/api/v2/tasks"),
    ("conv_unread", "GET", lambda c, a: "/api/v2/conversations/unread-count"),
    ("notif_count", "GET", lambda c, a: "/api/v2/notifications/count"),
]


class Stats:
    def __init__(self) -> None:
        self.lat: dict[str, list[float]] = defaultdict(list)
        self.status: dict[str, Counter] = defaultdict(Counter)
        self.sse_open = 0
        self.sse_open_peak = 0
        self.sse_events = 0
        self.sse_ends: Counter = Counter()
        self.msg_inflight_peak = 0
        self.msg_unfinished = 0

    def rec(self, name: str, ms: float, status: int | str) -> None:
        self.lat[name].append(ms)
        self.status[name][str(status)] += 1


def pct(xs: list[float], p: float) -> float | None:
    if not xs:
        return None
    s = sorted(xs)
    return round(s[min(len(s) - 1, int(p / 100 * len(s)))], 1)


async def sse_loop(base: str, agent: dict, st: Stats, stop: asyncio.Event, timeout: float) -> None:
    headers = {"x-agent-api-key": agent["api_key"], "accept": "text/event-stream"}
    async with httpx.AsyncClient(base_url=base, timeout=httpx.Timeout(timeout, read=None)) as client:
        while not stop.is_set():
            t0 = time.perf_counter()
            try:
                async with client.stream("GET", "/api/v2/agent/stream", headers=headers) as r:
                    st.rec("sse_connect", (time.perf_counter() - t0) * 1000, r.status_code)
                    if r.status_code != 200:
                        await r.aread()
                        await asyncio.sleep(2 + random.random() * 3)
                        continue
                    st.sse_open += 1
                    st.sse_open_peak = max(st.sse_open_peak, st.sse_open)
                    try:
                        async for line in r.aiter_lines():
                            if stop.is_set():
                                break
                            if line.startswith("data:"):
                                st.sse_events += 1
                    finally:
                        st.sse_open -= 1
                    st.sse_ends["server_closed" if not stop.is_set() else "stopped"] += 1
            except (httpx.HTTPError, OSError) as e:
                st.rec("sse_connect", (time.perf_counter() - t0) * 1000, type(e).__name__)
                await asyncio.sleep(1 + random.random() * 2)


async def rest_loop(base: str, creds: dict, agent: dict, st: Stats, stop: asyncio.Event, interval: float, timeout: float) -> None:
    headers = {"x-agent-api-key": agent["api_key"]}
    await asyncio.sleep(random.random() * interval)
    while not stop.is_set():
        name, method, path = random.choice(REST_MIX)
        t0 = time.perf_counter()
        try:
            async with httpx.AsyncClient(base_url=base, timeout=timeout) as client:  # fresh connection, as the MCP client
                r = await client.request(method, path(creds, agent), headers=headers, json={} if method == "PATCH" else None)
            st.rec(name, (time.perf_counter() - t0) * 1000, r.status_code)
        except (httpx.HTTPError, OSError) as e:
            st.rec(name, (time.perf_counter() - t0) * 1000, type(e).__name__)
        await asyncio.sleep(interval * (0.5 + random.random()))


async def chat_loop(base: str, conv_id: str, agent: dict, st: Stats, stop: asyncio.Event, mean_gap: float, timeout: float, closed_loop: bool = False) -> None:
    """Posts messages into the shared room: each message wakes every participant's stream (agents and the human's web tab).

    Open loop (default): sends are due at a Poisson schedule fixed in advance, whatever the server does — a slow answer does not delay
    the next send (no coordinated omission: a closed loop sends less exactly when the server is slow, and its p95 looks better than the
    truth). `msg_post` is timed from when the send was DUE, so time spent queued behind a slow server counts; `msg_post_service` is the
    request alone. Each message carries `t=<epoch ms when due>` so a browser in the room can time due → painted.
    --closed-loop: the old behaviour (the next send waits for the previous answer), for comparison with earlier runs."""
    headers = {"x-agent-api-key": agent["api_key"]}
    seq = 0
    inflight: set[asyncio.Task] = set()

    async def post(n: int, due_wall: float, due: float) -> None:
        t0 = time.perf_counter()
        try:
            async with httpx.AsyncClient(base_url=base, timeout=timeout) as client:
                r = await client.post(f"/api/v2/conversations/{conv_id}/messages", headers=headers,
                                      json={"content": f"swarm {agent['agent_id'][:8]} #{n} t={int(due_wall * 1000)}: progress update, step {n} done."})
            status: int | str = r.status_code
        except (httpx.HTTPError, OSError) as e:
            status = type(e).__name__
        end = time.perf_counter()
        st.rec("msg_post", (end - due) * 1000, status)
        st.rec("msg_post_service", (end - t0) * 1000, status)

    due = time.perf_counter() + random.random() * mean_gap
    try:
        while not stop.is_set():
            await asyncio.sleep(max(0.0, due - time.perf_counter()))
            if stop.is_set():
                break
            seq += 1
            due_wall = time.time() - (time.perf_counter() - due)
            if closed_loop:
                await post(seq, due_wall, due)
                due = time.perf_counter() + random.expovariate(1 / mean_gap)
            else:
                t = asyncio.create_task(post(seq, due_wall, due))
                inflight.add(t)
                t.add_done_callback(inflight.discard)
                st.msg_inflight_peak = max(st.msg_inflight_peak, len(inflight))
                due += random.expovariate(1 / mean_gap)
    finally:
        st.msg_unfinished += len(inflight)   # still out when the run ended: counted, not silently dropped
        for t in inflight:
            t.cancel()


async def ensure_room(base: str, creds: dict, creator: dict, members: list[dict], human_id: str | None, conv_id: str | None) -> str:
    if conv_id:
        return conv_id
    ids = [m["agent_id"] for m in members] + ([h for h in human_id.split(",") if h] if human_id else [])
    async with httpx.AsyncClient(base_url=base, timeout=30) as client:
        r = await client.post("/api/v2/conversations", headers={"x-agent-api-key": creator["api_key"]},
                              json={"type": "group", "title": f"swarm room {len(members)}", "participant_ids": ids, "project_id": creds["project_id"]})
        r.raise_for_status()
        return r.json()["id"]


async def probe_loop(base: str, creds: dict, probe_key: str, st: Stats, stop: asyncio.Event, timeout: float) -> None:
    async with httpx.AsyncClient(base_url=base, timeout=timeout) as client:
        while not stop.is_set():
            for name, path, hdr in (
                ("probe_ping", "/api/v2/ping", {}),
                ("probe_auth_read", f"/api/v2/stories?project_id={creds['project_id']}", {"x-agent-api-key": probe_key}),
            ):
                t0 = time.perf_counter()
                try:
                    r = await client.get(path, headers=hdr)
                    st.rec(name, (time.perf_counter() - t0) * 1000, r.status_code)
                except (httpx.HTTPError, OSError) as e:
                    st.rec(name, (time.perf_counter() - t0) * 1000, type(e).__name__)
            await asyncio.sleep(0.5)


async def run(a: argparse.Namespace) -> dict:
    creds = json.load(open(a.creds))
    pool = creds["agents"]
    probe_agent, swarm = pool[0], pool[1 : 1 + a.agents]
    if len(swarm) < a.agents:
        raise SystemExit(f"need {a.agents + 1} agents in creds, have {len(pool)}")
    st, stop = Stats(), asyncio.Event()
    tasks = [asyncio.create_task(probe_loop(a.base, creds, probe_agent["api_key"], st, stop, a.timeout))]
    conv_id = None
    room = swarm[: a.room_size] if a.room_size else swarm
    if a.msg_rate > 0:
        conv_id = await ensure_room(a.base, creds, probe_agent, room, a.human_member_id, a.conv_id)
        if a.room_file:  # for a runner that opens a browser in the room while the swarm runs
            with open(a.room_file, "w") as f:
                f.write(conv_id)
        for agent in room:
            tasks.append(asyncio.create_task(chat_loop(a.base, conv_id, agent, st, stop, len(room) / a.msg_rate, a.timeout, a.closed_loop)))
    t_start = time.perf_counter()
    for i, agent in enumerate(swarm):
        if a.ramp > 0:
            await asyncio.sleep(a.ramp / len(swarm))
        if not a.no_sse:
            tasks.append(asyncio.create_task(sse_loop(a.base, agent, st, stop, a.timeout)))
        if a.rest_interval > 0:
            tasks.append(asyncio.create_task(rest_loop(a.base, creds, agent, st, stop, a.rest_interval, a.timeout)))
    await asyncio.sleep(max(0.0, a.duration - (time.perf_counter() - t_start)))
    sse_open_at_end = st.sse_open
    stop.set()
    for t in tasks:
        t.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
    elapsed = time.perf_counter() - t_start

    out: dict = {
        "agents": a.agents, "msg_rate": a.msg_rate, "room_size": len(room) if a.msg_rate > 0 else 0, "conv_id": conv_id, "duration_s": round(elapsed, 1), "ramp_s": a.ramp, "rest_interval_s": a.rest_interval,
        "sse": {"open_at_end": sse_open_at_end, "open_peak": st.sse_open_peak, "events": st.sse_events, "ends": dict(st.sse_ends)},
        "chat": {"loop": "closed" if a.closed_loop else "open", "inflight_peak": st.msg_inflight_peak, "unfinished_at_end": st.msg_unfinished},
        "endpoints": {},
    }
    for name in sorted(st.lat):
        xs = st.lat[name]
        ok = sum(v for k, v in st.status[name].items() if k.startswith("2"))
        out["endpoints"][name] = {
            "n": len(xs), "ok": ok, "status": dict(st.status[name]),
            "p50": pct(xs, 50), "p95": pct(xs, 95), "p99": pct(xs, 99), "max": round(max(xs), 1),
            "mean": round(statistics.fmean(xs), 1),
        }
    return out


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--base", default="http://localhost:8000")
    p.add_argument("--creds", required=True, help="JSON from seed_loadtest_org_agents.py")
    p.add_argument("--agents", type=int, default=10)
    p.add_argument("--duration", type=float, default=60)
    p.add_argument("--ramp", type=float, default=10, help="seconds to connect all agents; 0 = herd")
    p.add_argument("--rest-interval", type=float, default=10, help="mean seconds between REST calls per agent; 0 = none")
    p.add_argument("--no-sse", action="store_true")
    p.add_argument("--msg-rate", type=float, default=0, help="total chat messages/s posted by room agents; 0 = none")
    p.add_argument("--room-size", type=int, default=0, help="agents in the shared room (default: all swarm agents)")
    p.add_argument("--human-member-id", help="put these human members (comma-separated) in the room, so their web tabs receive every message")
    p.add_argument("--conv-id", help="reuse an existing room instead of creating one")
    p.add_argument("--room-file", help="write the room's id here as soon as it exists")
    p.add_argument("--closed-loop", action="store_true", help="the next message waits for the previous answer (the old, coordinated-omission-prone way)")
    p.add_argument("--timeout", type=float, default=35)
    print(json.dumps(asyncio.run(run(p.parse_args())), ensure_ascii=False))


if __name__ == "__main__":
    main()
