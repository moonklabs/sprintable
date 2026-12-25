'use client';

import { useTranslations } from 'next-intl';
import { ChatCard } from '@/components/chat/cards/card-catalog';
import { isEntityCardKind } from '@/components/chat/cards/card-kinds';
import { getEntityHref } from '@/components/chat/embed-card';
import { useReadingPanelForCard } from '@/components/chat/reading-panel-context';
import { useFlatHref } from '@/hooks/use-flat-href';
import { OnMainComputerLine } from '@/components/chat/on-main-computer-line';
import { chatOnlyCardReadable, useChatOnlyScreen } from '@/lib/chat-only-screen';
import type { BlockAnswers } from '@/lib/chat-block-answers';
import { ActionsAnswerBlock, ChoicesAnswerBlock } from './answer-blocks';
import { FormAnswerBlock } from './form-answer-block';
import { BlockCard } from './block-card';
import { presetIcon } from './block-presets';
import { isAnswerBlock, type ChatBlock } from './block-types';
import { useViewerClockText } from '@/components/viewer-time-zone';
import { VIEWER_TIME_OPTIONS } from '@/lib/viewer-time-zone';
import { UpdatedLine } from './v2-blocks';

/**
 * story 5061 (K1) — the blocks of a chat message, drawn as ONE card. An object a block points at (a `ref` block · a progress item's `ref`) is drawn / opened by the card catalogue and the reading panel — the same parts e
 * card uses, read for THE VIEWER's own rights (a card of an object the viewer may not see is the catalogue's «not found», never the server's word for it).
 *
 * story 5062 (K2): a `choices` / `actions` block is drawn INSIDE this same card (one message = one card: the head · the question · the buttons on one ground — never a box each); it needs the room and the message (what a
 * press names) and the answers that already stand (`block_answers`); with no address to answer to it is not drawn (a button that cannot send is no button).
 */
export function ChatBlocks({ blocks, preset, conversationId, messageId, answers = null, updated = null }: { blocks: ChatBlock[]; preset?: string | null; conversationId?: string; messageId?: string; answers?: BlockAnswers | null; updated?: { n: number; at: string } | null }) {
  const chatOnly = useChatOnlyScreen(); // story 5215: the second computer's screen reads no object for a card
  const flatHref = useFlatHref();
  const updatedTime = useViewerClockText(updated?.at ?? 0, VIEWER_TIME_OPTIONS); // (hooks first — the line below is drawn only when the card was updated)
  const panel = useReadingPanelForCard(); // (story 5228: with `chatOnly` a progress item opens only for a story / a document — see onOpenItem)
  const t = useTranslations('chats');
  const canAnswer = Boolean(conversationId && messageId);
  // what is drawn: with no address to answer to a pressable block is dropped BEFORE the card is built (a card of nothing but it would be an empty frame, and a trailing `context` would stop being the foot); the first `header` —
  // wherever the agent put it — is the card's head
  const shown = blocks.filter((b) => canAnswer || !isAnswerBlock(b));
  if (shown.length === 0) return null;
  const headAt = shown.findIndex((b) => b.type === 'header');
  const ordered = headAt > 0 ? [shown[headAt]!, ...shown.slice(0, headAt), ...shown.slice(headAt + 1)] : shown;
  // a decision that still waits for a hand wears the needs-hand bar WITH its word (the K1 look of an open decision)
  const waiting = canAnswer && ordered.some((b) => isAnswerBlock(b) && !answers?.[String(b.index)]);
  return (
    <BlockCard
      blocks={ordered}
      // (story 5066 K5c-2: a card that was updated in place says so in its foot — «업데이트됨 · 시각 · n번째»)
      frame={{ icon: presetIcon(preset), ...(waiting ? { needsHand: t('blockChoicesNeedsHand') } : {}), ...(updated ? { foot: <UpdatedLine time={updatedTime} n={updated.n} /> } : {}) }}
      answerSlot={canAnswer ? (b) => (b.type === 'choices'
        ? <ChoicesAnswerBlock block={b} conversationId={conversationId!} messageId={messageId!} answers={answers} />
        : b.type === 'form'
          ? <FormAnswerBlock block={b} conversationId={conversationId!} messageId={messageId!} answers={answers} />
          : <ActionsAnswerBlock block={b} conversationId={conversationId!} messageId={messageId!} answers={answers} />) : undefined}
      renderRef={(kind, ref) => (chatOnly && !chatOnlyCardReadable(kind) ? <OnMainComputerLine what="card" /> : <ChatCard card={{ kind, ref }} />)} // (story 5228: a story's and a document's card are read here through rows the gateway carries; the other kinds keep the line)
      onOpenItem={panel ? (item) => {
        const r = item.ref;
        if (!r || !isEntityCardKind(r.kind as never)) return;
        if (chatOnly && !chatOnlyCardReadable(r.kind)) return;
        // 대상-프로젝트: 블록 항목에는 «종류 + 참조» 둘뿐이라 대상의 프로젝트를 모른다 — 이 주소는 옆 패널 아래쪽 «전체 보기» 폴백이고, 열린 미리보기가 응답의 자기 프로젝트로 다시 싣는다(EntityCard · embed-card와 같은 이유)
        const href = getEntityHref(r.kind as never, r.ref, flatHref);
        panel.open({ kind: 'entity', entityType: r.kind as never, entityId: r.ref, title: item.label, status: null, href });
      } : undefined}
    />
  );
}
