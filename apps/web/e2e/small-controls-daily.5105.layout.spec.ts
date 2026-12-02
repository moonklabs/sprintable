/**
 * story 5105 — the DAILY chat / inbox small-button places, the REAL components (the session strip above the chat input and the inbox's agent permission requests) mounted in real Chromium with the real Tailwind build of globals.css:
 * on a FINGER (390) every press is at least 44 × 44, no two press boxes overlap, nothing leaves the screen sideways, the page has no sideways scroll; on a MOUSE (1440) no press carries a computed 44 floor.
 * Harness = story 4583's (`remote-off.4583.layout.spec.ts`): the shared layout stubs + route answers; pictures → ~/.sprintable-shared/nwachukwu/5105-shots/.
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
const OUT = path.join(os.homedir(), '.sprintable-shared', 'nwachukwu', '5105-shots');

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
        const bubbles = () => h('div', { id: 'room', style: { display: 'flex', flexDirection: 'column', gap: 8 } },
          h(ChatBubble, { message: MSG('m1', 'u-2', 'human', '이 글에 답이 달렸어요', { reply_count: 3, last_reply_at: '2026-12-02T02:00:00.000Z' }), isMine: false, onOpenThread: () => {}, onMenuReply: () => {}, onDelete: () => {}, projectId: 'p1' }),
          h(ChatBubble, { message: MSG('m2', 'me-1', 'human', '제가 쓴 글 — 길게 써서 폰 폭에서 몇 줄로 접히는지도 함께 봅니다. 길게 길게 길게.', {}), isMine: true, onOpenThread: () => {}, onMenuReply: () => {}, onDelete: () => {}, projectId: 'p1' }),
          h(ChatBubble, { message: MSG('m3', 'a-1', 'agent', '에이전트가 한 말', { reply_count: 1, last_reply_at: '2026-12-02T02:00:00.000Z' }), isMine: false, onOpenThread: () => {}, onMenuReply: () => {}, onDelete: () => {}, projectId: 'p1' }));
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


type Kind = 'strip' | 'inbox' | 'bubbles' | 'composer' | 'paused';
type Answer = unknown | { __status: number; body: unknown };
async function open(page: Page, o: { kind: Kind; width: number; dark: boolean; api: Record<string, Answer>; click?: string }) {
  const { js, css } = await build();
  await page.setViewportSize({ width: o.width, height: 844 });
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${o.dark ? 'dark' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-background text-foreground"><div id="root" style="padding:12px 12px"></div></body></html>` });
    const a = o.api[`${route.request().method()} ${url.pathname}`] ?? o.api[url.pathname];
    if (a === undefined) return route.fulfill({ status: 404, body: '{}' });
    const { __status, body } = (a && typeof a === 'object' && '__status' in a ? a : { __status: 200, body: a }) as { __status: number; body: unknown };
    return route.fulfill({ status: __status, contentType: 'application/json', body: JSON.stringify(body) });
  });
  const thrown: string[] = []; page.on('pageerror', (e) => thrown.push(e.message));
  await page.goto('about:blank'); await page.goto('http://preview.test/');
  await page.evaluate(() => { (window as unknown as { __phone: boolean }).__phone = true; }); // (the strip draws its commands only inside the phone app)
  await page.addScriptTag({ content: js });
  if (!(await page.evaluate(() => typeof (window as unknown as { __mount?: unknown }).__mount === 'function'))) throw new Error(`the bundle did not start: ${thrown.join(' | ') || 'no page error'}`);
  await page.evaluate(([k, l]) => (window as unknown as { __mount: (k: string, l: string) => void }).__mount(k!, l!), [o.kind, 'ko']);
  // the components read their answers, then draw: wait for the first press to exist (no fixed sleep), then two frames for the paint
  await page.locator('#root button, #root a[href], #root textarea').first().waitFor({ state: 'attached', timeout: 8000 }); // (attached, not visible: a bubble row's first button is the one a phone hides)
  const frames = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1)))));
  await frames();
  if (o.click) { await page.getByRole('button', { name: o.click }).first().click(); await page.locator('#root input').first().waitFor({ timeout: 8000 }); await frames(); }
}
/** every press of the screen: its box, its computed min-height, and the pairs that overlap */
const measure = (page: Page) => page.evaluate(() => {
  const vw = document.documentElement.clientWidth;
  const presses = [...document.querySelectorAll('#root button, #root a[href], #root input:not([type="hidden"]):not([type="file"]), #root textarea, #root [role="button"], #root [role="switch"]')].filter((e) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 1 && r.height > 1 && cs.visibility !== 'hidden' && cs.display !== 'none' && (cs.pointerEvents !== 'none' || (e as HTMLButtonElement).disabled === true); }).map((e) => {
    // the press box = the control's own box + the transparent hit bands drawn INSIDE it (story 5048 · 5071: `aria-hidden` absolute spans — a press on a band IS a press on the control)
    const own = e.getBoundingClientRect(); let l = own.left, t = own.top, rr = own.right, b = own.bottom;
    for (const band of Array.from(e.querySelectorAll('[aria-hidden="true"]'))) { if (getComputedStyle(band).position !== 'absolute') continue; const br = band.getBoundingClientRect(); if (br.width < 1 || br.height < 1) continue; l = Math.min(l, br.left); t = Math.min(t, br.top); rr = Math.max(rr, br.right); b = Math.max(b, br.bottom); }
    const r = { left: l, top: t, right: rr, bottom: b, width: rr - l, height: b - t }; return { name: ((e.textContent || '').trim() || e.getAttribute('aria-label') || e.tagName).slice(0, 18), l: r.left, t: r.top, r: r.right, b: r.bottom, w: Math.round(r.width), h: Math.round(r.height), minH: parseFloat(getComputedStyle(e).minHeight) || 0, inline: getComputedStyle(e).display === 'inline' }; });
  const overlaps: string[] = [];
  for (let i = 0; i < presses.length; i++) for (let j = i + 1; j < presses.length; j++) { const a = presses[i]!, b = presses[j]!; if (a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5) overlaps.push(`${a.name} × ${b.name}`); }
  return { presses, overlaps, outside: presses.filter((p) => p.r > vw + 0.5 || p.l < -0.5).map((p) => p.name), scroll: [document.documentElement.scrollWidth, vw] };
});

/**
 * KNOWN, not from this story (measured on the ORIGINAL ui/button too — the bubble row's side buttons are default-size, 5105 does not touch them): a bubble row's «메시지 메뉴» · «답글 달기» · «N개의 답글» press boxes are 44 and sit ~30 px apart,
 * so they overlap each other by design of the row (their ICONS never touch). Only pairs among those three names are allowed here; any other pair that overlaps is still red.
 */
/**
 * KNOWN, not from this story (measured on the ORIGINAL ui/button — the composer's text box is the chat's own `<textarea>`, not `ui/input` and not a Button, so the 5105 rule does not reach it): its single line is 36 high on a phone. Only that one is allowed; every other press of the composer is still held to 44.
 */
const COMPOSER_TEXT = /^TEXTAREA$/;
const ROW_PAIR = /^(메시지 메뉴|.*의 글에 답글 달기|내 글에 답글 달기|\d+개의 답글.*)$/;
const SCENES: Array<{ id: Kind; min: number; api: Record<string, Answer>; allowPair?: RegExp; allowSmall?: RegExp; click?: string; label?: string }> = [
  { id: 'paused', min: 1, api: {}, label: 'paused band' },
  { id: 'paused', min: 3, api: {}, click: '멈춤 풀기', label: 'paused band · confirming (input + two buttons)' },
  { id: 'strip', min: 3, api: { ...stripApi({ owner: true, on: true }, 'working'), 'GET /api/agents/a1/desktop-session': { device_name: 'SYJ-MacBook-Pro', state: 'working', remote_control: true, can_command: true, instruct_now: true, can_read_changes: true, session_key: 's-1', setup_id: 'setup-1', pending_permission_request_id: null } } as Record<string, Answer> },
  { id: 'bubbles', min: 1, api: {}, allowPair: ROW_PAIR },
  { id: 'composer', min: 2, api: {}, allowSmall: COMPOSER_TEXT },
  { id: 'inbox', min: 2, api: inboxApi({ owner: true, on: true }) as Record<string, Answer> },
];

test.setTimeout(90_000);
for (const dark of [false, true]) {
  const tag = dark ? 'dark' : 'light';
  for (const sc of SCENES) {
    test.describe(`touch 390 ${sc.label ?? sc.id} ${tag}`, () => {
      test.use({ hasTouch: true, isMobile: true });
      test(`[SID:5105] 390 touch: every press of the real «${sc.label ?? sc.id}» is ≥ 44 × 44 · no two overlap · nothing past the screen · no sideways scroll (${tag})`, async ({ page }) => {
        mkdirSync(OUT, { recursive: true });
        await open(page, { kind: sc.id, width: 390, dark, api: sc.api, ...(sc.click ? { click: sc.click } : {}) });
        const m = await measure(page);
        await page.screenshot({ path: path.join(OUT, `daily-${(sc.label ?? sc.id).replace(/[^a-z0-9]+/gi, '-')}-390-${tag}.png`) });
        expect(m.presses.length, `the scene drew its presses (${m.presses.map((p) => p.name).join(' | ')})`).toBeGreaterThanOrEqual(sc.min);
        const small = m.presses.filter((p) => !p.inline && !(sc.allowSmall && sc.allowSmall.test(p.name)) && (p.h < 43.5 || p.w < 43.5)).map((p) => `${p.name} ${p.w}×${p.h}`);
        expect(small, `presses under 44: ${small.join(' | ')}`).toEqual([]);
        const bad = m.overlaps.filter((o) => !sc.allowPair || !o.split(' × ').every((n) => sc.allowPair!.test(n)));
        expect(bad, `overlapping presses: ${bad.join(' | ')}`).toEqual([]);
        expect(m.outside, `presses past the screen: ${m.outside.join(' | ')}`).toEqual([]);
        expect(m.scroll[0], 'no sideways scroll').toBeLessThanOrEqual(m.scroll[1]!);
      });
    });
    test(`[SID:5105] 1440 mouse: no press of the real «${sc.label ?? sc.id}» carries a 44 floor — the small sizes keep their own size (${tag})`, async ({ page }) => {
      mkdirSync(OUT, { recursive: true });
      await open(page, { kind: sc.id, width: 1440, dark, api: sc.api, ...(sc.click ? { click: sc.click } : {}) });
      const m = await measure(page);
      await page.screenshot({ path: path.join(OUT, `daily-${(sc.label ?? sc.id).replace(/[^a-z0-9]+/gi, '-')}-1440-${tag}.png`) });
      expect(m.presses.length).toBeGreaterThanOrEqual(sc.min);
      expect(m.presses.filter((p) => Math.round(p.minH) === 44).map((p) => p.name), 'a 44 floor on a mouse').toEqual([]);
    });
  }
}
