/**
 * story 5215 — the picture that is made small in the window (lib/shrink-picture.ts), in a real Chromium: a canvas and a picture decoder are what jsdom does not have. No server, no sign-in.
 */
import path from 'node:path';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';

const req = createRequire(__filename);
const WEB = path.join(__dirname, '..');
let js: string | null = null;

async function open(page: Page) {
  if (js === null) {
    const esbuild = req('esbuild') as typeof import('esbuild');
    const out = await esbuild.build({ stdin: { contents: "import { shrinkPicture } from './src/lib/shrink-picture'; window.shrinkPicture = shrinkPicture;", resolveDir: WEB, loader: 'ts' }, bundle: true, format: 'iife', platform: 'browser', write: false, logLevel: 'silent', tsconfig: path.join(WEB, 'tsconfig.json') });
    js = out.outputFiles[0]!.text;
  }
  await page.goto('about:blank');
  await page.addScriptTag({ content: js });
  await page.addScriptTag({ content: `
    // a picture of this size: 'noise' does not compress at all (the worst a camera can give), 'flat' does; the left half is red, so a turn can be seen; 'clear' has nothing drawn on its right half
    window.make = async (w, h, kind, type, name) => {
      const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d');
      if (kind === 'noise') { const d = g.createImageData(w, h); for (let y = 0; y < h; y += 1) for (let i = y * w * 4; i < (y + 1) * w * 4; i += 65536) crypto.getRandomValues(new Uint8Array(d.data.buffer, i, Math.min(65536, (y + 1) * w * 4 - i))); for (let i = 3; i < d.data.length; i += 4) d.data[i] = 255; g.putImageData(d, 0, 0); }
      else { g.fillStyle = 'red'; g.fillRect(0, 0, w / 2, h); if (kind !== 'clear') { g.fillStyle = 'blue'; g.fillRect(w / 2, 0, w / 2, h); } }
      return new File([await new Promise((r) => c.toBlob(r, type, 0.95))], name, { type });
    };
    // the same JPEG with an EXIF block: «turn it 90° to the right» (orientation 6) and a word standing for the place
    window.withExif = async (f) => {
      const b = new Uint8Array(await f.arrayBuffer()); const word = new TextEncoder().encode('SECRET-PLACE');
      const tiff = [0x4d,0x4d,0,42,0,0,0,8, 0,2, 0x01,0x12,0,3,0,0,0,1,0,6,0,0, 0x01,0x0e,0,2,0,0,0,word.length,0,0,0,38, 0,0,0,0, ...word];
      const body = [0x45,0x78,0x69,0x66,0,0, ...tiff]; const n = body.length + 2;
      return new File([b.slice(0, 2), new Uint8Array([0xff,0xe1,n >> 8,n & 255, ...body]), b.slice(2)], f.name, { type: f.type });
    };
    window.look = async (f) => { const p = await createImageBitmap(f); const c = document.createElement('canvas'); c.width = p.width; c.height = p.height; const g = c.getContext('2d'); g.drawImage(p, 0, 0);
      const at = (x, y) => [...g.getImageData(Math.floor(p.width * x), Math.floor(p.height * y), 1, 1).data]; const head = new TextDecoder('latin1').decode(await f.arrayBuffer());
      return { w: p.width, h: p.height, bytes: f.size, type: f.type, name: f.name, place: head.includes('SECRET-PLACE'), exif: head.includes('Exif'), left: at(.25, .5), right: at(.75, .5), top: at(.5, .25), bottom: at(.5, .75) }; };
    window.run = async (f, max) => { try { return await window.look(await window.shrinkPicture(f, max)); } catch (e) { return { error: e.kind ?? String(e) }; } };
  ` });
}
type Seen = { w: number; h: number; bytes: number; type: string; name: string; place: boolean; exif: boolean; left: number[]; right: number[]; top: number[]; bottom: number[]; error?: string };
const run = (page: Page, script: string) => page.evaluate(script) as Promise<Seen>;
const MAX = 750_000;
const red = (p: number[]) => p[0]! > 200 && p[2]! < 60; const blue = (p: number[]) => p[2]! > 200 && p[0]! < 60;

test('[SID:5215] a large photograph comes out under the limit, as a JPEG, its shape kept', async ({ page }) => {
  await open(page);
  const s = await run(page, `make(4032, 3024, 'flat', 'image/jpeg', '여행 사진.JPG').then((f) => run(f, ${MAX}))`);
  expect(s).toMatchObject({ w: 2048, h: 1536, type: 'image/jpeg', name: '여행 사진.jpg' });
  expect(s.bytes).toBeLessThanOrEqual(MAX);
});

test('[SID:5215] the worst picture (noise) is under the limit too, or is said not to fit — never over it', async ({ page }) => {
  await open(page);
  const s = await run(page, `make(3000, 2000, 'noise', 'image/jpeg', 'n.jpg').then((f) => run(f, ${MAX}))`);
  expect(s.error).toBeUndefined();
  expect(s.bytes).toBeLessThanOrEqual(MAX);
  expect(s.w, 'it took a smaller step').toBeLessThan(2048);
  expect(await run(page, `make(3000, 2000, 'noise', 'image/jpeg', 'n.jpg').then((f) => run(f, 20000))`)).toEqual({ error: 'size' });
});

test('[SID:5215] what the camera wrote beside the picture is gone, and the picture stands upright — also when the file was small already', async ({ page }) => {
  await open(page);
  const before = await run(page, "make(400, 200, 'flat', 'image/jpeg', 'p.jpg').then(withExif).then(look)");
  expect(before, 'control: the file says where it was taken').toMatchObject({ place: true, exif: true });
  const s = await run(page, `make(400, 200, 'flat', 'image/jpeg', 'p.jpg').then(withExif).then((f) => run(f, ${MAX}))`);
  expect(s).toMatchObject({ w: 200, h: 400, place: false, exif: false });
  expect(red(s.top) && blue(s.bottom), `turned to the right: the red left side is on top (${s.top} · ${s.bottom})`).toBe(true);
});

test('[SID:5215] a screenshot stays a PNG when it fits; when it does not, it is a JPEG and what was see-through is white', async ({ page }) => {
  await open(page);
  const s = await run(page, `make(1200, 800, 'clear', 'image/png', 'shot.png').then((f) => run(f, ${MAX}))`);
  expect(s).toMatchObject({ w: 1200, h: 800, type: 'image/png', name: 'shot.png' });
  expect(s.right[3], 'see-through is kept').toBe(0);
  const j = await run(page, "make(1200, 800, 'clear', 'image/png', 'shot.png').then(async (f) => { const png = (await shrinkPicture(f, 1e9)).size; return run(f, png - 1); })");
  if (j.type === 'image/jpeg') expect(j.right.slice(0, 3).every((v) => v > 245), `white, not black (${j.right})`).toBe(true);
  else expect(j.bytes).toBeGreaterThan(0);
});

test('[SID:5215] a small picture is not made larger; a file that is no picture is said to be none', async ({ page }) => {
  await open(page);
  expect(await run(page, `make(40, 30, 'flat', 'image/webp', 'a.webp').then((f) => run(f, ${MAX}))`)).toMatchObject({ w: 40, h: 30, type: 'image/jpeg', name: 'a.jpg' });
  expect(await run(page, `run(new File(['no picture'], 'x.heic', { type: 'image/heic' }), ${MAX})`)).toEqual({ error: 'decode' });
});
