import { dayKeyIn, formatViewerDate } from '@/lib/viewer-time-zone';
import type { FormField } from './block-types';

/**
 * story 5242 — the values of a `form` card: what a person has typed so far (`Draft`), what is still missing, and what goes to the server (`{ field id: value }` — the server checks every value again against the STORED
 * field, so this is the screen's courtesy, not the rule). A `datetime` field is two inputs (a day · a clock time); the value sent is the moment WITH its offset, read in the viewer's own time zone.
 */
export type Draft = Record<string, string | boolean | string[] | number>;
export type Problem = 'required' | 'time' | 'count' | 'range';

const timeKey = (id: string) => `${id}:time`;

export function initialDraft(fields: FormField[]): Draft {
  const d: Draft = {};
  for (const f of fields) {
    if (f.kind === 'text') d[f.id] = '';
    else if (f.kind === 'date') { d[f.id] = ''; if (f.mode === 'datetime') d[timeKey(f.id)] = ''; }
    else if (f.kind === 'check') d[f.id] = false;
    else if (f.kind === 'multi') d[f.id] = [];
    else d[f.id] = f.default ?? f.min;
  }
  return d;
}

export { timeKey };

const two = (n: number) => String(n).padStart(2, '0');

/** a zone's offset from UTC (minutes) at an instant — read from the zone's own clock, never from the machine's */
function offsetMinutes(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(utcMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const wall = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return Math.round((wall - Math.floor(utcMs / 1000) * 1000) / 60000);
}

/**
 * `2026-12-31` + `09:30` read on the clock of `timeZone` (the viewer's) → `2026-12-31T09:30:00+09:00` — the offset is that DAY's (summer time counts) — or null when it is not a real moment on that clock
 * (a day that does not exist · a time inside the hour a clock skips forward).
 */
export function localMomentIso(day: string, time: string, timeZone: string): string | null {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  const tm = /^(\d{2}):(\d{2})$/.exec(time);
  if (!dm || !tm) return null;
  const [y, mo, da, h, mi] = [Number(dm[1]), Number(dm[2]), Number(dm[3]), Number(tm[1]), Number(tm[2])];
  if (h > 23 || mi > 59) return null;
  try {
    const guess = Date.UTC(y, mo - 1, da, h, mi, 0, 0);
    const first = offsetMinutes(guess, timeZone);
    let instant = guess - first * 60000;
    let off = offsetMinutes(instant, timeZone);
    if (off !== first) { instant = guess - off * 60000; off = offsetMinutes(instant, timeZone); }
    // the moment must read back as what was typed (a day that does not exist · a skipped hour does not)
    const back = new Intl.DateTimeFormat('en-CA', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(instant));
    const g = (type: string) => back.find((p) => p.type === type)?.value;
    if (g('year') !== dm[1] || g('month') !== dm[2] || g('day') !== dm[3] || g('hour') !== tm[1] || g('minute') !== tm[2]) return null;
    const sign = off >= 0 ? '+' : '-';
    const abs = Math.abs(off);
    return `${dm[1]}-${dm[2]}-${dm[3]}T${tm[1]}:${tm[2]}:00${sign}${two(Math.floor(abs / 60))}:${two(abs % 60)}`;
  } catch {
    return null;
  }
}

/** the days the day picker offers: a date field's own bounds; a datetime field's bounds are INSTANTS, so they are read as the viewer's own day (a max of 20:00Z is already the next day in Seoul) */
export function pickerBounds(f: Extract<FormField, { kind: 'date' }>, timeZone: string): { min?: string; max?: string } {
  const day = (iso: string | undefined) => (iso === undefined ? undefined : f.mode === 'date' ? iso : dayKeyIn(iso, timeZone));
  return { min: day(f.min), max: day(f.max) };
}

/** how two ISO moments (with their offsets) order — to the MICROsecond, as the server keeps a stored bound; `Date.parse` only reaches the millisecond. Seconds and the sub-second part are compared apart, so no number
 *  ever outgrows the safe integers (a year 9999 is fine). NaN when either is not such a moment — the caller then says nothing (the server judges). */
export function compareMoments(a: string, b: string): number {
  const parts = (iso: string): [number, number] | null => {
    const m = /^(.*?)(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/.exec(iso);
    if (!m) return null;
    const ms = Date.parse(`${m[1]}${m[3]}`); // (no fraction in what is parsed: a whole number of seconds)
    return Number.isNaN(ms) ? null : [ms / 1000, m[2] ? Number(m[2].padEnd(6, '0')) : 0];
  };
  const x = parts(a);
  const y = parts(b);
  if (!x || !y) return Number.NaN;
  return x[0] !== y[0] ? Math.sign(x[0] - y[0]) : Math.sign(x[1] - y[1]);
}

export function problemsOf(fields: FormField[], draft: Draft, timeZone: string): Record<string, Problem> {
  const out: Record<string, Problem> = {};
  for (const f of fields) {
    const v = draft[f.id];
    if (f.kind === 'text') {
      if (f.required && (typeof v !== 'string' || v.trim() === '')) out[f.id] = 'required';
    } else if (f.kind === 'date') {
      const day = typeof v === 'string' ? v : '';
      const time = typeof draft[timeKey(f.id)] === 'string' ? (draft[timeKey(f.id)] as string) : '';
      if (f.mode === 'date') {
        if (f.required && !day) out[f.id] = 'required';
        else if (day && ((f.min && day < f.min) || (f.max && day > f.max))) out[f.id] = 'range';
      } else if (!day && !time) {
        if (f.required) out[f.id] = 'required';
      } else {
        const iso = day ? localMomentIso(day, time, timeZone) : null;
        if (!iso) out[f.id] = 'time'; // (a day without its time, or a time without its day)
        else if ((f.min && compareMoments(iso, f.min) < 0) || (f.max && compareMoments(iso, f.max) > 0)) out[f.id] = 'range';
      }
    } else if (f.kind === 'check') {
      if (f.required && v !== true) out[f.id] = 'required';
    } else if (f.kind === 'multi') {
      const n = Array.isArray(v) ? v.length : 0;
      const lo = Math.max(f.min ?? 0, f.required ? 1 : 0);
      if (n < lo) out[f.id] = f.required && n === 0 ? 'required' : 'count';
      else if (f.max !== undefined && n > f.max) out[f.id] = 'count';
    }
  }
  return out;
}

/** the body of the send: only the fields that have a value (an empty optional field is left out — the server keeps what it is given) */
export function valuesOf(fields: FormField[], draft: Draft, timeZone: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const v = draft[f.id];
    if (f.kind === 'text') { if (typeof v === 'string' && v !== '') out[f.id] = v; }
    else if (f.kind === 'date') {
      if (f.mode === 'date') { if (typeof v === 'string' && v) out[f.id] = v; }
      else {
        const time = draft[timeKey(f.id)];
        const iso = typeof v === 'string' && typeof time === 'string' ? localMomentIso(v, time, timeZone) : null;
        if (iso) out[f.id] = iso;
      }
    } else if (f.kind === 'check') out[f.id] = v === true;
    else if (f.kind === 'multi') { if (Array.isArray(v) && v.length > 0) out[f.id] = v; }
    else if (typeof v === 'number') out[f.id] = v;
  }
  return out;
}

/** a sent value as a person reads it (the card after the send) — a moment on the viewer's own clock */
export function displayOf(f: FormField, value: unknown, locale: string, timeZone: string, yes: string, no: string): string {
  if (f.kind === 'check') return value === true ? yes : no;
  if (f.kind === 'multi') {
    const labels = new Map(f.options.map((o) => [o.value, o.label]));
    return Array.isArray(value) ? value.map((x) => labels.get(String(x)) ?? String(x)).join(', ') : '';
  }
  if (f.kind === 'date' && f.mode === 'datetime' && typeof value === 'string') {
    const shown = formatViewerDate(value, locale, timeZone, { dateStyle: 'medium', timeStyle: 'short' });
    if (shown) return shown;
  }
  return value === undefined || value === null ? '' : String(value);
}

/** today as `YYYY-MM-DD` on the viewer's own clock (the day picker's «today») */
export function localToday(timeZone: string, now: Date = new Date()): string {
  return dayKeyIn(now.toISOString(), timeZone);
}
