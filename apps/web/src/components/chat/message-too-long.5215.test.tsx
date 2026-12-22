// @vitest-environment jsdom
//
// story 5215 — a message whose words are more than one request carries. The second computer's app answers the send with 413 before anything goes out (16,358 bytes, about 5,400 Korean letters). The screen used to say
// «try again», which fails the same way for ever; it says that the words are too long, and keeps them in the box. The real room, the real thread panel and the real input box; only the network is made up.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import enMessages from '../../../messages/en.json';
import type { ChatMessage } from '@/hooks/use-chat-sse';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/chats/room-1' }));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }));
vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => ({ projectId: 'proj-1', currentTeamMemberId: 'me-1' }) }));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ addToast: () => {} }) }));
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
  try { window.localStorage.clear(); } catch { /* (none in this environment) */ }
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } });
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  vi.unstubAllGlobals();
  vi.resetModules();
});

const WORDS = '가'.repeat(6000);
const { messageTooLong, sendFailed, attachmentUploadFailed } = koMessages.chats;
const settle = async () => { for (let i = 0; i < 8; i += 1) await act(async () => { await Promise.resolve(); }); };
const box = () => container.querySelector('textarea')!;
const alerts = () => [...container.querySelectorAll('[role=alert]')].map((e) => e.textContent).join(' | ');
const parent: ChatMessage = { id: 'p-1', created_by: 'other-1', sender: { id: 'other-1', name: '유나', type: 'human' }, content: '원글', created_at: '2026-12-22T00:00:00.000Z' } as unknown as ChatMessage;

/** the answers to the sends, one after another (the app's own refusal has no body at all) */
let answers: Array<number | [number, unknown]> = [];
let sent: Array<Record<string, unknown>> = [];
let uploadStatus = 200;
async function open(where: 'room' | 'thread') {
  sent = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'POST' && url === '/api/conversations/room-1/messages') {
      sent.push(JSON.parse(init.body!) as Record<string, unknown>);
      const next = answers.shift() ?? 201;
      if (typeof next !== 'number') return new Response(JSON.stringify(next[1]), { status: next[0] });
      const status = next;
      return new Response(status < 400 ? JSON.stringify({ data: { ...parent, id: 'new-1', content: 'ok' } }) : null, { status });
    }
    if (init?.method === 'POST' && url === '/api/conversations/room-1/attachments') return new Response(JSON.stringify(uploadStatus < 400 ? { url: 'u', name: 'a.txt', content_type: 'text/plain', size: 1 } : { error: { message: 'attachment too large' } }), { status: uploadStatus });
    return new Response(JSON.stringify({ data: [], meta: { next_cursor: null, has_more: false } }), { status: 200 });
  }));
  const { ChatView } = await import('./chat-view');
  const { ThreadPanel } = await import('./thread-panel');
  const { ChatRailProvider } = await import('../../app/(authenticated)/chats/chat-rail-context');
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
        {where === 'room'
          ? <ChatRailProvider><ChatView threadId="room-1" currentTeamMemberId="me-1" projectId={undefined} /></ChatRailProvider>
          : <ThreadPanel parentMessage={parent} conversationId="room-1" currentTeamMemberId="me-1" projectId="proj-1" onClose={() => {}} />}
      </NextIntlClientProvider>,
    );
  });
  await settle();
}
async function write(words: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), words);
    box().dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function pressEnter() {
  await act(async () => { box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
  await settle();
}
async function pickFile() {
  const input = container.querySelector('input[type=file]') as HTMLInputElement;
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], 'a.txt', { type: 'text/plain' })] });
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
}

describe.each(['room', 'thread'] as const)('a send refused for its size — %s', (where) => {
  it('⭐413: the screen says the words are too long, and they stay in the box', async () => {
    answers = [413]; await open(where); await write(WORDS); await pressEnter();
    expect(sent).toHaveLength(1);
    if (where === 'thread') expect(sent[0]!.thread_id).toBe('p-1');
    expect(alerts()).toContain(messageTooLong);
    expect(alerts()).not.toContain(sendFailed);
    expect(box().value).toBe(WORDS);
  });

  it('⭐the server\'s own limit (422 `message_too_long`) is said in the same words; another 422 is not', async () => {
    answers = [[422, { data: null, error: { code: 'message_too_long', message: 'The message is too long' }, meta: null }], [422, { error: { code: 'client_nonce_required' } }]];
    await open(where); await write(WORDS); await pressEnter();
    expect(alerts()).toContain(messageTooLong); expect(box().value).toBe(WORDS);
    await pressEnter();
    expect(alerts()).toContain(sendFailed); expect(alerts()).not.toContain(messageTooLong);
  });

  it.each([400, 403, 422, 500, 503])('%i: the line it always said, and the words stay too', async (status) => {
    answers = [status]; await open(where); await write(WORDS); await pressEnter();
    expect(alerts()).toContain(sendFailed);
    expect(alerts()).not.toContain(messageTooLong);
    expect(box().value).toBe(WORDS);
  });

  it('the reason is of the last try: another failure after it says the ordinary line, and a send that goes through says nothing', async () => {
    answers = [413, 500, 201]; await open(where); await write(WORDS);
    await pressEnter(); expect(alerts()).toContain(messageTooLong);
    await pressEnter(); expect(alerts()).toContain(sendFailed); expect(alerts()).not.toContain(messageTooLong);
    await pressEnter(); expect(alerts()).toBe(''); expect(box().value).toBe('');
  });
});

describe('a 413 that is not about the words', () => {
  it('⭐a file too large to upload: the upload\'s own line, and nothing is sent', async () => {
    answers = []; uploadStatus = 413; await open('room'); await write('짧은 글'); await pickFile(); await pressEnter();
    expect(alerts()).toContain(attachmentUploadFailed);
    expect(alerts()).not.toContain(messageTooLong);
    expect(sent).toHaveLength(0);
    uploadStatus = 200;
  });

  it('⭐a send with a file in it: not said to be the words', async () => {
    answers = [413]; await open('room'); await write('짧은 글'); await pickFile(); await pressEnter();
    expect(sent[0]!.attachments).toHaveLength(1);
    expect(alerts()).toContain(sendFailed);
    expect(alerts()).not.toContain(messageTooLong);
  });
});

it('the line is there in both languages', () => {
  expect(messageTooLong).toBe('글이 너무 길어요. 나눠서 보내 주세요.');
  expect(enMessages.chats.messageTooLong).toBe('This message is too long. Split it and send it in parts.');
});
