// story 5215 — one picture made small, then sent: what the person's X does while it is being made small, and the name it keeps.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sendPairedPicture } from './paired-composer';
import * as pieces from './picture-pieces';
import * as shrink from './shrink-picture';

const file = new File(['x'], 'cat.heic');
const send = (signal: AbortSignal) => sendPairedPicture('c1', file, { signal, onProgress: () => {} });
afterEach(() => { vi.restoreAllMocks(); });

describe('sendPairedPicture', () => {
  it('⭐taken away while the browser is still making it small, even one that never ends: over at once, and nothing is sent', async () => {
    vi.spyOn(shrink, 'shrinkPicture').mockReturnValue(new Promise(() => {})); const out = vi.spyOn(pieces, 'sendPicture');
    const person = new AbortController(); const going = send(person.signal).then(() => 'sent', (e: Error) => e.name);
    await Promise.resolve(); person.abort();
    expect(await going).toBe('AbortError'); expect(out).not.toHaveBeenCalled();
    expect(await send(person.signal).catch((e: Error) => e.name)).toBe('AbortError'); expect(shrink.shrinkPicture).toHaveBeenCalledTimes(1);
  });
  it('sends the small one and keeps its name; what cannot be made small is said', async () => {
    const small = new File(['y'], 'cat.jpg'); vi.spyOn(shrink, 'shrinkPicture').mockResolvedValueOnce(small).mockRejectedValueOnce(new shrink.ShrinkError('decode'));
    const out = vi.spyOn(pieces, 'sendPicture').mockResolvedValue({ url: 'u', name: 'picture.jpg', content_type: 'image/jpeg', size: 1 }); const { signal } = new AbortController();
    expect(await send(signal)).toEqual({ url: 'u', name: 'cat.jpg', content_type: 'image/jpeg', size: 1 }); expect(out.mock.calls[0]!.slice(0, 2)).toEqual(['c1', small]);
    await expect(send(signal)).rejects.toBeInstanceOf(shrink.ShrinkError); expect(out).toHaveBeenCalledTimes(1);
  });
});
