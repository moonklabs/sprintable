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
export const PIECE_BYTES = 65_432;
export const FILE_MAX_BYTES = 100 * 1024 * 1024; // backend/app/services/paired_file.py FILE_MAX_BYTES = the main computer's own (HUMAN_ATTACHMENT_MAX_BYTES)
/**
 * What a main computer that still has the story 5215 app takes: pictures of at most 750 KB, by exactly the five query keys below (a piece it does not understand is refused without a word). The query is NOT widened for files
 * (the name and the kind of a file go with the message, not with its pieces), so an app of the old kind and one of the new kind are asked the same way; only the size differs. A file over this size that the old app refuses is told apart from
 * a failure (`old_main`) so the page can send a smaller copy of a picture, or say the app wants an update.
 */
export const OLD_MAIN_FILE_MAX_BYTES = 750 * 1024;
/** the waits when «later» names no time · how long one piece may go without an answer that counts before the file is given up (the count of a minute is waited out) */
const WAITS_MS: readonly number[] = [1000, 2000, 3000, 5000];
export const STUCK_MS = 90_000;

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
}

interface Answer { data?: { next?: unknown }; url?: unknown; name?: unknown; content_type?: unknown; size?: unknown; error?: { code?: unknown; next?: unknown; retry_after_ms?: unknown; retry_after_seconds?: unknown } }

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
    let n = 0; let laters = 0; let since = Date.now();
    onProgress?.(0);
    for (;;) {
      if (Date.now() - since > STUCK_MS) throw new FileSendError('failed');
      const where = new URLSearchParams({ upload, n: String(n), of: String(of), bytes: String(bytes.length), sum });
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
      if (res.status === 501 && code === 'main_too_old') throw new FileSendError('main_too_old');
      // (the first piece of a file the old app cannot take is REFUSED, without a word: not a failure of the road — told apart so the page can go the old way)
      if (n === 0 && bytes.length > OLD_MAIN_FILE_MAX_BYTES && res.status >= 400 && res.status < 500 && res.status !== 429 && !(res.status === 409 || res.status === 422)) throw new FileSendError('old_main');
      if (res.status === 413) throw new FileSendError('too_large');
      throw new FileSendError('failed');
    }
  };

  const stored = (await once()) ?? (await once());
  if (stored === null) throw new FileSendError('failed');
  return stored;
}
