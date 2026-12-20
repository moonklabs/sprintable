import http from 'node:http';
import type { Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// story 5153 · ② B4 — THE ROUTE'S OWN END. The whole route against a real socket upstream, the wall-clock cap driven by a fake clock (the cap is the route's 55 000 ms constant; the grace is 2 000 ms).
// Measured before the fix (12-20): the cap cut the upstream fetch, so the body the screen got ended with a TimeoutError at every cap — a frame boundary or not. These tests pin the end shapes after it.
const h = vi.hoisted(() => ({ getServerSession: vi.fn() }));
vi.mock('@/lib/db/server', () => ({ getServerSession: h.getServerSession }));
import { GET } from './route';

const td = new TextDecoder();
const io = async () => { for (let i = 0; i < 8; i += 1) await new Promise<void>((r) => setImmediate(r)); };

interface Up { url: string; write: (s: string) => void; end: () => void; destroy: () => void; closed: () => boolean; stop: () => void }
function startUpstream(): Promise<Up> {
  return new Promise((resolve) => {
    let cur: http.ServerResponse | null = null; let closed = false; const socks = new Set<Socket>();
    const srv = http.createServer((_req, res) => {
      cur = res; res.on('close', () => { closed = true; });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.flushHeaders();
    });
    srv.on('connection', (s) => { socks.add(s); s.on('close', () => socks.delete(s)); });
    srv.listen(0, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${(srv.address() as { port: number }).port}`,
      write: (s) => { cur!.write(s); }, end: () => { cur!.end(); }, destroy: () => { cur!.socket?.destroy(); }, closed: () => closed,
      stop: () => { for (const s of socks) s.destroy(); srv.close(); },
    }));
  });
}

/** opens the route and reads its body in the background; says what came and how it ended */
async function open() {
  const res = await GET(new Request('http://localhost/api/event-stream?member_id=m1') as unknown as Parameters<typeof GET>[0]);
  const seen = { text: '', end: 'open' as 'open' | 'clean' | `error:${string}` };
  const reader = res.body!.getReader();
  void (async () => {
    try { for (;;) { const x = await reader.read(); if (x.done) { seen.end = 'clean'; return; } seen.text += td.decode(x.value, { stream: true }); } }
    catch (e) { seen.end = `error:${(e as Error).message}`; }
  })();
  return { res, seen };
}

// the route's cap signal is `AbortSignal.timeout(55_000)` (a real timer a fake clock does not move): the test holds that signal and fires it at the moment the fake clock reaches the cap — as the real timer would
let capCtl: AbortController;
let backCtl: AbortController;
let timeoutSpy: ReturnType<typeof vi.spyOn>;
const capFires = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  capCtl.abort(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }));
  await io();
};

describe('[SID:5153 B4] the event stream route ends a stream the way a screen can tell from a failure', () => {
  let up: Up;
  beforeEach(async () => {
    up = await startUpstream();
    process.env['REALTIME_URL'] = up.url;
    h.getServerSession.mockResolvedValue({ access_token: 'tok' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    capCtl = new AbortController();
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    backCtl = new AbortController();
    timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => (ms === 55_000 ? capCtl.signal : ms === 60_000 ? backCtl.signal : realTimeout(ms))); // the 55 000 ms cap and the 60 000 ms backstop of the fetch are the test's to fire
  });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); delete process.env['REALTIME_URL']; up.stop(); });

  it('the cap comes on a frame boundary: the body ends CLEAN (not with an error) and the upstream connection is let go', async () => {
    const { res, seen } = await open(); expect(res.status).toBe(200);
    up.write('data: one\n\n:hb\n\n'); await io();
    expect(seen.text).toBe('data: one\n\n:hb\n\n'); expect(seen.end).toBe('open');
    await vi.advanceTimersByTimeAsync(54_999); await io();
    expect(seen.end).toBe('open');
    await capFires(1);
    expect(seen.end).toBe('clean'); expect(seen.text).toBe('data: one\n\n:hb\n\n');
    expect(up.closed()).toBe(true);
  });

  it('the cap comes in the middle of a frame: the body waits for the frame to finish, then ends CLEAN with the whole frame', async () => {
    const { seen } = await open();
    up.write('data: one\n\ndata: par'); await io();
    await capFires(55_000);
    expect(seen.end).toBe('open'); expect(up.closed()).toBe(false);
    up.write('t\n\n'); await io();
    expect(seen.end).toBe('clean'); expect(seen.text).toBe('data: one\n\ndata: part\n\n');
    expect(up.closed()).toBe(true);
  });

  it('the cap comes in the middle of a frame and it does not finish in 2 000 ms: only then an ERROR (a half frame is never a clean end)', async () => {
    const { seen } = await open();
    up.write('data: par'); await io();
    await capFires(55_000); await vi.advanceTimersByTimeAsync(1_999); await io();
    expect(seen.end).toBe('open');
    await vi.advanceTimersByTimeAsync(1); await io();
    expect(seen.end.startsWith('error:')).toBe(true); expect(seen.text).toBe('data: par');
    expect(up.closed()).toBe(true);
  });

  it('after the cap, one chunk with the end of the frame in flight and the start of the next: clean close and exactly the first frame went out', async () => {
    const { seen } = await open();
    up.write('data: one\n\ndata: A par'); await io();
    await capFires(55_000);
    expect(seen.end).toBe('open');
    up.write('t\n\ndata: B start'); await io();
    expect(seen.end).toBe('clean'); expect(seen.text).toBe('data: one\n\ndata: A part\n\n');
    expect(up.closed()).toBe(true);
  });

  it('an upstream socket that breaks stays an ERROR, as before', async () => {
    const { seen } = await open();
    up.write('data: one\n\n'); await io();
    up.destroy(); await io();
    expect(seen.end.startsWith('error:')).toBe(true);
  });

  it('an upstream that closes by itself after a whole frame ends clean, as before', async () => {
    const { seen } = await open();
    up.write('data: one\n\n'); await io(); up.end(); await io();
    expect(seen.end).toBe('clean'); expect(seen.text).toBe('data: one\n\n');
  });

  it('after a clean end the route leaves no listener on the request\'s signal (a live request signal does not keep the route\'s closures)', async () => {
    const ac = new AbortController();
    const req = new Request('http://localhost/api/event-stream?member_id=m1', { signal: ac.signal }); // the request has its own signal that follows `ac` — the one to watch
    const added = vi.spyOn(req.signal, 'addEventListener'); const removed = vi.spyOn(req.signal, 'removeEventListener');
    const res = await GET(req as unknown as Parameters<typeof GET>[0]);
    const reader = res.body!.getReader(); void (async () => { for (;;) { const x = await reader.read(); if (x.done) return; } })();
    up.write('data: one\n\n'); await io(); up.end(); await io();
    const count = (spy: typeof added) => spy.mock.calls.filter((c) => c[0] === 'abort').length;
    expect(count(added)).toBeGreaterThan(0);
    expect(count(removed)).toBe(count(added));
  });

  it('the body\'s cap clock starts where the cap signal starts: time spent before the cap signal (the session lookup) does not shorten the stream', async () => {
    h.getServerSession.mockImplementation(async () => { await vi.advanceTimersByTimeAsync(5_000); return { access_token: 'tok' }; });
    const { seen } = await open();
    up.write('data: one\n\n'); await io();
    await vi.advanceTimersByTimeAsync(54_999); await io();
    expect(seen.end).toBe('open'); // 5 000 ms were spent before the cap signal; the cap is 55 000 ms after IT
    await capFires(1);
    expect(seen.end).toBe('clean');
  });

  it('the fetch carries a BACKSTOP of 60 000 ms (the cap 55 000 + the grace 2 000 + 3 000): when it fires — the net under a wrapper that did not close — the body ends with an ERROR and the upstream is let go', async () => {
    const { seen } = await open();
    expect(timeoutSpy.mock.calls.map((c) => c[0]).sort((x, y) => x - y)).toEqual([55_000, 60_000]); // the two timeouts of the route, in whatever order it makes them
    up.write('data: one\n\n'); await io();
    expect(seen.end).toBe('open');
    backCtl.abort(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError'})); await io();
    expect(seen.end.startsWith('error:')).toBe(true); expect(seen.text).toBe('data: one\n\n');
    expect(up.closed()).toBe(true);
  });

  it('the screen going away lets the upstream connection go', async () => {
    const ac = new AbortController();
    const res = await GET(new Request('http://localhost/api/event-stream?member_id=m1', { signal: ac.signal }) as unknown as Parameters<typeof GET>[0]);
    const r = res.body!.getReader(); up.write('data: one\n\n'); await io(); await r.read();
    ac.abort(); await io();
    expect(up.closed()).toBe(true);
  });
});
