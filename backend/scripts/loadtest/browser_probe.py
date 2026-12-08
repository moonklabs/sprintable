# /// script
# requires-python = ">=3.11"
# dependencies = ["playwright>=1.48"]
# ///
"""Browser probe for the agent swarm test: what the signed-in person feels while agents are active.

Signs in to the web app in headless Chromium, then for --seconds:
- menu navigation: clicks the sidebar links in turn and times click → URL changed → two frames painted;
- main-thread occupancy: CDP Performance.getMetrics TaskDuration delta / wall time (share of time the renderer's
  main thread was busy), plus long tasks (> 50 ms) from a PerformanceObserver;
- interaction latency: Event Timing entries (input delay + handlers + next paint) of the clicks;
- requests the tab made (refetches that stream events trigger show up here), grouped by path.
--mode picks what the person does in the window (see --help); --cpu-profile writes a renderer CPU profile.

    uv run backend/scripts/loadtest/browser_probe.py --email E --password-file F --seconds 45
"""
from __future__ import annotations

import argparse
import asyncio
import glob
import json
import os
import re
import time
from collections import Counter
from urllib.parse import urlsplit

from playwright.async_api import Error as PlaywrightError
from playwright.async_api import async_playwright

INIT = """
window.__lt = []; window.__ev = [];
new PerformanceObserver(l => l.getEntries().forEach(e => window.__lt.push(e.duration))).observe({type: 'longtask', buffered: true});
new PerformanceObserver(l => l.getEntries().forEach(e => { if (e.interactionId) window.__ev.push(e.duration); })).observe({type: 'event', durationThreshold: 16, buffered: true});
addEventListener('pointerdown', e => { window.__tclick = e.timeStamp; }, true);
window.__sse = {}; window.__sseOpen = 0; window.__esOpen = []; window.__esErr = []; window.__recvAt = [];
(() => { const ES = window.EventSource; if (!ES) return; const seen = new WeakSet();
  const count = (e) => { if (seen.has(e)) return; seen.add(e); window.__sse[e.type] = (window.__sse[e.type] || 0) + 1; };
  window.EventSource = function (u, o) { const es = new ES(u, o); window.__sseOpen++;
    const add = es.addEventListener.bind(es);
    // when each stream opened / failed (wall clock): a late agent message that arrived right after an open came in with a reconnect's backfill
    add('open', () => window.__esOpen.push(Date.now())); add('error', () => window.__esErr.push(Date.now()));
    es.addEventListener = (t, f, op) => add(t, (e) => { count(e); return typeof f === 'function' ? f(e) : f.handleEvent(e); }, op);
    add('message', count); return es; };
  window.EventSource.prototype = ES.prototype; Object.assign(window.EventSource, {CONNECTING: 0, OPEN: 1, CLOSED: 2}); })();
// delivery: agent_swarm.py puts `swarm <agent> #<n> t=<epoch ms the send was due>` in each message. Time due → the tab's stream got it
// (__recv) and due → it was painted on screen (__paint: text in the DOM, then two frames). Same machine, same wall clock.
window.__t0wall = 0; window.__recv = []; window.__paint = []; window.__seenR = new Set(); window.__seenP = new Set();
window.__MSG = /swarm (\\w{8}) #(\\d+) t=(\\d{13})/g;
window.__scan = (text, seen, out, painted) => { if (!text || text.indexOf(' t=') < 0) return; const now = Date.now();
  for (const m of text.matchAll(window.__MSG)) { const k = m[1] + m[2], t = +m[3]; if (t < window.__t0wall || seen.has(k)) continue; seen.add(k);
    if (painted) requestAnimationFrame(() => requestAnimationFrame(() => out.push(Date.now() - t))); else { out.push(now - t); window.__recvAt.push([t, now]); } } };
(() => { const ES = window.EventSource; if (!ES) return; const add = ES.prototype.addEventListener;
  ES.prototype.addEventListener = function (t, f, o) { return add.call(this, t, (e) => { if (e && typeof e.data === 'string') window.__scan(e.data, window.__seenR, window.__recv, false);
    return typeof f === 'function' ? f(e) : f.handleEvent(e); }, o); }; })();
new MutationObserver(ms => { if (!window.__t0wall) return; for (const m of ms) for (const n of m.addedNodes) window.__scan(n.textContent, window.__seenP, window.__paint, true); })
  .observe(document, {childList: true, subtree: true});
"""

LINKS_JS = """() => { const seen = new Set(); return [...document.querySelectorAll('nav a[href^="/"], aside a[href^="/"]')]
  .filter(a => { const h = a.getAttribute('href'); if (!h || seen.has(h) || /logout|sign/.test(h)) return false; seen.add(h); return a.offsetParent !== null; })
  .map(a => a.getAttribute('href')); }"""

WAIT_JS = """async (target) => {
  while (location.pathname !== target) { if (performance.now() - window.__tclick > 20000) return {href: target, ms: 20000, timeout: true}; await new Promise(r => setTimeout(r, 5)); }
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  return {href: target, ms: Math.round(performance.now() - window.__tclick)};
}"""


SHOWN_JS = """(t) => [...document.querySelectorAll('body *')].some(e => !e.closest('textarea, input, [contenteditable]') && e.childElementCount === 0 && (e.textContent || '').includes(t))"""
PAINTED_JS = "() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))"


async def send_once(page, n: int) -> dict:
    """The person types a message in the room and presses Enter: Enter → their bubble painted (what they see), Enter → the server's answer to
    the POST (the message stored). A bubble is text shown OUTSIDE the composer (the composer holds the same text until it clears)."""
    text = f"probe-send {n} {int(time.time() * 1000) % 100000000}"
    box = page.locator("textarea").last
    await box.fill(text)
    stored: dict = {}
    t = time.perf_counter()

    def on_response(r) -> None:
        if r.request.method == "POST" and "/messages" in r.url and "ms" not in stored:
            stored["ms"] = round((time.perf_counter() - t) * 1000)
    page.on("response", on_response)
    try:
        await box.press("Enter")
        await page.wait_for_function(SHOWN_JS, arg=text, timeout=10000, polling="raf")
        await page.evaluate(PAINTED_JS)
        shown = round((time.perf_counter() - t) * 1000)
    except PlaywrightError:
        page.remove_listener("response", on_response)
        return {"shown_ms": 10000, "timeout": True, "stored_ms": stored.get("ms")}
    for _ in range(50):  # the POST may answer after the bubble (an optimistic bubble) — wait up to 5 s for it
        if "ms" in stored:
            break
        await page.wait_for_timeout(100)
    page.remove_listener("response", on_response)
    return {"shown_ms": shown, "stored_ms": stored.get("ms")}


async def navigate(page, href: str) -> dict | None:
    """A real (trusted) click, so Event Timing sees it; timed from the pointerdown the page received."""
    target = href.split("?")[0]
    if await page.evaluate("() => location.pathname") == target:
        return None
    loc = page.locator(f'nav a[href="{href}"], aside a[href="{href}"]').first
    if await loc.count() == 0:
        return {"href": target, "missing": True}
    try:
        await loc.click(timeout=20000)
        return await page.evaluate(WAIT_JS, target)
    except PlaywrightError:
        # the server went away under the click (a restart, stage 5): for the person that is a navigation that never finished — count it
        # as the timeout it is (the slowest value, not a skipped sample), open the app again, and go on measuring
        try:
            u = urlsplit(page.url)
            await page.goto(f"{u.scheme}://{u.netloc}/", timeout=30000)
        except PlaywrightError:
            pass
        return {"href": target, "ms": 20000, "timeout": True, "click_failed": True}


def pct(xs: list[float], p: float) -> float | None:
    if not xs:
        return None
    s = sorted(xs)
    return round(s[min(len(s) - 1, int(p / 100 * len(s)))])


def page_open_summary(rows: list[tuple[str, float]], seconds: float) -> dict:
    by: dict[str, list[float]] = {}
    for path, ms in rows:
        by.setdefault(path, []).append(ms)
    static = {k: v for k, v in by.items() if k.startswith("/_next/static")}
    other = sorted(((k, v) for k, v in by.items() if k not in static), key=lambda kv: -sum(kv[1]))
    st = [ms for v in static.values() for ms in v]
    return {"seconds": round(seconds, 1), "n": len(rows),
            "static": {"n": len(st), "slowest_ms": round(max(st)) if st else None},
            # every non-static request: path, count, total ms, slowest ms (the page document, the web app's own routes, the API)
            "requests": [[path, len(xs), round(sum(xs)), round(max(xs))] for path, xs in other]}


def chromium_path() -> str | None:
    hits = sorted(glob.glob(os.path.expanduser("~/Library/Caches/ms-playwright/chromium_headless_shell-*/*/chrome-headless-shell")))
    return hits[-1] if hits else None


async def main(a: argparse.Namespace) -> dict:
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True, executable_path=chromium_path())
        ctx = await browser.new_context(viewport={"width": 1440, "height": 900}, locale="ko-KR")
        await ctx.add_init_script(INIT)
        if a.init_script:  # what-if: patch the page before its own scripts run (e.g. a candidate fix) and measure the difference
            await ctx.add_init_script(path=a.init_script)
        page = await ctx.new_page()
        # the page opening (goto → the window): every request it made and how long each took to answer — what one person opening a page costs
        load_reqs: list[tuple[str, float]] = []
        load_t0 = time.perf_counter()

        def on_load_done(r) -> None:
            t = r.timing
            if t and t.get("responseEnd", -1) >= 0:
                load_reqs.append((re.sub(r"[0-9a-f-]{36}", ":id", r.url.split("?")[0].replace(a.base, "")), t["responseEnd"]))

        page.on("requestfinished", on_load_done)
        if a.token:  # a session minted by the seeder (signing 100 people in through the form would hit the sign-in limit): the web app reads it from `sp_at`
            await ctx.add_cookies([{"name": "sp_at", "value": a.token, "url": a.base}])
            await page.goto(a.base + (a.stay_url or "/"))
        else:
            password = open(a.password_file).read().split("password=", 1)[1].split()[0] if a.password_file else os.environ["PROBE_PASSWORD"]
            await page.goto(f"{a.base}/login")
            await page.fill('input[type="email"]', a.email)
            await page.fill('input[type="password"]', password)
            await page.press('input[type="password"]', 'Enter')
            await page.wait_for_url(re.compile(r"^(?!.*/login).*$"), timeout=30000)
            if a.stay_url:
                await page.goto(a.base + a.stay_url)
        await page.wait_for_timeout(3000)  # settle: first loads and stream connect are not part of the window
        page.remove_listener("requestfinished", on_load_done)
        load_s = time.perf_counter() - load_t0

        reqs: Counter = Counter()
        page.on("request", lambda r: reqs.update([re.sub(r"[0-9a-f-]{36}", ":id", r.url.split("?")[0].replace(a.base, ""))]))
        cdp = await ctx.new_cdp_session(page)
        await cdp.send("Performance.enable")
        m0 = {m["name"]: m["value"] for m in (await cdp.send("Performance.getMetrics"))["metrics"]}
        await page.evaluate("() => { window.__lt.length = 0; window.__ev.length = 0; window.__sse = {}; window.__t0wall = Date.now(); window.__recv.length = 0; window.__paint.length = 0; window.__recvAt.length = 0; window.__esOpen.length = 0; window.__esErr.length = 0; }")

        if a.cpu_profile:
            await cdp.send("Profiler.enable")
            await cdp.send("Profiler.setSamplingInterval", {"interval": 500})
            await cdp.send("Profiler.start")
        nav: list[dict] = []
        sends: list[dict] = []
        series: list[dict] = []
        t0 = time.perf_counter()
        last_t, last_m = t0, m0
        links = await page.evaluate(LINKS_JS)
        i = 0
        while time.perf_counter() - t0 < a.seconds:
            if a.mode == "sit" or not links:
                await page.wait_for_timeout(1000)
                if a.report_every and time.perf_counter() - last_t >= a.report_every:  # how the cost grows as the room fills
                    cur = {m["name"]: m["value"] for m in (await cdp.send("Performance.getMetrics"))["metrics"]}
                    now = time.perf_counter()
                    series.append({"t": round(now - t0), "busy_pct": round((cur["TaskDuration"] - last_m["TaskDuration"]) / (now - last_t) * 100, 1),
                                   "dom_nodes": cur.get("Nodes"), "time_elems": await page.evaluate("() => document.querySelectorAll('time').length")})
                    last_t, last_m = now, cur
            elif a.mode == "type":  # keystrokes into the chat composer: Event Timing gets each key's input delay + handlers + paint
                box = page.locator("textarea").first
                await box.click()
                await page.keyboard.type("hello", delay=120)
                await page.keyboard.press("Control+a")
                await page.keyboard.press("Backspace")
                await page.wait_for_timeout(400)
            elif a.mode == "send":
                sends.append(await send_once(page, len(sends)))
                await page.wait_for_timeout(a.gap_ms)
            elif a.mode == "navout":  # from the room, click a menu link (timed), then go back to the room (not timed)
                href = next((l for l in links if not l.startswith("/chats")), links[0])
                r = await navigate(page, href)
                if r and not r.get("missing"):
                    nav.append(r)
                await page.goto(a.base + a.stay_url)
                await page.wait_for_timeout(a.gap_ms)
            else:
                r = await navigate(page, links[i % len(links)])
                if r and not r.get("missing"):
                    nav.append(r)
                i += 1
                await page.wait_for_timeout(a.gap_ms)
        wall = time.perf_counter() - t0
        if a.cpu_profile:
            prof = (await cdp.send("Profiler.stop"))["profile"]
            json.dump(prof, open(a.cpu_profile, "w"))
        m1 = {m["name"]: m["value"] for m in (await cdp.send("Performance.getMetrics"))["metrics"]}
        lt = await page.evaluate("() => window.__lt")
        ev = await page.evaluate("() => window.__ev")
        sse = await page.evaluate("() => ({events: window.__sse, opened: window.__sseOpen})")
        timeline = await page.evaluate("() => ({t0: window.__t0wall, received: window.__recvAt, stream_open: window.__esOpen, stream_error: window.__esErr})")
        recv, paint = await page.evaluate("() => [window.__recv, window.__paint]")
        await browser.close()

    busy = {k: round((m1.get(k, 0) - m0.get(k, 0)) / wall * 100, 1) for k in ("TaskDuration", "ScriptDuration", "LayoutDuration", "RecalcStyleDuration")}
    ms = [n["ms"] for n in nav]
    by_href: dict[str, list[int]] = {}
    for n in nav:
        by_href.setdefault(n["href"], []).append(n["ms"])
    return {
        "seconds": round(wall, 1),
        "nav": {"n": len(nav), "timeouts": sum(1 for n in nav if n.get("timeout")), "p50": pct(ms, 50), "p95": pct(ms, 95), "max": max(ms) if ms else None,
                "by_page_median": {h: pct(v, 50) for h, v in by_href.items()}},
        "main_thread_busy_pct": busy,
        "longtask": {"n": len(lt), "ms_per_s": round(sum(lt) / wall), "max": round(max(lt)) if lt else None},
        "interactions": {"n": len(ev), "p50": pct(ev, 50), "p95": pct(ev, 95), "max": round(max(ev)) if ev else None},
        "busy_series": series,
        "send": {"n": len(sends), "timeouts": sum(1 for x in sends if x.get("timeout")),
                 "shown": {"p50": pct([x["shown_ms"] for x in sends], 50), "p95": pct([x["shown_ms"] for x in sends], 95),
                           "max": max((x["shown_ms"] for x in sends), default=None)},
                 "stored": {"n": sum(1 for x in sends if x.get("stored_ms") is not None),
                            "p50": pct([x["stored_ms"] for x in sends if x.get("stored_ms") is not None], 50),
                            "p95": pct([x["stored_ms"] for x in sends if x.get("stored_ms") is not None], 95)}},
        # an agent's message, from when its send was due to: the tab's stream got it / it was on screen (only messages due inside the window)
        "delivery": {"received": {"n": len(recv), "p50": pct(recv, 50), "p95": pct(recv, 95), "max": max(recv) if recv else None},
                     "painted": {"n": len(paint), "p50": pct(paint, 50), "p95": pct(paint, 95), "max": max(paint) if paint else None}},
        "delivery_timeline": timeline,  # per agent message [due, received] and when each stream opened / errored, epoch ms
        "sse_received": sse,  # stream frames the tab got in the window (navout reloads reset this, so it covers the last page only)
        "page_open": page_open_summary(load_reqs, load_s),
        "requests": {"n": sum(reqs.values()), "per_s": round(sum(reqs.values()) / wall, 1), "top": reqs.most_common(12)},
    }


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--base", default="http://localhost:3108")
    p.add_argument("--email", help="sign in through the form as this person (with --password-file or PROBE_PASSWORD)")
    p.add_argument("--token", help="or: use this access token (the seeder's `humans[].access_token`) as the session cookie")
    p.add_argument("--password-file", help="file with a password=... line (or set PROBE_PASSWORD)")
    p.add_argument("--seconds", type=float, default=45)
    p.add_argument("--gap-ms", type=int, default=1200)
    p.add_argument("--stay-url", help="open this path first (e.g. /chats/<room id>)")
    p.add_argument("--mode", choices=["menu", "sit", "type", "navout", "send"], default="menu",
                   help="menu: cycle sidebar links · sit: idle on the page · type: type into the composer · navout: from --stay-url click a menu link, return, repeat · send: from --stay-url (a room) send a message every --gap-ms and time it on screen / stored")
    p.add_argument("--report-every", type=float, default=0, help="sit mode: record main-thread busy %% every N seconds (shows growth as the room fills)")
    p.add_argument("--init-script", help="JS file injected before the page's scripts, to measure a candidate fix without changing the app")
    p.add_argument("--cpu-profile", help="write a CDP CPU profile (.cpuprofile) of the window here")
    print(json.dumps(asyncio.run(main(p.parse_args())), ensure_ascii=False))
