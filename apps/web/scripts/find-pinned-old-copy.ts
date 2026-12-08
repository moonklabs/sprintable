/**
 * story #5165 — 문구 PR을 올리기 前, 바꾼 옛 값을 «글자째 핀한» 시험 · e2e를 찾는다.
 *
 * 왜: `vitest related`는 import 그래프만 보고, layout e2e는 로컬 a/b/c 판에 들어 있지 않다. 그래서 옛 문구를 핀한
 * spec이 CI에서만 빨강이 된다(5165 ⑧: onboarding.5036.states.layout.spec.ts가 «프로젝트 생성에 실패했어요»를 기다림).
 *
 * 쓰는 법(apps/web에서):  pnpm run find:pinned-old-copy -- [기준 브랜치=origin/develop]
 *   기준 브랜치의 `messages/ko.json`과 지금 작업 트리의 값을 비교해 «바뀐 키의 옛 값»을 뽑고, `e2e/` · `src/` 아래
 *   .ts/.tsx에서 그 글(자리표시자 {…}로 쪼갠 5자 이상 조각)을 찾는다. 걸린 파일은 새 말로 옮기고, e2e는 로컬에서 돌린다.
 *   ko.json 자체와 messages/ 폴더는 건너뛴다. 걸린 게 있으면 rc=1(새 말로 옮길 때까지 빨강).
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIN_FRAGMENT = 5;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function flattenStrings(node: unknown, prefix = '', out = new Map<string, string>()): Map<string, string> {
  if (isPlainObject(node)) for (const [k, v] of Object.entries(node)) flattenStrings(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof node === 'string') out.set(prefix, node);
  return out;
}

/** 기준 → 지금 사이에 값이 바뀐(또는 지워진) 키의 옛 값. */
export function changedOldValues(before: Record<string, unknown>, after: Record<string, unknown>): Array<{ key: string; old: string }> {
  const b = flattenStrings(before);
  const a = flattenStrings(after);
  const out: Array<{ key: string; old: string }> = [];
  for (const [key, old] of b) if (a.get(key) !== old) out.push({ key, old });
  return out;
}

/** 자리표시자 {…}로 쪼갠, 글자째 찾을 만한 조각(5자 이상). */
export function fragmentsOf(value: string): string[] {
  return value.split(/\{[^}]*\}/).map((s) => s.trim()).filter((s) => s.length >= MIN_FRAGMENT);
}

export interface PinHit {
  key: string;
  fragment: string;
  file: string;
}

export function findPins(changes: Array<{ key: string; old: string }>, files: Array<{ file: string; text: string }>): PinHit[] {
  const hits: PinHit[] = [];
  for (const { key, old } of changes) {
    for (const fragment of fragmentsOf(old)) {
      for (const f of files) if (f.text.includes(fragment)) hits.push({ key, fragment, file: f.file });
    }
  }
  return hits;
}

function walkFiles(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.next' || name === 'messages') continue;
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walkFiles(p, acc);
    else if (/\.(ts|tsx)$/.test(name)) acc.push(p);
  }
  return acc;
}

function main(): void {
  const base = process.argv.slice(2).find((a) => a !== '--') ?? 'origin/develop';
  const before = JSON.parse(execFileSync('git', ['show', `${base}:apps/web/messages/ko.json`], { cwd: WEB_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })) as Record<string, unknown>;
  const after = JSON.parse(readFileSync(path.join(WEB_ROOT, 'messages/ko.json'), 'utf8')) as Record<string, unknown>;
  const changes = changedOldValues(before, after);
  const files = [...walkFiles(path.join(WEB_ROOT, 'e2e')), ...walkFiles(path.join(WEB_ROOT, 'src'))].map((f) => ({ file: path.relative(WEB_ROOT, f), text: readFileSync(f, 'utf8') }));
  const hits = findPins(changes, files);
  console.log(`기준 ${base} 대비 바뀐 값 ${changes.length}건 · 옛 값을 글자째 담은 파일 ${new Set(hits.map((h) => h.file)).size}개`);
  for (const h of hits) console.log(`  - ${h.file} ← ${h.key} «${h.fragment}»`);
  if (hits.length > 0) {
    console.log('\n→ 걸린 파일을 새 말로 옮기고, e2e/ 아래 spec은 로컬에서 돌려 본다(layout e2e는 a/b/c 판에 없다).');
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main();
