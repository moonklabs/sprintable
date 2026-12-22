import { expect, it, vi } from 'vitest';
import { GET } from './route';

const { proxy } = vi.hoisted(() => ({ proxy: vi.fn(async (_r: unknown, _p: string) => new Response('{}')) }));
vi.mock('@/lib/fastapi-proxy', () => ({ proxyToFastapi: proxy }));

it('asks the backend for that one attachment of that message, each value one segment of the path', async () => {
  const req = new Request('http://x/');
  await GET(req as never, { params: Promise.resolve({ conversation_id: 'c1', message_id: 'm1', index: '2' }) });
  expect(proxy.mock.calls[0]).toEqual([req, '/api/v2/conversations/c1/messages/m1/attachments/2/content']);
  await GET(req as never, { params: Promise.resolve({ conversation_id: '../c', message_id: 'm?x', index: '0/..' }) });
  expect(proxy.mock.calls[1]![1]).toBe('/api/v2/conversations/..%2Fc/messages/m%3Fx/attachments/0%2F../content');
});
