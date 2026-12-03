/**
 * story 5094 — the PRESS floor of the chat card parts is a PHONE rule (`touch:`), never a mouse one. Measured in real Chromium with the REAL components (esbuild) and the real Tailwind build of globals.css; only the data is a stand-in.
 * Ten places carried a bare `min-h-ds-touch` / `size-ds-touch` (a 44 floor for EVERY pointer, put in on 11-30 for the phone): the decision card's options (5061) · the object card (5061) · the details summary · a link row · the picture faces of
 * actions / choices / input · the code block's copy button (5066) · a decision request's option buttons (5062) · the thread-back button of ChatView (its class string is read out of the source — ChatView itself is not mountable here).
 * Judgement: on a PHONE (390 · touch) every one of them is a real >= 44 box (min-height 44, the copy button 44 x 44) · on a MOUSE (1440) none carries a 44 floor (computed min-height is not 44 · the copy button is 40 x 40) · light and dark.
 * The pictures go to `~/.sprintable-shared/nwachukwu/5094-shots/`.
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
const OUT = path.join(os.homedir(), '.sprintable-shared', 'nwachukwu', '5094-shots');
const UUID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const GATES = [1].map((n) => `[결재 요청 ${n}](entity:gate:${UUID(100 + n)})`).join('\n\n');
const GATE = {
  id: 'g1', org_id: 'org-1', work_item_id: 'w-1', work_item_type: 'agent_decision', gate_type: 'agent_decision_request', status: 'pending', resolver_id: null, resolved_at: null, resolution_note: null,
  neutral_facts: { question: '배포를 지금 진행할까요?', options: ['지금 진행', '내일 오전으로 미룸', '보류'], assumption: '롤백 계획은 이미 있습니다', requested_by_member_id: 'a-1' },
  created_at: '2026-11-10T01:00:00Z', updated_at: '2026-11-10T01:00:00Z', can_approve: true, risk_grade: 'low', designated_approver_id: 'me',
  work_item_summary: { title: '결제 화면 배포 결정', slug: null },
};

const CHAT_VIEW = readFileSync(path.join(WEB, 'src', 'components', 'chat', 'chat-view.tsx'), 'utf8');
/** the class string of ChatView's «thread back» button, read out of the source (the part itself needs the whole chat page) */
const BACK_CLS = (/onClick=\{closeThread\}\s+className="([^"]+)"/.exec(CHAT_VIEW) ?? [])[1] ?? '';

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
        import { ChoicesCardFace } from './src/components/chat/blocks/choices-card-face';
        import { ThingCardFace } from './src/components/chat/blocks/thing-card';
        import { BlockCard } from './src/components/chat/blocks/block-card';
        const now = new Date().toISOString();
        const base = { memo_id: 'c1', attachments: [], created_at: now, sender_avatar_url: null, sender_runtime_type: null };
        const gates = { ...base, id: 'gates', created_by: 'ag', sender_name: '미르코', sender_type: 'agent', content: ${JSON.stringify(GATES)} };
        const BLOCKS = [
          { type: 'header', text: '5094 probe — 카드 부품' },
          { type: 'details', summary: '이유', text: '규정이 두 곳에 흩어져 있어요.' },
          { type: 'links', items: [{ label: 'PR 6108 프로젝트 없는 에이전트', kind: 'pr', meta: '병합' }, { label: '채팅 카드 목록 v1', kind: 'doc' }] },
          { type: 'progress', items: [{ label: '결제 수단 목록 화면 정리', status: 'done', detail: 'PR 병합', ref: 's1' }, { label: '카드 입력 폼 검증', status: 'active', ref: 's2' }] },
          { type: 'actions', items: [{ label: '승인', tone: 'primary' }, { label: '반려', tone: 'danger' }] },
          { type: 'choices', options: [{ label: '결제 설정 안으로 모으기', votes: 3 }, { label: '지금대로 두기', votes: 1 }], total: 4 },
          { type: 'input', kind: 'text', label: '메모', placeholder: '한 줄로 남겨 주세요' },
          { type: 'code', title: '터미널', text: 'pnpm test' },
        ];
        function Parts() {
          return React.createElement('div', { id: 'direct', style: { display: 'flex', flexDirection: 'column', gap: '16px' } },
            React.createElement('div', { id: 'p-choices' }, React.createElement(ChoicesCardFace, { data: { question: '어디로 모을까요?', options: [{ label: '결제 설정 안으로 모으기', hint: '화면 하나 · 작업 2일', recommended: true }, { label: '고객 센터 쪽으로 모으기', hint: '작업 1일' }] }, onChoose: () => {} })),
            React.createElement('div', { id: 'p-thing' }, React.createElement(ThingCardFace, { data: { icon: 'description', kindLabel: '스토리', title: '결제 화면 정리', number: 5094, meta: '디캄포 · 오늘' }, onOpen: () => {} })),
            React.createElement('div', { id: 'p-back' }, React.createElement('button', { type: 'button', className: ${JSON.stringify(BACK_CLS)} }, '채팅')),
            React.createElement('div', { id: 'p-blocks' }, React.createElement(BlockCard, { blocks: BLOCKS, onOpenItem: () => {} })),
          );
        }
        window.__mount = () => {
          window.__dashboardCtx = { currentMemberType: 'human', role: 'admin', currentTeamMemberId: 'me', projectId: 'p1' };
          createRoot(document.getElementById('root')).render(React.createElement(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' }, React.createElement(ToastProvider, null,
            React.createElement('div', { id: 'list', style: { padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: '16px' }, className: 'bg-ds-background' },
              React.createElement(Parts, null),
              React.createElement(ChatBubble, { key: 'gates', message: gates, isMine: false, isGrouped: false, onOpenThread: () => {}, onRespondHitl: async () => {}, hitlAnswer: null, projectId: 'p1' })))));
        };`,
      resolveDir: WEB, loader: 'tsx',
    },
    bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent', jsx: 'automatic',
    tsconfig: path.join(WEB, 'tsconfig.json'),
    define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_APP_URL': '"https://app.sprintable.ai"' },
    plugins: [
      { name: 'rows-5085-stubs', setup(b) {
        b.onResolve({ filter }, (a) => ({ path: a.path, namespace: 'rows5085' }));
        b.onLoad({ filter: /.*/, namespace: 'rows5085' }, (a) => ({ contents: bodies[a.path]!, loader: 'js', resolveDir: WEB }));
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

async function open(page: Page, dark: boolean, width: number) {
  const { js, css } = await build();
  await page.setViewportSize({ width, height: 3200 });
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${dark ? 'dark' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-ds-background text-ds-ink"><div id="root"></div></body></html>` });
    if (url.pathname.startsWith('/api/gates/') && url.pathname !== '/api/gates/g1') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ...GATE, id: url.pathname.split('/').pop() }) });
    if (url.pathname === '/api/gates/g1') return route.fulfill({ contentType: 'application/json', body: JSON.stringify(GATE) });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: [] }) });
  });
  page.on('pageerror', (e) => console.log('PAGEERROR', String(e).slice(0, 300)));
  await page.goto('about:blank'); await page.goto('http://preview.test/');
  await page.addScriptTag({ content: js });
  await page.evaluate(() => (window as unknown as { __mount: () => void }).__mount());
  await page.locator('#p-blocks').waitFor({ timeout: 8000 }).catch(async () => { console.log('BODY', (await page.locator('body').innerText()).slice(0, 400)); throw new Error('mount failed'); });
  await page.locator('[data-testid="decision-option-buttons"] button').first().waitFor({ timeout: 8000 });
}

/** `box`: a part whose own height IS its look (the details header · the input picture · the thread-back link: bare text of 20 px otherwise) — on a mouse it is the desktop control height 40, not a squashed 20 */
interface Site { name: string; sel: string; copy?: boolean; box?: boolean }
const SITES: Site[] = [
  { name: 'choices-card-face:60 (a decision card option)', sel: '#p-choices [data-block="choices"] button' },
  { name: 'thing-card:51 (the object card)', sel: '#p-thing button[data-block="thing"]' },
  { name: 'v2-blocks:152 (details summary)', sel: '#p-blocks summary', box: true },
  { name: 'v2-blocks:181 (a link row)', sel: '#p-blocks [data-block="links"] button' },
  { name: 'v2-blocks:318 (actions face)', sel: '#p-blocks [data-block="actions"] button' },
  { name: 'v2-blocks:331 (choices face)', sel: '#p-blocks [data-block="choices"] button' },
  { name: 'v2-blocks:351 (input face)', sel: '#p-blocks [data-block="input"] > div', box: true },
  { name: 'v2-blocks:139 (code copy button)', sel: '#p-blocks [data-block="code"] button', copy: true },
  { name: 'approval-request-card:655 (a decision request option)', sel: '[data-testid="decision-option-buttons"] button' },
  { name: 'chat-view:1322 (thread back — class string from the source)', sel: '#p-back button', box: true },
];

const read = (page: Page, sel: string) => page.locator(sel).evaluateAll((els) => els.map((e) => { const r = (e as HTMLElement).getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), minH: getComputedStyle(e).minHeight }; }));

test.setTimeout(90_000);
test('the source class string of the thread-back button was found (the spec reads it, it does not guess it)', () => {
  expect(BACK_CLS).toContain('touch:min-h-ds-touch');
});
for (const dark of [false, true]) {
  const tag = dark ? 'dark' : 'light';
  test.describe(`5094 phone 390 touch ${tag}`, () => {
    test.use({ hasTouch: true, isMobile: true });
    test(`[SID:5094] every chat card press is a real 44 box on a phone (${tag})`, async ({ page }) => {
      mkdirSync(OUT, { recursive: true });
      await open(page, dark, 390);
      const lines: string[] = [];
      for (const s of SITES) {
        const rs = await read(page, s.sel);
        expect(rs.length, `${s.name}: found`).toBeGreaterThan(0);
        for (const r of rs) {
          lines.push(`${s.name}: ${r.w}×${r.h} min-height ${r.minH}`);
          expect(r.h, `${s.name} height`).toBeGreaterThanOrEqual(44);
          if (s.copy) expect(r.w, `${s.name} width`).toBeGreaterThanOrEqual(44);
          else expect(parseFloat(r.minH), `${s.name} min-height`).toBe(44);
        }
      }
      console.log(`[5094 390 ${tag}]\n` + lines.join('\n'));
      await page.locator('#direct').screenshot({ path: path.join(OUT, `parts-390-${tag}.png`) });
    });
  });
  test.describe(`5094 mouse 1440 ${tag}`, () => {
    test(`[SID:5094] no chat card press carries a 44 floor on a mouse (${tag})`, async ({ page }) => {
      mkdirSync(OUT, { recursive: true });
      await open(page, dark, 1440);
      const lines: string[] = [];
      for (const s of SITES) {
        const rs = await read(page, s.sel);
        expect(rs.length, `${s.name}: found`).toBeGreaterThan(0);
        for (const r of rs) {
          lines.push(`${s.name}: ${r.w}×${r.h} min-height ${r.minH}`);
          if (s.copy) { expect(r.w, `${s.name} width`).toBe(40); expect(r.h, `${s.name} height`).toBe(40); }
          else if (s.box) { expect(parseFloat(r.minH), `${s.name} min-height`).toBe(40); expect(r.h, `${s.name} height`).toBe(40); }
          else expect(parseFloat(r.minH) || 0, `${s.name} min-height`).not.toBe(44);
        }
      }
      console.log(`[5094 1440 ${tag}]\n` + lines.join('\n'));
      await page.locator('#direct').screenshot({ path: path.join(OUT, `parts-1440-${tag}.png`) });
    });
  });
}
