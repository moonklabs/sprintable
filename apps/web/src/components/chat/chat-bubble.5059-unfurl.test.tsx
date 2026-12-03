// @vitest-environment jsdom
//
// story 5059 (A) — the object the SERVER chose to show with an AGENT's words (`unfurl = {kind, ref}`) is drawn UNDER the words: the words stay (a `card` is drawn instead of them), the card is the catalogue's own part
// (so it reads for THE VIEWER — one who may not see the object is shown «not found»), and nothing is drawn for a person's message · a deleted one · another shape (approval) · a kind this build does not know.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { ChatBubble } from './chat-bubble';
import { normalizeToMessage, type ChatMessage } from '@/hooks/use-chat-sse';
import koMessages from '../../../messages/ko.json';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('@/app/dashboard/dashboard-shell', () => ({
  useDashboardContext: () => ({ projectId: 'proj-1', currentTeamMemberId: 'member-1', currentMemberType: 'human', role: 'member', projectMemberships: [] }),
}));
vi.mock('next/image', () => ({ default: () => null }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }));

let container: HTMLDivElement; let root: Root;
beforeEach(() => {
  // the viewer's read of the object: the server says «not found» (a viewer without the right — or a missing object — looks the same)
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ detail: 'not found' }), { status: 404, headers: { 'content-type': 'application/json' } })));
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.unstubAllGlobals(); });

const ID = '0d6e953f-6d43-42c1-a87c-b023544497db';
const msg = (extra: Partial<ChatMessage> = {}, sender: 'agent' | 'human' = 'agent'): ChatMessage => ({
  id: 'm1', memo_id: 'conv-1', created_by: 's1', sender_name: '에이전트', sender_type: sender, sender_avatar_url: null, sender_runtime_type: null,
  content: '확인해 주세요 — 이 장이에요', attachments: [], created_at: '2026-11-30T01:00:00.000Z', ...extra,
} as ChatMessage);
async function render(m: ChatMessage) {
  await act(async () => {
    root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><ChatBubble message={m} isMine={false} isGrouped={false} /></NextIntlClientProvider>);
  });
  await act(async () => { await Promise.resolve(); });
}
const unfurl = () => container.querySelector('[data-testid="chat-bubble-unfurl"]');

describe('ChatBubble — story 5059 (A) the object shown with an agent\'s words', () => {
  it('normalizeToMessage keeps `unfurl` whole (an unknown kind is not dropped here) — absent = null', () => {
    const raw = { id: 'm1', conversation_id: 'c1', sender_id: 's1', content: 'x', created_at: '2026-11-30T00:00:00Z' };
    expect(normalizeToMessage({ ...raw, unfurl: { kind: 'story', ref: ID } }).unfurl).toEqual({ kind: 'story', ref: ID });
    expect(normalizeToMessage(raw).unfurl).toBeNull();
  });
  it('⭐an agent\'s message with an unfurl: the WORDS stay and the card is under them (not instead of them)', async () => {
    await render(msg({ unfurl: { kind: 'story', ref: ID } }));
    expect(container.querySelector('[data-testid="chat-bubble-text"]')?.textContent).toContain('확인해 주세요');
    expect(unfurl()).not.toBeNull();
    expect(unfurl()!.querySelector('[data-testid="chat-card-story"]')).not.toBeNull();
    const words = container.querySelector('[data-testid="chat-bubble-text"]')!;
    expect(words.compareDocumentPosition(unfurl()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(); // under the words
  });
  it('⭐the card reads for THE VIEWER: a viewer the server answers «not found» is shown the quiet «찾을 수 없어요» frame — never the title', async () => {
    await render(msg({ unfurl: { kind: 'story', ref: ID } }));
    expect(unfurl()!.querySelector('[data-testid="chat-card-story"]')?.getAttribute('data-card-state')).toBe('hidden');
  });
  it('nothing is drawn without an unfurl · for a person\'s message · for a deleted one · for a kind this build does not know', async () => {
    await render(msg());
    expect(unfurl()).toBeNull();
    await render(msg({ unfurl: { kind: 'story', ref: ID } }, 'human'));
    expect(unfurl()).toBeNull();
    await render(msg({ unfurl: { kind: 'story', ref: ID }, deleted_at: '2026-11-30T02:00:00Z' }));
    expect(unfurl()).toBeNull();
    await render(msg({ unfurl: { kind: 'future-kind', ref: ID } }));
    expect(unfurl()).toBeNull();
    expect(container.querySelector('[data-testid="chat-card-unknown"]')).toBeNull(); // (not an «update the app» card under an agent's words)
  });
  it('a message that IS a card (`card`) is drawn as that card only — the unfurl does not add a second one', async () => {
    await render(msg({ card: { kind: 'story', ref: ID }, unfurl: { kind: 'story', ref: ID } }));
    expect(unfurl()).toBeNull();
  });
});
