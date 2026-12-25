/**
 * story 5062 (K2) — a person pressed a button of an agent's card (`choices` / `actions` block): the answer that STANDS for a block, as a window event between the places that hold copies of the message
 * (the room · its thread panel), the same way `chat-message-deleted.ts` carries a delete. Two sources: this screen's own press (the answer the server returned — or the one that already stood: a 409
 * carries it) and the server's `conversation.block_answered` frame (another tab · another person).
 */
export interface BlockAnswer {
  value: string;
  label: string;
  by: { id: string; name: string | null };
  at: string;
  /** story 5242 — a sent `form` block: what was sent ({field id: value}); the `value` is then «submitted» and the `label` the words of it */
  values?: Record<string, unknown>;
}
/** `{ "<block index in the STORED list>": answer }` */
export type BlockAnswers = Record<string, BlockAnswer>;

export const CHAT_BLOCK_ANSWERED_EVENT = 'sprintable:chat-block-answered';

export interface ChatBlockAnsweredDetail {
  conversationId: string;
  messageId: string;
  blockIndex: number;
  answer: BlockAnswer;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function parseAnswer(v: unknown): BlockAnswer | null {
  if (!isObj(v) || typeof v.value !== 'string' || typeof v.label !== 'string' || typeof v.at !== 'string' || !isObj(v.by) || typeof v.by.id !== 'string') return null;
  return { value: v.value, label: v.label, by: { id: v.by.id, name: typeof v.by.name === 'string' ? v.by.name : null }, at: v.at, ...(isObj(v.values) ? { values: v.values } : {}) };
}

/** a message's `block_answers` (whatever the server sent) → the answers that are well-formed, or null */
export function parseBlockAnswers(raw: unknown): BlockAnswers | null {
  if (!isObj(raw)) return null;
  const out: BlockAnswers = {};
  for (const [k, v] of Object.entries(raw)) {
    const a = /^\d+$/.test(k) ? parseAnswer(v) : null;
    if (a) out[k] = a;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** the server's `conversation.block_answered` frame: `{ event_type, conversation_id, id, block_index, answer, recipient_id }` */
export function parseBlockAnsweredFrame(raw: string | Record<string, unknown>): ChatBlockAnsweredDetail | null {
  let data: unknown = raw;
  if (typeof raw === 'string') {
    try { data = JSON.parse(raw); } catch { return null; }
  }
  if (!isObj(data)) return null;
  const answer = parseAnswer(data.answer);
  if (typeof data.conversation_id !== 'string' || typeof data.id !== 'string' || typeof data.block_index !== 'number' || !Number.isInteger(data.block_index) || data.block_index < 0 || !answer) return null;
  return { conversationId: data.conversation_id, messageId: data.id, blockIndex: data.block_index, answer };
}

/** the list with that block's answer written on that message — the SAME list when there is nothing to change (the answer stands once: an answer already there is kept) */
export function withBlockAnswer<T extends { id: string; block_answers?: unknown }>(list: T[], messageId: string, blockIndex: number, answer: BlockAnswer): T[] {
  let changed = false;
  const next = list.map((m) => {
    if (m.id !== messageId) return m;
    const current = parseBlockAnswers(m.block_answers) ?? {};
    if (current[String(blockIndex)]) return m;
    changed = true;
    return { ...m, block_answers: { ...current, [String(blockIndex)]: answer } };
  });
  return changed ? next : list;
}

/** what has been answered lately, kept so that a fetch which was already IN FLIGHT when the answer arrived cannot bring the open card back (bounded · expires — the same rule as a known delete) */
interface KnownAnswer { conversationId: string; messageId: string; blockIndex: number; answer: BlockAnswer; at: number }
const KNOWN_MAX = 200;
const KNOWN_TTL_MS = 30 * 60 * 1000;
const known = new Map<string, KnownAnswer>();

export function announceChatBlockAnswered(detail: ChatBlockAnsweredDetail): void {
  if (typeof window === 'undefined') return;
  const key = `${detail.messageId}:${detail.blockIndex}`;
  known.delete(key);
  known.set(key, { ...detail, at: Date.now() });
  while (known.size > KNOWN_MAX) known.delete(known.keys().next().value as string);
  window.dispatchEvent(new CustomEvent<ChatBlockAnsweredDetail>(CHAT_BLOCK_ANSWERED_EVENT, { detail }));
}

export function onChatBlockAnswered(handler: (detail: ChatBlockAnsweredDetail) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const listener = (e: Event) => handler((e as CustomEvent<ChatBlockAnsweredDetail>).detail);
  window.addEventListener(CHAT_BLOCK_ANSWERED_EVENT, listener);
  return () => window.removeEventListener(CHAT_BLOCK_ANSWERED_EVENT, listener);
}

/** the list with every answer this room is known to have received written on its messages — the SAME list when there is nothing to change */
export function applyKnownBlockAnswers<T extends { id: string; block_answers?: unknown }>(list: T[], conversationId: string): T[] {
  if (known.size === 0) return list;
  const cutoff = Date.now() - KNOWN_TTL_MS;
  let next = list;
  for (const [key, k] of known) {
    if (k.at < cutoff) { known.delete(key); continue; }
    if (k.conversationId === conversationId) next = withBlockAnswer(next, k.messageId, k.blockIndex, k.answer);
  }
  return next;
}

/** test-only: forget everything */
export function forgetKnownBlockAnswersForTests(): void { known.clear(); }
