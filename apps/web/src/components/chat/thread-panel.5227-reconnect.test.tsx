// @vitest-environment jsdom
//
// story 5227 — replies sent while the live stream was down never come live: an OPEN thread reads them when the stream is back.
//   · the panel: the signal grows → the missed replies appear (before the fix: the thread was read once, when it opened) · nothing new → nothing moves · a failed read leaves the thread · a late older read is dropped
//   · the room: its reconnect is what grows the signal (the real ChatView with a thread open)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import type { ChatMessage } from '@/hooks/use-chat-sse';
import koMessages from '../../../messages/ko.json';

vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => ({ projectId: 'proj-1', currentTeamMemberId: 'me-1' }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/chats/thread-1' }));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ addToast: () => {} }) }));
vi.mock('@/lib/db/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/db/client')>();
  return { ...actual, fetchWithAuth: (u: string, i?: RequestInit) => fetch(u, i) };
});
const hoisted = vi.hoisted(() => ({ sse: vi.fn((_opts?: unknown) => ({ connected: true, polling: false })) }));
vi.mock('@/hooks/use-chat-sse', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/use-chat-sse')>();
  return { ...actual, useChatSse: (opts: unknown) => hoisted.sse(opts) };
});
vi.mock('@/components/command-palette/command-palette-context', () => ({ useRegisterRoomSend: () => {} }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const T0 = Date.UTC(2026, 10, 1, 0, 0, 0);
const line = (id: string, minute: number, extra: Record<string, unknown> = {}) => ({
  id, memo_id: 'thread-1', conversation_id: 'thread-1', created_by: 'other-1', sender_name: '유나', sender_type: 'human', sender_avatar_url: null, sender_runtime_type: null,
  content: `text of ${id}`, attachments: [], created_at: new Date(T0 + minute * 60_000).toISOString(), ...extra,
});
const parent = line('p1', 0, { reply_count: 1 });

let container: HTMLDivElement;
let root: Root;
let replies: ReturnType<typeof line>[];
let failing: boolean;
let holds: Array<Promise<void> | null>; // one per read of the thread, in order
let threadReads: number;
const markRead = vi.fn();
const scrolled = vi.fn();

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  replies = [line('r1', 1)];
  failing = false;
  holds = [];
  threadReads = 0;
  markRead.mockReset();
  scrolled.mockReset();
  hoisted.sse.mockReturnValue({ connected: true, polling: false });
  Element.prototype.scrollIntoView = scrolled;
  vi.stubGlobal('CSS', { escape: (v: string) => v });
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } });
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.includes('thread_id=')) {
      const page = [...replies]; // the snapshot is taken when the server is asked
      const bad = failing;
      const hold = holds[threadReads] ?? null;
      threadReads += 1;
      if (hold) await hold;
      return bad ? { ok: false, status: 500, json: async () => ({}) } : { ok: true, status: 200, json: async () => ({ data: page }) };
    }
    if (/\/messages\?/.test(url)) return { ok: true, status: 200, json: async () => ({ data: [parent], meta: { has_more: false, next_cursor: null } }) };
    return { ok: true, status: 200, json: async () => ({ data: [] }) };
  }));
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  vi.unstubAllGlobals();
  vi.resetModules();
});

const settle = async () => { await act(async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); }); };
const wrap = (node: React.ReactNode) => <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">{node}</NextIntlClientProvider>;
async function panel(signal: number, incoming: ReturnType<typeof line> | null = null) {
  const { ThreadPanel } = await import('./thread-panel');
  await act(async () => {
    root.render(wrap(<ThreadPanel parentMessage={parent as unknown as ChatMessage} conversationId="thread-1" currentTeamMemberId="me-1" projectId="proj-1" onClose={() => {}} incomingMessage={incoming as unknown as ChatMessage | null} refreshSignal={signal} onMarkRead={markRead} />));
  });
}
const shown = () => ['r1', 'r2', 'r3', 'r4'].filter((id) => container.textContent?.includes(`text of ${id}`));

describe('[SID:5227] an open thread reads the replies it missed when the stream is back', () => {
  it('⭐the replies that came while the stream was down appear, and are marked read', async () => {
    await panel(0);
    await settle();
    expect(shown()).toEqual(['r1']);
    replies = [line('r1', 1), line('r2', 2), line('r3', 3)];
    markRead.mockReset();
    await panel(1);
    await settle();
    expect(shown()).toEqual(['r1', 'r2', 'r3']);
    expect(markRead).toHaveBeenCalledWith(line('r3', 3).created_at);
  });

  it('⭐nothing new: no scroll and no read mark', async () => {
    await panel(0);
    await settle();
    markRead.mockReset();
    scrolled.mockReset();
    await panel(1);
    await settle();
    expect(threadReads).toBe(2); // it did read
    expect(shown()).toEqual(['r1']);
    expect(markRead).not.toHaveBeenCalled();
    expect(scrolled).not.toHaveBeenCalled();
  });

  it('⭐a read that fails leaves the thread as it is; the next one brings the replies', async () => {
    await panel(0);
    await settle();
    replies = [line('r1', 1), line('r2', 2)];
    failing = true;
    await panel(1);
    await settle();
    expect(shown()).toEqual(['r1']);
    failing = false;
    await panel(2);
    await settle();
    expect(shown()).toEqual(['r1', 'r2']);
  });

  it('⭐a reply that comes live while the read is out stays', async () => {
    await panel(0);
    await settle();
    replies = [line('r1', 1), line('r2', 2)];
    let release: () => void = () => {};
    holds[1] = new Promise<void>((r) => { release = r; });
    await panel(1);
    await panel(1, line('r3', 3));
    await act(async () => { release(); });
    await settle();
    expect(shown()).toEqual(['r1', 'r2', 'r3']);
  });

  it('⭐the first read answers AFTER the one of the reconnect: it does not take the newer replies away', async () => {
    let release: () => void = () => {};
    holds[0] = new Promise<void>((r) => { release = r; });
    await panel(0);
    replies = [line('r1', 1), line('r2', 2)];
    await panel(1);
    await settle();
    expect(shown()).toEqual(['r1', 'r2']);
    await act(async () => { release(); });
    await settle();
    expect(shown()).toEqual(['r1', 'r2']);
  });

  it('⭐the room: when its stream is back, the thread that is open is read again', async () => {
    const { ChatView } = await import('./chat-view');
    const { ChatRailProvider } = await import('../../app/(authenticated)/chats/chat-rail-context');
    await act(async () => { root.render(wrap(<ChatRailProvider><ChatView threadId="thread-1" currentTeamMemberId="me-1" projectId="proj-1" /></ChatRailProvider>)); });
    await settle();
    await act(async () => { (container.querySelector('[data-testid="chat-bubble-reply-button"]') as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await settle();
    expect(container.querySelector('[data-testid="thread-original"]'), 'the thread is open').not.toBeNull();
    expect(shown()).toEqual(['r1']);
    replies = [line('r1', 1), line('r2', 2)];
    const opts = hoisted.sse.mock.calls[hoisted.sse.mock.calls.length - 1]![0] as { onReconnect: () => void };
    await act(async () => { opts.onReconnect(); });
    await settle();
    expect(shown()).toEqual(['r1', 'r2']);
  });
});
