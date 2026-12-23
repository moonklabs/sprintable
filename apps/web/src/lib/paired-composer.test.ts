// story 5232 — one file sent as it is: what the person's X does at once, the numbers of the message box, and what a trouble is called.
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as pieces from './file-pieces';
import * as shrinkMod from './shrink-picture';
import { bodyWithFilesFit, FILES_PER_MESSAGE, fileTrouble, MESSAGE_BODY_CAP, sendPairedFile } from './paired-composer';

const file = new File(['x'], 'cat.heic');
const send = (signal: AbortSignal) => sendPairedFile('c1', file, { signal, onProgress: () => {} });
afterEach(() => { vi.restoreAllMocks(); });

const stored = { url: 'u', name: 'picture.jpg', content_type: 'image/jpeg', size: 1 }; // (what the story 5215 app answers for any file: its own name and kind)
const refused = () => new pieces.FileSendError('old_main');

describe('sendPairedFile', () => {
  it('⭐taken away before it begins: over at once and nothing is sent', async () => {
    const out = vi.spyOn(pieces, 'sendFile');
    const person = new AbortController(); person.abort();
    expect(await send(person.signal).catch((e: Error) => e.name)).toBe('AbortError'); expect(out).not.toHaveBeenCalled();
  });
  it('⭐sends the file itself (not a smaller copy), and the message says the person\'s own name and kind — not the ones the app answered', async () => {
    const out = vi.spyOn(pieces, 'sendFile').mockResolvedValue(stored); const { signal } = new AbortController();
    const shrink = vi.spyOn(shrinkMod, 'shrinkPicture');
    expect(await send(signal)).toEqual({ url: 'u', name: 'cat.heic', content_type: 'application/octet-stream', size: 1 });
    expect(await sendPairedFile('c1', new File(['x'], 'plan.pdf', { type: 'application/pdf' }), { signal, onProgress: () => {} })).toEqual({ url: 'u', name: 'plan.pdf', content_type: 'application/pdf', size: 1 });
    expect(out.mock.calls[0]!.slice(0, 2)).toEqual(['c1', file]); expect(shrink).not.toHaveBeenCalled();
  });

  it('⭐a file with no name is «file» in the preflight, in the query and in the message — the preflight is never short of what the message then holds', async () => {
    const fits = (n: number, names: string[]) => bodyWithFilesFit('a'.repeat(n), [], names);
    let lo = 0, hi = MESSAGE_BODY_CAP; while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (fits(mid, ['file'])) lo = mid; else hi = mid - 1; }
    expect([fits(lo, ['']), fits(lo + 1, ['']), fits(lo + 1, ['file'])]).toEqual([true, false, false]);
    vi.spyOn(pieces, 'sendFile').mockResolvedValue(stored); const { signal } = new AbortController();
    expect((await sendPairedFile('c1', new File(['x'], ''), { signal, onProgress: () => {} })).name).toBe('file');
  });
  it('⭐a name that would be cut through an emoji loses the whole letter, in the message as well', async () => {
    vi.spyOn(pieces, 'sendFile').mockResolvedValue(stored); const { signal } = new AbortController();
    const got = await sendPairedFile('c1', new File(['x'], `${'x'.repeat(254)}😀tail`), { signal, onProgress: () => {} });
    expect(got.name).toBe('x'.repeat(254));
  });
  it('⭐a name or a kind that is too long is cut to what the preflight counted, so the message that follows the upload still fits', async () => {
    vi.spyOn(pieces, 'sendFile').mockResolvedValue(stored); const { signal } = new AbortController();
    const got = await sendPairedFile('c1', new File(['x'], 'n'.repeat(5000), { type: `${'a'.repeat(200)}/${'b'.repeat(200)}` }), { signal, onProgress: () => {} });
    expect([got.name.length, got.content_type]).toEqual([255, 'application/octet-stream']);
  });

  describe('a main computer whose app is the old one (the pictures of story 5215 only) — the devices are updated one after the other, so this stays open', () => {
    it('⭐a small picture it refuses (it does not know the name) is asked again the old way, as it is, under the person\'s own name — not made smaller', async () => {
      const photo = new File([new Uint8Array(2000)], 'IMG_9.heic', { type: 'image/heic' });
      const out = vi.spyOn(pieces, 'sendFile').mockRejectedValueOnce(refused()).mockResolvedValueOnce(stored);
      const shrink = vi.spyOn(shrinkMod, 'shrinkPicture');
      expect(await sendPairedFile('c1', photo, { signal: new AbortController().signal, onProgress: () => {} })).toEqual({ url: 'u', name: 'IMG_9.heic', content_type: 'image/heic', size: 1 });
      expect([out.mock.calls.map((c) => [c[1], (c[2] as { plain?: boolean }).plain === true]), shrink.mock.calls.length]).toEqual([[[photo, false], [photo, true]], 0]);
    });
    it('⭐a picture over 750 KB it refuses is made small as before and goes the old way in that one try', async () => {
      const photo = new File([new Uint8Array(pieces.OLD_MAIN_FILE_MAX_BYTES + 1)], 'IMG_9.png', { type: 'image/png' }); const small = new File(['s'], 'IMG_9.jpg', { type: 'image/jpeg' });
      const out = vi.spyOn(pieces, 'sendFile').mockRejectedValueOnce(refused()).mockResolvedValueOnce(stored);
      const shrink = vi.spyOn(shrinkMod, 'shrinkPicture').mockResolvedValue(small);
      expect(await sendPairedFile('c1', photo, { signal: new AbortController().signal, onProgress: () => {} })).toEqual({ url: 'u', name: 'IMG_9.jpg', content_type: 'image/jpeg', size: 1 });
      expect([out.mock.calls.map((c) => [c[1], (c[2] as { plain?: boolean }).plain === true]), shrink.mock.calls[0]![1]]).toEqual([[[photo, false], [small, true]], pieces.OLD_MAIN_FILE_MAX_BYTES]);
    });
    it('⭐anything that is not a picture waits for the app\'s update, in those words, and is not made small', async () => {
      const out = vi.spyOn(pieces, 'sendFile').mockRejectedValue(refused()); const shrink = vi.spyOn(shrinkMod, 'shrinkPicture');
      const got = await sendPairedFile('c1', new File(['x'], 'plan.pdf', { type: 'application/pdf' }), { signal: new AbortController().signal, onProgress: () => {} }).catch((e: unknown) => e);
      expect(fileTrouble(got)).toBe('main_too_old'); expect(out).toHaveBeenCalledTimes(1); expect(shrink).not.toHaveBeenCalled();
    });
    it('a big picture this window cannot make small (a HEIC in a browser that cannot read it) waits for the update too', async () => {
      vi.spyOn(pieces, 'sendFile').mockRejectedValue(refused()); vi.spyOn(shrinkMod, 'shrinkPicture').mockRejectedValue(new shrinkMod.ShrinkError('decode'));
      const got = await sendPairedFile('c1', new File([new Uint8Array(pieces.OLD_MAIN_FILE_MAX_BYTES + 1)], 'a.heic', { type: 'image/heic' }), { signal: new AbortController().signal, onProgress: () => {} }).catch((e: unknown) => e);
      expect(fileTrouble(got)).toBe('main_too_old');
    });
    it('⭐taken away just after the first try was refused: over at once, no listener left waiting, nothing made small', async () => {
      const person = new AbortController();
      vi.spyOn(pieces, 'sendFile').mockImplementation(async () => { person.abort(); throw refused(); });
      const shrink = vi.spyOn(shrinkMod, 'shrinkPicture').mockReturnValue(new Promise(() => {}));
      const got = await sendPairedFile('c1', new File(['x'], 'a.png', { type: 'image/png' }), { signal: person.signal, onProgress: () => {} }).then(() => 'sent', (e: Error) => e.name);
      expect([got, shrink.mock.calls.length]).toEqual(['AbortError', 0]);
    });
    it('⭐taken away while the browser is still making it small, even one that never ends: over at once, and nothing more is sent', async () => {
      const out = vi.spyOn(pieces, 'sendFile').mockRejectedValue(refused()); vi.spyOn(shrinkMod, 'shrinkPicture').mockReturnValue(new Promise(() => {}));
      const person = new AbortController(); const going = sendPairedFile('c1', new File([new Uint8Array(pieces.OLD_MAIN_FILE_MAX_BYTES + 1)], 'a.png', { type: 'image/png' }), { signal: person.signal, onProgress: () => {} }).then(() => 'sent', (e: Error) => e.name);
      await new Promise((r) => { setTimeout(r, 0); }); person.abort();
      expect(await going).toBe('AbortError'); expect(out).toHaveBeenCalledTimes(1);
    });
  });
});

describe('the message box of a second computer', () => {
  it('⭐ten files, the main computer\'s own number, and the words still fit one request with ten long names', () => {
    expect(FILES_PER_MESSAGE).toBe(10);
    const names = Array.from({ length: FILES_PER_MESSAGE }, () => '가'.repeat(255));
    expect(bodyWithFilesFit('hello', [], names)).toBe(true);
    expect(bodyWithFilesFit('가'.repeat(MESSAGE_BODY_CAP), [], ['a.pdf'])).toBe(false);
  });
  it('⭐what the check lets through is a body that really fits: ten files at the worst the server can write (a long place, the longest kind, the longest name) at the edge of the words', () => {
    const names = Array.from({ length: FILES_PER_MESSAGE }, () => '가'.repeat(255));
    const id = '1'.repeat(36);
    let n = 0;
    while (bodyWithFilesFit('x'.repeat(n + 50), [id], names)) n += 50;
    const worst = names.map((name) => ({ url: `org/${id}/project/${id}/chat/${id}/${id}-${'a'.repeat(128)}`, name, content_type: `application/${'x'.repeat(243)}`, size: 104_857_600, width: 12_000, height: 12_000 }));
    const real = JSON.stringify({ content: 'x'.repeat(n), client_nonce: '1'.repeat(36), delivery_mode: 'after_turn', mentioned_ids: [id], attachments: worst });
    expect(new TextEncoder().encode(real).length).toBeLessThanOrEqual(MESSAGE_BODY_CAP);
    expect(n).toBeGreaterThan(40_000);
  });
  it('a trouble is the kind of the failure («old_main» that got out is the update words); anything else is «failed»', () => {
    for (const kind of ['too_large', 'main_too_old', 'empty', 'day_limit', 'failed'] as const) expect(fileTrouble(new pieces.FileSendError(kind))).toBe(kind);
    expect(fileTrouble(new pieces.FileSendError('old_main'))).toBe('main_too_old');
    expect(fileTrouble(new Error('x'))).toBe('failed');
  });
});
