import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchResolve, resolveShareCount, RESOLVE_SHARE_WINDOW_MS } from './route-resolve';
import { stubFetch } from '@/test-utils/as-fetch-response';

// story 5157 K1(a) — the same resolve question asked at the same moment (or right after a successful answer) goes to the backend once.
const mockFetch = vi.fn();
vi.stubGlobal('fetch', stubFetch(mockFetch));

const URL_BASE = 'http://localhost:8000';
const okBody = { org_id: 'org-1', org_slug: 'moonklabs', org_role: 'admin', project_id: 'proj-1', project_slug: 'sprintable' };
const OK = { kind: 'ok', context: { orgId: 'org-1', orgSlug: 'moonklabs', orgRole: 'admin', projectId: 'proj-1', projectSlug: 'sprintable' } };

let clock = 1_000_000;
let n = 0;
/** the module keeps shares between calls: every test uses its own token so one test never feeds the next */
const tok = () => `tok-${++n}`;

/** one backend answer that stays open until the test lets it go — so the calls below really are «in the air at once» */
function heldAnswer(body: unknown = okBody) {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  mockFetch.mockImplementation(async () => { await gate; return { ok: true, json: async () => body }; });
  return release;
}

beforeEach(() => { mockFetch.mockReset(); clock = 1_000_000; vi.spyOn(Date, 'now').mockImplementation(() => clock); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('fetchResolve — one backend request per resolve question (5157 K1a)', () => {
  it('four simultaneous calls with the same workspace · project · token → 1 backend request, all four get the answer', async () => {
    const t = tok();
    const release = heldAnswer();
    const calls = [1, 2, 3, 4].map(() => fetchResolve(URL_BASE, 'moonklabs', 'sprintable', t));
    release();
    const outcomes = await Promise.all(calls);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    for (const o of outcomes) expect(o).toEqual(OK);
  });

  it('a call that arrives just after the successful answer (its request left before the cookie reached the browser) shares it too', async () => {
    const t = tok();
    const release = heldAnswer();
    const first = fetchResolve(URL_BASE, 'moonklabs', 'sprintable', t);
    release();
    await first;
    clock += RESOLVE_SHARE_WINDOW_MS - 1;
    expect(await fetchResolve(URL_BASE, 'moonklabs', 'sprintable', t)).toEqual(OK);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('after the window it asks the backend again (the 50 s cookie stays the real cache)', async () => {
    const t = tok();
    const release = heldAnswer();
    const first = fetchResolve(URL_BASE, 'moonklabs', 'sprintable', t);
    release();
    await first;
    clock += RESOLVE_SHARE_WINDOW_MS;
    await fetchResolve(URL_BASE, 'moonklabs', 'sprintable', t);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('a different token, project slug or workspace is a different question → its own request (two people never share an answer)', async () => {
    const [a, b] = [tok(), tok()];
    const release = heldAnswer();
    const calls = [
      fetchResolve(URL_BASE, 'moonklabs', 'sprintable', a),
      fetchResolve(URL_BASE, 'moonklabs', 'sprintable', b),
      fetchResolve(URL_BASE, 'moonklabs', 'other-proj', a),
      fetchResolve(URL_BASE, 'other-ws', 'sprintable', a),
      fetchResolve(URL_BASE, 'moonklabs', undefined, a),
    ];
    release();
    await Promise.all(calls);
    expect(mockFetch).toHaveBeenCalledTimes(5);
  });

  it('a failed request is never kept: the next call asks again and can succeed', async () => {
    const t = tok();
    mockFetch.mockRejectedValueOnce(new Error('network down'));
    const failed = await Promise.all([fetchResolve(URL_BASE, 'moonklabs', 'sprintable', t), fetchResolve(URL_BASE, 'moonklabs', 'sprintable', t)]);
    expect(failed).toEqual([{ kind: 'not_found' }, { kind: 'not_found' }]);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    mockFetch.mockResolvedValueOnce({ ok: true, json: async () => okBody });
    expect((await fetchResolve(URL_BASE, 'moonklabs', 'sprintable', t)).kind).toBe('ok');
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('memory does not grow: once the window has ended every answer has left the module, however many tokens and addresses asked', async () => {
    // a fresh copy of the module: the earlier tests leave their (still-open) windows in the shared one, and this test counts from zero
    vi.resetModules();
    const fresh = await import('./route-resolve');
    vi.useFakeTimers();
    mockFetch.mockImplementation(async () => ({ ok: true, json: async () => okBody }));
    expect(fresh.resolveShareCount()).toBe(0);
    await Promise.all([1, 2, 3, 4, 5, 6].map((i) => fresh.fetchResolve(`http://be-${i % 2}:8000`, 'moonklabs', 'sprintable', tok())));
    expect(fresh.resolveShareCount()).toBe(6);
    vi.advanceTimersByTime(fresh.RESOLVE_SHARE_WINDOW_MS);
    expect(fresh.resolveShareCount()).toBe(0);
    // a failure leaves at once (it is never kept)
    mockFetch.mockRejectedValueOnce(new Error('network down'));
    await fresh.fetchResolve(URL_BASE, 'moonklabs', 'sprintable', tok());
    expect(fresh.resolveShareCount()).toBe(0);
  });
});
