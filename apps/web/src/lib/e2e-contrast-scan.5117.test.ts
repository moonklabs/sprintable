// story 5117 — the Contrast guard reads axe's `incomplete` list: ONLY the «equalRatio» nodes (a text with exactly its background's colour) become violations. Pure functions on axe-shaped fake input + the source pins that tie them to the guard.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { equalRatioViolations, otherIncompleteCounts, type AxeRuleLike } from '../../e2e/support/contrast-scan';

const WEB = join(__dirname, '..', '..');
const spec = readFileSync(join(WEB, 'e2e', 'contrast-guard.spec.ts'), 'utf8');
const support = readFileSync(join(WEB, 'e2e', 'support', 'contrast-scan.ts'), 'utf8');

const node = (messageKey: string | undefined, fg?: string, bg?: string, target = ['button']) => ({ target, any: [{ data: { messageKey, fgColor: fg, bgColor: bg } }] });
const rule = (...nodes: ReturnType<typeof node>[]): AxeRuleLike[] => [{ id: 'color-contrast', nodes }];
const pairs = (rules: AxeRuleLike[]) => rules.flatMap((r) => r.nodes.map((n) => (n.failureSummary ?? '').match(/#[0-9a-f]{3,8}/gi)?.slice(0, 2).join('/')));

describe('equalRatioViolations — only axe\'s «1:1 contrast ratio» incomplete nodes become violations', () => {
  it('an equalRatio node becomes a violation whose first two #hex are its foreground / background (the guard\'s key reads exactly that)', () => {
    expect(pairs(equalRatioViolations(rule(node('equalRatio', '#f4f4f4', '#f4f4f4'))))).toEqual(['#f4f4f4/#f4f4f4']);
    expect(pairs(equalRatioViolations(rule(node('equalRatio', '#1E1E1E', '#1E1E1E'))))).toEqual(['#1e1e1e/#1e1e1e']); // lower-cased like axe's own
  });
  it('another incomplete reason is NOT a violation (pseudoContent · bgImage · …) — «could not be read» is not «too low»', () => {
    expect(equalRatioViolations(rule(node('pseudoContent'), node('bgImage'), node(undefined)))).toEqual([]);
  });
  it('two DIFFERENT colours (axe sets equalRatio when the ratio truncates to 1.00) keep the order foreground / background — a swap changes the key', () => {
    expect(pairs(equalRatioViolations(rule(node('equalRatio', '#f4f4f4', '#f3f3f3'))))).toEqual(['#f4f4f4/#f3f3f3']);
    expect(pairs(equalRatioViolations(rule(node('equalRatio', '#f3f3f3', '#f4f4f4'))))).toEqual(['#f3f3f3/#f4f4f4']);
  });
  it('a mix: only the equalRatio ones come back, each with its own pair', () => {
    const out = equalRatioViolations(rule(node('pseudoContent'), node('equalRatio', '#ffffff', '#ffffff'), node('equalRatio', '#1e1e1e', '#1e1e1e')));
    expect(pairs(out)).toEqual(['#ffffff/#ffffff', '#1e1e1e/#1e1e1e']);
  });
  it('colours axe did not give are «unknown» — never a made-up pair (the key then differs from every baseline entry, so it stays red)', () => {
    const out = equalRatioViolations(rule(node('equalRatio', undefined, 'rgba(0,0,0,0)')));
    expect(out).toHaveLength(1);
    expect(out[0]!.nodes[0]!.failureSummary).not.toMatch(/#[0-9a-f]{3,8}/i);
  });
  it('nothing in → nothing out', () => { expect(equalRatioViolations([])).toEqual([]); expect(equalRatioViolations(rule())).toEqual([]); });
});

describe('otherIncompleteCounts — the reasons that are NOT violations, counted for the log line', () => {
  it('counts by messageKey and leaves out the equalRatio ones', () => {
    expect(otherIncompleteCounts(rule(node('pseudoContent'), node('pseudoContent'), node('bgImage'), node('equalRatio', '#f4f4f4', '#f4f4f4'), node(undefined)))).toEqual({ pseudoContent: 2, bgImage: 1, unknown: 1 });
  });
});

describe('the guard spec uses it (source pins)', () => {
  it('the spec scans through the shared scan (no own `results.violations`-only function), builds its keys from violations — and the INVISIBLE texts apart: the baseline is never applied to them (PO 12-03 · codex)', () => {
    expect(spec).toContain("import { scanContrast } from './support/contrast-scan';");
    expect(spec).not.toMatch(/function scanContrast/);
    expect(spec).not.toMatch(/results\.violations/);
    expect(spec).toContain('const { violations, invisible } = await scanContrast(page, `${pagePath}[${theme}]`);'); // rest
    expect(spec).toContain('const { violations, invisible } = await scanContrast(page, `${pagePath}[${theme}] hover:${target.id}`);'); // hover
    expect(spec).toContain('violationKeys(pagePath, theme, violations).filter((k) => !BASELINE.has(k))');
    expect(spec).toContain('const invisibleKeys = violationKeys(pagePath, theme, invisible);'); // NOT filtered by the baseline
    expect(spec).toContain('expect([...fresh, ...invisibleKeys]');
    expect(spec).toContain('hoverViolationKeys(pagePath, theme, invisible).filter((k) => !restInvisiblePairs.some('); // hover: the invisible ones are never put through the baseline (only through «what was already there before the hover»)
    expect(spec).not.toMatch(/violationKeys\([^)]*invisible\)\.filter/); // an invisible list is never put through `.filter(...BASELINE...)`
  });
  it('the key reader of the guard and the layout spec read the pair the same way (first two #hex of failureSummary)', () => {
    expect(spec).toContain("match(/#[0-9a-f]{3,8}/gi)?.slice(0, 2)");
    expect(readFileSync(join(WEB, 'e2e', 'contrast-equal-ratio.5117.layout.spec.ts'), 'utf8')).toContain('const PAIR = /#[0-9a-f]{3,8}/gi;');
  });
  it('the support module counts ONLY messageKey equalRatio as a violation and says why the rest is not (PO 12-03: no baseline for a 1:1 text)', () => {
    expect(support).toContain("c?.data?.messageKey === 'equalRatio'");
    expect(support).toMatch(/never to be parked in the baseline/);
    expect((support.match(/equalRatioCheck\(/g) ?? []).length).toBeGreaterThanOrEqual(2); // both functions ask the one definition
  });
});
