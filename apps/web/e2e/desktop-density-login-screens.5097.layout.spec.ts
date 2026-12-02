/**
 * story 5097 — the press floor of the login-family screens (login · forgot-password · reset-password · reset-required · verify-email · invite · native/oauth-return) is the PHONE's (`touch:`). These 11 buttons are full-width screen buttons whose height the `py-3` padding already makes 44 (py-3 24 + text-sm line 20),
 * so the floor changes nothing on a mouse; the PO ruled «`touch:min-h-ds-touch` only — the mouse picture stays as it is» (12-02). Measured in real Chromium with the real Tailwind build of globals.css; the whole screens need their auth layers, so the CLASS STRING IS READ OUT OF THE SOURCE LINE of each button and put on the
 * same kind of element (`a` · `button`) with the real label (verify-email:177 = the real `buttonVariants({ variant: 'outline' })` plus the source's own suffix).
 * Judgement: 390 touch → every place is min-height 44, ≥ 44 high and wide · 1440 mouse → no place has min-height 44 and every place is still ≥ 44 high (the padding keeps it — nothing shrank) · light and dark. Pictures → `~/.sprintable-shared/nwachukwu/5097-shots/`.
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
const OUT = path.join(os.homedir(), '.sprintable-shared', 'nwachukwu', '5097-shots');

/** verify-email:177 is a template literal `${buttonVariants({ variant: 'outline' })} w-full touch:min-h-ds-touch` — the part after the call, read from THIS source line */
const verifySuffix = (file: string, line: number): string => {
  const text = readFileSync(path.join(WEB, 'src', 'app', file), 'utf8').split('\n')[line - 1] ?? '';
  const m = /\}\s+([^`]*?min-h-ds-touch[^`]*)`/.exec(text);
  if (!m) throw new Error(`no template suffix with the floor on ${file}:${line}`);
  return m[1]!;
};
const classAt = (file: string, line: number): string => {
  const text = readFileSync(path.join(WEB, 'src', 'app', file), 'utf8').split('\n')[line - 1] ?? '';
  const m = /(["'`])([^"'`]*(?<![\w-])(?:touch:)?min-h-ds-touch(?![\w-])[^"'`]*)\1/.exec(text);
  if (!m) throw new Error(`no class string with the floor on ${file}:${line}`);
  return m[2]!;
};

interface Stand { id: string; file: string; line: number; text: string; el: 'a' | 'button' | 'verify' }
const STANDS: Stand[] = [
  { id: 'L1 login/page.tsx:254 Apple button', file: 'login/page.tsx', line: 254, text: 'Apple로 계속하기', el: 'a' },
  { id: 'L2 forgot-password/page.tsx:67 submit', file: 'forgot-password/page.tsx', line: 67, text: '재설정 링크 보내기', el: 'button' },
  { id: 'L3 reset-password/page.tsx:110 button', file: 'reset-password/page.tsx', line: 110, text: '로그인으로 돌아가기', el: 'button' },
  { id: 'L4 reset-password/page.tsx:147 submit', file: 'reset-password/page.tsx', line: 147, text: '비밀번호 바꾸기', el: 'button' },
  { id: 'L5 auth/reset-required/page.tsx:43 button', file: 'auth/reset-required/page.tsx', line: 43, text: '비밀번호 재설정', el: 'button' },
  { id: 'L6 verify-email/page.tsx:158 button', file: 'verify-email/page.tsx', line: 158, text: '인증 메일 다시 보내기', el: 'button' },
  { id: 'L7 verify-email/page.tsx:168 button', file: 'verify-email/page.tsx', line: 168, text: '확인', el: 'button' },
  { id: 'L8 verify-email/page.tsx:177 «앱으로 돌아가기» (buttonVariants outline)', file: 'verify-email/page.tsx', line: 177, text: '앱으로 돌아가기', el: 'verify' },
  { id: 'L9 invite/invite-client.tsx:330 submit', file: 'invite/invite-client.tsx', line: 330, text: '초대 수락', el: 'button' },
  { id: 'L10 invite/invite-client.tsx:345 Google button', file: 'invite/invite-client.tsx', line: 345, text: 'Google로 계속하기', el: 'a' },
  { id: 'L11 native/oauth-return/page.tsx:35 return button', file: 'native/oauth-return/page.tsx', line: 35, text: '앱으로 돌아가기', el: 'a' },
];

let built: { js: string; css: string } | null = null;
async function build() {
  if (built) return built;
  const esbuild = req('esbuild') as typeof import('esbuild');
  const standData = STANDS.map((s) => ({ ...s, cls: s.el === 'verify' ? verifySuffix(s.file, s.line) : classAt(s.file, s.line) }));
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client'; import { NextIntlClientProvider } from 'next-intl';
        import ko from './messages/ko.json';
        import { buttonVariants } from './src/components/ui/button';
        const STANDS = ${JSON.stringify(standData)};
        const h = React.createElement;
        function Stand({ s }) {
          const cls = s.el === 'verify' ? buttonVariants({ variant: 'outline' }) + ' ' + s.cls : s.cls;
          const common = { 'data-site': s.id, className: cls };
          return h(s.el === 'button' || s.el === 'verify' && false ? 'button' : (s.el === 'verify' ? 'a' : s.el), { ...common, ...(s.el === 'button' ? { type: 'button' } : { href: '#' }) }, s.text);
        }
        window.__mount = () => {
          createRoot(document.getElementById('root')).render(h(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' },
            h('div', { id: 'list', style: { padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: '12px', maxWidth: 420 }, className: 'bg-ds-background' },
              ...STANDS.map((s) => h('div', { key: s.id }, h(Stand, { s }))))));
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
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${dark ? 'dark' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-ds-background"><div id="root"></div></body></html>` });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: [] }) });
  });
  page.on('pageerror', (e) => console.log('PAGEERROR', String(e).slice(0, 300)));
  await page.goto('about:blank'); await page.goto('http://preview.test/');
  await page.addScriptTag({ content: js });
  await page.evaluate(() => (window as unknown as { __mount: () => void }).__mount());
  await page.locator('#list').waitFor({ timeout: 8000 });
}

const read = (page: Page, id: string) => page.locator(`[data-site="${id}"]`).first().evaluate((e) => { const b = (e as HTMLElement).getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height), minH: parseFloat(getComputedStyle(e).minHeight) || 0 }; });

test.setTimeout(90_000);
test('TRIPWIRE: the old ui Button default size still carries the all-pointer floor `min-h-11` (the reason L8 is exempt from the mouse min-height check) — when this fails, ui/button.tsx was fixed: remove the L8 exemption above', () => {
  const src = readFileSync(path.join(WEB, 'src', 'components', 'ui', 'button.tsx'), 'utf8');
  expect(/default:\s*\n?\s*"[^"]*\bh-9 min-h-11 min-w-11\b/.test(src)).toBe(true);
});
test('11 places are measured (the seven files that left the 5094 guard\'s frozen list)', () => { expect(STANDS.length).toBe(11); });
for (const dark of [false, true]) {
  const tag = dark ? 'dark' : 'light';
  test.describe(`5097 phone 390 touch ${tag}`, () => {
    test.use({ hasTouch: true, isMobile: true });
    test(`[SID:5097] every login-family button is a real 44 box on a phone (${tag})`, async ({ page }) => {
      mkdirSync(OUT, { recursive: true });
      await open(page, 390, dark);
      for (const x of STANDS) {
        const r = await read(page, x.id);
        expect(r.minH, `${x.id} min-height`).toBe(44);
        expect(r.h, `${x.id} height`).toBeGreaterThanOrEqual(44);
        expect(r.w, `${x.id} width`).toBeGreaterThanOrEqual(44);
      }
      await page.locator('#list').screenshot({ path: path.join(OUT, `buttons-390-${tag}.png`) });
    });
  });
  test.describe(`5097 mouse 1440 ${tag}`, () => {
    test(`[SID:5097] no login-family button carries a 44 floor on a mouse; the padding still keeps it ≥ 44 high (${tag})`, async ({ page }) => {
      mkdirSync(OUT, { recursive: true });
      await open(page, 1440, dark);
      for (const x of STANDS) {
        const r = await read(page, x.id);
        // L8 = the old ui Button's default size (`h-9 min-h-11 min-w-11`: a 44 floor for EVERY pointer that belongs to that component, not to this line) — its mouse min-height stays 44 until ui/button.tsx itself is fixed (see the tripwire below)
        if (x.el !== 'verify') expect(r.minH, `${x.id} min-height`).not.toBe(44);
        expect(r.h, `${x.id} natural height on a mouse (the py-3 padding)`).toBeGreaterThanOrEqual(44);
      }
      await page.locator('#list').screenshot({ path: path.join(OUT, `buttons-1440-${tag}.png`) });
    });
  });
}
