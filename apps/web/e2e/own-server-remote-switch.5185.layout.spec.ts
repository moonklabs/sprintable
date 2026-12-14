/**
 * story 5185 (PO 12-14) — the org's «원격 제어» card on the app's own server's `/desktop` (the phone column used to be the one line «폰으로 다루기는 호스팅 모드에서 쓸 수 있어요»; commit a179a51f8 · story 4829).
 * The page composition is pinned by `page.4829.test.tsx` (the card IS drawn on the own server). This spec is what the PO looks at: the card itself, in the three states the owner of the app's own server meets —
 * off (owner: the switch is there and is OFF), on (owner: the switch is ON, «{date}부터 켜져 있어요»), off (not an owner: no switch — the state and who to ask) — at 1440 and 390, light and dark.
 * Real component (bundled with esbuild — not copied) + the real Tailwind build of globals.css, in Chromium; no server: the API answer is made here (the harness is `remote-off.4583.layout.spec.ts`'s, trimmed).
 * Each scene is an assertion too: an owner has exactly one switch with the state the answer says; a non-owner has NO switch (a dead switch is worse than none) and the owner-only line instead; names `5185-own-{scene}-{L|D}-{width}.png` go to CAPTURE_OUT.
 */
import { mkdirSync, readFileSync } from 'node:fs';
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
        import ko from './messages/ko.json';
        import { DesktopRemoteControlCard } from './src/components/desktop/desktop-remote-control-card';
        const h = React.createElement;
        window.__mount = () => {
          // the phone column of /desktop on the app's own server: the one card (data-testid as the page's)
          createRoot(document.getElementById('root')).render(h(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' },
            h('div', { 'data-testid': 'desktop-col-phone', className: 'min-w-0 space-y-4 p-4' }, h(DesktopRemoteControlCard))));
        };`,
      resolveDir: WEB, loader: 'tsx',
    },
    bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent', jsx: 'automatic',
    tsconfig: path.join(WEB, 'tsconfig.json'),
    define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_APP_URL': '"https://app.sprintable.ai"' },
    plugins: [layoutStubPlugin()],
  });
  const js = out.outputFiles[0]!.text;
  const compiler = await compile(readFileSync(path.join(APP, 'globals.css'), 'utf8'), { base: APP, onDependency: () => {} });
  const css = (optimize as unknown as (c: string, o?: object) => { code: string })(compiler.build(tailwindCandidates(js)), { minify: false }).code;
  built = { js, css };
  return built;
}

const org = (o: { owner: boolean; on: boolean }) => ({
  enabled: o.on, enabled_at: o.on ? '2026-12-14T01:00:00Z' : null, can_change: o.owner, owner_names: ['소유자 A'], connected_setups: 1,
});

async function open(page: Page, o: { width: number; theme: 'L' | 'D'; owner: boolean; on: boolean }) {
  const { js, css } = await build();
  await page.setViewportSize({ width: o.width, height: o.width < 500 ? 844 : 900 });
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') {
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${o.theme === 'D' ? 'dark' : ''}"><head><meta charset="utf-8"><style>${css}</style></head><body class="bg-background text-foreground"><div id="root"></div></body></html>` });
    }
    if (url.pathname === '/api/organizations/org-1/remote-control') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: org(o) }) });
    return route.fulfill({ status: 404, body: '{}' });
  });
  await page.goto('about:blank');
  await page.goto('http://preview.test/');
  const thrown: string[] = [];
  page.on('pageerror', (e) => thrown.push(e.message));
  await page.addScriptTag({ content: js });
  if (!(await page.evaluate(() => typeof (window as unknown as { __mount?: unknown }).__mount === 'function'))) throw new Error(`the bundle did not start: ${thrown.join(' | ') || 'no page error'}`);
  await page.evaluate(() => (window as unknown as { __mount: () => void }).__mount());
}
const frames = (page: Page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1)))));
const outDir = () => { const d = process.env['CAPTURE_OUT'] || test.info().outputDir; mkdirSync(d, { recursive: true }); return d; };

const SCENES = [
  { id: 'off-owner', owner: true, on: false },
  { id: 'on-owner', owner: true, on: true },
  { id: 'off-member', owner: false, on: false },
] as const;

for (const scene of SCENES) {
  for (const theme of ['L', 'D'] as const) {
    for (const width of [1440, 390] as const) {
      test(`[5185] own server /desktop «원격 제어» card · ${scene.id} · ${theme} · ${width}`, async ({ page }) => {
        await open(page, { width, theme, owner: scene.owner, on: scene.on });
        const col = page.getByTestId('desktop-col-phone');
        const card = col.getByTestId('desktop-remote-control');
        await expect(card).toBeVisible();
        const switches = card.getByRole('switch');
        if (scene.owner) {
          await expect(switches).toHaveCount(1); // an owner: exactly one switch …
          await expect(switches).toHaveAttribute('aria-checked', scene.on ? 'true' : 'false'); // … that says what the server says
          await expect(card.getByTestId('desktop-remote-control-owner-only')).toHaveCount(0);
        } else {
          await expect(switches).toHaveCount(0); // not an owner: no switch (a dead switch is worse than none) …
          await expect(card.getByTestId('desktop-remote-control-owner-only')).toContainText('소유자 A'); // … the state and who to ask
        }
        // no «호스팅 모드» line beside the card (the old guidance of story 4829 is not what the own server says any more)
        await expect(col).not.toContainText('호스팅 모드');
        await page.mouse.move(0, 0);
        await frames(page);
        await col.screenshot({ path: path.join(outDir(), `5185-own-${scene.id}-${theme}-${width}.png`) });
      });
    }
  }
}
