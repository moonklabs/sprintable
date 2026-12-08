/**
 * story 5158 — PR ④ (approvals inbox): the list's section bands and the neutral labels (chip · secondary badge) sit on the page's one white in light — a line and weight, no grey band, no grey label face; dark does not move.
 * Meaningful badges keep their soft tint (success · info · warning · destructive).
 * Measured in Chromium with the REAL components (bundled with esbuild) and the real Tailwind build of globals.css — computed colours, so putting any of those faces back turns this red.
 *   ⓐ light: no section header and no neutral badge paints a plain grey face (neutral 150..253).
 *   ⓑ dark: the same parts still paint the dark faces they always had (pinned per element: token · border · size, measured on develop before this PR).
 * Nothing is signed in, nothing is written: the page is a local stub (`http://preview.test`).
 */
import { readFileSync } from 'node:fs';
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
        import { SectionHeader } from './src/components/ds/section-header';
        import { Badge } from './src/components/ui/badge';
        const h = React.createElement;
        window.__mountScenes = () => {
          createRoot(document.getElementById('root')).render(h(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' },
            h('div', { id: 'col', style: { width: '520px', padding: '12px', boxSizing: 'border-box' }, className: 'bg-ds-background' },
              h('div', { 'data-case': 'headers', className: 'overflow-hidden rounded-ds-control border border-ds-line bg-ds-surface' },
                h(SectionHeader, { title: '내 차례', tone: 'needs-hand', level: 2 }),
                h(SectionHeader, { title: '진행 중', level: 2, collapsed: false, onToggle() {} }),
                h(SectionHeader, { title: '채널', level: 3, trailing: '3' })),
              h('div', { 'data-case': 'badges', className: 'flex flex-wrap gap-2 pt-3' },
                h(Badge, { variant: 'chip' }, '문서 결재'), h(Badge, { variant: 'chip' }, '머지'), h(Badge, { variant: 'secondary' }, '보류 중'),
                h(Badge, { variant: 'success' }, '승인'), h(Badge, { variant: 'info' }, '검토'), h(Badge, { variant: 'warning' }, '대기'), h(Badge, { variant: 'destructive' }, '반려'))))); 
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
  await page.setViewportSize({ width: 1440, height: 1400 });
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') {
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${dark ? 'dark' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-ds-background text-ds-ink"><div id="root"></div></body></html>` });
    }
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: [] }) });
  });
  await page.goto('about:blank');
  await page.goto('http://preview.test/');
  await page.addScriptTag({ content: js });
  await page.evaluate(() => (window as unknown as { __mountScenes: () => void }).__mountScenes());
  await page.locator('[data-case="headers"]').waitFor();
  await page.waitForTimeout(250);
}

const DARK_BASE: string[] = [
  "badges|span|rgba(20, 20, 20, 1)|rgba(56, 56, 56, 1)|1px",
  "badges|span|rgba(20, 20, 20, 1)|rgba(56, 56, 56, 1)|1px",
  "badges|span|rgba(20, 20, 20, 1)|rgba(56, 56, 56, 1)|1px",
  "headers|div|rgba(20, 20, 20, 1)|rgba(56, 56, 56, 1)|0px",
  "headers|div|rgba(20, 20, 20, 1)|rgba(56, 56, 56, 1)|0px",
  "headers|div|rgba(20, 20, 20, 1)|rgba(56, 56, 56, 1)|0px",
];

type Face = { scene: string; tag: string; cls: string; bg: string; w: number; h: number };

/** every element of every card that paints an opaque neutral grey face (150..253), minus what stays on purpose: a button's own face · a track under 8px · code · an avatar */
const greyFaces = (page: Page) => page.evaluate(() => {
  const norm = (c: string) => { const k = document.createElement('canvas'); k.width = k.height = 1; const x = k.getContext('2d')!; x.clearRect(0, 0, 1, 1); x.fillStyle = '#000'; x.fillStyle = c; x.fillRect(0, 0, 1, 1); const d = x.getImageData(0, 0, 1, 1).data; return `rgba(${d[0]}, ${d[1]}, ${d[2]}, ${Math.round((d[3] / 255) * 100) / 100})`; }; // oklch() and friends come back as written — read them through a canvas
  const out: Array<{ scene: string; tag: string; cls: string; bg: string; w: number; h: number }> = [];
  for (const scene of Array.from(document.querySelectorAll('[data-case]')) as HTMLElement[]) {
    for (const el of Array.from(scene.querySelectorAll('*')) as HTMLElement[]) {
      const m = norm(getComputedStyle(el).backgroundColor).match(/^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/);
      if (!m) continue;
      const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])];
      const a = m[4] === undefined ? 1 : Number(m[4]);
      if (a < 0.5 || Math.abs(r - g) > 3 || Math.abs(g - b) > 3 || r >= 253 || r <= 150) continue;
      const box = el.getBoundingClientRect();
      if (box.height <= 8) continue; // a track / a bar
      if (el.matches('button, [role="button"]') || el.closest('pre, code, [data-doc-code-shell], [data-avatar]')) continue; // the button ITSELF (its quiet face stays) — not what sits inside it
      out.push({ scene: scene.getAttribute('data-case') ?? '', tag: el.tagName.toLowerCase(), cls: String(el.className).slice(0, 80), bg: norm(getComputedStyle(el).backgroundColor), w: Math.round(box.width), h: Math.round(box.height) });
    }
  }
  return out;
});

const describeFaces = (faces: Face[]) => faces.map((f) => `${f.scene}: <${f.tag}> ${f.bg} ${f.w}x${f.h} «${f.cls}»`).join(' | ');

test.describe('inbox parts — light', () => {
  test('[SID:5158] ⓐ no grey band on a section header and no grey face on a neutral badge in light (the page is one white)', async ({ page }) => {
    await open(page, false);
    const faces = await greyFaces(page);
    expect(faces, `grey faces still in the inbox parts: ${describeFaces(faces)}`).toEqual([]);
  });
});

/** every element that paints an opaque dark neutral face (8..150), as a signature: scene · tag · face · border colour · border width (no size: text widths differ between mac and linux fonts) — a track / bar under 8px left out */
const darkFaces = (page: Page) => page.evaluate(() => {
  const norm = (c: string) => { const k = document.createElement('canvas'); k.width = k.height = 1; const x = k.getContext('2d')!; x.clearRect(0, 0, 1, 1); x.fillStyle = '#000'; x.fillStyle = c; x.fillRect(0, 0, 1, 1); const d = x.getImageData(0, 0, 1, 1).data; return `rgba(${d[0]}, ${d[1]}, ${d[2]}, ${Math.round((d[3] / 255) * 100) / 100})`; }; // oklch() and friends come back as written — read them through a canvas
  const sig: string[] = [];
  for (const scene of Array.from(document.querySelectorAll('[data-case]')) as HTMLElement[]) {
    for (const el of Array.from(scene.querySelectorAll('*')) as HTMLElement[]) {
      const cs = getComputedStyle(el);
      const m = norm(cs.backgroundColor).match(/^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/);
      if (!m || (m[4] !== undefined && Number(m[4]) < 0.5)) continue;
      const r = Number(m[1]);
      if (Math.abs(r - Number(m[2])) > 3 || Math.abs(Number(m[2]) - Number(m[3])) > 3 || r <= 8 || r >= 150) continue;
      const b = el.getBoundingClientRect();
      if (b.height <= 8) continue;
      sig.push([scene.getAttribute('data-case'), el.tagName.toLowerCase(), norm(cs.backgroundColor), norm(cs.borderTopColor), cs.borderTopWidth].join('|'));
    }
  }
  return sig.sort();
});

test.describe('inbox parts — dark', () => {
  test('[SID:5158] ⓑ dark is not flattened: the headers and badges keep the dark faces they had', async ({ page }) => {
    await open(page, true);
    const faces = await darkFaces(page);
    expect(faces).toEqual(DARK_BASE);
    expect(await greyFaces(page)).toEqual([]);
  });
});
