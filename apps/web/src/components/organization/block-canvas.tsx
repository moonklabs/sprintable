'use client';

// story 5074 (K4b) slice (a) — the MODEL-FREE parts of the card builder's block canvas, taken out of card-template-builder.tsx so that a second builder (the event definition's card shape) can use the same hands
// without a copy: the block frame (sortable · right-click + ⋯ menu · keys · a text field's own menu left alone) · the palette entry · the strip under the list · the pointer-based drop judgement ·
// `useBlockHands` (take-back of a removed block · ⌘S · ⌘Z · the unsaved-leave question · what a drop does). NOTHING in here knows what a block is made of: a block is `{ id }`, and what removing / inserting / dropping DOES to the
// model is handed in (`ops`). Behaviour is exactly what 6143 / 6145 shipped (their tests + the real-Chrome checks guard it). The strings stay in the `cardTemplates` namespace (one set of words for every builder).
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { DndContext, closestCenter, pointerWithin, useDraggable, useDroppable, type CollisionDetection, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ds/button';
import { ConfirmDialog } from '@/components/ds/dialog';
import { Icon, type IconName } from '@/components/ds/icon';
import { IconButton } from '@/components/ds/icon-button';
import { ContextMenu, ContextMenuTrigger, Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ds/menu';
import { useTouchSafePointerSensor } from '@/hooks/use-touch-safe-pointer-sensor';
import { DROP_END } from '@/lib/card-template-builder';

/** the keys a block answers to when the BLOCK itself (not a field inside it) has the focus: Delete / Backspace removes it · ⌘ / Ctrl + ↑ ↓ moves it. ⌘↑ ↓ also work from its own buttons but never from a text field (they move the caret there). */
export const isTypingTarget = (el: EventTarget | null) => el instanceof HTMLElement && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);

/**
 * which card a drop lands on is judged by the POINTER (the card under it), not by the centre of the dragged rectangle — the handle sits at a tall card's top-left, so that rectangle's centre hangs far below the pointer and picked the card under the
 * wrong one (the docs tree hit the same thing: «판정은 포인터로만», 4752). Over no card (a gap) → the nearest centre.
 */
export const blockDropTarget: CollisionDetection = (args) => {
  const under = pointerWithin(args);
  return under.length > 0 ? under : closestCenter(args);
};

/** a palette entry: a click adds the block at the end (as before) · pulling it onto the card list puts a NEW block where it is let go (mouse only — the touch-safe sensor never starts a drag from a finger) */
export function PaletteItem({ dragId, label, hint, icon, onAdd }: { dragId: string; label: string; hint: string; icon: IconName; onAdd: () => void }) {
  const t = useTranslations('cardTemplates');
  const { setNodeRef, listeners, transform, isDragging } = useDraggable({ id: dragId });
  return (
    <Button ref={setNodeRef} variant="secondary" aria-label={t('addBlockAria', { label })} style={{ transform: CSS.Translate.toString(transform), opacity: isDragging ? 0.6 : 1, zIndex: isDragging ? 20 : undefined, position: isDragging ? 'relative' : undefined }}
      className="h-auto touch:min-h-ds-touch w-full min-w-0 justify-start gap-2 whitespace-normal px-3 py-1.5 text-left font-normal" onClick={onAdd} {...listeners}>
      <Icon name={icon} className="shrink-0 text-ds-ink-2" />
      <span className="flex min-w-0 flex-col"><span className="text-ds-body text-ds-ink">{label}</span><span className="text-ds-small text-ds-ink-3">{hint}</span></span>
      <Icon name="add" className="ml-auto shrink-0 text-ds-ink-3" />
    </Button>
  );
}

/** the strip under the last card: dropping on it puts the block last (and is the only place to drop on when the card list is still empty) */
export function DropEnd({ empty }: { empty: boolean }) {
  const t = useTranslations('cardTemplates');
  const { setNodeRef, isOver } = useDroppable({ id: DROP_END });
  return (
    <div ref={setNodeRef} data-testid="builder-drop-end" aria-hidden="true" className={`flex min-w-0 items-center justify-center rounded-ds-control text-ds-small text-ds-ink-3 ${empty ? 'min-h-16 border border-dashed border-ds-line-control' : 'min-h-3'} ${isOver ? 'border border-solid border-ds-action bg-ds-action-soft' : ''}`}>
      {empty || isOver ? t('dropEnd') : null}
    </div>
  );
}

/**
 * one block's frame: the sortable box with its drag handle · number · icon · name · up / down / remove · the ⋯ menu (and the same entries on a right click), the keys, and the guard that keeps a text field's own right click / long press. The BODY (the block's fields)
 * is whatever the caller puts inside — this frame knows nothing about it.
 */
export function BlockFrame({ id, index, last, flagged, name, icon, onMove, onMoveEdge, onRemove, children }: {
  id: string; index: number; last: boolean; flagged: boolean;
  /** the block's name in words (shown in the head line and in every accessible name) */
  name: string; icon: IconName;
  onMove: (by: -1 | 1) => void; onMoveEdge: (edge: 'top' | 'bottom') => void; onRemove: (viaKey?: boolean) => void;
  children: ReactNode;
}) {
  const t = useTranslations('cardTemplates');
  const { setNodeRef, setActivatorNodeRef, listeners, transform, transition, isDragging } = useSortable({ id });
  const rowStyle = { transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1 };
  // the right-click menu and the ⋯ button carry the SAME entries (a right click alone would leave phones and keyboards out)
  const menuItems = (
    <>
      <MenuItem icon="expand_less" disabled={index === 0} onClick={() => onMove(-1)}>{t('menuUp')}</MenuItem>
      <MenuItem icon="expand_more" disabled={last} onClick={() => onMove(1)}>{t('menuDown')}</MenuItem>
      <MenuItem disabled={index === 0} onClick={() => onMoveEdge('top')}>{t('menuTop')}</MenuItem>
      <MenuItem disabled={last} onClick={() => onMoveEdge('bottom')}>{t('menuBottom')}</MenuItem>
      <MenuSeparator />
      <MenuItem icon="delete" variant="danger" onClick={() => onRemove()}>{t('menuRemove')}</MenuItem>
    </>
  );
  // a right click / a long press that starts in a text field is the FIELD's (its own menu: paste · spelling …): cut it in the capture phase, before Base UI's trigger handlers (which would open the block menu and, at the document, cancel the browser's menu).
  // The block menu stays for the frame · the head line · the empty places.
  // …and so is anything that starts OUTSIDE this frame in the page — the ⋯ menu's popup is a portal: out of the frame in the DOM, yet inside it in React's tree, so its entries' right clicks / long presses would reach this trigger too.
  const keepFieldOwnMenu = (e: React.SyntheticEvent) => { if (isTypingTarget(e.target) || !(e.target instanceof Node && e.currentTarget.contains(e.target))) e.stopPropagation(); };
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if ((e.metaKey || e.ctrlKey) && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && !isTypingTarget(e.target)) {
      e.preventDefault();
      const by = e.key === 'ArrowUp' ? -1 : 1;
      if (by === -1 ? index > 0 : !last) onMove(by); // (a moved block keeps the focus: React puts it back on the element that had it when that element is still in the page)
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && e.target === e.currentTarget && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); onRemove(true); }
  };
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<div ref={setNodeRef} style={rowStyle} onContextMenuCapture={keepFieldOwnMenu} onTouchStartCapture={keepFieldOwnMenu} role="group" tabIndex={0} aria-label={t('blockFrame', { n: index + 1, label: name })} aria-keyshortcuts="Delete Control+ArrowUp Control+ArrowDown Meta+ArrowUp Meta+ArrowDown" data-block-id={id} onKeyDown={onKeyDown}
      className={`flex min-w-0 flex-col gap-2 rounded-ds-control border p-3 outline-none focus-visible:ring-2 focus-visible:ring-ds-action focus-visible:ring-offset-1 focus-visible:ring-offset-ds-background ${flagged ? 'border-ds-failed bg-ds-failed-soft' : 'border-ds-line bg-ds-surface-high'}`} data-testid={`builder-block-${index}`} />}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <IconButton ref={setActivatorNodeRef} variant="quiet" icon="drag_indicator" label={t('blockDrag', { n: index + 1, label: name })} className="cursor-grab touch:hidden" {...listeners} />
        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-ds-surface-sunk text-ds-small text-ds-ink-2">{index + 1}</span>
        <Icon name={icon} className="shrink-0 text-ds-ink-2" />
        <span className="min-w-[4.5rem] flex-1 text-ds-body font-semibold text-ds-ink">{name}</span>
        <div className="ml-auto flex shrink-0 items-center">
        <IconButton variant="quiet" icon="expand_less" label={t('moveUp', { n: index + 1, label: name })} disabled={index === 0} onClick={() => onMove(-1)} />
        <IconButton variant="quiet" icon="expand_more" label={t('moveDown', { n: index + 1, label: name })} disabled={last} onClick={() => onMove(1)} />
        <IconButton variant="quiet" icon="delete" label={t('blockDelete', { n: index + 1, label: name })} onClick={() => onRemove()} />
        <Menu>
          <MenuTrigger render={<IconButton variant="quiet" icon="more_horiz" label={t('blockMore', { n: index + 1, label: name })} />} />
          <MenuContent align="end">{menuItems}</MenuContent>
        </Menu>
        </div>
      </div>
      {children}
      </ContextMenuTrigger>
      <MenuContent align="start">{menuItems}</MenuContent>
    </ContextMenu>
  );
}

/** what the hands need to know about the model — never what a block IS, only how to take one out, put one in, and what a drop does */
export interface BlockHandsOps<M> {
  remove: (m: M, id: string) => M;
  insert: (m: M, block: M extends { blocks: (infer B)[] } ? B : never, index: number) => M;
  drop: (m: M, activeId: string, overId: string | null) => M;
}

export interface BlockHandsOptions<M extends { blocks: { id: string }[] }> {
  /** the model as it is now (the FIRST one is the unsaved-changes baseline) */
  model: M;
  /** every change goes through here (the screen's own `edit`) */
  onChange: (next: M) => void;
  ops: BlockHandsOps<M>;
  /** ⌘/Ctrl+S */
  save?: () => Promise<void>;
  onCancel?: () => void;
  /** where a click on an in-app link goes once the person agreed to leave (default: a plain browser navigation) */
  onNavigate?: (href: string) => void;
  /** how "the same as the saved one" is decided (default: the JSON text) */
  snapshot?: (m: M) => string;
  /**
   * the page's own guards: ⌘/Ctrl+S saves · leaving with unsaved changes asks (the tab · an in-app link · the cancel button). Default ON (the card-template page).
   * OFF for a canvas that sits inside a dialog which keeps its own draft and has its own buttons: only the removed-block take-back (⌘/Ctrl+Z · the line), the focus after a key delete and the drop stay.
   */
  guard?: boolean;
}

export type BlockHands = ReturnType<typeof useBlockHands>;

/**
 * the hands of a block canvas (story 5064 W3c): after a delete by key the focus goes to the block that took its place · a removed block can be taken back (⌘/Ctrl+Z outside a text field · the «되돌리기» line) ·
 * ⌘S saves · leaving with unsaved changes asks first (the tab · an in-app link · the cancel button) · what a drop does.
 */
export function useBlockHands<M extends { blocks: { id: string }[] }>({ model, onChange, ops, save = async () => {}, onCancel = () => {}, onNavigate, snapshot = (m) => JSON.stringify(m), guard = true }: BlockHandsOptions<M>) {
  const pendingFocus = useRef<string | null>(null);
  const sensors = useTouchSafePointerSensor(5);
  // the block a person just removed (by the key · the button · the menu): one step back, with ⌘/Ctrl+Z (outside a text field — there it is the field's own undo) or the «되돌리기» button
  const [removed, setRemoved] = useState<{ block: M['blocks'][number]; index: number } | null>(null);
  const restoreRef = useRef<() => void>(() => {});
  const hasRemovedRef = useRef(false);
  useEffect(() => {
    const id = pendingFocus.current;
    if (!id) return;
    pendingFocus.current = null;
    Array.from(document.querySelectorAll<HTMLElement>('[data-block-id]')).find((el) => el.dataset.blockId === id)?.focus();
  }, [model.blocks]);
  const [baseline, setBaseline] = useState(() => snapshot(model));
  const dirty = useMemo(() => snapshot(model) !== baseline, [model, baseline]); // eslint-disable-line react-hooks/exhaustive-deps -- `snapshot` is a stable choice of the caller
  const [leave, setLeave] = useState<{ kind: 'cancel' } | { kind: 'link'; href: string } | null>(null);
  const saveRef = useRef<() => Promise<void>>(async () => {});
  saveRef.current = save;
  const guardRef = useRef(guard);
  guardRef.current = guard;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (guardRef.current && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') { e.preventDefault(); void saveRef.current(); }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z' && !isTypingTarget(e.target) && hasRemovedRef.current) { e.preventDefault(); restoreRef.current(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    if (!dirty || !guard) return;
    // closing the tab / reloading: the browser asks once
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    // a click on an in-app link (the sidebar · a breadcrumb): the browser's own warning never fires for a client-side move, so the click is caught here
    const onClick = (e: MouseEvent) => {
      const a = (e.target instanceof Element ? e.target.closest('a[href]') : null) as HTMLAnchorElement | null;
      if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if ((a.target && a.target !== '_self') || a.hasAttribute('download')) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin || (url.pathname === window.location.pathname && url.search === window.location.search)) return;
      e.preventDefault();
      e.stopPropagation();
      setLeave({ kind: 'link', href: url.pathname + url.search + url.hash });
    };
    document.addEventListener('click', onClick, true);
    return () => { window.removeEventListener('beforeunload', warn); document.removeEventListener('click', onClick, true); };
  }, [dirty, guard]);

  const removeById = (id: string, viaKey?: boolean) => {
    const at = model.blocks.findIndex((x) => x.id === id);
    const gone = model.blocks[at];
    if (!gone) return;
    if (viaKey) pendingFocus.current = (model.blocks[at + 1] ?? model.blocks[at - 1])?.id ?? null;
    setRemoved({ block: gone, index: at });
    onChange(ops.remove(model, id));
  };
  const restoreRemoved = () => {
    if (!removed) return;
    pendingFocus.current = removed.block.id;
    onChange(ops.insert(model, removed.block as never, removed.index));
    setRemoved(null);
  };
  restoreRef.current = restoreRemoved;
  hasRemovedRef.current = removed !== null;
  const onDragEnd = (e: DragEndEvent) => {
    const next = ops.drop(model, String(e.active.id), e.over ? String(e.over.id) : null);
    if (next !== model) onChange(next);
  };
  return {
    sensors, removed, removeById, restoreRemoved, onDragEnd, dirty, leave, setLeave,
    /** the cancel button: asks first when something is unsaved */
    requestCancel: () => (dirty && guard ? setLeave({ kind: 'cancel' }) : onCancel()),
    /** the save went through: nothing is unsaved any more (the page moves on) */
    markSaved: () => setBaseline(snapshot(model)),
    /** «나가기» in the question */
    confirmLeave: () => { const to = leave; setLeave(null); setBaseline(snapshot(model)); if (to?.kind === 'link') (onNavigate ?? ((h: string) => window.location.assign(h)))(to.href); else onCancel(); },
  };
}

/** the question asked when something unsaved would be left behind */
export function LeaveDialog({ hands }: { hands: BlockHands }) {
  const t = useTranslations('cardTemplates');
  return (
    <ConfirmDialog open={hands.leave !== null} onOpenChange={(open) => { if (!open) hands.setLeave(null); }} title={t('leaveTitle')} description={t('leaveBody')} confirmLabel={t('leaveConfirm')} cancelLabel={t('leaveStay')} tone="danger" onConfirm={hands.confirmLeave} />
  );
}

/** the drag-and-drop area: the palette entries and the card list must both sit inside it */
export function BlockCanvasDnd({ hands, children }: { hands: BlockHands; children: ReactNode }) {
  return <DndContext sensors={hands.sensors} collisionDetection={blockDropTarget} onDragEnd={hands.onDragEnd}>{children}</DndContext>;
}

/** the card list: the «지웠어요 · 되돌리기» line, the sortable frames (the caller maps its blocks to `BlockFrame`s) and the strip under the last one */
export function BlockList({ hands, ids, children }: { hands: BlockHands; ids: string[]; children: ReactNode }) {
  const t = useTranslations('cardTemplates');
  return (
    <>
      {hands.removed ? (
        <div role="status" data-testid="builder-removed" className="flex min-w-0 items-center gap-2 rounded-ds-control border border-ds-line bg-ds-surface-sunk px-3 py-1.5 text-ds-small text-ds-ink-2">
          <span className="min-w-0 flex-1">{t('blockRemoved')}</span>
          <Button variant="quiet" onClick={hands.restoreRemoved}><Icon name="undo" />{t('undoRemove')}</Button>
        </div>
      ) : null}
      <div className="flex min-w-0 flex-col gap-2">
        <SortableContext items={ids} strategy={verticalListSortingStrategy}>{children}</SortableContext>
        <DropEnd empty={ids.length === 0} />
      </div>
    </>
  );
}
