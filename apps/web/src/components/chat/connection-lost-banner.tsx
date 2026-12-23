'use client';

import { Wifi, WifiOff, RefreshCw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useSseWasConnected } from '@/lib/realtime/sse-was-connected';
import { useSseConnectNow } from '@/lib/realtime/sse-connect-now';

/**
 * story #2987 AC2 후반 — 자동 재연결(§1)이 대부분 소리 없이 복구하지만, 실패하면
 * (예: 서버가 실제로 죽음) 주소창 없는 앱에선 새로고침 우회조차 없다 — 수동 갱신
 * affordance가 유일한 탈출구. 빨강(destructive) 아님 — "네가 실패했다"가 아니라
 * "연결이 끊긴 상태"(reference-drop-notice.tsx와 동일 warning-tint 관례).
 *
 * story #3621 — chat-view.tsx·chat-list-view.tsx 둘 다 같은 배너가 필요해졌다(끊김
 * 표시를 대화 목록 뷰에도, AC3). 유나 CHANGES(2026-09-07) — 복사로 두 곳에 각자
 * 두면 문구가 갈라질 위험이 있어 한 컴포넌트로 단일화한다. `polling`이 켜지면(threshold
 * 10s 이상 지속) 문구가 "자동 새로고침 중"으로 바뀐다 — 배너가 뜨는 2s와 폴링이 켜지는
 * 10s 사이 8초 동안도 수동 새로고침 버튼은 항상 함께 그린다(조치 수단 0인 구간 제거).
 *
 * story #5215 — 이 탭이 아직 한 번도 연결된 적이 없으면 «끊겼어요»가 아니라 «연결하고 있어요»라고 말한다. 단추는 글을 다시 받으면서 실시간 연결도 바로 한 번 다시 잇는다
 * (전에는 글만 받고, 연결은 끊긴 동안 길어진 대기 시간 최대 36초를 그대로 기다렸다).
 */
export interface ConnectionLostBannerProps {
  polling: boolean;
  onRefresh: () => void;
}

export function ConnectionLostBanner({ polling, onRefresh }: ConnectionLostBannerProps) {
  const t = useTranslations('chats');
  const wasConnected = useSseWasConnected();
  const connectNow = useSseConnectNow();
  const Icon = wasConnected ? WifiOff : Wifi;
  return (
    <div
      data-testid="connection-lost-banner"
      className="flex flex-shrink-0 items-center gap-2 border-b border-warning-border bg-warning-tint px-3 py-2 text-xs text-foreground"
    >
      <Icon className="size-ds-icon-sm flex-shrink-0" />
      <span className="flex-1" data-testid="connection-lost-banner-text">
        {wasConnected ? (polling ? t('connectionLostPolling') : t('connectionLost')) : (polling ? t('connectionStartingPolling') : t('connectionStarting'))}
      </span>
      <button
        type="button"
        onClick={() => { connectNow(); onRefresh(); }}
        className="flex items-center gap-1 rounded px-1.5 py-1 font-medium hover:bg-warning-border/40"
      >
        <RefreshCw className="h-3 w-3" />
        {t('refreshNow')}
      </button>
    </div>
  );
}
