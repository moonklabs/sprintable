// story 5228 (search) — a result picked in the window's search is a request to ONE screen: «open this document / story, of this project». The screen that is in front takes it at once; a screen that is
// not mounted yet (the search closes, the screen is then shown) takes it when it mounts. One request is kept at a time, and taken once.
import { useEffect } from 'react';

export type OpenKind = 'doc' | 'story';
export interface OpenRequest { kind: OpenKind; id: string; title: string | null; projectId: string }

let pending: OpenRequest | null = null;
const takers = new Set<(r: OpenRequest) => boolean>();

export function requestOpen(r: OpenRequest): void {
  for (const take of [...takers]) if (take(r)) return;
  pending = r;
}

/** a screen of the given kind takes the requests that are for it (the one that waited for it too) */
export function useOpenRequest(kind: OpenKind, handler: (r: OpenRequest) => void): void {
  useEffect(() => {
    if (pending?.kind === kind) { const r = pending; pending = null; handler(r); }
    const take = (r: OpenRequest): boolean => { if (r.kind !== kind) return false; handler(r); return true; };
    takers.add(take);
    return () => { takers.delete(take); };
  }, [kind, handler]);
}
