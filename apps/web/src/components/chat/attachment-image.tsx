'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { Lock, RefreshCw } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { fetchWithAuth } from '@/lib/db/client';
import { useChatOnlyScreen, useFileSaver } from '@/lib/chat-only-screen';
import { canOptimizePicture } from '@/lib/optimizable-picture';
import { OnMainComputerLine } from './on-main-computer-line';
import { ReceivedFile } from './received-file';

/**
 * a54ddc16 — 첨부 이미지 auth-gated 렌더. public 직링크 대신 서명 라우트
 * (`/api/attachments/sign`)로 단기 서명 URL을 받아 표시한다. 비동기 fetch라 상태 UX가 필요:
 * - idle/fetching: skeleton(자리 확보·레이아웃 시프트 방지)
 * - ok: 이미지 렌더
 * - expired: 서명 URL 만료 → 자동 재fetch 1회(투명) → 재실패 시 새로고침 안내
 * - denied: authorize 거부(403) → Lock + 안내(중립톤·broken img 0)
 *
 * story #2050: 채팅 진입 시 스크롤이 튀는 근본원인 2가지를 고친다.
 * 1) AC1 — 목록에는 축소본만: next/image가 `sizes`에 맞춰 서버에서 리사이즈해 내려준다(원본
 *    전체 바이트를 매번 받지 않는다). 클릭(`<a href={signedUrl}>`)은 여전히 원본을 연다.
 *    (story 5215: 축소본을 만들 수 없는 주소 — 자기 서버 · S3 — 는 서명 주소 그대로 그린다: lib/optimizable-picture.ts)
 * 2) AC2 — 모든 상태(idle/fetching/ok/denied/expired)가 동일한 고정 프레임(h-32 w-60)을 쓴다.
 *    기존 버그: skeleton은 h-32였는데 로딩된 이미지는 max-h-40(가변, object-contain)이라 로딩
 *    완료 순간 박스 높이가 바뀌면서 아래 내용이 밀렸다 — 썸네일로 바꿔도 이 불일치 자체는
 *    안 없어진다. `fill`+고정 크기 부모로 프레임을 상수화해 레이아웃 시프트를 원천 차단한다.
 *
 * 뷰포트 근접(400px 여유) 시에만 서명 fetch — 첨부 많은 대화에 진입할 때 이미지 수만큼
 * 동시다발 fetch가 몰리는 것을 막는다(대화 진입 체감 저하의 또 다른 축).
 */

type State = 'idle' | 'fetching' | 'ok' | 'expired' | 'denied' | 'elsewhere';

interface AttachmentImageProps {
  storedUrl: string;
  // 첨부가 속한 리소스 — conversation(채팅) 또는 story(보드). 정확히 하나.
  conversationId?: string;
  storyId?: string;
  alt: string;
  /** story #2037 — 지정하면 클릭이 새 탭(원본) 대신 이 콜백을 연다(라이트박스 진입점).
   * 생략하면(undefined) 기존 `<a target="_blank">` 그대로(story-detail-panel.tsx 등
   * 다른 호출부는 이 prop을 안 넘겨 회귀 0). */
  onOpen?: () => void;
  /** story 5254 — given only on the second computer's screen: the picture drawn there is a small copy, so the ORIGINAL is received the way any other file is (pieces → the app's saver). The picture is not drawn at all (a HEIC · one over 25 MB) → the same card stands in its place. */
  receive?: { messageId: string; index: number; size?: number; locale: string };
}

// AC2: 모든 상태가 공유하는 고정 프레임 — 여기 크기를 바꾸면 반드시 모든 분기에서 동일하게 유지할 것.
const FRAME_CLASS = 'relative flex h-32 w-60 max-w-full items-center justify-center overflow-hidden rounded bg-muted';

export function AttachmentImage({ storedUrl, conversationId, storyId, alt, onOpen, receive }: AttachmentImageProps) {
  const t = useTranslations('chats');
  const chatOnly = useChatOnlyScreen();
  const saver = useFileSaver();
  const [state, setState] = useState<State>('idle');
  const [signedUrl, setSignedUrl] = useState<string | null>(null);
  const retriedRef = useRef(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const fetchSignedUrl = useCallback(async () => {
    setState('fetching');
    try {
      const params = new URLSearchParams({ path: storedUrl });
      if (conversationId) params.set('conversation_id', conversationId);
      else if (storyId) params.set('story_id', storyId);
      const res = await fetchWithAuth(`/api/attachments/sign?${params.toString()}`);
      if (res.status === 403) {
        setState('denied');
        return;
      }
      if (!res.ok) {
        setState(chatOnly && res.status === 415 ? 'elsewhere' : 'expired'); // (story 5215, `paired-chat/pictures.ts` NOT_SHOWN_HERE: «load again» would only say the same)
        return;
      }
      const json = (await res.json()) as { data?: { url?: string } };
      const url = json.data?.url;
      if (!url) {
        setState('expired');
        return;
      }
      setSignedUrl(url);
      setState('ok');
    } catch {
      setState('expired');
    }
  }, [storedUrl, conversationId, storyId, chatOnly]);

  useEffect(() => {
    retriedRef.current = false;
    const el = rootRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      // 환경에 IntersectionObserver가 없으면(구형 브라우저 등) 즉시 fetch로 폴백.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      void fetchSignedUrl();
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          observer.disconnect();
          void fetchSignedUrl();
        }
      },
      { rootMargin: '400px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [fetchSignedUrl]);

  // 만료된 서명 URL로 이미지 로드 실패 → 자동 재fetch 1회(투명). 재실패면 expired 안내.
  const handleImgError = useCallback(() => {
    if (!retriedRef.current) {
      retriedRef.current = true;
      void fetchSignedUrl();
    } else {
      setState('expired');
    }
  }, [fetchSignedUrl]);

  const reload = useCallback(() => {
    retriedRef.current = false;
    void fetchSignedUrl();
  }, [fetchSignedUrl]);

  if (state === 'idle' || state === 'fetching') {
    return <div ref={rootRef} className={`${FRAME_CLASS} animate-pulse`} aria-busy="true" aria-label={alt} data-attachment-image="" data-stored-url={storedUrl} data-name={alt} />;
  }
  if (state === 'elsewhere') return receive && conversationId ? <ReceivedFile conversationId={conversationId} messageId={receive.messageId} index={receive.index} name={alt} size={receive.size} locale={receive.locale} /> : <OnMainComputerLine what="file" words={alt} />;
  if (state === 'denied') {
    return (
      <div className={`${FRAME_CLASS} flex-col gap-1.5 text-muted-foreground`} data-attachment-image="" data-stored-url={storedUrl} data-name={alt}>
        <Lock className="size-ds-icon-sm" aria-hidden />
        <span className="text-xs">{t('attachmentDenied')}</span>
      </div>
    );
  }
  if (state === 'expired' || !signedUrl) {
    return (
      <div className={`${FRAME_CLASS} flex-col gap-1.5 text-muted-foreground`} data-attachment-image="" data-stored-url={storedUrl} data-name={alt}>
        <button
          type="button"
          onClick={reload}
          className="flex items-center gap-1.5 rounded px-2 py-1 text-xs hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch:min-h-ds-touch touch:min-w-ds-touch"
        >
          <RefreshCw className="size-ds-icon-sm" aria-hidden />
          {t('attachmentReload')}
        </button>
      </div>
    );
  }
  // the original, under the small picture — only where the app can save a file (no saver: nothing to press, so nothing is drawn)
  const original = receive && conversationId && saver !== null
    ? <ReceivedFile conversationId={conversationId} messageId={receive.messageId} index={receive.index} name={alt} size={receive.size} locale={receive.locale} />
    : null;
  if (onOpen) {
    return (
      <>
        <button type="button" onClick={onOpen} className={`${FRAME_CLASS} cursor-zoom-in`} aria-label={alt} data-attachment-image="" data-stored-url={storedUrl} data-name={alt}>
          <Image src={signedUrl} alt={alt} fill sizes="240px" unoptimized={!canOptimizePicture(signedUrl)} onError={handleImgError} className="object-contain" />
        </button>
        {original}
      </>
    );
  }
  return (
    <>
      <a href={signedUrl} target="_blank" rel="noopener noreferrer" className={FRAME_CLASS} data-attachment-image="" data-stored-url={storedUrl} data-name={alt}>
        <Image src={signedUrl} alt={alt} fill sizes="240px" unoptimized={!canOptimizePicture(signedUrl)} onError={handleImgError} className="object-contain" />
      </a>
      {original}
    </>
  );
}
