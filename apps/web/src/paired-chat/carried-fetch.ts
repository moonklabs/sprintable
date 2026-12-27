import { REFRESH_UNAVAILABLE } from '@/lib/db/client';
import { pictureLinks } from './pictures';

/**
 * story 5215 — the page's requests on the second computer go through its app to the main computer. Four things differ from the web, and all are here so the shared chat components need not know:
 *  · the room list is asked for the PAIRED project (the main computer refuses a list of another one). A pairing with the whole organization has no project: the list is asked without one;
 *  · the app answers 503 `{"error":{"code":"later"}}` when a request was not carried (not connected yet · its place is taken · it holds everything for 5 s after the main computer refused one · its own limit of requests a minute
 *    was reached) — and also when no answer came in time, where the other side MAY have done it. So only what may safely be asked twice is asked again (a read · the writes of SAFE_TWICE). [SID:5268] «later» is a state of the
 *    WHOLE road, not of one request: the page keeps ONE «not before» time for all its requests — the app says how long its limit lasts (`error.retry_after_ms`), an older app says no time and the ladder 1 · 2 · 3 · 5 s is
 *    used, once for all requests together, not once for each. No carried read is sent before that time, so a screen with many requests waiting does not ask again and again while the limit stands. A request is waited for
 *    at most LATER_PATIENCE_MS in all (over a whole minute of the app's limit); after that the answer is handed on and the screen says so with its own «try again»;
 *  · there is no session here to renew: the main computer's app holds and renews it. A 401 makes `fetchWithAuth` ask the sign-in routes to renew it, which no row carries — taken as «the session is over», that one refusal
 *    ended every later request of the page without a word. Every `/api/auth/` request is answered here, unsent, as «could not be renewed now»: the 401 goes to the screen that asked, and the next request goes out;
 *  · a picture's link is made here, from the picture itself (`pictures.ts`).
 */
/** the ladder of an app that names no time (older than 5268): the n-th «later» in a row, for the whole road */
export const LATER_WAITS_MS: readonly number[] = [1000, 2000, 3000, 5000];
/** a request is waited for at most this long in all (the app's limit lasts at most a minute: LATER_ONE_MAX_MS) and at most this many «later» answers */
export const LATER_PATIENCE_MS = 65_000;
export const LATER_MAX = 12;
/** the most one named time may be, and what is added to it (the app counts from its own clock; the page must not come back one tick early) */
export const LATER_ONE_MAX_MS = 60_000;
const LATER_MARGIN_MS = 250;

/** the writes the server takes once however often they come (contracts/wp-gateway-allow-v1.json › idempotency): a message carries its `client_nonce` · a read mark only moves forward · a button is taken once. A new write of these screens is asked once until it is written here. */
const SAFE_TWICE = /^\/api\/conversations\/[^/?]+\/(?:messages|read|messages\/[^/?]+\/blocks\/\d+\/answer)$/;

type Fetch = typeof window.fetch;

/** «later» and the time the app names (`retry_after_ms`, whole ms from now) — null when it names none (an older app) */
export async function readLater(res: Response): Promise<{ later: boolean; ms: number | null }> {
  if (res.status !== 503) return { later: false, ms: null };
  try {
    const body = (await res.clone().json()) as { error?: { code?: unknown; retry_after_ms?: unknown } } | null;
    if (body?.error?.code !== 'later') return { later: false, ms: null };
    const named = body.error.retry_after_ms;
    return { later: true, ms: typeof named === 'number' && Number.isFinite(named) && named >= 0 ? Math.min(named, LATER_ONE_MAX_MS) : null };
  } catch { return { later: false, ms: null }; }
}
export async function isLater(res: Response): Promise<boolean> { return (await readLater(res)).later; }

function wait(ms: number, signal: AbortSignal | null | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const onAbort = () => { clearTimeout(timer); reject(signal!.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** the address the list is really asked at: the paired project's, unless the pairing is with the whole organization (null) */
export function withPairedProject(url: string, method: string, projectId: string | null): string {
  if (projectId === null || method !== 'GET' || !/^\/api\/conversations(?:\?|$)/.test(url)) return url;
  const [path, query = ''] = url.split('?');
  const q = new URLSearchParams(query);
  q.set('project_id', projectId); // (set, not added: the main computer refuses any other project, and a refusal stops every request for 5 s)
  return `${path}?${q.toString()}`;
}

/** a probe place: when it was taken, and the waiters that want to know when it is let go (a Set, so a waiter that gave up leaves nothing behind) */
type Probe = { at: number; waiters: Set<() => void> };
/** waits until `probe` is let go, or `ms` at most (then goes on, the probe not done), or rejects when the page gives the request up */
function untilLetGo(probe: Probe, ms: number, signal: AbortSignal | null | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const end = (): void => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); probe.waiters.delete(wake); };
    const onAbort = () => { end(); reject(signal!.reason); };
    const wake = (): void => { end(); resolve(); };
    const timer = setTimeout(wake, ms);
    probe.waiters.add(wake);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
/** the one request that asks after the time is given this long to answer; a probe that has not answered by then is taken over by the next request (a page request that never settles must not hold every other request for ever) */
export const PROBE_MAX_MS = 30_000;

const laterUnsent = (): Response => new Response('{"error":{"code":"later"}}', { status: 503, headers: { 'content-type': 'application/json' } });

export function carriedFetch(plain: Fetch, projectIdNow: () => string | null): Fetch {
  /** [SID:5268] what the whole road knows about «later»: `limited` from the first «later» until a request is carried again · `notBefore` (ms, `Date.now()`) the time before which nothing is asked · `streak` how many «later» without a time came in a row ·
   *  `probe` the ONE request that is asked after the time to see whether the road carries again — the others wait for its answer (a screen with twenty requests waiting asks once, not twenty times, every round) */
  let limited = false; let notBefore = 0; let streak = 0; let probe: Probe | null = null;
  const hold = (named: number | null): void => {
    const t = Date.now(); limited = true;
    if (named !== null) { notBefore = Math.max(notBefore, t + named + LATER_MARGIN_MS); streak = 0; return; }
    if (t >= notBefore) { notBefore = t + LATER_WAITS_MS[Math.min(streak, LATER_WAITS_MS.length - 1)]!; streak += 1; } // (a request answered while the road already waits adds nothing)
  };
  /** 'free' = ask now · 'probe' = ask now and be the one the others wait for (the place is taken HERE, before the caller goes on: two waiters that wake in the same turn must not both be the probe) · 'give_up' = this request has waited its patience */
  const gate = async (began: number, signal: AbortSignal | null | undefined): Promise<{ turn: 'free' | 'give_up'; release?: undefined } | { turn: 'probe'; release: () => void }> => {
    for (;;) {
      if (!limited) return { turn: 'free' };
      if (Date.now() - began > LATER_PATIENCE_MS) return { turn: 'give_up' };
      const pause = notBefore - Date.now();
      if (pause > 0) { await wait(pause, signal); continue; }
      if (probe !== null) { const left = probe.at + PROBE_MAX_MS - Date.now(); if (left > 0) { await untilLetGo(probe, left, signal); continue; } } // (a probe that did not answer in time is let go: the place is taken below)
      const mine: Probe = { at: Date.now(), waiters: new Set() };
      const release = (): void => { if (probe === mine) probe = null; for (const wake of [...mine.waiters]) wake(); };
      probe = mine;
      return { turn: 'probe', release };
    }
  };
  const carried: Fetch = async (input, init) => {
    if (typeof input !== 'string' || !input.startsWith('/api/')) return plain(input, init);
    const link = links(input);
    if (link) return link;
    if (input.startsWith('/api/auth/')) return new Response(JSON.stringify({ data: null, error: { code: REFRESH_UNAVAILABLE, message: 'renewed by the main computer' }, meta: null }), { status: 503, headers: { 'content-type': 'application/json' } });
    const method = (init?.method ?? 'GET').toUpperCase();
    const url = withPairedProject(input, method, projectIdNow());
    if (method !== 'GET' && !(method === 'POST' && SAFE_TWICE.test(url))) { // (asked once, whatever the road says — but what it says is learned)
      const res = await plain(url, init);
      if (res.status !== 503) { limited = false; streak = 0; return res; }
      const said = await readLater(res); if (said.later) hold(said.ms);
      return res;
    }
    const began = Date.now(); let laters = 0;
    for (;;) {
      const got = await gate(began, init?.signal);
      if (got.turn === 'give_up') return laterUnsent();
      const release = got.release ?? ((): void => undefined);
      try { // (every answer says something true about the road, so an answer that comes late from a probe that was let go is still learned from; only the PLACE belongs to the current probe)
        const res = await plain(url, init);
        if (res.status !== 503) { limited = false; streak = 0; return res; }
        const said = await readLater(res);
        if (!said.later) return res;
        hold(said.ms);
        laters += 1;
        if (laters > LATER_MAX || Date.now() - began + Math.max(0, notBefore - Date.now()) > LATER_PATIENCE_MS) return res;
      } finally { release(); }
    }
  };
  const links = pictureLinks((address, signal) => carried(address, { signal }));
  return carried;
}
