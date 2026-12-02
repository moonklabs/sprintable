/**
 * story 5107 — the chat bubble row's presses at 390 / 360 on a phone: each is a real 44 × 44 box (the control's own box PLUS the transparent hit bands drawn inside it) and NO TWO OVERLAP (the «⋯» menu · the «답글 달기» reply twin · the «N개의 답글» thread button), nor do rows overlap each other; nothing leaves the screen sideways.
 * The REAL ChatBubble (13 rows: another person's · mine · an agent's · a plain agent row · a continuation · with replies · inside a thread, where there is no reply twin), the real Tailwind build of globals.css, in real Chromium × light / dark.
 * A mouse (1440) draws only the controls it drew before: the 14 presses stay and none overlap.
 * Before the fix (5099 made the «⋯» body 44 while the twin's place and the thread button's margin were still laid out for 32 + 6 px bands): 17 overlapping pairs on every phone width. Pictures → ~/.sprintable-shared/nwachukwu/5107-shots/.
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
        import { AgentSessionStrip } from './src/components/chat/agent-session-strip';
        import { AgentPermissionRequests } from './src/components/inbox/agent-permission-requests';
        import { ChatInput } from './src/components/chat/chat-input';
        import { ChatBubble } from './src/components/chat/chat-bubble';
        import { AgentsPausedBand } from './src/components/chat/agents-paused-band';
        import { PhoneBridgeContext } from './src/components/providers/phone-bridge-context';
        import { phoneCall } from '@/lib/phone-bridge';
        const h = React.createElement;
        const MSG = (id, who, type, content, extra) => ({ id, memo_id: 'c1', conversation_id: 'c1', created_by: who, sender_name: type === 'agent' ? '개발 에이전트' : (who === 'me-1' ? '나' : '김하나'), sender_type: type, sender_avatar_url: null, sender_runtime_type: null, content, attachments: [], created_at: '2026-12-02T01:00:00.000Z', ...extra });
        const T = (n) => ({ last_reply_at: '2026-12-02T02:00:00.000Z', reply_count: n });
        const row = (id, who, type, text, mine, extra, props) => h(ChatBubble, { key: id, message: MSG(id, who, type, text, extra || {}), isMine: mine, onOpenThread: () => {}, onMenuReply: () => {}, onDelete: () => {}, projectId: 'p1', ...(props || {}) });
        const bubbles = () => h('div', { id: 'room', style: { display: 'flex', flexDirection: 'column' } },
          row('r1', 'u-2', 'human', '남의 글 · 답글 없음', false),
          row('r2', 'u-2', 'human', '남의 글 · 이어진 줄(grouped)', false, {}, { isGrouped: true }),
          row('r3', 'u-2', 'human', '남의 글 · 답글 3', false, T(3)),
          row('r4', 'u-2', 'human', '남의 글 · 바로 아래 줄', false),
          row('r5', 'me-1', 'human', '내 글 · 답글 없음', true),
          row('r6', 'me-1', 'human', '내 글 · 이어진 줄(grouped)', true, {}, { isGrouped: true }),
          row('r7', 'me-1', 'human', '내 글 · 답글 2', true, T(2)),
          row('r8', 'me-1', 'human', '내 글 · 바로 아래 줄', true),
          row('r9', 'a-1', 'agent', '에이전트 · 답글 없음', false),
          row('r10', 'a-1', 'agent', '에이전트 · 답글 1', false, T(1)),
          row('r11', 'a-1', 'agent', '에이전트 · 평문 줄(plainRow)', false, {}, { plainRow: true }),
          row('r12', 'u-2', 'human', '스레드 안 줄(답글 단추 없음)', false, {}, { onOpenThread: undefined }),
          row('r13', 'me-1', 'human', '스레드 안 내 줄', true, {}, { onOpenThread: undefined }));
        const composer = () => h('div', { id: 'composer', style: { width: '100%' } }, h(ChatInput, { onSend: async () => {}, onUploadFile: async (f) => ({ url: 'u', name: f.name, content_type: f.type, size: f.size }), threadId: 't1', projectId: 'p1', currentTeamMemberId: 'me-1', participants: [{ member_id: 'me-1', name: '나' }, { member_id: 'a-1', name: '개발 에이전트' }] }));
        const pick = (kind) => kind === 'strip' ? h(AgentSessionStrip, { agentId: 'a1', conversationId: 'c1' }) : kind === 'bubbles' ? bubbles() : kind === 'composer' ? composer() : kind === 'paused' ? h(AgentsPausedBand, { conversationId: 'c1', onResumed: () => {}, state: { opened_at: '2026-12-02T01:00:00.000Z', release_mode: 'manual', can_release: true } }) : h(AgentPermissionRequests);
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


const NAMES3 = ['송윤재', '윤도선', '김하나'];
const org = (o: { owner: boolean; names?: string[]; setups?: number; on?: boolean }) => ({
  'GET /api/organizations/org-1/remote-control': { data: {
    enabled: !!o.on, enabled_at: o.on ? '2026-10-07T01:00:00Z' : null, can_change: o.owner,
    owner_names: o.names ?? NAMES3, connected_setups: o.setups ?? 1,
  } },
});
const REQUEST = {
  id: 'r1', request_id: 'q1', setup_id: 's1', device_name: 'SYJ-MacBook-Pro', agent_member_id: 'a1', agent_name: 'Dev', role: '개발',
  tool: 'Bash', summary: 'npm install', masked: false, truncated: false, workdir: '~/Sprintable/블로그 글',
  created_at: new Date(Date.now() - 60_000).toISOString(), expires_at: new Date(Date.now() + 1_800_000).toISOString(), state: 'pending',
  answered_by_name: null, decision: null, device_reachable: true, recipient_reason: 'paired', answerable: true, session_key: 's-1',
  input_hash: `sha256:${'a'.repeat(64)}`,
};
const stripApi = (o: Parameters<typeof org>[0], state = 'working') => ({
  ...org(o),
  'GET /api/agents/a1/desktop-session': { device_name: 'SYJ-MacBook-Pro', state, remote_control: !!o.on, pending_permission_request_id: null },
});
const inboxApi = (o: Parameters<typeof org>[0]) => ({ ...org(o), 'GET /api/agent-permission-requests': { requests: [REQUEST] } });



type Kind = 'bubbles';
async function open(page: Page, width: number, dark: boolean) {
  const { js, css } = await build();
  await page.setViewportSize({ width, height: 1500 });
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${dark ? 'dark' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-background text-foreground"><div id="root" style="padding:12px 12px"></div></body></html>` });
    return route.fulfill({ status: 404, body: '{}' });
  });
  await page.goto('about:blank'); await page.goto('http://preview.test/');
  await page.evaluate(() => { (window as unknown as { __phone: boolean }).__phone = true; });
  await page.addScriptTag({ content: js });
  await page.evaluate(() => (window as unknown as { __mount: (k: string, l: string) => void }).__mount('bubbles', 'ko'));
  await page.locator('#root button').first().waitFor({ state: 'attached', timeout: 8000 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1)))));
}
const read = (page: Page) => page.evaluate(() => {
  const rows = Array.from(document.querySelectorAll('#room > div'));
  const kindOf = (el: Element) => { const t = el.getAttribute('data-testid') || ''; const a = el.getAttribute('aria-label') || ''; if (t.includes('menu-button')) return 'menu'; if (t.includes('reply-button')) return 'reply'; if (/답글/.test(el.textContent || '') && el.tagName === 'BUTTON' && !a) return 'thread-count'; if (t.includes('avatar')) return 'avatar'; return (el.textContent || a || el.tagName).trim().slice(0, 12); };
  const out: Array<{ row: number; kind: string; l: number; t: number; r: number; b: number; w: number; h: number; ownW: number; ownH: number }> = [];
  rows.forEach((rw, i) => {
    for (const el of Array.from(rw.querySelectorAll('button, a[href]'))) {
      const cs = getComputedStyle(el); const r0 = el.getBoundingClientRect();
      if (cs.display === 'none' || cs.visibility === 'hidden' || r0.width < 1 || r0.height < 1 || (cs.pointerEvents === 'none' && !(el as HTMLButtonElement).disabled)) continue;
      let l = r0.left, t = r0.top, r = r0.right, b = r0.bottom;
      for (const band of Array.from(el.querySelectorAll('[aria-hidden="true"]'))) { if (getComputedStyle(band).position !== 'absolute') continue; const br = band.getBoundingClientRect(); if (br.width < 1 || br.height < 1) continue; l = Math.min(l, br.left); t = Math.min(t, br.top); r = Math.max(r, br.right); b = Math.max(b, br.bottom); }
      out.push({ row: i + 1, kind: kindOf(el), l, t: t + window.scrollY, r, b: b + window.scrollY, w: r - l, h: b - t, ownW: r0.width, ownH: r0.height });
    }
  });
  return out;
});
const overlaps = (bx: Awaited<ReturnType<typeof read>>) => {
  const res: Array<{ a: string; b: string; area: number; ow: number; oh: number; sameRow: boolean }> = [];
  for (let i = 0; i < bx.length; i++) for (let j = i + 1; j < bx.length; j++) {
    const a = bx[i]!, b = bx[j]!; const ow = Math.min(a.r, b.r) - Math.max(a.l, b.l); const oh = Math.min(a.b, b.b) - Math.max(a.t, b.t);
    if (ow > 0.5 && oh > 0.5) res.push({ a: `r${a.row}:${a.kind}`, b: `r${b.row}:${b.kind}`, area: Math.round(ow * oh), ow: Math.round(ow), oh: Math.round(oh), sameRow: a.row === b.row });
  }
  return res;
};
const OUT = path.join(os.homedir(), '.sprintable-shared', 'nwachukwu', '5107-shots');
// the 13 rows of `bubbles()` above: 11 rows draw «⋯» + the reply twin (22) · 3 of them also the thread button · the two in-thread rows draw «⋯» only (2)
const EXPECT_TOUCH = { menu: 13, reply: 11, 'thread-count': 3 };

test.setTimeout(90_000);
for (const dark of [false, true]) {
  const tag = dark ? 'dark' : 'light';
  for (const width of [390, 360]) {
    test.describe(`touch ${width} ${tag}`, () => {
      test.use({ hasTouch: true, isMobile: true });
      test(`[SID:5107] ${width} touch: the bubble row's presses are 44 × 44 · none overlaps another · nothing past the screen (${tag})`, async ({ page }) => {
        mkdirSync(OUT, { recursive: true });
        await open(page, width, dark);
        const bx = await read(page);
        const ov = overlaps(bx);
        await page.screenshot({ path: path.join(OUT, `bubble-row-${width}-${tag}.png`) });
        const kinds: Record<string, number> = {};
        for (const b of bx) kinds[b.kind] = (kinds[b.kind] ?? 0) + 1;
        expect(kinds, 'the 13 rows drew the presses they should (a test that finds none passes on a revert)').toEqual(EXPECT_TOUCH);
        const small = bx.filter((b) => b.w < 43.5 || b.h < 43.5).map((b) => `r${b.row}:${b.kind} ${Math.round(b.w)}×${Math.round(b.h)}`);
        expect(small, `presses under 44: ${small.join(' | ')}`).toEqual([]);
        expect(ov.map((o) => `${o.a} × ${o.b} ${o.ow}×${o.oh}`), 'overlapping presses').toEqual([]);
        const out = await page.evaluate((w) => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, w }), width);
        expect(out.sw, 'no sideways scroll').toBeLessThanOrEqual(out.cw);
        expect(Math.max(...bx.map((b) => b.r)), 'every press inside the screen').toBeLessThanOrEqual(width);
        expect(Math.min(...bx.map((b) => b.l)), 'every press inside the screen').toBeGreaterThanOrEqual(0);
      });
    });
  }
  test(`[SID:5107] 1440 mouse: the row draws the same 14 presses as before and none overlaps (${tag})`, async ({ page }) => {
    mkdirSync(OUT, { recursive: true });
    await open(page, 1440, dark);
    const bx = await read(page);
    await page.screenshot({ path: path.join(OUT, `bubble-row-1440-${tag}.png`) });
    expect(bx.length, 'the mouse presses (the «⋯» · reply twin of a phone are not drawn)').toBe(14);
    expect(overlaps(bx).map((o) => `${o.a} × ${o.b}`)).toEqual([]);
  });
}
