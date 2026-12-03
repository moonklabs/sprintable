'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { inviteErrorMessage } from '@/lib/invite-error-message';
import { orgRoleLabel } from '@/lib/org-member-role';

interface InviteAcceptClientProps {
  token: string;
  orgName: string;
  role: string;
  email: string;
  projects: { id: string; name: string }[];
  // story #4017 CHANGES 2(페드루 PO 지적, 2026-09-17 15:44Z/15:56Z) — 이 컴포넌트는
  // client라 process.env를 못 읽는다. 부모 page.tsx(서버)가
  // resolveChatsHref(readNavV3FlagsFromEnv())로 구해 prop으로 내려준다. 필수로 둬서
  // (기본값 없음) 호출부가 빠뜨리면 타입 에러로 즉시 걸린다 — 가드 예외(리터럴 기본값)도
  // 이걸로 사라진다.
  chatsHref: string;
}

export function InviteAcceptClient({ token, orgName, role, email, projects, chatsHref }: InviteAcceptClientProps) {
  const t = useTranslations('settings');
  const tInvite = useTranslations('invite');
  const [accepting, setAccepting] = useState(false);
  const [result, setResult] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // 정책B surface②: 부여될 프로젝트 — 3개 초과 시 앞 3개 이름 + "외 N개" 배지.
  // 이름만 truncate하고 카운트 배지는 shrink-0로 분리해 max-w-sm 박스에서도 "외 N개"가 잘리지 않게 한다.
  const projectNames = projects.length === 0
    ? null
    : projects.slice(0, 3).map((p) => p.name).join(', ');
  const moreCount = projects.length > 3 ? projects.length - 3 : 0;
  const projectTitle = projects.map((p) => p.name).join(', ');

  const handleAccept = async () => {
    if (accepting) return;
    setAccepting(true);
    try {
      const res = await fetch(`/api/invites/${token}/accept`, { method: 'POST' });
      const json = await res.json() as { error?: { code?: string; message?: string } };
      if (!res.ok) {
        // story #2484 — code로 분기(invite/page.tsx의 acceptInvite와 같은 백엔드·같은
        // 매핑 재사용, 2벌 방지).
        setResult({ type: 'error', text: inviteErrorMessage(tInvite, json.error?.code, 'acceptFailed') });
      } else {
        setResult({ type: 'success', text: `${tInvite('success')} ${tInvite('redirecting')}` });
        // story #3179(S3c) 후속(카디르 QA 발견) — /dashboard 폐합, 홈=chat 재조준.
        setTimeout(() => { window.location.href = chatsHref; }, 1500);
      }
    } finally {
      setAccepting(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted">
      <div className="w-full max-w-sm rounded-2xl bg-background p-8 shadow-lg space-y-6">
        <div className="text-center space-y-2">
          <h1 className="text-2xl font-bold text-foreground">{tInvite('title')}</h1>
          <p className="text-sm text-muted-foreground">
            {tInvite('invitedByOrg', { org: orgName })}
          </p>
          {email && <p className="text-xs text-muted-foreground">{tInvite('signupEmail', { email })}</p>}
        </div>

        <div className="rounded-lg border border-border bg-muted px-4 py-3">
          <div className="flex items-center justify-between text-sm">
            {/* ⚠️Phase2 i18n·#2485 — "Organization" 라벨이 하드코딩 영문이다(t() 아님, 서버
                응답과 무관 — raw 서버 누수는 아님). #2484 스코프 밖, 유나 design 확認. */}
            <span className="text-muted-foreground">{tInvite('orgLabel')}</span>
            <span className="font-medium text-foreground">{orgName}</span>
          </div>
          <div className="mt-2 flex items-center justify-between text-sm">
            <span className="text-muted-foreground">{t('profileRole')}</span>
            <span className="font-medium text-foreground">{orgRoleLabel(role, t)}</span>
          </div>
          <div className="mt-2 flex items-center justify-between gap-4 text-sm">
            <span className="shrink-0 text-muted-foreground">{t('acceptProjectsRow')}</span>
            {projectNames === null ? (
              <span className="text-muted-foreground">{t('acceptProjectsNone')}</span>
            ) : (
              <span className="flex min-w-0 items-center justify-end gap-1 text-right font-medium text-foreground" title={projectTitle}>
                <span className="truncate">{projectNames}</span>
                {moreCount > 0 && (
                  <span className="shrink-0 text-muted-foreground">{t('acceptProjectsMore', { count: moreCount })}</span>
                )}
              </span>
            )}
          </div>
        </div>

        {result ? (
          // story #2576 — text-success/text-destructive on -bg는 라이트 AA 미달(4.204/4.304,
          // #2575 가드가 grandfather로 잡아냄). status 정체성은 bg+border가 이미 싣는다
          // (#2420 v3 DS 규칙 — tint/subtle 배경 위 글자는 계열색 아닌 --foreground).
          <div className={`rounded-lg p-3 text-sm text-center ${result.type === 'success' ? 'bg-success-bg text-foreground border border-success-border' : 'bg-destructive-bg text-foreground border border-destructive-border'}`}>
            {result.text}
          </div>
        ) : (
          <div className="space-y-3">
            <Button
              className="w-full"
              onClick={() => void handleAccept()}
              disabled={accepting}
            >
              {accepting ? tInvite('accepting') : tInvite('accept')}
            </Button>
            {/* story #3179(S3c) — /dashboard 폐합, 홈=chat 재조준. 이전 eslint-disable(story
                a539c649 S2, href="/dashboard"에 대한 no-html-link-for-pages 오탐)은 href="/chats"
                에서는 오탐이 아니라 실 위반으로 밝혀져 <a>→<Link> 전환으로 근본 해결한다.
                story #4017 CHANGES 2 — 목적지 모듈 경유(chatsHref prop). */}
            <Link
              href={chatsHref}
              className="flex touch:min-h-ds-touch items-center justify-center text-sm text-muted-foreground hover:text-ds-ink-2"
            >
              {tInvite('decline')}
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
