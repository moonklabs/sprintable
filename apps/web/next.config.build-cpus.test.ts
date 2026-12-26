// story 5171 — `next build` may be told how many workers to start (NEXT_BUILD_CPUS → experimental.cpus): the shared dev machine's Docker VM (8 GB) cannot hold the nine that a 10-CPU machine starts by default.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UPLOAD_BODY_LIMIT_BYTES } from './src/lib/attachment-limit';

async function loadConfig(env: Record<string, string | undefined>) {
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v); // undefined removes the variable: the truly-unset input
  const mod = (await import('./next.config')) as { default: { experimental?: Record<string, unknown> } };
  return mod.default;
}
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

describe('next.config — NEXT_BUILD_CPUS', () => {
  it('empty or unset: the config is exactly what it was — no `experimental.cpus` (Next counts the CPUs itself, as Cloud Build and CI have always built)', async () => {
    for (const env of [{ NEXT_BUILD_CPUS: '' }, { NEXT_BUILD_CPUS: undefined }]) {
      const cfg = await loadConfig({ SPRINTABLE_EMBEDDED_BUILD: '', ...env });
      expect(cfg.experimental?.['cpus']).toBeUndefined();
      expect(cfg.experimental).toBeUndefined();
    }
  });

  it('a positive whole number becomes `experimental.cpus` — and beside the embedded build\'s own setting, not instead of it', async () => {
    expect((await loadConfig({ SPRINTABLE_EMBEDDED_BUILD: '', NEXT_BUILD_CPUS: '3' })).experimental).toEqual({ cpus: 3 });
    expect((await loadConfig({ SPRINTABLE_EMBEDDED_BUILD: '', NEXT_BUILD_CPUS: '1' })).experimental).toEqual({ cpus: 1 });
    expect((await loadConfig({ SPRINTABLE_EMBEDDED_BUILD: '1', NEXT_BUILD_CPUS: '2' })).experimental).toEqual({ proxyClientMaxBodySize: UPLOAD_BODY_LIMIT_BYTES, isrFlushToDisk: false, cpus: 2 });
    expect((await loadConfig({ SPRINTABLE_EMBEDDED_BUILD: '1', NEXT_BUILD_CPUS: '' })).experimental).toEqual({ proxyClientMaxBodySize: UPLOAD_BODY_LIMIT_BYTES, isrFlushToDisk: false });
  });

  it('anything else fails the build — it is never quietly ignored (0, a negative, a fraction, a letter, a sign, a leading zero, a space, a huge number)', async () => {
    for (const bad of ['0', '-1', '+3', '2.5', 'three', '03', ' 3', '3 ', '1000', '0x3', '3e1']) {
      await expect(loadConfig({ SPRINTABLE_EMBEDDED_BUILD: '', NEXT_BUILD_CPUS: bad }), JSON.stringify(bad)).rejects.toThrow(/NEXT_BUILD_CPUS must be a positive whole number/);
    }
  });
});
