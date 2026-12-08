import asyncio, json, sys, time, httpx
# probe_split.py <creds> <seconds> [out.json] [interval s] — every 0.25 s, the same cheap read three ways at once: through the web app (what a browser
# waits for), straight to the backend, and the backend's health route (no auth, a pure event-loop queue reading). Separates web vs backend queueing.
c = json.load(open(sys.argv[1])); secs = float(sys.argv[2])
h = c["humans"][0]; tok = h["access_token"]
lat = {"web /api/projects": [], "be /api/v2/projects": [], "be health": []}


async def one(cl, name, url, **kw):
    t = time.perf_counter()
    try:
        r = await cl.get(url, **kw); ok = r.status_code
    except Exception as e:
        ok = type(e).__name__
    lat[name].append(((time.perf_counter() - t) * 1000, ok))


async def main():
    async with httpx.AsyncClient(timeout=30) as cl:
        end = time.time() + secs; tasks = []
        while time.time() < end:
            tasks += [asyncio.create_task(one(cl, "web /api/projects", "http://localhost:3108/api/projects", cookies={"sp_at": tok})),
                      asyncio.create_task(one(cl, "be /api/v2/projects", "http://localhost:8000/api/v2/projects", headers={"Authorization": f"Bearer {tok}"})),
                      asyncio.create_task(one(cl, "be health", "http://localhost:8000/api/v2/health"))]
            await asyncio.sleep(float(sys.argv[4]) if len(sys.argv) > 4 else 0.25)
        await asyncio.gather(*tasks)

asyncio.run(main())
out = {}
for k, v in lat.items():
    ms = sorted(x for x, _ in v); st = {}
    for _, s in v: st[str(s)] = st.get(str(s), 0) + 1
    q = lambda p: round(ms[min(len(ms) - 1, int(p * len(ms)))], 1) if ms else None
    out[k] = {"n": len(ms), "p50": q(.5), "p95": q(.95), "p99": q(.99), "max": round(ms[-1], 1) if ms else None, "status": st}
    print(k, out[k])
if len(sys.argv) > 3: json.dump(out, open(sys.argv[3], "w"))
