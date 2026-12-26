// @vitest-environment jsdom
//
// story 5254 — a photo the phone sent, on a SECOND computer (Mac · Windows). The picture is drawn small (the main computer's `for_view`), so the ORIGINAL must be saved the way any other file is:
// the page asks the main computer for it in pieces (`…/attachments/{i}/content?piece=n`) and hands them to the app's saver. The window's own download refusal (paired-session-policy.ts) is untouched —
// which is why the browser's «save» here did nothing. These tests pin: the photo has its «받기» · the large view's «다운로드» presses the SAME receive · no saver → no button at all (nothing that does nothing).
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import koMessages from '../../../messages/ko.json';
import { ChatOnlyScreenProvider, FileSaverProvider } from '@/lib/chat-only-screen';
import { PIECE_BYTES, type Saver } from '@/paired-chat/attachment-pieces-contract';
import { AttachmentImage } from './attachment-image';
import { ImageLightbox, type LightboxItem } from './image-lightbox';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('next/image', () => ({
  default: ({ src, alt }: { src?: string; alt?: string }) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt={alt} data-next-image="true" />
  ),
}));

const CONV = '11111111-1111-4111-8111-111111111111';
const MSG = '22222222-2222-4222-8222-222222222222';
const STORED = `/api/conversations/${CONV}/messages/${MSG}/attachments/0/content`;
const SUM = 'c'.repeat(64);
const SIZE = 1500;
const WORDS = '줄인 사진이에요. 더 선명한 사진은 본체 컴퓨터에서 볼 수 있어요.';

let container: HTMLDivElement; let root: Root;
beforeEach(() => {
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  class IO { constructor(cb: (e: Array<{ isIntersecting: boolean }>) => void) { setTimeout(() => cb([{ isIntersecting: true }]), 0); } observe = vi.fn(); disconnect = vi.fn(); }
  (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = IO;
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); document.body.innerHTML = ''; });

function saver() {
  return { begin: vi.fn(async () => undefined), piece: vi.fn(async () => undefined), finish: vi.fn(async () => ({ ok: true as const, openable: true })), abort: vi.fn(async () => undefined), open: vi.fn(async () => true), reveal: vi.fn(async () => undefined) } satisfies Saver;
}
/** the main computer: the small picture's sign question answers `signStatus`; a `?piece=0` answers the original (one piece) */
function mainComputer(signStatus: number, o: { older?: boolean } = {}) {
  const asked: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input); asked.push(url);
    if (url.includes('/api/attachments/sign')) return new Response(JSON.stringify({ data: { url: 'blob:small-1' } }), { status: signStatus });
    if (url.includes('?piece=') && o.older) return new Response(JSON.stringify({ kind: 'image', content_type: 'image/jpeg', data_base64: btoa('x') }), { status: 200 }); // (an older main computer: no `piece` in its answer)
    if (url.includes('?piece=')) {
      const data = btoa('x'.repeat(SIZE));
      return new Response(JSON.stringify({ kind: 'piece', name: 'IMG_0001.jpg', content_type: 'image/jpeg', size: SIZE, n: 0, of: Math.max(1, Math.ceil(SIZE / PIECE_BYTES)), sum: SUM, data_base64: data }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  }));
  return asked;
}
const wrap = (node: React.ReactNode, o: { chatOnly: boolean; saver: Saver | null }) => (
  <NextIntlClientProvider locale="ko" messages={koMessages as never} timeZone="Asia/Seoul">
    {o.chatOnly ? <ChatOnlyScreenProvider><FileSaverProvider saver={o.saver}>{node}</FileSaverProvider></ChatOnlyScreenProvider> : node}
  </NextIntlClientProvider>
);
const settle = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 5)); }); await act(async () => { await new Promise((r) => setTimeout(r, 5)); }); };
const labelled = (re: RegExp) => [...document.querySelectorAll('button')].filter((b) => re.test(b.getAttribute('aria-label') ?? ''));
const press = async (b: Element | undefined) => { expect(b).toBeDefined(); await act(async () => { (b as HTMLElement).click(); }); await settle(); };
const RECEIVE = { messageId: MSG, index: 0, size: SIZE, locale: 'ko' };
const ITEM: LightboxItem = { storedUrl: STORED, alt: 'IMG_0001.jpg', kind: 'image', receive: { messageId: MSG, index: 0, size: SIZE } };

describe('the photo in the room (AttachmentImage)', () => {
  it('⭐with a saver: the picture AND a «받기» — pressing it receives the ORIGINAL through the saver (pieces → finish)', async () => {
    const asked = mainComputer(200); const s = saver();
    await act(async () => { root.render(wrap(<AttachmentImage storedUrl={STORED} conversationId={CONV} alt="IMG_0001.jpg" receive={RECEIVE} />, { chatOnly: true, saver: s })); });
    await settle();
    expect(document.querySelector('img[data-next-image]')?.getAttribute('src')).toBe('blob:small-1');
    await press(labelled(/^받기 · IMG_0001\.jpg$/)[0]);
    expect(asked.some((u) => u.includes(`/attachments/0/content?piece=0`))).toBe(true);
    expect([s.begin.mock.calls.length, s.finish.mock.calls.length]).toEqual([1, 1]);
  });

  it('⭐a photo the main computer cannot draw (HEIC · over 25 MB: 415) is a FILE CARD with the same «받기» — not the «on the main computer» line', async () => {
    mainComputer(415); const s = saver();
    await act(async () => { root.render(wrap(<AttachmentImage storedUrl={STORED} conversationId={CONV} alt="IMG_0001.HEIC" receive={RECEIVE} />, { chatOnly: true, saver: s })); });
    await settle();
    expect(document.querySelector('[data-testid="received-file"]')).not.toBeNull();
    expect(labelled(/^받기 · IMG_0001\.HEIC$/).length).toBe(1);
    expect(document.querySelector('[data-testid="on-main-computer-file"]')).toBeNull();
    await press(labelled(/^받기/)[0]);
    expect(s.finish).toHaveBeenCalledTimes(1);
  });

  it('⭐no saver (the phone today): the picture and NO button; an undrawable photo keeps its quiet line — 5233 owns the phone', async () => {
    mainComputer(200);
    await act(async () => { root.render(wrap(<AttachmentImage storedUrl={STORED} conversationId={CONV} alt="IMG_0001.jpg" receive={RECEIVE} />, { chatOnly: true, saver: null })); });
    await settle();
    expect(document.querySelector('img[data-next-image]')).not.toBeNull();
    expect(document.querySelectorAll('button[aria-label^="받기"]').length).toBe(0);
    act(() => root.unmount()); root = createRoot(container);
    mainComputer(415);
    await act(async () => { root.render(wrap(<AttachmentImage storedUrl={STORED} conversationId={CONV} alt="IMG_0001.HEIC" receive={RECEIVE} />, { chatOnly: true, saver: null })); });
    await settle();
    expect(document.querySelector('[data-testid="on-main-computer-file"]')).not.toBeNull();
    expect(document.querySelectorAll('button[aria-label^="받기"]').length).toBe(0);
  });

  it('the web (not the second computer) is as it was: no receive row', async () => {
    mainComputer(200);
    await act(async () => { root.render(wrap(<AttachmentImage storedUrl={STORED} conversationId={CONV} alt="IMG_0001.jpg" />, { chatOnly: false, saver: null })); });
    await settle();
    expect(document.querySelector('[data-testid="received-file"]')).toBeNull();
  });
});

describe('the large view (ImageLightbox)', () => {
  const open = async (o: { chatOnly: boolean; saver: Saver | null }) => {
    await act(async () => { root.render(wrap(<ImageLightbox items={[ITEM]} startIndex={0} conversationId={CONV} onClose={() => {}} />, o)); });
    await settle();
  };

  it('⭐«다운로드» presses the SAME receive (pieces → saver) and the «줄인 사진이에요 …» sentence is gone', async () => {
    const asked = mainComputer(200); const s = saver();
    await open({ chatOnly: true, saver: s });
    expect(document.body.textContent).not.toContain(WORDS);
    const before = asked.filter((u) => u.includes('?piece=')).length;
    await press(labelled(/^다운로드$/)[0]);
    expect(asked.filter((u) => u.includes('?piece=')).length).toBe(before + 1);
    expect([s.begin.mock.calls.length, s.finish.mock.calls.length]).toEqual([1, 1]);
    // a second press after it is done answers: it shows the file in its folder (and receives nothing again)
    await press(labelled(/^다운로드$/)[0]);
    expect([s.finish.mock.calls.length, s.reveal.mock.calls.length]).toEqual([1, 1]);
  });

  it('⭐while the receive is under way the «다운로드» is held (a press then would do nothing), and it is pressable again when it is done', async () => {
    mainComputer(200); const s = saver();
    let release: () => void = () => {};
    (s.piece as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => new Promise<void>((r) => { release = r; }));
    await open({ chatOnly: true, saver: s });
    await act(async () => { labelled(/^다운로드$/)[0].click(); });
    await settle();
    expect((labelled(/^다운로드$/)[0] as HTMLButtonElement).disabled).toBe(true);
    const menuRows = async () => {
      const area = document.querySelector('[class*="pinch-zoom"]') as HTMLElement;
      await act(async () => { area.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })); });
      const rows = [...document.querySelectorAll('[role="menuitem"]')].map((r) => r.textContent?.trim());
      await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); document.body.click(); });
      return rows;
    };
    expect(await menuRows()).toEqual(['이미지 복사']); // (the picture menu's save row is held too)
    await act(async () => { release(); }); await settle();
    expect((labelled(/^다운로드$/)[0] as HTMLButtonElement).disabled).toBe(false);
    expect(await menuRows()).toEqual(['이미지 복사', '이미지 저장…']);
  });

  it('⭐no saver: NO «다운로드» button, no «save image» row in the picture menu, and the sentence stays', async () => {
    mainComputer(200);
    await open({ chatOnly: true, saver: null });
    expect(labelled(/^다운로드$/).length).toBe(0);
    expect(document.body.textContent).toContain(WORDS);
    const area = document.querySelector('[class*="pinch-zoom"]') as HTMLElement;
    await act(async () => { area.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })); });
    const rows = [...document.querySelectorAll('[role="menuitem"]')].map((r) => r.textContent);
    expect(rows).toEqual(['이미지 복사']);
  });

  it('⭐a photo that cannot be drawn (415) still gets its «받기» card in the large view, not «본체 컴퓨터에서»', async () => {
    mainComputer(415); const s = saver();
    await open({ chatOnly: true, saver: s });
    expect(document.body.textContent).not.toContain('첨부는 본체 컴퓨터에서 볼 수 있어요.');
    await press(labelled(/^받기 · IMG_0001\.jpg$/)[0]);
    expect(s.finish).toHaveBeenCalledTimes(1);
  });

  it('⭐an OLDER main computer (no `piece` in its answer): after the press the «다운로드» is gone — it would do nothing — and the card / sentence say where the photo is', async () => {
    const asked = mainComputer(200, { older: true }); const s = saver();
    await open({ chatOnly: true, saver: s });
    await press(labelled(/^다운로드$/)[0]);
    expect(asked.some((u) => u.includes('?piece=0'))).toBe(true);
    expect(labelled(/^다운로드$/).length).toBe(0);
    expect(s.begin).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(WORDS);
  });

  it('the web\'s large view keeps its own «다운로드» (browser save) and has no receive card', async () => {
    mainComputer(200);
    await open({ chatOnly: false, saver: null });
    expect(labelled(/^다운로드$/).length).toBe(1);
    expect(document.querySelector('[data-testid="received-file"]')).toBeNull();
  });
});
