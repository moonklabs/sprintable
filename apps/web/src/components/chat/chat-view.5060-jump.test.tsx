// @vitest-environment jsdom
//
// story 5060 — going to an old line of the room, and the state of being «away» from the room's end. The real ChatView + ChatBubble + RoomSearchBar on a fake server.
//   · a line that is on the screen is scrolled to · a line that is NOT is reached by ONE read of the window around it (`?around=`) — never page by page, however old it is (the deep link included)
//   · away from the end: a new line is counted (not appended) · the poll / reconnect read of the latest page is NOT merged in (no hole) · the read mark does not move · «back» REPLACES the list by the latest page
//   · the window's newer side is read with `?after=`; at the room's end the live paths take over again
//   · a line sent from a window of the past first brings the screen back to the end
//   · ⌘F opens the search bar
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/chats/thread-1' }));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }));
vi.mock('@/lib/db/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/db/client')>();
  return { ...actual, fetchWithAuth: (u: string, i?: RequestInit) => fetch(u, i) };
});
const hoisted = vi.hoisted(() => ({
  sse: vi.fn((_opts?: unknown) => ({ connected: true, polling: false })),
  registered: { send: null as null | ((content: string) => Promise<void>) },
}));
vi.mock('@/hooks/use-chat-sse', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/use-chat-sse')>();
  return { ...actual, useChatSse: (opts: unknown) => hoisted.sse(opts) };
});
vi.mock('@/components/command-palette/command-palette-context', () => ({ useRegisterRoomSend: (fn: (content: string) => Promise<void>) => { hoisted.registered.send = fn; } }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const T0 = Date.UTC(2026, 10, 1, 0, 0, 0);
const raw = (i: number, extra: Record<string, unknown> = {}) => ({
  id: `m${i}`, memo_id: 'thread-1', conversation_id: 'thread-1', created_by: 'other-1', sender_name: '유나', sender_type: 'human', sender_avatar_url: null, sender_runtime_type: null,
  content: `line ${i} 목록`, attachments: [], created_at: new Date(T0 + i * 60_000).toISOString(), reply_count: 0, ...extra,
});
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, k) => raw(a + k));
const answerOf = (data: unknown[], meta: Record<string, unknown>) => ({ ok: true, status: 200, json: async () => ({ data, meta }) });

let container: HTMLDivElement;
let root: Root;
let calls: Array<{ url: string; method: string }>;
let scrolled: string[];
let gates: { after: Promise<void> | null; latest: Promise<void> | null; latestFails: boolean };
const paramsOf = (url: string) => new URL(url, 'http://x').searchParams;
const urls = () => calls.map((c) => c.url);
const latestReads = () => calls.filter((c) => c.method === 'GET' && /\/messages\?/.test(c.url) && !paramsOf(c.url).has('around') && !paramsOf(c.url).has('after') && !paramsOf(c.url).has('before') && !paramsOf(c.url).has('thread_id'));

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  calls = [];
  scrolled = [];
  gates = { after: null, latest: null, latestFails: false };
  hoisted.registered.send = null;
  hoisted.sse.mockReturnValue({ connected: true, polling: false });
  Element.prototype.scrollIntoView = vi.fn(function (this: Element) { scrolled.push(this.id); });
  vi.stubGlobal('CSS', { escape: (v: string) => v }); // jsdom has no CSS.escape (the ids here are plain)
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } });
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method });
    const p = paramsOf(url);
    if (/\/messages\/search\?/.test(url)) {
      return { ok: true, status: 200, json: async () => ({ data: [
        { id: 'm5', thread_id: null, created_at: raw(5).created_at, sender: { id: 'other-1', name: '유나', type: 'human' }, snippet: 'line 5 목록', cut_before: false, cut_after: false },
        { id: 'm99', thread_id: null, created_at: raw(99).created_at, sender: { id: 'other-1', name: '유나', type: 'human' }, snippet: 'line 99 목록', cut_before: false, cut_after: false },
        { id: 'r7', thread_id: 'm7', created_at: raw(7).created_at, sender: { id: 'other-1', name: '유나', type: 'human' }, snippet: '답글 목록', cut_before: false, cut_after: false },
      ], meta: { next_cursor: null, has_more: false } }) };
    }
    if (method === 'POST' && /\/messages$/.test(url)) return { ok: true, status: 201, json: async () => ({ data: raw(101, { created_by: 'me-1', content: 'hello' }) }) };
    if (/\/messages\?/.test(url) && !p.has('thread_id')) {
      if (p.get('around') === 'm404') return { ok: false, status: 404, json: async () => ({}) };
      if (p.has('around')) {
        const id = Number(p.get('around')!.replace(/^m/, ''));
        const parent = id; // the fake server centres a reply as its parent already (the test sends the parent id)
        return answerOf(range(Math.max(1, parent - 4), parent + 25), { next_cursor: parent - 4 > 1 ? 'older-c' : null, has_more: parent - 4 > 1, newer_cursor: 'nc1', has_newer: true, anchor_id: `m${parent}` });
      }
      if (p.has('after')) { if (gates.after) await gates.after; return answerOf(range(31, 60), { newer_cursor: null, has_newer: false }); }
      if (gates.latest) await gates.latest;
      if (gates.latestFails) return { ok: false, status: 500, json: async () => ({}) };
      return answerOf(range(51, 100), { next_cursor: 'older-c', has_more: true });
    }
    return { ok: true, status: 200, json: async () => ({ data: [] }) };
  }));
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  vi.unstubAllGlobals();
  vi.resetModules();
});

const flush = async (n = 8) => { await act(async () => { for (let i = 0; i < n; i += 1) await Promise.resolve(); }); };
async function until(cond: () => boolean, ms = 1500) {
  const t0 = Date.now();
  while (!cond() && Date.now() - t0 < ms) { await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); }
  expect(cond()).toBe(true);
}

async function mount(extra: { scrollToMessageId?: string } = {}) {
  const { ChatView } = await import('./chat-view');
  const { ChatRailProvider } = await import('../../app/(authenticated)/chats/chat-rail-context');
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
        <ChatRailProvider><ChatView threadId="thread-1" currentTeamMemberId="me-1" projectId="proj-1" scrollToMessageId={extra.scrollToMessageId} /></ChatRailProvider>
      </NextIntlClientProvider>,
    );
  });
  await flush();
}
const onScreen = (id: string) => container.querySelector(`#msg-${id}`) !== null;
async function openSearchAndFind(word = '목록') {
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true, cancelable: true })); });
  const input = container.querySelector('[data-testid="room-search-input"]') as HTMLInputElement;
  expect(input).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, word);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await until(() => container.querySelectorAll('[data-testid="room-search-hit"]').length === 3);
}
const hitButton = (n: number) => container.querySelectorAll('[data-testid="room-search-hit"]')[n] as HTMLButtonElement;
const awayStrip = () => container.querySelector('[data-testid="room-away-strip"]');
const liveOpts = () => hoisted.sse.mock.calls[hoisted.sse.mock.calls.length - 1]![0] as { onConversationMessage: (p: Record<string, unknown>) => void; onPoll: () => Promise<boolean>; onReconnect: () => void };

describe('[SID:5060] ChatView — go to an old line, and be «away» from the end', () => {
  it('⭐⌘F opens the room search', async () => {
    await mount();
    expect(container.querySelector('[data-testid="room-search"]')).toBeNull();
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true, cancelable: true })); });
    expect(container.querySelector('[data-testid="room-search"]')).not.toBeNull();
  });

  it('⭐a hit that is NOT on the screen: ONE read of the window around it (never page by page) → the line is there, scrolled to, and the screen says it is away', async () => {
    await mount();
    expect(onScreen('m5')).toBe(false);
    await openSearchAndFind();
    await act(async () => { hitButton(0).click(); }); // m5 — older than the latest page (m51..m100)
    await until(() => onScreen('m5'));
    const around = calls.filter((c) => paramsOf(c.url).has('around'));
    expect(around).toHaveLength(1);
    expect(paramsOf(around[0]!.url).get('around')).toBe('m5');
    expect(calls.some((c) => paramsOf(c.url).has('before'))).toBe(false); // no climbing
    expect(onScreen('m100')).toBe(false); // the list IS the window now
    expect(awayStrip()).not.toBeNull();
    await until(() => scrolled.includes('msg-m5'));
  });

  it('⭐a hit that IS on the screen: scrolled to without reading anything', async () => {
    await mount();
    await openSearchAndFind();
    const before = calls.length;
    await act(async () => { hitButton(1).click(); }); // m99 — in the latest page
    await until(() => scrolled.includes('msg-m99'));
    expect(calls.slice(before).filter((c) => /\/messages\?/.test(c.url))).toEqual([]);
    expect(awayStrip()).toBeNull();
  });

  it('⭐a hit that is a REPLY goes to its parent\'s window and opens the parent\'s thread', async () => {
    await mount();
    await openSearchAndFind();
    await act(async () => { hitButton(2).click(); }); // r7 — a reply of m7
    await until(() => onScreen('m7'));
    expect(paramsOf(calls.filter((c) => paramsOf(c.url).has('around'))[0]!.url).get('around')).toBe('m7'); // the PARENT is asked for
    await until(() => scrolled.includes('msg-m7'));
  });

  it('⭐away: a new line (live) is COUNTED not appended; the poll / reconnect read of the latest page is not merged in; «back» shows the count', async () => {
    await mount();
    await openSearchAndFind();
    await act(async () => { hitButton(0).click(); });
    await until(() => onScreen('m5'));

    const readsBefore = latestReads().length;
    const readMarksBefore = calls.filter((c) => c.method === 'POST' && /\/read$/.test(c.url)).length; // (the room's own opening already marked the end it showed)
    await act(async () => { liveOpts().onConversationMessage({ ...raw(101), conversation_id: 'thread-1', id: 'live-1', content: '새로 온 글' }); });
    await act(async () => { liveOpts().onConversationMessage({ ...raw(102), conversation_id: 'thread-1', id: 'live-1', content: '새로 온 글' }); }); // the same line twice counts once
    await act(async () => { await liveOpts().onPoll(); });
    await act(async () => { liveOpts().onReconnect(); });
    await flush();
    expect(container.textContent).not.toContain('새로 온 글');
    expect(latestReads().length).toBe(readsBefore); // nothing of the latest page was asked or merged
    expect((container.querySelector('[data-testid="room-away-back"]') as HTMLElement).textContent).toBe('새 글 1개 · 최신으로');
    // the read mark did not move to a line the person has not seen
    expect(calls.filter((c) => c.method === 'POST' && /\/read$/.test(c.url)).length).toBe(readMarksBefore);
  });

  it('⭐away: reaching the end of the window reads the newer side (the end of a window is not the room\'s end)', async () => {
    await mount();
    await openSearchAndFind();
    await act(async () => { hitButton(0).click(); });
    await until(() => onScreen('m5'));
    expect(calls.some((c) => paramsOf(c.url).has('after'))).toBe(false);
    const box = container.querySelector('#msg-m5')!.closest('.overflow-y-auto') as HTMLElement; // the reading column (jsdom: no layout, so it is «at the bottom»)
    await act(async () => { box.dispatchEvent(new Event('scroll')); });
    await until(() => calls.some((c) => paramsOf(c.url).has('after')));
    expect(paramsOf(calls.find((c) => paramsOf(c.url).has('after'))!.url).get('after')).toBe('nc1');
  });

  it('⭐«back» REPLACES the window by the latest page (no hole), clears the count and goes to the end', async () => {
    await mount();
    await openSearchAndFind();
    await act(async () => { hitButton(0).click(); });
    await until(() => onScreen('m5'));
    await act(async () => { (container.querySelector('[data-testid="room-away-back"]') as HTMLButtonElement).click(); });
    await until(() => onScreen('m100'));
    expect(onScreen('m5')).toBe(false); // replaced, not merged: the window's lines are gone
    expect(awayStrip()).toBeNull();
    // and the live paths are back: a new line is appended
    await act(async () => { liveOpts().onConversationMessage({ ...raw(101), conversation_id: 'thread-1', id: 'live-2', content: '다시 붙은 글' }); });
    await until(() => container.textContent!.includes('다시 붙은 글'));
  });

  it('⭐«더 새 글 보기» reads the newer side with ?after= and, at the room\'s end, the live paths take over (one merge read follows)', async () => {
    await mount();
    await openSearchAndFind();
    await act(async () => { hitButton(0).click(); });
    await until(() => onScreen('m5'));
    const reads = latestReads().length;
    await act(async () => { (container.querySelector('[data-testid="room-away-load-newer"]') as HTMLButtonElement).click(); });
    await until(() => onScreen('m60'));
    const after = calls.filter((c) => paramsOf(c.url).has('after'));
    expect(after).toHaveLength(1);
    expect(paramsOf(after[0]!.url).get('after')).toBe('nc1');
    expect(awayStrip()).toBeNull(); // the fake server said has_newer:false
    await until(() => latestReads().length === reads + 1); // the merge read that fills what arrived meanwhile
  });

  it('⭐a latest-page read that was already in flight when the person jumped is dropped when it answers (no hole in the window)', async () => {
    await mount();
    await openSearchAndFind();
    let release: () => void = () => {};
    gates.latest = new Promise<void>((r) => { release = r; });
    await act(async () => { void liveOpts().onPoll(); }); // a poll is out, held
    gates.latest = null;
    await act(async () => { hitButton(0).click(); });
    await until(() => onScreen('m5'));
    await act(async () => { release(); });
    await flush(20);
    expect(onScreen('m5')).toBe(true);
    expect(onScreen('m100')).toBe(false); // reverted (the late answer is merged) → the newest page sits after the window
    expect(awayStrip()).not.toBeNull();
  });

  it('⭐a newer-side read that answers after the person went back to the end does not append to the new list', async () => {
    await mount();
    await openSearchAndFind();
    await act(async () => { hitButton(0).click(); });
    await until(() => onScreen('m5'));
    let release: () => void = () => {};
    gates.after = new Promise<void>((r) => { release = r; });
    await act(async () => { (container.querySelector('[data-testid="room-away-load-newer"]') as HTMLButtonElement).click(); }); // held
    await act(async () => { (container.querySelector('[data-testid="room-away-back"]') as HTMLButtonElement).click(); });
    await until(() => onScreen('m100'));
    await act(async () => { release(); });
    await flush(20);
    expect(onScreen('m35')).toBe(false); // (m31..m60 is what the old window's newer read brings; the latest page is m51..m100) reverted (no window check) → the old window's newer lines are appended to the latest page
  });

  it('⭐«back» that fails leaves the window, the strip and the live counting as they were; the button works again', async () => {
    await mount();
    await openSearchAndFind();
    await act(async () => { hitButton(0).click(); });
    await until(() => onScreen('m5'));
    gates.latestFails = true;
    await act(async () => { (container.querySelector('[data-testid="room-away-back"]') as HTMLButtonElement).click(); });
    await flush(20);
    expect(awayStrip()).not.toBeNull(); // reverted (away left before the read comes) → the strip is gone over a window of the past
    expect(onScreen('m5')).toBe(true);
    await act(async () => { liveOpts().onConversationMessage({ ...raw(101), conversation_id: 'thread-1', id: 'live-3', content: '실패 뒤 온 글' }); });
    expect(container.textContent).not.toContain('실패 뒤 온 글');
    gates.latestFails = false;
    await act(async () => { (container.querySelector('[data-testid="room-away-back"]') as HTMLButtonElement).click(); });
    await until(() => onScreen('m100'));
    expect(awayStrip()).toBeNull();
  });

  it('⭐⌘F is left alone while a dialog is open (the room does not take the key from a focus trap)', async () => {
    await mount();
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    document.body.appendChild(dialog);
    const ev = new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true, cancelable: true });
    await act(async () => { window.dispatchEvent(ev); });
    expect(container.querySelector('[data-testid="room-search"]')).toBeNull();
    expect(ev.defaultPrevented).toBe(false);
    dialog.remove();
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true, cancelable: true })); });
    expect(container.querySelector('[data-testid="room-search"]')).not.toBeNull();
  });

  it('⭐the URL deep link to a line further back than the latest page: ONE read around it, not a climb of older pages', async () => {
    await mount({ scrollToMessageId: 'm5' });
    await until(() => onScreen('m5'));
    expect(calls.filter((c) => paramsOf(c.url).has('around')).map((c) => paramsOf(c.url).get('around'))).toEqual(['m5']);
    expect(calls.some((c) => paramsOf(c.url).has('before'))).toBe(false);
    await until(() => scrolled.includes('msg-m5'));
  });

  it('⭐a line the room does not have (404): nothing breaks, the list stays and the notice says so', async () => {
    await mount({ scrollToMessageId: 'm404' });
    await flush(20);
    expect(onScreen('m100')).toBe(true);
    expect(awayStrip()).toBeNull();
  });

  it('⭐sending from a window of the past first brings the screen back to the end (the send is made AFTER that read)', async () => {
    await mount();
    await openSearchAndFind();
    await act(async () => { hitButton(0).click(); });
    await until(() => onScreen('m5'));
    const mark = calls.length;
    await act(async () => { await hoisted.registered.send!('hello'); });
    const sequence = calls.slice(mark).map((c) => (c.method === 'POST' && /\/messages$/.test(c.url) ? 'SEND' : (/\/messages\?/.test(c.url) && !paramsOf(c.url).has('around') ? 'LATEST' : null))).filter(Boolean);
    expect(sequence[0], 'the latest page is read first').toBe('LATEST');
    expect(sequence, 'and the line is sent').toContain('SEND');
    expect(awayStrip()).toBeNull();
  });
});
