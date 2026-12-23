/**
 * story 5232 C — the saver of a desktop second computer, spoken over the page's OWN scheme: the window of a paired computer has no preload and no IPC on purpose, so the app answers a closed list of addresses under
 * `/__sprintable-files/` itself (desktop-electron/src/paired-files-routes.ts) and never carries them to the other computer. The page hands each piece's bytes there; the app writes, checks and keeps the file.
 * `probeFileSaver` asks once whether this window has the door at all (`ping` 204): an app or window without it answers 403 (or nothing), and the page keeps its quiet line «on the main computer».
 */
import type { PieceAnswer, Saver } from './attachment-pieces-contract';

export const FILES_PREFIX = '/__sprintable-files/';
type Ask = (url: string, init?: { method?: string; body?: BodyInit; headers?: Record<string, string> }) => Promise<Response>;
const plain: Ask = (url, init) => fetch(url, { ...init, credentials: 'omit', cache: 'no-store' });

const url = (route: string, id: string, n?: number): string => `${FILES_PREFIX}${route}?id=${encodeURIComponent(id)}${n === undefined ? '' : `&n=${n}`}`;

export function createFetchSaver(ask: Ask = plain): Saver {
  const post = (route: string, id: string, body?: BodyInit, type?: string, n?: number): Promise<Response> =>
    ask(url(route, id, n), { method: 'POST', ...(body !== undefined ? { body } : {}), ...(type ? { headers: { 'content-type': type } } : {}) });
  const need = async (r: Promise<Response>): Promise<void> => { if ((await r).status !== 204) throw new Error('saver_refused'); };
  return {
    begin: (id: string, file: PieceAnswer) => need(post('begin', id, JSON.stringify({ name: file.name, contentType: file.contentType, size: file.size, of: file.of, sum: file.sum }), 'application/json')),
    piece: (id: string, n: number, bytes: Uint8Array) => need(post('piece', id, bytes as unknown as BodyInit, 'application/octet-stream', n)),
    finish: async (id: string) => {
      const r = await post('finish', id); if (r.status !== 200) return { ok: false, why: 'failed' } as const;
      const a = (await r.json()) as { ok?: unknown; openable?: unknown; why?: unknown };
      if (a.ok === true) return { ok: true, openable: a.openable === true } as const;
      return { ok: false, why: a.why === 'bad_sum' ? 'bad_sum' : 'failed' } as const;
    },
    abort: async (id: string) => { try { await post('abort', id); } catch { /* the app drops what it holds on its own after a while */ } },
    open: async (id: string) => { const r = await post('open', id); return r.status === 200 && ((await r.json()) as { ok?: unknown }).ok === true; },
    reveal: async (id: string) => { await post('reveal', id); },
  };
}

/** the saver of this window, or null when the app behind it has no door (403 · nothing answered · any other word) */
export async function probeFileSaver(ask: Ask = plain): Promise<Saver | null> {
  try { return (await ask(`${FILES_PREFIX}ping`)).status === 204 ? createFetchSaver(ask) : null; } catch { return null; }
}
