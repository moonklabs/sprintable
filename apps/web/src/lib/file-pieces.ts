/**
 * story 5232 (5215 for pictures) — one FILE sent from a second computer: in pieces of 65,432 bytes, one after the other (contract «5215 둘째 맥 사진 보내기 계약» §1 · §3, widened to any file by story 5232). The main computer's app
 * puts them together, checks the sum and uploads the file once; the answer of the LAST piece is that upload's answer. A piece is never sent before the one in front of it was answered, so a message written meanwhile goes out between two of them.
 * The file goes AS IT IS (nothing is drawn again or made smaller), with its own name and kind: the rule of the main computer — any kind, up to 100MB.
 *
 * What a piece is answered:
 *   200 `{"data":{"next":n}}`                       the next one (also when this one came twice)
 *   200 `{"url","name","content_type","size"}`     the whole file is stored
 *   409 `piece_expected` + `next`                   go on from that number
 *   409 `piece_mismatch` · 422 `sum_mismatch`       what was gathered is thrown away: the whole file once more, under a new number, ONE time
 *   503 `later` (+ `retry_after_ms`)                not a failure: the same piece again after that time
 *   429 + `retry_after_seconds`                     the server's count of uploads (30 a minute · 500 a day): up to a minute is waited out like «later»; longer = the day's count, said at once
 *   501 `main_too_old`                              the main computer's app does not know files yet
 *   anything else                                   the file was not taken
 */
import { ATTACHMENT_MAX_BYTES } from './attachment-limit';
export const PIECE_BYTES = 65_432;
export const FILE_MAX_BYTES = ATTACHMENT_MAX_BYTES; // backend/app/services/paired_file.py FILE_MAX_BYTES = the main computer's own (HUMAN_ATTACHMENT_MAX_BYTES)
/**
 * What a main computer that still has the story 5215 app takes: pictures of at most 750 KB, by exactly the five query keys `upload,n,of,bytes,sum`; a piece with another key (our `name`) or a bigger whole is refused without a word, and this computer's
 * own app then tells the page 501 `main_too_old`. The page tells that apart from a failure (`old_main`) so it can ask again the old way (`plain`: the five keys, a picture made small when it is over this size) or say the app wants an update.
 * A newer main computer takes the person's file name as a sixth, optional key: the stored name — and with it what the main computer's browser makes of the file when it opens it — is the one the person chose, as for a file the main computer itself uploads.
 */
export const OLD_MAIN_FILE_MAX_BYTES = 750 * 1024;
/** a name is cut at the server's own name length (backend/app/services/paired_file.py shown_name) */
export const NAME_MAX_CHARS = 255;
/** what a file with no name is called: in the query, in the preflight of the message and in the message — one word in all three */
export const NO_NAME = 'file';
/** a name cut to at most `max` UTF-16 units (what the main computer and the server count), never through a pair that makes one letter (an emoji): a cut that would split it drops the whole letter */
export function cutName(name: string, max: number = NAME_MAX_CHARS): string {
  if (name.length <= max) return name;
  const last = name.charCodeAt(max - 1);
  return name.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}
/** the waits when «later» names no time · how long one piece may go without an answer that counts before the file is given up (the count of a minute is waited out) */
const WAITS_MS: readonly number[] = [1000, 2000, 3000, 5000];
export const STUCK_MS = 90_000;
/** the main computer answers the last piece «later» + `uploading` while it is still handing the whole file to its web (a file of 100 MB takes minutes): that is progress, and it does not run out STUCK_MS — but only for this long, so a computer that says it for ever still ends */
export const UPLOADING_MAX_MS = 6 * 60_000;

export class FileSendError extends Error {
  constructor(readonly kind: 'too_large' | 'main_too_old' | 'old_main' | 'empty' | 'day_limit' | 'failed') {
    super(kind);
    this.name = 'FileSendError';
  }
}

export interface StoredFile { url: string; name: string; content_type: string; size: number }

export interface FileSendOptions {
  /** the person took the file away: the piece on its way is cut, nothing more goes out */
  signal: AbortSignal;
  /** the part of the file the main computer said it has, 0…1 */
  onProgress?: (part: number) => void;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** ask the way the story 5215 app takes: the five keys, no name (after a main computer of that kind said `main_too_old` to the name) */
  plain?: boolean;
}

interface Answer { data?: { next?: unknown }; url?: unknown; name?: unknown; content_type?: unknown; size?: unknown; error?: { code?: unknown; next?: unknown; retry_after_ms?: unknown; retry_after_seconds?: unknown; uploading?: unknown } }

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    const onAbort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

const count = (v: unknown, below: number): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < below ? v : null);

export async function sendFile(conversationId: string, file: File, options: FileSendOptions): Promise<StoredFile> {
  const { signal, onProgress } = options;
  const ask = options.fetch ?? ((url: string, init: RequestInit) => window.fetch(url, init));
  if (file.size === 0) throw new FileSendError('empty');
  if (file.size > FILE_MAX_BYTES) throw new FileSendError('too_large');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sum = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const of = Math.ceil(bytes.length / PIECE_BYTES);
  signal.throwIfAborted();

  /** the whole file under one number; null = the main computer threw away what it had gathered */
  const once = async (): Promise<StoredFile | null> => {
    const upload = crypto.randomUUID();
    let n = 0; let laters = 0; let since = Date.now(); let uploadingSince: number | null = null;
    onProgress?.(0);
    for (;;) {
      if (Date.now() - since > STUCK_MS) throw new FileSendError('failed');
      const where = new URLSearchParams({ upload, n: String(n), of: String(of), bytes: String(bytes.length), sum, ...(options.plain ? {} : { name: cutName(file.name || NO_NAME) }) });
      // (a piece nobody ever answers ends too: what is left of STUCK_MS is its time)
      const cut = new AbortController();
      const onAbort = () => cut.abort(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      const late = setTimeout(() => cut.abort(new FileSendError('failed')), Math.max(0, STUCK_MS - (Date.now() - since)));
      let res: Response; let said: Answer | null;
      try {
        // (the road keeps the name it had in story 5215 — `picture-pieces`: renaming it would cut every main computer that already knows it, for a word)
        res = await ask(`/api/conversations/${encodeURIComponent(conversationId)}/picture-pieces?${where.toString()}`, {
          method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: bytes.slice(n * PIECE_BYTES, (n + 1) * PIECE_BYTES), signal: cut.signal,
        });
        said = (await res.json().catch(() => null)) as Answer | null;
        cut.signal.throwIfAborted();
      } finally { clearTimeout(late); signal.removeEventListener('abort', onAbort); }
      const code = said?.error?.code;
      if (res.ok) {
        if (typeof said?.url === 'string' && typeof said.name === 'string' && typeof said.content_type === 'string' && typeof said.size === 'number') {
          onProgress?.(1);
          return { url: said.url, name: said.name, content_type: said.content_type, size: said.size };
        }
        const next = count(said?.data?.next, of);
        if (next === null || next <= n) throw new FileSendError('failed'); // (an answer that leads nowhere would be asked for ever)
        n = next; laters = 0; since = Date.now();
        onProgress?.(n / of);
        continue;
      }
      if (res.status === 503 && code === 'later') {
        const named = said?.error?.retry_after_ms;
        // the whole file is on its way to the web: that is the main computer working, not a piece nobody answers (but only up to UPLOADING_MAX_MS from the first such answer)
        if (said?.error?.uploading === true) { uploadingSince ??= Date.now(); if (Date.now() - uploadingSince <= UPLOADING_MAX_MS) since = Date.now(); }
        await wait(typeof named === 'number' && named >= 0 ? Math.min(named, 60_000) : WAITS_MS[Math.min(laters, WAITS_MS.length - 1)]!, signal);
        laters += 1;
        continue;
      }
      if (res.status === 429) {
        const seconds = said?.error?.retry_after_seconds;
        if (typeof seconds !== 'number' || !(seconds >= 0)) throw new FileSendError('failed');
        if (seconds > 61) throw new FileSendError('day_limit');
        await wait(seconds * 1000, signal);
        continue;
      }
      if (res.status === 409 && code === 'piece_expected') {
        const next = count(said?.error?.next, of);
        if (next === null || next === n) throw new FileSendError('failed');
        n = next; // (`since` stays: two sides that never agree end after STUCK_MS)
        onProgress?.(n / of);
        continue;
      }
      if ((res.status === 409 && code === 'piece_mismatch') || (res.status === 422 && code === 'sum_mismatch')) return null;
      // (a main computer's app that refuses a piece is told to the page by this computer's own app as 501 `main_too_old`; asked with the name, that may be only the name — the page then asks the old way once)
      if (res.status === 501 && code === 'main_too_old') throw new FileSendError(options.plain ? 'main_too_old' : 'old_main');
      if (res.status === 413) throw new FileSendError('too_large');
      throw new FileSendError('failed');
    }
  };

  const stored = (await once()) ?? (await once());
  if (stored === null) throw new FileSendError('failed');
  return stored;
}
