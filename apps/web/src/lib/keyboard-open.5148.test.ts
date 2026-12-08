// @vitest-environment jsdom
// story 5148: «the soft keyboard is up» = a text field has the focus AND the visible height is under 80% of the height at rest. Red when: focus alone counts · a smaller window alone counts · a keyboard that is going
// away (the height not back yet) becomes the new «rest» · a turned phone keeps the old rest · the answer is told twice · the stop leaves the page folded.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isTextField, keyboardOpen, KEYBOARD_OPEN_RATIO, watchKeyboardOpen } from './keyboard-open';

describe('keyboardOpen (the decision)', () => {
  it('needs the focus AND a visible height under 80% of the rest', () => {
    expect(KEYBOARD_OPEN_RATIO).toBe(0.8);
    expect(keyboardOpen(844, 464, true)).toBe(true);
    expect(keyboardOpen(844, 464, false)).toBe(false); // a turned phone · a split screen — no field
    expect(keyboardOpen(844, 800, true)).toBe(false);  // focus at (nearly) full height — a desktop click · the browser's own bar
    expect(keyboardOpen(844, 676, true)).toBe(false);  // exactly 80% is not «under»
    expect(keyboardOpen(844, 675, true)).toBe(true);
    expect(keyboardOpen(0, 464, true)).toBe(false);    // nothing known yet
  });
});

describe('isTextField', () => {
  it('a field a soft keyboard opens for', () => {
    const mk = (html: string) => { const d = document.createElement('div'); d.innerHTML = html; return d.firstElementChild as Element; };
    expect(isTextField(mk('<textarea></textarea>'))).toBe(true);
    expect(isTextField(mk('<input type="text">'))).toBe(true);
    expect(isTextField(mk('<input type="search">'))).toBe(true);
    expect(isTextField(mk('<input type="checkbox">'))).toBe(false);
    expect(isTextField(mk('<input type="file">'))).toBe(false);
    expect(isTextField(mk('<textarea readonly></textarea>'))).toBe(false);
    expect(isTextField(mk('<textarea disabled></textarea>'))).toBe(false);
    expect(isTextField(mk('<button></button>'))).toBe(false);
    expect(isTextField(null)).toBe(false);
  });
});

describe('watchKeyboardOpen', () => {
  let ta: HTMLTextAreaElement; let calls: boolean[]; let stop: () => void;
  const size = (w: number, h: number) => { Object.defineProperty(window, 'innerWidth', { value: w, configurable: true }); Object.defineProperty(window, 'innerHeight', { value: h, configurable: true }); window.dispatchEvent(new Event('resize')); };
  const settle = async () => { await vi.advanceTimersByTimeAsync(5); };
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true }); Object.defineProperty(window, 'innerHeight', { value: 844, configurable: true });
    ta = document.createElement('textarea'); document.body.appendChild(ta); calls = [];
    stop = watchKeyboardOpen(window, document, (o) => calls.push(o));
  });
  afterEach(() => { stop(); ta.remove(); vi.useRealTimers(); });

  it('the keyboard comes (focus + a shrunk window) and goes (blur + the height back) — each told once', async () => {
    ta.focus(); await settle();
    expect(calls).toEqual([]); // focus at the full height: not yet
    size(390, 464); await settle();
    expect(calls).toEqual([true]);
    size(390, 460); await settle();
    expect(calls).toEqual([true]); // still the same answer: not told again
    ta.blur(); await settle(); size(390, 844); await settle();
    expect(calls).toEqual([true, false]);
  });

  it('a smaller window with no field focused is not the keyboard (a split screen)', async () => {
    size(390, 464); await settle();
    expect(calls).toEqual([]);
  });

  it('a keyboard that is going away has not given the height back when the field loses its focus — that height does not become the new «rest»', async () => {
    ta.focus(); size(390, 464); await settle();
    expect(calls).toEqual([true]);
    ta.blur(); await settle(); // the height is still 464 here
    expect(calls.at(-1)).toBe(false); // (no focus → closed)
    ta.focus(); await settle();
    expect(calls.at(-1)).toBe(true); // …and the rest is still 844: focusing again at 464 is the keyboard, not «a small page»
  });

  it('a turned phone starts the rest over (its landscape height is not a keyboard)', async () => {
    ta.focus(); await settle();
    size(844, 390); await settle(); // turned: width changed → this height is the new rest
    expect(calls).toEqual([]);
    size(844, 200); await settle(); // …and a keyboard in landscape is under 80% of THAT
    expect(calls).toEqual([true]);
  });

  it('the stop takes the fold away', async () => {
    ta.focus(); size(390, 464); await settle();
    expect(calls).toEqual([true]);
    stop();
    expect(calls).toEqual([true, false]);
  });
});
