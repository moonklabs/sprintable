import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EVENT_STREAM_END_GRACE_MS, frameBoundBody } from './frame-bound-body';

// story 5153 · ② B4 — how the event stream ENDS. The numbers are written as literals (cap 55 000 ms in the route, the grace 2 000 ms here): a number that moves needs a reason in this file.
const te = new TextEncoder();
const td = new TextDecoder();

/** an upstream we drive by hand: push text, close it, fail it; `cancelled` says whether the wrapper let it go */
function upstream() {
  let c!: ReadableStreamDefaultController<Uint8Array>;
  const state = { cancelled: false };
  const body = new ReadableStream<Uint8Array>({ start(x) { c = x; }, cancel() { state.cancelled = true; } });
  return { body, state, push: (s: string) => c.enqueue(te.encode(s)), close: () => c.close(), fail: (e: unknown) => c.error(e) };
}
/** reads the wrapped body in the background: what came, and how it ended */
function collect(r: ReadableStream<Uint8Array>) {
  const seen = { text: '', end: 'open' as 'open' | 'clean' | `error:${string}` };
  const reader = r.getReader();
  void (async () => {
    try { for (;;) { const x = await reader.read(); if (x.done) { seen.end = 'clean'; return; } seen.text += td.decode(x.value, { stream: true }); } }
    catch (e) { seen.end = `error:${(e as Error).message}`; }
  })();
  return seen;
}
const settle = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); };

describe('frameBoundBody — the end of the event stream', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('the grace is 2 000 ms (the door ends a stream at 58 000 ms and the cap is 55 000 ms: the cap and the grace fit inside)', () => {
    expect(EVENT_STREAM_END_GRACE_MS).toBe(2_000);
    expect(55_000 + EVENT_STREAM_END_GRACE_MS).toBeLessThan(58_000);
  });

  it('the cap comes on a frame boundary: the stream is CLOSED (clean) at once and the upstream is let go', async () => {
    const up = upstream(); const abort = vi.fn();
    const seen = collect(frameBoundBody(up.body, { capMs: 1_000, graceMs: 2_000, abort }));
    up.push('data: one\n\n:hb\n\n'); await settle(10);
    expect(seen.end).toBe('open');
    await settle(1_000);
    expect(seen.end).toBe('clean'); expect(seen.text).toBe('data: one\n\n:hb\n\n');
    expect(up.state.cancelled).toBe(true); expect(abort).toHaveBeenCalledTimes(1);
  });

  it('the cap comes in the MIDDLE of a frame: it waits for the frame to finish (the next blank line), then closes — no error', async () => {
    const up = upstream(); const abort = vi.fn();
    const seen = collect(frameBoundBody(up.body, { capMs: 1_000, graceMs: 2_000, abort }));
    up.push('data: one\n\ndata: par'); await settle(1_000);
    expect(seen.end).toBe('open'); expect(abort).not.toHaveBeenCalled();
    await settle(900); up.push('t\n'); await settle(10);
    expect(seen.end).toBe('open'); // a line is finished but the frame is not (no blank line yet)
    up.push('\n'); await settle(10);
    expect(seen.end).toBe('clean'); expect(seen.text).toBe('data: one\n\ndata: part\n\n');
    expect(up.state.cancelled).toBe(true);
  });

  it('the cap comes in the middle of a frame and it does NOT finish in the grace: the stream ends with an ERROR at cap + 2 000 ms (1 999 ms is still waiting)', async () => {
    const up = upstream();
    const seen = collect(frameBoundBody(up.body, { capMs: 1_000, graceMs: 2_000, abort: vi.fn() }));
    up.push('data: par'); await settle(1_000 + 1_999);
    expect(seen.end).toBe('open');
    await settle(1);
    expect(seen.end.startsWith('error:')).toBe(true); expect(seen.text).toBe('data: par');
    expect(up.state.cancelled).toBe(true);
  });

  it('CRLF line ends count: a blank line is CR LF CR LF', async () => {
    const up = upstream();
    const seen = collect(frameBoundBody(up.body, { capMs: 1_000, graceMs: 2_000, abort: vi.fn() }));
    up.push('data: one\r\n'); await settle(1_000);
    expect(seen.end).toBe('open');
    up.push('\r\n'); await settle(10);
    expect(seen.end).toBe('clean');
  });

  it('the upstream\'s own error stays an error (a socket that broke is not a planned end), before and after the cap', async () => {
    const up = upstream();
    const seen = collect(frameBoundBody(up.body, { capMs: 1_000, graceMs: 2_000, abort: vi.fn() }));
    up.push('data: one\n\n'); await settle(10);
    up.fail(new TypeError('terminated')); await settle(10);
    expect(seen.end).toBe('error:terminated');
  });

  it('the upstream\'s own clean close is handed on as it is (the receiving side judges a half frame itself)', async () => {
    const up = upstream();
    const seen = collect(frameBoundBody(up.body, { capMs: 50_000, graceMs: 2_000, abort: vi.fn() }));
    up.push('data: par'); await settle(10); up.close(); await settle(10);
    expect(seen.end).toBe('clean'); expect(seen.text).toBe('data: par');
  });

  it('a screen that goes away lets the upstream go and stops the clocks', async () => {
    const up = upstream(); const abort = vi.fn();
    const wrapped = frameBoundBody(up.body, { capMs: 1_000, graceMs: 2_000, abort });
    const reader = wrapped.getReader(); up.push('data: one\n\n'); await reader.read();
    await reader.cancel(); await settle(5_000);
    expect(up.state.cancelled).toBe(true); expect(abort).toHaveBeenCalledTimes(1);
  });

  it('the cap came inside a frame and ONE chunk holds the end of it AND the start of the next frame: the stream is cut at the first boundary — clean close, the bytes that went out end exactly there', async () => {
    const up = upstream();
    const seen = collect(frameBoundBody(up.body, { capMs: 1_000, graceMs: 2_000, abort: vi.fn() }));
    up.push('data: A par'); await settle(1_000);
    expect(seen.end).toBe('open');
    up.push('t two\n\ndata: B start'); await settle(10);
    expect(seen.end).toBe('clean'); expect(seen.text).toBe('data: A part two\n\n');
    expect(up.state.cancelled).toBe(true);
  });

  it('the same with CR LF line ends: the cut keeps the LF that belongs to the CR that ended the frame', async () => {
    const up = upstream();
    const seen = collect(frameBoundBody(up.body, { capMs: 1_000, graceMs: 2_000, abort: vi.fn() }));
    up.push('data: A\r\n'); await settle(1_000);
    up.push('\r\ndata: B'); await settle(10);
    expect(seen.end).toBe('clean'); expect(seen.text).toBe('data: A\r\n\r\n');
  });

  it('a chunk that holds no boundary after the cap is passed on whole (the frame is still unfinished)', async () => {
    const up = upstream();
    const seen = collect(frameBoundBody(up.body, { capMs: 1_000, graceMs: 2_000, abort: vi.fn() }));
    up.push('data: A'); await settle(1_000);
    up.push(' one\n'); await settle(10); up.push('more'); await settle(10);
    expect(seen.end).toBe('open'); expect(seen.text).toBe('data: A one\nmore');
  });

  it('a CR alone is a line end too (the event stream format has three: LF, CR, CR LF): `data: x CR CR` is a frame boundary', async () => {
    const up = upstream();
    const seen = collect(frameBoundBody(up.body, { capMs: 1_000, graceMs: 2_000, abort: vi.fn() }));
    up.push('data: x\r\r'); await settle(1_000);
    expect(seen.end).toBe('clean');
  });

  it('a CR LF split across two chunks is ONE line end, not two (no false blank line)', async () => {
    const up = upstream();
    const seen = collect(frameBoundBody(up.body, { capMs: 1_000, graceMs: 2_000, abort: vi.fn() }));
    up.push('data: x\r'); await settle(10); up.push('\n'); await settle(1_000);
    expect(seen.end).toBe('open'); // `data: x` + one line end is not yet a frame
    up.push('\r\n'); await settle(10);
    expect(seen.end).toBe('clean');
  });

  it('the request\'s own signal aborting lets everything go at once, even with a chunk still queued and nobody reading', async () => {
    const up = upstream(); const abort = vi.fn(); const done = vi.fn(); const ac = new AbortController();
    frameBoundBody(up.body, { capMs: 60_000, graceMs: 2_000, abort, done, signal: ac.signal });
    up.push('data: queued\n\n'); await settle(10);
    ac.abort(); await settle(10);
    expect(up.state.cancelled).toBe(true); expect(abort).toHaveBeenCalledTimes(1); expect(done).toHaveBeenCalledTimes(1);
  });

  it('`done` is called exactly once on every way a stream ends (cap · grace overrun · upstream close · upstream error · cancel) and the request signal has no listener left', async () => {
    for (const way of ['cap', 'grace', 'close', 'error', 'cancel'] as const) {
      const up = upstream(); const done = vi.fn(); const ac = new AbortController();
      const added = vi.spyOn(ac.signal, 'addEventListener'); const removed = vi.spyOn(ac.signal, 'removeEventListener');
      const wrapped = frameBoundBody(up.body, { capMs: 1_000, graceMs: 2_000, abort: vi.fn(), done, signal: ac.signal });
      if (way !== 'cancel') collect(wrapped);
      if (way === 'grace') up.push('data: par');
      if (way === 'close') up.close();
      if (way === 'error') up.fail(new Error('x'));
      await settle(way === 'cap' ? 1_000 : way === 'grace' ? 3_000 : 10);
      if (way === 'cancel') await wrapped.cancel();
      expect(done, way).toHaveBeenCalledTimes(1);
      expect(removed.mock.calls.length, way).toBeGreaterThanOrEqual(added.mock.calls.length);
    }
  });

  it('a stream with nothing written yet is on a boundary: the cap closes it clean', async () => {
    const up = upstream();
    const seen = collect(frameBoundBody(up.body, { capMs: 1_000, graceMs: 2_000, abort: vi.fn() }));
    await settle(1_000);
    expect(seen.end).toBe('clean'); expect(seen.text).toBe('');
  });
});
