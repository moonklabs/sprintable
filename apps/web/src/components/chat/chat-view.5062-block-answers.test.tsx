// @vitest-environment jsdom
//
// story 5062 (K2) — a person presses a button of an agent's card in the real room: the press goes to the server with the STORED block's index and the stored option's value, the card turns in place into
// «○○님의 선택: B» (a 409 shows the answer that already stood · a failure leaves the card open and says so), another tab's answer reaches the open card, an answer that arrives while a fetch is in flight is not lost,
// a button with a confirmation asks first, and the LINE a press leaves is drawn as one quiet line. The real ChatView and ChatBubble on a fed message list.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
// (the module is imported through `bus()` below: `vi.resetModules()` gives every test its own copy, and the room and the test must hold the SAME one — the remembered answers live in it)
const bus = () => import('@/lib/chat-block-answers');

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/chats/thread-1' }));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }));
vi.mock('@/components/realtime-provider', () => ({
  useSseMultiplexerContext: () => ({ subscribe: () => () => {}, isAlive: () => true, subscribeStatus: () => () => {} }),
}));
vi.mock('@/hooks/use-chat-sse', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/use-chat-sse')>();
  return { ...actual, useChatSse: () => ({ connected: true, polling: false }) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } });
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.unstubAllGlobals(); (await bus()).forgetKnownBlockAnswersForTests(); vi.resetModules(); });

const BLOCKS = [
  { type: 'header', text: '결정 필요' },
  { type: 'hologram', x: 1 }, // (a block this build does not know: skipped — and the next blocks keep their STORED index)
  { type: 'choices', question: '어느 길로 갈까요?', options: [{ value: 'a', label: '되돌리기' }, { value: 'b', label: '고쳐서 가기', hint: '두 시간', recommended: true }, { value: 'c', label: '기다리기' }] },
  { type: 'actions', actions: [{ value: 'go', label: '배포', style: 'primary' }, { value: 'stop', label: '취소', style: 'danger', confirm: '정말 취소할까요?' }] },
];
// (the SERVER's message shape — the room maps it with `normalizeToMessage`)
const card = { id: 'card-1', conversation_id: 'thread-1', sender: { id: 'agent-1', name: '에이전트', type: 'agent' }, content: '결정 필요', attachments: [], created_at: new Date(Date.UTC(2026, 10, 30, 1, 0, 0)).toISOString(), reply_count: 0, blocks: BLOCKS };
const ANSWER = { value: 'b', label: '고쳐서 가기', by: { id: 'me-1', name: '수민' }, at: '2026-11-30T10:00:00+00:00' };

type Fetch = (url: string, init?: RequestInit) => Promise<unknown>;
const pressCalls: Array<{ url: string; body: unknown }> = [];

async function mountRoom(opts: { messages?: unknown[]; onPress?: Fetch; gate?: Promise<void> } = {}) {
  pressCalls.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (typeof url === 'string' && url.includes('/blocks/')) {
      pressCalls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
      return opts.onPress ? opts.onPress(url, init) : { ok: true, status: 200, json: async () => ({ data: { id: 'card-1', block_index: 2, answer: ANSWER, line_id: 'l1' } }) };
    }
    if (typeof url === 'string' && url.includes('thread_id=')) return { ok: true, json: async () => ({ data: [] }) };
    if (typeof url === 'string' && url.includes('/messages?')) { if (opts.gate) await opts.gate; return { ok: true, json: async () => ({ data: opts.messages ?? [card], meta: { next_cursor: null, has_more: false } }) }; }
    return { ok: true, status: 200, json: async () => ({ data: [] }) };
  }));
  const { ChatView } = await import('./chat-view');
  const { ChatRailProvider } = await import('../../app/(authenticated)/chats/chat-rail-context');
  await act(async () => {
    root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><ChatRailProvider><ChatView threadId="thread-1" currentTeamMemberId="me-1" projectId="proj-1" /></ChatRailProvider></NextIntlClientProvider>);
  });
  if (!opts.gate) await settle();
}
async function settle() { for (let i = 0; i < 12; i += 1) await act(async () => { await Promise.resolve(); }); }
const optionButton = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('[data-block="choices"] button')].find((b) => b.textContent?.includes(label))!;
const choicesCard = () => container.querySelector('[data-block="choices"]') as HTMLElement | null;
const actionsCard = () => container.querySelector('[data-block="actions"]') as HTMLElement | null;
const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); await settle(); };

describe('ChatView — pressing a card (story 5062 K2)', () => {
  it('⭐ one press: the server gets the STORED index (2, not the drawn position 1) and the stored value; the card turns into «○○님의 선택» and the other options rest', async () => {
    await mountRoom();
    expect(choicesCard()?.getAttribute('data-state')).toBe('open');
    await click(optionButton('고쳐서 가기'));
    expect(pressCalls).toEqual([{ url: '/api/conversations/thread-1/messages/card-1/blocks/2/answer', body: { value: 'b' } }]);
    expect(choicesCard()?.getAttribute('data-state')).toBe('chosen');
    expect(choicesCard()?.textContent).toContain('수민님의 선택: 고쳐서 가기');
    expect(optionButton('되돌리기').disabled).toBe(true);
    expect(optionButton('고쳐서 가기').getAttribute('aria-pressed')).toBe('true');
    await click(optionButton('기다리기')); // (a pressed card does not press again)
    expect(pressCalls).toHaveLength(1);
  });

  it('⭐ ONE message = ONE card: the head, the question and the buttons sit in the same card — never a box each (the 11-30 defect: three boxes)', async () => {
    await mountRoom();
    const cards = container.querySelectorAll('[data-block-card]');
    expect(cards).toHaveLength(1);
    const c = cards[0] as HTMLElement;
    expect(c.querySelector('header')?.textContent).toContain('결정 필요');
    expect(c.querySelectorAll('[data-block="choices"]')).toHaveLength(1);
    expect(c.querySelectorAll('[data-block="actions"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-block="choices"]')).toHaveLength(1); // (none outside it)
    expect(container.querySelectorAll('[data-block="actions"]')).toHaveLength(1);
    // the answered shape is the same one card
    await act(async () => { (await bus()).announceChatBlockAnswered({ conversationId: 'thread-1', messageId: 'card-1', blockIndex: 2, answer: ANSWER }); });
    expect(container.querySelectorAll('[data-block-card]')).toHaveLength(1);
    expect(c.querySelector('[data-block="choices"]')?.getAttribute('data-state')).toBe('chosen');
  });

  it('a 409 shows the answer that ALREADY stands — never the press that lost', async () => {
    await mountRoom({ onPress: async () => ({ ok: false, status: 409, json: async () => ({ data: null, error: { code: 'BLOCK_ALREADY_ANSWERED', message: 'x', answer: { ...ANSWER, value: 'a', label: '되돌리기', by: { id: 'u2', name: '유나' } } } }) }) });
    await click(optionButton('기다리기'));
    expect(choicesCard()?.getAttribute('data-state')).toBe('chosen');
    expect(choicesCard()?.textContent).toContain('유나님의 선택: 되돌리기');
    expect(optionButton('되돌리기').getAttribute('aria-pressed')).toBe('true');
    expect(optionButton('기다리기').getAttribute('aria-pressed')).toBe('false');
  });

  it('a failure leaves the card open and says so; the person can press again', async () => {
    let fail = true;
    await mountRoom({ onPress: async () => (fail ? { ok: false, status: 500, json: async () => ({ error: { code: 'X', message: 'x' } }) } : { ok: true, status: 200, json: async () => ({ data: { answer: ANSWER } }) }) });
    await click(optionButton('고쳐서 가기'));
    expect(choicesCard()?.getAttribute('data-state')).toBe('open');
    expect(container.textContent).toContain('보내지 못했어요');
    fail = false;
    await click(optionButton('고쳐서 가기'));
    expect(choicesCard()?.getAttribute('data-state')).toBe('chosen');
    expect(container.textContent).not.toContain('보내지 못했어요');
  });

  it('another tab · another person answered: the open card turns at once', async () => {
    await mountRoom();
    await act(async () => { (await bus()).announceChatBlockAnswered({ conversationId: 'thread-1', messageId: 'card-1', blockIndex: 2, answer: { ...ANSWER, value: 'c', label: '기다리기', by: { id: 'u2', name: '유나' } } }); });
    expect(choicesCard()?.getAttribute('data-state')).toBe('chosen');
    expect(choicesCard()?.textContent).toContain('유나님의 선택: 기다리기');
    await act(async () => { (await bus()).announceChatBlockAnswered({ conversationId: 'another-room', messageId: 'card-1', blockIndex: 3, answer: ANSWER }); });
    expect(actionsCard()?.getAttribute('data-state')).toBe('open'); // (another room's announcement is not this room's)
  });

  it('⭐ an answer that arrives while the first page of messages is still in flight is not lost when the page lands', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    await mountRoom({ gate });
    await act(async () => { (await bus()).announceChatBlockAnswered({ conversationId: 'thread-1', messageId: 'card-1', blockIndex: 2, answer: ANSWER }); });
    release();
    await settle();
    expect(choicesCard()?.getAttribute('data-state')).toBe('chosen');
  });

  it('a button with a confirmation asks first: cancel sends nothing, confirm sends once with the stored value', async () => {
    await mountRoom({ onPress: async () => ({ ok: true, status: 200, json: async () => ({ data: { answer: { ...ANSWER, value: 'stop', label: '취소' } } }) }) });
    const stop = () => [...actionsCard()!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '취소')!;
    await click(stop());
    expect(document.body.textContent).toContain('정말 취소할까요?');
    expect(pressCalls).toHaveLength(0);
    const cancel = [...document.body.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button, [role="dialog"] button')].find((b) => b.textContent === '취소' && !actionsCard()!.contains(b))!;
    await click(cancel);
    expect(pressCalls).toHaveLength(0);
    await click(stop());
    const yes = [...document.body.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button, [role="dialog"] button')].find((b) => b.textContent === '누르기')!;
    await click(yes);
    expect(pressCalls).toEqual([{ url: '/api/conversations/thread-1/messages/card-1/blocks/3/answer', body: { value: 'stop' } }]);
    expect(actionsCard()?.getAttribute('data-state')).toBe('pressed');
    expect(actionsCard()?.textContent).toContain('수민님의 선택: 취소');
  });

  it('a button without a confirmation sends at once', async () => {
    await mountRoom({ onPress: async () => ({ ok: true, status: 200, json: async () => ({ data: { answer: { ...ANSWER, value: 'go', label: '배포' } } }) }) });
    const go = [...actionsCard()!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '배포')!;
    await click(go);
    expect(pressCalls).toEqual([{ url: '/api/conversations/thread-1/messages/card-1/blocks/3/answer', body: { value: 'go' } }]);
  });

  it('a card already answered on load is drawn answered (the server serves `block_answers`)', async () => {
    await mountRoom({ messages: [{ ...card, block_answers: { '2': ANSWER } }] });
    expect(choicesCard()?.getAttribute('data-state')).toBe('chosen');
    expect(actionsCard()?.getAttribute('data-state')).toBe('open'); // (the other block of the card is its own question)
  });

  it('the LINE a press leaves is one quiet line, not a bubble of the server words', async () => {
    const line = { id: 'line-1', conversation_id: 'thread-1', sender: { id: 'me-1', name: '수민', type: 'human' },
      content: '수민님의 선택: 고쳐서 가기 (선택지: 되돌리기 · 고쳐서 가기 · 기다리기)\n질문: 어느 길로 갈까요?', attachments: [], created_at: new Date(Date.UTC(2026, 10, 30, 1, 1, 0)).toISOString(), reply_count: 0,
      block_answer: { message_id: 'card-1', block_index: 2, block_type: 'choices', value: 'b', label: '고쳐서 가기', options: [] } };
    await mountRoom({ messages: [line, card] });
    const el = container.querySelector('[data-testid="chat-block-answer-line"]');
    expect(el?.textContent).toContain('님의 선택: 고쳐서 가기');
    expect(container.textContent).not.toContain('질문: 어느 길로 갈까요?');
  });
});
