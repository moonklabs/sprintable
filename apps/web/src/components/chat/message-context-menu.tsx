'use client';

import { useEffect, useLayoutEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { MessageSquareReply, Copy, ShieldOff, Trash2, Quote, ImageDown, Download } from 'lucide-react';
import { Button } from '@/components/ui/button';

export interface CiteAction {
  /** story #2265(C-7) PR2 — 아직 선택 중이 아니면 "start"(여기부터), 이미 다른 메시지가
   * anchor로 찍힌 중이면 "end"(여기까지). 라벨/판단은 호출부(use-message-range-selection
   * 소비부)가 정하고, 이 메뉴는 그 결정을 그대로 그린다. */
  kind: 'start' | 'end';
  onSelect: () => void;
}

interface MessageContextMenuProps {
  x: number;
  y: number;
  isMine: boolean;
  onReply: () => void;
  onCopy: () => void;
  /** story 4855 — the text selected in the message when the menu opened; non-empty adds «Copy selection» above «Copy whole message». */
  selectedText?: string;
  onCopySelection?: () => void;
  /** Omitted: no «delete» item (a press that does nothing is never offered). */
  onDelete?: () => void;
  onClose: () => void;
  /** 생략하면(undefined) 인용 항목 자체를 안 그린다 — 기존 호출부 무변경 보장. */
  citeAction?: CiteAction;
  /** story #2319 — 이미 tombstone된 메시지는 「삭제」를 다시 제시하지 않는다(no-op 액션 노출 금지). */
  isDeleted?: boolean;
  /** story #2349 — 생략하면(undefined) 「사용자 차단」 항목 자체를 안 그린다. 자기 메시지엔
   * 안 뜬다(isMine 게이트, 아래 렌더 조건). 「차단」이 이 제품에서 이미 세 뜻으로 쓰여
   * 대상을 명시한다(유나 규격) — 라벨은 "차단"이 아니라 "사용자 차단"이어야 한다. */
  onBlock?: () => void;
  /** story 5073 — given only when the right-click landed on a PICTURE of the message: «copy image» · «save image» of that picture come first. Omitted = the menu is what it was. */
  imageActions?: { onCopyImage: () => void; /** story 5254 — absent on a screen whose app cannot save a file: no row, not a row that does nothing */ onSaveImage?: () => void };
  /** story 5073 — the big picture view's own right-click: ONLY the picture's two items (the same menu, no message items) */
  imageOnly?: boolean;
}

export function MessageContextMenu({ x, y, isMine, onReply, onCopy, selectedText, onCopySelection, onDelete, onClose, citeAction, isDeleted = false, onBlock, imageActions, imageOnly = false }: MessageContextMenuProps) {
  // story #3776(1층A) — "사용자 차단" 항목, chats ns의 기존 blockUserConfirmConfirm 키 재사용.
  const tChats = useTranslations('chats');
  // story #3776(1층B) — "삭제", common ns의 기존 delete 키 재사용.
  const tc = useTranslations('common');
  const menuRef = useRef<HTMLDivElement>(null);

  // Close on outside click or Escape
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  // Clamp menu inside viewport — first by an estimate (no flash), then by the menu's own measured size (a longer label such as «Copy whole message» is wider than 160px)
  const menuW = 160;
  const hasSelection = Boolean(selectedText && onCopySelection);
  const menuH = imageOnly ? 80 : (isMine && !isDeleted && onDelete ? 125 : 80) + (hasSelection ? 36 : 0) + (citeAction ? 36 : 0) + (!isMine && onBlock ? 36 : 0) + (imageActions ? 73 : 0);
  const estimated = { left: Math.min(x, window.innerWidth - menuW - 8), top: Math.min(y, window.innerHeight - menuH - 8) };
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    el.style.left = `${Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))}px`;
    el.style.top = `${Math.max(8, Math.min(y, window.innerHeight - rect.height - 8))}px`;
  }, [x, y]);

  return (
    <div
      ref={menuRef}
      role="menu"
      // story #3000 로드맵 PR-B(L1) — floating 팝업은 --elev-overlay(오버레이 전용) 토큰으로.
      className="fixed z-50 min-w-40 overflow-hidden rounded-lg border border-border bg-popover py-1 shadow-[var(--elev-overlay)]"
      style={estimated}
    >
      {imageActions && (
        <>
          <Button
            type="button"
            variant="ghost"
            role="menuitem"
            onClick={() => { imageActions.onCopyImage(); onClose(); }}
            className="flex h-auto min-h-0 w-full min-w-0 justify-start gap-2.5 whitespace-nowrap rounded-none border-0 px-3 py-2 text-sm font-normal touch:min-h-ds-touch"
          >
            <ImageDown className="size-ds-icon-sm text-muted-foreground" />
            {tChats('imageCopy')}
          </Button>
          {imageActions.onSaveImage && (
          <Button
            type="button"
            variant="ghost"
            role="menuitem"
            onClick={() => { imageActions.onSaveImage?.(); onClose(); }}
            className="flex h-auto min-h-0 w-full min-w-0 justify-start gap-2.5 whitespace-nowrap rounded-none border-0 px-3 py-2 text-sm font-normal touch:min-h-ds-touch"
          >
            <Download className="size-ds-icon-sm text-muted-foreground" />
            {tChats('imageSave')}
          </Button>
          )}
          {!imageOnly && <div className="my-1 border-t border-border" />}
        </>
      )}
      {!imageOnly && (
      <>
      <button
        type="button"
        role="menuitem"
        onClick={() => { onReply(); onClose(); }}
        className="flex w-full items-center gap-2.5 whitespace-nowrap px-3 py-2 text-sm hover:bg-muted touch:min-h-ds-touch"
      >
        <MessageSquareReply className="size-ds-icon-sm text-muted-foreground" />
        {tChats('replyToMessage')}
      </button>
      {hasSelection && (
        <Button
          type="button"
          variant="ghost"
          role="menuitem"
          onClick={() => { onCopySelection?.(); onClose(); }}
          className="flex h-auto min-h-0 w-full min-w-0 justify-start gap-2.5 whitespace-nowrap rounded-none border-0 px-3 py-2 text-sm font-normal touch:min-h-ds-touch"
        >
          <Copy className="size-ds-icon-sm text-muted-foreground" />
          {tChats('copySelection')}
        </Button>
      )}
      <button
        type="button"
        role="menuitem"
        onClick={() => { onCopy(); onClose(); }}
        className="flex w-full items-center gap-2.5 whitespace-nowrap px-3 py-2 text-sm hover:bg-muted touch:min-h-ds-touch"
      >
        <Copy className="size-ds-icon-sm text-muted-foreground" />
        {tChats('copyMessage')}
      </button>
      {!isMine && onBlock && (
        <button
          type="button"
          role="menuitem"
          onClick={() => { onBlock(); onClose(); }}
          className="flex w-full items-center gap-2.5 whitespace-nowrap px-3 py-2 text-sm hover:bg-muted touch:min-h-ds-touch"
        >
          <ShieldOff className="size-ds-icon-sm text-muted-foreground" />
          {tChats('blockUserConfirmConfirm')}
        </button>
      )}
      {citeAction && (
        <button
          type="button"
          role="menuitem"
          onClick={() => { citeAction.onSelect(); onClose(); }}
          className="flex w-full items-center gap-2.5 whitespace-nowrap px-3 py-2 text-sm hover:bg-muted touch:min-h-ds-touch"
        >
          <Quote className="size-ds-icon-sm text-muted-foreground" />
          {citeAction.kind === 'start' ? tChats('citeFromHere') : tChats('citeToHere')}
        </button>
      )}
      {isMine && !isDeleted && onDelete && (
        <>
          <div className="my-1 border-t border-border" />
          <button
            type="button"
            role="menuitem"
            onClick={() => { onDelete(); onClose(); }}
            className="flex w-full items-center gap-2.5 whitespace-nowrap px-3 py-2 text-sm text-foreground hover:bg-destructive-tint touch:min-h-ds-touch"
          >
            <Trash2 className="size-ds-icon-sm" />
            {tc('delete')}
          </button>
        </>
      )}
      </>
      )}
    </div>
  );
}
