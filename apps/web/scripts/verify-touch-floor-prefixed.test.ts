// story 5094 — «누름 44는 터치에서만» 소스 가드: 측정(접두 없는 낱말만 · 접두/주석/까닭 길은 통과) · 비교(채팅 0 · 얼림은 늘어도 줄어도 RED) · 실 저장소 · 가짜 파일에 접두 없는 줄 하나 → 빨강.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CHAT_PREFIX, compare, findBare, findBareAst, loadFrozen, measureTree, type FrozenEntry } from './verify-touch-floor-prefixed';

const bad = (src: string) => findBare(src).filter((h) => h.ok === null).length;

describe('측정 — 접두 없는 44 바닥 낱말만 센다', () => {
  it.each(['min-h-ds-touch', 'min-w-ds-touch', 'h-ds-touch', 'w-ds-touch', 'size-ds-touch'])('`%s`가 접두 없이 문자열에 있으면 센다', (tok) => {
    expect(bad(`const a = <div className="flex ${tok} items-center" />;`)).toBe(1);
    expect(bad(`const a = cn('x', '${tok}');`)).toBe(1);
    expect(bad('const a = `flex ${x} ' + tok + '`;')).toBe(1);
  });
  it.each(['touch:min-h-ds-touch', 'touch:size-ds-touch', 'sm:h-ds-touch', '[@media(pointer:coarse)]:min-h-ds-touch', 'max-h-ds-touch-x', 'min-h-ds-touch-x', 'xmin-h-ds-touch'])('`%s`는 접두가 있거나 다른 낱말이라 안 센다', (tok) => {
    expect(bad(`const a = <div className="${tok}" />;`)).toBe(0);
  });
  // story 5099 — 숫자 꼴 «바닥»(옛 `ui/button`이 `h-9 min-h-11 min-w-11`로 모든 포인터에 44를 주던 꼴)도 센다 · 고정 크기는 안 센다
  it.each(['min-h-11', 'min-w-11', 'min-h-[44px]', 'min-w-[44px]'])('숫자 꼴 바닥 `%s`가 접두 없이 있으면 센다', (tok) => {
    expect(bad(`const a = <button className="flex ${tok} items-center" />;`)).toBe(1);
    expect(bad(`const a = cn('x', '${tok}');`)).toBe(1);
    expect(bad('const a = `flex ${x} ' + tok + '`;')).toBe(1);
  });
  it.each(['touch:min-h-11', 'lg:min-h-11', 'sm:min-w-11', '[@media(pointer:coarse)]:min-h-11', 'touch:min-h-[44px]', 'min-h-110', 'min-h-11-x', 'xmin-h-11', 'max-h-11', 'min-h-11.5', 'min-h-11/50', 'min-w-11.5', 'min-h-[440px]'])('`%s`는 접두가 있거나 다른 낱말이라 안 센다', (tok) => {
    expect(bad(`const a = <div className="${tok}" />;`)).toBe(0);
  });
  it.each(['h-11', 'w-11', 'size-11', 'h-[44px]', 'size-[44px]'])('고정 크기 `%s`는 안 센다(입력칸 · 아바타 · 스켈레톤이 섞여 누름 바닥이 아님)', (tok) => {
    expect(bad(`const a = <div className="${tok}" />;`)).toBe(0);
  });
  it('숫자 꼴 바닥도 까닭 주석 · 같은 문자열의 마우스 풀기 길로 통과한다', () => {
    expect(bad('// all-pointers-44: 폰 앱 화면이라 마우스가 없음\nconst a = "min-h-11";')).toBe(0);
    expect(bad("const l = 'flex min-h-11 [@media(pointer:fine)]:min-h-0';")).toBe(0);
    expect(bad('const a = "min-h-11";')).toBe(1);
  });
  it('한 문자열에 접두 있는 것과 없는 것이 섞이면 없는 것만 센다', () => {
    expect(bad('const a = "touch:min-h-ds-touch min-h-ds-touch";')).toBe(1);
  });
  it('주석 · JSX 글 속 언급은 안 센다(문자열 · 템플릿 조각만 본다)', () => {
    expect(bad('// min-h-ds-touch 는 접두로\n/* size-ds-touch */\nconst a = <p>min-h-ds-touch</p>;')).toBe(0);
  });
  it('같은 줄 · 앞 두 줄의 `all-pointers-44: 까닭` 주석은 통과(까닭 6자 이상) · 세 줄 위나 까닭 없음/짧음은 RED', () => {
    expect(bad('// all-pointers-44: 눈금 견본이라 마우스에서도 44\nconst a = "h-ds-touch";')).toBe(0);
    expect(bad('const a = "h-ds-touch"; // all-pointers-44: 눈금 견본이라 마우스에서도 44')).toBe(0);
    expect(bad('// all-pointers-44: 눈금 견본이라 마우스에서도 44\n\nconst a = "h-ds-touch";')).toBe(0);
    expect(bad('// all-pointers-44: 눈금 견본이라 마우스에서도 44\n\n\nconst a = "h-ds-touch";')).toBe(1);
    expect(bad('// all-pointers-44:\nconst a = "h-ds-touch";')).toBe(1);
    expect(bad('// all-pointers-44: 짧다\nconst a = "h-ds-touch";')).toBe(1);
    expect(bad('// 모든 포인터 44\nconst a = "h-ds-touch";')).toBe(1);
  });
  it('같은 문자열에서 마우스를 풀어 두면 통과(correction-lines 꼴) · 다른 문자열의 풀기는 안 가려 준다', () => {
    expect(bad("const l = 'flex min-h-ds-touch items-center [@media(pointer:fine)]:min-h-0';")).toBe(0);
    expect(bad("const l = 'flex min-h-ds-touch'; const m = '[@media(pointer:fine)]:min-h-0';")).toBe(1);
  });
});

describe('거름 — `ds-touch`가 없는 파일은 파싱을 건너뛰어도 결과가 같다(story 5098)', () => {
  const CASES = [
    'export const a = 1;',
    '// min-h-ds-touch in a comment only\nexport const a = 2;',
    'const a = <p>min-h-ds-touch in jsx text</p>;',
    'const a = "min-h-ds-touch";',
    'const a = "touch:min-h-ds-touch";',
    'const a = `flex ${x} size-ds-touch`;',
    '// all-pointers-44: 눈금 견본이라 마우스에서도 44\nconst a = "h-ds-touch";',
    "const l = 'flex min-h-ds-touch [@media(pointer:fine)]:min-h-0';",
    'const b = "ds-touch";',
    'const a = "min-h-11";',
    'const a = "h-11 w-11 size-11";',
    '// min-h-11 in a comment only\nexport const a = 3;',
    'const a = "min-w-[44px] touch:min-h-11";',
    '',
  ];
  it.each(CASES.map((c, i) => [i, c] as const))('사례 %i — 거른 판이 거르지 않은 판(AST 전부)과 같다', (_i, src) => {
    expect(findBare(src)).toEqual(findBareAst(src));
  });
  it('`ds-touch`가 없는 글은 빈 목록(파싱 없이) · 있는 글은 AST까지 간다', () => {
    expect(findBare('export const a = 1;')).toEqual([]);
    expect(findBare('const a = "min-h-ds-touch";').length).toBe(1);
  });
});

describe('비교 — 채팅은 0 · 얼림은 늘어도 줄어도 RED', () => {
  const frozen: Record<string, FrozenEntry> = { 'src/app/x.tsx': { count: 2, why: '채팅 밖 후보 — 아직 안 걷음' } };
  it('얼림과 같으면 통과', () => expect(compare({ 'src/app/x.tsx': 2 }, frozen)).toEqual([]));
  it('늘면 RED · 새 파일이면 RED', () => {
    expect(compare({ 'src/app/x.tsx': 3 }, frozen).join()).toMatch(/2 → 3/);
    expect(compare({ 'src/app/x.tsx': 2, 'src/app/y.tsx': 1 }, frozen).join()).toMatch(/y\.tsx.*새 자리/);
  });
  it('줄어도 RED(목록에서 개수를 맞추게) · 0이 돼도 RED(목록에서 지우게)', () => {
    expect(compare({ 'src/app/x.tsx': 1 }, frozen).join()).toMatch(/2 → 1/);
    expect(compare({}, frozen).join()).toMatch(/실측 0/);
  });
  it('채팅 카드 부품은 하나라도 있으면 RED(얼림에 올려도 RED) · 얼림 항목이 까닭 없으면 RED', () => {
    expect(compare({ [`${CHAT_PREFIX}blocks/x.tsx`]: 1 }, frozen).join()).toMatch(/채팅 카드 부품/);
    expect(compare({ [`${CHAT_PREFIX}blocks/x.tsx`]: 1, 'src/app/x.tsx': 2 }, { ...frozen, [`${CHAT_PREFIX}blocks/x.tsx`]: { count: 1, why: '밀어 넣으려는 까닭' } }).join()).toMatch(/얼림 목록에 채팅/);
    expect(compare({ 'src/app/x.tsx': 2 }, { 'src/app/x.tsx': { count: 2, why: '' } }).join()).toMatch(/까닭\(why\)이 없음/);
  });
});

// 실 저장소 전체 훑기(3800여 파일)는 같은 꼴의 이웃 시험들(verify-design-base · small-text-input · declared-imports)처럼 자기 상한을 따로 둔다 — 기본 5초는 바쁜 CI 일꾼에서 흔들린다(story 5098 · PR 6166 5178ms)
const REAL = { timeout: 30_000 };
describe('실 저장소 — 지금 소스가 얼림 목록과 맞고 채팅 카드 부품은 0', REAL, () => {
  it('compare(measureTree(), loadFrozen())이 비었다', () => {
    const actual = measureTree();
    expect(compare(actual, loadFrozen())).toEqual([]);
    expect(Object.keys(actual).filter((f) => f.startsWith(CHAT_PREFIX))).toEqual([]);
  });
  it('얼림 목록에 채팅 파일이 없다', () => {
    expect(Object.keys(loadFrozen()).filter((f) => f.startsWith(CHAT_PREFIX))).toEqual([]);
  });
});

describe('가드 자체를 되돌리면 RED — 가짜 소스 트리에 접두 없는 줄 하나', () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
  const fake = (files: Record<string, string>) => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'touch5094-'));
    dirs.push(root);
    for (const [rel, body] of Object.entries(files)) { mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); writeFileSync(path.join(root, rel), body); }
    return root;
  };
  it('채팅 부품에 접두 없는 `min-h-ds-touch` 한 줄 → 실측 1 → 비교가 RED', () => {
    const root = fake({ 'components/chat/blocks/new-card.tsx': 'export const A = () => <button className="min-h-ds-touch" />;' });
    const actual = measureTree(root);
    expect(actual).toEqual({ 'src/components/chat/blocks/new-card.tsx': 1 });
    expect(compare(actual, {}).length).toBe(1);
  });
  it('같은 줄에 `touch:` 접두를 붙이면 통과 · 시험 파일은 안 센다', () => {
    const root = fake({ 'components/chat/blocks/new-card.tsx': 'export const A = () => <button className="touch:min-h-ds-touch" />;', 'components/chat/blocks/new-card.test.tsx': 'const x = "min-h-ds-touch";' });
    expect(measureTree(root)).toEqual({});
  });
});
