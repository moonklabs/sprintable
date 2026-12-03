/**
 * story 5059 (B1) — «카드로 보이기»: the picker's row, sent AS the room's card. No new server road: the web draws a paragraph that is ONE reference as the card
 * (components/chat/embed-renderer.ts — whoever wrote it), so the message that does it is the object's reference token and nothing else, sent by the road every message takes (room policy ·
 * reference resolving · the viewer's own rights in the drawn card · a deleted line) — no new permission question, no new route.
 *
 * Kept out of chat-input-entity-tokens.ts on purpose (its header: a new place for the picker must leave that core's diff at 0).
 */
import { parseCardRef } from './cards/card-kinds';
import { escapeMarkdownLinkText, type EntityResult } from './chat-input-entity-tokens';

/** can the catalogue draw this picker row as a card? (a kind it does not know — `parseCardRef` says null — gets no «카드로 보이기», never a card that says «update the app») */
export function canShowAsCard(entity: Pick<EntityResult, 'entity_type' | 'entity_id'>): boolean {
  return parseCardRef({ kind: entity.entity_type, ref: entity.entity_id }) !== null;
}

/** the whole text of the card message: ONE reference token, the same shape the picker writes into the draft (`[title](entity:type:id)`) */
export function cardMessageText(entity: Pick<EntityResult, 'entity_type' | 'entity_id' | 'title'>): string {
  return `[${escapeMarkdownLinkText(entity.title)}](entity:${entity.entity_type}:${entity.entity_id})`;
}

/** the draft without the «#query» the picker was opened by (what was typed before and after it stays) */
export function dropEntityTrigger(value: string, cursorPos: number): { text: string; caretPos: number } {
  const before = value.slice(0, cursorPos);
  const m = before.match(/#([\w가-힣]*)$/);
  if (!m) return { text: value, caretPos: cursorPos };
  const start = cursorPos - m[0].length;
  return { text: value.slice(0, start) + value.slice(cursorPos), caretPos: start };
}
