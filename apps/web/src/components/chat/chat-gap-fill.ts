// story 5227 — a read of the LATEST page (reconnect · poll) after more lines came than one page holds: the page does not reach back to where the list ended, and putting it after the list leaves a hole nobody is told about.
// Here: is there a gap · read the lines between, from the list's last known line on · put the three parts together. Pure except for the `read` it is given; the room's state stays in chat-view.tsx.
import { normalizeToMessage, type ChatMessage } from '@/hooks/use-chat-sse';

/** the last line of the list that a READ vouches for. A line that came live does not move it: the stream may have missed lines before that one */
export interface KnownEnd { id: string; created_at: string }

/** pages of 100 read after the first window (about 25 lines): with the latest page itself, some 270 missed lines are filled in. Beyond that the room goes «away from the end» instead of reading on without a bound */
const FILL_PAGES = 2;

export function hasGap(known: KnownEnd | null, latest: ChatMessage[], hasMore: boolean): known is KnownEnd {
  if (!known || !hasMore || !latest.length) return false; // no older page than this one: it is the whole room
  return !latest.some((m) => m.id === known.id) && known.created_at <= latest[0]!.created_at;
}

export type GapFill =
  /** `newerCursor`: set = the lines do not reach the latest page yet, reading goes on from there; null = they do */
  /** `seen`: the known line and the ones just before it, as the server has them NOW (one may have been deleted or answered while the stream was down) */
  | { kind: 'lines'; seen: ChatMessage[]; lines: ChatMessage[]; newerCursor: string | null }
  /** the room no longer has the line the list ended at */
  | { kind: 'gone' }
  | { kind: 'failed' };

/** the lines after `known`, oldest first. The first cursor comes from the window around that line (a cursor is the server's own word: it is never made here) */
export async function readGap(read: (query: string) => Promise<Response>, known: KnownEnd, latest: ChatMessage[]): Promise<GapFill> {
  const target = latest[0]!.id;
  const page = async (query: string) => {
    const res = await read(query);
    if (res.status === 404) return 'gone' as const;
    if (!res.ok) return null;
    const body = await res.json() as { data?: unknown; meta?: { has_newer?: boolean; newer_cursor?: string | null } | null };
    if (!Array.isArray(body.data)) return null;
    return { data: (body.data as Record<string, unknown>[]).map(normalizeToMessage), next: body.meta?.has_newer === true ? body.meta.newer_cursor ?? null : null };
  };
  const first = await page(`around=${encodeURIComponent(known.id)}&limit=50`);
  if (first === 'gone') return { kind: 'gone' };
  if (!first) return { kind: 'failed' };
  const at = first.data.findIndex((m) => m.id === known.id);
  if (at < 0) return { kind: 'gone' };
  const lines = first.data.slice(at + 1);
  let next = first.next;
  const met = () => next === null || lines.some((m) => m.id === target);
  for (let i = 0; i < FILL_PAGES && !met(); i += 1) {
    const more = await page(`after=${encodeURIComponent(next!)}&limit=100`);
    if (!more || more === 'gone') return { kind: 'failed' };
    lines.push(...more.data);
    next = more.next;
  }
  return { kind: 'lines', seen: first.data.slice(0, at + 1), lines, newerCursor: met() ? null : next };
}

/** the list up to its known end · the lines between · the latest page · what came live since (each line once) */
export function joinFilled(prev: ChatMessage[], known: KnownEnd, { seen, lines }: { seen: ChatMessage[]; lines: ChatMessage[] }, latest: ChatMessage[]): ChatMessage[] {
  const cut = prev.findIndex((m) => m.id === known.id) + 1;
  const fresh = new Map(seen.map((m) => [m.id, m]));
  const meets = lines.findIndex((m) => m.id === latest[0]?.id);
  const between = meets < 0 ? lines : lines.slice(0, meets);
  const later = meets < 0 ? [] : lines.slice(meets);
  const byId = new Map<string, ChatMessage>(); // a Map keeps the place a line is first put in
  for (const m of [...prev.slice(0, cut).map((m) => fresh.get(m.id) ?? m), ...between, ...latest, ...later, ...prev.slice(cut)]) if (!byId.has(m.id)) byId.set(m.id, m);
  return [...byId.values()];
}
