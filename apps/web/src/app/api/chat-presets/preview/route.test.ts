// story 5064 (K4 · W2) — a template named «preview»: the static preview route is matched before `[name]`, so the writes of `[name]` (PUT · DELETE) must go through to the backend from here too. Revert (drop PUT or DELETE) → RED.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { proxyMock } = vi.hoisted(() => ({ proxyMock: vi.fn() }));
vi.mock('@/lib/fastapi-proxy', () => ({ proxyToFastapi: (...args: unknown[]) => proxyMock(...args) }));

import { DELETE, POST, PUT } from './route';

beforeEach(() => { proxyMock.mockReset(); proxyMock.mockResolvedValue(new Response('{}')); });

describe('/api/chat-presets/preview', () => {
  it.each([['POST', POST], ['PUT', PUT], ['DELETE', DELETE]] as const)('⭐%s goes to the backend\'s /preview path (the backend splits them by method)', async (method, handler) => {
    const req = new Request('http://x/api/chat-presets/preview', { method });
    await handler(req);
    expect(proxyMock).toHaveBeenCalledWith(req, '/api/v2/chat-presets/preview');
  });
});
