// story 5236 — the page's door to the clipboard's wipe (clip-door.ts): what the page sends and what it learns.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CLIP_PREFIX, createClipDoor, probeClipDoor, sha256Hex } from './clip-door';

const KEY = 'sk-test-clip-door-0123456789';
const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');
type Seen = { url: string; method: string; body: string | null };
const room = (answer: (s: Seen) => Response | Promise<Response>) => {
  const seen: Seen[] = [];
  const ask = async (url: string, init?: { method?: string; body?: BodyInit }): Promise<Response> => { const s = { url, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? init.body : null }; seen.push(s); return answer(s); };
  return { seen, ask };
};

describe('the clipboard door (page side)', () => {
  it('⭐ sha256Hex is the standard digest (64 lowercase hex letters) — the app compares the same digest', async () => {
    expect(await sha256Hex(KEY)).toBe(sha(KEY)); expect(await sha256Hex('')).toBe(sha('')); expect(await sha256Hex('한글 ✓')).toBe(sha('한글 ✓'));
  });
  it('⭐ a wipe names ONLY the digest: POST to the door, the body is 64 hex letters, never the text; true only on an answer {"wiped":true}', async () => {
    const r = room(() => new Response('{"wiped":true}', { status: 200 })); const door = createClipDoor(r.ask);
    expect(await door.wipeIfSame(KEY)).toBe(true);
    expect(r.seen).toEqual([{ url: `${CLIP_PREFIX}wipe`, method: 'POST', body: sha(KEY) }]);
    expect(JSON.stringify(r.seen)).not.toContain(KEY);
    for (const body of ['{"wiped":false}', '{}', '{"wiped":"true"}', '{"wiped":1}']) expect(await createClipDoor(room(() => new Response(body, { status: 200 })).ask).wipeIfSame(KEY), body).toBe(false);
  });
  it('an answer that is not 200 is «no usable answer» (it rejects, so the caller may ask once more)', async () => {
    for (const status of [403, 404, 500, 503, 204]) await expect(createClipDoor(room(() => new Response(null, { status })).ask).wipeIfSame(KEY), String(status)).rejects.toThrow();
  });
  it('the probe: a door only when ping answers 204; a window without a door (403), another answer or a thrown request is none', async () => {
    const yes = room(() => new Response(null, { status: 204 })); expect(await probeClipDoor(yes.ask)).not.toBeNull(); expect(yes.seen).toEqual([{ url: `${CLIP_PREFIX}ping`, method: 'GET', body: null }]);
    for (const status of [403, 404, 200, 500]) expect(await probeClipDoor(room(() => new Response(null, { status })).ask), String(status)).toBeNull();
    expect(await probeClipDoor(async () => { throw new Error('offline'); })).toBeNull();
  });
  it('⭐ the probe is bounded: an app that never answers the ping is «no door» after the limit (it does not hang), and an answer that comes after the limit does not count', async () => {
    const t0 = Date.now();
    expect(await probeClipDoor(() => new Promise<Response>(() => undefined), 30)).toBeNull();
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(await probeClipDoor(() => new Promise<Response>((res) => setTimeout(() => res(new Response(null, { status: 204 })), 120)), 30)).toBeNull();
    expect(await probeClipDoor(() => new Promise<Response>((res) => setTimeout(() => res(new Response(null, { status: 204 })), 5)), 500)).not.toBeNull();
  });
});
