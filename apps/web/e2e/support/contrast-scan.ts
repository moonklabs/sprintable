/**
 * story 5117 — the Contrast guard's axe scan, and what it does with axe's `incomplete` list.
 *
 * axe sorts every text node into violations · incomplete («needs review») · passes. The guard used to read `violations` only, so a text whose colour is EXACTLY its background's (ratio 1.00 — e.g. a text token wired to the surface
 * token: `text-background` on a `--background` page) never counted: axe files it under `incomplete` with messageKey `equalRatio` («Element has a 1:1 contrast ratio with the background»), not as a violation — while white on #f4f4f4 (1.09), #f0f0f0
 * (1.03) and every other near-miss are violations (measured: axe-core/playwright 4.13 on a local page and on the CI /inbox, 12-03). A 1:1 text is an invisible text — nothing a person can read — so it is counted as a violation here, with the key shape
 * the guard already uses (`page::theme::fg/bg`, taken from axe's `data.fgColor / bgColor` — axe sets `equalRatio` when the ratio TRUNCATES to 1.00, so fg and bg may differ by a hair: the order fg/bg is kept). The baseline rules stay as they were for axe's own violations, but a 1:1 text
 * is never to be parked in the baseline (`scanContrast` returns it apart as `invisible`; the guard never filters that list by the baseline): fix the colour, or `aria-hidden` a decorative one (PO 12-03).
 * The other incomplete reasons (`pseudoContent` — text drawn by a ::before / ::after, whose colour axe cannot read — and the rest) are NOT violations: «could not be read» is not «too low». Only their per-reason counts are logged, one line per screen.
 */
import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';

export interface AxeNodeLike { target: string[]; failureSummary?: string; any?: Array<{ data?: { messageKey?: string; fgColor?: string; bgColor?: string } | null }>; }
export interface AxeRuleLike { id: string; nodes: AxeNodeLike[]; }

const HEX = /^#[0-9a-f]{3,8}$/i;
const hexOr = (v: unknown): string => (typeof v === 'string' && HEX.test(v) ? v.toLowerCase() : 'unknown');
const equalRatioCheck = (n: AxeNodeLike) => (n.any ?? []).find((c) => c?.data?.messageKey === 'equalRatio');

/** the `incomplete` nodes axe filed as «1:1 contrast ratio» → violations whose `failureSummary` carries the colour pair first (the guard's key reader takes the first two `#hex`) */
export function equalRatioViolations(incomplete: AxeRuleLike[]): AxeRuleLike[] {
  const out: AxeRuleLike[] = [];
  for (const rule of incomplete) {
    const nodes: AxeNodeLike[] = [];
    for (const n of rule.nodes) {
      const c = equalRatioCheck(n);
      if (!c) continue;
      const fg = hexOr(c.data?.fgColor), bg = hexOr(c.data?.bgColor);
      nodes.push({ target: n.target, failureSummary: `Fix: the text colour is the background colour (${fg} on ${bg} · 1:1 · axe incomplete · equalRatio) — an invisible text` });
    }
    if (nodes.length) out.push({ id: rule.id, nodes });
  }
  return out;
}

/** per-reason counts of the incomplete nodes that are NOT an equalRatio one (messageKey → n) — logged, never a verdict */
export function otherIncompleteCounts(incomplete: AxeRuleLike[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const rule of incomplete) for (const n of rule.nodes) {
    if (equalRatioCheck(n)) continue;
    const key = String(n.any?.[0]?.data?.messageKey ?? 'unknown');
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

/** what the guard's scan finds: `violations` = axe's own (the baseline may park a known one) · `invisible` = the 1:1 texts of its incomplete list — a text with the colour of its background is NEVER parked in the baseline (PO 12-03; codex: with one list a
 *  baseline key `page::theme::#f4f4f4/#f4f4f4` — or the key of an `unknown` colour — would have turned an invisible text green again), so the guard keeps them apart and never applies the baseline to `invisible`. */
export interface ContrastScan { violations: AxeRuleLike[]; invisible: AxeRuleLike[]; }

export async function scanContrast(page: Page, where?: string): Promise<ContrastScan> {
  const results = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze();
  const incomplete = results.incomplete as unknown as AxeRuleLike[];
  const others = otherIncompleteCounts(incomplete);
  if (Object.keys(others).length) console.log(`[contrast-incomplete] ${where ?? page.url()} not read by axe (not a violation): ${JSON.stringify(others)}`);
  return { violations: results.violations as unknown as AxeRuleLike[], invisible: equalRatioViolations(incomplete) };
}
