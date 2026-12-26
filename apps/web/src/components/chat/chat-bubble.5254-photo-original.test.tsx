// @vitest-environment jsdom
//
// story 5254 — the message bubble of a SECOND computer hands each photo its own place in the message (`attachments/{i}`), so the «받기» under the picture and the large view's «다운로드» receive THAT photo's
// original. Real DOM + the real bubble; the main computer is a fetch stub; the app's saver is a spy. (The pieces of this: second-computer-photo-original.5254.test.tsx.)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import koMessages from '../../../messages/ko.json';
import type { ChatMessage } from '@/hooks/use-chat-sse';
import { ChatOnlyScreenProvider, FileSaverProvider } from '@/lib/chat-only-screen';
import { type Saver } from '@/paired-chat/attachment-pieces-contract';
import { ChatBubble } from './chat-bubble';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('@/app/dashboard/dashboard-shell', () => ({
  useDashboardContext: () => ({ projectId: 'proj-1', currentTeamMemberId: 'member-1', currentMemberType: 'human', role: 'member', projectMemberships: [] }),
}));
vi.mock('next/image', () => ({
  // eslint-disable-next-line @next/next/no-img-element
  default: ({ src, alt }: { src?: string; alt?: string }) => <img src={src} alt={alt} />,
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }));

const CONV = '11111111-1111-4111-8111-111111111111';
const MSG = '22222222-2222-4222-8222-222222222222';
const SIZE = 1500;
const stored = (i: number) => `conversations/${CONV}/photo-${i}.jpg`;
const message = (): ChatMessage => ({
  id: MSG, memo_id: CONV, created_by: 'member-2', sender_name: 'Phone', sender_type: 'human', sender_avatar_url: null, sender_runtime_type: null, content: '',
  attachments: [0, 1].map((i) => ({ url: stored(i), name: `photo-${i}.jpg`, content_type: 'image/jpeg', size: SIZE })),
  created_at: '2026-12-26T00:00:00.000Z',
} as unknown as ChatMessage);

let container: HTMLDivElement; let root: Root;
beforeEach(() => {
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  class IO { constructor(cb: (e: Array<{ isIntersecting: boolean }>) => void) { setTimeout(() => cb([{ isIntersecting: true }]), 0); } observe = vi.fn(); disconnect = vi.fn(); }
  (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = IO;
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); document.body.innerHTML = ''; });

const saver = () => ({ begin: vi.fn(async () => undefined), piece: vi.fn(async () => undefined), finish: vi.fn(async () => ({ ok: true as const, openable: true })), abort: vi.fn(async () => undefined), open: vi.fn(async () => true), reveal: vi.fn(async () => undefined) }) satisfies Saver;
function mainComputer() {
  const asked: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input); asked.push(url);
    if (url.includes('/api/attachments/sign')) return new Response(JSON.stringify({ data: { url: 'blob:small' } }), { status: 200 });
    if (url.includes('?piece=')) return new Response(JSON.stringify({ kind: 'piece', name: 'x.jpg', content_type: 'image/jpeg', size: SIZE, n: 0, of: 1, sum: 'd'.repeat(64), data_base64: btoa('x'.repeat(SIZE)) }), { status: 200 });
    return new Response('{}', { status: 404 });
  }));
  return asked;
}
const settle = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 5)); }); await act(async () => { await new Promise((r) => setTimeout(r, 5)); }); };
const show = async (s: Saver | null) => {
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="ko" messages={koMessages as never} timeZone="Asia/Seoul">
        <ChatOnlyScreenProvider><FileSaverProvider saver={s}><ChatBubble message={message()} isMine={false} /></FileSaverProvider></ChatOnlyScreenProvider>
      </NextIntlClientProvider>,
    );
  });
  await settle();
};
const labelled = (re: RegExp) => [...document.querySelectorAll('button')].filter((b) => re.test(b.getAttribute('aria-label') ?? ''));
const click = async (b: Element | undefined) => { expect(b).toBeDefined(); await act(async () => { (b as HTMLElement).click(); }); await settle(); };
const pieceAsks = (asked: string[]) => asked.filter((u) => u.includes('?piece=')).map((u) => /attachments\/(\d+)\/content\?piece=0/.exec(u)?.[1]);

describe('a message with two photos on a second computer (ChatBubble)', () => {
  it('⭐each photo has its own «받기», and it asks the main computer for THAT photo (attachments/0 · attachments/1)', async () => {
    const asked = mainComputer(); const s = saver();
    await show(s);
    expect(labelled(/^받기 · photo-\d\.jpg$/).length).toBe(2);
    await click(labelled(/^받기 · photo-1\.jpg$/)[0]);
    expect(pieceAsks(asked)).toEqual(['1']);
    await click(labelled(/^받기 · photo-0\.jpg$/)[0]);
    expect(pieceAsks(asked)).toEqual(['1', '0']);
    expect(s.finish).toHaveBeenCalledTimes(2);
  });

  it('⭐the large view of the second photo: «다운로드» receives photo 1 (not 0) through the same saver', async () => {
    const asked = mainComputer(); const s = saver();
    await show(s);
    await click(document.querySelectorAll('button[data-attachment-image]')[1]);
    await click(labelled(/^다운로드$/)[0]);
    expect(pieceAsks(asked)).toEqual(['1']);
    expect(s.finish).toHaveBeenCalledTimes(1);
  });

  it('⭐right-click on a photo: the menu has «이미지 복사» only — the browser «이미지 저장…» is refused by this window, the «받기» card is the save (with a saver or without)', async () => {
    for (const s of [saver(), null]) {
      mainComputer();
      await show(s);
      const frame = document.querySelector('button[data-attachment-image]') as HTMLElement;
      await act(async () => { frame.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 })); });
      expect([...document.querySelectorAll('[role="menuitem"]')].map((r) => r.textContent?.trim()).filter((t) => /이미지/.test(t ?? ''))).toEqual(['이미지 복사']);
      act(() => root.unmount()); root = createRoot(container); document.body.innerHTML = ''; container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
    }
  });

  it('⭐no saver (the phone today): the pictures, no «받기», and the large view has no «다운로드»', async () => {
    mainComputer();
    await show(null);
    expect(document.querySelectorAll('button[data-attachment-image]').length).toBe(2);
    expect(labelled(/^받기/).length).toBe(0);
    await click(document.querySelectorAll('button[data-attachment-image]')[0]);
    expect(labelled(/^다운로드$/).length).toBe(0);
  });
});
