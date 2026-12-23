// story 5232 — one file sent as it is: what the person's X does at once, the numbers of the message box, and what a trouble is called.
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as pieces from './file-pieces';
import { bodyWithFilesFit, FILES_PER_MESSAGE, fileTrouble, MESSAGE_BODY_CAP, sendPairedFile } from './paired-composer';

const file = new File(['x'], 'cat.heic');
const send = (signal: AbortSignal) => sendPairedFile('c1', file, { signal, onProgress: () => {} });
afterEach(() => { vi.restoreAllMocks(); });

describe('sendPairedFile', () => {
  it('⭐taken away before it begins: over at once and nothing is sent', async () => {
    const out = vi.spyOn(pieces, 'sendFile');
    const person = new AbortController(); person.abort();
    expect(await send(person.signal).catch((e: Error) => e.name)).toBe('AbortError'); expect(out).not.toHaveBeenCalled();
  });
  it('sends the file itself (not a smaller copy) and keeps what the main computer stored for it', async () => {
    const out = vi.spyOn(pieces, 'sendFile').mockResolvedValue({ url: 'u', name: 'cat.heic', content_type: 'image/heic', size: 1 }); const { signal } = new AbortController();
    expect(await send(signal)).toEqual({ url: 'u', name: 'cat.heic', content_type: 'image/heic', size: 1 });
    expect(out.mock.calls[0]!.slice(0, 2)).toEqual(['c1', file]);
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
  it('a trouble is the kind of the failure; anything else is «failed»', () => {
    for (const kind of ['too_large', 'main_too_old', 'empty', 'day_limit', 'failed'] as const) expect(fileTrouble(new pieces.FileSendError(kind))).toBe(kind);
    expect(fileTrouble(new Error('x'))).toBe('failed');
  });
});
