/**
 * story 5107 (AC0 follow-up — «the same 44-box overlap shape on other screens») — the goals list's rows, REAL `GoalListRow` (the drag grip `-ml-2` and the delete `-my-1` carry negative margins) in a real DndContext / SortableContext, 4 rows stacked as the list stacks them, at 390 · 360 · 320 on a phone:
 * every press (button · link) is ≥ 44 × 44 and NO TWO press boxes overlap (rows included). The mouse draws the same presses it drew (the delete is hover-revealed there) — only the phone is judged here.
 * Real Chromium, real globals.css build, light / dark. Pictures → ~/.sprintable-shared/nwachukwu/5107-shots/.
 */
import { mkdirSync, readFileSync } from 'node:fs';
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


let built: { js: string; css: string } | null = null;
async function build() {
  if (built) return built;
  const esbuild = req('esbuild') as typeof import('esbuild');
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client'; import { NextIntlClientProvider } from 'next-intl';
        import ko from './messages/ko.json'; import en from './messages/en.json';
        import { GoalListRow } from './src/app/(authenticated)/[ws]/[proj]/goals/goal-list-row';
        import { DndContext } from '@dnd-kit/core';
        import { SortableContext } from '@dnd-kit/sortable';
        import { PhoneBridgeContext } from './src/components/providers/phone-bridge-context';
        import { phoneCall } from '@/lib/phone-bridge';
        const h = React.createElement;
        const MSG = (id, who, type, content, extra) => ({ id, memo_id: 'c1', conversation_id: 'c1', created_by: who, sender_name: type === 'agent' ? '개발 에이전트' : (who === 'me-1' ? '나' : '김하나'), sender_type: type, sender_avatar_url: null, sender_runtime_type: null, content, attachments: [], created_at: '2026-12-02T01:00:00.000Z', ...extra });
        const G = (n, extra) => ({ id: 'g' + n, title: '목표 ' + n + ' — 길게 써서 폰 폭에서 몇 줄로 접히는지도 함께 봅니다', status: 'active', priority: n === 2 ? 'critical' : 'medium', created_at: '2026-12-01T00:00:00.000Z', total_stories: 4, done_stories: n, target_date: '2026-12-31', ...(extra || {}) });
        const bubbles = () => h(DndContext, null, h(SortableContext, { items: ['g1', 'g2', 'g3', 'g4'] },
          h('div', { id: 'room', style: { display: 'flex', flexDirection: 'column' } },
            ...[1, 2, 3, 4].map((n) => h(GoalListRow, { key: n, goal: G(n, n === 3 ? { position: 3 } : {}), selected: n === 2, onSelect: () => {}, onDeleteRequest: () => {}, sortable: true })))));
        const pick = () => bubbles();
        window.__mount = (kind, locale) => {
          const root = createRoot(document.getElementById('root'));
          // story #4661: the screens read the phone state from the bridge context — the harness plays the claim's provider
          const wrap = (k) => h(NextIntlClientProvider, { locale, messages: locale === 'en' ? en : ko, timeZone: 'Asia/Seoul' },
            h(PhoneBridgeContext.Provider, { value: { inPhoneApp: !!window.__phone, phoneCall } }, pick(k)));
          root.render(wrap(kind));
        };`,
      resolveDir: WEB, loader: 'tsx',
    },
    bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent', jsx: 'automatic',
    tsconfig: path.join(WEB, 'tsconfig.json'),
    // story #4654: the store target reads the public app address at load — the build inlines it as Next does (production = app.sprintable.ai)
    define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_APP_URL': '"https://app.sprintable.ai"' },
    plugins: [layoutStubPlugin()],
  });
  const js = out.outputFiles[0]!.text;
  // every class the bundle can render — no length cap (PR 4972: a cut Button base string drew the wrong border and ring)
  const candidates = tailwindCandidates(js);
  const compiler = await compile(readFileSync(path.join(APP, 'globals.css'), 'utf8'), { base: APP, onDependency: () => {} });
  const css = (optimize as unknown as (c: string, o?: object) => { code: string })(compiler.build(candidates), { minify: false }).code;
  built = { js, css };
  return built;
}


async function open(page: Page, width: number, dark: boolean) {
  const { js, css } = await build();
  await page.setViewportSize({ width, height: 1500 });
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${dark ? 'dark' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-background text-foreground"><div id="root" style="padding:12px 12px"></div></body></html>` });
    return route.fulfill({ status: 404, body: '{}' });
  });
  await page.goto('about:blank'); await page.goto('http://preview.test/');
  await page.evaluate(() => { (window as unknown as { __phone: boolean; __dashboardCtx: unknown }).__phone = true; (window as unknown as { __dashboardCtx: unknown }).__dashboardCtx = { orgId: 'org-1', currentMemberType: 'human' }; }); // (the delete is a human-only action)
  await page.addScriptTag({ content: js });
  await page.evaluate(() => (window as unknown as { __mount: (k: string, l: string) => void }).__mount('bubbles', 'ko'));
  await page.locator('#root button').first().waitFor({ state: 'attached', timeout: 8000 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1)))));
}
const read = (page: Page) => page.evaluate(() => {
  const rows = Array.from(document.querySelectorAll('#room > div'));
  const kindOf = (el: Element) => { const t = el.getAttribute('data-testid') || ''; const a = el.getAttribute('aria-label') || ''; if (t.includes('menu-button')) return 'menu'; if (t.includes('reply-button')) return 'reply'; if (/답글/.test(el.textContent || '') && el.tagName === 'BUTTON' && !a) return 'thread-count'; if (t.includes('avatar')) return 'avatar'; return (el.textContent || a || el.tagName).trim().slice(0, 12); };
  const out: Array<{ row: number; kind: string; l: number; t: number; r: number; b: number; w: number; h: number; ownW: number; ownH: number }> = [];
  rows.forEach((rw, i) => {
    for (const el of Array.from(rw.querySelectorAll('button, a[href]'))) {
      const cs = getComputedStyle(el); const r0 = el.getBoundingClientRect();
      if (cs.display === 'none' || cs.visibility === 'hidden' || r0.width < 1 || r0.height < 1 || (cs.pointerEvents === 'none' && !(el as HTMLButtonElement).disabled)) continue;
      let l = r0.left, t = r0.top, r = r0.right, b = r0.bottom;
      for (const band of Array.from(el.querySelectorAll('[aria-hidden="true"]'))) { if (getComputedStyle(band).position !== 'absolute') continue; const br = band.getBoundingClientRect(); if (br.width < 1 || br.height < 1) continue; l = Math.min(l, br.left); t = Math.min(t, br.top); r = Math.max(r, br.right); b = Math.max(b, br.bottom); }
      out.push({ row: i + 1, kind: kindOf(el), l, t: t + window.scrollY, r, b: b + window.scrollY, w: r - l, h: b - t, ownW: r0.width, ownH: r0.height });
    }
  });
  return out;
});
const overlaps = (bx: Awaited<ReturnType<typeof read>>) => {
  const res: Array<{ a: string; b: string; area: number; ow: number; oh: number; sameRow: boolean }> = [];
  for (let i = 0; i < bx.length; i++) for (let j = i + 1; j < bx.length; j++) {
    const a = bx[i]!, b = bx[j]!; const ow = Math.min(a.r, b.r) - Math.max(a.l, b.l); const oh = Math.min(a.b, b.b) - Math.max(a.t, b.t);
    if (ow > 0.5 && oh > 0.5) res.push({ a: `r${a.row}:${a.kind}`, b: `r${b.row}:${b.kind}`, area: Math.round(ow * oh), ow: Math.round(ow), oh: Math.round(oh), sameRow: a.row === b.row });
  }
  return res;
};
const OUT = path.join(os.homedir(), '.sprintable-shared', 'nwachukwu', '5107-shots');

test.setTimeout(90_000);
for (const dark of [false, true]) {
  const tag = dark ? 'dark' : 'light';
  for (const width of [390, 360, 320]) {
    test.describe(`touch ${width} ${tag}`, () => {
      test.use({ hasTouch: true, isMobile: true });
      test(`[SID:5107] ${width} touch: the goals list's presses (grip · title link · delete) are 44 × 44 and none overlaps another (${tag})`, async ({ page }) => {
        mkdirSync(OUT, { recursive: true });
        await open(page, width, dark);
        const bx = await read(page);
        await page.screenshot({ path: path.join(OUT, `goal-rows-${width}-${tag}.png`) });
        expect(bx.length, `the 4 rows drew a grip and a delete each (${bx.map((b) => b.kind).join(' | ')})`).toBeGreaterThanOrEqual(8);
        for (const row of [1, 2, 3, 4]) {
          const mine = bx.filter((b) => b.row === row);
          expect(mine.filter((b) => /삭제|Delete|delete/.test(b.kind)).length, `row ${row}: a delete (the human-only action is drawn)`).toBe(1);
          expect(mine.length, `row ${row}: its grip and its delete (${mine.map((b) => b.kind).join(' | ')})`).toBeGreaterThanOrEqual(2);
        }
        const small = bx.filter((b) => b.w < 43.5 || b.h < 43.5).map((b) => `r${b.row}:${b.kind} ${Math.round(b.w)}×${Math.round(b.h)}`);
        expect(small, `presses under 44: ${small.join(' | ')}`).toEqual([]);
        expect(overlaps(bx).map((o) => `${o.a} × ${o.b} ${o.ow}×${o.oh}`), 'overlapping presses').toEqual([]);
        const sc = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
        expect(sc[0], 'no sideways scroll').toBeLessThanOrEqual(sc[1]!);
      });
    });
  }
}
