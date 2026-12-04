/**
 * story 5143 (the owner 12-04: «메시지를 보내고 나면 자동으로 키보드 focus가 풀림 — 채팅 앱이라면 포커스가 입력 창에 남아 있어야 함») — measured in Chromium with the REAL `ChatInput` (bundled with esbuild · the real Tailwind build).
 * jsdom cannot see this bug (it does not blur a focused box that turns `disabled`; Chromium does, two frames later and for good), so the focus is read here: after the send was pressed, while it is out, and after it ends —
 * on the Enter key, on a mouse press of the send button, and on a finger's tap (touch emulation: the compat `mousedown` after `touchend` is where the box used to get its blur).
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

type Win = { __mount: () => void; __sent?: string[]; __pending?: Array<{ res: () => void; rej: () => void }>; __blurs?: number; __failNext?: boolean };

let built: { js: string; css: string } | null = null;
async function build() {
  if (built) return built;
  const esbuild = req('esbuild') as typeof import('esbuild');
  const out = await esbuild.build({
    stdin: {
      contents: `
        import React from 'react'; import { createRoot } from 'react-dom/client'; import { NextIntlClientProvider } from 'next-intl';
        import ko from './messages/ko.json';
        import { ChatInput } from './src/components/chat/chat-input';
        window.__mount = () => {
          createRoot(document.getElementById('root')).render(React.createElement(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' },
            React.createElement('div', { id: 'composer', style: { width: '100%', padding: '8px' } },
              React.createElement(ChatInput, {
                // the send stays out until the test lets it go (res) or fails it (rej)
                onSend: (t) => new Promise((res, rej) => { (window.__sent = window.__sent || []).push(t); (window.__pending = window.__pending || []).push({ res, rej: () => rej(new Error('lost')) }); }),
                threadId: 't1', projectId: 'p1', currentTeamMemberId: 'me-1', participants: [{ member_id: 'me-1', name: '나' }, { member_id: 'a-1', name: '개발 에이전트' }] }))));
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

const TA = 'textarea[data-slot="textarea"]';
async function open(page: Page, width = 1100) {
  const { js, css } = await build();
  await page.setViewportSize({ width, height: 700 });
  await page.unrouteAll();
  await page.route('http://preview.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') {
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body style="margin:0"><div id="root"></div></body></html>` });
    }
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ data: [] }) });
  });
  await page.goto('about:blank');
  await page.goto('http://preview.test/');
  await page.addScriptTag({ content: js });
  await page.evaluate(() => (window as unknown as Win).__mount());
  await page.getByTestId('chat-send').waitFor();
  // the box's blurs are counted from here on (the real browser event, whatever moved the focus)
  await page.evaluate((ta) => {
    const w = window as unknown as Win; w.__blurs = 0;
    document.querySelector(ta)!.addEventListener('blur', () => { w.__blurs = (w.__blurs ?? 0) + 1; });
  }, TA);
}
const frames = (page: Page) => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
const state = (page: Page) => page.evaluate((ta) => ({ active: document.activeElement === document.querySelector(ta) ? 'box' : (document.activeElement?.tagName ?? 'none') + ((document.activeElement as HTMLElement | null)?.dataset?.testid ? `:${(document.activeElement as HTMLElement).dataset.testid}` : ''), blurs: (window as unknown as Win).__blurs, value: (document.querySelector(ta) as HTMLTextAreaElement).value, disabled: (document.querySelector(ta) as HTMLTextAreaElement).disabled }), TA);
const finish = (page: Page, how: 'res' | 'rej') => page.evaluate((h) => { (window as unknown as Win).__pending!.shift()![h](); }, how);

test('[SID:5143] Enter: the box keeps the focus DURING the send (two frames on) and AFTER it — no blur, not disabled; the words go as before', async ({ page }) => {
  await open(page);
  await page.locator(TA).fill('첫 글');
  await page.locator(TA).press('Enter');
  await frames(page);
  expect(await state(page), 'during the send').toEqual({ active: 'box', blurs: 0, value: '첫 글', disabled: false }); // reverted (box `disabled` while sending) → active BODY · blurs 1 · disabled true → RED
  await finish(page, 'res');
  await frames(page);
  expect(await state(page), 'after the send').toEqual({ active: 'box', blurs: 0, value: '', disabled: false });
  await page.keyboard.type('다음');
  expect(await page.locator(TA).inputValue(), 'the keys go on into the same box').toBe('다음'); // (the disabled box took none after it came back)
});

test('[SID:5143] a send that FAILS keeps the focus and the words', async ({ page }) => {
  await open(page);
  await page.locator(TA).fill('실패할 글');
  await page.locator(TA).press('Enter');
  await frames(page);
  await finish(page, 'rej');
  await frames(page);
  expect(await state(page)).toEqual({ active: 'box', blurs: 0, value: '실패할 글', disabled: false });
});

test('[SID:5143] keys typed WHILE the send is out are not lost: only the words that went out are taken off', async ({ page }) => {
  await open(page);
  await page.locator(TA).fill('보낸 글');
  await page.locator(TA).press('Enter');
  await frames(page);
  await page.keyboard.type(' 그 사이에 친 글'); // a disabled box takes none of these; a readOnly one drops them
  expect(await page.locator(TA).inputValue()).toBe('보낸 글 그 사이에 친 글');
  await finish(page, 'res');
  await frames(page);
  expect(await state(page)).toEqual({ active: 'box', blurs: 0, value: '그 사이에 친 글', disabled: false });
});

test('[SID:5143] a MOUSE press of the send button leaves the focus in the box (before and after the send ends)', async ({ page }) => {
  await open(page);
  await page.locator(TA).fill('마우스로 보냄');
  await page.getByTestId('chat-send').click();
  await frames(page);
  expect(await state(page), 'during').toEqual({ active: 'box', blurs: 0, value: '마우스로 보냄', disabled: false }); // reverted (no press guard) → active BUTTON · blurs 1 → RED
  await finish(page, 'res');
  await frames(page);
  expect(await state(page), 'after').toEqual({ active: 'box', blurs: 0, value: '', disabled: false });
});

test.describe('a touch phone (the soft keyboard is the focus)', () => {
  test.use({ hasTouch: true, isMobile: true });
  test('[SID:5143] a finger\'s TAP on the send button: the box gets no blur at all — not at the press, not while the send is out, not after it', async ({ page }) => {
    await open(page, 390);
    await page.locator(TA).focus();
    await page.keyboard.type('손가락으로 보냄');
    await page.getByTestId('chat-send').tap();
    await frames(page);
    expect(await state(page), 'during').toEqual({ active: 'box', blurs: 0, value: '손가락으로 보냄', disabled: false }); // reverted (no press guard) → the compat mousedown after touchend blurs the box → RED
    await finish(page, 'res');
    await frames(page);
    expect(await state(page), 'after').toEqual({ active: 'box', blurs: 0, value: '', disabled: false });
    expect(await page.evaluate(() => (window as unknown as Win).__sent)).toEqual(['손가락으로 보냄']); // the tap still sent it (the click was not dropped)
  });
});
