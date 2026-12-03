/**
 * story 5073 — copy a chat picture / save it as a file, measured in REAL Chromium with the REAL `ChatBubble` (esbuild bundle) and its lightbox:
 *   · lightbox «copy image» → the clipboard holds `image/png` of the ORIGINAL (a PNG as it is · a JPEG redrawn as PNG) — read back with `navigator.clipboard.read()`
 *   · lightbox «download» → a real download event whose suggested file name is the picture's OWN name (a link to another origin could not do that) and whose bytes are the original's
 *   · an EXPIRED link (the bytes answer 403) → one new signing, then the same result (two signing requests in all)
 *   · right-click ON a picture of a message → the message menu leads with «이미지 복사» · «이미지 저장…» (a right-click on the text has none) · «이미지 저장…» downloads · right-click on the lightbox picture → its own two-item menu
 *   · a file that is not a picture → an easy sentence (toast), not a silent failure · no clipboard in the window → the other easy sentence
 *   · on a 390 touch phone the lightbox's two new buttons are real 44 × 44 presses
 * The signing road and the bytes are served by two real local servers (a REAL local app server on `localhost` — a SECURE origin, as the real app is https: `navigator.clipboard` exists only there — and a REAL bucket server on `127.0.0.1`, another origin in the same address space, so CORS is really enforced; the real bucket answers the app's origins with CORS, measured live in `~/.sprintable-shared/mirko/5073/`).
 */
import http from 'node:http';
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

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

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
        import { ToastProvider, useToast } from './src/components/ui/toast';
        const base = { memo_id: 'c1', created_at: '2026-11-14T03:16:00.000Z', sender_avatar_url: null, sender_runtime_type: null, created_by: 'ag', sender_name: '미르코', sender_type: 'agent' };
        const att = (url, name, content_type) => ({ url, name, content_type });
        const MESSAGES = [
          { ...base, id: 'm1', content: '그림 둘을 보냅니다.', attachments: [att('pic.png', '화면 그림.png', 'image/png'), att('pic2.png', '둘째 그림.png', 'image/png')] },
          { ...base, id: 'm2', content: 'JPEG 한 장.', attachments: [att('photo.jpg', 'photo.jpg', 'image/jpeg')] },
          { ...base, id: 'm3', content: '링크가 만료되는 그림.', attachments: [att('exp.png', 'expiring.png', 'image/png')] },
          { ...base, id: 'm4', content: '그림이 아닌 파일.', attachments: [att('bad.png', 'broken.png', 'image/png')] },
        ];
        function Toasts() { const { toasts } = useToast(); return React.createElement('ul', { id: 'toasts' }, toasts.map((t) => React.createElement('li', { key: t.id, 'data-type': t.type }, t.title))); }
        window.__mount = () => {
          window.__dashboardCtx = { currentMemberType: 'human', role: 'admin', currentTeamMemberId: 'me', projectId: 'p1' };
          createRoot(document.getElementById('root')).render(React.createElement(NextIntlClientProvider, { locale: 'ko', messages: ko, timeZone: 'Asia/Seoul' },
            React.createElement(ToastProvider, null,
              React.createElement('div', { id: 'list', style: { padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: '12px' }, className: 'bg-ds-background' },
                ...MESSAGES.map((m) => React.createElement(ChatBubble, { key: m.id, message: m, isMine: false, isGrouped: false, onOpenThread: () => {} })),
                React.createElement(Toasts, null)))));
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

type Counters = { sign: Record<string, number>; signQueries: string[]; bytes: Record<string, number>; /** the test makes the link the lightbox holds EXPIRE: its bytes are refused from then on and the next signing answers a fresh one */ expireOld: boolean };

/** a PNG of a given size made by the browser itself */
async function makePng(page: Page, w: number, h: number): Promise<Buffer> {
  const b64 = await page.evaluate(async ([w, h]) => {
    const c = document.createElement('canvas'); c.width = w!; c.height = h!; const g = c.getContext('2d')!; g.fillStyle = 'rgb(20,120,220)'; g.fillRect(0, 0, w!, h!);
    const blob: Blob = await new Promise((r) => c.toBlob((b) => r(b!), 'image/png'));
    const buf = new Uint8Array(await blob.arrayBuffer()); let s = ''; for (const x of buf) s += String.fromCharCode(x); return btoa(s);
  }, [w, h] as const);
  return Buffer.from(b64, 'base64');
}

/** a JPEG made by the browser itself (valid bytes without a codec of our own) */
async function makeJpeg(page: Page): Promise<Buffer> {
  const b64 = await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 16; c.height = 12; const g = c.getContext('2d')!; g.fillStyle = 'rgb(200,30,30)'; g.fillRect(0, 0, 16, 12);
    const blob: Blob = await new Promise((r) => c.toBlob((b) => r(b!), 'image/jpeg'));
    const buf = new Uint8Array(await blob.arrayBuffer()); let s = ''; for (const x of buf) s += String.fromCharCode(x); return btoa(s);
  });
  return Buffer.from(b64, 'base64');
}

async function open(page: Page, dark: boolean, opts: { noClipboard?: boolean; rejectWrite?: boolean; noCors?: boolean } = {}): Promise<{ counters: Counters; jpeg: Buffer }> {
  const { js, css } = await build();
  const counters: Counters = { sign: {}, signQueries: [], bytes: {}, expireOld: false };
  // the JPEG and the second PNG must exist before the servers answer: the browser makes them (valid bytes without a codec of our own) on a blank page
  await page.goto('about:blank');
  const jpeg = await makeJpeg(page);
  const png2 = await makePng(page, 2, 1); // (a second, different picture: 2 × 1)
  // TWO REAL local servers (loopback, the same address space → no private-network permission): the APP (page · signing road) and the BUCKET. They are different origins (`localhost` vs `127.0.0.1`), so the page may read
  // the bucket's bytes ONLY when its answer carries `access-control-allow-origin` for the app's origin — as the live bucket does (measured). A `route.fulfill` answer would not be CORS-checked by Chromium.
  let appOrigin = '';
  let bucketOrigin = '';
  const bucket = http.createServer((q, r) => {
    const url = new URL(q.url ?? '/', 'http://x');
    const cors: Record<string, string> = opts.noCors ? {} : { 'access-control-allow-origin': appOrigin };
    if (q.method === 'OPTIONS') { r.writeHead(204, { ...cors, 'access-control-allow-methods': 'GET' }); r.end(); return; }
    const name = url.pathname.slice('/img/'.length);
    counters.bytes[name] = (counters.bytes[name] ?? 0) + 1;
    if (name === 'exp.png' && counters.expireOld) { r.writeHead(403, cors); r.end('expired'); return; }
    if (name === 'bad.png') { r.writeHead(200, { ...cors, 'content-type': 'image/png' }); r.end('this is not a picture at all'); return; }
    if (name === 'photo.jpg') { r.writeHead(200, { ...cors, 'content-type': 'image/jpeg' }); r.end(jpeg); return; }
    r.writeHead(200, { ...cors, 'content-type': 'image/png' }); r.end(name === 'pic2.png' ? png2 : PNG);
  });
  const app = http.createServer((q, r) => {
    const url = new URL(q.url ?? '/', 'http://x');
    if (url.pathname === '/') { r.writeHead(200, { 'content-type': 'text/html' }); r.end(`<!doctype html><html lang="ko" class="${dark ? 'dark' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-ds-background"><div id="root"></div></body></html>`); return; }
    if (url.pathname === '/api/attachments/sign') {
      const p = url.searchParams.get('path') ?? '';
      counters.sign[p] = (counters.sign[p] ?? 0) + 1;
      counters.signQueries.push(url.search);
      // once the test has expired the link a view holds, the next signing of that picture answers a FRESH link
      const link = p === 'exp.png' && counters.expireOld ? 'img/exp-fresh.png' : `img/${p}`;
      r.writeHead(200, { 'content-type': 'application/json' }); r.end(JSON.stringify({ data: { url: `${bucketOrigin}/${link}` } })); return;
    }
    r.writeHead(200, { 'content-type': 'application/json' }); r.end(JSON.stringify({ data: [] }));
  });
  await new Promise<void>((resolve) => bucket.listen(0, '127.0.0.1', resolve));
  await new Promise<void>((resolve) => app.listen(0, 'localhost', resolve));
  appOrigin = `http://localhost:${(app.address() as { port: number }).port}`;
  bucketOrigin = `http://127.0.0.1:${(bucket.address() as { port: number }).port}`;
  page.on('close', () => { bucket.close(); app.close(); });
  if (opts.rejectWrite) await page.addInitScript(() => { navigator.clipboard.write = async () => { throw new DOMException('refused', 'NotAllowedError'); }; });
  if (opts.noClipboard) await page.addInitScript(() => { Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true }); });
  await page.goto(`${appOrigin}/`);
  await page.addScriptTag({ content: js });
  await page.evaluate(() => (window as unknown as { __mount: () => void }).__mount());
  await page.locator('#msg-m4').waitFor();
  await page.locator('#msg-m1 button[aria-label="화면 그림.png"]').waitFor(); // (the frame is a loading box until the picture is signed)
  return { counters, jpeg };
}

const clipboardTypes = (page: Page) => page.evaluate(async () => {
  const items = await navigator.clipboard.read();
  const out: Array<{ types: string[]; size: number; w: number; h: number }> = [];
  for (const it of items) {
    const t = it.types.includes('image/png') ? 'image/png' : it.types[0]!;
    const b = await it.getType(t); const bmp = await createImageBitmap(b);
    out.push({ types: [...it.types], size: b.size, w: bmp.width, h: bmp.height });
  }
  return out;
});
const lightboxOf = async (page: Page, row: string, alt: string) => {
  await page.locator(`#${row} button[aria-label="${alt}"]`).click();
  await page.locator('[data-modal-popup] a[href]').first().waitFor(); // (signed: the «open original» link shows)
  await page.waitForTimeout(300);
};
const toastTexts = (page: Page) => page.locator('#toasts li').allTextContents();

for (const dark of [false, true]) {
  test.describe(`picture actions ${dark ? 'dark' : 'light'}`, () => {
    test.use({ permissions: ['clipboard-read', 'clipboard-write'], viewport: { width: 1440, height: 900 } });

    test(`[SID:5073] lightbox «copy image» puts the ORIGINAL on the clipboard as image/png — a PNG as it is, a JPEG redrawn (${dark ? 'dark' : 'light'})`, async ({ page }) => {
      await open(page, dark);
      await lightboxOf(page, 'msg-m1', '화면 그림.png');
      await page.screenshot({ path: path.join(process.env.HOME ?? '', '.sprintable-shared', 'mirko', '5073', `lightbox-1440-${dark ? 'dark' : 'light'}.png`), clip: { x: 0, y: 0, width: 1440, height: 120 } });
      await page.getByRole('button', { name: '이미지 복사' }).click();
      await expect.poll(() => toastTexts(page)).toContain('그림을 복사했어요');
      const png = await clipboardTypes(page);
      expect(png.length).toBe(1);
      expect(png[0]!.types, 'the clipboard holds a picture (the platform re-encodes it: its size is not the file\'s)').toEqual(['image/png']);
      expect(png[0]!.w + 'x' + png[0]!.h).toBe('1x1');
      await page.keyboard.press('Escape');
      await lightboxOf(page, 'msg-m2', 'photo.jpg');
      await page.getByRole('button', { name: '이미지 복사' }).click();
      await expect.poll(async () => (await toastTexts(page)).filter((t) => t === '그림을 복사했어요').length).toBe(2);
      const jpg = await clipboardTypes(page);
      expect(jpg[0]!.types, 'a JPEG is written as PNG (the clipboard takes no JPEG)').toEqual(['image/png']);
      expect(jpg[0]!.w + 'x' + jpg[0]!.h, 'the redrawn picture keeps its size').toBe('16x12');
    });

    test(`[SID:5073] lightbox «download» saves a file under the picture's OWN name with the original bytes — no new tab (${dark ? 'dark' : 'light'})`, async ({ page, context }) => {
      await open(page, dark);
      await lightboxOf(page, 'msg-m1', '화면 그림.png');
      const pagesBefore = context.pages().length;
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '다운로드' }).click()]);
      expect(download.suggestedFilename(), 'the picture\'s own name').toBe('화면 그림.png');
      const saved = readFileSync((await download.path())!);
      expect(saved.equals(PNG), 'the bytes of the original').toBe(true);
      expect(context.pages().length, 'no new tab opened').toBe(pagesBefore);
      await expect.poll(() => toastTexts(page)).toContain('그림을 저장했어요');
    });

    test(`[SID:5073] an EXPIRED link: the bytes are refused (403) → one new signing → the copy and the save still work (${dark ? 'dark' : 'light'})`, async ({ page }) => {
      const { counters } = await open(page, dark);
      await lightboxOf(page, 'msg-m3', 'expiring.png');
      // the lightbox holds a signed link; it EXPIRES; the copy fetches it, is refused, signs AGAIN and gets the picture
      const before = counters.sign['exp.png']!;
      counters.expireOld = true; // (the 5 minutes are over: the link the lightbox holds is refused from now on)
      await page.getByRole('button', { name: '이미지 복사' }).click();
      await expect.poll(() => toastTexts(page)).toContain('그림을 복사했어요');
      expect(counters.sign['exp.png'], 'one more signing for the retry').toBe(before + 1);
      expect(counters.bytes['exp-fresh.png'], 'the bytes came from the fresh link').toBe(1);
      expect(counters.bytes['exp.png'], 'the OLD link was tried first (and refused)').toBe(1);
      expect((await clipboardTypes(page))[0]!.types).toEqual(['image/png']);
      // the SAVE of the same expired picture: refused once more → signs again → the file is the picture
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '다운로드' }).click()]);
      expect(download.suggestedFilename()).toBe('expiring.png');
      expect(readFileSync((await download.path())!).equals(PNG)).toBe(true);
      expect(counters.sign['exp.png'], 'the save signed once more').toBe(before + 2);
    });

    test(`[SID:5073] a right-click ON a picture of a message: the message menu leads with «이미지 복사» · «이미지 저장…»; on the text there are none (${dark ? 'dark' : 'light'})`, async ({ page }) => {
      await open(page, dark);
      await page.locator('#msg-m1 button[aria-label="화면 그림.png"]').click({ button: 'right' });
      const items = await page.locator('[role="menu"] [role="menuitem"]').allTextContents();
      expect(items.slice(0, 2), 'the picture\'s two items come first').toEqual(['이미지 복사', '이미지 저장…']);
      expect(items.length, 'the message\'s own items follow (reply · copy …)').toBeGreaterThan(3);
      await page.screenshot({ path: path.join(process.env.HOME ?? '', '.sprintable-shared', 'mirko', '5073', `row-menu-${dark ? 'dark' : 'light'}.png`) });
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: '이미지 저장…' }).click()]);
      expect(download.suggestedFilename()).toBe('화면 그림.png');
      expect(readFileSync((await download.path())!).equals(PNG)).toBe(true);
      // the same message, the right-click on its TEXT: no picture items
      await page.locator('#msg-m1').getByText('그림 둘을 보냅니다.').click({ button: 'right' });
      const textItems = await page.locator('[role="menu"] [role="menuitem"]').allTextContents();
      expect(textItems, 'no picture items on the text').not.toContain('이미지 복사');
      expect(textItems).not.toContain('이미지 저장…');
      await page.keyboard.press('Escape');
      // «이미지 복사» from the row menu: the clipboard holds that picture
      await page.locator('#msg-m2 button[aria-label="photo.jpg"]').click({ button: 'right' });
      await page.getByRole('menuitem', { name: '이미지 복사' }).click();
      await expect.poll(() => toastTexts(page)).toContain('그림을 복사했어요');
      expect((await clipboardTypes(page))[0]!.types).toEqual(['image/png']);
    });

    test(`[SID:5073] a right-click on the lightbox picture: its own menu with the two items (${dark ? 'dark' : 'light'})`, async ({ page }) => {
      await open(page, dark);
      await lightboxOf(page, 'msg-m1', '화면 그림.png');
      await page.locator('[data-modal-popup] .focus-inset').click({ button: 'right', position: { x: 300, y: 300 } });
      const menu = page.locator('[data-modal-popup] [role="menu"]');
      await menu.waitFor();
      expect(await menu.getByRole('menuitem').allTextContents()).toEqual(['이미지 복사', '이미지 저장…']);
      await page.screenshot({ path: path.join(process.env.HOME ?? '', '.sprintable-shared', 'mirko', '5073', `lightbox-menu-${dark ? 'dark' : 'light'}.png`) });
      const [download] = await Promise.all([page.waitForEvent('download'), menu.getByRole('menuitem', { name: '이미지 저장…' }).click()]);
      expect(download.suggestedFilename()).toBe('화면 그림.png');
    });

    test(`[SID:5073] a file that is not a picture says so in an easy sentence — never silent (${dark ? 'dark' : 'light'})`, async ({ page }) => {
      await open(page, dark);
      await lightboxOf(page, 'msg-m4', 'broken.png');
      await page.getByRole('button', { name: '이미지 복사' }).click();
      await expect.poll(() => toastTexts(page)).toContain('이 그림은 복사할 수 없는 형식이에요. 다운로드해서 쓰세요.');
      expect(await page.locator('#toasts li').first().getAttribute('data-type')).toBe('error');
    });
  });
}

test.describe('which picture · which room · which origin', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'], viewport: { width: 1000, height: 900 } });

  test('[SID:5073] a message with TWO pictures: the right-click acts on the picture pressed — the other one is never copied or saved · the signing names the room', async ({ page }) => {
    const { counters } = await open(page, false);
    await page.locator('#msg-m1 button[aria-label="둘째 그림.png"]').click({ button: 'right' });
    await page.getByRole('menuitem', { name: '이미지 복사' }).click();
    await expect.poll(() => toastTexts(page)).toContain('그림을 복사했어요');
    expect((await clipboardTypes(page))[0]!.w + 'x' + (await clipboardTypes(page))[0]!.h, 'the SECOND picture (2 × 1)').toBe('2x1');
    await page.locator('#msg-m1 button[aria-label="화면 그림.png"]').click({ button: 'right' });
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: '이미지 저장…' }).click()]);
    expect(download.suggestedFilename(), 'the FIRST picture\'s own name').toBe('화면 그림.png');
    expect(readFileSync((await download.path())!).equals(PNG), 'the first picture\'s bytes').toBe(true);
    expect(counters.signQueries.filter((q) => q.includes('path=pic2.png')).every((q) => q.includes('conversation_id=c1')), 'the signing names the room').toBe(true);
    expect(counters.signQueries.some((q) => q.includes('path=pic2.png')), 'the second picture was signed for the action').toBe(true);
  });

  test('[SID:5073] the bucket is ANOTHER origin: with its CORS answer the copy works; without it the page says so in an easy sentence (a link to it would only open the picture)', async ({ page }) => {
    await open(page, false);
    await lightboxOf(page, 'msg-m1', '화면 그림.png');
    await page.getByRole('button', { name: '이미지 복사' }).click();
    await expect.poll(() => toastTexts(page)).toContain('그림을 복사했어요');
  });

  test('[SID:5073] no CORS answer from the bucket → «그림을 받아오지 못했어요…» (never silent)', async ({ page }) => {
    await open(page, false, { noCors: true });
    await lightboxOf(page, 'msg-m1', '화면 그림.png');
    await page.getByRole('button', { name: '이미지 복사' }).click();
    await expect.poll(() => toastTexts(page)).toContain('그림을 받아오지 못했어요. 잠시 뒤 다시 해 주세요.');
  });

  test('[SID:5073] a clipboard that exists but REFUSES the picture → the «this window cannot copy» sentence', async ({ page }) => {
    await open(page, false, { rejectWrite: true });
    await lightboxOf(page, 'msg-m1', '화면 그림.png');
    await page.getByRole('button', { name: '이미지 복사' }).click();
    await expect.poll(() => toastTexts(page)).toContain('이 화면에서는 그림을 복사할 수 없어요. 다운로드해서 쓰세요.');
  });
});

test.describe('no clipboard in the window', () => {
  test.use({ viewport: { width: 1000, height: 900 } });
  test('[SID:5073] a window with no picture clipboard says so in an easy sentence and points at the download', async ({ page }) => {
    await open(page, false, { noClipboard: true });
    await lightboxOf(page, 'msg-m1', '화면 그림.png');
    await page.getByRole('button', { name: '이미지 복사' }).click();
    await expect.poll(() => toastTexts(page)).toContain('이 화면에서는 그림을 복사할 수 없어요. 다운로드해서 쓰세요.');
  });
});

for (const dark of [false, true]) {
  test.describe(`touch ${dark ? 'dark' : 'light'}`, () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
    test(`[SID:5073] 390 phone: the lightbox's new buttons are real 44 × 44 presses (${dark ? 'dark' : 'light'})`, async ({ page }) => {
      await open(page, dark);
      await lightboxOf(page, 'msg-m1', '화면 그림.png');
      await page.screenshot({ path: path.join(process.env.HOME ?? '', '.sprintable-shared', 'mirko', '5073', `lightbox-390-${dark ? 'dark' : 'light'}.png`), clip: { x: 0, y: 0, width: 390, height: 120 } });
      const boxes = await page.evaluate(() => Array.from(document.querySelectorAll('[data-modal-popup] button[aria-label], [data-modal-popup] a[href]')).map((el) => {
        const r = el.getBoundingClientRect(); const x = r.left + r.width / 2; const y = r.top + r.height / 2; const at = document.elementFromPoint(x, y);
        return { name: el.getAttribute('aria-label') ?? '', w: Math.round(r.width), h: Math.round(r.height), onTop: !!at && el.contains(at) };
      }));
      const mine = boxes.filter((b) => b.name === '이미지 복사' || b.name === '다운로드');
      expect(mine.map((b) => b.name), 'both buttons are on the screen').toEqual(['이미지 복사', '다운로드']);
      expect(mine.filter((b) => b.w < 44 || b.h < 44), 'a button under 44 × 44').toEqual([]);
      expect(mine.filter((b) => !b.onTop), 'a button covered by something else').toEqual([]);
      // the header still fits in 390: nothing sticks out of the screen
      const over = await page.evaluate(() => Array.from(document.querySelectorAll('[data-modal-popup] button, [data-modal-popup] a[href]')).filter((el) => el.getBoundingClientRect().right > window.innerWidth + 0.5).length);
      expect(over, 'a header part past the right edge').toBe(0);
    });
  });
}
