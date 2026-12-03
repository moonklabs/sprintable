/**
 * story 5099 — the old `ui/button` carries NO press floor for every pointer any more: default · lg = `h-ds-control touch:min-h-ds-touch touch:min-w-ds-touch` (mouse 40 · finger 44) · icon · icon-lg = `size-ds-control touch:size-ds-touch` (mouse 40 × 40 · finger 44 × 44) — the same values as the ds Button;
 * xs · sm · icon-xs · icon-sm are the dense sizes: they stay as they were on a MOUSE (24 · 28 · 24 · 28) and, since story 5105, are a real 44 box on a FINGER too (`touch:min-h/min-w-ds-touch` · `touch:size-ds-touch`). Measured in real Chromium with the REAL component and the real Tailwind build of globals.css, 390 touch · 1440 mouse × light · dark.
 * Also pinned: a caller's own height still wins over the size (`className="h-8"` → 32 on a mouse, the finger floor stays) — tailwind-merge knows the ds spacing names — and `buttonVariants()` on an anchor (verify-email's «앱으로 돌아가기» shape) is no longer 44 on a mouse.
 * The pictures go to `~/.sprintable-shared/nwachukwu/5099-shots/`.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
const OUT = path.join(os.homedir(), '.sprintable-shared', 'nwachukwu', '5099-shots');


let built: { js: string; css: string } | null = null;
async function build() {
  if (built) return built;
  const esbuild = req('esbuild') as typeof import('esbuild');
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client'; import { NextIntlClientProvider } from 'next-intl';
        import ko from './messages/ko.json';
        import { Button as UiButton, buttonVariants } from './src/components/ui/button';
        import { Button as DsButton } from './src/components/ds/button';
        const h = React.createElement;
        const SIZES = ['default', 'lg', 'xs', 'sm'];
        const ICONS = ['icon', 'icon-lg', 'icon-xs', 'icon-sm'];
        window.__mount = () => {
          createRoot(document.getElementById('root')).render(h(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' },
            h('div', { id: 'list', style: { padding: '12px 16px', display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'flex-start', maxWidth: 700 }, className: 'bg-ds-background' },
              ...SIZES.map((z) => h(UiButton, { key: 'u' + z, size: z, variant: 'outline', 'data-site': 'ui ' + z }, '저장')),
              ...ICONS.map((z) => h(UiButton, { key: 'i' + z, size: z, variant: 'outline', 'data-site': 'ui ' + z, 'aria-label': 'x' }, h('span', { 'aria-hidden': true }, '★'))),
              h(UiButton, { 'data-site': 'ui default + h-8', className: 'h-8', variant: 'outline' }, '낮게'),
              h(UiButton, { 'data-site': 'ui sm + h-9', size: 'sm', className: 'h-9', variant: 'outline' }, '높게'),
              h(UiButton, { 'data-site': 'ui sm short', size: 'sm', variant: 'outline' }, '가'),
              h(UiButton, { 'data-site': 'ui xs short', size: 'xs', variant: 'outline' }, '가'),
              h(UiButton, { 'data-site': 'ui default short', variant: 'outline' }, '가'),
              h(UiButton, { 'data-site': 'ui lg short', size: 'lg', variant: 'outline' }, '가'),
              h('a', { 'data-site': 'buttonVariants anchor', href: '#', className: buttonVariants({ variant: 'outline' }) + ' w-full' }, '앱으로 돌아가기'),
              h(DsButton, { 'data-site': 'ds md', variant: 'secondary' }, '저장'))));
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
  await page.setViewportSize({ width, height: 2600 });
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${dark ? 'dark' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-ds-background"><div id="root"></div></body></html>` });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: [] }) });
  });
  page.on('pageerror', (e) => console.log('PAGEERROR', String(e).slice(0, 300)));
  await page.goto('about:blank'); await page.goto('http://preview.test/');
  await page.addScriptTag({ content: js });
  await page.evaluate(() => (window as unknown as { __mount: () => void }).__mount());
  await page.locator('#list').waitFor({ timeout: 8000 });
}

const read = (page: Page, id: string) => page.locator(`[data-site="${id}"]`).first().evaluate((e) => { const b = (e as HTMLElement).getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height), minH: parseFloat(getComputedStyle(e).minHeight) || 0 }; });
const FLOOR = ['ui default', 'ui lg'];
const ICON_FLOOR = ['ui icon', 'ui icon-lg'];
const DENSE: Array<[string, number]> = [['ui xs', 24], ['ui sm', 28], ['ui icon-xs', 24], ['ui icon-sm', 28]]; // (the MOUSE heights; on a finger every one is a 44 box — story 5105)
const DENSE_TEXT = ['ui xs', 'ui sm'];
const DENSE_ICON = ['ui icon-xs', 'ui icon-sm'];

test.setTimeout(90_000);
for (const dark of [false, true]) {
  const tag = dark ? 'dark' : 'light';
  test.describe(`5099 phone 390 touch ${tag}`, () => {
    test.use({ hasTouch: true, isMobile: true });
    test(`[SID:5099] default · lg · icon · icon-lg are real 44 boxes on a finger; the dense sizes are 44 boxes on a finger too and the caller's height is as it was (${tag})`, async ({ page }) => {
      mkdirSync(OUT, { recursive: true });
      await open(page, 390, dark);
      for (const id of FLOOR) { const r = await read(page, id); expect(r.minH, `${id} min-height`).toBe(44); expect(r.h, `${id} height`).toBeGreaterThanOrEqual(44); expect(r.w, `${id} width`).toBeGreaterThanOrEqual(44); }
      for (const id of ICON_FLOOR) { const r = await read(page, id); expect([r.w, r.h], `${id} size`).toEqual([44, 44]); }
      // (a one-character label is narrower than 44 by itself — only the finger's `touch:min-w-ds-touch` makes the press 44 wide)
      for (const id of ['ui default short', 'ui lg short']) { const r = await read(page, id); expect(r.w, `${id} width on a finger`).toBeGreaterThanOrEqual(44); expect(r.h, `${id} height on a finger`).toBeGreaterThanOrEqual(44); }
      // story 5105: the dense sizes are a 44 press on a finger too — text sizes min-height 44 (≥ 44 wide: a one-character label is lifted by `touch:min-w`), icon sizes exactly 44 × 44
      for (const id of DENSE_TEXT) { const r = await read(page, id); expect(r.minH, `${id} min-height`).toBe(44); expect(r.h, `${id} height`).toBeGreaterThanOrEqual(44); expect(r.w, `${id} width`).toBeGreaterThanOrEqual(44); }
      for (const id of DENSE_ICON) { const r = await read(page, id); expect([r.w, r.h], `${id} size`).toEqual([44, 44]); }
      for (const id of ['ui sm short', 'ui xs short']) { const r = await read(page, id); expect(r.w, `${id} width on a finger`).toBeGreaterThanOrEqual(44); expect(r.h, `${id} height on a finger`).toBeGreaterThanOrEqual(44); }
      const hi = await read(page, 'ui default + h-8'); expect(hi.minH, 'caller height: the finger floor stays').toBe(44);
      const sh = await read(page, 'ui sm + h-9'); expect(sh.minH, 'a small size with a caller height: the finger floor stays').toBe(44); expect(sh.h, 'a small size with a caller height on a finger').toBeGreaterThanOrEqual(44);
      const a = await read(page, 'buttonVariants anchor'); expect(a.minH, 'buttonVariants anchor min-height on a finger').toBe(44);
      await page.locator('#list').screenshot({ path: path.join(OUT, `ui-button-390-${tag}.png`) });
    });
  });
  test.describe(`5099 mouse 1440 ${tag}`, () => {
    test(`[SID:5099] no ui Button has a 44 floor on a mouse: default · lg = 40 · icon · icon-lg = 40 × 40 · the dense sizes are as they were (${tag})`, async ({ page }) => {
      mkdirSync(OUT, { recursive: true });
      await open(page, 1440, dark);
      for (const id of FLOOR) { const r = await read(page, id); expect(r.minH, `${id} min-height`).not.toBe(44); expect(r.h, `${id} height`).toBe(40); }
      for (const id of ICON_FLOOR) { const r = await read(page, id); expect([r.w, r.h], `${id} size`).toEqual([40, 40]); }
      for (const [id, h] of DENSE) { const r = await read(page, id); expect(r.h, `${id} height`).toBe(h); expect(r.minH, `${id} min-height on a mouse`).not.toBe(44); }
      const hi = await read(page, 'ui default + h-8'); expect(hi.h, 'a caller\'s own height still wins over the size').toBe(32);
      const sh = await read(page, 'ui sm + h-9'); expect(sh.h, 'a small size: the caller\'s own height wins on a mouse').toBe(36);
      const a = await read(page, 'buttonVariants anchor'); expect(a.minH, 'buttonVariants anchor min-height on a mouse').not.toBe(44); expect(a.h, 'buttonVariants anchor height').toBe(40);
      const ds = await read(page, 'ds md'); expect(ds.h, 'the ds Button (the value the ui Button now follows)').toBe(40);
      await page.locator('#list').screenshot({ path: path.join(OUT, `ui-button-1440-${tag}.png`) });
    });
  });
}
