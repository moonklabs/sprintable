// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import koMessages from '../../../messages/ko.json';
import { FileSaverProvider } from '@/lib/chat-only-screen';
import { PIECE_BYTES, type Saver } from '@/paired-chat/attachment-pieces-contract';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const fetchWithAuth = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db/client', () => ({ fetchWithAuth }));
import { ReceivedFile } from './received-file';

const SUM = 'b'.repeat(64);
let container: HTMLDivElement; let root: Root;
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(() => { act(() => root.unmount()); container.remove(); fetchWithAuth.mockReset(); });

function saver(finish: Awaited<ReturnType<Saver['finish']>> = { ok: true, openable: true }) {
  return { begin: vi.fn(async () => undefined), piece: vi.fn(async () => undefined), finish: vi.fn(async () => finish), abort: vi.fn(async () => undefined), open: vi.fn(async () => true), reveal: vi.fn(async () => undefined) } satisfies Saver;
}
const answer = (n: number, size: number) => new Response(JSON.stringify({ kind: 'piece', name: '회의록 12월.pdf', content_type: 'application/pdf', size, n, of: Math.ceil(size / PIECE_BYTES), sum: n === 0 ? SUM : null, data_base64: Buffer.alloc(Math.min(PIECE_BYTES, size - n * PIECE_BYTES), 7).toString('base64') }));

async function show(s: Saver | null) {
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="ko" messages={koMessages as never}>
        <FileSaverProvider saver={s}><ReceivedFile conversationId="c1" messageId="m1" index={0} name="회의록 12월.pdf" size={1500} locale="ko" /></FileSaverProvider>
      </NextIntlClientProvider>,
    );
  });
}
const button = (label: RegExp | string) => [...container.querySelectorAll('button')].find((b) => (typeof label === 'string' ? b.getAttribute('aria-label') === label : label.test(b.getAttribute('aria-label') ?? ''))) ?? null;
const press = async (label: RegExp | string) => { const b = button(label); expect(b, String(label)).not.toBeNull(); await act(async () => { b!.click(); }); await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const alert = () => container.querySelector('[role="alert"]')?.textContent ?? null;

describe('ReceivedFile (story 5232 C)', () => {
  it('an app that cannot save a file keeps the old quiet line and no button', async () => {
    await show(null);
    expect(container.querySelector('[data-testid="on-main-computer-file"]')?.textContent).toContain('본체 컴퓨터에서 볼 수 있어요');
    expect(container.querySelectorAll('button').length).toBe(0);
  });

  it('receive → ready: «열기» and «폴더에서 보기» each reach the saver, named by the file', async () => {
    fetchWithAuth.mockImplementation(async () => answer(0, 1500));
    const s = saver(); await show(s);
    expect(container.querySelector('[data-testid="on-main-computer-file"]')).toBeNull(); // [SID:5232 AC2] a saver takes the file: the card is drawn, not the line «본체 컴퓨터에서 볼 수 있어요»
    expect(container.textContent).not.toContain('본체 컴퓨터에서 볼 수 있어요');
    await press('받기 · 회의록 12월.pdf');
    expect(s.finish).toHaveBeenCalledTimes(1);
    await press('열기 · 회의록 12월.pdf');
    expect([container.querySelector('[data-testid="on-main-computer-file"]'), container.textContent?.includes('본체 컴퓨터에서 볼 수 있어요')]).toEqual([null, false]); // (and none of it after the file is saved)
    await press('폴더에서 보기 · 회의록 12월.pdf');
    expect([s.open.mock.calls.length, s.reveal.mock.calls.length]).toEqual([1, 1]);
  });

  it('inside the phone app the buttons use the phone\'s words: «다른 앱으로 열기» and «저장» (never «열기» / «폴더에서 보기»), and each still reaches the saver', async () => {
    (window as unknown as { PairedRoad?: unknown }).PairedRoad = {};
    try {
      fetchWithAuth.mockImplementation(async () => answer(0, 1500));
      const s = saver(); await show(s);
      await press('받기 · 회의록 12월.pdf');
      expect(button('열기 · 회의록 12월.pdf')).toBeNull();
      expect(button('폴더에서 보기 · 회의록 12월.pdf')).toBeNull();
      await press('다른 앱으로 열기 · 회의록 12월.pdf');
      await press('저장 · 회의록 12월.pdf');
      expect([s.open.mock.calls.length, s.reveal.mock.calls.length]).toEqual([1, 1]);
      expect(container.textContent).toContain('다른 앱으로 열기'); expect(container.textContent).toContain('저장');
      s.open.mockResolvedValueOnce(false); await press('다른 앱으로 열기 · 회의록 12월.pdf');
      expect(alert()).toContain('저장한 뒤'); expect(alert()).not.toContain('폴더');
    } finally { delete (window as unknown as { PairedRoad?: unknown }).PairedRoad; }
  });
  it('a second press while the first is answered does nothing (one receive · one open at a time)', async () => {
    let release: (r: Response) => void = () => undefined;
    fetchWithAuth.mockImplementation(() => new Promise<Response>((r) => { release = r; }));
    const s = saver(); await show(s);
    const b = button(/^받기/)!;
    await act(async () => { b.click(); b.click(); });
    expect(fetchWithAuth).toHaveBeenCalledTimes(1);
    await act(async () => { release(answer(0, 1500)); await new Promise((r) => setTimeout(r, 0)); });
    expect(s.begin).toHaveBeenCalledTimes(1);
  });

  it('a pending «열기» pressed twice reaches the app once; an app that throws does not leave the row stuck', async () => {
    fetchWithAuth.mockImplementation(async () => answer(0, 1500));
    const s = saver(); await show(s);
    await press(/^받기/);
    let release: (v: boolean) => void = () => undefined;
    s.open.mockImplementationOnce(() => new Promise<boolean>((r) => { release = r; }));
    const b = button(/^열기/)!;
    await act(async () => { b.click(); b.click(); });
    expect(s.open).toHaveBeenCalledTimes(1);
    await act(async () => { release(true); await new Promise((r) => setTimeout(r, 0)); });
    s.open.mockImplementationOnce(() => { throw new Error('native refused'); });       // (a throw at the call itself, not a rejected promise)
    await press(/^열기/);
    expect(alert()).toBe(koMessages.chats.chatFileNotOpened);
    s.reveal.mockImplementationOnce(() => { throw new Error('native refused'); });
    await press(/^폴더에서 보기/);
    await press(/^폴더에서 보기/);
    expect(s.reveal).toHaveBeenCalledTimes(2);                                         // (still pressable)
  });

  it('a file the app does not call openable offers «폴더에서 보기» only', async () => {
    fetchWithAuth.mockImplementation(async () => answer(0, 1500));
    await show(saver({ ok: true, openable: false }));
    await press(/^받기/);
    expect([button(/^열기/), button(/^폴더에서 보기/) === null]).toEqual([null, false]);
  });

  it('an «open» the app refuses says so in one line', async () => {
    fetchWithAuth.mockImplementation(async () => answer(0, 1500));
    const s = saver(); s.open.mockResolvedValue(false); await show(s);
    await press(/^받기/); await press(/^열기/);
    expect(alert()).toBe(koMessages.chats.chatFileNotOpened);
  });

  it('a file that arrives damaged says to receive it again, and the button stays', async () => {
    fetchWithAuth.mockImplementation(async () => answer(0, 1500));
    await show(saver({ ok: false, why: 'bad_sum' }));
    await press(/^받기/);
    expect(alert()).toBe(koMessages.chats.chatFileBadSum);
    expect(button(/^받기/)).not.toBeNull();
  });

  it('an older main computer (an answer with no piece) turns the row back into the old line', async () => {
    fetchWithAuth.mockImplementation(async () => new Response(JSON.stringify({ kind: 'meta', reason: 'unsupported', name: 'a.pdf', content_type: 'application/pdf', size: 3 })));
    const s = saver(); await show(s);
    await press(/^받기/);
    expect(container.querySelector('[data-testid="on-main-computer-file"]')).not.toBeNull();
    expect(s.begin).not.toHaveBeenCalled();
  });

  it('a file over the main computer\'s 100 MB and a failed read each have their own line', async () => {
    fetchWithAuth.mockImplementation(async () => new Response(JSON.stringify({ kind: 'meta', reason: 'too_large', size: 200_000_000 })));
    await show(saver());
    await press(/^받기/);
    expect(alert()).toBe(koMessages.chats.chatFileTooLarge);
    fetchWithAuth.mockImplementation(async () => new Response('{}', { status: 502 }));
    await press(/^받기/);
    expect(alert()).toBe(koMessages.chats.chatFileFailed);
  });
});
