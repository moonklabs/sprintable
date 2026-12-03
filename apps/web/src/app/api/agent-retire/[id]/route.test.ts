import { beforeEach, describe, expect, it, vi } from 'vitest';

const { proxyToFastapiWithParams, getOrgProjectAuthContext } = vi.hoisted(() => ({ proxyToFastapiWithParams: vi.fn(), getOrgProjectAuthContext: vi.fn() }));

vi.mock('@/lib/fastapi-proxy', () => ({ proxyToFastapiWithParams }));
vi.mock('@/lib/auth-helpers', () => ({ getOrgProjectAuthContext }));

import { POST } from './route';

const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const req = (body: unknown) => new Request('http://test/api/agent-retire/a-1', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('/api/agent-retire/[id] (story 5122)', () => {
  beforeEach(() => { proxyToFastapiWithParams.mockReset(); getOrgProjectAuthContext.mockReset(); getOrgProjectAuthContext.mockResolvedValue({ rateLimitExceeded: false }); });

  it('POST — the backend\'s POST /api/v2/agent-retire/[id] with that id; the answer is wrapped as { data }', async () => {
    const plan = { agent_id: 'a-1', dry_run: true, agents: 1, open_stories: 2, rows: {}, refused: null };
    proxyToFastapiWithParams.mockResolvedValue(ok(plan));
    const request = req({ dry_run: true });
    const resp = await POST(request, { params: Promise.resolve({ id: 'a-1' }) });
    expect(proxyToFastapiWithParams).toHaveBeenCalledWith(request, '/api/v2/agent-retire/[id]', { id: 'a-1' });
    expect(resp.status).toBe(200);
    await expect(resp.json()).resolves.toEqual({ data: plan, error: null, meta: null });
  });

  it('POST — a refusal (a named error code) passes through untouched', async () => {
    proxyToFastapiWithParams.mockResolvedValue(ok({ error: { code: 'AGENT_RETIRE_STILL_ACTIVE' } }, 409));
    const resp = await POST(req({}), { params: Promise.resolve({ id: 'a-1' }) });
    expect(resp.status).toBe(409);
    await expect(resp.json()).resolves.toEqual({ error: { code: 'AGENT_RETIRE_STILL_ACTIVE' } });
  });

  it('POST — no session is 401 and the backend is never asked', async () => {
    getOrgProjectAuthContext.mockResolvedValue(null);
    const resp = await POST(req({}), { params: Promise.resolve({ id: 'a-1' }) });
    expect(resp.status).toBe(401);
    expect(proxyToFastapiWithParams).not.toHaveBeenCalled();
  });

  it('POST — over the rate limit is 429 and the backend is never asked', async () => {
    getOrgProjectAuthContext.mockResolvedValue({ rateLimitExceeded: true, rateLimitRemaining: 0, rateLimitResetAt: 1 });
    const resp = await POST(req({}), { params: Promise.resolve({ id: 'a-1' }) });
    expect(resp.status).toBe(429);
    expect(proxyToFastapiWithParams).not.toHaveBeenCalled();
  });
});
