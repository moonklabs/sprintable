import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signLocalObject } from '@/lib/storage/local-sign';

// story 5172 — the route is left out of the proxy matcher, and the proxy is where an embedded server refuses a foreign `Host` (story 4825). The route runs the same refusal itself.
// Removing the call from GET or PUT turns the «foreign Host → 400» cases red; the other cases pin that the loopback, the public name and a non-embedded server still get through.

const SECRET = 'test-secret';
const CONTAINER = 'sprintable-memo-attachments';
const OBJECT_PATH = 'chat/p1/c1/hello.txt';
const PARAMS = { params: Promise.resolve({ path: [CONTAINER, ...OBJECT_PATH.split('/')] }) };

describe('/api/storage/local/[...path] — Host refusal inside the route (story 5172)', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'sp-storage-host-'));
    vi.resetModules();
    vi.stubEnv('STORAGE_PROVIDER', 'local');
    vi.stubEnv('STORAGE_LOCAL_ROOT', root);
    vi.stubEnv('STORAGE_LOCAL_SIGNING_SECRET', SECRET);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  const signed = (method: 'GET' | 'PUT', host: string) => {
    const exp = Date.now() + 60_000;
    const sig = signLocalObject(SECRET, CONTAINER, OBJECT_PATH, exp, method);
    return new Request(`http://localhost/api/storage/local/${CONTAINER}/${OBJECT_PATH}?exp=${exp}&sig=${sig}`, {
      method,
      headers: { host },
      ...(method === 'PUT' ? { body: 'hello' } : {}),
    }) as never;
  };

  it('embedded server: a foreign Host is refused with 400 on PUT and GET — nothing is written', async () => {
    vi.stubEnv('SPRINTABLE_EMBEDDED', '1');
    const { GET, PUT } = await import('./route');
    const put = await PUT(signed('PUT', 'evil.example'), PARAMS);
    expect(put.status).toBe(400);
    expect(await put.text()).toBe('Invalid host header');
    await expect(readFile(join(root, CONTAINER, OBJECT_PATH))).rejects.toThrow();
    const get = await GET(signed('GET', 'evil.example'), PARAMS);
    expect(get.status).toBe(400);
  });

  it('embedded server: the loopback Host and the one public name still get through', async () => {
    vi.stubEnv('SPRINTABLE_EMBEDDED', '1');
    vi.stubEnv('SPRINTABLE_PUBLIC_ORIGIN', 'https://dev-app.example.com');
    const { PUT } = await import('./route');
    expect((await PUT(signed('PUT', '127.0.0.1:53108'), PARAMS)).status).toBe(200);
    expect((await PUT(signed('PUT', 'dev-app.example.com'), PARAMS)).status).toBe(200);
    expect((await PUT(signed('PUT', 'other.example.com'), PARAMS)).status).toBe(400);
  });

  it('a server that is not embedded does not look at Host (hosted builds are untouched)', async () => {
    const { PUT } = await import('./route');
    expect((await PUT(signed('PUT', 'evil.example'), PARAMS)).status).toBe(200);
  });
});
