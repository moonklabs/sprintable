/**
 * story 5215 — the pictures of a message on the second computer. The shared picture components ask `/api/attachments/sign` for a link and draw what it names; there is no such link here (storage is not reached from a second
 * computer), so the page answers that question itself: it reads the small picture from the main computer and hands back a `blob:` address of it. The frame, «load again», the large view and copy / save are then the web's own.
 *  · ONE picture at a time: a picture takes a second on a slow line, and a message written meanwhile must not wait behind five of them;
 *  · what was read is kept while it is among the last KEPT, so the large view opens the picture the message already shows. An older one is let go and read again when it is asked for again.
 */
export const KEPT = 40;
/** a picture that is not here by then is given up, so the next one is asked for (longer than all the waits of `carried-fetch.ts` together with the app's own time for each) */
export const READ_MS = 75_000;

const ADDRESS = /^\/api\/conversations\/[0-9a-f-]{36}\/messages\/[0-9a-f-]{36}\/attachments\/\d{1,2}\/content$/;
const SIGN = /^\/api\/attachments\/sign\?/;

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
/** the main computer has the file but cannot make a small picture of it (an iPhone's HEIC, an SVG, one too large): asking again gives the same answer, so the screen says where it can be seen */
export const NOT_SHOWN_HERE = 415;
const failed = (status: number) => answer(status, { data: null, error: { code: 'PICTURE_NOT_READ' }, meta: null });

/** answers the question for a link, or null when `url` is another request */
export function pictureLinks(read: (address: string, signal: AbortSignal) => Promise<Response>): (url: string) => Promise<Response> | null {
  const kept = new Map<string, string>();
  let last: Promise<unknown> = Promise.resolve();

  const readOne = async (address: string, signal: AbortSignal): Promise<Response> => {
    const have = kept.get(address);
    if (have !== undefined) {
      kept.delete(address);
      kept.set(address, have); // (the newest again)
      return answer(200, { data: { url: have } });
    }
    const res = await read(address, signal);
    if (!res.ok) return failed(res.status);
    const got = (await res.json().catch(() => null)) as { kind?: unknown; reason?: unknown; content_type?: unknown; data_base64?: unknown } | null;
    signal.throwIfAborted(); // (given up meanwhile: nothing is kept of it)
    if (got !== null && (got.kind === 'meta' || got.kind === 'text') && got.reason !== 'unknown_size') return failed(NOT_SHOWN_HERE); // (`unknown_size`: storage did not say it just now — that one is asked again)
    if (got?.kind !== 'image' || typeof got.data_base64 !== 'string' || (got.content_type !== 'image/jpeg' && got.content_type !== 'image/png')) return failed(404);
    const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(got.data_base64), (c) => c.charCodeAt(0))], { type: got.content_type }));
    kept.set(address, url);
    for (const [old, oldUrl] of kept) {
      if (kept.size <= KEPT) break;
      kept.delete(old);
      URL.revokeObjectURL(oldUrl);
    }
    return answer(200, { data: { url } });
  };

  return (url) => {
    if (!SIGN.test(url)) return null;
    const address = new URLSearchParams(url.slice(url.indexOf('?') + 1)).get('path') ?? '';
    if (!ADDRESS.test(address)) return Promise.resolve(failed(404)); // (a place in storage: not asked, nothing here reads it)
    const mine = last.then(() => {
      const cut = new AbortController();
      let late: ReturnType<typeof setTimeout>;
      const given = new Promise<Response>((resolve) => { late = setTimeout(() => { resolve(failed(504)); cut.abort(); }, READ_MS); });
      return Promise.race([readOne(address, cut.signal), given]).finally(() => clearTimeout(late));
    });
    last = mine.catch(() => undefined);
    return mine;
  };
}
