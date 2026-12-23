// story 4824 (security lens AC8 · AC9) — the build the desktop app carries is configured by ONE build-time switch, SPRINTABLE_EMBEDDED_BUILD=1; the hosted builds never set it
import nodeFs, { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defaultConfig } from 'next/dist/server/config-shared';
import { ImageOptimizerCache } from 'next/dist/server/image-optimizer';
import FileSystemCache from 'next/dist/server/lib/incremental-cache/file-system-cache';
import { CachedRouteKind } from 'next/dist/server/response-cache/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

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

  it('SPRINTABLE_EMBEDDED_BUILD=1: NO build-time rewrite (its destination would be a baked address — a stranger\'s server on the default port), and the proxy may buffer up to the attachment limit (100 MB)', async () => {
    const cfg = await loadConfig({ SPRINTABLE_EMBEDDED_BUILD: '1', NEXT_PUBLIC_FASTAPI_URL: 'https://api.example.com' });
    expect(await cfg.rewrites!()).toEqual([]);
    expect(cfg.experimental?.['proxyClientMaxBodySize']).toBe('100mb');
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
      await data.set('a-page', { kind: CachedRouteKind.FETCH, data: { headers: {}, body: 'e30=', url: 'http://127.0.0.1/doc' }, revalidate: 300 } as unknown as Parameters<FileSystemCache['set']>[1], { fetchCache: true, tags: [] } as unknown as Parameters<FileSystemCache['set']>[2]);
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
