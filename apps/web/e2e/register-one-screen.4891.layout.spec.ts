/**
 * story 4891 (UI-8 U1 · «한 화면 가입») — the sign-up page measured in Chromium: the real `RegisterPage` (bundled with esbuild, not copied) and the real Tailwind build of globals.css, Google ON (the dev / prod build).
 * Before: Google first, the e-mail form FOLDED behind [이메일로 가입] — the three fields were a press away (taps: terms · open the fold · sign up = 3 on this page, 4 with the way in from /login).
 * The rule under test, on a phone (390 × 844): the terms line, [Google로 계속], the three fields and [회원가입] are ALL on the first screen — no scroll, no fold button — Google above the fields, nothing runs sideways.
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

let built: { js: string; css: string } | null = null;
async function build() {
  if (built) return built;
  const esbuild = req('esbuild') as typeof import('esbuild');
  const bodies: Record<string, string> = {
    'next/navigation': "export function useRouter() { return { push() {}, replace() {}, back() {}, refresh() {}, prefetch() {} }; } export function useSearchParams() { return new URLSearchParams(''); } export function usePathname() { return '/register'; }",
  };
  const filter = new RegExp(`^(${Object.keys(bodies).map((k) => k.replace(/[/.-]/g, '\\$&')).join('|')})$`);
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client'; import { NextIntlClientProvider } from 'next-intl';
        import ko from './messages/ko.json'; import en from './messages/en.json';
        import RegisterPage from './src/app/register/page';
        window.__mount = (l) => {
          createRoot(document.getElementById('root')).render(React.createElement(NextIntlClientProvider, { locale: l, messages: l === 'en' ? en : ko, timeZone: 'Asia/Seoul' }, React.createElement(RegisterPage)));
        };`,
      resolveDir: WEB, loader: 'tsx',
    },
    bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent', jsx: 'automatic',
    tsconfig: path.join(WEB, 'tsconfig.json'),
    define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_APP_URL': '"https://app.sprintable.ai"', 'process.env.NEXT_PUBLIC_OAUTH_ENABLED': '"true"' },
    plugins: [
      { name: 'register-4891-stubs', setup(b) {
        b.onResolve({ filter }, (a) => ({ path: a.path, namespace: 'stub4891r' }));
        b.onLoad({ filter: /.*/, namespace: 'stub4891r' }, (a) => ({ contents: bodies[a.path]!, loader: 'js', resolveDir: WEB }));
      } },
      layoutStubPlugin(),
    ],
  });
  const js = out.outputFiles[0]!.text;
  // the class tokens: the quoted strings AND the template literals (a shared part such as the legal footer writes `flex flex-wrap … ${className}` as a template — a scan of quoted strings alone draws it only when the same words happen to stand in a quoted string elsewhere in the bundle)
  const candidates = tailwindCandidates(js);
  const compiler = await compile(readFileSync(path.join(APP, 'globals.css'), 'utf8'), { base: APP, onDependency: () => {} });
  const css = (optimize as unknown as (c: string, o?: object) => { code: string })(compiler.build(candidates), { minify: false }).code;
  built = { js, css };
  return built;
}

async function open(page: Page, width: number, height: number, locale: 'ko' | 'en' = 'ko') {
  const { js, css } = await build();
  await page.setViewportSize({ width, height });
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') {
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-background text-foreground"><div id="root"></div></body></html>` });
    }
    if (url.pathname === '/api/auth/providers') return route.fulfill({ contentType: 'application/json', body: '{"data":{"google":true,"apple":true}}' }); // story 5182 AC3: the page draws Google only after the server says it works
    return route.fulfill({ status: 404, body: '{}' });
  });
  await page.goto('about:blank');
  await page.goto('http://preview.test/');
  await page.addScriptTag({ content: js });
  await page.evaluate((l) => (window as unknown as { __mount: (l: string) => void }).__mount(l), locale);
  await page.getByTestId('register-submit').waitFor();
  await page.getByTestId('register-google').waitFor(); // (drawn once the server has answered)
}

/** where each part of the page sits, in page pixels from the top (the page scrolls as a whole) */
const where = (page: Page) => page.evaluate(() => {
  const top = (sel: string) => { const e = document.querySelector(sel) as HTMLElement | null; if (!e) return null; const r = e.getBoundingClientRect(); return { top: Math.round(r.top + scrollY), bottom: Math.round(r.bottom + scrollY) }; };
  return {
    terms: top('label'), google: top('[data-testid="register-google"]'), form: top('[data-testid="register-email-form"]'), submit: top('[data-testid="register-submit"]'),
    // story 5048 T0 ②d: the policy links (the footer's nav) — the business-info block under them may sit below the fold at 16 px
    links: top('footer nav'),
    foldButton: !!document.querySelector('[data-testid="register-email-open"]'),
    // only what is DRAWN counts (a hidden form is not «on the screen»)
    inputs: [...document.querySelectorAll('input[type="text"], input[type="email"], input[type="password"]')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; }).length,
    afterSubmit: (() => { const f = document.querySelector('[data-testid="register-email-form"]'); const kids = [...(f?.children ?? [])]; const i = kids.findIndex((c) => (c as HTMLElement).dataset.testid === 'register-submit'); return i < 0 ? ['(no submit)'] : kids.slice(i + 1).map((c) => (c as HTMLElement).dataset.testid ?? c.tagName.toLowerCase()); })(),
    lastInputBottom: (() => { const els = [...document.querySelectorAll('input[type="text"], input[type="email"], input[type="password"]')]; const e = els[els.length - 1] as HTMLElement | undefined; return e ? Math.round(e.getBoundingClientRect().bottom + scrollY) : null; })(),
    submitDrawn: (() => { const e = document.querySelector('[data-testid="register-submit"]'); if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; })(),
    docH: document.documentElement.scrollHeight, vw: innerWidth, vh: innerHeight, overflowX: document.documentElement.scrollWidth > innerWidth + 1,
  };
});

test.describe('on a phone (390 × 844)', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('[SID:4891] the terms line, Google, the three fields and [회원가입] are all on the first screen — no fold, no scroll', async ({ page }) => {
    await open(page, 390, 844);
    const m = await where(page);
    expect(m.foldButton, 'no fold button').toBe(false);
    expect(m.inputs, 'name · e-mail · password are drawn').toBe(3);
    expect(m.submitDrawn, 'the sign-up button is drawn').toBe(true);
    // reverted (the e-mail form folded again) → the fields are not here, and the submit is not drawn at all
    expect(m.submit!.bottom, `the sign-up button ends at ${m.submit!.bottom}px of a ${m.vh}px screen`).toBeLessThanOrEqual(m.vh);
    // story 5048 T0 ②d: «no scroll» becomes «the form, the button and the policy links need no scroll» — the 16 px business-info lines (the kit's smallest text) stand under the links and may scroll in
    expect(m.links!.bottom, `the policy links end at ${m.links!.bottom}px of a ${m.vh}px screen`).toBeLessThanOrEqual(m.vh);
    expect(m.overflowX).toBe(false);
  });

  test('[SID:4891] the order: terms, then Google (the hero), then the e-mail fields, then [회원가입]', async ({ page }) => {
    await open(page, 390, 844);
    const m = await where(page);
    expect(m.terms!.top).toBeLessThan(m.google!.top);
    expect(m.google!.bottom).toBeLessThanOrEqual(m.form!.top);
    expect(m.afterSubmit.filter((x) => x !== 'register-submit-reason'), 'nothing but its reason line follows [회원가입] inside the form — no fold, no extra block after the button').toEqual([]);
    expect(m.lastInputBottom!, 'the fields end above [회원가입] (story 4960: the form also holds the reason line under it, so the form itself ends later)').toBeLessThanOrEqual(m.submit!.top);
  });
});

test('[SID:4891] on a desktop width the same one screen holds', async ({ page }) => {
  await open(page, 1440, 900);
  const m = await where(page);
  expect(m.foldButton).toBe(false);
  expect(m.submit!.bottom).toBeLessThanOrEqual(m.vh);
});

// story 4891 (PO 11-11) — the consent line on a phone: the box and its words are ONE ≥44 press; the two documents are their own ≥44 links outside that press. Before: the middle of the sentence was a link, so a tap on the words opened the terms and the box stayed off.
test.describe('the consent line on a phone (390 × 844)', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('[SID:4891] the label (box + words) is ≥44 tall; the two links are separate, ≥44 tall, outside the label', async ({ page }) => {
    await open(page, 390, 844);
    const m = await page.evaluate(() => {
      const label = document.querySelector('[data-testid="register-consent"] label') as HTMLElement;
      const card = label.closest('.rounded-2xl') as HTMLElement;
      const lr = label.getBoundingClientRect(); const cr = card.getBoundingClientRect();
      const links = [...document.querySelectorAll('[data-testid="register-consent"] a')].map((a) => { const r = a.getBoundingClientRect(); return { text: a.textContent?.trim(), h: Math.round(r.height), w: Math.round(r.width), insideLabel: label.contains(a), href: a.getAttribute('href'), target: a.getAttribute('target') }; });
      return { labelH: Math.round(lr.height), labelW: Math.round(lr.width), cardInnerW: Math.round(cr.width - 2 * parseFloat(getComputedStyle(card).paddingLeft)), links, labelHasBox: !!label.querySelector('[role="checkbox"]'), labelText: label.textContent?.trim() };
    });
    expect(m.labelHasBox).toBe(true);
    expect(m.labelH, 'the label is a 44 press').toBeGreaterThanOrEqual(44);
    expect(m.labelW, 'the label holds the box and its words').toBeGreaterThan(60);
    expect(m.labelText).toBe('다음에 동의해요:');
    expect(m.links.map((l) => l.text)).toEqual(['이용약관', '개인정보처리방침']);
    for (const l of m.links) {
      expect(l.insideLabel, `${l.text} is not inside the ticking label`).toBe(false);
      expect(l.h, `${l.text} is a 44 press`).toBeGreaterThanOrEqual(44);
      expect(l.target).toBe('_blank');
    }
    expect(m.links.map((l) => l.href)).toEqual(['/terms', '/privacy']);
  });

  test('[SID:4891] a tap on the middle of the words ticks the box and opens nothing; a tap on a document link opens it and does not tick', async ({ page, context }) => {
    await open(page, 390, 844);
    const box = page.getByRole('checkbox');
    await expect(box).toHaveAttribute('aria-checked', 'false');
    const lb = (await page.locator('[data-testid="register-consent"] label').boundingBox())!;
    await page.touchscreen.tap(lb.x + lb.width * 0.6, lb.y + lb.height / 2); // the words, not the box
    await expect(box).toHaveAttribute('aria-checked', 'true');
    expect(context.pages()).toHaveLength(1);
    // story 5048 T0 ①: ticking removes the «accept the terms» reason line, the card is centred in the screen and moves up (28 px measured) — read the label's place again, a stale point would land on the privacy link
    const lb2 = (await page.locator('[data-testid="register-consent"] label').boundingBox())!;
    await page.touchscreen.tap(lb2.x + lb2.width * 0.6, lb2.y + lb2.height / 2);
    await expect(box).toHaveAttribute('aria-checked', 'false');
    const popup = page.waitForEvent('popup');
    await page.locator('[data-testid="register-consent"]').getByRole('link', { name: '이용약관' }).tap();
    await popup;
    await expect(box).toHaveAttribute('aria-checked', 'false');
  });
});

// story 4891 (dev «후» 11-11): the English screen is longer than the Korean one — on dev (en-US) the page was 864 px on a 844 px phone (the consent row + the documents wrapped); the one-screen rule holds in BOTH languages.
test.describe('the same one screen in English (390 × 844)', () => {
  test.use({ hasTouch: true, isMobile: true });
  test('[SID:4891] en: the terms line, Google, the three fields, [Sign up] and the footer links are all on the first screen — no scroll', async ({ page }) => {
    await open(page, 390, 844, 'en');
    const m = await where(page);
    expect(m.submit!.bottom, `the sign-up button ends at ${m.submit!.bottom}px of a ${m.vh}px screen`).toBeLessThanOrEqual(m.vh);
    expect(m.links!.bottom, `the policy links end at ${m.links!.bottom}px of a ${m.vh}px screen (story 5048 ②d: the business-info lines under them may scroll)`).toBeLessThanOrEqual(m.vh);
    expect(m.overflowX).toBe(false);
  });

  // dev's real fonts are wider than this harness's: the footer's business-info lines wrap more there (dev 11-11: footer 158 px → page 864 on a 844 screen). The harness page must therefore leave slack, not just fit.
  test('[SID:4891] en + ko: the page leaves ≥ 8 px of slack under the one screen (a wider real font wraps the footer more)', async ({ page }) => {
    for (const locale of ['en', 'ko'] as const) {
      await open(page, 390, 844, locale);
      // the page fills the screen (min-h-screen), so its own height says nothing — the content's extent is what counts: the footer's bottom edge + the page's bottom padding
      const content = await page.evaluate(() => { const root = document.querySelector('[data-testid="register-consent"]')!.closest('.min-h-screen') as HTMLElement; const last = root.querySelector('footer nav') as HTMLElement; return Math.round(last.getBoundingClientRect().bottom + scrollY); /* story 5048 ②d: the policy links (the business info under them may scroll) */ });
      const m = await where(page);
      expect(content, `${locale}: the content ends at ${content}px of a ${m.vh}px screen`).toBeLessThanOrEqual(m.vh - 8); // story 5048 T0 ②d: was 24 — the footer's business-info lines are 16 px now (the kit's smallest text), so the one screen keeps 8 px instead of 24; the page itself must still fit (no scroll) — the hard rule above
    }
  });
});

// story 4960 (the 4959 lap · PO rule: a block says WHY, in place) — [회원가입] is off until the fields and the terms are done; the reason is one line under it. Measured in Chromium at a phone and a desktop width, both languages:
// the line is drawn, wraps inside the card (nothing cut, no sideways scroll), sits under the button and does not touch the next thing; ticking the box takes it away.
const REASON = '[data-testid="register-submit-reason"]';
const fillAll = async (page: Page) => {
  await page.locator('input[type="text"]').fill('Lap User'); await page.locator('input[type="email"]').fill('lap@example.com'); await page.locator('input[type="password"]').fill('Abc123!!');
};
const reasonBox = (page: Page) => page.evaluate((sel) => {
  const e = document.querySelector(sel) as HTMLElement | null; const b = document.querySelector('[data-testid="register-submit"]') as HTMLElement;
  if (!e) return null; const r = e.getBoundingClientRect(); const br = b.getBoundingClientRect(); const card = e.closest('.rounded-2xl') as HTMLElement; const cr = card.getBoundingClientRect();
  const next = e.parentElement!.nextElementSibling as HTMLElement | null; const nr = next?.getBoundingClientRect();
  return { text: e.textContent, top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), btnBottom: Math.round(br.bottom), cardLeft: Math.round(cr.left), cardRight: Math.round(cr.right), cut: e.scrollWidth > e.clientWidth + 1, nextTop: nr ? Math.round(nr.top) : null, docOverflowX: document.documentElement.scrollWidth > innerWidth + 1, vh: innerHeight };
}, REASON);

for (const [w, h, touch] of [[390, 844, true], [1440, 900, false]] as const) {
  for (const locale of ['ko', 'en'] as const) {
    test.describe(`the reason line at ${w} (${locale})`, () => {
      test.use({ hasTouch: touch, isMobile: touch });
      test(`[SID:4960] fields filled, terms not ticked: one line under [회원가입], inside the card, nothing cut; the box takes it away`, async ({ page }) => {
        await open(page, w, h, locale);
        await fillAll(page);
        const m = (await reasonBox(page))!;
        expect(m, 'the reason is drawn (reverted → nothing under the button)').not.toBeNull();
        expect(m.text).toBe(locale === 'ko' ? '먼저 이용약관과 개인정보처리방침에 동의해 주세요.' : 'Please agree to the Terms of Service and Privacy Policy first.');
        expect(m.top, 'under the button').toBeGreaterThanOrEqual(m.btnBottom);
        expect(m.left).toBeGreaterThanOrEqual(m.cardLeft); expect(m.right).toBeLessThanOrEqual(m.cardRight);
        expect(m.cut, 'no word cut').toBe(false); expect(m.docOverflowX).toBe(false);
        if (m.nextTop !== null) expect(m.bottom, 'it does not touch what follows').toBeLessThanOrEqual(m.nextTop);
        await page.locator('[data-testid="register-consent"] label').click();
        expect(await reasonBox(page), 'ticked: the reason is gone').toBeNull();
        expect(await page.getByTestId('register-submit').isEnabled()).toBe(true);
      });
    });
  }
}
