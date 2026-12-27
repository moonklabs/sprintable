// story 5215 — what the bundle's fetch adds: the paired project on the list, and a bounded «ask again» for the app's 503 «later».
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { carriedFetch, isLater, LATER_MAX, LATER_PATIENCE_MS, LATER_WAITS_MS, PROBE_MAX_MS, withPairedProject } from './carried-fetch';

const later = () => new Response('{"error":{"code":"later"}}', { status: 503 });
const laterFor = (ms: number) => new Response(`{"error":{"code":"later","retry_after_ms":${ms}}}`, { status: 503 });
const ok = () => new Response('{"data":1}', { status: 200 });
const total = LATER_WAITS_MS.reduce((a, b) => a + b, 0);

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('the paired project on the room list', () => {
  it('names the paired project, whatever was asked · nothing on a whole-organization pairing · no other address is touched', () => {
    expect(withPairedProject('/api/conversations?limit=30', 'GET', 'p1')).toBe('/api/conversations?limit=30&project_id=p1');
    expect(withPairedProject('/api/conversations?project_id=other', 'GET', 'p1')).toBe('/api/conversations?project_id=p1');
    expect(withPairedProject('/api/conversations?limit=30', 'GET', null)).toBe('/api/conversations?limit=30');
    expect(withPairedProject('/api/conversations/c1/messages?limit=5', 'GET', 'p1')).toBe('/api/conversations/c1/messages?limit=5');
    expect(withPairedProject('/api/conversations', 'POST', 'p1')).toBe('/api/conversations');
  });
});

describe('503 «later»', () => {
  it('a read is asked again, and the waits outlast the 5 s the app holds everything after one refusal', async () => {
    expect(total).toBeGreaterThan(5000);
    const t0 = Date.now();
    const plain = vi.fn(async () => (Date.now() - t0 < 5000 ? later() : ok()));
    const p = carriedFetch(plain as never, () => null)('/api/conversations/c1');
    await vi.advanceTimersByTimeAsync(total);
    expect((await p).status).toBe(200);
  });

  it('gives up after its patience and hands the 503 on (the screen shows its own «try again»): not for ever, and not more than LATER_MAX times', async () => {
    const plain = vi.fn(async () => later());
    const t0 = Date.now(); const p = carriedFetch(plain as never, () => null)('/api/conversations/c1');
    await vi.advanceTimersByTimeAsync(LATER_PATIENCE_MS * 3);
    expect((await p).status).toBe(503);
    expect(plain.mock.calls.length).toBeLessThanOrEqual(LATER_MAX + 1); expect(plain.mock.calls.length).toBeGreaterThan(LATER_WAITS_MS.length);
    expect(Date.now() - t0).toBeGreaterThan(0);
  });

  it('⭐5268 the app names how long its limit lasts: NOTHING is asked before that time, then the road is asked again, once', async () => {
    const t0 = Date.now(); const plain = vi.fn(async () => (Date.now() - t0 < 20_000 ? laterFor(20_000) : ok()));
    const p = carriedFetch(plain as never, () => null)('/api/conversations/c1');
    await vi.advanceTimersByTimeAsync(19_000); expect(plain, 'asked once; the named 20 s are waited, not the 1 · 2 · 3 · 5 s ladder').toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_500); expect((await p).status).toBe(200); expect(plain).toHaveBeenCalledTimes(2);
  });

  it('⭐5268 the wait is the WHOLE road\'s: while the limit stands a request that comes later is not sent at all, and twenty waiting requests ask ONE after the time (the others wait for its answer)', async () => {
    const t0 = Date.now(); const open: Array<(r: Response) => void> = [];
    const plain = vi.fn(() => (Date.now() - t0 < 30_000 ? Promise.resolve(laterFor(30_000)) : new Promise<Response>((resolve) => { open.push(resolve); })));
    const f = carriedFetch(plain as never, () => null);
    const first = f('/api/conversations/c1'); await vi.advanceTimersByTimeAsync(0); expect(plain).toHaveBeenCalledTimes(1);
    const many = Array.from({ length: 20 }, (_, i) => f(`/api/conversations/c${i + 2}`)); await vi.advanceTimersByTimeAsync(10_000);
    expect(plain, 'nothing more went out in 10 s').toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(20_500); expect(plain, 'after the time ONE goes (the probe) and is not answered yet: the others wait for it').toHaveBeenCalledTimes(2);
    open[0]!(ok()); await vi.advanceTimersByTimeAsync(0); expect(plain, 'the probe was carried: now the others go').toHaveBeenCalledTimes(22);
    open.slice(1).forEach((r) => r(ok())); expect((await first).status).toBe(200);
    expect((await Promise.all(many)).map((r) => r.status)).toEqual(Array(20).fill(200));
  });

  it('⭐5268 a probe that never answers does not hold the road for ever: after PROBE_MAX_MS the next request takes its place, and the late answer of the old probe frees nothing it does not own', async () => {
    const open: Array<(r: Response) => void> = []; let first = true;
    const plain = vi.fn(() => { if (first) { first = false; return Promise.resolve(laterFor(1_000)); } return new Promise<Response>((resolve) => { open.push(resolve); }); });
    const f = carriedFetch(plain as never, () => null);
    const a = f('/api/conversations/c1'); await vi.advanceTimersByTimeAsync(0); const b = f('/api/conversations/c2'); const c = f('/api/conversations/c3');
    await vi.advanceTimersByTimeAsync(2_500); expect(plain, 'one probe went out and does not answer').toHaveBeenCalledTimes(2); expect(open).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(PROBE_MAX_MS); expect(plain, 'a request takes over the probe place').toHaveBeenCalledTimes(3); expect(open).toHaveLength(2);
    open[0]!(laterFor(2_000)); await vi.advanceTimersByTimeAsync(0); const d = f('/api/conversations/c4'); await vi.advanceTimersByTimeAsync(3_000);
    expect(plain, 'the late answer of the first probe frees nothing it does not own: the request that comes now waits for the probe that is asked').toHaveBeenCalledTimes(3);
    open[1]!(ok()); await vi.advanceTimersByTimeAsync(0); await vi.advanceTimersByTimeAsync(0); open.slice(2).forEach((r) => r(ok()));
    expect([(await a).status, (await b).status, (await c).status, (await d).status]).toEqual([200, 200, 200, 200]);
  });

  it('⭐5268 new page + older app (a «later» with NO time): the road waits on the ladder, ONCE for all — twenty requests do not each climb it', async () => {
    const t0 = Date.now(); const plain = vi.fn(async () => (Date.now() - t0 < 4_000 ? later() : ok()));
    const f = carriedFetch(plain as never, () => null);
    const all = Array.from({ length: 20 }, (_, i) => f(`/api/conversations/c${i}`)); await vi.advanceTimersByTimeAsync(0);
    expect(plain, 'the first round: the request that came first went out, the others met the wait it set').toHaveBeenCalledTimes(20);
    await vi.advanceTimersByTimeAsync(1_000); expect(plain, 'after 1 s ONE probe goes').toHaveBeenCalledTimes(21);
    await vi.advanceTimersByTimeAsync(2_100); expect(plain, 'its «later» sets 2 s (not each request\'s own 1 s again)').toHaveBeenCalledTimes(22);
    await vi.advanceTimersByTimeAsync(3_100); expect((await Promise.all(all)).map((r) => r.status)).toEqual(Array(20).fill(200));
    expect(plain.mock.calls.length, 'the old way: 20 × 5 = 100 asks in these 6 s').toBeLessThan(50);
  });

  it('⭐5268 old page + new app: the answer with a time is still «later» (503, `error.code` = later) — `isLater` reads it as before', async () => {
    expect(await isLater(laterFor(12_345))).toBe(true); expect(await isLater(later())).toBe(true);
    expect(await isLater(new Response('{"error":{"code":"x","retry_after_ms":5}}', { status: 503 }))).toBe(false);
  });

  it('a time that is nonsense (negative · not a number · over a minute) is not trusted: no time (the ladder) · a minute at most', async () => {
    for (const bad of ['-5', '"soon"', 'null']) {
      const t0 = Date.now(); const plain = vi.fn(async () => (Date.now() - t0 < 900 ? new Response(`{"error":{"code":"later","retry_after_ms":${bad}}}`, { status: 503 }) : ok()));
      const p = carriedFetch(plain as never, () => null)('/api/conversations/c1'); await vi.advanceTimersByTimeAsync(1_100); expect((await p).status, bad).toBe(200);
    }
    const plain = vi.fn(async () => laterFor(3_600_000)); const p = carriedFetch(plain as never, () => null)('/api/conversations/c1');
    await vi.advanceTimersByTimeAsync(59_000); expect(plain).toHaveBeenCalledTimes(1); await vi.advanceTimersByTimeAsync(2_000); expect(plain.mock.calls.length, 'after one minute (not an hour) it asks again').toBeGreaterThan(1);
    await vi.advanceTimersByTimeAsync(LATER_PATIENCE_MS * 2); await p;
  });

  it('a write the road does not ask twice is sent at once even while the road waits, and what it says is learned', async () => {
    const plain = vi.fn(async () => laterFor(10_000)); const f = carriedFetch(plain as never, () => null);
    expect((await f('/api/stories', { method: 'POST' })).status).toBe(503); expect(plain).toHaveBeenCalledTimes(1);
    const read = f('/api/conversations/c1'); await vi.advanceTimersByTimeAsync(5_000); expect(plain, 'a read waits for the time the write learned').toHaveBeenCalledTimes(1);
    plain.mockImplementation(async () => ok()); await vi.advanceTimersByTimeAsync(5_500); expect((await read).status).toBe(200);
    expect((await f('/api/stories', { method: 'POST' })).status).toBe(200);
  });

  it('a write is asked again only where the server takes it once (message with its nonce · read mark · block answer); another write is asked ONCE — «later» may also mean «no answer came in time»', async () => {
    const count = async (url: string, method: string) => {
      const plain = vi.fn(async () => later());
      const p = carriedFetch(plain as never, () => null)(url, { method });
      await vi.advanceTimersByTimeAsync(LATER_PATIENCE_MS * 2);
      await p;
      return plain.mock.calls.length;
    };
    for (const [url, method] of [['/api/conversations/c1/messages', 'POST'], ['/api/conversations/c1/read', 'POST'], ['/api/conversations/c1/messages/m1/blocks/0/answer', 'POST']] as const) {
      const n = await count(url, method); expect(n, `${method} ${url}`).toBeGreaterThan(LATER_WAITS_MS.length); expect(n).toBeLessThanOrEqual(LATER_MAX + 1);
    }
    expect(await count('/api/stories', 'POST')).toBe(1);
    expect(await count('/api/stories/s1/comments', 'POST')).toBe(1);
    expect(await count('/api/conversations/c1/messages', 'DELETE')).toBe(1);
  });

  it('another 503, and a 502, are handed on at once', async () => {
    for (const res of [new Response('{"error":{"code":"x"}}', { status: 503 }), new Response('', { status: 503 }), new Response('{"error":{"code":"later"}}', { status: 502 })]) {
      const plain = vi.fn(async () => res);
      expect(await carriedFetch(plain as never, () => null)('/api/conversations/c1')).toBe(res);
      expect(plain).toHaveBeenCalledTimes(1);
    }
  });

  it('a page that gave the request up is not kept waiting, and nothing more is asked', async () => {
    const plain = vi.fn(async () => later());
    const ac = new AbortController();
    const p = carriedFetch(plain as never, () => null)('/api/conversations/c1', { signal: ac.signal });
    const said = expect(p).rejects.toBeDefined();
    await vi.advanceTimersByTimeAsync(100);
    ac.abort();
    await said;
    await vi.advanceTimersByTimeAsync(total);
    expect(plain).toHaveBeenCalledTimes(1);
  });
});
