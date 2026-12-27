// story 5227 — drawing a date made a new `Intl.DateTimeFormat` every time (~0.1 ms each); a chat draws one per line on every render
// (4 515 of them in one reconnect test, a third of its time), so the same zone / locale / options now share one formatter.
// What is drawn must stay what it was: the same text, the same fallback for a locale the runtime cannot take, the same «not a zone».
import { afterEach, describe, expect, it } from 'vitest';
import { dayKeyIn, formatViewerDate, validTimeZone, VIEWER_TIME_OPTIONS } from './viewer-time-zone';

const Original = Intl.DateTimeFormat;
let made = 0;
// (the count is taken before the formatter can throw: a refused zone is an attempt too)
function countFormatters(): void {
  made = 0;
  Intl.DateTimeFormat = class extends Original { constructor(...a: ConstructorParameters<typeof Original>) { made += 1; super(...a); } } as unknown as typeof Intl.DateTimeFormat;
}
afterEach(() => { Intl.DateTimeFormat = Original; });

const INSTANT = '2026-11-01T22:45:00.000Z';

describe('[SID:5227] one formatter for the same zone, locale and options', () => {
  it('a date drawn again with the same zone · locale · options makes no new formatter, and says the same text', () => {
    const first = formatViewerDate(INSTANT, 'sv-SE', 'Europe/Stockholm', VIEWER_TIME_OPTIONS);
    countFormatters();
    for (let i = 0; i < 50; i += 1) expect(formatViewerDate(INSTANT, 'sv-SE', 'Europe/Stockholm', VIEWER_TIME_OPTIONS)).toBe(first);
    expect(made).toBe(0);
    expect(first).toBe(new Original('sv-SE', { ...VIEWER_TIME_OPTIONS, timeZone: 'Europe/Stockholm' }).format(new Date(INSTANT)));
  });

  it('another zone, another locale and other options are their own formatters (nothing is shared across them)', () => {
    const base = formatViewerDate(INSTANT, 'en-US', 'Asia/Seoul', VIEWER_TIME_OPTIONS);
    expect(formatViewerDate(INSTANT, 'en-US', 'America/New_York', VIEWER_TIME_OPTIONS)).not.toBe(base);
    expect(formatViewerDate(INSTANT, 'ko-KR', 'Asia/Seoul', VIEWER_TIME_OPTIONS)).not.toBe(base);
    expect(formatViewerDate(INSTANT, 'en-US', 'Asia/Seoul', { month: 'long', day: 'numeric' })).not.toBe(base);
    expect(formatViewerDate(INSTANT, 'en-US', 'Asia/Seoul', VIEWER_TIME_OPTIONS)).toBe(base);
  });

  it('the day key and the zone check are shared too, and a value that is not a zone stays «not a zone» every time', () => {
    dayKeyIn(INSTANT, 'Asia/Seoul'); validTimeZone('asia/seoul'); validTimeZone('Not/AZone');
    countFormatters();
    for (let i = 0; i < 20; i += 1) {
      expect(dayKeyIn(INSTANT, 'Asia/Seoul')).toBe('2026-11-02');
      expect(validTimeZone('asia/seoul')).toBe('Asia/Seoul');
      expect(validTimeZone('Not/AZone')).toBeNull();
    }
    expect(made).toBe(0);
  });

  it('what the runtime cannot take is not kept: a locale it refuses falls back to English as before, a bad zone stays an error-free empty answer', () => {
    expect(formatViewerDate(INSTANT, 'not a locale', 'Asia/Seoul', VIEWER_TIME_OPTIONS)).toBe(new Original('en', { ...VIEWER_TIME_OPTIONS, timeZone: 'Asia/Seoul' }).format(new Date(INSTANT)));
    expect(formatViewerDate('not a date', 'en-US', 'Asia/Seoul', VIEWER_TIME_OPTIONS)).toBe('');
    expect(formatViewerDate(INSTANT, 'en-US', null, VIEWER_TIME_OPTIONS)).toBeNull();
  });

  it('the zone answers are bounded the same way: past 256 values the first is asked of the runtime again, a recent one is not', () => {
    const name = (n: number): string => `Zone/Nope${n}`; // (a well-shaped value that is not a zone: its answer, «not a zone», is kept too)
    for (let n = 0; n < 300; n += 1) expect(validTimeZone(name(n))).toBeNull();
    countFormatters();
    expect(validTimeZone(name(299))).toBeNull();
    expect(made).toBe(0);
    expect(validTimeZone(name(0))).toBeNull();
    expect(made).toBe(1);
  });

  it('the table is bounded: past 256 kinds the old ones are let go (the first is made again, a recent one is still kept), and the answers stay right', () => {
    const tag = (n: number): string => `en-x-k${n}`; // (a private-use subtag: a valid locale of its own for each number)
    for (let n = 0; n < 300; n += 1) formatViewerDate(INSTANT, tag(n), 'Asia/Seoul', VIEWER_TIME_OPTIONS);
    countFormatters();
    formatViewerDate(INSTANT, tag(299), 'Asia/Seoul', VIEWER_TIME_OPTIONS);
    expect(made).toBe(0);
    formatViewerDate(INSTANT, tag(0), 'Asia/Seoul', VIEWER_TIME_OPTIONS);
    expect(made).toBe(1);
    expect(formatViewerDate(INSTANT, 'sv-SE', 'Europe/Stockholm', VIEWER_TIME_OPTIONS)).toBe(new Original('sv-SE', { ...VIEWER_TIME_OPTIONS, timeZone: 'Europe/Stockholm' }).format(new Date(INSTANT)));
  });
});
