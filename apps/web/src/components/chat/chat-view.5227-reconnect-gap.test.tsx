// @vitest-environment jsdom
//
// story 5227 — the stream was down while MORE lines came than one page holds. The real ChatView on a fake server that pages one room the way the backend does (latest · before · after · around).
//   · 60 lines came while the stream was down → every one of them is on the screen, in order (before the fix: the newest 50 were put after the old list and the 10 between were silently missing)
//   · a line that came live BEFORE the reconnect read answers does not hide the hole
//   · more lines than the fill reads → the screen keeps its place and says it is away from the end (never a hole)
//   · a read that fails puts nothing after the old list; the next one fills it
//   · the older side keeps its own cursor (climbing after a reconnect does not repeat lines)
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
const hoisted = vi.hoisted(() => ({ sse: vi.fn((_opts?: unknown) => ({ connected: true, polling: false })) }));
vi.mock('@/hooks/use-chat-sse', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/use-chat-sse')>();
  return { ...actual, useChatSse: (opts: unknown) => hoisted.sse(opts) };
});
vi.mock('@/components/command-palette/command-palette-context', () => ({ useRegisterRoomSend: () => {} }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const T0 = Date.UTC(2026, 10, 1, 0, 0, 0);
const raw = (i: number) => ({
  id: `m${i}`, memo_id: 'thread-1', conversation_id: 'thread-1', created_by: 'other-1', sender_name: '유나', sender_type: 'human', sender_avatar_url: null, sender_runtime_type: null,
  content: `line ${i}`, attachments: [], created_at: new Date(T0 + i * 60_000).toISOString(), reply_count: 0,
});
const range = (a: number, b: number) => (b < a ? [] : Array.from({ length: b - a + 1 }, (_, k) => raw(a + k)));

let container: HTMLDivElement;
let root: Root;
let end: number; // the room holds m1 … m<end>
let missing: Set<string>; // lines the server does not have any more (`around` answers 404)
let fails: { latest: boolean; around: boolean; after: boolean };
let holdLatest: Promise<void> | null;
let reads: string[];
let holdAfter: Promise<void> | null;
let edited: Record<string, string>; // lines whose words the server has changed since

// the backend's own rules (conversations.py `list_messages`): a cursor names a line; `before` / the plain page say the older side, `after` the newer side only, `around` both
function answer(p: URLSearchParams): { data: unknown[]; meta: Record<string, unknown> } | null {
  const limit = Number(p.get('limit') ?? 30);
  const at = (c: string) => Number(c.replace(/^c/, ''));
  if (p.has('after')) {
    const from = at(p.get('after')!) + 1;
    const to = Math.min(end, from + limit - 1);
    return { data: range(from, to), meta: { has_newer: to < end, newer_cursor: to < end ? `c${to}` : null } };
  }
  if (p.has('around')) {
    const id = p.get('around')!;
    const n = Number(id.replace(/^m/, ''));
    if (missing.has(id) || !(n >= 1 && n <= end)) return null;
    const older = Math.floor(limit / 2);
    const a = Math.max(1, n - older);
    const b = Math.min(end, n + (limit - 1 - older));
    return { data: range(a, b), meta: { has_more: a > 1, next_cursor: a > 1 ? `c${a}` : null, has_newer: b < end, newer_cursor: b < end ? `c${b}` : null, anchor_id: id } };
  }
  const last = p.has('before') ? at(p.get('before')!) - 1 : end;
  const first = Math.max(1, last - limit + 1);
  return { data: range(first, last), meta: { has_more: first > 1, next_cursor: first > 1 ? `c${first}` : null } };
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  end = 100;
  missing = new Set();
  fails = { latest: false, around: false, after: false };
  holdLatest = null;
  reads = [];
  holdAfter = null;
  edited = {};
  hoisted.sse.mockReturnValue({ connected: true, polling: false });
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('CSS', { escape: (v: string) => v });
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } });
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const p = new URL(url, 'http://x').searchParams;
    if ((init?.method ?? 'GET') === 'GET' && /\/messages\?/.test(url) && !p.has('thread_id')) {
      const kind = p.has('after') ? 'after' : p.has('around') ? 'around' : p.has('before') ? 'before' : 'latest';
      reads.push(kind);
      const page = answer(p); // the snapshot is taken when the server is asked, not when it answers
      if (page) page.data = (page.data as { id: string }[]).map((m) => (edited[m.id] ? { ...m, content: edited[m.id] } : m));
      if (kind === 'latest' && holdLatest) await holdLatest;
      if (kind === 'after' && holdAfter) await holdAfter;
      if (kind !== 'before' && fails[kind]) return { ok: false, status: 500, json: async () => ({}) };
      if (!page) return { ok: false, status: 404, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => page };
    }
    return { ok: true, status: 200, json: async () => ({ data: [] }) };
  }));
});
afterEach(async () => {
  vi.useRealTimers();
  await act(async () => { root.unmount(); });
  container.remove();
  vi.unstubAllGlobals();
  vi.resetModules();
});

const settle = async () => { await act(async () => { for (let i = 0; i < 60; i += 1) await Promise.resolve(); }); };
async function mount() {
  const { ChatView } = await import('./chat-view');
  const { ChatRailProvider } = await import('../../app/(authenticated)/chats/chat-rail-context');
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
        <ChatRailProvider><ChatView threadId="thread-1" currentTeamMemberId="me-1" projectId="proj-1" /></ChatRailProvider>
      </NextIntlClientProvider>,
    );
  });
  await settle();
}
const live = () => hoisted.sse.mock.calls[hoisted.sse.mock.calls.length - 1]![0] as { onConversationMessage: (p: Record<string, unknown>) => void; onPoll: () => Promise<boolean>; onReconnect: () => void };
const reconnect = async () => { await act(async () => { live().onReconnect(); }); await settle(); };
/** the lines on the screen, top to bottom, as numbers */
const lines = () => Array.from(container.querySelectorAll('[id^="msg-m"]')).map((el) => Number(el.id.replace('msg-m', '')));
const upTo = (a: number, b: number) => range(a, b).map((m) => Number(m.id.slice(1)));
const missedStrip = () => container.querySelector('[data-testid="missed-lines-strip"]');
const awayStrip = () => container.querySelector('[data-testid="room-away-strip"]');

describe('[SID:5227] ChatView — more lines than one page came while the stream was down', () => {
  it('⭐60 lines came: all of them are on the screen, in order, with no hole', async () => {
    await mount();
    expect(lines()).toEqual(upTo(51, 100));
    end = 160;
    await reconnect();
    expect(lines()).toEqual(upTo(51, 160));
    expect(awayStrip()).toBeNull();
  });

  it('⭐a line that came live before the reconnect read answered does not hide the hole', async () => {
    await mount();
    end = 161;
    await act(async () => { live().onConversationMessage(raw(161)); });
    await reconnect();
    expect(lines()).toEqual(upTo(51, 161));
  });

  it('⭐200 lines came: still filled', async () => {
    await mount();
    end = 300;
    await reconnect();
    expect(lines()).toEqual(upTo(51, 300));
  });

  it('⭐more than the fill reads: the list goes on from where it was, stops at the last line it has read, and the screen says it is away from the end', async () => {
    await mount();
    end = 1000;
    await reconnect();
    const shown = lines();
    expect(shown[0]).toBe(51);
    expect(shown).toEqual(upTo(51, shown[shown.length - 1]!));
    expect(shown[shown.length - 1]).toBeLessThan(1000);
    expect(awayStrip()).not.toBeNull();
    expect(container.querySelector('[data-testid="room-away-load-newer"]')).not.toBeNull(); // the newer side can be read on from there
    // reading on continues without a hole
    await act(async () => { (container.querySelector('[data-testid="room-away-load-newer"]') as HTMLButtonElement).click(); });
    await settle();
    const more = lines();
    expect(more.length).toBeGreaterThan(shown.length);
    expect(more).toEqual(upTo(51, more[more.length - 1]!));
  });

  it('⭐a fill that fails puts nothing after the old list (no hole); the next read fills it', async () => {
    await mount();
    end = 160;
    fails.around = true;
    await reconnect();
    expect(lines()).toEqual(upTo(51, 100));
    fails.around = false;
    let ok: boolean | undefined;
    await act(async () => { ok = await live().onPoll(); });
    await settle();
    expect(ok).toBe(true);
    expect(lines()).toEqual(upTo(51, 160));
  });

  it('⭐the read after a reconnect fails: the room says lines may be missing and asks again by itself; a line that came live meanwhile ends up in its place', async () => {
    await mount();
    expect(missedStrip()).toBeNull();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    end = 160;
    fails.around = true;
    await reconnect();
    expect(missedStrip()?.textContent).toContain(koMessages.chats.missedLines);
    end = 161;
    await act(async () => { live().onConversationMessage(raw(161)); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); }); // fails once more
    await settle();
    expect(missedStrip()).not.toBeNull();
    fails.around = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
    await settle();
    expect(lines()).toEqual(upTo(51, 161));
    expect(missedStrip()).toBeNull();
    reads = [];
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(reads).toEqual([]); // done: it is not asked for any more
  });

  it('⭐a read that never succeeds is asked for six times and no more; the strip stays, and its button (or the next reconnect) starts again', async () => {
    await mount();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const wait = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); await settle(); };
    end = 160;
    fails.latest = true;
    reads = [];
    await reconnect();
    for (let i = 0; i < 6; i += 1) await wait(10_000);
    expect(reads).toEqual(Array(6).fill('latest'));
    await wait(600_000);
    expect(reads).toHaveLength(6);
    expect(missedStrip()).not.toBeNull();

    reads = [];
    await act(async () => { (missedStrip()!.querySelector('button') as HTMLButtonElement).click(); });
    await settle();
    expect(reads).toHaveLength(1);
    await wait(2000);
    expect(reads).toHaveLength(2); // counted from the beginning
    await wait(600_000);
    expect(reads).toHaveLength(6);

    reads = [];
    fails.latest = false;
    await reconnect();
    expect(lines()).toEqual(upTo(51, 160));
    expect(missedStrip()).toBeNull();
  });

  it('⭐the button of the strip reads at once', async () => {
    await mount();
    end = 160;
    fails.latest = true;
    await reconnect();
    fails.latest = false;
    await act(async () => { (missedStrip()!.querySelector('button') as HTMLButtonElement).click(); });
    await settle();
    expect(lines()).toEqual(upTo(51, 160));
    expect(missedStrip()).toBeNull();
  });

  it('⭐too many to fill, and a line comes live meanwhile: it is counted, and reading on reaches it', async () => {
    await mount();
    end = 420;
    let release: () => void = () => {};
    holdAfter = new Promise<void>((r) => { release = r; });
    await act(async () => { live().onReconnect(); });
    await settle();
    end = 421;
    await act(async () => { live().onConversationMessage(raw(421)); });
    await act(async () => { release(); });
    await settle();
    expect(awayStrip()?.textContent).toContain('1');
    holdAfter = null;
    for (let i = 0; i < 6 && container.querySelector('[data-testid="room-away-load-newer"]'); i += 1) {
      await act(async () => { (container.querySelector('[data-testid="room-away-load-newer"]') as HTMLButtonElement).click(); });
      await settle();
    }
    expect(lines()).toEqual(upTo(51, 421));
  });

  const newCount = () => Number(/새 글 (\d+)/.exec(awayStrip()?.textContent ?? '')?.[1] ?? 0);

  it('⭐too many to fill, and a line comes live at the very moment the fill answers (not drawn yet): it is counted', async () => {
    await mount();
    end = 420;
    let release: () => void = () => {};
    holdAfter = new Promise<void>((r) => { release = r; });
    await act(async () => { live().onReconnect(); });
    await settle();
    end = 421;
    await act(async () => { live().onConversationMessage(raw(421)); release(); for (let i = 0; i < 60; i += 1) await Promise.resolve(); });
    await settle();
    expect(awayStrip()).not.toBeNull();
    expect(newCount()).toBe(1);
  });

  it('⭐a line that is on the screen is not counted as new: one the fill brought, and one that reading on brought', async () => {
    await mount();
    end = 120;
    await act(async () => { live().onConversationMessage(raw(120)); }); // came live; 101 to 119 did not
    end = 1000;
    await reconnect();
    expect(lines()).toContain(120);
    expect(awayStrip()).not.toBeNull();
    expect(newCount()).toBe(0);

    const next = lines()[lines().length - 1]! + 10;
    await act(async () => { live().onConversationMessage(raw(next)); live().onConversationMessage(raw(1000)); });
    expect(newCount()).toBe(2);
    await act(async () => { (container.querySelector('[data-testid="room-away-load-newer"]') as HTMLButtonElement).click(); });
    await settle();
    expect(lines()).toContain(next);
    expect(newCount()).toBe(1); // the last one is still further on
  });

  it('⭐a line on the screen changed on the server while the stream was down (the last one and one before it): the fill shows it as it is now', async () => {
    await mount();
    end = 160;
    edited = { m100: 'changed last', m95: 'changed before' };
    await reconnect();
    expect(lines()).toEqual(upTo(51, 160));
    expect(container.querySelector('#msg-m100')?.textContent).toContain('changed last');
    expect(container.querySelector('#msg-m95')?.textContent).toContain('changed before');
  });

  it('⭐a live line of the same instant as the page\'s last line does not vanish', async () => {
    await mount();
    end = 130;
    let release: () => void = () => {};
    holdLatest = new Promise<void>((r) => { release = r; });
    await act(async () => { live().onReconnect(); });
    await act(async () => { live().onConversationMessage({ ...raw(131), created_at: raw(130).created_at }); });
    await act(async () => { release(); });
    await settle();
    expect(lines()).toEqual(upTo(51, 131));
  });

  it('⭐a poll whose fill failed is a failed poll (the interval widens)', async () => {
    await mount();
    end = 160;
    fails.around = true;
    let ok: boolean | undefined;
    await act(async () => { ok = await live().onPoll(); });
    expect(ok).toBe(false);
  });

  it('⭐the line the list ended at is gone from the server: the latest page takes the list\'s place (no hole)', async () => {
    await mount();
    end = 160;
    missing.add('m100');
    await reconnect();
    expect(lines()).toEqual(upTo(111, 160));
  });

  it('⭐a line that comes live while the gap is being filled stays at the end', async () => {
    await mount();
    end = 160;
    let release: () => void = () => {};
    holdLatest = new Promise<void>((r) => { release = r; });
    await act(async () => { live().onReconnect(); });
    await act(async () => { live().onConversationMessage(raw(161)); });
    await act(async () => { release(); });
    await settle();
    expect(lines()).toEqual(upTo(51, 161));
  });

  it('⭐fewer than a page came, and one more live after the server made the page: that line does not vanish', async () => {
    await mount();
    end = 130;
    let release: () => void = () => {};
    holdLatest = new Promise<void>((r) => { release = r; });
    await act(async () => { live().onReconnect(); });
    await act(async () => { live().onConversationMessage(raw(131)); });
    await act(async () => { release(); });
    await settle();
    expect(lines()).toEqual(upTo(51, 131));
  });

  it('⭐fewer than a page came: one read, no fill', async () => {
    await mount();
    reads = [];
    end = 130;
    await reconnect();
    expect(lines()).toEqual(upTo(51, 130));
    expect(reads).toEqual(['latest']);
  });

  it('⭐the older side keeps its own cursor: climbing after a reconnect brings the lines before the top, none twice', async () => {
    await mount();
    const climb = async () => {
      const more = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(koMessages.chats.viewPreviousMessages)) as HTMLButtonElement;
      expect(more).toBeDefined();
      await act(async () => { more.click(); });
      await settle();
    };
    end = 160;
    await reconnect();
    await climb();
    expect(lines()).toEqual(upTo(1, 160));
  });
});
