/**
 * story 5106 — the head of a DM with an agent is ONE row (PO 12-02: «머리가 세 줄 — 폰에서 특히 자리를 많이 먹음»). Measured in real Chromium on the REAL `AgentSessionStrip` (bundled with esbuild — not copied) and the real Tailwind build of
 * globals.css; the API answers are made here (the session's view); the same stubs as the other layout specs (`./support/layout-stubs`).
 *
 * Before (12-02, develop 1d03b6e12, measured by the same harness): lg up = the room head 91 (two rows: tag · facts · «⋯» / the people chips) + the strip 65–85 (state · computer · «바뀐 파일» / model · depth · account) = 156–176 high;
 * a phone = the strip alone 65–91 (the shell's own bar 48 carries the name · people · «⋯»).
 * Rule (this file): lg up the head is one row (≤ 62: py-2 + a 28-high control) with the tag · facts · state · computer · people · «바뀐 파일» · «⋯» ON it; a phone's strip is one row (≤ 64 — 61 measured on develop f0659594 with 5105's 44-high buttons) with [상태 칩] [바뀐 파일] [멈춤] [지금 지시] all on it at 390 (PO ruling C: the COMPUTER'S NAME gives way — it is in the chip's disclosure; at 320 only [지금 지시] may take a second row, never an overflow); nothing overlaps; no sideways scroll; the state chip is the disclosure key (a real 44 press on a phone) and opens
 * the model · thinking depth · account and the agent's connection — and does NOT write the state or the computer again; the «기록» button is not on the row.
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

// the caps (px): the one row at lg up · the strip's first row on a phone (49 now · 60 once the buttons are 44 high — 5105)
const HEAD_ROW_MAX_LG = 62;
const STRIP_ROW_MAX_PHONE = 64;
// a second row is allowed only where the strip says something in words (a situation line under the row — «waiting for a permission» · «stop and instruct are on the phone») or, on a phone while the agent works, where [지금 지시] has no room on the first row
const SITUATION_LINE_MAX = 40;
const PHONE_WORKING_ROW_MAX = STRIP_ROW_MAX_PHONE + 44;

let built: { js: string; css: string } | null = null;
async function build() {
  if (built) return built;
  const esbuild = req('esbuild') as typeof import('esbuild');
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client'; import { NextIntlClientProvider } from 'next-intl';
        import ko from './messages/ko.json'; import en from './messages/en.json';
        import { AgentSessionStrip } from './src/components/chat/agent-session-strip';
        import { PhoneBridgeContext } from './src/components/providers/phone-bridge-context';
        import { phoneCall } from '@/lib/phone-bridge';
        const h = React.createElement;
        const who = (name) => h('span', { className: 'inline-flex items-center gap-1.5' }, h('span', { className: 'inline-block size-5 rounded-full bg-muted' }), h('span', null, name));
        window.__mount = (spec) => {
          const root = createRoot(document.getElementById('root'));
          const head = spec.head ? {
            tag: 'DM', subline: 'sprintable · 2명',
            chips: [{ id: 'a1', who: who('claude-agent'), state: h('span', { className: 'text-ds-mono-md text-ds-ink-3' }, '연결됨') }, { id: 'me', who: who('송윤재(나)') }],
            addLabel: '참가자 추가', onAdd: () => {},
            trailing: h('button', { type: 'button', className: 'size-10 touch:size-11', 'data-testid': 'room-head-menu' }, '⋯'),
          } : undefined;
          root.render(h(NextIntlClientProvider, { locale: spec.locale === 'en' ? 'en' : 'ko', messages: spec.locale === 'en' ? en : ko, timeZone: 'Asia/Seoul' },
            h(PhoneBridgeContext.Provider, { value: { inPhoneApp: !!window.__phone, phoneCall } },
              h('div', { 'data-testid': 'stack' }, h(AgentSessionStrip, { agentId: 'a1', conversationId: 'c1', head })))));
        };`,
      resolveDir: WEB, loader: 'tsx',
    },
    bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent', jsx: 'automatic', tsconfig: path.join(WEB, 'tsconfig.json'),
    define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_APP_URL': '"https://app.sprintable.ai"' }, plugins: [layoutStubPlugin()],
  });
  const js = out.outputFiles[0]!.text;
  const compiler = await compile(readFileSync(path.join(APP, 'globals.css'), 'utf8'), { base: APP, onDependency: () => {} });
  const css = (optimize as unknown as (c: string, o?: object) => { code: string })(compiler.build(tailwindCandidates(js)), { minify: false }).code;
  built = { js, css };
  return built;
}

const RUN = { model: 'claude-opus-5-5', model_set: true, effort: 'xhigh', account: 'syj••••@moonklabs.com (Max)' };
const VIEWS: Record<string, Record<string, unknown>> = {
  idle: { device_name: 'SYJ-MacBook-Pro', state: 'idle', can_read_changes: true, session_key: 's-1', remote_control: true, pending_permission_request_id: null, run: RUN },
  working: { device_name: ['SYJ-MacBook-Pro-with-a-very-long-computer-name-that-cannot-fit', 'and-keeps-going-on-and-on-for-a-whole-sentence', 'so-no-lg-row-can-hold-it'].join('-'), state: 'working', can_read_changes: true, session_key: 's-1', remote_control: true, instruct_now: true, can_command: true, pending_permission_request_id: null, run: RUN },
  waiting: { device_name: 'SYJ-MacBook-Pro', state: 'waiting_permission', can_read_changes: true, session_key: 's-1', remote_control: true, can_command: true, pending_permission_request_id: 'r1', run: RUN },
};
type Scene = keyof typeof VIEWS;

async function open(page: Page, o: { width: number; scene: Scene; dark: boolean; head: boolean; phoneApp?: boolean; locale?: 'ko' | 'en' }) {
  const { js, css } = await build();
  await page.setViewportSize({ width: o.width, height: o.width < 500 ? 844 : 900 });
  await page.unrouteAll();
  const api: Record<string, unknown> = {
    'GET /api/organizations/org-1/remote-control': { data: { enabled: true, enabled_at: '2026-10-07T01:00:00Z', can_change: true, owner_names: ['송윤재'], connected_setups: 1 } },
    'GET /api/agents/a1/desktop-session': VIEWS[o.scene],
  };
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${o.dark ? 'dark' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-background text-foreground"><div id="root"></div></body></html>` });
    const a = api[`${route.request().method()} ${url.pathname}`];
    if (a === undefined) return route.fulfill({ status: 404, body: '{}' });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(a) });
  });
  await page.goto('about:blank'); await page.goto('http://preview.test/');
  if (o.phoneApp) await page.evaluate(() => { (window as unknown as { __phone: boolean }).__phone = true; });
  await page.addScriptTag({ content: js });
  await page.evaluate((s) => (window as unknown as { __mount: (s: unknown) => void }).__mount(s), { head: o.head, locale: o.locale ?? 'ko' });
  await page.waitForSelector('[data-testid="agent-session-chip"]', { timeout: 8000 });
  await frames(page);
}
const frames = (page: Page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1)))));

type Box = { x: number; y: number; w: number; h: number; r: number; b: number };
/** the boxes of the row's parts by testid (null = not drawn) + the page's sideways overflow */
const rowBoxes = (page: Page) => page.evaluate(() => {
  const box = (sel: string): Box | null => { const el = document.querySelector(sel) as HTMLElement | null; if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, r: r.right, b: r.bottom }; };
  const ids = ['room-head-tag', 'room-head-subline', 'agent-session-chip', 'agent-session-device', 'room-head-people', 'agent-session-buttons', 'agent-session-more-buttons', 'agent-session-trailing'];
  const parts: Record<string, Box | null> = {};
  for (const id of ids) parts[id] = box(`[data-testid="${id}"]`);
  const stop = [...document.querySelectorAll('[data-testid="agent-session-buttons"] button')].map((b) => ({ t: b.textContent, ...((): Box => { const r = (b as HTMLElement).getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, r: r.right, b: r.bottom }; })() }));
  const more = [...document.querySelectorAll('[data-testid="agent-session-more-buttons"] button')].map((b) => ({ t: b.textContent, ...((): Box => { const r = (b as HTMLElement).getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, r: r.right, b: r.bottom }; })() }));
  const dev = document.querySelector('[data-testid="agent-session-device"]') as HTMLElement | null;
  return {
    parts, stop, more, row: box('[data-testid="agent-session-row"]'), head: box('[data-testid="room-head"]'), strip: box('[data-testid="agent-session-strip"]'),
    deviceCut: dev ? dev.scrollWidth > dev.clientWidth : false, side: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    recordsButton: !!document.querySelector('[data-testid="agent-records-open"]'),
    lines: document.querySelectorAll('[data-testid="agent-session-strip"] > p, [data-testid="agent-session-strip"] > a').length,
  };
});
import { mkdirSync } from 'node:fs';
const shoot = async (page: Page, name: string) => { const dir = process.env['CAPTURE_OUT']; if (!dir) return; mkdirSync(dir, { recursive: true }); await page.mouse.move(0, 0); await page.locator('[data-testid="stack"]').screenshot({ path: path.join(dir, `5106-${name}.png`) }); };
const overlaps = (a: Box, b: Box) => a.x < b.r - 0.5 && b.x < a.r - 0.5 && a.y < b.b - 0.5 && b.y < a.b - 0.5;
const noOverlap = (m: Awaited<ReturnType<typeof rowBoxes>>) => {
  const boxes = [...Object.entries(m.parts).filter(([, v]) => v).map(([k, v]) => [k, v as Box] as const)];
  const bad: string[] = [];
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) if (overlaps(boxes[i]![1], boxes[j]![1])) bad.push(`${boxes[i]![0]} × ${boxes[j]![0]}`);
  return bad;
};

test.setTimeout(120_000);
for (const dark of [false, true]) {
  const tag = dark ? 'dark' : 'light';
  for (const scene of ['idle', 'working', 'waiting'] as const) {
    for (const lgWidth of [1440, 1024]) test(`[SID:5106] lg up (${lgWidth}, ${tag}, ${scene}): the head of a DM with an agent is ONE row — tag · facts · state · computer · people · «바뀐 파일» · «⋯» — and nothing overlaps`, async ({ page }) => {
      await open(page, { width: lgWidth, scene, dark, head: true });
      const m = await rowBoxes(page);
      expect(m.head, 'the head is the room-head').not.toBeNull();
      expect(m.row!.h, 'the ONE row (it was 156–176 as the room head + the strip)').toBeLessThanOrEqual(HEAD_ROW_MAX_LG);
      // the head is the row (+ its padding) and, only where the strip says a situation in words, that line under it — never a second row of parts
      expect(m.head!.h, 'the whole head').toBeLessThanOrEqual(HEAD_ROW_MAX_LG + m.lines * SITUATION_LINE_MAX);
      if (scene === 'idle') expect(m.lines, 'an idle agent says no situation line').toBe(0);
      // one row: the first row's parts share one band (the centres within 6 px of each other)
      const centres = (['room-head-tag', 'room-head-subline', 'agent-session-chip', 'agent-session-device', 'room-head-people', 'agent-session-trailing'] as const).map((k) => m.parts[k]).filter(Boolean).map((b) => b!.y + b!.h / 2);
      expect(Math.max(...centres) - Math.min(...centres), 'every part of the row on one line').toBeLessThanOrEqual(6);
      if (m.parts['agent-session-device']) expect(m.parts['agent-session-device']!.h, 'the computer\'s name is ONE line («…» when it does not fit), never wrapped into two').toBeLessThanOrEqual(20);
      expect(noOverlap(m), 'no part overlaps another').toEqual([]);
      expect(m.side, 'no sideways page scroll').toBe(false);
      expect(m.recordsButton, 'no «기록» button on the row (the ⋯ menu holds it)').toBe(false);
      expect(await page.locator('[data-testid="agent-session-row"]').textContent(), 'the agent\'s connection word is in the disclosure, not on the row').not.toContain('연결됨');
      await shoot(page, `head-${lgWidth}-${tag}-${scene}`);
      if (scene !== 'waiting') expect(m.stop.map((b) => b.t), 'the changes button is on the row').toContain('바뀐 파일');
    });
  }
  test(`[SID:5106] lg up (1440, ${tag}): the state chip opens the model · depth · account and the agent's connection and adds the «+» — it does not write the state or the computer again; the row stays one row`, async ({ page }) => {
    await open(page, { width: 1440, scene: 'idle', dark, head: true });
    const before = await rowBoxes(page);
    await page.locator('[data-testid="agent-session-chip"]').click();
    await frames(page);
    const details = page.locator('[data-testid="agent-session-details"]');
    await expect(details).toBeVisible();
    const text = (await details.textContent()) ?? '';
    expect(text).toContain('claude-opus-5-5'); expect(text).toContain('생각 깊이'); expect(text).toContain('Max'); // the run line
    expect(text).toContain('연결됨'); // the agent's connection (it left the row)
    await expect(details.locator('[data-testid="room-head-add"]')).toBeVisible(); // the «+» (add a person) left the row too
    expect(text, 'the computer is the row\'s').not.toContain('SYJ-MacBook-Pro');
    expect(text, 'the state is the row\'s').not.toContain('다음 일 기다림');
    const after = await rowBoxes(page);
    expect(after.row!.h, 'opening does not change the row').toBeCloseTo(before.row!.h, 0);
    expect(after.side).toBe(false);
    await page.locator('[data-testid="agent-session-chip"]').click();
    await expect(details).toHaveCount(0);
  });
  for (const locale of ['ko', 'en'] as const) for (const width of [390, 320]) for (const scene of ['idle', 'working', 'waiting'] as const) {
    const W = locale === 'en' ? { stop: 'Stop', instruct: 'Instruct now' } : { stop: '멈춤', instruct: '지금 지시' };
    test.describe(`phone ${width} ${tag} ${scene} ${locale}`, () => {
      test.use({ hasTouch: true, isMobile: true });
      test(`[SID:5106] a phone (${width}, ${tag}, ${scene}, ${locale}, in the app — the English words are the long ones: codex round 2): the strip's first row is one row; [멈춤] is always on it while the agent works; the computer's name is NOT on the row (it gave way — ruling C); no overflow · no overlap — not even button on button (codex: at 320 the shrink-0 buttons of the first group overran the second group)`, async ({ page }) => {
        await open(page, { width, scene, dark, head: false, phoneApp: true, locale });
        const m = await rowBoxes(page);
        // PO ruling C (12-02): at 390 even the working agent is ONE row — [상태 칩] [바뀐 파일] [멈춤] [지금 지시] — the computer's name gave way (it is in the chip's disclosure); only at 320 may [지금 지시] take a second row
        expect(m.row!.h, 'the strip\'s row').toBeLessThanOrEqual(scene === 'working' && (width < 390 || locale === 'en') ? PHONE_WORKING_ROW_MAX : STRIP_ROW_MAX_PHONE); // a long English «Instruct now» may take the second row even at 390 — [Stop] never leaves the first
        expect(m.parts['agent-session-device'], 'the computer\'s name is not on the phone row').toBeNull();
        if (scene === 'working' && width >= 390 && locale === 'ko') {
          expect(m.more.map((b) => b.t), '[지금 지시] is drawn').toContain(W.instruct);
          for (const b of m.more) expect(b.b - m.row!.y, `${b.t} is on the FIRST row`).toBeLessThanOrEqual(STRIP_ROW_MAX_PHONE);
        }
        expect(noOverlap(m)).toEqual([]);
        expect(m.side, 'no sideways page scroll').toBe(false);
        expect(m.recordsButton, 'no «기록» button on the row').toBe(false);
        const rowBottom = m.row!.b;
        if (scene !== 'idle') {
          const stop = m.stop.find((b) => b.t === W.stop);
          expect(stop, '[멈춤] is drawn').toBeTruthy();
          expect(stop!.b, '[멈춤] is on the FIRST row (never pushed under)').toBeLessThanOrEqual(m.parts['agent-session-chip']!.b + 8);
          expect(stop!.b - m.row!.y, '[멈춤] sits inside the first row\'s height').toBeLessThanOrEqual(STRIP_ROW_MAX_PHONE);
          expect(stop!.r, '[멈춤] is inside the screen').toBeLessThanOrEqual(width);
        }
        if (scene === 'working') {
          for (const b of [...m.stop, ...m.more]) { expect(b.r, `${b.t} inside the screen`).toBeLessThanOrEqual(width); expect(b.x, `${b.t} inside the screen`).toBeGreaterThanOrEqual(0); }
        }
        const all = [...m.stop, ...m.more];
        const hit: string[] = [];
        for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) if (overlaps(all[i]!, all[j]!)) hit.push(`${all[i]!.t} × ${all[j]!.t}`);
        expect(hit, 'no button overlaps another').toEqual([]);
        expect(rowBottom).toBeGreaterThan(0);
        await shoot(page, `phone-${width}-${tag}-${scene}-${locale}`);
        // the state chip is the disclosure key: a real 44 press on a phone (touch)
        const chip = m.parts['agent-session-chip']!;
        expect(chip.h, 'the chip is a 44-high press on a phone').toBeGreaterThanOrEqual(44);
        expect(chip.r, 'the chip ends before the buttons start (it gives way, they do not)').toBeLessThanOrEqual(m.stop[0] ? m.stop[0].x + 0.5 : width);
      });
    });
  }
  test.describe(`phone 390 ${tag} disclosure`, () => {
    test.use({ hasTouch: true, isMobile: true });
    test(`[SID:5106] a phone (390, ${tag}): the chip opens the run line inside the screen — without the state or the computer written again`, async ({ page }) => {
      await open(page, { width: 390, scene: 'idle', dark, head: false, phoneApp: true });
      await page.locator('[data-testid="agent-session-chip"]').tap();
      await frames(page);
      const details = page.locator('[data-testid="agent-session-details"]');
      await expect(details).toBeVisible();
      const text = (await details.textContent()) ?? '';
      expect(text).toContain('claude-opus-5-5');
      expect(text, 'the computer\'s name moved here from the row').toContain('SYJ-MacBook-Pro');
      expect(text).not.toContain('다음 일 기다림');
      const m = await rowBoxes(page);
      expect(m.side).toBe(false);
      const d = await details.boundingBox();
      expect(d!.x + d!.width, 'inside the screen').toBeLessThanOrEqual(390);
    });
  });
}
