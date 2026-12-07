# /// script
# requires-python = ">=3.11"
# dependencies = ["httpx>=0.27"]
# ///
"""People load test: H signed-in people, each with one web tab open, through the web app's server (Next) as a browser would.

Each simulated tab (one person, the `sp_at` session cookie from seed_loadtest_org_agents.py) does what the web app's tab does:
- holds ONE stream, `GET /api/event-stream?member_id=` (the multiplexer's single EventSource; the web server relays it from the backend and ends it at 55 s), and
  opens it again when it ends — with `last_event_id`, after the multiplexer's backoff (1 s, then doubling to 30 s while it keeps failing);
- on a `presence` frame that does not name what changed (`{"changes": [...]}`), asks `GET /api/team-presence` again — 300 ms debounce, one ask in
  flight, one follow-up if frames arrived during it (components/presence/use-team-presence.ts) — and once after every reconnect. A frame that names
  what changed is applied in the tab, no ask (--old-presence-client: every frame asks, as the web app did before);
- after every reconnect also asks what the app's other reconnect subscribers ask: the chat unread total (the menu badge, every screen); and the --in-room
  tabs, which sit in the agents' room (--room-file), the conversation list, the room's last 50 messages and who is working in it;
- every --nav-interval seconds (±50% jitter) moves to another screen: the screen's document plus the API reads it makes on arrival.

Latency is measured on the client, per endpoint, so it is what the person waits on (web server + backend + database). Prints one JSON summary.

    uv run backend/scripts/loadtest/human_tabs.py --creds creds.json --humans 100 --duration 120
"""
from __future__ import annotations

import argparse
import asyncio
import json
import random
import time
from collections import Counter, defaultdict

import httpx

# what one move to another screen asks for, as the browser probe recorded it (the sidebar's four links, idle org, 2026-12-06): the screen's document, then its reads
SCREENS = [
    ("/org-briefing", ["/api/projects", "/api/team-members", "/api/dashboard/overview"]),
    ("/chats", ["/api/projects", "/api/team-members", "/api/conversations", "/api/conversations/unread-count"]),
    ("/organization/workforce", ["/api/projects", "/api/team-members", "/api/current-project", "/api/agents/desktop-sessions", "/api/webhooks/config"]),
    ("/settings", ["/api/projects", "/api/current-project", "/api/notification-settings", "/api/notification-preferences"]),
]
STREAM_BACKOFF_MAX = 30.0


class Stats:
    def __init__(self) -> None:
        self.lat: dict[str, list[float]] = defaultdict(list)
        self.status: dict[str, Counter] = defaultdict(Counter)
        self.frames: Counter = Counter()
        self.open = 0
        self.open_peak = 0
        self.ends: Counter = Counter()

    def rec(self, name: str, ms: float, status: int | str) -> None:
        self.lat[name].append(ms)
        self.status[name][str(status)] += 1


def pct(xs: list[float], p: float) -> float | None:
    if not xs:
        return None
    s = sorted(xs)
    return round(s[min(len(s) - 1, int(p / 100 * len(s)))], 1)


def _names_changes(data: str) -> bool:
    """the frame carries a non-empty list of changes that each name a member (use-team-presence.ts::presenceChangesOf)"""
    try:
        changes = json.loads(data).get("changes")
    except (ValueError, AttributeError):
        return False
    return isinstance(changes, list) and bool(changes) and all(isinstance(c, dict) and c.get("member_id") for c in changes)


class Tab:
    def __init__(self, base: str, human: dict, st: Stats, stop: asyncio.Event, timeout: float, refetch_presence: bool = True, old_client: bool = False, room_file: str | None = None, room: str | None = None) -> None:
        self.st, self.stop, self.refetch_presence, self.old_client = st, stop, refetch_presence, old_client
        self.room_file = room_file  # set for a tab that sits in the agents' room
        self.room = room  # or: the room it sits in is known up front (--rooms: every person in their own agents' room)
        self.tasks: set[asyncio.Task] = set()  # presence asks in flight: drained before the client closes (an ask cut by the teardown is not a server error)
        self.client = httpx.AsyncClient(
            base_url=base, cookies={"sp_at": human["access_token"]}, timeout=httpx.Timeout(timeout, read=None),
            limits=httpx.Limits(max_connections=6),  # a browser's connections per host (HTTP/1.1)
        )
        self.member_id = human["member_id"]
        self.last_event_id: str | None = None
        self.debounce: asyncio.TimerHandle | None = None
        self.in_flight = False
        self.pending = False

    def spawn(self, coro) -> None:
        if self.stop.is_set():
            coro.close()
            return
        t = asyncio.create_task(coro)
        self.tasks.add(t)
        t.add_done_callback(self.tasks.discard)

    async def get(self, name: str, path: str) -> None:
        t0 = time.perf_counter()
        try:
            r = await self.client.get(path)
            await r.aread()
            self.st.rec(name, (time.perf_counter() - t0) * 1000, r.status_code)
        except (httpx.HTTPError, OSError) as e:
            self.st.rec(name, (time.perf_counter() - t0) * 1000, type(e).__name__)

    async def fetch_presence(self) -> None:
        if self.in_flight:
            self.pending = True
            return
        self.in_flight = True
        try:
            await self.get("api /api/team-presence", "/api/team-presence")
        finally:
            self.in_flight = False
            if self.pending and not self.stop.is_set():
                self.pending = False
                self.spawn(self.fetch_presence())

    def on_reconnect(self) -> None:
        """what the app's reconnect subscribers read: presence · the menu's chat unread total · for a tab sitting in the room, the list, the room and its working rows"""
        self.spawn(self.fetch_presence())
        self.spawn(self.get("api /api/conversations/unread-count", "/api/conversations/unread-count"))
        room = self.room
        if room is None:
            if self.room_file is None:
                return
            try:
                room = open(self.room_file).read().strip()
            except OSError:
                return  # the agents have not opened the room yet
        for name, path in (("api /api/conversations", "/api/conversations?limit=30&offset=0"), ("api room messages", f"/api/conversations/{room}/messages?limit=50"),
                           ("api room working", f"/api/conversations/{room}/working")):
            self.spawn(self.get(name, path))

    def on_presence(self, data: str) -> None:
        if not self.refetch_presence or self.stop.is_set():
            return
        if not self.old_client and _names_changes(data):
            return
        if self.debounce:
            self.debounce.cancel()
        self.debounce = asyncio.get_running_loop().call_later(0.3, lambda: self.spawn(self.fetch_presence()))

    async def stream(self) -> None:
        backoff, first = 1.0, True
        while not self.stop.is_set():
            t0 = time.perf_counter()
            try:
                params = {"member_id": self.member_id} | ({"last_event_id": self.last_event_id} if self.last_event_id else {})  # as the multiplexer: resumes after the last frame it saw
                async with self.client.stream("GET", "/api/event-stream", params=params, headers={"accept": "text/event-stream"}) as r:
                    self.st.rec("stream_connect", (time.perf_counter() - t0) * 1000, r.status_code)
                    if r.status_code != 200:
                        await r.aread()
                        raise httpx.HTTPStatusError("stream refused", request=r.request, response=r)
                    self.st.open += 1
                    self.st.open_peak = max(self.st.open_peak, self.st.open)
                    backoff = 1.0
                    if not first:
                        self.on_reconnect()  # the multiplexer's reconnect subscribers
                    first = False
                    try:
                        event = "message"
                        async for line in r.aiter_lines():
                            if line.startswith("event:"):
                                event = line[6:].strip()
                            elif line.startswith("id:"):
                                self.last_event_id = line[3:].strip() or self.last_event_id
                            elif line.startswith("data:"):
                                self.st.frames[event] += 1
                                if event == "presence":
                                    if not _names_changes(line[5:].strip()):
                                        self.st.frames["presence (whole list asked)"] += 1
                                    self.on_presence(line[5:].strip())
                            elif line == "":
                                event = "message"
                    finally:
                        self.st.open -= 1
                    self.st.ends["ended"] += 1
            except (httpx.HTTPError, OSError) as e:
                self.st.ends[type(e).__name__] += 1
                if self.stop.is_set():
                    return
                await asyncio.sleep(backoff * (0.5 + random.random()))
                backoff = min(STREAM_BACKOFF_MAX, backoff * 2)

    async def navigate(self, interval: float) -> None:
        await asyncio.sleep(random.random() * interval)
        while not self.stop.is_set():
            page, reads = random.choice(SCREENS)
            t0 = time.perf_counter()
            await self.get("page", page)
            await asyncio.gather(*(self.get(f"api {p}", p) for p in reads))
            self.st.rec("screen_total", (time.perf_counter() - t0) * 1000, 200)
            await asyncio.sleep(interval * (0.5 + random.random()))


async def run(a: argparse.Namespace) -> dict:
    creds = json.load(open(a.creds))
    humans = creds["humans"][a.skip : a.skip + a.humans]
    if len(humans) < a.humans:
        raise SystemExit(f"need {a.humans} people in creds (after --skip {a.skip}), have {len(humans)}")
    st, stop = Stats(), asyncio.Event()
    rooms = json.load(open(a.rooms)) if a.rooms else {}
    tabs = [Tab(a.base, h, st, stop, a.timeout, refetch_presence=not a.no_presence_refetch, old_client=a.old_presence_client, room_file=a.room_file if i < a.in_room else None,
                room=rooms.get(h["member_id"])) for i, h in enumerate(humans)]
    tasks: list[asyncio.Task] = []
    t_start = time.perf_counter()
    for tab in tabs:
        if a.ramp > 0:
            await asyncio.sleep(a.ramp / len(tabs))
        tasks.append(asyncio.create_task(tab.stream()))
        tab.spawn(tab.fetch_presence())  # the first snapshot on mount
        if a.nav_interval > 0:
            tasks.append(asyncio.create_task(tab.navigate(a.nav_interval)))
    await asyncio.sleep(max(0.0, a.duration - (time.perf_counter() - t_start)))
    open_at_end = st.open
    stop.set()
    for tab in tabs:
        if tab.debounce:
            tab.debounce.cancel()
    for t in tasks:
        t.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
    await asyncio.gather(*(t for tab in tabs for t in list(tab.tasks)), return_exceptions=True)  # asks already sent finish and are counted
    await asyncio.gather(*(tab.client.aclose() for tab in tabs), return_exceptions=True)
    elapsed = time.perf_counter() - t_start

    out: dict = {
        "humans": a.humans, "duration_s": round(elapsed, 1), "nav_interval_s": a.nav_interval,
        "stream": {"open_at_end": open_at_end, "open_peak": st.open_peak, "ends": dict(st.ends), "frames": dict(st.frames),
                   "frames_per_tab_s": round(sum(st.frames.values()) / max(1, a.humans) / elapsed, 2)},
        "endpoints": {},
    }
    all_api: list[float] = []
    errors = 0
    for name in sorted(st.lat):
        xs = st.lat[name]
        ok = sum(v for k, v in st.status[name].items() if k.startswith("2"))
        errors += len(xs) - ok if name != "stream_connect" else 0
        if name.startswith("api "):
            all_api += xs
        out["endpoints"][name] = {"n": len(xs), "ok": ok, "status": dict(st.status[name]), "p50": pct(xs, 50), "p95": pct(xs, 95), "p99": pct(xs, 99), "max": round(max(xs), 1)}
    out["api_all"] = {"n": len(all_api), "per_s": round(len(all_api) / elapsed, 1), "p50": pct(all_api, 50), "p95": pct(all_api, 95), "p99": pct(all_api, 99)}
    out["errors"] = errors
    return out


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--base", default="http://localhost:3108", help="the web app (Next) — tabs talk to it, not to the backend")
    p.add_argument("--creds", required=True, help="JSON from seed_loadtest_org_agents.py with people (its second argument)")
    p.add_argument("--humans", type=int, default=100)
    p.add_argument("--skip", type=int, default=0, help="leave the first N people out (e.g. the one a real browser signs in as)")
    p.add_argument("--duration", type=float, default=120)
    p.add_argument("--ramp", type=float, default=20, help="seconds to open all tabs")
    p.add_argument("--nav-interval", type=float, default=30, help="mean seconds between screen changes per person; 0 = tabs only sit")
    p.add_argument("--timeout", type=float, default=30)
    p.add_argument("--room-file", help="file the agents write their room id to (agent_swarm.py --room-file)")
    p.add_argument("--rooms", help="{member_id: room} from agent_fleet.py --make-rooms: each person's tab sits in their own agents' room")
    p.add_argument("--in-room", type=int, default=0, help="how many of the tabs (the first ones, who must be participants) sit in that room")
    p.add_argument("--no-presence-refetch", action="store_true", help="what-if: tabs do not ask /team-presence again on presence frames (mount and reconnect still do)")
    p.add_argument("--old-presence-client", action="store_true", help="tabs ask /team-presence again on EVERY presence frame (the web app before presence frames named what changed)")
    print(json.dumps(asyncio.run(run(p.parse_args())), ensure_ascii=False))


if __name__ == "__main__":
    main()
