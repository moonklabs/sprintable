import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeMutedForegroundContrasts } from './verify-muted-foreground-contrast';
import { readGlobalsCss } from './lib/read-globals-css';

const GLOBALS_CSS_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/app/globals.css');

// story #2480 AC6과 같은 규율(#2420) — 양성대조: 이 검사가 «실패할 수 있어야» 한다.
describe('computeMutedForegroundContrasts — 양성대조: 미달 정의는 빨간불이어야 한다', () => {
  it('구 값(L 0.552, #2866이 발견한 실 미달치)은 bg-muted 위에서 FAIL로 잡힌다', () => {
    const oldCss = `
:root {
  --background: oklch(1 0 0);
  --card: oklch(1 0 0);
  --muted: oklch(0.967 0.001 286.375);
  --muted-foreground: oklch(0.552 0.016 285.938);
}
.dark {
  --background: oklch(0.18 0.005 285.823);
  --card: oklch(0.21 0.006 285.885);
  --muted: oklch(0.274 0.006 286.033);
  --muted-foreground: oklch(0.705 0.015 286.067);
}
`;
    const results = computeMutedForegroundContrasts(oldCss);
    const lightOnMuted = results.find((r) => r.theme === 'light' && r.bgVar === 'muted')!;
    expect(lightOnMuted.ratio).toBeLessThan(4.5);
  });

  it('신 값(L 0.52, story #2480 fix)은 전 조합에서 통과한다', () => {
    const fixedCss = `
:root {
  --background: oklch(1 0 0);
  --card: oklch(1 0 0);
  --muted: oklch(0.967 0.001 286.375);
  --muted-foreground: oklch(0.52 0.016 285.938);
}
.dark {
  --background: oklch(0.18 0.005 285.823);
  --card: oklch(0.21 0.006 285.885);
  --muted: oklch(0.274 0.006 286.033);
  --muted-foreground: oklch(0.705 0.015 286.067);
}
`;
    const results = computeMutedForegroundContrasts(fixedCss);
    for (const r of results) {
      expect(r.ratio, `${r.theme}/--${r.bgVar}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('real repo globals.css — story #2480: muted-foreground가 muted/background/card 전 조합에서 AA(4.5)를 통과한다', () => {
  const css = readGlobalsCss(GLOBALS_CSS_PATH);
  const results = computeMutedForegroundContrasts(css);

  it('checks all 6 combinations (3 backgrounds × 2 themes)', () => {
    expect(results).toHaveLength(6);
  });

  it('every background × theme combination passes 4.5 with muted-foreground', () => {
    for (const r of results) {
      expect(r.ratio, `${r.theme}/--${r.bgVar}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  // story #2917(Proofline 매핑표) — proof-ink-3(#2480 이후의 muted-foreground 값-SSOT)가
  // #6D6F67→#63655D로 조정(유나 확定, 매핑표 §5 sunk 행 실측 사각 처방) — 5.02→4.91로 이동.
  // story #3826(2026-09-13, doc 3dc24888) — v3 룩앤필로 ink-3이 #6E6C67로 재조정(doc §⑥
  // sunk 위 4.56:1 — bg 팔레트 자체도 같이 바뀌어 이 조합의 실측은 4.56). 4.5 문턱 자체는
  // 위 「every combination passes 4.5」 테스트가 계속 지킨다.
  it('light on bg-muted lands at ~4.87 (story 5048 T0 ① — muted-foreground=ds-ink-3 #646464 on muted=ds-surface-sunk #e9e9e9 · 이전 5.10(보라 결 #586274 on #e6eaf1) · 회귀 시 4.5 쪽으로 움직인다)', () => {
    const lightOnMuted = results.find((r) => r.theme === 'light' && r.bgVar === 'muted')!;
    expect(lightOnMuted.ratio).toBeCloseTo(5.38, 1); // story 5158: muted(sunk)가 #e9e9e9 → #f4f4f4로 옅어져 4.87 → 5.38
  });
});
