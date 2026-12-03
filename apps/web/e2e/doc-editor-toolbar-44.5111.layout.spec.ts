/**
 * story 5111 — the doc editor's PHONE press places are a 44 box on a finger: the bottom toolbar's ten buttons (Undo · Redo · H1 · H2 · Bold · Italic · Bullet · Quote · Code · Link), the gutter «+» (insert) and its menu items («이미지» · «파일»).
 * The REAL DocEditor in real Chromium (real globals.css build) at 390 · 360 · 320 touch and 1440 mouse × light / dark. A phone: every toolbar button ≥ 44 × 44 · none overlaps · the row stays ONE row that swipes sideways (as before) · the bar is no taller than the 80 px the content reserves
 * (`max-md:pb-20`) · the last line is not hidden under it (scrolled to the end) · the «+» is a 44 box that does not touch the text (the left padding is 48) · the menu items are ≥ 44 and do not overlap. A mouse: the «+» stays 24 × 24, the menu items 32 high, the text padding 36 — as it was.
 * Pictures → ~/.sprintable-shared/nwachukwu/5111-shots/.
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
        import { DocEditor } from './src/components/docs/doc-editor';
        import { ToastProvider } from './src/components/ui/toast';
        import { StorageDetailPanel } from './src/components/storage/storage-detail-panel';
        import { StorageFolderTree } from './src/components/storage/storage-folder-tree';
        import { DocShareDialog } from './src/components/docs/doc-share-dialog';
        import { DocAssigneeControl } from './src/components/docs/doc-assignee-control';
        import { RoomBarTitle, RoomHead } from './src/components/chat/room-head';
        import { PhoneBridgeContext } from './src/components/providers/phone-bridge-context';
        import { phoneCall } from '@/lib/phone-bridge';
        const h = React.createElement;
        const L = new Proxy({}, { get: (_, k) => String(k) });
        const ASSET = { id: 'a1', org_id: 'o', project_id: 'p1', folder_id: 'f1', container: 'c', object_path: 'x/제안서.pdf', name: '제안서 최종.pdf', content_type: 'application/pdf', size_bytes: 123456, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', created_by: { id: 'u1', name: '송윤재', avatar_url: null }, source_links: [{ type: 'doc', id: 'd1', title: '분기 로드맵', deeplink: { doc_slug: 'roadmap' } }, { type: 'manual', id: 'm1', title: '수동 첨부', deeplink: null }] };
        const LABELS = { contentFormat: 'Format', markdown: 'Markdown', preview: 'Preview', save: 'Save', toolbar: 'Toolbar', placeholder: 'Write something…', h1: 'H1', h2: 'H2', bold: 'Bold', italic: 'Italic', bullet: 'Bullet', quote: 'Quote', code: 'Code', link: 'Link', autosave: 'Autosave', undo: 'Undo', redo: 'Redo' };
        const SCENES = {
          'storage-detail': () => h('div', { style: { position: 'relative', width: '100%' } }, h(StorageDetailPanel, { asset: ASSET, folderLabel: '문서', onDownload: () => {}, onRequestDelete: () => {}, onClose: () => {} })),
          'storage-folder-tree': () => h(StorageFolderTree, { folders: [{ id: 'f1', name: '문서', parent_id: null, project_id: 'p1' }, { id: 'f2', name: '이미지', parent_id: null, project_id: 'p1' }, { id: 'f3', name: '하위', parent_id: 'f1', project_id: 'p1' }], selectedFolderId: 'f1', onSelectFolder: () => {}, projectId: 'p1', projectName: '프로젝트', folderSearch: '', onFolderSearchChange: () => {}, onCreateFolder: async () => ({ ok: true }) }),
          'doc-share-dialog': () => h(DocShareDialog, { open: true, onClose: () => {}, docId: 'd1', labels: L }),
          'doc-assignee': () => h('div', { style: { padding: 40 } }, h(DocAssigneeControl, { docId: 'd1', projectId: 'p1', currentAssigneeId: 'u1', assigneeName: '송윤재', onAssigneePatched: () => {} })),
          'doc-editor': () => h(ToastProvider, null, h(DocEditor, { value: '<h2>제목</h2><p>본문 굵게 기울임 한 줄 더 길게 써서 줄이 접히도록 합니다 — 편집 칸이 얼마나 가려지는지 보려고.</p><ul><li>하나</li><li>둘</li></ul><p>마지막 줄</p>', contentFormat: 'html', onChange: () => {}, labels: LABELS, title: '분기 로드맵', onTitleChange: () => {}, onOpenTree: () => {}, currentDocId: 'd1', projectId: 'p1' })),
          'room-bar-title': () => h(RoomBarTitle, { backLabel: '뒤로', onBack: () => {}, title: '결제 연동 · 오늘 할 일 점검', tag: 'DM', subline: '에이전트 2 · 사람 3', peopleLabel: '사람', peopleCount: 3, peopleParts: [], chips: [], moreCount: 0, addLabel: '추가', onAdd: () => {} }),
        };
        const pick = (kind) => (SCENES[kind] || SCENES['storage-detail'])();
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




const OUT = path.join(os.homedir(), '.sprintable-shared', 'nwachukwu', '5111-shots');
const frames = (page: Page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1)))));
async function openEditor(page: Page, width: number, dark: boolean, bottomInset = 0) {
  const { js, css: builtCss } = await build();
  // (Chromium has no safe-area inset to set: a notched phone's inset is stood in for by the same length in px, wherever the page's own css reads `env(safe-area-inset-bottom)`.)
  const css = builtCss.replaceAll('env(safe-area-inset-bottom)', `${bottomInset}px`);
  await page.setViewportSize({ width, height: 844 });
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${dark ? 'dark' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-background text-foreground" style="margin:0"><div id="root"></div></body></html>` });
    return route.fulfill({ contentType: 'application/json', body: '{}' });
  });
  const thrown: string[] = []; page.on('pageerror', (e) => thrown.push(e.message));
  await page.goto('about:blank'); await page.goto('http://preview.test/');
  await page.evaluate(() => { (window as unknown as { __phone: boolean }).__phone = true; });
  await page.addScriptTag({ content: js });
  await page.evaluate(() => (window as unknown as { __mount: (k: string, l: string) => void }).__mount('doc-editor', 'ko'));
  await page.locator('.ProseMirror').first().waitFor({ state: 'attached', timeout: 10000 }).catch(() => { throw new Error(`the editor did not draw: ${thrown.join(' | ')}`); });
  await frames(page);
}
const GUTTER = 'button[aria-haspopup]';
const overlapPairs = (bx: Array<{ n: string; l: number; t: number; r: number; b: number }>) => {
  const out: string[] = [];
  for (let i = 0; i < bx.length; i++) for (let j = i + 1; j < bx.length; j++) { const a = bx[i]!, b = bx[j]!; if (a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5) out.push(`${a.n} × ${b.n}`); }
  return out;
};

test.setTimeout(120_000);
// the toolbar grows by the notch's bottom inset (its own padding) — the content must reserve that too, or the last line sits under the bar (codex, 5111: 61 + 34 inset = 95 > the old fixed 80)
for (const dark of [false, true]) {
  test.describe(`editor phone notch ${dark ? 'dark' : 'light'}`, () => {
    test.use({ hasTouch: true, isMobile: true });
    test(`[SID:5111] 390 touch + a 34 px bottom inset: the last line stays above the taller toolbar (${dark ? 'dark' : 'light'})`, async ({ page }) => {
      await openEditor(page, 390, dark, 34);
      await page.locator('.ProseMirror p').first().tap();
      await page.locator('[role="toolbar"]').waitFor({ state: 'visible' });
      await page.waitForFunction(() => { const b = document.querySelector('[role="toolbar"]') as HTMLElement | null; return !!b && b.getBoundingClientRect().top < window.innerHeight - 20; });
      const m = await page.evaluate(() => { const w = document.querySelector('.tiptap-editor-wrapper') as HTMLElement; w.scrollTop = w.scrollHeight; const bar = (document.querySelector('[role="toolbar"]') as HTMLElement).getBoundingClientRect(); const p = Array.from(document.querySelectorAll('.ProseMirror p')).pop() as HTMLElement; return { barH: Math.round(bar.height), pad: parseFloat(getComputedStyle(w).paddingBottom), lastBottom: p.getBoundingClientRect().bottom, barTop: bar.top }; });
      expect(m.barH, 'the bar is the 61 of buttons plus the 34 inset').toBe(95);
      expect(m.pad, 'the content reserves at least the whole bar').toBeGreaterThanOrEqual(m.barH);
      expect(m.lastBottom, 'the last line stays above the toolbar on a notched phone').toBeLessThanOrEqual(m.barTop);
    });
  });
}
for (const dark of [false, true]) {
  const tag = dark ? 'dark' : 'light';
  for (const width of [390, 360, 320]) {
    test.describe(`editor phone ${width} ${tag}`, () => {
      test.use({ hasTouch: true, isMobile: true });
      test(`[SID:5111] ${width} touch: the toolbar's ten buttons are 44 × 44, one swipe row, nothing hidden under it · the «+» and its menu are 44 (${tag})`, async ({ page }) => {
        mkdirSync(OUT, { recursive: true });
        await openEditor(page, width, dark);
        await page.locator('.ProseMirror p').first().tap(); // (the editor's focus brings the toolbar up)
        await page.locator('[role="toolbar"]').waitFor({ state: 'visible' });
        await page.waitForFunction(() => { const b = document.querySelector('[role="toolbar"]') as HTMLElement | null; return !!b && b.getBoundingClientRect().top < window.innerHeight - 20; }); // (its slide-in has arrived — no fixed wait)
        const m = await page.evaluate(() => {
          const bar = document.querySelector('[role="toolbar"]') as HTMLElement; const br = bar.getBoundingClientRect(); const row = bar.firstElementChild as HTMLElement;
          const btns = Array.from(bar.querySelectorAll('button')).map((b) => { const r = b.getBoundingClientRect(); return { n: (b.getAttribute('aria-label') || b.textContent || '').trim().slice(0, 10), l: r.left, t: r.top, r: r.right, b: r.bottom, w: Math.round(r.width), h: Math.round(r.height) }; });
          return { barTop: br.top, barH: Math.round(br.height), rowSw: row.scrollWidth, rowCw: row.clientWidth, overflowX: getComputedStyle(row).overflowX, rowWrap: getComputedStyle(row).flexWrap, btns, rowH: row.getBoundingClientRect().height, innerH: window.innerHeight, pad: getComputedStyle(document.querySelector('.tiptap-editor-wrapper') as HTMLElement).paddingBottom };
        });
        await page.screenshot({ path: path.join(OUT, `toolbar-${width}-${tag}.png`) });
        expect(m.btns.length, 'ten toolbar buttons').toBe(10);
        expect(m.btns.filter((b) => b.w < 43.5 || b.h < 43.5).map((b) => `${b.n} ${b.w}×${b.h}`), 'toolbar buttons under 44 on a phone').toEqual([]);
        expect(overlapPairs(m.btns), 'overlapping toolbar buttons').toEqual([]);
        expect(m.rowWrap, 'the toolbar stays ONE row (it swipes sideways, as before)').toBe('nowrap');
        expect(m.overflowX, 'the row swipes sideways').toBe('auto');
        expect(m.rowSw, 'the row is wider than the screen (a swipe row)').toBeGreaterThan(m.rowCw);
        expect(m.barH, 'the bar fits inside the 80 px the content reserves under it').toBeLessThanOrEqual(parseFloat(m.pad));
        // the last line is not hidden under the bar once the content is scrolled to its end
        const hidden = await page.evaluate(() => { const w = document.querySelector('.tiptap-editor-wrapper') as HTMLElement; w.scrollTop = w.scrollHeight; const bar = (document.querySelector('[role="toolbar"]') as HTMLElement).getBoundingClientRect(); const p = Array.from(document.querySelectorAll('.ProseMirror p')).pop() as HTMLElement; return { lastBottom: p.getBoundingClientRect().bottom, barTop: bar.top }; });
        expect(hidden.lastBottom, 'the last line stays above the toolbar').toBeLessThanOrEqual(hidden.barTop);
        // the gutter «+»
        await page.evaluate(() => { const w = document.querySelector('.tiptap-editor-wrapper') as HTMLElement; w.scrollTop = 0; });
        await page.locator('.ProseMirror p').first().tap();
        const plus = page.locator(GUTTER).first();
        await plus.waitFor({ state: 'attached' });
        const g = await page.evaluate((sel) => { const b = document.querySelector(sel) as HTMLElement; const r = b.getBoundingClientRect(); const p = document.querySelector('.ProseMirror p') as HTMLElement; const pr = p.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), r: r.right, textLeft: pr.left, l: r.left }; }, GUTTER);
        expect(g.w, '«+» width on a phone').toBeGreaterThanOrEqual(44); expect(g.h, '«+» height on a phone').toBeGreaterThanOrEqual(44);
        expect(g.r, 'the «+» does not touch the text (the left padding is 48)').toBeLessThanOrEqual(g.textLeft);
        expect(g.l, 'the «+» stays on the screen').toBeGreaterThanOrEqual(0);
        await plus.tap();
        await page.locator('[role="menuitem"]').first().waitFor({ state: 'visible' });
        const items = await page.evaluate(() => Array.from(document.querySelectorAll('[role="menuitem"]')).map((b) => { const r = b.getBoundingClientRect(); return { n: (b.textContent || '').trim().slice(0, 8), l: r.left, t: r.top, r: r.right, b: r.bottom, w: Math.round(r.width), h: Math.round(r.height) }; }));
        await page.screenshot({ path: path.join(OUT, `insert-menu-${width}-${tag}.png`) });
        expect(items.length, 'the insert menu draws its two items').toBe(2);
        expect(items.filter((b) => b.h < 43.5).map((b) => `${b.n} ${b.w}×${b.h}`), 'insert menu items under 44 on a phone').toEqual([]);
        expect(overlapPairs(items), 'overlapping menu items').toEqual([]);
        expect(items.every((b) => b.r <= width && b.l >= 0), 'the menu stays on the screen').toBe(true);
      });
    });
  }
  test.describe(`editor mouse 1440 ${tag}`, () => {
    test(`[SID:5111] 1440 mouse: the «+» stays 24 × 24, the menu items 32 high, the text padding 36 — as it was; no bottom toolbar (${tag})`, async ({ page }) => {
      mkdirSync(OUT, { recursive: true });
      await openEditor(page, 1440, dark);
      await page.locator('.ProseMirror p').first().click();
      const plus = page.locator(GUTTER).first();
      await plus.waitFor({ state: 'attached' });
      const g = await page.evaluate((sel) => { const b = document.querySelector(sel) as HTMLElement; const r = b.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), pl: getComputedStyle(document.querySelector('.tiptap-editor-wrapper') as HTMLElement).paddingLeft, toolbarShown: (() => { const t = document.querySelector('[role="toolbar"]') as HTMLElement | null; return !!t && getComputedStyle(t).display !== 'none'; })() }; }, GUTTER);
      expect([g.w, g.h], 'the «+» on a mouse').toEqual([24, 24]);
      expect(g.pl, 'the text padding on a mouse').toBe('36px');
      expect(g.toolbarShown, 'no bottom toolbar on a desktop width').toBe(false);
      await plus.click();
      await page.locator('[role="menuitem"]').first().waitFor({ state: 'visible' });
      const hs = await page.evaluate(() => Array.from(document.querySelectorAll('[role="menuitem"]')).map((b) => Math.round(b.getBoundingClientRect().height)));
      expect(hs, 'the insert menu items on a mouse').toEqual([32, 32]);
      await page.screenshot({ path: path.join(OUT, `editor-1440-${tag}.png`) });
    });
  });
}
