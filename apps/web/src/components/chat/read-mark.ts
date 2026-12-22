/**
 * story 5215 — «I have read this room up to here», sent once for each point and sent again when it did not arrive.
 *
 * Before, only a network failure counted as «not sent», so a 401 or 503 answer left the room unread on the server until a newer message came — and a network failure let EVERY scroll send another request.
 * Now a failed answer is sent again by itself, spaced out (`RETRY_AFTER_MS`) and a limited number of times. While that goes on, and for `REST_MS` after the last try, asking again for the same point sends nothing:
 * scrolling never adds a request. A newer point is sent at once and takes the older one's place (the server keeps the later of the two, so an older answer that fails then no longer matters).
 */
export const RETRY_AFTER_MS = [2_000, 6_000, 20_000] as const;
export const REST_MS = 60_000;

/** is `a` a later moment than `b`? The moments first (one may be written with `Z`, the other with `+00:00`); two in the same millisecond by what is written, which holds the microseconds */
const later = (a: string, b: string) => { const x = Date.parse(a); const y = Date.parse(b); return x === y || Number.isNaN(x) || Number.isNaN(y) ? a > b : x > y; };

/** an answer that can be different the next time: not signed in for a moment · too many · the server away. A refusal (400 · 403 · 404 · 422) stays one. */
const mayPass = (status: number) => status === 401 || status === 408 || status === 429 || status >= 500;

export interface ReadMark {
  /** the room was read up to this time (ISO) */
  mark: (upTo: string) => void;
  /** the screen is there (again) */
  start: () => void;
  /** the screen is gone: nothing more is sent */
  stop: () => void;
}

export function createReadMark(send: (upTo: string) => Promise<{ ok: boolean; status: number }>): ReadMark {
  let wanted: string | null = null;
  let tries = 0; // of `wanted`
  let restUntil: number | null = null; // set when the tries of `wanted` are used up
  let timer: ReturnType<typeof setTimeout> | null = null;
  let live = true;
  let owed = false; // `wanted` has not arrived, and the screen went away before it could be sent again
  const clear = () => { if (timer !== null) { clearTimeout(timer); timer = null; } };

  const attempt = async (upTo: string) => {
    tries += 1;
    let again: boolean;
    try {
      const res = await send(upTo);
      again = !res.ok && mayPass(res.status);
    } catch {
      again = true; // it did not arrive
    }
    if (!again || upTo !== wanted) return; // arrived · refused for good · a newer point took its place
    if (!live) { owed = true; return; } // the screen is gone: when it is back
    const wait = RETRY_AFTER_MS[tries - 1];
    if (wait === undefined) { restUntil = Date.now() + REST_MS; return; }
    timer = setTimeout(() => { timer = null; void attempt(upTo); }, wait);
  };

  const begin = (upTo: string) => { clear(); wanted = upTo; tries = 0; restUntil = null; owed = false; void attempt(upTo); };

  return {
    mark(upTo) {
      if (!live) return;
      if (wanted !== null && !later(upTo, wanted)) {
        const rested = restUntil !== null && Date.now() >= restUntil;
        if (!rested || later(wanted, upTo)) return; // (an older line scrolled into view asks for nothing, also after the rest)
      }
      begin(upTo);
    },
    start() { live = true; if (owed && wanted !== null) begin(wanted); },
    stop() { live = false; if (timer !== null) owed = true; clear(); },
  };
}
