// @vitest-environment jsdom
//
// story 5227 — the end of a room on a phone (measured on an Android emulator: the keyboard came up, the sent line stayed below the edge and the room kept «1 unread» after it was read):
//  · the room's box gets lower while the person is at the end → they stay at the end; someone reading further up is not moved
//  · a line the person sends themselves is followed to the end and marks the room read, wherever the view stood; a line of someone else is not
//  · inside the phone app no picture is offered, in a browser it is
// jsdom lays nothing out: the box's three numbers and its ResizeObserver are played.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import { ChatOnlyScreenProvider } from '@/lib/chat-only-screen';
import { ChatRailProvider } from '../../app/(authenticated)/chats/chat-rail-context';
import { ChatView } from './chat-view';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/chats/thread-1' }));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => true }));
const live: { hear: ((p: Record<string, unknown>) => void) | null } = { hear: null };
vi.mock('@/hooks/use-chat-sse', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/use-chat-sse')>()),
  useChatSse: (o: { onConversationMessage?: (p: Record<string, unknown>) => void }) => { live.hear = o.onConversationMessage ?? null; return { connected: true, polling: false }; },
}));
const box: { send: ((c: string) => Promise<void>) | null; upload: unknown } = { send: null, upload: null };
vi.mock('./chat-input', () => ({ ChatInput: (p: { onSend: (c: string) => Promise<void>; onUploadFile?: unknown }) => { box.send = p.onSend; box.upload = p.onUploadFile; return null; } }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const line = (id: string, by: string, at: string) => ({ id, content: id, created_at: at, created_by: by, conversation_id: 'thread-1' });
const LONG_AGO = '2026-01-05T01:00:00Z'; const FIRST = '2026-12-23T01:00:00Z'; const SENT = '2026-12-23T01:05:00Z'; const THEIRS = '2026-12-23T01:06:00Z';
let container: HTMLDivElement; let root: Root; let marks: string[]; let scrolls: Array<ScrollBehavior | undefined>; let resized: Array<() => void>;
// the deeplink's centring of the line it jumped to (`scrollIntoView({ block: 'center' })`, taken at the next animation frame after the paint) is NOT a scroll to the end — it is counted apart, so a frame that lands late
// (a slow paint) after a test has emptied `scrolls` is never mistaken for one (story 5237: it made the «jump to an old line» test red about once in a few hundred runs)
let centred: number; const frames: Array<() => void> = [];

beforeEach(() => {
  marks = []; scrolls = []; centred = 0; resized = []; live.hear = null; frames.length = 0;
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  Element.prototype.scrollIntoView = vi.fn((o?: boolean | ScrollIntoViewOptions) => { if (typeof o === 'object' && o.block === 'center') { centred += 1; return; } scrolls.push(typeof o === 'object' ? o.behavior : undefined); });
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } });
  vi.stubGlobal('ResizeObserver', class { private readonly f: () => void; constructor(f: () => void) { this.f = f; } observe(el: Element) { if (el === scroller()) resized.push(this.f); } unobserve() {} disconnect() { resized = resized.filter((x) => x !== this.f); } });
  vi.stubGlobal('CSS', { escape: (x: string) => x });
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'POST' && /\/messages$/.test(url)) return { ok: true, json: async () => ({ data: line('mine', 'me-1', SENT) }) };
    if (init?.method === 'POST') { if (/\/read$/.test(url)) marks.push((JSON.parse(init.body ?? '{}') as { up_to: string }).up_to); return { ok: true, json: async () => ({}) }; }
    if (url.includes('around=')) return { ok: true, json: async () => ({ data: [line('long-ago', 'you-1', LONG_AGO)], meta: { next_cursor: null, has_more: false, newer_cursor: 'n1', has_newer: true, anchor_id: 'long-ago' } }) };
    if (url.includes('/messages?')) return { ok: true, json: async () => ({ data: [line('first', 'you-1', FIRST)], meta: { next_cursor: null, has_more: false } }) };
    return { ok: true, json: async () => ({ data: [] }) };
  }));
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); delete (window as { PairedRoad?: unknown }).PairedRoad; vi.unstubAllGlobals(); });

const scroller = () => container.querySelector<HTMLElement>('.overflow-y-auto.min-h-0.flex-1');
const settle = () => act(async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)); });
/** the box: how tall it is, how far it is scrolled, how long the room is */
function lay(height: number, top: number, whole = 2000) {
  for (const [k, v] of Object.entries({ clientHeight: height, scrollTop: top, scrollHeight: whole })) Object.defineProperty(scroller()!, k, { configurable: true, writable: true, value: v });
}
async function mount(chatOnly = true, target?: string) {
  const room = <ChatRailProvider><ChatView threadId="thread-1" currentTeamMemberId="me-1" scrollToMessageId={target} /></ChatRailProvider>;
  await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">{chatOnly ? <ChatOnlyScreenProvider>{room}</ChatOnlyScreenProvider> : room}</NextIntlClientProvider>); });
  await settle(); expect(container.textContent).toContain(target ?? 'first');
}
/** the box is `height` tall from now on */
async function becomes(height: number) { Object.defineProperty(scroller()!, 'clientHeight', { configurable: true, writable: true, value: height }); scrolls = []; await act(async () => { for (const f of resized) f(); }); }

describe('the end of a room stays in view (5227)', () => {
  it('⭐the box gets lower while the person is at the end: the end is shown again, at once', async () => {
    await mount(); lay(700, 1300); await becomes(700); expect(scrolls).toEqual([]);
    await becomes(400); expect(scrolls).toEqual(['instant']); // reverted → [] → RED
  });
  it('⭐someone reading further up is not moved, and a box that gets taller moves nobody', async () => {
    await mount(); lay(700, 300); await becomes(700); await becomes(400); expect(scrolls).toEqual([]);
    lay(400, 1600); await becomes(700); expect(scrolls).toEqual([]);
  });
  it('⭐after a jump to an old line nobody is moved: the end of that window is not the end of the room', async () => {
    await mount(true, 'long-ago'); expect(container.textContent).not.toContain('first');
    lay(700, 1300); await becomes(700); await becomes(400); expect(scrolls).toEqual([]); // the guard on `awayRef` taken back → ['instant'] → RED
  });
  it('⭐the centring of the jumped-to line may land at any time (a frame after the paint): it is not a scroll to the end, and the guard still holds around it', async () => {
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => frames.push(f)); vi.stubGlobal('cancelAnimationFrame', () => {}); // the frame waits until the test lets the «paint» happen — here, after the box got lower
    await mount(true, 'long-ago'); expect(frames.length).toBeGreaterThan(0); expect(centred).toBe(0);
    lay(700, 1300); await becomes(700); await becomes(400);
    await act(async () => { for (const f of frames.splice(0)) f(); }); // the frame lands NOW, after `scrolls` was emptied
    expect(centred).toBeGreaterThan(0); expect(scrolls).toEqual([]); // counted as the centring (reverting the split → [undefined] → RED); a scroll to the end would be ['instant'] (the `awayRef` guard taken back → RED)
  });
  it('⭐the person\'s own line is followed and marks the room read, although the end was out of view', async () => {
    await mount(); lay(400, 1000); marks = []; scrolls = [];
    await act(async () => { await box.send!('hello'); }); await settle();
    expect(scrolls).toEqual(['smooth']); // reverted → [] → RED
    await vi.waitFor(() => expect(marks).toContain(SENT)); // reverted → never → RED («1 unread» stayed)
    expect(container.textContent).not.toContain(koMessages.chats.newMessagesIndicator);
  });
  it('⭐a line of someone else does not move a person who is reading further up', async () => {
    await mount(); lay(400, 1000); marks = []; scrolls = [];
    await act(async () => { live.hear!(line('theirs', 'you-1', THEIRS)); }); await settle();
    expect([scrolls, marks.includes(THEIRS)]).toEqual([[], false]);
  });
});

describe('files inside the phone app (5233 W1)', () => {
  const carries = (v: unknown) => { Object.defineProperty(window, 'PairedRoadCarries', { value: v, configurable: true, writable: true }); };
  afterEach(() => { delete (window as { PairedRoadCarries?: unknown }).PairedRoadCarries; });
  it('⭐the send button is there only when the app says it carries bytes: no mark, an empty mark, a word that is truthy, a false — none', async () => {
    for (const mark of [undefined, {}, { bytes: 'true' }, { bytes: 1 }, { bytes: false }, null]) {
      (window as { PairedRoad?: unknown }).PairedRoad = {}; if (mark !== undefined) carries(mark); await mount(); expect(box.upload).toBeUndefined();
      await act(async () => { root.unmount(); }); root = createRoot(container); delete (window as { PairedRoadCarries?: unknown }).PairedRoadCarries;
    }
    (window as { PairedRoad?: unknown }).PairedRoad = {}; carries({ bytes: true }); await mount(); expect(typeof box.upload).toBe('function');
  });
  it('the mark without the phone port gives nothing new (a browser · the second Mac keep what they had)', async () => {
    carries({ bytes: true }); await mount(false); expect(typeof box.upload).toBe('function');
  });
});

describe('pictures inside the phone app (5227)', () => {
  it('⭐the phone app\'s page offers none; the second Mac\'s does, and a browser with a port of that name but the whole app too', async () => {
    (window as { PairedRoad?: unknown }).PairedRoad = {}; await mount(); expect(box.upload).toBeUndefined();
    await act(async () => { root.unmount(); }); root = createRoot(container); await mount(false); expect(typeof box.upload).toBe('function');
    await act(async () => { root.unmount(); }); root = createRoot(container); delete (window as { PairedRoad?: unknown }).PairedRoad; await mount(); expect(typeof box.upload).toBe('function');
  });
});
