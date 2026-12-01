// @vitest-environment jsdom
//
// story 5073 — copy / save a chat picture from its ORIGINAL. What the browser really does with these (a cross-origin `download` is ignored · the clipboard takes image/png only · CORS on the
// bucket) is measured in real Chromium in `e2e/chat-image-actions.5073.layout.spec.ts`; here the logic around it is pinned: the retry with a new signing, the conversion, the errors, the file name.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { blobToPng, copyImageToClipboard, fetchImageBlob, ImageActionError, imageFileName, saveImageAsFile, signAttachmentUrl } from './chat-image-actions';

vi.mock('@/lib/db/client', () => ({ fetchWithAuth: (url: string) => fetch(url) }));

const png = () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
const jpeg = () => new Blob([new Uint8Array([255, 216, 255])], { type: 'image/jpeg' });
const ok = (blob: Blob) => ({ ok: true, status: 200, blob: async () => blob });
const signed = (url: string) => ({ ok: true, status: 200, json: async () => ({ data: { url } }) });

class FakeClipboardItem { constructor(readonly items: Record<string, Blob | Promise<Blob>>) {} }

beforeEach(() => {
  vi.stubGlobal('ClipboardItem', FakeClipboardItem);
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 2, height: 2, close: () => {} })));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('imageFileName', () => {
  it('the attachment\'s own name wins; a name with no extension gets one from the type; with no name the stored link\'s last part loses the upload id prefix', () => {
    expect(imageFileName('화면 그림.png', 'org/o/chat/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee-x.png', 'image/png')).toBe('화면 그림.png');
    expect(imageFileName('screenshot', 'x', 'image/jpeg')).toBe('screenshot.jpg');
    expect(imageFileName(undefined, 'org/o/chat/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee-shot.png', 'image/png')).toBe('shot.png');
    expect(imageFileName('', 'https://h/b/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee-a%20b.webp?X-Goog=1', 'image/webp')).toBe('a b.webp');
  });
});

describe('blobToPng', () => {
  it('a PNG that reads as a picture passes through as the SAME bytes (no canvas)', async () => {
    const b = png();
    expect(await blobToPng(b)).toBe(b);
  });
  it('a file that cannot be read as a picture fails with «decode» — even when it says it is a PNG', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new Error('cannot decode'); }));
    await expect(blobToPng(png())).rejects.toMatchObject({ kind: 'decode' });
    await expect(blobToPng(jpeg())).rejects.toMatchObject({ kind: 'decode' });
  });
  it('the decoded picture is let go (bitmap.close) on every road out — a failed draw too', async () => {
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 2, height: 2, close })));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    await expect(blobToPng(jpeg())).rejects.toMatchObject({ kind: 'decode' });
    expect(close).toHaveBeenCalledTimes(1);
    await blobToPng(png());
    expect(close).toHaveBeenCalledTimes(2);
  });
  it('a JPEG is redrawn on a canvas and comes out as image/png', async () => {
    const out = new Blob([new Uint8Array([1])], { type: 'image/png' });
    const draw = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: draw } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb, type) => { expect(type).toBe('image/png'); cb(out); });
    expect(await blobToPng(jpeg())).toBe(out);
    expect(draw).toHaveBeenCalledTimes(1);
  });
});

describe('fetchImageBlob — a signed link lives 5 minutes', () => {
  it('the link the screen holds is used first; when its bytes are refused it signs ONCE more and gets the picture from the new link', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      calls.push(String(input));
      if (String(input).startsWith('/api/attachments/sign')) return signed('https://bucket/new');
      if (input === 'https://bucket/old') return { ok: false, status: 403, blob: async () => new Blob() };
      return ok(png());
    }));
    const blob = await fetchImageBlob('att.png', { conversationId: 'c1' }, 'https://bucket/old');
    expect(blob.type).toBe('image/png');
    expect(calls).toEqual(['https://bucket/old', '/api/attachments/sign?path=att.png&conversation_id=c1', 'https://bucket/new']);
  });
  it('with no link in hand it signs first (one request for the sign, one for the bytes)', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string) => { calls.push(String(input)); return String(input).startsWith('/api/attachments/sign') ? signed('https://bucket/x') : ok(png()); }));
    await fetchImageBlob('att.png', { storyId: 's1' });
    expect(calls).toEqual(['/api/attachments/sign?path=att.png&story_id=s1', 'https://bucket/x']);
  });
  it('a body that fails AFTER the headers (the stream resets) is a failed fetch too — it takes the same one re-signing', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      calls.push(String(input));
      if (String(input).startsWith('/api/attachments/sign')) return signed('https://bucket/new');
      if (input === 'https://bucket/old') return { ok: true, status: 200, blob: async () => { throw new TypeError('network reset'); } };
      return ok(png());
    }));
    const blob = await fetchImageBlob('att.png', { conversationId: 'c1' }, 'https://bucket/old');
    expect(blob.type).toBe('image/png');
    expect(calls).toEqual(['https://bucket/old', '/api/attachments/sign?path=att.png&conversation_id=c1', 'https://bucket/new']);
  });
  it('a fresh link that is refused too gives up with «fetch» (no loop) · a refused signing is «sign»', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string) => (String(input).startsWith('/api/attachments/sign') ? signed('https://bucket/n') : { ok: false, status: 403, blob: async () => new Blob() })));
    await expect(fetchImageBlob('a.png', { conversationId: 'c' }, 'https://bucket/o')).rejects.toMatchObject({ kind: 'fetch' });
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 403, json: async () => ({}) })));
    await expect(signAttachmentUrl('a.png', { conversationId: 'c' })).rejects.toMatchObject({ kind: 'sign' });
  });
});

describe('copyImageToClipboard', () => {
  it('writes ONE clipboard item of type image/png (made at once with a promise of the picture)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok(png())));
    const written: FakeClipboardItem[] = [];
    vi.stubGlobal('navigator', { clipboard: { write: vi.fn(async (items: FakeClipboardItem[]) => { written.push(...items); await Promise.all(Object.values(items[0]!.items)); }) } });
    await copyImageToClipboard('a.png', { conversationId: 'c' }, 'https://bucket/k');
    expect(written).toHaveLength(1);
    expect(Object.keys(written[0]!.items)).toEqual(['image/png']);
    expect(await written[0]!.items['image/png']).toBeInstanceOf(Blob);
  });
  it('a window with no clipboard that takes a picture says «clipboard»', async () => {
    vi.stubGlobal('navigator', { clipboard: undefined });
    await expect(copyImageToClipboard('a.png', { conversationId: 'c' })).rejects.toMatchObject({ kind: 'clipboard' });
  });
  it('a file that is not a picture says «decode» (the error of the picture, not «clipboard»)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok(png())));
    vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new Error('nope'); }));
    vi.stubGlobal('navigator', { clipboard: { write: vi.fn(async (items: FakeClipboardItem[]) => { await Promise.all(Object.values(items[0]!.items)); }) } });
    const err = await copyImageToClipboard('a.png', { conversationId: 'c' }, 'https://bucket/k').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ImageActionError);
    expect((err as ImageActionError).kind).toBe('decode');
  });
});

describe('saveImageAsFile', () => {
  it('downloads the bytes from a local blob under the picture\'s own name (a link to another origin would only open the picture)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok(png())));
    const created = vi.fn(() => 'blob:local');
    const revoked = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: created, revokeObjectURL: revoked }));
    const clicked: Array<{ href: string; download: string }> = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clicked.push({ href: this.href, download: this.download }); });
    const name = await saveImageAsFile('a.png', { conversationId: 'c' }, '화면 그림.png', 'https://bucket/k');
    expect(name).toBe('화면 그림.png');
    expect(clicked).toEqual([{ href: 'blob:local', download: '화면 그림.png' }]);
    expect(created).toHaveBeenCalledTimes(1);
  });
});
