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

/** story 5185 (PO 12-14): the shared layout stubs make `redirect()` a no-op, so a page that redirects away from the card still «rendered» here and the spec could not see it. On THIS spec `next/navigation`'s `redirect` throws like Next's does — a page that leaves for the briefing is a red scene, not a green one */
function redirectThrows(): import('esbuild').Plugin {
  return {
    name: 'redirect-throws',
    setup(b) {
      b.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'next/navigation', namespace: 'redirect-throws' }));
      b.onLoad({ filter: /.*/, namespace: 'redirect-throws' }, () => ({
        loader: 'js',
        contents: "export const redirect = (u) => { throw new Error('NEXT_REDIRECT ' + u); }; export const usePathname = () => '/desktop'; export const useRouter = () => ({ push() {}, replace() {}, refresh() {}, back() {}, prefetch() {} }); export const useSearchParams = () => new URLSearchParams(); export const notFound = () => { throw new Error('NEXT_NOT_FOUND'); };",
      }));
    },
  };
}
let built: { js: string; css: string } | null = null;
let builtPage: { js: string; css: string } | null = null;
/** the FULL pages (PO 12-14: a card cut out of its page says nothing about the page): the real `/desktop` page function and the real `/desktop/remote-on` page, bundled as they are, with the own server's marker in `process.env` */
async function buildPages() {
  if (builtPage) return builtPage;
  const esbuild = req('esbuild') as typeof import('esbuild');
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client'; import { NextIntlClientProvider } from 'next-intl';
        import ko from './messages/ko.json';
        import DesktopPage from './src/app/(authenticated)/desktop/page';
        import DesktopRemoteOnPage from './src/app/(authenticated)/desktop/remote-on/page';
        import { appNav } from './src/components/desktop/desktop-remote-on';
        import { TopBarProvider } from './src/components/nav/top-bar-context';
        const h = React.createElement;
        appNav.to = (url) => { window.__navTo = url; }; // the hand-over to the app is a custom-scheme link: the harness records it
        window.__mountPage = async (kind) => {
          const tree = kind === 'desktop' ? await DesktopPage() : h(DesktopRemoteOnPage);
          createRoot(document.getElementById('root')).render(h(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' }, h(TopBarProvider, null, tree)));
        };`,
      resolveDir: WEB, loader: 'tsx',
    },
    bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent', jsx: 'automatic',
    tsconfig: path.join(WEB, 'tsconfig.json'),
    define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_APP_URL': '"https://app.sprintable.ai"' },
    plugins: [redirectThrows(), layoutStubPlugin()],
  });
  const js = out.outputFiles[0]!.text;
  const compiler = await compile(readFileSync(path.join(APP, 'globals.css'), 'utf8'), { base: APP, onDependency: () => {} });
  const css = (optimize as unknown as (c: string, o?: object) => { code: string })(compiler.build(tailwindCandidates(js)), { minify: false }).code;
  builtPage = { js, css };
  return builtPage;
}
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

// ── the full pages (PO 12-14) ─────────────────────────────────────────────────────────────────────────────────────────────
async function openPage(page: Page, o: { kind: 'desktop' | 'remote-on'; width: number; theme: 'L' | 'D'; owner: boolean; on: boolean; hash?: string }): Promise<{ thrown: string[]; puts: Array<{ method: string; body: string }> }> {
  const { js, css } = await buildPages();
  const state = { on: o.on };
  const puts: Array<{ method: string; body: string }> = [];
  await page.setViewportSize({ width: o.width, height: o.width < 500 ? 844 : 900 });
  await page.unrouteAll();
  // the page asks its own backend whether this is a server host (`serverHostMode()`): answered here — «no» — so the result never depends on what listens on this machine's port 8000
  await page.route('http://api.preview.test/**', (route) => route.fulfill({ status: 404, body: '{}' }));
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') {
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${o.theme === 'D' ? 'dark' : ''}"><head><meta charset="utf-8"><style>${css}</style></head><body class="bg-background text-foreground"><div id="root"></div></body></html>` });
    }
    if (url.pathname === '/api/organizations/org-1/remote-control') {
      if (route.request().method() === 'PUT') { state.on = true; puts.push({ method: 'PUT', body: route.request().postData() ?? '' }); }
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: org({ owner: o.owner, on: state.on }) }) });
    }
    return route.fulfill({ status: 404, body: '{}' });
  });
  // the app's own server: the marker the page reads (`isEmbeddedServer()`), no public address (not a server host), NO download switch (the app's own server never has one — with it set the redirect hid the card, PO 12-14)
  await page.addInitScript(() => {
    (window as unknown as { process: unknown }).process = { env: { SPRINTABLE_EMBEDDED: '1', SPRINTABLE_API_ORIGIN: 'http://api.preview.test' } };
    (window as unknown as { __dashboardCtx: unknown }).__dashboardCtx = { orgMemberships: [{ orgId: 'org-1', orgName: '문클랩스' }] };
  });
  await page.goto('about:blank');
  await page.goto(`http://preview.test/${o.hash ?? ''}`);
  const thrown: string[] = [];
  page.on('pageerror', (e) => thrown.push(e.message));
  await page.addScriptTag({ content: js });
  if (!(await page.evaluate(() => typeof (window as unknown as { __mountPage?: unknown }).__mountPage === 'function'))) throw new Error(`the page bundle did not start: ${thrown.join(' | ') || 'no page error'}`);
  await page.evaluate((k) => (window as unknown as { __mountPage: (k: string) => Promise<void> }).__mountPage(k), o.kind);
  return { thrown, puts };
}

for (const [theme, width] of [['L', 1440], ['L', 390], ['D', 1440], ['D', 390]] as const) {
  test(`[5185] own server /desktop FULL page · owner · off · ${theme} · ${width}: the card sits in the phone column, no gap where the guidance was`, async ({ page }) => {
    const { thrown } = await openPage(page, { kind: 'desktop', width, theme, owner: true, on: false });
    const col = page.getByTestId('desktop-col-phone');
    await expect(col.getByTestId('desktop-remote-control'), `page text: ${(await page.locator('body').innerText()).slice(0, 300)} · errors: ${thrown.join(' | ').slice(0, 600)}`).toBeVisible();
    await expect(col.getByRole('switch')).toHaveCount(1);
    await expect(page.locator('body')).not.toContainText('호스팅 모드'); // the old guidance is nowhere on the page
    await expect(page.getByTestId('desktop-columns')).toBeVisible();
    // no overlap · no horizontal scroll · the card is the first thing in its column (nothing drawn above it: no gap where the guidance line was)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    const [c, k] = [await col.boundingBox(), await col.getByTestId('desktop-remote-control').boundingBox()];
    expect(c && k, 'column and card drawn').toBeTruthy();
    expect(Math.abs(k!.y - c!.y), 'the card starts at the top of its column').toBeLessThanOrEqual(2);
    await page.mouse.move(0, 0); await frames(page);
    await page.screenshot({ path: path.join(outDir(), `5185-own-desktop-full-off-owner-${theme}-${width}.png`), fullPage: true });
  });
}

for (const [theme, width] of [['L', 1440], ['L', 390], ['D', 1440], ['D', 390]] as const) {
  test(`[5185] own server /desktop/remote-on FULL page (#then=pair) · owner · before and after [켜기] · ${theme} · ${width}`, async ({ page }) => {
    const { puts } = await openPage(page, { kind: 'remote-on', width, theme, owner: true, on: false, hash: '#then=pair' });
    const turnOn = page.getByRole('button', { name: '켜기' });
    await expect(turnOn).toBeVisible();
    await expect(page.locator('body')).not.toContainText('호스팅 모드'); // not the guidance line any more
    await page.mouse.move(0, 0); await frames(page);
    await page.screenshot({ path: path.join(outDir(), `5185-own-remoteon-full-before-${theme}-${width}.png`), fullPage: true });
    expect(puts, 'nothing was sent before [켜기]').toEqual([]);
    await turnOn.click();
    await expect(page.getByTestId('remote-on-done')).toBeVisible();
    expect(puts, '[켜기] sent exactly one PUT with enabled:true').toEqual([{ method: 'PUT', body: JSON.stringify({ enabled: true }) }]);
    await page.mouse.move(0, 0); await frames(page);
    await page.screenshot({ path: path.join(outDir(), `5185-own-remoteon-full-after-${theme}-${width}.png`), fullPage: true });
    // [켜기] was the only thing that switched it on, and it hands back to the app's pairing (the link is recorded here, never followed)
    await expect.poll(() => page.evaluate(() => (window as unknown as { __navTo?: string }).__navTo ?? '')).toContain('pair');
  });
}
