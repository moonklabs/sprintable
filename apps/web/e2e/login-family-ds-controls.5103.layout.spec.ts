/**
 * story 5103 — the login-family screens (login · register · forgot-password · reset-password · reset-required · verify-email · invite · native/oauth-return): every button and input is the ds Button / ds Input,
 * so on a MOUSE (1440) they are one height — 40 — and on a PHONE (390 touch) ≥ 44, with the input text 16 px on a phone. The text links and the invite tabs that had no phone floor (17~20 · 36 high) are 44 on a phone and
 * keep their own line on a mouse (5102 rule A). Measured in real Chromium with the real Tailwind build of globals.css: the REAL ds Button / ds Input with the props the screens pass; the links and the tab as the class string
 * READ FROM THEIR SOURCE LINES (revert a line and this goes red). Light and dark; the Apple button (ds Button asChild + a black/white override) is checked for its colours, and the brand button for the SAME colours as
 * the hand-built one it replaced. Pictures → ~/.sprintable-shared/nwachukwu/5103-shots/.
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
const OUT = path.join(os.homedir(), '.sprintable-shared', 'nwachukwu', '5103-shots');


/** the class string on the line that holds `anchor` (the className on that line or on the next two) */
const classNear = (file: string, anchor: string): string => {
  const lines = readFileSync(path.join(WEB, 'src', file), 'utf8').split('\n');
  const i = lines.findIndex((l) => l.includes(anchor));
  if (i < 0) throw new Error(`${file}: anchor «${anchor}» not found`);
  for (let k = i; k <= i + 2; k++) { const m = /className=(?:"([^"]*)"|\{`([^`]*)`\})/.exec(lines[k] ?? ''); if (m) return (m[1] ?? m[2]!).replace(/\$\{[^}]*\}/g, ''); }
  // the tab: the class is a cn('…', …) string
  for (let k = i; k <= i + 6; k++) { const m = /'(relative -mb-px[^']*)'/.exec(lines[k] ?? ''); if (m) return m[1]!; }
  throw new Error(`${file}: no className near «${anchor}»`);
};
const acceptLines = readFileSync(path.join(WEB, 'src', 'app', 'invite', 'accept', 'page.tsx'), 'utf8').split('\n');
// the CTA is the ds Button asChild that holds the «goToChatButton» label (its opening tag is at most 4 lines above) — not just any Button in the file
const acceptBtn = (() => {
  const at = acceptLines.findIndex((l) => l.includes("t('goToChatButton')"));
  if (at < 0) throw new Error("invite/accept/page.tsx: the «goToChatButton» label is gone");
  for (let k = at; k >= Math.max(0, at - 4); k--) { const m = /<Button asChild variant="(\w+)" size="(\w+)"([^>]*)>/.exec(acceptLines[k]!); if (m) return m; }
  throw new Error('invite/accept/page.tsx: the «goToChatButton» CTA is no longer a ds <Button asChild variant size>');
})();
type E = { id: string; kind: 'dsbtn' | 'dsbtnlink' | 'dsinput' | 'link' | 'tab'; variant?: string; size?: string; cls: string; text?: string; expect: 'press40' | 'input40' | 'link' | 'tab' };
const APPLE = classNear('app/login/page.tsx', 'variant="primary" size="lg" className="w-full gap-2');  // (the Apple Button's own className — read from the login page source)
const ENTRIES: E[] = [
  { id: 'ds Button primary lg (the 8 brand buttons)', kind: 'dsbtn', variant: 'primary', cls: 'w-full', text: '계속하기', expect: 'press40' },
  { id: 'ds Button asChild primary lg (the brand links)', kind: 'dsbtnlink', variant: 'primary', cls: 'w-full', text: '계속하기', expect: 'press40' },
  { id: 'ds Button asChild Apple (black/white override)', kind: 'dsbtnlink', variant: 'primary', cls: APPLE, text: 'Apple로 계속하기', expect: 'press40' },
  { id: 'ds Button asChild secondary gap-3 (Google)', kind: 'dsbtnlink', variant: 'secondary', cls: 'w-full gap-3', text: 'Google로 계속', expect: 'press40' },
  { id: 'ds Button asChild (invite/accept server page CTA — props read from its source)', kind: 'dsbtnlink', variant: acceptBtn[1]!, size: acceptBtn[2]!, cls: (/className="([^"]*)"/.exec(acceptBtn[3]!)?.[1] ?? ''), text: '채팅으로 가기', expect: 'press40' },
  { id: 'ds Input (the five inputs)', kind: 'dsinput', cls: '', expect: 'input40' },
  { id: 'link forgot-password:block', kind: 'link', cls: classNear('app/forgot-password/page.tsx', 'href="/login" className="flex'), expect: 'link' },
  { id: 'link forgot-password:inline', kind: 'link', cls: classNear('app/forgot-password/page.tsx', 'href="/login" className="inline-flex'), expect: 'link' },
  { id: 'link reset-password', kind: 'link', cls: classNear('app/reset-password/page.tsx', 'href="/forgot-password"'), expect: 'link' },
  { id: 'link verify-email error', kind: 'link', cls: classNear('app/verify-email/page.tsx', 'href="/login" className="flex'), expect: 'link' },
  { id: 'link invite error', kind: 'link', cls: classNear('app/invite/invite-client.tsx', 'href="/login" className="inline-flex'), expect: 'link' },
  { id: 'link invite-accept decline', kind: 'link', cls: classNear('app/invite/accept/invite-accept-client.tsx', 'href={chatsHref}'), expect: 'link' },
  { id: 'tab invite signup/login', kind: 'tab', cls: classNear('app/invite/invite-client.tsx', "'relative -mb-px") + ' text-foreground', text: '회원가입', expect: 'tab' },
];
let built: { js: string; css: string } | null = null;
async function build() {
  if (built) return built;
  const esbuild = req('esbuild') as typeof import('esbuild');
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client';
        import { Button as DsButton } from './src/components/ds/button';
        import { Input as DsInput } from './src/components/ds/input';
        const h = React.createElement;
        const ENTRIES = ${JSON.stringify(ENTRIES)};
        window.__mount = () => {
          createRoot(document.getElementById('root')).render(h('div', { id: 'list', style: { padding: '8px 16px', width: '100%', maxWidth: 384 }, className: 'bg-ds-background text-ds-ink' },
            ...ENTRIES.map((e) => {
              let el;
              if (e.kind === 'dsbtn') el = h(DsButton, { 'data-key': e.id, variant: e.variant, size: 'lg', className: e.cls }, e.text);
              else if (e.kind === 'dsbtnlink') el = h(DsButton, { asChild: true, variant: e.variant, size: e.size || 'lg', className: e.cls }, h('a', { 'data-key': e.id, href: '#' }, e.text));
              else if (e.kind === 'dsinput') el = h(DsInput, { 'data-key': e.id, type: 'password', placeholder: '비밀번호' });
              else if (e.kind === 'tab') el = h('button', { 'data-key': e.id, type: 'button', className: e.cls }, e.text);
              else el = h('a', { 'data-key': e.id, href: '#', className: e.cls }, '로그인으로 돌아가기');
              return h('div', { key: e.id, 'data-card': e.id, className: 'text-center', style: { margin: '8px 0' } }, el);  // (the real cards of these screens are text-center — a link that is not a plain block must still sit in the middle)
            })));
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
  await page.locator('#list').waitFor({ timeout: 8000 });
}
type M = { h: number; fs: number; minH: number; bg: string; fg: string; mid: number };
const measure = (page: Page) => page.evaluate(() => Object.fromEntries(Array.from(document.querySelectorAll('[data-key]')).map((e) => { const el = e as HTMLElement; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); const card = el.closest('[data-card]') as HTMLElement; const cr = card.getBoundingClientRect(); const rg = document.createRange(); rg.selectNodeContents(el); const tr = rg.getBoundingClientRect(); return [el.getAttribute('data-key')!, { h: Math.round(r.height * 10) / 10, fs: parseFloat(cs.fontSize), minH: parseFloat(cs.minHeight) || 0, bg: cs.backgroundColor, fg: cs.color, mid: Math.round(Math.abs((tr.left + tr.right) / 2 - (cr.left + cr.right) / 2) * 10) / 10 }]; }))) as Promise<Record<string, M>>;
const rgb = (s: string) => s.replace(/\s+/g, '');

test.setTimeout(120_000);
for (const dark of [false, true]) {
  const tag = dark ? 'dark' : 'light';
  test(`[SID:5103] 1440 mouse: buttons and inputs are ONE height — 40 · links and the tab keep their own line (no 44 floor) · Apple is black/white · brand = the old hand-built colour (${tag})`, async ({ page }) => {
    mkdirSync(OUT, { recursive: true });
    await open(page, 1440, dark);
    const m = await measure(page);
    await page.locator('#list').screenshot({ path: path.join(OUT, `family-1440-${tag}.png`) });
    const wrong: string[] = [];
    for (const e of ENTRIES) {
      const r = m[e.id]!;
      if (e.expect === 'press40' || e.expect === 'input40') { if (Math.abs(r.h - 40) > 0.6) wrong.push(`${e.id}: ${r.h} high on a mouse (expected 40)`); }
      else { if (e.expect === 'link' && r.mid > 2) wrong.push(`${e.id}: the link text is ${r.mid}px off the card's middle (a flex link needs justify-center in a text-center card)`); if (Math.round(r.minH) === 44) wrong.push(`${e.id}: a 44 floor on a mouse`); if (e.expect === 'link' && r.h >= 40) wrong.push(`${e.id}: ${r.h} high (a text link keeps its line)`); if (e.expect === 'tab' && Math.abs(r.h - 36) > 0.6) wrong.push(`${e.id}: ${r.h} high (the tab keeps its 36)`); }
    }
    // Apple HIG: the button is BLACK on a light page and WHITE on a dark one by its own classes (the brand colour happens to be the same today — a theme change must not move Apple's button)
    for (const w of ['bg-black', 'text-white', 'dark:bg-white', 'dark:text-black']) if (!APPLE.split(/\s+/).includes(w)) wrong.push(`the Apple Button's own className lost «${w}»`);
    const apple = m['ds Button asChild Apple (black/white override)']!; const brand = m['ds Button primary lg (the 8 brand buttons)']!;
    if (rgb(apple.bg) !== (dark ? 'rgb(255,255,255)' : 'rgb(0,0,0)') || rgb(apple.fg) !== (dark ? 'rgb(0,0,0)' : 'rgb(255,255,255)')) wrong.push(`Apple colours ${apple.bg} / ${apple.fg}`);
    if (rgb(brand.bg) !== (dark ? 'rgb(255,255,255)' : 'rgb(0,0,0)')) wrong.push(`brand button colour ${brand.bg} is not the old brand colour`);
    expect(wrong, wrong.join('\n')).toEqual([]);
  });
  test.describe(`touch 390 ${tag}`, () => {
    test.use({ hasTouch: true, isMobile: true });
    test(`[SID:5103] 390 touch: every button, input, link and tab is ≥ 44 high · the input text is 16 px (${tag})`, async ({ page }) => {
      mkdirSync(OUT, { recursive: true });
      await open(page, 390, dark);
      const m = await measure(page);
      await page.locator('#list').screenshot({ path: path.join(OUT, `family-390-${tag}.png`) });
      const wrong: string[] = [];
      for (const e of ENTRIES) { const r = m[e.id]!; if (e.expect === 'link' && r.mid > 2) wrong.push(`${e.id}: the link text is ${r.mid}px off the card's middle`); if (r.h < 43.5) wrong.push(`${e.id}: ${r.h} high on touch`); if (e.expect === 'input40' && r.fs !== 16) wrong.push(`${e.id}: input text ${r.fs}px on a phone (expected 16)`); }
      expect(wrong, wrong.join('\n')).toEqual([]);
    });
  });
}
