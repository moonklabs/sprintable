/**
 * story 5157 — one gate for every «read the room list again» that is not a person's own act: an SSE reconnect, a poll while the connection is down, a window coming back to the front.
 *
 * Why: each of those three asked for the whole list on its own. When the stream is cut again and again (a busy server drops it, the Mac app flaps it), every reopening re-read the list and every
 * 15 s of «down» polled it, and the answers (a 30-room list built from heavy queries) are what keep the server busy — the reads fed the trouble they were reading through. Measured on a local copy
 * (story 5157 table, F3): one 25 s outage = 2.7 list reads.
 *
 * What it does: the first request runs at once; more requests inside `minIntervalMs` of the last run are folded into ONE run at the end of that window (never dropped — a reconnect that came just
 * after a poll still gets its read, a moment later). So the list is read at most once per `minIntervalMs` however often the connection flaps, and nothing a person is waiting on is skipped.
 * A poll that was folded counts as «answered» (true) for the poll's own backoff: the read is still coming.
 */
export const LIST_REFRESH_MIN_INTERVAL_MS = 10_000;

export interface ListRefreshGate {
  /** ask for a read: runs now (the answer of the run) or is folded into the one that is due at the window's end (true) */
  request: () => Promise<boolean>;
  /** drop the run that is waiting (the screen goes away) */
  cancel: () => void;
}

export interface GateClock {
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
}

const REAL_CLOCK: GateClock = {
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export function createListRefreshGate(
  run: () => Promise<boolean | void> | boolean | void,
  minIntervalMs: number = LIST_REFRESH_MIN_INTERVAL_MS,
  clock: GateClock = REAL_CLOCK,
): ListRefreshGate {
  let lastRunAt: number | null = null;
  let pending: unknown = null;

  const runNow = (): Promise<boolean> => {
    lastRunAt = clock.now();
    return Promise.resolve(run()).then((r) => r !== false);
  };

  return {
    request() {
      const t = clock.now();
      if (lastRunAt === null || t - lastRunAt >= minIntervalMs) {
        if (pending !== null) { clock.clearTimer(pending); pending = null; }
        return runNow();
      }
      if (pending === null) {
        pending = clock.setTimer(() => {
          pending = null;
          void runNow();
        }, lastRunAt + minIntervalMs - t);
      }
      return Promise.resolve(true);
    },
    cancel() {
      if (pending !== null) { clock.clearTimer(pending); pending = null; }
    },
  };
}
