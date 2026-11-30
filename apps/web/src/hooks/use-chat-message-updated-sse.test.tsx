// @vitest-environment jsdom
// story 5066 (K5c-2) — the chats layout subscribes ONCE to the server's `conversation.message_updated` frame and turns it into the local announcement the open room listens to.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CHAT_MESSAGE_UPDATED_EVENT } from '@/lib/chat-message-updated';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mux = vi.hoisted(() => ({ handlers: new Map<string, (raw: string) => void>(), unsubscribed: [] as string[], present: true }));
vi.mock('@/components/realtime-provider', () => ({
  useSseMultiplexerContext: () => (mux.present ? {
    subscribe: (name: string, handler: (raw: string) => void) => { mux.handlers.set(name, handler); return () => { mux.unsubscribed.push(name); mux.handlers.delete(name); }; },
  } : null),
}));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => { mux.handlers.clear(); mux.unsubscribed.length = 0; mux.present = true; container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(() => { act(() => root.unmount()); container.remove(); });

async function mount() {
  const { useChatMessageUpdatedSse } = await import('./use-chat-message-updated-sse');
  function Probe() { useChatMessageUpdatedSse(); return null; }
  await act(async () => { root.render(<Probe />); });
}
const FRAME = { event_type: 'conversation.message_updated', conversation_id: 'c1', id: 'm1', thread_id: null, created_at: '2026-11-30T01:00:00+00:00', updated_at: '2026-11-30T02:00:00+00:00', recipient_id: 'p1' };

function listen(): { heard: unknown[]; stop: () => void } {
  const heard: unknown[] = [];
  const fn = (e: Event) => heard.push((e as CustomEvent).detail);
  window.addEventListener(CHAT_MESSAGE_UPDATED_EVENT, fn);
  return { heard, stop: () => window.removeEventListener(CHAT_MESSAGE_UPDATED_EVENT, fn) };
}

describe('useChatMessageUpdatedSse', () => {
  it('⭐ a frame becomes the local announcement (room · message · thread · moments)', async () => {
    await mount();
    expect([...mux.handlers.keys()], 'subscribed to the server frame by its name').toEqual(['conversation.message_updated']);
    const { heard, stop } = listen();
    await act(async () => { mux.handlers.get('conversation.message_updated')!(JSON.stringify(FRAME)); });
    stop();
    expect(heard).toEqual([{ conversationId: 'c1', messageId: 'm1', threadId: null, createdAt: '2026-11-30T01:00:00+00:00', updatedAt: '2026-11-30T02:00:00+00:00' }]);
  });
  it('the SAME frame twice (the replay buffer after a reconnect + the live copy: one stable event_id) announces once', async () => {
    await mount();
    const { heard, stop } = listen();
    await act(async () => {
      mux.handlers.get('conversation.message_updated')!(JSON.stringify({ ...FRAME, event_id: 'e1' }));
      mux.handlers.get('conversation.message_updated')!(JSON.stringify({ ...FRAME, event_id: 'e1' }));
      mux.handlers.get('conversation.message_updated')!(JSON.stringify({ ...FRAME, event_id: 'e2', id: 'm2' }));
    });
    stop();
    expect((heard as Array<{ messageId: string }>).map((d) => d.messageId)).toEqual(['m1', 'm2']);
  });
  it('a frame that is not one announces nothing · unsubscribes with the layout · no stream = no crash', async () => {
    await mount();
    const { heard, stop } = listen();
    await act(async () => { mux.handlers.get('conversation.message_updated')!('garbage'); mux.handlers.get('conversation.message_updated')!(JSON.stringify({ conversation_id: 'c1' })); });
    stop();
    expect(heard).toEqual([]);
    await act(async () => { root.unmount(); });
    expect(mux.unsubscribed).toEqual(['conversation.message_updated']);
    root = createRoot(container);
    mux.present = false;
    await mount();
    expect(mux.handlers.size).toBe(0);
  });
});
