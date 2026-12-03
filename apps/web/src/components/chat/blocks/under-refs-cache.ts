import { fetchEntityCardSummary } from '@/components/chat/embed-card';

/**
 * story 5063 (K3) — a room can hold many progress cards that point at the SAME few stories (an agent reports on its work again and again): measured 11-30, 10 cards × 8 rows = 80 reads on opening the room even when the cards point at
 * only 12 different objects. The read of one object (kind + reference) is therefore shared for a short time: one request per DISTINCT object, whoever asks (the answer is still read with THIS viewer's own session — the cache lives in this
 * browser tab and never leaves it — and it is keyed by the VIEWER too (organization + member): a tab that switches account or organization never serves one viewer the other's title or state). A read that FAILED is not kept (the next ask tries again); an answer is kept for TTL_MS so the state shown is never older than that.
 */
export const UNDER_REFS_TTL_MS = 30_000;
type Summary = Awaited<ReturnType<typeof fetchEntityCardSummary>>;
const reads = new Map<string, { at: number; p: Promise<Summary> }>();

export function readWorkSummary(kind: string, ref: string, viewer: string): Promise<Summary> {
  const key = `${viewer}|${kind}:${ref}`;
  const hit = reads.get(key);
  if (hit && Date.now() - hit.at < UNDER_REFS_TTL_MS) return hit.p;
  const p = fetchEntityCardSummary(kind, ref);
  reads.set(key, { at: Date.now(), p });
  p.catch(() => { if (reads.get(key)?.p === p) reads.delete(key); }); // (a failed read is asked again next time)
  return p;
}

/** test-only: forget everything */
export function forgetWorkSummariesForTests(): void { reads.clear(); }
