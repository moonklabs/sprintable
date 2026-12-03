// story 5077 — the rules that decide which horizontal names of a chart are drawn and where; pure numbers, no DOM.
import { describe, expect, it } from 'vitest';
import { columnAt, labelLeft, shownLabelIndices, valuesFit } from './chart-axis';

const w = (n: number, v: number) => Array.from({ length: n }, () => v);

describe('shownLabelIndices — every name when they fit, else every k-th with the first and the last always', () => {
  it('⭐all names are drawn when each fits its own column', () => {
    expect(shownLabelIndices(3, 100, w(3, 30))).toEqual([0, 1, 2]);
    expect(shownLabelIndices(12, 40, w(12, 30))).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });
  it('⭐twelve names of 30 px in 26 px columns (a phone) are thinned — the first and the last stay, no two drawn names are closer than the room they need', () => {
    const shown = shownLabelIndices(12, 26, w(12, 30));
    expect(shown[0]).toBe(0);
    expect(shown[shown.length - 1]).toBe(11);
    expect(shown.length).toBeLessThan(12);
    for (let i = 1; i < shown.length; i += 1) expect((shown[i]! - shown[i - 1]!) * 26).toBeGreaterThanOrEqual(30 + 6);
  });
  it('the last name is kept even when it does not fall on a step (the one before it makes room)', () => {
    const shown = shownLabelIndices(8, 20, w(8, 30)); // 1.5 × 30 + 6 = 51 px of room → k = 3 → 0 3 6 and the last 7 is too close to 6
    expect(shown).toEqual([0, 3, 7]);
  });
  it('one name or no measure yet → everything (nothing to thin)', () => {
    expect(shownLabelIndices(1, 10, [50])).toEqual([0]);
    expect(shownLabelIndices(5, 0, w(5, 30))).toEqual([0, 1, 2, 3, 4]);
  });
  it('⭐two names that cannot both fit the picture are not both drawn (n = 2 with 96 px names in a 100 px picture keeps only the first)', () => {
    expect(shownLabelIndices(2, 50, w(2, 96))).toEqual([0]);
    expect(shownLabelIndices(2, 150, w(2, 96))).toEqual([0, 1]);
  });
  it('a wider name thins more', () => {
    expect(shownLabelIndices(12, 26, w(12, 60)).length).toBeLessThan(shownLabelIndices(12, 26, w(12, 30)).length);
  });
});

describe('labelLeft — centred on its column, kept inside the picture', () => {
  it('centres, and clamps the first and the last name to the picture', () => {
    expect(labelLeft(1, 3, 100, 40, 300)).toBe(130);
    expect(labelLeft(0, 12, 26, 60, 312)).toBe(0);
    expect(labelLeft(11, 12, 26, 60, 312)).toBe(252);
    expect(labelLeft(1, 2, 50, 96, 100), 'a name that fits the picture is moved inside it').toBe(4);
    expect(labelLeft(1, 2, 50, 120, 100), 'a name wider than the picture is cut to it').toBe(0);
  });
});

describe('columnAt — anywhere on the picture picks the nearest column', () => {
  it('⭐a press 3 px inside the 12th 26 px column, or past the right edge, is that column; before the left edge is the first', () => {
    expect(columnAt(0, 312, 12)).toBe(0);
    expect(columnAt(26 * 11 + 3, 312, 12)).toBe(11);
    expect(columnAt(400, 312, 12)).toBe(11);
    expect(columnAt(-20, 312, 12)).toBe(0);
    expect(columnAt(26 * 4 + 13, 312, 12)).toBe(4);
  });
  it('no width yet → the first', () => { expect(columnAt(10, 0, 5)).toBe(0); });
});

describe('valuesFit — values are drawn above the bars only when each fits its column', () => {
  it('fits / does not fit', () => {
    expect(valuesFit(w(3, 12), 100, 3)).toBe(true);
    expect(valuesFit([10, 40, 10], 30, 3)).toBe(false);
    expect(valuesFit(w(3, 12), 0, 3)).toBe(false);
  });
});
