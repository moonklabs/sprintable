// @vitest-environment jsdom
//
// story 5066 (K5c-2) — an agent UPDATES a card of the room this screen has open: the server's frame (ids only) reaches the room as the local announcement; the room reads THAT message again (with its own rights) and the card shows the new blocks
// and «updated · when · n-th» at once. The real ChatView and ChatBubble on a fed message list.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import { announceChatMessageUpdated } from '@/lib/chat-message-updated';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/chats/thread-1' }));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }));
// the fake stream: the real hook subscribes to it and the test plays a server frame through it
const stream = vi.hoisted(() => ({ handlers: new Map<string, (raw: string) => void>() }));
vi.mock('@/components/realtime-provider', () => ({
  useSseMultiplexerContext: () => ({ subscribe: (name: string, h: (raw: string) => void) => { stream.handlers.set(name, h); return () => { stream.handlers.delete(name); }; }, isAlive: () => true, subscribeMessage: () => () => {}, subscribeReconnect: () => () => {}, connected: true }),
}));
vi.mock('@/hooks/use-chat-sse', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/use-chat-sse')>();
  return { ...actual, useChatSse: () => ({ connected: true, polling: false }) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } });
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.unstubAllGlobals(); vi.resetModules(); });

const stamp = (d: number) => new Date(Date.UTC(2026, 10, 30, 1, d, 0)).toISOString();
const sender = (id: string, name: string, type: 'agent' | 'human') => ({ id, name, type, avatar_url: null, runtime_type: null });
const agentCard = { id: 'm2', conversation_id: 'thread-1', thread_id: null, sender: sender('agent-1', '디캄포', 'agent'), content: '요약 글', attachments: [], created_at: stamp(0), reply_count: 0,
  blocks: [{ type: 'header', text: '첫 판 제목' }, { type: 'text', text: '첫 판 글' }], preset: null, updated: null };
const plain = { id: 'm1', conversation_id: 'thread-1', thread_id: null, sender: sender('me-1', '나', 'human'), content: '내 글', attachments: [], created_at: stamp(-5), reply_count: 0 };
const updatedCard = { ...agentCard, blocks: [{ type: 'header', text: '둘째 판 제목' }, { type: 'text', text: '둘째 판 글' }], updated: { n: 2, at: stamp(30) } };

const reads: string[] = [];
async function mountRoom(onOne: () => { ok: boolean; body?: unknown } = () => ({ ok: true, body: updatedCard })) {  // (the one shape the backend sends for a single message: the message itself)
  reads.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (typeof url === 'string' && url.includes('thread_id=')) return { ok: true, json: async () => ({ data: [] }) };
    if (typeof url === 'string' && url.includes('/messages?')) return { ok: true, json: async () => ({ data: [plain, agentCard], meta: { next_cursor: null, has_more: false } }) };
    if (typeof url === 'string' && /\/messages\/m2$/.test(url)) { reads.push(url); const r = onOne(); return { ok: r.ok, status: r.ok ? 200 : 500, json: async () => r.body }; }
    return { ok: true, status: 200, json: async () => ({ data: [] }) };
  }));
  const { ChatView } = await import('./chat-view');
  const { ChatRailProvider } = await import('../../app/(authenticated)/chats/chat-rail-context');
  await act(async () => {
    root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><ChatRailProvider><ChatView threadId="thread-1" currentTeamMemberId="me-1" projectId="proj-1" /></ChatRailProvider></NextIntlClientProvider>);
  });
  for (let i = 0; i < 10; i += 1) await act(async () => { await Promise.resolve(); });
}
const settle = async () => { for (let i = 0; i < 12; i += 1) await act(async () => { await Promise.resolve(); }); };
const frame = (o: Partial<{ conversationId: string; messageId: string }> = {}) => announceChatMessageUpdated({ conversationId: o.conversationId ?? 'thread-1', messageId: o.messageId ?? 'm2', threadId: null, createdAt: agentCard.created_at, updatedAt: stamp(30) });

describe('ChatView — a card updated in place reaches the open room without a reload (story 5066 K5c-2)', () => {
  it('⭐ the frame for this room reads THAT message again: the new blocks replace the old and the card says «updated · n-th»', async () => {
    await mountRoom();
    expect(container.textContent).toContain('첫 판 글');
    expect(container.textContent).not.toContain('업데이트됨');
    await act(async () => { frame(); });
    await settle();
    expect(reads, 'the one message was read again, by its own road').toEqual(['/api/conversations/thread-1/messages/m2']);
    expect(container.textContent).toContain('둘째 판 글'); // reverted (the room does not listen) → the first blocks stay
    expect(container.textContent).not.toContain('첫 판 글');
    expect(container.textContent).toContain('업데이트됨');
    expect(container.textContent).toContain('2번째');
    expect(container.textContent).toContain('내 글'); // (the other message is untouched)
  });

  it('a frame for ANOTHER room reads nothing and changes nothing', async () => {
    await mountRoom();
    await act(async () => { frame({ conversationId: 'other-room' }); });
    await settle();
    expect(reads).toEqual([]);
    expect(container.textContent).toContain('첫 판 글');
  });

  it('a read that fails (a refusal · an error) changes nothing — what the screen has stays', async () => {
    await mountRoom(() => ({ ok: false, body: { detail: 'no' } }));
    await act(async () => { frame(); });
    await settle();
    expect(reads).toHaveLength(1);
    expect(container.textContent).toContain('첫 판 글');
    expect(container.textContent).not.toContain('업데이트됨');
  });

  it('a frame for a message this screen never loaded changes nothing (no row is added)', async () => {
    await mountRoom(() => ({ ok: true, body: { ...updatedCard, id: 'm9' } }));
    await act(async () => { frame({ messageId: 'm2' }); });
    await settle();
    expect(container.textContent).toContain('첫 판 글');
    expect(container.textContent).not.toContain('둘째 판 글');
  });

  it('an answer that is not the message asked for (an envelope · another id · not an object) changes nothing', async () => {
    for (const odd of [{ data: updatedCard }, { ...updatedCard, id: 'zzz' }, 'text', null, []]) {
      await mountRoom(() => ({ ok: true, body: odd }));
      await act(async () => { frame(); });
      await settle();
      expect(container.textContent, JSON.stringify(odd)).toContain('첫 판 글');
      expect(container.textContent).not.toContain('둘째 판 글');
      await act(async () => { root.unmount(); }); root = createRoot(container);
    }
  });
});
