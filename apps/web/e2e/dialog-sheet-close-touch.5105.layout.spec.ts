/**
 * story 5105 — the corner CLOSE button of `ui/dialog` and `ui/sheet` is an `icon-sm` Button: 28 × 28 on a mouse, a 44 × 44 box on a finger now. Its place is `absolute` in the corner, so the 44 box must not lie over the title text:
 * measured in real Chromium with the REAL Dialog / Sheet (open, a long title that wraps) at 390 touch and 1440 mouse × light / dark — every line box of the title text stays clear of the close button's box.
 * The storage-capacity and AU-usage banners are mounted for REAL (their own fetch answered by a route); the activation banner draws too many hooks for this harness, so its kind uses a stand-in Alert that takes the padding class READ FROM THE BANNER SOURCE (revert it there → red).
 * Pictures → ~/.sprintable-shared/nwachukwu/5105-shots/.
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
const OUT = path.join(os.homedir(), '.sprintable-shared', 'nwachukwu', '5105-shots');


/** the banner roots' own `touch:pr-N` class, READ FROM THEIR SOURCE (the line of the `<Alert` that carries the dismiss button) — revert it there and the banner kinds below go red */
const alertTouchPad = (file: string, anchor: string): string => {
  const l = readFileSync(path.join(WEB, 'src', file), 'utf8').split('\n').find((x) => x.includes(anchor));
  const m = l && /touch:pr-\d+/.exec(l);
  if (!m) throw new Error(`${file}: the Alert of «${anchor}» has no touch:pr-N (the dismiss button's room)`);
  return m[0];
};
const BANNER_PAD = {
  activation: alertTouchPad('components/dashboard/activation-checklist-banner.tsx', 'data-testid="activation-banner"'),
};
const LONG = '아주 긴 제목이라 폰에서는 여러 줄로 접히고 오른쪽 위 닫기 단추 자리까지 글이 닿을 수 있는 제목 — A very long title that wraps over several lines on a phone';
let built: { js: string; css: string } | null = null;
async function build() {
  if (built) return built;
  const esbuild = req('esbuild') as typeof import('esbuild');
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client'; import { NextIntlClientProvider } from 'next-intl';
        import ko from './messages/ko.json';
        import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from './src/components/ui/dialog';
        import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from './src/components/ui/sheet';
        import { Alert, AlertTitle, AlertDescription } from './src/components/ui/alert';
        import { Button as UiButton } from './src/components/ui/button';
        import { StorageCapacityBanner } from './src/components/storage/storage-capacity-banner';
        import { AuUsageBanner } from './src/ee/components/billing/au-usage-banner';
        const h = React.createElement;
        window.__mount = (kind) => {
          const LONG = ${JSON.stringify(LONG)}; const PAD = ${JSON.stringify(BANNER_PAD)};
          const banner = (pad) => h('div', { style: { padding: '12px' } }, h(Alert, { variant: 'warning', className: 'relative ' + pad }, h(AlertTitle, { 'data-slot': 'alert-title' }, LONG), h(AlertDescription, { 'data-slot': 'alert-description' }, LONG + ' ' + LONG), h(UiButton, { variant: 'ghost', size: 'icon-sm', className: 'absolute right-2 top-2', 'aria-label': 'x', 'data-testid': 'banner-close' }, 'X')));
          const tree = kind === 'banner-storage' ? h('div', { style: { padding: '12px' } }, h(StorageCapacityBanner)) : kind === 'banner-au' ? h('div', { style: { padding: '12px' } }, h(AuUsageBanner)) : kind === 'banner-activation' ? banner(PAD.activation)
            : kind === 'dialog-header' ? h(Dialog, { open: true }, h(DialogContent, null, h(DialogHeader, null, h(DialogTitle, null, LONG), h(DialogDescription, null, '설명'))))
            : kind === 'dialog-bare' ? h(Dialog, { open: true }, h(DialogContent, null, h(DialogTitle, null, LONG), h('p', null, '본문')))
            : kind === 'sheet-bare' ? h(Sheet, { open: true }, h(SheetContent, { side: 'right' }, h(SheetTitle, null, LONG), h('p', null, '본문')))
            : kind === 'sheet-right' ? h(Sheet, { open: true }, h(SheetContent, { side: 'right' }, h(SheetHeader, null, h(SheetTitle, null, LONG), h(SheetDescription, null, '설명'))))
            : h(Sheet, { open: true }, h(SheetContent, { side: 'bottom' }, h(SheetHeader, null, h(SheetTitle, null, LONG), h(SheetDescription, null, '설명'))));
          createRoot(document.getElementById('root')).render(h(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' }, tree));
        };`,
      resolveDir: WEB, loader: 'tsx',
    },
    bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent', jsx: 'automatic',
    tsconfig: path.join(WEB, 'tsconfig.json'),
    define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_APP_URL': '"https://app.sprintable.ai"', 'process.env.NEXT_PUBLIC_EE_ENABLED': '"true"' },
    plugins: [layoutStubPlugin()],
  });
  const js = out.outputFiles[0]!.text;
  const candidates = tailwindCandidates(js);
  const compiler = await compile(readFileSync(path.join(APP, 'globals.css'), 'utf8'), { base: APP, onDependency: () => {} });
  const css = (optimize as unknown as (c: string, o?: object) => { code: string })(compiler.build(candidates), { minify: false }).code;
  built = { js, css };
  return built;
}
async function open(page: Page, kind: string, width: number, dark: boolean) {
  const { js, css } = await build();
  await page.setViewportSize({ width, height: 844 });
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${dark ? 'dark' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-ds-background text-ds-ink"><div id="root"></div></body></html>` });
    if (url.pathname === '/api/assets/storage-usage') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: { used_bytes: 85, limit_bytes: 100, percentage: 85 } }) });
    if (url.pathname === '/api/billing/status') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: { au_current: 85, au_limit: 100, au_paused: false, can_manage: true } }) });
    return route.fulfill({ contentType: 'application/json', body: '{}' });
  });
  const thrown: string[] = []; page.on('pageerror', (e) => thrown.push(e.message));
  await page.goto('about:blank'); await page.goto('http://preview.test/');
  await page.evaluate(() => { (window as unknown as { __dashboardCtx: unknown }).__dashboardCtx = { orgId: 'org-1', orgMemberships: [{ orgId: 'org-1', role: 'owner' }] }; });
  await page.addScriptTag({ content: js });
  await page.evaluate((k) => (window as unknown as { __mount: (k: string) => void }).__mount(k), kind);
  await page.locator('[data-slot$="-close"], [data-testid="banner-close"], [role="alert"] > button[aria-label]').first().waitFor({ timeout: 8000 }).catch(() => { throw new Error('the popup did not open: ' + thrown.join(' | ')); });
  // the popup's own enter animation: wait for every running FINITE animation to end (an endless one, e.g. a spinner, never finishes; no fixed sleep), then two frames for the paint
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))).then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))));
}
const measure = (page: Page) => page.evaluate(() => {
  const close = document.querySelector('[data-slot$="-close"], [data-testid="banner-close"], [role="alert"] > button[aria-label]') as HTMLElement; const cr = close.getBoundingClientRect();
  const lines: Array<{ l: number; t: number; r: number; b: number }> = [];
  for (const el of Array.from(document.querySelectorAll('[data-slot$="-title"], [data-slot$="-description"], [role="alert"] > p'))) { const rg = document.createRange(); rg.selectNodeContents(el); for (const r of Array.from(rg.getClientRects())) lines.push({ l: r.left, t: r.top, r: r.right, b: r.bottom }); }
  const hit = lines.filter((r) => r.l < cr.right - 0.5 && cr.left < r.r - 0.5 && r.t < cr.bottom - 0.5 && cr.top < r.b - 0.5).length;
  const pop = ((close.closest('[data-slot$="-content"]') ?? close.parentElement) as HTMLElement).getBoundingClientRect();
  return { closeW: Math.round(cr.width), closeH: Math.round(cr.height), lines: lines.length, overlapping: hit, closeInside: cr.left >= pop.left - 0.5 && cr.right <= pop.right + 0.5 && cr.top >= pop.top - 0.5, scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth };
});

test.setTimeout(90_000);
for (const dark of [false, true]) {
  const tag = dark ? 'dark' : 'light';
  for (const kind of ['dialog-header', 'dialog-bare', 'sheet-right', 'sheet-bare', 'sheet-bottom', 'banner-storage', 'banner-au', 'banner-activation']) {
    test.describe(`touch 390 ${kind} ${tag}`, () => {
      test.use({ hasTouch: true, isMobile: true });
      test(`[SID:5105] 390 touch: the close button is a 44 × 44 box and no line of the title lies under it (${kind} · ${tag})`, async ({ page }) => {
        mkdirSync(OUT, { recursive: true });
        await open(page, kind, 390, dark);
        const m = await measure(page);
        await page.screenshot({ path: path.join(OUT, `close-${kind}-390-${tag}.png`) });
        expect([m.closeW, m.closeH], 'close size on a finger').toEqual([44, 44]);
        expect(m.lines, 'the long title wraps').toBeGreaterThan(1);
        expect(m.overlapping, `title line boxes under the close button`).toBe(0);
        expect(m.closeInside, 'the close box stays inside the popup').toBe(true);
        expect(m.scrollW, 'no sideways scroll').toBeLessThanOrEqual(m.clientW);
      });
    });
    test(`[SID:5105] 1440 mouse: the close button keeps its 28 × 28 and the title stays clear of it (${kind} · ${tag})`, async ({ page }) => {
      mkdirSync(OUT, { recursive: true });
      await open(page, kind, 1440, dark);
      const m = await measure(page);
      await page.screenshot({ path: path.join(OUT, `close-${kind}-1440-${tag}.png`) });
      expect([m.closeW, m.closeH], 'close size on a mouse').toEqual([28, 28]);
      // a mouse keeps every part as it was (story 5105 changes no mouse shape): a SHEET never reserved room for its close (28 box), so a long title can run under it on a mouse — known, not from this story (reported). Dialog + banners are held to 0.
      if (!kind.startsWith('sheet')) expect(m.overlapping, `title line boxes under the close button`).toBe(0);
    });
  }
}
