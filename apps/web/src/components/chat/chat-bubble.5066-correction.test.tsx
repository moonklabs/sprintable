// @vitest-environment jsdom
//
// story 5066 (K5c-3) — the two ends of a CORRECTION: «수정됨 · 수정본 보기» on the message that was corrected (a button that goes to the correcting message), «이전 메시지» on the correcting message (a button that goes back).
// Drawn only in the shape the server writes (a UUID · an ISO moment with its zone) · never on a deleted message · the words only (no button) where the screen cannot jump to a message. (harness from the 5061 blocks test)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { ChatBubble } from './chat-bubble';
import { normalizeToMessage, type ChatMessage } from '@/hooks/use-chat-sse';
import { withMessageRefreshed } from '@/lib/chat-message-updated';
import koMessages from '../../../messages/ko.json';
import enMessages from '../../../messages/en.json';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('@/app/dashboard/dashboard-shell', () => ({
  useDashboardContext: () => ({ projectId: 'proj-1', currentTeamMemberId: 'member-1', currentMemberType: 'human', role: 'member', projectMemberships: [] }),
}));
vi.mock('next/image', () => ({ default: () => null }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }));

let container: HTMLDivElement; let root: Root;
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } })));
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.unstubAllGlobals(); });

const EARLIER = '0d6e953f-6d43-42c1-a87c-b023544497db';
const LATER = '5a1c3b1e-9f0a-4c53-8d57-2f1d1b6f7a10';
const AT = '2026-11-30T14:00:00+00:00';
const msg = (extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id: 'm1', memo_id: 'conv-1', created_by: 's1', sender_name: '에이전트', sender_type: 'agent', sender_avatar_url: null, sender_runtime_type: null,
  content: '숫자가 틀렸어요', attachments: [], created_at: '2026-11-30T01:00:00.000Z', ...extra,
} as ChatMessage);
async function render(m: ChatMessage, onGoToMessage?: (id: string) => void, locale: 'ko' | 'en' = 'ko') {
  await act(async () => {
    root.render(<NextIntlClientProvider locale={locale} messages={locale === 'ko' ? koMessages : enMessages} timeZone="Asia/Seoul"><ChatBubble message={m} isMine={false} isGrouped={false} onGoToMessage={onGoToMessage} /></NextIntlClientProvider>);
  });
  await act(async () => { await Promise.resolve(); });
}
const q = (id: string) => container.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;

describe('ChatBubble — story 5066 (K5c-3) a correction, both ends', () => {
  it('⭐the corrected message says «수정됨 · 수정본 보기» and the button goes to the correcting message', async () => {
    const go = vi.fn();
    await render(msg({ corrected_by: { id: LATER, at: AT } }), go);
    const b = q('chat-bubble-corrected')!;
    expect(b.tagName).toBe('BUTTON');
    expect(b.textContent).toContain('수정됨');
    expect(b.textContent).toContain('수정본 보기');
    await act(async () => { b.click(); });
    expect(go).toHaveBeenCalledExactlyOnceWith(LATER);
    expect(q('chat-bubble-corrects')).toBeNull();
  });
  it('⭐the correcting message says «이전 메시지» and the button goes back to the earlier one', async () => {
    const go = vi.fn();
    await render(msg({ corrects: EARLIER }), go);
    const b = q('chat-bubble-corrects')!;
    expect(b.tagName).toBe('BUTTON');
    expect(b.textContent).toContain('이전 메시지');
    await act(async () => { b.click(); });
    expect(go).toHaveBeenCalledExactlyOnceWith(EARLIER);
    expect(q('chat-bubble-corrected')).toBeNull();
  });
  it('in English the words are «Corrected · See the corrected version» and «Earlier message»', async () => {
    await render(msg({ corrected_by: { id: LATER, at: AT }, corrects: EARLIER }), vi.fn(), 'en');
    expect(q('chat-bubble-corrected')!.textContent).toContain('Corrected');
    expect(q('chat-bubble-corrected')!.textContent).toContain('See the corrected version');
    expect(q('chat-bubble-corrects')!.textContent).toContain('Earlier message');
  });
  it('a screen that cannot jump (no handler) shows the words only — no button, and no «수정본 보기» pointer that leads nowhere', async () => {
    await render(msg({ corrected_by: { id: LATER, at: AT }, corrects: EARLIER }));
    expect(q('chat-bubble-corrected')!.tagName).toBe('SPAN');
    expect(q('chat-bubble-corrected')!.textContent).toContain('수정됨');
    expect(q('chat-bubble-corrected')!.textContent).not.toContain('수정본 보기');
    expect(q('chat-bubble-corrects')!.tagName).toBe('SPAN');
    expect(container.querySelectorAll('[data-testid^="chat-bubble-corre"] button').length).toBe(0);
  });
  it('a plain message with neither end draws nothing · a deleted message draws neither end (the tombstone says only that)', async () => {
    await render(msg());
    expect(q('chat-bubble-correction')).toBeNull();
    await render(msg({ corrected_by: { id: LATER, at: AT }, corrects: EARLIER, deleted_at: '2026-11-30T02:00:00Z', content: '' }), vi.fn());
    expect(q('chat-bubble-correction')).toBeNull();
  });
  it('normalizeToMessage keeps each end ONLY in the shape the server writes — a stray value is none', () => {
    const raw = { id: 'm1', conversation_id: 'c1', sender_id: 's1', content: 'x', created_at: '2026-11-30T00:00:00Z' };
    expect(normalizeToMessage({ ...raw, corrects: EARLIER, corrected_by: { id: LATER, at: AT } })).toMatchObject({ corrects: EARLIER, corrected_by: { id: LATER, at: AT } });
    expect(normalizeToMessage(raw)).toMatchObject({ corrects: null, corrected_by: null });
    for (const odd of ['not a uuid', 5, null, {}, [EARLIER], `${EARLIER}x`]) expect(normalizeToMessage({ ...raw, corrects: odd }).corrects).toBeNull();
    for (const odd of [{ id: LATER }, { id: 'nope', at: AT }, { id: LATER, at: '2026-11-30' }, { id: LATER, at: '2026-11-30T24:00+00:00' }, { id: LATER, at: 5 }, 'x', [LATER]]) {
      expect(normalizeToMessage({ ...raw, corrected_by: odd }).corrected_by).toBeNull();
    }
  });
  it('the refresh a `message_updated` frame brings carries the new «corrected» mark (and its removal, when the correcting message is deleted)', () => {
    const before = [{ id: 'm1', blocks: null, preset: null, updated: null, content: 'x', corrected_by: null as { id: string; at: string } | null }];
    const marked = withMessageRefreshed(before, { ...before[0]!, corrected_by: { id: LATER, at: AT } });
    expect(marked[0]!.corrected_by).toEqual({ id: LATER, at: AT });
    expect(withMessageRefreshed(marked, { ...marked[0]!, corrected_by: null })[0]!.corrected_by).toBeNull();
    expect(withMessageRefreshed(marked, { ...marked[0]! })).toBe(marked); // (nothing differs: the same list back)
  });
});
