import { beforeEach, describe, expect, it, vi } from 'vitest';

// 837a36c4(Group B b6): proxy 위임 리팩토링 후 stale 재작성 — proxyToFastapiWithParams(경로 템플릿+{id})·auth 게이트.
const { getOrgProjectAuthContext, proxyToFastapiWithParams, proxyToFastapi } = vi.hoisted(() => ({
  getOrgProjectAuthContext: vi.fn(), proxyToFastapiWithParams: vi.fn(), proxyToFastapi: vi.fn(),
}));
vi.mock('@/lib/auth-helpers', () => ({ getOrgProjectAuthContext }));
vi.mock('@/lib/fastapi-proxy', () => ({ proxyToFastapiWithParams, proxyToFastapi }));

import { GET, PATCH, DELETE } from './route';

const ID = 'tm-1';
const TPL = '/api/v2/team-members/[id]';
const ctx = () => ({ params: Promise.resolve({ id: ID }) });
const agent = () => ({ id: 'a', type: 'agent', rateLimitExceeded: false, rateLimitRemaining: 299, rateLimitResetAt: 0 });
const okRes = (b: unknown = { ok: 1 }) =>
  new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
const req = (m = 'GET') => new Request(`http://localhost/x/${ID}`, { method: m });

describe('/api/team-members/[id] (proxyWithParams 위임)', () => {
  beforeEach(() => { getOrgProjectAuthContext.mockReset(); proxyToFastapiWithParams.mockReset(); proxyToFastapi.mockReset(); getOrgProjectAuthContext.mockResolvedValue(agent()); });
  for (const [name, fn] of [['GET', GET], ['PATCH', PATCH], ['DELETE', DELETE]] as const) {
    it(`${name}: 401 when unauthenticated`, async () => {
      getOrgProjectAuthContext.mockResolvedValue(null);
      expect((await fn(req(name), ctx())).status).toBe(401);
      expect(proxyToFastapiWithParams).not.toHaveBeenCalled();
      expect(proxyToFastapi).not.toHaveBeenCalled();
    });
    // story 5228 (AC2): GET is one plain proxy call (the allow table reads it); PATCH and DELETE keep the path template + {id}
    const call = name === 'GET' ? proxyToFastapi : proxyToFastapiWithParams;
    it(`${name}: delegates with the server path`, async () => {
      call.mockResolvedValue(okRes());
      const res = await fn(req(name), ctx());
      expect(res.status).toBe(200);
      if (name === 'GET') expect(proxyToFastapi).toHaveBeenCalledWith(expect.anything(), `/api/v2/team-members/${ID}`);
      else expect(proxyToFastapiWithParams).toHaveBeenCalledWith(expect.anything(), TPL, { id: ID });
    });
    it(`${name}: passes through proxy errors`, async () => {
      call.mockResolvedValue(new Response('e', { status: 404 }));
      expect((await fn(req(name), ctx())).status).toBe(404);
    });
  }
});
