/**
 * story 5067 (K1b) — an organization's event card, measured in Chromium with the REAL components (bundled with esbuild) and the real Tailwind build of globals.css; nothing is signed in, nothing is written.
 * The template card (head · words · fields with a long value · three «publish» buttons: an open one with a long label, a people-only one and a role-only one shut for the viewer) and the card of an event drawn as text:
 * at 390 and at 1440, light and dark, every part stays inside its column (no horizontal scroll), a long label wraps inside its button, the touch parts are at least 44 on touch, and both are THE blocks' card (one `[data-block-card]` each).
 * Pictures: `~/.sprintable-shared/mirko/5067/shots/`.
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
const SHOTS = path.join(os.homedir(), '.sprintable-shared', 'mirko', '5067', 'shots');

let built: { js: string; css: string } | null = null;
async function build() {
  if (built) return built;
  const esbuild = req('esbuild') as typeof import('esbuild');
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client'; import { NextIntlClientProvider } from 'next-intl';
        import ko from './messages/ko.json';
        import { EventBlockCard } from './src/components/chat/event-block-card';
        import { EventTextFallback } from './src/components/chat/event-text-fallback';
        const h = React.createElement;
        const LONG = '결제 수단 목록 화면을 한 곳으로 모으고 환불 안내 문구를 고객 센터 기준으로 통일하면서 접근성 점검까지 이어서 한 번에 끝내는 작업으로 올리기';
        const template = { blocks: [
          { type: 'header', text: '가입 승인 요청 — {{payload.name}}' },
          { type: 'text', text: '새 가입이 들어왔어요. **검토 단계**로 넘길까요? 규칙 \`rule-7\`도 봐 주세요.' },
          { type: 'fields', fields: [ { label: '대상', value: '{{payload.name}}' }, { label: '메모', value: '{{payload.note}}' }, { label: '단계', value: '검토' }, { label: '아주긴라벨'.repeat(18), value: '값' } ] },
          { type: 'actions', actions: [ { label: '승인으로 올리기', definition_key: 'org.acme.approve' }, { label: LONG, definition_key: 'org.acme.long' }, { label: '사람만 반려할 수 있는 단추예요 — 이 글은 아주 길어서 좁은 폰 화면에서 줄이 바뀌어야 하고 까닭 글도 같이 보여야 해요', definition_key: 'org.acme.reject', auth: { human_only: true } }, { label: '관리자만누를수있는단추'.repeat(8), definition_key: 'org.acme.admin', auth: { role: ['admin'] } } ] },
        ] };
        const payload = { name: '가입 흐름 정리', note: '아주긴메모'.repeat(30) };
        window.__mountScenes = (w) => {
          window.__dashboardCtx = { currentMemberType: 'agent', role: 'member', currentTeamMemberId: 'm1' };
          const cap = (t) => h('div', { style: { fontSize: '12px', margin: '14px 0 6px' }, className: 'text-ds-ink-3' }, t);
          createRoot(document.getElementById('root')).render(h(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' },
            h('div', { id: 'col', style: { width: w + 'px', padding: '12px', boxSizing: 'border-box' }, className: 'bg-ds-background' },
              cap('① 틀이 있는 이벤트 카드 — 머리 · 글 · 칸 · 발행 단추(둘은 이 보는 사람에게 닫힘)'), h('div', { 'data-case': 'template' }, h(EventBlockCard, { template, payload })),
              cap('② 틀 없는 이벤트 — 같은 카드(머리 · 사람 글 · 칸)'), h('div', { 'data-case': 'text' }, h(EventTextFallback, { content: '[이벤트] org.acme.signup\\n- plan_name: team', eventKey: 'org.acme.signup', payload: { message: '새 가입이 들어왔어요. 확인 부탁드려요.', plan_name: 'team', owner: 'x'.repeat(60) }, refs: {}, definition: { name: '가입 알림' } })))));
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
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${dark ? 'dark' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-ds-background"><div id="root"></div></body></html>` });
    }
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: [] }) });
  });
  await page.goto('about:blank');
  await page.goto('http://preview.test/');
  await page.addScriptTag({ content: js });
  await page.evaluate((w) => (window as unknown as { __mountScenes: (w: number) => void }).__mountScenes(w), width);
  await page.locator('[data-case="text"] [data-block-card]').waitFor();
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
    test.describe(`event card ${tag}`, () => {
      test.use(width === 390 ? { hasTouch: true, isMobile: true } : {});
      test(`[SID:5067] the event cards are the blocks' card: inside the column, a long label wraps inside its button, shut buttons say why, touch parts at least 44 (${tag})`, async ({ page }) => {
        mkdirSync(SHOTS, { recursive: true });
        await open(page, width, dark);
        const m = await outside(page, '#col');
        expect(m.out, `running past the column: ${m.out.join(' | ')}`).toEqual([]);
        expect(m.scroll[0], 'no horizontal overflow').toBeLessThanOrEqual(m.scroll[1]);
        // both are THE blocks' card — one each, with the card's head
        const shape = await page.evaluate(() => Array.from(document.querySelectorAll('[data-case]')).map((sc) => ({ scene: sc.getAttribute('data-case'), cards: sc.querySelectorAll('[data-block-card]').length, heads: sc.querySelectorAll('[data-block-card] header h3').length })));
        for (const s of shape) { expect(s.cards, `${s.scene}: one card`).toBe(1); expect(s.heads, `${s.scene}: its head`).toBe(1); }
        const buttons = await page.evaluate(() => Array.from(document.querySelectorAll('[data-case="template"] button')).map((b) => { const r = (b as HTMLElement).getBoundingClientRect(); return { h: Math.round(r.height), w: Math.round(r.width), disabled: (b as HTMLButtonElement).disabled, text: (b.textContent || '').slice(0, 20) }; }));
        expect(buttons.length, 'four publish buttons').toBe(4);
        expect(buttons.filter((b) => b.disabled).length, 'the people-only and the role-only are shut for this viewer').toBe(2);
        // nothing of the template card may run past the CARD (the card clips with overflow-hidden, so a document-overflow check passes while a long shut button is cut — dev 11-30, 390): every part sits inside the card and the shut buttons' reasons are on screen
        const clipped = await page.evaluate(() => {
          const card = document.querySelector('[data-case="template"] [data-block-card]') as HTMLElement; const cr = card.getBoundingClientRect(); const out: string[] = [];
          for (const el of Array.from(card.querySelectorAll('*'))) { const r = (el as HTMLElement).getBoundingClientRect(); if (r.width > 1 && r.height > 1 && (r.right > cr.right + 0.5 || r.left < cr.left - 0.5)) out.push(`${el.tagName.toLowerCase()} ${(el.textContent || '').slice(0, 16)} ${Math.round(r.left - cr.left)}..${Math.round(r.right - cr.left)} of ${Math.round(cr.width)}`); }
          const reasons = Array.from(card.querySelectorAll('button[disabled]')).map((b) => { const id = b.getAttribute('aria-describedby'); const p = id ? document.getElementById(id) : null; const r = p?.getBoundingClientRect(); return r ? Math.round(r.width) : 0; });
          return { out, reasons };
        });
        expect(clipped.out, `parts running past the card: ${clipped.out.join(' | ')}`).toEqual([]);
        expect(clipped.reasons.length, 'two shut buttons').toBe(2);
        expect(clipped.reasons.every((w) => w > 20), `a shut button's reason is on screen: widths ${JSON.stringify(clipped.reasons)}`).toBe(true);
        const spilling = await page.evaluate(() => Array.from(document.querySelectorAll('#col button')).filter((b) => (b as HTMLElement).scrollHeight > (b as HTMLElement).clientHeight + 1 || (b as HTMLElement).scrollWidth > (b as HTMLElement).clientWidth + 1).map((b) => (b.textContent || '').slice(0, 24)));
        expect(spilling, `labels spilling out of their button: ${JSON.stringify(spilling)}`).toEqual([]);
        // the words keep their emphasis (PO 11-30: «검토 단계» was bold in the old card and plain in the first new one): the bold run is HEAVIER than the body it sits in, the code run reads as code (mono · its own ground)
        const emphasis = await page.evaluate(() => {
          const p = document.querySelector('[data-case="template"] [data-block-card] p') as HTMLElement;
          const strong = p.querySelector('strong') as HTMLElement; const code = p.querySelector('code') as HTMLElement;
          const w = (el: Element) => Number(getComputedStyle(el).fontWeight);
          return { body: w(p), strong: w(strong), codeFamily: getComputedStyle(code).fontFamily, codeBg: getComputedStyle(code).backgroundColor, bodyBg: getComputedStyle(p).backgroundColor };
        });
        // (the card's words are the ds body at Medium 500: a bold run must be at least 200 heavier — the old card was 600 on 400 — or it is not SEEN as bold. The mono font stack comes from the app's font loader, which this page does not have: the code run is pinned by its class in the unit test, and here by its own ground)
        expect(emphasis.strong - emphasis.body, `bold run ${emphasis.strong} on a body of ${emphasis.body}: at least 200 heavier`).toBeGreaterThanOrEqual(200);
        expect(emphasis.codeBg, 'the code run has its own ground').not.toBe(emphasis.bodyBg);
        if (width === 390) expect(buttons.filter((b) => b.h < 44), `pressable parts under 44: ${JSON.stringify(buttons.filter((b) => b.h < 44))}`).toEqual([]);
        await page.screenshot({ path: path.join(SHOTS, `event-all-${tag}.png`), fullPage: true });
        for (const c of ['template', 'text']) await page.locator(`[data-case="${c}"]`).screenshot({ path: path.join(SHOTS, `event-${c}-${tag}.png`) });
      });
    });
  }
}
