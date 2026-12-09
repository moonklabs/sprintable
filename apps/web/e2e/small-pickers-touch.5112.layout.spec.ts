/**
 * story 5112 — the small pickers of a phone: the checkbox · the switch · the tab. Their PRESS AREA (the hit area — what `elementFromPoint` answers with that element or its inside over a 1 px grid around its box: a `::after` that widens a press, a wrapping
 * `<label>`, a row's own height all count; the PICTURE may stay small) is 44 × 44 on a touch screen, and a mouse gets exactly what it had.
 *
 * Measured in real Chromium on the REAL parts (esbuild-bundled — not copied): ui `Checkbox` · `Switch` · `Tabs`, ds `Checkbox` (the nameless one a workforce row has), ds `ListRow`; and on the REAL screens that put a press NEXT to another press (PO 12-02: a press widened by `::after` overlaps its
 * neighbour easily — the «⋯» band that covered a reply button in 5107): the workforce row (a checkbox + a link stretched over the whole row + the «⋯» · and a second row under it), the project access picker (stacked ui checkboxes with a label each), the tool permission picker
 * (stacked rows: the locked core row · the «all» row · group rows). The two hand-made places (the inbox's tabs · the document share switch) are the CLASS STRINGS of their sources, each ASSERTED to be in its file — so reverting the source goes RED here, not only in the measure.
 *
 * Rules (touch 390 · 360 · 320, light · dark): every measured press ≥ 44 × 44 · the middle and the four inner points of every press's own box answer with that press (or its own label) — nobody's `::after` steals a neighbour's centre · no sideways scroll.
 * Rule (mouse 1440, light · dark): the picture and the press are what they were — the numbers below (measured on develop ac34210af before the change) do not move.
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
const src = (p: string) => readFileSync(path.join(WEB, 'src', p), 'utf8');

// the hand-made places: the class strings of the sources (asserted below to be there)
const INBOX_TAB = 'border-b-2 px-4 py-2.5 touch:min-h-ds-touch text-ds-body transition-colors';
const SHARE_SWITCH = 'relative inline-flex h-[22px] w-[38px] flex-shrink-0 items-center rounded-full transition-colors touch:after:absolute touch:after:-inset-x-1 touch:after:-inset-y-2.75 disabled:opacity-50';
const AUTOSAVE = 'flex shrink-0 items-center touch:relative touch:after:absolute touch:after:-inset-x-2 touch:after:-inset-y-3.25';
const WF_LINK = 'block min-w-0 hover:underline touch:after:absolute touch:after:inset-0';

let built: { js: string; css: string } | null = null;
async function build() {
  if (built) return built;
  const esbuild = req('esbuild') as typeof import('esbuild');
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client'; import { NextIntlClientProvider } from 'next-intl';
        import ko from './messages/ko.json';
        import { Checkbox as DsCheckbox } from '@/components/ds/checkbox';
        import { ListRow } from '@/components/ds/list-row';
        import { Checkbox as UiCheckbox } from '@/components/ui/checkbox';
        import { Switch as UiSwitch } from '@/components/ui/switch';
        import { Tabs as UiTabs, TabsList as UiTabsList, TabsTrigger as UiTabsTrigger } from '@/components/ui/tabs';
        import { ProjectAccessPicker } from '@/components/nav/project-access-picker';
        import { ToolPermissionPicker } from '@/components/agents/tool-permission-picker';
        const h = React.createElement;
        const S = (id, node) => h('section', { 'data-scene': id, style: { margin: '110px 0', padding: '0 16px' } }, node);
        function Screens() {
          const [ids, setIds] = React.useState([]); const [tools, setTools] = React.useState([]);
          return h(React.Fragment, null,
            S('ui-checkbox', h(UiCheckbox, { 'aria-label': 'ui 체크박스' })),
            S('ui-switch-default', h(UiSwitch, { 'aria-label': 'ui 스위치' })),
            S('ui-switch-sm', h(UiSwitch, { size: 'sm', 'aria-label': 'ui 스위치 작은' })),
            S('ui-tabs-default', h(UiTabs, { defaultValue: 'a' }, h(UiTabsList, null, h(UiTabsTrigger, { value: 'a' }, '하나'), h(UiTabsTrigger, { value: 'b' }, '둘')))),
            S('ui-tabs-line', h(UiTabs, { defaultValue: 'a' }, h(UiTabsList, { variant: 'line' }, h(UiTabsTrigger, { value: 'a' }, '하나'), h(UiTabsTrigger, { value: 'b' }, '둘')))),
            S('ds-checkbox-named-beside-link', h('div', { className: 'flex items-start gap-1.5' }, h(DsCheckbox, { label: '동의' }), h('a', { href: '#terms', className: 'text-sm underline' }, '이용약관'))),
            S('ds-checkbox-nameless', h(DsCheckbox, { labelHidden: true, label: h('span', { className: 'sr-only' }, '실행 프로필 고르기') })),
            S('hand-inbox-tab', h('div', { className: 'flex border-b border-border px-4' }, h('button', { type: 'button', className: cls.inbox + ' border-primary text-foreground' }, '알림'), h('button', { type: 'button', className: cls.inbox + ' border-transparent text-muted-foreground' }, '결재함'))),
            S('hand-share-switch', h('div', { className: 'flex items-center justify-between gap-4' }, h('p', { className: 'text-sm' }, '웹에 공유'), h('button', { type: 'button', role: 'switch', 'aria-checked': true, 'aria-label': '웹에 공유', className: cls.share + ' bg-success' }, h('span', { className: 'inline-block h-4 w-4 transform rounded-full bg-background shadow-sm translate-x-[18px]' })))),
            S('hand-autosave-switch', h('div', { className: 'flex items-center gap-2' }, h('button', { type: 'button', 'data-testid': 'as-toc', className: 'size-8' }, '목차'), h('button', { type: 'button', role: 'switch', 'aria-checked': true, 'aria-label': '자동저장', className: cls.autosave }, h('span', { className: 'relative inline-flex h-[18px] w-[30px] flex-shrink-0 items-center rounded-full transition-colors bg-success' }, h('span', { className: 'inline-block h-3 w-3 transform rounded-full bg-background shadow-sm transition-transform translate-x-[14px]' }))))),
            // the REAL screens: a press beside another press
            S('screen-workforce-rows', h('div', null,
              h(ListRow, { leading: h(DsCheckbox, { labelHidden: true, label: h('span', { className: 'sr-only' }, '실행 프로필 고르기') }), leadingClassName: 'relative z-10', title: h('a', { href: '#r1', className: cls.wf }, '에이전트 하나'), subtitle: '데스크톱 · 지금 일함', trailing: h('button', { type: 'button', 'data-testid': 'wf-more-1', className: 'size-8' }, '⋯') }),
              h(ListRow, { leading: h(DsCheckbox, { labelHidden: true, label: h('span', { className: 'sr-only' }, '실행 프로필 고르기') }), leadingClassName: 'relative z-10', title: h('a', { href: '#r2', className: cls.wf }, '에이전트 둘'), subtitle: '데스크톱 · 쉼', trailing: h('button', { type: 'button', 'data-testid': 'wf-more-2', className: 'size-8' }, '⋯') }),
              h(ListRow, { leading: h('span', { className: 'size-4 shrink-0', 'aria-hidden': true }), title: h('a', { href: '#r3', className: cls.wf }, '에이전트 셋(체크박스 없음)'), subtitle: '클라우드', trailing: h('button', { type: 'button', 'data-testid': 'wf-more-3', className: 'size-8' }, '⋯') }),
            )),
            S('screen-access-picker', h(ProjectAccessPicker, { selected: ids, onChange: setIds, idPrefix: 'p5112' })),
            S('screen-tool-picker', h(ToolPermissionPicker, { value: tools, onChange: setTools })),
          );
        }
        let cls = {};
        window.__mount = (c) => { cls = c; createRoot(document.getElementById('root')).render(h(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' }, h(Screens))); };`,
      resolveDir: WEB, loader: 'tsx',
    },
    bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent', jsx: 'automatic', tsconfig: path.join(WEB, 'tsconfig.json'),
    define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_APP_URL': '"https://app.sprintable.ai"' }, plugins: [layoutStubPlugin()],
  });
  const js = out.outputFiles[0]!.text;
  const compiler = await compile(readFileSync(path.join(APP, 'globals.css'), 'utf8'), { base: APP, onDependency: () => {} });
  const classes = `${INBOX_TAB} border-primary text-foreground border-transparent text-muted-foreground ${SHARE_SWITCH} bg-success ${WF_LINK} ${AUTOSAVE} bg-ds-line-strong`;
  const css = (optimize as unknown as (c: string, o?: object) => { code: string })(compiler.build([...tailwindCandidates(js), ...classes.split(/\s+/)]), { minify: false }).code;
  built = { js, css };
  return built;
}

/** what is measured: scene → [selector, how many of them (all matches are measured)] */
const TARGETS: Record<string, string[]> = {
  'ui-checkbox': ['[data-slot="checkbox"]'],
  'ui-switch-default': ['[data-slot="switch"]'],
  'ui-switch-sm': ['[data-slot="switch"]'],
  'ui-tabs-default': ['[data-slot="tabs-trigger"]'],
  'ui-tabs-line': ['[data-slot="tabs-trigger"]'],
  'ds-checkbox-nameless': ['label[data-slot="ds-checkbox-field"]'],
  'ds-checkbox-named-beside-link': ['label[data-slot="ds-checkbox-field"]', 'a[href="#terms"]'],
  'hand-inbox-tab': ['button'],
  'hand-share-switch': ['[role="switch"]'],
  'hand-autosave-switch': ['[role="switch"]', '[data-testid="as-toc"]'],
  'screen-workforce-rows': ['label[data-slot="ds-checkbox-field"]', 'a[href^="#r"]', '[data-testid^="wf-more-"]'],
  'screen-access-picker': ['[data-testid="project-access-checkbox"]', 'label[for]'],
  'screen-tool-picker': ['[data-slot="checkbox"]', 'button[aria-expanded]'],
};

/** in the page: for every match of `sel` in the scene — its press area (a 1 px grid ±50 px around the box) and whether its middle + four inner points answer with it (or its own label) */
const MEASURE = ({ scene, sel }: { scene: string; sel: string }) => {
  const els = Array.from(document.querySelectorAll(`[data-scene="${scene}"] ${sel}`)) as HTMLElement[];
  return els.map((el, i) => {
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    // the press area of every part here is a RECTANGLE that holds the part's centre (an `::after` inset, a wrapping label, a row's own height) — so its outer box is
    // read from two lines through the centre (±50 px around the part: ≈ 300 points) instead of a 1 px grid of ≈ 15 000 (that grid made this spec the slowest layout spec:
    // 150 s of the 1100 s a layout run takes — story 5116). A centre that another press answers gives 0 (and is reported as `stolen` below anyway).
    const cx = Math.round(r.left + r.width / 2), cy = Math.round(r.top + r.height / 2);
    for (let x = Math.floor(r.left - 50); x <= r.right + 50; x++) { const at = document.elementFromPoint(x, cy); if (at && el.contains(at)) { if (x < x0) x0 = x; if (x > x1) x1 = x; } }
    for (let y = Math.floor(r.top - 50); y <= r.bottom + 50; y++) { const at = document.elementFromPoint(cx, y); if (at && el.contains(at)) { if (y < y0) y0 = y; if (y > y1) y1 = y; } }
    const own = (at: Element | null) => !!at && (el.contains(at) || (el.id !== '' && !!at.closest(`label[for="${el.id}"]`)) || !!at.closest('label')?.contains(el) || (el instanceof HTMLLabelElement && !!at && !!at.closest('[data-slot="checkbox"]') && !!el.parentElement?.contains(at)));
    const inset = Math.min(3, r.width / 3, r.height / 3);
    const pts = [[r.left + r.width / 2, r.top + r.height / 2], [r.left + inset, r.top + inset], [r.right - inset, r.top + inset], [r.left + inset, r.bottom - inset], [r.right - inset, r.bottom - inset]];
    const thieves = pts.map(([x, y]) => document.elementFromPoint(x!, y!)).filter((at) => !own(at)).map((at) => `${at?.tagName.toLowerCase()}${at?.getAttribute('data-testid') ? '[' + at.getAttribute('data-testid') + ']' : ''}.${String(at?.getAttribute('class') ?? '').slice(0, 40)}`);
    const stolen = thieves.length;
    return { i, text: (el.textContent || el.getAttribute('aria-label') || el.tagName).trim().slice(0, 12), drawnW: Math.round(r.width), drawnH: Math.round(r.height), hitW: x1 < 0 ? 0 : x1 - x0 + 1, hitH: y1 < 0 ? 0 : y1 - y0 + 1, stolen, thieves };
  });
};

/** the mouse numbers (hit area, measured on develop ac34210af BEFORE the change) — the change adds `touch:` words only, so none of these may move */
/** `dw`·`dh` = the PICTURE (drawn box) — a mouse must see the same picture as before (codex LOW: hit numbers alone could pass with a changed picture and compensating insets). `dw` is given ONLY for parts whose width is fixed by a class (a text's width follows the machine's font: Mac 58 ↔ Linux CI 62 — lane rule §4); a text-wide part (tabs · the inbox tab) is held by its height `dh` and its hit height `h` */
const MOUSE_HIT: Record<string, { sel: string; w?: number; h: number; dw?: number; dh: number }[]> = {
  'ui-checkbox': [{ sel: '[data-slot="checkbox"]', w: 30, h: 30, dw: 16, dh: 16 }],
  'ui-switch-default': [{ sel: '[data-slot="switch"]', w: 54, h: 33, dw: 32, dh: 18 }],
  'ui-switch-sm': [{ sel: '[data-slot="switch"]', w: 46, h: 29, dw: 24, dh: 14 }],
  'ui-tabs-default': [{ sel: '[data-slot="tabs-trigger"]', h: 35, dh: 31 }],
  'ui-tabs-line': [{ sel: '[data-slot="tabs-trigger"]', h: 35, dh: 31 }],
  'ds-checkbox-nameless': [{ sel: 'label[data-slot="ds-checkbox-field"]', w: 24, h: 41, dw: 24, dh: 40 }],
  'hand-inbox-tab': [{ sel: 'button', h: 43, dh: 42 }], // story 5158: the tab label is body 14/20 (was 12/16) — the tab is 4 px taller (39 → 43)
  'hand-share-switch': [{ sel: '[role="switch"]', w: 38, h: 23, dw: 38, dh: 22 }],
  'hand-autosave-switch': [{ sel: '[role="switch"]', w: 30, h: 19, dw: 30, dh: 18 }],
};

async function open(page: Page, width: number, dark: boolean) {
  const { js, css } = await build();
  await page.setViewportSize({ width, height: 844 });
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko" class="${dark ? 'dark' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-background text-foreground"><div id="root"></div></body></html>` });
    if (url.pathname === '/api/team-members') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [{ id: 'a1', name: '에이전트 가' }, { id: 'a2', name: '에이전트 나' }, { id: 'a3', name: '에이전트 다' }] }) });
    return route.fulfill({ status: 404, body: '{}' });
  });
  await page.goto('about:blank'); await page.goto('http://preview.test/');
  await page.addScriptTag({ content: js });
  await page.evaluate((c) => (window as unknown as { __mount: (c: unknown) => void }).__mount(c), { inbox: INBOX_TAB, share: SHARE_SWITCH, wf: WF_LINK, autosave: AUTOSAVE });
  await page.waitForSelector('[data-scene="screen-access-picker"] [data-testid="project-access-checkbox"]', { timeout: 10000 });
  await page.waitForSelector('[data-scene="screen-tool-picker"] [data-slot="checkbox"]', { timeout: 10000 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1)))));
}

test.setTimeout(180_000);
test('[SID:5112] the sources hold the class strings the hand-made scenes use (revert a source and this goes RED)', () => {
  expect(src('app/(authenticated)/inbox/page.tsx')).toContain(INBOX_TAB);
  expect(src('components/docs/doc-share-dialog.tsx')).toContain(SHARE_SWITCH);
  expect(src('components/docs/doc-editor.tsx')).toContain(AUTOSAVE);
  expect(src('components/agents/agent-management-tab.tsx')).toContain(WF_LINK);
});

for (const dark of [false, true]) {
  const tag = dark ? 'dark' : 'light';
  for (const width of [390, 360, 320]) {
    test.describe(`touch ${width} ${tag}`, () => {
      test.use({ hasTouch: true, isMobile: true });
      test(`[SID:5112] every small picker presses 44 × 44 on a phone (${width}, ${tag}) and nobody's press steals a neighbour's centre`, async ({ page }) => {
        await open(page, width, dark);
        const lines: string[] = [];
        for (const [scene, sels] of Object.entries(TARGETS)) for (const sel of sels) {
          const ms = await page.evaluate(MEASURE, { scene, sel });
          expect(ms.length, `${scene} ${sel}: found`).toBeGreaterThan(0);
          for (const m of ms) {
            lines.push(`${scene} ${sel}[${m.i}] «${m.text}»: drawn ${m.drawnW}×${m.drawnH} · press ${m.hitW}×${m.hitH} · centre-stolen ${m.stolen}`);
            // the «⋯» of a workforce row (size-8) is not a part of this story — it only must not be STOLEN by the checkbox's or the link's widened press
            // (the neighbours — the «⋯» of a row · the TOC button · a text link in a sentence — are not parts of this story: they only must not be STOLEN)
            if (!sel.startsWith('[data-testid^="wf-more-"]') && sel !== '[data-testid="as-toc"]' && sel !== 'a[href="#terms"]') { expect.soft(m.hitW, `${scene} ${sel}[${m.i}] «${m.text}» press width`).toBeGreaterThanOrEqual(44); expect.soft(m.hitH, `${scene} ${sel}[${m.i}] «${m.text}» press height`).toBeGreaterThanOrEqual(44); }
            expect.soft(m.stolen, `${scene} ${sel}[${m.i}] «${m.text}»: points of its own box that another press answers: ${m.thieves.join(' | ')}`).toBe(0);
          }
        }
        // the box answers for itself above its own label's widened press (5031's row rule: «checkbox → itself» — the stretched name link must not take it either)
        const boxes = await page.evaluate(() => Array.from(document.querySelectorAll('[data-scene="ds-checkbox-nameless"] [role="checkbox"], [data-scene="screen-workforce-rows"] [role="checkbox"]')).map((c) => { c.scrollIntoView({ block: 'center' }); const r = c.getBoundingClientRect(); const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!at && c.contains(at); }));
        expect(boxes.length, 'checkbox boxes asked').toBeGreaterThan(2);
        boxes.forEach((ok, i) => expect.soft(ok, `checkbox box ${i}: its centre answers with the box itself`).toBe(true));
        // a tab list holds its tabs: the 44 tabs do not hang out of a 40 list (the list grows with them)
        const hang = await page.evaluate(() => Array.from(document.querySelectorAll('[data-scene^="ui-tabs"] [data-slot="tabs-trigger"]')).map((t) => { const l = (t.closest('[data-slot="tabs-list"]') as HTMLElement).getBoundingClientRect(); const r = t.getBoundingClientRect(); return Math.max(l.top - r.top, r.bottom - l.bottom, 0); }));
        expect(hang.length, 'tabs measured').toBeGreaterThan(0);
        hang.forEach((x, i) => expect.soft(x, `ui tab ${i} hangs out of its list by`).toBeLessThanOrEqual(0.5));
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'no sideways page scroll').toBe(true);
        console.log(`[5112 touch ${width} ${tag}]\n` + lines.join('\n'));
      });
    });
  }
  test.describe(`mouse 1440 ${tag}`, () => {
    test(`[SID:5112] a mouse gets exactly what it had (1440, ${tag}) — the press numbers did not move`, async ({ page }) => {
      await open(page, 1440, dark);
      for (const [scene, list] of Object.entries(MOUSE_HIT)) for (const { sel, w, h, dw, dh } of list) {
        const m = (await page.evaluate(MEASURE, { scene, sel }))[0]!;
        console.log(`[5112 mouse ${tag}] ${scene} ${sel}: press ${m.hitW}×${m.hitH}`);
        if (w !== undefined) expect.soft(m.hitW, `${scene} ${sel} press width (mouse)`).toBe(w);
        expect.soft(m.hitH, `${scene} ${sel} press height (mouse)`).toBe(h);
        expect.soft(m.drawnH, `${scene} ${sel} the picture's height (mouse)`).toBe(dh);
        if (dw !== undefined) expect.soft(m.drawnW, `${scene} ${sel} the picture's width (mouse)`).toBe(dw);
      }
      // the stacked rows keep their pitch (nothing grew for a mouse): the access picker's label row and the tool picker's rows
      const labels = await page.evaluate(MEASURE, { scene: 'screen-access-picker', sel: 'label[for]' });
      for (const m of labels) expect(m.drawnH, 'access picker row (mouse)').toBeLessThanOrEqual(24);
      const boxes = await page.evaluate(() => Array.from(document.querySelectorAll('[data-scene="screen-tool-picker"] [data-slot="checkbox"]')).map((c) => (c.closest('div.flex') as HTMLElement).getBoundingClientRect().height));
      expect(boxes.length).toBeGreaterThan(2);
      console.log(`[5112 mouse ${tag}] tool picker rows: ${boxes.map((x) => Math.round(x * 10) / 10).join(',')}`);
      // measured on develop ac34210af BEFORE the change: the locked core row 32 · the «all» row 34 · every group row 40
      boxes.forEach((hgt, i) => expect.soft(hgt, `tool picker row ${i} (mouse)`).toBeCloseTo(i === 0 ? 32 : i === 1 ? 34 : 40, 0));
    });
  });
}
