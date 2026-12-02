/**
 * story 5109 ⓒ — the kanban COLUMN HEADER's icon buttons (WIP-limit pencil · collapse · «＋») are hand-built native `<button className="h-5 w-5 …">` — 20 × 20 on a phone. They are 44 × 44 now (`touch:size-ds-touch`), the header drops its actions under a long title instead of squeezing it (`touch:flex-wrap` · `touch:ml-auto`).
 * The REAL KanbanColumn and KanbanTrustColumn in a real DndContext, inside the board's own 280 px column, at 390 · 360 · 320 touch and 1440 mouse × light / dark: every header press ≥ 44 × 44 · none overlaps another · none leaves its column · the column does not run past its box;
 * a mouse keeps the 20 × 20 buttons on ONE row with the title (nothing wrapped). Pictures → ~/.sprintable-shared/nwachukwu/5109-shots/.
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

let built: { js: string; css: string } | null = null;
async function build() {
  if (built) return built;
  const esbuild = req('esbuild') as typeof import('esbuild');
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client'; import { NextIntlClientProvider } from 'next-intl';
        import ko from './messages/ko.json'; import en from './messages/en.json';
        import { DndContext } from '@dnd-kit/core';
        import { KanbanColumn } from './src/components/kanban/kanban-column';
        import { KanbanTrustColumn } from './src/components/kanban/kanban-trust-column';
        import { PhoneBridgeContext } from './src/components/providers/phone-bridge-context';
        import { phoneCall } from '@/lib/phone-bridge';
        const h = React.createElement;
        const COMMON = { stories: [], epicMap: {}, memberMap: {}, onStoryClick: () => {} };
        const row = (child) => h(DndContext, null, h('div', { id: 'board', style: { display: 'flex', gap: 12, overflowX: 'auto', width: '100%', height: 260 } }, child));
        const SCENES = {
          backlog: () => row(h(KanbanColumn, { ...COMMON, id: 'backlog', label: '아이디어 검토 대기열 — 아주 긴 이름', wipLimit: 5, onWipLimitEdit: () => {}, onCreateStory: () => {} })),
          wipexceeded: () => row(h(KanbanColumn, { ...COMMON, id: 'in-progress', label: '진행 중', wipLimit: 1, wipExceeded: true, onWipLimitEdit: () => {}, onCreateStory: () => {} })),
          done: () => row(h(KanbanColumn, { ...COMMON, id: 'done', label: '완료', wipLimit: 20, totalCount: 128, onWipLimitEdit: () => {}, onToggleCollapse: () => {}, onCreateStory: () => {} })),
          collapsed: () => row(h(KanbanColumn, { ...COMMON, id: 'done', label: '완료', collapsed: true, onToggleCollapse: () => {} })),
          trust: () => row(h(KanbanTrustColumn, { ...COMMON, id: 'queued', label: '대기', locked: false, onCreateStory: () => {} })),
        };
        const pick = (kind) => (SCENES[kind] || SCENES.backlog)();
        window.__mount = (kind, locale) => {
          const root = createRoot(document.getElementById('root'));
          // story #4661: the screens read the phone state from the bridge context — the harness plays the claim's provider
          const wrap = (k) => h(NextIntlClientProvider, { locale, messages: locale === 'en' ? en : ko, timeZone: 'Asia/Seoul' },
            h(PhoneBridgeContext.Provider, { value: { inPhoneApp: !!window.__phone, phoneCall } }, pick(k)));
          root.render(wrap(kind));
        };`,
      resolveDir: WEB, loader: 'tsx',
    },
    bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent', jsx: 'automatic',
    tsconfig: path.join(WEB, 'tsconfig.json'),
    // story #4654: the store target reads the public app address at load — the build inlines it as Next does (production = app.sprintable.ai)
    define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_APP_URL': '"https://app.sprintable.ai"' },
    plugins: [layoutStubPlugin()],
  });
  const js = out.outputFiles[0]!.text;
  // every class the bundle can render — no length cap (PR 4972: a cut Button base string drew the wrong border and ring)
  const candidates = tailwindCandidates(js);
  const compiler = await compile(readFileSync(path.join(APP, 'globals.css'), 'utf8'), { base: APP, onDependency: () => {} });
  const css = (optimize as unknown as (c: string, o?: object) => { code: string })(compiler.build(candidates), { minify: false }).code;
  built = { js, css };
  return built;
}



const OUT = path.join(os.homedir(), '.sprintable-shared', 'nwachukwu', '5109-shots');
const KINDS = ['backlog', 'wipexceeded', 'done', 'collapsed', 'trust'] as const;
const frames = (page: Page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1)))));
const read = (page: Page) => page.evaluate(() => {
  const col = document.querySelector('[data-board-column]') as HTMLElement; const cr = col.getBoundingClientRect();
  const btns = Array.from(col.querySelectorAll('button')).filter((b) => b.getBoundingClientRect().width > 1).map((b) => { const r = b.getBoundingClientRect(); return { n: (b.getAttribute('aria-label') || '').slice(0, 14), l: r.left, t: r.top, r: r.right, b: r.bottom, w: Math.round(r.width), h: Math.round(r.height) }; });
  const h3 = col.querySelector('h3'); const tr = h3 ? h3.getBoundingClientRect() : null;
  const title = col.querySelector('h3 span.truncate, h3') as HTMLElement | null;
  return { col: { l: cr.left, r: cr.right, w: Math.round(cr.width), sw: col.scrollWidth, cw: col.clientWidth }, btns, h3: tr ? { t: tr.top, b: tr.bottom, w: Math.round(tr.width) } : null, titleClipped: title ? title.scrollWidth > title.clientWidth : false, page: [document.documentElement.scrollWidth, document.documentElement.clientWidth] };
});
test.setTimeout(90_000);
for (const dark of [false, true]) {
  const tag = dark ? 'dark' : 'light';
  for (const kind of KINDS) {
    for (const width of [390, 360, 320, 1440]) {
      const touch = width !== 1440;
      test.describe(`column ${kind} ${width} ${tag}`, () => {
        test.use(touch ? { hasTouch: true, isMobile: true } : {});
        test(`[SID:5109] ${width} ${touch ? 'touch' : 'mouse'}: the «${kind}» column header's buttons are ${touch ? '44 × 44, apart, inside the column' : '20 × 20 on one row with the title'} (${tag})`, async ({ page }) => {
          mkdirSync(OUT, { recursive: true });
          const { js, css } = await build();
          await page.setViewportSize({ width, height: 700 });
          await page.unrouteAll();
          await page.route('http://preview.test/**', async (route) => {
            const url = new URL(route.request().url());
            if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${dark ? 'dark' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-background text-foreground"><div id="root" style="padding:12px 12px"></div></body></html>` });
            return route.fulfill({ contentType: 'application/json', body: '{}' });
          });
          const thrown: string[] = []; page.on('pageerror', (e) => thrown.push(e.message));
          await page.goto('about:blank'); await page.goto('http://preview.test/');
          await page.evaluate(() => { (window as unknown as { __phone: boolean }).__phone = true; });
          await page.addScriptTag({ content: js });
          if (!(await page.evaluate(() => typeof (window as unknown as { __mount?: unknown }).__mount === 'function'))) throw new Error(`the bundle did not start: ${thrown.join(' | ')}`);
          await page.evaluate((k) => (window as unknown as { __mount: (k: string, l: string) => void }).__mount(k, 'ko'), kind);
          await page.locator('[data-board-column] button').first().waitFor({ state: 'attached', timeout: 8000 }).catch(() => { throw new Error(`${kind} did not draw: ${thrown.join(' | ')}`); });
          await frames(page);
          const m = await read(page);
          await page.screenshot({ path: path.join(OUT, `column-${kind}-${width}-${tag}.png`) });
          const EXPECT = { backlog: 2, wipexceeded: 2, done: 3, collapsed: 1, trust: 1 }[kind];
          // backlog: pencil + «＋» (no collapse handler); done: pencil + collapse + «＋»
          expect(m.btns.length, `the header drew its icon buttons (${m.btns.map((b) => b.n).join(' | ')})`).toBe(EXPECT);
          if (touch) {
            const small = m.btns.filter((b) => b.w < 43.5 || b.h < 43.5).map((b) => `${b.n} ${b.w}×${b.h}`);
            expect(small, `header buttons under 44 on a phone: ${small.join(' | ')}`).toEqual([]);
            const ov: string[] = [];
            for (let a = 0; a < m.btns.length; a++) for (let b = a + 1; b < m.btns.length; b++) { const p = m.btns[a]!, q = m.btns[b]!; if (p.l < q.r - 0.5 && q.l < p.r - 0.5 && p.t < q.b - 0.5 && q.t < p.b - 0.5) ov.push(`${p.n} × ${q.n}`); }
            expect(ov, 'overlapping header buttons').toEqual([]);
            // inside the column (the collapsed strip is 52 wide: a 44 box fits inside it, padding or not)
            expect(m.btns.filter((b) => b.l < m.col.l - 0.5 || b.r > m.col.r + 0.5).map((b) => b.n), 'header buttons past their column').toEqual([]);
            expect(m.col.sw, 'the column does not run past its own box').toBeLessThanOrEqual(m.col.cw);
            expect(m.page[0], 'no sideways page scroll').toBeLessThanOrEqual(m.page[1]!);
            if (kind !== 'collapsed') expect(Math.max(...m.btns.map((b) => b.r)), 'the header actions sit at the column\'s right end (a wrapped group keeps `touch:ml-auto`)').toBeGreaterThanOrEqual(m.col.r - 14);
            if (kind === 'backlog') expect(m.h3!.w, 'a long title keeps a readable width (the actions wrapped under it instead of squeezing it)').toBeGreaterThanOrEqual(150);
          } else {
            expect(m.btns.map((b) => `${b.w}×${b.h}`), 'a mouse keeps the 20 × 20 buttons').toEqual(m.btns.map(() => '20×20'));
            if (m.h3) expect(m.btns.every((b) => b.t >= m.h3!.t - 12 && b.b <= m.h3!.b + 12), 'a mouse draws the buttons on the title row (nothing wrapped)').toBe(true);
          }
        });
      });
    }
  }
}
