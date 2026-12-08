/**
 * story 5079 — the buttons of four message STATES, on a phone (390 · touch), measured in Chromium with the REAL components (bundled with esbuild) and the real Tailwind build of globals.css; only the shell's answers are made up.
 * The same judgement as the 5070 / 5071 specs: a part's PRESS area = its drawn box ∪ its own `aria-hidden` transparent bands, it is ≥ 44 × 44, a real hit test (`elementFromPoint` at the centre and the middle of the four edges, 3 px inside) answers with the part,
 * and no two parts' press areas overlap. The drawn size stays on a mouse (every change is `touch:`).
 *   ① a blocked person's message: «보기» (the placeholder) and, once opened, «숨기기»
 *   ③ the buttons under a message of mine: the reference suggestion («이걸 스토리로 잇겠습니까?») and the intent suggestion (assign · dismiss)
 *   ④ the person's approval request of an agent (HITL): «허용» · «거부», and after «거부» the reason row («거부 전송» · «취소»)
 * The pictures go to `~/.sprintable-shared/mirko/5079/shots/`.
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
const OUT = path.join(os.homedir(), '.sprintable-shared', 'mirko', '5079', 'shots');
const HITL = '🔒 승인 요청: `Bash`\n입력: pnpm test --filter web\n\n「allow」 또는 「deny <사유>」로 답해주세요 (3600초 내 무응답 시 자동 거부).';
const UUID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const GATES = [1, 2].map((n) => `[결재 요청 ${n}](entity:gate:${UUID(n)})`).join('\n\n');
const STORIES = [11, 12, 13, 14].map((n) => `[스토리 ${n}](entity:story:${UUID(n)})`).join('\n\n');
const LONG_SLUG = '#aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-b';
const DOC_UUID = '33333333-3333-4333-8333-333333333333';
const STORY_REF = '[로그인 개편](entity:story:11111111-1111-4111-8111-111111111111)';

const GATE = {
  id: 'g1', org_id: 'org-1', work_item_id: 'w-1', work_item_type: 'agent_decision', gate_type: 'agent_decision_request', status: 'pending', resolver_id: null, resolved_at: null, resolution_note: null,
  neutral_facts: { question: '배포를 지금 진행할까요?', options: ['지금 진행', '내일 오전으로 미룸', '보류'], assumption: '롤백 계획은 이미 있습니다', requested_by_member_id: 'a-1' },
  created_at: '2026-11-10T01:00:00Z', updated_at: '2026-11-10T01:00:00Z', can_approve: true, risk_grade: 'low', designated_approver_id: 'me',
  work_item_summary: { title: '결제 화면 배포 결정', slug: null },
};

let built: { js: string; css: string } | null = null;
async function build() {
  if (built) return built;
  const esbuild = req('esbuild') as typeof import('esbuild');
  const bodies: Record<string, string> = { '@/components/realtime-provider': 'export function useSseMultiplexerContext() { return { subscribe: () => () => {} }; }' };
  const filter = new RegExp(`^(${Object.keys(bodies).map((k) => k.replace(/[/.-]/g, '\\$&')).join('|')})$`);
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client'; import { NextIntlClientProvider } from 'next-intl';
        import ko from './messages/ko.json';
        import { ChatBubble } from './src/components/chat/chat-bubble';
        import { ToastProvider } from './src/components/ui/toast';
        const now = new Date().toISOString();
        const base = { memo_id: 'c1', attachments: [], created_at: now, sender_avatar_url: null, sender_runtime_type: null };
        const MESSAGES = [
          { ...base, id: 'blocked', created_by: 'h2', sender_name: '지우', sender_type: 'human', content: '차단한 사람의 글입니다.', is_blocked_sender: true },
          { ...base, id: 'ref', created_by: 'me', sender_name: '나', sender_type: 'human', content: '이건 #5062 장에서 이어서 봐 주세요.' },
          { ...base, id: 'gates', created_by: 'ag', sender_name: '미르코', sender_type: 'agent', content: ${JSON.stringify(GATES)} },
          { ...base, id: 'list', created_by: 'ag', sender_name: '미르코', sender_type: 'agent', content: ${JSON.stringify(STORIES)} },
          { ...base, id: 'ref2', created_by: 'me', sender_name: '나', sender_type: 'human', content: '저건 #5063 장이에요.' },
          { ...base, id: 'ref3', created_by: 'me', sender_name: '나', sender_type: 'human', content: ${JSON.stringify('긴 이름의 문서 ' + LONG_SLUG + ' 도 봐 주세요.')} },
          { ...base, id: 'intentdoc', created_by: 'me', sender_name: '나', sender_type: 'human', content: ${JSON.stringify('[설계 문서](entity:doc:' + DOC_UUID + ') 승인 요청드립니다.')} },
          { ...base, id: 'intent', created_by: 'me', sender_name: '나', sender_type: 'human', content: ${JSON.stringify(`${STORY_REF} 제가 맡겠습니다. 배정 부탁드려요.`)} },
          { ...base, id: 'approval', created_by: 'ag', sender_name: '미르코', sender_type: 'agent', content: '결재 요청', approval_target: { work_item_type: 'agent_decision', work_item_id: 'w-1', gate_id: 'g1', actions: ['approve', 'reject'] } },
          { ...base, id: 'hitl', created_by: 'ag', sender_name: '미르코', sender_type: 'agent', content: ${JSON.stringify(HITL)} },
        ];
        window.__mount = () => {
          window.__dashboardCtx = { currentMemberType: 'human', role: 'admin', currentTeamMemberId: 'me', projectId: 'p1' };
          createRoot(document.getElementById('root')).render(React.createElement(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' }, React.createElement(ToastProvider, null,
            React.createElement('div', { id: 'list', style: { padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: '16px' }, className: 'bg-ds-background' },
              ...MESSAGES.map((m) => React.createElement(ChatBubble, { key: m.id, message: m, isMine: m.created_by === 'me', isGrouped: false, onOpenThread: () => {}, onRespondHitl: async () => {}, hitlAnswer: null, projectId: 'p1', entityStatusByKey: { ['doc:' + ${JSON.stringify(DOC_UUID)}]: { kind: 'resolved', raw: 'draft' } } }))))));
        };`,
      resolveDir: WEB, loader: 'tsx',
    },
    bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent', jsx: 'automatic',
    tsconfig: path.join(WEB, 'tsconfig.json'),
    define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_APP_URL': '"https://app.sprintable.ai"' },
    plugins: [
      { name: 'states-5079-stubs', setup(b) {
        b.onResolve({ filter }, (a) => ({ path: a.path, namespace: 'states5079' }));
        b.onLoad({ filter: /.*/, namespace: 'states5079' }, (a) => ({ contents: bodies[a.path]!, loader: 'js', resolveDir: WEB }));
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

async function open(page: Page, dark: boolean) {
  const { js, css } = await build();
  await page.setViewportSize({ width: 390, height: 3800 }); // (tall enough for every row to be on screen: `elementFromPoint` answers nothing for a point outside the viewport)
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${dark ? 'dark' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-ds-background text-ds-ink"><div id="root"></div></body></html>` });
    if (url.pathname === '/api/stories') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: url.searchParams.get('story_number') === '5062' ? [{ id: '22222222-2222-4222-8222-222222222222' }] : [] }) });
    if (url.pathname === '/api/references') return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ id: 'r1' }) });
    if (url.pathname.startsWith('/api/gates/') && url.pathname !== '/api/gates/g1') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ...GATE, id: url.pathname.split('/').pop() }) });
    if (url.pathname === '/api/gates/g1') return route.fulfill({ contentType: 'application/json', body: JSON.stringify(GATE) });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: [] }) });
  });
  page.on('pageerror', (e) => console.log('PAGEERROR', String(e).slice(0, 300)));
  await page.goto('about:blank'); await page.goto('http://preview.test/');
  await page.addScriptTag({ content: js });
  await page.evaluate(() => (window as unknown as { __mount: () => void }).__mount());
  await page.locator('#msg-approval button').first().waitFor({ timeout: 8000 }).catch(() => {});
  await page.locator('#msg-hitl').waitFor({ timeout: 8000 }).catch(async () => { console.log('BODY', (await page.locator('body').innerText()).slice(0, 400)); throw new Error('mount failed'); });
  await page.locator('#msg-gates button[aria-expanded]', { hasText: '결재 대기 2건' }).waitFor({ timeout: 8000 }); // (the group's head says «결재 대기 2건» once the gates' status is read — waited for, not a fixed time)
}

type Part = { row: string; name: string; drawn: string; press: string; pressH: number; pressW: number; minH: number; box: [number, number, number, number]; hits: string[] };

const measureNow = (page: Page, rootSel: string) => page.evaluate((rootSel) => {
  const out: Array<{ row: string; name: string; drawn: string; press: string; pressH: number; pressW: number; minH: number; box: [number, number, number, number]; hits: string[] }> = [];
  const PRESS = 'button, a[href], [role="button"], input, select, summary';
  const nameOf = (el: Element) => (el.textContent || '').trim().slice(0, 14) || el.getAttribute('aria-label') || el.getAttribute('data-testid') || el.tagName.toLowerCase();
  const visible = (el: Element) => { const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.display !== 'none' && cs.visibility !== 'hidden' && cs.pointerEvents !== 'none' && r.width > 0 && r.height > 0 && Number(cs.opacity) > 0; };
  for (const row of Array.from(document.querySelectorAll(rootSel))) {
    for (const el of Array.from(row.querySelectorAll(PRESS))) {
      if (!visible(el)) continue;
      // the bubble's own row buttons (the «⋯» menu · the reply) belong to 5070 — this spec reads the buttons of the four STATES
      if (el.closest('[data-testid="chat-bubble-menu-button"], [data-testid="chat-bubble-reply-button-touch"]') || el.matches('[data-testid^="chat-bubble-"]')) continue;
      if (el.matches('span[role="button"]')) continue; // (the sender's NAME is a button for a mouse — 5070's part)
      if (el.closest('p')) continue; // (a chip / link INSIDE the message's words — the inline exception, 5071)
      if (['지', '나', '미'].includes((el.textContent || '').trim()) && el.querySelector('img, svg') === null) continue; // (the sender's avatar button — the first letter of the sender's name — is 5070's row part)
      const r = el.getBoundingClientRect();
      let L = r.left, T = r.top, R = r.right, B = r.bottom;
      for (const h of Array.from(el.querySelectorAll('[aria-hidden="true"]'))) { const cs = getComputedStyle(h); if (cs.position !== 'absolute') continue; const hr = h.getBoundingClientRect(); if (hr.width <= 0 || hr.height <= 0) continue; L = Math.min(L, hr.left); T = Math.min(T, hr.top); R = Math.max(R, hr.right); B = Math.max(B, hr.bottom); }
      const hits: string[] = [];
      for (const [x, y] of [[(L + R) / 2, (T + B) / 2], [(L + R) / 2, T + 3], [(L + R) / 2, B - 3], [L + 3, (T + B) / 2], [R - 3, (T + B) / 2]] as Array<[number, number]>) {
        const at = document.elementFromPoint(x, y);
        if (!at) { hits.push('nothing'); continue; }
        if (el.contains(at)) continue;
        if (at.closest(PRESS)) continue; // (a neighbour's press: two parts may overlap — the later one wins; the overlap itself is judged below)
        hits.push(`swallowed by ${at.tagName.toLowerCase()}`);
      }
      out.push({ row: (row as HTMLElement).id, name: nameOf(el), drawn: `${Math.round(r.width)}×${Math.round(r.height)}`, press: `${Math.round(R - L)}×${Math.round(B - T)}`, pressH: Math.round(B - T), pressW: Math.round(R - L), minH: parseFloat(getComputedStyle(el).minHeight) || 0, box: [L, T, R, B], hits });
    }
  }
  return out;
}, rootSel);

const fmt = (parts: Part[]) => parts.map((p) => `${p.row.padEnd(8)} ${p.name.padEnd(16)} drawn ${p.drawn.padEnd(9)} press ${p.press.padEnd(9)}${p.hits.length ? ' · ' + p.hits.join(' | ') : ''}`);
const under44 = (parts: Part[]) => parts.filter((p) => p.pressH < 44 || p.pressW < 44).map((p) => `${p.row} ${p.name} ${p.press}`);
// The page is one tall column of every state, and it keeps growing as cards gain rows (a chip row on a card that needs a hand — 5158 — pushed the reason row past the old fixed 3800 on the Linux runner, whose wider font wraps more; `elementFromPoint` then answered «nothing» for all five points). So the viewport follows the CONTENT: before every measurement it is made at least as tall as the lowest drawn box + 300, so «every row is on screen» stays true however tall the column gets.
const measure = async (page: Page, rootSel: string) => {
  const lowest = await page.evaluate(() => Math.ceil(Math.max(...Array.from(document.body.querySelectorAll('*')).map((e) => e.getBoundingClientRect().bottom + window.scrollY))));
  const need = lowest + 300;
  if (need > (page.viewportSize()?.height ?? 0)) { await page.setViewportSize({ width: 390, height: need }); await page.waitForTimeout(50); }
  return measureNow(page, rootSel);
};
const swallowedOf = (parts: Part[]) => parts.filter((p) => p.hits.length > 0).map((p) => `${p.row} ${p.name}: ${p.hits.join(',')}`);
/** two parts whose press areas overlap (by more than half a pixel each way) */
const overlapsOf = (parts: Part[]) => { const out: string[] = []; for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) { const a = parts[i]!.box; const b = parts[j]!.box; if (a[0] < b[2] - 0.5 && b[0] < a[2] - 0.5 && a[1] < b[3] - 0.5 && b[1] < a[3] - 0.5) out.push(`${parts[i]!.row} ${parts[i]!.name} × ${parts[j]!.name}`); } return out; };

test.setTimeout(60_000);
for (const dark of [false, true]) {
  const tag = dark ? 'dark' : 'light';
  test.describe(`message states ${tag}`, () => {
    test.use({ hasTouch: true, isMobile: true });

    test(`[SID:5079] 390 phone: the buttons of the four message states are ≥ 44 × 44 presses, answer when pressed, and do not overlap (${tag})`, async ({ page }) => {
      mkdirSync(OUT, { recursive: true });
      await open(page, dark);
      const all: Part[] = [];
      const take = async (label: string, sel: string) => { const parts = await measure(page, sel); console.log(`\n[5079 ${label} ${tag}] ${parts.length} parts\n${fmt(parts).join('\n')}`); all.push(...parts.map((p) => ({ ...p, row: `${label}` }))); return parts; };
      // ① blocked: «보기» → opened → «숨기기»
      const blocked1 = await take('blocked', '#msg-blocked');
      await page.screenshot({ path: path.join(OUT, `state-blocked-closed-390-${tag}.png`), clip: await clipOf(page, '#msg-blocked') });
      await page.locator('#msg-blocked button', { hasText: '보기' }).click();
      await page.locator('#msg-blocked', { hasText: '차단한 사람의 글입니다.' }).waitFor();
      const blocked2 = await take('blocked-open', '#msg-blocked');
      await page.screenshot({ path: path.join(OUT, `state-blocked-open-390-${tag}.png`), clip: await clipOf(page, '#msg-blocked') });
      expect(blocked1.length, 'the closed placeholder has its «보기»').toBe(1);
      expect(blocked2.length, 'the opened message has its «숨기기»').toBe(1);
      // ③ the suggestions under my own messages
      const ref = await take('ref', '#msg-ref');
      // the reference row's other states: «예» → linked (its undo) · a number that does not resolve → failed (its retry)
      await page.locator('#msg-ref button', { hasText: '예' }).click();
      await page.locator('#msg-ref button', { hasText: '연결 취소' }).waitFor();
      await take('ref-linked', '#msg-ref');
      await page.locator('#msg-ref2 button', { hasText: '예' }).click();
      await page.locator('#msg-ref2 button', { hasText: /다시/ }).waitFor();
      await take('ref-failed', '#msg-ref2');
      // (a long slug in the prompt must not widen the strip now that its buttons are taller — an ancestor's overflow-wrap already wraps it; the screen-bounds assertions below keep it so)
      const ref3 = await take('ref-long', '#msg-ref3');
      expect(ref3.map((p) => p.name), 'the long-slug suggestion strip still has its two buttons').toEqual(['예', '묻지 않기']);
      const intentdoc = await take('intent-doc', '#msg-intentdoc');
      expect(intentdoc.map((p) => p.name), 'the approval-intent card: the link to the document and its dismiss').toEqual(expect.arrayContaining(['문서에서 결재자 지정', '닫기']));
      const intent = await take('intent', '#msg-intent');
      await page.screenshot({ path: path.join(OUT, `state-suggest-390-${tag}.png`), clip: await clipOf(page, '#msg-ref') });
      await page.screenshot({ path: path.join(OUT, `state-intent-390-${tag}.png`), clip: await clipOf(page, '#msg-intent') });
      expect(ref.length, 'the reference suggestion has buttons').toBeGreaterThanOrEqual(2);
      expect(intent.length, 'the intent suggestion has buttons').toBeGreaterThanOrEqual(2);
      // ② the approval request card (the ds ApprovalCard: its head · its options · its actions)
      const approval = await take('approval', '#msg-approval');
      await page.screenshot({ path: path.join(OUT, `state-approval-390-${tag}.png`), clip: await clipOf(page, '#msg-approval') });
      expect(approval.length, 'the approval card has buttons').toBeGreaterThanOrEqual(2);
      // ② the groups of links inside a message: the approval group's head (folded · opened) and the list's «+N 더보기» / «접기»
      await page.locator('#msg-gates button[aria-expanded]').waitFor();
      const gates1 = await take('gate-group', '#msg-gates');
      await page.screenshot({ path: path.join(OUT, `state-gate-group-390-${tag}.png`), clip: await clipOf(page, '#msg-gates') });
      await page.locator('#msg-gates button[aria-expanded]').click();
      await page.locator('#msg-gates button[aria-expanded="true"]').waitFor();
      const gates2 = await take('gate-group-open', '#msg-gates');
      await page.screenshot({ path: path.join(OUT, `state-gate-group-open-390-${tag}.png`), clip: await clipOf(page, '#msg-gates') });
      await page.locator('#msg-list button', { hasText: '더보기' }).waitFor();
      const list1 = await take('list-group', '#msg-list');
      await page.screenshot({ path: path.join(OUT, `state-list-group-390-${tag}.png`), clip: await clipOf(page, '#msg-list') });
      await page.locator('#msg-list button', { hasText: '더보기' }).click();
      await page.locator('#msg-list button', { hasText: '접기' }).waitFor();
      const list2 = await take('list-group-open', '#msg-list');
      await page.screenshot({ path: path.join(OUT, `state-list-group-open-390-${tag}.png`), clip: await clipOf(page, '#msg-list') });
      expect(gates1.length, 'the folded approval group has its head').toBeGreaterThanOrEqual(1);
      expect(gates2.length).toBeGreaterThanOrEqual(1); expect(list1.length).toBeGreaterThanOrEqual(1); expect(list2.length).toBeGreaterThanOrEqual(1);
      // ④ HITL: «허용» · «거부», then the reason row
      const hitl1 = await take('hitl', '#msg-hitl');
      await page.screenshot({ path: path.join(OUT, `state-hitl-390-${tag}.png`), clip: await clipOf(page, '#msg-hitl') });
      expect(hitl1.map((p) => p.name)).toEqual(['허용', '거부']);
      await page.locator('#msg-hitl button', { hasText: '거부' }).click();
      await page.locator('#msg-hitl input').waitFor();
      const hitl2 = await take('hitl-deny', '#msg-hitl');
      await page.screenshot({ path: path.join(OUT, `state-hitl-deny-390-${tag}.png`), clip: await clipOf(page, '#msg-hitl') });
      expect(hitl2.map((p) => p.name).filter((n) => n !== ''), 'the reason row: the input and its two buttons').toEqual(expect.arrayContaining(['거부 전송', '취소']));
      expect(all.filter((p) => p.box[0] < -0.5 || p.box[2] > 390.5).map((p) => `${p.row} ${p.name}`), 'a press area leaving the 390 px screen').toEqual([]);
      expect(await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]), 'no sideways scroll').toEqual([390, 390]);
      writeFileSync(path.join(OUT, `parts-states-390-${tag}.json`), JSON.stringify(all, null, 2));
      // the judgement
      // (the list group's ROWS — the compact entity cards «스토리 11» — were left out here at 103 × 38; story 5085 made them 44 and they are judged with the rest now)
      const buttons = all.filter((p) => p.name !== '' && !/^사유/.test(p.name));
      expect(under44(buttons), 'presses under 44 × 44').toEqual([]);
      // (every press here is a REAL box of 44 × 44: no transparent band stands in for one — a band over a sentence takes a long press that starts a text selection)
      expect(buttons.filter((p) => p.drawn !== p.press).map((p) => `${p.row} ${p.name} drawn ${p.drawn} press ${p.press}`), 'a press area bigger than the drawn button (a band)').toEqual([]);
      expect(swallowedOf(buttons), 'a press area covered by something that is no button').toEqual([]);
      for (const group of ['ref-long', 'intent-doc', 'gate-group', 'gate-group-open', 'list-group', 'list-group-open', 'approval', 'blocked', 'blocked-open', 'ref', 'ref-linked', 'ref-failed', 'intent', 'hitl', 'hitl-deny']) expect(overlapsOf(buttons.filter((p) => p.row === group)), `${group}: press areas overlapping`).toEqual([]);
    });
  });
}

// the mouse keeps its density: every change of this story is a `touch:` one, so on a screen with a mouse the buttons are drawn and pressed at their OLD sizes (the values measured before the change)
test.describe('message states — a mouse', () => {
  test.use({ hasTouch: false, isMobile: false });
  test('[SID:5079] with a mouse the buttons keep their drawn size — nothing grew, no band reaches out', async ({ page }) => {
    await open(page, false);
    // (a mouse is judged by what the story changed, never by a pixel value a machine's font decides — a text input's natural height is 37 on a Mac and 36 on the Linux runner: so «nothing grew» is read off the parts' own styles)
    const all: Part[] = [];
    const take = async (sel: string) => { const parts = await measure(page, sel); all.push(...parts.map((p) => ({ ...p, row: sel }))); return parts; };
    for (const sel of ['#msg-blocked', '#msg-ref', '#msg-intent', '#msg-intentdoc', '#msg-gates', '#msg-list', '#msg-hitl']) await take(sel);
    await page.locator('#msg-hitl button', { hasText: '거부' }).click();
    await page.locator('#msg-hitl input').waitFor();
    await take('#msg-hitl');
    await page.locator('#msg-blocked button', { hasText: '보기' }).click();
    await page.locator('#msg-blocked', { hasText: '차단한 사람의 글입니다.' }).waitFor();
    await take('#msg-blocked');
    const names = all.map((p) => p.name);
    for (const must of ['보기', '숨기기', '예', '묻지 않기', '닫기', '문서에서 결재자 지정', '결재 대기 2건', '허용', '거부', '거부 전송', '취소', 'input']) expect(names, `the part «${must}» was measured`).toContain(must);
    expect(all.filter((p) => p.minH >= 44).map((p) => `${p.row} ${p.name} min-height ${p.minH}`), 'a mouse gets the touch floor (min-height 44) on a part').toEqual([]);
    expect(all.filter((p) => p.drawn !== p.press).map((p) => `${p.row} ${p.name} drawn ${p.drawn} press ${p.press}`), 'a press area bigger than the drawn button (a band reaches out on a mouse)').toEqual([]);
    expect(all.filter((p) => p.pressH >= 44).map((p) => `${p.row} ${p.name} ${p.pressH}`), 'a part of the four states that is 44 high with a mouse').toEqual([]);
  });
});

async function clipOf(page: Page, sel: string) {
  const b = (await page.locator(sel).boundingBox())!;
  return { x: Math.max(0, b.x - 8), y: Math.max(0, b.y - 8), width: Math.min(390, b.width + 16), height: b.height + 16 };
}
