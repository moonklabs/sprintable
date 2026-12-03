/**
 * story 5060 — «find a word inside this room», measured in Chromium at 390 (touch phone), 320 and 1440: the REAL `TopBar` + `TopBarSlot` carrying the real room bar with the search button beside «⋯», the REAL `RoomSearchBar` under it (typed into, answering from a fake server),
 * a timeline and the bottom dock stand-in. Rules (each is a number, not a look):
 *   · nothing runs past the screen sideways (390 · 320 · 1440), also with a 600-letter word-less line in a hit
 *   · every press is ≥ 44 × 44 on touch (the field, ↑ ↓ ×, every hit row, the header's search button) and a press at the middle of a hit row answers as that row (nothing covers it)
 *   · the list never takes more than 40 % of the screen height, so the lines stay in view; a long hit shows at most two lines of the piece
 *   · the states are all drawn: hits · loading · none (says the word) · error (with the retry) · a word too long (not asked)
 * Screenshots (set SCREEN_SHOTS to a folder) — one per state and width.
 */
import { readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import { compile, optimize } from '@tailwindcss/node';
import { layoutStubPlugin } from './support/layout-stubs';
import { tailwindCandidates } from './support/tailwind-candidates';

const req = createRequire(__filename);
const WEB = path.join(__dirname, '..');
const APP = path.join(WEB, 'src', 'app');
const SEARCH_BTN_CLASS_SRC = readFileSync(path.join(APP, '(authenticated)', 'chats', '[conversation_id]', 'page.tsx'), 'utf8');
const MORE_TRIGGER_CLASS = (() => { const m = /data-testid="room-head-menu"\s*\n\s*className="([^"]+)"/.exec(SEARCH_BTN_CLASS_SRC); if (!m) throw new Error('the room menu trigger classes were not found in page.tsx'); return m[1]!; })();
// the header's search button is the ds IconButton the page draws — pin that the page really draws it (the scene below draws the same part)
const PAGE_DRAWS_SEARCH_BUTTON = /<IconButton icon="find_in_page" label=\{t\('roomSearchOpen'\)\} data-testid="room-head-search"/.test(SEARCH_BTN_CLASS_SRC);

let built: { js: string; css: string } | null = null;
async function build() {
  if (built) return built;
  const esbuild = req('esbuild') as typeof import('esbuild');
  const bodies: Record<string, string> = {
    '@/app/dashboard/dashboard-shell': "export function useDashboardContext() { return { orgId: 'org-1', navV3Flags: undefined, orgMemberships: [{ orgId: 'org-1', orgSlug: 'o' }], currentProjectSlug: 'p', projectMemberships: [{ projectId: 'p1', projectName: 'AC4 project' }], currentTeamMemberId: 'me-1', projectId: 'p1' }; } export function useToast() { return new Proxy({}, { get: () => () => {} }); }",
    '@/components/command-palette/command-palette-context': 'export function useCommandPaletteOpener() { return () => {}; }',
    '@/components/home/home-model-provider': 'export function useHomeModel() { return { model: { badge: 5 }, sources: null, loadError: false, partial: false, retry() {} }; }',
    'next/navigation': "export function useRouter() { return { push() {}, replace() {}, back() {}, refresh() {}, prefetch() {} }; } export function useSearchParams() { return new URLSearchParams(''); } export function usePathname() { return '/chats/c1'; } export function useParams() { return {}; } export function useSelectedLayoutSegment() { return null; }",
    '@/lib/db/client': 'export const fetchWithAuth = (u, i) => fetch(u, i); export const switchOrg = async () => ({ ok: true }); export const switchProject = async () => ({ ok: true });',
    '@/components/realtime-provider': 'export function useSseMultiplexerContext() { return { isAlive: () => false, subscribe: () => () => {}, subscribeMessage: () => () => {}, subscribeReconnect: () => () => {}, connected: true }; }',
  };
  const filter = new RegExp(`^(${Object.keys(bodies).map((k) => k.replace(/[/.-]/g, '\\$&')).join('|')})$`);
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client'; import { NextIntlClientProvider } from 'next-intl';
        import ko from './messages/ko.json';
        import { TeamPresenceToggleProvider } from './src/components/presence/team-presence-toggle';
        import { TopBar } from './src/components/nav/top-bar';
        import { TopBarProvider } from './src/components/nav/top-bar-context';
        import { TopBarSlot } from './src/components/nav/top-bar-slot';
        import { SidebarProvider } from './src/components/ui/sidebar';
        import { ToastProvider } from './src/components/ui/toast';
        import { RoomBarTitle } from './src/components/chat/room-head';
        import { RoomSearchBar } from './src/components/chat/room-search-bar';
        import { IconButton } from './src/components/ds/icon-button';
        import { Icon } from './src/components/ds/icon';
        const intl = (child) => React.createElement(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' }, child);
        window.__mount = (h, phone) => {
          const root = createRoot(document.getElementById('root'));
          root.render(intl(
            <ToastProvider><TopBarProvider><SidebarProvider><TeamPresenceToggleProvider value={{ toggle() {}, workingCount: 4, open: false }}>
              <div id="screen" style={{ display: 'flex', flexDirection: 'column', height: h + 'px', width: '100%' }} className="bg-background text-foreground">
                <TopBar />
                {phone ? <TopBarSlot
                  title={<RoomBarTitle backLabel="대화" onBack={() => {}} title="결제 연동 · 오늘 할 일 점검 — 아주 긴 방 이름이 이어져요" tag="프로젝트 방" subline="AC4 project · 3명" peopleLabel="참여자 보기" peopleCount={3} chips={[]} addLabel="참여자 추가" onAdd={() => {}} />}
                  actions={<><IconButton icon="find_in_page" label={ko.chats.roomSearchOpen} data-testid="room-head-search" onClick={() => {}} /><button type="button" aria-label="방 더보기" data-testid="room-head-menu" className={${JSON.stringify(MORE_TRIGGER_CLASS)}}><Icon name="more_horiz" size={16} /></button></>}
                /> : <TopBarSlot title={<h1 className="text-sm font-medium">결제 연동 · 오늘 할 일 점검</h1>} titleText="결제 연동" actions={null} />}
                <div id="col" className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  <RoomSearchBar open focusSeq={1} onClose={() => {}} apiPrefix="/api/conversations" roomId="room-1" onJump={() => {}} formatTime={(iso) => new Date(iso).toLocaleString('ko', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Seoul' })} foldListOnChoose={phone} />
                  <div id="timeline" className="min-h-0 flex-1 overflow-y-auto px-4 py-3">{Array.from({ length: 30 }, (_, i) => <p key={i} className="py-2 text-sm">메시지 {i} — 긴 문장이 한 줄을 넘어가도 가로로 밀리지 않아야 해요 어떤 폭에서도</p>)}</div>
                </div>
                <div id="dock" style={{ height: phone ? '56px' : '0px', flexShrink: 0 }} className="border-t" />
              </div>
            </TeamPresenceToggleProvider></SidebarProvider></TopBarProvider></ToastProvider>));
        };`,
      resolveDir: WEB, loader: 'tsx',
    },
    bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent', jsx: 'automatic',
    tsconfig: path.join(WEB, 'tsconfig.json'),
    define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_APP_URL': '"https://app.sprintable.ai"', 'process.env.NEXT_PUBLIC_EE_ENABLED': '"false"' },
    plugins: [
      { name: 'room-search-5060-stubs', setup(b) {
        b.onResolve({ filter }, (a) => ({ path: a.path, namespace: 'stub5060' }));
        b.onResolve({ filter: /release-notes-gate$/ }, (a) => ({ path: a.path, namespace: 'stub5060' }));
        b.onLoad({ filter: /.*/, namespace: 'stub5060' }, (a) => ({ contents: a.path.includes('release-notes-gate') ? 'export function useReleaseNotes() { return { open() {}, hasUnseen: true }; }' : bodies[a.path]!, loader: 'js', resolveDir: WEB }));
        b.onResolve({ filter: /^\.\/(now-strip|pulse-card)$/ }, (a) => ({ path: a.path, namespace: 'strip5060' }));
        b.onLoad({ filter: /.*/, namespace: 'strip5060' }, (a) => ({ contents: a.path.includes('now-strip') ? 'export function NowStrip() { return null; }' : 'export function PulseCard() { return null; }', loader: 'js', resolveDir: WEB }));
      } },
      layoutStubPlugin(),
    ],
  });
  const js = out.outputFiles[0]!.text;
  const candidates = tailwindCandidates(js);
  const compiler = await compile(readFileSync(path.join(APP, 'globals.css'), 'utf8'), { base: APP, onDependency: () => {} });
  const css = (optimize as unknown as (c: string, o?: object) => { code: string })(compiler.build(candidates), { minify: false }).code;
  built = { js, css };
  return built;
}

const T = (i: number) => new Date(Date.UTC(2026, 10, 1, 1, i)).toISOString();
const sender = { id: 's1', name: '페드루 올리베이라', type: 'human' };
const LONG_WORD_LINE = '긴줄'.repeat(300);
function hitsFor(q: string) {
  if (q === '없는낱말') return { data: [], meta: { next_cursor: null, has_more: false } };
  const hits = [
    { id: 'm1', thread_id: null, created_at: T(5), sender, snippet: `…다음 주 화요일 배포 일정은 ${q} 했고 그 앞뒤로 이어지는 말이 두 줄을 넘도록 길게 이어져서 줄임표로 끝나야 하는 아주 긴 조각이에요 계속 이어지는 글 계속 이어지는 글 계속 이어지는 글`, cut_before: true, cut_after: true },
    { id: 'm2', thread_id: 'p1', created_at: T(3), sender: { id: 's2', name: '미르코 페트로비치 — 이름이 아주 긴 에이전트', type: 'agent' }, snippet: `짧은 ${q} 글`, cut_before: false, cut_after: false },
    { id: 'm3', thread_id: null, created_at: T(1), sender, snippet: `${LONG_WORD_LINE.slice(0, 120)}${q}${LONG_WORD_LINE.slice(0, 80)}`, cut_before: true, cut_after: true },
    ...Array.from({ length: 6 }, (_, i) => ({ id: `x${i}`, thread_id: null, created_at: T(0), sender, snippet: `${q} 가 들어간 또 다른 글 ${i}`, cut_before: false, cut_after: false })),
  ];
  return { data: hits, meta: { next_cursor: 'c2', has_more: true } };
}

async function open(page: Page, w: number, h: number, phone: boolean) {
  const { js, css } = await build();
  await page.setViewportSize({ width: w, height: h });
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-background text-foreground" style="margin:0"><div id="root"></div></body></html>` });
    if (url.pathname === '/api/conversations/room-1/messages/search') {
      const q = url.searchParams.get('q') ?? '';
      if (q === '오류') return route.fulfill({ status: 500, contentType: 'application/json', body: '{}' });
      if (q === '느림') { await new Promise((r) => setTimeout(r, 4000)); return route.fulfill({ contentType: 'application/json', body: JSON.stringify(hitsFor(q)) }); }
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify(hitsFor(q)) });
    }
    if (url.pathname === '/api/event-notifications/unread-count') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ count: 7 }) });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: [], meta: { hasMore: false } }) });
  });
  const thrown: string[] = [];
  page.on('pageerror', (e) => thrown.push(e.message));
  await page.addInitScript(() => { (window as unknown as { process: unknown }).process = { env: {} }; });
  await page.goto('about:blank');
  await page.goto('http://preview.test/');
  await page.addScriptTag({ content: js });
  await page.evaluate(([hh, ph]) => (window as unknown as { __mount: (h: number, p: boolean) => void }).__mount(hh as number, ph as boolean), [h, phone] as const);
  await page.waitForTimeout(600);
  if (await page.locator('[data-testid="room-search"]').count() === 0) throw new Error(`the search bar was not drawn — page errors: ${thrown.join(' | ') || 'none'}`);
}

async function ask(page: Page, word: string, settled = true) {
  await page.locator('[data-testid="room-search-input"]').fill(word);
  if (settled) await page.waitForTimeout(700);
}

const shot = async (page: Page, name: string) => {
  const dir = process.env['SCREEN_SHOTS'];
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, `${name}.png`) });
};

const measure = (page: Page) => page.evaluate(() => {
  const r = (s: string) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), r: Math.round(b.right), b: Math.round(b.bottom) }; };
  const vis = (e: Element) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
  const presses = [...document.querySelectorAll('[data-testid="room-search"] button, [data-testid="room-search"] input, [data-testid="room-head-search"]')].filter(vis);
  const small = presses.filter((e) => { const b = e.getBoundingClientRect(); return b.width < 43.5 || b.height < 43.5; }).map((e) => `${(e.getAttribute('aria-label') || e.getAttribute('data-testid') || e.tagName).trim().slice(0, 24)} ${Math.round(e.getBoundingClientRect().width)}×${Math.round(e.getBoundingClientRect().height)}`);
  const rows = [...document.querySelectorAll('[data-testid="room-search-hit"]')] as HTMLElement[];
  const covered = rows.slice(0, 3).filter((row) => { const b = row.getBoundingClientRect(); const list = document.querySelector('[data-testid="room-search-list"]')!.getBoundingClientRect(); const cy = Math.min(Math.max(b.top + b.height / 2, list.top + 2), list.bottom - 2); const el = document.elementFromPoint(b.left + b.width / 2, cy); return !(el && (el === row || row.contains(el))); }).length;
  const snip = rows[0]?.querySelector('span.line-clamp-2') as HTMLElement | undefined;
  const lh = snip ? parseFloat(getComputedStyle(snip).lineHeight) : 0;
  return {
    screenH: innerHeight, bar: r('[data-testid="room-search"]'), list: r('[data-testid="room-search-list"]'), timeline: r('#timeline'), input: r('[data-testid="room-search-input"]'), count: r('[data-testid="room-search-count"]'),
    search: r('[data-testid="room-head-search"]'), more: r('[data-testid="room-head-menu"]'), small, rowCount: rows.length, firstRowH: rows[0] ? Math.round(rows[0].getBoundingClientRect().height) : null, covered,
    snippetLines: snip && lh ? Math.round(snip.getBoundingClientRect().height / lh) : null, overflowX: document.documentElement.scrollWidth > innerWidth + 1,
  };
});

test.describe('room search on a touch phone', () => {
  test.use({ hasTouch: true, isMobile: true });

  for (const [w, h] of [[390, 844], [320, 640]] as const) {
    test(`[SID:5060] ${w} × ${h}: the search button sits beside «⋯» in the shell row, the bar and the hits fit, every press ≥ 44, the list leaves the lines in view`, async ({ page }) => {
      expect(PAGE_DRAWS_SEARCH_BUTTON, 'the page draws the header search button this scene stands for').toBe(true);
      await open(page, w, h, true);
      await ask(page, '배포');
      const m = await measure(page);
      console.log(`phone ${w}x${h}`, JSON.stringify({ search: m.search, more: m.more, input: m.input, list: m.list, rows: m.rowCount, firstRowH: m.firstRowH, lines: m.snippetLines }));
      expect(m.search && m.search.r <= w && m.more && m.more.r <= w, 'the search button and «⋯» are both on the screen').toBeTruthy();
      expect(m.search!.r <= m.more!.x + 0.5, 'the search button ends before «⋯» starts (no overlap)').toBe(true);
      expect(m.overflowX, 'nothing runs past the screen sideways').toBe(false);
      expect(m.small, `presses under 44 px: ${m.small.join(' · ')}`).toEqual([]);
      expect(m.input!.w, `the field is ${m.input!.w}px — wide enough to type a word in (the count and the presses wrap under it)`).toBeGreaterThanOrEqual(w === 320 ? 200 : 250);
      expect(m.rowCount).toBe(9);
      expect(m.list!.h, `the list is ${m.list!.h}px of ${m.screenH} — at most 40 % so the lines stay in view`).toBeLessThanOrEqual(Math.round(m.screenH * 0.4) + 1);
      expect(m.timeline!.h, 'the lines keep room under the list').toBeGreaterThanOrEqual(150);
      expect(m.snippetLines, 'a long hit shows at most two lines of its piece').toBeLessThanOrEqual(2);
      expect(m.covered, 'a press at the middle of a hit row answers as that row').toBe(0);
      await shot(page, `phone-${w}-hits`);
    });
  }

  test('[SID:5060] 390 × 844: loading · none (names the word) · error (with the retry) · too long (not asked)', async ({ page }) => {
    await open(page, 390, 844, true);
    await ask(page, '느림', false);
    await page.waitForTimeout(500);
    await expect(page.locator('[data-testid="room-search-loading"]')).toBeVisible();
    await shot(page, 'phone-390-loading');
    await ask(page, '없는낱말');
    await expect(page.locator('[data-testid="room-search-empty"]')).toContainText('없는낱말');
    await shot(page, 'phone-390-none');
    await ask(page, '오류');
    await expect(page.locator('[data-testid="room-search-error"] button')).toBeVisible();
    expect((await page.locator('[data-testid="room-search-error"] button').boundingBox())!.height, 'the retry is a 44 px press').toBeGreaterThanOrEqual(43.5);
    await shot(page, 'phone-390-error');
    await ask(page, 'x'.repeat(101), false);
    await page.waitForTimeout(500);
    await expect(page.locator('[data-testid="room-search-toolong"]')).toContainText('100');
    await shot(page, 'phone-390-toolong');
    const m = await measure(page);
    expect(m.overflowX).toBe(false);
  });

  test('[SID:5060] 390 × 844: pressing a hit folds the list away on the phone so the line it went to is in view', async ({ page }) => {
    await open(page, 390, 844, true);
    await ask(page, '배포');
    await page.locator('[data-testid="room-search-hit"]').first().tap();
    await expect(page.locator('[data-testid="room-search-list"]')).toHaveCount(0);
    const m = await measure(page);
    expect(m.timeline!.h, 'with the list folded the lines have the screen back').toBeGreaterThanOrEqual(500);
    await shot(page, 'phone-390-folded');
  });
});

test.describe('room search on the desktop', () => {
  test('[SID:5060] 1440 × 900: the bar and the list fit the room column, nothing runs sideways, the list leaves the lines in view', async ({ page }) => {
    await open(page, 1440, 900, false);
    await ask(page, '배포');
    const m = await measure(page);
    console.log('desk 1440', JSON.stringify({ bar: m.bar, list: m.list, rows: m.rowCount, lines: m.snippetLines }));
    expect(m.overflowX).toBe(false);
    expect(m.rowCount).toBe(9);
    expect(m.list!.h, 'the list is at most 40 % of the screen').toBeLessThanOrEqual(Math.round(900 * 0.4) + 1);
    expect(m.timeline!.h).toBeGreaterThanOrEqual(300);
    expect(m.snippetLines).toBeLessThanOrEqual(2);
    expect(m.covered).toBe(0);
    await shot(page, 'desk-1440-hits');
    await ask(page, '없는낱말');
    await shot(page, 'desk-1440-none');
    await ask(page, '오류');
    await shot(page, 'desk-1440-error');
  });
});
