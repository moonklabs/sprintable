/**
 * story 5105 — `ui/input` (the old Input, 91 uses) is the desktop control height on a MOUSE (`h-ds-control` 40 — a caller's own height still wins) and a 44 box on a FINGER (`touch:h-ds-touch`), the text 16 px on a phone (iOS zoom rule).
 * Real Chromium, real Tailwind build of globals.css, the REAL component: default · a caller `h-8` · `h-7` · `h-10` · `h-auto py-3` (the 39 padding-built inputs: 46–50 → 44 on a finger) · number · date · datetime-local · search; 390 touch · 1440 mouse × light / dark.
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
const OUT = path.join(os.homedir(), '.sprintable-shared', 'nwachukwu', '5105-shots');



const CASES: Array<{ id: string; type?: string; cls?: string; mouse: number; label: string }> = [
  { id: 'default', mouse: 40, label: 'default' },
  { id: 'h-8', cls: 'h-8', mouse: 32, label: 'caller h-8 (a toolbar / filter box)' },
  { id: 'h-7', cls: 'h-7', mouse: 28, label: 'caller h-7' },
  { id: 'h-10', cls: 'h-10', mouse: 40, label: 'caller h-10' },
  { id: 'h-auto py-3', cls: 'h-auto px-4 py-3', mouse: 50, label: 'caller h-auto + py-3 (padding-built)' },
  { id: 'number', type: 'number', mouse: 40, label: 'type number' },
  { id: 'date', type: 'date', mouse: 40, label: 'type date' },
  { id: 'datetime-local', type: 'datetime-local', mouse: 40, label: 'type datetime-local' },
  { id: 'search', type: 'search', mouse: 40, label: 'type search' },
];
let built: { js: string; css: string } | null = null;
async function build() {
  if (built) return built;
  const esbuild = req('esbuild') as typeof import('esbuild');
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client';
        import { Input as UiInput } from './src/components/ui/input';
        const h = React.createElement;
        const CASES = ${JSON.stringify(CASES)};
        window.__mount = () => {
          createRoot(document.getElementById('root')).render(h('div', { id: 'list', style: { padding: '12px 16px', width: '100%', maxWidth: 420 }, className: 'bg-ds-background text-ds-ink' },
            ...CASES.map((c) => h('div', { key: c.id, style: { margin: '8px 0' } }, h(UiInput, { 'data-key': c.id, type: c.type || 'text', placeholder: c.label, className: c.cls })))));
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
  await page.setViewportSize({ width, height: 1400 });
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${dark ? 'dark' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-ds-background text-ds-ink"><div id="root"></div></body></html>` });
    return route.fulfill({ contentType: 'application/json', body: '{}' });
  });
  page.on('pageerror', (e) => console.log('PAGEERROR', String(e).slice(0, 300)));
  await page.goto('about:blank'); await page.goto('http://preview.test/');
  await page.addScriptTag({ content: js });
  await page.evaluate(() => (window as unknown as { __mount: () => void }).__mount());
  await page.locator('#list').waitFor({ timeout: 8000 });
}
const measure = (page: Page) => page.evaluate(() => Object.fromEntries(Array.from(document.querySelectorAll('[data-key]')).map((e) => { const el = e as HTMLElement; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return [el.getAttribute('data-key')!, { h: Math.round(r.height * 10) / 10, fs: parseFloat(cs.fontSize), minH: parseFloat(cs.minHeight) || 0 }]; }))) as Promise<Record<string, { h: number; fs: number; minH: number }>>;

test.setTimeout(90_000);
for (const dark of [false, true]) {
  const tag = dark ? 'dark' : 'light';
  test.describe(`touch 390 ${tag}`, () => {
    test.use({ hasTouch: true, isMobile: true });
    test(`[SID:5105] 390 touch: every ui/input is a 44 box — a caller height or h-auto does not shrink it · the text is 16 px (${tag})`, async ({ page }) => {
      mkdirSync(OUT, { recursive: true });
      await open(page, 390, dark);
      const m = await measure(page);
      await page.locator('#list').screenshot({ path: path.join(OUT, `input-390-${tag}.png`) });
      const wrong: string[] = [];
      for (const c of CASES) { const r = m[c.id]!; if (Math.abs(r.h - 44) > 0.6) wrong.push(`${c.label}: ${r.h} high on a finger`); if (r.fs !== 16) wrong.push(`${c.label}: text ${r.fs}px on a phone`); }
      expect(wrong, wrong.join('\n')).toEqual([]);
    });
  });
  test(`[SID:5105] 1440 mouse: ui/input keeps the desktop control height 40 — a caller's own height still wins (h-8 → 32 · h-7 → 28 · h-auto → its padding) (${tag})`, async ({ page }) => {
    mkdirSync(OUT, { recursive: true });
    await open(page, 1440, dark);
    const m = await measure(page);
    await page.locator('#list').screenshot({ path: path.join(OUT, `input-1440-${tag}.png`) });
    const wrong: string[] = [];
    for (const c of CASES) { const r = m[c.id]!; if (c.id !== 'h-auto py-3' && Math.abs(r.h - c.mouse) > 0.6) wrong.push(`${c.label}: ${r.h} high on a mouse (expected ${c.mouse})`); if (Math.round(r.minH) === 44) wrong.push(`${c.label}: a 44 min-height on a mouse`); }
    const auto = m['h-auto py-3']!; if (auto.h <= 40 || auto.h >= 56) wrong.push(`h-auto py-3: ${auto.h} on a mouse — expected its padding-built height (~46–50)`);
    expect(wrong, wrong.join('\n')).toEqual([]);
  });
}
