// @vitest-environment jsdom
//
// story 5065 — a press on an artifact in a chat message (a card · a chip in the words · a server card) opens THE ARTIFACT'S OWN SCREEN, not the side reading panel that sends the person on to the parent.
// Every one of those presses lands in ChatView's `openReadingPanel` (the card through the prop, the chip and the server card through the reading-panel context), so that is the place under test — with a stand-in bubble that presses
// both ways. The address carries the way back as a token of ids: `?from=<room>.<the message the press sat in>`.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import { parseChatReturnToken } from '@/lib/chat-return-href';

const { pushMock } = vi.hoisted(() => ({ pushMock: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: pushMock, replace: vi.fn() }), usePathname: () => '/chats/32b8cff9-de06-49eb-a4e1-4f328f502bea' }));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }));
vi.mock('@/hooks/use-chat-sse', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/use-chat-sse')>();
  return { ...actual, useChatSse: () => ({ connected: true, polling: false }) };
});
vi.mock('@/components/command-palette/command-palette-context', () => ({ useRegisterRoomSend: () => {} }));
// the stand-in bubble: one button presses through the PROP (what EmbedCard does), one through the CONTEXT (what EntityChip and the server card do)
vi.mock('./chat-bubble', async () => {
  const { useReadingPanel } = await import('./reading-panel-context');
  type Target = import('./reading-panel').ReadingPanelTarget;
  function ChatBubble({ message, onOpenReadingPanel }: { message: { id: string }; onOpenReadingPanel?: (t: Target) => void }) {
    const panel = useReadingPanel();
    const art: Target = { kind: 'entity', entityType: 'artifact', entityId: 'art-1', title: '시안', status: null, href: '/artifacts/art-1' };
    const story: Target = { kind: 'entity', entityType: 'story', entityId: 'st-1', title: '장', status: null, href: '/flow?story=st-1' };
    return (
      <div id={`msg-${message.id}`}>
        <button type="button" data-testid={`card-${message.id}`} onClick={() => onOpenReadingPanel?.(art)}>card</button>
        <button type="button" data-testid={`chip-${message.id}`} onClick={() => panel?.open(art)}>chip</button>
        <button type="button" data-testid={`story-${message.id}`} onClick={() => panel?.open(story)}>story</button>
      </div>
    );
  }
  return { ChatBubble, ChatMarkdown: () => null };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROOM = '32b8cff9-de06-49eb-a4e1-4f328f502bea';
const M1 = 'a7a651c5-bb41-40d8-bd35-12e58bae0a3d';
const M2 = 'c093ee99-0f16-4563-92c7-4203cd358cd7';
const raw = (id: string, i: number) => ({
  id, memo_id: ROOM, conversation_id: ROOM, created_by: 'other-1', sender_name: '유나', sender_type: 'human', sender_avatar_url: null, sender_runtime_type: null,
  content: `글 ${i}`, attachments: [], created_at: new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString(), reply_count: 0,
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  pushMock.mockClear();
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } });
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (/\/messages\?/.test(url) && !url.includes('thread_id')) return { ok: true, status: 200, json: async () => ({ data: [raw(M1, 1), raw(M2, 2)], meta: { next_cursor: null, has_more: false } }) };
    return { ok: true, status: 200, json: async () => ({ data: [] }) };
  }));
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  vi.unstubAllGlobals(); // (no resetModules: the stand-in bubble and ChatView must share ONE reading-panel context module)
});

async function mount() {
  const { ChatView } = await import('./chat-view');
  const { ChatRailProvider } = await import('../../app/(authenticated)/chats/chat-rail-context');
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
        <ChatRailProvider><ChatView threadId={ROOM} currentTeamMemberId="me-1" projectId="proj-1" /></ChatRailProvider>
      </NextIntlClientProvider>,
    );
  });
  for (let i = 0; i < 8; i += 1) await act(async () => { await Promise.resolve(); });
}
const press = async (testId: string) => { await act(async () => { (container.querySelector(`[data-testid="${testId}"]`) as HTMLButtonElement).click(); }); };

describe('[SID:5065] ChatView — one press on an artifact opens the artifact\'s own screen', () => {
  it('⭐a CARD (the prop path) goes to /artifacts/{id} with the way back to THAT message — not the side panel', async () => {
    await mount();
    await press(`card-${M2}`);
    expect(pushMock).toHaveBeenCalledTimes(1);
    const url = new URL(pushMock.mock.calls[0]![0] as string, 'http://x');
    expect(url.pathname).toBe('/artifacts/art-1'); // reverted (the panel opens) → no push at all
    expect(url.searchParams.has('p'), 'the current project is not sent along (the artifact may be of another project; proxy finds it by id)').toBe(false);
    expect(parseChatReturnToken(url.searchParams.get('from'))).toEqual({ roomId: ROOM, messageId: M2 });
  });

  it('⭐a CHIP in the words / a SERVER card (the context path) goes the same way, with its own message\'s address', async () => {
    await mount();
    await press(`chip-${M1}`);
    expect(pushMock).toHaveBeenCalledTimes(1);
    const url = new URL(pushMock.mock.calls[0]![0] as string, 'http://x');
    expect(url.pathname).toBe('/artifacts/art-1');
    expect(parseChatReturnToken(url.searchParams.get('from'))).toEqual({ roomId: ROOM, messageId: M1 });
  });

  it('other kinds are NOT taken over: a story still opens in the reading panel (no navigation)', async () => {
    await mount();
    await press(`story-${M1}`);
    expect(pushMock).not.toHaveBeenCalled();
  });
});
