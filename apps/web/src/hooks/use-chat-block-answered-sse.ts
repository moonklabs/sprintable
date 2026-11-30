import { useEffect, useRef } from 'react';
import { useSseMultiplexerContext } from '@/components/realtime-provider';
import { announceChatBlockAnswered, parseBlockAnsweredFrame } from '@/lib/chat-block-answers';
import { createSeenIdTracker, shouldSuppressDuplicateSseEvent } from '@/lib/realtime/sse-event-dedup';

/**
 * story 5062 (K2) — another tab · another person pressed a button of a card: the server's `conversation.block_answered` frame becomes the local «block answered» announcement, which the open room and its
 * thread panel each listen to (the card turns into «○○님의 선택: B» without a reload). Mounted ONCE, by the chats layout (as `useChatMessageDeletedSse` is).
 */
export function useChatBlockAnsweredSse(): void {
  const mux = useSseMultiplexerContext();
  const seenIdsRef = useRef(createSeenIdTracker());
  useEffect(() => {
    if (!mux) return;
    return mux.subscribe('conversation.block_answered', (raw: string) => {
      if (shouldSuppressDuplicateSseEvent(raw, seenIdsRef.current)) return;
      const detail = parseBlockAnsweredFrame(raw);
      if (detail) announceChatBlockAnswered(detail);
    });
  }, [mux]);
}
