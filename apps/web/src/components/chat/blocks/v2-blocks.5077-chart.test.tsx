// @vitest-environment jsdom
//
// story 5077 — the CHART block names every bar / point and shows its value: the horizontal names are drawn (thinned when they do not fit — the first and the last always), the values stand above a single series' bars when they
// fit, a press or a hover anywhere on the picture picks the nearest column and reads its name and every series' value, the legend pairs each series' name with its colour, and the table for readers that do not see the picture is unchanged.
// (jsdom has no layout: the widths a browser would measure are given by stubs — the real pixels are measured in Chromium by e2e/chat-chart-axis.5077.layout.spec.ts.)
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { ChartBlockFace } from './v2-blocks';
import koMessages from '../../../../messages/ko.json';
import type { ChartBlock } from './block-types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement; let root: Root;
const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
const keep = { offsetWidth: Object.getOwnPropertyDescriptor(proto, 'offsetWidth'), clientWidth: Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth'), rect: Element.prototype.getBoundingClientRect };
const AREA_W = 312; // a phone's picture; twelve columns of 26 px
beforeEach(() => {
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  // a name measures 30 px, a value 12 px, the picture is 312 px wide
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { const k = (this as HTMLElement).dataset.m; return k === 'l' ? 29 : k === 'v' ? 11 : 0; } });
  Object.defineProperty(Element.prototype, 'clientWidth', { configurable: true, get() { return (this as HTMLElement).hasAttribute('data-chart-area') ? AREA_W : 0; } });
  Element.prototype.getBoundingClientRect = function rect() { return (this as HTMLElement).hasAttribute('data-chart-area') ? ({ left: 0, top: 0, right: AREA_W, bottom: 140, width: AREA_W, height: 140, x: 0, y: 0, toJSON() {} } as DOMRect) : keep.rect.call(this); };
});
afterEach(async () => {
  await act(async () => { root.unmount(); }); container.remove();
  if (keep.offsetWidth) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', keep.offsetWidth); else delete proto['offsetWidth'];
  if (keep.clientWidth) Object.defineProperty(Element.prototype, 'clientWidth', keep.clientWidth);
  Element.prototype.getBoundingClientRect = keep.rect;
});
const draw = async (block: ChartBlock) => { await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><ChartBlockFace block={block} /></NextIntlClientProvider>); }); };
const M12 = ['1월', '2월', '3월', '4월', '5월', '6월', '7월', '8월', '9월', '10월', '11월', '12월'];
const V12 = [3, 5, 8, 6, 9, 12, 7, 4, 10, 11, 2, 6];
const W12 = [2, 4, 5, 7, 6, 9, 8, 6, 7, 12, 5, 9];
const names = () => Array.from(container.querySelectorAll('[data-chart-label]')).map((e) => e.textContent);
const values = () => Array.from(container.querySelectorAll('[data-chart-value]')).map((e) => e.textContent);
const readout = () => container.querySelector('[data-chart-readout]')!.textContent;
const ptr = async (type: string, x: number) => { await act(async () => { container.querySelector('[data-chart-area]')!.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: 60 })); }); };
const colX = (i: number, dx = 0) => (AREA_W / 12) * (i + 0.5) + dx;

describe('ChartBlockFace — names and values', () => {
  it('⭐three bars: each is named (1월 · 2월 · 3월) and its value stands above it (3 · 5 · 8) — the old «1월 – 3월» range is gone', async () => {
    await draw({ type: 'chart', kind: 'bar', labels: ['1월', '2월', '3월'], series: [{ name: '신규', points: [3, 5, 8] }] });
    expect(names()).toEqual(['1월', '2월', '3월']);
    expect(values()).toEqual(['3', '5', '8']);
    expect(container.querySelector('figcaption')!.textContent).toBe('신규');
  });
  it('⭐twelve names in 26 px columns are thinned: fewer than twelve, the first and the last always drawn', async () => {
    await draw({ type: 'chart', kind: 'bar', labels: M12, series: [{ name: '신규', points: V12 }] });
    const shown = names();
    expect(shown.length).toBeLessThan(12);
    expect(shown[0]).toBe('1월');
    expect(shown[shown.length - 1]).toBe('12월');
  });
  it('two or more series: no values on the bars (they would crowd) — the reading line has them; the legend pairs every series name with its colour', async () => {
    await draw({ type: 'chart', kind: 'line', labels: M12, series: [{ name: '신규', points: V12 }, { name: '완료', points: W12 }] });
    expect(values()).toEqual([]);
    const legend = Array.from(container.querySelectorAll('[data-chart-legend]'));
    expect(legend.map((l) => l.textContent)).toEqual(['신규', '완료']);
    expect(legend.map((l) => l.firstElementChild!.className)).toEqual([expect.stringContaining('text-ds-info'), expect.stringContaining('text-ds-done')]);
  });
  it('values that do not fit their column are not drawn at all (never crowded)', async () => {
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { const k = (this as HTMLElement).dataset.m; return k === 'l' ? 29 : k === 'v' ? 40 : 0; } });
    await draw({ type: 'chart', kind: 'bar', labels: M12, series: [{ name: '신규', points: V12 }] });
    expect(values()).toEqual([]);
  });
  it('the table for readers that do not see the picture is unchanged: one row per series, «name value» per cell', async () => {
    await draw({ type: 'chart', kind: 'line', labels: ['1월', '2월'], series: [{ name: '신규', points: [3, 5] }, { name: '완료', points: [2, 4] }] });
    const rows = Array.from(container.querySelectorAll('table.sr-only tr')).map((r) => r.textContent);
    expect(rows).toEqual(['신규1월 32월 5', '완료1월 22월 4']);
    expect(container.querySelector('svg')!.getAttribute('aria-label')).toBe('신규: 3, 5 / 완료: 2, 4');
  });
});

describe('ChartBlockFace — a press or a hover anywhere picks the nearest column', () => {
  const block: ChartBlock = { type: 'chart', kind: 'line', labels: M12, series: [{ name: '신규', points: V12 }, { name: '완료', points: W12 }] };
  it('⭐nothing is picked at first; a press 10 px off a 26 px column\'s centre reads that column\'s name and EVERY series\' value, and the column is marked', async () => {
    await draw(block);
    expect(readout()).toBe('');
    expect(container.querySelector('[data-chart-band]')).toBeNull();
    await ptr('pointerdown', colX(7, 10));
    expect(readout()).toContain('8월');
    expect(readout()).toContain('신규 4');
    expect(readout()).toContain('완료 6');
    expect(container.querySelector('[data-chart-band]')).not.toBeNull();
  });
  it('⭐dragging sideways while pressed carries the pick along; after the finger is up a move does not (a touch has no hover)', async () => {
    await draw(block);
    await ptr('pointerdown', colX(2));
    await ptr('pointermove', colX(8));
    expect(readout()).toContain('9월');
    await ptr('pointerup', colX(8));
    await ptr('pointermove', colX(0));
    expect(readout()).toContain('9월');
  });
  it('⭐a pick past the end of a replaced, shorter chart is no pick (no band past the picture, no blank reading line)', async () => {
    await draw(block);
    await ptr('pointerdown', colX(11));
    expect(readout()).toContain('12월');
    await draw({ type: 'chart', kind: 'bar', labels: ['1월', '2월', '3월'], series: [{ name: '신규', points: [3, 5, 8] }] });
    expect(readout()).toBe('');
    expect(container.querySelector('[data-chart-band]')).toBeNull();
  });
  it('extra points past the last name never draw an empty name', async () => {
    await draw({ type: 'chart', kind: 'bar', labels: ['1월', '2월', '3월'], series: [{ name: '신규', points: Array.from({ length: 24 }, (_, i) => i + 1) }] });
    expect(names().length).toBeGreaterThan(0);
    expect(names().every((t) => t !== '')).toBe(true);
    expect(names()[0]).toBe('1월');
  });
  it('a press past either edge picks the last / the first column', async () => {
    await draw(block);
    await ptr('pointerdown', AREA_W + 30);
    expect(readout()).toContain('12월');
    await ptr('pointerdown', -30);
    expect(readout()).toContain('1월');
  });
});
