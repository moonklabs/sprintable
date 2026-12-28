/**
 * story 5236 — the page's door to the clipboard's wipe, spoken over the window's OWN scheme (as the files saver is, fetch-saver.ts): the window of a paired computer has no preload and no IPC, and its session lets the page WRITE the clipboard
 * but never READ it. So the page cannot tell whether the clipboard still holds the key it copied — and a wipe that does not look would also erase what the person copied meanwhile. The app can read the clipboard (desktop-electron/src/
 * paired-clipboard-door.ts): the page names the key's sha256 and the app clears the clipboard ONLY when it holds exactly that text; what comes back is one true / false, never a letter of the clipboard.
 * `probeClipDoor` asks once whether this window has the door (`ping` 204): an app or window without it answers 403 (or nothing) — the card then neither wipes nor promises a wipe.
 */
export const CLIP_PREFIX = '/__sprintable-clip/';
type Ask = (url: string, init?: { method?: string; body?: BodyInit }) => Promise<Response>;
const plain: Ask = (url, init) => fetch(url, { ...init, credentials: 'omit', cache: 'no-store' });

export interface ClipDoor {
  /** asks the app to clear the clipboard if — and only if — it holds exactly `text`; true = it did. Rejects when the app gave no usable answer (the caller may ask again once) */
  wipeIfSame(text: string): Promise<boolean>;
}

/** sha256 of the text as lowercase hex (the key's letters never go further than this page: only this goes to the app) */
export async function sha256Hex(text: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function createClipDoor(ask: Ask = plain): ClipDoor {
  return {
    wipeIfSame: async (text: string): Promise<boolean> => {
      const r = await ask(`${CLIP_PREFIX}wipe`, { method: 'POST', body: await sha256Hex(text) });
      if (r.status !== 200) throw new Error('clip_refused');
      return ((await r.json()) as { wiped?: unknown }).wiped === true;
    },
  };
}

/** how long the question «is there a door?» may stay open — an app with the door answers at once; one that does not answer in this long is treated as having none (a wipe that waits for this answer is never held up for ever) */
export const CLIP_PROBE_MS = 10_000;

/** the door of this window, or null when the app behind it has none (403 · nothing answered in time · any other word). A late answer after the limit does not count. */
export async function probeClipDoor(ask: Ask = plain, withinMs: number = CLIP_PROBE_MS): Promise<ClipDoor | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gaveUp = new Promise<null>((res) => { timer = setTimeout(() => res(null), withinMs); });
  const asked = (async (): Promise<ClipDoor | null> => {
    try { return (await ask(`${CLIP_PREFIX}ping`)).status === 204 ? createClipDoor(ask) : null; } catch { return null; }
  })();
  try { return await Promise.race([asked, gaveUp]); } finally { clearTimeout(timer); }
}
