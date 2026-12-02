/**
 * [SID:5113] The REAL StorageView (list · folder-tree drawer · detail drawer) in real Chromium (real globals.css build), 390 · 360 · 320 touch + 1440 mouse × light / dark.
 * A phone: every press place the finger can reach is a ≥ 44 × 44 HAND area (what elementFromPoint answers, not only the drawn box) and no two press places share ground ·
 * the tree's fold arrow is its own 44 × 44 hand area that folds, while the rest of the row picks the folder (the press lands on the element meant) ·
 * the project «button» that never had a handler is a plain box. A mouse: the 28 rows · 30 new-folder · 16 arrow stay as drawn.
 * Out of this story's reach on purpose: the detail panel's two tabs (shared ui/tabs.tsx — story 5112).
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
        import { ToastProvider } from './src/components/ui/toast';
        import { StorageView } from './src/components/storage/storage-view';
        import { TopBarProvider } from './src/components/nav/top-bar-context';
        import { PhoneBridgeContext } from './src/components/providers/phone-bridge-context';
        import { phoneCall } from '@/lib/phone-bridge';
        const h = React.createElement;
        const pick = () => h(ToastProvider, null, h(TopBarProvider, { pathname: '/storage' }, h('div', { style: { height: '100dvh', display: 'flex', flexDirection: 'column' } }, h(StorageView, { projectId: 'p1' }))));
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




// the project line's ⌄ count, read ONLY from the copy of the tree that is drawn (the view mounts the tree twice — the desktop aside and the phone drawer — and the hidden copy comes first in the DOM)
const projectBoxSvgs = (page: Page) => page.evaluate(() => Array.from(document.querySelectorAll('aside span')).filter((e) => e.textContent === '프로젝트' && e.getClientRects().length > 0).map((e) => e.parentElement!.querySelectorAll('svg').length));
const frames = (page: Page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1)))));
const OUT = path.join(os.homedir(), '.sprintable-shared', 'nwachukwu', '5113-shots');
const FOLDERS = [{ id: 'f1', name: '문서', parent_id: null, project_id: 'p1' }, { id: 'f2', name: '이미지', parent_id: null, project_id: 'p1' }, { id: 'f3', name: '하위 폴더', parent_id: 'f1', project_id: 'p1' }];
const ASSETS = ['제안서 최종.pdf', '4846-web-open-project.png', '회의록.docx', '로고.svg', '큰 스프레드시트 파일 이름이 길어서 접히는 경우.xlsx'].map((name, i) => ({ id: `a${i}`, org_id: 'o', project_id: 'p1', folder_id: 'f1', container: 'c', object_path: `x/${name}`, name, content_type: name.endsWith('.png') ? 'image/png' : name.endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream', size_bytes: 123456 * (i + 1), created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', created_by: { id: 'u1', name: '송윤재', avatar_url: null }, source_links: i === 0 ? [{ type: 'doc', id: 'd1', title: '분기 로드맵', deeplink: { doc_slug: 'roadmap' } }] : [] }));
// every press place that is on screen and answers a hand: its drawn box, its HAND area (elementFromPoint grid, 2 px, 14 px around), and which OTHER press places answer inside its box
const SCAN = () => {
  const sel = 'button, a[href], [role="button"], [role="checkbox"], [role="switch"], [role="tab"], [role="menuitem"], [role="option"], input[type="checkbox"], input[type="radio"], summary, select, [data-fold-arrow]';
  const els = Array.from(document.querySelectorAll(sel)).filter((e) => { const cs = getComputedStyle(e); const r = e.getBoundingClientRect(); return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 1 && r.height > 1; });
  const pressOf = (n: Element | null) => (n ? n.closest(sel) : null);
  return els.map((e) => {
    const r = e.getBoundingClientRect(); const pad = 14; const step = 2;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity; const stolen: Record<string, number> = {};
    for (let y = Math.floor(r.top - pad); y <= r.bottom + pad; y += step) for (let x = Math.floor(r.left - pad); x <= r.right + pad; x += step) {
      if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) continue;
      const hit = document.elementFromPoint(x, y); if (!hit) continue;
      const mine = hit === e || e.contains(hit);
      const inside = x > r.left + 1 && x < r.right - 1 && y > r.top + 1 && y < r.bottom - 1;
      if (mine) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
      else if (inside) { const other = pressOf(hit); if (other && other !== e && !e.contains(other) && !other.contains(e)) { const nm = ((other.getAttribute('aria-label') || other.textContent || other.tagName) + '').trim().slice(0, 14); stolen[nm] = (stolen[nm] ?? 0) + 1; } }
    }
    return { name: ((e.getAttribute('aria-label') || e.textContent || '').trim()).replace(/\s+/g, ' ').slice(0, 22), role: e.getAttribute('role') ?? e.tagName.toLowerCase(), w: Math.round(r.width), h: Math.round(r.height), effW: isFinite(minX) ? maxX - minX + step : 0, effH: isFinite(minY) ? maxY - minY + step : 0, stolen };
  });
};
type Press = ReturnType<typeof SCAN>[number];
const reachable = (ps: Press[]) => ps.filter((p) => p.effW > 0 && p.effH > 0);
const under44 = (ps: Press[]) => reachable(ps).filter((p) => p.effW < 43.5 || p.effH < 43.5).map((p) => `${p.role} «${p.name}» drawn ${p.w}×${p.h} hand ${p.effW}×${p.effH}`);
const sharing = (ps: Press[]) => reachable(ps).filter((p) => Object.keys(p.stolen).length > 0).map((p) => `«${p.name}» ← ${JSON.stringify(p.stolen)}`);

async function openStorage(page: Page, width: number, dark: boolean) {
  const { js, css } = await build();
  await page.setViewportSize({ width, height: 844 });
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/' || url.pathname === '/storage') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${dark ? 'dark' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-background text-foreground" style="margin:0"><div id="root"></div></body></html>` });
    if (url.pathname === '/api/folders') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: FOLDERS }) });
    if (url.pathname === '/api/assets') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: { items: ASSETS, next_cursor: null }, items: ASSETS, next_cursor: null }) });
    if (url.pathname === '/api/assets/storage-usage') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: { used_bytes: 10, limit_bytes: 100, percentage: 10 } }) });
    return route.fulfill({ contentType: 'application/json', body: '{}' });
  });
  const thrown: string[] = []; page.on('pageerror', (e) => thrown.push(e.message));
  await page.goto('about:blank'); await page.goto('http://preview.test/storage');
  await page.evaluate(() => { (window as unknown as { __phone: boolean; __dashboardCtx: unknown }).__phone = true; (window as unknown as { __dashboardCtx: unknown }).__dashboardCtx = { orgId: 'org-1', projectName: '프로젝트', orgMemberships: [{ orgId: 'org-1', role: 'owner' }], currentMemberType: 'human' }; });
  await page.addScriptTag({ content: js });
  await page.evaluate(() => (window as unknown as { __mount: (k: string, l: string) => void }).__mount('x', 'ko'));
  await page.getByText('제안서 최종.pdf').first().waitFor({ state: 'visible' }); // (the view read its answers and drew the list)
  expect(thrown, 'page errors').toEqual([]);
}
// the fold arrows are aria-hidden spans (no role): the scan finds them by this mark, set from the DOM shape «a row's first aria-hidden span that holds the chevron svg or sits in a row with children»
const markFoldArrows = (page: Page) => page.evaluate(() => { document.querySelectorAll('div[role="button"][aria-pressed] > span[aria-hidden="true"]:first-child').forEach((s) => { if (s.getClientRects().length > 0) s.setAttribute('data-fold-arrow', ''); }); });
// a drawer slides in: its hand areas are only the real ones once it stopped (same left edge twice in a row, on screen)
async function settle(page: Page, loc: ReturnType<Page['locator']>) {
  let prev = Number.NaN;
  await expect.poll(async () => { const b = await loc.boundingBox(); const x = b ? b.x : -9999; const done = x === prev && x >= 0; prev = x; return done; }, { timeout: 15_000, intervals: [60, 120, 120, 200] }).toBe(true);
}
const treeRow = (page: Page, name: string) => page.locator('div[role="button"][aria-pressed]:visible').filter({ has: page.locator('span.truncate', { hasText: new RegExp(`^${name}$`) }) }).first(); // (the view mounts the tree twice — the desktop aside, hidden on a phone, and the drawer — so only the one that is drawn)

test.setTimeout(120_000);
for (const dark of [false, true]) {
  const tag = dark ? 'dark' : 'light';
  for (const width of [390, 360, 320]) {
    test.describe(`storage phone ${width} ${tag}`, () => {
      test.use({ hasTouch: true, isMobile: true });
      test(`[SID:5113] ${width} touch: the list, the folder drawer and the detail — every press is a 44 × 44 hand · no two share ground · the arrow folds, the row picks (${tag})`, async ({ page }) => {
        mkdirSync(OUT, { recursive: true });
        await openStorage(page, width, dark);
        // ① first scene
        const first = await page.evaluate(SCAN);
        await page.screenshot({ path: path.join(OUT, `list-${width}-${tag}.png`) });
        expect(reachable(first).length, 'the list scene has its presses').toBeGreaterThanOrEqual(10);
        expect(under44(first), 'first scene presses under a 44 hand').toEqual([]);
        expect(sharing(first), 'first scene presses sharing ground').toEqual([]);
        // ② the folder drawer: opened by the real «전체 자산» button
        await page.getByRole('button', { name: '전체 자산' }).first().tap();
        await settle(page, treeRow(page, '문서'));
        await markFoldArrows(page);
        const tree = await page.evaluate(SCAN);
        await page.screenshot({ path: path.join(OUT, `tree-${width}-${tag}.png`) });
        expect(under44(tree), 'folder drawer presses under a 44 hand').toEqual([]);
        expect(sharing(tree), 'folder drawer presses sharing ground').toEqual([]);
        expect(await page.getByRole('button', { name: '프로젝트' }).count(), 'the project box is not a button (it never had a handler)').toBe(0);
        expect(await page.getByText('프로젝트', { exact: true }).count(), 'the project name is still drawn').toBeGreaterThan(0);
        const phoneSvgs = await projectBoxSvgs(page);
        expect(phoneSvgs.length, 'the drawn project line is found').toBeGreaterThanOrEqual(1);
        expect(phoneSvgs.every((n) => n === 0), 'the project box draws no ⌄ (nothing opens from it)').toBe(true);
        // the arrow lands on «fold», the rest of the row on «pick the folder»
        const arrow = await page.locator('[data-fold-arrow]').filter({ has: page.locator('svg') }).first().boundingBox();
        const row = await treeRow(page, '문서').boundingBox();
        expect(arrow, 'the 문서 fold arrow is drawn').not.toBeNull();
        expect(arrow!.width, 'arrow hand width').toBeGreaterThanOrEqual(43.5); expect(arrow!.height, 'arrow hand height').toBeGreaterThanOrEqual(43.5);
        expect(arrow!.x, 'the arrow hand starts at the row, not left of it').toBeGreaterThanOrEqual(row!.x - 0.5);
        expect(row!.height, 'the row is 44 tall, not taller (the arrow hand gives its extra height back)').toBeLessThan(46);
        const labelLeft = await treeRow(page, '문서').locator('span.truncate').evaluate((e) => e.getBoundingClientRect().left);
        expect(Math.round(labelLeft - row!.x), 'the bigger arrow hand does not push the folder name (it stays 54 px in from the row edge)').toBe(54);
        const glyphLeft = await treeRow(page, '문서').locator('span[aria-hidden="true"] svg').first().evaluate((e) => e.getBoundingClientRect().left);
        expect(Math.round(glyphLeft - row!.x), 'the drawn arrow stays where it was (8 px in from the row edge), not centred in its bigger hand').toBe(8);
        expect(await page.getByText('하위 폴더').count(), 'the child is shown before folding').toBeGreaterThan(0);
        await page.touchscreen.tap(arrow!.x + arrow!.width - 4, arrow!.y + arrow!.height / 2); // (the far RIGHT end of the 44 hand — it lies over the folder icon's left part and must still fold)
        await frames(page);
        expect(await page.getByText('하위 폴더').count(), 'the far right end of the arrow hand folds too').toBe(0);
        expect(await treeRow(page, '문서').getAttribute('aria-pressed'), 'and does not pick the folder').toBe('false');
        await page.touchscreen.tap(arrow!.x + 6, arrow!.y + 6); await frames(page);
        expect(await page.getByText('하위 폴더').count(), 'unfolded again for the next taps').toBeGreaterThan(0);
        await page.touchscreen.tap(arrow!.x + 6, arrow!.y + arrow!.height - 6); // (the arrow's hand area but NOT on the drawn 16 px glyph: it must still fold)
        await frames(page);
        expect(await page.getByText('하위 폴더').count(), 'the arrow hand folds the child away').toBe(0);
        expect(await treeRow(page, '문서').getAttribute('aria-pressed'), 'folding does not pick the folder').toBe('false');
        await page.touchscreen.tap(arrow!.x + 6, arrow!.y + 6); await frames(page);
        expect(await page.getByText('하위 폴더').count(), 'the arrow hand unfolds it again').toBeGreaterThan(0);
        const rowAfter = await treeRow(page, '문서').boundingBox();
        await page.touchscreen.tap(rowAfter!.x + rowAfter!.width - 24, rowAfter!.y + rowAfter!.height / 2); await frames(page); // (far right of the row — outside the arrow's hand)
        expect(await treeRow(page, '문서').getAttribute('aria-pressed'), 'the rest of the row picks the folder').toBe('true');
        // ③ the detail drawer (the real row tap)
        await page.locator('[role="button"]').filter({ hasText: '제안서' }).first().tap();
        await settle(page, page.getByRole('button', { name: '다운로드' }));
        const detail = await page.evaluate(SCAN);
        await page.screenshot({ path: path.join(OUT, `detail-${width}-${tag}.png`) });
        const tabs = (p: Press) => p.role === 'tab';
        expect(under44(detail.filter((p) => !tabs(p) && p.name !== '취소' || (p.name === '취소' && p.w < 100))), 'detail presses under a 44 hand (the two tabs are story 5112\'s, the scrim is not a target)').toEqual([]);
        const close = detail.find((p) => p.name === '취소' && p.w < 100);
        expect(close, 'the detail close button').toBeTruthy();
        expect(close!.w, 'close drawn width').toBeGreaterThanOrEqual(43.5);
        expect(close!.h, 'close drawn height').toBeGreaterThanOrEqual(43.5);
        expect(sharing(detail.filter((p) => !tabs(p) && !(p.name === '취소' && p.w > 100))), 'detail presses sharing ground').toEqual([]);
      });
      test(`[SID:5113] ${width} touch: the inline «new folder» form's two buttons are 44 hands (${tag})`, async ({ page }) => {
        await openStorage(page, width, dark);
        await page.getByRole('button', { name: '전체 자산' }).first().tap();
        await settle(page, treeRow(page, '문서'));
        await page.getByRole('button', { name: /새 폴더|New folder/ }).first().tap(); await frames(page);
        const form = await page.evaluate(SCAN);
        const formBtns = form.filter((p) => /취소|만들기|추가|확인|Create|Cancel/.test(p.name) && p.w < 200);
        expect(formBtns.length, 'the form shows its cancel and confirm buttons').toBeGreaterThanOrEqual(2);
        expect(under44(formBtns), 'form buttons under a 44 hand').toEqual([]);
        expect(sharing(formBtns), 'form buttons sharing ground').toEqual([]);
      });
    });
  }
  test.describe(`storage mouse 1440 ${tag}`, () => {
    test(`[SID:5113] 1440 mouse: rows 28 · new-folder 30 · fold arrow 16 · the project box is not a button (${tag})`, async ({ page }) => {
      await openStorage(page, 1440, dark);
      await markFoldArrows(page);
      const m = await page.evaluate(() => {
        const box = (e: Element | null) => { if (!e) return null; const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; };
        const rows = Array.from(document.querySelectorAll('div[role="button"][aria-pressed]')).filter((r) => r.getClientRects().length > 0).filter((r) => (r.textContent || '').match(/^(전체 자산|문서|하위 폴더|이미지)$/) || (r.querySelector('span.truncate')?.textContent || '').match(/^(전체 자산|문서|하위 폴더|이미지)$/));
        const nf = Array.from(document.querySelectorAll('button')).find((b) => b.getClientRects().length > 0 && /새 폴더|New folder/.test(b.getAttribute('aria-label') || ''));
        const arrow = Array.from(document.querySelectorAll('[data-fold-arrow]')).find((s) => s.querySelector('svg'));
        return { rows: rows.map((r) => box(r)![1]), newFolder: box(nf ?? null), arrow: box(arrow ?? null) };
      });
      expect(m.rows.length, 'the four tree rows are drawn on a desktop').toBe(4);
      expect(m.rows, 'tree rows keep the 28 height').toEqual([28, 28, 28, 28]);
      expect(m.newFolder, 'new-folder keeps 30 × 30').toEqual([30, 30]);
      expect(m.arrow, 'the fold arrow keeps its 16 × 16').toEqual([16, 16]);
      expect(await page.getByRole('button', { name: '프로젝트' }).count(), 'no project button on a desktop either').toBe(0);
      const deskSvgs = await projectBoxSvgs(page);
      expect(deskSvgs.length, 'the drawn project line is found').toBeGreaterThanOrEqual(1);
      expect(deskSvgs.every((n) => n === 0), 'no ⌄ in the project box on a desktop either').toBe(true);
    });
  });
}
