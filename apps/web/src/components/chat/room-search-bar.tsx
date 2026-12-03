'use client';

// story 5060 — «find a word inside this room»: the bar above the lines (the word · which hit of how many · ↑ ↓ · close) and the list of hits under it (who · when · the piece of the line with the word marked).
// Pressing a hit — or ↑ ↓ / Enter — asks the room to GO to that line (`onJump`, however old it is: the room reads the window around it). This part only asks the server (use-room-search) and draws the answers:
//   idle (nothing typed) · loading · hits · none · error (with a retry) · a word that is too long. A long line shows as a short piece (2 lines) — never the whole line.
// Keys in the field: Enter / ↓ = the next (older) hit · Shift+Enter / ↑ = the previous (newer) hit · Esc = close. A Korean word is composed by an IME: Enter while composing only ends the composition.

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslations } from 'next-intl';
import { IconButton } from '@/components/ds/icon-button';
import { Icon } from '@/components/ds/icon';
import { Input } from '@/components/ds/input';
import { Chip } from '@/components/ds/chip';
import { Button } from '@/components/ds/button';
import { highlightParts } from './room-search-highlight';
import { ROOM_SEARCH_WORD_MAX, useRoomSearch, type RoomSearchHit } from './use-room-search';

export interface RoomSearchBarProps {
  open: boolean;
  /** grows each time the room asks to open (or refocus) the bar — pressing ⌘F while it is open puts the caret back in the field */
  focusSeq?: number;
  onClose: () => void;
  apiPrefix: string;
  roomId: string;
  /** go to this line (the room reads the window around it when it is not on the screen) */
  onJump: (hit: RoomSearchHit) => void;
  /** a time as the viewer reads it (the room's own formatter — the viewer's zone) */
  formatTime: (iso: string) => string;
  /** a phone: the list folds away after a hit is chosen so the line it went to is on the screen */
  foldListOnChoose?: boolean;
  /** one line under the field (e.g. «that line could not be reached») */
  notice?: string | null;
}

function Snippet({ hit, word }: { hit: RoomSearchHit; word: string }) {
  return (
    <span className="line-clamp-2 break-words text-ds-body text-ds-ink">
      {hit.cutBefore ? '…' : null}
      {highlightParts(hit.snippet, word).map((p, i) => (
        p.hit
          ? <mark key={i} className="rounded-ds-tag bg-ds-action-soft px-0.5 font-semibold text-ds-ink">{p.text}</mark>
          : <span key={i}>{p.text}</span>
      ))}
      {hit.cutAfter ? '…' : null}
    </span>
  );
}

export function RoomSearchBar({ open, focusSeq = 0, onClose, apiPrefix, roomId, onJump, formatTime, foldListOnChoose = false, notice = null }: RoomSearchBarProps) {
  const t = useTranslations('chats');
  const tc = useTranslations('common');
  const s = useRoomSearch({ apiPrefix, roomId, open });
  const { hits, activeIndex, setActiveIndex, hasMore, loadMore, loadingMore, status, word } = s;
  const inputRef = useRef<HTMLInputElement>(null);
  const activeRowRef = useRef<HTMLLIElement>(null);
  // the list is folded for ONE opening of the bar (`focusSeq` is the number of that opening): a new opening, typing or the field's focus unfolds it
  const [foldedSeq, setFoldedSeq] = useState<number | null>(null);
  const folded = foldedSeq !== null && foldedSeq === focusSeq;

  // opening puts the caret in the field (⌘F, the header magnifier) — and every re-open starts with the list unfolded
  useEffect(() => {
    if (!open) return;
    const id = window.requestAnimationFrame(() => { inputRef.current?.focus(); inputRef.current?.select(); });
    return () => window.cancelAnimationFrame(id);
  }, [open, focusSeq]);

  useEffect(() => { activeRowRef.current?.scrollIntoView?.({ block: 'nearest' }); }, [activeIndex]);

  const activate = useCallback((index: number, fromList: boolean) => {
    const hit = hits[index];
    if (!hit) return;
    setActiveIndex(index);
    if (fromList && foldListOnChoose) setFoldedSeq(focusSeq);
    onJump(hit);
  }, [hits, onJump, setActiveIndex, foldListOnChoose, focusSeq]);

  // «the next hit» past the last loaded one asks the server for the next page first, then goes on (a page of 20 is not the end of what the room has)
  const step = useCallback((delta: 1 | -1) => {
    if (status !== 'ok' || hits.length === 0) return;
    const next = activeIndex === -1 ? 0 : activeIndex + delta;
    if (next < 0) return;
    if (next >= hits.length) {
      if (hasMore) {
        const at = hits.length;
        void loadMore().then((added) => { const first = added[0]; if (first) { setActiveIndex(at); onJump(first); } });
      }
      return;
    }
    activate(next, false);
  }, [activate, activeIndex, hasMore, hits.length, loadMore, onJump, setActiveIndex, status]);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.key === 'Process' || e.keyCode === 229) return; // the IME is still composing the word (229 = the legacy signal some browsers give while composing)
    if (e.key === 'Escape') { e.preventDefault(); onClose(); return; }
    if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); step(1); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); step(-1); }
  };

  if (!open) return null;

  const showList = !folded && (status === 'ok' || status === 'empty' || status === 'error' || status === 'loading' || status === 'tooLong');
  const countText = status === 'ok'
    ? t(hasMore ? 'roomSearchCountMore' : 'roomSearchCount', { current: activeIndex + 1 > 0 ? activeIndex + 1 : '–', total: hits.length })
    : '';

  return (
    <section role="search" aria-label={t('roomSearchLabel')} data-testid="room-search" className="flex-shrink-0 border-b border-ds-line bg-ds-background">
      {/* the field takes the whole first line on a narrow screen; the count and the three presses wrap to a second line there (on a wide one all sit on one line) — a 320 phone left the field 76 px wide when all five shared one row */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-4 py-2 lg:px-6">
        <div className="flex min-w-0 flex-1 basis-[12rem] items-center gap-2">
          <Icon name="search" size="sm" className="shrink-0 text-ds-ink-3" />
          <Input
            ref={inputRef}
            type="search"
            value={s.query}
            onChange={(e) => { s.setQuery(e.target.value); setFoldedSeq(null); }}
            onFocus={() => setFoldedSeq(null)}
            onKeyDown={onKeyDown}
            placeholder={t('roomSearchPlaceholder')}
            aria-label={t('roomSearchLabel')}
            enterKeyHint="search"
            autoComplete="off"
            data-testid="room-search-input"
            className="min-w-0 flex-1"
          />
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <span data-testid="room-search-count" aria-live="polite" className="whitespace-nowrap text-ds-small tabular-nums text-ds-ink-3">{countText}</span>
          <IconButton icon="expand_less" label={t('roomSearchPrev')} data-testid="room-search-prev" disabled={status !== 'ok' || activeIndex <= 0} onClick={() => step(-1)} />
          <IconButton icon="expand_more" label={t('roomSearchNext')} data-testid="room-search-next" disabled={status !== 'ok' || (activeIndex >= hits.length - 1 && !hasMore)} onClick={() => step(1)} />
          <IconButton icon="close" label={t('roomSearchClose')} data-testid="room-search-close" onClick={onClose} />
        </div>
      </div>

      {notice ? <p role="status" data-testid="room-search-notice" className="px-4 pb-2 text-ds-small text-ds-ink-2 lg:px-6">{notice}</p> : null}

      {showList ? (
        <div className="max-h-[min(40vh,22rem)] overflow-y-auto border-t border-ds-line px-2 pb-2" data-testid="room-search-list">
          {status === 'loading' ? (
            <p role="status" className="px-3 py-3 text-ds-small text-ds-ink-3" data-testid="room-search-loading">{t('roomSearchLoading')}</p>
          ) : status === 'tooLong' ? (
            <p role="status" className="px-3 py-3 text-ds-small text-ds-ink-3" data-testid="room-search-toolong">{t('roomSearchTooLong', { max: ROOM_SEARCH_WORD_MAX })}</p>
          ) : status === 'empty' ? (
            <p role="status" className="px-3 py-3 text-ds-small text-ds-ink-3" data-testid="room-search-empty">{t('roomSearchEmpty', { word })}</p>
          ) : status === 'error' ? (
            <div role="status" className="flex flex-wrap items-center gap-2 px-3 py-3" data-testid="room-search-error">
              <span className="text-ds-small text-ds-ink-2">{t('roomSearchError')}</span>
              <Button type="button" variant="secondary" onClick={s.retry}>{tc('retry')}</Button>
            </div>
          ) : (
            <>
              <ul className="flex flex-col" data-testid="room-search-hits">
                {hits.map((hit, i) => {
                  const isActive = i === activeIndex;
                  return (
                    <li key={hit.id} ref={isActive ? activeRowRef : undefined}>
                      <Button
                        type="button"
                        variant="quiet"
                        data-testid="room-search-hit"
                        aria-current={isActive ? 'true' : undefined}
                        aria-label={t('roomSearchHitLabel', { n: i + 1, name: hit.sender?.name || t('roomSearchUnknownSender'), time: formatTime(hit.createdAt), snippet: hit.snippet })}
                        onClick={() => activate(i, true)}
                        className={`h-auto w-full min-w-0 flex-col items-stretch justify-start gap-0.5 whitespace-normal px-3 py-2 text-left font-normal touch:min-h-ds-touch ${isActive ? 'bg-ds-surface-high' : ''}`}
                      >
                        <span className="flex min-w-0 items-center gap-2 text-ds-small text-ds-ink-3">
                          <span className="min-w-0 truncate font-semibold text-ds-ink-2">{hit.sender?.name || t('roomSearchUnknownSender')}</span>
                          <span className="shrink-0 tabular-nums">{formatTime(hit.createdAt)}</span>
                          {hit.threadId ? <Chip>{t('roomSearchReplyTag')}</Chip> : null}
                        </span>
                        <Snippet hit={hit} word={word} />
                      </Button>
                    </li>
                  );
                })}
              </ul>
              {hasMore ? (
                <div className="flex items-center gap-2 px-3 pt-1">
                  <Button type="button" variant="secondary" disabled={loadingMore} onClick={() => void loadMore()} data-testid="room-search-more">
                    {loadingMore ? t('roomSearchLoading') : t('roomSearchMore')}
                  </Button>
                  {s.moreFailed ? <span role="status" className="text-ds-small text-ds-ink-2">{t('roomSearchError')}</span> : null}
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}
