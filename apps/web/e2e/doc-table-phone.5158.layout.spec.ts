/**
 * story 5158 — a table on a 390 phone breaks between WORDS, never one character per line.
 * Measured in Chromium with the REAL globals.css (the editor's `.tiptap-content .tiptap` table) and the REAL read-view `DocTable`, 296px column (390 − page padding):
 *   ⓐ editor table: every cell's inner width holds its longest word, so no word is cut into a character or two per line.
 *   ⓑ read-view table (already keep-all): the same — the control that stays green.
 * Before this PR the editor's cells had `word-break: normal` and measured 35px wide (a 3-column table: «1 직무» took 10 lines).
 * Nothing is signed in and nothing is written: the page is a local stub.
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

const HEAD = ['단계', '하는 일', '결과', '되돌림', '담당'];
const ROWS: string[][] = [
  ['1 직무', '무엇을 맡는지 적는다', '이름과 맡은 일이 한 줄로 보인다', '비활성화 가능', '올리베이라'],
  ['2 스코프 · 이름', '작업 범위를 고른다', '닿는 프로젝트와 문서가 정해진다', '확인 창 뒤 즉시', '유나'],
  ['3 실행 환경', '어느 컴퓨터에서 돌지 고른다', '컴퓨터가 꺼지면 일이 대기열에 남는다', '다시 켜면 이어짐', '디디'],
];

let built: { js: string; css: string } | null = null;
async function build() {
  if (built) return built;
  const esbuild = req('esbuild') as typeof import('esbuild');
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client';
        import { DocTable } from './src/components/docs/doc-table';
        const h = React.createElement;
        const rows = ${JSON.stringify(ROWS)}; const head = ${JSON.stringify(HEAD)};
        window.__mountRead = () => {
          createRoot(document.getElementById('read')).render(h(DocTable, null,
            h('thead', null, h('tr', null, head.map((c, j) => h('th', { key: j }, c)))),
            h('tbody', null, rows.map((r, i) => h('tr', { key: i }, r.map((c, j) => h('td', { key: j }, c)))))));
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

const editorHtml = () => `<div class="tableWrapper"><table><tbody><tr>${HEAD.map((c) => `<th>${c}</th>`).join('')}</tr>${ROWS.map((r) => `<tr>${r.map((c) => `<td><p>${c}</p></td>`).join('')}</tr>`).join('')}</tbody></table></div>`;

async function open(page: Page) {
  const { js, css } = await build();
  await page.setViewportSize({ width: 390, height: 900 });
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') {
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-background text-foreground"><div id="col" style="width:296px;box-sizing:border-box"><div id="edit" class="tiptap-content"><div class="tiptap ProseMirror">${editorHtml()}</div></div><div id="read"></div></div></body></html>` });
    }
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: [] }) });
  });
  await page.goto('about:blank');
  await page.goto('http://preview.test/');
  await page.addScriptTag({ content: js });
  await page.evaluate(() => (window as unknown as { __mountRead: () => void }).__mountRead());
  await page.locator('#read table').waitFor();
  await page.waitForTimeout(250);
}

/** per cell: its width, the height in text lines, the characters, and the widest unbreakable word the cell holds (px, measured by a hidden span) */
const cells = (page: Page, scope: string) => page.evaluate((sel) => {
  const out: Array<{ chars: number; lines: number; w: number; inner: number; wordPx: number; wordBreak: string }> = [];
  for (const c of Array.from(document.querySelectorAll(`${sel} td, ${sel} th`)) as HTMLElement[]) {
    const cs = getComputedStyle(c);
    const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.5;
    const text = (c.innerText || '').replace(/\s+/g, ' ').trim();
    const probe = document.createElement('span');
    probe.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font:${cs.font}`;
    document.body.appendChild(probe);
    let wordPx = 0;
    for (const word of text.split(' ')) { probe.textContent = word; wordPx = Math.max(wordPx, probe.getBoundingClientRect().width); }
    probe.remove();
    const r = c.getBoundingClientRect();
    out.push({ inner: Math.round(r.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)), chars: text.length, lines: Math.round((r.height - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)) / lh), w: Math.round(r.width), wordPx: Math.round(wordPx), wordBreak: cs.wordBreak });
  }
  return out;
}, scope);

for (const [name, scope] of [['ⓐ editor table (.tiptap-content)', '#edit'], ['ⓑ read-view table (DocTable)', '#read']] as const) {
  test(`[SID:5158] ${name}: on 390 a cell breaks between words — no word is cut (every cell is at least as wide as its longest word)`, async ({ page }) => {
    await open(page);
    const rows = await cells(page, scope);
    expect(rows.length).toBeGreaterThan(15);
    // the defect the person sees: a word that does not fit its cell is cut into pieces (a character or two per line). With keep-all the narrowest a cell gets is its longest word, so no word is cut.
    const cut = rows.filter((c) => c.inner + 1 < c.wordPx);
    expect(cut, JSON.stringify(cut)).toEqual([]);
    expect(new Set(rows.map((c) => c.wordBreak))).toEqual(new Set(['keep-all']));
  });
}
