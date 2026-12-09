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
        import { Chip, Tag } from './src/components/ds/chip';
        import { EmptyState } from './src/components/ui/empty-state';
        import { GateQueueList } from './src/components/inbox/gate-queue-list';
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
                h(Badge, { variant: 'success' }, '승인'), h(Badge, { variant: 'info' }, '검토'), h(Badge, { variant: 'warning' }, '대기'), h(Badge, { variant: 'destructive' }, '반려')),
              h('div', { 'data-case': 'chips', className: 'flex flex-wrap gap-2 pt-3' },
                h(Chip, { tone: 'neutral' }, '외부 발행'), h(Chip, { tone: 'neutral' }, '머지'), h(Chip, { tone: 'needs-hand' }, '내 차례'), h(Chip, { tone: 'done' }, '승인 완료'), h(Tag, null, 'AGENT')),
              h('div', { 'data-case': 'queue', className: 'pt-3' }, h(GateQueueList, { selectedKey: null, onSelect() {}, sections: [
                { id: 'hand', title: '내 차례', rows: [ { key: 'a', chip: '외부 발행', title: '[smoke] 레시피 게이트 기본 승인자 정책', subtitle: '#34a9f465 · 77일 대기' } ] },
                { id: 'held', title: '보류 중', rows: [ { key: 'b', chip: '문서 결재', title: '[결재] 엔티티 조작 혼합 착수안', subtitle: '#a8ac8b21 · 103일 대기' }, { key: 'c', chip: '머지', title: '[도메인] 프로젝트 생성 시 레시피 선택', subtitle: '#0176d5b0 · 97일 대기' }, { key: 'd', chip: 'newsletter send approval', title: '[campaign] weekly newsletter', subtitle: '#99aa11bb · 2d' } ] } ] })),
              h('div', { 'data-case': 'empty', className: 'pt-3' }, h(EmptyState, { title: '대화를 선택하면 여기에 표시돼요' }))))); 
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
  "chips|span|rgba(60, 60, 60, 1)|rgba(56, 56, 56, 1)|1px",
  "chips|span|rgba(60, 60, 60, 1)|rgba(56, 56, 56, 1)|1px",
  "chips|span|rgba(60, 60, 60, 1)|rgba(56, 56, 56, 1)|1px",
  "empty|div|rgba(20, 20, 20, 1)|rgba(56, 56, 56, 1)|0px",
  "headers|div|rgba(20, 20, 20, 1)|rgba(56, 56, 56, 1)|0px",
  "headers|div|rgba(20, 20, 20, 1)|rgba(56, 56, 56, 1)|0px",
  "headers|div|rgba(20, 20, 20, 1)|rgba(56, 56, 56, 1)|0px",
  "queue|div|rgba(20, 20, 20, 1)|rgba(56, 56, 56, 1)|0px",
  "queue|div|rgba(20, 20, 20, 1)|rgba(56, 56, 56, 1)|0px",
  "queue|div|rgba(44, 44, 44, 1)|rgba(56, 56, 56, 1)|1px",
  "queue|span|rgba(60, 60, 60, 1)|rgba(56, 56, 56, 1)|1px",
  "queue|span|rgba(60, 60, 60, 1)|rgba(56, 56, 56, 1)|1px",
  "queue|span|rgba(60, 60, 60, 1)|rgba(56, 56, 56, 1)|1px",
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
  test('[SID:5158] ⓒ a neutral chip or badge is the word in a thin line (1px · no fill); the chip column gives every list title one start line', async ({ page }) => {
    await open(page, false);
    const r = await page.evaluate(() => {
      const norm = (c: string) => { const k = document.createElement('canvas'); k.width = k.height = 1; const x = k.getContext('2d')!; x.clearRect(0, 0, 1, 1); x.fillStyle = '#000'; x.fillStyle = c; x.fillRect(0, 0, 1, 1); const d = x.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3]]; };
      const line = (e: Element) => { const cs = getComputedStyle(e); const b = norm(cs.borderTopColor); return { w: cs.borderTopWidth, bg: norm(cs.backgroundColor)[3], lineAlpha: b[3], lineRgb: b.slice(0, 3).join(',') }; };
      const neutral = Array.from(document.querySelectorAll('[data-case="chips"] [data-slot="ds-chip"][data-tone="neutral"]')).map(line);
      const badges = Array.from(document.querySelectorAll('[data-case="badges"] span')).slice(0, 3).map(line);
      const tinted = Array.from(document.querySelectorAll('[data-case="chips"] [data-slot="ds-chip"]:not([data-tone="neutral"])')).map(line);
      const titles = Array.from(document.querySelectorAll('[data-testid="gate-queue-row"] button')).map((b) => Math.round(b.getBoundingClientRect().left));
      return { neutral, badges, tinted, titles };
    });
    expect(r.neutral.length, 'two neutral chips mounted').toBe(2);
    expect(r.badges.length, 'three neutral-or-secondary badges mounted').toBe(3);
    expect(r.tinted.length, 'two tinted chips mounted').toBe(2);
    for (const c of [...r.neutral, ...r.badges]) { expect(c.w, 'a 1px line').toBe('1px'); expect(c.bg, 'no fill').toBe(0); expect(c.lineAlpha, 'a visible line').toBeGreaterThan(200); }
    for (const c of r.tinted) expect(c.lineAlpha, 'a chip with a meaning keeps its soft tint and no line').toBe(0);
    expect(r.titles.length).toBe(4);
    expect(new Set(r.titles).size, `the four titles (a long English chip among them) start on one line: ${r.titles.join(' · ')}`).toBe(1);
  });

  test('[SID:5158] ⓓ a row that needs a hand draws no left bar (no ::before, no side border) — the group header and the chip say it', async ({ page }) => {
    await open(page, false);
    const r = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('[data-slot="ds-list-row"][data-needs-hand="true"]'));
      return rows.map((row) => { const b = getComputedStyle(row, '::before'); const cs = getComputedStyle(row); return { before: b.content, borderLeft: cs.borderLeftWidth, label: row.textContent?.includes('내 손이 필요') ?? false }; });
    });
    expect(r.length, 'the needs-hand row is mounted').toBeGreaterThanOrEqual(1);
    for (const x of r) { expect(x.before, 'no ::before bar').toBe('none'); expect(x.borderLeft, 'no side border').toBe('0px'); expect(x.label, 'the spoken name stays').toBe(true); }
  });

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
    // every chip keeps the dark line it had (the semantic ones too — their fill is a tint, so the face pin above does not see them)
    const lines = await page.evaluate(() => Array.from(document.querySelectorAll('[data-case="chips"] [data-slot="ds-chip"]')).map((e) => getComputedStyle(e).borderTopWidth + ' ' + getComputedStyle(e).borderTopColor));
    expect(lines).toEqual(['1px rgb(56, 56, 56)', '1px rgb(56, 56, 56)', '1px rgb(56, 56, 56)', '1px rgb(56, 56, 56)']);
    expect(await greyFaces(page)).toEqual([]);
  });
});
