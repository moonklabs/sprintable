/**
 * story 5077 — a chat card's CHART names every bar / point and shows its value. Real components (esbuild) in real Chromium with the real Tailwind build, 390 and 1440, light and dark.
 * The rule: the horizontal names sit under their own bar / point (centred), none overlaps another or leaves the picture, the first and the last are always drawn when they are thinned; the values stand above the bars when they fit;
 * a press or a hover anywhere on the picture picks the NEAREST column (a thumb need not hit a 25 px column) and says its name and every series' value; dragging sideways carries the pick along; every text keeps the contrast of 4.5.
 * The pictures go to `~/.sprintable-shared/mirko/5077/shots/`.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import { compile, optimize } from '@tailwindcss/node';
import { layoutStubPlugin } from './support/layout-stubs';
import { tailwindCandidates } from './support/tailwind-candidates';

const req = createRequire(__filename);
const WEB = path.join(__dirname, '..');
const APP = path.join(WEB, 'src', 'app');
const SHOTS = path.join(os.homedir(), '.sprintable-shared', 'mirko', '5077', 'shots');

let built: { js: string; css: string } | null = null;
async function build() {
  if (built) return built;
  const esbuild = req('esbuild') as typeof import('esbuild');
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client'; import { NextIntlClientProvider } from 'next-intl';
        import ko from './messages/ko.json';
        import { BlockCard } from './src/components/chat/blocks/block-card';
        const h = React.createElement;
        const M12 = ['1월','2월','3월','4월','5월','6월','7월','8월','9월','10월','11월','12월'];
        const V12 = [3, 5, 8, 6, 9, 12, 7, 4, 10, 11, 2, 6];
        const W12 = [2, 4, 5, 7, 6, 9, 8, 6, 7, 12, 5, 9];
        const D6 = ['2026-11-24','2026-11-25','2026-11-26','2026-11-27','2026-11-28','2026-11-29'];
        const D24 = Array.from({ length: 24 }, (_, i) => i + '시');
        const cases = {
          bar3: { type: 'chart', kind: 'bar', labels: ['1월','2월','3월'], series: [{ name: '신규', points: [3, 5, 8] }] },
          line3: { type: 'chart', kind: 'line', labels: ['1월','2월','3월'], series: [{ name: '신규', points: [3, 5, 8] }] },
          bar12: { type: 'chart', kind: 'bar', labels: M12, series: [{ name: '신규', points: V12 }] },
          line12x2: { type: 'chart', kind: 'line', labels: M12, series: [{ name: '신규', points: V12 }, { name: '완료', points: W12 }] },
          bar12x3: { type: 'chart', kind: 'bar', labels: M12, series: [{ name: '신규', points: V12 }, { name: '완료', points: W12 }, { name: '보류', points: V12.map((v) => Math.max(1, v - 3)) }] },
          line6long: { type: 'chart', kind: 'line', labels: D6, series: [{ name: '시험 통과 수', points: [1200, 1500, 900, 2100, 1800, 2400] }] },
          bar24: { type: 'chart', kind: 'bar', labels: D24, series: [{ name: '요청', points: D24.map((_, i) => (i * 7) % 11 + 1) }] },
        };
        window.__mountScenes = (w) => {
          const cap = (t) => h('div', { style: { fontSize: '12px', margin: '14px 0 6px' }, className: 'text-ds-ink-3' }, t);
          createRoot(document.getElementById('root')).render(h(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' },
            h('div', { id: 'col', style: { width: w + 'px', padding: '12px', boxSizing: 'border-box' }, className: 'bg-ds-background' },
              Object.keys(cases).map((k) => h('div', { key: k }, cap(k), h('div', { 'data-case': k }, h(BlockCard, { blocks: [cases[k]] })))))));
        };`,
      resolveDir: WEB, loader: 'tsx',
    },
    bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent', jsx: 'automatic',
    tsconfig: path.join(WEB, 'tsconfig.json'),
    define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_APP_URL': '"https://app.sprintable.ai"' },
    plugins: [layoutStubPlugin()],
  });
  const js = out.outputFiles[0]!.text;
  const candidates = tailwindCandidates(js);
  const compiler = await compile(readFileSync(path.join(APP, 'globals.css'), 'utf8'), { base: APP, onDependency: () => {} });
  const css = (optimize as unknown as (c: string, o?: object) => { code: string })(compiler.build(candidates), { minify: false }).code;
  built = { js, css };
  return built;
}

async function open(page: Page, width: number, dark: boolean) {
  const { js, css } = await build();
  await page.setViewportSize({ width: Math.max(width, 320), height: 1200 });
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') {
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${dark ? 'dark' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-ds-background text-ds-ink"><div id="root"></div></body></html>` });
    }
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: [] }) });
  });
  await page.goto('about:blank');
  await page.goto('http://preview.test/');
  await page.addScriptTag({ content: js });
  await page.evaluate((w) => (window as unknown as { __mountScenes: (w: number) => void }).__mountScenes(w), width);
  await page.locator('[data-case="bar24"] [data-chart-label]').first().waitFor();
}

/** every box inside the column stays inside it */
const outside = (page: Page, rootSel: string) => page.evaluate((sel) => {
  const col = (document.querySelector(sel) as HTMLElement).getBoundingClientRect();
  const out: string[] = [];
  for (const el of document.querySelectorAll(`${sel} *`)) {
    const r = (el as HTMLElement).getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) continue;
    if (el.closest('.sr-only, [data-chart-measure]')) continue; // the table for readers (clipped to 1 px) and the hidden measuring row (clipped by its h-0 box) are not drawn
    if (r.right > col.right + 0.5 || r.left < col.left - 0.5) out.push(`${el.tagName.toLowerCase()} ${Math.round(r.left - col.left)}..${Math.round(r.right - col.left)} of ${Math.round(col.width)}`);
  }
  return { out, scroll: [document.documentElement.scrollWidth, document.documentElement.clientWidth] };
}, rootSel);


type Box = { l: number; r: number; t: number; b: number; text: string };
const CASES = ['bar3', 'line3', 'bar12', 'line12x2', 'bar12x3', 'line6long', 'bar24'] as const;

/** the boxes of one kind of part inside a case, in screen pixels */
const boxes = (page: Page, caseName: string, sel: string) => page.evaluate(([c, s]) => Array.from(document.querySelectorAll(`[data-case="${c}"] ${s}`)).map((el) => { const r = (el as HTMLElement).getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, text: el.textContent ?? '' }; }), [caseName, sel] as const) as Promise<Box[]>;
const areaOf = async (page: Page, caseName: string) => (await boxes(page, caseName, '[data-chart-area]'))[0]!;

/** WCAG contrast of a text against the first opaque background above it */
const contrastOf = (page: Page, sel: string) => page.evaluate((s) => {
  const toRgb = (css: string): [number, number, number, number] => { const cv = document.createElement('canvas'); cv.width = cv.height = 1; const cx = cv.getContext('2d')!; cx.clearRect(0, 0, 1, 1); cx.fillStyle = css; cx.fillRect(0, 0, 1, 1); const d = cx.getImageData(0, 0, 1, 1).data; return [d[0]!, d[1]!, d[2]!, d[3]! / 255]; };
  const lum = ([r, g, b]: number[]) => { const f = (v: number) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!); };
  const out: string[] = [];
  for (const el of Array.from(document.querySelectorAll(s))) {
    if (!(el.textContent ?? '').trim()) continue; // a colour dot carries no words
    const fg = toRgb(getComputedStyle(el).color);
    let bg: [number, number, number, number] = [255, 255, 255, 1];
    for (let p: Element | null = el; p; p = p.parentElement) { const c = toRgb(getComputedStyle(p).backgroundColor); if (c[3] > 0.99) { bg = c; break; } }
    const a = lum(fg) + 0.05; const b = lum(bg) + 0.05; const ratio = Math.max(a, b) / Math.min(a, b);
    if (ratio < 4.5) out.push(`${(el.textContent ?? '').slice(0, 12)} ${ratio.toFixed(2)}`);
  }
  return out;
}, sel);

const overlaps = (a: Box, b: Box) => a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5;

for (const width of [390, 1440]) {
  for (const dark of [false, true]) {
    const tag = `${width}-${dark ? 'dark' : 'light'}`;
    test.describe(`chart ${tag}`, () => {
      test.use(width === 390 ? { hasTouch: true, isMobile: true } : {});

      test(`[SID:5077] names under their own bar/point, none overlapping or leaving the picture, values above the bars when they fit, contrast 4.5 (${tag})`, async ({ page }) => {
        mkdirSync(SHOTS, { recursive: true });
        await open(page, width, dark);
        const m = await outside(page, '#col');
        expect(m.out, `running past the column: ${m.out.join(' | ')}`).toEqual([]);
        expect(m.scroll[0], 'no horizontal overflow').toBeLessThanOrEqual(m.scroll[1]);
        for (const c of CASES) {
          const area = await areaOf(page, c);
          const names = await boxes(page, c, '[data-chart-label]');
          expect(names.length, `${c}: names are drawn`).toBeGreaterThan(0);
          for (const nm of names) {
            expect(nm.l, `${c} «${nm.text}» left of the picture`).toBeGreaterThanOrEqual(area.l - 0.5);
            expect(nm.r, `${c} «${nm.text}» right of the picture`).toBeLessThanOrEqual(area.r + 0.5);
          }
          for (let i = 0; i < names.length; i += 1) for (let j = i + 1; j < names.length; j += 1) expect(overlaps(names[i]!, names[j]!), `${c}: «${names[i]!.text}» and «${names[j]!.text}» overlap`).toBe(false);
          const texts = names.map((n) => n.text);
          const first = { bar3: '1월', line3: '1월', bar12: '1월', line12x2: '1월', bar12x3: '1월', line6long: '2026-11-24', bar24: '0시' }[c];
          const last = { bar3: '3월', line3: '3월', bar12: '12월', line12x2: '12월', bar12x3: '12월', line6long: '2026-11-29', bar24: '23시' }[c];
          expect(texts[0], `${c}: the first name is always drawn`).toBe(first);
          expect(texts[texts.length - 1], `${c}: the last name is always drawn`).toBe(last);
          // the values (one series only) stand inside the picture and apart from each other
          const vals = await boxes(page, c, '[data-chart-value]');
          for (const v of vals) { expect(v.l, `${c} value ${v.text}`).toBeGreaterThanOrEqual(area.l - 0.5); expect(v.r, `${c} value ${v.text}`).toBeLessThanOrEqual(area.r + 0.5); expect(v.t, `${c} value ${v.text} above the picture`).toBeGreaterThanOrEqual(area.t - 0.5); }
          // one series with room for its values must have them drawn (a regression that suppresses them must not pass an empty loop)
          const expected = ({ bar3: 3, line3: 3, bar12: 12, line6long: 6 } as Record<string, number>)[c];
          if (expected !== undefined) expect(vals.length, `${c}: the values are drawn`).toBe(expected);
          for (let i = 0; i < vals.length; i += 1) for (let j = i + 1; j < vals.length; j += 1) expect(overlaps(vals[i]!, vals[j]!), `${c}: values ${vals[i]!.text} and ${vals[j]!.text} overlap`).toBe(false);
        }
        // three names, three bars: each name is centred under its own bar, and the three values are drawn (one series, plenty of room)
        const bars = await page.evaluate(() => Array.from(document.querySelectorAll('[data-case="bar3"] svg rect')).map((el) => { const r = (el as SVGElement).getBoundingClientRect(); return (r.left + r.right) / 2; }));
        const n3 = await boxes(page, 'bar3', '[data-chart-label]');
        expect(n3.map((n) => n.text)).toEqual(['1월', '2월', '3월']);
        n3.forEach((n, i) => expect(Math.abs((n.l + n.r) / 2 - bars[i]!), `name ${n.text} is under its bar`).toBeLessThanOrEqual(2));
        const v3 = await boxes(page, 'bar3', '[data-chart-value]');
        expect(v3.map((v) => v.text), 'the values of three bars are drawn').toEqual(['3', '5', '8']);
        // twelve names in a phone's columns are thinned, never crowded
        const n12 = await boxes(page, 'bar12', '[data-chart-label]');
        if (width === 390) expect(n12.length, 'twelve names do not all fit a phone').toBeLessThan(12);
        else expect(n12.length, 'twelve names fit a desktop').toBe(12);
        // the legend pairs each series' name with its colour (two series → two entries) and the table for readers is still there
        expect((await boxes(page, 'line12x2', '[data-chart-legend]')).map((l) => l.text)).toEqual(['신규', '완료']);
        expect(await page.locator('[data-case="line12x2"] table.sr-only td').count()).toBe(24);
        for (const s of ['[data-chart-label]', '[data-chart-value]', '[data-chart-legend]']) expect(await contrastOf(page, `#col ${s}`), `contrast of ${s}`).toEqual([]);
        await page.screenshot({ path: path.join(SHOTS, `chart-all-${tag}.png`), fullPage: true });
        for (const c of CASES) await page.locator(`[data-case="${c}"]`).screenshot({ path: path.join(SHOTS, `chart-${c}-${tag}.png`) });
      });

      test(`[SID:5077] a press anywhere on the picture picks the nearest column, dragging carries it, a hover does the same on a desktop (${tag})`, async ({ page }) => {
        await open(page, width, dark);
        await page.locator('[data-case="line12x2"]').scrollIntoViewIfNeeded();
        const area = await areaOf(page, 'line12x2');
        const colW = (area.r - area.l) / 12;
        const readout = page.locator('[data-case="line12x2"] [data-chart-readout]');
        expect((await readout.textContent())?.trim() ?? '', 'nothing picked at first').toBe('');
        const midY = (area.t + area.b) / 2;
        const pointAt = (col: number, dx = 0) => ({ x: area.l + colW * (col + 0.5) + dx, y: midY });
        if (width === 390) {
          // a thumb 10 px off the column centre (columns are ~25 px) still gets the column it is in; a tap on the empty top margin and one past the right edge pick too
          const p = pointAt(7, 10);
          await page.touchscreen.tap(p.x, p.y);
          await expect(readout).toContainText('8월');
          await expect(readout).toContainText('신규 4');
          await expect(readout).toContainText('완료 6');
          expect(await page.locator('[data-case="line12x2"] [data-chart-band]').count(), 'the picked column is marked').toBe(1);
          await page.touchscreen.tap(area.l + colW * 2.5, area.t + 3);
          await expect(readout).toContainText('3월');
          await page.touchscreen.tap(area.r - 1, midY);
          await expect(readout).toContainText('12월');
          // a finger put down on column 2 and dragged sideways to column 9 (a real touch through the browser's input pipeline): the pick follows, the page is not scrolled sideways, no pointercancel steals the drag
          const cdp = await page.context().newCDPSession(page);
          const sx = page.viewportSize()!.width;
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: pointAt(2).x, y: midY }] });
          for (let step = 1; step <= 7; step += 1) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: pointAt(2).x + ((pointAt(9).x - pointAt(2).x) * step) / 7, y: midY + 2 }] });
          await expect(readout).toContainText('10월');
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          await expect(readout, 'still the dragged-to column after the finger is up').toContainText('10월');
          expect(await page.evaluate(() => document.documentElement.scrollLeft), 'no sideways page scroll').toBe(0);
          expect(sx).toBe(390);
          await page.locator('[data-case="line12x2"]').screenshot({ path: path.join(SHOTS, `chart-dragged-${tag}.png`) });
        } else {
          const p = pointAt(4);
          await page.mouse.move(p.x, p.y);
          await expect(readout).toContainText('5월');
          await expect(readout).toContainText('신규 9');
          await expect(readout).toContainText('완료 6');
          await page.mouse.move(area.l + colW * 9.5, midY);
          await expect(readout).toContainText('10월');
          await page.mouse.move(area.r + 40, midY + 40); // the pointer leaves the picture → nothing is picked
          await expect(readout).toHaveText('');
          // press at column 2 and drag to column 8 → the pick follows, even when the pointer goes above the picture
          await page.mouse.move(pointAt(2).x, midY);
          await page.mouse.down();
          await page.mouse.move(pointAt(8).x, area.t - 30, { steps: 6 });
          await expect(readout).toContainText('9월');
          await page.mouse.up();
        }
        await page.locator('[data-case="line12x2"]').screenshot({ path: path.join(SHOTS, `chart-picked-${tag}.png`) });
        expect(await contrastOf(page, '[data-case="line12x2"] [data-chart-readout] span'), 'contrast of the reading line').toEqual([]);
      });
    });
  }
}
