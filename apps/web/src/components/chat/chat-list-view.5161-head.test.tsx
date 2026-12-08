// @vitest-environment jsdom
//
// story 5161 AC0 · AC6 — the chat list's head carries the «에이전트 N» button (the person's own pick of place: a head button, next to «+ 새 대화», not inside the «⋯» menu · not at the list's end).
// N = the switched-on agents. Any member sees it (the list is for everyone); it stands even when the person cannot start a room. Reverting the head placement turns these red.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import { ChatListView } from './chat-list-view';

vi.mock('@/hooks/use-auto-refresh', () => ({ useAutoRefresh: () => {} }));
const { useDashboardContextMock } = vi.hoisted(() => ({ useDashboardContextMock: vi.fn() }));
vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => useDashboardContextMock() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams('') }));
vi.mock('@/hooks/use-chat-sse', () => ({ useChatSse: () => ({ connected: true, polling: false }) }));
vi.mock('@/components/realtime-provider', () => ({
  useSseMultiplexerContext: () => ({ isAlive: () => false, subscribe: () => () => {}, subscribeMessage: () => () => {}, subscribeReconnect: () => () => {}, connected: true }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement; let root: Root;
beforeEach(() => {
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  useDashboardContextMock.mockReturnValue({ projectMemberships: [{ projectId: 'p1', projectName: '런칭' }], projectMembershipsFailed: false, orgMemberships: [], orgId: 'org-1' });
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.unstubAllGlobals(); });

async function mount(canStartRoom: boolean) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/team-members/agent-count') return { ok: true, json: async () => ({ data: { active: 3 } }) };
    if (url.startsWith('/api/team-members?')) return { ok: true, json: async () => ({ data: [{ id: 'a', name: 'A', is_active: true }, { id: 'b', name: 'B', is_active: false }, { id: 'c', name: 'C', is_active: true }, { id: 'd', name: 'D', is_active: true }] }) };
    if (url.includes('/api/conversations/recent-outside-project')) return { ok: true, json: async () => ({ data: [] }) };
    if (url.includes('/api/conversations?')) return { ok: true, json: async () => ({ data: [], total: 0 }) };
    return { ok: false, status: 404, json: async () => null };
  }));
  await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><ChatListView projectId="p1" currentTeamMemberId="me-1" canStartRoom={canStartRoom} /></NextIntlClientProvider>); });
  for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
}
const q = (id: string) => container.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;

describe('[SID:5161] chat list head — «에이전트 N»', () => {
  it('⭐ the button stands in the head row, before «+ 새 대화», and says the number of switched-on agents (the switched-off one is not counted)', async () => {
    await mount(true);
    const agents = q('chat-list-agents')!; const add = q('chat-list-new')!;
    expect(agents).toBeTruthy();
    expect(agents.textContent).toContain('에이전트 3');
    expect(agents.parentElement, 'the same head row as «+ 새 대화»').toBe(add.parentElement);
    expect(agents.compareDocumentPosition(add) & 4, 'before «+ 새 대화»').toBe(4);
    expect(q('chat-list-options')!.contains(agents), 'not inside the «⋯» menu').toBe(false);
  });

  it('⭐ a person who cannot start a room still sees it (the list of agents is for every member)', async () => {
    await mount(false);
    expect(q('chat-list-new')).toBeNull();
    expect(q('chat-list-agents')).toBeTruthy();
  });
});
