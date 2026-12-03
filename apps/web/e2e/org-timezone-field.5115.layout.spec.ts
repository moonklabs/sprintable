/**
 * [SID:5115] The REAL OrgTimezoneField (settings › organization › time zone) in real Chromium (real globals.css build), 390 · 360 · 320 touch + 1440 mouse × light / dark:
 * the select, «Save» and the «use this browser's zone» press are each a ≥ 44 high press on a phone and do not overlap, nothing scrolls sideways, the offer is there only when this
 * browser's zone differs from the chosen one; a mouse keeps the ds sizes.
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

let built: { js: string; css: string } | null = null;
async function build() {
  if (built) return built;
  const esbuild = req('esbuild') as typeof import('esbuild');
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client'; import { NextIntlClientProvider } from 'next-intl';
        import ko from './messages/ko.json'; import en from './messages/en.json';
        import { OrgTimezoneField } from './src/components/settings/org-timezone-field';
        import { ToastProvider } from './src/components/ui/toast';
        const h = React.createElement;
        window.__mount = (kind, locale) => {
          const root = createRoot(document.getElementById('root'));
          const tz = kind === 'set' || kind === 'readonly' ? 'Asia/Tokyo' : null;
          root.render(h(NextIntlClientProvider, { locale, messages: locale === 'en' ? en : ko, timeZone: 'Asia/Seoul' },
            h(ToastProvider, null, h('div', { style: { padding: 16 } }, h(OrgTimezoneField, { orgId: 'org-1', timezone: tz, canEdit: kind !== 'readonly', onSaved() {} })))));
        };`,
      resolveDir: WEB, loader: 'tsx',
    },
    bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent', jsx: 'automatic',
    tsconfig: path.join(WEB, 'tsconfig.json'),
    // story #4654: the store target reads the public app address at load — the build inlines it as Next does (production = app.sprintable.ai)
    define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_APP_URL': '"https://app.sprintable.ai"' },
    plugins: [{ name: 'nav', setup(b) { b.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'next-navigation-stub', namespace: 'navstub' })); b.onLoad({ filter: /.*/, namespace: 'navstub' }, () => ({ contents: "export const useSearchParams = () => new URLSearchParams(window.location.search); export const useRouter = () => ({ push() {}, replace() {}, back() {}, refresh() {}, prefetch() {} }); export const usePathname = () => '/storage'; export const useParams = () => ({}); export const notFound = () => null; export const redirect = () => null;", loader: 'js' })); } }, layoutStubPlugin()],
  });
  const js = out.outputFiles[0]!.text;
  // every class the bundle can render — no length cap (PR 4972: a cut Button base string drew the wrong border and ring)
  const candidates = tailwindCandidates(js);
  const compiler = await compile(readFileSync(path.join(APP, 'globals.css'), 'utf8'), { base: APP, onDependency: () => {} });
  const css = (optimize as unknown as (c: string, o?: object) => { code: string })(compiler.build(candidates), { minify: false }).code;
  built = { js, css };
  return built;
}

const frames = (page: Page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1)))));
const OUT = path.join(os.homedir(), '.sprintable-shared', 'nwachukwu', '5115-shots');

async function openField(page: Page, kind: string, width: number, dark: boolean) {
  const { js, css } = await build();
  await page.setViewportSize({ width, height: 700 });
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${dark ? 'dark' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-background text-foreground" style="margin:0"><div id="root"></div></body></html>` });
    return route.fulfill({ contentType: 'application/json', body: '{}' });
  });
  const thrown: string[] = []; page.on('pageerror', (e) => thrown.push(e.message));
  await page.goto('about:blank'); await page.goto('http://preview.test/');
  await page.addScriptTag({ content: js });
  await page.evaluate((k) => (window as unknown as { __mount: (k: string, l: string) => void }).__mount(k, 'ko'), kind);
  if (kind !== 'readonly') await page.locator('select').waitFor({ state: 'attached' });
  else await page.getByText('Asia/Tokyo').waitFor({ state: 'attached' });
  await frames(page);
  expect(thrown, 'page errors').toEqual([]);
}
const boxes = (page: Page) => page.evaluate(() => {
  const r = (e: Element) => { const b = e.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom, w: Math.round(b.width), h: Math.round(b.height * 10) / 10 }; };
  const sel = document.querySelector('select'); const btns = Array.from(document.querySelectorAll('button'));
  return { select: sel ? r(sel) : null, buttons: btns.map((b) => ({ name: (b.textContent || '').trim().slice(0, 30), ...r(b) })), page: [document.documentElement.scrollWidth, document.documentElement.clientWidth] };
});
const overlap = (a: { l: number; t: number; r: number; b: number }, b: { l: number; t: number; r: number; b: number }) => a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5;

test.setTimeout(45_000);
for (const dark of [false, true]) {
  const tag = dark ? 'dark' : 'light';
  for (const width of [390, 360, 320]) {
    test.describe(`org timezone field phone ${width} ${tag}`, () => {
      test.use({ hasTouch: true, isMobile: true, timezoneId: 'Asia/Seoul' });
      test(`[SID:5115] ${width} touch: select · Save · «use this browser's zone» are ≥ 44, apart, nothing scrolls sideways (${tag})`, async ({ page }) => {
        mkdirSync(OUT, { recursive: true });
        await openField(page, 'unset', width, dark);
        const m = await boxes(page);
        await page.screenshot({ path: path.join(OUT, `field-${width}-${tag}.png`), fullPage: true });
        expect(m.select, 'the select is drawn').not.toBeNull();
        expect(m.select!.h, 'select height').toBeGreaterThanOrEqual(43.5);
        expect(m.buttons.length, 'Save and the browser-zone offer').toBe(2);
        expect(m.buttons.filter((b) => b.h < 43.5).map((b) => `${b.name} ${b.h}`), 'buttons under 44 on a phone').toEqual([]);
        const all = [m.select!, ...m.buttons];
        for (let a = 0; a < all.length; a++) for (let b = a + 1; b < all.length; b++) expect(overlap(all[a]!, all[b]!), `presses ${a} and ${b} overlap`).toBe(false);
        expect(m.page[0], 'no sideways page scroll').toBeLessThanOrEqual(m.page[1]);
        expect(m.buttons.map((b) => b.name).join('|'), 'the offer names this browser\'s zone').toContain('Asia/Seoul');
      });
    });
  }
  test.describe(`org timezone field mouse 1440 ${tag}`, () => {
    test.use({ timezoneId: 'Asia/Seoul' });
    test(`[SID:5115] 1440 mouse: the ds sizes stay (select 40 · Save 40 · offer 32) and a plain member sees no control (${tag})`, async ({ page }) => {
      await openField(page, 'unset', 1440, dark);
      const m = await boxes(page);
      expect(m.select!.h, 'select keeps its ds height').toBeLessThan(44);
      expect(m.buttons.every((b) => b.h < 44), 'a mouse keeps the ds button heights').toBe(true);
      await openField(page, 'readonly', 1440, dark);
      const r = await boxes(page);
      expect(r.select).toBeNull();
      expect(r.buttons).toHaveLength(0);
    });
  });
}
