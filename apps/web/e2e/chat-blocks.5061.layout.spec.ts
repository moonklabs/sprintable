/**
 * story 5061 (K1) — the chat BLOCK pictures, measured in Chromium with the REAL components (bundled with esbuild) and the real Tailwind build of globals.css; nothing is signed in, nothing is written.
 * The «시안» the story closes on BEFORE anything is built on the server: a progress report · a decision card (the picture only — the buttons answer in K2) · the new look of an object card · a mixed card with a table.
 * The rule: at 390 and at 1440, light and dark, every part stays inside its column (no horizontal scroll), the touch parts are at least 44 high on touch, and a long text wraps instead of widening the card.
 * The pictures go to `~/.sprintable-shared/nwachukwu/5061/shots/` (a plain folder of PNGs — the PO looks at them, then the teacher).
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
const SHOTS = path.join(os.homedir(), '.sprintable-shared', 'nwachukwu', '5061', 'shots');

let built: { js: string; css: string } | null = null;
async function build() {
  if (built) return built;
  const esbuild = req('esbuild') as typeof import('esbuild');
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client'; import { NextIntlClientProvider } from 'next-intl';
        import ko from './messages/ko.json';
        import { BlockCard } from './src/components/chat/blocks/block-card';
        import { ThingCardFace } from './src/components/chat/blocks/thing-card';
        import { ChoicesCardFace } from './src/components/chat/blocks/choices-card-face';
        const h = React.createElement;
        const LONG = '긴 이름의 항목 — 결제 수단 목록 화면을 한 곳으로 모으고 환불 안내 문구를 고객 센터 기준으로 통일하면서 접근성 점검까지 이어서 한 번에 끝내는 작업';
        const progress = { type: 'progress', title: '결제 화면 정리 진행', items: [
          { label: '결제 수단 목록 화면 정리', status: 'done', detail: 'PR 6110 병합 · dev 확인 끝', ref: { kind: 'story', ref: 'a' } },
          { label: '카드 입력 폼 검증 추가', status: 'active', detail: '시험 12개 중 7개 통과', percent: 60 },
          { label: '영수증 이메일 문구 수정', status: 'blocked', detail: '문구 확인을 기다리는 중 — 유나 님 확인 필요' },
          { label: '환불 안내 화면', status: 'pending' },
          { label: LONG, status: 'pending' } ] };
        const things = [
          { icon: 'assignment_turned_in', kindLabel: '스토리', number: 5061, status: { label: '진행', tone: 'info' }, title: '[블록 K1] 채팅 블록 화면 · 어휘 v1 · 모양 — 에이전트가 진행 · 표 · 물건 블록을 보내면 방이 보기 좋은 카드로 그림', meta: '담당 디캄포 · 우선순위 높음' },
          { icon: 'target', kindLabel: '스프린트', status: { label: '진행 중', tone: 'info' }, title: 'Sprint 12 — 결제 정리', measure: { done: 8, total: 12, label: '작업' }, meta: '11-24 ~ 12-07' },
          { icon: 'description', kindLabel: '문서', status: { label: '초안', tone: 'neutral' }, title: '5059 닫는 표', excerpt: '에이전트가 시키지 않아도 카드가 나옴 — 맨 Claude Code 9/10 · 맨 Codex 9/10, 한계 여섯 줄과 결함 후보 하나를 한 장에 적었어요.' } ];
        const choices = { question: '환불 안내 화면을 어떻게 갈까요?', context: '지금은 환불 규정이 두 곳에 흩어져 있어요 — 한 곳으로 모으는 안이 둘 있어요.', options: [
          { label: '결제 설정 안으로 모으기', hint: '화면 하나 · 작업 2일', recommended: true }, { label: '고객 센터 쪽으로 모으기', hint: '문서 링크로 연결 · 작업 1일' }, { label: '지금대로 두기', hint: '이번에는 건드리지 않아요' } ] };
        const mixed = [ { type: 'header', text: '이번 주 결제 화면 현황' }, { type: 'text', text: '목표 화면 셋 중 둘이 끝났고, 환불 안내는 결정이 필요해요.' },
          { type: 'fields', fields: [ { label: '담당', value: '디캄포' }, { label: '마감', value: '12-07' }, { label: '시험', value: '3221개 통과' }, { label: '막힘', value: '문구 확인 1건' } ] }, { type: 'divider' },
          { type: 'table', columns: ['화면', '상태', '담당'], rows: [ ['결제 수단 목록', '끝', '디캄포'], ['카드 입력 폼', '진행 60%', '디캄포'], ['환불 안내', '대기', '—'] ] },
          { type: 'context', text: '디캄포 · 11-30 15:20 갱신' } ];
        window.__mountScenes = (w) => {
          const cap = (t) => h('div', { style: { fontSize: '12px', margin: '14px 0 6px' }, className: 'text-ds-ink-3' }, t);
          createRoot(document.getElementById('root')).render(h(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' },
            h('div', { id: 'col', style: { width: w + 'px', padding: '12px', boxSizing: 'border-box' }, className: 'bg-ds-background' },
              cap('① 진행 보고'), h('div', { 'data-case': 'progress' }, h(BlockCard, { blocks: [ { type: 'header', text: '결제 화면 정리 — 오늘의 진행' }, progress, { type: 'context', text: '디캄포 · 11-30 15:20 갱신' } ], onOpenItem() {} })),
              cap('② 선택지 (그림만 — 단추 답은 K2)'), h('div', { 'data-case': 'choices' }, h(ChoicesCardFace, { data: choices, onChoose() {} })),
              cap('②′ 선택지 — 답을 받은 뒤'), h('div', { 'data-case': 'chosen' }, h(ChoicesCardFace, { data: { ...choices, chosen: { index: 0, by: '윤재' } } })),
              cap('③ 물건 카드 새 모양 (장 · 스프린트 · 문서)'), h('div', { 'data-case': 'things', className: 'flex flex-col gap-2' }, things.map((d, i) => h(ThingCardFace, { key: i, data: d, onOpen() {} }))),
              cap('④ 섞어 쓴 카드 (머리 · 글 · 칸 · 가름줄 · 표 · 작은 줄)'), h('div', { 'data-case': 'mixed' }, h(BlockCard, { blocks: mixed })))));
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
  await page.setViewportSize({ width: Math.max(width, 320), height: 1200 });
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') {
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${dark ? 'dark' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-ds-background text-ds-ink"><div id="root"></div></body></html>` });
    }
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: [] }) });
  });
  await page.goto('about:blank');
  await page.goto('http://preview.test/');
  await page.addScriptTag({ content: js });
  await page.evaluate((w) => (window as unknown as { __mountScenes: (w: number) => void }).__mountScenes(w), width);
  await page.locator('[data-case="mixed"]').waitFor();
  await page.waitForTimeout(250);
}

/** every box inside the column stays inside it */
const outside = (page: Page, rootSel: string) => page.evaluate((sel) => {
  const col = (document.querySelector(sel) as HTMLElement).getBoundingClientRect();
  const out: string[] = [];
  for (const el of document.querySelectorAll(`${sel} *`)) {
    const r = (el as HTMLElement).getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) continue;
    if (r.right > col.right + 0.5 || r.left < col.left - 0.5) out.push(`${el.tagName.toLowerCase()} ${Math.round(r.left - col.left)}..${Math.round(r.right - col.left)} of ${Math.round(col.width)}`);
  }
  return { out, scroll: [document.documentElement.scrollWidth, document.documentElement.clientWidth] };
}, rootSel);

for (const width of [390, 1440]) {
  for (const dark of [false, true]) {
    const tag = `${width}-${dark ? 'dark' : 'light'}`;
    test.describe(`blocks ${tag}`, () => {
      test.use(width === 390 ? { hasTouch: true, isMobile: true } : {});
      test(`[SID:5061] the four pictures stay inside the column, wrap long words, and the touch parts are at least 44 (${tag})`, async ({ page }) => {
        mkdirSync(SHOTS, { recursive: true });
        await open(page, width, dark);
        const m = await outside(page, '#col');
        expect(m.out, `running past the column: ${m.out.join(' | ')}`).toEqual([]);
        expect(m.scroll[0], 'no horizontal overflow').toBeLessThanOrEqual(m.scroll[1]);
        if (width === 390) {
          // every pressable part (a choice row · an object card · a progress row that opens) is at least 44 high and wide
          const small = await page.evaluate(() => Array.from(document.querySelectorAll('#col button')).map((b) => { const r = (b as HTMLElement).getBoundingClientRect(); return { h: Math.round(r.height), w: Math.round(r.width), text: (b.textContent ?? '').trim().slice(0, 24) }; }).filter((b) => b.h < 44 || b.w < 44));
          expect(small, `pressable parts under 44: ${JSON.stringify(small)}`).toEqual([]);
        }
        // the long item label is cut by wrapping, never by widening the row
        const rowW = await page.evaluate(() => { const li = Array.from(document.querySelectorAll('[data-case="progress"] li')).pop() as HTMLElement; return { li: li.getBoundingClientRect().width, col: (document.getElementById('col') as HTMLElement).getBoundingClientRect().width }; });
        expect(rowW.li).toBeLessThanOrEqual(rowW.col);
        await page.screenshot({ path: path.join(SHOTS, `blocks-${tag}.png`), fullPage: true });
        for (const c of ['progress', 'choices', 'chosen', 'things', 'mixed']) await page.locator(`[data-case="${c}"]`).screenshot({ path: path.join(SHOTS, `block-${c}-${tag}.png`) });
      });
    });
  }
}
