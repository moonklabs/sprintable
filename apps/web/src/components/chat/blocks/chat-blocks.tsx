'use client';

import { ChatCard } from '@/components/chat/cards/card-catalog';
import { isEntityCardKind } from '@/components/chat/cards/card-kinds';
import { getEntityHref } from '@/components/chat/embed-card';
import { useReadingPanel } from '@/components/chat/reading-panel-context';
import { useFlatHref } from '@/hooks/use-flat-href';
import type { BlockAnswers } from '@/lib/chat-block-answers';
import { ActionsAnswerBlock, ChoicesAnswerBlock } from './answer-blocks';
import { BlockCard } from './block-card';
import { presetIcon } from './block-presets';
import type { ChatBlock } from './block-types';

/** the blocks of a card that are NOT pressable (the one-card drawing) */
type PlainBlock = Exclude<ChatBlock, { type: 'choices' | 'actions' }>;

/**
 * story 5061 (K1) — the blocks of a chat message, drawn as ONE card. An object a block points at (a `ref` block · a progress item's `ref`) is drawn / opened by the card catalogue and the reading panel — the same parts e
 * card uses, read for THE VIEWER's own rights (a card of an object the viewer may not see is the catalogue's «not found», never the server's word for it).
 *
 * story 5062 (K2): a `choices` / `actions` block is a card of its OWN in the stack (a question to answer is not a row of a report): the blocks around it keep their one card each, in order, and the
 * answer blocks sit between them. They need the room and the message (what a press names) and the answers that already stand (`block_answers`).
 */
export function ChatBlocks({ blocks, preset, conversationId, messageId, answers = null }: { blocks: ChatBlock[]; preset?: string | null; conversationId?: string; messageId?: string; answers?: BlockAnswers | null }) {
  const flatHref = useFlatHref();
  const panel = useReadingPanel();
  const canAnswer = Boolean(conversationId && messageId);
  // runs of the blocks that are not pressable keep ONE card; a pressable block (with an address to answer to) stands between the runs
  const parts: Array<{ kind: 'run'; blocks: PlainBlock[] } | { kind: 'answer'; block: Extract<ChatBlock, { type: 'choices' | 'actions' }> }> = [];
  for (const b of blocks) {
    if ((b.type === 'choices' || b.type === 'actions') && canAnswer) { parts.push({ kind: 'answer', block: b }); continue; }
    if (b.type === 'choices' || b.type === 'actions') continue; // (nowhere to send a press from: not drawn as something it cannot be)
    const last = parts[parts.length - 1];
    if (last && last.kind === 'run') last.blocks.push(b);
    else parts.push({ kind: 'run', blocks: [b] });
  }
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {parts.map((p, i) => (p.kind === 'run' ? (
        <BlockCard
          key={i}
          blocks={p.blocks}
          // (the kind icon of the form (K5b) is the card's: the FIRST run wears it)
          frame={i === 0 ? { icon: presetIcon(preset) } : undefined}
          renderRef={(kind, ref) => <ChatCard card={{ kind, ref }} />}
          onOpenItem={panel ? (item) => {
            const r = item.ref;
            if (!r || !isEntityCardKind(r.kind as never)) return;
            // 대상-프로젝트: 블록 항목에는 «종류 + 참조» 둘뿐이라 대상의 프로젝트를 모른다 — 이 주소는 옆 패널 아래쪽 «전체 보기» 폴백이고, 열린 미리보기가 응답의 자기 프로젝트로 다시 싣는다(EntityCard · embed-card와 같은 이유)
            const href = getEntityHref(r.kind as never, r.ref, flatHref);
            panel.open({ kind: 'entity', entityType: r.kind as never, entityId: r.ref, title: item.label, status: null, href });
          } : undefined}
        />
      ) : p.block.type === 'choices' ? (
        <ChoicesAnswerBlock key={i} block={p.block} conversationId={conversationId!} messageId={messageId!} answers={answers} />
      ) : (
        <ActionsAnswerBlock key={i} block={p.block} conversationId={conversationId!} messageId={messageId!} answers={answers} />
      )))}
    </div>
  );
}
