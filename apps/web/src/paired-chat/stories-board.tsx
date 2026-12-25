'use client';

// story 5228 (AC1 · the board of the main computer's «일감», in the window of a second computer / a phone) — the stories of ONE project as a board: one column per status (the same five, in the same order as the list's filter),
// a card per story (its number and title), a press opens the story in the reading pane the list already uses, a drag to another column changes the status.
// It asks only what the list asks (`GET /api/stories?project_id&status&limit&cursor&q` — one read per column, «더 보기» per column) and writes ONE thing, a status, through `onMove` (the list's own `PATCH /api/stories/{id}/status`,
// the endpoint that runs the state machine) — no new row of the allow table. The main board also reads labels · sprints · people · gates; those groups are not carried, so the cards say a number and a title and nothing else.
// This file is its own chunk (the drag library is only needed here): the first screen of the window does not carry it. A card is also reachable without dragging: a press opens the story, whose pane has the status select.
import { useCallback, useEffect, useRef, useState } from 'react';
import { DndContext, PointerSensor, closestCenter, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ds/button';
import { ErrorState } from '@/components/ds/error-state';
import { STORY_STATUS_STYLE } from '@/components/work-list/story-status-style';
import { fetchWithAuth } from '@/lib/db/client';
import { parseCursorMeta } from '@/lib/pagination';
import { cn } from '@/lib/utils';

export interface BoardStory { id: string; title: string; status?: string; story_number?: number | null }
interface Column { rows: BoardStory[]; next: string | null; more: boolean; failed: boolean; loaded: boolean }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PAGE = 30;
const EMPTY: Column = { rows: [], next: null, more: false, failed: false, loaded: false };

export interface StoriesBoardProps {
  projectId: string;
  /** the words typed in the search (empty = all) */
  query: string;
  /** the statuses, in the order of the work */
  statuses: readonly string[];
  statusWord: (status: string) => string | null;
  /** a number that grows when something was written elsewhere (the reading pane's own status change): the columns ask again */
  refreshKey: number;
  onOpen: (story: { id: string; title: string }) => void;
  /** a drop in another column: the write is the caller's (the list's own `move`); true = it was saved */
  onMove: (story: { id: string; title: string }, to: string) => Promise<boolean>;
}

function Card({ story, onOpen, untitled }: { story: BoardStory; onOpen: () => void; untitled: string }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, isDragging } = useDraggable({ id: story.id });
  return (
    <div ref={setNodeRef} style={transform ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` } : undefined} className={cn('min-w-0', isDragging && 'relative z-10 opacity-90')} data-testid="paired-board-card" data-story-id={story.id}>
      <Button
        ref={setActivatorNodeRef}
        {...attributes}
        {...listeners}
        type="button"
        variant="secondary"
        onClick={onOpen}
        className={cn('h-auto w-full min-w-0 flex-col items-start justify-start gap-1 whitespace-normal border-ds-line bg-ds-surface py-2 text-left', isDragging && 'ring-2 ring-ds-action')}
      >
        {story.story_number != null ? <span className="text-ds-small text-ds-ink-3">{story.story_number}</span> : null}
        <span className="line-clamp-3 break-keep [overflow-wrap:anywhere]">{story.title || untitled}</span>
      </Button>
    </div>
  );
}

function ColumnBox({ id, label, count, more, children }: { id: string; label: string; count: number; more: boolean; children: React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id });
  return (
    <section ref={setNodeRef} aria-label={label} className={cn('flex max-h-full w-64 shrink-0 flex-col gap-2 rounded-ds-control bg-ds-surface-sunk p-2', isOver && 'ring-2 ring-ds-action')} data-testid="paired-board-column" data-status={id}>
      <h3 className={cn('m-0 flex items-center justify-between px-1 text-ds-body font-semibold', STORY_STATUS_STYLE[id] ?? 'text-ds-ink-3')}>
        <span>{label}</span><span className="text-ds-small font-normal text-ds-ink-3" data-testid="paired-board-count">{count}{more ? '+' : ''}</span>
      </h3>
      <div className="focus-inset flex min-h-0 flex-col gap-2 overflow-y-auto">{children}</div>
    </section>
  );
}

export default function StoriesBoard({ projectId, query, statuses, statusWord, refreshKey, onOpen, onMove }: StoriesBoardProps) {
  const t = useTranslations('chats');
  const [cols, setCols] = useState<Record<string, Column>>({});
  const seq = useRef(0);
  const dropping = useRef(false);
  // a drag needs a held press (a plain press is «open»; a finger that moves is a scroll). No keyboard sensor: it would take Enter / Space from the card (the press that opens the story) — the keyboard way to a status is the select in the story's pane
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { delay: 250, tolerance: 8 } }));

  const load = useCallback(async (status: string, cursor: string | null, mine: number) => {
    try {
      const params = new URLSearchParams({ project_id: projectId, status, limit: String(PAGE) });
      if (query) params.set('q', query);
      if (cursor) params.set('cursor', cursor);
      const res = await fetchWithAuth(`/api/stories?${params.toString()}`);
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json()) as { data?: BoardStory[]; meta?: { hasMore?: boolean; nextCursor?: string | null } | null };
      if (!Array.isArray(body.data)) throw new Error('shape');
      if (mine !== seq.current) return;
      // (a row of another status is not this column's: the question named one)
      const rows = body.data.filter((s) => typeof s.id === 'string' && UUID.test(s.id) && s.status === status);
      const page = parseCursorMeta(body.meta, 'paired-board');
      setCols((was) => ({ ...was, [status]: { rows: cursor ? [...(was[status]?.rows ?? []), ...rows] : rows, next: page.nextCursor, more: page.hasMore && page.nextCursor !== null, failed: false, loaded: true } }));
    } catch {
      if (mine === seq.current) setCols((was) => ({ ...was, [status]: { ...(was[status] ?? EMPTY), failed: true, loaded: true } }));
    }
  }, [projectId, query]);

  useEffect(() => {
    const mine = ++seq.current;
    for (const s of statuses) void load(s, null, mine);
  }, [load, statuses, refreshKey]);

  const find = (id: string): { story: BoardStory; from: string } | null => {
    for (const s of statuses) { const row = cols[s]?.rows.find((r) => r.id === id); if (row) return { story: row, from: s }; }
    return null;
  };

  const onDragEnd = async (e: DragEndEvent) => {
    const to = e.over ? String(e.over.id) : null;
    const hit = find(String(e.active.id));
    if (!hit || !to || to === hit.from || !statuses.includes(to) || dropping.current) return; // (one write at a time)
    dropping.current = true;
    const was = cols; const mine = seq.current;
    // (shown at once in its new column; the answer decides: a saved move makes the screen ask again (its refresh key), a refused one puts the columns back as they were)
    setCols((c) => ({
      ...c,
      [hit.from]: { ...(c[hit.from] ?? EMPTY), rows: (c[hit.from]?.rows ?? []).filter((r) => r.id !== hit.story.id) },
      [to]: { ...(c[to] ?? EMPTY), rows: [{ ...hit.story, status: to }, ...(c[to]?.rows ?? [])] },
    }));
    try {
      const saved = await onMove({ id: hit.story.id, title: hit.story.title }, to);
      // (another project · search · refresh began meanwhile: its columns are not mine to put back)
      if (!saved && mine === seq.current) setCols(was);
    } finally { dropping.current = false; }
  };

  const anyLoaded = statuses.some((s) => cols[s]?.loaded);
  if (!anyLoaded) return null;
  if (statuses.every((s) => cols[s]?.failed)) {
    return <div className="flex min-h-0 flex-1 items-center justify-center p-4"><ErrorState title={t('chatOnlyStoriesFailed')} onRetry={() => { const mine = ++seq.current; for (const s of statuses) void load(s, null, mine); }} data-testid="paired-board-failed" /></div>;
  }
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={(e) => { void onDragEnd(e); }}>
      <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto p-3" data-testid="paired-board">
        {statuses.map((s) => {
          const c = cols[s] ?? EMPTY;
          return (
            <ColumnBox key={s} id={s} label={statusWord(s) ?? s} count={c.rows.length} more={c.more}>
              {c.failed ? <p className="m-0 px-1 text-ds-small text-ds-failed" data-testid="paired-board-column-failed">{t('chatOnlyStoriesFailed')}</p> : null}
              {c.rows.map((r) => <Card key={r.id} story={r} untitled={t('chatOnlyDocsUntitled')} onOpen={() => onOpen({ id: r.id, title: r.title })} />)}
              {c.more && c.next ? <Button type="button" variant="secondary" aria-label={t('chatOnlyBoardMoreAria', { column: statusWord(s) ?? s })} onClick={() => { void load(s, c.next, seq.current); }} data-testid="paired-board-more">{t('chatOnlyDocsMore')}</Button> : null}
            </ColumnBox>
          );
        })}
      </div>
    </DndContext>
  );
}
