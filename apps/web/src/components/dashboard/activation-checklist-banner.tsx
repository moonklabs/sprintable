'use client';

import { useEmbeddedServer } from '@/components/embedded-server-context';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ChevronDown, ChevronUp, Circle, CircleCheck, Loader2 } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useDashboardContext } from '@/app/dashboard/dashboard-shell';
import { inActivationScope, writeActivationCollapsed, writeActivationHint } from '@/lib/activation-hint';
import { useActivationStatus, type ActivationState } from '@/hooks/use-activation-status';
import { createFirstInstructionConversation } from '@/lib/onboarding/first-instruction';
import { cn } from '@/lib/utils';
import { useFlatHref } from '@/hooks/use-flat-href';
import { withProjectParam } from '@/lib/with-project-param';
import { DEFAULT_NAV_V3_FLAGS, resolveNavV3Destinations } from '@/lib/nav-v3-destinations';

// story #4032(실측 — Lighthouse CI 인증화면 6곳 전부 CLS>0.1, layout-shift-elements 감사
// 상위 기여요소가 6곳 모두 이 배너 바로 아래 그리드였다) — 진짜 원인은 `useActivationStatus`
// 의 `state`가 마운트 직후 항상 `null`로 시작해(hooks/use-activation-status.ts) 이
// 컴포넌트가 그 순간 `null`을 반환, 부모 `<div className="px-3 pt-3 empty:hidden">`가
// 빈 채로 0높이로 접혀 있다가 `useEffect`의 비동기 fetch가 끝나 `state`가 채워지는
// 순간 실 배너가 나타나며 그 아래 전체(모든 페이지 공통 그리드)를 밀어낸다 — 화면마다
// 다른 원인이 아니라 이 배너 하나가 공통 뿌리(6곳 전부에서 거의 동일한 CLS 기여값
// 0.134로 재현). 처방: "아직 모른다"와 "완주해서 필요 없다"를 더 이상 같은 null로
// 뭉치지 않고, 전자는 실 배너와 같은 Alert 박스(테두리·패딩 동일)에 스켈레톤을 채워
// 자리를 미리 잡는다 — 그 자리가 실 콘텐츠와 같은 박스라 나타날 때 높이가 안 바뀐다.
//
// CHANGES-1(PO 지적) — 위 스켈레톤만으로는 "완주했지만 이 브라우저는 모른다"(새 기기·
// 시크릿 창·저장소 삭제) 사용자에게 **없던 흔들림을 새로 만든다**: localStorage 플래그가
// 없어 스켈레톤이 먼저 뜨고, fetch가 완주를 확認하는 순간 스켈레톤째 접힌다(이전엔
// null→null이라 흔들림이 0이었다). 처방: `useDashboardContext().initialActivationComplete`
// (서버가 org 컨텍스트 확定 뒤 이미 조회해 둔 값, dashboard-shell.tsx 참고)를
// `useActivationStatus`에 시드값으로 넘긴다 — true면 클라이언트 fetch 자체를 스킵해
// 스켈레톤도 안 거치고 처음부터 미노출이다. JWT app_metadata 빌더(`_build_app_metadata`,
// org/project 해소 이력 사고가 반복된 자리)에 새 클레임을 얹는 대신 레이아웃의 기존
// 서버조회 패턴(이미 me/memberships/organizations를 이렇게 조회한다)에 1개를 더하는
// 쪽을 골랐다 — 이 카드 목적(CLS 폴리시)에 비해 그 빌더의 블래스트 반경이 과도하다.

/**
 * story #3159(retention·최소층) — 가입 후 남은 activation 단계를 상시 노출(완주 유도).
 * PO 지시(2026-08-27): 완전 소멸은 완주(all_complete) 시만 — 접기(collapse)는 허용하되
 * 접힌 상태에서도 진행률 칩은 남는다(수동 dismiss로 완전히 숨길 순 없음).
 *
 * story #3274 — fetch/skip(COMPLETE_KEY) 로직은 `useActivationStatus()`(hooks/use-
 * activation-status.ts)로 분리했다 — support-widget-launcher.tsx의 온보딩 단계 게이팅과
 * 같은 조회를 공유한다(두 벌 판별자·중복 네트워크 호출 금지, AC①).
 */

// story #4432 — the desktop setup page is itself the checklist's «에이전트 연결하기» step: the banner there would say the same
// thing twice (and at 360 it pushed the setup card half a screen down). Not shown on that page; everywhere else unchanged.
function isHiddenOn(pathname: string | null, placement: ActivationPlacement, dest: { home: string; chats: readonly string[] }): boolean {
  // a comparison, not a link (the flat-link ratchet reads it that way too)
  if (!pathname) return false;
  if (pathname === '/desktop/setup' || pathname.startsWith('/desktop/setup/')) return true;
  // story #4888 (UI-5 home) — the checklist has its place INSIDE the home (a card at the top of its list): the shell's copy steps aside there, and it no longer stands over the chat
  // screens (on a phone it was 24% of the first screen of `/chats`). Every other page keeps the shell's copy exactly as before (UI-8 decides about those).
  if (placement === 'shell') {
    return pathname === dest.home || dest.chats.some((c) => pathname === c || pathname.startsWith(`${c}/`));
  }
  return false;
}

/** story #4888 — where this copy of the checklist stands: `shell` = the band over the page content (the shell mounts it) · `home` = the card inside the home list */
export type ActivationPlacement = 'shell' | 'home';


// story 4780 (AC4) — the checklist finishes, and the person gets to SEE it finish. The last step («첫 지시 보내고 회신 받기») ends in the chat, where the reply comes: when the person is back on a page with this banner,
// it was simply gone — completion was never shown. This browser remembers that it showed an OPEN checklist for the organization (`sprintable_activation_seen_open:<org>`); when the checklist is complete and
// that mark is there, one line says so for DONE_LINE_MS and the mark goes (once). A browser that never showed it open (the server only knows it is complete: a new device, a long-finished account) shows nothing,
// as before. The storage may be refused (private window · blocked): every read and write is guarded and a refused one simply shows nothing.
const SEEN_OPEN_KEY = 'sprintable_activation_seen_open';
// story 4780 (AC4): «seen» = drawn while the tab is VISIBLE. A phone that went to the background or turned its screen off while the reply was coming must not spend the mark (or the line's 10 s) on a line nobody
// could look at: while hidden the mark stays and the clock stops; the line comes (once) when the tab is visible again. The effects look at `document.visibilityState` themselves too: a tab can hide between the render
// that read it and the effect that spends the mark.
const subscribeVisibility = (listen: () => void) => {
  document.addEventListener('visibilitychange', listen);
  return () => document.removeEventListener('visibilitychange', listen);
};
const readVisible = () => document.visibilityState === 'visible';
export const ACTIVATION_DONE_LINE_MS = 10_000;
function readMark(key: string): boolean {
  try { return window.localStorage.getItem(key) === '1'; } catch { return false; }
}
function writeMark(key: string): void {
  try { window.localStorage.setItem(key, '1'); } catch { /* storage refused: the line is simply not shown later */ }
}
function clearMark(key: string): void {
  try { window.localStorage.removeItem(key); } catch { /* nothing to clear */ }
}

/** story 4832: the two steps that are the person's own on the app's own server — what the skeleton is sized by before the server's answer (`applicable_steps`) arrives */
const LOCAL_STEP_KEYS: (keyof ActivationState['steps'])[] = ['agent_connected', 'first_roundtrip'];

export function ActivationChecklistBanner({ placement = 'shell' }: { placement?: ActivationPlacement } = {}) {
  const pathname = usePathname();
  const flatHref = useFlatHref(); // story #4231 — flat 링크 `?p=`
  const t = useTranslations('activation');
  const router = useRouter();
  const {
    projectId, orgId, initialActivationComplete, activationSeedFromHint, activationOrgId, initialActivationCollapsed,
  } = useDashboardContext();
  // the home and the chat screen are named by the one destination module (not typed here): with the v3 flags off they are the home list and `/chats`
  const { navV3Flags } = useDashboardContext();
  const destinations = resolveNavV3Destinations(navV3Flags ?? DEFAULT_NAV_V3_FLAGS);
  // the screen that DRAWS the home list (and its own copy of this card) is the default destination's home — whatever the v3 flags point the rail at; both chat routes keep no band either
  const baseline = resolveNavV3Destinations(DEFAULT_NAV_V3_FLAGS);
  const homeScreen = baseline.today.path;
  const hidden = isHiddenOn(pathname, placement, { home: homeScreen, chats: [baseline.chats.path, destinations.chats.path] });
  // on the home the shell's copy steps aside and the home's own copy is the one that ticks: two copies must not run two refresh loops for one checklist
  const shellCopyBesideHome = placement === 'shell' && pathname === homeScreen;
  // 서버 시드·힌트 시드는 레이아웃이 조회한 org(activationOrgId)의 것 — 지금 org와 다르면(flat 경로·org 전환) 훅이 버리고 이 org를
  // 새로 조회한다(inActivationScope · A의 «완주»가 B 배너를 숨기던 자리).
  const { state, stateOrgId, allComplete } = useActivationStatus(initialActivationComplete, {
    verifyInBackground: activationSeedFromHint, orgId, seedOrgId: activationOrgId, refreshWhileIncomplete: !shellCopyBesideHome, // story #4763: «첫 지시 보내고 회신 받기» ticks itself
  });
  // story #4219 F1 — 받은 결과를 다음 문서 요청의 표시용 힌트로(레이아웃이 체크리스트를 임계 경로에서 기다리지 않게).
  // **결과가 판정된 org로만** 기록한다(PO 리뷰: 예전엔 캐시된 옛 org 결과를 현재 org로 기록해 섞였다).
  // - 클라 결과: stateOrgId(요청 org) · scope_is_requested_org === false면 다른 org 판정이라 안 남김.
  // - 서버 시드: 레이아웃이 조회한 org(activationOrgId = pathOrgId ?? me.org_id)로 — 다음 문서가 같은 식으로 읽는다.
  useEffect(() => {
    if (state && stateOrgId && inActivationScope(stateOrgId, orgId)) {
      if (state.scope_is_requested_org !== false) writeActivationHint(stateOrgId, state.all_complete);
    } else if (!state && initialActivationComplete === true && !activationSeedFromHint && activationOrgId && inActivationScope(activationOrgId, orgId)) {
      writeActivationHint(activationOrgId, true); // 서버가 이번 요청에 확인한 완주(지금 org일 때만)
    }
  }, [state, stateOrgId, orgId, initialActivationComplete, activationSeedFromHint, activationOrgId]);
  // story 4780 (AC4): remember an open checklist was shown (the banner or its chip — not on a page that hides it) · show the finish once. `doneFor` = the organization whose finish line is up: the line
  // is DERIVED from it (the same organization, complete, not hidden), so an organization switch or a page that hides the banner never leaves a stale line; the mark is read and cleared once, and a
  // StrictMode second run of the effect finds the state already set.
  const seenOpenKey = orgId ? `${SEEN_OPEN_KEY}:${orgId}` : null;
  const [doneFor, setDoneFor] = useState<string | null>(null);
  const pageVisible = useSyncExternalStore(subscribeVisibility, readVisible, () => true);
  useEffect(() => {
    if (seenOpenKey && !hidden && pageVisible && readVisible() && state && state.all_complete !== true && state.scope_is_requested_org !== false) writeMark(seenOpenKey);
  }, [seenOpenKey, hidden, pageVisible, state]);
  // «complete» here is complete FOR THIS ORGANIZATION: an answer that judged another organization (`scope_is_requested_org === false`) is not this one's finish (the banner's own scope guard below says the same)
  const completeHere = allComplete && state?.scope_is_requested_org !== false;
  // a «complete» the server's HINT gave (read again in the background) is not yet a finish: only an answer that has come in — or a completion this browser saw itself — spends the mark
  // (the hint counts only for the organization it judged — the status hook applies the same scope to its seed)
  const hintSeedPending = activationSeedFromHint === true && inActivationScope(activationOrgId, orgId);
  const completeConfirmed = completeHere && (state !== null || !hintSeedPending);
  useEffect(() => {
    if (!completeConfirmed || hidden || !pageVisible || !readVisible() || !seenOpenKey || !readMark(seenOpenKey)) return;
    clearMark(seenOpenKey);
    setDoneFor(seenOpenKey);
  }, [completeConfirmed, hidden, pageVisible, seenOpenKey]);
  // the line is for the page and the organization it was set on: leaving either takes it down for good (coming back within the 10 s does not show it again — the mark is already spent)
  // a functional update on purpose: in the same commit the finish effect above may have set the NEW organization's line — a check against the value this render saw would take that one down with the old one's
  useEffect(() => {
    setDoneFor((current) => (current !== null && (hidden || current !== seenOpenKey) ? null : current));
  }, [hidden, seenOpenKey]);
  // the line's own clock runs only while the tab is visible (what was left is kept across a hide)
  // the clock belongs to ONE line (an organization's): a line that replaces another (an organization switch) starts with its own full 10 s, never with what the old one had left
  const doneClock = useRef<{ forOrg: string | null; left: number }>({ forOrg: null, left: ACTIVATION_DONE_LINE_MS });
  useEffect(() => {
    if (!doneFor) { doneClock.current = { forOrg: null, left: ACTIVATION_DONE_LINE_MS }; return; }
    if (doneClock.current.forOrg !== doneFor) doneClock.current = { forOrg: doneFor, left: ACTIVATION_DONE_LINE_MS };
    if (!pageVisible || !readVisible()) return;
    const startedAt = Date.now();
    // the callback checks itself: a tab that hid in the last milliseconds, or a line that is by now another organization's, is not taken down by this timer
    const timer = setTimeout(() => {
      if (!readVisible()) return;
      setDoneFor((current) => (current === doneFor ? null : current));
    }, doneClock.current.left);
    return () => {
      clearTimeout(timer);
      doneClock.current.left = Math.max(0, doneClock.current.left - (Date.now() - startedAt));
    };
  }, [doneFor, pageVisible]);
  const doneLine = doneFor !== null && doneFor === seenOpenKey && completeHere;
  const [navigatingToInstruction, setNavigatingToInstruction] = useState(false);
  const [instructionStartError, setInstructionStartError] = useState(false);
  // story #4219 F1(PO 리뷰 CLS) — 접힘 상태는 서버도 아는 세션 쿠키(lib/activation-hint)가 정본 — 자리 표시(스켈레톤)를 접힌 칩과
  // 같은 크기로 그리려면 서버가 알아야 한다. 서버·클라가 같은 값이라 하이드레이션 차이도 0.
  // 접힘도 org 범위: 사용자가 이 탭에서 토글한 값은 org별로 기억하고, 없으면 서버가 준 초기값(그 org가 지금 org일 때만).
  // org가 바뀌면(router.refresh 전 창 포함) 옛 org 값은 범위 밖이라 자연히 펼침으로.
  const [collapsedByOrg, setCollapsedByOrg] = useState<Record<string, boolean>>({});
  const collapsed = orgId && orgId in collapsedByOrg
    ? collapsedByOrg[orgId] === true
    : inActivationScope(activationOrgId, orgId) && initialActivationCollapsed === true;

  // story #3196 ④ — BE steps는 5개(signed_up 포함)인데 이 목록은 4개만 그려 "4/5 완료"
  // 진행률과 눈에 보이는 항목 수가 안 맞았다(5번째가 뭔지 화면이 말 안 함). signed_up은
  // 이 배너에 도달했다는 사실 자체가 이미 참(비인터랙티브 li로만 — 첫 지시 항목과 달리
  // 딥링크 대상이 없다, 이미 지난 단계).
  // story #4032 — 로딩 스켈레톤(아래)이 이 배열의 길이(5)로 자리를 잡아야 실 콘텐츠가
  // 도착했을 때 행 수가 안 바뀐다 — state 유무와 무관해 가드보다 앞으로 옮겼다(단일
  // 출처, 매직넘버 방지).
  const allStepItems: { key: keyof ActivationState['steps']; label: string }[] = [
    { key: 'signed_up', label: t('stepSignedUp') },
    { key: 'email_verified', label: t('stepEmailVerified') },
    { key: 'org_created', label: t('stepOrgCreated') },
    { key: 'agent_connected', label: t('stepAgentConnected') },
    { key: 'first_roundtrip', label: t('stepFirstRoundtrip') },
  ];
  // story 4832: the app's own server makes the account, its address and its organization itself — only the steps the server counts are drawn (an older server names none: all five).
  // Before the first read the skeleton is sized by the server the page runs on (the layout knows it), so the row count does not change when the answer arrives.
  const embedded = useEmbeddedServer();
  // once the server has answered, its list (or, for a server that sends none, the five its own count is over) decides; the page's own marker only sizes the skeleton before that
  const countedKeys = state ? (state.applicable_steps ?? null) : (embedded ? LOCAL_STEP_KEYS : null);
  const stepItems = countedKeys ? allStepItems.filter((s) => countedKeys.includes(s.key)) : allStepItems;
  // the words of the title, the finish and the chip say «가입» (sign-up) — true only where sign-up is a counted step; where it is not, the local words are used
  const localWords = !!countedKeys && !countedKeys.includes('signed_up');

  if (allComplete) {
    // story 4780 (AC4, phone lap 10-26): the line is drawn on the screen itself — fixed to the viewport, in `document.body`, outside the shell's column. The reply arrives on the conversation screen, where the
    // shell's column (and this banner's place at the top of it) is scrolled out of sight: the line was up for its 10 s above the visible part, the mark was spent, and the person never saw the checklist finish.
    return doneLine && !hidden && typeof document !== 'undefined'
      ? createPortal(
          <div
            className="pointer-events-none fixed inset-x-3 top-[max(0.75rem,env(safe-area-inset-top))] z-50 mx-auto max-w-md"
            data-testid="activation-done-fixed"
          >
            <Alert variant="success" data-testid="activation-done" className="shadow-md">
              <AlertTitle>{t(localWords ? 'doneTitleLocal' : 'doneTitle')}</AlertTitle>
              <AlertDescription>{t(localWords ? 'doneBodyLocal' : 'doneBody')}</AlertDescription>
            </Alert>
          </div>,
          document.body,
        )
      : null;
  }
  if (hidden) return null; // story #4432 — after every hook (hooks order unchanged)
  // story #4032 — "완주해서 필요 없다"(위 allComplete)와 "아직 모른다"(여기, fetch
  // 미완료)를 더 이상 같은 null로 뭉치지 않는다. 실 배너와 같은 Alert 박스에 스켈레톤을
  // 채워 자리를 미리 잡아 두면, fetch가 끝나 실 콘텐츠로 바뀔 때 박스 높이가 그대로라
  // 그 아래(모든 페이지 공통 그리드)가 밀리지 않는다.
  if (!state) {
    // story #4219 F1 — 접어 둔 사용자에겐 접힌 칩과 같은 박스(테두리·패딩·글자 높이)로 자리를 잡는다(펼친 스켈레톤 → 칩으로 줄던
    // 흔들림 0).
    if (collapsed) {
      return (
        // the chip's wrapper keeps 8px of its own on touch (`touch:mb-2`, below): the placeholder keeps the same margin so the chip arriving moves nothing (CLS 0)
        <div className="touch:mb-2">
          <div
            aria-busy="true"
            data-testid="activation-skeleton-collapsed"
            // 접힌 칩(아래 button)과 **같은 className** — 박스가 정의상 같다(CLS 0).
            className="flex w-full items-center justify-between gap-2 rounded-lg border border-border bg-ds-surface-sunk px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
          >
            <Skeleton variant="text" className="h-4 w-40" />
            <Skeleton variant="circle" className="size-3.5 shrink-0" />
          </div>
        </div>
      );
    }
    return (
      <Alert variant="info" className="relative" aria-busy="true" data-testid="activation-skeleton-expanded">
        {/* story #4032 — 높이는 실 텍스트의 line-height에 맞춘다(폭은 CLS에 안 실린다):
            AlertTitle은 leading-5(20px), AlertDescription은 text-xs leading-relaxed
            (~19.5px→h-5로 근사), li 텍스트는 text-sm 기본 line-height(20px, story #3939가
            5행 전부를 이 box로 통일해 둔 것과 동형) — 전부 h-5로 맞추면 실 콘텐츠 교체
            시 박스 높이가 유지된다. */}
        {/* story #4219 F1 — AlertTitle·AlertDescription은 <p>라 그 안의 <div> 스켈레톤을 파서가 밖으로 쪼개 줄 상자가 실 배너와
            달랐다(실측: 스켈레톤 226px vs 배너 221.5px). span 막대 + 폭 0 글자(​)로 실 글자와 같은 줄 상자(20px · 19.5px)를 만든다. */}
        <AlertTitle>
          <span className="flex items-center" data-testid="activation-skeleton-title">
            <Skeleton as="span" variant="text" className="h-3 w-32" />
            {'\u200b'}
          </span>
        </AlertTitle>
        <AlertDescription>
          {/* story #4219 F1(유나 실측) — 예전 `mt-1 h-5`(24px)가 실 설명 줄(text-xs leading-relaxed ≈19.5px)보다 4.5px 커서
              스켈레톤 → 배너에서 줄었다. 폭 0 글자(​)로 실 설명과 같은 줄 상자를 만들고 그 안에 막대를 세워 높이를 정의상 맞춘다. */}
          <span className="flex items-center" data-testid="activation-skeleton-desc">
            <Skeleton as="span" variant="text" className="h-3 w-48" />
            {'\u200b'}
          </span>
        </AlertDescription>
        <ul className="col-start-2 mt-2 space-y-1.5">
          {stepItems.map(({ key }) => (
            <li key={key} className="flex items-center gap-1.5 rounded px-1 py-0.5">
              <Skeleton variant="circle" className="size-3.5 shrink-0" />
              <Skeleton variant="text" className="h-5 w-24" />
            </li>
          ))}
        </ul>
      </Alert>
    );
  }
  // story #3610(3607 잔여) CHANGES-2(유나 확認·PO 채택 2026-09-07) — orgId(계정 기본
  // org, me.org_id)와 비교하던 최초판을 폐기 — BE가 이미 "요청 org(X-Org-Id)==판정
  // org"를 판정해 낸 불리언을 그대로 쓴다(다른 프레임 값 2개를 FE가 다시 맞대지
  // 않는다). false일 때만 숨긴다 — undefined(구 응답 shape, 롤아웃 창)는 기존처럼
  // 렌더 유지(과다 은닉 방지, 3610 최초판과 동일 원칙).
  if (state.scope_is_requested_org === false) return null;

  const toggleCollapse = () => {
    if (!orgId) return;
    const next = !collapsed;
    setCollapsedByOrg((prev) => ({ ...prev, [orgId]: next }));
    writeActivationCollapsed(orgId, next);
  };

  // story #3201(AC2) — "첫 지시…" 항목만 클릭 가능(전 항목 클릭화는 범위 밖·#3196 잔존分
  // 그대로). PO 확定 우선순위: BE first_instruction_conversation_id 있으면 그대로 이동,
  // 없으면 connect-step CTA와 동일한 신규 DM 생성 경로 재사용(제3경로 발명 금지).
  const handleFirstInstructionClick = async () => {
    if (navigatingToInstruction) return;
    if (state?.first_instruction_conversation_id) {
      // story #4231 — 그 대화는 BE가 조직 전체에서 고른다 → 대화 자기 프로젝트(`first_instruction_conversation_project_id`).
      router.push(state.first_instruction_conversation_project_id
        ? withProjectParam(`/chats/${state.first_instruction_conversation_id}`, state.first_instruction_conversation_project_id)
        // 대상-프로젝트: 옛 응답(필드 없음)일 때만 현재 p로 폴백.
        : flatHref(`/chats/${state.first_instruction_conversation_id}`));
      return;
    }
    if (!projectId) return;
    setNavigatingToInstruction(true);
    setInstructionStartError(false);
    try {
      const convId = await createFirstInstructionConversation(projectId);
      // story #3638(유나 §8 별건) — 대화 생성 실패 시 스피너만 멈추고 조용했다(클릭했는데
      // 아무 일도 없었던 것처럼 보임). connect-step.tsx의 같은 호출은 null을 «건너뛰고
      // 진행»으로 의도적으로 쓰지만(범위 밖, 그쪽은 그대로 둠), 이 배너는 그 클릭 자체가
      // 유일한 목적이라 실패를 알려야 한다.
      // story #4231 — 방금 이 프로젝트(projectId)에 만든 대화라 그 프로젝트를 싣는다.
      if (convId) router.push(withProjectParam(`/chats/${convId}`, projectId));
      else setInstructionStartError(true);
    } finally {
      setNavigatingToInstruction(false);
    }
  };

  if (collapsed) {
    return (
      // story #4888 — the visible chip stays 30px tall (AC3 §4-5 «40 이하»; the placeholder above is the SAME box — its className is the chip's, byte for byte, so the two never differ).
      // On touch the PRESS area is 46: the `relative` wrapper (the chip's own box) holds a transparent band (inside the button, so a press on it IS a press on the chip) that reaches 8px above and below it.
      // The band is hidden for a mouse. It must sit on no other pressable — measured on the real browser (dev: elementsFromPoint on the band), see the PR; jsdom has no layout.
      // story 5048 T0 AC4 (PO dev run po-ac4-web4): the band reaches 8px BELOW the chip; what sits right under it (the settings list starts at the chip's bottom edge) is drawn after it and takes those 8px — the press read 30 + 8 = ~38, not 46. On touch the chip keeps those 8px for itself (`touch:mb-2`: the band lies in the margin, over no other pressable).
      <div className="relative touch:mb-2">
        <button
          type="button"
          onClick={toggleCollapse}
          aria-expanded={false}
          aria-label={t('expandAria')}
          data-testid="activation-chip"
          className="flex w-full items-center justify-between gap-2 rounded-lg border border-border bg-ds-surface-sunk px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
        >
          <span>{t(localWords ? 'collapsedChipLocal' : 'collapsedChip', { completed: state.completed, total: state.total })}</span>
          <ChevronDown className="size-ds-icon-sm shrink-0" />
          <span aria-hidden="true" data-testid="activation-chip-hit" className="absolute inset-x-0 -inset-y-2 hidden touch:block" />
        </button>
      </div>
    );
  }

  return (
    <Alert variant="info" className="relative touch:pr-14" data-testid="activation-banner">
      <AlertTitle>{t(localWords ? 'bannerTitleLocal' : 'bannerTitle')}</AlertTitle>
      <AlertDescription>{t('bannerProgress', { completed: state.completed, total: state.total })}</AlertDescription>

      <ul className="col-start-2 mt-2 space-y-1.5">
        {stepItems.map(({ key, label }) => {
          const met = state.steps[key];
          // story #3181 — met 항목은 text-foreground. text-success(#1F9D57 계열색)는 info Alert의
          // blue-soft(#EAEEFF) 배경 위에서 대비 미달(≈2.8:1<4.5·axe color-contrast 신규 위반). #2420
          // 규율(tint 위 계열색 글자는 text-foreground)·완료 여부는 CircleCheck vs Circle 모양이 전달하므로
          // 색 의존을 제거해도 신호 손실 0(색맹 접근성↑). 아이콘도 li 색 상속으로 함께 정리.
          const icon = met ? <CircleCheck className="size-ds-icon-sm shrink-0" /> : <Circle className="size-ds-icon-sm shrink-0" />;
          // story #3201(AC2) — "첫 지시…" 항목만 클릭 가능(해당 대화로 이동). 다른 항목은
          // 기존 그대로 비-인터랙티브 li(스코프 밖, #3196 잔존分).
          if (key === 'first_roundtrip') {
            return (
              <li key={key}>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => void handleFirstInstructionClick()}
                  disabled={navigatingToInstruction || !projectId}
                  className={cn(
                    // story #3907(PO 눈 리뷰, 3901 캡처 그라운딩) — Button의 size="default"
                    // 변형이 min-h-11(44px)·border(형제 <Link>/<li>엔 없음)를 얹어 5번째
                    // 행만 키·아이콘 x좌표가 밀렸다. h-auto/min-w-0만으론 min-h-11이
                    // 오버라이드 안 됨(다른 CSS 속성) — min-h-0·border-0로 명시 상쇄.
                    'h-auto min-h-0 w-full min-w-0 border-0 justify-start gap-1.5 rounded px-1 py-0.5 text-left text-sm font-normal hover:underline disabled:no-underline',
                    // story #3839(critical·2pt, 카디르 QA 2026-09-14 01:18Z) — text-muted-
                    // foreground(ink-3 v3값 #6E6C67)가 이 Alert variant="info"의 blue-soft
                    // (#E7EDF7) 배경 위에서 대비 미달(4.3:1<4.5, axe color-contrast 신규
                    // 위반) — #2420 규율(tint 위 계열색·저대비 글자는 text-foreground) 그대로
                    // 적용. met/unmet 구별은 아이콘 모양(CircleCheck/Circle)이 전달하므로
                    // 색 통일에 따른 의미 손실 0(바로 위 text-success 제거 선례와 동형).
                    'text-foreground',
                  )}
                >
                  {navigatingToInstruction ? <Loader2 className="size-ds-icon-sm shrink-0 animate-spin" /> : icon}
                  <span>{label}</span>
                </Button>
                {instructionStartError ? (
                  <p role="alert" aria-live="assertive" aria-atomic="true" className="px-1 pt-0.5 text-xs text-destructive">
                    {t('firstInstructionStartFailed')}
                  </p>
                ) : null}
              </li>
            );
          }
          // story #3196 ③ 잔존分 — "에이전트 연결하기" 딥링크 부재. 워크포스 목록(#3194가
          // 이미 "연결 안 됨" 배지+연결설정 CTA를 갖춘 그 화면)으로 보낸다 — 아직 특정
          // 에이전트가 없을 수도 있어(연결 대상 자체가 미확定) agent-specific 딥링크
          // (#3194의 /organization/workforce/{id})가 아니라 리스트로(발명 0 — 새 목적지
          // 안 만듦, 기존 화면 재사용).
          if (key === 'agent_connected') {
            return (
              <li key={key}>
                <Link
                  href={flatHref('/organization/workforce')}
                  className={cn(
                    'flex h-auto w-full min-w-0 items-center gap-1.5 rounded px-1 py-0.5 text-left text-sm font-normal hover:underline',
                    // story #3839 — 위 first_roundtrip 분기와 동일 처방(색 통일, 아이콘이 met 전달).
                    'text-foreground',
                  )}
                >
                  {icon}
                  <span>{label}</span>
                </Link>
              </li>
            );
          }
          return (
            // story #3839 — 위 두 분기와 동일 처방(색 통일, 아이콘이 met 전달).
            // story #3939 — 클릭 가능한 두 항목(Link·Button)은 px-1 py-0.5 hit-area를 갖는데
            // 이 비-인터랙티브 항목은 안 가져 아이콘 x가 4px, 행 높이가 어긋났다(3901 캡처·
            // 라이브 실측: 아이콘 left 294 vs 298 · 행 pitch 26/28/30). 같은 box(rounded px-1
            // py-0.5)로 통일해 5항목 아이콘 x·행 pitch를 맞춘다(hover 배경은 인터랙티브 항목만).
            <li key={key} className={cn('flex items-center gap-1.5 rounded px-1 py-0.5 text-sm', 'text-foreground')}>
              {icon}
              <span>{label}</span>
            </li>
          );
        })}
      </ul>

      <Button
        variant="ghost"
        size="icon-sm"
        className="absolute right-2 top-2"
        aria-label={t('collapseAria')}
        aria-expanded={true}
        onClick={toggleCollapse}
      >
        <ChevronUp className="size-ds-icon-md" />
      </Button>
    </Alert>
  );
}
