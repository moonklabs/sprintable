// @vitest-environment jsdom
//
// story 5101 — an AGENT's own words that came with a card of blocks stay on screen beside the card (the server says whose words they are: `words_are_summary`). // (harness from the 5061 blocks test)
// story 5059 (A) — the object the SERVER chose to show with an AGENT's words (`unfurl = {kind, ref}`) is drawn UNDER the words: the words stay (a `card` is drawn instead of them), the card is the catalogue's own part
// (so it reads for THE VIEWER — one who may not see the object is shown «not found»), and nothing is drawn for a person's message · a deleted one · another shape (approval) · a kind this build does not know.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { ChatBubble } from './chat-bubble';
import { normalizeToMessage, type ChatMessage } from '@/hooks/use-chat-sse';
import koMessages from '../../../messages/ko.json';
import { withMessageRefreshed } from '@/lib/chat-message-updated';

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
const blocksNode = () => container.querySelector('[data-testid="chat-bubble-blocks"]');


const wordsNode = () => container.querySelector('[data-testid="chat-bubble-blocks-words"]');
const OWN = '제가 직접 쓴 글이에요 — 뿌리도 짚었어요';
const SUMMARY = '오늘의 진행\n항목 1개';
const CARD = [{ type: 'header', text: '오늘의 진행' }, { type: 'steps', items: [{ label: 'CI', state: 'done' }, { label: 'QA', state: 'active' }] }];

describe('ChatBubble — story 5101 the agent\'s own words beside its card', () => {
  it('normalizeToMessage keeps `words_are_summary` only as a real boolean — absent · a string · null = null (not told)', () => {
    const raw = { id: 'm1', conversation_id: 'c1', sender_id: 's1', content: 'x', created_at: '2026-12-02T00:00:00Z', blocks: CARD };
    expect(normalizeToMessage({ ...raw, words_are_summary: false }).words_are_summary).toBe(false);
    expect(normalizeToMessage({ ...raw, words_are_summary: true }).words_are_summary).toBe(true);
    for (const v of [undefined, null, 'false', 0]) expect(normalizeToMessage({ ...raw, words_are_summary: v }).words_are_summary).toBeNull();
  });
  it('⭐the agent\'s own words (false) + a card = the words AND the card are in the room, the words above the card', async () => {
    await render(msg({ blocks: CARD, content: OWN, words_are_summary: false }));
    expect(wordsNode()?.textContent).toContain('제가 직접 쓴 글이에요');
    expect(blocksNode()).not.toBeNull();
    expect(blocksNode()!.textContent).toContain('CI');
    expect(wordsNode()!.compareDocumentPosition(blocksNode()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelector('[data-testid="chat-bubble-text"]')).toBeNull();
  });
  it('⭐the server\'s summary (true) = the card alone, no words node (no doubled line)', async () => {
    await render(msg({ blocks: CARD, content: SUMMARY, words_are_summary: true }));
    expect(blocksNode()).not.toBeNull();
    expect(wordsNode()).toBeNull();
    expect(container.querySelector('[data-testid="chat-bubble-text"]')).toBeNull();
    expect(container.textContent).not.toContain('항목 1개');
  });
  it('⭐not told (null / absent — an older server) = the card alone, as before', async () => {
    await render(msg({ blocks: CARD, content: OWN, words_are_summary: null }));
    expect(blocksNode()).not.toBeNull();
    expect(wordsNode()).toBeNull();
    await render(msg({ blocks: CARD, content: OWN }));
    expect(wordsNode()).toBeNull();
  });
  it('own words that are empty or only blanks = the card alone (nothing to show)', async () => {
    await render(msg({ blocks: CARD, content: '  \n ', words_are_summary: false }));
    expect(blocksNode()).not.toBeNull();
    expect(wordsNode()).toBeNull();
  });
  it('a person\'s message and a deleted one draw no card and no words node, whatever the flag says', async () => {
    await render(msg({ blocks: CARD, content: OWN, words_are_summary: false }, 'human'));
    expect(blocksNode()).toBeNull();
    expect(wordsNode()).toBeNull();
    expect(container.querySelector('[data-testid="chat-bubble-text"]')?.textContent).toContain('제가 직접 쓴 글이에요');
    await render(msg({ blocks: CARD, content: OWN, words_are_summary: false, deleted_at: '2026-12-02T02:00:00Z' }));
    expect(wordsNode()).toBeNull();
  });
  it('blocks this build cannot draw = the words are shown as before (one text node, not the words node)', async () => {
    await render(msg({ blocks: [{ type: 'chart' }], content: OWN, words_are_summary: false }));
    expect(blocksNode()).toBeNull();
    expect(wordsNode()).toBeNull();
    expect(container.querySelector('[data-testid="chat-bubble-text"]')?.textContent).toContain('제가 직접 쓴 글이에요');
  });
  it('a message with a template `card` (the card draws instead) shows no words node', async () => {
    await render(msg({ blocks: CARD, content: OWN, words_are_summary: false, card: { kind: 'story', ref: ID } }));
    expect(wordsNode()).toBeNull();
  });
  it('an in-place refresh carries the flag along with the blocks', () => {
    const old = { id: 'm1', content: SUMMARY, blocks: CARD, preset: null, words_are_summary: true as boolean | null, updated: null };
    const fresh = { ...old, content: OWN, words_are_summary: false };
    expect(withMessageRefreshed([old], fresh)[0]!.words_are_summary).toBe(false);
    expect(withMessageRefreshed([old], { ...old })).toEqual([old]);
  });
});
