// @vitest-environment jsdom
// story 5066 (K5c-2) — the bus of «a card was updated in place»: the server's frame (ids and moments only) → the announcement → the one-message refresh of a list.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHAT_MESSAGE_UPDATED_EVENT, announceChatMessageUpdated, onChatMessageUpdated, parseMessageUpdatedFrame, withMessageRefreshed } from './chat-message-updated';

const FRAME = { event_type: 'conversation.message_updated', conversation_id: 'c1', id: 'm1', thread_id: null, created_at: '2026-11-30T01:00:00+00:00', updated_at: '2026-11-30T02:00:00+00:00', recipient_id: 'p1' };

describe('parseMessageUpdatedFrame', () => {
  it('the server\'s frame (a string or an object) becomes the announcement — ids and moments only', () => {
    const want = { conversationId: 'c1', messageId: 'm1', threadId: null, createdAt: '2026-11-30T01:00:00+00:00', updatedAt: '2026-11-30T02:00:00+00:00' };
    expect(parseMessageUpdatedFrame(JSON.stringify(FRAME))).toEqual(want);
    expect(parseMessageUpdatedFrame(FRAME)).toEqual(want);
    expect(parseMessageUpdatedFrame({ ...FRAME, thread_id: 't1', updated_at: 5 })).toEqual({ ...want, threadId: 't1', updatedAt: null });
  });
  it('a frame that is not one announces nothing', () => {
    for (const bad of ['garbage', '[]', 'null', JSON.stringify({ conversation_id: 'c1' }), JSON.stringify({ ...FRAME, id: 5 }), JSON.stringify({ ...FRAME, created_at: undefined }), [] as unknown as Record<string, unknown>]) {
      expect(parseMessageUpdatedFrame(bad as never)).toBeNull();
    }
  });
});

describe('announce / subscribe', () => {
  afterEach(() => vi.restoreAllMocks());
  it('what is announced reaches every subscriber until it unsubscribes', () => {
    const a: unknown[] = []; const b: unknown[] = [];
    const offA = onChatMessageUpdated((d) => a.push(d)); onChatMessageUpdated((d) => b.push(d));
    const detail = { conversationId: 'c1', messageId: 'm1', threadId: null, createdAt: 'x', updatedAt: null };
    announceChatMessageUpdated(detail);
    offA();
    announceChatMessageUpdated({ ...detail, messageId: 'm2' });
    expect(a).toEqual([detail]);
    expect(b).toHaveLength(2);
    expect(CHAT_MESSAGE_UPDATED_EVENT).toBe('sprintable:chat-message-updated');
  });
});

describe('withMessageRefreshed', () => {
  type M = { id: string; content?: string; deleted_at?: string | null; blocks?: unknown; preset?: string | null; updated?: unknown; mine?: string };
  const old: M = { id: 'm1', content: 'a', blocks: [{ type: 'text', text: 'one' }], preset: null, updated: null, mine: 'local state' };
  const fresh: M = { id: 'm1', content: 'b', blocks: [{ type: 'text', text: 'two' }], preset: 'progress_report', updated: { n: 2, at: '2026-11-30T02:00:00+00:00' }, mine: 'from the server (not taken)' };

  it('⭐ only what an update changes is taken — the blocks · the form · «updated n-th» · the words — the rest of the local row stays', () => {
    const [m] = withMessageRefreshed([old], fresh);
    expect(m).toMatchObject({ id: 'm1', content: 'b', blocks: [{ type: 'text', text: 'two' }], preset: 'progress_report', updated: { n: 2, at: '2026-11-30T02:00:00+00:00' }, mine: 'local state' });
  });
  it('the same list comes back when there is nothing to change (the message is not here · it is the same · it is a tombstone)', () => {
    const list = [old, { id: 'm2', content: 'x' }];
    expect(withMessageRefreshed(list, { ...fresh, id: 'zzz' })).toBe(list);
    expect(withMessageRefreshed(list, { ...old })).toBe(list);
    expect(withMessageRefreshed(list, JSON.parse(JSON.stringify(old)))).toBe(list); // equal by value, a different object
    const dead = [{ ...old, deleted_at: '2026-11-30T03:00:00Z' }];
    expect(withMessageRefreshed(dead, fresh)).toBe(dead); // (a tombstone is not revived by a late frame)
    expect(withMessageRefreshed(list, { ...fresh, deleted_at: '2026-11-30T03:00:00Z' })).toBe(list);
  });
  it('the other messages of the list are untouched', () => {
    const other = { id: 'm2', content: 'x' };
    const out = withMessageRefreshed([old, other], fresh);
    expect(out[1]).toBe(other);
  });
});
