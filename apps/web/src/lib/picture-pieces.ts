/**
 * story 5215 — one picture sent from a second computer: in pieces of 65,432 bytes, one after the other (contract «5215 둘째 맥 사진 보내기 계약» §1 · §3). The main computer's app puts them together, checks the sum and
 * uploads the picture once; the answer of the LAST piece is that upload's answer. A piece is never sent before the one in front of it was answered, so a message written meanwhile goes out between two of them.
 *
 * What a piece is answered:
 *   200 `{"data":{"next":n}}`                       the next one (also when this one came twice)
 *   200 `{"url","name","content_type","size"}`     the whole picture is stored
 *   409 `piece_expected` + `next`                   go on from that number
 *   409 `piece_mismatch` · 422 `sum_mismatch`       what was gathered is thrown away: the whole picture once more, under a new number, ONE time
 *   503 `later` (+ `retry_after_ms`)                not a failure: the same piece again after that time
 *   429 + `retry_after_seconds`                     the server's count of pictures (30 a minute · 500 a day): up to a minute is waited out like «later»; longer = the day's count, said at once
 *   501 `main_too_old`                              the main computer's app does not know pictures yet
 *   anything else                                   the picture was not taken
 */
export const PIECE_BYTES = 65_432;
export const PICTURE_MAX_BYTES = 750 * 1024; // backend/app/services/paired_picture.py PICTURE_MAX_BYTES
/** the waits when «later» names no time · how long one piece may go without an answer that counts before the picture is given up (the count of a minute is waited out) */
const WAITS_MS: readonly number[] = [1000, 2000, 3000, 5000];
export const STUCK_MS = 90_000;

export class PictureSendError extends Error {
  constructor(readonly kind: 'too_large' | 'main_too_old' | 'not_a_picture' | 'day_limit' | 'failed') {
    super(kind);
    this.name = 'PictureSendError';
  }
}

export interface StoredPicture { url: string; name: string; content_type: string; size: number }

export interface PictureSendOptions {
  /** the person took the picture away: the piece on its way is cut, nothing more goes out */
  signal: AbortSignal;
  /** the part of the picture the main computer said it has, 0…1 */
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

export async function sendPicture(conversationId: string, file: File, options: PictureSendOptions): Promise<StoredPicture> {
  const { signal, onProgress } = options;
  const ask = options.fetch ?? ((url: string, init: RequestInit) => window.fetch(url, init));
  if (file.size === 0) throw new PictureSendError('not_a_picture');
  if (file.size > PICTURE_MAX_BYTES) throw new PictureSendError('too_large');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sum = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const of = Math.ceil(bytes.length / PIECE_BYTES);
  signal.throwIfAborted();

  /** the whole picture under one number; null = the main computer threw away what it had gathered */
  const once = async (): Promise<StoredPicture | null> => {
    const upload = crypto.randomUUID();
    let n = 0; let laters = 0; let since = Date.now();
    onProgress?.(0);
    for (;;) {
      if (Date.now() - since > STUCK_MS) throw new PictureSendError('failed');
      const where = new URLSearchParams({ upload, n: String(n), of: String(of), bytes: String(bytes.length), sum });
      // (a piece nobody ever answers ends too: what is left of STUCK_MS is its time)
      const cut = new AbortController();
      const onAbort = () => cut.abort(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      const late = setTimeout(() => cut.abort(new PictureSendError('failed')), Math.max(0, STUCK_MS - (Date.now() - since)));
      let res: Response; let said: Answer | null;
      try {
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
        if (next === null || next <= n) throw new PictureSendError('failed'); // (an answer that leads nowhere would be asked for ever)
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
        if (typeof seconds !== 'number' || !(seconds >= 0)) throw new PictureSendError('failed');
        if (seconds > 61) throw new PictureSendError('day_limit');
        await wait(seconds * 1000, signal);
        continue;
      }
      if (res.status === 409 && code === 'piece_expected') {
        const next = count(said?.error?.next, of);
        if (next === null || next === n) throw new PictureSendError('failed');
        n = next; // (`since` stays: two sides that never agree end after STUCK_MS)
        onProgress?.(n / of);
        continue;
      }
      if ((res.status === 409 && code === 'piece_mismatch') || (res.status === 422 && code === 'sum_mismatch')) return null;
      if (res.status === 501 && code === 'main_too_old') throw new PictureSendError('main_too_old');
      if (res.status === 422) throw new PictureSendError('not_a_picture');
      if (res.status === 413) throw new PictureSendError('too_large');
      throw new PictureSendError('failed');
    }
  };

  const stored = (await once()) ?? (await once());
  if (stored === null) throw new PictureSendError('failed');
  return stored;
}
