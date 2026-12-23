// story 4847 — where a chat attachment goes, and what a room with no project says.
//
// The web uploads straight to storage (it does not pass through the server), so the web route is the first place a room with no project meets an attachment: it refuses with the SAME
// coded envelope the server uses (400 `ATTACHMENT_NEEDS_PROJECT`) BEFORE a file is put in storage (an unregistered file would be left behind). Once the server names the room's storage
// prefix (4846 PR2 · AC6: `attachment_path_prefix` on the single-room answer) the same upload is accepted — the refusal tests below are the ones that flip then.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getServerSession, backendFetch, putObject } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  backendFetch: vi.fn(),
  putObject: vi.fn(),
}));

vi.mock('@/lib/db/server', () => ({ getServerSession }));
vi.mock('@/lib/backend-fetch', () => ({ backendFetch }));
vi.mock('@/lib/storage/factory', () => ({ createStorageService: async () => ({ putObject }) }));
vi.mock('@/lib/fastapi-url', () => ({ fastapiBaseUrl: () => 'http://backend.test' }));

import { POST } from './route';
import { UPSTREAM, upstreamOf } from '@/test-utils/gateway-upstream';

const ORG = 'org-1';
const CONV = 'conv-1';
const PROJ = 'proj-1';

function request(): Request {
  const form = new FormData();
  form.append('file', new File(['hello'], 'my file.txt', { type: 'text/plain' }));
  return new Request(`http://localhost/api/conversations/${CONV}/attachments`, { method: 'POST', body: form });
}
const call = () => POST(request() as never, { params: Promise.resolve({ conversation_id: CONV }) });
const room = (body: Record<string, unknown>, status = 200) => backendFetch.mockResolvedValue(new Response(JSON.stringify(body), { status }));

beforeEach(() => {
  getServerSession.mockReset().mockResolvedValue({ access_token: 'tok' });
  backendFetch.mockReset();
  putObject.mockReset().mockResolvedValue({ url: 'https://storage.test/obj' });
});

describe('POST /api/conversations/{id}/attachments — a room with a project (as before)', () => {
  it('⭐builds the path from the room\'s organization and project', async () => {
    room({ project_id: PROJ, org_id: ORG });
    const res = await call();
    expect(res.status).toBe(200);
    const path = putObject.mock.calls[0]![1] as string;
    expect(path).toMatch(new RegExp(`^org/${ORG}/project/${PROJ}/chat/${CONV}/[0-9a-f-]{36}-my_file\\.txt$`));
    expect(await res.json()).toMatchObject({ url: 'https://storage.test/obj', name: 'my file.txt', content_type: 'text/plain', size: 5 });
  });

  it('a room that cannot be read stays 403 / 404 (nothing is put in storage)', async () => {
    room({}, 403);
    expect((await call()).status).toBe(403);
    room({}, 500);
    expect((await call()).status).toBe(404);
    expect(putObject).not.toHaveBeenCalled();
  });
});

describe('POST /api/conversations/{id}/attachments — a room with no project (4846 PR1 contract; flips with PR2 AC6)', () => {
  it('⭐is refused with the server\'s own coded envelope — 400 ATTACHMENT_NEEDS_PROJECT — and nothing is put in storage', async () => {
    room({ project_id: null, org_id: ORG });
    const res = await call();
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body).toMatchObject({ data: null, error: { code: 'ATTACHMENT_NEEDS_PROJECT' }, meta: null });
    expect(putObject).not.toHaveBeenCalled();
  });

  it('a room whose project is absent from the answer is the same refusal (not a 422 with no reason)', async () => {
    room({ org_id: ORG });
    expect((await call()).status).toBe(400);
  });

  it('⭐once the server names the room\'s prefix the upload is accepted and goes under it (the PR2 flip)', async () => {
    room({ project_id: null, org_id: ORG, attachment_path_prefix: `org/${ORG}/chat/${CONV}/` });
    const res = await call();
    expect(res.status).toBe(200);
    expect(putObject.mock.calls[0]![1]).toMatch(new RegExp(`^org/${ORG}/chat/${CONV}/[0-9a-f-]{36}-my_file\\.txt$`));
  });

  it('a prefix with a project in it is taken too (the server builds both shapes)', async () => {
    room({ project_id: PROJ, org_id: ORG, attachment_path_prefix: `org/${ORG}/project/${PROJ}/chat/${CONV}/` });
    expect((await call()).status).toBe(200);
    expect(putObject.mock.calls[0]![1]).toMatch(new RegExp(`^org/${ORG}/project/${PROJ}/chat/${CONV}/`));
  });
});

describe('POST /api/conversations/{id}/attachments — a prefix is taken only when it is this organization\'s and this room\'s', () => {
  const bad = (name: string, prefix: string) =>
    it(`⭐${name} → ignored (a room with no project is then refused, a room with one keeps its own path)`, async () => {
      room({ project_id: null, org_id: ORG, attachment_path_prefix: prefix });
      expect((await call()).status).toBe(400);
      room({ project_id: PROJ, org_id: ORG, attachment_path_prefix: prefix });
      expect((await call()).status).toBe(200);
      expect(putObject.mock.calls.at(-1)![1]).toMatch(new RegExp(`^org/${ORG}/project/${PROJ}/chat/${CONV}/`));
    });

  bad('another room\'s id', `org/${ORG}/chat/conv-2/`);
  bad('another organization', `org/other-org/chat/${CONV}/`);
  bad('a dot segment', `org/${ORG}/chat/../chat/${CONV}/`);
  bad('no trailing slash', `org/${ORG}/chat/${CONV}`);
  bad('a different shape', `org/${ORG}/docs/${CONV}/`);
  bad('a double slash', `org/${ORG}//chat/${CONV}/`);
  bad('a backslash', `org/${ORG}/chat\\${CONV}/`);
  bad('a dot segment standing for the project', `org/${ORG}/project/../chat/${CONV}/`);
  bad('a single-dot segment standing for the project', `org/${ORG}/project/./chat/${CONV}/`);
  bad('a backslash inside the project segment', `org/${ORG}/project/p\\1/chat/${CONV}/`);
  bad('one extra last character after the room id (a name outside the room\'s folder)', `org/${ORG}/chat/${CONV}x`);
  bad('the room id then a character then a slash', `org/${ORG}/chat/${CONV}x/`);
  bad('another first segment (not under org/)', `x/${ORG}/chat/${CONV}/`);
  bad('a prefix that is only a path under another root', `${ORG}/chat/${CONV}/`);
  bad('a leading slash (it would leave the storage root)', `/org/${ORG}/chat/${CONV}/`);
  bad('another project of the same organization (the room\'s own is proj-1)', `org/${ORG}/project/proj-2/chat/${CONV}/`);
  bad('the project segment spelled «chat»', `org/${ORG}/project/chat/chat/${CONV}/`);
  bad('the project segment with a trailing space', `org/${ORG}/project/proj-1 /chat/${CONV}/`);
  bad('the project segment percent-encoded', `org/${ORG}/project/%2e%2e/chat/${CONV}/`);
  bad('not a string', 42 as unknown as string);
});

describe('POST /api/conversations/{id}/attachments — the prefix\'s shape must fit the room\'s own project', () => {
  it('⭐a room with a project is not given the project-less shape (it keeps its own path)', async () => {
    room({ project_id: PROJ, org_id: ORG, attachment_path_prefix: `org/${ORG}/chat/${CONV}/` });
    expect((await call()).status).toBe(200);
    expect(putObject.mock.calls[0]![1]).toMatch(new RegExp(`^org/${ORG}/project/${PROJ}/chat/${CONV}/`));
  });

  it('⭐a room with no project is not given a project shape (refused)', async () => {
    room({ project_id: null, org_id: ORG, attachment_path_prefix: `org/${ORG}/project/${PROJ}/chat/${CONV}/` });
    expect((await call()).status).toBe(400);
    expect(putObject).not.toHaveBeenCalled();
  });
});


// story 5232 (5215 before it) — a file from a second computer: the web puts nothing into storage itself, the backend stores the bytes as they came — any kind, up to the main computer's 100MB
describe('POST /api/conversations/{id}/attachments — a second computer\'s file', () => {
  const TOKEN = `${Buffer.from(JSON.stringify({ alg: 'HS256', kid: 'gateway' })).toString('base64url')}.e30.sig`;
  const send = (file: File | null, headers: Record<string, string> = {}) => {
    const form = new FormData();
    if (file) form.append('file', file);
    const req = new Request(`http://localhost/api/conversations/${CONV}/attachments`, { method: 'POST', body: form, headers: { Authorization: `Bearer ${TOKEN}`, ...UPSTREAM, ...headers } });
    return POST(req as never, { params: Promise.resolve({ conversation_id: CONV }) });
  };
  const bytes = Uint8Array.from([0xff, 0xd8, 0xff, 0x00, 0x80]);
  const picture = () => new File([bytes], '사진.heic', { type: 'image/heic' });
  const stored = { url: `org/${ORG}/chat/${CONV}/0b6f3a52-1c3d-4e0a-9c1e-2f4a5b6c7d8e-_.heic`, name: '사진.heic', content_type: 'image/heic', size: 5 };
  beforeEach(() => { getServerSession.mockResolvedValue(null); }); // (no cookie, so no session: what the real one answers to a second computer — held with the real one in lib/gateway-lines-open.5215.test.ts)

  it('⭐goes to the backend with its own token and the four headers, and the backend\'s answer comes back — nothing is put into storage here', async () => {
    room(stored, 201);
    const res = await send(picture());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: stored.url, name: stored.name, content_type: 'image/heic', size: 5 });
    expect(putObject).not.toHaveBeenCalled();
    expect(backendFetch).toHaveBeenCalledTimes(1);
    const [url, init] = backendFetch.mock.calls[0]! as [string, RequestInit];
    expect([init.method, url]).toEqual(['POST', `http://backend.test/api/v2/conversations/${CONV}/attachments`]);
    expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(upstreamOf(init)).toEqual(UPSTREAM);
    const body = JSON.parse(init.body as string) as Record<string, string>;
    expect(Object.keys(body).sort()).toEqual(['content_base64', 'content_type', 'name']);
    expect([...Buffer.from(body.content_base64!, 'base64')]).toEqual([...bytes]);
    expect([body.name, body.content_type]).toEqual(['사진.heic', 'image/heic']);
  });

  it.each([[422, 'invalid body'], [413, 'too large'], [403, 'scope_forbidden'], [404, 'Conversation not found'], [502, 'upload failed']])('⭐the backend\'s %i comes back as it is, and nothing is put into storage', async (status, message) => {
    room({ data: null, error: { code: 'X', message }, meta: null }, status);
    const res = await send(picture());
    expect([res.status, await res.json()]).toEqual([status, { error: { code: 'X', message } }]);
    expect(putObject).not.toHaveBeenCalled();
  });

  it('⭐the main computer\'s size: a file well past the old 750 KB goes, 100MB and one byte is refused here, before the backend is asked', async () => {
    room({ ...stored, name: 'a.pdf', content_type: 'application/pdf', size: 5 * 1024 * 1024 }, 201);
    expect((await send(new File([new Uint8Array(5 * 1024 * 1024)], 'a.pdf', { type: 'application/pdf' }))).status).toBe(200);
    expect(backendFetch).toHaveBeenCalledTimes(1);
    backendFetch.mockClear();
    expect((await send(new File([new Uint8Array(100 * 1024 * 1024 + 1)], 'big.mov', { type: 'video/quicktime' }))).status).toBe(413);
    expect((await send(null)).status).toBe(400);
    expect(backendFetch).not.toHaveBeenCalled();
  });

  it('⭐a file of no known kind keeps its name and goes on as a generic one (nothing is judged by what it is)', async () => {
    room({ ...stored, name: 'run.sh', content_type: 'application/octet-stream' }, 201);
    expect((await send(new File([new Uint8Array(3)], 'run.sh'))).status).toBe(200);
    const body = JSON.parse((backendFetch.mock.calls[0]![1] as RequestInit).body as string) as Record<string, string>;
    expect([body.name, body.content_type]).toEqual(['run.sh', 'application/octet-stream']);
  });

  it('an answer of the backend that names no stored file is a failure', async () => {
    room({}, 201);
    expect((await send(picture())).status).toBe(502);
  });

  it('the room\'s id is one segment of the backend\'s path, whatever it is spelled', async () => {
    room(stored, 201);
    const req = new Request('http://localhost/x', { method: 'POST', body: (() => { const f = new FormData(); f.append('file', picture()); return f; })(), headers: { Authorization: `Bearer ${TOKEN}`, ...UPSTREAM } });
    await POST(req as never, { params: Promise.resolve({ conversation_id: '../../x?y=' }) });
    expect(backendFetch.mock.calls[0]![0]).toBe('http://backend.test/api/v2/conversations/..%2F..%2Fx%3Fy%3D/attachments');
  });

  it('⭐a count that is full says in the body how long to wait: the screen and the desktop app are given nothing else', async () => {
    const error = { code: 'too_many_pictures', message: 'too many files', retry_after_seconds: 7200 };
    backendFetch.mockResolvedValue(new Response(JSON.stringify({ data: null, error, meta: null }), { status: 429, headers: { 'Retry-After': '7200' } }));
    const res = await send(new File([new Uint8Array(9)], 'a.jpg', { type: 'image/jpeg' }));
    expect([res.status, await res.json()]).toEqual([429, { error }]);
    expect(putObject).not.toHaveBeenCalled();
  });

  it('⭐a person who is signed in goes the way they always went (their request carries no gateway token)', async () => {
    getServerSession.mockResolvedValue({ access_token: 'a-person' });
    room({ project_id: null, org_id: ORG, attachment_path_prefix: `org/${ORG}/chat/${CONV}/` });
    const res = await send(new File([new Uint8Array(750 * 1024 + 1)], 'a.pdf', { type: 'application/pdf' }), { Authorization: 'Bearer sk_live_x' });
    expect(res.status).toBe(200);
    expect(putObject).toHaveBeenCalledTimes(1);
    expect(backendFetch.mock.calls.every((c) => ((c[1] as RequestInit | undefined)?.method ?? 'GET') === 'GET')).toBe(true);
  });
});
