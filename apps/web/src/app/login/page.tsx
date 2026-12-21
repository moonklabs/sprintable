'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useAdoptPrehydrationValues } from '@/hooks/use-adopt-prehydration-values';
import { useSubmitLatch } from '@/hooks/use-submit-latch';
import { SprintableLogo } from '@/components/brand/sprintable-logo';
import { loginWithPassword } from '@/lib/db/client';
import { Banner } from '@/components/ds/banner';
import { Button } from '@/components/ds/button';
import { Input } from '@/components/ds/input';
import { safeNextPath, SESSION_EXPIRED_REASON } from '@/lib/auth/session-redirect';
import { FIREBASE_AUTH_ENABLED } from '@/lib/auth/firebase-client';
import { signInAndExchangeFirebaseSession } from '@/lib/auth/firebase-login-flow';
import { isAppleLoginEligible } from '@/lib/native-shell-bridge';
import { useAuthProviders } from '@/lib/auth/auth-providers';
import { LegalFooter } from '@/components/legal/legal-footer';
import { MacAppOffer } from './mac-app-offer';

export default function LoginPage() {
  const t = useTranslations('login');
  const router = useRouter();
  const searchParams = useSearchParams();
  const errorCode = searchParams.get('error');
  // AC3: 세션 만료로 튕긴 경우 reason 배너 + next 로 작업 경로 복귀(오픈 리다이렉트 가드).
  const sessionExpired = searchParams.get('reason') === SESSION_EXPIRED_REASON;
  const nextParam = searchParams.get('next');
  const oauthErrors: Record<string, string> = {
    oauth_init_failed: t('oauthInitFailed'),
    oauth_missing_params: t('oauthMissingParams'),
    csrf_mismatch: t('csrfMismatch'),
    oauth_no_token: t('oauthNoToken'),
    invalid_provider: t('invalidProvider'),
    // e-mobile-oauth-native-handoff-contract — 네이티브 핸드오프 issue 실패(유나 가디언 지적,
    // 신규 에러코드가 매핑 누락돼 로그인 페이지가 밋밋한 loginFailed로 후퇴할 뻔했음).
    oauth_native_issue_failed: t('oauthNativeIssueFailed'),
  };
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  // story 4937 — what was typed before the screen came alive is taken into the state once, right after it does (the code box is not drawn yet then)
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  useAdoptPrehydrationValues([{ ref: emailRef, initial: '', set: setEmail }, { ref: passwordRef, initial: '', set: setPassword }]);
  const [showTotp, setShowTotp] = useState(false);
  const [error, setError] = useState<string | null>(
    errorCode ? (oauthErrors[errorCode] ?? t('loginFailed')) : null
  );
  // story 4940 — the two roads (password · Firebase) share ONE latch: one press = one request across both, and one road's lock holds the other's buttons and the fields too
  const [road, setRoad] = useState<'password' | 'firebase' | null>(null);
  const loading = road === 'password';
  const firebaseLoading = road === 'firebase';
  const busy = road !== null;
  const nextRoad = useRef<'password' | 'firebase'>('password');
  const latch = useSubmitLatch((on) => setRoad(on ? nextRoad.current : null));
  // 4924 — bumped on every «a box is empty» press so the reason Banner is a NEW node each time (an unchanged role=alert node is not read again)
  const [reasonSeq, setReasonSeq] = useState(0);

  // story #3118 AC0 — 기본값 false(SSR과 하이드레이션 첫 프레임 모두 비노출, fail-closed).
  // 마운트 후에만 셸 신호를 읽어 iOS/macOS로 확認되면 true로 올라간다 — 신호가 없거나
  // 안드로이드/웹이면 영원히 false로 남는다(재평가 트리거 자체가 없음 — 셸 신호는 페이지
  // 로드 시점에 이미 고정돼 있어 재평가할 이유가 없다).
  const [showAppleLogin, setShowAppleLogin] = useState(false);
  // story 5182 AC3: a social button is drawn only when that sign-in works on THIS server (the server says so — see lib/auth/auth-providers.ts)
  const providers = useAuthProviders();
  const appleOn = showAppleLogin && providers.apple;
  useEffect(() => {
    setShowAppleLogin(isAppleLoginEligible());
  }, []);

  // story a0118204: 스캐폴드 — NEXT_PUBLIC_FIREBASE_AUTH_ENABLED가 꺼져있으면(기본) 버튼 자체가
  // 안 보이니 호출 불가. 켜져 있어도 서버 플래그(FIREBASE_AUTH_ISSUE_SESSION)가 꺼져있으면
  // BFF가 501을 반환 — 클라 플래그는 UX 노출 게이트일 뿐 실 발급 권위가 아니다.
  // 4924 — an empty field no longer turns the button off without a word (the same root as the story-4920 «send» that was off for no stated reason): the button stays on and, pressed (or Enter),
  // says WHICH field is empty in the error banner (role/aria-live — read aloud). Nothing is sent to the server.
  const missingReason = (): string | null => {
    const noEmail = !email.trim();
    const noPassword = !password.trim();
    if (noEmail && noPassword) return t('missingEmailAndPassword');
    if (noEmail) return t('missingEmail');
    if (noPassword) return t('missingPassword');
    return null;
  };

  const handleFirebaseLogin = async () => {
    const missing = missingReason();
    if (missing) {
      setError(missing);
      setReasonSeq((n) => n + 1);
      return;
    }
    nextRoad.current = 'firebase';
    if (!latch.enter()) return;
    setError(null);
    try {
      const result = await signInAndExchangeFirebaseSession(email.trim(), password);
      if (result.error) {
        // story #2484 — result.error.message는 BFF/클라 SDK가 만든 raw 영문 문자열이라
        // code로 분기(코드 자체는 신원 열거를 피하려 이미 소수·중립으로 설계돼 있음).
        if (result.error.code === 'NETWORK_ERROR') {
          setError(t('firebaseNetworkError'));
        } else if (result.error.code === 'FIREBASE_DISABLED') {
          setError(t('firebaseDisabled'));
        } else {
          setError(t('firebaseSignInFailed'));
        }
        return;
      }
      // story #1959(P2-S3) AC: 로그인 복귀 후 /login history 잔존 0 — push 는 스택에 남아
      // 복귀 화면에서 BACK 1회가 로그인 폼으로 돌아가 버린다(재제출 위험). replace 로 스왑.
      latch.hold(); // story 4940 — locked until the page is left
      router.replace(safeNextPath(nextParam));
      router.refresh();
    } catch (e) {
      latch.unhold(); // the navigation itself threw after hold(): let go at once
      throw e;
    } finally {
      latch.exit();
    }
  };

  const handleLogin = async () => {
    const missing = missingReason();
    if (missing) {
      setError(missing);
      setReasonSeq((n) => n + 1);
      return;
    }
    nextRoad.current = 'password';
    if (!latch.enter()) return;
    setError(null);
    try {
      const result = await loginWithPassword(email.trim(), password, showTotp ? totpCode : undefined);
      if (result.error) {
        if (result.error.code === 'TOTP_REQUIRED') {
          setShowTotp(true);
          setError(t('totpRequired'));
          return;
        }
        // story #2484 — 나머지 code는 backend _err()가 직접 발급하는 안정 값이라(auth.py
        // login()) 전부 분기한다. 알려지지 않은 code만 안전 폴백(raw message 미노출).
        if (result.error.code === 'INVALID_CREDENTIALS') {
          setError(t('loginInvalidCredentials'));
        } else if (result.error.code === 'ACCOUNT_LOCKED') {
          setError(t('loginAccountLocked'));
        } else if (result.error.code === 'TOTP_LOCKED') {
          setError(t('loginTotpLocked'));
        } else if (result.error.code === 'INVALID_TOTP') {
          setError(t('loginInvalidTotpCode'));
        } else if (result.error.code === 'TOTP_REPLAYED') {
          setError(t('loginTotpReplayed'));
        } else {
          setError(t('loginFailed'));
        }
        return;
      }
      // story #1959(P2-S3): 위와 동일 사유 — replace 로 /login history 잔존 방지.
      latch.hold(); // story 4940 — locked until the page is left
      router.replace(safeNextPath(nextParam));
      router.refresh();
    } catch {
      latch.unhold(); // the navigation itself threw after hold(): let go at once
      setError(t('loginFailed'));
    } finally {
      latch.exit();
    }
  };

  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-8 bg-ds-background px-4 py-8">
      <div className="w-full max-w-sm space-y-6 rounded-2xl border border-ds-line bg-ds-surface p-4 shadow-lg sm:p-8">
        <div className="flex flex-col items-center gap-3 text-center">
          <SprintableLogo
            variant="stacked"
            className="text-brand-wordmark dark:text-foreground"
            markClassName="h-14"
            wordmarkClassName="h-5"
          />
          <p className="text-ds-body text-ds-ink-3">{t('subtitle')}</p>
        </div>

        {sessionExpired && <Banner tone="note">{t('sessionExpired')}</Banner>}

        <div className="space-y-3">
          <Input
            type="email"
            placeholder={t('email')}
            aria-label={t('email')}
            autoComplete="email"
            ref={emailRef}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleLogin()}
            disabled={busy}
          />
          <Input
            type="password"
            placeholder={t('password')}
            aria-label={t('password')}
            autoComplete="current-password"
            ref={passwordRef}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleLogin()}
            disabled={busy}
          />
          {showTotp && (
            <Input
              type="text"
              inputMode="numeric"
              maxLength={6}
              placeholder={t('totpPlaceholder')}
              aria-label={t('totpPlaceholder')}
              className="text-center font-mono text-lg tracking-widest lg:text-lg"
              value={totpCode}
              onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              onKeyDown={(e) => e.key === 'Enter' && handleLogin()}
              autoFocus
              disabled={busy}
            />
          )}
          {/* story #2105 1차 — 계정 없는 사람이 제품에서 처음 만나는 화면(들어오는 경로)인데
              role·aria-live가 없어 스크린리더가 실패 사유를 안 읽었다(#2096과 같은 결함클래스).
              handleLogin/handleFirebaseLogin이 재시도 시 setError(null)을 먼저 호출해 이
              단락이 매 시도마다 언마운트→리마운트되므로(토스트의 "나타남"과 동형), 동일한
              실패 사유가 연속으로 떠도 매번 새 DOM 노드로 안착해 안정적으로 낭독된다. */}
          {error && <Banner key={reasonSeq} tone="failed">{error}</Banner>}
          <Button type="button" variant="primary" size="lg" className="w-full" onClick={handleLogin} disabled={busy}>
            {loading ? t('signingIn') : t('signIn')}
          </Button>
          {FIREBASE_AUTH_ENABLED && (
            <Button type="button" variant="secondary" size="lg" className="w-full" onClick={handleFirebaseLogin} disabled={busy}>
              {firebaseLoading ? t('signingIn') : t('firebaseSignIn')}
            </Button>
          )}
        </div>

        {(providers.google || appleOn) && (
          <div className="space-y-3">
            <div className="relative flex items-center">
              <div className="flex-grow border-t border-ds-line" />
              <span className="mx-3 flex-shrink text-ds-small text-ds-ink-3">{t('orContinueWith')}</span>
              <div className="flex-grow border-t border-ds-line" />
            </div>

            {/* story #3118 AC0/AC2 — iOS/macOS 셸에서만 노출(showAppleLogin), Apple HIG
                버튼 규격. 유나 design:changes(2026-08-26) — 고정 bg-black은 다크 카드
                배경에서 엣지가 소실된다(HIG: 어두운 배경엔 흰 버튼 변형 사용) —
                dark:bg-white dark:text-black. 아이콘은 fill="currentColor"로 버튼
                텍스트 색을 그대로 따라가 별도 다크 변형을 안 둬도 자동으로 맞는다.
                유나 비차단 권고 2건도 함께 반영: 구글보다 위(애플 우선 순서)·ko 공식
                카피 "Apple로 계속하기"(messages 참고). */}
            {appleOn && (
              <Button asChild variant="primary" size="lg" className="w-full gap-2 border-transparent bg-black text-white hover:bg-black/90 dark:bg-white dark:text-black dark:hover:bg-white/90">
                <a href={`/auth/login?provider=apple&tos_accepted=true${nextParam ? `&next=${encodeURIComponent(nextParam)}` : ''}`}>
                <svg className="h-5 w-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M16.365 1.43c0 1.14-.493 2.27-1.177 3.08-.744.9-1.99 1.57-2.987 1.57-.12 0-.23-.02-.3-.03-.01-.06-.04-.22-.04-.39 0-1.15.572-2.27 1.206-2.98.804-.94 2.142-1.64 3.248-1.68.03.13.05.28.05.43zm4.565 15.71c-.03.07-.463 1.58-1.518 3.12-.945 1.34-1.94 2.71-3.43 2.71-1.517 0-1.9-.88-3.63-.88-1.698 0-2.302.91-3.696.91-1.377 0-2.313-1.29-3.4-2.83-1.331-1.9-2.377-4.86-2.377-7.62 0-4.51 2.937-6.9 5.826-6.9 1.475 0 2.706.94 3.63.94.88 0 2.256-1 3.938-1 .638 0 2.933.06 4.443 2.23-.116.075-2.657 1.55-2.629 4.62.032 3.71 3.242 4.95 3.276 4.96-.026.075-.51 1.75-.433 1.73z" />
                </svg>
                {t('apple')}
              </a>
              </Button>
            )}

            {providers.google && (
            <Button asChild variant="secondary" size="lg" className="w-full gap-3">
            <a href={`/auth/login?provider=google&tos_accepted=true${nextParam ? `&next=${encodeURIComponent(nextParam)}` : ''}`}>
              <svg className="h-5 w-5" viewBox="0 0 24 24">
                <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4" />
                <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853" />
                <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05" />
                <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335" />
              </svg>
              {t('google')}
            </a>
            </Button>
            )}

            {/* the notice for the button above: continuing with Google (or Apple) on a first visit makes the account and records the terms (tos_accepted=true) — it stays the next sibling of those buttons */}
            <p className="flex flex-wrap items-center justify-center gap-x-1 text-center text-ds-small text-ds-ink-3" data-testid="login-terms-line">
              <span>{t('termsPrefix')}</span>
              <a href="/terms" target="_blank" className="inline-flex touch:min-h-ds-touch touch:min-w-ds-touch items-center justify-center underline hover:text-ds-ink">{t('termsOfService')}</a>
              <span>{t('and')}</span>
              <a href="/privacy" target="_blank" className="inline-flex touch:min-h-ds-touch touch:min-w-ds-touch items-center justify-center underline hover:text-ds-ink">{t('privacyPolicy')}</a>
            </p>

          </div>
        )}

        <p className="flex flex-wrap items-center justify-center gap-x-1 text-center text-ds-body text-ds-ink-3">
          <Link href="/forgot-password" className="inline-flex touch:min-h-ds-touch items-center font-medium text-brand-text hover:text-ds-ink-2">
            {t('forgotPassword')}
          </Link>
        </p>
        <p className="flex flex-wrap items-center justify-center gap-x-1 text-center text-ds-body text-ds-ink-3">
          <span>{t('noAccount')}</span>
          {/* story #3220 — 이 링크가 nextParam을 안 실어 비로그인 초대수락→회원가입 경로에서
              복귀 목적지가 여기서 끊겼다(로그인 페이지 자체는 next를 이미 들고 있었는데
              "회원가입"으로 넘어가는 순간 버려짐). OAuth 버튼들(위)과 동일 패턴으로 전파. */}
          <Link
            href={nextParam ? `/register?next=${encodeURIComponent(nextParam)}` : '/register'}
            className="inline-flex touch:min-h-ds-touch items-center font-medium text-brand-text hover:text-ds-ink-2"
          >
            {t('signUp')}
          </Link>
        </p>
      </div>
      {/* story 4891 (UI-8 U8): what used to stand ABOVE the login card — the Mac app's way in and the web sign-up (one line of links) — now stands under it. Same words, same links.
          The terms sentence is NOT here: the Google button is a sign-up road for a person who has no account (the server writes tos_accepted_at from its click), so the one sentence that tells them
          stays right under that button, inside the card (PO 11-10 21:07Z — «a notice next to the button that records the consent»). */}
      <div className="w-full max-w-sm space-y-3 px-4 empty:hidden" data-testid="login-bottom">
        <MacAppOffer suppressed={Boolean(nextParam) || sessionExpired} />
      </div>
      <LegalFooter />
    </div>
  );
}
