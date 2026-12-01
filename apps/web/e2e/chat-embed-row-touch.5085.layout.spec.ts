/**
 * story 5085 — the ENTITY ROWS inside a message (the compact cards «스토리 11» of a list group · the document rows with their eye · a lone link's row), on a phone (390 · touch), measured in Chromium with the REAL components
 * (bundled with esbuild) and the real Tailwind build of globals.css; only the data is a stand-in. Same judgement as the 5070 / 5071 / 5079 specs: a row's PRESS area is ≥ 44 × 44 (a real box, no band), a real hit test says
 * the press answers at its centre and corners, no two press areas overlap, and nothing leaves the 390 screen. The drawn size stays on a mouse (every change is `touch:`).
 * The pictures go to `~/.sprintable-shared/nwachukwu/5085/shots/`.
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
const OUT = path.join(os.homedir(), '.sprintable-shared', 'nwachukwu', '5085', 'shots');
const UUID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const STORIES = [11, 12, 13, 14].map((n) => `[스토리 ${n}](entity:story:${UUID(n)})`).join('\n\n');
const DOCS = [21, 22].map((n) => `[설계 문서 ${n}](entity:doc:${UUID(n)})`).join('\n\n');
const ONEDOC = `[설계 문서 41](entity:doc:${UUID(41)})`;
const ONE = `[스토리 31](entity:story:${UUID(31)})`;
const GATES = [1, 2].map((n) => `[결재 요청 ${n}](entity:gate:${UUID(100 + n)})`).join('\n\n');

const GATE = {
  id: 'g1', org_id: 'org-1', work_item_id: 'w-1', work_item_type: 'agent_decision', gate_type: 'agent_decision_request', status: 'pending', resolver_id: null, resolved_at: null, resolution_note: null,
  neutral_facts: { question: '배포를 지금 진행할까요?', options: ['지금 진행', '내일 오전으로 미룸', '보류'], assumption: '롤백 계획은 이미 있습니다', requested_by_member_id: 'a-1' },
  created_at: '2026-11-10T01:00:00Z', updated_at: '2026-11-10T01:00:00Z', can_approve: true, risk_grade: 'low', designated_approver_id: 'me',
  work_item_summary: { title: '결제 화면 배포 결정', slug: null },
};

let built: { js: string; css: string } | null = null;
async function build() {
  if (built) return built;
  const esbuild = req('esbuild') as typeof import('esbuild');
  const bodies: Record<string, string> = { '@/components/realtime-provider': 'export function useSseMultiplexerContext() { return { subscribe: () => () => {} }; }' };
  const filter = new RegExp(`^(${Object.keys(bodies).map((k) => k.replace(/[/.-]/g, '\\$&')).join('|')})$`);
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client'; import { NextIntlClientProvider } from 'next-intl';
        import ko from './messages/ko.json';
        import { ChatBubble } from './src/components/chat/chat-bubble';
        import { ToastProvider } from './src/components/ui/toast';
        const now = new Date().toISOString();
        const base = { memo_id: 'c1', attachments: [], created_at: now, sender_avatar_url: null, sender_runtime_type: null };
        const MESSAGES = [
          { ...base, id: 'list', created_by: 'ag', sender_name: '미르코', sender_type: 'agent', content: ${JSON.stringify(STORIES)} },
          { ...base, id: 'docs', created_by: 'ag', sender_name: '미르코', sender_type: 'agent', content: ${JSON.stringify(DOCS)} },
          { ...base, id: 'onedoc', created_by: 'ag', sender_name: '미르코', sender_type: 'agent', content: ${JSON.stringify(ONEDOC)} },
          { ...base, id: 'one', created_by: 'ag', sender_name: '미르코', sender_type: 'agent', content: ${JSON.stringify(ONE)} },
          { ...base, id: 'gates', created_by: 'ag', sender_name: '미르코', sender_type: 'agent', content: ${JSON.stringify(GATES)} },
        ];
        window.__mount = () => {
          window.__dashboardCtx = { currentMemberType: 'human', role: 'admin', currentTeamMemberId: 'me', projectId: 'p1' };
          createRoot(document.getElementById('root')).render(React.createElement(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' }, React.createElement(ToastProvider, null,
            React.createElement('div', { id: 'list', style: { padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: '16px' }, className: 'bg-ds-background' },
              ...MESSAGES.map((m) => React.createElement(ChatBubble, { key: m.id, message: m, isMine: false, isGrouped: false, onOpenThread: () => {}, onRespondHitl: async () => {}, hitlAnswer: null, projectId: 'p1', entityStatusByKey: { ['doc:' + ${JSON.stringify(UUID(41))}]: { kind: 'resolved', raw: 'draft' }, ['story:' + ${JSON.stringify(UUID(31))}]: { kind: 'resolved', raw: 'in-progress' } }, ...(m.id === 'one' ? { onOpenReadingPanel: () => {} } : {}) }))))));
        };`,
      resolveDir: WEB, loader: 'tsx',
    },
    bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent', jsx: 'automatic',
    tsconfig: path.join(WEB, 'tsconfig.json'),
    define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_APP_URL': '"https://app.sprintable.ai"' },
    plugins: [
      { name: 'rows-5085-stubs', setup(b) {
        b.onResolve({ filter }, (a) => ({ path: a.path, namespace: 'rows5085' }));
        b.onLoad({ filter: /.*/, namespace: 'rows5085' }, (a) => ({ contents: bodies[a.path]!, loader: 'js', resolveDir: WEB }));
      } },
      layoutStubPlugin(),
    ],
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
  await page.setViewportSize({ width: 390, height: 3800 }); // (tall enough for every row to be on screen: `elementFromPoint` answers nothing for a point outside the viewport)
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${dark ? 'dark' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-ds-background text-ds-ink"><div id="root"></div></body></html>` });
    if (url.pathname.startsWith('/api/gates/') && url.pathname !== '/api/gates/g1') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ...GATE, id: url.pathname.split('/').pop() }) });
    if (url.pathname === '/api/gates/g1') return route.fulfill({ contentType: 'application/json', body: JSON.stringify(GATE) });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: [] }) });
  });
  page.on('pageerror', (e) => console.log('PAGEERROR', String(e).slice(0, 300)));
  await page.goto('about:blank'); await page.goto('http://preview.test/');
  await page.addScriptTag({ content: js });
  await page.evaluate(() => (window as unknown as { __mount: () => void }).__mount());
    await page.locator('#msg-one').waitFor({ timeout: 8000 }).catch(async () => { console.log('BODY', (await page.locator('body').innerText()).slice(0, 400)); throw new Error('mount failed'); });
  await page.locator('#msg-gates button[aria-expanded]', { hasText: '결재 대기 2건' }).waitFor({ timeout: 8000 }); // (the group's head says «결재 대기 2건» once the gates' status is read — waited for, not a fixed time)
}

type Part = { row: string; name: string; drawn: string; press: string; pressH: number; pressW: number; minH: number; box: [number, number, number, number]; hits: string[] };

const measure = (page: Page, rootSel: string) => page.evaluate((rootSel) => {
  const out: Array<{ row: string; name: string; drawn: string; press: string; pressH: number; pressW: number; minH: number; box: [number, number, number, number]; hits: string[] }> = [];
  const PRESS = 'button, a[href], [role="button"], input, select, summary';
  const nameOf = (el: Element) => (el.textContent || '').trim().slice(0, 14) || el.getAttribute('aria-label') || el.getAttribute('data-testid') || el.tagName.toLowerCase();
  const visible = (el: Element) => { const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.display !== 'none' && cs.visibility !== 'hidden' && cs.pointerEvents !== 'none' && r.width > 0 && r.height > 0 && Number(cs.opacity) > 0; };
  for (const row of Array.from(document.querySelectorAll(rootSel))) {
    for (const el of Array.from(row.querySelectorAll(PRESS))) {
      if (!visible(el)) continue;
      // the bubble's own row buttons (the «⋯» menu · the reply) belong to 5070 — this spec reads the buttons of the four STATES
      if (el.closest('[data-testid="chat-bubble-menu-button"], [data-testid="chat-bubble-reply-button-touch"]') || el.matches('[data-testid^="chat-bubble-"]')) continue;
      if (el.matches('span[role="button"]')) continue; // (the sender's NAME is a button for a mouse — 5070's part)
      if (el.closest('p')) continue; // (a chip / link INSIDE the message's words — the inline exception, 5071)
      if (['지', '나', '미'].includes((el.textContent || '').trim()) && el.querySelector('img, svg') === null) continue; // (the sender's avatar button — the first letter of the sender's name — is 5070's row part)
      const r = el.getBoundingClientRect();
      let L = r.left, T = r.top, R = r.right, B = r.bottom;
      for (const h of Array.from(el.querySelectorAll('[aria-hidden="true"]'))) { const cs = getComputedStyle(h); if (cs.position !== 'absolute') continue; const hr = h.getBoundingClientRect(); if (hr.width <= 0 || hr.height <= 0) continue; L = Math.min(L, hr.left); T = Math.min(T, hr.top); R = Math.max(R, hr.right); B = Math.max(B, hr.bottom); }
      const hits: string[] = [];
      for (const [x, y] of [[(L + R) / 2, (T + B) / 2], [(L + R) / 2, T + 3], [(L + R) / 2, B - 3], [L + 3, (T + B) / 2], [R - 3, (T + B) / 2]] as Array<[number, number]>) {
        const at = document.elementFromPoint(x, y);
        if (!at) { hits.push('nothing'); continue; }
        if (el.contains(at)) continue;
        if (at.closest(PRESS)) continue; // (a neighbour's press: two parts may overlap — the later one wins; the overlap itself is judged below)
        hits.push(`swallowed by ${at.tagName.toLowerCase()}`);
      }
      out.push({ row: (row as HTMLElement).id, name: nameOf(el), drawn: `${Math.round(r.width)}×${Math.round(r.height)}`, press: `${Math.round(R - L)}×${Math.round(B - T)}`, pressH: Math.round(B - T), pressW: Math.round(R - L), minH: parseFloat(getComputedStyle(el).minHeight) || 0, box: [L, T, R, B], hits });
    }
  }
  return out;
}, rootSel);

const fmt = (parts: Part[]) => parts.map((p) => `${p.row.padEnd(8)} ${p.name.padEnd(16)} drawn ${p.drawn.padEnd(9)} press ${p.press.padEnd(9)}${p.hits.length ? ' · ' + p.hits.join(' | ') : ''}`);
const under44 = (parts: Part[]) => parts.filter((p) => p.pressH < 44 || p.pressW < 44).map((p) => `${p.row} ${p.name} ${p.press}`);
const swallowedOf = (parts: Part[]) => parts.filter((p) => p.hits.length > 0).map((p) => `${p.row} ${p.name}: ${p.hits.join(',')}`);
/** two parts whose press areas overlap (by more than half a pixel each way) */
const overlapsOf = (parts: Part[]) => { const out: string[] = []; for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) { const a = parts[i]!.box; const b = parts[j]!.box; if (a[0] < b[2] - 0.5 && b[0] < a[2] - 0.5 && a[1] < b[3] - 0.5 && b[1] < a[3] - 0.5) out.push(`${parts[i]!.row} ${parts[i]!.name} × ${parts[j]!.name}`); } return out; };


test.setTimeout(60_000);
const ROWS = /^(스토리 \d+|설계 문서 \d+|미리보기)/;
for (const dark of [false, true]) {
  const tag = dark ? 'dark' : 'light';
  test.describe(`entity rows ${tag}`, () => {
    test.use({ hasTouch: true, isMobile: true });
    test(`[SID:5085] 390 phone: the rows of a list group, the document rows with their eye and a lone link's row are ≥ 44 × 44 presses that answer and do not overlap (${tag})`, async ({ page }) => {
      mkdirSync(OUT, { recursive: true });
      await open(page, dark);
      const all: Part[] = [];
      const take = async (label: string, sel: string) => { const parts = await measure(page, sel); console.log(`\n[5085 ${label} ${tag}] ${parts.length} parts\n${fmt(parts).join('\n')}`); all.push(...parts.map((p) => ({ ...p, row: label }))); return parts; };
      const list1 = await take('list', '#msg-list');
      await page.screenshot({ path: path.join(OUT, `rows-list-390-${tag}.png`), clip: await clipOf(page, '#msg-list') });
      await page.locator('#msg-list button', { hasText: '더보기' }).click();
      await page.locator('#msg-list button', { hasText: '접기' }).waitFor();
      const list2 = await take('list-open', '#msg-list');
      await page.screenshot({ path: path.join(OUT, `rows-list-open-390-${tag}.png`), clip: await clipOf(page, '#msg-list') });
      const docs = await take('docs', '#msg-docs');
      await page.screenshot({ path: path.join(OUT, `rows-docs-390-${tag}.png`), clip: await clipOf(page, '#msg-docs') });
      // the row is its presses: no padding of the row's own is left around them (a strip of the row that is no press) — the row is as high as its open press (± the 1 px border the press reaches over)
      const strips = await page.evaluate(() => Array.from(document.querySelectorAll('#msg-docs button')).filter((b) => /^설계 문서/.test((b.textContent || '').trim())).map((b) => Math.round(b.parentElement!.getBoundingClientRect().height - b.getBoundingClientRect().height)));
      expect(strips, 'the document rows: nothing of the row is left outside its presses').toEqual([0, 0].map(() => expect.any(Number)));
      expect(strips.every((s) => s >= 0 && s <= 2), `the document rows' height beyond their press: ${strips.join(',')}`).toBe(true);
      expect(await page.locator('#msg-docs').innerText(), 'a source comment drawn as text in the document rows').not.toMatch(/story 5085|\/\//);
      const onedoc = await take('onedoc', '#msg-onedoc');
      await page.screenshot({ path: path.join(OUT, `rows-onedoc-390-${tag}.png`), clip: await clipOf(page, '#msg-onedoc') });
      expect(await page.locator('#msg-onedoc span.bg-overlay-fill-3').count(), 'a lone document row carries its status badge (the row is judged WITH it)').toBeGreaterThanOrEqual(1);
      expect(onedoc.length, 'the lone document row: its open press and its eye').toBe(2);
      const one = await take('one', '#msg-one');
      await page.screenshot({ path: path.join(OUT, `rows-one-390-${tag}.png`), clip: await clipOf(page, '#msg-one') });
      await page.locator('#msg-gates button[aria-expanded]', { hasText: '결재 대기 2건' }).click();
      await page.locator('#msg-gates button[aria-expanded="true"]').waitFor();
      await page.locator('#msg-gates button', { hasText: '승인' }).last().waitFor(); // (the opened cards read their gate first — waited for by the last card's own button, not a fixed sleep)
      const gates = await take('gates-open', '#msg-gates');
      await page.screenshot({ path: path.join(OUT, `rows-gates-open-390-${tag}.png`), clip: await clipOf(page, '#msg-gates') });
      expect(list1.filter((p) => /^스토리 \d+/.test(p.name)).length, 'the folded list shows three rows').toBe(3);
      expect(list2.filter((p) => /^스토리 \d+/.test(p.name)).length, 'the opened list shows four rows').toBe(4);
      expect(docs.filter((p) => /^설계 문서 \d+/.test(p.name)).length, 'two document rows (each its open press)').toBe(2);
      expect(docs.filter((p) => p.name === '').length + docs.filter((p) => p.name === '미리보기').length, 'each document row has its eye').toBe(2);
      expect(await page.locator('#msg-one span.bg-overlay-fill-3').count(), 'the lone row carries its status badge').toBeGreaterThanOrEqual(1);
      expect(one.map((p) => p.name), 'the lone link is one row (its name carries the status badge)').toEqual([expect.stringMatching(/^스토리 31/)]);
      expect(gates.length, 'the opened approval group has presses of its own').toBeGreaterThanOrEqual(3);
      expect(all.filter((p) => p.box[0] < -0.5 || p.box[2] > 390.5).map((p) => `${p.row} ${p.name}`), 'a press area leaving the 390 px screen').toEqual([]);
      expect(await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]), 'no sideways scroll').toEqual([390, 390]);
      writeFileSync(path.join(OUT, `parts-rows-390-${tag}.json`), JSON.stringify(all, null, 2));
      const rows = all.filter((p) => ROWS.test(p.name) || (p.row === 'docs' && p.name === ''));
      expect(under44(all), 'presses under 44 × 44 (rows and the approval group\'s own buttons)').toEqual([]);
      expect(rows.filter((p) => p.drawn !== p.press).map((p) => `${p.row} ${p.name} drawn ${p.drawn} press ${p.press}`), 'a row press bigger than the drawn row (a band)').toEqual([]);
      expect(swallowedOf(all), 'a press area covered by something that is no button').toEqual([]);
      for (const group of ['list', 'list-open', 'docs', 'onedoc', 'one', 'gates-open']) expect(overlapsOf(all.filter((p) => p.row === group)), `${group}: press areas that overlap`).toEqual([]);
    });
  });
}

// the mouse keeps its density: every change is a `touch:` one — with a mouse the rows are drawn and pressed at their old size (38 high), nothing is stretched to 44
test.describe('entity rows — a mouse', () => {
  test.use({ hasTouch: false, isMobile: false });
  for (const dark of [false, true]) {
    const tag = dark ? 'dark' : 'light';
    test(`[SID:5085] with a mouse the rows keep their drawn size — no row grew to the touch floor (${tag})`, async ({ page }) => {
      mkdirSync(OUT, { recursive: true });
      await open(page, dark);
      await page.setViewportSize({ width: 1440, height: 2400 }); // (the pictures are of the wide screen: the same rows with a mouse)
      const all: Part[] = [];
      for (const sel of ['#msg-list', '#msg-docs', '#msg-onedoc', '#msg-one']) {
        const parts = await measure(page, sel); all.push(...parts.map((p) => ({ ...p, row: sel })));
        await page.screenshot({ path: path.join(OUT, `rows-${sel.slice(5)}-1440-${tag}.png`), clip: await wideClipOf(page, sel) });
      }
      expect(all.filter((p) => /^(스토리|설계 문서) \d+/.test(p.name)).length, 'the rows were measured').toBeGreaterThanOrEqual(7);
      expect(all.filter((p) => p.minH >= 44).map((p) => `${p.row} ${p.name} min-height ${p.minH}`), 'a mouse gets the touch floor (min-height 44) on a row').toEqual([]);
      expect(all.filter((p) => /^(스토리|설계 문서) \d+/.test(p.name) && p.pressH >= 44).map((p) => `${p.row} ${p.name} ${p.pressH}`), 'a row that is 44 high with a mouse').toEqual([]);
      expect(all.filter((p) => p.drawn !== p.press).map((p) => `${p.row} ${p.name}`), 'a band reaches out on a mouse').toEqual([]);
    });
  }
});

async function wideClipOf(page: Page, sel: string) {
  const b = (await page.locator(sel).boundingBox())!;
  return { x: Math.max(0, b.x - 8), y: Math.max(0, b.y - 8), width: Math.min(560, b.width + 16), height: b.height + 16 };
}

async function clipOf(page: Page, sel: string) {
  const b = (await page.locator(sel).boundingBox())!;
  return { x: Math.max(0, b.x - 8), y: Math.max(0, b.y - 8), width: Math.min(390, b.width + 16), height: b.height + 16 };
}
