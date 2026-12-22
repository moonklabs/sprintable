/**
 * story 5216 (piece B1a) — the WEB half of «a second computer reads the story list · the backlog · the comments · the activities · the backlinks · the references», web → backend.
 *
 * Like `[id]/gateway-read.5216.test.ts`: the real route handlers, the real `getOrgProjectAuthContext` / `getSpAt` / `proxyToFastapi` / `fastapiCall` run; only the network is replaced (a recorder). The request
 * carries ONLY `Authorization: Bearer <gateway token>` (no cookie). Held: every backend call of a line is one of its hops in contracts/wp-gateway-web-hops-v1.json (the backend half answers each of them with
 * a real gateway token) and carries the token UNCHANGED; the list asks the server with the caller's own query (the server forces the bound project — the web adds nothing).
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

import { GET as listGET } from './route';
import { GET as backlogGET } from './backlog/route';
import { GET as commentsGET } from './[id]/comments/route';
import { GET as activitiesGET } from './[id]/activities/route';
import { GET as backlinksGET } from './[id]/backlinks/route';
import { GET as referencesGET } from './[id]/references/route';

const HOPS = JSON.parse(readFileSync(path.resolve(__dirname, '../../../../../../contracts/wp-gateway-web-hops-v1.json'), 'utf8')) as {
  lines: Record<string, Array<{ method: string; path: string; query: string[] }>>;
};

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const TOKEN = `${b64({ alg: 'HS256', typ: 'JWT', kid: 'gateway' })}.${b64({ sub: 'u', type: 'gateway' })}.sig`;
const SID = '11111111-1111-1111-1111-111111111111';
const PROJECT = '22222222-2222-2222-2222-222222222222';
const ORG = '33333333-3333-3333-3333-333333333333';

type Call = { method: string; path: string; authorization: string | null; upstream: Record<string, string> };
let calls: Call[] = [];

function backend() {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ method: init?.method ?? 'GET', path: url.pathname, upstream: upstreamOf(init), authorization: new Headers(init?.headers).get('authorization') });
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', 'x-total-count': '0' } });
    if (url.pathname === '/api/v2/me') return json({ id: 'seat', org_id: ORG, project_id: PROJECT, project_name: 'P', type: 'human', role: 'member' });
    if (url.pathname === '/api/v2/stories') return json([]);
    if (url.pathname.endsWith('/comments') || url.pathname.endsWith('/activities') || url.pathname.endsWith('/backlinks')) return json({ data: [], meta: { has_more: false, next_cursor: null } });
    if (url.pathname.endsWith('/references')) return json({ data: [], bare_number_targets: {} });
    return new Response('{}', { status: 404 });
  });
}

const ctx = () => ({ params: Promise.resolve({ id: SID }) });
const request = (p: string) => new Request(`http://localhost${p}`, { headers: h.incoming.current });
const seen = () => new Set(calls.map((c) => `${c.method} ${c.path.replace(SID, '{id}')}`));
const listed = (line: string) => new Set(HOPS.lines[line]!.map((x) => `${x.method} ${x.path}`));

describe('story lines with a second computer token — web → backend', () => {
  beforeEach(() => {
    calls = [];
    h.getServerSession.mockReset();
    h.getServerSession.mockResolvedValue(null);          // no cookie, no session: only the Bearer can open these
    h.incoming.current = new Headers({ ...UPSTREAM, authorization: `Bearer ${TOKEN}` });
    process.env['NEXT_PUBLIC_FASTAPI_URL'] = 'http://backend.test';
    delete process.env['SPRINTABLE_API_ORIGIN'];
    vi.stubGlobal('fetch', backend());
  });
  afterEach(() => vi.unstubAllGlobals());

  const cases: Array<[string, () => Promise<Response>]> = [
    ['GET /api/stories', () => listGET(request(`/api/stories?project_id=${PROJECT}`))],
    ['GET /api/stories/backlog', () => backlogGET(request(`/api/stories/backlog?project_id=${PROJECT}`))],
    ['GET /api/stories/{id}/comments', () => commentsGET(request(`/api/stories/${SID}/comments`), ctx())],
    ['GET /api/stories/{id}/activities', () => activitiesGET(request(`/api/stories/${SID}/activities`), ctx())],
    ['GET /api/stories/{id}/backlinks', () => backlinksGET(request(`/api/stories/${SID}/backlinks`), ctx())],
    ['GET /api/stories/{id}/references', () => referencesGET(request(`/api/stories/${SID}/references?direction=outgoing`), ctx())],
  ];

  for (const [line, call] of cases) {
    it(`${line}: every backend call is a listed hop and carries the token unchanged`, async () => {
      const res = await call();
      expect(res.status).toBe(200);
      expect(calls.length).toBeGreaterThan(0);
      for (const c of calls) expect(c.authorization, `${c.method} ${c.path}`).toBe(`Bearer ${TOKEN}`);
      for (const c of calls) expect(c.upstream, `${c.method} ${c.path}`).toEqual(UPSTREAM);
      expect(seen()).toEqual(listed(line));
      expect(h.getServerSession).not.toHaveBeenCalled();     // the Bearer alone carried this: the cookie session was never needed
    });
  }

  it('the list does not add a project of its own: a request with no `project_id` reaches the server with none (the server fills the bound one in)', async () => {
    const f = backend();
    vi.stubGlobal('fetch', f);
    await listGET(request('/api/stories'));
    const listCall = f.mock.calls.map((c) => new URL(String(c[0]))).find((u) => u.pathname === '/api/v2/stories')!;
    expect(listCall.searchParams.has('project_id')).toBe(false);
  });
});
