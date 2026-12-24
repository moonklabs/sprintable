/**
 * story 5235 — the hairline (ring) of every floating plate and the card that carries one: dropdown menu · its submenu · popover · dialog · command palette · artifact dialog · the standup board card.
 *
 * Each of them is written `shadow-[var(--elev-…)] ring-1 ring-…`. Tailwind joins the shadow and the ring in ONE `box-shadow` list
 * (`var(--tw-ring-shadow), var(--tw-shadow)`). The kit's «no shadow» decision used to be the value `none` for `--elev-overlay` / `--elev-card`; `none` inside a
 * list is not a shadow, so the whole list became invalid at computed-value time and the computed `box-shadow` was `none` — the hairline was gone with the shadow.
 *
 * Also the same defect through the Tailwind scale (`--shadow-lg` / `--shadow-sm` were `none`): the support launcher's keyboard focus ring and a flow-map node's «selected» ring.
 * Measured in real Chromium on the REAL parts (esbuild-bundled — not copied): ui `DropdownMenu` (+ its sub menu) · `Popover` · `Dialog`, opened; and on the CLASS STRINGS
 * of the three hand-made places (each ASSERTED to be in its source below), built with the real Tailwind build of globals.css. Rule (light · dark):
 *   1. the computed `box-shadow` of each carries the hairline: a layer with offset 0 · blur 0 · spread ≥ 1 px and a colour that is not transparent;
 *   2. nothing else is drawn: every other layer has offset 0 · blur 0 (the kit's «shadow 0» stays — no drop shadow comes back).
 * Revert the token (`--elev-overlay` / `--elev-card` back to `none`) or one of the sources and this goes RED.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import { compile, optimize } from '@tailwindcss/node';
import { layoutStubPlugin } from './support/layout-stubs';
import { tailwindCandidates } from './support/tailwind-candidates';

const req = createRequire(__filename);
const WEB = path.join(__dirname, '..');
const APP = path.join(WEB, 'src', 'app');
const src = (p: string) => readFileSync(path.join(WEB, 'src', p), 'utf8');

// the hand-made places: the class strings of their sources (asserted below to be there)
const HAND: Record<string, { cls: string; file: string; pieces: string[]; focus?: boolean }> = {
  'artifact-expand-dialog': { file: 'components/canvas/artifact-expand-dialog.tsx', cls: 'rounded-xl bg-card shadow-[var(--elev-overlay)] ring-1 ring-foreground/10 outline-none', pieces: ['rounded-xl bg-card shadow-[var(--elev-overlay)] ring-1 ring-foreground/10 outline-none'] },
  'command-palette': { file: 'components/command-palette/command-palette.tsx', cls: 'overflow-hidden rounded-xl bg-popover text-popover-foreground shadow-[var(--elev-overlay)] ring-1 ring-proof-line-strong', pieces: ['overflow-hidden rounded-xl bg-popover text-popover-foreground shadow-[var(--elev-overlay)] ring-1 ring-proof-line-strong'] },
  'standup-board-card': { file: 'components/standup/standup-board-card.tsx', cls: 'flex flex-col rounded-xl border border-border bg-card shadow-[var(--elev-card)] ring-1 ring-ds-line-control', pieces: ["'flex flex-col rounded-xl border border-border bg-card shadow-[var(--elev-card)]'", "'ring-1 ring-ds-line-control'"] },
  // the same defect through the Tailwind scale (`--shadow-lg` / `--shadow-sm` were `none` too): a ring beside `shadow-lg` / `shadow-sm` was gone — here the keyboard focus ring of the support launcher and the «selected» ring of a flow-map node
  'support-widget-launcher-focus': { focus: true, file: 'components/support-widget/support-widget-launcher.tsx', cls: 'rounded-full bg-foreground text-background shadow-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2', pieces: ['shadow-lg transition-transform hover:scale-105 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2'] },
  'flow-map-node-selected': { file: 'components/flow/flow-map-canvas.tsx', cls: 'rounded border border-border bg-card shadow-sm ring-2 ring-brand ring-offset-1 ring-offset-background', pieces: ['shadow-sm hover:border-info', "'ring-2 ring-brand ring-offset-1 ring-offset-background'"] },
};
const REAL: Record<string, string> = {
  'dropdown-menu': '[data-slot="dropdown-menu-content"]',
  'dropdown-sub-menu': '[data-slot="dropdown-menu-sub-content"]',
  popover: '[data-slot="popover-content"]',
  dialog: '[data-slot="dialog-content"]',
};

let built: { js: string; css: string } | null = null;
async function build() {
  if (built) return built;
  const esbuild = req('esbuild') as typeof import('esbuild');
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client'; import { NextIntlClientProvider } from 'next-intl';
        import ko from './messages/ko.json';
        import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubTrigger, DropdownMenuSubContent } from '@/components/ui/dropdown-menu';
        import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover';
        import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
        const h = React.createElement;
        const scenes = {
          'dropdown-menu': () => h(DropdownMenu, { defaultOpen: true }, h(DropdownMenuTrigger, null, '열기'), h(DropdownMenuContent, null, h(DropdownMenuItem, null, '하나'), h(DropdownMenuSub, null, h(DropdownMenuSubTrigger, null, '더 보기'), h(DropdownMenuSubContent, null, h(DropdownMenuItem, null, '안쪽'))))),
          popover: () => h(Popover, { defaultOpen: true }, h(PopoverTrigger, null, '열기'), h(PopoverContent, null, '내용')),
          dialog: () => h(Dialog, { defaultOpen: true }, h(DialogContent, null, h(DialogTitle, null, '제목'))),
        };
        let root = null;
        window.__mount = (scene, hand, focus) => {
          if (root) root.unmount();
          const el = document.getElementById('root'); root = createRoot(el);
          const node = hand ? h(focus ? 'button' : 'div', { className: hand, style: { width: 260, height: 120, margin: 60 } }, '내용') : scenes[scene]();
          root.render(h(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' }, node));
        };`,
      resolveDir: WEB, loader: 'tsx',
    },
    bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent', jsx: 'automatic', tsconfig: path.join(WEB, 'tsconfig.json'),
    define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_APP_URL': '"https://app.sprintable.ai"' }, plugins: [layoutStubPlugin()],
  });
  const js = out.outputFiles[0]!.text;
  const compiler = await compile(readFileSync(path.join(APP, 'globals.css'), 'utf8'), { base: APP, onDependency: () => {} });
  const classes = Object.values(HAND).map((x) => x.cls).join(' ');
  const css = (optimize as unknown as (c: string, o?: object) => { code: string })(compiler.build([...tailwindCandidates(js), ...classes.split(/\s+/)]), { minify: false }).code;
  built = { js, css };
  return built;
}

async function open(page: Page, dark: boolean) {
  const { js, css } = await build();
  await page.setViewportSize({ width: 900, height: 600 });
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${dark ? 'dark' : ''}"><head><meta charset="utf-8"><style>${css}</style></head><body class="bg-background text-foreground"><div id="root"></div></body></html>` });
    return route.fulfill({ status: 404, body: '{}' });
  });
  await page.goto('about:blank'); await page.goto('http://preview.test/');
  await page.addScriptTag({ content: js });
}

/** the computed `box-shadow` of the element, split into its layers (a comma inside a colour function is not a layer border) */
const READ = (sel: string) => {
  const el = document.querySelector(sel) as HTMLElement | null;
  return el ? getComputedStyle(el).boxShadow : null;
};
function layers(boxShadow: string): { x: number; y: number; blur: number; spread: number; transparent: boolean }[] {
  if (boxShadow === 'none') return [];
  const parts: string[] = []; let depth = 0; let cur = '';
  for (const ch of boxShadow) {
    if (ch === '(') depth++; if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; } else cur += ch;
  }
  parts.push(cur.trim());
  return parts.map((p) => {
    const colour = p.match(/(?:rgba?|color|oklab|oklch|lab|lch|hsla?)\([^)]*\)/)?.[0] ?? '';
    const nums = (p.replace(colour, '').match(/-?\d+(?:\.\d+)?px/g) ?? []).map((n) => parseFloat(n));
    const alpha = colour.match(/(?:,|\/)\s*([\d.]+%?)\s*\)$/)?.[1];
    // the computed value is serialized by the browser (rgb · rgba · color(srgb … / a)); the keyword forms are handled too, so a transparent layer is never counted as a ring
    const transparent = /(^|\s)transparent(\s|$)/i.test(p) || (alpha !== undefined && parseFloat(alpha) === 0);
    return { x: nums[0] ?? 0, y: nums[1] ?? 0, blur: nums[2] ?? 0, spread: nums[3] ?? 0, transparent };
  });
}
/** the rule: the hairline is there, and nothing else is drawn */
function judge(boxShadow: string | null) {
  if (boxShadow === null) return 'not found';
  const ls = layers(boxShadow);
  const ring = ls.filter((l) => l.x === 0 && l.y === 0 && l.blur === 0 && l.spread >= 1 && !l.transparent);
  const drawn = ls.filter((l) => !l.transparent && (l.x !== 0 || l.y !== 0 || l.blur !== 0));
  if (ring.length === 0) return `no hairline: box-shadow = ${boxShadow}`;
  if (drawn.length > 0) return `a drop shadow is drawn: box-shadow = ${boxShadow}`;
  return 'ok';
}

test.setTimeout(120_000);
test('[SID:5235] the sources hold the class strings the hand-made scenes use (revert a source and this goes RED)', () => {
  for (const [name, x] of Object.entries(HAND)) for (const piece of x.pieces) expect(src(x.file), name).toContain(piece);
});
test('[SID:5235] the judge itself: a ring with a real shadow is refused, no ring is refused, a ring with a transparent zero shadow is accepted', () => {
  expect(judge('none')).toMatch(/no hairline/);
  expect(judge('rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgb(10, 10, 10) 0px 0px 0px 1px')).toBe('ok');
  expect(judge('rgb(10, 10, 10) 0px 0px 0px 1px, rgba(0, 0, 0, 0.2) 0px 4px 8px 0px')).toMatch(/drop shadow/);
  expect(judge('transparent 0px 0px 0px 1px')).toMatch(/no hairline/);
  expect(judge('color(srgb 0 0 0 / 0) 0px 0px 0px 1px')).toMatch(/no hairline/);
  expect(judge('rgba(0, 0, 0, 0) 0px 0px 0px 0px, color(srgb 0.2 0.2 0.2 / 0.9) 0px 0px 0px 1px')).toBe('ok');
  expect(judge(null)).toBe('not found');
});

for (const dark of [false, true]) {
  const tag = dark ? 'dark' : 'light';
  test(`[SID:5235] the real parts carry the hairline and no shadow (${tag})`, async ({ page }) => {
    await open(page, dark);
    const bad: string[] = [];
    for (const [scene, sel] of Object.entries(REAL)) {
      await page.evaluate((s) => (window as unknown as { __mount: (s: string) => void }).__mount(s), scene === 'dropdown-sub-menu' ? 'dropdown-menu' : scene);
      if (scene === 'dropdown-sub-menu') {
        await page.waitForSelector(REAL['dropdown-menu']!, { timeout: 10000 });
        await page.getByText('더 보기').hover();
        await page.getByText('더 보기').click();
      }
      await page.waitForSelector(sel, { timeout: 10000 });
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1)))));
      const verdict = judge(await page.evaluate(READ, sel));
      if (verdict !== 'ok') bad.push(`${scene} (${tag}): ${verdict}`);
    }
    expect(bad).toEqual([]);
  });
  test(`[SID:5235] the hand-made places carry the hairline and no shadow (${tag})`, async ({ page }) => {
    await open(page, dark);
    const bad: string[] = [];
    for (const [name, x] of Object.entries(HAND)) {
      await page.evaluate(([s, c, f]) => (window as unknown as { __mount: (s: string, c: string, f: boolean) => void }).__mount(s as string, c as string, f === '1'), [name, x.cls, x.focus ? '1' : '0']);
      const tag2 = x.focus ? 'button' : 'div';
      await page.waitForSelector(`#root > ${tag2}`, { timeout: 10000 });
      if (x.focus) await page.keyboard.press('Tab'); // the keyboard puts the focus ring on (:focus-visible)
      const verdict = judge(await page.evaluate(READ, `#root > ${tag2}`));
      if (verdict !== 'ok') bad.push(`${name} (${tag}): ${verdict}`);
    }
    expect(bad).toEqual([]);
  });
}
