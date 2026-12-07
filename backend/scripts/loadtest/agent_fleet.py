# /// script
# requires-python = ">=3.11"
# dependencies = ["httpx>=0.27"]
# ///
"""Fleet load test: every person brings their own agents (creds from seed_loadtest_people_agents.py).

Each person has one room with their K agents in it (`--make-rooms` creates them once per seeded org and writes {member_id: room}).
Every agent holds `GET /api/v2/agent/stream` and reconnects when the server ends it (agent_swarm.sse_loop). The first
`--working` share of each person's agents is at work:
- a tool call every `--tool-interval` seconds on average (exponential), the way an agent works: the next call waits for the answer.
  A call is one read on a fresh connection plus the MCP client's fire-and-forget heartbeat PATCH on another (sprintable_mcp/server.py);
- a message into the person's room every `--msg-interval` seconds on average, open loop (agent_swarm.chat_loop: timed from when it was due,
  carrying `t=` for the browser in the room).
The rest only hold their stream.

One process cannot drive 2,000 streams and hundreds of fresh connections a second without becoming the bottleneck, so the fleet runs as
--shards processes, each taking every n-th person. Each shard reports its own CPU share and event-loop lag; a shard that was itself
saturated makes the run unusable (fleet_report.py says so). Prints one JSON with raw latencies (fleet_report.py merges the shards).

    uv run agent_fleet.py --creds c.json --make-rooms rooms.json
    uv run agent_fleet.py --creds c.json --rooms rooms.json --shard 0 --shards 4 --duration 600 --working 0.25
"""
from __future__ import annotations

import argparse
import asyncio
import json
import random
import resource
import time

import httpx
from agent_swarm import Stats, chat_loop, probe_loop, sse_loop

TOOL_READS = [
    ("tool stories_list", lambda g, room: f"/api/v2/stories?project_id={g['project_id']}"),
    ("tool tasks_list", lambda g, room: "/api/v2/tasks"),
    ("tool conv_unread", lambda g, room: "/api/v2/conversations/unread-count"),
    ("tool notif_count", lambda g, room: "/api/v2/notifications/count"),
    ("tool room_messages", lambda g, room: f"/api/v2/conversations/{room}/messages?limit=20"),
]


async def make_rooms(base: str, groups: list[dict], timeout: float) -> dict[str, str]:
    sem = asyncio.Semaphore(8)

    async def one(g: dict) -> tuple[str, str]:
        creator = g["agents"][0]
        ids = [a["agent_id"] for a in g["agents"]] + [g["person"]["member_id"]]
        async with sem, httpx.AsyncClient(base_url=base, timeout=timeout) as c:
            r = await c.post("/api/v2/conversations", headers={"x-agent-api-key": creator["api_key"]},
                             json={"type": "group", "title": "my agents", "participant_ids": ids, "project_id": g["project_id"]})
            r.raise_for_status()
            return g["person"]["member_id"], r.json()["id"]

    return dict(await asyncio.gather(*(one(g) for g in groups)))


async def tool_loop(base: str, g: dict, room: str, agent: dict, st: Stats, stop: asyncio.Event, mean_gap: float, timeout: float) -> None:
    headers = {"x-agent-api-key": agent["api_key"]}

    async def call(name: str, method: str, path: str) -> None:
        t0 = time.perf_counter()
        try:
            async with httpx.AsyncClient(base_url=base, timeout=timeout) as c:  # a fresh connection per request, as the MCP client
                r = await c.request(method, path, headers=headers, json={} if method == "PATCH" else None)
            st.rec(name, (time.perf_counter() - t0) * 1000, r.status_code)
        except (httpx.HTTPError, OSError) as e:
            st.rec(name, (time.perf_counter() - t0) * 1000, type(e).__name__)

    await asyncio.sleep(random.random() * mean_gap)
    while not stop.is_set():
        name, path = random.choice(TOOL_READS)
        await asyncio.gather(call(name, "GET", path(g, room)), call("tool heartbeat", "PATCH", f"/api/v2/team-members/{agent['agent_id']}/heartbeat"))
        await asyncio.sleep(random.expovariate(1 / mean_gap))


async def lag_loop(lags: list[float], stop: asyncio.Event) -> None:
    while not stop.is_set():
        t0 = time.perf_counter()
        await asyncio.sleep(0.1)
        lags.append((time.perf_counter() - t0 - 0.1) * 1000)


async def timeline_loop(st: Stats, series: list, t_start: float, every: float, stop: asyncio.Event) -> None:
    while not stop.is_set():
        ok = sum(v for c in st.status.values() for k, v in c.items() if k.startswith("2"))
        bad = sum(v for c in st.status.values() for k, v in c.items() if not k.startswith("2"))
        series.append([round(time.perf_counter() - t_start, 1), st.sse_open, ok, bad])
        await asyncio.sleep(every)


async def run(a: argparse.Namespace) -> dict:
    creds = json.load(open(a.creds))
    groups = creds["groups"][: a.people or None]
    if a.make_rooms:
        rooms = await make_rooms(a.base, groups, a.timeout)
        json.dump(rooms, open(a.make_rooms, "w"))
        return {"rooms": len(rooms)}
    rooms = json.load(open(a.rooms))
    mine = groups[a.shard :: a.shards]
    st, stop = Stats(), asyncio.Event()
    lags: list[float] = []
    series: list = []
    tasks = [asyncio.create_task(lag_loop(lags, stop))]
    if a.shard == 0 and not a.no_probe:
        tasks.append(asyncio.create_task(probe_loop(a.base, {"project_id": creds["probe"]["project_id"]}, creds["probe"]["api_key"], st, stop, a.timeout)))
    plan = []
    for g in mine:
        room = rooms[g["person"]["member_id"]]
        n_working = round(len(g["agents"]) * a.working)
        plan += [(g, room, agent, j < n_working) for j, agent in enumerate(g["agents"])]
    random.shuffle(plan)  # connect people's agents interleaved, not one person's twenty in a row
    t_start = time.perf_counter()
    cpu0 = time.process_time()
    tasks.append(asyncio.create_task(timeline_loop(st, series, t_start, a.series_every, stop)))
    for g, room, agent, working in plan:
        if a.ramp > 0:
            await asyncio.sleep(a.ramp / len(plan))
        tasks.append(asyncio.create_task(sse_loop(a.base, agent, st, stop, a.timeout)))
        if working:
            tasks.append(asyncio.create_task(tool_loop(a.base, g, room, agent, st, stop, a.tool_interval, a.timeout)))
            if a.msg_interval > 0:
                tasks.append(asyncio.create_task(chat_loop(a.base, room, agent, st, stop, a.msg_interval, a.timeout)))
    await asyncio.sleep(max(0.0, a.duration - (time.perf_counter() - t_start)))
    sse_open_at_end = st.sse_open
    stop.set()
    for t in tasks:
        t.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
    elapsed = time.perf_counter() - t_start
    working = sum(1 for p in plan if p[3])
    return {
        "shard": a.shard, "shards": a.shards, "people": len(mine), "agents": len(plan), "working": working,
        "msg_rate": round(working / a.msg_interval, 3) if a.msg_interval > 0 else 0, "tool_interval_s": a.tool_interval,
        "duration_s": round(elapsed, 1), "ramp_s": a.ramp,
        "sse": {"open_at_end": sse_open_at_end, "open_peak": st.sse_open_peak, "events": st.sse_events, "ends": dict(st.sse_ends)},
        "chat": {"loop": "open", "inflight_peak": st.msg_inflight_peak, "unfinished_at_end": st.msg_unfinished},
        "generator": {"cpu_pct": round((time.process_time() - cpu0) / elapsed * 100, 1), "lag_ms": sorted(round(x, 1) for x in lags),
                      "max_rss_mb": round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 2**20, 1)},
        "series": series,
        "raw": {k: [round(x, 1) for x in v] for k, v in st.lat.items()},
        "status": {k: dict(v) for k, v in st.status.items()},
    }


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--base", default="http://localhost:8000")
    p.add_argument("--creds", required=True, help="JSON from seed_loadtest_people_agents.py")
    p.add_argument("--make-rooms", help="create every person's room and write {member_id: room id} here, then exit")
    p.add_argument("--rooms", help="the file --make-rooms wrote")
    p.add_argument("--people", type=int, default=0, help="use only the first N people (and their agents); 0 = all")
    p.add_argument("--shard", type=int, default=0)
    p.add_argument("--shards", type=int, default=1)
    p.add_argument("--duration", type=float, default=600)
    p.add_argument("--ramp", type=float, default=120, help="seconds to connect this shard's agents; 0 = all at once")
    p.add_argument("--working", type=float, default=0.25, help="share of each person's agents at work")
    p.add_argument("--tool-interval", type=float, default=20, help="mean seconds between a working agent's tool calls")
    p.add_argument("--msg-interval", type=float, default=60, help="mean seconds between a working agent's messages; 0 = none")
    p.add_argument("--series-every", type=float, default=5)
    p.add_argument("--no-probe", action="store_true")
    p.add_argument("--timeout", type=float, default=35)
    print(json.dumps(asyncio.run(run(p.parse_args()))))


if __name__ == "__main__":
    main()
