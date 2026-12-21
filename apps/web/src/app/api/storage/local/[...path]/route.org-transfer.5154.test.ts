import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signLocalObject } from '@/lib/storage/local-sign';

// story 5154 (piece 4a) — what the web route of a server serves AFTER an organization was moved onto it.
//
// The backend test (tests/test_5154_org_transfer_blobs.py) moves an organization into an empty local-provider server and writes a fixture file naming what the moved rows say:
// the avatar address a member now has, and the container + object path a moved attachment is now read from. This test serves them through THIS route, the way the app does, and
// compares the bytes' sha256 with the source's. It runs only when the backend test hands it a fixture (ORG_TRANSFER_SERVED_FIXTURE); with no fixture it is skipped.
const FIXTURE = process.env['ORG_TRANSFER_SERVED_FIXTURE'];
const SECRET = 'test-secret-5154';

type Fixture = {
  root: string;
  avatar: { url: string; sha256: string };
  attachment: { container: string; object_path: string; sha256: string };
  bare_attachment: { object_path: string; sha256: string };
};

const sha256 = (b: ArrayBuffer) => createHash('sha256').update(Buffer.from(b)).digest('hex');

describe.skipIf(!FIXTURE)('a moved organization is served by this server', () => {
  let fx: Fixture;

  beforeEach(async () => {
    fx = JSON.parse(await readFile(FIXTURE!, 'utf8')) as Fixture;
    vi.resetModules();
    vi.stubEnv('STORAGE_PROVIDER', 'local');
    vi.stubEnv('STORAGE_LOCAL_ROOT', fx.root);
    vi.stubEnv('STORAGE_LOCAL_SIGNING_SECRET', SECRET);
    vi.stubEnv('GCS_AVATARS_BUCKET', undefined); // unset: the defaults are what a fresh local server reads
    vi.stubEnv('GCS_MEMO_ATTACHMENTS_BUCKET', undefined);
  });
  afterEach(() => vi.unstubAllEnvs());

  async function get(path: string, qs = '') {
    const { GET } = await import('./route');
    const parts = path.split('/').filter(Boolean);
    return GET(new Request(`http://localhost/api/storage/local/${path}${qs}`) as never, { params: Promise.resolve({ path: parts }) });
  }

  it('the avatar address the moved member now has is served without a signature, byte for byte', async () => {
    expect(fx.avatar.url.startsWith('/api/storage/local/')).toBe(true);
    const res = await get(fx.avatar.url.slice('/api/storage/local/'.length));
    expect(res.status).toBe(200);
    expect(sha256(await res.arrayBuffer())).toBe(fx.avatar.sha256);
  });

  it('a moved attachment is served from the container its asset row now names (signed the way the sign route does)', async () => {
    const { container, object_path } = fx.attachment;
    const exp = Date.now() + 60_000;
    const sig = signLocalObject(SECRET, container, object_path, exp);
    const res = await get(`${container}/${object_path}`, `?exp=${exp}&sig=${sig}`);
    expect(res.status).toBe(200);
    expect(sha256(await res.arrayBuffer())).toBe(fx.attachment.sha256);
  });

  it('an attachment that names only its path is read from the container this server is configured to read attachments from', async () => {
    const { GCS_MEMO_ATTACHMENTS_BUCKET } = await import('@/lib/storage/config');
    const exp = Date.now() + 60_000;
    const sig = signLocalObject(SECRET, GCS_MEMO_ATTACHMENTS_BUCKET, fx.bare_attachment.object_path, exp);
    const res = await get(`${GCS_MEMO_ATTACHMENTS_BUCKET}/${fx.bare_attachment.object_path}`, `?exp=${exp}&sig=${sig}`);
    expect(res.status).toBe(200);
    expect(sha256(await res.arrayBuffer())).toBe(fx.bare_attachment.sha256);
  });
});
