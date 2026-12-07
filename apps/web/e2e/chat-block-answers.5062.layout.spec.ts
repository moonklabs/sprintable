/**
 * story 5062 (K2) — the pressable blocks, measured in Chromium with the REAL components (bundled with esbuild) and the real Tailwind build of globals.css; nothing is signed in, nothing is written.
 * A choices card (open · answered) and an actions card (open · pressed), with a long label: at 390 and at 1440, light and dark, every part stays inside its column (no horizontal scroll), the touch parts are at
 * least 44 high on touch, and a long label wraps instead of widening the card. Pictures: `~/.sprintable-shared/mirko/5062/shots/`.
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
const SHOTS = path.join(os.homedir(), '.sprintable-shared', 'mirko', '5062', 'shots');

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
        import { ChoicesAnswerBlock, ActionsAnswerBlock } from './src/components/chat/blocks/answer-blocks';
        const h = React.createElement;
        const LONG = '긴 이름의 선택지 — 결제 수단 목록 화면을 한 곳으로 모으고 환불 안내 문구를 고객 센터 기준으로 통일하면서 접근성 점검까지 이어서 한 번에 끝내는 작업';
        const choices = { type: 'choices', index: 1, question: '환불 안내 화면을 어떻게 갈까요?', context: '지금은 환불 규정이 두 곳에 흩어져 있어요.', options: [
          { value: 'a', label: '결제 설정 안으로 모으기', hint: '화면 하나 · 작업 2일', recommended: true }, { value: 'b', label: LONG, hint: '문서 링크로 연결' }, { value: 'c', label: '지금대로 두기' } ] };
        const actions = { type: 'actions', index: 2, actions: [ { value: 'go', label: '배포하기', style: 'primary' }, { value: 'stop', label: '배포 취소하고 이전 버전으로 되돌리기', style: 'danger', confirm: '되돌릴 수 없어요.' }, { value: 'later', label: '나중에' }, { value: 'x', label: LONG } ] };
        const head = { type: 'header', text: '결제 화면 개편 — 결정이 필요해요' };
        const answers = { '1': { value: 'a', label: '결제 설정 안으로 모으기', by: { id: 'u', name: '윤재' }, at: '2026-11-30T10:00:00+00:00' }, '2': { value: 'go', label: '배포하기', by: { id: 'u', name: '윤재' }, at: '2026-11-30T10:00:00+00:00' } };
        window.__mountScenes = (w) => {
          const cap = (t) => h('div', { style: { fontSize: '12px', margin: '14px 0 6px' }, className: 'text-ds-ink-3' }, t);
          const P = { conversationId: 'c1', messageId: 'm1' };
          const slot = (a) => (b) => (b.type === 'choices' ? h(ChoicesAnswerBlock, { block: b, answers: a, ...P }) : h(ActionsAnswerBlock, { block: b, answers: a, ...P }));
          const card = (blocks, a) => h(BlockCard, { blocks, answerSlot: slot(a), frame: a ? undefined : { needsHand: '결정이 필요해요' } });
          createRoot(document.getElementById('root')).render(h(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' },
            h('div', { id: 'col', style: { width: w + 'px', padding: '12px', boxSizing: 'border-box' }, className: 'bg-ds-background' },
              cap('① 한 글 = 한 카드 — 머리 · 선택지 · 단추 (열림)'), h('div', { 'data-case': 'open' }, card([head, choices, actions], null)),
              cap('② 같은 카드 — 답을 받은 뒤'), h('div', { 'data-case': 'answered' }, card([head, choices, actions], answers)),
              cap('③ 머리 없이 선택지만'), h('div', { 'data-case': 'bare' }, card([choices], null)),
              cap('④ 머리 + 선택지만 (아래 빈 띠가 없어야 함)'), h('div', { 'data-case': 'headchoices' }, card([head, choices], null)))));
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
  await page.locator('[data-case="headchoices"]').waitFor();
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
    test.describe(`answer blocks ${tag}`, () => {
      test.use(width === 390 ? { hasTouch: true, isMobile: true } : {});
      test(`[SID:5062] one message is ONE card (head · question · buttons on one ground, no empty strip); it stays inside the column, wrap long labels, and the touch parts are at least 44 (${tag})`, async ({ page }) => {
        mkdirSync(SHOTS, { recursive: true });
        await open(page, width, dark);
        const m = await outside(page, '#col');
        expect(m.out, `running past the column: ${m.out.join(' | ')}`).toEqual([]);
        expect(m.scroll[0], 'no horizontal overflow').toBeLessThanOrEqual(m.scroll[1]);
        const buttons = await page.evaluate(() => Array.from(document.querySelectorAll('#col button')).map((b) => { const r = (b as HTMLElement).getBoundingClientRect(); return { h: Math.round(r.height), w: Math.round(r.width), text: (b.textContent || '').slice(0, 20) }; }));
        expect(buttons.length, 'the cards drew their buttons').toBeGreaterThanOrEqual(8);
        // a long label wraps INSIDE its button (the button grows) — it never spills out of the pill
        const spilling = await page.evaluate(() => Array.from(document.querySelectorAll('#col button')).filter((b) => (b as HTMLElement).scrollHeight > (b as HTMLElement).clientHeight + 1).map((b) => (b.textContent || '').slice(0, 24)));
        expect(spilling, `labels spilling out of their button: ${JSON.stringify(spilling)}`).toEqual([]);
        if (width === 390) expect(buttons.filter((b) => b.h < 44 || b.w < 44), `pressable parts under 44: ${JSON.stringify(buttons.filter((b) => b.h < 44 || b.w < 44))}`).toEqual([]);
        // ONE MESSAGE = ONE CARD: in every scene exactly one card holds the head, the question and the buttons — never a box each — and no empty strip sits under the head
        const shape = await page.evaluate(() => Array.from(document.querySelectorAll('[data-case]')).map((sc) => {
          const cards = sc.querySelectorAll('[data-block-card]');
          const card = cards[0] as HTMLElement | undefined;
          const head = card?.querySelector('header');
          const body = head ? (head.nextElementSibling as HTMLElement | null) : null;
          const kids = body ? Array.from(body.children).map((c) => Math.round((c as HTMLElement).getBoundingClientRect().height)) : [];
          const outerBoxes = sc.querySelectorAll('[data-block="choices"], [data-block="actions"]');
          return {
            scene: sc.getAttribute('data-case'), cards: cards.length,
            choicesInside: card ? card.querySelectorAll('[data-block="choices"]').length : 0, actionsInside: card ? card.querySelectorAll('[data-block="actions"]').length : 0, anyOutside: outerBoxes.length - (card ? card.querySelectorAll('[data-block="choices"], [data-block="actions"]').length : 0),
            bodyHeight: body ? Math.round(body.getBoundingClientRect().height) : null, emptyBody: body ? kids.length === 0 || kids.every((x) => x === 0) : false,
          };
        }));
        for (const sc of shape) {
          expect(sc.cards, `${sc.scene}: one card`).toBe(1);
          expect(sc.anyOutside, `${sc.scene}: nothing outside the card`).toBe(0);
          expect(sc.emptyBody, `${sc.scene}: no empty strip under the head`).toBe(false);
          expect(sc.choicesInside, `${sc.scene}: the question is inside`).toBe(1);
        }
        expect(shape.find((x) => x.scene === 'open')!.actionsInside, 'open: the buttons are inside the same card').toBe(1);
        // an OPEN decision says «결정이 필요해요» once, in a chip (5158: no bar down the card's side); once answered the card is plain
        const chips = await page.evaluate(() => Object.fromEntries(Array.from(document.querySelectorAll('[data-case]')).map((sc) => [sc.getAttribute('data-case'), sc.querySelectorAll('[data-block-card] [data-needs-hand="true"]').length])));
        expect(chips).toEqual({ open: 1, answered: 0, bare: 1, headchoices: 1 });
        const sides = await page.evaluate(() => Array.from(document.querySelectorAll('[data-block-card]')).map((c) => { const cs = getComputedStyle(c); return cs.borderLeftWidth === cs.borderRightWidth; }));
        expect(sides.every(Boolean), 'no side bar on any card').toBe(true);
        // a pressed card rests: the pressed button says it is pressed, the others are disabled
        const pressedState = await page.evaluate(() => Array.from(document.querySelectorAll('[data-case="answered"] [data-block="actions"] button')).map((b) => ({ pressed: b.getAttribute('aria-pressed'), disabled: (b as HTMLButtonElement).disabled })));
        expect(pressedState.filter((s) => s.pressed === 'true').length).toBe(1);
        expect(pressedState.filter((s) => !s.disabled && s.pressed !== 'true')).toEqual([]);
        await page.screenshot({ path: path.join(SHOTS, `onecard-all-${tag}.png`), fullPage: true });
        for (const c of ['open', 'answered', 'bare', 'headchoices']) await page.locator(`[data-case="${c}"]`).screenshot({ path: path.join(SHOTS, `onecard-${c}-${tag}.png`) });
      });
    });
  }
}
