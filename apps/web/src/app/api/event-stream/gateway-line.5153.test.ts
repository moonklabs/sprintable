/**
 * story 5153 ① (B4) — the WEB half of «a second computer's event line: `GET /api/event-stream`», web → backend.
 *
 * The real route handler runs; only the network is replaced (a recorder). The request carries ONLY `Authorization: Bearer <gateway token>` (no cookie). Held: the web makes ONE backend call, the hop
 * listed in contracts/wp-gateway-web-hops-v1.json (`GET /api/v2/events/stream`, no `/api/v2/me` before it), with the token UNCHANGED; the query it sends is exactly the hop's keys (`member_id`,
 * `last_event_id`) and nothing the screen added (`since_timestamp`, `project_id`, `org_id`, …); the `Last-Event-ID` header is used only when the query names none.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { UPSTREAM, upstreamOf } from '@/test-utils/gateway-upstream';

const h = vi.hoisted(() => ({ getServerSession: vi.fn() }));
vi.mock('@/lib/db/server', () => ({ getServerSession: h.getServerSession }));

import { GET } from './route';

const HOPS = JSON.parse(readFileSync(path.resolve(__dirname, '../../../../../../contracts/wp-gateway-web-hops-v1.json'), 'utf8')) as {
  lines: Record<string, Array<{ method: string; path: string; query: string[] }>>;
};
const LINE = HOPS.lines['GET /api/event-stream']!;

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const TOKEN = `${b64({ alg: 'HS256', typ: 'JWT', kid: 'gateway' })}.${b64({ sub: 'u', type: 'gateway' })}.sig`;
const SEAT = '44444444-4444-4444-4444-444444444444';
const LAST = '55555555-5555-4555-8555-555555555555';
const OTHER = '66666666-6666-4666-8666-666666666666';

const ORIGINAL_ENV = { ...process.env };
let fetchMock: ReturnType<typeof vi.fn>;

const call = (qs: string, headers: Record<string, string> = {}) =>
  GET(new Request(`http://localhost/api/event-stream${qs}`, { headers: { ...UPSTREAM, authorization: `Bearer ${TOKEN}`, ...headers } }) as unknown as Parameters<typeof GET>[0]);
const sent = () => fetchMock.mock.calls.map((c) => ({ url: new URL(String(c[0])), init: c[1] as RequestInit }));

describe('the event line with a second computer token — web → backend', () => {
  beforeEach(() => {
    h.getServerSession.mockReset();
    h.getServerSession.mockResolvedValue(null);          // no cookie, no session: only the Bearer can open this
    process.env = { ...ORIGINAL_ENV };
    delete process.env['REALTIME_URL'];
    process.env['NEXT_PUBLIC_FASTAPI_URL'] = 'http://backend.test';
    fetchMock = vi.fn(async () => new Response('event: heartbeat\ndata: {}\n\n', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    vi.unstubAllGlobals();
  });

  it('makes exactly the one hop of the hops contract, with the token unchanged and no cookie session asked', async () => {
    const res = await call(`?member_id=${SEAT}&last_event_id=${LAST}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    const calls = sent();
    expect(calls.map((c) => `GET ${c.url.pathname}`)).toEqual(LINE.map((x) => `${x.method} ${x.path}`));
    expect((calls[0]!.init.headers as Record<string, string>)['Authorization']).toBe(`Bearer ${TOKEN}`);
    expect(upstreamOf(calls[0]!.init)).toEqual(UPSTREAM);
    expect(h.getServerSession).not.toHaveBeenCalled();
  });

  it('sends the hop\'s query keys and nothing the screen added', async () => {
    await call(`?member_id=${SEAT}&last_event_id=${LAST}&since_timestamp=2026-12-20T00:00:00Z&project_id=${OTHER}&org_id=${OTHER}&x=1`);
    const keys = [...sent()[0]!.url.searchParams.keys()].sort();
    expect(keys).toEqual([...LINE[0]!.query].sort());
    expect(sent()[0]!.url.searchParams.get('member_id')).toBe(SEAT);
    expect(sent()[0]!.url.searchParams.get('last_event_id')).toBe(LAST);
  });

  it('names no seat when the screen names none (the backend\'s own 400 answers; the web adds no seat of its own)', async () => {
    await call('');
    expect(sent()[0]!.url.searchParams.has('member_id')).toBe(false);
  });

  it('the `Last-Event-ID` header stands in for `last_event_id` only when the query names none', async () => {
    await call(`?member_id=${SEAT}`, { 'last-event-id': LAST });
    expect(sent()[0]!.url.searchParams.get('last_event_id')).toBe(LAST);
    fetchMock.mockClear();
    await call(`?member_id=${SEAT}&last_event_id=${OTHER}`, { 'last-event-id': LAST });
    expect(sent()[0]!.url.searchParams.get('last_event_id')).toBe(OTHER);
  });

  it('a backend refusal (another seat is 403) comes back as the same status and no stream', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{"detail":"no"}', { status: 403 }));
    const res = await call(`?member_id=${OTHER}`);
    expect(res.status).toBe(403);
    expect(res.headers.get('content-type') ?? '').not.toContain('text/event-stream');
  });
});
