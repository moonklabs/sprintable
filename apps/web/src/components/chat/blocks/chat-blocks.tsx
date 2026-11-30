'use client';

import { ChatCard } from '@/components/chat/cards/card-catalog';
import { isEntityCardKind } from '@/components/chat/cards/card-kinds';
import { getEntityHref } from '@/components/chat/embed-card';
import { useReadingPanel } from '@/components/chat/reading-panel-context';
import { useFlatHref } from '@/hooks/use-flat-href';
import { BlockCard } from './block-card';
import type { ChatBlock } from './block-types';

/**
 * story 5061 (K1) — the blocks of a chat message, drawn as ONE card. An object a block points at (a `ref` block · a progress item's `ref`) is drawn / opened by the card catalogue and the reading panel — the same parts every chat
 * card uses, read for THE VIEWER's own rights (a card of an object the viewer may not see is the catalogue's «not found», never the server's word for it).
 */
export function ChatBlocks({ blocks }: { blocks: ChatBlock[] }) {
  const flatHref = useFlatHref();
  const panel = useReadingPanel();
  return (
    <BlockCard
      blocks={blocks}
      renderRef={(kind, ref) => <ChatCard card={{ kind, ref }} />}
      onOpenItem={panel ? (item) => {
        const r = item.ref;
        if (r && isEntityCardKind(r.kind as never)) panel.open({ kind: 'entity', entityType: r.kind as never, entityId: r.ref, title: item.label, status: null, href: getEntityHref(r.kind as never, r.ref, flatHref) });
      } : undefined}
    />
  );
}
