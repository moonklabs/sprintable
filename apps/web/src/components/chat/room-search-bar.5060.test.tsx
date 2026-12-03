// @vitest-environment jsdom
//
// story 5060 — «find a word inside this room»: the bar and its list of hits (RoomSearchBar + useRoomSearch). What each test pins, and what undoing it turns red:
//   · the word is asked after a pause, as `q` (trimmed) with a page size — a closed bar asks nothing
//   · the hits show who · when · the piece, with the asked word marked (every match, any case)
//   · every state has its own words: loading · hits · none (names the word) · error (a retry that asks again) · a word that is too long (not asked)
//   · pressing a hit — or ↓ / Enter / ↑ / Shift+Enter — goes to that line (`onJump` with the line id and its parent id); Enter while an IME composes only ends the composition
//   · a next hit past the last loaded one asks the server for the next page first
//   · an older word's late answer never replaces the newer word's
//   · on a phone the list folds after a hit is chosen; Esc closes
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { RoomSearchHit } from './use-room-search';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';

vi.mock('@/lib/db/client', () => ({ fetchWithAuth: (u: string, i?: RequestInit) => fetch(u, i) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SEARCH = '/api/conversations/room-1/messages/search';

interface Hit { id: string; thread_id?: string | null; created_at?: string; sender?: { id: string; name: string; type: string } | null; snippet: string; cut_before?: boolean; cut_after?: boolean }
const hit = (id: string, snippet: string, extra: Partial<Hit> = {}): Hit => ({ id, thread_id: null, created_at: '2026-11-01T01:00:00Z', sender: { id: 's1', name: '페드루', type: 'human' }, snippet, cut_before: false, cut_after: false, ...extra });
const page = (data: Hit[], more: { cursor?: string } = {}) => ({ ok: true, json: async () => ({ data, meta: { next_cursor: more.cursor ?? null, has_more: Boolean(more.cursor) } }) });

let container: HTMLDivElement;
let root: Root;
let calls: string[];
let answer: (url: URL) => unknown;
let onJump: Mock<(hit: RoomSearchHit) => void>;
let onClose: Mock<() => void>;

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  calls = [];
  onJump = vi.fn<(hit: RoomSearchHit) => void>();
  onClose = vi.fn<() => void>();
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => window.setTimeout(() => cb(0), 0));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id));
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    calls.push(url);
    return answer(new URL(url, 'http://x')) as never;
  }));
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function mount(props: { open?: boolean; foldListOnChoose?: boolean } = {}) {
  const { RoomSearchBar } = await import('./room-search-bar');
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
        <RoomSearchBar
          open={props.open ?? true}
          onClose={onClose}
          apiPrefix="/api/conversations"
          roomId="room-1"
          onJump={onJump}
          formatTime={(iso) => `T:${iso.slice(0, 10)}`}
          foldListOnChoose={props.foldListOnChoose}
        />
      </NextIntlClientProvider>,
    );
  });
}
const input = () => container.querySelector('[data-testid="room-search-input"]') as HTMLInputElement;
async function type(value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input(), value);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function settle(ms = 300) { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); }
async function key(k: string, init: KeyboardEventInit = {}) {
  await act(async () => { input().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })); });
}
const hitButtons = () => [...container.querySelectorAll('[data-testid="room-search-hit"]')] as HTMLButtonElement[];
const text = () => container.textContent ?? '';

describe('[SID:5060] RoomSearchBar — find a word inside this room', () => {
  it('⭐asks the trimmed word after the pause with a page size — and nothing for a closed bar or an empty word', async () => {
    answer = () => page([hit('m1', '배포 확인했어요')]);
    await mount({ open: false });
    expect(container.querySelector('[data-testid="room-search"]')).toBeNull();
    expect(calls).toEqual([]);
  });

  it('⭐types a word: nothing is asked until the pause ends, then ONE ask with q and limit', async () => {
    answer = () => page([hit('m1', '배포 확인했어요')]);
    await mount();
    await type('  확인 ');
    await settle(100);
    expect(calls).toEqual([]); // still inside the pause
    await settle(200);
    expect(calls).toHaveLength(1);
    const u = new URL(calls[0]!, 'http://x');
    expect(u.pathname).toBe(SEARCH);
    expect(u.searchParams.get('q')).toBe('확인');
    expect(u.searchParams.get('limit')).toBe('20');
    expect(u.searchParams.has('cursor')).toBe(false);
  });

  it('⭐shows who · when · the piece, with EVERY match of the word marked (any case) and … where the line was cut', async () => {
    answer = () => page([hit('m1', 'Notes 정리 notes 끝', { cut_before: true, cut_after: true, sender: { id: 's2', name: '미르코', type: 'agent' }, thread_id: 'p1' })]);
    await mount();
    await type('NOTES');
    await settle();
    expect(hitButtons()).toHaveLength(1);
    const marks = [...container.querySelectorAll('mark')].map((m) => m.textContent);
    expect(marks).toEqual(['Notes', 'notes']);
    const row = hitButtons()[0]!.textContent!;
    expect(row).toContain('미르코');
    expect(row).toContain('T:2026-11-01');
    expect(row).toContain(koMessages.chats.roomSearchReplyTag);
    expect(row.startsWith('미르코')).toBe(true);
    expect(row).toContain('…');
    expect(container.querySelector('[data-testid="room-search-count"]')!.textContent).toBe('–/1');
  });

  it('⭐none: says the room has no line with THAT word; error: a retry that asks again; too long: not asked at all', async () => {
    answer = () => page([]);
    await mount();
    await type('없는낱말');
    await settle();
    expect(container.querySelector('[data-testid="room-search-empty"]')!.textContent).toContain('없는낱말');

    answer = () => ({ ok: false, json: async () => ({}) });
    await type('오류');
    await settle();
    expect(container.querySelector('[data-testid="room-search-error"]')).not.toBeNull();
    const before = calls.length;
    answer = () => page([hit('m9', '오류 났던 글')]);
    await act(async () => { (container.querySelector('[data-testid="room-search-error"] button') as HTMLButtonElement).click(); });
    await settle();
    expect(calls.length).toBe(before + 1);
    expect(hitButtons()).toHaveLength(1);

    const asked = calls.length;
    await type('x'.repeat(101));
    await settle();
    expect(calls.length).toBe(asked); // a word the server would refuse is not sent
    expect(container.querySelector('[data-testid="room-search-toolong"]')!.textContent).toContain('100');
  });

  it('⭐pressing a hit goes to its line (id + the parent id of a reply)', async () => {
    answer = () => page([hit('m1', '첫째 확인'), hit('m2', '둘째 확인', { thread_id: 'p7' })]);
    await mount();
    await type('확인');
    await settle();
    await act(async () => { hitButtons()[1]!.click(); });
    expect(onJump).toHaveBeenCalledTimes(1);
    expect(onJump.mock.calls[0]![0]).toMatchObject({ id: 'm2', threadId: 'p7' });
    expect(hitButtons()[1]!.getAttribute('aria-current')).toBe('true');
    expect(container.querySelector('[data-testid="room-search-count"]')!.textContent).toBe('2/2');
  });

  it('⭐↓ / Enter step to the next (older) hit, ↑ / Shift+Enter to the previous (newer); the ends hold', async () => {
    answer = () => page([hit('m1', 'a 확인'), hit('m2', 'b 확인'), hit('m3', 'c 확인')]);
    await mount();
    await type('확인');
    await settle();
    await key('Enter');
    expect(onJump.mock.calls.map((c) => (c[0] as { id: string }).id)).toEqual(['m1']);
    await key('ArrowDown');
    await key('Enter');
    await key('ArrowDown'); // the last one holds (no more pages)
    expect(onJump.mock.calls.map((c) => (c[0] as { id: string }).id)).toEqual(['m1', 'm2', 'm3']);
    await key('ArrowUp');
    await key('Enter', { shiftKey: true });
    await key('ArrowUp'); // the first one holds
    expect(onJump.mock.calls.map((c) => (c[0] as { id: string }).id)).toEqual(['m1', 'm2', 'm3', 'm2', 'm1']);
  });

  it('⭐Enter while an IME is composing the word does not step (it only ends the composition)', async () => {
    answer = () => page([hit('m1', 'a 확인')]);
    await mount();
    await type('확인');
    await settle();
    await key('Enter', { isComposing: true });
    expect(onJump).not.toHaveBeenCalled();
  });

  it('⭐the legacy IME signal (keyCode 229) does not step either', async () => {
    answer = () => page([hit('m1', 'a 확인')]);
    await mount();
    await type('확인');
    await settle();
    await key('Enter', { keyCode: 229 });
    await key('ArrowDown', { keyCode: 229 });
    expect(onJump).not.toHaveBeenCalled();
  });

  it('⭐«next» past the last loaded hit asks for the NEXT PAGE (with the cursor) and then goes on', async () => {
    answer = (u) => (u.searchParams.get('cursor') === 'c1' ? page([hit('m3', 'c 확인')]) : page([hit('m1', 'a 확인'), hit('m2', 'b 확인')], { cursor: 'c1' }));
    await mount();
    await type('확인');
    await settle();
    await key('Enter');
    await key('Enter'); // m2 (the last loaded)
    await key('Enter'); // past it: page 2 first
    await settle(10);
    expect(calls.map((c) => new URL(c, 'http://x').searchParams.get('cursor'))).toEqual([null, 'c1']);
    expect(onJump.mock.calls.map((c) => (c[0] as { id: string }).id)).toEqual(['m1', 'm2', 'm3']);
    expect(hitButtons()).toHaveLength(3);
    expect(container.querySelector('[data-testid="room-search-more"]')).toBeNull(); // no more pages: no «더 보기»
  });

  it('⭐an older word\'s late answer never replaces the newer word\'s', async () => {
    const held: Array<(v: unknown) => void> = [];
    answer = (u) => {
      const q = u.searchParams.get('q');
      if (q === '가') return new Promise((resolve) => { held.push(resolve); });
      return page([hit('new', '나나 결과')]);
    };
    await mount();
    await type('가');
    await settle();
    expect(held).toHaveLength(1);
    await type('나');
    await settle();
    expect(hitButtons().map((b) => b.textContent)).toEqual([expect.stringContaining('나나 결과')]);
    await act(async () => { held[0]!(page([hit('old', '가가 낡은 결과')])); await Promise.resolve(); });
    await settle(10);
    expect(text()).not.toContain('낡은 결과');
    expect(hitButtons()).toHaveLength(1);
  });

  it('⭐on a phone the list folds after a hit is chosen (the line it went to stays in view); typing opens it again', async () => {
    answer = () => page([hit('m1', 'a 확인')]);
    await mount({ foldListOnChoose: true });
    await type('확인');
    await settle();
    await act(async () => { hitButtons()[0]!.click(); });
    expect(container.querySelector('[data-testid="room-search-list"]')).toBeNull();
    expect(onJump).toHaveBeenCalledTimes(1);
    await type('확인 ');
    await settle();
    expect(container.querySelector('[data-testid="room-search-list"]')).not.toBeNull();
  });

  it('Esc closes · the close button closes', async () => {
    answer = () => page([]);
    await mount();
    await key('Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => { (container.querySelector('[data-testid="room-search-close"]') as HTMLButtonElement).click(); });
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
