// story 5215 — what the bundle's fetch adds: the paired project on the list, and a bounded «ask again» for the app's 503 «later».
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { carriedFetch, LATER_WAITS_MS, withPairedProject } from './carried-fetch';

const later = () => new Response('{"error":{"code":"later"}}', { status: 503 });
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

  it('gives up after the last wait and hands the 503 on (the screen shows its own «try again»)', async () => {
    const plain = vi.fn(async () => later());
    const p = carriedFetch(plain as never, () => null)('/api/conversations/c1');
    await vi.advanceTimersByTimeAsync(total * 3);
    expect((await p).status).toBe(503);
    expect(plain).toHaveBeenCalledTimes(LATER_WAITS_MS.length + 1);
  });

  it('a write is asked again only where the server takes it once (message with its nonce · read mark · block answer); another write is asked ONCE — «later» may also mean «no answer came in time»', async () => {
    const count = async (url: string, method: string) => {
      const plain = vi.fn(async () => later());
      const p = carriedFetch(plain as never, () => null)(url, { method });
      await vi.advanceTimersByTimeAsync(total * 2);
      await p;
      return plain.mock.calls.length;
    };
    const all = LATER_WAITS_MS.length + 1;
    expect(await count('/api/conversations/c1/messages', 'POST')).toBe(all);
    expect(await count('/api/conversations/c1/read', 'POST')).toBe(all);
    expect(await count('/api/conversations/c1/messages/m1/blocks/0/answer', 'POST')).toBe(all);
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
