/**
 * story 5065 — the row above an artifact's own screen: «← 채팅으로» and «상위 스토리 › 제목», measured in Chromium at 390 (touch phone) · 320 · 1440 with the REAL `ArtifactContextRow` (and the real Tailwind build) in a 16 px gutter like the page frame's.
 * Rules (numbers, not looks): nothing runs past the screen sideways · each link is a 44-tall press on touch (a finger can hit it: `elementFromPoint` at its middle answers as the link) · a very long parent title is cut with an ellipsis INSIDE its link (the row stays one block, the back link keeps its whole word)
 * · the two links never overlap · with neither, nothing is drawn (no empty row, no height). Screenshots (SCREEN_SHOTS) per width.
 */
import { readFileSync, mkdirSync } from 'node:fs';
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
        import { ArtifactContextRow } from './src/components/canvas/artifact-context-row';
        window.__mount = (props) => {
          const root = createRoot(document.getElementById('root'));
          root.render(React.createElement(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' },
            <div id="frame" className="bg-background px-4 py-3 text-foreground"><ArtifactContextRow {...props} /><div id="below" className="h-10 border-t" /></div>));
        };`,
      resolveDir: WEB, loader: 'tsx',
    },
    bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent', jsx: 'automatic',
    tsconfig: path.join(WEB, 'tsconfig.json'),
    define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_APP_URL': '"https://app.sprintable.ai"', 'process.env.NEXT_PUBLIC_EE_ENABLED': '"false"' },
    plugins: [layoutStubPlugin()],
  });
  const js = out.outputFiles[0]!.text;
  const compiler = await compile(readFileSync(path.join(APP, 'globals.css'), 'utf8'), { base: APP, onDependency: () => {} });
  const css = (optimize as unknown as (c: string, o?: object) => { code: string })(compiler.build(tailwindCandidates(js)), { minify: false }).code;
  built = { js, css };
  return built;
}

const ROOM = '32b8cff9-de06-49eb-a4e1-4f328f502bea';
const MSG = 'a7a651c5-bb41-40d8-bd35-12e58bae0a3d';
const LONG_TITLE = '결제 연동 · 오늘 할 일 점검 — 아주 긴 상위 스토리 제목이 이어지고 또 이어져서 한 줄을 훌쩍 넘어가는 경우';

async function open(page: Page, w: number, h: number, props: Record<string, unknown>) {
  const { js, css } = await build();
  await page.setViewportSize({ width: w, height: h });
  await page.unrouteAll();
  await page.route('http://preview.test/**', (route) => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-background text-foreground" style="margin:0"><div id="root"></div></body></html>` }));
  const thrown: string[] = [];
  page.on('pageerror', (e) => thrown.push(e.message));
  await page.addInitScript(() => { (window as unknown as { process: unknown }).process = { env: {} }; });
  await page.goto('about:blank');
  await page.goto('http://preview.test/');
  await page.addScriptTag({ content: js });
  await page.evaluate((p) => (window as unknown as { __mount: (p: unknown) => void }).__mount(p), props);
  await page.waitForTimeout(500);
  if (await page.locator('#frame').count() === 0) throw new Error(`the scene was not drawn — page errors: ${thrown.join(' | ') || 'none'}`);
}

const shot = async (page: Page, name: string) => {
  const dir = process.env['SCREEN_SHOTS'];
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, `${name}.png`) });
};

const measure = (page: Page) => page.evaluate(() => {
  const r = (s: string) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), r: Math.round(b.right), b: Math.round(b.bottom) }; };
  const middleHits = (s: string) => { const e = document.querySelector(s) as HTMLElement | null; if (!e) return null; const b = e.getBoundingClientRect(); const el = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return !!el && (el === e || e.contains(el)); };
  const title = document.querySelector('[data-testid="artifact-parent-link"] span.truncate') as HTMLElement | null;
  return {
    back: r('[data-testid="artifact-back-to-chat"]'), parent: r('[data-testid="artifact-parent-link"]'), row: r('[data-testid="artifact-context"]'), below: r('#below'),
    backAnswers: middleHits('[data-testid="artifact-back-to-chat"]'), parentAnswers: middleHits('[data-testid="artifact-parent-link"]'),
    titleCut: title ? title.scrollWidth > title.clientWidth : null, overflowX: document.documentElement.scrollWidth > innerWidth + 1,
    backWordIntact: (() => { const e = document.querySelector('[data-testid="artifact-back-to-chat"]') as HTMLElement | null; return e ? e.scrollWidth <= e.clientWidth + 1 : null; })(),
  };
});

const both = { backTo: { roomId: ROOM, messageId: MSG }, parent: { kind: 'story', id: 's-1', title: LONG_TITLE } };

test.describe('artifact context row on a touch phone', () => {
  test.use({ hasTouch: true, isMobile: true });

  for (const [w, h] of [[390, 844], [320, 640]] as const) {
    test(`[SID:5065] ${w} × ${h}: both links fit, a long parent title is cut inside its link, no overlap, every press ≥ 44 and answers as itself`, async ({ page }) => {
      await open(page, w, h, both);
      const m = await measure(page);
      console.log(`phone ${w}`, JSON.stringify({ back: m.back, parent: m.parent, row: m.row, titleCut: m.titleCut }));
      expect(m.overflowX, 'nothing runs past the screen sideways').toBe(false);
      expect(m.back!.h, 'the back link is a 44 press').toBeGreaterThanOrEqual(43.5);
      expect(m.parent!.h, 'the parent link is a 44 press').toBeGreaterThanOrEqual(43.5);
      expect(m.parent!.r, 'the parent link ends inside the screen (16 px gutter)').toBeLessThanOrEqual(w - 15);
      expect(m.back!.r <= m.parent!.x + 0.5 || m.back!.b <= m.parent!.y + 0.5, 'the two links do not overlap (side by side or one under the other)').toBe(true);
      expect(m.titleCut, 'the long title is cut with an ellipsis inside its link').toBe(true);
      expect(m.backWordIntact, 'the back link keeps its whole word').toBe(true);
      expect(m.backAnswers && m.parentAnswers, 'a press at the middle of each link answers as that link').toBe(true);
      await shot(page, `artifact-row-phone-${w}`);
    });
  }

  test('[SID:5065] 390: only the way back, only the parent, or neither — nothing drawn for what is not there', async ({ page }) => {
    await open(page, 390, 844, { backTo: { roomId: ROOM, messageId: null }, parent: null });
    let m = await measure(page);
    expect(m.back).not.toBeNull();
    expect(m.parent).toBeNull();
    await open(page, 390, 844, { backTo: null, parent: { kind: 'doc', id: 'd-1', title: '설계 문서' } });
    m = await measure(page);
    expect(m.back).toBeNull();
    expect(m.parent!.x, 'a lone parent link sits at the right').toBeGreaterThan(100);
    await open(page, 390, 844, { backTo: null, parent: null });
    m = await measure(page);
    expect(m.row, 'with neither there is no row at all (no empty box, no height)').toBeNull();
    expect(m.below!.y, 'the content starts right at the top of the frame').toBeLessThanOrEqual(14);
  });
});

test.describe('artifact context row on the desktop', () => {
  test('[SID:5065] 1440: both on one line — the back link at the left, the parent link at the right with its whole title', async ({ page }) => {
    await open(page, 1440, 900, { ...both, parent: { kind: 'story', id: 's-1', title: '결제 흐름 개편' } });
    const m = await measure(page);
    expect(m.overflowX).toBe(false);
    expect(m.back!.x).toBeLessThanOrEqual(20);
    expect(m.parent!.r, 'the parent link ends at the right gutter').toBeGreaterThanOrEqual(1440 - 20 - 2);
    expect(Math.abs(m.back!.y - m.parent!.y), 'one line').toBeLessThanOrEqual(2);
    expect(m.titleCut, 'a short title is not cut').toBe(false);
    await shot(page, 'artifact-row-desk-1440');
  });
});
