// story 5242 — the values of a `form` card: what is still missing · what goes to the server · a moment always carries its offset (read in THIS computer's time zone).
import { describe, expect, it } from 'vitest';
import type { FormField } from './block-types';
import { displayOf, initialDraft, localMomentIso, localToday, compareMoments, pickerBounds, problemsOf, timeKey, valuesOf } from './form-values';

const SEOUL = 'Asia/Seoul';

const FIELDS: FormField[] = [
  { id: 'when', kind: 'date', mode: 'date', label: 'Day', required: true },
  { id: 'at', kind: 'date', mode: 'datetime', label: 'Time' },
  { id: 'note', kind: 'text', label: 'Note', maxLength: 300 },
  { id: 'ok', kind: 'check', label: 'Agree', required: true },
  { id: 'tags', kind: 'multi', label: 'Tags', options: [{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }, { value: 'c', label: 'Gamma' }], min: 1, max: 2 },
  { id: 'level', kind: 'slider', label: 'Level', min: 0, max: 10, step: 2, default: 4 },
];

describe('localMomentIso — the offset is the viewer\'s own zone (named, never the machine\'s)', () => {
  it('⭐ Seoul → +09:00 · New York in winter → -05:00 and in summer → -04:00 · India → +05:30 (a half hour)', () => {
    expect(localMomentIso('2026-12-31', '09:30', SEOUL)).toBe('2026-12-31T09:30:00+09:00');
    expect(localMomentIso('2026-12-31', '09:30', 'America/New_York')).toBe('2026-12-31T09:30:00-05:00');
    expect(localMomentIso('2026-07-01', '09:30', 'America/New_York')).toBe('2026-07-01T09:30:00-04:00'); // (summer time is that DAY's offset)
    expect(localMomentIso('2026-12-31', '23:15', 'Asia/Kolkata')).toBe('2026-12-31T23:15:00+05:30');
    expect(localMomentIso('2026-12-31', '00:00', 'UTC')).toBe('2026-12-31T00:00:00+00:00');
  });
  it('a day or a time that is not real on that clock is null (a missing day · the hour a clock skips)', () => {
    for (const [d, t] of [['2026-02-30', '10:00'], ['2026-12-31', '25:00'], ['2026-12-31', '10:60'], ['', '10:00'], ['2026-12-31', ''], ['12/31/2026', '10:00'], ['2026-03-08', '02:30']] as const) {
      expect(localMomentIso(d, t, d === '2026-03-08' ? 'America/New_York' : SEOUL)).toBeNull();
    }
    expect(localMomentIso('2026-12-31', '10:00', 'Not/AZone')).toBeNull();
  });
  it('today is the viewer\'s own day, not UTC\'s', () => {
    const at = new Date('2026-12-05T20:30:00Z');
    expect(localToday(SEOUL, at)).toBe('2026-12-06'); // (+9h crosses midnight)
    expect(localToday('America/New_York', at)).toBe('2026-12-05');
  });
});

describe('a day or a moment outside the stored min / max is said before the send', () => {
  const dated = (mode: 'date' | 'datetime', min?: string, max?: string): FormField => ({ id: 'd', kind: 'date', label: 'd', mode, ...(min ? { min } : {}), ...(max ? { max } : {}) });
  it('⭐ date mode: a day before min or after max → range; the edges are in', () => {
    const f = dated('date', '2026-01-10', '2026-01-20');
    expect(problemsOf([f], { d: '2026-01-09' }, SEOUL)).toEqual({ d: 'range' });
    expect(problemsOf([f], { d: '2026-01-21' }, SEOUL)).toEqual({ d: 'range' });
    expect(problemsOf([f], { d: '2026-01-10' }, SEOUL)).toEqual({});
    expect(problemsOf([f], { d: '2026-01-20' }, SEOUL)).toEqual({});
  });
  it('⭐ datetime mode: compared as INSTANTS — 10:00 in Seoul is 01:00Z, before a min of 03:00Z although the day is the same', () => {
    const f = dated('datetime', '2026-01-10T03:00:00Z');
    expect(problemsOf([f], { d: '2026-01-10', [timeKey('d')]: '10:00' }, SEOUL)).toEqual({ d: 'range' });
    expect(problemsOf([f], { d: '2026-01-10', [timeKey('d')]: '12:00' }, SEOUL)).toEqual({});
    expect(problemsOf([dated('datetime', undefined, '2026-01-10T03:00:00Z')], { d: '2026-01-10', [timeKey('d')]: '12:01' }, SEOUL)).toEqual({ d: 'range' });
  });
});

describe('a stored bound is read to the MICROsecond, as the server reads it', () => {
  it('⭐ compareMoments keeps what Date.parse drops, orders moments of different offsets, and does not lose a microsecond far from 1970', () => {
    expect(compareMoments('2026-01-10T00:00:00Z', '2026-01-10T00:00:00.000001Z')).toBe(-1);
    expect(compareMoments('2026-01-10T00:00:00.000002Z', '2026-01-10T00:00:00.000001Z')).toBe(1);
    expect(compareMoments('2026-01-10T09:00:00+09:00', '2026-01-10T00:00:00Z')).toBe(0);
    expect(compareMoments('2026-01-10T00:00:00.5Z', '2026-01-10T00:00:00.500000Z')).toBe(0);
    expect(compareMoments('2300-01-10T00:00:00Z', '2300-01-10T00:00:00.000001Z')).toBe(-1);   // (year 2300: seconds × 1000 would already be past the safe integers)
    expect(compareMoments('9999-12-31T23:59:59.999999Z', '9999-12-31T23:59:59.999998Z')).toBe(1);
    expect(compareMoments('2026-01-10T03:00Z', '2026-01-10T03:00:00Z')).toBe(0);              // (the server also keeps a moment without seconds)
    expect(Number.isNaN(compareMoments('2026-01-10T00:00:00', '2026-01-10T00:00:00Z'))).toBe(true);
  });
  it('⭐ a pick of 00:00 UTC is BEFORE a min of 00:00:00.000001Z (the server says 422 — the card says it first)', () => {
    const f = { id: 'd', kind: 'date', label: 'd', mode: 'datetime', min: '2026-01-10T00:00:00.000001Z' } as FormField;
    expect(problemsOf([f], { d: '2026-01-10', [timeKey('d')]: '00:00' }, 'UTC')).toEqual({ d: 'range' });
    expect(problemsOf([f], { d: '2026-01-10', [timeKey('d')]: '00:01' }, 'UTC')).toEqual({});
    const g = { ...f, min: undefined, max: '2026-01-10T00:00:00.999999Z' } as FormField;
    expect(problemsOf([g], { d: '2026-01-10', [timeKey('d')]: '00:00' }, 'UTC')).toEqual({});
  });
});

describe('the days the picker offers', () => {
  it('⭐ a date field keeps its own days; a datetime field\'s instants are read as the VIEWER\'S day (20:00Z is already the next day in Seoul · still the same day in New York)', () => {
    const f = { id: 'd', kind: 'date', label: 'd', mode: 'date', min: '2026-01-10', max: '2026-01-20' } as FormField & { kind: 'date' };
    expect(pickerBounds(f, SEOUL)).toEqual({ min: '2026-01-10', max: '2026-01-20' });
    const g = { id: 'd', kind: 'date', label: 'd', mode: 'datetime', min: '2026-01-10T20:00:00Z', max: '2026-01-20T20:00:00Z' } as FormField & { kind: 'date' };
    expect(pickerBounds(g, SEOUL)).toEqual({ min: '2026-01-11', max: '2026-01-21' });
    expect(pickerBounds(g, 'America/New_York')).toEqual({ min: '2026-01-10', max: '2026-01-20' });
    expect(pickerBounds({ ...g, min: undefined, max: undefined }, SEOUL)).toEqual({ min: undefined, max: undefined });
  });
});

describe('what is missing and what is sent', () => {
  it('⭐ the required fields that are empty are named; a slider always has a value; the button needs none of the optional ones', () => {
    const d = initialDraft(FIELDS);
    expect(d.level).toBe(4);
    expect(problemsOf(FIELDS, d, SEOUL)).toEqual({ when: 'required', ok: 'required', tags: 'count' }); // (tags is not required but must have at least min = 1)
    d.when = '2026-12-31'; d.ok = true; d.tags = ['a'];
    expect(problemsOf(FIELDS, d, SEOUL)).toEqual({});
  });
  it('a day without its time (or the other way) is a problem; both empty is fine when optional', () => {
    const d = initialDraft(FIELDS);
    d.when = '2026-12-31'; d.ok = true; d.tags = ['a'];
    d.at = '2026-12-31';
    expect(problemsOf(FIELDS, d, SEOUL)).toEqual({ at: 'time' });
    d.at = ''; d[timeKey('at')] = '10:00';
    expect(problemsOf(FIELDS, d, SEOUL)).toEqual({ at: 'time' });
  });
  it('the number of picks is held to the stored min / max', () => {
    const d = initialDraft(FIELDS);
    d.when = '2026-12-31'; d.ok = true;
    d.tags = ['a', 'b', 'c'];
    expect(problemsOf(FIELDS, d, SEOUL)).toEqual({ tags: 'count' });
  });
  it('⭐ the body: only fields that have a value · the moment with its offset · a check as true/false', () => {
    const d = initialDraft(FIELDS);
    d.when = '2026-12-31'; d.ok = true; d.tags = ['b']; d.at = '2026-12-31'; d[timeKey('at')] = '09:30';
    expect(valuesOf(FIELDS, d, SEOUL)).toEqual({ when: '2026-12-31', at: '2026-12-31T09:30:00+09:00', ok: true, tags: ['b'], level: 4 });
    d.note = 'hello';
    expect(valuesOf(FIELDS, d, SEOUL).note).toBe('hello');
    const c = initialDraft([{ id: 'x', kind: 'check', label: 'x' }]);
    expect(valuesOf([{ id: 'x', kind: 'check', label: 'x' }], c, SEOUL)).toEqual({ x: false });
  });
  it('a sent value is read as a person reads it', () => {
    expect(displayOf(FIELDS[3]!, true, 'ko', SEOUL, '예', '아니요')).toBe('예');
    expect(displayOf(FIELDS[4]!, ['b', 'a'], 'ko', SEOUL, '예', '아니요')).toBe('Beta, Alpha');
    expect(displayOf(FIELDS[1]!, '2026-12-31T00:30:00Z', 'en', SEOUL, 'y', 'n')).toMatch(/Dec 31, 2026.*9:30/);
    expect(displayOf(FIELDS[5]!, 6, 'ko', SEOUL, 'y', 'n')).toBe('6');
  });
});
