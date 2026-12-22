/**
 * story 5216 (piece C2) — the WEB half of «a second computer writes a doc: create · patch · comment», web → backend.
 *
 * The real route handlers run (with the real auth helper, repository factory and proxy); only the network is replaced (a recorder). The request carries ONLY `Authorization: Bearer <gateway token>`.
 * Held: every backend call of a line is one of its hops in contracts/wp-gateway-web-hops-v1.json (the backend half answers each of them with a real gateway token) and carries the token UNCHANGED;
 * the create does NOT fill in a project for a second computer (a body without `project_id` is refused before any write) and sends the allow table's fields ONLY (the backend refuses any other key —
 * `is_folder`, `created_by` … — so the web must not add them).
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
import { POST as commentPOST } from './[id]/comments/route';

const root = path.resolve(__dirname, '../../../../../../contracts');
const HOPS = JSON.parse(readFileSync(path.join(root, 'wp-gateway-web-hops-v1.json'), 'utf8')) as {
  lines: Record<string, Array<{ method: string; path: string; query: string[] }>>;
};
const ALLOW = JSON.parse(readFileSync(path.join(root, 'wp-gateway-allow-v1.json'), 'utf8')) as {
  allow: Array<{ method: string; path: string; body: { allowed: string[]; scope_bound: string[] } | null }>;
};
const allowedKeys = (method: string, p: string) => {
  const b = ALLOW.allow.find((r) => r.method === method && r.path === p)!.body!;
  return new Set([...b.allowed, ...b.scope_bound]);
};

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const TOKEN = `${b64({ alg: 'HS256', typ: 'JWT', kid: 'gateway' })}.${b64({ sub: 'u', type: 'gateway' })}.sig`;
const DID = '11111111-1111-1111-1111-111111111111';
const PROJECT = '22222222-2222-2222-2222-222222222222';
const ORG = '33333333-3333-3333-3333-333333333333';

type Call = { method: string; path: string; authorization: string | null; upstream: Record<string, string>; body: string | null };
let calls: Call[] = [];

function backend() {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ method: init?.method ?? 'GET', path: url.pathname, upstream: upstreamOf(init), authorization: new Headers(init?.headers).get('authorization'), body: typeof init?.body === 'string' ? init.body : null });
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const doc = { id: DID, project_id: PROJECT, org_id: ORG, title: 'a doc', slug: 's', content: '', content_format: 'markdown', tags: [], updated_at: '2026-12-20T00:00:00Z' };
    if (url.pathname === '/api/v2/me') return json({ id: 'seat', org_id: ORG, project_id: PROJECT, project_name: 'P', type: 'human', role: 'member' });
    if (url.pathname === '/api/v2/docs' && init?.method === 'POST') return json(doc, 201);
    if (url.pathname === `/api/v2/docs/${DID}`) return json(doc);
    if (url.pathname === `/api/v2/docs/${DID}/comments`) return json({ id: 'c1', doc_id: DID, content: 'x' }, 201);
    return new Response('{}', { status: 404 });
  });
}

const ctx = () => ({ params: Promise.resolve({ id: DID }) });
const send = (p: string, method: string, body: unknown) =>
  new Request(`http://localhost${p}`, { method, headers: new Headers({ ...UPSTREAM, authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }), body: JSON.stringify(body) });
const seen = () => new Set(calls.map((c) => `${c.method} ${c.path.replace(DID, '{id}')}`));
const listed = (line: string) => new Set(HOPS.lines[line]!.map((x) => `${x.method} ${x.path}`));

describe('doc write lines with a second computer token — web → backend', () => {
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
    ['POST /api/docs', () => createPOST(send('/api/docs', 'POST', { project_id: PROJECT, title: 'T', slug: 's', content: 'c', icon: null, tags: ['a'], parent_id: DID })), 201],
    ['PATCH /api/docs/{id}', () => patchPATCH(send(`/api/docs/${DID}`, 'PATCH', { title: 'T2' }), ctx()), 200],
    ['POST /api/docs/{id}/comments', () => commentPOST(send(`/api/docs/${DID}/comments`, 'POST', { content: 'x' }), ctx()), 201],
  ];

  for (const [line, call, status] of cases) {
    it(`${line}: every backend call is a listed hop and carries the token unchanged`, async () => {
      const res = await call();
      expect(res.status).toBe(status);
      expect(calls.length).toBeGreaterThan(0);
      for (const c of calls) expect(c.authorization, `${c.method} ${c.path}`).toBe(`Bearer ${TOKEN}`);
      for (const c of calls) expect(c.upstream, `${c.method} ${c.path}`).toEqual(UPSTREAM);
      expect(seen()).toEqual(listed(line));
      expect(h.getServerSession).not.toHaveBeenCalled();     // the Bearer alone carried this: the cookie session was never needed
    });
  }

  it('the create sends the allow table\'s fields only (no `is_folder`, no `created_by`) and the project the caller named', async () => {
    const res = await createPOST(send('/api/docs', 'POST', { project_id: PROJECT, title: 'T', slug: 's' }));
    expect(res.status).toBe(201);
    const post = calls.find((c) => c.method === 'POST' && c.path === '/api/v2/docs')!;
    const sent = JSON.parse(post.body!) as Record<string, unknown>;
    const allowed = allowedKeys('POST', '/api/docs');
    for (const k of Object.keys(sent)) expect(allowed.has(k), `sent key «${k}» is not on the allow table`).toBe(true);
    expect(sent['project_id']).toBe(PROJECT);
    expect(sent['org_id']).toBe(ORG);
  });

  it('a create without `project_id` is refused before anything is sent: the web does not fill in a default project for a second computer', async () => {
    const res = await createPOST(send('/api/docs', 'POST', { title: 'T', slug: 's' }));
    expect(res.status).toBe(400);
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/v2/docs')).toBe(false);
  });

  it('a folder is not made from a second computer (v1 creates pages only): refused before anything is sent', async () => {
    const res = await createPOST(send('/api/docs', 'POST', { project_id: PROJECT, title: 'T', slug: 's', is_folder: true }));
    expect(res.status).toBe(400);
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/v2/docs')).toBe(false);
  });
});
