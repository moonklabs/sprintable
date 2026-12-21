// story 5188 (D1) — the home list says «needs a person» in two places for ONE count: the visible summary line (`home.headerLine`) and the screen-reader name of the section's count badge
// (`home.needsHandLabel`). They must be one source: the line takes the label through its `{needsHandLabel}` placeholder, so the two can never drift apart and the phrase-collision guard
// has nothing to flag (two keys each holding the same words is the shape that guard exists for).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const WEB = join(__dirname, '..', '..', '..');
const read = (p: string) => readFileSync(join(WEB, p), 'utf8');
const messages = (lang: 'ko' | 'en') => (JSON.parse(read(`messages/${lang}.json`)) as { home: Record<string, string> }).home;

describe('[SID:5188 D1] home «needs a person» — the summary line and the badge name are one source', () => {
  for (const lang of ['ko', 'en'] as const) {
    it(`${lang}: the summary line takes the badge name through {needsHandLabel} — it does not carry the words itself`, () => {
      const home = messages(lang);
      expect(home.headerLine!.startsWith('{needsHandLabel} {needsHand}')).toBe(true);
      expect(home.needsHandLabel!.length).toBeGreaterThan(0);
      expect(home.headerLine!).not.toContain(home.needsHandLabel!); // (the label's words are not written a second time in the line)
    });
  }

  it('the list passes the label to the line (so the placeholder is filled from the same key the badge reads)', () => {
    const list = read('src/components/home/home-list.tsx');
    expect(list).toContain("t('headerLine', { needsHandLabel: t('needsHandLabel'),");
    expect(list).toContain("label={t('needsHandLabel')}");
  });
});
