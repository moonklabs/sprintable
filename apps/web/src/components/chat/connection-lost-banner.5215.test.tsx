// @vitest-environment jsdom
// story #5215 — the strip above the chats says «lost» only of a connection that was there: the real strip, provider and multiplexer, with the browser's EventSource as the only given part
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import koMessages from '../../../messages/ko.json';
import { RealtimeProvider } from '@/components/realtime-provider';
import { ConnectionLostBanner } from './connection-lost-banner';

class GivenEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static all: GivenEventSource[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) { GivenEventSource.all.push(this); }
  addEventListener() { /* no named event is sent here */ }
  close() { /* nothing to end */ }
}
const newest = () => GivenEventSource.all[GivenEventSource.all.length - 1];

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  GivenEventSource.all = [];
  vi.useFakeTimers(); // a retry after a failure never comes by itself
  vi.stubGlobal('EventSource', GivenEventSource);
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const draw = async (member: string | null, polling = false) => {
  const banner = <ConnectionLostBanner polling={polling} onRefresh={() => undefined} />;
  await act(async () => {
    root.render(<NextIntlClientProvider locale="ko" messages={koMessages}>{member ? <RealtimeProvider currentTeamMemberId={member}>{banner}</RealtimeProvider> : banner}</NextIntlClientProvider>);
  });
};
const words = () => container.querySelector('[data-testid="connection-lost-banner-text"]')?.textContent;
const opens = () => act(async () => { newest().onopen?.(); });
const fails = () => act(async () => { newest().onerror?.(); });

describe('the strip above the chats (story #5215)', () => {
  it('before the first connection it says «connecting», with and without the automatic refresh, and still after a first try that failed', async () => {
    await draw('me-1');
    expect(words()).toBe('연결하고 있어요');
    await draw('me-1', true);
    expect(words()).toBe('연결하고 있어요 · 자동 새로고침 중');
    await fails();
    expect(words()).toBe('연결하고 있어요 · 자동 새로고침 중');
  });
  it('once it has been connected, a connection that goes away is «lost»', async () => {
    await draw('me-1');
    await opens();
    await fails();
    expect(words()).toBe('연결이 끊겼어요');
    await draw('me-1', true);
    expect(words()).toBe('연결이 끊겼어요 · 자동 새로고침 중');
  });
  it('another member (another organisation) starts again at «connecting», and has its own «lost»', async () => {
    await draw('me-1');
    await opens();
    await draw('me-2');
    expect(newest().url).toContain('member_id=me-2');
    expect(words()).toBe('연결하고 있어요');
    await opens();
    await fails();
    expect(words()).toBe('연결이 끊겼어요');
  });
  it('outside a provider the words are the ones it always had', async () => {
    await draw(null);
    expect(words()).toBe('연결이 끊겼어요');
  });
});
