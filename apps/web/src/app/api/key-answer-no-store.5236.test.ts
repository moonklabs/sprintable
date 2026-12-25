/**
 * story 5236 — the answers that carry a freshly made API key's PLAINTEXT are never cached.
 *
 * The backend already answers those with `Cache-Control: no-store`, but the web port builds a NEW response from the backend's body (`apiSuccess`) and dropped the header — a web view or a middle cache could have kept the
 * one answer that holds the key. The real route handlers run; only the proxy and the auth helper are replaced. Held: each key-making POST answers with `Cache-Control: no-store`, the same envelope bytes as before,
 * and the same status; a refusal from the backend is passed through untouched.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ upstream: { current: new Response() }, proxied: [] as string[] }));
vi.mock('@/lib/auth-helpers', () => ({ getOrgProjectAuthContext: async () => ({ orgId: 'o', projectId: 'p', memberId: 'm' }) }));
vi.mock('@/lib/fastapi-proxy', () => {
  const answer = async (_req: Request, path: string) => {
    h.proxied.push(path);
    return h.upstream.current.clone();
  };
  return { proxyToFastapi: answer, proxyToFastapiWithParams: answer };
});

import { POST as agentsCreate } from './agents/route';
import { POST as agentKeyOne } from './agents/[id]/api-key/route';
import { POST as agentKeysPlural } from './agents/[id]/api-keys/route';
import { POST as recruit } from './agents/[id]/recruit/route';
import { POST as rotate } from './api-keys/rotate/route';
import { POST as memberKey } from './team-members/[id]/api-key/route';
import { POST as memberCreate } from './team-members/route';

const params = { params: Promise.resolve({ id: '11111111-1111-1111-1111-111111111111' }) };
const req = () => new Request('http://localhost/api/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'a', scope_mode: 'org' }) });
const KEY = { id: 'k', api_key: 'sk-secret-plaintext-0001', key_prefix: 'sk-secre' };

const LINES: Array<[string, () => Promise<Response>, number]> = [
  ['POST /api/agents/{id}/api-key', () => agentKeyOne(req(), params), 201],
  ['POST /api/agents/{id}/api-keys', () => agentKeysPlural(req(), params), 201],
  ['POST /api/api-keys/rotate', () => rotate(req()), 200],
  ['POST /api/team-members/{id}/api-key', () => memberKey(req(), params), 200],
  ['POST /api/agents', () => agentsCreate(req()), 200],
  ['POST /api/agents/{id}/recruit', () => recruit(req(), params), 200],
  ['POST /api/team-members (an agent)', () => memberCreate(new Request('http://localhost/api/team-members', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'agent', name: 'a', project_id: '22222222-2222-2222-2222-222222222222', org_id: '33333333-3333-3333-3333-333333333333' }) })), 200],
];

describe('the answer that holds a new key is never cached (story 5236)', () => {
  beforeEach(() => {
    h.proxied.length = 0;
    h.upstream.current = new Response(JSON.stringify(KEY), { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  });

  it.each(LINES)('%s answers no-store with the same envelope and status', async (_name, call, status) => {
    const res = await call();
    expect(res.status).toBe(status);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ data: KEY, error: null, meta: null });
    expect(h.proxied).toHaveLength(1);
  });

  it.each(LINES)('%s passes a backend refusal through untouched', async (_name, call) => {
    h.upstream.current = new Response(JSON.stringify({ data: null, error: { code: 'FORBIDDEN', message: 'secret_op_forbidden' }, meta: null }), { status: 403, headers: { 'content-type': 'application/json' } });
    const res = await call();
    expect(res.status).toBe(403);
    expect((await res.json()).error.message).toBe('secret_op_forbidden');
  });
});
