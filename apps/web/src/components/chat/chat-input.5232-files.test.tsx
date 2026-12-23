// @vitest-environment jsdom
//
// story 5232 (5215 for pictures) — files in the message box of a second computer (contract §4 · §6): the words are measured first, one picture after the other, what is stored is not sent again, an X stops the send, and the words of each failure.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import type { SendAttachment } from '@/hooks/use-chat-sse';
import { ChatOnlyScreenProvider, onElsewhere } from '@/lib/chat-only-screen';
import { bodyWithFilesFit, MESSAGE_BODY_CAP } from '@/lib/paired-composer';
import { FileSendError } from '@/lib/file-pieces';
import { ChatInput } from './chat-input';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { useDashboardContextMock } = vi.hoisted(() => ({ useDashboardContextMock: vi.fn() }));
vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => useDashboardContextMock() }));

interface Going { file: File; signal: AbortSignal; progress: (n: number) => void; done: () => void; fail: (e: unknown) => void }
let container: HTMLDivElement; let root: Root; let going: Going[]; let onSend: ReturnType<typeof vi.fn>; let elsewhere: string[]; let unhear: () => void;
const stored = (f: File): SendAttachment => ({ url: `org/o/${f.name}`, name: f.name, content_type: 'image/jpeg', size: 1 });
const upload = (file: File, o?: { signal: AbortSignal; onProgress: (n: number) => void }) => new Promise<SendAttachment>((ok, no) => {
  o!.signal.addEventListener('abort', () => no(o!.signal.reason));
  going.push({ file, signal: o!.signal, progress: o!.onProgress, done: () => ok(stored(file)), fail: no });
});
beforeEach(() => {
  going = []; elsewhere = []; onSend = vi.fn(async () => {}); unhear = onElsewhere((w) => { elsewhere.push(w); });
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false } as MediaQueryList));
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 0; });
  useDashboardContextMock.mockReturnValue({ currentTeamMemberId: 'me-1', projectMemberships: [], orgMemberships: [], currentMemberType: 'human' });
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { unhear(); await act(async () => { root.unmount(); }); container.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const pic = (name: string) => new File(['x'], name, { type: 'image/png' });
const at = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const chips = () => [...container.querySelectorAll('span.max-w-40')].map((s) => s.textContent);
const removeButtons = () => [...container.querySelectorAll<HTMLButtonElement>('button[aria-label="첨부 제거"]')];
const box = () => container.querySelector('textarea')!;
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const step = async (f: () => void) => { await act(async () => { f(); }); await tick(); };
async function open(files: File[], text = '', chatOnly = true) {
  const input = <ChatInput threadId="c1" onSend={onSend as never} onUploadFile={upload} projectId="p1" incomingFiles={{ nonce: 1, files }} />;
  await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">{chatOnly ? <ChatOnlyScreenProvider>{input}</ChatOnlyScreenProvider> : input}</NextIntlClientProvider>); });
  if (text) await step(() => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), text); box().dispatchEvent(new Event('input', { bubbles: true })); });
}
const press = () => step(() => { at('chat-send')!.click(); });
const canSend = () => !(at('chat-send') as HTMLButtonElement).disabled;

describe('files of a second computer', () => {
  it('⭐one after the other, then the message with all of them; the box says what is happening and lets go at the end', async () => {
    await open([pic('a.png'), pic('b.png')], '두 장');
    expect(at('chat-pictures-note')).toBeNull(); // (no «sent smaller» note: nothing is made smaller any more)
    await press();
    expect([going.map((g) => g.file.name), canSend(), at('chat-files-going')?.textContent]).toEqual([['a.png'], false, '파일을 보내는 중이에요']);
    await step(() => going[0]!.progress(0.4));
    expect(container.textContent).toContain('보내는 중 40%');
    await step(() => going[0]!.done());
    expect([going.map((g) => g.file.name), onSend.mock.calls.length]).toEqual([['a.png', 'b.png'], 0]);
    await step(() => going[1]!.done());
    expect(onSend.mock.calls.map((c) => [c[0], (c[2] as SendAttachment[]).map((a) => a.url)])).toEqual([['두 장', ['org/o/a.png', 'org/o/b.png']]]);
    expect([chips(), box().value, at('chat-files-going')]).toEqual([[], '', null]);
  });

  it('⭐what is already stored is not sent again: the third fails, and the next press begins at the third', async () => {
    await open([pic('a.png'), pic('b.png'), pic('c.png')], '세 장');
    await press();
    await step(() => going[0]!.done()); await step(() => going[1]!.done()); await step(() => going[2]!.fail(new FileSendError('failed')));
    expect([at('chat-file-failed')?.textContent, chips(), box().value, onSend.mock.calls.length]).toEqual(['파일을 보내지 못했어요. 다시 시도해 주세요.', ['a.png', 'b.png', 'c.png'], '세 장', 0]);
    onSend.mockRejectedValueOnce(new Error('no'));
    await press();
    expect([going.slice(3).map((g) => g.file.name), at('chat-file-failed')]).toEqual([['c.png'], null]);
    await step(() => going[3]!.done());
    expect([onSend.mock.calls.length, chips().length]).toEqual([1, 3]); // the message failed, the pictures are here still
    await press();
    expect([going.length, onSend.mock.calls.length, chips()]).toEqual([4, 2, []]);
  });

  it('⭐an X while they go: the piece on its way is cut, no more go out, the box is free at once, the words and the other pictures stay', async () => {
    await open([pic('a.png'), pic('b.png')], '남는 글');
    await press();
    await step(() => removeButtons()[0]!.click());
    expect([going.length, going[0]!.signal.aborted, chips(), box().value, onSend.mock.calls.length, canSend(), at('chat-file-failed')]).toEqual([1, true, ['b.png'], '남는 글', 0, true, null]);
    await press();
    await step(() => going[1]!.done());
    expect((onSend.mock.calls[0]![2] as SendAttachment[]).map((a) => a.name)).toEqual(['b.png']);
  });

  it('⭐an X on a picture that is already there stops the send too (that picture is not sent)', async () => {
    await open([pic('a.png'), pic('b.png')]);
    await press();
    await step(() => going[0]!.done());
    await step(() => removeButtons()[0]!.click());
    expect([going[1]!.signal.aborted, chips(), onSend.mock.calls.length]).toEqual([true, ['b.png'], 0]);
  });

  it('once the message itself is on its way a picture cannot be taken out of it', async () => {
    let done!: () => void; onSend.mockImplementation(() => new Promise<void>((r) => { done = r; }));
    await open([pic('a.png')]);
    await press(); await step(() => going[0]!.done());
    expect([removeButtons()[0]!.disabled, at('chat-files-going')]).toEqual([true, null]);
    await step(() => done());
    expect(chips()).toEqual([]);
  });

  it('⭐words too long to go with the pictures: said before a single picture is sent', async () => {
    await open([pic('a.png')], '가'.repeat(21_700));
    await press();
    expect([going, onSend.mock.calls.length, container.textContent!.includes('글이 너무 길어요. 나눠서 보내 주세요.'), chips()]).toEqual([[], 0, true, ['a.png']]);
  });

  it.each([
    [new FileSendError('main_too_old'), '본체 컴퓨터의 Sprintable을 업데이트하면 파일을 보낼 수 있어요.'], [new FileSendError('empty'), '비어 있는 파일이라 보내지 못했어요.'],
    [new FileSendError('too_large'), '100MB보다 큰 파일이라 보내지 못했어요.'], [new FileSendError('day_limit'), '오늘 보낼 수 있는 파일을 모두 보냈어요. 내일 다시 보낼 수 있어요.'],
    [new TypeError('fetch failed'), '파일을 보내지 못했어요. 다시 시도해 주세요.'],
  ])('%s is said in its own words, and nothing is lost', async (e, words) => {
    await open([pic('a.png')], '글');
    await press(); await step(() => going[0]!.fail(e));
    expect([at('chat-file-failed')?.textContent, chips(), box().value, canSend()]).toEqual([words, ['a.png'], '글', true]);
  });

  it('⭐the day\'s count does not hold the words: with the picture taken off, they go', async () => {
    await open([pic('a.png')], '글만');
    await press(); await step(() => going[0]!.fail(new FileSendError('day_limit')));
    await step(() => removeButtons()[0]!.click());
    expect(at('chat-file-failed')).toBeNull();
    await press();
    expect(onSend.mock.calls.map((c) => [c[0], c[2]])).toEqual([['글만', undefined]]);
  });

  it('⭐any file, and ten of them (the main computer\'s number); the file window offers every kind', async () => {
    await open([pic('1.png'), new File(['x'], 'a.pdf', { type: 'application/pdf' }), new File(['x'], 'run.sh'), ...['2', '3', '4', '5', '6', '7', '8', '9'].map((n) => pic(`${n}.png`))]);
    expect([chips(), elsewhere]).toEqual([['1.png', 'a.pdf', 'run.sh', '2.png', '3.png', '4.png', '5.png', '6.png', '7.png', '8.png'], []]);
    expect(at('chat-attachments-dropped')!.textContent).toContain('1개');
    expect([container.querySelector('input[type=file]')!.getAttribute('accept'), at('chat-attach-split'), (at('chat-attach-file') as HTMLButtonElement).disabled]).toEqual([null, null, true]);
  });

  it('a page that cannot send files at all says where it can be sent from, and keeps nothing', async () => {
    const input = <ChatInput threadId="c1" onSend={onSend as never} projectId="p1" incomingFiles={{ nonce: 1, files: [new File(['x'], 'a.pdf')] }} />;
    await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><ChatOnlyScreenProvider>{input}</ChatOnlyScreenProvider></NextIntlClientProvider>); });
    expect([chips(), elsewhere, at('chat-attach-file')]).toEqual([[], ['file'], null]);
  });

  it('⭐the web\'s own box is as it was: all at once, any file, no note', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
    const all: string[] = [];
    const input = <ChatInput threadId="c1" onSend={onSend as never} onUploadFile={async (f, o) => { all.push(`${f.name} ${String(o)}`); return stored(f); }} projectId="p1" incomingFiles={{ nonce: 1, files: [pic('a.png'), new File(['x'], 'b.pdf')] }} />;
    await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">{input}</NextIntlClientProvider>); });
    expect([at('chat-pictures-note'), at('chat-attach-file'), at('chat-attach-split') !== null, container.querySelector('input[type=file]')!.getAttribute('accept')]).toEqual([null, null, true, null]);
    await press();
    expect([all, onSend.mock.calls.length]).toEqual([['a.png undefined', 'b.pdf undefined'], 1]);
  });
});

it('the measure counts what the files add, high: a real body of that size still fits the cap', () => {
  const names = ['가'.repeat(60) + '.png', 'b.png']; let n = 0;
  while (bodyWithFilesFit('가'.repeat(n + 50), ['11111111-1111-4111-8111-111111111111'], names)) n += 50;
  const real = JSON.stringify({ content: '가'.repeat(n), client_nonce: '1'.repeat(36), delivery_mode: 'after_turn', mentioned_ids: ['11111111-1111-4111-8111-111111111111'], attachments: names.map((name) => ({ url: `org/${'1'.repeat(36)}/project/${'1'.repeat(36)}/chat/${'1'.repeat(36)}/paired/${'1'.repeat(36)}.jpg`, name, content_type: 'image/jpeg', size: 768_000 })) });
  expect(new TextEncoder().encode(real).length).toBeLessThanOrEqual(MESSAGE_BODY_CAP);
  expect(n).toBeGreaterThan(21_000);
});
