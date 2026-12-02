/**
 * story 5066 (K5c-2) — «a card was updated in place» as a window event between the SSE frame and the open room. The server's `conversation.message_updated` frame carries IDS AND MOMENTS ONLY (never the blocks or the words):
 * each screen reads the message again, with its own rights — so what one viewer may see is never decided by another's frame.
 */
export const CHAT_MESSAGE_UPDATED_EVENT = 'sprintable:chat-message-updated';

export interface ChatMessageUpdatedDetail {
  conversationId: string;
  messageId: string;
  threadId: string | null;
  /** the message's own moment, as the server sent it */
  createdAt: string;
  /** when it was updated, as the server sent it */
  updatedAt: string | null;
}

/** the server's frame `{ event_type, conversation_id, id, thread_id, created_at, updated_at, recipient_id }` as an announcement; null when it is not one */
export function parseMessageUpdatedFrame(raw: string | Record<string, unknown>): ChatMessageUpdatedDetail | null {
  let data: unknown = raw;
  if (typeof raw === 'string') {
    try { data = JSON.parse(raw); } catch { return null; }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const f = data as Record<string, unknown>;
  if (typeof f.conversation_id !== 'string' || typeof f.id !== 'string' || typeof f.created_at !== 'string') return null;
  return {
    conversationId: f.conversation_id,
    messageId: f.id,
    threadId: typeof f.thread_id === 'string' ? f.thread_id : null,
    createdAt: f.created_at,
    updatedAt: typeof f.updated_at === 'string' ? f.updated_at : null,
  };
}

export function announceChatMessageUpdated(detail: ChatMessageUpdatedDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<ChatMessageUpdatedDetail>(CHAT_MESSAGE_UPDATED_EVENT, { detail }));
}

/** subscribe; returns the unsubscribe */
export function onChatMessageUpdated(handler: (detail: ChatMessageUpdatedDetail) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const listener = (e: Event) => handler((e as CustomEvent<ChatMessageUpdatedDetail>).detail);
  window.addEventListener(CHAT_MESSAGE_UPDATED_EVENT, listener);
  return () => window.removeEventListener(CHAT_MESSAGE_UPDATED_EVENT, listener);
}

/**
 * the list with ONE message refreshed from a fresh read of it — only what an update changes (`blocks` · `preset` · `updated` · the words), nothing else of the local copy (a row's own state stays). The same list comes back when the message is not
 * in it, is a tombstone here, or when nothing differs — so a frame for a message this screen never loaded changes nothing.
 */
export function withMessageRefreshed<T extends { id: string; content?: string; deleted_at?: string | null; blocks?: unknown; preset?: string | null; words_are_summary?: boolean | null; updated?: unknown; corrected_by?: unknown }>(list: T[], fresh: T): T[] {
  let changed = false;
  const next = list.map((m) => {
    if (m.id !== fresh.id || m.deleted_at || fresh.deleted_at) return m;
    if (m.blocks === fresh.blocks && m.preset === fresh.preset && m.words_are_summary === fresh.words_are_summary && m.updated === fresh.updated && m.content === fresh.content && m.corrected_by === fresh.corrected_by) return m;
    if (JSON.stringify([m.blocks, m.preset, m.words_are_summary, m.updated, m.content, m.corrected_by]) === JSON.stringify([fresh.blocks, fresh.preset, fresh.words_are_summary, fresh.updated, fresh.content, fresh.corrected_by])) return m;
    changed = true;
    return { ...m, blocks: fresh.blocks, preset: fresh.preset, words_are_summary: fresh.words_are_summary, updated: fresh.updated, content: fresh.content, corrected_by: fresh.corrected_by };
  });
  return changed ? next : list;
}
