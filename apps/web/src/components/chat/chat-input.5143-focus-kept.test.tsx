// @vitest-environment jsdom
//
// story 5143 (the owner 12-04: «메시지를 보내고 나면 자동으로 키보드 focus가 풀림 — 채팅 앱이라면 포커스가 입력 창에 남아 있어야 함») — the box was `disabled` for the whole send, and a focused element that
// turns disabled loses the focus (on a phone's WebView the keyboard goes down with it). The real ChatInput; the send hangs until the test lets it go, so «during» and «after» are both seen.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import { ChatInput } from './chat-input';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { useDashboardContextMock } = vi.hoisted(() => ({ useDashboardContextMock: vi.fn() }));
vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => useDashboardContextMock() }));

const C = koMessages.chats;
const PARTICIPANTS = [{ member_id: 'me', name: '나' }, { member_id: 'u1', name: '동료1' }];

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false } as MediaQueryList));
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 0; });
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); }, clear: () => { store.clear(); } });
  useDashboardContextMock.mockReturnValue({ currentTeamMemberId: 'me', projectMemberships: [], orgMemberships: [], currentMemberType: 'human' });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const textarea = () => container.querySelector('textarea[data-slot="textarea"]') as HTMLTextAreaElement;
const sendButton = () => container.querySelector('[data-testid="chat-send"]') as HTMLButtonElement;
const toggle = () => [...container.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === C.steerToggleLabel) as HTMLButtonElement;
const targetSelect = () => container.querySelector('select') as HTMLSelectElement;
const settle = async () => { await act(async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); }); };
function setValue(el: HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLSelectElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
}
const pressEnter = () => textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));

/** the box the person is typing in: focused, with its blurs counted from here on */
function watchFocus() {
  const el = textarea();
  el.focus();
  expect(document.activeElement).toBe(el); // (the baseline: it IS focused before the send)
  const seen = { blurs: 0 };
  el.addEventListener('blur', () => { seen.blurs += 1; });
  return seen;
}

async function mountPlain(onSend: (c: string) => Promise<void>, text = 'one line') {
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
        <ChatInput threadId="c1" onSend={onSend as never} prefillCommand={{ text, nonce: 0 }} />
      </NextIntlClientProvider>,
    );
  });
}

describe('ChatInput — the box keeps the keyboard focus through a send (5143)', () => {
  it('⭐ Enter: the box is the focused element DURING the send and AFTER it ends — no blur at all (reverted to `disabled` while sending → blurred · activeElement = body → RED)', async () => {
    let release: () => void = () => undefined;
    const onSend = vi.fn(() => new Promise<void>((r) => { release = r; }));
    await mountPlain(onSend);
    const seen = watchFocus();
    await act(async () => { pressEnter(); });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(textarea()); // during the send
    expect(textarea().disabled).toBe(false);
    await act(async () => { release(); await Promise.resolve(); await Promise.resolve(); });
    expect(textarea().value).toBe(''); // sent → emptied, as before
    expect(document.activeElement).toBe(textarea()); // after the send
    expect(seen.blurs).toBe(0);
  });

  it('⭐ a FAILED send keeps the focus too (and the words, as before)', async () => {
    let fail: (e: Error) => void = () => undefined;
    const onSend = vi.fn(() => new Promise<void>((_, rej) => { fail = rej; }));
    await mountPlain(onSend);
    const seen = watchFocus();
    await act(async () => { pressEnter(); });
    expect(document.activeElement).toBe(textarea());
    expect(textarea().disabled).toBe(false); // (jsdom keeps the focus on a box that turns disabled, so the value is what tells the old code apart)
    await act(async () => { fail(new Error('lost')); await Promise.resolve(); await Promise.resolve(); });
    expect(textarea().value).toBe('one line');
    expect(document.activeElement).toBe(textarea());
    expect(seen.blurs).toBe(0);
  });

  it('⭐ the SEND BUTTON press is not allowed to move the focus — the pointer press AND the (compat) mouse press are both stopped, so a finger\'s tap is stopped before the `mousedown` that follows `touchend` (measured in Chromium: that is where the box got its blur)', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    await mountPlain(onSend as never);
    watchFocus();
    const pressed: Record<string, boolean> = {};
    for (const type of ['pointerdown', 'touchstart', 'mousedown'] as const) {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      await act(async () => { sendButton().dispatchEvent(ev); });
      pressed[type] = ev.defaultPrevented;
    }
    expect(pressed.pointerdown).toBe(true); // reverted (no pointer guard) → false → RED
    expect(pressed.mousedown).toBe(true); // reverted (no mouse guard) → false → RED
    expect(pressed.touchstart).toBe(false); // (a cancelled touchstart would drop the click — the send itself)
    await act(async () => { sendButton().click(); await Promise.resolve(); await Promise.resolve(); });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(textarea());
  });

  it('⭐ if the focus HAD moved to the button when it was clicked, the send hands it back to the box at once (the touch path)', async () => {
    let release: () => void = () => undefined;
    const onSend = vi.fn(() => new Promise<void>((r) => { release = r; }));
    await mountPlain(onSend);
    watchFocus();
    sendButton().focus(); // (what a browser does on a click where the press was not stopped)
    expect(document.activeElement).toBe(sendButton());
    await act(async () => { sendButton().click(); });
    expect(document.activeElement).toBe(textarea());
    await act(async () => { release(); await Promise.resolve(); await Promise.resolve(); });
    expect(document.activeElement).toBe(textarea());
  });

  it('⭐ what is typed WHILE the send is out is not lost: only the words that were sent are taken off the box', async () => {
    let release: () => void = () => undefined;
    const onSend = vi.fn(() => new Promise<void>((r) => { release = r; }));
    await mountPlain(onSend, 'first message');
    watchFocus();
    await act(async () => { pressEnter(); });
    await act(async () => { setValue(textarea(), 'first message 다음 글'); }); // typed in the breath the send is out
    expect(textarea().value).toBe('first message 다음 글'); // the box takes the keys (reverted to `disabled` → a disabled box takes none)
    await act(async () => { release(); await Promise.resolve(); await Promise.resolve(); });
    expect(textarea().value).toBe('다음 글'); // reverted (setText('') whole) → '' → the words typed during the send are gone → RED
    expect(document.activeElement).toBe(textarea());
  });

  it('⭐ a box edited INSIDE the sent words during the send is left exactly as the person has it (nothing is guessed away)', async () => {
    let release: () => void = () => undefined;
    const onSend = vi.fn(() => new Promise<void>((r) => { release = r; }));
    await mountPlain(onSend, 'first message');
    await act(async () => { pressEnter(); });
    await act(async () => { setValue(textarea(), 'FIRST message plus more'); });
    await act(async () => { release(); await Promise.resolve(); await Promise.resolve(); });
    expect(textarea().value).toBe('FIRST message plus more');
  });

  it('⭐ a file attached WHILE the send is out stays on the box; only the files that went out are taken off', async () => {
    let release: () => void = () => undefined;
    const onUploadFile = vi.fn().mockResolvedValue({ url: 'https://files/a.txt', name: 'a.txt', content_type: 'text/plain', size: 1 });
    const onSend = vi.fn(() => new Promise<void>((r) => { release = r; }));
    await act(async () => {
      root.render(
        <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
          <ChatInput threadId="c1" onSend={onSend as never} onUploadFile={onUploadFile as never} prefillCommand={{ text: 'with a file', nonce: 0 }} />
        </NextIntlClientProvider>,
      );
    });
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const attach = async (name: string) => {
      const file = new File(['x'], name, { type: 'text/plain' });
      await act(async () => { Object.defineProperty(input, 'files', { value: [file], configurable: true }); input.dispatchEvent(new Event('change', { bubbles: true })); });
    };
    await attach('first.txt');
    await act(async () => { sendButton().click(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    expect(onSend).toHaveBeenCalledTimes(1); // (the upload is done; the send itself is out)
    await attach('second.txt'); // attached in the breath the send is out
    expect(container.textContent).toContain('second.txt');
    await act(async () => { release(); await Promise.resolve(); await Promise.resolve(); });
    expect(container.textContent).not.toContain('first.txt'); // went out
    expect(container.textContent).toContain('second.txt'); // reverted (setPendingFiles([])) → gone → RED
  });

  it('⭐ Enter pressed again while the send is out neither sends twice nor puts a line break in the box', async () => {
    let release: () => void = () => undefined;
    const onSend = vi.fn(() => new Promise<void>((r) => { release = r; }));
    await mountPlain(onSend);
    await act(async () => { pressEnter(); });
    const second = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    await act(async () => { textarea().dispatchEvent(second); });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(second.defaultPrevented).toBe(true); // (a default Enter in a textarea is a newline)
    await act(async () => { release(); await Promise.resolve(); await Promise.resolve(); });
  });

  it('the box is still really off when the parent says `disabled` (the prop keeps its meaning)', async () => {
    await act(async () => {
      root.render(
        <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
          <ChatInput threadId="c1" onSend={vi.fn() as never} disabled />
        </NextIntlClientProvider>,
      );
    });
    expect(textarea().disabled).toBe(true);
  });
});

describe('ChatInput — an @mention chosen WHILE the send is out belongs to the next message (5143)', () => {
  const MEMBERS = [{ id: 'm-alice', name: 'Alice', role: 'member', type: 'human' }, { id: 'm-bob', name: 'Bob', role: 'member', type: 'human' }];
  beforeEach(() => { vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: MEMBERS }), { status: 200 }))); });
  async function typeAtEnd(extra: string) {
    const el = textarea();
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(el, el.value + extra);
      el.selectionStart = el.value.length;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  }
  async function pick(name: string) {
    const opt = [...document.body.querySelectorAll('[role="option"]')].find((o) => (o.textContent ?? '').includes(name)) as HTMLElement;
    expect(opt).toBeTruthy();
    await act(async () => { opt.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); });
  }
  async function setup() {
    const releases: Array<() => void> = [];
    const onSend = vi.fn((..._a: unknown[]) => new Promise<void>((r) => { releases.push(r); }));
    const onIds = vi.fn();
    await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><ChatInput threadId="c1" onSend={onSend as never} onMentionIdsChange={onIds} /></NextIntlClientProvider>); });
    await typeAtEnd('@'); await pick('Alice'); // « @Alice »
    await act(async () => { pressEnter(); });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend.mock.calls[0]![1]).toEqual(['m-alice']);
    return { onSend, onIds, releases };
  }

  it('⭐ the id chosen after the send started is kept for the next message; the id the send carried is taken off', async () => {
    const { onSend, releases } = await setup();
    await typeAtEnd('@'); await pick('Bob'); // chosen in the breath the send is out
    await act(async () => { releases[0]!(); await Promise.resolve(); await Promise.resolve(); });
    expect(textarea().value).toBe('@Bob '); // (the words, as in the plain case)
    await act(async () => { pressEnter(); });
    expect(onSend).toHaveBeenCalledTimes(2);
    expect(onSend.mock.calls[1]![1]).toEqual(['m-bob']); // reverted (ids emptied whole) → undefined → RED · (ids kept whole) → both
    await act(async () => { releases[1]!(); await Promise.resolve(); await Promise.resolve(); });
  });

  it('⭐ the SAME member named again during the send counts as chosen again', async () => {
    const { onSend, releases } = await setup();
    await typeAtEnd('@'); await pick('Alice');
    await act(async () => { releases[0]!(); await Promise.resolve(); await Promise.resolve(); });
    await act(async () => { pressEnter(); });
    expect(onSend.mock.calls[1]![1]).toEqual(['m-alice']);
    await act(async () => { releases[1]!(); await Promise.resolve(); await Promise.resolve(); });
  });

  it('a send with nothing chosen during it leaves no id behind (the ids reset as before)', async () => {
    const { onSend, onIds, releases } = await setup();
    await act(async () => { releases[0]!(); await Promise.resolve(); await Promise.resolve(); });
    expect(onIds).toHaveBeenLastCalledWith([]);
    expect(textarea().value).toBe('');
    await act(async () => { setValue(textarea(), 'plain next'); });
    await act(async () => { pressEnter(); });
    expect(onSend.mock.calls[1]![1]).toBeUndefined();
    await act(async () => { releases[1]!(); await Promise.resolve(); await Promise.resolve(); });
  });
});

describe('ChatInput STEER — the instruction send keeps the focus too (5143)', () => {
  let published: Array<Record<string, unknown>>;
  let answer: (ok: boolean) => void;
  beforeEach(() => {
    published = [];
    answer = () => undefined;
    vi.stubGlobal('fetch', vi.fn((url: string, init?: { method?: string; body?: string }) => {
      if (url === '/api/events/publish' && init?.method === 'POST') {
        published.push(JSON.parse(init.body ?? '{}'));
        return new Promise<Response>((resolve) => { answer = (ok) => resolve(new Response(JSON.stringify(ok ? { data: { id: 'm1' } } : { error: { code: 'x' } }), { status: ok ? 201 : 500 })); });
      }
      return Promise.resolve(new Response(JSON.stringify({ data: [] })));
    }));
  });
  async function openSteer() {
    await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><ChatInput threadId="c1" onSend={vi.fn() as never} currentTeamMemberId="me" participants={PARTICIPANTS} projectId="p1" /></NextIntlClientProvider>); });
    await act(async () => { toggle().click(); });
    await act(async () => { setValue(textarea(), '지금 바로 시작해 줘'); });
    await act(async () => { setValue(targetSelect(), 'u1'); });
  }

  it('⭐ Enter: focused during the instruction send and after it succeeded', async () => {
    await openSteer();
    const seen = watchFocus();
    await act(async () => { pressEnter(); });
    expect(published).toHaveLength(1);
    expect(document.activeElement).toBe(textarea());
    expect(textarea().disabled).toBe(false);
    await act(async () => { answer(true); });
    await settle();
    expect(textarea().value).toBe('');
    expect(document.activeElement).toBe(textarea());
    expect(seen.blurs).toBe(0);
  });

  it('⭐ a failed instruction send keeps the focus and the words', async () => {
    await openSteer();
    const seen = watchFocus();
    await act(async () => { pressEnter(); });
    await act(async () => { answer(false); });
    await settle();
    expect(textarea().value).toBe('지금 바로 시작해 줘');
    expect(document.activeElement).toBe(textarea());
    expect(seen.blurs).toBe(0);
  });

  it('⭐ what is typed while the instruction is out is not lost either', async () => {
    await openSteer();
    watchFocus();
    await act(async () => { pressEnter(); });
    await act(async () => { setValue(textarea(), '지금 바로 시작해 줘 그리고 이것도'); });
    await act(async () => { answer(true); });
    await settle();
    expect(textarea().value).toBe('그리고 이것도');
  });

  it('⭐ words written while the instruction is out stay an INSTRUCTION: the panel and the target stay, and the next Enter sends them as one', async () => {
    await openSteer();
    watchFocus();
    await act(async () => { pressEnter(); });
    await act(async () => { setValue(textarea(), '지금 바로 시작해 줘 그리고 이것도'); });
    await act(async () => { answer(true); });
    await settle();
    expect(textarea().value).toBe('그리고 이것도');
    expect(container.textContent).toContain(C.steerPanelTitle); // reverted (the mode is left whatever was written) → the panel is gone → RED
    expect(targetSelect().value).toBe('u1');
    await act(async () => { pressEnter(); });
    expect(published).toHaveLength(2);
    expect((published[1]!.payload as Record<string, unknown>)).toMatchObject({ target_member_id: 'u1', instruction: '그리고 이것도' });
    await act(async () => { answer(true); });
    await settle();
  });
});

describe('ChatInput — what the codex lens found in the open box (5143)', () => {
  const MEMBERS = [{ id: 'm-alice', name: 'Alice', role: 'member', type: 'human' }, { id: 'm-bob', name: 'Bob', role: 'member', type: 'human' }];
  const ENTITY = '0d6e953f-6d43-42c1-a87c-b023544497db';
  async function typeAtEnd(extra: string) {
    const el = textarea();
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(el, el.value + extra);
      el.selectionStart = el.value.length;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  }
  const pickOption = async (name: string) => {
    const opt = [...document.body.querySelectorAll('[role="option"]')].find((o) => (o.textContent ?? '').includes(name)) as HTMLElement;
    expect(opt).toBeTruthy();
    await act(async () => { opt.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); });
  };
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.includes('/api/entities/search')
      ? new Response(JSON.stringify({ data: [{ entity_type: 'story', entity_id: ENTITY, title: '카드로 볼 장', status: null }] }))
      : new Response(JSON.stringify({ data: MEMBERS })))));
  });

  it('⭐ the «show as card» send keeps what was typed while the card was going out (the draft is not put back from before)', async () => {
    let release: () => void = () => undefined;
    const onSend = vi.fn((..._a: unknown[]) => new Promise<void>((r) => { release = r; }));
    await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><ChatInput threadId="c1" projectId="p1" onSend={onSend as never} /></NextIntlClientProvider>); });
    await typeAtEnd('먼저 쓴 말 #카드');
    await act(async () => { await new Promise((r) => setTimeout(r, 260)); }); // (the search waits 200ms)
    await act(async () => { (container.querySelector('[data-testid="entity-show-as-card"]') as HTMLButtonElement).click(); });
    expect(onSend).toHaveBeenCalledTimes(1);
    await typeAtEnd(' 그리고 이것도'); // in the breath the card is out
    await act(async () => { release(); await Promise.resolve(); await Promise.resolve(); });
    expect(textarea().value).toBe('먼저 쓴 말  그리고 이것도'); // reverted (the stale draft is written back) → '먼저 쓴 말 ' → RED
  });

  it('⭐ a message and an instruction are not out at the same time (one draft goes to one place)', async () => {
    let release: () => void = () => undefined;
    const onSend = vi.fn((..._a: unknown[]) => new Promise<void>((r) => { release = r; }));
    const publish = vi.fn(async () => new Response(JSON.stringify({ data: { id: 'm1' } }), { status: 201 }));
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string }) => (url === '/api/events/publish' && init?.method === 'POST' ? publish() : new Response(JSON.stringify({ data: [] })))));
    await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><ChatInput threadId="c1" onSend={onSend as never} currentTeamMemberId="me" participants={PARTICIPANTS} projectId="p1" prefillCommand={{ text: 'one draft', nonce: 0 }} /></NextIntlClientProvider>); });
    await act(async () => { pressEnter(); });
    expect(onSend).toHaveBeenCalledTimes(1);
    await act(async () => { toggle().click(); });
    await act(async () => { setValue(targetSelect(), 'u1'); });
    expect(sendButton().disabled).toBe(true); // reverted (no cross gate) → the instruction button is on → RED
    await act(async () => { pressEnter(); });
    await settle();
    expect(publish).not.toHaveBeenCalled(); // reverted (no cross guard in the handler) → 1 → RED
    await act(async () => { release(); await Promise.resolve(); await Promise.resolve(); });
  });

  it('⭐ …and the other way round: a message is not sent while an instruction is out (the person left the instruction panel and pressed Enter)', async () => {
    let answerPublish: () => void = () => undefined;
    const onSend = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('fetch', vi.fn((url: string, init?: { method?: string }) => (url === '/api/events/publish' && init?.method === 'POST'
      ? new Promise<Response>((r) => { answerPublish = () => r(new Response(JSON.stringify({ data: { id: 'm1' } }), { status: 201 })); })
      : Promise.resolve(new Response(JSON.stringify({ data: [] }))))));
    await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><ChatInput threadId="c1" onSend={onSend as never} currentTeamMemberId="me" participants={PARTICIPANTS} projectId="p1" /></NextIntlClientProvider>); });
    await act(async () => { toggle().click(); });
    await act(async () => { setValue(textarea(), '지시 하나'); });
    await act(async () => { setValue(targetSelect(), 'u1'); });
    await act(async () => { pressEnter(); }); // the instruction is out
    await act(async () => { toggle().click(); }); // …the person leaves the panel
    await act(async () => { pressEnter(); });
    await settle();
    expect(onSend).not.toHaveBeenCalled(); // reverted (no cross guard in the plain handler) → 1 → RED
    await act(async () => { answerPublish(); });
    await settle();
  });

  it('⭐ the card button does nothing while an instruction is out (the card is a message: not two sends at once)', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    let answerPublish: () => void = () => undefined;
    vi.stubGlobal('fetch', vi.fn((url: string, init?: { method?: string }) => {
      if (url === '/api/events/publish' && init?.method === 'POST') return new Promise<Response>((r) => { answerPublish = () => r(new Response(JSON.stringify({ data: { id: 'm1' } }), { status: 201 })); });
      if (url.includes('/api/entities/search')) return Promise.resolve(new Response(JSON.stringify({ data: [{ entity_type: 'story', entity_id: ENTITY, title: '카드로 볼 장', status: null }] })));
      return Promise.resolve(new Response(JSON.stringify({ data: [] })));
    }));
    await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><ChatInput threadId="c1" onSend={onSend as never} currentTeamMemberId="me" participants={PARTICIPANTS} projectId="p1" /></NextIntlClientProvider>); });
    await act(async () => { toggle().click(); });
    await act(async () => { setValue(textarea(), '지시 하나'); });
    await act(async () => { setValue(targetSelect(), 'u1'); });
    await act(async () => { pressEnter(); }); // the instruction is out
    await typeAtEnd(' #카드');
    await act(async () => { await new Promise((r) => setTimeout(r, 260)); });
    const card = container.querySelector('[data-testid="entity-show-as-card"]') as HTMLButtonElement | null;
    expect(card).not.toBeNull();
    await act(async () => { card!.click(); });
    expect(onSend).not.toHaveBeenCalled(); // reverted (no steer guard on the card send) → 1 → RED
    await act(async () => { answerPublish(); });
    await settle();
  });

  it('⭐ a list the sent words had open is closed AT THE START of the send (so it cannot be completed into the sent words while the send is out)', async () => {
    let release: () => void = () => undefined;
    const onSend = vi.fn((..._a: unknown[]) => new Promise<void>((r) => { release = r; }));
    await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><ChatInput threadId="c1" onSend={onSend as never} /></NextIntlClientProvider>); });
    await typeAtEnd('@');
    expect(document.body.querySelectorAll('[role="option"]').length).toBeGreaterThan(0);
    await act(async () => { sendButton().click(); await Promise.resolve(); });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(document.body.querySelectorAll('[role="option"]').length).toBe(0); // while the send is STILL out — reverted (closed only at the end) → the list is there → RED
    await act(async () => { release(); await Promise.resolve(); await Promise.resolve(); });
  });

  it('⭐ an @name chosen while the file of the send is still uploading belongs to the NEXT message, not this one', async () => {
    let releaseUpload: () => void = () => undefined;
    const sends: Array<() => void> = [];
    const onUploadFile = vi.fn(() => new Promise((r) => { releaseUpload = () => r({ url: 'https://files/a.txt', name: 'a.txt', content_type: 'text/plain', size: 1 }); }));
    const onSend = vi.fn((..._a: unknown[]) => new Promise<void>((r) => { sends.push(r); }));
    await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><ChatInput threadId="c1" onSend={onSend as never} onUploadFile={onUploadFile as never} /></NextIntlClientProvider>); });
    await typeAtEnd('@'); await pickOption('Alice');
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['x'], 'a.txt', { type: 'text/plain' });
    await act(async () => { Object.defineProperty(input, 'files', { value: [file], configurable: true }); input.dispatchEvent(new Event('change', { bubbles: true })); });
    await act(async () => { pressEnter(); });
    expect(onUploadFile).toHaveBeenCalledTimes(1);
    await typeAtEnd('@'); await pickOption('Bob'); // chosen while the upload is out
    await act(async () => { releaseUpload(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend.mock.calls[0]![1]).toEqual(['m-alice']); // reverted (the ids are read when the send goes, not when it began) → both → RED
    await act(async () => { sends[0]!(); await Promise.resolve(); await Promise.resolve(); });
    await act(async () => { pressEnter(); });
    expect(onSend.mock.calls[1]![1]).toEqual(['m-bob']);
    await act(async () => { sends[1]!(); await Promise.resolve(); await Promise.resolve(); });
  });

  it('⭐ writing OVER the sent words with a text that merely starts with them keeps everything that was written', async () => {
    let release: () => void = () => undefined;
    const onSend = vi.fn((..._a: unknown[]) => new Promise<void>((r) => { release = r; }));
    await mountPlain(onSend, 'draft');
    await act(async () => { pressEnter(); });
    await act(async () => { setValue(textarea(), 'd'); }); // select-all + type over the sent word…
    await act(async () => { setValue(textarea(), 'drafting a different message'); }); // …into a text that starts with it
    await act(async () => { release(); await Promise.resolve(); await Promise.resolve(); });
    expect(textarea().value).toBe('drafting a different message'); // reverted (prefix cut without the «only added to» check) → 'ing a different message' → RED
  });

  it('⭐ the @picker the sent words had open is closed when they go (the press no longer blurs the box, which is what used to close it)', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><ChatInput threadId="c1" onSend={onSend as never} /></NextIntlClientProvider>); });
    await typeAtEnd('@');
    expect(document.body.querySelectorAll('[role="option"]').length).toBeGreaterThan(0);
    await act(async () => { sendButton().click(); await Promise.resolve(); await Promise.resolve(); });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(textarea().value).toBe('');
    expect(document.body.querySelectorAll('[role="option"]').length).toBe(0); // reverted (no close on success) → the old list is still over the empty box → RED
  });
});
