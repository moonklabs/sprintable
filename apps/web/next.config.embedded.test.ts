// story 4824 (security lens AC8 · AC9) — the build the desktop app carries is configured by ONE build-time switch, SPRINTABLE_EMBEDDED_BUILD=1; the hosted builds never set it
import nodeFs, { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defaultConfig } from 'next/dist/server/config-shared';
import { ImageOptimizerCache } from 'next/dist/server/image-optimizer';
import FileSystemCache from 'next/dist/server/lib/incremental-cache/file-system-cache';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ATTACHMENT_MAX_BYTES, MULTIPART_FRAME_ALLOWANCE_BYTES, UPLOAD_BODY_LIMIT_BYTES } from './src/lib/attachment-limit';

async function loadConfig(env: Record<string, string | undefined>) {
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) { if (v === undefined) vi.stubEnv(k, ''); else vi.stubEnv(k, v); }
  const mod = (await import('./next.config')) as { default: { rewrites?: () => Promise<unknown>; experimental?: Record<string, unknown> } };
  return mod.default;
}
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

describe('next.config — the desktop app\'s build', () => {
  it('hosted build (no switch): the /api/v2 rewrite is there, to NEXT_PUBLIC_FASTAPI_URL, and the body limit is Next\'s default (unchanged)', async () => {
    const cfg = await loadConfig({ SPRINTABLE_EMBEDDED_BUILD: '', NEXT_PUBLIC_FASTAPI_URL: 'https://api.example.com' });
    const rewrites = (await cfg.rewrites!()) as Array<{ source: string; destination: string }>;
    expect(rewrites).toEqual([{ source: '/api/v2/:path*', destination: 'https://api.example.com/api/v2/:path*' }]);
    expect(cfg.experimental?.['proxyClientMaxBodySize']).toBeUndefined();
  });

  it('SPRINTABLE_EMBEDDED_BUILD=1: NO build-time rewrite (its destination would be a baked address — a stranger\'s server on the default port), and the proxy may buffer up to the attachment limit (100 MiB) plus the multipart frame', async () => {
    const cfg = await loadConfig({ SPRINTABLE_EMBEDDED_BUILD: '1', NEXT_PUBLIC_FASTAPI_URL: 'https://api.example.com' });
    expect(await cfg.rewrites!()).toEqual([]);
    expect(cfg.experimental?.['proxyClientMaxBodySize']).toBe(UPLOAD_BODY_LIMIT_BYTES);
  });

  // story 5263 — a file of exactly the attachment limit (100 MiB) goes up inside a multipart body: file + frame. A limit of exactly 100 MiB cut that body («Request body exceeded 100MB» · «expected boundary after body»)
  // and the message never stood on the main computer (found by the two-app walk's d1 row, twice in two runs). The frame is MEASURED here from a real multipart body, not guessed.
  it('the embedded body limit holds the largest allowed upload: the 100 MiB file + its multipart frame, the longest name (story 5263)', async () => {
    const cfg = await loadConfig({ SPRINTABLE_EMBEDDED_BUILD: '1' });
    const limit = cfg.experimental?.['proxyClientMaxBodySize'];
    expect(typeof limit, 'a number of bytes, from src/lib/attachment-limit.ts — not a second number typed here').toBe('number');
    expect(limit).toBe(ATTACHMENT_MAX_BYTES + MULTIPART_FRAME_ALLOWANCE_BYTES);
    const small = 1024; const form = new FormData();
    form.append('file', new File([new Uint8Array(small)], `${'가'.repeat(251)}.pdf`, { type: 'application/octet-stream' })); // (the longest name the server takes: 255 letters, Korean ones 3 bytes each)
    form.append('project_id', '00000000-0000-0000-0000-000000000000');
    const frame = (await new Response(form).arrayBuffer()).byteLength - small;
    expect(frame, 'the frame was measured from a real multipart body').toBeGreaterThan(100);
    expect(frame, 'and it is inside the room given to it').toBeLessThanOrEqual(MULTIPART_FRAME_ALLOWANCE_BYTES);
    expect(ATTACHMENT_MAX_BYTES + frame, 'the biggest file + its frame fits the limit (a limit of exactly 100 MiB cut it)').toBeLessThanOrEqual(limit as number);
    expect(limit as number, 'room for one frame, not for a second file').toBeLessThan(ATTACHMENT_MAX_BYTES + 1024 * 1024);
  });

  it('only exactly "1" switches it on', async () => {
    for (const v of ['0', 'true', 'yes']) {
      const cfg = await loadConfig({ SPRINTABLE_EMBEDDED_BUILD: v });
      expect(((await cfg.rewrites!()) as unknown[]).length, v).toBe(1);
    }
  });
});

// story 5215 — the app compares its server folder with what it installed at every start; one folder more and it refuses its own server. Next's own caches do the writing here, told what the config tells them.
describe('what Next writes beside the build while the server runs', () => {
  async function writtenBy(env: Record<string, string>) {
    const cfg = await loadConfig(env);
    const experimental = { ...defaultConfig.experimental, ...cfg.experimental };
    const distDir = mkdtempSync(path.join(tmpdir(), 'next-dist-'));
    try {
      const pictures = new ImageOptimizerCache({ distDir, nextConfig: { ...defaultConfig, experimental } } as unknown as ConstructorParameters<typeof ImageOptimizerCache>[0]);
      await pictures.get('a-picture');
      const disk = { existsSync: nodeFs.existsSync, readFile: nodeFs.promises.readFile, readFileSync: nodeFs.readFileSync, writeFile: (f: string, d: string) => nodeFs.promises.writeFile(f, d), mkdir: (d: string) => nodeFs.promises.mkdir(d, { recursive: true }), stat: nodeFs.promises.stat };
      const data = new FileSystemCache({ fs: disk, flushToDisk: experimental.isrFlushToDisk, serverDistDir: path.join(distDir, 'server'), revalidatedTags: [] } as unknown as ConstructorParameters<typeof FileSystemCache>[0]);
      await data.set('a-page', { kind: 'FETCH', data: { headers: {}, body: 'e30=', url: 'http://127.0.0.1/doc' }, revalidate: 300 } as unknown as Parameters<FileSystemCache['set']>[1], { fetchCache: true, tags: [] } as unknown as Parameters<FileSystemCache['set']>[2]);
      return (readdirSync(distDir, { recursive: true }) as string[]).sort();
    } finally { rmSync(distDir, { recursive: true, force: true }); }
  }

  it('the desktop app\'s build: nothing, neither for a picture nor for fetched data', async () => {
    expect(await writtenBy({ SPRINTABLE_EMBEDDED_BUILD: '1' })).toEqual([]);
  });

  it('a hosted build keeps both disk caches, as it always did', async () => {
    const files = await writtenBy({ SPRINTABLE_EMBEDDED_BUILD: '' });
    expect(files).toContain(path.join('cache', 'images'));
    expect(files).toContain(path.join('cache', 'fetch-cache', 'a-page'));
  });
});

describe('turbo passes the build switch on (measured: without this line `pnpm build` ran next build WITHOUT it and the baked rewrite and the 10 MB limit stayed)', () => {
  it('turbo.json declares SPRINTABLE_EMBEDDED_BUILD for the build task', () => {
    const turbo = JSON.parse(readFileSync(path.resolve(__dirname, '..', '..', 'turbo.json'), 'utf-8')) as { tasks: { build: { env?: string[] } } };
    expect(turbo.tasks.build.env).toContain('SPRINTABLE_EMBEDDED_BUILD');
  });
});
