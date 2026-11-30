// @vitest-environment jsdom
// story 5062 (K2) — the answer that stands for a card's block: parsing what the server sent, writing it on a message list once, and keeping it against a fetch that was already in flight.
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyKnownBlockAnswers, announceChatBlockAnswered, forgetKnownBlockAnswersForTests, onChatBlockAnswered, parseAnswer, parseBlockAnswers, parseBlockAnsweredFrame, withBlockAnswer, type BlockAnswer,
} from './chat-block-answers';

afterEach(() => forgetKnownBlockAnswersForTests());

const ans = (value = 'b', name: string | null = '수민'): BlockAnswer => ({ value, label: value.toUpperCase(), by: { id: 'u1', name }, at: '2026-11-30T10:00:00+00:00' });

describe('parsing', () => {
  it('reads a well-formed answer and refuses what is not one', () => {
    expect(parseAnswer(ans())).toEqual(ans());
    expect(parseAnswer({ ...ans(), by: { id: 'u1' } })).toEqual({ ...ans(), by: { id: 'u1', name: null } });
    for (const bad of [null, 'x', [], { value: 'b' }, { ...ans(), by: null }, { ...ans(), by: { name: 'x' } }, { ...ans(), at: 3 }]) expect(parseAnswer(bad)).toBeNull();
  });
  it('block_answers keeps only entries keyed by a block index', () => {
    expect(parseBlockAnswers({ '1': ans(), x: ans(), '2': { value: 1 } })).toEqual({ '1': ans() });
    expect(parseBlockAnswers({})).toBeNull();
    expect(parseBlockAnswers(null)).toBeNull();
    expect(parseBlockAnswers([ans()])).toBeNull();
  });
  it('the server frame', () => {
    const raw = JSON.stringify({ event_type: 'conversation.block_answered', conversation_id: 'c1', id: 'm1', block_index: 2, answer: ans(), recipient_id: 'p' });
    expect(parseBlockAnsweredFrame(raw)).toEqual({ conversationId: 'c1', messageId: 'm1', blockIndex: 2, answer: ans() });
    expect(parseBlockAnsweredFrame('not json')).toBeNull();
    expect(parseBlockAnsweredFrame(JSON.stringify({ conversation_id: 'c1', id: 'm1', block_index: -1, answer: ans() }))).toBeNull();
    expect(parseBlockAnsweredFrame(JSON.stringify({ conversation_id: 'c1', id: 'm1', block_index: 1.5, answer: ans() }))).toBeNull();
    expect(parseBlockAnsweredFrame(JSON.stringify({ conversation_id: 'c1', id: 'm1', block_index: 1 }))).toBeNull();
  });
});

describe('withBlockAnswer — an answer stands ONCE', () => {
  const list = [{ id: 'm1', block_answers: null as unknown }, { id: 'm2', block_answers: null as unknown }];
  it('writes the answer on that message only', () => {
    const next = withBlockAnswer(list, 'm1', 1, ans());
    expect(parseBlockAnswers(next[0]!.block_answers)).toEqual({ '1': ans() });
    expect(next[1]).toBe(list[1]);
  });
  it('keeps the answer that already stands (a later frame of another press does not replace it) and returns the SAME list when nothing changes', () => {
    const once = withBlockAnswer(list, 'm1', 1, ans('a'));
    const twice = withBlockAnswer(once, 'm1', 1, ans('b'));
    expect(twice).toBe(once);
    expect(parseBlockAnswers(twice[0]!.block_answers)!['1']!.value).toBe('a');
    expect(withBlockAnswer(list, 'nope', 0, ans())).toBe(list);
  });
  it('another block of the same card is a different answer', () => {
    const next = withBlockAnswer(withBlockAnswer(list, 'm1', 1, ans('a')), 'm1', 2, ans('go'));
    expect(Object.keys(parseBlockAnswers(next[0]!.block_answers)!).sort()).toEqual(['1', '2']);
  });
});

describe('the announcement', () => {
  it('reaches a listener, and is remembered for a list that was fetched before it arrived', () => {
    const seen: string[] = [];
    const off = onChatBlockAnswered((d) => seen.push(`${d.conversationId}/${d.messageId}/${d.blockIndex}`));
    announceChatBlockAnswered({ conversationId: 'c1', messageId: 'm1', blockIndex: 1, answer: ans() });
    off();
    announceChatBlockAnswered({ conversationId: 'c1', messageId: 'm9', blockIndex: 1, answer: ans() });
    expect(seen).toEqual(['c1/m1/1']);
    const late = [{ id: 'm1', block_answers: null as unknown }];
    expect(parseBlockAnswers(applyKnownBlockAnswers(late, 'c1')[0]!.block_answers)).toEqual({ '1': ans() }); // the late response did not bring the open card back
    expect(applyKnownBlockAnswers(late, 'other-room')).toBe(late);                                          // another room's list is not touched
  });
});
