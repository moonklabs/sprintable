import { REFRESH_UNAVAILABLE } from '@/lib/db/client';
import { pictureLinks } from './pictures';

/**
 * story 5215 — the page's requests on the second computer go through its app to the main computer. Four things differ from the web, and all are here so the shared chat components need not know:
 *  · the room list is asked for the PAIRED project (the main computer refuses a list of another one). A pairing with the whole organization has no project: the list is asked without one;
 *  · the app answers 503 `{"error":{"code":"later"}}` when a request was not carried (not connected yet · its place is taken · it holds everything for 5 s after the main computer refused one) — and also when
 *    no answer came in time, where the other side MAY have done it. So only what may safely be asked twice is asked again (a read · the writes of SAFE_TWICE), after 1 · 2 · 3 · 5 s (11 s in all, past
 *    that hold). After that the answer is handed on and the screen says so with its own «try again»;
 *  · there is no session here to renew: the main computer's app holds and renews it. A 401 makes `fetchWithAuth` ask the sign-in routes to renew it, which no row carries — taken as «the session is over», that one refusal
 *    ended every later request of the page without a word. Every `/api/auth/` request is answered here, unsent, as «could not be renewed now»: the 401 goes to the screen that asked, and the next request goes out;
 *  · a picture's link is made here, from the picture itself (`pictures.ts`).
 */
export const LATER_WAITS_MS: readonly number[] = [1000, 2000, 3000, 5000];

/** the writes the server takes once however often they come (contracts/wp-gateway-allow-v1.json › idempotency): a message carries its `client_nonce` · a read mark only moves forward · a button is taken once. A new write of these screens is asked once until it is written here. */
const SAFE_TWICE = /^\/api\/conversations\/[^/?]+\/(?:messages|read|messages\/[^/?]+\/blocks\/\d+\/answer)$/;

type Fetch = typeof window.fetch;

export async function isLater(res: Response): Promise<boolean> {
  if (res.status !== 503) return false;
  try {
    const body = (await res.clone().json()) as { error?: { code?: unknown } } | null;
    return body?.error?.code === 'later';
  } catch { return false; }
}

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

export function carriedFetch(plain: Fetch, projectIdNow: () => string | null): Fetch {
  const carried: Fetch = async (input, init) => {
    if (typeof input !== 'string' || !input.startsWith('/api/')) return plain(input, init);
    const link = links(input);
    if (link) return link;
    if (input.startsWith('/api/auth/')) return new Response(JSON.stringify({ data: null, error: { code: REFRESH_UNAVAILABLE, message: 'renewed by the main computer' }, meta: null }), { status: 503, headers: { 'content-type': 'application/json' } });
    const method = (init?.method ?? 'GET').toUpperCase();
    const url = withPairedProject(input, method, projectIdNow());
    let res = await plain(url, init);
    if (method !== 'GET' && !(method === 'POST' && SAFE_TWICE.test(url))) return res;
    for (const ms of LATER_WAITS_MS) {
      if (!(await isLater(res))) return res;
      await wait(ms, init?.signal);
      res = await plain(url, init);
    }
    return res;
  };
  const links = pictureLinks((address, signal) => carried(address, { signal }));
  return carried;
}
