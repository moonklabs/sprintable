/**
 * story 5158 — the «손 필요» look of the chat cards, measured in Chromium with the REAL components (bundled with esbuild) and the real Tailwind build of globals.css; nothing is signed in, nothing is written.
 * Before: a card that needs a person's hand wore a 4 px amber bar down its left side (impeccable's «side-tab» shape) while its head already said the same in words. Now the head carries ONE chip (colour + word) and
 * the card edge is the same on all four sides. At 390 and 1440, light and dark: no card has a side bar, every needs-hand chip sits inside its card (and, in a card with a head, inside the head row, not on top of the
 * label), nothing runs past the column, and an answered card has no chip. Pictures + the rendered page (for the impeccable pass) go to `~/.sprintable-shared/yuna/5158/pr-a/`.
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
// (`YUNA_SHOT_SET=before` files the pictures of an old build next to the new ones, so the PR can show both)
const SHOTS = path.join(os.homedir(), '.sprintable-shared', 'yuna', '5158', 'pr-a', process.env['YUNA_SHOT_SET'] ?? 'after');

let built: { js: string; css: string } | null = null;
async function build() {
  if (built) return built;
  const esbuild = req('esbuild') as typeof import('esbuild');
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client'; import { NextIntlClientProvider } from 'next-intl';
        import ko from './messages/ko.json';
        import { ApprovalCard, ApprovalActions } from './src/components/ds/approval-card';
        import { BlockCard } from './src/components/chat/blocks/block-card';
        import { ChoicesCardFace } from './src/components/chat/blocks/choices-card-face';
        import { ChoicesAnswerBlock } from './src/components/chat/blocks/answer-blocks';
        const h = React.createElement;
        const LONG = '긴 이름의 선택지 — 결제 수단 목록 화면을 한 곳으로 모으고 환불 안내 문구를 고객 센터 기준으로 통일하면서 접근성 점검까지 이어서 한 번에 끝내는 작업';
        const choices = { type: 'choices', index: 1, question: '환불 안내 화면을 어떻게 갈까요?', context: '지금은 환불 규정이 두 곳에 흩어져 있어요.', options: [
          { value: 'a', label: '결제 설정 안으로 모으기', hint: '화면 하나 · 작업 2일', recommended: true }, { value: 'b', label: LONG }, { value: 'c', label: '지금대로 두기' } ] };
        const head = { type: 'header', text: '결제 화면 개편 — 결정이 필요해요' };
        const answers = { '1': { value: 'a', label: '결제 설정 안으로 모으기', by: { id: 'u', name: '윤재' }, at: '2026-11-30T10:00:00+00:00' } };
        const face = { question: '환불 안내 화면을 어떻게 갈까요?', options: [ { label: '결제 설정 안으로 모으기', recommended: true }, { label: '지금대로 두기' } ] };
        window.__mountScenes = (w) => {
          const cap = (t) => h('div', { style: { fontSize: '12px', margin: '14px 0 6px' }, className: 'text-ds-ink-3' }, t);
          const P = { conversationId: 'c1', messageId: 'm1' };
          const slot = (a) => (b) => h(ChoicesAnswerBlock, { block: b, answers: a, ...P });
          const card = (blocks, a) => h(BlockCard, { blocks, answerSlot: slot(a), frame: a ? undefined : { needsHand: '결정이 필요해요' } });
          const approval = (state, extra) => h(ApprovalCard, { label: '결재 요청', title: '로그인 화면 문구를 새 안으로 바꿔요', requester: '요청: 미르코 · 오늘 오후 2:10', state, ...extra },
            h('p', { className: 'm-0' }, '가입 완료 화면과 로그인 실패 문구 두 곳이 바뀌어요.'));
          const act = { kind: 'pending', view: 'act', needsHandLabel: '내 결재가 필요해요', actions: h(ApprovalActions, { approveLabel: '승인', rejectLabel: '반려', onApprove() {}, onReject() {} }) };
          createRoot(document.getElementById('root')).render(h(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' },
            h('div', { id: 'col', style: { width: w + 'px', padding: '12px', boxSizing: 'border-box' }, className: 'bg-ds-background' },
              cap('① 결재 요청 — 내 손이 필요 (+ 위험 칩)'), h('div', { 'data-case': 'approval-act' }, approval(act, { risk: { level: 'high', label: '위험 높음' } })),
              cap('② 결재 요청 — 이미 처리됨 (칩 없음)'), h('div', { 'data-case': 'approval-done' }, approval({ kind: 'resolved', resolution: 'approved', statusLabel: '승인됨' })),
              cap('③ 선택지 카드 (열림)'), h('div', { 'data-case': 'choices-open' }, h(ChoicesCardFace, { data: face })),
              cap('④ 선택지 카드 (고른 뒤)'), h('div', { 'data-case': 'choices-chosen' }, h(ChoicesCardFace, { data: { ...face, chosen: { index: 0, by: '윤재' } } })),
              cap('⑤ 한 글 = 한 카드 — 머리 + 선택지 (열림)'), h('div', { 'data-case': 'block-open' }, card([head, choices], null)),
              cap('⑥ 같은 카드 — 답을 받은 뒤'), h('div', { 'data-case': 'block-answered' }, card([head, choices], answers)),
              cap('⑦ 머리 없이 선택지만 (칩이 제 줄에)'), h('div', { 'data-case': 'block-bare' }, card([choices], null)))));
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
  await page.setViewportSize({ width: Math.max(width, 320), height: 1400 });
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
  await page.locator('[data-case="block-bare"]').waitFor();
  await page.waitForTimeout(250);
}

for (const width of [390, 1440]) {
  for (const dark of [false, true]) {
    const tag = `${width}-${dark ? 'dark' : 'light'}`;
    test.describe(`needs-hand chip ${tag}`, () => {
      test.use(width === 390 ? { hasTouch: true, isMobile: true } : {});
      test(`[SID:5158] a card that needs a hand says so in ONE chip, never with a bar down its side; the chip sits inside the card and clear of the label; nothing runs past the column (${tag})`, async ({ page }) => {
        mkdirSync(SHOTS, { recursive: true });
        await open(page, width, dark);
        // (the pictures and the page are filed BEFORE the checks, so a failing build still leaves what it looked like)
        await page.screenshot({ path: path.join(SHOTS, `chips-all-${tag}.png`), fullPage: true });
        writeFileSync(path.join(SHOTS, `chips-${tag}.html`), await page.content());
        // 1) no card has a side bar: the left edge is as thin as the right, and no part of the card's own class list is a side-border colour
        const cards = await page.evaluate(() => Array.from(document.querySelectorAll('[data-case]')).map((sc) => {
          const c = sc.firstElementChild as HTMLElement; // (each scene's root IS the card)
          const cs = getComputedStyle(c);
          return { scene: sc.getAttribute('data-case'), left: cs.borderLeftWidth, right: cs.borderRightWidth, leftColor: cs.borderLeftColor, rightColor: cs.borderRightColor };
        }));
        for (const c of cards) {
          expect(c.left, `${c.scene}: left edge as thin as right`).toBe(c.right);
          expect(c.leftColor, `${c.scene}: left edge the same colour as right`).toBe(c.rightColor);
        }
        // 1b) no rounded box anywhere in the column wears a bar down ONE side (impeccable's «side-tab»): the left edge is never thicker than the right
        const bars = await page.evaluate(() => Array.from(document.querySelectorAll('#col *')).filter((el) => {
          const cs = getComputedStyle(el);
          return parseFloat(cs.borderLeftWidth) > parseFloat(cs.borderRightWidth) + 0.5 && parseFloat(cs.borderTopLeftRadius) > 0;
        }).map((el) => `${el.tagName.toLowerCase()}.${(el.getAttribute('class') ?? '').split(' ').slice(0, 3).join('.')}`));
        expect(bars, `a bar down one side: ${bars.join(' | ')}`).toEqual([]);
        // 2) the chips: which scenes have one, and exactly one each
        const chipCount = await page.evaluate(() => Object.fromEntries(Array.from(document.querySelectorAll('[data-case]')).map((sc) => [sc.getAttribute('data-case'), sc.querySelectorAll('[data-needs-hand="true"]').length])));
        expect(chipCount).toEqual({ 'approval-act': 1, 'approval-done': 0, 'choices-open': 1, 'choices-chosen': 0, 'block-open': 1, 'block-answered': 0, 'block-bare': 1 });
        // 2b) the order of emphasis on the choices card: the CHOSEN answer's edge is the strongest line; the «추천» row keeps the ordinary edge (the chip says «추천»)
        const edge = await page.evaluate(() => {
          const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
          const rgb = (c: string) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = '#000'; ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); const d = ctx.getImageData(0, 0, 1, 1).data; return [d[0]!, d[1]!, d[2]!]; };
          const lum = ([r, g, b]: number[]) => { const f = (v: number) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!); };
          const contrast = (a: number[], b: number[]) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi! + 0.05) / (lo! + 0.05); };
          const one = (scene: string, sel: string) => {
            const btn = document.querySelector(`[data-case="${scene}"] ${sel}`) as HTMLElement;
            const card = document.querySelector(`[data-case="${scene}"]`)!.firstElementChild as HTMLElement;
            const bc = getComputedStyle(btn).borderTopColor;
            if (/^rgba\(.*,\s*0\)$/.test(bc) || bc === 'transparent') return 1; // story 5158: an answer row with no line has no edge at all (contrast 1)
            return contrast(rgb(bc), rgb(getComputedStyle(card).backgroundColor));
          };
          return { recommended: one('choices-open', 'li:first-child button'), chosen: one('choices-chosen', 'button[aria-pressed="true"]'), plain: one('choices-open', 'li:last-child button') };
        });
        expect(edge.recommended, `«추천» row edge ${edge.recommended.toFixed(2)} must be weaker than the chosen row edge ${edge.chosen.toFixed(2)}`).toBeLessThan(edge.chosen);
        expect(edge.recommended, '«추천» row keeps the same edge as the other rows').toBeCloseTo(edge.plain, 1);
        // 3) every chip is inside its card, and in the head row it does not sit on top of its neighbours
        const geo = await page.evaluate(() => Array.from(document.querySelectorAll('[data-needs-hand="true"]')).map((chip) => {
          const card = (chip.closest('[data-case]') as HTMLElement).firstElementChild as HTMLElement;
          const cr = card.getBoundingClientRect(); const r = chip.getBoundingClientRect();
          const row = chip.parentElement as HTMLElement;
          const sibs = Array.from(row.children).filter((n) => n !== chip && !(n as HTMLElement).contains(chip)).map((n) => (n as HTMLElement).getBoundingClientRect()).filter((b) => b.width > 1 && b.height > 1);
          const overlap = sibs.some((b) => r.left < b.right - 0.5 && r.right > b.left + 0.5 && r.top < b.bottom - 0.5 && r.bottom > b.top + 0.5);
          return { scene: (chip.closest('[data-case]') as HTMLElement).getAttribute('data-case'), inside: r.left >= cr.left - 0.5 && r.right <= cr.right + 0.5 && r.top >= cr.top - 0.5 && r.bottom <= cr.bottom + 0.5, overlap, h: Math.round(r.height) };
        }));
        for (const g of geo) { expect(g.inside, `${g.scene}: chip inside its card`).toBe(true); expect(g.overlap, `${g.scene}: chip clear of its neighbours`).toBe(false); }
        // 4) nothing runs past the column, no horizontal scroll
        const m = await page.evaluate(() => {
          const col = (document.querySelector('#col') as HTMLElement).getBoundingClientRect();
          const out: string[] = [];
          for (const el of document.querySelectorAll('#col *')) {
            const r = (el as HTMLElement).getBoundingClientRect();
            if (r.width <= 1 || r.height <= 1) continue;
            if (r.right > col.right + 0.5 || r.left < col.left - 0.5) out.push(`${el.tagName.toLowerCase()} ${Math.round(r.left - col.left)}..${Math.round(r.right - col.left)} of ${Math.round(col.width)}`);
          }
          return { out, scroll: [document.documentElement.scrollWidth, document.documentElement.clientWidth] };
        });
        expect(m.out, `running past the column: ${m.out.join(' | ')}`).toEqual([]);
        expect(m.scroll[0], 'no horizontal overflow').toBeLessThanOrEqual(m.scroll[1]);
      });
    });
  }
}
