/**
 * story 5096 — the press floor of the canvas · storage · card-template-builder screens is the PHONE's (`touch:`); a mouse gets the desktop density (the 12 places of the 5094 guard's frozen list).
 * Measured in real Chromium with the real Tailwind build of globals.css. REAL parts where a part is mountable alone (ArtifactContextRow's two links · LeafEditor's multiline field · the card-template PaletteItem); the other places are the class string READ OUT OF
 * THE SOURCE LINE (a whole screen needs its data layer) put on the same kind of element with stand-in content — so the computed min-height is the source's own, and the drawn size is the stand-in's.
 * PO ruling (12-02): (가) places whose own height is their look (small links · a toggle · a drawer button · a summary · the palette Button) = `min-h-ds-control touch:min-h-ds-touch` → mouse 40 · phone 44; (나) places already ≥ 44 on a mouse = `touch:min-h-ds-touch` only (nothing changes on screen);
 * the detail-view back link is 31 px wide on a phone → `touch:min-w-ds-touch` as well (a phone press is 44 × 44).
 * Judgement: 390 touch → every place min-height 44 and ≥ 44 high (the back link ≥ 44 wide) · 1440 and 900 mouse (900 = under `lg`, where the three `lg:hidden` places are drawn) → no place has min-height 44; (가) places are 40 high · light and dark.
 * The pictures go to `~/.sprintable-shared/nwachukwu/5096-shots/`.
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
const OUT = path.join(os.homedir(), '.sprintable-shared', 'nwachukwu', '5096-shots');

const classAt = (file: string, line: number): string => {
  const text = readFileSync(path.join(WEB, 'src', 'components', file), 'utf8').split('\n')[line - 1] ?? '';
  // (THIS source line only — a neighbour's class string must never stand in for it; the string may carry the floor prefixed or, in a mutant, bare)
  const m = /(["'`])([^"'`]*(?<![\w-])(?:touch:)?min-h-ds-touch(?![\w-])[^"'`]*)\1/.exec(text);
  if (!m) throw new Error(`no class string with the floor on ${file}:${line}`);
  return m[2]!;
};

/** `ctl` = the place's own height is its look → mouse 40 · `only` = already ≥ 44 on a mouse → the `touch:` floor changes nothing there */
interface Stand { id: string; file: string; line: number; kind: 'a' | 'button' | 'summary' | 'Button' | 'div'; text: string; sub?: string; mode: 'ctl' | 'only'; minW?: boolean }
const STANDS: Stand[] = [
  { id: 'S3 artifact-detail-view:177 back link «산출물»', file: 'canvas/artifact-detail-view.tsx', line: 177, kind: 'a', text: '산출물', mode: 'ctl', minW: true },
  { id: 'S4 artifact-gallery-view:144 thumbnail button', file: 'canvas/artifact-gallery-view.tsx', line: 144, kind: 'button', text: '', sub: 'thumb', mode: 'only' },
  { id: 'S5 artifact-gallery-view:157 card title link', file: 'canvas/artifact-gallery-view.tsx', line: 157, kind: 'a', text: '', sub: 'title', mode: 'only' },
  { id: 'S6 artifact-version-rail:107 description toggle (column layout)', file: 'canvas/artifact-version-rail.tsx', line: 107, kind: 'button', text: '설명 보기', mode: 'ctl' },
  { id: 'S7 storage-asset-grid:61 asset card', file: 'storage/storage-asset-grid.tsx', line: 61, kind: 'button', text: '', sub: 'asset', mode: 'only' },
  { id: 'S8 storage-view:426 folder drawer trigger (lg:hidden)', file: 'storage/storage-view.tsx', line: 426, kind: 'Button', text: '전체 파일', mode: 'ctl' },
  { id: 'S9 card-template-builder:731 «블록 추가» summary (lg:hidden)', file: 'organization/card-template-builder.tsx', line: 731, kind: 'summary', text: '블록 추가', mode: 'ctl' },
  { id: 'S10 card-template-builder:733 palette Button (lg:hidden)', file: 'organization/card-template-builder.tsx', line: 733, kind: 'Button', text: '', sub: 'palette', mode: 'ctl' },
];

let built: { js: string; css: string } | null = null;
async function build() {
  if (built) return built;
  const esbuild = req('esbuild') as typeof import('esbuild');
  const standData = STANDS.map((s) => ({ ...s, cls: classAt(s.file, s.line) }));
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client'; import { NextIntlClientProvider } from 'next-intl';
        import { DndContext } from '@dnd-kit/core';
        import ko from './messages/ko.json';
        import { Button } from './src/components/ds/button';
        import { ArtifactContextRow } from './src/components/canvas/artifact-context-row';
        import { LeafEditor } from './src/components/organization/leaf-editor';
        import { PaletteItem } from './src/components/organization/block-canvas';
        const STANDS = ${JSON.stringify(standData)};
        const h = React.createElement;
        function Stand({ s }) {
          const common = { 'data-site': s.id, className: s.cls };
          const inner = s.sub === 'thumb' ? h('div', { style: { aspectRatio: '8/5', width: '100%', background: '#ccc', borderRadius: 6 } })
            : s.sub === 'title' ? [h('span', { key: 't', className: 'min-w-0 truncate text-ds-body font-semibold text-ds-ink' }, '분기 보고 대시보드'), h('span', { key: 'c', className: 'flex flex-wrap items-center gap-1.5' }, h('span', { className: 'text-ds-small' }, 'v3'))]
            : s.sub === 'asset' ? [h('div', { key: 'w', className: 'grid h-28 place-items-center' }, h('span', { className: 'grid size-12 place-items-center' }, 'F')), h('div', { key: 'm', className: 'flex flex-col gap-1.5 p-2.5' }, h('div', { className: 'truncate text-ds-body font-semibold text-ds-ink' }, 'report.pdf'), h('div', { className: 'text-ds-small text-ds-ink-3' }, '1.2 MB'))]
            : s.sub === 'palette' ? [h('span', { key: 'i', className: 'shrink-0' }, '■'), '블록 이름']
            : s.text;
          if (s.kind === 'Button') return h(Button, { variant: 'secondary', ...common }, inner);
          if (s.kind === 'summary') return h('details', { open: true }, h('summary', common, inner));
          return h(s.kind, { ...common, ...(s.kind === 'a' ? { href: '#' } : s.kind === 'button' ? { type: 'button' } : {}) }, inner);
        }
        window.__mount = () => {
          createRoot(document.getElementById('root')).render(h(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' },
            h('div', { id: 'list', style: { padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: '12px', maxWidth: 560 }, className: 'bg-ds-background' },
              h('div', { 'data-real': 'R1/R2 artifact-context-row:23 + :32 (REAL part)' }, h(ArtifactContextRow, { backTo: { roomId: 'r1', messageId: 'm1' }, parent: { kind: 'story', id: 's1', title: '결제 화면 정리' } })),
              h('div', { 'data-real': 'R3 leaf-editor:25 multiline Textarea (REAL part)', id: 'real-leaf' }, h(LeafEditor, { leaf: [{ t: '안녕하세요' }], onChange: () => {}, variables: [], label: '본문', multiline: true, word: 'x' })),
              h('div', { 'data-real': 'R4 block-canvas:38 PaletteItem (REAL part)', id: 'real-palette' }, h(DndContext, null, h(PaletteItem, { dragId: 'p1', label: '제목', hint: '한 줄 안내', icon: 'title', onAdd: () => {} }))),
              ...STANDS.map((s) => h('div', { key: s.id, style: { maxWidth: 360 } }, h(Stand, { s }))))));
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

const REAL: Array<{ name: string; sel: string; mode: 'ctl' | 'only' }> = [
  { name: 'R1 artifact-context-row:23 back link (REAL)', sel: '[data-testid="artifact-back-to-chat"]', mode: 'ctl' },
  { name: 'R2 artifact-context-row:32 parent link (REAL)', sel: '[data-testid="artifact-parent-link"]', mode: 'ctl' },
  { name: 'R3 leaf-editor:25 multiline Textarea (REAL)', sel: '#real-leaf textarea', mode: 'only' },
  { name: 'R4 block-canvas:38 PaletteItem (REAL)', sel: '#real-palette button', mode: 'only' },
];
const PLACES = [...REAL.map((r) => ({ name: r.name, sel: r.sel, mode: r.mode, minW: false })), ...STANDS.map((x) => ({ name: x.id + ' (class from source)', sel: `[data-site="${x.id}"]`, mode: x.mode, minW: !!x.minW }))];
const read = (page: Page, sel: string) => page.locator(sel).first().evaluate((e) => { const b = (e as HTMLElement).getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height), minH: parseFloat(getComputedStyle(e).minHeight) || 0 }; });

test.setTimeout(90_000);
test('the three `lg:hidden` places really sit inside an `lg:hidden` wrapper in the source (so the 900 px mouse run is the width they are drawn at)', () => {
  const wrapped = (file: string, line: number) => readFileSync(path.join(WEB, 'src', 'components', file), 'utf8').split('\n').slice(Math.max(0, line - 8), line).some((l) => /\blg:hidden\b/.test(l));
  for (const x of STANDS.filter((x) => /lg:hidden/.test(x.id))) expect(wrapped(x.file, x.line), `${x.id} is inside an lg:hidden wrapper`).toBe(true);
});
test('12 places are measured (the nine files that left the 5094 guard\'s frozen list)', () => { expect(PLACES.length).toBe(12); });
for (const dark of [false, true]) {
  const tag = dark ? 'dark' : 'light';
  test.describe(`5096 phone 390 touch ${tag}`, () => {
    test.use({ hasTouch: true, isMobile: true });
    test(`[SID:5096] every place is a real 44 box on a phone (${tag})`, async ({ page }) => {
      mkdirSync(OUT, { recursive: true });
      await open(page, 390, dark);
      for (const p of PLACES) {
        const r = await read(page, p.sel);
        expect(r.minH, `${p.name} min-height`).toBe(44);
        expect(r.h, `${p.name} height`).toBeGreaterThanOrEqual(44);
        if (p.minW) expect(r.w, `${p.name} width`).toBeGreaterThanOrEqual(44);
      }
      await page.locator('#list').screenshot({ path: path.join(OUT, `places-390-${tag}.png`) });
    });
  });
  for (const width of [1440, 900]) {
    test.describe(`5096 mouse ${width} ${tag}`, () => {
      test(`[SID:5096] no place carries a 44 floor on a mouse; the own-height places are the desktop control height (${tag})`, async ({ page }) => {
        mkdirSync(OUT, { recursive: true });
        await open(page, width, dark);
        for (const p of PLACES) {
          const r = await read(page, p.sel);
          expect(r.minH, `${p.name} min-height`).not.toBe(44);
          if (p.mode === 'ctl') { expect(r.minH, `${p.name} min-height`).toBe(40); expect(r.h, `${p.name} height`).toBe(40); }
          // (the premise of the `touch:`-only places: they are ≥ 44 high on a mouse WITHOUT the floor — the real parts R3 · R4 hold it for real, the stand-ins state it)
          else expect(r.h, `${p.name} natural height on a mouse`).toBeGreaterThanOrEqual(44);
        }
        await page.locator('#list').screenshot({ path: path.join(OUT, `places-${width}-${tag}.png`) });
      });
    });
  }
}
