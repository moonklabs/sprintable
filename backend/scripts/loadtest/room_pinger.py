"""One agent posts into one person's room every --gap seconds (open loop), so the browser sitting in that room (browser_probe.py --mode sit)
gets enough «agent message on screen» samples for a p95 that is not just its slowest message: the normal load puts 9-16 messages in that
room per 3-minute window, ~90 with --gap 2. Adds 1/gap messages a second to the server (0.5/s at --gap 2, against ~7/s at 1,000 agents).

Same message text as agent_swarm.chat_loop (`swarm <agent> #<n> t=<epoch ms due>`), so browser_probe.py times it with no change.
Prints JSON: per message [due epoch ms, post ms from due, status] — to line a late message up with the server's answer for it.

usage: room_pinger.py --base http://backend:8000 --creds <creds.json> --rooms <rooms.json> --person 1 --seconds 180 [--gap 2]
"""
import argparse
import asyncio
import json
import time

import httpx


async def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--base", required=True)
    p.add_argument("--creds", required=True)
    p.add_argument("--rooms", required=True)
    p.add_argument("--person", type=int, default=1, help="index into creds['groups'] (run_fleet.sh's room browser sits in person 1's room)")
    p.add_argument("--seconds", type=float, required=True)
    p.add_argument("--gap", type=float, default=2.0)
    a = p.parse_args()
    g = json.load(open(a.creds))["groups"][a.person]
    room = json.load(open(a.rooms))[g["person"]["member_id"]]
    agent = g["agents"][-1]  # the last of the person's agents: the busiest are not singled out
    rows: list[list] = []

    async with httpx.AsyncClient(base_url=a.base, timeout=30) as client:
        async def post(n: int, due_wall: float, due: float) -> None:
            try:
                r = await client.post(f"/api/v2/conversations/{room}/messages", headers={"x-agent-api-key": agent["api_key"]},
                                      json={"content": f"swarm {agent['agent_id'][:8]} #{n} t={int(due_wall * 1000)}: ping {n}"})
                status: int | str = r.status_code
            except (httpx.HTTPError, OSError) as e:
                status = type(e).__name__
            rows.append([int(due_wall * 1000), round((time.perf_counter() - due) * 1000, 1), status])

        tasks = []
        start, n = time.perf_counter(), 0
        while (due := start + n * a.gap) < start + a.seconds:
            await asyncio.sleep(max(0.0, due - time.perf_counter()))
            n += 1
            tasks.append(asyncio.create_task(post(n, time.time(), due)))
        await asyncio.gather(*tasks)
    print(json.dumps({"room": room, "agent": agent["agent_id"][:8], "gap_s": a.gap, "messages": sorted(rows)}))


if __name__ == "__main__":
    asyncio.run(main())
