// @vitest-environment jsdom
//
// story 5059 (B1) — ⌘K: a DOCUMENT result can be put in the OPEN room as a card («방에 띄우기»). Only while a room is open (the chat view registers its send in the palette's context); the message is the document's reference token
// alone (the room draws that as a card) sent by the room's own send; a failure stays in the palette and is said. Without a room there is no such button, and picking the result still opens it to read.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { CommandPalette } from './command-palette';
import { CommandPaletteProvider, useRegisterRoomSend, type RoomSend } from './command-palette-context';
import koMessages from '../../../messages/ko.json';

const pushMock = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: pushMock }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DOC = '0d6e953f-6d43-42c1-a87c-b023544497db';
let container: HTMLDivElement; let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.includes('/api/docs?')
    ? { ok: true, status: 200, json: async () => ({ data: [{ id: DOC, title: '결제 [스펙] v2', slug: 'payments-v2' }] }) }
    : { ok: true, status: 200, json: async () => ({ data: [] }) })) as unknown as typeof fetch);
  pushMock.mockReset();
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

function Room({ send }: { send: RoomSend }) { useRegisterRoomSend(send); return null; }
async function mount(send: RoomSend | null, onOpenChange = vi.fn()) {
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
        <CommandPaletteProvider>
          {send ? <Room send={send} /> : null}
          <CommandPalette open onOpenChange={onOpenChange} projectId="proj-1" />
        </CommandPaletteProvider>
      </NextIntlClientProvider>,
    );
  });
  const input = document.querySelector('input[role="combobox"], input') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '결제');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
}
const button = () => document.querySelector('[data-testid="palette-show-in-room"]') as HTMLButtonElement | null;

describe('CommandPalette — «방에 띄우기» (story 5059 B1)', () => {
  it('⭐with a room open: the button sends the document\'s reference token ALONE by the room\'s send, then the palette closes — and the click does not also open the document', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const onOpenChange = vi.fn();
    await mount(send, onOpenChange);
    expect(button()).not.toBeNull();
    await act(async () => { button()!.click(); });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(`[결제 \\[스펙\\] v2](entity:doc:${DOC})`); // ONE token, the title escaped
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(pushMock).not.toHaveBeenCalled();
  });

  it('⭐two presses before the first answers are ONE message', async () => {
    let release: () => void = () => undefined;
    const send = vi.fn(() => new Promise<void>((r) => { release = r; }));
    await mount(send);
    await act(async () => { button()!.click(); button()!.click(); });
    expect(send).toHaveBeenCalledTimes(1);
    await act(async () => { release(); await Promise.resolve(); });
  });

  it('⭐Shift+Enter on the document result the arrows are on does the same as the button (Enter alone still opens it)', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    await mount(send);
    const input = document.querySelector('input[role="combobox"], input') as HTMLInputElement;
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true })); });
    expect(send).toHaveBeenCalledWith(`[결제 \\[스펙\\] v2](entity:doc:${DOC})`);
    expect(pushMock).not.toHaveBeenCalled();
  });

  it('Enter WITHOUT Shift never sends to the room (it is the key that opens the document)', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    await mount(send);
    const input = document.querySelector('input[role="combobox"], input') as HTMLInputElement;
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    expect(send).not.toHaveBeenCalled();
  });

  it('a failed send keeps the palette open and says so', async () => {
    const send = vi.fn().mockRejectedValue(new Error('lost'));
    const onOpenChange = vi.fn();
    await mount(send, onOpenChange);
    await act(async () => { button()!.click(); });
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('방에 보내지 못했어요');
  });

  it('⭐no room open: no such button — and picking the result still opens the document to read', async () => {
    await mount(null);
    expect(button()).toBeNull();
    const docOption = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent?.includes('결제'))!;
    await act(async () => { docOption.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(String(pushMock.mock.calls[0]![0])).toMatch(/\/docs\/payments-v2\/view$/);
  });

  it('the registration goes with the room: when the room closes the button is gone', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    await mount(send);
    expect(button()).not.toBeNull();
    await act(async () => {
      root.render(
        <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
          <CommandPaletteProvider>
            <CommandPalette open onOpenChange={vi.fn()} projectId="proj-1" />
          </CommandPaletteProvider>
        </NextIntlClientProvider>,
      );
    });
    expect(button()).toBeNull(); // (a new provider = no room registered)
  });

  it('the chat view registers its own send for as long as the room is open (the one place a room is opened)', () => {
    const src = readFileSync(join(process.cwd(), 'src/components/chat/chat-view.tsx'), 'utf8');
    expect(src).toMatch(/useRegisterRoomSend\(sendOne\)/);
    expect(src).toMatch(/const sendOne = useCallback\(\(content: string\) => handleSend\(content\), \[handleSend\]\)/);
  });
});
