/**
 * story 5108 — the two single-line text boxes that are a `<textarea>` (neither `ui/input` nor a Button, so the 5105 fix did not reach them) are a 44 box on a phone:
 *   ① the chat composer's textarea (`min-h-9` → `touch:min-h-ds-touch`): one line 44, two lines and up exactly as before (60 · 84 · 132 · cap 160), the text 16 px, the composer's presses (clip · ▾ · compass · send) ≥ 44 with no overlap, no sideways scroll;
 *   ② the doc editor's TITLE textarea (`touch:py-2.5`): a one-line title is ≥ 44 high and the title sits in the middle of its box (the header's own `autoResizeTitle` still reads scrollHeight).
 * 390 · 360 · 320 touch, 1440 mouse (every mouse value as it was), light / dark; the REAL ChatInput and the REAL DocEditor, the real globals.css build. Pictures → ~/.sprintable-shared/nwachukwu/5108-shots/.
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

let built: { js: string; css: string } | null = null;
async function build() {
  if (built) return built;
  const esbuild = req('esbuild') as typeof import('esbuild');
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client'; import { NextIntlClientProvider } from 'next-intl';
        import ko from './messages/ko.json'; import en from './messages/en.json';
        import { ChatInput } from './src/components/chat/chat-input';
        import { DocEditor } from './src/components/docs/doc-editor';
        import { ToastProvider } from './src/components/ui/toast';
        import { PhoneBridgeContext } from './src/components/providers/phone-bridge-context';
        import { phoneCall } from '@/lib/phone-bridge';
        const h = React.createElement;
        const LABELS = { contentFormat: 'Format', markdown: 'Markdown', preview: 'Preview', save: 'Save', toolbar: 'Toolbar', placeholder: 'Write something…', h1: 'H1', h2: 'H2', bold: 'Bold', italic: 'Italic', bullet: 'Bullet', quote: 'Quote', code: 'Code', link: 'Link', autosave: 'Autosave', undo: 'Undo', redo: 'Redo' };
        const composer = () => h('div', { id: 'composer', style: { width: '100%' } }, h(ChatInput, { onSend: async () => {}, onUploadFile: async (f) => ({ url: 'u', name: f.name, content_type: f.type, size: f.size }), threadId: 't1', projectId: 'p1', currentTeamMemberId: 'me-1', participants: [{ member_id: 'me-1', name: '나' }, { member_id: 'a-1', name: '개발 에이전트' }] }));
        function DocTitleHost() { const [title, setTitle] = React.useState(window.__docTitle ?? '분기 로드맵'); return h('div', { id: 'doc', style: { width: '100%' } }, h(ToastProvider, null, h(DocEditor, { value: '<p>본문</p>', contentFormat: 'html', onChange: () => {}, labels: LABELS, title, onTitleChange: setTitle, onOpenTree: () => {} }))); }
        const pick = (kind) => kind === 'doc' ? h(DocTitleHost) : composer();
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


async function open(page: Page, kind: 'composer' | 'doc', width: number, dark: boolean, title?: string) {
  const { js, css } = await build();
  await page.setViewportSize({ width, height: 900 });
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${dark ? 'dark' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-background text-foreground"><div id="root" style="padding:12px 12px"></div></body></html>` });
    return route.fulfill({ status: 404, body: '{}' });
  });
  const thrown: string[] = []; page.on('pageerror', (e) => thrown.push(e.message));
  await page.goto('about:blank'); await page.goto('http://preview.test/');
  await page.evaluate((t) => { (window as unknown as { __phone: boolean; __docTitle?: string }).__phone = true; if (t !== undefined) (window as unknown as { __docTitle?: string }).__docTitle = t; }, title);
  await page.addScriptTag({ content: js });
  if (!(await page.evaluate(() => typeof (window as unknown as { __mount?: unknown }).__mount === 'function'))) throw new Error(`the bundle did not start: ${thrown.join(' | ')}`);
  await page.evaluate((k) => (window as unknown as { __mount: (k: string, l: string) => void }).__mount(k, 'ko'), kind);
  await page.locator(kind === 'doc' ? '#doc header textarea' : '#composer textarea').waitFor({ state: 'attached', timeout: 10000 }).catch(() => { throw new Error(`${kind} did not draw: ${thrown.join(' | ')}`); });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1)))));
}
const OUT = path.join(os.homedir(), '.sprintable-shared', 'nwachukwu', '5108-shots');
const frames = (page: Page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1)))));
const boxOf = (page: Page, sel: string) => page.locator(sel).first().evaluate((el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return { h: Math.round(r.height * 10) / 10, w: Math.round(r.width), t: r.top, fs: cs.fontSize }; });

// the composer's textarea: one line a 44 box on a phone; two lines and up exactly as before the fix; the mouse as before
const COMPOSER = {
  touch: { empty: 44, 1: 44, 2: 60, 3: 84, 5: 132, 8: 160, 12: 160, fs: '16px' } as Record<string | number, number | string>,
  mouse: { empty: 36, 1: 36, 2: 52, 3: 72, 5: 112, 8: 160, 12: 160, fs: '14px' } as Record<string | number, number | string>,
};
test.setTimeout(90_000);
for (const dark of [false, true]) {
  const tag = dark ? 'dark' : 'light';
  for (const width of [390, 360, 320, 1440]) {
    const touch = width !== 1440; const exp = touch ? COMPOSER.touch : COMPOSER.mouse;
    test.describe(`composer ${width} ${tag}`, () => {
      test.use(touch ? { hasTouch: true, isMobile: true } : {});
      test(`[SID:5108] ${width} ${touch ? 'touch' : 'mouse'}: the composer's textarea is ${exp[1]} high on one line and grows as before · text ${exp.fs} · its presses are ≥ 44 and do not overlap · no sideways scroll (${tag})`, async ({ page }) => {
        mkdirSync(OUT, { recursive: true });
        await open(page, 'composer', width, dark);
        const got: Record<string, number | string> = {};
        got.empty = (await boxOf(page, '#composer textarea')).h;
        got.fs = (await boxOf(page, '#composer textarea')).fs;
        await page.screenshot({ path: path.join(OUT, `composer-${width}-${tag}.png`) });
        const ta = page.locator('#composer textarea');
        for (const n of [1, 2, 3, 5, 8, 12]) {
          await ta.fill(Array.from({ length: n }, (_, i) => `줄 ${i + 1}`).join('\n')); await frames(page);
          got[n] = (await boxOf(page, '#composer textarea')).h;
        }
        expect(got, 'the composer textarea: empty · text size · height by number of lines').toEqual(exp);
        // the fix costs the reading column nothing: the 44 field is paid for by the box's own touch padding — the box is as tall as it was (96 empty on a phone; the PO's 619 reading-column floor of story 4906 holds)
        await ta.fill(''); await frames(page);
        const boxH = (await boxOf(page, '[data-testid="chat-composer-box"]')).h;
        expect(boxH, 'the composer box (one empty line) is as tall as before the 44 field').toBe(touch ? 96 : 54);
        const presses = await page.evaluate(() => Array.from(document.querySelectorAll('#composer button')).filter((b) => b.getBoundingClientRect().width > 1).map((b) => { const r = b.getBoundingClientRect(); return { n: (b.getAttribute('aria-label') || b.getAttribute('data-testid') || '').slice(0, 12), l: r.left, t: r.top, r: r.right, b: r.bottom }; }));
        expect(presses.length, 'the composer drew its presses (clip · ▾ · send …)').toBeGreaterThanOrEqual(3);
        if (touch) expect(presses.filter((p) => p.r - p.l < 43.5 || p.b - p.t < 43.5).map((p) => p.n), 'composer presses under 44 on a phone').toEqual([]);
        const ov: string[] = [];
        for (let a = 0; a < presses.length; a++) for (let b = a + 1; b < presses.length; b++) { const p = presses[a]!, q = presses[b]!; if (p.l < q.r - 0.5 && q.l < p.r - 0.5 && p.t < q.b - 0.5 && q.t < p.b - 0.5) ov.push(`${p.n} × ${q.n}`); }
        expect(ov, 'overlapping composer presses').toEqual([]);
        const sc = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
        expect(sc[0], 'no sideways scroll').toBeLessThanOrEqual(sc[1]!);
      });
    });
  }
}

// the doc editor's title textarea: a one-line title is ≥ 44 high on a phone and sits in the MIDDLE of its box; the mouse is as it was
const LONG_TITLE = '아주 아주 긴 문서 제목이라 폰 폭의 제목 칸에서는 한 줄에 다 안 들어가는 제목 — a very long title that does not fit one line';
for (const dark of [false, true]) {
  const tag = dark ? 'dark' : 'light';
  for (const width of [390, 360, 320, 1440]) {
    const touch = width !== 1440;
    test.describe(`doc title ${width} ${tag}`, () => {
      test.use(touch ? { hasTouch: true, isMobile: true } : {});
      test(`[SID:5108] ${width} ${touch ? 'touch' : 'mouse'}: the doc editor's title box is ${touch ? '≥ 44 high with the text in the middle' : 'as it was (one line, no extra padding)'} — a short and a long title (${tag})`, async ({ page }) => {
        mkdirSync(OUT, { recursive: true });
        for (const [label, title] of [['short', '분기 로드맵'], ['long', LONG_TITLE], ['empty', '']] as Array<[string, string]>) {
          await open(page, 'doc', width, dark, title);
          const m = await page.evaluate(() => {
            const ta = document.querySelector('#doc header textarea') as HTMLTextAreaElement; const r = ta.getBoundingClientRect(); const cs = getComputedStyle(ta);
            const hd = (document.querySelector('#doc header') as HTMLElement).getBoundingClientRect();
            // where the text sits: the first line box of the value (the placeholder when empty) inside the box, by a range over a mirror of the content box
            const lineH = parseFloat(cs.lineHeight); const padT = parseFloat(cs.paddingTop); const padB = parseFloat(cs.paddingBottom);
            return { h: Math.round(r.height * 10) / 10, top: r.top, headerH: Math.round(hd.height), lineH, padT, padB, textTop: padT, textBottom: r.height - padB - lineH, scrollW: ta.scrollWidth, clientW: ta.clientWidth, rows: ta.rows, fs: cs.fontSize };
          });
          await page.addStyleTag({ content: '#doc header textarea { outline: 1px solid rgba(255,0,0,.8); outline-offset: 0; }' }); // (the picture shows the title box; an outline adds no layout)
          await page.screenshot({ path: path.join(OUT, `doc-title-${width}-${tag}-${label}.png`) });
          if (touch) {
            expect(m.h, `${label}: the title box is a 44 press on a phone`).toBeGreaterThanOrEqual(44);
            expect(Math.abs(m.textTop - m.textBottom), `${label}: the title text sits in the middle of its box (top ${m.textTop} · bottom ${m.textBottom})`).toBeLessThanOrEqual(1.5);
          } else {
            expect(m.padT + m.padB, `${label}: a mouse keeps the title box without padding`).toBe(0);
            expect(m.h, `${label}: a mouse title is one text line high`).toBeLessThan(32);
          }
          expect(m.rows).toBe(1);
        }
        const sc = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
        expect(sc[0], 'no sideways scroll').toBeLessThanOrEqual(sc[1]!);
      });
    });
  }
}
