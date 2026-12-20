// story 5153 · ② B4 — HOW THE EVENT STREAM ENDS. The route gives the screen the upstream's body as it comes; the wall-clock cap used to cut the FETCH (`AbortSignal.timeout`), and a cut fetch makes the body ERROR — so every planned
// end at the cap left as an error (measured 12-20: the route's body ends with `TimeoutError` at the cap, a frame boundary or not). A screen (a browser's EventSource or the second computer's door) could not tell that from a real failure.
//
// This wraps the upstream's body and counts the frame boundaries (a blank line) as the bytes pass:
//   · at the cap — on a boundary — the stream is CLOSED (clean) and the upstream is let go;
//   · at the cap — in the middle of a frame — the end WAITS for the frame to finish (the next blank line), for at most `graceMs`, then closes; a frame that does not finish in that time ends the stream with an ERROR (a half frame is
//     never handed on as a clean end);
//   · the upstream's own end is handed on as it is (a clean close stays clean — the receiving side judges a half frame itself); the upstream's error stays an error; the screen going away cancels the upstream.
// Nothing here reads a byte for its meaning: only LF / CR are looked at. A line ends at LF, at CR, or at CR LF (the three line ends of the event stream format); a blank line is a line end with nothing before it.
export const EVENT_STREAM_END_GRACE_MS = 2_000;

export interface FrameBoundOptions {
  /** the time left until the cap, in ms (the caller counts from the request's start, so the margin of the cap stays as it was) */
  capMs: number;
  /** how long a half-written frame may take to finish once the cap has come */
  graceMs: number;
  /** lets the upstream go (aborts the fetch) */
  abort: () => void;
  /** the request's own signal: when the screen's request is aborted the stream lets everything go at once (a chunk waiting in the queue does not hold it) */
  signal?: AbortSignal;
  /** called once when the stream is over, whichever way (the caller takes its listeners off) */
  done?: () => void;
}

const LF = 0x0a;
const CR = 0x0d;

export function frameBoundBody(body: ReadableStream<Uint8Array>, o: FrameBoundOptions): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let out!: ReadableStreamDefaultController<Uint8Array>;
  let lineLen = 0; // the bytes of the line being written
  let prevCr = false; // the byte before was a CR (so an LF now is the second half of CR LF, not a new line end)
  let atBoundary = true; // the stream began, or the last line was blank
  let capped = false;
  let finished = false;
  let capTimer: ReturnType<typeof setTimeout> | undefined;
  let graceTimer: ReturnType<typeof setTimeout> | undefined;

  const lineEnd = (): void => { if (lineLen === 0) atBoundary = true; lineLen = 0; };
  /** reads the bytes of a chunk into the line state; with `stop`, returns where the FIRST frame boundary of the chunk ends (the byte count to keep), or -1 when the chunk holds none */
  const scan = (chunk: Uint8Array, stop: boolean): number => {
    for (let i = 0; i < chunk.length; i += 1) {
      const b = chunk[i]!;
      const was = atBoundary;
      if (b === LF) { if (!prevCr) lineEnd(); }
      else if (b === CR) lineEnd();
      else { lineLen += 1; atBoundary = false; }
      prevCr = b === CR;
      if (stop && atBoundary && !was) return b === CR && chunk[i + 1] === LF ? i + 2 : i + 1;
    }
    return -1;
  };
  const end = (err?: unknown): void => {
    if (finished) return;
    finished = true;
    release();
    try { if (err === undefined) out.close(); else out.error(err); } catch { /* already closed by the screen going away */ }
    try { o.abort(); } catch { /* nothing to let go */ }
    void reader.cancel().catch(() => undefined);
  };
  /** the screen's request went away (or its body was cancelled): everything is let go at once */
  const gone = (): void => {
    if (finished) return;
    finished = true;
    release();
    try { out.close(); } catch { /* already closed */ }
    try { o.abort(); } catch { /* nothing to let go */ }
    void reader.cancel().catch(() => undefined);
  };
  function release(): void {
    clearTimeout(capTimer); clearTimeout(graceTimer);
    o.signal?.removeEventListener('abort', gone);
    try { o.done?.(); } catch { /* the caller's own cleanup must not break the end */ }
  }

  return new ReadableStream<Uint8Array>({
    start(c) {
      out = c;
      if (o.signal?.aborted) { queueMicrotask(gone); return; }
      o.signal?.addEventListener('abort', gone, { once: true });
      capTimer = setTimeout(() => {
        capped = true;
        if (atBoundary) { end(); return; }
        graceTimer = setTimeout(() => end(new Error('event stream: the cap came inside a frame and it did not finish in time')), o.graceMs);
      }, Math.max(0, o.capMs));
    },
    async pull() {
      if (finished) return;
      try {
        const r = await reader.read();
        if (finished) return;
        if (r.done) { end(); return; }
        // after the cap only the frame in flight is finished: a chunk that holds the end of it AND the start of the next frame is cut at the first boundary (what follows is dropped — no id of it went out, so a reopen with Last-Event-ID asks for it again)
        const cut = scan(r.value, capped);
        if (cut >= 0) { out.enqueue(cut === r.value.length ? r.value : r.value.subarray(0, cut)); end(); return; }
        out.enqueue(r.value);
        if (capped && atBoundary) end();
      } catch (e) {
        if (finished) return;
        end(e);
      }
    },
    cancel() {
      if (finished) return;
      finished = true;
      release();
      try { o.abort(); } catch { /* nothing to let go */ }
      void reader.cancel().catch(() => undefined);
    },
  });
}
