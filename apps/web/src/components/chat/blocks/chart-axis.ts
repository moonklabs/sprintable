/**
 * story 5077 — which of a chart's horizontal names are drawn, and where. Pure numbers (no DOM) so the rule is one place and is tested without a browser.
 *
 * The chart is n equal columns; a name sits under its column's centre. When the names do not all fit in a column, every k-th one is drawn (the first and the last always), and k is the
 * smallest step for which two drawn names cannot touch. The edge names are pushed inside the picture instead of running past it, which moves them toward their neighbour — that is why k
 * (for k > 1) asks for room for one and a half names, not one.
 */

/** one name never takes more than this (px) — a longer one ends in «…» (its whole text is in the reading line and the table) */
export const LABEL_CAP = 96;
/** the empty space two drawn names keep between them (px) */
export const LABEL_GAP = 6;

/** the indices of the names that are drawn: `n` = how many names there are, `widths[i]` = the name's width as measured (already capped), `slot` = one column's width in px */
export function shownLabelIndices(n: number, slot: number, widths: number[], gap = LABEL_GAP, total = slot * n): number[] {
  const all = Array.from({ length: n }, (_, i) => i);
  if (n <= 1 || !(slot > 0)) return all;
  const widest = Math.max(0, ...widths.slice(0, n));
  let k = 1;
  if (widest + gap > slot) {
    k = 2;
    while (k < n - 1 && k * slot < 1.5 * widest + gap) k += 1;
  }
  if (k === 1) return all;
  const shown: number[] = [];
  for (let i = 0; i <= n - 1; i += k) shown.push(i);
  const last = n - 1;
  if (shown[shown.length - 1] !== last) {
    if (last - shown[shown.length - 1]! < k && shown.length > 1) shown.pop();
    shown.push(last);
  }
  // a last check on the real boxes (kept inside the picture): two names that still touch cannot both be drawn — the first one stays, the one nearest the end goes
  const touching = () => shown.some((i, p) => p > 0 && labelLeft(i, n, slot, widths[i] ?? 0, total) < labelLeft(shown[p - 1]!, n, slot, widths[shown[p - 1]!] ?? 0, total) + Math.min(widths[shown[p - 1]!] ?? 0, total) + gap);
  while (shown.length > 1 && touching()) shown.splice(shown.length > 2 ? shown.length - 2 : shown.length - 1, 1);
  return shown;
}

/** where a name of width `w` starts (px from the picture's left edge) when it is centred on column `i` but kept inside the picture */
export function labelLeft(i: number, n: number, slot: number, w: number, total: number): number {
  const box = Math.min(w, total); // a name wider than the picture is cut to the picture
  const centred = (i + 0.5) * slot - box / 2;
  return Math.max(0, Math.min(centred, total - box));
}

/** the column a pointer at `x` (px from the picture's left edge) belongs to — anywhere on the picture picks the nearest column, so a thumb need not hit a 25 px column exactly */
export function columnAt(x: number, total: number, n: number): number {
  if (!(total > 0) || n <= 1) return 0;
  return Math.max(0, Math.min(n - 1, Math.floor((x / total) * n)));
}

/** the values are drawn above their bars/points only when every one fits inside its own column */
export function valuesFit(widths: number[], slot: number, n: number): boolean {
  if (!(slot > 0)) return false;
  for (let i = 0; i < n; i += 1) if ((widths[i] ?? 0) + 2 > slot) return false;
  return true;
}
