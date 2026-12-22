/**
 * story 5215 — «I have read this room up to here», sent once for each point and sent again when it did not arrive.
 *
 * Before, only a network failure counted as «not sent», so a 401 or 503 answer left the room unread on the server until a newer message came — and a network failure let EVERY scroll send another request.
 * Now a failed answer is sent again by itself, spaced out (`RETRY_AFTER_MS`) and a limited number of times. While that goes on, and for `REST_MS` after the last try, asking again for the same point sends nothing:
 * scrolling never adds a request. A newer point is sent at once and takes the older one's place (the server keeps the later of the two, so an older answer that fails then no longer matters).
 */
export const RETRY_AFTER_MS = [2_000, 6_000, 20_000] as const;
export const REST_MS = 60_000;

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
    if (!again || !live || upTo !== wanted) return; // arrived · refused for good · the screen is gone · a newer point took its place
    const wait = RETRY_AFTER_MS[tries - 1];
    if (wait === undefined) { restUntil = Date.now() + REST_MS; return; }
    timer = setTimeout(() => { timer = null; void attempt(upTo); }, wait);
  };

  return {
    mark(upTo) {
      if (!live) return;
      const rested = restUntil !== null && Date.now() >= restUntil;
      if (wanted !== null && upTo <= wanted && !rested) return;
      clear();
      wanted = wanted !== null && wanted > upTo ? wanted : upTo;
      tries = 0;
      restUntil = null;
      void attempt(wanted);
    },
    start() { live = true; },
    stop() { live = false; clear(); },
  };
}
