// @vitest-environment node
/**
 * story 5215 — what REALLY arrives at the backend when a second computer's request passes the web: the real `fetch` of this node, a real HTTP server, the real route code. The other tests of these lines replace the
 * network, so they cannot see what `fetch` itself adds (`sec-fetch-mode`) — and the backend refuses a header that comes twice. Held: each of the four exactly ONCE, with the value the request came with, on the three
 * roads to the backend (the proxy: a read and a message sent · the event stream · a repository); one that did not come is not made up; a person's own request carries none of them.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ incoming: { current: new Headers() }, session: vi.fn() }));
vi.mock('next/headers', () => ({ headers: async () => h.incoming.current, cookies: async () => ({ get: () => undefined }) }));
vi.mock('@/lib/db/server', () => ({ getServerSession: h.session }));

import { GET as roomsGET } from '@/app/api/conversations/route';
import { POST as messagePOST } from '@/app/api/conversations/[conversation_id]/messages/route';
import { GET as streamGET } from '@/app/api/event-stream/route';
import { createStoryRepository } from '@/lib/storage/factory';
import { UPSTREAM } from '@/test-utils/gateway-upstream';

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const GATEWAY = `${b64({ alg: 'HS256', typ: 'JWT', kid: 'gateway' })}.${b64({ sub: 'u', type: 'gateway' })}.sig`;
const PERSON = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: 'u' })}.sig`;
const ROOM = '11111111-1111-4111-8111-111111111111';

let server: http.Server;
let arrived: Array<{ path: string; four: string[]; authorization: string[] }> = [];
const ENV = { ...process.env };

/** the lines of the wire as they came, a repeated one twice */
const lines = (raw: string[], want: RegExp) => raw.flatMap((k, i) => (i % 2 === 0 && want.test(k) ? [`${k.toLowerCase()}: ${raw[i + 1]}`] : [])).sort();

beforeAll(async () => {
  server = http.createServer((q, s) => {
    arrived.push({ path: q.url ?? '', four: lines(q.rawHeaders, /^(origin|sec-fetch-.*)$/i), authorization: lines(q.rawHeaders, /^authorization$/i) });
    q.resume();
    if (q.url?.startsWith('/api/v2/events/stream')) { s.setHeader('content-type', 'text/event-stream'); s.end('event: heartbeat\ndata: {}\n\n'); return; }
    s.setHeader('content-type', 'application/json'); s.end('[]');
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
});
afterAll(() => { server.closeAllConnections(); server.close(); });
beforeEach(() => {
  arrived = [];
  h.session.mockReset(); h.session.mockResolvedValue(null);
  process.env = { ...ENV, SPRINTABLE_API_ORIGIN: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  delete process.env['REALTIME_URL'];
});
afterEach(() => { process.env = { ...ENV }; });

function incoming(token: string, four: Record<string, string>, more: Record<string, string> = {}): Headers {
  h.incoming.current = new Headers({ ...four, ...more, authorization: `Bearer ${token}` });
  return h.incoming.current;
}
const ask = (path: string, headers: Headers, init: RequestInit = {}) => new Request(`http://127.0.0.1:3000${path}`, { ...init, headers }) as never;

const ROADS: Array<[string, (token: string, four: Record<string, string>) => Promise<unknown>]> = [
  ['the proxy, a read (the list of rooms)', (t, f) => roomsGET(ask('/api/conversations?limit=5', incoming(t, f)))],
  ['the proxy, a write (a message sent)', (t, f) => messagePOST(ask(`/api/conversations/${ROOM}/messages`, incoming(t, f, { 'content-type': 'application/json' }), { method: 'POST', body: '{"content":"hi"}' }), { params: Promise.resolve({ conversation_id: ROOM }) } as never)],
  ['the event stream', async (t, f) => { const r = await streamGET(ask(`/api/event-stream?member_id=${ROOM}`, incoming(t, f))); await r.text(); }],
  ['a repository (the stories)', async (t, f) => { incoming(t, f); await (await createStoryRepository()).list({} as never).catch(() => undefined); }],
];

describe('the four headers on the wire to the backend', () => {
  it.each(ROADS)('%s: a second computer\'s request carries each exactly once, as it came', async (_name, go) => {
    await go(GATEWAY, UPSTREAM);
    expect(arrived).toHaveLength(1);
    expect(arrived[0]!.authorization).toEqual([`authorization: Bearer ${GATEWAY}`]);
    expect(arrived[0]!.four).toEqual(Object.entries(UPSTREAM).map(([k, v]) => `${k}: ${v}`).sort());
  });

  it.each(ROADS)('%s: one that did not come is not made up, and the others are then not handed on (the backend refuses such a request, as it should)', async (_name, go) => {
    const { 'sec-fetch-mode': _left, ...three } = UPSTREAM; // (this one, because node writes it: three handed on would arrive as four)
    await go(GATEWAY, three);
    expect(arrived).toHaveLength(1);
    expect(arrived[0]!.four.filter((l) => !l.startsWith('sec-fetch-mode:'))).toEqual([]); // (`sec-fetch-mode` is node's own)
  });

  it.each(ROADS)('%s: anybody else\'s request carries none of them, also when it came with them', async (_name, go) => {
    h.session.mockResolvedValue({ access_token: PERSON });
    await go(PERSON, UPSTREAM);
    expect(arrived).toHaveLength(1);
    for (const a of arrived) expect(a.four.filter((l) => !l.startsWith('sec-fetch-mode:'))).toEqual([]);
  });
});
