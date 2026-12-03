/**
 * [SID:5114] The raw checkbox / radio inputs (12 places in 8 files) are pressed THROUGH their wrapping <label>: on a phone (touch:) the label row is ≥ 44 high (the drawn box stays 13–16) and a tap in the middle of the label toggles its input;
 * a mouse keeps the 16–20 rows. TWO kinds of proof in real Chromium with the real globals.css build:
 *  · ALL 12 places — the wrapping <label> and <input> class strings are READ FROM THE SOURCE FILES (so removing a floor word from any file turns this red) and drawn under the real build (390 · 360 · 320 touch, 1440 mouse × light / dark);
 *  · the REAL components for the small ones — EventDefinerForm (cycle · signal · measure: its four checkboxes), FacebookPageSelectCard (the radio cards), LoopQueueClient (the «unclaimed only» toggle in the header: label ≥ 44, header does not scroll sideways, and the header's wrap state is logged for the PR).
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
        import { useTranslations } from 'next-intl';
        import { EventDefinerForm } from './src/components/organization/event-definer-form';
        import { emptyFormState } from './src/components/organization/event-definer-logic';
        import { FacebookPageSelectCard } from './src/components/channel-connect/facebook-page-select-card';
        import { LoopQueueClient } from './src/components/loop-queue/loop-queue-client';
        import { PhoneBridgeContext } from './src/components/providers/phone-bridge-context';
        import { phoneCall } from '@/lib/phone-bridge';
        const h = React.createElement;
        const Def = ({ format }) => { const [s, setS] = React.useState(emptyFormState(format)); return h('div', { style: { padding: 16 } }, h(EventDefinerForm, { state: s, onChange: setS, orgSlug: 'acme', eventName: '테스트', testPublish() {}, testPublishing: false, testPublishResult: null })); };
        const Fb = () => { const t = useTranslations('channelConnect'); return h('div', { style: { padding: 16 } }, h(FacebookPageSelectCard, { channel: 'facebook', orgId: 'o1', pendingId: 'p1', candidates: [{ page_id: '111', name: '첫 번째 페이지' }, { page_id: '222', name: '두 번째 페이지' }], isOwner: true, onConnected() {}, t })); };
        const pick = (k) => k === 'facebook' ? h(Fb) : k === 'loop' ? h('div', { style: { padding: 16 } }, h(LoopQueueClient)) : h(Def, { format: k.replace('definer-', '') });
        window.__mount = (kind, locale) => {
          const root = createRoot(document.getElementById('root'));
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
    plugins: [{ name: 'nav', setup(b) { b.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'next-navigation-stub', namespace: 'navstub' })); b.onLoad({ filter: /.*/, namespace: 'navstub' }, () => ({ contents: "export const useSearchParams = () => new URLSearchParams(window.location.search); export const useRouter = () => ({ push() {}, replace() {}, back() {}, refresh() {}, prefetch() {} }); export const usePathname = () => '/storage'; export const useParams = () => ({}); export const notFound = () => null; export const redirect = () => null;", loader: 'js' })); } }, layoutStubPlugin()],
  });
  const js = out.outputFiles[0]!.text;
  // every class the bundle can render — no length cap (PR 4972: a cut Button base string drew the wrong border and ring)
  const candidates = tailwindCandidates(js);
  const compiler = await compile(readFileSync(path.join(APP, 'globals.css'), 'utf8'), { base: APP, onDependency: () => {} });
  const css = (optimize as unknown as (c: string, o?: object) => { code: string })(compiler.build(candidates), { minify: false }).code;
  built = { js, css };
  return built;
}

const frames = (page: Page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1)))));
const OUT = path.join(os.homedir(), '.sprintable-shared', 'nwachukwu', '5114-shots');

// ── the 12 places, read from the source files ─────────────────────────────────────────────────────────────────────────────
const PLACES: Array<[string, number, string, 'card' | 'row']> = [
  ['src/app/(authenticated)/[ws]/[proj]/standup/standup-client.tsx', 833, 'standup story picker', 'card'],
  ['src/app/(authenticated)/content/[draftId]/page.tsx', 1368, 'content retry checklist', 'row'],
  ['src/app/(authenticated)/content/channel-posts/[draftId]/page.tsx', 2558, 'channel-post retry checklist', 'row'],
  ['src/app/(authenticated)/organization/content-rules/page.tsx', 551, 'content-rules require-utm', 'row'],
  ['src/app/(authenticated)/organization/content-rules/page.tsx', 838, 'content-rules utm-rules enabled', 'row'],
  ['src/components/channel-connect/facebook-page-select-card.tsx', 210, 'facebook page radio card', 'card'],
  ['src/components/loop-queue/loop-queue-client.tsx', 157, 'loop-queue unclaimed-only', 'row'],
  ['src/components/organization/event-definer-form.tsx', 145, 'definer human-only', 'row'],
  ['src/components/organization/event-definer-form.tsx', 299, 'definer include-summary', 'row'],
  ['src/components/organization/event-definer-form.tsx', 315, 'definer include-unit', 'row'],
  ['src/components/organization/event-definer-form.tsx', 319, 'definer include-source', 'row'],
  ['src/components/organization/event-definition-dialogs.tsx', 385, 'definition-dialog human-only', 'row'],
];
// the className string of the JSX tag that starts at or above `line` (the nearest `<tag`), read up to the tag's end
function tagClass(lines: string[], from: number, tag: string): string | null {
  let i = from; while (i >= 0 && !new RegExp(`<${tag}(\\s|$)`).test(lines[i]!)) i--; if (i < 0) return null;
  let j = i; let text = ''; while (j < lines.length) { text += lines[j] + '\n'; if (/(?<!=)>\s*$/.test(lines[j]!) && !/=>\s*$/.test(lines[j]!)) break; if (j - i > 12) break; j++; }
  const m = text.match(/className="([^"]*)"/); return m ? m[1]! : null;
}
const SRC = PLACES.map(([f, l, name, kind]) => {
  const lines = readFileSync(path.join(WEB, f), 'utf8').split('\n');
  const inputText = lines.slice(l - 1, l + 6).join('\n'); const im = inputText.match(/<input[\s\S]*?\/>/);
  return { name, kind, label: tagClass(lines, l - 1, 'label'), input: im ? (im[0].match(/className="([^"]*)"/)?.[1] ?? '') : '', type: /type="radio"/.test(inputText) ? 'radio' : 'checkbox' };
});
const MOUSE_ROW_HEIGHT: Record<string, number> = { 'loop-queue unclaimed-only': 16 }; // every other row place is 20 on a mouse

async function openStatic(page: Page, width: number, dark: boolean) {
  const body = SRC.map((s, k) => `<div data-k="${k}" class="mb-3 ${width >= 1000 ? 'w-[600px]' : 'w-[342px]'}"><label class="${s.label ?? ''}"><input type="${s.type}" ${s.type === 'radio' ? `name="g${k}"` : ''} class="${s.input}"/><span>라벨 글자 한 줄 — ${k + 1}</span></label></div>`).join('');
  const compiler = await compile(readFileSync(path.join(APP, 'globals.css'), 'utf8'), { base: APP, onDependency: () => {} });
  const css = (optimize as unknown as (c: string, o?: object) => { code: string })(compiler.build(tailwindCandidates(body)), { minify: false }).code;
  await page.setViewportSize({ width, height: 900 });
  await page.setContent(`<!doctype html><html lang="ko" class="${dark ? 'dark' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-background text-foreground" style="margin:0;padding:16px">${body}</body></html>`);
}
const labelBoxes = (page: Page) => page.evaluate(() => Array.from(document.querySelectorAll('div[data-k]')).map((d) => { const l = d.querySelector('label')!.getBoundingClientRect(); const i = d.querySelector('input')!.getBoundingClientRect(); return { l: l.left, t: l.top, r: l.right, b: l.bottom, w: Math.round(l.width), h: Math.round(l.height * 10) / 10, boxW: Math.round(i.width * 10) / 10, boxH: Math.round(i.height * 10) / 10 }; }));

test.setTimeout(120_000);
for (const dark of [false, true]) {
  const tag = dark ? 'dark' : 'light';
  for (const width of [390, 360, 320]) {
    test.describe(`raw checkbox labels phone ${width} ${tag}`, () => {
      test.use({ hasTouch: true, isMobile: true });
      test(`[SID:5114] ${width} touch: the 12 source labels are ≥ 44 high · a tap in the middle toggles the input · the drawn box stays (${tag})`, async ({ page }) => {
        mkdirSync(OUT, { recursive: true });
        await openStatic(page, width, dark);
        const boxes = await labelBoxes(page);
        await page.screenshot({ path: path.join(OUT, `labels-${width}-${tag}.png`), fullPage: true });
        expect(boxes.length, 'the 12 places').toBe(12);
        expect(boxes.map((b, k) => ({ name: SRC[k]!.name, h: b.h })).filter((b) => b.h < 43.5), 'labels under 44 on a phone').toEqual([]);
        for (let k = 0; k < boxes.length; k++) {
          const b = boxes[k]!; const inp = page.locator(`div[data-k="${k}"] input`);
          const before = await inp.isChecked();
          await page.touchscreen.tap((b.l + b.r) / 2, (b.t + b.b) / 2); // (the middle of the label row — NOT on the little box)
          expect(await inp.isChecked(), `${SRC[k]!.name}: a tap in the middle of the label row toggles its input`).toBe(SRC[k]!.type === 'radio' ? true : !before);
        }
        // the drawn boxes did not grow (13 · 14 · 16 as before)
        expect(boxes.map((b) => b.boxH), 'the drawn input boxes stay small').toEqual(boxes.map((b) => b.boxH).map((h) => (h <= 16 ? h : -1)));
      });
    });
  }
  test.describe(`raw checkbox labels mouse 1440 ${tag}`, () => {
    test(`[SID:5114] 1440 mouse: the 12 source labels keep their 20 / 16 row (the cards their own height) (${tag})`, async ({ page }) => {
      await openStatic(page, 1440, dark);
      const boxes = await labelBoxes(page);
      for (let k = 0; k < boxes.length; k++) {
        if (SRC[k]!.kind === 'card') { expect(boxes[k]!.h, `${SRC[k]!.name}: a card keeps its own height`).toBeLessThan(60); continue; }
        expect(boxes[k]!.h, `${SRC[k]!.name}: a mouse row keeps its height`).toBe(MOUSE_ROW_HEIGHT[SRC[k]!.name] ?? 20);
      }
    });
  });
}

// ── the real components ─────────────────────────────────────────────────────────────────────────────────────────────────
async function openReal(page: Page, kind: string, width: number, dark: boolean) {
  const { js, css } = await build();
  await page.setViewportSize({ width, height: 900 });
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${dark ? 'dark' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-background text-foreground" style="margin:0"><div id="root"></div></body></html>` });
    return route.fulfill({ contentType: 'application/json', body: '{}' });
  });
  const thrown: string[] = []; page.on('pageerror', (e) => thrown.push(e.message));
  await page.goto('about:blank'); await page.goto('http://preview.test/');
  await page.evaluate(() => { (window as unknown as { __phone: boolean; __dashboardCtx: unknown }).__phone = true; (window as unknown as { __dashboardCtx: unknown }).__dashboardCtx = { orgId: 'org-1', projectId: 'p1', currentTeamMemberId: 'm1', projectName: '프로젝트', orgMemberships: [{ orgId: 'org-1', orgSlug: 'acme', role: 'owner' }], currentMemberType: 'human' }; });
  await page.addScriptTag({ content: js });
  await page.evaluate((k) => (window as unknown as { __mount: (k: string, l: string) => void }).__mount(k, 'ko'), kind);
  await page.locator('input[type="checkbox"], input[type="radio"]').first().waitFor({ state: 'attached' });
  await frames(page);
  expect(thrown, 'page errors').toEqual([]);
}
const labelsOf = (page: Page) => page.evaluate(() => Array.from(document.querySelectorAll('input[type="checkbox"], input[type="radio"]')).filter((i) => i.getClientRects().length > 0).map((i, k) => { const l = i.closest('label')!; const r = l.getBoundingClientRect(); const ir = i.getBoundingClientRect(); i.setAttribute('data-real', String(k)); return { k, inLabel: !!l, l: r.left, t: r.top, r: r.right, b: r.bottom, h: Math.round(r.height * 10) / 10, boxH: Math.round(ir.height * 10) / 10 }; }));
for (const dark of [false, true]) {
  const tag = dark ? 'dark' : 'light';
  for (const width of [390, 360, 320]) {
    test.describe(`raw checkbox real components phone ${width} ${tag}`, () => {
      test.use({ hasTouch: true, isMobile: true });
      for (const [kind, want] of [['definer-cycle', 1], ['definer-signal', 2], ['definer-measure', 3], ['facebook', 2]] as const) {
        test(`[SID:5114] ${width} touch: REAL ${kind}: its ${want} checkbox/radio label row(s) ≥ 44 · a middle tap toggles (${tag})`, async ({ page }) => {
          mkdirSync(OUT, { recursive: true });
          await openReal(page, kind, width, dark);
          const ls = await labelsOf(page);
          await page.screenshot({ path: path.join(OUT, `real-${kind}-${width}-${tag}.png`), fullPage: true });
          expect(ls.length, `${kind}: the checkbox/radio places drawn`).toBeGreaterThanOrEqual(want);
          expect(ls.every((x) => x.inLabel), 'each is inside a <label>').toBe(true);
          expect(ls.filter((x) => x.h < 43.5).map((x) => `${x.k}: ${x.h}`), `${kind}: label rows under 44`).toEqual([]);
          for (const x of ls) {
            const inp = page.locator(`input[data-real="${x.k}"]`); const before = await inp.isChecked();
            // (the form is taller than the screen: bring the label row into view, then read its box again — a tap outside the screen would miss)
            const r = await inp.evaluate((i) => { const l = i.closest('label')!; l.scrollIntoView({ block: 'center' }); const b = l.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom }; });
            await page.touchscreen.tap((r.l + r.r) / 2, (r.t + r.b) / 2);
            expect(await inp.isChecked(), `${kind} #${x.k}: a tap in the middle of the label row toggles it`).toBe(kind === 'facebook' ? true : !before);
          }
          for (let a = 0; a < ls.length; a++) for (let b = a + 1; b < ls.length; b++) expect(ls[a]!.b <= ls[b]!.t + 0.5 || ls[b]!.b <= ls[a]!.t + 0.5 || ls[a]!.r <= ls[b]!.l + 0.5 || ls[b]!.r <= ls[a]!.l + 0.5, `${kind}: label rows ${a} and ${b} do not overlap`).toBe(true);
        });
      }
      test(`[SID:5114] ${width} touch: REAL loop-queue header: the «unclaimed only» label ≥ 44 · no sideways scroll · the wrap state is logged (${tag})`, async ({ page }) => {
        mkdirSync(OUT, { recursive: true });
        await openReal(page, 'loop', width, dark);
        const ls = await labelsOf(page);
        const hdr = await page.evaluate(() => { const lab = document.querySelector('input[type="checkbox"]')!.closest('label')!; const row = lab.parentElement!; const title = row.firstElementChild!.getBoundingClientRect(); const lr = lab.getBoundingClientRect(); return { rowH: Math.round(row.getBoundingClientRect().height), wrapped: lr.top >= title.bottom - 1, page: [document.documentElement.scrollWidth, document.documentElement.clientWidth] }; });
        console.log(`LOOP-HEADER ${width} ${tag}: row ${hdr.rowH} px · label ${ls[0]?.h} · ${hdr.wrapped ? 'WRAPPED under the title' : 'one line'}`);
        expect(ls.length, 'the toggle is drawn').toBe(1);
        expect(ls[0]!.h, 'label row ≥ 44').toBeGreaterThanOrEqual(43.5);
        await page.screenshot({ path: path.join(OUT, `real-loop-${width}-${tag}.png`), fullPage: true });
        expect(hdr.page[0], 'no sideways page scroll').toBeLessThanOrEqual(hdr.page[1]);
      });
    });
  }
  test.describe(`raw checkbox real components mouse 1440 ${tag}`, () => {
    test(`[SID:5114] 1440 mouse: REAL definer / facebook / loop rows keep their height (${tag})`, async ({ page }) => {
      for (const [kind, hs] of [['definer-cycle', [20]], ['definer-signal', [20, 20]], ['definer-measure', [20, 20, 20]], ['loop', [16]]] as const) {
        await openReal(page, kind, 1440, dark);
        const ls = await labelsOf(page);
        expect(ls.map((x) => x.h), `${kind} mouse row heights`).toEqual(hs.slice());
      }
      await openReal(page, 'facebook', 1440, dark);
      expect((await labelsOf(page)).every((x) => x.h < 60), 'facebook cards keep their own height').toBe(true);
    });
  });
}
