import { describe, expect, it, vi } from 'vitest';
import { LATER_MAX, LATER_PATIENCE_MS, PIECE_BYTES, PIECE_WALL_MS, receiveFile, type Saver, type Sleep } from './attachment-pieces';

// story 5232 (100 MiB received on a second computer): a piece the main computer answers «later» is asked again, as the sending side does; any other failed answer still ends the file at once.

const SUM = 'a'.repeat(64);
const SIZE = PIECE_BYTES * 3 + 5; // four pieces
const bytes = Uint8Array.from({ length: SIZE }, (_, i) => (i * 7 + 3) % 251);
const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && Buffer.from(a).equals(Buffer.from(b));

const later = (ms?: number): Response => new Response(JSON.stringify({ error: { code: 'later', ...(ms === undefined ? {} : { retry_after_ms: ms }) } }), { status: 503 });
const pieceAnswer = (n: number): Response => new Response(JSON.stringify({ kind: 'piece', name: 'big.bin', content_type: 'application/octet-stream', size: SIZE, reason: null, n, of: 4, sum: n === 0 ? SUM : null, data_base64: b64(bytes.subarray(n * PIECE_BYTES, (n + 1) * PIECE_BYTES)) }), { status: 200 });

/** `trouble(n, times)` gives the answer of the `times`-th ask of piece n (1 = the first) in place of the true one, or null for the true one */
function mainComputer(trouble: (n: number, times: number) => Response | null) {
  const asked = new Map<number, number>(); const log: number[] = [];
  const fetchIt = vi.fn(async (url: string) => {
    const n = Number(new URL(url, 'http://x').searchParams.get('piece'));
    const times = (asked.get(n) ?? 0) + 1; asked.set(n, times); log.push(n);
    return trouble(n, times) ?? pieceAnswer(n);
  });
  return { fetchIt, asked, log };
}

function saver() {
  const got: Uint8Array[] = []; const log: string[] = [];
  const s: Saver = {
    begin: vi.fn(async () => { log.push('begin'); }),
    piece: vi.fn(async (_id, n, b) => { log.push(`piece ${n}`); got[n] = b; }),
    finish: vi.fn(async () => { log.push('finish'); return { ok: true, openable: true } as const; }),
    abort: vi.fn(async () => { log.push('abort'); }),
    open: vi.fn(async () => true),
    reveal: vi.fn(async () => undefined),
  };
  return { s, got, log };
}

/** the waits are recorded, never spent */
function sleeps() { const spent: number[] = []; const sleep: Sleep = async (ms) => { spent.push(ms); }; return { spent, sleep }; }

const run = (m: ReturnType<typeof mainComputer>, s: Saver, sleep: Sleep, signal?: AbortSignal) =>
  receiveFile({ fetchIt: m.fetchIt, conversationId: 'c1', messageId: 'm1', index: 0, saver: s, id: 'r1', signal, sleep });

/** a clock the test moves: every ask of the main computer takes `askMs` of it, every wait takes what it is told */
function clocked(askMs: number) {
  let t = 0;
  const sleep: Sleep = async (ms) => { t += ms; };
  const stamp = (fetchIt: (url: string) => Promise<Response>) => async (url: string) => { t += askMs; return fetchIt(url); };
  return { sleep, stamp, now: () => t, at: () => t };
}

describe('receiveFile · a piece answered «later» (story 5232)', () => {
  it('one piece answered «later» once is asked again after the time it names, and the whole file comes whole — the same bytes, the pieces in order', async () => {
    const m = mainComputer((n, times) => (n === 2 && times === 1 ? later(1500) : null));
    const sv = saver(); const w = sleeps();
    const r = await run(m, sv.s, w.sleep);
    expect(r).toMatchObject({ ok: true, name: 'big.bin', size: SIZE });
    expect(w.spent).toEqual([1500]);
    expect(m.log).toEqual([0, 1, 2, 2, 3]); // (that piece twice, the others once, never out of order)
    expect(same(Buffer.concat(sv.got), bytes)).toBe(true);
    expect(sv.log).toEqual(['begin', 'piece 0', 'piece 1', 'piece 2', 'piece 3', 'finish']); // (never told to drop what it holds)
  });

  it('the first piece answered «later» (before the app was begun) is asked again the same way', async () => {
    const m = mainComputer((n, times) => (n === 0 && times <= 2 ? later(10) : null));
    const sv = saver(); const w = sleeps();
    expect((await run(m, sv.s, w.sleep)).ok).toBe(true);
    expect(w.spent).toEqual([10, 10]);
    expect(m.log).toEqual([0, 0, 0, 1, 2, 3]);
  });

  it('a «later» that names no time is waited out on the sending side\'s ladder: 1, 2, 3, 5, 5 seconds', async () => {
    const m = mainComputer((n, times) => (n === 1 && times <= 5 ? later() : null));
    const w = sleeps();
    expect((await run(m, saver().s, w.sleep)).ok).toBe(true);
    expect(w.spent).toEqual([1000, 2000, 3000, 5000, 5000]);
  });

  it('a named time is cut at a minute, and a time that is not a number or is below zero falls back to the ladder', async () => {
    const m = mainComputer((n, times) => (n === 1 && times === 1 ? later(9_000_000_000) : n === 2 && times === 1 ? later(-5) : n === 3 && times === 1 ? new Response(JSON.stringify({ error: { code: 'later', retry_after_ms: 'soon' } }), { status: 503 }) : null));
    const w = sleeps();
    expect((await run(m, saver().s, w.sleep)).ok).toBe(true);
    expect(w.spent).toEqual([60_000, 1000, 1000]);
  });

  it('a piece that is always «later» ends the file after LATER_MAX waits — not for ever — and the app is told to drop what it holds', async () => {
    const m = mainComputer((n) => (n === 1 ? later(1000) : null));
    const sv = saver(); const w = sleeps();
    expect(await run(m, sv.s, w.sleep)).toEqual({ ok: false, why: 'failed' });
    expect(w.spent).toHaveLength(LATER_MAX);
    expect(m.asked.get(1)).toBe(LATER_MAX + 1);
    expect(m.asked.has(2)).toBe(false);
    expect(sv.log.at(-1)).toBe('abort');
    expect(sv.s.finish).not.toHaveBeenCalled();
  });

  it('a «later» with no time at all — the body the second computer\'s app sends (LATER_BODY in the app repository, read by carried-fetch.ts too) — is waited for longer than a whole minute before the file is given up, and still inside LATER_PATIENCE_MS', async () => {
    const m = mainComputer((n) => (n === 1 ? new Response('{"error":{"code":"later"}}', { status: 503 }) : null));
    const w = sleeps();
    expect((await run(m, saver().s, w.sleep)).ok).toBe(false);
    const total = w.spent.reduce((a, b) => a + b, 0);
    expect(w.spent).toHaveLength(LATER_MAX);
    expect(total).toBeGreaterThanOrEqual(60_000);
    expect(total).toBeLessThanOrEqual(LATER_PATIENCE_MS);
  });

  it('two retry layers on one another are cut by the real time of the piece: asks that each take 11 s (what carriedFetch spends before it hands a «later» on) make the file give up inside PIECE_WALL_MS, long before the count or the waiting would', async () => {
    const c = clocked(11_000);
    const m = mainComputer((n) => (n === 1 ? later() : null));
    const sv = saver();
    const r = await receiveFile({ fetchIt: c.stamp(m.fetchIt), conversationId: 'c1', messageId: 'm1', index: 0, saver: sv.s, id: 'r1', sleep: c.sleep, now: c.now });
    expect(r).toEqual({ ok: false, why: 'failed' });
    expect(m.asked.get(1)).toBeLessThan(LATER_MAX + 1); // (not the count that ended it)
    expect(m.asked.get(1)).toBeGreaterThan(5);
    expect(c.at()).toBeLessThanOrEqual(PIECE_WALL_MS + 11_000); // (the last ask began inside the wall)
    expect(c.at()).toBeGreaterThan(PIECE_WALL_MS - 20_000);
    expect(sv.log.at(-1)).toBe('abort');
  });

  it('a clock that gives no number never opens the wall: the first «later» of a piece ends the file, no wait', async () => {
    const m = mainComputer((n) => (n === 1 ? later() : null));
    const w = sleeps();
    const r = await receiveFile({ fetchIt: m.fetchIt, conversationId: 'c1', messageId: 'm1', index: 0, saver: saver().s, id: 'r1', sleep: w.sleep, now: () => Number.NaN });
    expect(r).toEqual({ ok: false, why: 'failed' });
    expect(w.spent).toEqual([]);
    expect(m.asked.get(1)).toBe(1);
  });

  it('the real-time wall is per piece: a file whose every piece needs minutes in all still comes whole when no single piece passes the wall', async () => {
    const c = clocked(60_000);
    const m = mainComputer((_n, times) => (times <= 2 ? later() : null)); // (each piece: two «later», then the piece — 183 s a piece by this clock, 732 s the file)
    const sv = saver();
    const r = await receiveFile({ fetchIt: c.stamp(m.fetchIt), conversationId: 'c1', messageId: 'm1', index: 0, saver: sv.s, id: 'r1', sleep: c.sleep, now: c.now });
    expect(r.ok).toBe(true);
    expect(c.at()).toBeGreaterThan(PIECE_WALL_MS * 3);
    expect(same(Buffer.concat(sv.got), bytes)).toBe(true);
  });

  it('a piece that names long waits ends the file when the waiting would pass LATER_PATIENCE_MS, even before LATER_MAX answers', async () => {
    const each = 40_000;
    expect(each * 2).toBeLessThanOrEqual(LATER_PATIENCE_MS);
    expect(each * 3).toBeGreaterThan(LATER_PATIENCE_MS);
    const m = mainComputer((n) => (n === 1 ? later(each) : null));
    const w = sleeps();
    expect((await run(m, saver().s, w.sleep)).ok).toBe(false);
    expect(w.spent).toEqual([each, each]);
    expect(m.asked.get(1)).toBe(3);
  });

  it('the count of waits is per piece: a later piece gets its own patience after an earlier one used some', async () => {
    const m = mainComputer((n, times) => (n === 1 || n === 2) && times <= LATER_MAX ? later(1000) : null);
    const w = sleeps();
    expect((await run(m, saver().s, w.sleep)).ok).toBe(true);
    expect(w.spent).toHaveLength(LATER_MAX * 2);
  });

  it('a bare 503 with no body (the main computer\'s door refusing the answer) ends the file at once: no wait, one ask of that piece', async () => {
    const m = mainComputer((n) => (n === 2 ? new Response(null, { status: 503 }) : null));
    const sv = saver(); const w = sleeps();
    expect(await run(m, sv.s, w.sleep)).toEqual({ ok: false, why: 'failed' });
    expect(w.spent).toEqual([]);
    expect(m.asked.get(2)).toBe(1);
    expect(sv.log.at(-1)).toBe('abort');
  });

  it.each([
    ['a 503 that says another word', () => new Response(JSON.stringify({ error: { code: 'busy', retry_after_ms: 5 } }), { status: 503 })],
    ['a 503 whose body is not JSON', () => new Response('please wait', { status: 503 })],
    ['a 503 with «later» outside `error`', () => new Response(JSON.stringify({ code: 'later', retry_after_ms: 5 }), { status: 503 })],
    ['a 500 that says «later»', () => new Response(JSON.stringify({ error: { code: 'later', retry_after_ms: 5 } }), { status: 500 })],
    ['a 429 that says «later»', () => new Response(JSON.stringify({ error: { code: 'later', retry_after_ms: 5 } }), { status: 429 })],
    ['a 404', () => new Response(JSON.stringify({ error: { code: 'not_found' } }), { status: 404 })],
  ])('%s ends the file at once, without a wait', async (_name, answer) => {
    const m = mainComputer((n) => (n === 1 ? answer() : null));
    const w = sleeps();
    expect(await run(m, saver().s, w.sleep)).toEqual({ ok: false, why: 'failed' });
    expect(w.spent).toEqual([]);
    expect(m.asked.get(1)).toBe(1);
  });

  it('a person who leaves while a piece is waited for stops it: nothing more is asked, the app is told to drop what it holds', async () => {
    const ctl = new AbortController();
    const m = mainComputer((n, times) => (n === 1 && times === 1 ? later(1000) : null));
    const sv = saver();
    const leave: Sleep = async () => { ctl.abort(); };
    expect(await run(m, sv.s, leave, ctl.signal)).toEqual({ ok: false, why: 'failed' });
    expect(m.asked.get(1)).toBe(1);
    expect(m.asked.has(2)).toBe(false);
    expect(sv.log.at(-1)).toBe('abort');
  });

  it('the real wait is cut short when the person leaves (no sleep given: the timer itself)', async () => {
    vi.useFakeTimers();
    try {
      const ctl = new AbortController();
      const m = mainComputer((n) => (n === 1 ? later(60_000) : null));
      const sv = saver();
      const done = receiveFile({ fetchIt: m.fetchIt, conversationId: 'c1', messageId: 'm1', index: 0, saver: sv.s, id: 'r1', signal: ctl.signal });
      let settled = false; void done.then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(1000);
      expect(m.asked.get(1)).toBe(1); // (still waiting: the wait is 60 s and one second has passed)
      expect(settled).toBe(false);
      ctl.abort();
      expect(await done).toEqual({ ok: false, why: 'failed' });
      expect(m.asked.get(1)).toBe(1);
    } finally { vi.useRealTimers(); }
  });

  it('the real wait comes back after the time it was told (no sleep given: the timer itself)', async () => {
    vi.useFakeTimers();
    try {
      const m = mainComputer((n, times) => (n === 1 && times === 1 ? later(2500) : null));
      const sv = saver();
      const done = receiveFile({ fetchIt: m.fetchIt, conversationId: 'c1', messageId: 'm1', index: 0, saver: sv.s, id: 'r1' });
      await vi.advanceTimersByTimeAsync(2400);
      expect(m.asked.get(1)).toBe(1);
      await vi.advanceTimersByTimeAsync(200);
      expect((await done).ok).toBe(true);
      expect(m.asked.get(1)).toBe(2);
    } finally { vi.useRealTimers(); }
  });
});
