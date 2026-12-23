/**
 * story 5232 C — a file of a room, received on a second computer or a phone: the PAGE asks the main computer for it in pieces of its ORIGINAL bytes (`…/attachments/{i}/content?piece=n`, 700 KiB each)
 * and hands each piece to the SAVER of the app it runs in (the app writes it to disk, checks the sha256 of the whole, and opens it only when the person asks — the page never holds the file and never draws it).
 * This file is the order of things and the checks on every answer; it knows nothing of the app (the saver is given) and draws nothing.
 *
 * What it refuses, and says as one word (`why`), so a screen never has to guess:
 *  · `not_available` — the answer has no `piece` in it (an older main computer or server answers its old small picture or a name only: the screen keeps its line «on the main computer»);
 *  · `too_large`     — the main computer says the file is over its own 100 MB;
 *  · `failed`        — a piece did not come, or came in another shape than the first one promised (name · kind · size · count · place · length of the bytes);
 *  · `bad_sum`       — the app says the joined file is not the one the server made the sum of (it has already deleted the file).
 */
import { FILE_MAX_BYTES, PIECE_BYTES, type PieceAnswer, type ReceivedFile, type Result, type Saver } from './attachment-pieces-contract';

export { FILE_MAX_BYTES, PIECE_BYTES };
export type { PieceAnswer, ReceivedFile, Result, Saver };

type Fetch = (url: string, init?: { signal?: AbortSignal }) => Promise<Response>;

const HEX64 = /^[0-9a-f]{64}$/;
const MAX_LETTERS = Math.ceil(PIECE_BYTES / 3) * 4;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

function bytesOf(letters: string): Uint8Array | null {
  if (letters.length % 4 !== 0 || !BASE64.test(letters)) return null;
  try {
    const s = atob(letters); const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i); // (a plain loop: `Uint8Array.from(…, callback)` took 22 ms for one piece, this 0.7 ms — a file is 147 of them)
    return out;
  } catch { return null; }
}

export function pieceUrl(conversationId: string, messageId: string, index: number, n: number): string {
  return `/api/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/attachments/${index}/content?piece=${n}`;
}

async function ask(fetchIt: Fetch, url: string, signal: AbortSignal | undefined): Promise<{ answer: unknown } | { why: 'failed' }> {
  let res: Response;
  try { res = await fetchIt(url, { signal }); } catch { return { why: 'failed' }; }
  if (!res.ok) return { why: 'failed' };
  try { return { answer: await res.json() }; } catch { return { why: 'failed' }; }
}

/** the length the n-th piece of a file of `size` bytes must have */
export function pieceLength(size: number, n: number): number { return Math.min(PIECE_BYTES, size - n * PIECE_BYTES); }

export async function receiveFile(o: { fetchIt: Fetch; conversationId: string; messageId: string; index: number; saver: Saver; id: string; signal?: AbortSignal; onProgress?: (done: number, of: number) => void }): Promise<Result> {
  const { fetchIt, conversationId, messageId, index, saver, id, signal, onProgress } = o;
  let first: PieceAnswer | null = null;
  let begun = false;
  const stop = async (why: 'failed' | 'not_available' | 'too_large'): Promise<Result> => {
    if (begun) { try { await saver.abort(id); } catch { /* the app drops what it holds on its own after a while */ } }
    return { ok: false, why };
  };
  try {
    for (let n = 0; first === null || n < first.of; n++) {
      if (signal?.aborted) return await stop('failed');
      const got = await ask(fetchIt, pieceUrl(conversationId, messageId, index, n), signal);
      if ('why' in got) return await stop('failed');
      const a = got.answer as Record<string, unknown> | null;
      if (a === null || typeof a !== 'object') return await stop('failed');
      if (n === 0) {
        if (a.kind === 'meta' && a.reason === 'too_large' && Number.isSafeInteger(a.size) && (a.size as number) > FILE_MAX_BYTES) return await stop('too_large'); // (only the main computer's own 100 MB cap counts: an older server says `too_large` for its picture cap at a size far below it → its old line)
        if (a.kind !== 'piece') return await stop('not_available'); // (an old main computer or server: the old answer comes back with no `piece`)
      } else if (a.kind !== 'piece') return await stop('failed');
      const { name, content_type: contentType, size, of, sum } = a as { name?: unknown; content_type?: unknown; size?: unknown; of?: unknown; sum?: unknown };
      if (typeof name !== 'string' || typeof contentType !== 'string' || !Number.isSafeInteger(size) || (size as number) < 0 || (size as number) > FILE_MAX_BYTES || !Number.isSafeInteger(of) || (of as number) < 1 || a.n !== n) return await stop('failed');
      if (n === 0) {
        if (typeof sum !== 'string' || !HEX64.test(sum) || of !== Math.max(1, Math.ceil((size as number) / PIECE_BYTES))) return await stop('failed');
        first = { name, contentType, size: size as number, of: of as number, sum };
        begun = true; // (before the call: a `begin` that stages a file and then throws must still be told to drop it)
        await saver.begin(id, { ...first });
      } else if (first === null || name !== first.name || contentType !== first.contentType || size !== first.size || of !== first.of || (sum !== null && sum !== undefined)) return await stop('failed');
      const bytes = typeof a.data_base64 === 'string' && a.data_base64.length <= MAX_LETTERS ? bytesOf(a.data_base64) : null; // (the letters are measured before they are decoded: a hostile answer cannot make the page decode a huge one)
      if (bytes === null || first === null || bytes.length !== pieceLength(first.size, n)) return await stop('failed');
      await saver.piece(id, n, bytes);
      onProgress?.(n + 1, first.of);
    }
    if (first === null || signal?.aborted) return await stop('failed');
    const done = await saver.finish(id);
    if (done.ok && signal?.aborted) return await stop('failed'); // (the person left while the app was finishing: what it holds is dropped, not left behind)
    if (!done.ok) return done.why === 'bad_sum' ? { ok: false, why: 'bad_sum' } : await stop('failed'); // (`bad_sum`: the app has already deleted it; any other failed finish: the app is told to drop what it may still hold)
    return { ok: true, id, name: first.name, contentType: first.contentType, size: first.size, openable: done.openable };
  } catch {
    return await stop('failed');
  }
}
