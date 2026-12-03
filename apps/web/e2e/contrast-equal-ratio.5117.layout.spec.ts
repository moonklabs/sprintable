/**
 * story 5117 — the Contrast guard counts a text whose colour is EXACTLY its background's (axe: `incomplete` · messageKey `equalRatio`, ratio 1.00) as a violation, and only that. Real axe on small local pages (no server · no sign-in):
 *   identical colours → one equalRatio violation carrying the pair in the guard's key shape (first two `#hex` of `failureSummary`) · white on #f4f4f4 (1.09) → axe's own violation, NOT an equalRatio one (it was caught before this story) ·
 *   a readable colour → nothing · a text overlaid by a pseudo-element (axe cannot judge its colour: `pseudoContent`) → NOT a violation, counted under its reason only.
 * The pure functions have their own source-level and fake-input tests (src/lib/e2e-contrast-scan.5117.test.ts); this spec is the part that needs axe's real answer.
 */
import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { equalRatioViolations, otherIncompleteCounts, scanContrast, type AxeRuleLike } from './support/contrast-scan';

const PAIR = /#[0-9a-f]{3,8}/gi; // the SAME reading as contrast-guard.spec.ts `extractColorPairs` (a source test holds the two together)
const pairOf = (rules: AxeRuleLike[]): string[] => rules.flatMap((r) => r.nodes.map((n) => (n.failureSummary ?? '').match(PAIR)?.slice(0, 2).join('/') ?? ''));

async function open(page: Page, fg: string, bg: string, extra = '', body = '<button type="button" class="t">Notifications</button>') {
  await page.setContent(`<!doctype html><html lang="en"><head><style>body{margin:0;background:${bg}}.t{border:0;background:transparent;font:14px sans-serif;padding:12px;color:${fg}}${extra}</style></head><body><main>${body}</main></body></html>`);
}
async function raw(page: Page) {
  const r = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze();
  return { violations: r.violations as unknown as AxeRuleLike[], incomplete: r.incomplete as unknown as AxeRuleLike[] };
}
const count = (rules: AxeRuleLike[]) => rules.reduce((c, r) => c + r.nodes.length, 0);

for (const [name, fg, bg] of [['light', '#f4f4f4', '#f4f4f4'], ['dark', '#1e1e1e', '#1e1e1e']] as const) {
  test(`[SID:5117] the same colour as its background (${name} ${fg}) is a violation of the guard, with its pair in the key`, async ({ page }) => {
    await open(page, fg, bg);
    const { violations, incomplete } = await raw(page);
    expect(count(violations), 'axe itself calls it «incomplete», not a violation').toBe(0);
    expect(count(incomplete)).toBe(1);
    expect(pairOf(equalRatioViolations(incomplete))).toEqual([`${fg}/${bg}`]);
    const scanned = await scanContrast(page, `probe-${name}`);
    expect(pairOf(scanned.invisible), 'the guard\'s scan returns it as an invisible text (apart from axe\'s own violations)').toEqual([`${fg}/${bg}`]);
    expect(scanned.violations).toEqual([]);
  });
}

test('[SID:5117] a near-miss (white on #f4f4f4 · 1.09) was already axe\'s own violation — the scan returns it once, not twice', async ({ page }) => {
  await open(page, '#ffffff', '#f4f4f4');
  const { violations, incomplete } = await raw(page);
  expect(count(violations)).toBe(1);
  expect(equalRatioViolations(incomplete)).toEqual([]);
  const scanned = await scanContrast(page, 'near-miss');
  expect(pairOf(scanned.violations)).toEqual(['#ffffff/#f4f4f4']);
  expect(scanned.invisible).toEqual([]);
});

test('[SID:5117] a readable colour gives nothing', async ({ page }) => {
  await open(page, '#333333', '#f4f4f4');
  expect(await scanContrast(page, 'readable')).toEqual({ violations: [], invisible: [] });
});

test('[SID:5117] a text overlaid by a pseudo-element (axe cannot judge its colour: incomplete · pseudoContent — what /onboarding\'s stepper gives on develop) is NOT a violation — only counted under its reason', async ({ page }) => {
  await open(page, '#333333', '#f4f4f4', '.t{position:relative}.t::after{content:"";position:absolute;inset:0;background:rgba(0,0,0,0.04)}');
  const { violations, incomplete } = await raw(page);
  expect(count(violations)).toBe(0);
  expect(equalRatioViolations(incomplete)).toEqual([]);
  const counts = otherIncompleteCounts(incomplete);
  expect(counts, `axe filed it as incomplete under pseudoContent: ${JSON.stringify(counts)}`).toEqual({ pseudoContent: 1 });
  expect(await scanContrast(page, 'pseudo')).toEqual({ violations: [], invisible: [] });
});

test('[SID:5117] two DIFFERENT colours whose ratio truncates to 1.00 (axe sets equalRatio then) keep the order foreground / background in the key', async ({ page }) => {
  await open(page, '#f4f4f4', '#f3f3f3');
  const { violations, incomplete } = await raw(page);
  expect(count(violations), `axe: ${JSON.stringify({ v: count(violations), i: count(incomplete) })}`).toBe(0);
  expect(pairOf(equalRatioViolations(incomplete))).toEqual(['#f4f4f4/#f3f3f3']); // fg first — a swap would change the key
  expect(pairOf((await scanContrast(page, 'hair')).invisible)).toEqual(['#f4f4f4/#f3f3f3']);
});
