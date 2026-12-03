import { beforeEach, describe, expect, it, vi } from 'vitest';

// story 5083 — the web proxy hands `DELETE …/bindings` (take an application back) and `GET …/applied-scopes` to the backend paths; the query (`?project_id=` / `?scope=org`) rides with the same request
// (`proxyToFastapi` forwards the query string) and nothing here fills a default scope: the SERVER refuses a call that names none. GET bindings keeps going to its path.
const { proxyToFastapi } = vi.hoisted(() => ({ proxyToFastapi: vi.fn() }));
vi.mock('@/lib/fastapi-proxy', () => ({ proxyToFastapi }));

import { DELETE, GET } from './route';
import { GET as GET_SCOPES } from '../applied-scopes/route';

const ID = '5f0c2a3e-0000-4000-8000-000000000002';
const params = { params: Promise.resolve({ id: ID }) };

describe('/api/events/definitions/[id]/bindings · applied-scopes (proxy delegation)', () => {
  beforeEach(() => { proxyToFastapi.mockReset(); proxyToFastapi.mockResolvedValue(new Response(null, { status: 204 })); });

  it('⭐DELETE goes to the backend bindings path with the SAME request (its query is the scope)', async () => {
    const req = new Request(`http://localhost/api/events/definitions/${ID}/bindings?project_id=p1`, { method: 'DELETE' });
    const res = await DELETE(req, params);
    expect(res.status).toBe(204);
    expect(proxyToFastapi).toHaveBeenCalledTimes(1);
    expect(proxyToFastapi).toHaveBeenCalledWith(req, `/api/v2/events/definitions/${ID}/bindings`);
  });

  it('GET bindings still goes to the same backend path', async () => {
    const req = new Request(`http://localhost/api/events/definitions/${ID}/bindings?project_id=p1`);
    await GET(req, params);
    expect(proxyToFastapi).toHaveBeenCalledWith(req, `/api/v2/events/definitions/${ID}/bindings`);
  });

  it('GET applied-scopes goes to its backend path', async () => {
    const req = new Request(`http://localhost/api/events/definitions/${ID}/applied-scopes`);
    await GET_SCOPES(req, params);
    expect(proxyToFastapi).toHaveBeenCalledWith(req, `/api/v2/events/definitions/${ID}/applied-scopes`);
  });
});
