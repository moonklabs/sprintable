'use client';

import { ChatCard } from '@/components/chat/cards/card-catalog';
import { isEntityCardKind } from '@/components/chat/cards/card-kinds';
import { getEntityHref } from '@/components/chat/embed-card';
import { useReadingPanel } from '@/components/chat/reading-panel-context';
import { useFlatHref } from '@/hooks/use-flat-href';
import { BlockCard } from './block-card';
import { presetIcon } from './block-presets';
import type { ChatBlock } from './block-types';

/**
 * story 5061 (K1) — the blocks of a chat message, drawn as ONE card. An object a block points at (a `ref` block · a progress item's `ref`) is drawn / opened by the card catalogue and the reading panel — the same parts every chat
 * card uses, read for THE VIEWER's own rights (a card of an object the viewer may not see is the catalogue's «not found», never the server's word for it).
 */
export function ChatBlocks({ blocks, preset }: { blocks: ChatBlock[]; preset?: string | null }) {
  const flatHref = useFlatHref();
  const panel = useReadingPanel();
  return (
    <BlockCard
      blocks={blocks}
      frame={{ icon: presetIcon(preset) }}
      renderRef={(kind, ref) => <ChatCard card={{ kind, ref }} />}
      onOpenItem={panel ? (item) => {
        const r = item.ref;
        if (!r || !isEntityCardKind(r.kind as never)) return;
        // 대상-프로젝트: 블록 항목에는 «종류 + 참조» 둘뿐이라 대상의 프로젝트를 모른다 — 이 주소는 옆 패널 아래쪽 «전체 보기» 폴백이고, 열린 미리보기가 응답의 자기 프로젝트로 다시 싣는다(EntityCard · embed-card와 같은 이유)
        const href = getEntityHref(r.kind as never, r.ref, flatHref);
        panel.open({ kind: 'entity', entityType: r.kind as never, entityId: r.ref, title: item.label, status: null, href });
      } : undefined}
    />
  );
}
