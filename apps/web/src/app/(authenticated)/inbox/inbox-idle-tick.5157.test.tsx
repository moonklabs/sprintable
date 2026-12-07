// @vitest-environment jsdom
// story 5157 J3 — the inbox's 15-second notification tick does not run while the window is hidden (one visible inbox at rest asked 39 times a minute); coming back to it reads once.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { TopBarProvider } from '@/components/nav/top-bar-context';
import koMessages from '../../../../messages/ko.json';

const { useDashboardContextMock } = vi.hoisted(() => ({ useDashboardContextMock: vi.fn() }));
vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => useDashboardContextMock() }));
vi.mock('../../dashboard/dashboard-shell', () => ({ useDashboardContext: () => useDashboardContextMock() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
vi.mock('@/components/inbox/approvals-queue', () => ({ ApprovalsQueue: () => null }));
vi.mock('@/components/attention-queue/attention-queue-view', () => ({ AttentionQueueView: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let calls: string[] = [];
let visibility: 'visible' | 'hidden' = 'visible';
let firstGate: Promise<void> | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  calls = []; visibility = 'visible'; firstGate = null;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    calls.push(url);
    if (url.includes('/api/notifications') && firstGate) { const g = firstGate; firstGate = null; await g; }
    if (url.includes('/api/notifications')) return { ok: true, status: 200, json: async () => ({ data: [], meta: { unreadCount: 0, hasMore: false, nextCursor: null } }) };
    return { ok: true, status: 200, json: async () => ({ items: [] }) };
  }));
  useDashboardContextMock.mockReturnValue({ currentTeamMemberId: 'me-1', projectId: 'proj-1' });
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove(); vi.unstubAllGlobals(); vi.useRealTimers();
  delete (document as unknown as { visibilityState?: unknown }).visibilityState;
});

const notifCalls = () => calls.filter((u) => u.startsWith('/api/notifications')).length;
async function flush() { await act(async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); }); }
async function advance(ms: number) { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); await flush(); }

describe('결재함 알림 틱 — 가만히 있을 때(story 5157 J3)', () => {
  async function mount() {
    const { default: InboxPage } = await import('./page');
    await act(async () => {
      root.render(
        <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
          <TopBarProvider><InboxPage /></TopBarProvider>
        </NextIntlClientProvider>,
      );
    });
    await flush();
  }

  it('⭐보이는 창은 15초마다 읽고, 보이지 않는 창은 2분이 지나도 0번 — 틱의 «보이나» 검사를 지우면 RED', async () => {
    await mount();
    const first = notifCalls();
    expect(first).toBeGreaterThan(0);
    await advance(15_000);
    expect(notifCalls()).toBe(first + 1);
    visibility = 'hidden';
    const before = notifCalls();
    await advance(120_000);
    expect(notifCalls()).toBe(before);
  });

  it('보이게 되면(visibilitychange) 한 번 읽는다 — 숨어 있던 동안의 변화를 다음 틱까지 기다리지 않는다', async () => {
    await mount();
    visibility = 'hidden'; await advance(60_000);
    const before = notifCalls();
    visibility = 'visible';
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await flush();
    expect(notifCalls()).toBe(before + 1);
  });
  it('⭐첫 쪽 읽기가 아직 오는 중이면 돌아옴 읽기는 안 한다(늦게 온 첫 쪽 응답이 새 목록을 덮지 않게) — 검사를 지우면 RED', async () => {
    let release: () => void = () => {};
    firstGate = new Promise<void>((r) => { release = r; });
    await mount(); // the first page is held
    const before = notifCalls();
    visibility = 'visible';
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await flush();
    expect(notifCalls()).toBe(before);
    release(); await flush();
  });
});
