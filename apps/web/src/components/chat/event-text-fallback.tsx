'use client';

import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { composeEventBodyFallback, entityLinksToLabels } from './event-block-card';
import { BlockCard } from './blocks/block-card';
import type { ChatBlockV2 } from './blocks/block-types';

// the bubble has no organization domain labels at hand (reading them per bubble would be one request per message): a status the org renamed shows the standard label, an unknown slug shows as it is
const NO_DOMAIN_LABELS = { statusLabel: () => undefined, entityTypeLabel: () => undefined };

/**
 * story 4921 — the body of a chat bubble / v3 message for an event message drawn as text (no card template · definitions unread · an old message): the head, the person's own words and the other fields as a
 * readable list. The machine header («[이벤트] preset.x») and raw key names never show; the content is not dropped.
 */
export function EventTextFallback({ content, eventKey, payload, refs, definition, eventDefinitionName, renderWords }: {
  content: string;
  eventKey?: string;
  payload?: Record<string, unknown>;
  refs?: Record<string, unknown>;
  definition?: { name?: string | null; payload_schema?: Record<string, unknown> } | null;
  eventDefinitionName?: (key: string) => string | undefined;
  /** story 4925 — how the person's own words are drawn: the chat bubble gives its markdown renderer (a reference becomes the same chip as in any message); without one the words are plain text and a reference reads as its label — its id never shows */
  renderWords?: (words: string) => ReactNode;
}) {
  const tChats = useTranslations('chats');
  const tBoard = useTranslations('board');
  const tCage = useTranslations('cage');
  const tDashboard = useTranslations('dashboard');
  const tEventCard = useTranslations('eventCard');
  const tOutcomeLoop = useTranslations('outcomeLoop');
  const domainLabels = NO_DOMAIN_LABELS;
  const model = composeEventBodyFallback(content, eventKey, payload, refs, definition, {
    tBoard, tCage, tDashboard, tEventCard, tEntity: tChats, tOutcomeLoop, domainLabels, eventDefinitionName,
  });
  if (!model) return null;
  // story 5067 (K1b): the same card as every other event — the head, the person's words and the other fields are the chat blocks' own parts (an event drawn as text is a card with fewer parts, not another shape)
  const wordsBlock: ChatBlockV2 | null = model.words ? { type: 'text', text: renderWords ? model.words : entityLinksToLabels(model.words) } : null;
  const blocks: ChatBlockV2[] = [
    { type: 'header', text: model.head },
    ...(wordsBlock ? [wordsBlock] : []),
    ...(model.items.length > 0 ? [{ type: 'fields', fields: model.items.map((it) => ({ label: it.label, value: it.value })) } as ChatBlockV2] : []),
  ];
  return (
    <div data-testid="event-text-fallback" className="min-w-0 text-left">
      <BlockCard
        blocks={blocks}
        renderBlock={(b) => (renderWords && b === wordsBlock && b.type === 'text' ? <div className="whitespace-pre-wrap text-ds-body text-ds-ink [overflow-wrap:anywhere]">{renderWords(b.text)}</div> : undefined)}
      />
    </div>
  );
}
