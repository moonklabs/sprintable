// story 5065 — «the way back to the chat»: a card in a chat message that opens an object's own screen carries, in `?from=`, WHERE it came from — the room and (when known) the message the card sat in — so the screen can offer «← 채팅으로»
// and the room opens at that very line (`?messageId=` — the room reads the window around a line however old it is, story 5060).
// What travels is a TOKEN of two ids (`<room uuid>` or `<room uuid>.<message uuid>`), never an address: the screen builds the link itself (so the project goes along like on every in-app link), and anything that is not exactly that shape is ignored —
// another path, host or scheme can never become a link (no open redirect).

const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const UUID_RE = new RegExp(`^${UUID}$`);
const TOKEN_RE = new RegExp(`^(${UUID})(?:\\.(${UUID}))?$`);

export const CHAT_RETURN_PARAM = 'from';

export interface ChatReturn {
  roomId: string;
  /** the line the card sat in — the room opens there; null = the room only */
  messageId: string | null;
}

/** the token of a room (· a line of it) — null when the room id is not a uuid; a bad message id is left out (the room alone) */
export function buildChatReturnToken(conversationId: string, messageId?: string | null): string | null {
  if (!UUID_RE.test(conversationId)) return null;
  return messageId && UUID_RE.test(messageId) ? `${conversationId}.${messageId}` : conversationId;
}

/** what a page may trust out of its own `?from=` — the exact token shape or null */
export function parseChatReturnToken(raw: unknown): ChatReturn | null {
  if (typeof raw !== 'string') return null;
  const m = TOKEN_RE.exec(raw);
  return m ? { roomId: m[1]!, messageId: m[2] ?? null } : null;
}

/** `href` (a path with or without a query) + `from=<token>`; the href is returned as it is when there is no token */
export function withChatReturn(href: string, token: string | null): string {
  if (!token) return href;
  const hash = href.indexOf('#');
  const head = hash === -1 ? href : href.slice(0, hash);
  const tail = hash === -1 ? '' : href.slice(hash);
  const sep = head.includes('?') ? '&' : '?';
  return `${head}${sep}${CHAT_RETURN_PARAM}=${encodeURIComponent(token)}${tail}`;
}
