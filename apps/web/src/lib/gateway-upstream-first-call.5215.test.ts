// @vitest-environment node
/**
 * story 5215 — the FIRST call of many routes (a document's comments, a story's activities …) is «who is this?» (`/api/v2/me`), made before anything of lib/storage is loaded. It must carry the four headers of a second
 * computer's request by itself. This file loads lib/auth-helpers ONLY: lib/storage/factory registers a provider when it is loaded, and with it here a road that forgot the headers would look right.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db/server', () => ({ getServerSession: async () => null }));
vi.mock('@/lib/storage/factory', () => { throw new Error('lib/storage must not be loaded here'); });

import { getAuthContext, getOrgProjectAuthContext } from '@/lib/auth-helpers';
import { UPSTREAM } from '@/test-utils/gateway-upstream';

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const GATEWAY = `${b64({ alg: 'HS256', typ: 'JWT', kid: 'gateway' })}.${b64({ sub: 'u', type: 'gateway' })}.sig`;
let server: http.Server;
let four: string[][] = [];

beforeAll(async () => {
  server = http.createServer((q, s) => {
    four.push(q.rawHeaders.flatMap((k, i) => (i % 2 === 0 && /^(origin|sec-fetch-.*)$/i.test(k) ? [`${k.toLowerCase()}: ${q.rawHeaders[i + 1]}`] : [])).sort());
    s.setHeader('content-type', 'application/json');
    s.end(JSON.stringify({ id: 'm', org_id: 'o', project_id: null, project_name: null, type: 'human' }));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  vi.stubEnv('SPRINTABLE_API_ORIGIN', `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
});
afterAll(() => { vi.unstubAllEnvs(); server.closeAllConnections(); server.close(); });
beforeEach(() => { four = []; });

const ask = (token: string, more: Record<string, string>) => new Request('http://127.0.0.1:3000/api/docs/d/comments', { headers: { authorization: `Bearer ${token}`, ...more } });

describe.each([['getOrgProjectAuthContext', getOrgProjectAuthContext], ['getAuthContext', getAuthContext]])('%s, with nothing of lib/storage loaded', (_name, who) => {
  it('a second computer: each of the four exactly once, as it came', async () => {
    expect((await who(ask(GATEWAY, UPSTREAM)))?.org_id).toBe('o');
    expect(four).toEqual([Object.entries(UPSTREAM).map(([k, v]) => `${k}: ${v}`).sort()]);
  });

  it('one missing: none is handed on (node writes a sec-fetch-mode of its own, so three would arrive as four)', async () => {
    const { 'sec-fetch-mode': _left, ...three } = UPSTREAM;
    await who(ask(GATEWAY, three));
    expect(four).toHaveLength(1);
    expect(four[0]!.filter((l) => !l.startsWith('sec-fetch-mode:'))).toEqual([]);
  });

  it('an API key: none, also when its request came with them', async () => {
    await who(ask('sk_live_abc', UPSTREAM));
    expect(four).toHaveLength(1);
    expect(four[0]!.filter((l) => !l.startsWith('sec-fetch-mode:'))).toEqual([]);
  });
});
