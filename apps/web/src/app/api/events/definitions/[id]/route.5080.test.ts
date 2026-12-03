import { beforeEach, describe, expect, it, vi } from 'vitest';

// story 5080 — the web proxy hands DELETE /api/events/definitions/{id} to the backend path (the SERVER decides what may be deleted: a used one · applied · repeating → 409 in its own sentence · a default 403 · another organisation's 404).
// PATCH (turn off / edit) keeps going to the same path — the delete road must not take its place.
const { proxyToFastapi } = vi.hoisted(() => ({ proxyToFastapi: vi.fn() }));
vi.mock('@/lib/fastapi-proxy', () => ({ proxyToFastapi }));

import { DELETE, PATCH } from './route';

const ID = '5f0c2a3e-0000-4000-8000-000000000001';
const params = { params: Promise.resolve({ id: ID }) };

describe('/api/events/definitions/[id] (proxy delegation)', () => {
  beforeEach(() => { proxyToFastapi.mockReset(); proxyToFastapi.mockResolvedValue(new Response(null, { status: 204 })); });

  it('⭐DELETE goes to the backend definition path with the same request (204 and every refusal pass through as they are)', async () => {
    const req = new Request(`http://localhost/api/events/definitions/${ID}`, { method: 'DELETE' });
    const res = await DELETE(req, params);
    expect(res.status).toBe(204);
    expect(proxyToFastapi).toHaveBeenCalledTimes(1);
    expect(proxyToFastapi).toHaveBeenCalledWith(req, `/api/v2/events/definitions/${ID}`);
  });

  it('PATCH still goes to the same backend path', async () => {
    const req = new Request(`http://localhost/api/events/definitions/${ID}`, { method: 'PATCH', body: JSON.stringify({ enabled: false }) });
    await PATCH(req, params);
    expect(proxyToFastapi).toHaveBeenCalledWith(req, `/api/v2/events/definitions/${ID}`);
  });
});
