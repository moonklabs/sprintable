/**
 * story 5063 (K3) — what a room costs when it holds MANY progress cards: every row of an under-refs card is read for the viewer (their own session). Mounts N cards × 8 rows in Chromium with the REAL component and the real Tailwind
 * build; the entity reads are answered by the harness after a fixed latency, and COUNTED. Reported (and written to `~/.sprintable-shared/mirko/5063/load.json`): requests sent · distinct objects · the time until every card is drawn.
 * The asserted rules: every card draws (no row stuck loading) · no sideways overflow · and — once the read is shared — requests ≤ the number of DISTINCT objects.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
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
const OUT = path.join(os.homedir(), '.sprintable-shared', 'mirko', '5063');
const rows: Array<Record<string, unknown>> = [];

let built: { js: string; css: string } | null = null;
async function build() {
  if (built) return built;
  const esbuild = req('esbuild') as typeof import('esbuild');
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client'; import { NextIntlClientProvider } from 'next-intl';
        import ko from './messages/ko.json';
        import { UnderRefsCard } from './src/components/chat/blocks/under-refs-card';
        const h = React.createElement;
        // N cards of 8 pointers each; POOL = how many DIFFERENT objects they point at (a room where the same few stories are reported again and again has a small pool)
        const uuid = (i) => '00000000-0000-4000-8000-' + String(i).padStart(12, '0');
        window.__mountScenes = (w, cards, pool) => {
          const refs = (c) => Array.from({ length: 8 }, (_, r) => { const k = (c * 8 + r) % pool; return { kind: k % 4 === 3 ? 'task' : 'story', ref: uuid(k) }; });
          window.__t0 = performance.now();
          createRoot(document.getElementById('root')).render(h(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' },
            h('div', { id: 'col', style: { width: w + 'px', padding: '12px', boxSizing: 'border-box' }, className: 'bg-ds-background flex flex-col gap-3' },
              Array.from({ length: cards }, (_, c) => h('div', { key: c, 'data-case': 'card-' + c }, h(UnderRefsCard, { refs: refs(c) }))))));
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

const LATENCY_MS = 60;
async function open(page: Page, width: number, cards: number, pool: number) {
  const { js, css } = await build();
  await page.setViewportSize({ width: Math.max(width, 320), height: 1200 });
  await page.unrouteAll();
  const seen: string[] = [];
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') {
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body><div id="root"></div></body></html>` });
    }
    if (/^\/api\/(stories|tasks)\//.test(url.pathname)) {
      seen.push(url.pathname);
      await new Promise((r) => setTimeout(r, LATENCY_MS));
      const n = Number(url.pathname.slice(-6));
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: { title: `작업 ${n} — 결제 화면 정리`, status: ['backlog', 'in-progress', 'in-review', 'done'][n % 4] } }) });
    }
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: [] }) });
  });
  await page.goto('about:blank');
  await page.goto('http://preview.test/');
  await page.addScriptTag({ content: js });
  await page.evaluate(([w, c, p]) => (window as unknown as { __mountScenes: (w: number, c: number, p: number) => void }).__mountScenes(w, c, p), [width, cards, pool] as const);
  const t0 = Date.now();
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid="chat-under-refs"][data-state="ready"]').length === n, cards, { timeout: 30000 });
  const ms = await page.evaluate(() => Math.round(performance.now() - (window as unknown as { __t0: number }).__t0));
  return { requests: seen.length, distinct: new Set(seen).size, ms, wall: Date.now() - t0 };
}


for (const [width, name] of [[1440, '1440'], [390, '390']] as const) {
  for (const [cards, pool, label] of [[10, 80, 'distinct'], [10, 12, 'shared']] as const) {
    test.describe(`under-refs load ${name}`, () => {
      test.use(width === 390 ? { hasTouch: true, isMobile: true } : {});
      test(`[SID:5063] ${cards} cards × 8 rows, ${pool} different objects (${label}) at ${name}`, async ({ page }) => {
        mkdirSync(OUT, { recursive: true });
        const m = await open(page, width, cards, pool);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        rows.push({ width: name, cards, rowsPerCard: 8, objects: pool, set: label, requests: m.requests, distinct: m.distinct, drawnMs: m.ms, latencyMsPerRead: LATENCY_MS, overflow });
        writeFileSync(path.join(OUT, 'load.json'), JSON.stringify({ when: new Date().toISOString(), note: 'entity reads answered by the harness after a fixed latency; counts are the browser\'s requests', rows }, null, 2));
        console.log(`LOAD ${name} ${label}: requests ${m.requests} · distinct ${m.distinct} · all ${cards} cards drawn in ${m.ms} ms`);
        expect(overflow).toBeLessThanOrEqual(0);
        if (existsSync(path.join(WEB, 'src', 'components', 'chat', 'blocks', 'under-refs-cache.ts'))) expect(m.requests).toBeLessThanOrEqual(m.distinct);
      });
    });
  }
}
