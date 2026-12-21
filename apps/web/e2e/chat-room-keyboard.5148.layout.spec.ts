/**
 * story 5148 (선생님 12-04 14:08Z · 폰 · Sprintable dev 앱 · 에이전트 DM): with the keyboard up, the room's reading column was ~200 of ~890 px — the tab bar stayed above the keyboard, the agent strip stood at its full height
 * (state row + «작업 중 · 바뀐 파일 · 멈춤» + a two-line note), the field kept its tool row. Measured here in Chromium on a touch phone with the REAL TopBar · AgentSessionStrip · ChatInput · MobileTabBar (bundled with esbuild)
 * on the real shell column (`h-svh dashboard-shell-root`: top bar 48 · the room · the tab bar 64, all in the flow), the keyboard modelled as the WebView does: the viewport shrinks (visible height ≈ 55% of the screen) and a field is focused.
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
        import { ChatInput } from './src/components/chat/chat-input';
        import { AgentSessionStrip } from './src/components/chat/agent-session-strip';
        import { MobileTabBar } from './src/components/nav/mobile-tab-bar';
        import { KeyboardOpenWatcher } from './src/components/nav/keyboard-open-watcher';
        const intl = (child) => React.createElement(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' }, child);
        window.__mount = () => {
          const root = createRoot(document.getElementById('root'));
          root.render(intl(
            <ToastProvider><TopBarProvider><SidebarProvider className="h-svh dashboard-shell-root"><TeamPresenceToggleProvider value={{ toggle() {}, workingCount: 4, open: false }}>
              <div id="screen" className="flex h-full w-full flex-col bg-background text-foreground">
                <TopBar />
                <TopBarSlot title={<span data-testid="room-bar" className="min-w-0 truncate text-sm font-medium">개발 에이전트</span>} actions={null} />
                <div id="col" className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  <AgentSessionStrip agentId="a-1" conversationId="c1" />
                  <div id="timeline" className="min-h-0 flex-1 overflow-y-auto px-4 py-3">{Array.from({ length: 30 }, (_, i) => <p key={i} className="py-2 text-sm">메시지 {i} — 긴 문장이 한 줄을 넘어가도 가로로 밀리지 않아야 해요 어떤 폭에서도</p>)}</div>
                  <ChatInput threadId="c1" onSend={async () => {}} onUploadFile={async (f) => ({ url: 'u', name: f.name, content_type: f.type, size: f.size })} projectId="p1" currentTeamMemberId="me-1" participants={[{ member_id: 'a-1', name: '개발 에이전트' }]} />
                </div>
                <MobileTabBar chatUnreadTotal={0} navV3Flags={undefined} />
                <KeyboardOpenWatcher />
              </div>
            </TeamPresenceToggleProvider></SidebarProvider></TopBarProvider></ToastProvider>));
        };`,
      resolveDir: WEB, loader: 'tsx',
    },
    bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent', jsx: 'automatic',
    tsconfig: path.join(WEB, 'tsconfig.json'),
    define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_APP_URL': '"https://app.sprintable.ai"', 'process.env.NEXT_PUBLIC_EE_ENABLED': '"false"' },
    plugins: [
      { name: 'room-keyboard-5148-stubs', setup(b) {
        b.onResolve({ filter }, (a) => ({ path: a.path, namespace: 'stub5148' }));
        b.onResolve({ filter: /release-notes-gate$/ }, (a) => ({ path: a.path, namespace: 'stub5148' }));
        b.onLoad({ filter: /.*/, namespace: 'stub5148' }, (a) => ({ contents: a.path.includes('release-notes-gate') ? 'export function useReleaseNotes() { return { open() {}, hasUnseen: true }; }' : bodies[a.path]!, loader: 'js', resolveDir: WEB }));
        b.onResolve({ filter: /^\.\/(now-strip|pulse-card)$/ }, (a) => ({ path: a.path, namespace: 'strip5148' }));
        b.onLoad({ filter: /.*/, namespace: 'strip5148' }, (a) => ({ contents: a.path.includes('now-strip') ? 'export function NowStrip() { return null; }' : 'export function PulseCard() { return null; }', loader: 'js', resolveDir: WEB }));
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

/** what the server says of the session in the teacher's screenshot: working · its computer · remote control on · «바뀐 파일» · no «지금 지시» (the note line shows why) */
const VIEW = { device_name: 'SYJ-Mac', state: 'working', activity: 'working', instruct_now: false, remote_control: true, can_command: true, can_read_changes: true, session_key: 'k1', setup_id: 's1', pending_permission_request_id: null };

async function open(page: Page, w: number, h: number) {
  const { js, css } = await build();
  await page.setViewportSize({ width: w, height: h });
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-background"><div id="root"></div></body></html>` });
    if (url.pathname === '/api/agents/a-1/desktop-session') return route.fulfill({ contentType: 'application/json', body: JSON.stringify(VIEW) });
    if (url.pathname === '/api/event-notifications/unread-count') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ count: 7 }) });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: [], meta: { hasMore: false } }) });
  });
  const thrown: string[] = [];
  page.on('pageerror', (e) => thrown.push(e.message + ' @ ' + String(e.stack).split('\n').slice(0, 4).join(' | ')));
  await page.addInitScript(() => { (window as unknown as { process: unknown; __phone: unknown }).process = { env: {} }; (window as unknown as { __phone: unknown }).__phone = {}; });
  await page.goto('about:blank');
  await page.goto('http://preview.test/');
  await page.addScriptTag({ content: js });
  await page.evaluate(() => (window as unknown as { __mount: () => void }).__mount());
  await page.waitForTimeout(1200);
  if (await page.locator('[data-testid="agent-session-row"]').count() === 0) throw new Error(`the agent strip was not drawn — page errors: ${thrown.join(' | ') || 'none'}`);
}

const measure = (page: Page) => page.evaluate(() => {
  const h = (s: string) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return Math.round(b.height); };
  const vis = (s: string) => { const e = document.querySelector(s); if (!e) return false; const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(e).display !== 'none'; };
  const strip = document.querySelector('[data-testid="agent-session-row"]')?.parentElement as HTMLElement | null;
  return {
    inner: window.innerHeight,
    topBar: h('[data-testid="top-bar"]'),
    strip: strip ? Math.round(strip.getBoundingClientRect().height) : null,
    stripRow: h('[data-testid="agent-session-row"]'),
    note: vis('[data-testid="agent-session-line"]') ? h('[data-testid="agent-session-line"]') : 0,
    timeline: h('#timeline'),
    composer: (() => { const e = document.querySelector('#col > div:last-child') as HTMLElement | null; return e ? Math.round(e.getBoundingClientRect().height) : null; })(),
    tabBar: (() => { const e = document.querySelector('[data-testid="mobile-tab-bar"]') as HTMLElement | null; return e && getComputedStyle(e).display !== 'none' ? Math.round(e.getBoundingClientRect().height) : 0; })(),
  };
});

const sendBox = (page: Page) => page.evaluate(() => {
  const ta = document.querySelector('textarea[data-slot="textarea"]')!.getBoundingClientRect();
  const send = document.querySelector('[data-testid="chat-send"]')!.getBoundingClientRect();
  const shown = (s: string) => { const e = document.querySelector(s); return !!e && getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0; };
  const fold = document.querySelector('[data-testid="chat-tools-fold"]') as HTMLElement | null;
  const fb = fold?.getBoundingClientRect();
  return { taTop: Math.round(ta.top), taBottom: Math.round(ta.bottom), taW: Math.round(ta.width), sendTop: Math.round(send.top), sendBottom: Math.round(send.bottom), sendRight: Math.round(send.right), sendShown: send.width > 0, attach: shown('[data-testid="chat-attach-split"]'), steer: shown('button[aria-label="작업 지시"]'), fold: shown('[data-testid="chat-tools-fold"]'), foldTop: fb ? Math.round(fb.top) : null, foldW: fb ? Math.round(fb.width) : null, foldH: fb ? Math.round(fb.height) : null, expanded: fold?.getAttribute('aria-expanded') ?? null, focusInField: document.activeElement === document.querySelector('textarea[data-slot="textarea"]'), kbdAttr: document.documentElement.hasAttribute('data-keyboard-open') };
});

test.describe('the room on a touch phone with the keyboard up (5148)', () => {
  test.use({ hasTouch: true, isMobile: true });
  for (const [w, h] of [[390, 844], [412, 915]] as const) {
    test(`[SID:5148] ${w} × ${h}: with the keyboard up (visible height 55%) the reading column is over half of what is visible, the tab bar · the strip's note · the tool row are folded, the send button stays on the field's row — and the keyboard going brings everything back as it was`, async ({ page }) => {
      await open(page, w, h);
      const rest = await measure(page);
      const restBox = await sendBox(page);
      expect(rest.tabBar, 'at rest the tab bar is drawn (64)').toBe(64);
      expect(rest.note, 'at rest the strip says why there is no [지금 지시]').toBeGreaterThan(0);
      expect(restBox.attach, 'at rest the clip is drawn').toBe(true);
      expect(restBox.steer, 'at rest the direction toggle is drawn (the scene has someone to steer)').toBe(true);
      expect(restBox.fold, 'at rest the fold button is not drawn').toBe(false);
      const visible = Math.round(h * 0.55);

      // the keyboard comes up: a field is focused and the visible height drops
      await page.locator('textarea[data-slot="textarea"]').focus();
      await page.setViewportSize({ width: w, height: visible });
      await expect.poll(() => page.evaluate(() => document.documentElement.hasAttribute('data-keyboard-open'))).toBe(true);
      const kbd = await measure(page);
      const kbdBox = await sendBox(page);
      console.log(`5148 ${w}x${h} keyboard`, JSON.stringify({ visible, ...kbd, kbdBox }));
      expect(kbd.tabBar, 'the tab bar is not drawn while the keyboard is up').toBe(0); // reverted (no kbd:hidden on the tab bar) → 64
      expect(kbd.note, 'the strip\'s note under the row is not drawn').toBe(0); // reverted (no folding of the strip\'s notes) → 16
      expect(kbd.timeline!, `the reading column is ${kbd.timeline}px of ${visible} visible — at least half (was 150 at 390 · 189 at 412 before 5148)`).toBeGreaterThanOrEqual(Math.ceil(visible / 2)); // reverted (any one fold) → under half
      expect(kbdBox.attach, 'the clip and its ▾ are folded…').toBe(false);
      expect(kbdBox.steer, '…and the direction toggle').toBe(false);
      expect(kbdBox.fold, '…into ONE button beside the field').toBe(true); // reverted (the tools only hidden, no button) → false: the clip and the picker cannot be reached while typing
      expect(kbdBox.foldW! >= 43.5 && kbdBox.foldH! >= 43.5, `a 44 press (${kbdBox.foldW} × ${kbdBox.foldH})`).toBe(true);
      expect(Math.abs(kbdBox.foldTop! - kbdBox.taTop) <= 12, 'on the field\'s row').toBe(true);
      expect(kbdBox.sendShown, 'the send button is still there').toBe(true);
      expect(kbdBox.sendBottom <= visible && kbdBox.sendRight <= w, 'and on the visible screen').toBe(true);
      expect(Math.abs(kbdBox.sendTop - kbdBox.taTop) <= 12, `the send button shares the field's row (field top ${kbdBox.taTop} · send top ${kbdBox.sendTop})`).toBe(true); // reverted (the field keeps a full row) → the send sits 40+ px lower
      expect(kbdBox.taW, 'the field keeps most of the row').toBeGreaterThan(w * 0.6);

      // the tools are one press away: pressed, they come back (the field takes its row again), the keyboard and the focus stay; pressed again, folded
      await page.locator('[data-testid="chat-tools-fold"]').tap();
      const open1 = await sendBox(page); const m1 = await measure(page);
      console.log(`5148 ${w}x${h} tools open`, JSON.stringify({ ...m1, open1 }));
      expect(open1.kbdAttr, 'the keyboard is still up').toBe(true);
      expect(open1.focusInField, 'the focus stayed in the field (the press did not take it — the keyboard would have closed)').toBe(true); // reverted (no press guard on the fold button) → the focus moves to the button
      expect(open1.expanded).toBe('true');
      expect(open1.attach && open1.steer, 'the clip · ▾ and the compass are back').toBe(true);
      expect(m1.timeline!, 'the reading column is still most of a half-screen with them out').toBeGreaterThanOrEqual(Math.ceil(visible * 0.4));
      await page.locator('[data-testid="chat-tools-fold"]').tap();
      const folded2 = await sendBox(page);
      expect(folded2.attach || folded2.steer, 'pressed again: folded').toBe(false);
      expect(folded2.expanded).toBe('false');
      // …and open tools do not stay open for the NEXT keyboard
      await page.locator('[data-testid="chat-tools-fold"]').tap();
      await page.locator('textarea[data-slot="textarea"]').blur();

      // the keyboard goes: the same as before
      await page.locator('textarea[data-slot="textarea"]').blur();
      await page.setViewportSize({ width: w, height: h });
      await expect.poll(() => page.evaluate(() => document.documentElement.hasAttribute('data-keyboard-open'))).toBe(false);
      expect(await measure(page), 'closed = what it was at rest').toEqual(rest);
      expect(await sendBox(page)).toEqual(restBox);
      // the next keyboard finds the tools folded again (they were left open above)
      await page.locator('textarea[data-slot="textarea"]').focus();
      await page.setViewportSize({ width: w, height: visible });
      await expect.poll(() => page.evaluate(() => document.documentElement.hasAttribute('data-keyboard-open'))).toBe(true);
      const again = await sendBox(page);
      expect(again.attach || again.steer, 'folded again for the next keyboard').toBe(false); // reverted (the open state is kept) → the tools stay out
    });

    test(`[SID:5148] ${w} × ${h}: nothing folds without the keyboard — a field focused at the full height · a smaller window with no field focused (a turned phone · a split screen)`, async ({ page }) => {
      await open(page, w, h);
      const rest = await measure(page);
      await page.locator('textarea[data-slot="textarea"]').focus();
      await page.waitForTimeout(100);
      expect(await page.evaluate(() => document.documentElement.hasAttribute('data-keyboard-open')), 'focus alone is not the keyboard').toBe(false);
      expect(await measure(page)).toEqual(rest);
      await page.locator('textarea[data-slot="textarea"]').blur();
      await page.setViewportSize({ width: w, height: Math.round(h * 0.55) });
      await page.waitForTimeout(100);
      expect(await page.evaluate(() => document.documentElement.hasAttribute('data-keyboard-open')), 'a smaller window alone is not the keyboard').toBe(false);
      expect((await measure(page)).tabBar, 'the tab bar stays').toBe(64);
    });
  }
});

test.describe('a desktop-size window', () => {
  test('[SID:5148] 1100 × 800: a focused field and a shorter window fold nothing (the folds are for the phone\'s width only)', async ({ page }) => {
    await open(page, 1100, 800);
    const before = await sendBox(page);
    await page.locator('textarea[data-slot="textarea"]').focus();
    await page.setViewportSize({ width: 1100, height: 400 });
    await page.waitForTimeout(200);
    const after = await sendBox(page);
    expect(after.attach, 'the clip stays on a wide window even when the attribute is set').toBe(before.attach);
    expect(after.steer).toBe(before.steer);
  });
});
