import { describe, expect, it, vi } from 'vitest';
import { createFetchSaver, probeFileSaver } from './fetch-saver';

const calls = () => {
  const log: { url: string; method?: string; type?: string; body?: unknown }[] = [];
  const answer = { current: new Response(null, { status: 204 }) };
  const ask = vi.fn(async (url: string, init?: { method?: string; body?: BodyInit; headers?: Record<string, string> }) => { log.push({ url, method: init?.method, type: init?.headers?.['content-type'], body: init?.body }); return answer.current.clone(); });
  return { ask, log, answer };
};
const FILE = { name: '회의록 12월.pdf', contentType: 'application/pdf', size: 3, of: 1, sum: 'a'.repeat(64) };

describe('the saver over the page\'s own scheme (story 5232 C)', () => {
  it('⭐ every call is one POST to the closed list of addresses, with the id and the piece number in the query and the bytes as the body', async () => {
    const { ask, log } = calls(); const s = createFetchSaver(ask as never); const bytes = new Uint8Array([1, 2, 3]);
    await s.begin('id-1', FILE); await s.piece('id-1', 4, bytes); await s.abort('id-1'); await s.reveal('id-1');
    expect(log.map((l) => `${l.method} ${l.url}`)).toEqual(['POST /__sprintable-files/begin?id=id-1', 'POST /__sprintable-files/piece?id=id-1&n=4', 'POST /__sprintable-files/abort?id=id-1', 'POST /__sprintable-files/reveal?id=id-1']);
    expect(JSON.parse(log[0]!.body as string)).toEqual(FILE); expect(log[0]!.type).toBe('application/json'); expect(log[1]!.body).toBe(bytes); expect(log[1]!.type).toBe('application/octet-stream');
  });
  it('⭐ an id with a «&» or a space cannot add a key to the address of the door', async () => {
    const { ask, log } = calls(); const s = createFetchSaver(ask as never);
    await s.abort('a b&n=9#x'); expect(log[0]!.url).toBe('/__sprintable-files/abort?id=a%20b%26n%3D9%23x');
  });
  it('⭐ the default asker sends no credentials and keeps nothing in a cache', async () => {
    const seen: RequestInit[] = []; vi.stubGlobal('fetch', vi.fn(async (_u: string, init: RequestInit) => { seen.push(init); return new Response(null, { status: 204 }); }));
    try { await probeFileSaver(); expect(seen[0]).toMatchObject({ credentials: 'omit', cache: 'no-store' }); } finally { vi.unstubAllGlobals(); }
  });
  it('a refused begin or piece throws (the page stops and tells the app to drop the file)', async () => {
    const { ask, answer } = calls(); const s = createFetchSaver(ask as never); answer.current = new Response(null, { status: 409 });
    await expect(s.begin('i', FILE)).rejects.toThrow(); await expect(s.piece('i', 0, new Uint8Array(1))).rejects.toThrow();
  });
  it('⭐ finish says what the app says: openable, bad_sum, or failed for anything else (also a refused call)', async () => {
    const { ask, answer } = calls(); const s = createFetchSaver(ask as never);
    answer.current = Response.json({ ok: true, openable: true }); expect(await s.finish('i')).toEqual({ ok: true, openable: true });
    answer.current = Response.json({ ok: true, openable: 'yes' }); expect(await s.finish('i')).toEqual({ ok: true, openable: false });
    answer.current = Response.json({ ok: false, why: 'bad_sum' }); expect(await s.finish('i')).toEqual({ ok: false, why: 'bad_sum' });
    answer.current = Response.json({ ok: false, why: 'whatever' }); expect(await s.finish('i')).toEqual({ ok: false, why: 'failed' });
    answer.current = new Response(null, { status: 403 }); expect(await s.finish('i')).toEqual({ ok: false, why: 'failed' });
  });
  it('open is true only when the app says so', async () => {
    const { ask, answer } = calls(); const s = createFetchSaver(ask as never);
    answer.current = Response.json({ ok: true }); expect(await s.open('i')).toBe(true); answer.current = Response.json({ ok: false }); expect(await s.open('i')).toBe(false); answer.current = new Response(null, { status: 404 }); expect(await s.open('i')).toBe(false);
  });
  it('⭐ the page has a saver only when the app answers the ping with 204', async () => {
    const yes = calls(); expect(await probeFileSaver(yes.ask as never)).not.toBeNull(); expect(yes.log[0]!.url).toBe('/__sprintable-files/ping');
    const no = calls(); no.answer.current = new Response(null, { status: 403 }); expect(await probeFileSaver(no.ask as never)).toBeNull();
    expect(await probeFileSaver((async () => { throw new Error('offline'); }) as never)).toBeNull();
    const odd = calls(); odd.answer.current = new Response('x', { status: 200 }); expect(await probeFileSaver(odd.ask as never)).toBeNull();
  });
});
