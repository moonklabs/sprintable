// @vitest-environment jsdom
//
// story 5157 J3 — the bell's 30-second unread-count tick does not ask while the window is hidden; coming back asks once (the existing `visibilitychange` rule).
import { RealtimeProvider } from '@/components/realtime-provider';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }) }));
const { NotificationBell } = await import('./notification-bell');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let calls: string[] = [];
let hidden = false;

beforeEach(() => {
  vi.useFakeTimers();
  calls = []; hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    calls.push(url);
    return new Response(JSON.stringify({ count: 0 }), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove(); vi.unstubAllGlobals(); vi.useRealTimers();
  delete (document as unknown as { hidden?: unknown }).hidden;
});

const countCalls = () => calls.filter((u) => u.includes('/api/event-notifications/unread-count')).length;
async function flush() { await act(async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); }); }
async function advance(ms: number) { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); await flush(); }

describe('벨 — 가만히 있을 때(story 5157 J3)', () => {
  async function mount() {
    await act(async () => {
      root.render(
        <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
          <RealtimeProvider currentTeamMemberId="me-1"><NotificationBell /></RealtimeProvider>
        </NextIntlClientProvider>,
      );
    });
    await flush();
  }

  it('⭐보이는 창은 30초마다 개수를 묻고, 보이지 않는 창은 5분이 지나도 0번 — 틱의 «숨었나» 검사를 지우면 RED', async () => {
    await mount();
    const first = countCalls();
    expect(first).toBeGreaterThan(0);
    await advance(30_000);
    expect(countCalls()).toBe(first + 1);
    hidden = true;
    const before = countCalls();
    await advance(300_000);
    expect(countCalls()).toBe(before);
  });

  it('보이게 되면(visibilitychange) 한 번 묻는다', async () => {
    await mount();
    hidden = true; await advance(120_000);
    const before = countCalls();
    hidden = false;
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await flush();
    expect(countCalls()).toBe(before + 1);
  });
});
