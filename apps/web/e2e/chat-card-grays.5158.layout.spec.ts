/**
 * story 5158 — PR ② (chat cards): a card in the chat sits on the page's one white. The grey faces that used to fill its insides (an icon tile, the cells of a field grid, the box around a
 * context line, the count cells of a kanban card, a neutral chip) are gone in light; dark does not move.
 * Measured in Chromium with the REAL components (bundled with esbuild) and the real Tailwind build of globals.css — computed colours, not class names, so putting any of those faces
 * back turns this red.
 *   ⓐ light: nothing inside a card paints a plain grey face (neutral 150..253). Kept on purpose, and so left out of the count: a button's own quiet face (secondary buttons · choice rows),
 *      a track / bar under 8px high, code, an avatar.
 *   ⓑ dark: the same cards still paint the dark faces they always had (the cards are not flattened there).
 * Nothing is signed in, nothing is written: the page is a local stub (`http://preview.test`).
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
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client'; import { NextIntlClientProvider } from 'next-intl';
        import ko from './messages/ko.json';
        import { BlockCard } from './src/components/chat/blocks/block-card';
        import { ThingCardFace } from './src/components/chat/blocks/thing-card';
        import { ChoicesCardFace } from './src/components/chat/blocks/choices-card-face';
        import { ApprovalCard } from './src/components/ds/approval-card';
        import { Chip } from './src/components/ds/chip';
        import { KanbanCardFace } from './src/components/chat/cards/kanban-card';
        const h = React.createElement;
        const progress = { type: 'progress', title: '결제 화면 정리 진행', items: [
          { label: '결제 수단 목록 화면 정리', status: 'done', detail: 'PR 6110 병합 · dev 확인 끝', ref: { kind: 'story', ref: 'a' } },
          { label: '카드 입력 폼 검증 추가', status: 'active', detail: '테스트 12개 중 7개 통과', percent: 60 },
          { label: '환불 안내 화면', status: 'pending' } ] };
        const mixed = [ { type: 'header', text: '이번 주 결제 화면 현황' }, { type: 'text', text: '목표 화면 셋 중 둘이 끝났고, 환불 안내는 결정이 필요해요.' },
          { type: 'fields', fields: [ { label: '담당', value: '디캄포' }, { label: '마감', value: '12-07' }, { label: '테스트', value: '3221개 통과' }, { label: '막힘', value: '문구 확인 1건' } ] }, { type: 'divider' },
          { type: 'table', columns: ['화면', '상태', '담당'], rows: [ ['결제 수단 목록', '끝', '디캄포'], ['카드 입력 폼', '진행 60%', '디캄포'] ] },
          { type: 'context', text: '디캄포 · 11-30 15:20 갱신' } ];
        const things = [
          { icon: 'assignment_turned_in', kindLabel: '스토리', number: 5061, status: { label: '진행', tone: 'info' }, title: '[블록] 채팅 블록 화면', meta: '담당 디캄포' },
          { icon: 'target', kindLabel: '스프린트', status: { label: '진행 중', tone: 'info' }, title: 'Sprint 12 — 결제 정리', measure: { done: 8, total: 12, label: '작업' }, meta: '11-24 ~ 12-07' },
          { icon: 'description', kindLabel: '문서', status: { label: '초안', tone: 'neutral' }, title: '닫는 표', excerpt: '에이전트가 시키지 않아도 카드가 나와요.' } ];
        const choices = { question: '환불 안내 화면을 어떻게 갈까요?', context: '지금은 환불 규정이 두 곳에 흩어져 있어요.', options: [
          { label: '결제 설정 안으로 모으기', hint: '화면 하나 · 작업 2일', recommended: true }, { label: '지금대로 두기' } ] };
        const kanban = { title: 'Sprint 12', status: 'active', total: 12, counts: { backlog: 2, 'ready-for-dev': 3, 'in-progress': 4, 'in-review': 1, done: 2 }, now: [ { id: 'a', number: 5061, title: '채팅 블록 화면' } ], hasMore: false };
        window.__mountScenes = () => {
          createRoot(document.getElementById('root')).render(h(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' },
            h('div', { id: 'col', style: { width: '640px', padding: '12px', boxSizing: 'border-box' }, className: 'bg-ds-background' },
              h('div', { 'data-case': 'progress' }, h(BlockCard, { blocks: [ progress ], onOpenItem() {} })),
              h('div', { 'data-case': 'mixed' }, h(BlockCard, { blocks: mixed })),
              h('div', { 'data-case': 'things', className: 'flex flex-col gap-2' }, things.map((d, i) => h(ThingCardFace, { key: i, data: d, onOpen() {} }))),
              h('div', { 'data-case': 'choices' }, h(ChoicesCardFace, { data: choices, onChoose() {} })),
              h('div', { 'data-case': 'approval' }, h(ApprovalCard, { label: '결재 요청', title: '결제 수단 두 개 추가', requester: '요청: 미르코', state: { kind: 'resolved', resolution: 'approved', statusLabel: '허용됨' }, children: '무엇을 어떻게 바꾸나 요약' })),
              h('div', { 'data-case': 'kanban' }, h(KanbanCardFace, { summary: kanban, onOpen() {} })),
              h('div', { 'data-case': 'chip' }, h(Chip, { tone: 'neutral' }, '초안')))));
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

async function open(page: Page, dark: boolean) {
  const { js, css } = await build();
  await page.setViewportSize({ width: 1440, height: 1400 });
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
  await page.evaluate(() => (window as unknown as { __mountScenes: () => void }).__mountScenes());
  await page.locator('[data-case="kanban"]').waitFor();
  await page.waitForTimeout(250);
}

const DARK_BASE: string[] = [
  "approval|div|rgb(20, 20, 20)|rgb(56, 56, 56)|0px|590x36",
  "approval|div|rgb(44, 44, 44)|rgb(56, 56, 56)|1px|616x172",
  "chip|span|rgb(60, 60, 60)|rgb(56, 56, 56)|1px|49x28",
  "choices|button|rgb(60, 60, 60)|rgb(56, 56, 56)|1px|550x38",
  "choices|button|rgb(60, 60, 60)|rgb(56, 56, 56)|1px|550x58",
  "choices|div|rgb(44, 44, 44)|rgb(56, 56, 56)|1px|576x282",
  "choices|p|rgb(20, 20, 20)|rgb(56, 56, 56)|0px|550x34",
  "choices|span|rgb(54, 54, 54)|rgb(56, 56, 56)|1px|49x28",
  "kanban|div|rgb(44, 44, 44)|rgb(56, 56, 56)|1px|616x167",
  "kanban|li|rgb(20, 20, 20)|rgb(56, 56, 56)|1px|115x50",
  "kanban|li|rgb(20, 20, 20)|rgb(56, 56, 56)|1px|115x50",
  "kanban|li|rgb(20, 20, 20)|rgb(56, 56, 56)|1px|115x50",
  "kanban|li|rgb(20, 20, 20)|rgb(56, 56, 56)|1px|115x50",
  "kanban|li|rgb(20, 20, 20)|rgb(56, 56, 56)|1px|115x50",
  "kanban|span|rgb(60, 60, 60)|rgb(56, 56, 56)|1px|52x28",
  "mixed|div|rgb(44, 44, 44)|rgb(56, 56, 56)|1px|576x347",
  "mixed|span|rgb(54, 54, 54)|rgb(56, 56, 56)|0px|32x32",
  "progress|div|rgb(44, 44, 44)|rgb(56, 56, 56)|1px|576x264",
  "progress|span|rgb(60, 60, 60)|rgb(56, 56, 56)|1px|69x28",
  "things|button|rgb(44, 44, 44)|rgb(56, 56, 56)|1px|576x108",
  "things|button|rgb(44, 44, 44)|rgb(56, 56, 56)|1px|576x108",
  "things|button|rgb(44, 44, 44)|rgb(56, 56, 56)|1px|576x132",
  "things|span|rgb(54, 54, 54)|rgb(56, 56, 56)|0px|36x36",
  "things|span|rgb(54, 54, 54)|rgb(56, 56, 56)|0px|36x36",
  "things|span|rgb(54, 54, 54)|rgb(56, 56, 56)|0px|36x36",
  "things|span|rgb(60, 60, 60)|rgb(56, 56, 56)|1px|61x28",
];

type Face = { scene: string; tag: string; cls: string; bg: string; w: number; h: number };

/** every element of every card that paints an opaque neutral grey face (150..253), minus what stays on purpose: a button's own face · a track under 8px · code · an avatar */
const greyFaces = (page: Page) => page.evaluate(() => {
  const out: Array<{ scene: string; tag: string; cls: string; bg: string; w: number; h: number }> = [];
  for (const scene of Array.from(document.querySelectorAll('[data-case]')) as HTMLElement[]) {
    for (const el of Array.from(scene.querySelectorAll('*')) as HTMLElement[]) {
      const m = getComputedStyle(el).backgroundColor.match(/^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/);
      if (!m) continue;
      const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])];
      const a = m[4] === undefined ? 1 : Number(m[4]);
      if (a < 0.5 || Math.abs(r - g) > 3 || Math.abs(g - b) > 3 || r >= 253 || r <= 150) continue;
      const box = el.getBoundingClientRect();
      if (box.height <= 8) continue; // a track / a bar
      if (el.matches('button, [role="button"]') || el.closest('pre, code, [data-actor], [data-avatar]')) continue; // the button ITSELF (its quiet face stays) — not what sits inside it
      if (el.matches('[data-slot="ds-chip"]:not([data-tone="neutral"])')) continue; // a chip with a meaning (needs-hand · done · failed · info · action) keeps its soft tint; the NEUTRAL chip is just the word
      out.push({ scene: scene.getAttribute('data-case') ?? '', tag: el.tagName.toLowerCase(), cls: String(el.className).slice(0, 80), bg: getComputedStyle(el).backgroundColor, w: Math.round(box.width), h: Math.round(box.height) });
    }
  }
  return out;
});

const describeFaces = (faces: Face[]) => faces.map((f) => `${f.scene}: <${f.tag}> ${f.bg} ${f.w}x${f.h} «${f.cls}»`).join(' | ');

test.describe('chat card insides — light', () => {
  test('[SID:5158] ⓐ no plain grey face inside a chat card in light (the page is one white)', async ({ page }) => {
    await open(page, false);
    const faces = await greyFaces(page);
    expect(faces, `grey faces still inside the cards: ${describeFaces(faces)}`).toEqual([]);
  });
});

/** every element that paints an opaque dark neutral face (8..150), as a signature: scene · tag · face · border colour · border width · size — a track / bar under 8px left out */
const darkFaces = (page: Page) => page.evaluate(() => {
  const sig: string[] = [];
  for (const scene of Array.from(document.querySelectorAll('[data-case]')) as HTMLElement[]) {
    for (const el of Array.from(scene.querySelectorAll('*')) as HTMLElement[]) {
      const cs = getComputedStyle(el);
      const m = cs.backgroundColor.match(/^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/);
      if (!m || (m[4] !== undefined && Number(m[4]) < 0.5)) continue;
      const r = Number(m[1]);
      if (Math.abs(r - Number(m[2])) > 3 || Math.abs(Number(m[2]) - Number(m[3])) > 3 || r <= 8 || r >= 150) continue;
      const b = el.getBoundingClientRect();
      if (b.height <= 8) continue;
      sig.push([scene.getAttribute('data-case'), el.tagName.toLowerCase(), cs.backgroundColor, cs.borderTopColor, cs.borderTopWidth, `${Math.round(b.width)}x${Math.round(b.height)}`].join('|'));
    }
  }
  return sig.sort();
});

test.describe('chat card insides — dark', () => {
  test('[SID:5158] ⓑ dark is not flattened: every card keeps the dark faces it had', async ({ page }) => {
    await open(page, true);
    // measured on develop before this PR (every face the dark cards always painted: token · border · size) — any face taken away or changed in dark turns this red
    const faces = await darkFaces(page);
    expect(faces).toEqual(DARK_BASE);
    expect(await greyFaces(page)).toEqual([]);
  });
});
