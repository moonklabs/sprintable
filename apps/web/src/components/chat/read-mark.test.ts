// story 5215 — the read mark: sent once for each point, again (spaced out, a limited number of times) when it did not arrive, and never because somebody scrolls
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createReadMark, REST_MS, RETRY_AFTER_MS } from './read-mark';

const A = '2026-12-22T00:01:00Z'; const B = '2026-12-22T00:02:00Z';
const ALL = RETRY_AFTER_MS.reduce((a, b) => a + b, 0);
const answer = (status: number) => ({ ok: status < 300, status });
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('[SID:5215] the read mark', () => {
  it('a point that arrived is sent once, however often it is asked for', async () => {
    const send = vi.fn(async () => answer(200)); const m = createReadMark(send);
    for (let i = 0; i < 20; i++) { m.mark(A); await pass(500); }
    await pass(ALL + REST_MS * 2);
    m.mark('2026-12-22T00:00:00Z'); // an older line scrolled into view
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each([401, 408, 429, 500, 503])('a %i answer is sent again until it arrives', async (status) => {
    const send = vi.fn(async () => answer(status)); send.mockImplementationOnce(async () => answer(status)).mockImplementationOnce(async () => answer(status)).mockImplementation(async () => answer(200));
    const m = createReadMark(send); m.mark(A); await pass(0);
    expect(send).toHaveBeenCalledTimes(1);
    await pass(RETRY_AFTER_MS[0] - 1); expect(send).toHaveBeenCalledTimes(1);
    await pass(1); expect(send).toHaveBeenCalledTimes(2);
    await pass(RETRY_AFTER_MS[1]); expect(send).toHaveBeenCalledTimes(3);
    await pass(ALL * 3); expect(send).toHaveBeenCalledTimes(3);
  });

  it.each([400, 403, 404, 422])('a refusal (%i) is not sent again', async (status) => {
    const send = vi.fn(async () => answer(status)); const m = createReadMark(send); m.mark(A); await pass(ALL * 3); m.mark(A); await pass(0);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('⭐ scrolling while it fails adds no request: the first and the three after it, then nothing', async () => {
    const send = vi.fn(async (): Promise<{ ok: boolean; status: number }> => { throw new TypeError('Failed to fetch'); }); const m = createReadMark(send);
    for (let ms = 0; ms < ALL + REST_MS - 1_000; ms += 100) { m.mark(A); await pass(100); }
    expect(send).toHaveBeenCalledTimes(1 + RETRY_AFTER_MS.length);
  });

  it('after the rest, asking again starts one more round (the line was away for a while)', async () => {
    const send = vi.fn(async () => answer(503)); const m = createReadMark(send); m.mark(A); await pass(ALL + REST_MS);
    expect(send).toHaveBeenCalledTimes(4);
    send.mockImplementation(async () => answer(200)); m.mark(A); await pass(0);
    expect(send).toHaveBeenCalledTimes(5);
    m.mark(A); await pass(ALL + REST_MS * 2); m.mark(A); await pass(0);
    expect(send).toHaveBeenCalledTimes(5);
  });

  it('a newer point goes at once and takes the place of the one that waits', async () => {
    const send = vi.fn(async (upTo: string) => answer(upTo === A ? 503 : 200)); const m = createReadMark(send);
    m.mark(A); await pass(500); m.mark(B); await pass(ALL * 3);
    expect(send.mock.calls.map((c) => c[0])).toEqual([A, B]);
  });

  it('an older answer that fails after a newer point was sent is let go', async () => {
    let failA: (() => void) | undefined; const send = vi.fn((upTo: string) => (upTo === A ? new Promise<{ ok: boolean; status: number }>((r) => { failA = () => r(answer(503)); }) : Promise.resolve(answer(200))));
    const m = createReadMark(send); m.mark(A); m.mark(B); await pass(0); failA!(); await pass(ALL * 3);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('an older line scrolled into view after the rest starts no new round', async () => {
    const send = vi.fn(async () => answer(503)); const m = createReadMark(send); m.mark(B); await pass(ALL + REST_MS * 2); m.mark(A); await pass(ALL);
    expect(send).toHaveBeenCalledTimes(4);
  });

  it('moments are compared, not letters: the same one written otherwise is not newer in time, a newer one in another zone is, and two in one millisecond are told apart', async () => {
    const send = vi.fn(async () => answer(200)); const m = createReadMark(send);
    m.mark('2026-12-22T00:00:00+02:00'); m.mark('2026-12-21T23:30:00Z'); // (the second is an hour and a half later)
    expect(send).toHaveBeenCalledTimes(2);
    m.mark('2026-12-22T01:00:00+02:00'); // (23:00Z: earlier, although its letters are later)
    expect(send).toHaveBeenCalledTimes(2);
    m.mark('2026-12-22T05:00:00.123456+00:00'); m.mark('2026-12-22T05:00:00.123789+00:00'); m.mark('2026-12-22T05:00:00.123456+00:00');
    expect(send).toHaveBeenCalledTimes(4);
  });

  it.each(['while it waits', 'while the answer is on its way'])('what had not arrived when the screen went away (%s) is sent when it is back, without being asked for again', async (when) => {
    let late: (() => void) | undefined; let ok = false;
    const send = vi.fn(() => (when === 'while it waits' || ok ? Promise.resolve(answer(ok ? 200 : 503)) : new Promise<{ ok: boolean; status: number }>((r) => { late = () => r(answer(503)); })));
    const m = createReadMark(send); m.mark(A); await pass(100); m.stop(); late?.(); await pass(ALL * 2); expect(send).toHaveBeenCalledTimes(1);
    ok = true; m.start(); await pass(0); expect(send.mock.calls).toEqual([[A], [A]]);
    m.stop(); m.start(); m.mark(A); await pass(ALL * 2); expect(send).toHaveBeenCalledTimes(2);
  });

  it('nothing is sent after the screen is gone — not the waiting one, not one whose answer comes late; it works again when the screen is back', async () => {
    let late: (() => void) | undefined; const send = vi.fn((upTo: string) => (upTo === B ? new Promise<{ ok: boolean; status: number }>((r) => { late = () => r(answer(503)); }) : Promise.resolve(answer(503))));
    const m = createReadMark(send); m.mark(A); await pass(100); m.stop(); await pass(ALL); expect(send).toHaveBeenCalledTimes(1);
    m.start(); m.mark(B); await pass(0); m.stop(); late!(); await pass(ALL); m.mark('2026-12-22T00:03:00Z'); await pass(0);
    expect(send.mock.calls.map((c) => c[0])).toEqual([A, A, B]); // (the one that was owed, then the newer one — and nothing after the second stop)
  });
});
