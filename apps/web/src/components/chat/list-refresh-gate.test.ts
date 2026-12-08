import { describe, expect, it, vi } from 'vitest';
import { createListRefreshGate, LIST_REFRESH_MIN_INTERVAL_MS, type GateClock } from './list-refresh-gate';

// story 5157 — one gate for reconnect · poll · window-back list re-reads. Fake clock: no wall-clock waits.
function fakeClock() {
  let t = 1_000_000;
  const timers: Array<{ at: number; fn: () => void; id: number; live: boolean }> = [];
  let n = 0;
  const clock: GateClock = {
    now: () => t,
    setTimer: (fn, ms) => { const h = { at: t + ms, fn, id: ++n, live: true }; timers.push(h); return h; },
    clearTimer: (h) => { (h as { live: boolean }).live = false; },
  };
  const advance = (ms: number) => {
    const end = t + ms;
    for (;;) {
      const next = timers.filter((x) => x.live && x.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      t = next.at; next.live = false; next.fn();
    }
    t = end;
  };
  return { clock, advance };
}

describe('createListRefreshGate (story 5157)', () => {
  it('the first request runs at once', async () => {
    const { clock } = fakeClock();
    const run = vi.fn(async () => true);
    const gate = createListRefreshGate(run, LIST_REFRESH_MIN_INTERVAL_MS, clock);
    expect(await gate.request()).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('⭐a stream cut and reopened 8 times in 24 s reads the list 4 times at most (was 8) — never more than one per window', async () => {
    const { clock, advance } = fakeClock();
    const run = vi.fn(async () => true);
    const gate = createListRefreshGate(run, LIST_REFRESH_MIN_INTERVAL_MS, clock);
    for (let i = 0; i < 8; i += 1) { void gate.request(); advance(3_000); }
    advance(LIST_REFRESH_MIN_INTERVAL_MS);
    expect(run.mock.calls.length).toBeLessThanOrEqual(4);
    expect(run.mock.calls.length).toBeGreaterThanOrEqual(2); // the folded asks are read once at the window's end, not dropped
  });

  it('an ask inside the window is folded into ONE read at the window end — not dropped', async () => {
    const { clock, advance } = fakeClock();
    const run = vi.fn(async () => true);
    const gate = createListRefreshGate(run, 10_000, clock);
    await gate.request();
    advance(2_000);
    await gate.request(); await gate.request(); // both folded
    expect(run).toHaveBeenCalledTimes(1);
    advance(7_999);
    expect(run).toHaveBeenCalledTimes(1);
    advance(1);
    expect(run).toHaveBeenCalledTimes(2);
    advance(60_000);
    expect(run).toHaveBeenCalledTimes(2); // not repeated
  });

  it('a folded ask answers true (a poll must not back off because its read is still coming)', async () => {
    const { clock, advance } = fakeClock();
    const gate = createListRefreshGate(async () => false, 10_000, clock);
    await gate.request();
    advance(1_000);
    expect(await gate.request()).toBe(true);
  });

  it('after the window an ask runs at once again', async () => {
    const { clock, advance } = fakeClock();
    const run = vi.fn(async () => true);
    const gate = createListRefreshGate(run, 10_000, clock);
    await gate.request();
    advance(10_000);
    await gate.request();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('cancel drops the waiting read', async () => {
    const { clock, advance } = fakeClock();
    const run = vi.fn(async () => true);
    const gate = createListRefreshGate(run, 10_000, clock);
    await gate.request();
    advance(1_000);
    await gate.request();
    gate.cancel();
    advance(60_000);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
