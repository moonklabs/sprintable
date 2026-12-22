/** story #5215 — the first `want()` rooms of a list (asked anew before each part: a «load more» pressed meanwhile makes it longer), asked for in parts of at most what the server gives at once. All of them or none: one part that fails leaves the list on the screen as it is. */
export const ROOMS_PER_ASK = 100; // the server's own limit (GET /api/v2/conversations: limit ≤ 100)

export type RoomsRead<T> =
  | { kind: 'read'; rooms: T[]; total: number; next: number } // next = where the page after these begins
  | { kind: 'refused'; status: number }
  | { kind: 'overtaken' }; // a newer question took this one's place

export async function readRooms<T extends { id: string }>(want: () => number, ask: (limit: number, offset: number) => Promise<Response>, overtaken: () => boolean): Promise<RoomsRead<T>> {
  const rooms = new Map<string, T>(); // by id: a room that moves between two parts comes twice
  let next = 0;
  let total = 0;
  while (rooms.size < want()) {
    const limit = Math.min(ROOMS_PER_ASK, want() - rooms.size);
    const res = await ask(limit, next);
    if (overtaken()) return { kind: 'overtaken' };
    if (!res.ok) return { kind: 'refused', status: res.status };
    const json = await res.json() as { data?: T[]; total?: number };
    if (overtaken()) return { kind: 'overtaken' };
    const part = json.data ?? [];
    for (const room of part) if (!rooms.has(room.id)) rooms.set(room.id, room);
    next += part.length;
    total = json.total ?? 0;
    if (part.length < limit || next >= total) break;
  }
  return { kind: 'read', rooms: [...rooms.values()], total, next };
}

/** the next page under the rooms that stand: a room that moved between the two readings is there already */
export function withMoreRooms<T extends { id: string }>(standing: T[], more: T[]): T[] {
  const ids = new Set(standing.map((room) => room.id));
  return [...standing, ...more.filter((room) => !ids.has(room.id))];
}
