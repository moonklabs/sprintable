'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { SprintableLogo } from '@/components/brand/sprintable-logo';
import { appScheme } from '@/lib/auth/native-return-app';
import { announceVerified } from '@/lib/auth/email-verified-signal';
import { buttonVariants } from '@/components/ui/button';
import { refreshSessionOnce, REFRESH_UNAVAILABLE, TOKEN_SUPERSEDED } from '@/lib/db/client';

const subscribeToNothing = () => () => {};

export default function VerifyEmailPage() {
  const t = useTranslations('verifyEmail');
  const searchParams = useSearchParams();
  const router = useRouter();
  const token = searchParams.get('token') ?? '';

  const [status, setStatus] = useState<'loading' | 'success' | 'error'>(
    () => (token ? 'loading' : 'error')
  );
  const [message, setMessage] = useState(
    () => (token ? '' : t('invalidLink'))
  );

  // story #4762 (AC6) — a person who started in the phone app and opened the mail's link in a BROWSER (the app did not take it) is on a page that finishes in
  // that browser. «Back to the app» opens the phone app by its own scheme (the dev web → `ai.sprintable.dev`, the production web → `ai.sprintable`); the app's «Waiting for verification» screen continues on its own once the server has verified. Shown on a phone
  // only (the user agent is read after mount: no server/client mismatch). Not shown where the app cannot be: a desktop browser.
  const onPhone = useSyncExternalStore(subscribeToNothing, () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent), () => false);
  const appHref = `${appScheme(null)}:/`;

  // story #3195 — «시작하기»가 org 유무와 무관하게 항상 /inbox로 갔다. 온보딩 도중(org
  // 미생성) 이메일 인증 벽에 걸린 유저는 org가 없어 /inbox가 막다른 곳이었다(온보딩
  // 1/4로 돌아가야 sessionStorage draft도 복원된다) — register/page.tsx와 동일 패턴
  // (org_id 유무로 목적지 분기)으로 통일.
  //
  // 카디르 QA(PR#3617) 치명 — `/api/me`는 BE `me.py::get_me()`(TeamMember 필수)를 서빙해
  // 무 org(정확히 이 유저 상태)면 404 → org_id를 못 읽어 `/inbox` 폴백으로 떨어지며 막다른
  // 길이 재생산됐다. `/api/auth/me`(BFF 신설, BE app.routers.auth.get_auth_me)로 교체 —
  // JWT claims만 읽어 org 유무와 무관하게 항상 200.
  //
  // 유나 design:pass 비차단 ①(2026-08-29) — 응답 前 빠른 클릭이면 no-org 유저가 여전히
  // 막다른 /inbox로 갈 수 있었다(useState 기본값 레이스). ref에 Promise를 캐시해 effect든
  // 클릭이든 «같은 promise»를 공유·await하게 해 판정 前 클릭도 정확한 목적지를 기다렸다
  // 라우팅한다(중복 fetch도 안 남).
  //
  // story #4939 — 이 «인증 성공» 화면이 열린 브라우저에 **세션이 없을** 수 있다: 맥 앱(웹뷰)에서 가입한 고객이 인증 메일을 자기 기본 브라우저에서 열면(그 브라우저엔 로그인이 없다) `/api/auth/me`가
  // 401이다. 그때 «시작하기»는 `/onboarding`으로 갔고 거기서 로그인 벽(`/login?next=%2Fonboarding`)이 설명 없이 떴다 — 정작 앱 웹뷰는 그 사이 스스로 이어지고 있는데(3초 폴), 이 브라우저는 그 사실을 말하지 않았다.
  // 그래서 401을 «세션 없음»으로 알아보고(알 수 없는 실패 — 5xx · 네트워크 — 는 지금 동작 그대로: 모르는 것을 «세션 없음»이라 하지 않는다) 설명 한 줄 + 이 브라우저에서 이어 갈 로그인 길 하나를 보인다.
  // 401 가 곧 «세션 없음»은 아니다: `/api/auth/*` 는 proxy 의 공개 경로라 만료된 access token(sp_at)이 여기서 갱신되지 않는다 — 로그인한 사람도(refresh 쿠키 sp_rt 가 살아 있어도) 이 한 번은 401 을 받는다.
  // 그래서 401 이면 **한 번 갱신**(`refreshSessionOnce` — 페이지 전체가 공유하는 한 번짜리 회전)하고 다시 읽는다. 「세션 없음」은 갱신이 «이 세션은 끝났다/애초에 없다»고 답했거나(sp_rt 없음 · 죽은 토큰) 갱신 뒤에도 401 일 때만.
  // 갱신이 «전환 중(TOKEN_SUPERSEDED)» · «확인 못 함(REFRESH_UNAVAILABLE)» · 네트워크 실패면 모르는 것 — 세션 없음이라 하지 않고 예전 동작 그대로.
  type Destination = { signedIn: boolean; to: string };
  const readDestination = async (res: Response): Promise<Destination> => {
    const json = (res.ok ? await res.json() : null) as { data?: { org_id?: string | null } } | null;
    return { signedIn: true, to: json?.data?.org_id ? '/inbox' : '/onboarding' };
  };
  const destinationRef = useRef<Promise<Destination> | null>(null);
  function resolveDestination(): Promise<Destination> {
    if (!destinationRef.current) {
      destinationRef.current = (async (): Promise<Destination> => {
        const first = await fetch('/api/auth/me');
        if (first.status !== 401) return readDestination(first);
        let renewed: Awaited<ReturnType<typeof refreshSessionOnce>>;
        try { renewed = await refreshSessionOnce(); } catch { return { signedIn: true, to: '/onboarding' }; } // could not even ask: not known
        if (renewed.error) {
          if (renewed.error.code === TOKEN_SUPERSEDED || renewed.error.code === REFRESH_UNAVAILABLE) return { signedIn: true, to: '/onboarding' }; // the session stands / not confirmed: not «no session»
          return { signedIn: false, to: '/onboarding' }; // no refresh cookie · a dead token: no session in THIS browser — the login wall is where «시작하기» would land, so say so
        }
        const second = await fetch('/api/auth/me'); // the session was renewed: read again
        if (second.status === 401) return { signedIn: false, to: '/onboarding' };
        return readDestination(second);
      })().catch(() => ({ signedIn: true, to: '/inbox' })); // 조회 실패는 이전 동작(/inbox)으로 저하
    }
    return destinationRef.current;
  }
  const [noSession, setNoSession] = useState(false);
  // story 4945 — 인증이 끝난 직후 ~1초는 세션 판정이 아직이다. 그동안 «시작하기»를 보였다가 «한 줄 + 로그인 길»로 바뀌는 깜빡임이 있었다 → 판정이 오기 前엔 같은 단추 자리를 «확인하는 중…»(눌리지 않음)으로 둔다(새 부품 X).
  const [sessionKnown, setSessionKnown] = useState(false);
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    void resolveDestination().then((d) => { if (aliveRef.current) { setNoSession(!d.signedIn); setSessionKnown(true); } });
    return () => { aliveRef.current = false; };
  }, []);

  const handleStart = () => {
    void resolveDestination().then((d) => {
      if (!aliveRef.current) return;
      if (!d.signedIn) { setNoSession(true); return; } // a click before the answer came: never into the login wall — the page says what it is
      router.push(d.to);
    });
  };
  // where a person who WANTS to go on in this browser signs in, and where they land afterwards: the screen «시작하기» would have reached
  const loginHref = `/login?next=${encodeURIComponent('/onboarding')}`;

  useEffect(() => {
    if (!token) return;

    fetch('/api/auth/verify-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    })
      .then((res) => res.json())
      .then((json: { data?: { message: string }; error?: { code?: string; message: string } }) => {
        if (json.data) {
          setStatus('success');
          announceVerified(); // story #4763 AC7: the first tab (the gate) opens now, hidden or not
          // story #2484 — 유나 design:changes(2026-08-06): 성공 분기도 raw 서버 message를
          // 그대로 노출했다("Email verified successfully"/"Email already verified" 둘
          // 다 하드코딩 영문). 성공은 code가 없어 분기 불가하니 우리 자체 한국어 문구
          // 하나로 통일한다(신규/기존 인증 둘 다 "인증됨" 결과는 동일하므로 구분 불요).
          setMessage(t('verifiedSuccess'));
        } else {
          setStatus('error');
          // story #2484 — code로 분기(backend auth.py verify_email()이 _err()로 직접
          // 발급하는 안정 값). 알려지지 않은 code만 안전 폴백(raw message 미노출).
          // story #3921 — next-intl은 root layout이 전역 제공 중이라(#2485 당시의
          // "미배선" 전제가 틀렸다) t() 키로 전환. raw 서버 노출 없음은 그대로 유지.
          if (json.error?.code === 'INVALID_TOKEN') {
            setMessage(t('linkExpired'));
          } else if (json.error?.code === 'USER_NOT_FOUND') {
            setMessage(t('userNotFound'));
          } else {
            setMessage(t('verifyFailed'));
          }
        }
      })
      .catch(() => {
        setStatus('error');
        setMessage(t('verifyError'));
      });
  }, [token, t]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted">
      <div className="w-full max-w-sm space-y-6 rounded-2xl bg-background p-4 shadow-lg sm:p-8 text-center">
        <div className="flex flex-col items-center gap-3">
          <SprintableLogo variant="stacked" className="text-foreground" markClassName="h-14" wordmarkClassName="h-5" />
        </div>

        {status === 'loading' && (
          <p className="text-sm text-muted-foreground">{t('verifying')}</p>
        )}

        {status === 'success' && (
          <div className="space-y-4">
            <p className="text-sm font-medium text-success" role="status" aria-live="polite" aria-atomic="true">{message}</p>
            {noSession ? (
              <>
                <p className="text-sm text-muted-foreground" data-testid="verify-no-session-hint">{t('verifiedNoSession')}</p>
                <Link
                  href={loginHref}
                  data-testid="verify-login-here"
                  className="flex w-full touch:min-h-ds-touch items-center justify-center rounded-lg bg-brand px-4 py-3 text-sm font-medium text-brand-foreground transition hover:bg-ds-ink-2"
                >
                  {t('loginHere')}
                </Link>
              </>
            ) : (
              <button
                onClick={handleStart}
                disabled={!sessionKnown}
                aria-busy={!sessionKnown}
                className="flex w-full touch:min-h-ds-touch items-center justify-center rounded-lg bg-brand px-4 py-3 text-sm font-medium text-brand-foreground transition hover:bg-ds-ink-2 disabled:cursor-wait disabled:opacity-70"
              >
                {sessionKnown ? t('startButton') : t('checkingSession')}
              </button>
            )}
            {onPhone ? (
              <a
                href={appHref}
                data-testid="verify-back-to-app"
                className={`${buttonVariants({ variant: 'outline' })} w-full touch:min-h-ds-touch`}
              >
                {t('backToApp')}
              </a>
            ) : null}
            {onPhone ? <p className="text-xs text-muted-foreground" data-testid="verify-back-to-app-hint">{t('backToAppHint')}</p> : null}
          </div>
        )}

        {status === 'error' && (
          <div className="space-y-4">
            <p className="text-sm text-destructive" role="alert" aria-live="assertive" aria-atomic="true">{message}</p>
            <Link href="/login" className="block text-sm font-medium text-brand-text hover:text-ds-ink-2">
              {t('backToLogin')}
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
