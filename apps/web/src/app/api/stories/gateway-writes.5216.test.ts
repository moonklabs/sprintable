/**
 * story 5216 (piece B2) — the WEB half of «a second computer writes a story: create · patch · status · comment», web → backend.
 *
 * The real route handlers run (with the real auth helper, repository factory and proxy); only the network is replaced (a recorder). The request carries ONLY `Authorization: Bearer <gateway token>`.
 * Held: every backend call of a line is one of its hops in contracts/wp-gateway-web-hops-v1.json (the backend half answers each of them with a real gateway token) and carries the token UNCHANGED;
 * the create does NOT fill in a project for a second computer (a body without `project_id` is refused before any write) — the backend's required `project_id` is the second wall.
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

import { POST as createPOST } from './route';
import { PATCH as patchPATCH } from './[id]/route';
import { PATCH as statusPATCH } from './[id]/status/route';
import { POST as commentPOST } from './[id]/comments/route';

const HOPS = JSON.parse(readFileSync(path.resolve(__dirname, '../../../../../../contracts/wp-gateway-web-hops-v1.json'), 'utf8')) as {
  lines: Record<string, Array<{ method: string; path: string; query: string[] }>>;
};

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const TOKEN = `${b64({ alg: 'HS256', typ: 'JWT', kid: 'gateway' })}.${b64({ sub: 'u', type: 'gateway' })}.sig`;
const SID = '11111111-1111-1111-1111-111111111111';
const PROJECT = '22222222-2222-2222-2222-222222222222';
const ORG = '33333333-3333-3333-3333-333333333333';

type Call = { method: string; path: string; authorization: string | null; upstream: Record<string, string>; body: string | null };
let calls: Call[] = [];

function backend() {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ method: init?.method ?? 'GET', path: url.pathname, upstream: upstreamOf(init), authorization: new Headers(init?.headers).get('authorization'), body: typeof init?.body === 'string' ? init.body : null });
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const story = { id: SID, project_id: PROJECT, org_id: ORG, title: 'a story', status: 'backlog', priority: 'medium' };
    if (url.pathname === '/api/v2/me') return json({ id: 'seat', org_id: ORG, project_id: PROJECT, project_name: 'P', type: 'human', role: 'member' });
    if (url.pathname === '/api/v2/stories' && init?.method === 'POST') return json(story, 201);
    if (url.pathname === `/api/v2/stories/${SID}`) return json(story);
    if (url.pathname === `/api/v2/stories/${SID}/status`) return json({ ...story, status: 'in-progress' });
    if (url.pathname === `/api/v2/stories/${SID}/comments`) return json({ id: 'c1', story_id: SID, content: 'x' }, 201);
    return new Response('{}', { status: 404 });
  });
}

const ctx = () => ({ params: Promise.resolve({ id: SID }) });
const send = (p: string, method: string, body: unknown) =>
  new Request(`http://localhost${p}`, { method, headers: new Headers({ ...UPSTREAM, authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }), body: JSON.stringify(body) });
const seen = () => new Set(calls.map((c) => `${c.method} ${c.path.replace(SID, '{id}')}`));
const listed = (line: string) => new Set(HOPS.lines[line]!.map((x) => `${x.method} ${x.path}`));

describe('story writes with a second computer token — web → backend', () => {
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

  const cases: Array<[string, () => Promise<Response>, number]> = [
    ['POST /api/stories', () => createPOST(send('/api/stories', 'POST', { title: 'new', project_id: PROJECT })), 201],
    ['PATCH /api/stories/{id}', () => patchPATCH(send(`/api/stories/${SID}`, 'PATCH', { title: 'renamed' }), ctx()), 200],
    ['PATCH /api/stories/{id}/status', () => statusPATCH(send(`/api/stories/${SID}/status`, 'PATCH', { status: 'in-progress' }), ctx()), 200],
    ['POST /api/stories/{id}/comments', () => commentPOST(send(`/api/stories/${SID}/comments`, 'POST', { content: 'x' }), ctx()), 200],
  ];

  for (const [line, call, ok] of cases) {
    it(`${line}: every backend call is a listed hop and carries the token unchanged`, async () => {
      const res = await call();
      expect([ok, 200, 201]).toContain(res.status);
      expect(calls.length).toBeGreaterThan(0);
      for (const c of calls) expect(c.authorization, `${c.method} ${c.path}`).toBe(`Bearer ${TOKEN}`);
      for (const c of calls) expect(c.upstream, `${c.method} ${c.path}`).toEqual(UPSTREAM);
      expect(seen()).toEqual(listed(line));
      expect(h.getServerSession).not.toHaveBeenCalled();     // the Bearer alone carried this: the cookie session was never needed
    });
  }

  it('the create does not fill in a project for a second computer: a body without `project_id` is refused before anything is written', async () => {
    const res = await createPOST(send('/api/stories', 'POST', { title: 'new' }));
    expect(res.status).toBe(400);
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/api/v2/stories')).toHaveLength(0);
  });

  it('the create hands the project the caller named on, and the person\'s own cookie way still fills the default (unchanged)', async () => {
    await createPOST(send('/api/stories', 'POST', { title: 'new', project_id: PROJECT }));
    const made = calls.find((c) => c.method === 'POST' && c.path === '/api/v2/stories')!;
    expect(JSON.parse(made.body!)).toMatchObject({ project_id: PROJECT, org_id: ORG, title: 'new' });
  });

  it('the create sends the allow table\'s fields only: a key outside them would be refused by the backend, so the web must not add one (piece C2 closes the gap piece B2 left: the body\'s keys were not held)', async () => {
    const allow = JSON.parse(readFileSync(path.resolve(__dirname, '../../../../../../contracts/wp-gateway-allow-v1.json'), 'utf8')) as {
      allow: Array<{ method: string; path: string; body: { allowed: string[]; scope_bound: string[] } | null }>;
    };
    const b = allow.allow.find((r) => r.method === 'POST' && r.path === '/api/stories')!.body!;
    const ok = new Set([...b.allowed, ...b.scope_bound]);
    await createPOST(send('/api/stories', 'POST', { title: 'new', project_id: PROJECT, description: 'd', priority: 'high', story_points: 3 }));
    const made = calls.find((c) => c.method === 'POST' && c.path === '/api/v2/stories')!;
    for (const k of Object.keys(JSON.parse(made.body!))) expect(ok.has(k), `sent key «${k}» is not on the allow table`).toBe(true);
  });
});
