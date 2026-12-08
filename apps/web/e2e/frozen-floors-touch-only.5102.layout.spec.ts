/**
 * story 5102 — the 50 numeric 44-floor places the 5099 guard froze (13 files) are the PHONE's now: on a MOUSE (1440) a part keeps its own size — a Button its size (default 40 · sm 28), a text link its line (24), a control cell 40 —
 * and on a TOUCH screen (390) every press stays 44. Each place is measured as the class string READ FROM ITS SOURCE LINE (so reverting the source line turns this red) on an element of the same kind (the real ui Button for Button
 * places); an element that has no real mount here (a page link · a bar · a textarea) gets the same tag with the line's classes and stand-in children (their height is noted). Pictures go to ~/.sprintable-shared/nwachukwu/5102-shots/.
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
const OUT = path.join(os.homedir(), '.sprintable-shared', 'nwachukwu', '5102-shots');

type Place = { id: string; file: string; line: number; anchor: string; kind: 'ui' | 'a' | 'button' | 'div' | 'textarea'; kids?: string; size?: string; variant?: string; childH?: number; childClass?: string; mouse: number | 'hidden'; touchMinW?: boolean };
const P = (file: string, line: number, anchor: string, kind: Place['kind'], mouse: Place['mouse'], extra: Partial<Place> = {}): Place => ({ id: `${file.replace(/^src\/(app\/)?/, '').replace('(authenticated)/', '')}:${line}`, file: `src/${file}`, line, anchor, kind, mouse, ...extra });
const PLACES: Place[] = [
  // ① the Button's own default size is 40 / 44 — the repeated floor is gone
  ...[182, 296].map((n) => P('components/nav/context-switcher-chip.tsx', n, 'w-full justify-start gap-2.5', 'ui', 40, { variant: 'ghost', kids: 'row26' })),
  ...[199, 239, 251, 266, 321, 332, 343].map((n) => P('components/nav/context-switcher-chip.tsx', n, 'w-full justify-start', 'ui', 40, { variant: 'ghost', kids: 'rowicon' })),
  P('components/nav/context-switcher-chip.tsx', 119, 'min-w-[7.5rem]', 'ui', 'hidden', { kids: 'chip', touchMinW: true }),
  ...[103, 104].map((n) => P('components/desktop/agent-usage-sheet.tsx', n, 'variant="outline"', 'ui', 40, { variant: 'outline' })),
  ...[433, 505, 508, 608, 609, 627].map((n) => P('components/desktop/phone-session-management.tsx', n, '<Button', 'ui', 40, { variant: n === 505 || n === 608 || n === 627 ? undefined : 'outline' })),
  // ② sm keeps its own 28 on a mouse
  ...[92, 349, 388, 407, 414, 446, 455, 571].map((n) => P('components/desktop/phone-session-management.tsx', n, 'touch:min-h-ds-touch', 'ui', 28, { size: 'sm', variant: n === 446 || n === 455 ? 'ghost' : 'outline' })),
  // ③ text links: the line on a mouse, a 44 press on a phone
  ...[278, 280].map((n) => P('app/login/page.tsx', n, 'target="_blank"', 'a', 24, { touchMinW: true })),
  ...[287, 298].map((n) => P('app/login/page.tsx', n, 'items-center font-medium', 'a', 24)),
  ...[178, 182, 308].map((n) => P('app/register/page.tsx', n, 'items-center justify-center', 'a', 24, { touchMinW: true })),
  ...[39, 43].map((n) => P('app/login/mac-app-offer.tsx', n, 'items-center', 'a', 24)),
  P('components/settings/set-password-section.tsx', 156, 'lg:min-h-0', 'a', 20),
  // ④ one-offs
  P('app/(authenticated)/[ws]/[proj]/goals/goals-head.tsx', 49, 'lg:min-h-0', 'div', 40, { childH: 40 }),
  P('components/kanban/kanban-board.tsx', 90, 'BOARD_HEAD_CLASS', 'div', 53, { childH: 40 }),
  ...[116, 123].map((n) => P('components/canvas/comment-compose-popover.tsx', n, 'sm:min-h-8', 'button', 32)),
  P('ee/components/billing/pricing-plan-card.tsx', 93, 'items-baseline', 'div', 36, { childClass: 'text-3xl font-bold' }),
  P('app/(authenticated)/channel/page.tsx', 306, 'resize-none', 'textarea', 40),
  // ⑤
  P('components/desktop/phone-first-screen.tsx', 336, 'onboarding-phone-agent-fixed', 'div', 24),
  P('components/desktop/phone-first-screen.tsx', 387, 'justify-between gap-2', 'ui', 54, { variant: 'outline', kids: 'two' }),
  P('components/desktop/phone-first-screen.tsx', 410, 'justify-between px-3', 'ui', 40, { variant: 'ghost', kids: 'one' }),
];
/**
 * WHERE each place stands in its file is found by an ANCHOR (a piece of the line that is unique in the file, or a shared piece + its ordinal and how many lines carry it), never by a line number — a line number made
 * every other PR that touched one of these 13 files turn this spec red (5103 moved login/page.tsx's lines). `of` = how many lines of the file carry the anchor: if it is missing (0) or the count changed, the spec is red
 * and says so (a new line carrying the same anchor means a new place to look at) — a stale anchor can never pass silently on another line. The `:<line>` in a place's id is only its name (its line when it was written).
 */
const ANCHORS: Record<string, { anchor: string; nth: number; of: number }> = {
  "components/nav/context-switcher-chip.tsx:182": { anchor: "w-full justify-start gap-2.5", nth: 0, of: 4 },
  "components/nav/context-switcher-chip.tsx:296": { anchor: "${isActive", nth: 0, of: 1 },
  "components/nav/context-switcher-chip.tsx:199": { anchor: "hover:text-brand-text\"", nth: 0, of: 1 },
  "components/nav/context-switcher-chip.tsx:239": { anchor: "w-full justify-start", nth: 2, of: 9 },
  "components/nav/context-switcher-chip.tsx:251": { anchor: "hover:text-muted-foreground", nth: 0, of: 1 },
  "components/nav/context-switcher-chip.tsx:266": { anchor: "font-normal hover:bg-muted\"", nth: 0, of: 1 },
  "components/nav/context-switcher-chip.tsx:321": { anchor: "w-full justify-start", nth: 6, of: 9 },
  "components/nav/context-switcher-chip.tsx:332": { anchor: "w-full justify-start", nth: 7, of: 9 },
  "components/nav/context-switcher-chip.tsx:343": { anchor: "w-full justify-start", nth: 8, of: 9 },
  "components/nav/context-switcher-chip.tsx:119": { anchor: "touch:@[40rem]:min-w-[7.5rem]", nth: 0, of: 1 },
  "components/desktop/agent-usage-sheet.tsx:103": { anchor: "data-testid=\"agent-usage-reload\">{t('retry')}</Button", nth: 0, of: 1 },
  "components/desktop/agent-usage-sheet.tsx:104": { anchor: "data-testid=\"agent-usage-close\">{t('close')}</Button", nth: 0, of: 1 },
  "components/desktop/phone-session-management.tsx:433": { anchor: "data-testid=\"phone-sessions-end-all\">{t('endAll')}</Button", nth: 0, of: 1 },
  "components/desktop/phone-session-management.tsx:505": { anchor: "data-testid=\"phone-sessions-submit\"", nth: 0, of: 1 },
  "components/desktop/phone-session-management.tsx:508": { anchor: "data-testid=\"phone-sessions-cancel\">{t('panel.cancel')}</Button", nth: 0, of: 1 },
  "components/desktop/phone-session-management.tsx:608": { anchor: "data-testid=\"phone-sessions-edit-save\">{busy", nth: 0, of: 1 },
  "components/desktop/phone-session-management.tsx:609": { anchor: "data-testid=\"phone-sessions-edit-close\">{t('edit.close')}</Button", nth: 0, of: 1 },
  "components/desktop/phone-session-management.tsx:627": { anchor: "data-testid=\"phone-sessions-start-all\">{t('startAll')}</Button", nth: 0, of: 1 },
  "components/desktop/phone-session-management.tsx:92": { anchor: "onClick={readList}>{t('retry')}</Button", nth: 0, of: 1 },
  "components/desktop/phone-session-management.tsx:349": { anchor: "touch:min-h-ds-touch", nth: 1, of: 8 },
  "components/desktop/phone-session-management.tsx:388": { anchor: "data-testid=\"phone-sessions-usage\">{t('usage.button')}</Button", nth: 0, of: 1 },
  "components/desktop/phone-session-management.tsx:407": { anchor: "touch:min-h-ds-touch", nth: 3, of: 8 },
  "components/desktop/phone-session-management.tsx:414": { anchor: "data-testid=\"phone-sessions-check\">{t('result.checkResult')}</Button", nth: 0, of: 1 },
  "components/desktop/phone-session-management.tsx:446": { anchor: "onEndOne(a.agent_member_id)}>{t('endOne')}</Button", nth: 0, of: 1 },
  "components/desktop/phone-session-management.tsx:455": { anchor: "onStartOne(a.agent_member_id)}>{t('startOne')}</Button", nth: 0, of: 1 },
  "components/desktop/phone-session-management.tsx:571": { anchor: "aria-label={t(fill", nth: 0, of: 1 },
  "app/login/page.tsx:278": { anchor: "hover:text-ds-ink\">{t('termsOfService')}</a", nth: 0, of: 1 },
  "app/login/page.tsx:280": { anchor: "hover:text-ds-ink\">{t('privacyPolicy')}</a", nth: 0, of: 1 },
  "app/login/page.tsx:287": { anchor: "href=\"/forgot-password\"", nth: 0, of: 1 },
  "app/login/page.tsx:298": { anchor: "items-center font-medium", nth: 1, of: 2 },
  "app/register/page.tsx:178": { anchor: "id={consentIds.terms", nth: 0, of: 1 },
  "app/register/page.tsx:182": { anchor: "id={consentIds.privacy", nth: 0, of: 1 },
  "app/register/page.tsx:308": { anchor: "href=\"/login\"", nth: 0, of: 1 },
  "app/login/mac-app-offer.tsx:39": { anchor: "href=\"/desktop/get/macos\"", nth: 0, of: 1 },
  "app/login/mac-app-offer.tsx:43": { anchor: "underline-offset-2\"", nth: 0, of: 1 },
  "components/settings/set-password-section.tsx:156": { anchor: "className=\"inline-flex", nth: 0, of: 1 },
  "app/(authenticated)/[ws]/[proj]/goals/goals-head.tsx:49": { anchor: "className=\"focus-inset", nth: 0, of: 1 },
  "components/kanban/kanban-board.tsx:90": { anchor: "lg:[@media(max-height:600px)]:min-h-9", nth: 0, of: 1 },
  "components/canvas/comment-compose-popover.tsx:116": { anchor: "text-muted-foreground", nth: 0, of: 1 },
  "components/canvas/comment-compose-popover.tsx:123": { anchor: "text-primary-foreground", nth: 0, of: 1 },
  "ee/components/billing/pricing-plan-card.tsx:93": { anchor: "touch:min-h-ds-touch", nth: 0, of: 1 },
  "app/(authenticated)/channel/page.tsx:306": { anchor: "className=\"min-h-ds-control", nth: 0, of: 1 },
  "components/desktop/phone-first-screen.tsx:336": { anchor: "data-testid=\"onboarding-phone-agent-fixed\"", nth: 0, of: 1 },
  "components/desktop/phone-first-screen.tsx:387": { anchor: "font-normal\"", nth: 0, of: 1 },
  "components/desktop/phone-first-screen.tsx:410": { anchor: "className={`h-auto", nth: 0, of: 1 }
};
function lineOf(pl: Place): number {
  const a = ANCHORS[`${pl.file.replace(/^src\//, '')}:${pl.line}`];
  if (!a) throw new Error(`${pl.id}: no anchor row — add one to ANCHORS`);
  const lines = readFileSync(path.join(WEB, pl.file), 'utf8').split('\n');
  const hits: number[] = []; lines.forEach((l, k) => { if (l.includes(a.anchor)) hits.push(k + 1); });
  if (hits.length !== a.of) throw new Error(`${pl.id}: the anchor «${a.anchor}» is on ${hits.length} line(s) of ${pl.file}, expected ${a.of} — the file changed under this place (look at it and update ANCHORS)`);
  return hits[a.nth]!;
}
const BARE_FLOOR = /(?<![:\w-])min-[hw]-(?:11|\[44px\])(?![\w./-])/;
/** the class string of the source line (the quoted segment that holds the part's classes), `${…}` parts dropped */
function classOf(pl: Place): string {
  const lines = readFileSync(path.join(WEB, pl.file), 'utf8').split('\n');
  // BOARD_HEAD_CLASS is a constant: its own line holds the string; other places: the className on the line
  const l = lines[lineOf(pl) - 1]!;
  const seg = /className=(?:"([^"]*)"|\{`([^`]*)`\}|\{'([^']*)'\})/.exec(l);
  if (pl.file.endsWith('kanban-board.tsx')) return /'([^']*)'/.exec(l)![1]!;
  const cls = seg?.[1] ?? seg?.[2] ?? seg?.[3];
  if (cls === undefined) throw new Error(`${pl.id}: no class string on the line`);
  return cls.replace(/\$\{[^}]*\}/g, '');
}
// a place without its own className (a Button whose repeated floor is gone) takes the Button's own classes
const CLS = PLACES.map((pl) => { lineOf(pl); let c = ''; try { c = classOf(pl); } catch { c = ''; } return c; });

let built: { js: string; css: string } | null = null;
async function build() {
  if (built) return built;
  const esbuild = req('esbuild') as typeof import('esbuild');
  const items = PLACES.map((pl, i) => ({ ...pl, cls: CLS[i]! }));
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client';
        import { Button as UiButton } from './src/components/ui/button';
        const h = React.createElement;
        const ITEMS = ${JSON.stringify(items)};
        window.__mount = () => {
          createRoot(document.getElementById('root')).render(h('div', { id: 'list', style: { padding: '8px 16px', width: '100%' }, className: 'bg-ds-background text-ds-ink' },
            ...ITEMS.map((s) => {
              const child = s.childClass ? h('span', { className: s.childClass }, '₩9,900') : s.childH ? h('span', { style: { display: 'inline-block', height: s.childH + 'px', width: '60px' }, className: 'bg-muted' }) : null;
              const kids = s.kids === 'row26' ? [h('span', { key: 1, className: 'flex size-[26px] shrink-0 items-center justify-center rounded-xl bg-muted' }, 'A'), h('span', { key: 2, className: 'min-w-0 flex-1 truncate text-editorial-ui' }, '프로젝트 이름'), h('span', { key: 3, className: 'size-4 shrink-0 bg-brand' })]
                : s.kids === 'rowicon' ? [h('span', { key: 1, className: 'size-5 shrink-0 bg-muted' }), h('span', { key: 2, className: 'text-sm' }, '새 프로젝트')]
                : s.kids === 'two' ? [h('span', { key: 1, className: 'flex min-w-0 flex-col items-start' }, h('span', { className: 'text-xs text-muted-foreground' }, '에이전트'), h('span', { className: 'max-w-full truncate text-sm font-medium text-foreground' }, '디캄포')), h('span', { key: 2, 'aria-hidden': true }, '›')]
                : s.kids === 'one' ? [h('span', { key: 1, className: 'truncate' }, '에이전트 이름')]
                : s.kids === 'chip' ? [h('span', { key: 1, className: 'flex size-7 shrink-0 items-center justify-center rounded-xl bg-brand text-xs' }, 'M'), h('span', { key: 2, className: 'flex min-w-0 flex-1 flex-col items-start justify-center gap-0.5' }, h('span', { className: 'w-full truncate text-ds-small font-semibold leading-tight' }, '조직'), h('span', { className: 'w-full truncate text-ds-small leading-tight' }, '프로젝트'))] : null;
              const key = s.id;
              let el;
              if (s.kind === 'ui') el = h(UiButton, { 'data-key': key, size: s.size, variant: s.variant, className: s.cls || undefined }, ...(kids || ['저장']));
              else if (s.kind === 'a') el = h('a', { 'data-key': key, href: '#', className: s.cls }, s.touchMinW ? '약' : '이용약관');  // (a one-character word: only a real width floor makes it 44 wide)
              else if (s.kind === 'button') el = h('button', { 'data-key': key, className: s.cls }, '취소');
              else if (s.kind === 'textarea') el = h('textarea', { 'data-key': key, rows: 1, className: s.cls, placeholder: '메시지' });
              else el = h('div', { 'data-key': key, className: s.cls }, child || '한 줄 글');
              return h('div', { key, className: s.id.includes('context-switcher-chip.tsx:119') ? '@container' : undefined, style: { margin: '6px 0', width: s.wrapW || '100%' } }, el);
            })));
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
async function open(page: Page, width: number, dark: boolean) {
  const { js, css } = await build();
  await page.setViewportSize({ width, height: 2600 });
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${dark ? 'dark' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-ds-background text-ds-ink"><div id="root"></div></body></html>` });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: [] }) });
  });
  page.on('pageerror', (e) => console.log('PAGEERROR', String(e).slice(0, 300)));
  await page.goto('about:blank'); await page.goto('http://preview.test/');
  await page.addScriptTag({ content: js });
  await page.evaluate(() => (window as unknown as { __mount: () => void }).__mount());
  await page.locator('#list').waitFor({ timeout: 8000 });
}
type M = { h: number; w: number; minH: number; minW: number; hidden: boolean };
const measure = (page: Page) => page.evaluate(() => Object.fromEntries(Array.from(document.querySelectorAll('[data-key]')).map((e) => { const el = e as HTMLElement; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return [el.getAttribute('data-key')!, { h: Math.round(r.height * 10) / 10, w: Math.round(r.width), minH: parseFloat(cs.minHeight) || 0, minW: parseFloat(cs.minWidth) || 0, hidden: cs.display === 'none' }]; }))) as Promise<Record<string, M>>;

test.setTimeout(120_000);
test('[SID:5102] the source lines of the 50 places carry no bare numeric floor (the classes read are the ones the test measures)', () => {
  const bad = PLACES.map((pl, i) => ({ pl, c: CLS[i]! })).filter((x) => BARE_FLOOR.test(x.c)).map((x) => x.pl.id);
  expect(bad, 'a bare min-h-11 / min-w-11 is back on these lines').toEqual([]);
  expect(PLACES.length, 'the 45 source lines (50 floor words) of the story').toBe(45);
});
for (const dark of [false, true]) {
  const tag = dark ? 'dark' : 'light';
  test.describe(`mouse 1440 ${tag}`, () => {
    test(`[SID:5102] 1440 mouse: every place keeps its own size — no computed min-height / min-width of 44 · the ruled heights (${tag})`, async ({ page }) => {
      mkdirSync(OUT, { recursive: true });
      await open(page, 1440, dark);
      const m = await measure(page);
      await page.locator('#list').screenshot({ path: path.join(OUT, `places-1440-${tag}.png`) });
      const wrong: string[] = [];
      for (const pl of PLACES) {
        const r = m[pl.id]!;
        if (pl.mouse === 'hidden') { if (!r.hidden) wrong.push(`${pl.id}: shown at 1440 (lg:hidden)`); continue; }
        if (Math.round(r.minH) === 44 || Math.round(r.minW) === 44) wrong.push(`${pl.id}: computed min ${r.minH}×${r.minW} (a 44 floor on a mouse)`);
        if (Math.abs(r.h - pl.mouse) > 1) wrong.push(`${pl.id}: ${r.h} high, expected ${pl.mouse}`);
      }
      expect(wrong, wrong.join('\n')).toEqual([]);
    });
  });
  test.describe(`touch 390 ${tag}`, () => {
    test.use({ hasTouch: true, isMobile: true });
    test(`[SID:5102] 390 touch: every press stays ≥ 44 high (the ones with a width floor ≥ 44 wide) (${tag})`, async ({ page }) => {
      mkdirSync(OUT, { recursive: true });
      await open(page, 390, dark);
      const m = await measure(page);
      await page.locator('#list').screenshot({ path: path.join(OUT, `places-390-${tag}.png`) });
      const wrong: string[] = [];
      for (const pl of PLACES) {
        const r = m[pl.id]!;
        if (r.h < 43.5) wrong.push(`${pl.id}: ${r.h} high on touch`);
        if (pl.touchMinW && r.w < 43.5) wrong.push(`${pl.id}: ${r.w} wide on touch`);
      }
      expect(wrong, wrong.join('\n')).toEqual([]);
    });
  });
}

for (const width of [768, 1280]) {
  test.describe(`touch ${width} (a tablet)`, () => {
    test.use({ hasTouch: true, isMobile: true });
    test(`[SID:5102] touch ${width}: every press is ≥ 44 high even where an lg: / sm: class sits beside the touch: floor; the chip trigger keeps its 120 px floor on a wide container (the tablet rule of story 3202 · 유나 ②)`, async ({ page }) => {
      await open(page, width, false);
      const m = await measure(page);
      const wrong: string[] = [];
      for (const pl of PLACES) { const r = m[pl.id]!; if (r.hidden) continue; if (r.h < 43.5) wrong.push(`${pl.id}: ${r.h} high on a touch tablet`); }
      const chip = m['components/nav/context-switcher-chip.tsx:119']!;
      if (width === 768) { if (Math.round(chip.minW) !== 120) wrong.push(`chip trigger min-width ${chip.minW}, expected 120 on a wide container`); }
      else if (!chip.hidden) wrong.push('the chip trigger is drawn at 1280 (lg:hidden)');
      expect(wrong, wrong.join('\n')).toEqual([]);
    });
  });
}
