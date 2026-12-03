// @vitest-environment jsdom
//
// story 5061 (K1) — the blocks an AGENT sent are drawn as ONE card instead of its words (the words are the server's summary). // (harness from the 5059 unfurl test)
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
const blocksNode = () => container.querySelector('[data-testid="chat-bubble-blocks"]');
const BLOCKS = [{ type: 'header', text: '오늘의 진행' }, { type: 'text', text: '둘이 끝났어요' }, { type: 'progress', items: [{ label: '화면 정리', status: 'done' }, { label: '검증', status: 'active', percent: 60 }] }, { type: 'table', columns: ['화면', '상태'], rows: [['목록', '끝']] }];

describe('ChatBubble — story 5061 (K1) the blocks of an agent', () => {
  it('normalizeToMessage keeps `blocks` whole — absent = null', () => {
    const raw = { id: 'm1', conversation_id: 'c1', sender_id: 's1', content: 'x', created_at: '2026-11-30T00:00:00Z' };
    expect(normalizeToMessage({ ...raw, blocks: BLOCKS }).blocks).toEqual(BLOCKS);
    expect(normalizeToMessage(raw).blocks).toBeNull();
  });
  it('⭐an agent\'s blocks are drawn as ONE card — the progress rows and the table are there, the summary words are NOT drawn as a bubble', async () => {
    await render(msg({ blocks: BLOCKS, content: '오늘의 진행\n둘이 끝났어요\n항목 4개' }));
    expect(blocksNode()).not.toBeNull();
    expect(blocksNode()!.textContent).toContain('오늘의 진행');
    expect(blocksNode()!.querySelectorAll('[role="progressbar"]').length).toBeGreaterThanOrEqual(1);
    expect(blocksNode()!.querySelector('table')).not.toBeNull();
    expect(container.querySelector('[data-testid="chat-bubble-text"]')).toBeNull();
  });
  it('⭐blocks this build cannot draw (an unknown type · a line that does not fit) = the words are shown as before', async () => {
    await render(msg({ blocks: [{ type: 'chart' }], content: '요약 글이에요' }));
    expect(blocksNode()).toBeNull();
    expect(container.querySelector('[data-testid="chat-bubble-text"]')?.textContent).toContain('요약 글이에요');
  });
  it('an unknown block among known ones is skipped, the rest is drawn', async () => {
    await render(msg({ blocks: [{ type: 'chart' }, { type: 'text', text: '남은 글' }] }));
    expect(blocksNode()!.textContent).toContain('남은 글');
  });
  it('a person\'s message never draws blocks (the server refuses to store them — and the web does not read them off a person) · a deleted message neither', async () => {
    await render(msg({ blocks: BLOCKS }, 'human'));
    expect(blocksNode()).toBeNull();
    await render(msg({ blocks: BLOCKS, deleted_at: '2026-11-30T02:00:00Z' }));
    expect(blocksNode()).toBeNull();
  });
  it('a message without blocks is drawn exactly as before', async () => {
    await render(msg());
    expect(blocksNode()).toBeNull();
    expect(container.querySelector('[data-testid="chat-bubble-text"]')).not.toBeNull();
  });
  it('⭐(story 5066 K5) a card of blocks takes the row\'s width minus the avatar gutter on touch — a plain text bubble keeps the 72 % column', async () => {
    await render(msg({ blocks: BLOCKS, content: '요약' }));
    expect(container.querySelector('[data-chat-content]')!.className).toContain('touch:!max-w-[calc(100%_-_36px)]');
    await act(async () => { root.unmount(); }); root = createRoot(container);
    await render(msg({ content: '그냥 글이에요' }));
    expect(container.querySelector('[data-chat-content]')!.className).not.toContain('touch:!max-w-');
  });
  it('⭐(story 5066 K5) the card\'s kind icon follows the PRESET the server spread it from — none / an unknown form = the default tile; normalizeToMessage keeps the name only as a string', async () => {
    const head = () => blocksNode()!.querySelector('header [data-icon]')!.getAttribute('data-icon');
    await render(msg({ blocks: BLOCKS, preset: 'pull_request', content: '요약' }));
    expect(head()).toBe('merge');
    await act(async () => { root.unmount(); }); root = createRoot(container);
    await render(msg({ blocks: BLOCKS, preset: 'decision_request', content: '요약' }));
    expect(head()).toBe('touch_app');
    await act(async () => { root.unmount(); }); root = createRoot(container);
    await render(msg({ blocks: BLOCKS, preset: 'a_form_of_a_newer_server', content: '요약' }));
    expect(head()).toBe('monitoring'); // the default tile
    await act(async () => { root.unmount(); }); root = createRoot(container);
    await render(msg({ blocks: BLOCKS, content: '요약' }));
    expect(head()).toBe('monitoring');
    const raw = { id: 'm1', conversation_id: 'c1', sender_id: 's1', content: 'x', created_at: '2026-11-30T00:00:00Z' };
    expect(normalizeToMessage({ ...raw, blocks: BLOCKS, preset: 'progress_report' }).preset).toBe('progress_report');
    expect(normalizeToMessage({ ...raw, preset: 5 }).preset).toBeNull();
    expect(normalizeToMessage(raw).preset).toBeNull();
  });
  it('⭐(story 5066 K5c-2) a card that was updated says «updated · when · n-th» on its foot — and not before; normalizeToMessage keeps only the shape the server writes', async () => {
    await render(msg({ blocks: BLOCKS, content: '요약', updated: { n: 3, at: '2026-11-30T02:00:00+00:00' } }));
    const foot = blocksNode()!.querySelector('footer')!;
    expect(foot.textContent).toContain('업데이트됨');
    expect(foot.textContent).toContain('3번째');
    await act(async () => { root.unmount(); }); root = createRoot(container);
    await render(msg({ blocks: BLOCKS, content: '요약', updated: null }));
    expect(blocksNode()!.textContent).not.toContain('업데이트됨');
    const raw = { id: 'm1', conversation_id: 'c1', sender_id: 's1', content: 'x', created_at: '2026-11-30T00:00:00Z' };
    expect(normalizeToMessage({ ...raw, blocks: BLOCKS, updated: { n: 2, at: '2026-11-30T02:00:00+00:00', extra: 'dropped' } }).updated).toEqual({ n: 2, at: '2026-11-30T02:00:00+00:00' });
    for (const odd of [null, 'x', { n: 0, at: '2026-11-30T02:00:00+00:00' }, { n: 1.5, at: '2026-11-30T02:00:00+00:00' }, { n: true, at: '2026-11-30T02:00:00+00:00' }, { n: 1, at: 'not a moment' }, { n: 1, at: '2026-11-30' }, { n: 1, at: '2026-11-30T02:00:00' }, { n: 1, at: '2026-11-30T24:00+00:00' }, { n: 1, at: '2026-11-30T23:60:00Z' }, { n: 1, at: '2026-02-30T00:00:00+00:00' }, { n: 1, at: '2026-11-30T02:00:00+24:00' }, { n: 1, at: '2026-13-01T00:00:00Z' }, { n: 1, at: 5 }, { n: 1_000_000, at: '2026-11-30T02:00:00+00:00' }, { n: 1 }]) {
      expect(normalizeToMessage({ ...raw, updated: odd as never }).updated, JSON.stringify(odd)).toBeNull();
    }
    expect(normalizeToMessage(raw).updated).toBeNull();
  });
});
