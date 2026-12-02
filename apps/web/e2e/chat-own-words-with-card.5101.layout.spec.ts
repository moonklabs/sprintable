/**
 * story 5101 — an AGENT's own words that came with a card of blocks are in the room beside the card (the words above, the card under them); the server's summary of a card (words_are_summary true) and a message
 * the server did not tell about (an older server) stay the card alone. Measured in Chromium with the REAL ChatBubble + the compiled globals.css; only the data is a stand-in.
 * 390 phone (touch) and 1440 desktop (mouse) × light / dark: the words are on screen (a real box, inside the row), the card is under them and does not overlap them, no horizontal scroll, the summary line never doubles.
 * The pictures go to `~/.sprintable-shared/nwachukwu/5101-shots/`.
 */import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
const OUT = path.join(os.homedir(), '.sprintable-shared', 'nwachukwu', '5101-shots');
const OWN = '뿌리도 짚었는데 — 제 에이전트조차 이 카드를 읽고 나서야 알았어요.';
const SUMMARY = '오늘의 진행\n카드 블록 2개';
const LONG = '긴 글이에요. ' + '카드 위에 에이전트가 직접 쓴 말이 길게 이어져도 줄바꿈이 되어 카드와 겹치지 않아야 해요. '.repeat(6);
const CARD = [{ type: 'header', text: '오늘의 진행' }, { type: 'steps', items: [{ label: 'CI 초록', state: 'done' }, { label: 'QA 판정', state: 'active' }, { label: '병합', state: 'pending' }] }];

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
        import { ReadingPanelProvider } from './src/components/chat/reading-panel-context';
        const now = new Date().toISOString();
        const base = { memo_id: 'c1', attachments: [], created_at: now, sender_avatar_url: null, sender_runtime_type: null, created_by: 'ag', sender_name: '미르코', sender_type: 'agent' };
        const CARD = ${JSON.stringify(CARD)};
        const MESSAGES = [
          { ...base, id: 'own', content: ${JSON.stringify(OWN)}, blocks: CARD, words_are_summary: false },
          { ...base, id: 'longown', content: ${JSON.stringify(LONG)}, blocks: CARD, words_are_summary: false },
          { ...base, id: 'summary', content: ${JSON.stringify(SUMMARY)}, blocks: CARD, words_are_summary: true },
          { ...base, id: 'untold', content: ${JSON.stringify(OWN)}, blocks: CARD },
        ];
        window.__mount = () => {
          window.__dashboardCtx = { currentMemberType: 'human', role: 'admin', currentTeamMemberId: 'me', projectId: 'p1' };
          createRoot(document.getElementById('root')).render(React.createElement(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' }, React.createElement(ToastProvider, null, React.createElement(ReadingPanelProvider, { value: { open: () => {}, close: () => {}, navigateTo: () => {} } },
            React.createElement('div', { id: 'list', style: { padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: '16px' }, className: 'bg-ds-background' },
              ...MESSAGES.map((m) => React.createElement(ChatBubble, { key: m.id, message: m, isMine: false, isGrouped: false, onOpenThread: () => {}, onRespondHitl: async () => {}, hitlAnswer: null, projectId: 'p1', onOpenReadingPanel: () => {} })))))));
        };`,
      resolveDir: WEB, loader: 'tsx',
    },
    bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent', jsx: 'automatic',
    tsconfig: path.join(WEB, 'tsconfig.json'),
    define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_APP_URL': '"https://app.sprintable.ai"' },
    plugins: [
      { name: 'card-5091-stubs', setup(b) {
        b.onResolve({ filter }, (a) => ({ path: a.path, namespace: 'card5091' }));
        b.onLoad({ filter: /.*/, namespace: 'card5091' }, (a) => ({ contents: bodies[a.path]!, loader: 'js', resolveDir: WEB }));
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
  await page.setViewportSize({ width, height: 2600 });
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${dark ? 'dark' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-ds-background text-ds-ink"><div id="root"></div></body></html>` });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: [] }) });
  });
  page.on('pageerror', (e) => console.log('PAGEERROR', String(e).slice(0, 300)));
  await page.goto('about:blank'); await page.goto('http://preview.test/');
  await page.addScriptTag({ content: js });
  await page.evaluate(() => (window as unknown as { __mount: () => void }).__mount());
  await page.locator('#msg-own').waitFor({ timeout: 8000 }).catch(async () => { console.log('BODY', (await page.locator('body').innerText()).slice(0, 400)); throw new Error('mount failed'); });
}

/** what a reader sees of one message: its words node and its card node (boxes), the row's box, and the text */
const seen = (page: Page, id: string) => page.evaluate((id) => {
  const row = document.querySelector(`#msg-${id}`) as HTMLElement;
  const box = (el: Element | null) => { if (!el) return null; const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
  const words = row.querySelector('[data-testid="chat-bubble-blocks-words"]');
  const card = row.querySelector('[data-testid="chat-bubble-blocks"]');
  return { words: box(words), card: box(card), row: box(row), wordsText: words ? (words as HTMLElement).innerText : null, cardText: card ? (card as HTMLElement).innerText : null, rowText: row.innerText, plainText: row.querySelector('[data-testid="chat-bubble-text"]') !== null, scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth };
}, id);
const clipOf = async (page: Page, sel: string, w: number) => { const b = (await page.locator(sel).boundingBox())!; return { x: Math.max(0, b.x - 8), y: Math.max(0, b.y - 8), width: Math.min(w, b.width + 16), height: b.height + 16 }; };

test.setTimeout(60_000);
for (const [name, width, touch] of [['phone', 390, true], ['desktop', 1440, false]] as const) {
  for (const dark of [false, true]) {
    const tag = dark ? 'dark' : 'light';
    test.describe(`own words beside the card — ${name} ${tag}`, () => {
      test.use({ hasTouch: touch, isMobile: touch });
      test(`[SID:5101] ${width}: the agent's own words are on screen above the card (no overlap) · the server's summary and an untold message stay the card alone (${tag})`, async ({ page }) => {
        mkdirSync(OUT, { recursive: true });
        await open(page, dark, width);
        const own = await seen(page, 'own'); const long = await seen(page, 'longown'); const sum = await seen(page, 'summary'); const untold = await seen(page, 'untold');
        for (const id of ['own', 'longown', 'summary', 'untold']) await page.screenshot({ path: path.join(OUT, `${id}-${width}-${tag}.png`), clip: await clipOf(page, `#msg-${id}`, width) });
        for (const [label, v] of [['own', own], ['longown', long]] as const) {
          expect(v.words, `${label}: the words node is drawn`).not.toBeNull();
          expect(v.card, `${label}: the card is drawn`).not.toBeNull();
          expect(v.words!.h, `${label}: the words have a real height`).toBeGreaterThan(10);
          expect(v.words!.w, `${label}: the words have a real width`).toBeGreaterThan(80);
          expect(v.words!.b, `${label}: the words end before the card begins (no overlap)`).toBeLessThanOrEqual(v.card!.t + 1);
          expect(v.words!.l, `${label}: the words stay inside the row`).toBeGreaterThanOrEqual(v.row!.l - 1);
          expect(v.words!.r, `${label}: the words stay inside the row`).toBeLessThanOrEqual(v.row!.r + 1);
          expect(v.cardText, `${label}: the card says its rows`).toContain('QA 판정');
          expect(v.scrollW, `${label}: no sideways scroll`).toBeLessThanOrEqual(v.innerW);
        }
        expect(own.wordsText).toContain('뿌리도 짚었는데');
        expect(long.wordsText).toContain('긴 글이에요');
        expect(long.words!.h, 'long words wrap into several lines').toBeGreaterThan(own.words!.h * 2);
        for (const [label, v] of [['summary', sum], ['untold', untold]] as const) {
          expect(v.words, `${label}: no words node`).toBeNull();
          expect(v.card, `${label}: the card is drawn`).not.toBeNull();
          expect(v.plainText, `${label}: no plain text line`).toBe(false);
        }
        expect(sum.rowText, 'the server summary line is not drawn').not.toContain('카드 블록 2개');
        expect(untold.rowText, 'an untold message draws no own words').not.toContain('뿌리도 짚었는데');
      });
    });
  }
}
