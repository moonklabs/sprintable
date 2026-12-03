import { useEffect, useRef } from 'react';
import { useSseMultiplexerContext } from '@/components/realtime-provider';
import { announceChatMessageUpdated, parseMessageUpdatedFrame } from '@/lib/chat-message-updated';
import { createSeenIdTracker, shouldSuppressDuplicateSseEvent } from '@/lib/realtime/sse-event-dedup';

/**
 * story 5066 (K5c-2) — an agent updated a card of blocks in place: the server's `conversation.message_updated` frame (ids and moments only) becomes the local «message updated» announcement, which the open room turns into a fresh read of that one message.
 * Mounted ONCE, by the chats layout (as `useChatMessageDeletedSse` is) — a frame is parsed and announced once per tab.
 */
export function useChatMessageUpdatedSse(): void {
  const mux = useSseMultiplexerContext();
  // this hook's own dedup tracker: the frame is a transient one (no DB Event row) — a copy from the stream's replay buffer after a reconnect and the live copy are one frame here
  const seenIdsRef = useRef(createSeenIdTracker());
  useEffect(() => {
    if (!mux) return;
    return mux.subscribe('conversation.message_updated', (raw: string) => {
      if (shouldSuppressDuplicateSseEvent(raw, seenIdsRef.current)) return;
      const detail = parseMessageUpdatedFrame(raw);
      if (detail) announceChatMessageUpdated(detail);
    });
  }, [mux]);
}
