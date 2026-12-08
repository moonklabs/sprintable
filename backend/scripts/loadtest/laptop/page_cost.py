# /// script
# requires-python = ">=3.11"
# dependencies = ["playwright>=1.48"]
# ///
"""What one person opening one page costs the server: CPU time each container used (cgroup cpu.stat usage_usec, before → after), and
every request the page made with its time. Run on a quiet stack (no fleet), after a run.sh seed, so the counts are the page's alone.

For each page: a fresh browser (a first visit — no cache, as a person opening the app), open it, wait --settle s, read the CPU counters.
An idle stretch of the same length is measured first and taken off. --repeat opens each page that many times (median reported).

usage: uv run -q page_cost.py --creds <runs>/<label>.creds.json --rooms <runs>/<label>.rooms.json [--person 1] [--repeat 3] [--settle 8]
"""
import argparse
import asyncio
import glob
import os
import json
import re
import statistics
import subprocess
import time

from playwright.async_api import async_playwright

CONTAINERS = ("backend", "realtime", "frontend", "db")


def cpu_ms() -> dict[str, float]:
    out = {}
    for c in CONTAINERS:
        r = subprocess.run(["docker", "exec", f"sprintable-load-{c}-1", "cat", "/sys/fs/cgroup/cpu.stat"], capture_output=True, text=True)
        m = re.search(r"usage_usec (\d+)", r.stdout)
        out[c] = int(m.group(1)) / 1000 if m else float("nan")
    return out


def diff(a: dict, b: dict) -> dict:
    return {k: b[k] - a[k] for k in a}


async def open_once(pw, base: str, token: str, path: str, settle: float) -> tuple[dict, list]:
    hits = sorted(glob.glob(os.path.expanduser("~/Library/Caches/ms-playwright/chromium_headless_shell-*/*/chrome-headless-shell")))
    browser = await pw.chromium.launch(headless=True, executable_path=hits[-1] if hits else None)  # as browser_probe.py
    ctx = await browser.new_context(viewport={"width": 1440, "height": 900}, locale="ko-KR")
    await ctx.add_cookies([{"name": "sp_at", "value": token, "url": base}])
    page = await ctx.new_page()
    reqs: list = []

    def done(r) -> None:
        t = r.timing
        u = r.url.split("?")[0].replace(base, "")
        if not u.startswith("/_next/static") and t and t.get("responseEnd", -1) >= 0:
            # the query is kept (ids → :id): one path asked two ways (the whole list · a few ids) is two different costs
            q = r.url.split("?", 1)[1] if "?" in r.url else ""
            key = re.sub(r"[0-9a-f-]{36}", ":id", u + ("?" + q if q else ""))
            reqs.append([key, round(t["responseEnd"]), r.url, r.method])

    page.on("requestfinished", done)
    c0 = cpu_ms()
    await page.goto(base + path, timeout=60000)
    await page.wait_for_timeout(settle * 1000)
    c1 = cpu_ms()
    await browser.close()
    return diff(c0, c1), reqs


async def replay(a, token: str, reqs: list) -> None:
    """Each distinct GET /api/* of the page, a.replay times in a row through the web app (as the page sends it): CPU per call per container."""
    import httpx
    seen: dict[str, str] = {}
    for path, _ms, url, method in reqs:
        if method == "GET" and path.startswith("/api/") and path not in seen:
            seen[path] = url
    rows = []
    async with httpx.AsyncClient(cookies={"sp_at": token}, timeout=60) as c:
        for path, url in seen.items():
            await c.get(url)  # warm (first-call caches) — not counted
            c0 = cpu_ms()
            t0 = time.perf_counter()
            codes = set()
            for _ in range(a.replay):
                codes.add((await c.get(url)).status_code)
            wall = (time.perf_counter() - t0) * 1000 / a.replay
            d = diff(c0, cpu_ms())
            rows.append([path, round(d["backend"] / a.replay, 1), round(d["frontend"] / a.replay, 1), round(d["db"] / a.replay, 1), round(wall), sorted(codes)])
    rows.sort(key=lambda r: -r[1])
    print(json.dumps({"replay_per_call_ms": ["path, backend cpu, web cpu, db cpu, wall, status"] + rows}, ensure_ascii=False))


async def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--base", default="http://localhost:3108")
    p.add_argument("--creds", required=True)
    p.add_argument("--rooms", required=True)
    p.add_argument("--person", type=int, default=1)
    p.add_argument("--repeat", type=int, default=3)
    p.add_argument("--settle", type=float, default=8)
    p.add_argument("--replay", type=int, default=0, help="then send each distinct GET /api/* the page made N times in a row, CPU per call")
    p.add_argument("--pages", default="/,/chats/{room},/settings,/organization/workforce,/org-briefing")
    a = p.parse_args()
    creds = json.load(open(a.creds))
    h = creds["humans"][a.person]
    room = json.load(open(a.rooms))[h["member_id"]]
    c0 = cpu_ms(); time.sleep(a.settle); idle = diff(c0, cpu_ms())
    print(json.dumps({"idle_cpu_ms_per_settle": {k: round(v) for k, v in idle.items()}}))
    async with async_playwright() as pw:
        for path in a.pages.split(","):
            path = path.replace("{room}", room)
            runs = [await open_once(pw, a.base, h["access_token"], path, a.settle) for _ in range(a.repeat)]
            cost = {c: round(statistics.median(r[0][c] for r in runs) - idle[c]) for c in CONTAINERS}
            by: dict[str, list] = {}
            for u, ms, *_ in runs[-1][1]:
                by.setdefault(u, []).append(ms)
            print(json.dumps({"page": re.sub(r"[0-9a-f-]{36}", ":id", path), "cpu_ms_over_idle": cost,
                              "requests_last_open": sorted(([u, len(v), max(v)] for u, v in by.items()), key=lambda x: -x[2])}, ensure_ascii=False))
            if a.replay:
                await replay(a, h["access_token"], runs[-1][1])


if __name__ == "__main__":
    asyncio.run(main())
