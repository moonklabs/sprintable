/**
 * story 5216 (piece A) — the WEB half of «a second computer reads one story, end to end».
 *
 * The real route handler (`GET /api/stories/[id]`), the real `getOrgProjectAuthContext`, the real `createStoryRepository` / `getSpAt` and the real `fastapiCall` run; only the network is replaced
 * (a recorder that answers like the backend). The request carries ONLY `Authorization: Bearer <gateway token>` — no cookie, no session. What is held:
 *   - every call the web makes to the backend is one of the hops of contracts/wp-gateway-web-hops-v1.json (the backend half answers each of them with a real gateway token), and no other;
 *   - every one of them carries the token UNCHANGED (the web opens and verifies nothing);
 *   - a whole-organization binding (`/me` says `project_id: null`) is read without a default project.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { UPSTREAM, upstreamOf } from '@/test-utils/gateway-upstream';

const h = vi.hoisted(() => ({ incoming: { current: new Headers() }, getServerSession: vi.fn() }));
vi.mock('next/headers', () => ({
  headers: async () => h.incoming.current,
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock('@/lib/db/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/db/server')>()),
  getServerSession: h.getServerSession,
}));

import { GET } from './route';

const HOPS = JSON.parse(readFileSync(path.resolve(__dirname, '../../../../../../../contracts/wp-gateway-web-hops-v1.json'), 'utf8')) as {
  lines: Record<string, Array<{ method: string; path: string; query: string[] }>>;
};

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const TOKEN = `${b64({ alg: 'HS256', typ: 'JWT', kid: 'gateway' })}.${b64({ sub: 'u', type: 'gateway' })}.sig`;
const SID = '11111111-1111-1111-1111-111111111111';
const PROJECT = '22222222-2222-2222-2222-222222222222';
const ORG = '33333333-3333-3333-3333-333333333333';

type Call = { method: string; path: string; search: URLSearchParams; authorization: string | null; upstream: Record<string, string>; xOrg: string | null };
let calls: Call[] = [];

function backend(me: Record<string, unknown>) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const hdr = new Headers(init?.headers);
    calls.push({ method: init?.method ?? 'GET', path: url.pathname, upstream: upstreamOf(init), search: url.searchParams, authorization: hdr.get('authorization'), xOrg: hdr.get('x-org-id') });
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.pathname === '/api/v2/me') return json(me);
    if (url.pathname === `/api/v2/stories/${SID}`) return json({ id: SID, project_id: PROJECT, title: 'a story' });
    if (url.pathname === '/api/v2/tasks') return json([{ id: 't1', story_id: SID }]);
    return new Response('{}', { status: 404 });
  });
}

const request = () => new Request(`http://localhost/api/stories/${SID}`, { headers: h.incoming.current });
const ctx = () => ({ params: Promise.resolve({ id: SID }) });

describe('GET /api/stories/{id} with a second computer token — web → backend', () => {
  beforeEach(() => {
    calls = [];
    h.getServerSession.mockReset();
    h.getServerSession.mockResolvedValue(null);          // no cookie, no session: only the Bearer can open this
    h.incoming.current = new Headers({ ...UPSTREAM, authorization: `Bearer ${TOKEN}` });
    process.env['NEXT_PUBLIC_FASTAPI_URL'] = 'http://backend.test';
    delete process.env['SPRINTABLE_API_ORIGIN'];
  });
  afterEach(() => vi.unstubAllGlobals());

  it('reads the story: every backend call is a listed hop and carries the token unchanged', async () => {
    vi.stubGlobal('fetch', backend({ id: 'seat', org_id: ORG, project_id: PROJECT, project_name: 'P', type: 'human', role: 'member' }));
    const res = await GET(request(), ctx());
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ id: SID, tasks: [{ id: 't1' }] });
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) expect(c.authorization, `${c.method} ${c.path}`).toBe(`Bearer ${TOKEN}`);
    for (const c of calls) expect(c.upstream, `${c.method} ${c.path}`).toEqual(UPSTREAM);
    const hops = HOPS.lines['GET /api/stories/{id}']!;
    const seen = calls.map((c) => `${c.method} ${c.path.replace(SID, '{id}')} ${[...c.search.keys()].sort().join(',')}`);
    expect(new Set(seen)).toEqual(new Set(hops.map((x) => `${x.method} ${x.path} ${[...x.query].sort().join(',')}`)));
    // the tasks call names the one story; no header names an organization (the backend takes the binding's)
    expect(calls.find((c) => c.path === '/api/v2/tasks')!.search.get('story_id')).toBe(SID);
    for (const c of calls) expect(c.xOrg).toBeNull();
    expect(h.getServerSession).not.toHaveBeenCalled();     // the Bearer alone carried this: the cookie session was never needed
  });

  it('a whole-organization binding (`/me` has no project) is read the same way: no project is made up', async () => {
    vi.stubGlobal('fetch', backend({ id: 'seat', org_id: ORG, project_id: null, project_name: null, type: 'human', role: 'member' }));
    const res = await GET(request(), ctx());
    expect(res.status).toBe(200);
    expect(calls.every((c) => c.authorization === `Bearer ${TOKEN}`)).toBe(true);
    // what the routes read as «the project» is the empty string (as for a person with none) — never null (a route would trip on it) and never another project
    const { getOrgProjectAuthContext } = await import('@/lib/auth-helpers');
    expect(await getOrgProjectAuthContext(request())).toMatchObject({ org_id: ORG, project_id: '', type: 'human' });
  });

  it('a Bearer that is not a gateway token and has no session reaches nothing of the storage (the old way, unchanged)', async () => {
    h.incoming.current = new Headers({ authorization: 'Bearer something-else' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
    const res = await GET(request(), ctx());
    expect(res.status).toBe(401);
    expect(calls).toHaveLength(0);
  });
});
