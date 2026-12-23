// @vitest-environment jsdom
// story #5215 — the strip above the chats says «lost» only of a connection that was there: the real strip, provider and multiplexer, with the browser's EventSource as the only given part
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import koMessages from '../../../messages/ko.json';
import { RealtimeProvider } from '@/components/realtime-provider';
import { ConnectionLostBanner } from './connection-lost-banner';
import { fetchWithAuth } from '@/lib/db/client';
import { resetSessionExpired, signalSessionExpired } from '@/lib/auth/session-expired-signal';

vi.mock('@/lib/db/client', () => ({ fetchWithAuth: vi.fn() })); // (the question «is the session still there»)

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
  closed = false;
  close() { this.closed = true; }
}
const newest = () => GivenEventSource.all[GivenEventSource.all.length - 1];

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  GivenEventSource.all = [];
  refreshed.mockReset(); vi.mocked(fetchWithAuth).mockReset();
  vi.useFakeTimers(); // a retry after a failure never comes by itself
  vi.stubGlobal('EventSource', GivenEventSource);
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); resetSessionExpired(); });

const refreshed = vi.fn();
const draw = async (member: string | null, polling = false) => {
  const banner = <ConnectionLostBanner polling={polling} onRefresh={refreshed} />;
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

describe('«새로고침» on the strip also connects again at once (story #5215)', () => {
  const tries = () => GivenEventSource.all.length;
  const press = () => act(async () => { container.querySelector('button')!.click(); });
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  /** the browser gives the stream up (a 503): the session is asked about, then the next try is waited for */
  const refused = () => act(async () => { newest().readyState = 2; newest().onerror?.(); });
  const session = (ok = true) => { let answer: () => void = () => undefined; vi.mocked(fetchWithAuth).mockReturnValueOnce(new Promise((r) => { answer = () => r({ ok } as Response); })); return () => act(async () => { answer(); }); };
  const comeBack = async (how: string) => {
    if (how === 'focus') { await act(async () => { window.dispatchEvent(new Event('focus')); }); return; }
    const seen = vi.spyOn(document, 'visibilityState', 'get');
    seen.mockReturnValue('hidden'); await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await wait(3_500); seen.mockReturnValue('visible'); await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    seen.mockRestore();
  };
  /** four tries that failed: the next one is at least 24 s away */
  const longOutage = async () => {
    await draw('me-1'); await opens();
    for (let i = 0; i < 4; i += 1) { await fails(); if (i < 3) await wait(10_000); }
    expect(tries()).toBe(4); await wait(20_000); expect(tries()).toBe(4);
  };

  it('⭐the wait is dropped: one try at once, the refresh of the messages with it, and no second try when the old wait would have ended', async () => {
    await longOutage();
    await press();
    expect(tries()).toBe(5); expect(refreshed).toHaveBeenCalledTimes(1);
    await opens(); await wait(60_000);
    expect(tries()).toBe(5); expect(newest().closed).toBe(false);
  });
  it('⭐pressed again while that try is under way, or once the stream is open: no further try, the messages are still refreshed', async () => {
    await longOutage();
    await press(); await press(); await press();
    expect(tries()).toBe(5); expect(refreshed).toHaveBeenCalledTimes(3);
    await opens(); await press();
    expect(tries()).toBe(5); expect(newest().closed).toBe(false);
  });
  it('⭐the window came back to the front and is connecting already: a press does not end that try', async () => {
    await longOutage();
    await comeBack('focus');
    expect(tries()).toBe(5); const going = newest();
    await press();
    expect(tries()).toBe(5); expect(going.closed).toBe(false); expect(refreshed).toHaveBeenCalledTimes(1);
  });
  it.each(['focus', 'visibility'])('⭐the window came back (%s) while a try was waited for: the stream it opens is the only one, and it is still open when the old wait would have ended', async (how) => {
    await longOutage();
    await comeBack(how);
    expect(tries()).toBe(5); const going = newest();
    await opens(); await wait(40_000);
    expect(tries()).toBe(5); expect(going.closed).toBe(false);
  });
  it('⭐the window came back while the session was being asked about: the late «still there» starts no wait that would end the new stream', async () => {
    await longOutage(); await press();
    const answered = session(); await refused();
    await wait(4_000); await comeBack('focus');
    expect(tries()).toBe(6); const going = newest(); await opens();
    await press(); await answered(); await wait(40_000);
    expect(tries()).toBe(6); expect(going.closed).toBe(false);
    await fails(); expect(tries()).toBe(6); // (that press is over too: this failure waits like any other)
  });
  it('⭐one press is one try, also when the window came back in between and that stream fails again and again', async () => {
    await longOutage(); await press();
    const answered = session(); await refused();
    await press(); await wait(4_000); await comeBack('focus');
    expect(tries()).toBe(6);
    await fails(); expect(tries()).toBe(7); // the press
    await fails(); await answered(); await wait(23_000); expect(tries()).toBe(7);
  });
  it('⭐a try asked for that fails too does not shorten the waits: the next one is again at least 24 s away', async () => {
    await longOutage();
    await press(); await fails();
    await wait(23_000); expect(tries()).toBe(5);
    await wait(14_000); expect(tries()).toBe(6);
  });
  it('⭐pressed while the session is being asked about: no try before the answer, one right after it, and only one', async () => {
    await longOutage(); await press();
    const answered = session(); await refused();
    await press(); await press();
    expect(tries()).toBe(5);
    await answered();
    expect(tries()).toBe(6);
    // the press was used up: the next failure waits as before
    const again = session(); await refused(); await again();
    expect(tries()).toBe(6); await wait(23_000); expect(tries()).toBe(6);
  });
  it('⭐two questions at once: the older «still there» connects nothing, and when the newer one says «gone» there is no try at all', async () => {
    await longOutage(); await press();
    const older = session(); await refused();
    await wait(4_000); await comeBack('focus'); expect(tries()).toBe(6);
    const newer = session(false); await refused(); await press();
    await older(); expect(tries()).toBe(6);
    signalSessionExpired(); await newer(); await wait(40_000);
    expect(tries()).toBe(6);
  });
  it('⭐two questions at once, both «still there»: the press is one try, made at the newer answer', async () => {
    await longOutage(); await press();
    const older = session(); await refused();
    await wait(4_000); await comeBack('focus');
    const newer = session(); await refused(); await press();
    await older(); expect(tries()).toBe(6);
    await newer(); expect(tries()).toBe(7);
  });
  it('the session is gone: no try, however often it is pressed', async () => {
    await longOutage(); await press();
    const answered = session(false); await refused(); await press();
    signalSessionExpired(); await answered(); await press(); await wait(60_000);
    expect(tries()).toBe(5);
  });
  it('outside a provider the button only refreshes', async () => {
    await draw(null); await press();
    expect(refreshed).toHaveBeenCalledTimes(1); expect(tries()).toBe(0);
  });
});
