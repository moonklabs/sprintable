'use client';

// story 5060 — the state of «find a word inside this room»: the asked word · the hits (newest first) · one page at a time · which hit is the current one.
// The server does the finding (`GET {apiPrefix}/{room}/messages/search`, read-only; who may ask is the same room check as the message list). This hook only asks, pages, and keeps the answers in step:
// a late answer of an older word never replaces the newer word's (a ticket per ask · the request is aborted too).

import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchWithAuth } from '@/lib/db/client';
import { parseCursorMeta } from '@/lib/pagination';

/** the longest word the server takes (it refuses a longer one) — the screen says so before asking */
export const ROOM_SEARCH_WORD_MAX = 100;
/** a pause after the last key before the word is asked (a Korean word is typed letter by letter) */
export const ROOM_SEARCH_DEBOUNCE_MS = 250;
const PAGE_SIZE = 20;

export interface RoomSearchHit {
  id: string;
  /** the parent line when the hit is a reply (the screen opens the parent's window and its thread) */
  threadId: string | null;
  createdAt: string;
  sender: { id: string; name: string; type: string } | null;
  snippet: string;
  cutBefore: boolean;
  cutAfter: boolean;
}

export type RoomSearchStatus = 'idle' | 'loading' | 'ok' | 'empty' | 'error' | 'tooLong';

interface SearchAnswer {
  data?: Array<Record<string, unknown>>;
  meta?: { next_cursor?: string | null; has_more?: boolean };
}

function toHit(raw: Record<string, unknown>): RoomSearchHit {
  const sender = raw.sender as { id?: string; name?: string; type?: string } | null | undefined;
  return {
    id: String(raw.id),
    threadId: raw.thread_id ? String(raw.thread_id) : null,
    createdAt: String(raw.created_at ?? ''),
    sender: sender && sender.id ? { id: sender.id, name: sender.name ?? '', type: sender.type ?? '' } : null,
    snippet: typeof raw.snippet === 'string' ? raw.snippet : '',
    cutBefore: raw.cut_before === true,
    cutAfter: raw.cut_after === true,
  };
}

export interface UseRoomSearchArgs {
  apiPrefix: string;
  roomId: string;
  /** the search bar is open — a closed bar asks nothing and keeps nothing */
  open: boolean;
}

export interface UseRoomSearch {
  query: string;
  setQuery: (q: string) => void;
  status: RoomSearchStatus;
  hits: RoomSearchHit[];
  hasMore: boolean;
  loadingMore: boolean;
  moreFailed: boolean;
  /** index of the current hit in `hits` (-1 = none chosen yet) */
  activeIndex: number;
  setActiveIndex: (i: number) => void;
  /** reads the next page; answers the hits it ADDED (none when there was nothing to read or the read failed) */
  loadMore: () => Promise<RoomSearchHit[]>;
  retry: () => void;
  /** the word as it is asked (trimmed) — the screen marks this word inside each hit */
  word: string;
}

export function useRoomSearch({ apiPrefix, roomId, open }: UseRoomSearchArgs): UseRoomSearch {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<RoomSearchStatus>('idle');
  const [hits, setHits] = useState<RoomSearchHit[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [retryNonce, setRetryNonce] = useState(0);
  const askSeqRef = useRef(0);
  const hitsRef = useRef<RoomSearchHit[]>([]); // the hits as they are now (a page read answers after the render that started it)
  useEffect(() => { hitsRef.current = hits; }, [hits])
  const abortRef = useRef<AbortController | null>(null);
  const word = query.trim();

  const ask = useCallback(async (w: string, after: string | null, signal: AbortSignal): Promise<SearchAnswer> => {
    const params = new URLSearchParams({ q: w, limit: String(PAGE_SIZE) });
    if (after) params.set('cursor', after);
    const res = await fetchWithAuth(`${apiPrefix}/${roomId}/messages/search?${params.toString()}`, { signal });
    if (!res.ok) throw new Error(`search ${res.status}`);
    return (await res.json()) as SearchAnswer;
  }, [apiPrefix, roomId]);

  // a new word (or a retry · a re-open) = a fresh first page after a short pause; the older ask is dropped
  useEffect(() => {
    abortRef.current?.abort();
    const seq = ++askSeqRef.current;
    setHits([]);
    setCursor(null);
    setHasMore(false);
    setLoadingMore(false);
    setMoreFailed(false);
    setActiveIndex(-1);
    if (!open || word === '') { setStatus('idle'); return; }
    if (word.length > ROOM_SEARCH_WORD_MAX) { setStatus('tooLong'); return; }
    setStatus('loading');
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const timer = window.setTimeout(() => {
      ask(word, null, ctrl.signal).then((body) => {
        if (seq !== askSeqRef.current) return;
        const next = (body.data ?? []).map(toHit);
        setHits(next);
        const paging = parseCursorMeta(body.meta, 'room-search');
        setCursor(paging.nextCursor);
        setHasMore(paging.hasMore);
        setStatus(next.length === 0 ? 'empty' : 'ok');
      }).catch(() => {
        if (seq !== askSeqRef.current || ctrl.signal.aborted) return;
        setStatus('error');
      });
    }, ROOM_SEARCH_DEBOUNCE_MS);
    return () => { window.clearTimeout(timer); ctrl.abort(); };
  }, [open, word, ask, retryNonce]);

  const loadMore = useCallback(async (): Promise<RoomSearchHit[]> => {
    if (!hasMore || !cursor || loadingMore || status !== 'ok') return [];
    const seq = askSeqRef.current;
    const ctrl = new AbortController();
    setLoadingMore(true);
    setMoreFailed(false);
    try {
      const body = await ask(word, cursor, ctrl.signal);
      if (seq !== askSeqRef.current) return [];
      const next = (body.data ?? []).map(toHit);
      const seen = new Set(hitsRef.current.map((h) => h.id));
      const added = next.filter((h) => !seen.has(h.id));
      setHits((prev) => [...prev, ...added]);
      const paging = parseCursorMeta(body.meta, 'room-search');
      setCursor(paging.nextCursor);
      setHasMore(paging.hasMore);
      return added;
    } catch {
      if (seq === askSeqRef.current) setMoreFailed(true);
      return [];
    } finally {
      if (seq === askSeqRef.current) setLoadingMore(false);
    }
  }, [ask, cursor, hasMore, loadingMore, status, word]);

  const retry = useCallback(() => setRetryNonce((n) => n + 1), []);

  return { query, setQuery, status, hits, hasMore, loadingMore, moreFailed, activeIndex, setActiveIndex, loadMore, retry, word };
}
