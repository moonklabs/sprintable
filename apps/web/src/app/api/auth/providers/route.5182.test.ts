// story 5182 AC3 — GET /api/auth/providers: exactly two booleans reach the page; a server that cannot answer is an error status, never a yes.
import { describe, expect, it, vi } from 'vitest';

const { backendFetchMock } = vi.hoisted(() => ({ backendFetchMock: vi.fn() }));
vi.mock('@/lib/backend-fetch', () => ({ backendFetch: backendFetchMock }));
vi.mock('@/lib/fastapi-url', () => ({ fastapiBaseUrl: () => 'http://backend.test' }));

import { GET } from './route';

const ask = () => GET(new Request('http://web.test/api/auth/providers'));

describe('[SID:5182 AC3] GET /api/auth/providers', () => {
  it('asks the server\'s own answer and hands on only the two booleans (nothing else the server sent)', async () => {
    backendFetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ data: { google: true, apple: false, client_id: 'LEAK', secret: 'LEAK' }, error: null }), { status: 200 }));
    const res = await ask();
    expect(backendFetchMock.mock.calls.at(-1)![0]).toBe('http://backend.test/api/v2/auth/providers');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { google: true, apple: false } });
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });
  it('a value that is not a real true is false', async () => {
    backendFetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ data: { google: 'true', apple: 1 } }), { status: 200 }));
    expect(await (await ask()).json()).toEqual({ data: { google: false, apple: false } });
  });
  it('a server that cannot answer is passed on as its error status — no data', async () => {
    backendFetchMock.mockResolvedValueOnce(new Response('boom', { status: 503 }));
    const res = await ask();
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.data).toBeUndefined();
    expect(body.error.code).toBe('PROVIDERS_UNAVAILABLE');
  });
  it('an answer that is not JSON is «none», not a throw', async () => {
    backendFetchMock.mockResolvedValueOnce(new Response('<html>', { status: 200 }));
    expect(await (await ask()).json()).toEqual({ data: { google: false, apple: false } });
  });
});
