/**
 * story 5104 — the MFA screen (right after login): its verify button is the ds Button and its code input the ds Input with the SAME classes the login screen's own code input carries
 * (`text-center font-mono text-lg tracking-widest lg:text-lg`), so on a MOUSE (1440) both are 40 high and on a PHONE (390 touch) 44, the code text is 18 px (≥ 16), and a 6-digit code fits inside the input.
 * Real Chromium, real Tailwind build of globals.css, the real ds Button / ds Input; the input's class string is READ FROM THE MFA SOURCE LINE (revert it and this goes red); the button's props are read from the source too.
 * Light and dark. Pictures → ~/.sprintable-shared/nwachukwu/5104-shots/.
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
const OUT = path.join(os.homedir(), '.sprintable-shared', 'nwachukwu', '5104-shots');



const SRC = readFileSync(path.join(WEB, 'src', 'app', 'mfa', 'mfa-client.tsx'), 'utf8');
const lines = SRC.split('\n');
const inputClass = (() => { const i = lines.findIndex((l) => l.includes('tracking-widest')); if (i < 0) throw new Error('no code-input class (tracking-widest) in mfa-client.tsx'); const m = /className="([^"]*)"/.exec(lines[i]!); if (!m) throw new Error('no className on the code-input line'); return m[1]!; })();
const loginTotpClass = (() => { const t = readFileSync(path.join(WEB, 'src', 'app', 'login', 'page.tsx'), 'utf8').split('\n'); const i = t.findIndex((l) => l.includes('tracking-widest')); const m = /className="([^"]*)"/.exec(t[i] ?? ''); if (!m) throw new Error('no login TOTP class'); return m[1]!; })();
const buttonLine = lines.find((l) => /<Button\b/.test(l)) ?? '';
const buttonProps = { variant: /variant="(\w+)"/.exec(buttonLine)?.[1], size: /size="(\w+)"/.exec(buttonLine)?.[1], className: /className="([^"]*)"/.exec(buttonLine)?.[1] };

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
        const B = ${JSON.stringify(buttonProps)}; const IC = ${JSON.stringify(inputClass)};
        window.__mount = () => {
          createRoot(document.getElementById('root')).render(h('div', { id: 'list', style: { padding: '8px 16px', width: '100%' }, className: 'bg-muted' },
            h('div', { id: 'card', className: 'w-full max-w-sm space-y-3 rounded-2xl bg-background p-4 shadow-lg sm:p-8' },
              h(DsInput, { 'data-key': 'code', type: 'text', inputMode: 'numeric', maxLength: 6, defaultValue: '123456', className: IC }),
              h(DsButton, { 'data-key': 'verify', variant: B.variant, size: B.size, className: B.className }, '확인'))));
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
  await page.setViewportSize({ width, height: 900 });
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
  await page.locator('#card').waitFor({ timeout: 8000 });
}
const measure = (page: Page) => page.evaluate(() => { const g = (k: string) => { const el = document.querySelector(`[data-key="${k}"]`) as HTMLInputElement; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return { h: Math.round(r.height * 10) / 10, fs: parseFloat(cs.fontSize), minH: parseFloat(cs.minHeight) || 0, fits: el.scrollWidth <= el.clientWidth, ff: cs.fontFamily }; }; return { code: g('code'), verify: g('verify') }; });

test.setTimeout(120_000);
test('[SID:5104] the MFA source: ds Button primary lg w-full + the code input carries the login TOTP code classes (one family look)', () => {
  expect(buttonProps).toMatchObject({ variant: 'primary', size: 'lg' });
  expect((buttonProps.className ?? '').split(/\s+/)).toContain('w-full');
  expect(inputClass).toBe(loginTotpClass);
  expect(SRC).not.toMatch(/@\/components\/ui\/input/);
});
for (const dark of [false, true]) {
  const tag = dark ? 'dark' : 'light';
  test(`[SID:5104] 1440 mouse: the verify button and the code input are 40 high · the code text is 18 px · six digits fit (${tag})`, async ({ page }) => {
    mkdirSync(OUT, { recursive: true });
    await open(page, 1440, dark);
    const m = await measure(page);
    await page.locator('#card').screenshot({ path: path.join(OUT, `mfa-1440-${tag}.png`) });
    expect(m.verify.h, 'verify button height').toBeCloseTo(40, 0);
    expect(m.code.h, 'code input height').toBeCloseTo(40, 0);
    expect(m.code.fs, 'code text size').toBe(18);
    expect(m.code.fits, 'six digits fit inside the input').toBe(true);
    expect(Math.round(m.verify.minH) === 44 || Math.round(m.code.minH) === 44, 'no 44 floor on a mouse').toBe(false);
  });
  test.describe(`touch 390 ${tag}`, () => {
    test.use({ hasTouch: true, isMobile: true });
    test(`[SID:5104] 390 touch: both are ≥ 44 high · the code text is ≥ 16 px · six digits fit (${tag})`, async ({ page }) => {
      mkdirSync(OUT, { recursive: true });
      await open(page, 390, dark);
      const m = await measure(page);
      await page.locator('#card').screenshot({ path: path.join(OUT, `mfa-390-${tag}.png`) });
      expect(m.verify.h).toBeGreaterThanOrEqual(43.5);
      expect(m.code.h).toBeGreaterThanOrEqual(43.5);
      expect(m.code.fs).toBeGreaterThanOrEqual(16);
      expect(m.code.fits, 'six digits fit inside the input on a phone').toBe(true);
    });
  });
}
