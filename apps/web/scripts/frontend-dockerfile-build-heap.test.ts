// story #4225(dev 배포 19 실사고, 2026-09-23 build b6c4ff7d · 재실행도 같은 OOM) — frontend 이미지 `pnpm build`가 webpack
// 컴파일 중 `JavaScript heap out of memory`로 죽었다. Node 힙 상한 미지정 → 머신 메모리 기준 기본값(8GB에서 ≈2GB)에
// 기대 왔던 것. builder 스테이지에만 상한을 주고, 런타임 이미지엔 새지 않게 이 테스트로 고정한다.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(__dirname, '../../..');
const dockerfile = readFileSync(path.join(repoRoot, 'apps/web/Dockerfile'), 'utf8');
const cloudbuild = readFileSync(path.join(repoRoot, 'cloudbuild.yaml'), 'utf8');

/** `FROM … AS name` 기준으로 스테이지 본문을 나눈다(주석 줄 제외). */
function stages(src: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  let current = '';
  for (const raw of src.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const from = /^FROM\s+\S+\s+AS\s+(\S+)/i.exec(line);
    if (from) {
      current = from[1]!;
      out[current] = [];
      continue;
    }
    if (current) out[current]!.push(line);
  }
  return out;
}

describe('frontend Dockerfile 빌드 힙 상한(story #4225)', () => {
  const s = stages(dockerfile);

  it('⭐builder 스테이지가 `pnpm build` 전에 힙 상한을 정한다(기본 ≈2GB보다 크고 8GB 머신에 여유를 남기는 값)', () => {
    const builder = s['builder'] ?? [];
    const argIdx = builder.findIndex((l) => /^ARG\s+NEXT_BUILD_HEAP_MB=\d+$/.test(l));
    const envIdx = builder.findIndex((l) => /^ENV\s+NODE_OPTIONS=.*--max-old-space-size=/.test(l));
    const buildIdx = builder.findIndex((l) => l === 'RUN pnpm build');
    expect(argIdx).toBeGreaterThanOrEqual(0);
    expect(envIdx).toBeGreaterThan(argIdx);
    expect(buildIdx).toBeGreaterThan(envIdx);
    const mb = Number(/=(\d+)$/.exec(builder[argIdx]!)![1]);
    expect(mb).toBeGreaterThan(4096);
    expect(mb).toBeLessThanOrEqual(7168);
    // story 5171: the DEFAULT is what Cloud Build has always used — passing a smaller one is for small machines only
    expect(mb).toBe(6144);
  });

  // story 5171 — the limit is a build argument (small Docker VMs build with 4096) and the ENV must TAKE it: a second constant next to the ARG would make the argument do nothing.
  it('⭐ENV의 힙 값은 빌드 인자 NEXT_BUILD_HEAP_MB에서 온다(상수가 따로 있으면 인자가 아무 일도 안 한다)', () => {
    const builder = s['builder'] ?? [];
    const env = builder.find((l) => /^ENV\s+NODE_OPTIONS=/.test(l)) ?? '';
    expect(env).toBe('ENV NODE_OPTIONS=--max-old-space-size=${NEXT_BUILD_HEAP_MB}');
    // nothing later in the builder may set the limit again (`RUN NODE_OPTIONS=… pnpm build`, a second ENV): the argument would pass the test and do nothing
    expect(builder.filter((l) => /NODE_OPTIONS|max-old-space-size/.test(l))).toEqual([env]);
  });

  // story 5171 — the number of `next build` workers is a build argument too (a small Docker VM builds with 3): empty by default, the ENV takes it, and only the builder stage has it.
  it('⭐NEXT_BUILD_CPUS는 builder 스테이지의 빌드 인자 — 기본은 빈 값(= 지금과 같은 빌드) · ENV가 그 인자에서 오고 `pnpm build` 앞에 있다 · runner에는 없다', () => {
    const builder = s['builder'] ?? [];
    const argIdx = builder.findIndex((l) => l === 'ARG NEXT_BUILD_CPUS=""');
    const envIdx = builder.findIndex((l) => l === 'ENV NEXT_BUILD_CPUS=${NEXT_BUILD_CPUS}');
    const buildIdx = builder.findIndex((l) => l === 'RUN pnpm build');
    expect(argIdx).toBeGreaterThanOrEqual(0);
    expect(envIdx).toBeGreaterThan(argIdx);
    expect(buildIdx).toBeGreaterThan(envIdx);
    expect(builder.filter((l) => /NEXT_BUILD_CPUS/.test(l))).toHaveLength(2);
    expect((s['runner'] ?? []).filter((l) => /NEXT_BUILD_CPUS/.test(l))).toEqual([]);
    expect(cloudbuild).not.toMatch(/NEXT_BUILD_CPUS/);
    expect(readFileSync(path.join(repoRoot, 'cloudbuild-vm.yaml'), 'utf8')).not.toMatch(/NEXT_BUILD_CPUS/);
    expect(readFileSync(path.join(repoRoot, 'deploy/vm/bin/build-frontend-vm.sh'), 'utf8')).not.toMatch(/NEXT_BUILD_CPUS/);
  });

  it('Cloud Build는 이 인자를 넘기지 않는다 — 기본값 그대로 빌드(story 5171: 클라우드 빌드 무변화)', () => {
    expect(cloudbuild).not.toMatch(/NEXT_BUILD_HEAP_MB/);
    expect(readFileSync(path.join(repoRoot, 'cloudbuild-vm.yaml'), 'utf8')).not.toMatch(/NEXT_BUILD_HEAP_MB/);
    expect(readFileSync(path.join(repoRoot, 'deploy/vm/bin/build-frontend-vm.sh'), 'utf8')).not.toMatch(/NEXT_BUILD_HEAP_MB/);
  });

  it('⭐런타임(runner) 이미지엔 NODE_OPTIONS가 없다(빌드용 상한이 서버 프로세스에 새지 않음)', () => {
    expect(s['runner']).toBeDefined();
    expect((s['runner'] ?? []).filter((l) => /NODE_OPTIONS|NEXT_BUILD_HEAP_MB/.test(l))).toEqual([]);
    // runner는 builder에서 파생되지 않는 별도 FROM이어야 ENV가 안 물려받아진다.
    expect(dockerfile).toMatch(/^FROM\s+mirror\.gcr\.io\/library\/node:\S+\s+AS runner$/m);
  });

  // story 4818 — the main build no longer names a machine, so it runs on Cloud Build's default worker (e2-standard-2 = 8GB, the same RAM the cap was set for; the VM bundle
  // build already builds this Dockerfile there). A named machine would be a new basis for the cap, so naming one turns this red until the cap is chosen again.
  it('값의 근거인 Cloud Build 머신 메모리(8GB)가 그대로다 — 기본 일꾼(e2-standard-2 = 8GB). 머신을 새로 지정하면 이 상한도 다시 정한다', () => {
    expect(cloudbuild).not.toMatch(/^\s+machineType:/m);
  });
});
