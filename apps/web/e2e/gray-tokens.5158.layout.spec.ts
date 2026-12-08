/**
 * story 5158 — PR ① (tokens): the light page is ONE white, grey is kept for a moment (hover / selected / pressed) and for functional faces; dark does not move.
 * Measured in Chromium with the REAL components (bundled with esbuild) and the real Tailwind build of globals.css — computed colours, not class names, so reverting any of
 * the token values or the hover / selected source moves turns this red.
 *   ⓐ light: page (body) = card = white (255) — no grey page behind white cards.
 *   ⓒ light: a hovered row (#f4f4f4) is lighter than a selected row (#ececec); a selected row stays selected under the pointer; a plain row has no face.
 *   ⓔ light: an unanswered choice row = the secondary button's quiet face (#f4f4f4); the chosen one is one step darker (#ececec).
 *   dark: body #1e1e1e, choice rows #3c3c3c (the values they always had).
 * Nothing is signed in, nothing is written: the page is a local stub (`http://preview.test`).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { expect, test, type Locator, type Page } from '@playwright/test';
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
        import { ChoicesCardFace } from './src/components/chat/blocks/choices-card-face';
        import { Button } from './src/components/ds/button';
        import { Card } from './src/components/ds/card';
        import { ListRow } from './src/components/ds/list-row';
        const h = React.createElement;
        const face = { question: '환불 안내 화면을 어떻게 갈까요?', options: [ { label: '결제 설정 안으로 모으기', recommended: true }, { label: '지금대로 두기' } ] };
        window.__mount = () => {
          createRoot(document.getElementById('root')).render(h(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' },
            h('div', { id: 'col', style: { width: '480px', padding: '12px', boxSizing: 'border-box' } },
              h('div', { 'data-case': 'card' }, h(Card, { style: { padding: '12px' } }, '카드 면')),
              h('div', { 'data-case': 'choices-open' }, h(ChoicesCardFace, { data: face })),
              h('div', { 'data-case': 'choices-chosen' }, h(ChoicesCardFace, { data: { ...face, chosen: { index: 0, by: '윤재' } } })),
              h('div', { 'data-case': 'secondary' }, h(Button, { variant: 'secondary' }, '반려')),
              h('div', { 'data-case': 'accent', className: 'bg-accent' }, '고른 항목(bg-accent)'),
              h('div', { 'data-case': 'muted', className: 'bg-muted' }, '올려놓은 면(bg-muted)'),
              h('div', { 'data-case': 'rows' },
                h(ListRow, { title: '고른 줄', selected: true, 'data-row': 'selected' }),
                h(ListRow, { title: '올려놓을 줄', 'data-row': 'hover' }),
                h(ListRow, { title: '그냥 줄', 'data-row': 'plain' })))));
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
  await page.setViewportSize({ width: 600, height: 900 });
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') {
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${dark ? 'dark' : ''}"><head><meta charset="utf-8"><style>${css}</style></head><body class="bg-background text-foreground"><div id="root"></div></body></html>` });
    }
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: [] }) });
  });
  await page.goto('about:blank');
  await page.goto('http://preview.test/');
  await page.addScriptTag({ content: js });
  await page.evaluate(() => (window as unknown as { __mount: () => void }).__mount());
  await page.locator('[data-case="rows"]').waitFor();
}

/** the face of an element once its colour transition has finished: the same value twice in a row (a fixed wait would read a half-way grey) */
async function face(loc: Locator): Promise<string> {
  let last = '';
  for (let i = 0; i < 40; i++) {
    const now = await loc.evaluate((el) => getComputedStyle(el).backgroundColor);
    if (now === last) return now;
    last = now;
    await loc.page().waitForTimeout(60);
  }
  throw new Error(`face of ${await loc.evaluate((el) => el.outerHTML.slice(0, 80))} did not settle (last ${last})`);
}

const rgb = (n: number) => `rgb(${n}, ${n}, ${n})`;

test.describe('[SID:5158] gray tokens — light is one white, grey only for a moment', () => {
  test('ⓐ light: the page and the card are the same white', async ({ page }) => {
    await open(page, false);
    expect(await face(page.locator('body'))).toBe(rgb(255));
    expect(await face(page.locator('[data-case="card"] > div'))).toBe(rgb(255));
  });

  test('ⓒ light: a hovered row (#f4f4f4) is lighter than a selected row (#ececec); a selected row stays selected under the pointer', async ({ page }) => {
    await open(page, false);
    const selected = page.locator('[data-row="selected"]');
    const hover = page.locator('[data-row="hover"]');
    const plain = page.locator('[data-row="plain"]');
    expect(await face(plain)).toBe('rgba(0, 0, 0, 0)'); // a plain row has no face: the white of the page shows
    expect(await face(selected)).toBe(rgb(236));
    await hover.hover();
    expect(await face(hover)).toBe(rgb(244));
    expect(await face(hover)).not.toBe(await face(selected));
    await selected.hover();
    expect(await face(selected)).toBe(rgb(236)); // hovering the selected row does not lighten it
    // the shadcn names the screens still read: «selected» = bg-accent (one step darker), «hover» = bg-muted
    expect(await face(page.locator('[data-case="accent"]'))).toBe(rgb(236));
    expect(await face(page.locator('[data-case="muted"]'))).toBe(rgb(244));
  });

  test('ⓔ light: an unanswered choice row = the secondary button face (#f4f4f4) ≠ the chosen one (#ececec)', async ({ page }) => {
    await open(page, false);
    const secondary = await face(page.locator('[data-case="secondary"] button'));
    const open0 = await face(page.locator('[data-case="choices-open"] li button').first());
    const open1 = await face(page.locator('[data-case="choices-open"] li button').nth(1));
    const chosen = await face(page.locator('[data-case="choices-chosen"] li button[aria-pressed="true"]'));
    const notChosen = await face(page.locator('[data-case="choices-chosen"] li button[aria-pressed="false"]'));
    expect(secondary).toBe(rgb(244));
    expect(open0).toBe(secondary);
    expect(open1).toBe(secondary);
    expect(chosen).toBe(rgb(236));
    expect(chosen).not.toBe(open0);
    expect(notChosen).toBe(secondary);
    // hover: an unanswered row goes one step darker (so it is visibly under the pointer) · the chosen row stays on its own face
    const first = page.locator('[data-case="choices-open"] li button').first();
    await first.hover();
    expect(await face(first)).toBe(rgb(236));
    const chosenBtn = page.locator('[data-case="choices-chosen"] li button[aria-pressed="true"]');
    await chosenBtn.hover();
    expect(await face(chosenBtn)).toBe(rgb(236));
  });

  test('dark does not move: body #1e1e1e · choice rows #3c3c3c (chosen too)', async ({ page }) => {
    await open(page, true);
    expect(await face(page.locator('body'))).toBe(rgb(30));
    expect(await face(page.locator('[data-case="choices-open"] li button').first())).toBe(rgb(60));
    expect(await face(page.locator('[data-case="choices-chosen"] li button[aria-pressed="true"]'))).toBe(rgb(60));
    expect(await face(page.locator('[data-row="selected"]'))).toBe(rgb(60));
    expect(await face(page.locator('[data-case="accent"]'))).toBe(rgb(20)); // dark selected = muted = #141414 (unchanged)
    expect(await face(page.locator('[data-case="muted"]'))).toBe(rgb(20));
  });
});
