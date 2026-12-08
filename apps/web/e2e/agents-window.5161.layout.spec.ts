/**
 * story 5161 — the chat list's «에이전트 N» head button and its window, measured in Chromium: the REAL `ChatListView` with its `AgentsEntry` + `AgentsWindow` (bundled with esbuild, not copied) and the real Tailwind build of globals.css; only the
 * shell's answers are made up (dashboard context · router · realtime hooks · the organisation's agents · `/api/me` · the retire plan). 1440 mouse and 390 phone × light and dark.
 * Rules under test: on the 390 phone the head button sits on ONE line with «+ 새 대화» and «⋯» and no two boxes overlap (the head is the narrowest strip it has to fit); the window never runs past the screen (a full-screen sheet on the phone);
 * every press inside the phone sheet is ≥ 44 × 44; no visible text is under 12 px; the server's own publisher is neither counted nor listed. Pictures of the four screens are written to ~/.sprintable-shared/yuna/5161/shots/ for the screen review.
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
const SHOTS = path.join(os.homedir(), '.sprintable-shared', 'yuna', '5161', 'shots');

const AGENTS = [
  { id: 'a1', name: 'Lead · SYJ-Mac', role: 'member', is_active: true, runtime_type: 'claude-code', verified: true },
  { id: 'a2', name: 'UX Writer 채용 1호', role: 'member', is_active: true, runtime_type: 'claude-code', verified: false },
  { id: 'a3', name: '배포 도우미', role: 'member', is_active: true, runtime_type: 'codex', verified: true },
  { id: 'a4', name: '옛 점검 에이전트', role: 'member', is_active: false, runtime_type: 'codex', verified: true },
  { id: 'a5', name: '쉬는 중인 도우미', role: 'member', is_active: false, runtime_type: 'claude-code', verified: false },
  { id: 'sys', name: '시스템 발행', role: 'member', is_active: true, runtime_type: 'system-publisher', verified: true },
];

// a made-up catalogue (layout only): three divisions, long names and descriptions so the cards wrap the way real ones do
const ROLES = [
  ['po', 'Product Owner', 'Product', '백로그를 정리하고 우선순위를 정해 팀이 다음에 만들 것을 고르게 돕는 직무예요.'],
  ['designer', 'UX Designer', 'Design', '화면 흐름과 문구를 점검하고 디자인 규칙을 지키도록 돕는 직무예요.'],
  ['writer', 'UX Writer', 'Design', '제품 안의 글을 쓰고 다듬어 같은 낱말을 같은 뜻으로 쓰게 하는 직무예요.'],
  ['fe', 'Frontend Engineer', 'Engineering', '화면을 구현하고 테스트를 함께 써서 되돌려도 깨지지 않게 하는 직무예요.'],
  ['be', 'Backend Engineer', 'Engineering', 'API와 데이터 변경을 구현하고 권한을 점검하는 직무예요.'],
  ['qa', 'QA Engineer', 'Engineering', '변경이 약속대로 동작하는지 직접 써 보고 근거를 남기는 직무예요.'],
].map(([slug, name, division, description]) => ({ id: `r-${slug}`, slug, name, category: division, division, description, default_tool_groups: ['stories', 'docs'] }));

let built: { js: string; css: string } | null = null;
async function build() {
  if (built) return built;
  const esbuild = req('esbuild') as typeof import('esbuild');
  const bodies: Record<string, string> = {
    '@/components/realtime-provider': 'export function useSseMultiplexerContext() { return { isAlive: () => false, subscribe: () => () => {}, subscribeMessage: () => () => {}, subscribeReconnect: () => () => {}, connected: true }; }',
    '@/hooks/use-chat-sse': 'export function useChatSse() { return { connected: true, polling: false }; } export const isOwnMessage = () => false;',
    '@/hooks/use-auto-refresh': 'export function useAutoRefresh() {}',
    // the hire wizard is the REAL one here; its verification rail (polls the server for the agent's first call) is the one part that is not drawn
    '@/app/onboarding/verify-rail': 'export function VerifyRail() { return null; } export function useVerificationRail() { return { displaySteps: [], verified: false, verifying: false, awaitingVerification: false, timedOut: false, handleCopyVerifyPrompt() {}, handleVerify: async () => {}, showVerifyExamplePrompt: false, copiedVerifyPrompt: false, copyVerifyPromptFailed: false, dismissCopyVerifyPromptFailed() {}, railStageLabel: "" }; }',
    '@/app/dashboard/dashboard-shell': "export function useDashboardContext() { return { orgId: 'org-1', currentTeamMemberId: 'me-1', projectId: 'p1', role: 'member', projectMemberships: [{ projectId: 'p1', projectName: 'P' }, { projectId: 'p2', projectName: 'Q' }], orgMemberships: [] }; } export function useChatsHref() { return '/chats'; }",
    'next/navigation': "export function useRouter() { return { push() {}, replace() {}, back() {}, refresh() {}, prefetch() {} }; } export function useSearchParams() { return new URLSearchParams(window.__search || ''); } export function usePathname() { return '/chats'; } export function useParams() { return {}; } export function useSelectedLayoutSegment() { return null; } export function useSelectedLayoutSegments() { return []; } export function redirect() {} export function notFound() {}",
  };
  const filter = new RegExp(`^(${Object.keys(bodies).map((k) => k.replace(/[/.-]/g, '\\$&')).join('|')})$`);
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client'; import { NextIntlClientProvider } from 'next-intl';
        import ko from './messages/ko.json';
        import { ChatListView } from './src/components/chat/chat-list-view';
        import { ToastProvider } from './src/components/ui/toast'; // the list's row menu reports a failed mute flip through the shell's toast (the real list always sits under the shell's provider)
        window.__mount = (w) => {
          document.documentElement.classList.toggle('dark', !!window.__dark);
          createRoot(document.getElementById('root')).render(React.createElement(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' },
            React.createElement('div', { id: 'rail', style: { width: (w || 270) + 'px', padding: '0 8px' } }, React.createElement(ToastProvider, null, React.createElement(ChatListView, { projectId: 'p1', currentTeamMemberId: 'me-1', canStartRoom: true })))));
        };`,
      resolveDir: WEB, loader: 'tsx',
    },
    bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent', jsx: 'automatic',
    tsconfig: path.join(WEB, 'tsconfig.json'),
    define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_APP_URL': '"https://app.sprintable.ai"' },
    plugins: [
      { name: 'dm-line-4887-stubs', setup(b) {
        b.onResolve({ filter }, (a) => ({ path: a.path, namespace: 'stub4887' }));
        b.onLoad({ filter: /.*/, namespace: 'stub4887' }, (a) => ({ contents: bodies[a.path]!, loader: 'js', resolveDir: WEB }));
        // the two strips above the list are not what is measured here: they read other endpoints and the refresh context
        b.onResolve({ filter: /^\.\/(now-strip|pulse-card)$/ }, (a) => ({ path: a.path, namespace: 'strip4887' }));
        b.onLoad({ filter: /.*/, namespace: 'strip4887' }, (a) => ({ contents: a.path.includes('now-strip') ? 'export function NowStrip() { return null; }' : 'export function PulseCard() { return null; }', loader: 'js', resolveDir: WEB }));
      } },
      // the window imports the wizard through `@/app/…` (which the layout stubs would empty): resolve that one file for real
      { name: 'real-recruiter-5161', setup(b) {
        b.onResolve({ filter: /recruiter\/recruiter-client$/ }, () => ({ path: path.join(WEB, 'src/app/(authenticated)/organization/workforce/recruiter/recruiter-client.tsx') }));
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


async function open(page: Page, vp: 'd1440' | 'm390', theme: 'light' | 'dark') {
  const { js, css } = await build();
  const size = vp === 'd1440' ? { width: 1440, height: 900 } : { width: 390, height: 844 };
  await page.setViewportSize(size);
  await page.emulateMedia({ colorScheme: theme });
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    const json = (b: unknown) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(b) });
    if (url.pathname === '/') {
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-background text-foreground"><div id="root"></div></body></html>` });
    }
    if (url.pathname === '/api/conversations') return json({ data: [], total: 0 });
    if (url.pathname.startsWith('/api/conversations/recent-outside-project')) return json({ data: [] });
    if (url.pathname === '/api/team-members') return json({ data: AGENTS });
    // the head button's number before the window opens: the server's count under the window's own rule (switched on · not the system publisher)
    if (url.pathname === '/api/team-members/agent-count') return json({ data: { active: AGENTS.filter((a) => a.is_active && a.runtime_type !== 'system-publisher').length } });
    if (url.pathname === '/api/me') return json({ data: { role: 'admin' } });
    if (url.pathname === '/api/role-templates') return json({ data: ROLES });
    if (url.pathname.startsWith('/api/agent-retire/')) return json({ data: { open_stories: 2 } });
    return route.fulfill({ status: 404, body: '{}' });
  });
  await page.addInitScript((t) => { (window as unknown as { __dark: boolean }).__dark = t === 'dark'; }, theme);
  await page.goto('about:blank');
  await page.goto('http://preview.test/');
  await page.addScriptTag({ content: js });
  await page.evaluate((w) => (window as unknown as { __mount: (w?: number) => void }).__mount(w), vp === 'd1440' ? 400 : 374);
  await page.getByTestId('chat-list-agents').waitFor();
  await expect(page.getByTestId('chat-list-agents')).toContainText('에이전트 3');
}

const boxes = (page: Page) => page.evaluate(() => {
  const r = (id: string) => { const e = document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null; if (!e) return null; const b = e.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom, w: b.width, h: b.height }; };
  const head = document.querySelector('[data-testid="chat-list-head"]') as HTMLElement;
  const tt = document.getElementById('chat-rail-heading') as HTMLElement; const tr = tt.getBoundingClientRect();
  return { head: { r: head.getBoundingClientRect().right, h: head.getBoundingClientRect().height }, title: { h: tr.height, w: tr.width, line: parseFloat(getComputedStyle(tt).lineHeight) }, agents: r('chat-list-agents'), add: r('chat-list-new'), more: r('chat-list-options'), count: r('chat-list-count') };
});

// only the animations that END (the window's open) — a skeleton's pulse never finishes
const settled = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations().filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime as number)).map((a) => a.finished.catch(() => null))));
const measureWindow = async (page: Page) => { await settled(page); return page.evaluate(() => {
  const win = document.querySelector('[data-testid="agents-window"]') as HTMLElement;
  const wr = win.getBoundingClientRect();
  const vis = (e: Element) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
  const presses = [...win.querySelectorAll('button, [role=tab], [role=button], a[href], input, select')].filter(vis);
  const small = presses.filter((e) => { const r = e.getBoundingClientRect(); return r.width < 43.5 || r.height < 43.5; }).map((e) => `${(e.getAttribute('aria-label') || e.textContent || e.tagName).trim().slice(0, 18)} ${Math.round(e.getBoundingClientRect().width)}x${Math.round(e.getBoundingClientRect().height)}`);
  const leaves = [...win.querySelectorAll('*')].filter((e) => e.children.length === 0 && (e.textContent || '').trim() && vis(e));
  const tiny = leaves.filter((e) => parseFloat(getComputedStyle(e).fontSize) < 12).map((e) => `${(e.textContent || '').trim().slice(0, 14)} ${getComputedStyle(e).fontSize}`);
  return { l: wr.left, t: wr.top, r: wr.right, b: wr.bottom, w: wr.width, h: wr.height, vw: innerWidth, vh: innerHeight, phone: win.getAttribute('data-phone'), small, tiny, scrollX: win.scrollWidth > win.clientWidth + 1, presses: presses.length };
}); };

for (const vp of ['d1440', 'm390'] as const) {
  test.describe(vp, () => {
  if (vp === 'm390') test.use({ hasTouch: true, isMobile: true }); // a touch phone: the 44 px floor reads the coarse pointer
  for (const theme of ['light', 'dark'] as const) {
    test(`[SID:5161] ${vp} ${theme}: head button on one line · window inside the screen · list · detail · hire`, async ({ page }) => {
      mkdirSync(SHOTS, { recursive: true });
      await open(page, vp, theme);
      const b = await boxes(page);
      // the head: «에이전트 N» · «+» · «⋯» in one row, no two boxes overlap, nothing past the head's right edge
      expect(b.agents && b.add && b.more, 'the three head buttons are there').toBeTruthy();
      const row = [b.agents!, b.add!, b.more!].sort((x, y) => x.l - y.l);
      for (let i = 1; i < row.length; i += 1) expect(row[i - 1]!.r, `boxes ${i - 1} and ${i} overlap`).toBeLessThanOrEqual(row[i]!.l + 0.5);
      expect(Math.max(...row.map((x) => x.r)), 'a head button runs past the head').toBeLessThanOrEqual(b.head.r + 0.5);
      expect(Math.max(...row.map((x) => x.t)) - Math.min(...row.map((x) => x.t)), 'the three buttons share one line').toBeLessThanOrEqual(4);
      expect(b.head.h, 'the head stays one line high').toBeLessThan(60);
      expect(b.title.h, `the «대화» title is ONE line (height ${b.title.h} · line ${b.title.line})`).toBeLessThanOrEqual(b.title.line * 1.2);
      await page.screenshot({ path: path.join(SHOTS, `${vp}-${theme}-1-head.png`) });

      await page.getByTestId('chat-list-agents').click();
      await page.getByTestId('agents-window-active').waitFor();
      const list = await measureWindow(page);
      expect(list.phone).toBe(vp === 'm390' ? 'true' : 'false');
      expect(list.l, 'window inside the screen (left)').toBeGreaterThanOrEqual(-0.5);
      expect(list.r, 'window inside the screen (right)').toBeLessThanOrEqual(list.vw + 0.5);
      expect(list.b, 'window inside the screen (bottom)').toBeLessThanOrEqual(list.vh + 0.5);
      expect(list.scrollX, 'no sideways scroll inside the window').toBe(false);
      if (vp === 'm390') { expect(list.w, 'the phone sheet is the whole screen').toBeGreaterThanOrEqual(list.vw - 1); expect(list.small, `presses under 44 on the phone sheet: ${list.small.join(' · ')}`).toEqual([]); }
      expect(list.tiny, `text under 12px: ${list.tiny.join(' · ')}`).toEqual([]);
      const active = await page.getByTestId('agents-window-active').textContent();
      expect(active).not.toContain('시스템 발행');
      await expect(page.getByTestId('agents-window-fold')).toContainText('비활성 2');
      // each row's second line tells the agents apart (the runtime) — not the same word three times
      await expect(page.getByTestId('agents-window-row-a1')).toContainText('Claude Code');
      await expect(page.getByTestId('agents-window-row-a3')).toContainText('Codex');
      expect(active).not.toContain('구성원');
      if (vp === 'd1440') expect(list.h, 'the window is as tall as the list, not a fixed tall box').toBeLessThan(560);
      await page.screenshot({ path: path.join(SHOTS, `${vp}-${theme}-2-list.png`) });

      if (vp === 'd1440') {
        await page.getByTestId('agents-window-row-a1').focus();
        await page.keyboard.press('ArrowDown');
        await expect(page.getByTestId('agents-window-row-a2')).toBeFocused();
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('Enter');
      } else {
        await page.getByTestId('agents-window-row-a3').click();
      }
      await page.getByTestId('agents-window-detail').waitFor();
      await expect(page.getByTestId('agents-window-detail')).toContainText('배포 도우미');
      const detail = await measureWindow(page);
      expect(detail.r).toBeLessThanOrEqual(detail.vw + 0.5);
      expect(detail.scrollX).toBe(false);
      if (vp === 'm390') expect(detail.small, `presses under 44: ${detail.small.join(' · ')}`).toEqual([]);
      expect(detail.tiny, `text under 12px: ${detail.tiny.join(' · ')}`).toEqual([]);
      await page.screenshot({ path: path.join(SHOTS, `${vp}-${theme}-3-detail.png`) });

      await page.getByTestId('agents-window-tab-hire').click();
      await expect(page.getByTestId('agents-window-tab-hire')).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByTestId('agents-window-hire-pane')).toBeVisible();
      await page.getByTestId('recruiter-role-list').waitFor(); // the wizard's first read (the made-up role catalogue) has answered
      // the wizard's «다음» row (sticky at the bottom) ends exactly where the window body's scroll box ends — no strip of cards shows under it
      const gap = await page.evaluate(() => {
        const body = document.querySelector('[data-testid="agents-window-body"]') as HTMLElement;
        const bar = body.querySelector('.sticky') as HTMLElement | null;
        if (!bar) return null;
        const b = body.getBoundingClientRect(); const r = bar.getBoundingClientRect();
        const cs = getComputedStyle(body);
        return { barBottom: r.bottom, bodyBottom: b.bottom, bodyPadBottom: cs.paddingBottom, barH: r.height };
      });
      expect(gap, 'the «다음» row is there').not.toBeNull();
      expect(Math.abs(gap!.bodyBottom - gap!.barBottom), `the «다음» row ends ${gap!.bodyBottom - gap!.barBottom}px above the scroll box's bottom`).toBeLessThanOrEqual(1);
      // scrolled to the end, the last role card ends above the «다음» row (nothing is hidden under it)
      const end = await page.evaluate(() => {
        const body = document.querySelector('[data-testid="agents-window-body"]') as HTMLElement;
        body.scrollTop = body.scrollHeight;
        const bar = body.querySelector('.sticky') as HTMLElement;
        const list = document.querySelector('[data-testid="recruiter-role-list"]') as HTMLElement;
        const last = list.lastElementChild as HTMLElement;
        return { lastBottom: last.getBoundingClientRect().bottom, barTop: bar.getBoundingClientRect().top };
      });
      expect(end.lastBottom, 'at the end of the scroll the last role card is not under the «다음» row').toBeLessThanOrEqual(end.barTop + 1);
      const hire = await measureWindow(page);
      expect(hire.r).toBeLessThanOrEqual(hire.vw + 0.5);
      expect(hire.scrollX, 'no sideways scroll on the hire tab').toBe(false);
      await page.screenshot({ path: path.join(SHOTS, `${vp}-${theme}-4-hire.png`) });
    });
  }
  });
}

// the standalone hire page is not touched by the window's fix: its «다음» row keeps its own sticky class (the page itself is the scroll box there), and the body padding rule lives only in the window
test('[SID:5161] the standalone hire page keeps its own sticky row; only the window body drops its bottom padding', () => {
  const wizard = readFileSync(path.join(WEB, 'src/app/(authenticated)/organization/workforce/recruiter/recruiter-client.tsx'), 'utf8');
  expect(wizard).toMatch(/const STEP_ACTIONS_STICKY = '[^']*\bsticky\b[^']*\bbottom-0\b[^']*'/);
  const win = readFileSync(path.join(WEB, 'src/components/chat/agents-window.tsx'), 'utf8');
  expect(win).toMatch(/hireTab === 'hire' \? '[^']*\bpb-0\b[^']*' : 'p-1'/);
});

// the narrow list slots (lg 248 · the old 270): the word steps aside, the button reads «icon + number» and the three head buttons still fit on one line
for (const rail of [248, 270]) {
  test(`[SID:5161] the ${rail}px list: the head button is icon + number and the three buttons fit the head without overlap`, async ({ page }) => {
    mkdirSync(SHOTS, { recursive: true });
    await open(page, 'd1440', 'light');
    await page.evaluate((w) => { (document.getElementById('rail') as HTMLElement).style.width = `${w}px`; }, rail);
    const b = await boxes(page);
    const row = [b.agents!, b.add!, b.more!].sort((x, y) => x.l - y.l);
    for (let i = 1; i < row.length; i += 1) expect(row[i - 1]!.r, `boxes ${i - 1} and ${i} overlap`).toBeLessThanOrEqual(row[i]!.l + 0.5);
    expect(Math.max(...row.map((x) => x.r)), `a head button runs past the head at ${rail}px`).toBeLessThanOrEqual(b.head.r + 0.5);
    expect(b.agents!.w, 'compact: the word is not drawn').toBeLessThan(80);
    expect(b.title.h, `the «대화» title is ONE line at ${rail}px (height ${b.title.h} · line ${b.title.line})`).toBeLessThanOrEqual(b.title.line * 1.2);
    await expect(page.getByTestId('chat-list-agents')).toContainText('에이전트 3'); // the word stays for a screen reader
    await page.screenshot({ path: path.join(SHOTS, `d${rail}-light-1-head.png`) });
  });
}
