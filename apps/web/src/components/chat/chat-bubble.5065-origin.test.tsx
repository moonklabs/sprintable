// @vitest-environment jsdom
//
// story 5065 — with the REAL ChatBubble (and the real ThreadPanel): an artifact chip pressed inside a message opens through the reading-panel context carrying THAT message's id (`fromMessageId`) — in the room's list and in a thread (the original and a reply alike).
// (chat-view.5065-artifact-open.test.tsx stands in for the bubble; this one guards that the real bubble really reaches the context.)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import { ChatBubble } from './chat-bubble';
import { ThreadPanel } from './thread-panel';
import { ReadingPanelOrigin, ReadingPanelProvider } from './reading-panel-context';
import type { ReadingPanelTarget } from './reading-panel';
import type { ChatMessage } from '@/hooks/use-chat-sse';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => ({ projectId: 'proj-1', currentTeamMemberId: 'member-1', currentMemberType: 'human', role: 'member', projectMemberships: [] }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ addToast: () => {} }) }));
vi.mock('./chat-input', () => ({ ChatInput: () => null }));

const ART = '44444444-4444-4444-4444-444444444444';
const msg = (id: string, parent: string | null = null): ChatMessage => ({
  id, memo_id: 'conv-1', created_by: 'agent-1', sender_name: '오르테가', sender_type: 'agent', sender_avatar_url: null, sender_runtime_type: null,
  content: `시안 확인: [시안 A](entity:artifact:${ART})`, attachments: [], created_at: '2026-11-01T00:00:00.000Z', parent_id: parent,
  references: [{ target_type: 'artifact', target_id: ART, form: 'mention', referenced_at: '2026-11-01T00:00:00.000Z' }],
} as ChatMessage);

let container: HTMLDivElement;
let root: Root;
let opened: ReadingPanelTarget[];
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  opened = [];
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ data: [] }) })));
  Element.prototype.scrollIntoView = vi.fn(); // (jsdom has none; the thread panel scrolls to its end after loading)
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.unstubAllGlobals(); });

const provide = (node: React.ReactNode) => (
  <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
    <ReadingPanelProvider value={{ open: (t) => opened.push(t), close: () => {}, navigateTo: () => {} }}>{node}</ReadingPanelProvider>
  </NextIntlClientProvider>
);
const pressChip = async () => { await act(async () => { (container.querySelector('button') as HTMLButtonElement).click(); }); };

describe('[SID:5065] a press on an artifact chip carries its message (the real bubble)', () => {
  it('⭐in the room\'s list: fromMessageId = the bubble\'s own message', async () => {
    await act(async () => { root.render(provide(<ReadingPanelOrigin messageId="m-list"><ChatBubble message={msg('m-list')} isMine={false} /></ReadingPanelOrigin>)); });
    await pressChip();
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({ kind: 'entity', entityType: 'artifact', entityId: ART, fromMessageId: 'm-list' });
  });

  it('⭐in a thread: the original carries its own id (reverted → no way back to the line)', async () => {
    await act(async () => { root.render(provide(<ThreadPanel parentMessage={msg('parent-1')} conversationId="conv-1" currentTeamMemberId="member-1" projectId="proj-1" onClose={() => {}} entityStatusByKey={{}} setEntityStatusByKey={() => {}} requestedEntityStatusKeysRef={{ current: new Set() }} />)); });
    for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
    const original = container.querySelector('[data-testid="thread-original"] button') as HTMLButtonElement;
    await act(async () => { original.click(); });
    expect(opened.at(-1)).toMatchObject({ entityType: 'artifact', fromMessageId: 'parent-1' });
  });
});
