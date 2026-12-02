/**
 * story 5070 — every thing a finger can press INSIDE a chat message row, measured on a 390 phone (touch · coarse pointer) with the REAL `ChatBubble` (bundled with esbuild) and the real Tailwind build.
 * Parts a finger cannot press (`pointer-events: none` — the sender NAME on touch: the avatar beside it opens the same profile) are not pressables. What is measured is the PRESS AREA, not the drawn box: a part may be drawn small and carry a transparent band (`aria-hidden` · absolute) that reaches out — a press on the band IS a press on the part (story 5048). So per pressable:
 *   · its drawn box · its press box (the drawn box united with its own transparent bands) — both must be ≥ 44 × 44 on the phone
 *   · a real hit test at the press box's centre and the middle of its four edges, 3 px inside (`elementFromPoint`): what answers must be the part itself, a child of it, or another pressable (two neighbours may overlap — the later one wins) — never a part that is no button (a band swallowed by something drawn on top)
 * Rows: a person's text (theirs · mine) · an agent's text · a text with replies · a continuation row · an event card row · a chat-blocks card row (with an answer button). Result printed per part; the list of parts under 44 fails the test.
 * Pictures and the table: `~/.sprintable-shared/mirko/5070/`.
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
const OUT = path.join(os.homedir(), '.sprintable-shared', 'mirko', '5070');

let built: { js: string; css: string } | null = null;
async function build() {
  if (built) return built;
  const esbuild = req('esbuild') as typeof import('esbuild');
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client'; import { NextIntlClientProvider } from 'next-intl';
        import ko from './messages/ko.json';
        import { ChatBubble } from './src/components/chat/chat-bubble';
        import { AttachmentMedia } from './src/components/chat/attachment-media';
        const base = { memo_id: 'c1', attachments: [], created_at: '2026-11-14T03:16:00.000Z', sender_avatar_url: null, sender_runtime_type: null };
        const TEMPLATE = { blocks: [{ type: 'header', text: '승인 요청 {{payload.name}}' }, { type: 'text', text: '넘길까요?' }, { type: 'actions', actions: [{ label: '승인으로 올리기', action: 'publish', definition_key: 'org.acme.approve' }] }] };
        const DEFS = { 'org.acme.approve_req': { name: '승인 요청', block_template: TEMPLATE } };
        const BLOCKS = [{ type: 'header', text: '결제 화면 — 결정이 필요해요' }, { type: 'choices', index: 1, question: '어느 길로 갈까요?', options: [{ value: 'a', label: '되돌리기' }, { value: 'b', label: '고쳐서 가기' }] }];
        const MESSAGES = [
          { ...base, id: 'm1', created_by: 'h2', sender_name: '지우', sender_type: 'human', content: '상대 사람의 글입니다. 짧은 글.' },
          { ...base, id: 'm2', created_by: 'me', sender_name: '나', sender_type: 'human', content: '내가 쓴 글입니다.' },
          { ...base, id: 'm3', created_by: 'ag', sender_name: '미르코', sender_type: 'agent', content: '에이전트가 쓴 글입니다.' },
          { ...base, id: 'm4', created_by: 'h2', sender_name: '지우', sender_type: 'human', content: '답글이 달린 글입니다.', reply_count: 3, last_reply_at: '2026-11-14T04:20:00.000Z' },
          { ...base, id: 'm5', created_by: 'h2', sender_name: '지우', sender_type: 'human', content: '같은 사람이 이어서 쓴 글(이어진 줄).' },
          { ...base, id: 'm6', created_by: 'sys', sender_name: '시스템', sender_type: 'agent', content: '[이벤트] org.acme.approve_req', event: { event_key: 'org.acme.approve_req', payload: { name: '가입 흐름' }, refs: {} } },
          { ...base, id: 'm7', created_by: 'ag', sender_name: '미르코', sender_type: 'agent', content: '', blocks: BLOCKS },
          { ...base, id: 'm8', created_by: 'h3', sender_name: 'N', sender_type: 'human', content: '이름이 한 글자인 사람의 글.' },
        ];
        window.__mount = () => {
          window.__dashboardCtx = { currentMemberType: 'human', role: 'admin', currentTeamMemberId: 'me', projectId: 'p1' };
          createRoot(document.getElementById('root')).render(React.createElement(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' },
            React.createElement('div', { id: 'list', style: { padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: '12px' }, className: 'bg-ds-background' },
              ...MESSAGES.map((m, i) => React.createElement(ChatBubble, { key: m.id, message: m, isMine: m.created_by === 'me', isGrouped: m.id === 'm5', onOpenThread: () => {}, eventDefinitionsByKey: DEFS })),
              // the media parts of a row (an audio the person pressed play on · a failed signing's retry button): the AttachmentMedia a message row holds, each in its own msg-… frame so the same measurement reads it
              React.createElement('div', { id: 'msg-media-ready' }, React.createElement(AttachmentMedia, { storedUrl: 'ok.mp3', conversationId: 'c1', label: '음성 메모', kind: 'audio' })),
              React.createElement('div', { id: 'msg-media-expired' }, React.createElement(AttachmentMedia, { storedUrl: 'bad.mp3', conversationId: 'c1', label: '못 받은 음성', kind: 'audio' })),
              React.createElement('div', { id: 'msg-media-unsupported' }, React.createElement(AttachmentMedia, { storedUrl: 'ok2.mp3', conversationId: 'c1', label: '못 여는 음성', kind: 'audio' })))));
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
  await page.setViewportSize({ width: 390, height: 2600 }); // (tall enough for every row to be on screen: `elementFromPoint` answers nothing for a point outside the viewport)
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${dark ? 'dark' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-ds-background"><div id="root"></div></body></html>` });
    if (url.pathname === '/api/attachments/sign') return url.searchParams.get('path')?.includes('bad') ? route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }) : route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: { url: 'http://preview.test/a.wav' } }) });
    if (url.pathname === '/a.wav') return route.fulfill({ contentType: 'audio/wav', body: Buffer.from('UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=', 'base64') });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: [] }) });
  });
  await page.goto('about:blank'); await page.goto('http://preview.test/');
  await page.addScriptTag({ content: js });
  await page.evaluate(() => (window as unknown as { __mount: () => void }).__mount());
  await page.locator('#msg-m8').waitFor();
  // press play on both media frames: one signs, one is refused (500 → «expired» with its retry button)
  await page.locator('#msg-media-ready button').click();
  await page.locator('#msg-media-ready audio').waitFor();
  await page.locator('#msg-media-expired button').click();
  await page.locator('#msg-media-expired button', { hasText: /다시|재시도|retry/i }).waitFor();
  // the third frame: it signs, then the player cannot play the format (an `error` on the audio) → the download link fallback
  await page.locator('#msg-media-unsupported button').click();
  await page.locator('#msg-media-unsupported audio').waitFor();
  await page.evaluate(() => document.querySelector('#msg-media-unsupported audio')!.dispatchEvent(new Event('error')));
  await page.locator('#msg-media-unsupported a[download]').waitFor();
  await page.evaluate(() => window.scrollTo(0, 0)); // (the play clicks scrolled the page)
  await page.waitForTimeout(300);
}

type Part = { row: string; name: string; drawn: string; press: string; pressH: number; pressW: number; hits: string[] };

const measure = (page: Page) => page.evaluate(() => {
  const out: Array<{ row: string; name: string; drawn: string; press: string; pressH: number; pressW: number; hits: string[] }> = [];
  const nameOf = (el: Element) => el.getAttribute('data-testid') || el.getAttribute('aria-label') || (el.textContent || '').trim().slice(0, 18) || el.tagName.toLowerCase();
  const visible = (el: Element) => { const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.display !== 'none' && cs.visibility !== 'hidden' && cs.pointerEvents !== 'none' && r.width > 0 && r.height > 0 && Number(cs.opacity) > 0; };
  for (const row of Array.from(document.querySelectorAll('[id^="msg-"]'))) {
    for (const el of Array.from(row.querySelectorAll('button, a[href], [role="button"], input, select, summary, audio[controls], video[controls]'))) {
      if (!visible(el)) continue;
      const r = el.getBoundingClientRect();
      let L = r.left, T = r.top, R = r.right, B = r.bottom;
      for (const h of Array.from(el.querySelectorAll('[aria-hidden="true"]'))) { const cs = getComputedStyle(h); if (cs.position !== 'absolute') continue; const hr = h.getBoundingClientRect(); if (hr.width <= 0 || hr.height <= 0) continue; L = Math.min(L, hr.left); T = Math.min(T, hr.top); R = Math.max(R, hr.right); B = Math.max(B, hr.bottom); }
      const hits: string[] = [];
      for (const [x, y] of [[(L + R) / 2, (T + B) / 2], [(L + R) / 2, T + 3], [(L + R) / 2, B - 3], [L + 3, (T + B) / 2], [R - 3, (T + B) / 2]] as Array<[number, number]>) { // (the middle of each edge — a round part's corners are outside it, and a press there is no press)
        const at = document.elementFromPoint(x, y);
        if (!at) { hits.push('nothing'); continue; }
        if (el.contains(at)) continue;
        const other = at.closest('button, a[href], [role="button"], input, select, summary, audio[controls], video[controls]');
        if (other) continue; // (a neighbour's press: two parts may overlap — the later one wins)
        hits.push(`swallowed by ${at.tagName.toLowerCase()}${at.getAttribute('data-testid') ? '[' + at.getAttribute('data-testid') + ']' : ''}`);
      }
      const own = document.elementFromPoint((L + R) / 2, (T + B) / 2); if (own && !el.contains(own)) hits.push(`centre answered by ${own.tagName.toLowerCase()}${own.getAttribute('data-testid') ? '[' + own.getAttribute('data-testid') + ']' : ''}`); // (the middle of a part must be the part itself — a neighbour may share an edge, never the centre)
      out.push({ row: (row as HTMLElement).id, name: nameOf(el), drawn: `${Math.round(r.width)}×${Math.round(r.height)}`, press: `${Math.round(R - L)}×${Math.round(B - T)}`, pressH: Math.round(B - T), pressW: Math.round(R - L), hits });
    }
  }
  return out;
});

for (const dark of [false, true]) {
  test.describe(`message rows ${dark ? 'dark' : 'light'}`, () => {
    test.use({ hasTouch: true, isMobile: true });
    test(`[SID:5070] 390 phone: every pressable of a message row has a press area of at least 44 × 44 and no band is swallowed (${dark ? 'dark' : 'light'})`, async ({ page }) => {
      mkdirSync(OUT, { recursive: true });
      await open(page, dark);
      const parts: Part[] = await measure(page);
      const table = parts.map((p) => `${p.row.padEnd(7)} ${p.name.padEnd(30)} drawn ${p.drawn.padEnd(9)} press ${p.press.padEnd(9)}${p.hits.length ? ' · ' + p.hits.join(' | ') : ''}`);
      console.log(`\n[5070 ${dark ? 'dark' : 'light'}] ${parts.length} pressables\n${table.join('\n')}`);
      writeFileSync(path.join(OUT, `parts-390-${dark ? 'dark' : 'light'}.json`), JSON.stringify(parts, null, 2));
      await page.screenshot({ path: path.join(OUT, `rows-390-${dark ? 'dark' : 'light'}.png`), fullPage: true });
      // every row drew what it should (not just «some»): 8 message rows (a «⋯» each · a touch reply each) · the sender names of other people (6: m1 m3 m4 m6 m7 m8) · the reply-count button (m4) · the audio control and the retry button of the media frames
      const count = (re: RegExp) => parts.filter((p) => re.test(p.name)).length;
      expect(count(/^chat-bubble-menu-button$/), '«⋯» in each of the 8 rows').toBe(8);
      expect(count(/^chat-bubble-reply-button-touch$/), 'the touch reply in each of the 8 rows').toBe(8);
      // the names of other people (6 rows: m1 m3 m4 m6 m7 m8 — the one-letter N too) are no touch target: pointer-events none (the avatar beside each carries the press)
      const nameSpans = await page.evaluate(() => Array.from(document.querySelectorAll('span[role="button"]')).filter((s) => !s.querySelector('svg') && (s.getAttribute('class') || '').includes('text-editorial-meta')).map((s) => getComputedStyle(s).pointerEvents));
      expect(nameSpans, 'six sender names').toHaveLength(6);
      expect(nameSpans.filter((v) => v !== 'none'), 'a name a finger could press').toEqual([]);
      expect(count(/개의 답글/), 'the reply-count button').toBe(1);
      expect(parts.filter((p) => p.row === 'msg-media-unsupported').length, 'the unsupported-format download link').toBe(1);
      expect(parts.filter((p) => p.row === 'msg-media-ready').length, 'the played audio\'s control').toBe(1);
      expect(parts.filter((p) => p.row === 'msg-media-expired').length, 'the retry button').toBe(1);
      // a band reaches out of its part by a little (bounded: a band missing its host's `relative` would cover the whole column)
      const huge = parts.filter((p) => p.name !== '지' && !/^(미|시)$/.test(p.name) && (p.pressW > 340 || p.pressH > 120) && !/^(승인으로|1|2)/.test(p.name));
      expect(huge.map((p) => `${p.row} ${p.name} ${p.press}`), 'a band that grew past its part').toEqual([]);
      const under = parts.filter((p) => p.pressH < 44 || p.pressW < 44);
      expect(under.map((p) => `${p.row} ${p.name} ${p.press}`), `parts whose press area is under 44 × 44: ${JSON.stringify(under.map((p) => `${p.row} ${p.name} ${p.press}`))}`).toEqual([]);
      const swallowed = parts.filter((p) => p.hits.length > 0);
      expect(swallowed.map((p) => `${p.row} ${p.name}: ${p.hits.join(',')}`), 'a band or corner answered by something that is no button').toEqual([]);
    });
  });
}

// a MOUSE (fine pointer · no touch) never meets the bands: they are `hidden touch:block` — nothing transparent lies over a bubble's first line for a person with a mouse (codex 11-30)
test('[SID:5070] mouse: the press bands are not drawn at all', async ({ page }) => {
  await open(page, false);
  const shown = await page.evaluate(() => Array.from(document.querySelectorAll('[data-testid$="-hit"]')).map((el) => el.getClientRects().length)); // (drawn = has a box; a band inside a `display: none` parent has none)
  expect(shown.length, 'the bands exist in the DOM (they are only hidden)').toBeGreaterThanOrEqual(6); // (the avatars' — story 5107: «⋯» has no band any more, its body is already a 44 box on a phone)
  expect(await page.locator('[data-testid="chat-bubble-menu-hit"]').count(), 'no «⋯» band (story 5107)').toBe(0);
  expect(shown.filter((n) => n > 0), 'a band drawn for a mouse').toEqual([]);
  const names = await page.evaluate(() => Array.from(document.querySelectorAll('span[role="button"]')).filter((s) => !s.querySelector('svg') && (s.getAttribute('class') || '').includes('text-editorial-meta')).map((s) => getComputedStyle(s).pointerEvents));
  expect(names.length).toBe(6);
  expect(names.filter((v) => v === 'none'), 'a name a mouse cannot press').toEqual([]);
});
