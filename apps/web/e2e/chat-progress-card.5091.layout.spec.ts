/**
 * story 5091 (PO 12-01) — the SERVER's progress card under an agent's words (its story rows) and the link group in the same words, measured in Chromium with the REAL ChatBubble (bundled with esbuild) and the real Tailwind build
 * of globals.css; only the data is a stand-in. Two things:
 *   ① density — a card row is pressed at 44 × 44 on a PHONE (390 · touch) and keeps its drawn density with a MOUSE (1440: no `min-height: 44`, not 44 high) — the same `touch:` rule as the 5070 / 5079 / 5085 specs;
 *   ② no double — when every story of the words' link group is on the card, the card stays and the group is not drawn; a partial overlap draws both; a message without a card keeps its group.
 * The pictures go to `~/.sprintable-shared/mirko/5091/shots/`.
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
const OUT = path.join(os.homedir(), '.sprintable-shared', 'mirko', '5091', 'shots');
const UUID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const LINKS = (ns: number[]) => ns.map((n) => `[연결 ${n}](entity:story:${UUID(n)})`).join('\n\n');
const POINTERS = (ns: number[]) => ns.map((n) => ({ kind: 'story', ref: UUID(n) }));
const REFS = (ns: number[]) => ns.map((n) => ({ target_type: 'story', target_id: UUID(n), form: 'mention', proof_payload: null, referenced_at: '2026-12-01T00:00:00Z' }));
const FOUR = [11, 12, 13, 14];
const STATUS: Record<number, string> = { 11: 'in-progress', 12: 'done', 13: 'backlog', 14: 'in-review' };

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
        import { ReadingPanelProvider } from './src/components/chat/reading-panel-context';
        const now = new Date().toISOString();
        const base = { memo_id: 'c1', attachments: [], created_at: now, sender_avatar_url: null, sender_runtime_type: null, created_by: 'ag', sender_name: '미르코', sender_type: 'agent' };
        const MESSAGES = [
          { ...base, id: 'full', content: ${JSON.stringify(LINKS(FOUR))}, references: ${JSON.stringify(REFS(FOUR))}, under_refs: ${JSON.stringify(POINTERS(FOUR))} },
          { ...base, id: 'partial', content: ${JSON.stringify(LINKS(FOUR))}, references: ${JSON.stringify(REFS(FOUR))}, under_refs: ${JSON.stringify(POINTERS([11, 12]))} },
          { ...base, id: 'nocard', content: ${JSON.stringify(LINKS(FOUR))}, references: ${JSON.stringify(REFS(FOUR))} },
          { ...base, id: 'prose', content: ${JSON.stringify('진행 정리해 드려요.\n\n' + LINKS(FOUR))}, references: ${JSON.stringify(REFS(FOUR))}, under_refs: ${JSON.stringify(POINTERS(FOUR))} },
        ];
        window.__mount = () => {
          window.__dashboardCtx = { currentMemberType: 'human', role: 'admin', currentTeamMemberId: 'me', projectId: 'p1' };
          createRoot(document.getElementById('root')).render(React.createElement(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' }, React.createElement(ToastProvider, null, React.createElement(ReadingPanelProvider, { value: { open: () => {}, close: () => {}, navigateTo: () => {} } },
            React.createElement('div', { id: 'list', style: { padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: '16px' }, className: 'bg-ds-background' },
              ...MESSAGES.map((m) => React.createElement(ChatBubble, { key: m.id, message: m, isMine: false, isGrouped: false, onOpenThread: () => {}, onRespondHitl: async () => {}, hitlAnswer: null, projectId: 'p1', onOpenReadingPanel: () => {} })))))));
        };`,
      resolveDir: WEB, loader: 'tsx',
    },
    bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent', jsx: 'automatic',
    tsconfig: path.join(WEB, 'tsconfig.json'),
    define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_APP_URL': '"https://app.sprintable.ai"' },
    plugins: [
      { name: 'card-5091-stubs', setup(b) {
        b.onResolve({ filter }, (a) => ({ path: a.path, namespace: 'card5091' }));
        b.onLoad({ filter: /.*/, namespace: 'card5091' }, (a) => ({ contents: bodies[a.path]!, loader: 'js', resolveDir: WEB }));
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

async function open(page: Page, dark: boolean, width: number) {
  const { js, css } = await build();
  await page.setViewportSize({ width, height: 2600 });
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${dark ? 'dark' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-ds-background text-ds-ink"><div id="root"></div></body></html>` });
    const story = /^\/api\/stories\/00000000-0000-4000-8000-0*(\d+)$/.exec(url.pathname);
    if (story) return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: { title: `장 ${story[1]} 정리`, status: STATUS[Number(story[1])] ?? 'backlog', project_id: 'p1' } }) });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: [] }) });
  });
  page.on('pageerror', (e) => console.log('PAGEERROR', String(e).slice(0, 300)));
  await page.goto('about:blank'); await page.goto('http://preview.test/');
  await page.addScriptTag({ content: js });
  await page.evaluate(() => (window as unknown as { __mount: () => void }).__mount());
  await page.locator('#msg-full').waitFor({ timeout: 8000 }).catch(async () => { console.log('BODY', (await page.locator('body').innerText()).slice(0, 400)); throw new Error('mount failed'); });
  await page.locator('#msg-full [data-testid="chat-under-refs"][data-state="ready"]').waitFor({ timeout: 8000 }); // (the card has read its rows — waited for, not a fixed time)
  await page.locator('#msg-partial [data-testid="chat-under-refs"][data-state="ready"]').waitFor({ timeout: 8000 });
}

/** the card rows of a message: the buttons of its progress list, with what a user would press */
const cardRows = (page: Page, id: string) => page.evaluate((id) => {
  const rows = Array.from(document.querySelectorAll(`#msg-${id} [data-testid="chat-under-refs"] li button`));
  return rows.map((el) => {
    const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
    const hits: string[] = [];
    for (const [x, y] of [[(r.left + r.right) / 2, (r.top + r.bottom) / 2], [(r.left + r.right) / 2, r.top + 3], [(r.left + r.right) / 2, r.bottom - 3], [r.left + 3, (r.top + r.bottom) / 2], [r.right - 3, (r.top + r.bottom) / 2]] as Array<[number, number]>) {
      const at = document.elementFromPoint(x, y);
      if (!at) { hits.push('nothing'); continue; }
      if (el.contains(at)) continue;
      if (at.closest('button, a[href], [role="button"]')) continue;
      hits.push(`swallowed by ${at.tagName.toLowerCase()}`);
    }
    return { name: (el.textContent || '').trim().slice(0, 16), w: Math.round(r.width), h: Math.round(r.height), minH: Math.round(parseFloat(cs.minHeight) || 0), box: [r.left, r.top, r.right, r.bottom], hits };
  });
}, id);
/** group rows of a message = the buttons of its words that are not the card's: the labels the words gave them («연결 n») */
const groupRowCount = (page: Page, id: string) => page.evaluate((id) => Array.from(document.querySelectorAll(`#msg-${id} button`)).filter((b) => !b.closest('[data-testid="chat-under-refs"]') && /연결 \d/.test(b.textContent || '')).length, id);
const cardCount = (page: Page, id: string) => page.locator(`#msg-${id} [data-testid="chat-under-refs"]`).count();
const clipOf = async (page: Page, sel: string, w: number) => { const b = (await page.locator(sel).boundingBox())!; return { x: Math.max(0, b.x - 8), y: Math.max(0, b.y - 8), width: Math.min(w, b.width + 16), height: b.height + 16 }; };

test.setTimeout(60_000);
for (const dark of [false, true]) {
  const tag = dark ? 'dark' : 'light';
  test.describe(`progress card — a phone ${tag}`, () => {
    test.use({ hasTouch: true, isMobile: true });
    test(`[SID:5091] 390 touch: every card row is a ≥ 44 × 44 press that answers (a real box, no band) · full cover = card without the group · partial = both · no card = the group (${tag})`, async ({ page }) => {
      mkdirSync(OUT, { recursive: true });
      await open(page, dark, 390);
      const full = await cardRows(page, 'full'); const partial = await cardRows(page, 'partial'); const prose = await cardRows(page, 'prose');
      console.log(`[5091 390 ${tag}] full rows ${full.map((r) => `${r.w}×${r.h}`).join(' ')} · partial rows ${partial.map((r) => `${r.w}×${r.h}`).join(' ')}`);
      for (const id of ['full', 'partial', 'nocard', 'prose']) await page.screenshot({ path: path.join(OUT, `${id}-390-${tag}.png`), clip: await clipOf(page, `#msg-${id}`, 390) });
      expect(full.length, 'the full-cover card has its four rows').toBe(4);
      expect(partial.length, 'the partial card has its two rows').toBe(2);
      for (const r of [...full, ...partial, ...prose]) { expect(r.h, `${r.name} height`).toBeGreaterThanOrEqual(44); expect(r.w, `${r.name} width`).toBeGreaterThanOrEqual(44); expect(r.hits, `${r.name} press covered by something that is no button`).toEqual([]); }
      expect(await cardCount(page, 'full'), 'full cover: one card').toBe(1);
      expect(await groupRowCount(page, 'full'), 'full cover: the group is not drawn').toBe(0);
      expect(await cardCount(page, 'partial'), 'partial overlap: the card').toBe(1);
      expect(await groupRowCount(page, 'partial'), 'partial overlap: the group stays').toBeGreaterThanOrEqual(3);
      expect(await cardCount(page, 'nocard'), 'no card').toBe(0);
      expect(await groupRowCount(page, 'nocard'), 'no card: the group as before').toBeGreaterThanOrEqual(3);
      expect(await cardCount(page, 'prose'), 'prose: the card').toBe(1);
      expect(await groupRowCount(page, 'prose'), 'prose: the group is not drawn').toBe(0);
      expect(await page.locator('#msg-prose').innerText(), 'the words stay').toContain('진행 정리해 드려요.');
      expect(await page.locator('#msg-full [data-testid="chat-bubble-text"]').count(), 'words that were only the covered group leave no text block').toBe(0);
      expect(await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]), 'no sideways scroll').toEqual([390, 390]);
    });
  });
  test.describe(`progress card — a mouse ${tag}`, () => {
    test.use({ hasTouch: false, isMobile: false });
    test(`[SID:5091] 1440 mouse: the card rows keep the drawn density — no min-height 44, none 44 high (${tag})`, async ({ page }) => {
      mkdirSync(OUT, { recursive: true });
      await open(page, dark, 1440);
      const full = await cardRows(page, 'full'); const partial = await cardRows(page, 'partial'); const prose = await cardRows(page, 'prose');
      console.log(`[5091 1440 ${tag}] full rows ${full.map((r) => `${r.w}×${r.h} min ${r.minH}`).join(' · ')}`);
      for (const id of ['full', 'partial', 'nocard', 'prose']) await page.screenshot({ path: path.join(OUT, `${id}-1440-${tag}.png`), clip: await clipOf(page, `#msg-${id}`, 560) });
      expect(full.length + partial.length + prose.length, 'the rows were measured').toBe(10);
      expect([...full, ...partial, ...prose].filter((r) => r.minH >= 44).map((r) => `${r.name} min-height ${r.minH}`), 'a mouse gets the touch floor on a card row').toEqual([]);
      expect([...full, ...partial, ...prose].filter((r) => r.h >= 44).map((r) => `${r.name} ${r.w}×${r.h}`), 'a card row 44 high with a mouse').toEqual([]);
      expect(await cardCount(page, 'full')).toBe(1);
      expect(await groupRowCount(page, 'full'), 'full cover: the group is not drawn with a mouse either').toBe(0);
      expect(await groupRowCount(page, 'partial')).toBeGreaterThanOrEqual(3);
    });
  });
}
