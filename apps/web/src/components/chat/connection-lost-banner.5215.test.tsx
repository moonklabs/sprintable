// @vitest-environment jsdom
// story #5215 — the strip above the chats says «lost» only of a connection that was there: through the real provider, with the multiplexer's `connected` as the only given part
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import koMessages from '../../../messages/ko.json';

const mux = vi.hoisted(() => ({ connected: false }));
vi.mock('@/lib/realtime/sse-multiplexer', () => ({ useSseMultiplexer: () => ({ get connected() { return mux.connected; } }) }));

import { RealtimeProvider } from '@/components/realtime-provider';
import { ConnectionLostBanner } from './connection-lost-banner';

let container: HTMLDivElement;
let root: Root;
beforeEach(() => { mux.connected = false; container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); });

const words = async (connected: boolean, polling: boolean, inside = true) => {
  mux.connected = connected;
  const banner = <ConnectionLostBanner polling={polling} onRefresh={() => undefined} />;
  await act(async () => {
    root.render(<NextIntlClientProvider locale="ko" messages={koMessages}>{inside ? <RealtimeProvider currentTeamMemberId="me-1">{banner}</RealtimeProvider> : banner}</NextIntlClientProvider>);
  });
  return container.querySelector('[data-testid="connection-lost-banner-text"]')?.textContent;
};

describe('the strip above the chats (story #5215)', () => {
  it('before the first connection it says «connecting», with and without the automatic refresh', async () => {
    expect(await words(false, false)).toBe('연결하고 있어요');
    expect(await words(false, true)).toBe('연결하고 있어요 · 자동 새로고침 중');
  });
  it('once it has been connected, a connection that goes away is «lost»', async () => {
    await words(true, false);
    expect(await words(false, false)).toBe('연결이 끊겼어요');
    expect(await words(false, true)).toBe('연결이 끊겼어요 · 자동 새로고침 중');
  });
  it('outside a provider the words are the ones it always had', async () => {
    expect(await words(false, false, false)).toBe('연결이 끊겼어요');
  });
});
