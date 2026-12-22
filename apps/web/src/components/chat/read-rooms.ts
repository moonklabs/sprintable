/** story #5215 — the first `want` rooms of a list, asked for in parts of at most what the server gives at once. All of them or none: one part that fails leaves the list on the screen as it is. */
export const ROOMS_PER_ASK = 100; // the server's own limit (GET /api/v2/conversations: limit ≤ 100)

export type RoomsRead<T> =
  | { kind: 'read'; rooms: T[]; total: number; next: number } // next = where the page after these begins
  | { kind: 'refused'; status: number }
  | { kind: 'overtaken' }; // a newer question took this one's place

export async function readRooms<T extends { id: string }>(want: number, ask: (limit: number, offset: number) => Promise<Response>, overtaken: () => boolean): Promise<RoomsRead<T>> {
  const rooms = new Map<string, T>(); // by id: a room that moves between two parts comes twice
  let next = 0;
  let total = 0;
  while (next < want) {
    const limit = Math.min(ROOMS_PER_ASK, want - next);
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
