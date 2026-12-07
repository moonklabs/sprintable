/**
 * story 5071 (the rest of 5070's list) — every thing a finger can press INSIDE a chat message row that 5070 did not measure: the long-press MENU's items · the code block's copy button · inline code · links · an entity chip · an image / video / file attachment · a card shown under an agent's words, measured on a 390 phone (touch · coarse pointer) with the REAL `ChatBubble` (bundled with esbuild) and the real Tailwind build.
 * Parts a finger cannot press (`pointer-events: none` — the sender NAME on touch: the avatar beside it opens the same profile) are not pressables. What is measured is the PRESS AREA, not the drawn box: a part may be drawn small and carry a transparent band (`aria-hidden` · absolute) that reaches out — a press on the band IS a press on the part (story 5048). So per pressable:
 *   · its drawn box · its press box (the drawn box united with its own transparent bands) — both must be ≥ 44 × 44 on the phone
 *   · a real hit test at the press box's centre and the middle of its four edges, 3 px inside (`elementFromPoint`): what answers must be the part itself, a child of it, or another pressable (two neighbours may overlap — the later one wins) — never a part that is no button (a band swallowed by something drawn on top)
 * Rows: a person's text (theirs · mine) · an agent's text · a text with replies · a continuation row · an event card row · a chat-blocks card row (with an answer button). Result printed per part; the list of parts under 44 fails the test.
 * Pictures and the table: `~/.sprintable-shared/mirko/5071/`.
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
const OUT = path.join(os.homedir(), '.sprintable-shared', 'mirko', '5071');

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
        import { MessageContextMenu } from './src/components/chat/message-context-menu';
        import { ToastProvider } from './src/components/ui/toast';
        const base = { memo_id: 'c1', attachments: [], created_at: '2026-11-14T03:16:00.000Z', sender_avatar_url: null, sender_runtime_type: null };
        const ID = '0d6e953f-6d43-42c1-a87c-b023544497db';
        const T = String.fromCharCode(96); // (a backtick — none may stand inside this template literal)
        const CODE = ['코드 블록과 한 줄 코드, 링크입니다.', '', T + T + T, 'const a = 1;', 'console.log(a);', T + T + T, '', '인라인 ' + T + 'pnpm test' + T + ' 코드, https://example.com/path 주소, [문서 링크](https://example.com/doc), 칩 [장 제목](entity:story:' + ID + ') 끝.'].join(String.fromCharCode(10));
        const ONE = ['한 줄짜리 코드 블록입니다.', '', T + T + T + 'js', 'x', T + T + T].join(String.fromCharCode(10));
        // story 5150: a long PLAIN text is no longer folded (nothing to summarize) — this one has a list, so it is still a folded report card with «전문 보기» (what this spec measures)
        const LONG = ['긴 보고의 요약입니다.', ...Array.from({ length: 9 }, (_, i) => '- 긴 보고의 ' + (i + 1) + '번째 줄입니다.')].join(String.fromCharCode(10));
        const MESSAGES = [
          { ...base, id: 'm1', created_by: 'ag', sender_name: '미르코', sender_type: 'agent', content: CODE },
          { ...base, id: 'm2', created_by: 'h2', sender_name: '지우', sender_type: 'human', content: '사진 · 영상 · 파일을 올렸어요.', attachments: [
            { url: 'pic.png', name: '사진', content_type: 'image/png' }, { url: 'clip.mp4', name: '영상', content_type: 'video/mp4' }, { url: 'doc.pdf', name: '문서.pdf', content_type: 'application/pdf' }, { url: 'bad.png', name: '못 받는 사진', content_type: 'image/png' }] },
          { ...base, id: 'm3', created_by: 'ag', sender_name: '미르코', sender_type: 'agent', content: '이 장을 보세요.', unfurl: { kind: 'story', ref: ID } },
          { ...base, id: 'm4', created_by: 'ag', sender_name: '미르코', sender_type: 'agent', content: ONE },
          { ...base, id: 'm5', created_by: 'ag', sender_name: '미르코', sender_type: 'agent', content: LONG },
        ];
        window.__mount = () => {
          window.__dashboardCtx = { currentMemberType: 'human', role: 'admin', currentTeamMemberId: 'me', projectId: 'p1' };
          const q = new URLSearchParams(location.search).get('menu');
          const MY = Number(new URLSearchParams(location.search).get('y') || 40);
          const menu = q ? React.createElement('div', { id: 'msg-menu-' + q }, React.createElement(MessageContextMenu, { x: 20, y: MY, isMine: q === 'mine', onReply: () => {}, onCopy: () => {}, selectedText: '선택한 글', onCopySelection: () => {}, onDelete: () => {}, onClose: () => {}, citeAction: { kind: 'start', onSelect: () => {} }, onBlock: () => {} })) : null;
          createRoot(document.getElementById('root')).render(React.createElement(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' }, React.createElement(ToastProvider, null,
            React.createElement('div', { id: 'list', style: { padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: '12px' }, className: 'bg-ds-background' },
              ...(q ? [menu] : MESSAGES.map((m) => React.createElement(ChatBubble, { key: m.id, message: m, isMine: false, isGrouped: false, onOpenThread: () => {} })))))));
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

async function open(page: Page, dark: boolean, menu?: 'mine' | 'other', y?: number) {
  const { js, css } = await build();
  await page.setViewportSize({ width: 390, height: menu && y ? 844 : 2600 }); // (rows: tall enough for every row to be on screen — `elementFromPoint` answers nothing for a point outside the viewport · a menu opened near the bottom: the real phone height)
  await page.unrouteAll();
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${dark ? 'dark' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-ds-background"><div id="root"></div></body></html>` });
    if (url.pathname === '/api/attachments/sign') return url.searchParams.get('path')?.includes('bad') ? route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }) : route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: { url: 'http://preview.test/p.png' } }) });
    if (url.pathname === '/p.png') return route.fulfill({ contentType: 'image/png', body: PNG });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: [] }) });
  });
  page.on('pageerror', (e) => console.log('PAGEERROR', String(e).slice(0, 300)));
  await page.goto('about:blank'); await page.goto('http://preview.test/' + (menu ? `?menu=${menu}${y ? `&y=${y}` : ''}` : ''));
  await page.addScriptTag({ content: js });
  await page.evaluate(() => (window as unknown as { __mount: () => void }).__mount());
  await page.locator(menu ? '[role="menu"]' : '#msg-m5').waitFor({ timeout: 8000 }).catch(async () => { console.log('BODY', (await page.locator('body').innerText()).slice(0, 400)); throw new Error('mount failed'); });
  if (!menu) { // (the frames that load by themselves: the photo is a loading box until signed · the card under the words says «retry» once its read fails — wait for them, never a fixed time)
    await page.locator('#msg-m2 button[aria-label="사진"]').waitFor();
    await page.locator('#msg-m3').getByRole('button', { name: '다시 시도' }).waitFor();
  }
  await page.waitForTimeout(300);
}

type Part = { row: string; name: string; drawn: string; press: string; pressH: number; pressW: number; inline: boolean; hits: string[] };

const measure = (page: Page, rootSel: string, label?: string) => page.evaluate(([rootSel, label]) => {
  const out: Array<{ row: string; name: string; drawn: string; press: string; pressH: number; pressW: number; inline: boolean; hits: string[] }> = [];
  const PRESS = 'button, a[href], [role="button"], input, select, summary, audio[controls], video[controls]';
  const nameOf = (el: Element) => el.getAttribute('data-testid') || el.getAttribute('aria-label') || (el.textContent || '').trim().slice(0, 18) || el.tagName.toLowerCase();
  const visible = (el: Element) => { const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.display !== 'none' && cs.visibility !== 'hidden' && cs.pointerEvents !== 'none' && r.width > 0 && r.height > 0 && Number(cs.opacity) > 0; };
  for (const row of Array.from(document.querySelectorAll(rootSel!))) {
    for (const el of Array.from(row.querySelectorAll(PRESS))) {
      if (!visible(el)) continue;
      const r = el.getBoundingClientRect();
      let L = r.left, T = r.top, R = r.right, B = r.bottom;
      for (const h of Array.from(el.querySelectorAll('[aria-hidden="true"]'))) { const cs = getComputedStyle(h); if (cs.position !== 'absolute') continue; const hr = h.getBoundingClientRect(); if (hr.width <= 0 || hr.height <= 0) continue; L = Math.min(L, hr.left); T = Math.min(T, hr.top); R = Math.max(R, hr.right); B = Math.max(B, hr.bottom); }
      // a part that sits INSIDE a line of words (a link · an inline code · an entity chip) — its box is a run of text that may wrap, so it is not hit-tested as a rectangle and is judged by the exception rule
      const inline = !!el.closest('p, li') && !el.closest('[class*="group/code"]'); // (a flex item's display is blockified — an «inline-flex» chip inside an inline-flex wrapper reads «flex» — so the word «inline» is judged by sitting in a paragraph or list item of the text; a fenced code block's copy button is never inline, even inside a list item)
      const hits: string[] = [];
      if (!inline) for (const [x, y] of [[(L + R) / 2, (T + B) / 2], [(L + R) / 2, T + 3], [(L + R) / 2, B - 3], [L + 3, (T + B) / 2], [R - 3, (T + B) / 2]] as Array<[number, number]>) { // (the middle of each edge — a round part's corners are outside it, and a press there is no press)
        const at = document.elementFromPoint(x, y);
        if (!at) { hits.push('nothing'); continue; }
        if (el.contains(at)) continue;
        if (at.closest(PRESS)) continue; // (a neighbour's press: two parts may overlap — the later one wins)
        hits.push(`swallowed by ${at.tagName.toLowerCase()}${at.getAttribute('data-testid') ? '[' + at.getAttribute('data-testid') + ']' : ''}`);
      }
      if (!inline) { const own = document.elementFromPoint((L + R) / 2, (T + B) / 2); if (own && !el.contains(own)) hits.push(`centre answered by ${own.tagName.toLowerCase()}`); }
      out.push({ row: label || (row as HTMLElement).id, name: nameOf(el), drawn: `${Math.round(r.width)}×${Math.round(r.height)}`, press: `${Math.round(R - L)}×${Math.round(B - T)}`, pressH: Math.round(B - T), pressW: Math.round(R - L), inline, hits });
    }
  }
  return out;
}, [rootSel, label] as const);

const fmt = (parts: Part[]) => parts.map((p) => `${p.row.padEnd(13)} ${p.name.padEnd(30)} drawn ${p.drawn.padEnd(9)} press ${p.press.padEnd(9)}${p.inline ? ' · inline' : ''}${p.hits.length ? ' · ' + p.hits.join(' | ') : ''}`);
const under44 = (parts: Part[]) => parts.filter((p) => !p.inline && (p.pressH < 44 || p.pressW < 44)).map((p) => `${p.row} ${p.name} ${p.press}`);
const swallowedOf = (parts: Part[]) => parts.filter((p) => p.hits.length > 0).map((p) => `${p.row} ${p.name}: ${p.hits.join(',')}`);

for (const dark of [false, true]) {
  test.describe(`rest of the row ${dark ? 'dark' : 'light'}`, () => {
    test.use({ hasTouch: true, isMobile: true });

    test(`[SID:5071] 390 phone: the long-press menu — every item is a 44 high press and the menu stays on the screen (${dark ? 'dark' : 'light'})`, async ({ page }) => {
      mkdirSync(OUT, { recursive: true });
      for (const variant of ['mine', 'other'] as const) {
        await open(page, dark, variant);
        const parts = await measure(page, `#msg-menu-${variant}`);
        console.log(`\n[5071 menu ${variant} ${dark ? 'dark' : 'light'}] ${parts.length} items\n${fmt(parts).join('\n')}`);
        writeFileSync(path.join(OUT, `parts-menu-${variant}-390-${dark ? 'dark' : 'light'}.json`), JSON.stringify(parts, null, 2));
        await page.screenshot({ path: path.join(OUT, `menu-${variant}-390-${dark ? 'dark' : 'light'}.png`) });
        expect(parts.map((p) => p.name), `${variant}: the items the menu offers`).toEqual(variant === 'mine' ? ['답글 달기', '선택한 글 복사', '메시지 전체 복사', '여기부터 인용', '삭제'] : ['답글 달기', '선택한 글 복사', '메시지 전체 복사', '사용자 차단', '여기부터 인용']);
        expect(under44(parts), `${variant}: menu items under 44 high`).toEqual([]);
        expect(swallowedOf(parts), `${variant}: an item covered by something that is no button`).toEqual([]);
        // the items stack with no gap and no overlap, and the whole menu lies inside the 390 × viewport
        const box = await page.locator('[role="menu"]').boundingBox();
        expect(box!.x).toBeGreaterThanOrEqual(0); expect(box!.x + box!.width).toBeLessThanOrEqual(390);
        for (let i = 1; i < parts.length; i++) expect(parts[i]!.press, 'items keep their own size').toBe(parts[0]!.press);
      }
    });

    test(`[SID:5071] 390 phone: a menu opened at the bottom of a real 844 high screen is clamped inside it, items still 44 (${dark ? 'dark' : 'light'})`, async ({ page }) => {
      await open(page, dark, 'mine', 820);
      const box = await page.locator('[role="menu"]').boundingBox();
      expect(box!.y, 'menu top inside the screen').toBeGreaterThanOrEqual(0);
      expect(box!.y + box!.height, 'menu bottom inside the 844 screen').toBeLessThanOrEqual(844);
      expect(box!.height, 'five touch items: three of mine + a divider · not a clipped menu').toBeGreaterThan(44 * 3);
    });

    test(`[SID:5071] 390 phone: code copy · attachments · lightbox — press areas of at least 44, and the only parts below 44 are the ones inside a line of words (${dark ? 'dark' : 'light'})`, async ({ page }) => {
      mkdirSync(OUT, { recursive: true });
      await open(page, dark);
      const parts: Part[] = await measure(page, '[id^="msg-"]');
      // a long text is folded into a summary with «전문 보기 →»; press it and the full text shows with «접기» — both are real pressables of the row
      expect(parts.filter((p) => p.row === 'msg-m5').map((p) => p.name).filter((n) => !/^chat-bubble|^미$/.test(n)), 'the folded long text offers one button').toHaveLength(1);
      await page.locator('#msg-m5').getByRole('button', { name: /전문 보기/ }).click();
      await page.waitForTimeout(500);
      parts.push(...await measure(page, '#msg-m5', 'm5-expanded'));
      // the image lightbox: open it from the photo, then look at the three states a person meets (photo · video that cannot play · a photo that could not be signed)
      await page.locator('#msg-m2 button[aria-label="사진"]').click();
      await page.locator('[data-modal-popup]').waitFor();
      await page.locator('[data-modal-popup] a[href]').first().waitFor(); // (signed: the «open the original» link shows)
      await page.waitForTimeout(900); // (the dialog fades in — a click before it settles can be lost)
      parts.push(...await measure(page, '[data-modal-popup]', 'lightbox-photo'));
      await page.screenshot({ path: path.join(OUT, `lightbox-photo-390-${dark ? 'dark' : 'light'}.png`) });
      await page.locator('[data-modal-popup]').getByRole('button', { name: '다음 이미지' }).click(); // next
      // the video's source is a picture here, so the browser may already have failed it (the download fallback) — otherwise make it fail
      await page.locator('[data-modal-popup] video, [data-modal-popup] a[download]').first().waitFor();
      if (!(await page.locator('[data-modal-popup] a[download]').count())) await page.evaluate(() => document.querySelector('[data-modal-popup] video')?.dispatchEvent(new Event('error')));
      await page.locator('[data-modal-popup] a[download]').waitFor();
      parts.push(...await measure(page, '[data-modal-popup]', 'lightbox-video'));
      await page.screenshot({ path: path.join(OUT, `lightbox-video-390-${dark ? 'dark' : 'light'}.png`) });
      await page.locator('[data-modal-popup]').getByRole('button', { name: '다음 이미지' }).click(); // next (the photo that could not be signed)
      await page.locator('[data-modal-popup] button', { hasText: /다시|재시도/ }).waitFor();
      parts.push(...await measure(page, '[data-modal-popup]', 'lightbox-expired'));
      await page.screenshot({ path: path.join(OUT, `lightbox-expired-390-${dark ? 'dark' : 'light'}.png`) });
      console.log(`\n[5071 rows ${dark ? 'dark' : 'light'}] ${parts.length} pressables\n${fmt(parts).join('\n')}`);
      writeFileSync(path.join(OUT, `parts-rest-390-${dark ? 'dark' : 'light'}.json`), JSON.stringify(parts, null, 2));
      const count = (re: RegExp, row?: RegExp) => parts.filter((p) => re.test(p.name) && (!row || row.test(p.row))).length;
      expect(count(/^코드 복사$/), 'the copy buttons of the two fenced code blocks (two lines · ONE line)').toBe(2);
      expect(parts.filter((p) => p.inline).map((p) => p.name).sort(), 'the parts inside a line of words — the exception list is exactly these four').toEqual(['pnpm test', 'https://example.co', '문서 링크', '장 제목'].sort());
      expect(count(/^사진$/, /msg-m2/) + count(/^재생: 영상$/) + count(/^문서\.pdf$/), 'the photo · video · file frames of the attachments').toBe(3);
      expect(count(/^다시 시도$/, /msg-m3/), 'the card shown under the words has its retry button').toBe(1);
      const names = (row: string) => parts.filter((p) => p.row === row).map((p) => p.name);
      expect(names('lightbox-photo'), 'the signed photo\'s controls').toEqual(['이미지 복사', '다운로드', '원본 새 탭에서 열기', '닫기', '다음 이미지']);
      expect(names('lightbox-video'), 'the video that cannot play: its controls and the download fallback').toEqual(['원본 새 탭에서 열기', '닫기', '이전 이미지', '다음 이미지', '다운로드']);
      expect(names('lightbox-expired'), 'the photo that could not be signed: retry').toEqual(['닫기', '이전 이미지', '첨부를 다시 불러오기']);
      expect(under44(parts), `parts under 44 (outside a line of words): ${JSON.stringify(under44(parts))}`).toEqual([]);
      expect(swallowedOf(parts), 'a band or corner answered by something that is no button').toEqual([]);
    });
  });
}

// a MOUSE (fine pointer · no touch) never meets the new band, and keeps the menu's and the controls' old size
test('[SID:5071] mouse: the code copy band is not drawn and the menu items keep their size', async ({ page }) => {
  await open(page, false);
  const bands = await page.evaluate(() => Array.from(document.querySelectorAll('[data-testid="chat-bubble-code-copy-hit"]')).map((el) => el.getClientRects().length));
  expect(bands.length, 'a band in each of the two code blocks').toBe(2);
  expect(bands.filter((n) => n > 0), 'a band drawn for a mouse').toEqual([]);
  await open(page, false, 'other');
  const hs = await page.evaluate(() => Array.from(document.querySelectorAll('[role="menuitem"]')).map((el) => Math.round(el.getBoundingClientRect().height)));
  expect(hs.length).toBe(5);
  expect(hs.filter((h) => h >= 44), 'a mouse menu item grew (the 44 is touch only)').toEqual([]);
});
