// story 5215 — how the second computer's page answers «give me a link for this picture»: it reads the small picture from the main computer and hands back a `blob:` address of it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pictureAddress } from '@/lib/picture-address';
import { carriedFetch, LATER_PATIENCE_MS } from './carried-fetch';
import { KEPT, NOT_SHOWN_HERE, pictureLinks, READ_MS } from './pictures';

const ROOM = '11111111-1111-4111-8111-111111111111';
const id = (n: number) => `22222222-2222-4222-8222-${String(n).padStart(12, '0')}`;
const at = (n: number, i = 0) => pictureAddress(ROOM, id(n), i);
const ask = (address: string) => `/api/attachments/sign?${new URLSearchParams({ path: address, conversation_id: ROOM }).toString()}`;
const BYTES = [0xff, 0xd8, 0x00, 0x80, 0x7f];
const picture = (more: object = {}) => new Response(JSON.stringify({ kind: 'image', content_type: 'image/jpeg', data_base64: btoa(String.fromCharCode(...BYTES)), ...more }), { status: 200 });
const link = async (res: Response | Promise<Response> | null) => ((await (await res)!.json()) as { data: { url: string } | null }).data?.url;

let made: Blob[]; let revoked: string[];
beforeEach(() => {
  made = []; revoked = [];
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => { made.push(b); return `blob:${made.length}`; }, revokeObjectURL: (u: string) => { revoked.push(u); } }));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('a picture on the second computer', () => {
  it('⭐is read by its message, and the link is the picture itself', async () => {
    const read = vi.fn(async () => picture());
    const res = await pictureLinks(read)(ask(at(1, 2)));
    expect(read.mock.calls).toEqual([[`/api/conversations/${ROOM}/messages/${id(1)}/attachments/2/content`, expect.any(AbortSignal)]]);
    expect([res!.status, await link(res)]).toEqual([200, 'blob:1']);
    expect([made[0]!.type, [...new Uint8Array(await made[0]!.arrayBuffer())]]).toEqual(['image/jpeg', BYTES]);
  });

  it('⭐the same picture is read once (the large view opens what the message shows)', async () => {
    const read = vi.fn(async () => picture());
    const links = pictureLinks(read);
    expect([await link(links(ask(at(1)))), await link(links(ask(at(1)))), await link(links(ask(at(1, 1))))]).toEqual(['blob:1', 'blob:1', 'blob:2']);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('⭐a picture that never comes is given up and cut, and the next one is read; if it comes after all, nothing is kept of it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const signals: AbortSignal[] = []; let late!: (r: Response) => void;
      const links = pictureLinks((_, signal) => { signals.push(signal); return signals.length === 1 ? new Promise<Response>((ok) => { late = ok; }) : Promise.resolve(picture()); });
      const first = links(ask(at(1)))!; const second = links(ask(at(2)))!;
      await vi.advanceTimersByTimeAsync(READ_MS - 1); expect(signals).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1); expect([(await first).status, signals[0]!.aborted, await link(second), signals[1]!.aborted]).toEqual([504, true, 'blob:1', false]);
      late(picture()); await vi.advanceTimersByTimeAsync(0); expect(made).toHaveLength(1); expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
  it('⭐5268 a picture that meets the app\'s limit is read BY ITSELF when the named time is over — no «load again» button is needed (the sign answer is a link, not the 503 the picture component would show)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const t0 = Date.now(); const calls: number[] = [];
      const plain = vi.fn(async () => { calls.push(Date.now() - t0); return Date.now() - t0 < 40_000 ? new Response('{"error":{"code":"later","retry_after_ms":40000}}', { status: 503 }) : picture(); });
      const links = pictureLinks((address, signal) => carriedFetch(plain as never, () => null)(address, { signal }));
      const one = links(ask(at(1)))!; await vi.advanceTimersByTimeAsync(39_000); expect(plain, 'nothing is asked while the limit lasts').toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1_500); const res = await one;
      expect([res.status, await link(res)], 'the link comes (the picture was not given up as failed)').toEqual([200, 'blob:1']); expect(plain).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });
  it('⭐5268 a picture is given up LATER than the whole patience of the carried fetch (a minute of the app\'s limit), so a picture that waits for the limit is not cut off while it waits', () => {
    expect(READ_MS).toBeGreaterThan(LATER_PATIENCE_MS + 5_000);
  });
  it('⭐the page\'s own fetch is cut with it', async () => {
    let seen: AbortSignal | null | undefined; const f = carriedFetch(((_: string, init?: RequestInit) => { seen = init?.signal; return Promise.resolve(picture()); }) as typeof window.fetch, () => null);
    await f(ask(at(1))); expect(seen).toBeInstanceOf(AbortSignal);
  });

  it('⭐one at a time: the next picture is not asked for until the one before is here, and a failed one does not hold the rest', async () => {
    const waiting: Array<(r: Response | Error) => void> = [];
    const read = vi.fn(() => new Promise<Response>((ok, no) => { waiting.push((r) => (r instanceof Error ? no(r) : ok(r))); }));
    const links = pictureLinks(read);
    const all = [links(ask(at(1)))!, links(ask(at(2)))!, links(ask(at(3)))!];
    const first = all[0]!.catch((e: Error) => e.message);
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    waiting[0]!(new Error('line gone'));
    expect(await first).toBe('line gone');
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    waiting[1]!(new Response('{}', { status: 503 }));
    expect((await all[1]!).status).toBe(503);
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(3));
    waiting[2]!(picture());
    expect(await link(all[2]!)).toBe('blob:1');
  });

  it(`the oldest beyond ${KEPT} is let go, one looked at again is not`, async () => {
    const read = vi.fn(async () => picture());
    const links = pictureLinks(read);
    for (let n = 0; n < KEPT; n += 1) await links(ask(at(n)));
    expect(revoked).toEqual([]);
    await links(ask(at(0))); // looked at again
    await links(ask(at(KEPT)));
    expect(revoked).toEqual(['blob:2']);
    expect(read).toHaveBeenCalledTimes(KEPT + 1);
  });

  it('⭐one the main computer cannot make small (HEIC, SVG, too large) has an answer of its own: asking again would not help', async () => {
    for (const more of [{ kind: 'meta', reason: 'unreadable', data_base64: null }, { kind: 'meta', reason: 'too_large', data_base64: null }, { kind: 'text' }]) expect((await pictureLinks(async () => picture(more))(ask(at(1))))!.status).toBe(NOT_SHOWN_HERE);
    expect(made).toEqual([]);
  });

  it('⭐what is not a picture is not made into one · a refusal is handed on as it is', async () => {
    for (const more of [{ kind: 'meta', reason: 'unknown_size', data_base64: null }, { kind: 7 }, { content_type: 'image/svg+xml' }, { content_type: 'text/html' }, { data_base64: 7 }]) {
      expect((await pictureLinks(async () => picture(more))(ask(at(1))))!.status).toBe(404);
    }
    for (const status of [403, 404, 503]) expect((await pictureLinks(async () => new Response('x', { status }))(ask(at(1))))!.status).toBe(status);
    expect(made).toEqual([]);
  });

  it('⭐a place in storage, or any other address, is not asked for', async () => {
    const read = vi.fn(async () => picture());
    for (const bad of ['org/a/chat/b/x.png', 'https://files.invalid/a.png', '/api/me', `${at(1)}?x=1`, at(1).replace('/content', ''), `/api/conversations/${ROOM}/messages/temp-1/attachments/0/content`, '']) {
      expect((await pictureLinks(read)(ask(bad)))!.status).toBe(404);
    }
    expect(read).not.toHaveBeenCalled();
    expect(pictureLinks(read)('/api/conversations')).toBeNull();
  });
});

it('⭐the page\'s fetch answers it, and never sends the question itself', async () => {
  const plain = vi.fn(async () => picture());
  const res = await carriedFetch(plain as never, () => 'p1')(ask(at(1)));
  expect(await link(res)).toBe('blob:1');
  expect(plain.mock.calls.map((c) => (c as unknown[])[0])).toEqual([at(1)]);
});
