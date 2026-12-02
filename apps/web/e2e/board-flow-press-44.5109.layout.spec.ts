/**
 * story 5109 ⓒ — two more first-scene presses of /board that a census on dev found under 44 on a phone: the scale-ladder CHIPS («가설» · «갈래» — 44 high but 37 wide) and the «승인 흐름에서 멈춘 것» `<summary>` (32 high).
 * Their markup lives in a whole page / a router-bound component, so each is drawn here as the same element with the class string READ FROM THE SOURCE (the chip's `cn(` first string in scale-ladder.tsx · the `<summary className=` of flow-client.tsx) and the real Tailwind build of globals.css, in real Chromium at 390 · 360 · 320 touch and 1440 mouse.
 * A phone: every chip is ≥ 44 × 44 and a row of five fits by scrolling (the row keeps its own `overflow-x-auto`), the summary is ≥ 44 high. A mouse: the chip is as before (no width floor) and the summary is a one-line 32.
 * Reverting the source class (dropping `touch:min-w-11` · `touch:min-h-ds-touch`) turns it red.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { compile, optimize } from '@tailwindcss/node';

const WEB = path.join(__dirname, '..');
const APP = path.join(WEB, 'src', 'app');

/** the first single-quoted class string after an anchor line in a source file */
function classAfter(file: string, anchor: string): string {
  const text = readFileSync(path.join(WEB, 'src', file), 'utf8');
  const i = text.indexOf(anchor); if (i < 0) throw new Error(`${file}: anchor «${anchor}» not found`);
  const m = /'([^']+)'/.exec(text.slice(i + anchor.length)); if (!m) throw new Error(`${file}: no class string after «${anchor}»`);
  return m[1]!;
}
function summaryClass(): string {
  const text = readFileSync(path.join(WEB, 'src', 'app/(authenticated)/[ws]/[proj]/flow/flow-client.tsx'), 'utf8');
  const m = /<summary className="([^"]+)">/.exec(text); if (!m) throw new Error('flow-client.tsx: <summary className="…"> not found');
  return m[1]!;
}
async function css(classes: string[]): Promise<string> {
  const compiler = await compile(readFileSync(path.join(APP, 'globals.css'), 'utf8'), { base: APP, onDependency: () => {} });
  return (optimize as unknown as (c: string, o?: object) => { code: string })(compiler.build(classes.join(' ').split(/\s+/).filter(Boolean)), { minify: false }).code;
}

const CHIP_ANCHOR = "const chipClassName = cn(";
const CHIPS = ['지구', '가설', '갈래', '목표', '일'];

for (const dark of [false, true]) {
  const tag = dark ? 'dark' : 'light';
  for (const width of [390, 360, 320, 1440]) {
    const touch = width !== 1440;
    test.describe(`board chips + summary ${width} ${tag}`, () => {
      test.use(touch ? { hasTouch: true, isMobile: true } : {});
      test(`[SID:5109] ${width} ${touch ? 'touch' : 'mouse'}: a scale-ladder chip ${touch ? 'is ≥ 44 × 44' : 'keeps its own width (no phone floor)'} and the «멈춘 것» summary ${touch ? 'is ≥ 44 high' : 'is one line (32)'} (${tag})`, async ({ page }) => {
        const chip = classAfter('components/flow/scale-ladder.tsx', CHIP_ANCHOR); // (the first string = the chip's base class)
        const sum = summaryClass();
        const sheet = await css([chip, sum, 'flex items-center gap-1 overflow-x-auto rounded-lg border px-1.5 py-1', 'rounded-lg border border-border', 'bg-card', 'p-3']);
        await page.setViewportSize({ width, height: 700 });
        await page.setContent(`<!doctype html><html class="${dark ? 'dark' : ''}"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${sheet}</style></head><body class="bg-background text-foreground" style="margin:0;padding:12px">
          <div id="chips" class="flex items-center gap-1 overflow-x-auto rounded-lg border px-1.5 py-1">${CHIPS.map((c) => `<button type="button" class="${chip}">${c}</button>`).join('')}</div>
          <details class="rounded-lg border border-border" style="margin-top:12px"><summary id="sum" class="${sum}">승인 흐름에서 멈춘 것</summary><div class="p-3">내용</div></details>
        </body></html>`);
        const m = await page.evaluate(() => {
          const chips = Array.from(document.querySelectorAll('#chips button')).map((b) => { const r = b.getBoundingClientRect(); return { n: b.textContent, w: Math.round(r.width), h: Math.round(r.height), l: r.left, r: r.right }; });
          const s = (document.querySelector('#sum') as HTMLElement).getBoundingClientRect();
          return { chips, sum: { w: Math.round(s.width), h: Math.round(s.height) } };
        });
        if (touch) {
          expect(m.chips.filter((c) => c.w < 43.5 || c.h < 43.5).map((c) => `${c.n} ${c.w}×${c.h}`), 'scale-ladder chips under 44 on a phone').toEqual([]);
          for (let a = 0; a < m.chips.length - 1; a++) expect(m.chips[a]!.r, 'chips do not overlap').toBeLessThanOrEqual(m.chips[a + 1]!.l + 0.5);
          expect(m.sum.h, 'the «멈춘 것» summary on a phone').toBeGreaterThanOrEqual(44);
        } else {
          expect(m.chips.every((c) => c.h < 44), 'a mouse chip is not a 44 box').toBe(true);
          expect(m.sum.h, 'a mouse summary stays one line').toBeLessThanOrEqual(36);
        }
      });
    });
  }
}
