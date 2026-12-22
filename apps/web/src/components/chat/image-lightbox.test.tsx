// @vitest-environment jsdom
//
// story #2037 — 채팅 이미지 라이트박스. AC1(확대뷰 열림+원본 서명URL 렌더)·AC3(여러 장 좌우
// 넘기기)·AC4(ESC·바깥클릭·X버튼·뒤로가기 전부 닫힘)·AC5(원본 열기 링크)를 실제 DOM
// (createRoot, base-ui Dialog 포탈은 document.body)으로 왕복 검증한다.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { ChatOnlyScreenProvider } from '@/lib/chat-only-screen';
import { ImageLightbox } from './image-lightbox';
import koMessages from '../../../messages/ko.json';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('next/image', () => ({
  default: ({ src, alt }: { src?: string; alt?: string }) =>
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt={alt} data-next-image="true" />,
}));

let container: HTMLDivElement;
let root: Root;

function wrap(node: React.ReactNode) {
  return (
    <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
      {node}
    </NextIntlClientProvider>
  );
}

function mockFetchFor(urlByPath: Record<string, string>) {
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const url = new URL(String(input), 'http://localhost');
    const path = url.searchParams.get('path') ?? '';
    const signed = urlByPath[path];
    if (!signed) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ data: { url: signed } }) };
  }));
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  document.querySelectorAll('[data-slot="dialog-content"], [data-base-ui-popup], [role="dialog"]').forEach((n) => n.remove());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  // 열 때마다 pushState하므로 테스트 간 history가 안 쌓이게 원위치.
  window.history.replaceState(null, '', window.location.pathname);
});

const IMG1 = { storedUrl: 'att-1.png', alt: '사진1' };
const IMG2 = { storedUrl: 'att-2.png', alt: '사진2' };
const SIGNED1 = 'https://storage.googleapis.com/bucket/att-1.png?sig=a';
const SIGNED2 = 'https://storage.googleapis.com/bucket/att-2.png?sig=b';

describe('ImageLightbox — story #2037 AC1(확대뷰) + AC5(원본 열기)', () => {
  it('열리면 서명 URL로 원본 이미지를 렌더하고, 원본 열기 링크가 그 서명 URL을 가리킨다', async () => {
    mockFetchFor({ 'att-1.png': SIGNED1 });
    await act(async () => {
      root.render(wrap(<ImageLightbox items={[IMG1]} startIndex={0} conversationId="conv-1" onClose={() => {}} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    const img = document.querySelector('img[data-next-image="true"]');
    expect(img?.getAttribute('src')).toBe(SIGNED1);
    expect(img?.getAttribute('alt')).toBe('사진1');

    const openOriginal = Array.from(document.querySelectorAll('a')).find((a) => a.getAttribute('href') === SIGNED1);
    expect(openOriginal).toBeDefined();
    expect(openOriginal?.getAttribute('target')).toBe('_blank');
  });

  it('단일 이미지면 카운터·이전/다음 버튼이 안 뜬다', async () => {
    mockFetchFor({ 'att-1.png': SIGNED1 });
    await act(async () => {
      root.render(wrap(<ImageLightbox items={[IMG1]} startIndex={0} conversationId="conv-1" onClose={() => {}} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(document.body.textContent).not.toContain('/ 1');
    expect(document.querySelector('[aria-label="이전 이미지"]')).toBeNull();
    expect(document.querySelector('[aria-label="다음 이미지"]')).toBeNull();
  });
});

describe('ImageLightbox — story #2037 AC3(여러 장 좌우 넘기기)', () => {
  it('다음 버튼을 누르면 다음 이미지로 넘어가고, 그 이미지의 서명 URL을 새로 fetch한다', async () => {
    mockFetchFor({ 'att-1.png': SIGNED1, 'att-2.png': SIGNED2 });
    await act(async () => {
      root.render(wrap(<ImageLightbox items={[IMG1, IMG2]} startIndex={0} conversationId="conv-1" onClose={() => {}} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(document.body.textContent).toContain('1 / 2');
    const img1 = document.querySelector('img[data-next-image="true"]');
    expect(img1?.getAttribute('src')).toBe(SIGNED1);

    const nextBtn = document.querySelector('[aria-label="다음 이미지"]') as HTMLButtonElement;
    expect(nextBtn).not.toBeNull();
    await act(async () => {
      nextBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await Promise.resolve(); await Promise.resolve();
    });

    expect(document.body.textContent).toContain('2 / 2');
    const img2 = document.querySelector('img[data-next-image="true"]');
    expect(img2?.getAttribute('src')).toBe(SIGNED2);
    // 마지막 장이면 다음 버튼이 사라진다(더 넘길 곳이 없음).
    expect(document.querySelector('[aria-label="다음 이미지"]')).toBeNull();
    expect(document.querySelector('[aria-label="이전 이미지"]')).not.toBeNull();
  });

  it('화살표 키(→/←)로도 넘길 수 있다', async () => {
    mockFetchFor({ 'att-1.png': SIGNED1, 'att-2.png': SIGNED2 });
    await act(async () => {
      root.render(wrap(<ImageLightbox items={[IMG1, IMG2]} startIndex={0} conversationId="conv-1" onClose={() => {}} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      await Promise.resolve(); await Promise.resolve();
    });
    expect(document.body.textContent).toContain('2 / 2');

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
      await Promise.resolve(); await Promise.resolve();
    });
    expect(document.body.textContent).toContain('1 / 2');
  });
});

describe('ImageLightbox — story #2037 AC4(닫기: X버튼·바깥클릭·뒤로가기)', () => {
  it('X(닫기) 버튼 클릭이 onClose를 부른다', async () => {
    mockFetchFor({ 'att-1.png': SIGNED1 });
    const onClose = vi.fn();
    await act(async () => {
      root.render(wrap(<ImageLightbox items={[IMG1]} startIndex={0} conversationId="conv-1" onClose={onClose} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    const closeBtn = document.querySelector('[aria-label="닫기"]') as HTMLButtonElement;
    expect(closeBtn).not.toBeNull();
    await act(async () => { closeBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(onClose).toHaveBeenCalled();
  });

  it('열릴 때 history.pushState 1회 + 실제 뒤로가기(popstate)가 onClose를 부른다', async () => {
    mockFetchFor({ 'att-1.png': SIGNED1 });
    const onClose = vi.fn();
    const pushSpy = vi.spyOn(window.history, 'pushState');
    await act(async () => {
      root.render(wrap(<ImageLightbox items={[IMG1]} startIndex={0} conversationId="conv-1" onClose={onClose} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(pushSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(onClose).toHaveBeenCalled();
  });
});

describe('ImageLightbox — story #2037 AC2(더블탭 확대 토글)', () => {
  it('300ms 이내 연속 두 번 클릭(더블탭 대용)만 토글한다 — 각 탭 쌍 사이 300ms 넘게 벌리면 다음 쌍이 다시 토글', async () => {
    mockFetchFor({ 'att-1.png': SIGNED1 });
    const nowSpy = vi.spyOn(Date, 'now');
    await act(async () => {
      root.render(wrap(<ImageLightbox items={[IMG1]} startIndex={0} conversationId="conv-1" onClose={() => {}} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    const zoomWrapper = document.querySelector('img[data-next-image="true"]')!.parentElement as HTMLElement;
    const clickAreaContainer = zoomWrapper.parentElement!;
    expect(zoomWrapper.style.transform).toBe('');

    // 탭1(t=10000, lastTap 초기값 0과 충분히 멀어 토글 없음) → 탭2(t=10100, 300ms 이내 → 토글: 확대).
    nowSpy.mockReturnValue(10_000);
    await act(async () => { clickAreaContainer.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    nowSpy.mockReturnValue(10_100);
    await act(async () => { clickAreaContainer.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(zoomWrapper.style.transform).toBe('scale(2)');

    // 탭3이 900ms 뒤(300ms 초과) → 토글 없음(그냥 새 첫 탭). 탭4가 그로부터 100ms 뒤 → 토글: 축소.
    nowSpy.mockReturnValue(11_000);
    await act(async () => { clickAreaContainer.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(zoomWrapper.style.transform).toBe('scale(2)'); // 300ms 넘게 벌어진 단독 탭은 무변화.
    nowSpy.mockReturnValue(11_100);
    await act(async () => { clickAreaContainer.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(zoomWrapper.style.transform).toBe('');

    nowSpy.mockRestore();
  });

  it('이미지를 넘기면(index 변경) 확대 상태가 초기화된다', async () => {
    mockFetchFor({ 'att-1.png': SIGNED1, 'att-2.png': SIGNED2 });
    await act(async () => {
      root.render(wrap(<ImageLightbox items={[IMG1, IMG2]} startIndex={0} conversationId="conv-1" onClose={() => {}} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    const zoomContainer = document.querySelector('img[data-next-image="true"]')!.parentElement!.parentElement as HTMLElement;
    await act(async () => {
      zoomContainer.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      zoomContainer.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect((document.querySelector('img[data-next-image="true"]')!.parentElement as HTMLElement).style.transform).toBe('scale(2)');

    const nextBtn = document.querySelector('[aria-label="다음 이미지"]') as HTMLButtonElement;
    await act(async () => {
      nextBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await Promise.resolve(); await Promise.resolve();
    });
    const newZoomWrapper = document.querySelector('img[data-next-image="true"]')!.parentElement as HTMLElement;
    expect(newZoomWrapper.style.transform).toBe('');
  });

  // 유나 design:changes(2026-08-11) — lightboxZoomHint가 렌더 0인 고아 키였다. 힌트가 실제로
  // 뜨고, 확대 상태에 따라(스와이프 비활성 안내 포함) 바뀌는지 고정한다.
  it('더블탭 힌트가 보이고, 확대되면 "스와이프 비활성" 힌트로 바뀐다', async () => {
    mockFetchFor({ 'att-1.png': SIGNED1 });
    await act(async () => {
      root.render(wrap(<ImageLightbox items={[IMG1]} startIndex={0} conversationId="conv-1" onClose={() => {}} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(document.body.textContent).toContain(koMessages.chats.lightboxZoomHint);
    expect(document.body.textContent).not.toContain(koMessages.chats.lightboxZoomedHint);

    const zoomContainer = document.querySelector('img[data-next-image="true"]')!.parentElement!.parentElement as HTMLElement;
    await act(async () => {
      zoomContainer.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      zoomContainer.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(document.body.textContent).toContain(koMessages.chats.lightboxZoomedHint);
    expect(document.body.textContent).not.toContain(koMessages.chats.lightboxZoomHint);
  });
});

describe('ImageLightbox — story #2037 상태(denied/expired) — AttachmentImage와 같은 축', () => {
  it('403(denied)이면 접근 권한 없음 안내를 보인다', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 403, json: async () => ({}) })));
    await act(async () => {
      root.render(wrap(<ImageLightbox items={[IMG1]} startIndex={0} conversationId="conv-1" onClose={() => {}} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(document.body.textContent).toContain(koMessages.chats.attachmentDenied);
  });

  it('만료/실패면 다시 불러오기 버튼을 보인다', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })));
    await act(async () => {
      root.render(wrap(<ImageLightbox items={[IMG1]} startIndex={0} conversationId="conv-1" onClose={() => {}} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(document.body.textContent).toContain(koMessages.chats.attachmentReload);
  });
});

// [SID:4375] AC5 — 확대 보기 창에 제목 · 이름이 없어 화면 읽기가 «대화 상자»로만 읽었다 → 창 이름 = 지금 이미지 이름(넘기면 따라감).
// story 4831 덮개 명단 잠금 — 이미지 확대의 팝업 본체는 가림막이 아니라 «내용 배치»(전체 화면 이미지 뷰)라서 바탕 DialogContent(안쪽 여백 · 가운데 상자 · 닫기 단추)로 옮기지 않고
// 원시 Popup 그대로 명단에 남긴다. 옮기려면 이 시험이 먼저 빨개져야 한다. Esc · 닫기 단추 · 접근 이름 · 좌우 넘김은 이 파일과 overlay-dialogs.4831.test.tsx가 잠근다.
describe('ImageLightbox — 팝업 본체는 전체 화면이다(덮개 명단 잠금)', () => {
  it('팝업이 화면 전체(fixed inset-0)를 덮고, 가운데 상자(DialogContent 모양)가 아니다', async () => {
    mockFetchFor({ 'att-1.png': SIGNED1 });
    await act(async () => {
      root.render(wrap(<ImageLightbox items={[IMG1]} startIndex={0} conversationId="conv-1" onClose={() => {}} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const popup = document.querySelector('[role="dialog"]') as HTMLElement;
    const has = (t: string) => popup.className.split(/\s+/).includes(t);
    for (const t of ['fixed', 'inset-0']) expect(has(t), t).toBe(true); // 화면 전체를 덮는다
    for (const t of ['top-1/2', 'left-1/2']) expect(has(t), t).toBe(false); // 가운데 상자(DialogContent 모양)가 아니다
  });
});

describe('ImageLightbox — 창 접근 이름([SID:4375])', () => {
  it('창 aria-label = 지금 이미지 alt · 다음으로 넘기면 바뀐다', async () => {
    mockFetchFor({ 'att-1.png': SIGNED1, 'att-2.png': SIGNED2 });
    await act(async () => {
      root.render(wrap(<ImageLightbox items={[IMG1, IMG2]} startIndex={0} conversationId="conv-1" onClose={() => {}} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const dialog = () => document.body.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog().getAttribute('aria-label')).toBe(IMG1.alt);
    const next = document.body.querySelector(`button[aria-label="${koMessages.chats.lightboxNext}"]`) as HTMLButtonElement;
    await act(async () => { next.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { await Promise.resolve(); });
    expect(dialog().getAttribute('aria-label')).toBe(IMG2.alt);
  });
});

// ── story #5002 — 영상 첨부도 사진처럼 크게 본다 ──────────────────────────────────────────────
const VID1 = { storedUrl: 'att-v1.mp4', alt: '영상1', kind: 'video' as const };
const SIGNED_V1 = 'https://storage.googleapis.com/bucket/att-v1.mp4?sig=v';

describe('ImageLightbox — story #5002 영상 모드', () => {
  it('영상 항목은 <video controls autoPlay playsInline>을 서명 URL로 렌더하고 이미지 · 확대 힌트는 안 그린다', async () => {
    mockFetchFor({ 'att-v1.mp4': SIGNED_V1 });
    await act(async () => {
      root.render(wrap(<ImageLightbox items={[VID1]} startIndex={0} conversationId="conv-1" onClose={() => {}} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    const video = document.querySelector('video');
    expect(video).not.toBeNull();
    expect(video?.getAttribute('src')).toBe(SIGNED_V1);
    expect(video?.hasAttribute('controls')).toBe(true);
    expect(video?.hasAttribute('autoplay')).toBe(true);
    expect(video?.hasAttribute('playsinline')).toBe(true);
    expect(document.querySelector('img[data-next-image="true"]')).toBeNull();
    expect(document.body.textContent).not.toContain('더블탭');   // the zoom hint belongs to pictures
    // the shared chrome is the same as for a picture: close + open-original
    expect(document.querySelector('[aria-label="닫기"]')).not.toBeNull();
    const openOriginal = Array.from(document.querySelectorAll('a')).find((a) => a.getAttribute('href') === SIGNED_V1);
    expect(openOriginal?.getAttribute('target')).toBe('_blank');
  });

  it('이미지 · 영상이 섞인 목록은 첨부 순서대로 함께 넘어간다(영상이 빠지지 않는다)', async () => {
    mockFetchFor({ 'att-1.png': SIGNED1, 'att-v1.mp4': SIGNED_V1, 'att-2.png': SIGNED2 });
    await act(async () => {
      root.render(wrap(<ImageLightbox items={[IMG1, VID1, IMG2]} startIndex={0} conversationId="conv-1" onClose={() => {}} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(document.body.textContent).toContain('1 / 3');
    expect(document.querySelector('img[data-next-image="true"]')?.getAttribute('src')).toBe(SIGNED1);

    const next = () => document.querySelector('[aria-label="다음 이미지"]') as HTMLButtonElement;
    await act(async () => { next().dispatchEvent(new MouseEvent('click', { bubbles: true })); await Promise.resolve(); await Promise.resolve(); });
    expect(document.body.textContent).toContain('2 / 3');
    expect(document.querySelector('video')?.getAttribute('src')).toBe(SIGNED_V1);
    expect(document.querySelector('img[data-next-image="true"]')).toBeNull();

    await act(async () => { next().dispatchEvent(new MouseEvent('click', { bubbles: true })); await Promise.resolve(); await Promise.resolve(); });
    expect(document.body.textContent).toContain('3 / 3');
    expect(document.querySelector('video')).toBeNull();
    expect(document.querySelector('img[data-next-image="true"]')?.getAttribute('src')).toBe(SIGNED2);
  });

  it('영상 위에서 시작한 터치 끌기는 다음 항목으로 넘기지 않는다(재생 막대를 끄는 손)', async () => {
    mockFetchFor({ 'att-v1.mp4': SIGNED_V1, 'att-2.png': SIGNED2 });
    await act(async () => {
      root.render(wrap(<ImageLightbox items={[VID1, IMG2]} startIndex={0} conversationId="conv-1" onClose={() => {}} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const video = document.querySelector('video') as HTMLVideoElement;
    const touch = (type: string, x: number) => {
      const ev = new Event(type, { bubbles: true }) as Event & { touches?: unknown; changedTouches?: unknown };
      ev.touches = [{ clientX: x }]; ev.changedTouches = [{ clientX: x }];
      return ev;
    };
    await act(async () => {
      video.dispatchEvent(touch('touchstart', 300));
      video.dispatchEvent(touch('touchend', 100));   // a left swipe of 200px that began on the video
      await Promise.resolve();
    });
    expect(document.body.textContent).toContain('1 / 2');   // still the video
    expect(document.querySelector('video')).not.toBeNull();
  });

  it('재생이 실패(코덱 미지원)하면 형식 안내 + 다운로드 링크', async () => {
    mockFetchFor({ 'att-v1.mp4': SIGNED_V1 });
    await act(async () => {
      root.render(wrap(<ImageLightbox items={[VID1]} startIndex={0} conversationId="conv-1" onClose={() => {}} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    await act(async () => { document.querySelector('video')?.dispatchEvent(new Event('error')); });
    expect(document.body.textContent).toContain('지원하지 않는 형식');
    expect(document.querySelector('video')).toBeNull();
    const dl = document.querySelector('a[download]');
    expect(dl?.getAttribute('href')).toBe(SIGNED_V1);
  });

  it('닫기 · 이전 · 다음 단추는 손가락 기기에서 44 바닥을 가진다(touch:size-11 — 영상 크게 보기를 폰에서 누를 수 있게)', async () => {
    mockFetchFor({ 'att-1.png': SIGNED1, 'att-v1.mp4': SIGNED_V1, 'att-2.png': SIGNED2 });
    await act(async () => {
      root.render(wrap(<ImageLightbox items={[IMG1, VID1, IMG2]} startIndex={1} conversationId="conv-1" onClose={() => {}} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    for (const label of ['닫기', '이전 이미지', '다음 이미지']) {
      const el = document.querySelector(`[aria-label="${label}"]`);
      expect(el, label).not.toBeNull();
      expect(el!.className, label).toContain('touch:size-11');
    }
  });

  it('영상에 초점이 있을 때 ←/→는 넘기기로 가로채지 않는다(영상의 앞뒤 건너뛰기 기본 동작) — 다른 곳에서는 여전히 넘어간다', async () => {
    mockFetchFor({ 'att-v1.mp4': SIGNED_V1, 'att-2.png': SIGNED2 });
    await act(async () => {
      root.render(wrap(<ImageLightbox items={[VID1, IMG2]} startIndex={0} conversationId="conv-1" onClose={() => {}} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    // a <video> that holds the focus (here outside the dialog's own React tree so the event certainly reaches the window listener)
    const focused = document.createElement('video');
    document.body.appendChild(focused);
    await act(async () => { focused.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
    focused.remove();
    expect(document.body.textContent).toContain('1 / 2');            // not paged: the video keeps its own seek key
    expect(document.querySelector('video')).not.toBeNull();
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); await Promise.resolve(); await Promise.resolve(); });
    expect(document.body.textContent).toContain('2 / 2');            // elsewhere the arrow still pages
  });

  it('빨리 넘겨도 늦게 도착한 앞 항목의 서명 응답은 지금 항목을 덮지 못한다(옛 영상 주소 · 옛 «만료»)', async () => {
    let releaseFirst: (() => void) | null = null;
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const path = new URL(String(input), 'http://localhost').searchParams.get('path') ?? '';
      if (path === 'att-v1.mp4') {
        await new Promise<void>((r) => { releaseFirst = r; });          // the video's answer is held back
        return { ok: true, status: 200, json: async () => ({ data: { url: SIGNED_V1 } }) };
      }
      return { ok: true, status: 200, json: async () => ({ data: { url: SIGNED2 } }) };
    }));
    await act(async () => {
      root.render(wrap(<ImageLightbox items={[VID1, IMG2]} startIndex={0} conversationId="conv-1" onClose={() => {}} />));
    });
    const next = document.querySelector('[aria-label="다음 이미지"]') as HTMLButtonElement;
    await act(async () => { next.dispatchEvent(new MouseEvent('click', { bubbles: true })); await Promise.resolve(); await Promise.resolve(); });
    expect(document.querySelector('img[data-next-image="true"]')?.getAttribute('src')).toBe(SIGNED2);   // now on the picture
    await act(async () => { releaseFirst?.(); await new Promise((r) => setTimeout(r, 30)); });              // the video's late answer arrives (and is let settle)
    expect(document.querySelector('video')).toBeNull();                                                  // it must not draw a video over the picture
    expect(document.querySelector('img[data-next-image="true"]')?.getAttribute('src')).toBe(SIGNED2);
  });

  it('폰 폭에서는 크게 보기 바탕이 속이 안 비치게 꽉 차고, 데스크톱 폭은 예전 80% 그대로다(story 5010)', async () => {
    mockFetchFor({ 'att-1.png': SIGNED1 });
    await act(async () => {
      root.render(wrap(<ImageLightbox items={[IMG1]} startIndex={0} conversationId="conv-1" onClose={() => {}} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const overlay = document.querySelector('[data-slot="dialog-overlay"]');
    expect(overlay).not.toBeNull();
    expect(overlay!.className).toContain('max-md:bg-scrim-solid');   // below md: solid, nothing of the room behind it shows
    expect(overlay!.className).toContain('bg-scrim-3');              // md and up: the same 80% as before
  });

  it('속이 안 비치는 색 토큰이 두 테마에 정의돼 있다(없으면 폰에서 바탕이 투명으로 돌아간다)', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const css = readFileSync(resolve(__dirname, '../../app/globals.css'), 'utf8');
    expect(css.match(/--scrim-solid:\s*oklch\(0 0 0\)/g)?.length).toBe(2);                 // light and dark blocks
    expect(css).toContain('--color-scrim-solid: var(--scrim-solid)');                          // the utility `bg-scrim-solid` exists
  });
});

describe('ImageLightbox — story 5071 터치 44', () => {
  it('⭐원본 열기 링크 · 다시 받기 · 다운로드 링크도 터치에서 44(닫기 · 이전 · 다음은 이미 44)', async () => {
    const { readFileSync } = await import('node:fs');
    const path = await import('node:path');
    const src = readFileSync(path.join(__dirname, 'image-lightbox.tsx'), 'utf8');
    expect(src, 'open-original link').toContain('flex size-9 touch:size-11 items-center justify-center rounded-full text-on-scrim/80 transition hover:bg-on-scrim-fill-1 hover:text-on-scrim"\n                >\n                  <ExternalLink');
    expect((src.match(/touch:min-h-ds-touch touch:min-w-ds-touch/g) ?? []).length, 'the retry button and the download link').toBe(2);
  });
});

describe('ImageLightbox — story 5073 이미지 복사 · 다운로드', () => {
  const open = async (items: Array<{ storedUrl: string; alt: string; kind?: 'image' | 'video' }>) => {
    mockFetchFor({ 'att-1.png': SIGNED1, 'vid.mp4': SIGNED2 });
    await act(async () => {
      root.render(wrap(<ImageLightbox items={items} startIndex={0} conversationId="conv-1" onClose={() => {}} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  };

  it('⭐그림이면 «이미지 복사» · «다운로드» 단추가 뜨고 «원본 새 탭에서 열기»는 그대로 — 영상이면 둘 다 안 뜬다', async () => {
    await open([IMG1]);
    expect(document.querySelector('button[aria-label="이미지 복사"]')).not.toBeNull();
    expect(document.querySelector('button[aria-label="다운로드"]')).not.toBeNull();
    expect(document.querySelector('a[aria-label="원본 새 탭에서 열기"]')).not.toBeNull();
    for (const b of ['이미지 복사', '다운로드']) expect(document.querySelector(`button[aria-label="${b}"]`)!.className).toContain('touch:size-11');
    await act(async () => { root.unmount(); });
    root = createRoot(container);
    await open([{ storedUrl: 'vid.mp4', alt: '영상', kind: 'video' }]);
    expect(document.querySelector('button[aria-label="이미지 복사"]')).toBeNull();
    expect(document.querySelector('button[aria-label="다운로드"]')).toBeNull();
  });

  it('⭐«이미지 복사»를 누르면 지금 쥔 서명 주소의 그림이 image/png로 클립보드에 쓰인다', async () => {
    const written: Array<Record<string, unknown>> = [];
    class Item { constructor(readonly items: Record<string, unknown>) {} }
    vi.stubGlobal('ClipboardItem', Item);
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 1, height: 1, close: () => {} })));
    vi.stubGlobal('navigator', { clipboard: { write: vi.fn(async (items: Item[]) => { written.push(items[0]!.items); await Promise.all(Object.values(items[0]!.items) as Promise<unknown>[]); }) } });
    const base = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => (String(input) === SIGNED1 ? { ok: true, status: 200, blob: async () => new Blob([new Uint8Array([1])], { type: 'image/png' }) } : (base as typeof fetch)(input, init))));
    await open([IMG1]);
    const fetchSpy = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    await act(async () => { (document.querySelector('button[aria-label="이미지 복사"]') as HTMLButtonElement).click(); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    expect(written).toHaveLength(1);
    expect(Object.keys(written[0]!)).toEqual(['image/png']);
    expect(fetchSpy.mock.calls.some((c) => c[0] === SIGNED1), 'the picture\'s bytes were read from the signed link the view holds').toBe(true);
  });

  it('⭐그림 위 우클릭이면 «이미지 복사» · «이미지 저장…» 메뉴가 그 안에 뜬다(대화상자 밖이면 눌리지 않는다)', async () => {
    await open([IMG1]);
    const img = document.querySelector('[data-modal-popup] img[data-next-image="true"]') as HTMLElement;
    await act(async () => { img.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 50, clientY: 60 })); });
    const menu = document.querySelector('[data-modal-popup] [role="menu"]') as HTMLElement;
    expect(menu).not.toBeNull();
    expect(menu.closest('[data-modal-popup]'), 'inside the dialog popup').not.toBeNull();
    expect(Array.from(menu.querySelectorAll('[role="menuitem"]')).map((el) => el.textContent)).toEqual(['이미지 복사', '이미지 저장…']);
  });

  it('⭐같은 자리에 다른 그림이 들어오면(items 교체 · index 그대로) 쥔 서명 주소는 앞 그림 것 — «이미지 복사» · «다운로드»를 내지 않는다(새 그림 이름으로 앞 그림 바이트를 읽지 않게)', async () => {
    mockFetchFor({ 'att-1.png': SIGNED1, 'att-2.png': SIGNED2 });
    await act(async () => {
      root.render(wrap(<ImageLightbox items={[IMG1]} startIndex={0} conversationId="conv-1" onClose={() => {}} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(document.querySelector('button[aria-label="이미지 복사"]')).not.toBeNull();
    await act(async () => {
      root.render(wrap(<ImageLightbox items={[IMG2]} startIndex={0} conversationId="conv-1" onClose={() => {}} />));
    });
    // the held link was signed for att-1.png: it is not offered for att-2.png
    expect(document.querySelector('button[aria-label="이미지 복사"]')).toBeNull();
    expect(document.querySelector('button[aria-label="다운로드"]')).toBeNull();
  });
});

// story 5215 — on the second computer the picture is a smaller copy: the view says so, and offers no «original» to open
describe('ImageLightbox on the second computer', () => {
  const show = async (chatOnly: boolean) => {
    mockFetchFor({ 'att-1.png': 'blob:1' });
    const view = <ImageLightbox items={[IMG1]} startIndex={0} conversationId="conv-1" onClose={() => {}} />;
    await act(async () => { root.render(wrap(chatOnly ? <ChatOnlyScreenProvider>{view}</ChatOnlyScreenProvider> : view)); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(document.querySelector('img[data-next-image]')?.getAttribute('src')).toBe('blob:1');
  };
  const words = '줄인 사진이에요. 더 선명한 사진은 본체 컴퓨터에서 볼 수 있어요.';

  it('⭐says it is a smaller copy, and has no «open original»', async () => {
    await show(true);
    expect(document.body.textContent).toContain(words);
    expect(document.querySelector('a[href="blob:1"]')).toBeNull();
  });

  it('⭐a picture that cannot be shown here says where it can be seen, with no «load again» — on the web that button stays', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 415, json: async () => ({}) })));
    const view = <ImageLightbox items={[IMG1]} startIndex={0} conversationId="conv-1" onClose={() => {}} />;
    for (const chatOnly of [true, false]) {
      await act(async () => { root.render(wrap(chatOnly ? <ChatOnlyScreenProvider>{view}</ChatOnlyScreenProvider> : view)); });
      await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
      const shown = document.body.textContent!;
      expect([shown.includes('첨부는 본체 컴퓨터에서 볼 수 있어요.'), shown.includes(words), shown.includes(koMessages.chats.attachmentReload)]).toEqual([chatOnly, false, !chatOnly]);
    }
  });

  it('the web\'s own view is as it was', async () => {
    await show(false);
    expect(document.body.textContent).not.toContain(words);
    expect(document.querySelector('a[href="blob:1"]')).not.toBeNull();
  });
});
