/**
 * story 5215 — every line a second computer may ask is OPEN to it: the real route handler runs with the REAL session reader and a request that carries only `Authorization: Bearer <gateway token>` and no cookie.
 *
 * Why this file: the picture line answered 401 to every second computer while its own tests were green — they stood in for `getServerSession` and gave it a session no second computer has. So nothing of ours is stood in
 * for here: only Next's own `cookies()` / `headers()` (there is no request scope in a unit test) and the network. The lines are read from contracts/wp-gateway-allow-v1.json, the line a whole picture is handed on to
 * included, so a new line is held the day it is written.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { UPSTREAM } from '@/test-utils/gateway-upstream';

const h = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock('next/headers', () => ({
  headers: async () => h.headers,
  cookies: async () => ({ get: () => undefined, getAll: () => [], has: () => false }),
}));

interface Line { method: string; path: string }
const TABLE = JSON.parse(readFileSync(path.resolve(__dirname, '../../../../contracts/wp-gateway-allow-v1.json'), 'utf8')) as { allow: Line[]; app_rows: { hands_on_to?: Line }[] };
const LINES: Line[] = [...TABLE.allow, ...TABLE.app_rows.flatMap((r) => (r.hands_on_to ? [r.hands_on_to] : []))];

const ID = '11111111-1111-4111-8111-111111111111';
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const TOKEN = `${b64({ alg: 'HS256', typ: 'JWT', kid: 'gateway' })}.${b64({ sub: 'u', type: 'gateway' })}.sig`;

/** the route file of a line and the names of its open segments (`[id]`), found in the folders as Next finds them: the segment's own folder first */
function routeOf(line: Line): { file: string; params: Record<string, string> } {
  let at = path.resolve(__dirname, '../app'); const params: Record<string, string> = {};
  for (const s of line.path.split('/').filter(Boolean)) {
    if (!s.startsWith('{') && existsSync(path.join(at, s))) { at = path.join(at, s); continue; }
    const open = readdirSync(at).find((d) => /^\[[^.\]]+\]$/.test(d));
    if (!open) throw new Error(`no route folder for ${line.path} at ${s}`);
    params[open.slice(1, -1)] = s === '{index}' ? '0' : ID;
    at = path.join(at, open);
  }
  return { file: path.join(at, 'route.ts'), params };
}

const ORIGINAL_ENV = { ...process.env };
let asked: { url: string; authorization: string | null }[] = [];

async function ask(line: Line, authorization: string | null): Promise<Response> {
  const { file, params } = routeOf(line);
  const picture = line.path.endsWith('/attachments');
  const form = new FormData(); form.append('file', new File([new Uint8Array([0xff, 0xd8, 0xff])], 'a.jpg', { type: 'image/jpeg' }));
  const init: RequestInit = { method: line.method, headers: { ...UPSTREAM, ...(authorization ? { authorization } : {}), ...(line.method === 'GET' || picture ? {} : { 'content-type': 'application/json' }) } };
  if (line.method !== 'GET') init.body = picture ? form : JSON.stringify({ project_id: ID, title: 't', content: 'c', status: 'in-progress', type: 'group', participant_ids: [ID] });
  const { NextRequest } = await import('next/server');
  const request = new NextRequest(`http://localhost${line.path.replace('{index}', '0').replace(/\{[a-z_]+\}/g, ID)}?project_id=${ID}&member_id=${ID}`, init as ConstructorParameters<typeof NextRequest>[1]);
  h.headers = request.headers;
  const handlers = (await import(/* @vite-ignore */ file)) as Record<string, (r: unknown, c: unknown) => Promise<Response>>;
  return handlers[line.method]!(request, { params: Promise.resolve(params) });
}

describe('every line of the allow table is open to a second computer (no cookie, the gateway token alone)', () => {
  beforeEach(() => {
    asked = [];
    process.env = { ...ORIGINAL_ENV, NEXT_PUBLIC_FASTAPI_URL: 'http://backend.test', JWT_SECRET: 'x'.repeat(40) };
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      asked.push({ url: String(input instanceof Request ? input.url : input), authorization: new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).get('authorization') });
      return new Response(JSON.stringify({ id: ID, url: 'u', name: 'n', content_type: 'image/jpeg', size: 1, data: [], total: 0 }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));
  });
  afterEach(() => { process.env = { ...ORIGINAL_ENV }; vi.unstubAllGlobals(); });

  it('reads the lines it is about, the picture\'s among them', () => {
    expect(LINES.length).toBeGreaterThan(30);
    expect(LINES).toContainEqual(expect.objectContaining({ method: 'POST', path: '/api/conversations/{conversation_id}/attachments' }));
  });

  it.each(LINES.map((l) => [`${l.method} ${l.path}`, l] as const))('⭐%s reaches the backend with the token as it came', async (_name, line) => {
    const res = await ask(line, `Bearer ${TOKEN}`);
    expect(asked.length, `answered ${res.status} and asked the backend nothing`).toBeGreaterThan(0);
    expect(res.status).not.toBe(401);
    expect(asked.every((a) => a.authorization === `Bearer ${TOKEN}`)).toBe(true);
  });
});
