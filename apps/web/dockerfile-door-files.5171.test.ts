// story 5171 — the web image carries the three door files, and a hosted build is untouched by them.
//  (1) the runner stage copies exactly the files `embedded-entry.cjs` needs (read from the files' own `require('./….cjs')` lines, so a fourth file added later without a COPY turns this red)
//  (2) CMD stays `node apps/web/server.js` — a hosted build starts as before; the door is chosen by whoever starts the image (`command:`) AND needs SPRINTABLE_EMBEDDED=1
//  (3) without SPRINTABLE_EMBEDDED=1 neither the Host guard, the API relay nor the ownership proof installs anything on the http server (so even a host that does start the entry gets plain Next)
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require_ = createRequire(import.meta.url);
const WEB = resolve(__dirname);
const dockerfile = readFileSync(resolve(WEB, 'Dockerfile'), 'utf8');
const runner = dockerfile.slice(dockerfile.indexOf(' AS runner'));
const copied = (): string[] => {
  const line = runner.split('\n').find((l) => /^COPY .*embedded-entry\.cjs/.test(l)) ?? '';
  return line.split(/\s+/).filter((t) => t.endsWith('.cjs')).map((t) => t.split('/').pop() as string).sort();
};
const needed = (): string[] => {
  const out = new Set<string>(['embedded-entry.cjs']);
  const queue = ['embedded-entry.cjs'];
  while (queue.length) {
    const f = queue.pop() as string;
    for (const m of readFileSync(resolve(WEB, f), 'utf8').matchAll(/require\('\.\/([a-z-]+\.cjs)'\)/g)) {
      const name = m[1] as string;
      if (!out.has(name)) { out.add(name); queue.push(name); }
    }
  }
  return [...out].sort();
};

describe('the web image carries the door files (story 5171)', () => {
  it('the runner stage copies every file the entry loads (the entry, the guard, the relay, the ownership proof — story 5152) next to server.js', () => {
    expect(needed()).toEqual(['embedded-api-relay.cjs', 'embedded-entry.cjs', 'embedded-host-guard.cjs', 'embedded-owner-proof.cjs']);
    expect(copied()).toEqual(needed());
    expect(runner).toMatch(/embedded-api-relay\.cjs \.\/apps\/web\/\n/);
  });

  it('CMD stays server.js: a hosted build starts as before', () => {
    expect(runner).toContain('CMD ["node", "apps/web/server.js"]');
    expect(runner).not.toMatch(/CMD .*embedded-entry/);
    expect(runner).not.toMatch(/ENV[^\n]*SPRINTABLE_EMBEDDED/);
  });

  it('without SPRINTABLE_EMBEDDED=1 the guard and the relay install nothing', () => {
    const guard = require_('./embedded-host-guard.cjs') as { install: (env: Record<string, string | undefined>, target: Record<string | symbol, unknown>) => boolean };
    const relay = require_('./embedded-api-relay.cjs') as { install: (env: Record<string, string | undefined>, target: Record<string | symbol, unknown>) => boolean };
    const proof = require_('./embedded-owner-proof.cjs') as { install: (env: Record<string, string | undefined>, target: Record<string | symbol, unknown>, proc: unknown) => boolean };
    for (const env of [{}, { SPRINTABLE_EMBEDDED: '' }, { SPRINTABLE_EMBEDDED: '0' }, { SPRINTABLE_EMBEDDED: 'true' }] as Array<Record<string, string | undefined>>) {
      const emit = () => true;
      const target: Record<string | symbol, unknown> = { emit };
      expect(guard.install(env, target)).toBe(false);
      expect(relay.install(env, target)).toBe(false);
      const listened: string[] = []; // the ownership proof does not even listen for the app's message
      expect(proof.install(env, target, { send: () => undefined, on: (e: string) => listened.push(e), parentPort: { on: (e: string) => listened.push(e) } })).toBe(false);
      expect(listened).toEqual([]);
      expect(target['emit']).toBe(emit);
      expect(Object.getOwnPropertySymbols(target)).toHaveLength(0);
    }
  });
});
