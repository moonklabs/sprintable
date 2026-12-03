/**
 * story 5097 (rewritten by story 5103) — the press floor of the login-family screens is the PHONE's (`touch:`): a phone press is a real 44 box, a MOUSE carries no 44 floor. Story 5097 measured ten hand-built `py-3` buttons
 * (44 on a mouse by padding); story 5103 moved all ten to the ds `<Button size="lg">` (mouse 40 · phone 44), so this spec now measures the REAL ds Button with the props THE SCREEN'S SOURCE passes (variant · size · asChild · className are read from
 * the `<Button …>` tag that holds each place's label key — revert a screen to a hand button and the tag is gone, this goes red). verify-email's «앱으로 돌아가기» stays the real `buttonVariants({ variant: 'outline' })` plus the source's own suffix
 * (found by its text, not by a line number). Judgement: 390 touch → every place is min-height 44, ≥ 44 high and wide · 1440 mouse → no place has a computed min-height of 44, and every place is the desktop control height 40 · light and dark.
 * The ds Button / ds Input heights, colours and the input text size are the 5103 spec's (login-family-ds-controls.5103). Pictures → ~/.sprintable-shared/nwachukwu/5097-shots/.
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

/** the verify-email «앱으로 돌아가기» link is a template literal `${buttonVariants({ variant: 'outline' })} w-full touch:min-h-ds-touch` — the part after the call, found by the call itself (no line number) */
const verifySuffix = (file: string): string => {
  const text = readFileSync(path.join(WEB, 'src', 'app', file), 'utf8').split('\n').find((l) => l.includes("buttonVariants({ variant: 'outline' })")) ?? '';
  const m = /\}\s+([^`]*?min-h-ds-touch[^`]*)`/.exec(text);
  if (!m) throw new Error(`no template suffix with the floor after buttonVariants() in ${file}`);
  return m[1]!;
};
/** the `<Button …>` tag of a screen that holds the label key `anchor` (the opening tag is at most 14 lines above it): its variant · size · asChild · className, read from the source */
const dsProps = (file: string, anchor: string): { variant?: string; size?: string; asChild: boolean; className?: string } => {
  const lines = readFileSync(path.join(WEB, 'src', 'app', file), 'utf8').split('\n');
  const at = lines.findIndex((l) => l.includes(anchor));
  if (at < 0) throw new Error(`${file}: the label «${anchor}» is not in the source`);
  for (let k = at; k >= Math.max(0, at - 14); k--) {
    if (!/<Button\b/.test(lines[k]!)) continue;
    let tag = ''; for (let m = k; m <= at; m++) { tag += ' ' + lines[m]!; if (/>\s*$/.test(lines[m]!) && !lines[m]!.includes('=>') ) break; }
    return { variant: /variant="(\w+)"/.exec(tag)?.[1], size: /size="(\w+)"/.exec(tag)?.[1], asChild: /\basChild\b/.test(tag), className: /className="([^"]*)"/.exec(tag)?.[1] };
  }
  throw new Error(`${file}: «${anchor}» is not inside a ds <Button> any more (a hand-built button is back?)`);
};

interface Stand { id: string; file: string; anchor: string; text: string; el: 'ds' | 'verify' }
const STANDS: Stand[] = [
  { id: 'L1 login/page.tsx Apple button', file: 'login/page.tsx', anchor: "{t('apple')}", text: 'Apple로 계속하기', el: 'ds' },
  { id: 'L2 forgot-password/page.tsx submit', file: 'forgot-password/page.tsx', anchor: "t('submitButton')", text: '재설정 링크 보내기', el: 'ds' },
  { id: 'L3 reset-password/page.tsx back button', file: 'reset-password/page.tsx', anchor: "{t2('signIn')}", text: '로그인으로 돌아가기', el: 'ds' },
  { id: 'L4 reset-password/page.tsx submit', file: 'reset-password/page.tsx', anchor: "t('submitting') : t('submit')", text: '비밀번호 바꾸기', el: 'ds' },
  { id: 'L5 auth/reset-required/page.tsx button', file: 'auth/reset-required/page.tsx', anchor: "t('resetButton')", text: '비밀번호 재설정', el: 'ds' },
  { id: 'L6 verify-email/page.tsx login-here button', file: 'verify-email/page.tsx', anchor: "t('loginHere')", text: '여기서 로그인', el: 'ds' },
  { id: 'L7 verify-email/page.tsx start button', file: 'verify-email/page.tsx', anchor: "t('startButton')", text: '확인', el: 'ds' },
  { id: 'L8 verify-email/page.tsx «앱으로 돌아가기» (buttonVariants outline)', file: 'verify-email/page.tsx', anchor: '', text: '앱으로 돌아가기', el: 'verify' },
  { id: 'L9 invite/invite-client.tsx submit', file: 'invite/invite-client.tsx', anchor: "t('joining') : t('submit')", text: '초대 수락', el: 'ds' },
  { id: 'L10 invite/invite-client.tsx Google button', file: 'invite/invite-client.tsx', anchor: "{t2('google')}", text: 'Google로 계속하기', el: 'ds' },
  { id: 'L11 native/oauth-return/page.tsx return button', file: 'native/oauth-return/page.tsx', anchor: "t('returnButton')", text: '앱으로 돌아가기', el: 'ds' },
];

let built: { js: string; css: string } | null = null;
async function build() {
  if (built) return built;
  const esbuild = req('esbuild') as typeof import('esbuild');
  const standData = STANDS.map((s) => ({ ...s, cls: s.el === 'verify' ? verifySuffix(s.file) : '', props: s.el === 'ds' ? dsProps(s.file, s.anchor) : null }));
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client'; import { NextIntlClientProvider } from 'next-intl';
        import ko from './messages/ko.json';
        import { buttonVariants } from './src/components/ui/button';
        import { Button as DsButton } from './src/components/ds/button';
        const STANDS = ${JSON.stringify(standData)};
        const h = React.createElement;
        function Stand({ s }) {
          if (s.el === 'ds') {
            const p = s.props;
            const cls = p.className || undefined;
            return p.asChild
              ? h(DsButton, { asChild: true, variant: p.variant, size: p.size, className: cls }, h('a', { 'data-site': s.id, href: '#' }, s.text))
              : h(DsButton, { 'data-site': s.id, variant: p.variant, size: p.size, className: cls }, s.text);
          }
          return h('a', { 'data-site': s.id, href: '#', className: buttonVariants({ variant: 'outline' }) + ' ' + s.cls }, s.text);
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
test('11 places are measured (ten ds Buttons the screens pass + verify-email\'s outline link)', () => { expect(STANDS.length).toBe(11); });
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
    test(`[SID:5097] no login-family button carries a 44 floor on a mouse; every one is the desktop control height 40 (${tag})`, async ({ page }) => {
      mkdirSync(OUT, { recursive: true });
      await open(page, 1440, dark);
      for (const x of STANDS) {
        const r = await read(page, x.id);
        expect(r.minH, `${x.id} min-height`).not.toBe(44); // (story 5099: verify-email:177's `buttonVariants()` is no longer the old all-pointer 44 either — the exemption is gone)
        // story 5103: the ten hand-built `py-3` buttons are the ds Button now, and L8 is the ui Button's `buttonVariants()` — both are the desktop control height 40 on a mouse
        expect(r.h, `${x.id} height on a mouse (the desktop control height)`).toBe(40);
      }
      await page.locator('#list').screenshot({ path: path.join(OUT, `buttons-1440-${tag}.png`) });
    });
  });
}
