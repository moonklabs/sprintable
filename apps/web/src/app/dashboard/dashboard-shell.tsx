'use client';

import { EmbeddedServerProvider } from '@/components/embedded-server-context';
import { createContext, Fragment, useContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, startTransition } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  TAB_PROJECT_STORAGE_KEY,
  bumpOrgSyncVersion,
  installProjectHeaderInterceptor,
  resolveEffectiveOrgId,
  resolveEffectiveProjectId,
  setEffectiveProjectId,
  setEffectiveOrgId,
} from '@/lib/project-context-client';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { LAYER } from '@/components/ds/layers';
import { clearReopenMarker, reopenCurrentUrlOnce, retryReopenCurrentUrl } from '@/lib/hard-reload';
import { RouteErrorState } from '@/components/ui/route-error-state';
import { RealtimeProvider } from '@/components/realtime-provider';
import { SessionExpiredDialog } from '@/components/auth/session-expired-dialog';
import { ToastProvider } from '@/components/ui/toast';
import { BottomDock } from '@/components/nav/bottom-dock';
import { AppSidebar } from '@/components/nav/app-sidebar';
import { screenOwnsListColumn } from '@/lib/nav-active';
import { CommandPaletteProvider, useCommandPalette } from '@/components/command-palette/command-palette-context';
import { resolveChatsHref, resolveConnectRulesHref, type NavV3Flags, livePathProject, navProjectSlug } from '@/lib/nav-v3-destinations';
import { MobileTabBar } from '@/components/nav/mobile-tab-bar';
import { KeyboardOpenWatcher } from '@/components/nav/keyboard-open-watcher';
import { TopBar } from '@/components/nav/top-bar';
import { TopBarProvider, useTopBar } from '@/components/nav/top-bar-context';
import { BAR_HIDDEN_ON_PHONE_CLASS, barHiddenOnPhone } from '@/lib/top-bar-phone';
import { useIsBelowLg } from '@/hooks/use-mobile';
import { SidebarProvider, SidebarInset, useSidebar } from '@/components/ui/sidebar';
import { ContextualPanelLayout, useContextualPanelState } from '@/components/ui/contextual-panel-layout';
import { TeamPresencePanel } from '@/components/presence/team-presence-panel';
import { useTeamPresence } from '@/components/presence/use-team-presence';
import { useAgentAuthFailures } from '@/components/presence/use-agent-auth-failures';
import { useChatUnreadTotal } from '@/hooks/use-chat-unread-total';
import { useDepth1Shortcuts } from '@/hooks/use-depth1-shortcuts';
import { useCommandPaletteShortcut } from '@/hooks/use-command-palette-shortcut';
import { ReleaseNotesProvider } from '@/components/release-notes/release-notes-gate';
import { RefreshProvider } from '@/contexts/refresh-context';
import { isPanelPath } from '@/components/desktop-panel/panel-path';
import { TeamPresenceToggleProvider } from '@/components/presence/team-presence-toggle';
import { useShellBandsHeight } from '@/components/nav/shell-bands-height';
import { ActivationChecklistBanner } from '@/components/dashboard/activation-checklist-banner';
import { MovedOrgBanner } from '@/components/dashboard/moved-org-banner';
import { HomeModelProvider } from '@/components/home/home-model-provider';
import { NavRailWithHomeBadge } from '@/components/home/home-nav-rail';
import { useShellListScrollMemory } from '@/hooks/use-shell-list-scroll-memory';
import { OrgHintBanner } from '@/components/nav/org-hint-banner';
import { ReclaimNoticeAlert } from '@/components/auth/reclaim-notice';
import type { OrgSwitcherItem } from '@/components/nav/unified-switcher';
import { withProjectParam } from '@/lib/with-project-param';
import { usePendingProjectTarget } from '@/lib/pending-project-switch';
import { switchOrg } from '@/lib/db/client';

export interface DashboardProjectOption {
  projectId: string;
  projectName: string;
  // story #4217 — 현재 URL `/{ws}/{proj}`를 id로 푸는 키(`/me/memberships` 가산 필드 · 옛 응답이면 없음).
  projectSlug?: string | null;
  orgId?: string | null;
}

interface DashboardContext {
  currentTeamMemberId?: string;
  orgId?: string;
  // story #3674 — 현재 org의 timezone(layout.tsx가 GET /api/v2/organizations 응답에서
  // me.org_id로 찾아 흘려보낸 값, null이면 org에 미설정 — org_time.py의 UTC 폴백과 대칭).
  // 소비부는 calendar/page.tsx(resolveDisplayTimezone 인자)가 최초.
  orgTimezone?: string | null;
  projectId?: string;
  projectName?: string;
  // story a539c649 S2: 현재 project 의 slug(사이드바/⌘K 가 /{ws}/{proj}/docs 직접 path 를
  // 만드는 데만 사용 — /me/memberships 는 slug 를 안 실어보내 여기 단건 조회로 보강했다).
  currentProjectSlug?: string;
  // story #4217 — 현재 URL의 프로젝트를 못 풀어 전체 이동 대기·오류 상태. 탭바가 그 경로를 활성으로 표시하지 않게.
  projectPathUnresolved?: boolean;
  userName?: string;
  role?: string;
  // story #2103 — BE가 여러 write action을 "휴먼 멤버만 가능"으로 명시 거부한다(게이트/HITL
  // 승인·거부, 각종 삭제 등). URL과 무관한 순수 계정 속성이라 #2093의 pathOrgId류와 달리
  // 별도 override가 필요 없다 — 항상 서버 me.type 그대로.
  currentMemberType?: 'human' | 'agent';
  projectMemberships: DashboardProjectOption[];
  // story 4891 — the server's request for the person's projects FAILED (network · 5xx): `projectMemberships` is `[]` then, and that must not read as «no project» (the Add-agent pane would tell a person
  // who has projects that they have none). Optional like the other layout-only values.
  projectMembershipsFailed?: boolean;
  orgMemberships: OrgSwitcherItem[];
  // story #2587 AC3 — 「진짜 권한없음 403」을 정직하게 끝내려면 소비 화면이 "org-sync가
  // 아직 이 경로에 대해 성립할 여지가 있는가"를 알아야 한다(있으면 403이 stale일 수 있어
  // 로딩 유지가 맞고, 없으면 403은 진짜다). pathOrgId가 없거나(flat 라우트) 이미
  // actualTokenOrgId와 같으면(재발급이 발화조차 안 함, 아래 switch-org effect의 조기
  // return 조건과 정확히 대칭) org-sync는 이 경로에 대해 아무 것도 안 한다 — false.
  // ⛔optional — DashboardShellProps가 이 interface를 extends해 필수면 서버 레이아웃이
  // 이걸 prop으로 넘겨야 하는 것처럼 보인다. 실제로는 DashboardShell 내부에서만 계산해
  // Provider value에 싣는 값이라 외부 prop 계약에선 없어도 된다.
  orgSyncPending?: boolean;
  // story #3759 — 우하단 dock 컬럼(components/nav/bottom-dock.tsx)이 소유한 「배너 슬롯」
  // DOM 노드. kanban-board.tsx 같은 먼 후손이 자기 저장오류 배너를 이 노드로 포털해 넣는다
  // (같은 열의 toast/런처와 같은 fixed 좌표를 공유 — 각자 fixed 계산 0). 부모(BottomDock)가
  // 자식(kanban-board)보다 먼저 마운트돼 커밋 단계에서 ref가 먼저 채워지므로 실사용 중엔
  // 항상 채워져 있다 — null은 "포털 대상 아직 없음"(마운트 레이스의 짧은 순간)뿐이고, 그
  // 순간엔 소비부가 배너 렌더를 건너뛴다(크래시 대신 그 프레임만 안 보임, 다음 렌더에 채워짐).
  bottomDockBannerSlot?: HTMLDivElement | null;
  setBottomDockBannerSlot?: (el: HTMLDivElement | null) => void;
  // story #4032(CLS 처방 CHANGES-1, PO 지적) — activation 완주 플래그가 client storage
  // (localStorage)에만 있으면 새 기기·시크릿 창·저장소 삭제 사용자는 "이미 완주"를 서버가
  // 첫 페인트에 못 읽어(authenticated)/layout.tsx가 서버에서 이미 아는 값(/api/v2/activation/
  // checklist, org 컨텍스트 확정 뒤 1회 조회)을 여기로 흘려보낸다. true면 클라이언트가
  // fetch 자체를 안 타 로딩 스켈레톤도 안 거친다(그 경로가 있어야 할 이유가 없으므로) —
  // 이걸로 처음 CHANGES에서 놓친 "완주자의 새 브라우저 첫 로드가 스켈레톤→접힘으로
  // 새 흔들림을 만드는" 결함을 닫는다. undefined(조회 실패 등)면 기존처럼 클라이언트가
  // 알아낸다(안전한 폴백, 과다신뢰 없음).
  initialActivationComplete?: boolean;
  // story #4219 F1 — 위 true가 서버 확인이 아니라 표시용 힌트 쿠키에서 왔다(배너가 임계 경로 밖에서 한 번 다시 확인).
  activationSeedFromHint?: boolean;
  // story #4219 F1 — 서버가 체크리스트를 조회한 org(pathOrgId ?? me.org_id) · 배너 접힘(세션 쿠키) 초기값.
  activationOrgId?: string;
  initialActivationCollapsed?: boolean;
  // story #4017 — v3 플래그 3개를 context에도 노출한다(그동안은 AppSidebar/MobileTabBar
  // 같은 prop 수신처에만 갔다). content/page.tsx류 임의 후손 client 컴포넌트가 본문
  // CTA 주소(/chats·/org-briefing·/organization/channels 등)를 목적지 모듈로 치환하려면
  // process.env를 못 읽는 client 컴포넌트 입장에서 이 context가 유일한 경로다.
  navV3Flags?: NavV3Flags;
  // story #4231 다음 조각(래칫 맹점 ①) — 이 값을 준 것이 DashboardShell인가(셸 밖 화면 · /today · (v3)/chat · /connect-rules는 기본값 = 없음).
  // useFlatHref가 셸 밖에서만 탭 프로젝트(URL ?p= · sessionStorage)를 읽는 판정용.
  inShell?: boolean;
}

// exported for the #4397 harness (the real context around the org hint banner; mocking this module cannot reach the banner,
// which this module imports itself)
export const DashboardCtx = createContext<DashboardContext>({
  projectMemberships: [], orgMemberships: [], orgSyncPending: false,
  bottomDockBannerSlot: null, setBottomDockBannerSlot: () => {},
});

export function useDashboardContext() {
  return useContext(DashboardCtx);
}

// story #4017(PO 확定 2026-09-17) — 본문 CTA(not-found·recruiter-client·content 목록류)
// 여러 곳이 각자 목적지 계산을 반복하지 않게 얇은 래퍼로 — 실 로직(순수 함수, 단위테스트
// 대상)은 nav-v3-destinations.ts의 resolveChatsHref/resolveConnectRulesHref.
export function useChatsHref(): string {
  // story #4231 3차 — 앱 안 CTA의 대화 목적지(flat)는 현재 프로젝트를 싣는다(useConnectRulesHref와 같은 방식 · 순환 import 회피).
  const ctx = useDashboardContext();
  const pending = usePendingProjectTarget();
  return withProjectParam(resolveChatsHref(ctx.navV3Flags), pending ?? ctx.projectId);
}

export function useConnectRulesHref(legacyFallback: string): string {
  // story #4231 3차 — 목적지(flat)에 현재 프로젝트(`?p=`)를 싣는다(useFlatHref와 같은 목표: 전환 대기 중 목표 → 컨텍스트 프로젝트).
  // useFlatHref를 여기서 부르면 use-flat-href ↔ dashboard-shell 순환 import라 lib 순수 함수를 직접 쓴다.
  const ctx = useDashboardContext();
  const pending = usePendingProjectTarget();
  return withProjectParam(resolveConnectRulesHref(ctx.navV3Flags, legacyFallback), pending ?? ctx.projectId);
}

interface DashboardShellProps extends DashboardContext {
  // story #2093 — proxy.ts가 `[ws]/[proj]` 경로를 서버측에서 resolve한 결과(x-resolved-*
  // 헤더 유래). 계정 상태(orgId/projectId, 위 DashboardContext 필드)는 "다음에 어디로 갈지"의
  // 기본값이고, 이 둘은 "지금 이 URL이 실제로 가리키는 것"이다 — 화면 표시(top-bar 칩 등)는
  // 이 값을 우선한다. 경로 세그먼트가 없는 flat 라우트(/glance 등)에선 undefined.
  pathOrgId?: string;
  pathProjectId?: string;
  // story #4217 — 서버가 pathProjectId를 해석한 요청 경로(x-pathname). 클라이언트 이동은 이 값을 안 바꾼다(공유 레이아웃).
  serverResolvedPath?: string;
  // story #2545(카디르 라이브 재QA) — JWT `app_metadata.org_id` 클레임을 직접 읽은 값
  // (getServerSession, 신규 fetch 0). #2544가 "top-level org_id"라 부른 바로 그 필드
  // (backend/app/dependencies/auth.py의 `jwt_org_id = auth.claims.get("app_metadata",
  // {}).get("org_id")`와 동일 — "top-level"은 app_metadata 안에서 org_id가 최상위라는
  // 뜻이지 JWT payload 자체의 최상위 필드라는 뜻이 아니다). `orgId`(=me?.org_id)는 실제로는
  // 주로 `app_metadata.project_id` 클레임으로 찾은 TeamMember 행의 org라 두 클레임이
  // 부분적으로 stale하면(org_id는 reset·project_id는 옛 org 그대로) `orgId`와 갈릴 수 있다 — 아래
  // 자동 switch-org effect의 불일치 판정은 이 값을 우선한다(없으면 `orgId`로 폴백).
  jwtOrgId?: string;
  /** story 4832 — the page is served by the desktop app's own (embedded) server: the layout reads it from the server's env, the shell provides it to `useEmbeddedServer()` */
  embedded?: boolean;
  children: React.ReactNode;
}

// story #1958(P2-S2) 유나 노트⑶: 768~1023(태블릿, lg 미만)은 모바일 IA를 유지하되 콘텐츠만
// 640 중앙폭으로 밀도 조정(시안 511bc035 v2 "태블릿 세로 768" 프레임 — `.tablet .content{max-width:640px}`).
// 2단 그리드 미도입 — 4탭 루트(지금·결재함·채팅·전체)에만 적용, /board 등 기존 데스크톱 페이지는 제외.
const TAB_ROOT_PREFIXES = ['/glance', '/inbox', '/chats', '/more'];

function isTabRootPage(pathname: string): boolean {
  return TAB_ROOT_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

// story #2078(E-ARCH 0단계) 결함수정 — AppSidebar/ScrollShell이 필요로 하는 chatUnreadTotal을
// 예전엔 DashboardShell 함수 바디 최상단(<RealtimeProvider> JSX 인스턴스화 *이전*)에서
// useChatUnreadTotal()로 계산했다. 그 훅이 내부에서 useChatSse → useSseMultiplexerContext()를
// 부르는데, React Context는 실제 렌더 트리상 Provider의 자식에게만 전파된다 — 이 호출은
// Provider의 형제/조상 위치에서 실행되므로 mux가 항상 null이 되어, 플래그 값과 무관하게
// 이 경로만 영구히 독립 EventSource 폴백을 탔다(민군 실측: 탭당 2연결, 그중 하나가 이 경로).
// AppSidebar·ScrollShell은 이미 <RealtimeProvider> 자식이므로, 이 래퍼를 그 안에 두고
// 훅 호출도 함께 옮기면 mux 컨텍스트를 정상적으로 받는다(chat-list-view.tsx·chat-view.tsx의
// useChatSse 호출과 동일한 위치 조건이 된다).
function ShellBody({
  currentTeamMemberId, tabletCentered, orgId, orgMemberships, projectId, projectMemberships,
  currentProjectSlug, userName, navV3Flags, children,
}: {
  currentTeamMemberId?: string;
  tabletCentered: boolean;
  orgId?: string;
  orgMemberships: OrgSwitcherItem[];
  projectId?: string;
  projectMemberships: DashboardProjectOption[];
  currentProjectSlug?: string;
  userName?: string;
  navV3Flags?: NavV3Flags;
  children: React.ReactNode;
}) {
  const chatUnreadTotal = useChatUnreadTotal(currentTeamMemberId);
  // story #4885 (B 셸) — 막대 · 목록 · 상세: 막대(NavRail)는 목록 칸(AppSidebar) 왼쪽에 서고, 둘 다 같은 nav-config를 읽는다.
  // 막대의 slug · 팔레트는 AppSidebar와 같은 출처. 「홈」 배지 숫자는 홈 모델(components/home)의 한 숫자 — 홈 본문이 그리는 것과 같은 모델에서 읽는다(story #4888).
  const railOrgSlug = orgMemberships.find((o) => o.orgId === orgId)?.orgSlug;
  const { setOpen: setPaletteOpen } = useCommandPalette();
  const { open: listColumnOpen, toggleSidebar } = useSidebar();
  useCommandPaletteShortcut(); // story 5032 (PO 11-27) — ⌘K opens the palette (the binding used to be inside AppSidebar)
  useDepth1Shortcuts(); // story 5031 (C1 step 3) — ⌘1–⌘4 open the four places (the icon bar's titles name the keys)
  const openPalette = useCallback(() => setPaletteOpen(true), [setPaletteOpen]);
  return (
    // story #4888 — the navigation bar's «홈» badge and the home screen read ONE model (the number of rows in «내 손이 필요해요»)
    <HomeModelProvider viewerMemberId={currentTeamMemberId ?? null} projectId={projectId} orgId={orgId}>
      <NavRailWithHomeBadge
        orgSlug={railOrgSlug}
        projectSlug={currentProjectSlug}
        account={{ orgId, orgMemberships, projectId, projectMemberships, userName }}
        navV3Flags={navV3Flags}
        chatUnreadTotal={chatUnreadTotal}
        onOpenPalette={openPalette}
        listColumn={{ open: listColumnOpen, onToggle: toggleSidebar }}
      />
      <AppSidebar
        projectId={projectId}
        currentProjectSlug={currentProjectSlug}
        projectMemberships={projectMemberships}
        orgId={orgId}
        orgMemberships={orgMemberships}
        userName={userName}
        chatUnreadTotal={chatUnreadTotal}
        navV3Flags={navV3Flags}
      />
      <ScrollShell
        tabletCentered={tabletCentered}
        chatUnreadTotal={chatUnreadTotal}
        orgId={orgId}
        orgMemberships={orgMemberships}
        projectId={projectId}
        projectMemberships={projectMemberships}
        navV3Flags={navV3Flags}
      >
        {children}
      </ScrollShell>
    </HomeModelProvider>
  );
}

function ScrollShell({
  tabletCentered, chatUnreadTotal, orgId, orgMemberships, projectId, projectMemberships, navV3Flags, children,
}: {
  tabletCentered: boolean;
  chatUnreadTotal: number;
  orgId?: string;
  orgMemberships: OrgSwitcherItem[];
  projectId?: string;
  projectMemberships: DashboardProjectOption[];
  navV3Flags?: NavV3Flags;
  children: React.ReactNode;
}) {
  const { setScrollContainer, scrollContainer } = useTopBar();
  const bandsRef = useRef<HTMLDivElement>(null);
  useShellBandsHeight(bandsRef);
  const setRef = useCallback((el: HTMLDivElement | null) => {
    setScrollContainer(el);
  }, [setScrollContainer]);
  // story 4853 — a chat room scrolls this column down; coming back, the list must be where it was left (not scrolled down by the onboarding box's height)
  useShellListScrollMemory(scrollContainer, usePathname());
  // story 5031 (5a follow-up): a phone's settings has no bar (as before); lg up every screen has it
  const phoneNoBar = barHiddenOnPhone(usePathname());
  const isBelowLg = useIsBelowLg();
  const t = useTranslations('presence');
  // 2505d27d: 상시 팀 presence 패널 — 2xl=inline right-rail / <2xl=drawer. storageKey로 open 영속.
  const panel = useContextualPanelState({ storageKey: 'team-presence', defaultOpen: true });
  // R2(da9d1781): presence SSE event-driven(3s 폴 제거). member_id 로 event-stream 구독.
  const { currentTeamMemberId, userName } = useDashboardContext();
  const items = useTeamPresence(true, orgId); // story 5031 — the shell's organization: a switch asks again (the badge is outside the page body's key)
  const workingCount = items.filter((i) => i.working).length;
  // story #2852(2836 FE 조각) — presence 패널은 전역 상시 마운트라 「인증 실패」 뱃지 원자료도
  // 여기서 함께 폴한다(org-briefing 진입과 무관하게 늘 최신).
  // story #4171(E-MOBILE-SPEED) — 뱃지는 패널 안에만 뜬다. 패널이 닫혀 있으면(<2xl 첫 화면의
  // 닫힌 drawer) my-actions를 부르지 않고, 열리는 순간 곧바로 불러 60초 폴을 시작한다.
  const panelVisible = panel.inlinePanelOpen || panel.drawerOpen;
  const authFailureByMember = useAgentAuthFailures(panelVisible);

  return (
    <ReleaseNotesProvider userId={currentTeamMemberId}>
    <TeamPresenceToggleProvider value={{ toggle: panel.togglePanel, workingCount, open: panelVisible }}>
    <SidebarInset className={cn('relative flex flex-col overflow-hidden', LAYER.page)}>
      <div ref={setRef} className="flex flex-1 min-h-0 flex-col overflow-y-auto pb-[var(--shell-launcher-clear,0px)]">
        {/* story 5031 (C1 step 5a · PO 11-27): every screen of the shell has the bar from lg up — /settings too. A PHONE's settings keeps no bar (PO follow-up): hidden by class until the width is known, then not mounted. */}
        {phoneNoBar && isBelowLg ? null : (
          <TopBar
            className={phoneNoBar ? BAR_HIDDEN_ON_PHONE_CLASS : undefined}
            orgId={orgId}
            orgMemberships={orgMemberships}
            projectId={projectId}
            projectMemberships={projectMemberships}
            userName={userName}
          />
        )}
        {/* 4913 셸 — 띠 셋을 한 칸에 담아 높이를 잰다(useShellBandsHeight → --shell-bands-h → --shell-chrome-h). 칸 자체는 모양이 없다: 띠마다 `empty:hidden`이라 다 비면 높이 0. */}
        <div ref={bandsRef} data-shell-bands>
        {/* story 5225 — first: nothing written on this server is kept any more */}
        <div className="px-3 pt-3 empty:hidden">
          <MovedOrgBanner />
        </div>
        <div className="px-3 pt-3 empty:hidden">
          <ActivationChecklistBanner />
        </div>
        {/* story #4397 — a notification of another of the person's orgs: offer the switch (never automatic). */}
        <div className="px-3 pt-3 empty:hidden">
          <OrgHintBanner />
        </div>
        {/* story 4725 decision 2 — once: what was cut when this account's mailbox was proved (the server holds the mark; it is gone after [닫기]) */}
        <div className="px-3 pt-3 empty:hidden">
          <ReclaimNoticeAlert />
        </div>
        </div>
        {/* story #4130(PO 라이브 실측, 2026-09-21 23:23~23:31Z) — 이 아래 `min-h-0`를 뺐다.
            바깥 스크롤러(위 :199 `overflow-y-auto`) 「안」에서 다시 `min-h-0`+`flex-1`을 쓰면
            이 그리드/콘텐츠 열이 뷰포트 남은 높이에 캡돼(scrollHeight가 박스 높이를 넘쳐도
            박스 자체는 안 자란다) 그 안의 `position: sticky` 요소가 포함 블록을 벗어날 자리가
            없어진다 — #4121 게이트 상세 액션 열이 `position: sticky`·`top: 48px`까지는
            정상 계산되면서도(story #4125가 고침) 스크롤에 전혀 안 움직인 2차 근본원인이
            이것이었다(라이브 실측: 컨테이너 박스 496px·scrollHeight 1422px). `min-h-0`+
            `flex-1`은 "이 박스 자신이 내부 스크롤러가 되는" 패턴인데 여기는 이미 바깥
            스크롤러 안이므로 열이 내용 높이로 그냥 자라야 한다(flex-1 기본 min-height:auto로
            충분). 2xl 인라인 프레즌스 패널의 `2xl:sticky 2xl:top-0`(위 renderPanel)은 그리드
            행이 이제 내용 높이로 자라면서 오히려 정상 동작한다(실측 확認).
            story #4131(유나 design-pass 조건, 2026-09-22) — 이 패널의 `2xl:h-svh`도 같은
            문제였다: 뷰포트 전체 높이를 잡지만 실제로 sticky top:0에서 보이는 영역은 TopBar
            (h-12) 몫만큼 작다 — 하단이 48px 초과해 넘쳤다. `--shell-chrome-h`(story #4131
            SSOT, TopBar 표시 여부+모바일 탭바를 CSS만으로 합성)로 교체해 해소한다. */}
        <ContextualPanelLayout
          renderPanel={({ mode, closePanel }) => (
            <div className={mode === 'inline' ? '2xl:sticky 2xl:top-0 2xl:h-[calc(100svh-var(--shell-chrome-h))] 2xl:p-2' : 'h-full'}>
              <TeamPresencePanel
                items={items}
                authFailureByMember={authFailureByMember}
                onClose={mode === 'inline' ? () => panel.setInlinePanelOpen(false) : closePanel}
              />
            </div>
          )}
          inlinePanelOpen={panel.inlinePanelOpen}
          drawerOpen={panel.drawerOpen}
          onDrawerOpenChange={panel.setDrawerOpen}
          drawerAriaLabel={t('panelTitle')}
          drawerSide="right"
          drawerWidthClassName="w-[min(92vw,24rem)]"
          className="flex-1"
          inlineColumnsClassName="2xl:grid-cols-[minmax(0,1fr)_320px]"
          panelClassName="2xl:col-start-2 2xl:row-start-1"
          contentClassName={cn(
            'flex min-w-0 flex-col 2xl:col-start-1 2xl:row-start-1',
            tabletCentered && 'min-[768px]:mx-auto min-[768px]:w-full min-[768px]:max-w-160 lg:max-w-none lg:mx-0',
          )}
        >
          {children}
        </ContextualPanelLayout>
      </div>
      {/* story #1958(P2-S2): <1024(lg 미만) 전용 하단 탭바 — SidebarInset의 flex-col 안에서
          scroll 컨테이너의 형제(자식 아님)로 둬야 콘텐츠가 스크롤돼도 탭바가 자기 flex row를
          유지한다(position:fixed 오버레이+패딩 보정 불요 — 시안 511bc035의 flex 레이아웃과 동형). */}
      <MobileTabBar chatUnreadTotal={chatUnreadTotal} navV3Flags={navV3Flags} />
    </SidebarInset>
    </TeamPresenceToggleProvider>
    </ReleaseNotesProvider>
  );
}

/**
 * R2 프로젝트 컨텍스트 SSOT — URL `?p=` 를 탭별 선택 프로젝트의 source of truth 로 삼는다.
 * effective = `?p=`(accessible) → sessionStorage backstop → 서버 prop(쿠키 유래). 모든
 * `useDashboardContext().projectId` 소비부가 이 값으로 자동 URL-aware 가 된다. fetch 인터셉터가
 * 같은 값을 `X-Project-Id` 헤더로 실어 mutation 을 탭의 URL 프로젝트에 바인딩(BE 가 멤버십 검증).
 */
// exported for the #4397 harness (org hint banner + this `?p=` normalization, both replacing the same address)
export function useProjectSsot(
  serverProjectId: string | undefined,
  memberships: DashboardProjectOption[],
  pathProjectId: string | undefined,
  // story #4217 — 경로 프로젝트를 못 풀어 전체 문서 이동을 기다리는 중이면 확정 보류(undefined · `?p=`·탭 저장 안 씀).
  suspended = false,
): string | undefined {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const urlProjectId = searchParams.get('p');

  const accessibleIds = useMemo(() => new Set(memberships.map((m) => m.projectId)), [memberships]);

  // 라이브 재현(2026-07-11, React fiber 실측) — sessionStorage(브라우저 전용)는 `typeof window`
  // 가드로만 갈리면 SSR(undefined→skip)과 첫 클라이언트 렌더(defined→읽음) 사이에서
  // effectiveProjectId 값이 바뀔 수 있다. 그 값이 서버 렌더 결과와 다르면 하이드레이션 직후
  // useEffect가 즉시 다른 URL로 replace를 걸어 자식(GlanceBoard 등) subtree를 다시 흔든다.
  // hydrated로 한 틱 미뤄 첫 렌더(서버+첫 클라이언트 둘 다)를 항상 동일하게 만들면 이 잦은
  // 재-replace 근원 하나가 사라진다 — router.replace 자체(2번째 소스)는 여전히 필요하면 실행(story #4226부터 flat 경로의 드문 진입만).
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => { startTransition(() => setHydrated(true)); }, []);

  // story #2093 — pathProjectId(경로 `[ws]/[proj]` 서버측 resolve 결과)가 최우선. `?p=`는
  // 경로 세그먼트가 없는 flat 라우트에서만 실질적인 SSOT로 남는다(project-context-client.ts 참고).
  const effectiveProjectId = suspended ? undefined : resolveEffectiveProjectId(urlProjectId, serverProjectId, accessibleIds, hydrated, pathProjectId);

  // ref 동기화 + 인터셉터 설치를 **렌더 단계**에서 — effect(자식→부모 순)에 두면 부모(DashboardShell)
  // 설치 effect 가 자식(app-sidebar·use-team-presence·kanban-board) 초기 fetch *후* 실행돼 첫 로드
  // fetch 가 X-Project-Id 없이 나간다(첫 페이지 무력화 RC). 부모 render 는 자식 render·effect 보다
  // 먼저 실행되므로 여기서 설치하면 첫 자식 fetch 전에 패치 완료. 멱등 guard + SSR 가드라 render 호출 안전.
  setEffectiveProjectId(effectiveProjectId);
  installProjectHeaderInterceptor();

  // 탭별 backstop 영속 + URL 정규화(`?p=` 누락/불일치 시 effective 로 replace → 링크 드롭에도 stale 방지).
  // story #4226(E-MOBILE-SPEED) — `?p=`는 이 셸(클라)만 읽는다(서버 컴포넌트·proxy 소비 0). 그런데 router.replace는 현재 페이지 RSC를
  // 다시 받아 왔다: 착지마다 같은 페이지 RSC 1건 + 라우터 트리가 바뀌어 탭·링크 프리패치 한 바퀴 더, 탭 이동마다 같은 ms에 RSC 2건
  // (로컬 prod 빌드 · 요청별 history/헤더 실측). PO 판단(까디르 QA 2회 뒤) — 주소를 Next 몰래 고치지 않는다:
  // - scoped 경로(`/{ws}/{proj}/…` · pathProjectId 있음): 경로가 프로젝트 SSOT라 `?p=`를 읽는 곳이 없다
  //   (resolveEffectiveProjectId가 pathProjectId를 먼저 반환) → 쓰지 않는다. 착지 RSC 1→0은 이걸로.
  // - flat 탭(결재·대화·더보기 등)은 탭바 링크가 처음부터 `?p={effective}`를 싣고 간다(mobile-tab-bar) → 착지 때 정규화 조건이
  //   안 생긴다. 그 밖의 flat 진입은 여기서 router.replace — develop과 같은 성질이다(Next가 아는 이동이라 refresh 뒤에도 `?p=`가
  //   남지만, 대기 중인 다른 이동을 버릴 수 있다). 링크가 `?p=`를 싣게 해서 이 경로 자체를 줄이는 것이 처방이다.
  useEffect(() => {
    if (!effectiveProjectId || typeof window === 'undefined') return;
    window.sessionStorage.setItem(TAB_PROJECT_STORAGE_KEY, effectiveProjectId);
    if (pathProjectId || urlProjectId === effectiveProjectId) return;
    const sp = new URLSearchParams(Array.from(searchParams.entries()));
    sp.set('p', effectiveProjectId);
    // story 4504: keep the address `#` — a page that reads its values from there (the desktop setup's `#code=…`, put in by the app
    // in the same document) would otherwise lose them when this replace lands before the page's `hashchange` handler runs.
    router.replace(`${pathname}?${sp.toString()}${window.location.hash}`);
  }, [effectiveProjectId, urlProjectId, pathProjectId, pathname, searchParams, router]);

  return effectiveProjectId;
}

export function DashboardShell({
  currentTeamMemberId,
  orgId,
  orgTimezone,
  projectId,
  projectName,
  currentProjectSlug,
  userName,
  role,
  currentMemberType,
  projectMemberships,
  projectMembershipsFailed,
  orgMemberships,
  pathOrgId,
  pathProjectId,
  serverResolvedPath,
  jwtOrgId,
  navV3Flags,
  initialActivationComplete,
  activationSeedFromHint,
  activationOrgId,
  initialActivationCollapsed,
  embedded = false,
  children,
}: DashboardShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const tabletCentered = isTabRootPage(pathname);

  // ⚠️카디르 라이브 재QA(2026-08-10, qa:changes) — 세션의 "현재 org" 정본은 `orgId`(me?.org_id)가
  // 아니라 `jwtOrgId`다. `orgId`는 실제로는 대개 `app_metadata.project_id` 클레임으로 찾은
  // TeamMember 행의 org라 `app_metadata.org_id` 클레임(=jwtOrgId)과 다른 신호다 — 부분-stale
  // JWT(org_id는 reset됐는데 project_id는 옛 org를 여전히 가리키는 경우) 라이브 재현에서
  // orgId가 pathOrgId와 "우연히" 같아져 아래 org-sync effect가 조기 return했다. jwtOrgId
  // (getServerSession이 jwtVerify 직후 읽어둔 그 클레임)를 우선하고, 그 클레임이 없는
  // 인증경로(Firebase 세션 — db/server.ts 참고)에서만 orgId(project-chain 파생)로 폴백한다.
  const actualTokenOrgId = jwtOrgId ?? orgId;
  // story #2093 — 경로(`[ws]/[proj]`) resolve 결과가 최우선(화면이 실제로 그리는 것의 정본).
  // story #2873 — flat 라우트(pathOrgId 없음)의 계정 상태 폴백도 project-chain 파생값
  // (orgId)이 아니라 jwtOrgId(위 actualTokenOrgId와 동일 우선순위 — resolveEffectiveOrgId
  // 참고)를 쓴다. 0-프로젝트 org로 전환하면 switch-org가 CURRENT_PROJECT_COOKIE를 지워(그
  // org엔 앵커할 project가 없어) project-chain 파생값(orgId)이 새 org로 영영 못 넘어가는데도,
  // 새로 발급된 JWT의 org_id 클레임 자체는 정확히 갱신되어 있었다(BE 실측 확認, 디디군) —
  // 그런데 flat 라우트는 org-sync effect(아래)가 pathOrgId 부재로 조기 return해 그 정본을 못
  // 쓰고 orgId로만 폴백하다 보니, X-Org-Id 헤더가 전환 前 org에 갇혀 "새 프로젝트" 같은
  // 요청이 조용히 옛 org로 갔다(라이브 재현: SK Leak Test로 전환 후 생성한 프로젝트가
  // 뭉클랩에 떨어짐). resolveEffectiveOrgId를 쓰면 flat 라우트든 아니든 X-Org-Id가 항상
  // 실제 세션 org를 정확히 반영한다.
  const effectiveOrgId = resolveEffectiveOrgId(pathOrgId, jwtOrgId, orgId);
  // story #2497 — 인터셉터가 X-Project-Id 옆에 X-Org-Id도 함께 실어야 하는 자리(fire #2486
  // 근본원인: 멀티-org 유저의 stale JWT org가 탭의 실제 org와 달라 has_project_access가
  // 엉뚱한 org로 검증됨). setEffectiveProjectId와 동일하게 렌더 단계에서 동기화 —
  // 인터셉터 설치(useProjectSsot 내부)보다 먼저 ref가 채워져 있어야 첫 자식 fetch도 커버된다.
  setEffectiveOrgId(effectiveOrgId);

  // story #2545 — pathOrgId(URL이 그리는 org)가 실제 토큰의 org와 다르면 displayOrg는 이미
  // pathOrgId로 "현재 조직"처럼 보이는데(바로 위 effectiveOrgId), 그건 X-Org-Id **헤더
  // 오버라이드**일 뿐 실제 토큰은 여전히 다른 org일 수 있다. #2544 grounding(dev Cloud Run
  // 로그 실측)이 보인 대로 이 헤더 경로는 컴포넌트별 마운트 타이밍에 따라 레이스가 나
  // 간헐적으로 403이 난다. 근본: 헤더로 매 요청 우회하는 대신, 불일치를 발견하는 즉시 실제
  // 토큰을 pathOrgId로 재발급해 그 뒤 모든 요청(헤더 有無 무관)이 처음부터 맞게 만든다 —
  // AC2가 명시 허용한 두 방법(헤더 신뢰 / 토큰 재발급) 중 후자.
  // story #2587 AC3 — 아래 switch-org effect의 조기 return 조건(`!pathOrgId ||
  // pathOrgId === actualTokenOrgId`)과 정확히 대칭인 부정형. true인 동안은 재발급이
  // 시도됐거나 시도될 예정이라 이 순간의 403은 stale일 수 있다(로딩 유지가 맞음) — false면
  // org-sync가 이 경로에 대해 아무 것도 할 게 없다는 뜻이라 그 순간의 403은 진짜다.
  const orgSyncPending = !!pathOrgId && pathOrgId !== actualTokenOrgId;
  const orgSyncAttemptedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!pathOrgId || pathOrgId === actualTokenOrgId) return;
    if (orgSyncAttemptedRef.current === pathOrgId) return;
    orgSyncAttemptedRef.current = pathOrgId;
    void (async () => {
      try {
        const res = await switchOrg(pathOrgId); // story 4778 — the page's one flight (no overlap with a renewal of the same refresh token)
        const json = await res.json().catch(() => null) as { data?: { ok?: boolean } } | null;
        if (res.ok && json?.data?.ok) {
          // story #2545(카디르 라이브 재QA 2단계) — router.refresh()는 서버 컴포넌트만
          // 재실행한다. `useEffect(fetch, [projectId])`형 클라이언트 fetch(hypotheses·goals
          // 등)는 project는 안 바뀌어 재요청이 안 되고 switch-org 前 확定된 403/404에
          // 고정된다 — bumpOrgSyncVersion()으로 그걸 구독하는 컴포넌트만 재요청시킨다
          // (project-context-client.ts 참고, 전체 fetch 게이트는 스코프 밖).
          bumpOrgSyncVersion();
          router.refresh();
        }
      } catch {
        // best-effort — 실패해도 기존 X-Org-Id 헤더 오버라이드가 그대로 폴백.
      }
    })();
  }, [pathOrgId, actualTokenOrgId, router]);
  // story #4217 — 경로 프로젝트는 서버 prop이 아니라 **현재 pathname**에서(클라이언트 이동 뒤에도 최신 · lib 주석 참고).
  const shellPathname = usePathname();
  // story #4885 (B 셸) — 목록 칸(왼쪽 길잡이) 열림: 자기 목록 칸을 가진 화면(/chats)에 들어오면 접고, 나가면 들어오기 전 상태로 되돌린다. 그 화면 안에서 사람이 다시 펴는 건 막지 않는다.
  const ownsListColumn = screenOwnsListColumn(shellPathname);
  const [listColumnOpen, setListColumnOpen] = useState(() => !ownsListColumn);
  // 렌더 중 «이전 값과 비교해 상태를 맞추는» 꼴(React 권장 — effect 안 setState 아님): 들어올 때 지금 상태를 적어 두고 접고, 나갈 때 적어 둔 상태로 되돌린다.
  const [listColumnSeen, setListColumnSeen] = useState({ owns: ownsListColumn, before: true });
  if (listColumnSeen.owns !== ownsListColumn) {
    setListColumnSeen({ owns: ownsListColumn, before: ownsListColumn ? listColumnOpen : listColumnSeen.before });
    setListColumnOpen(ownsListColumn ? false : listColumnSeen.before);
  }
  const currentOrgSlug = orgMemberships.find((o) => o.orgId === effectiveOrgId)?.orgSlug;
  const livePath = livePathProject({
    pathname: shellPathname, currentOrgSlug, currentOrgId: effectiveOrgId, memberships: projectMemberships,
    serverPathProjectId: pathProjectId, serverPathname: serverResolvedPath,
  });
  // 워크스페이스 경로인데 스냅샷으로 못 풂 → 현재 주소를 전체 문서 이동으로(서버가 해석 · 같은 주소 1회만). 그 전(과 1회 뒤에도
  // 못 풀면 계속) 프로젝트 확정 보류(`?p=`·탭 값·세션으로 떨어지지 않음 · 인터셉터 ref 비움 · 페이지 미마운트 = 옛 프로젝트 요청 0).
  const pathUnresolved = livePath.kind === 'unresolved';
  const tCommon = useTranslations('common');
  // 같은 주소 전체 이동은 1회(lib/hard-reload) — 이미 한 번 다시 열었는데도 못 풀면 빈 화면이 아니라 오류 상태 + 다시 시도.
  const [reopenSpentFor, setReopenSpentFor] = useState<string | null>(null);
  useEffect(() => {
    if (!pathUnresolved) { clearReopenMarker(); return; }
    if (!reopenCurrentUrlOnce()) startTransition(() => setReopenSpentFor(shellPathname));
  }, [pathUnresolved, shellPathname]);
  const retryUnresolvedPath = useCallback(() => { retryReopenCurrentUrl(); }, []);
  // R2: URL `?p=` = flat 라우트의 탭별 SSOT. 경로 프로젝트(위 livePath)가 있으면 그게 최우선.
  const effectiveProjectId = useProjectSsot(projectId, projectMemberships, livePath.kind === 'scoped' ? livePath.projectId : undefined, pathUnresolved);
  // story #4217 — 인터셉터 ref(프로젝트·org)의 수명을 셸에 묶는다. 셸에서 셸 밖 화면(v3 /today·/chat·/connect-rules)으로
  // 클라이언트 이동하면 셸은 언마운트되는데 ref를 안 비워, 그 화면의 API 요청에 옛 프로젝트·org 헤더가 계속 실렸다(로컬 실측
  // 7~18건/화면 · 하드 로드는 0). 렌더 단계 설정(첫 자식 fetch 커버)은 그대로 두고, layout effect로 같은 값을 다시 설정 +
  // 언마운트 시 비운다 — layout effect는 자식 passive effect(fetch)보다 먼저 끝나 재렌더·StrictMode 재실행에도 공백 0.
  useLayoutEffect(() => {
    setEffectiveProjectId(effectiveProjectId);
    setEffectiveOrgId(pathUnresolved ? undefined : effectiveOrgId);
    return () => {
      setEffectiveProjectId(undefined);
      setEffectiveOrgId(undefined);
    };
  }, [effectiveProjectId, effectiveOrgId, pathUnresolved]);
  const effectiveProjectName = projectMemberships.find((m) => m.projectId === effectiveProjectId)?.projectName ?? projectName;
  // story #4211(까디르 QA) — currentProjectSlug 는 server prop(me.project_id) 기준이라 탭 effective 프로젝트와 갈리는 창
  // (flat 경로 프로젝트 전환 → router.refresh 전)이 있다. 그 창에 탭바·사이드바가 옛 프로젝트 직접 경로를 내지 않게
  // slug는 effective 프로젝트와 같을 때만 싣는다(다르면 undefined → bare 안전망). 이 값 하나를 컨텍스트(탭바·⌘K 등)와
  // 사이드바(ShellBody→AppSidebar) 둘 다에 넘긴다 — 한쪽만 막으면 또 갈린다.
  // scoped 경로에선 서버 prop 대신 현재 URL의 프로젝트 조각(클라이언트 이동 뒤에도 최신) — flat 경로만 위 가드로.
  // 못 푼 경로(전체 이동 대기·오류 상태)면 탭바·사이드바 링크를 그 프로젝트로 다시 보내지 않는다 — bare(유나 QA).
  const scopedProjectSlug = pathUnresolved ? undefined : navProjectSlug({
    pathname: shellPathname, currentOrgSlug,
    pathProjectId, sessionProjectId: projectId, slug: currentProjectSlug, effectiveProjectId,
  });

  // story #2007(perf·서버부하): GNB 채팅 unread 총합을 AppSidebar+MobileTabBar가 각자
  // useChatUnreadTotal()을 호출해 SSE(EventSource) 연결을 독립적으로 2개 열던 것을 한
  // 곳에서만 계산해 두 표면에 값만 prop으로 내려준다. story #2078 결함수정(위 ShellBody 주석
  // 참고) — 이 훅 호출은 <RealtimeProvider> 자식 위치(ShellBody 안)로 옮겨졌다.

  // story #3759 — 우하단 배너 슬롯 DOM 노드. state(ref 아님)로 두는 이유: BottomDock이
  // 마운트한 실제 노드를 kanban-board.tsx 같은 먼 후손이 구독해 재렌더로 받아야
  // createPortal이 올바른 시점에 실행된다(ref였다면 .current 변경이 소비부를 재렌더시키지
  // 않아 첫 렌더에 항상 null로 굳는다). setState 함수 자체가 그대로 `ref` 콜백 시그니처
  // (`(el: T | null) => void`)라 <div ref={setBottomDockBannerSlot}>로 바로 꽂는다.
  const [bottomDockBannerSlot, setBottomDockBannerSlot] = useState<HTMLDivElement | null>(null);

  const ctxValue = { currentTeamMemberId, orgId: effectiveOrgId, orgTimezone, projectId: effectiveProjectId, projectName: effectiveProjectName, currentProjectSlug: scopedProjectSlug, projectPathUnresolved: pathUnresolved, userName, role, currentMemberType, projectMemberships, projectMembershipsFailed, orgMemberships, orgSyncPending, bottomDockBannerSlot, setBottomDockBannerSlot, initialActivationComplete, activationSeedFromHint, activationOrgId, initialActivationCollapsed, navV3Flags, inShell: true };
  // story 5042 (C9): an address of the desktop app's work panel is one small view inside the app window — the providers stay, the web's own frame (sidebar · top bar · dock · launcher) is not drawn
  if (isPanelPath(shellPathname)) {
    return (
      <ToastProvider>
        <DashboardCtx.Provider value={{ ...ctxValue, inShell: false }}>
          <div className="px-3 pt-3 empty:hidden"><MovedOrgBanner /></div>
          <RefreshProvider>{children}</RefreshProvider>
        </DashboardCtx.Provider>
      </ToastProvider>
    );
  }

  return (
    <ToastProvider>
    <CommandPaletteProvider>
    <EmbeddedServerProvider embedded={embedded}>
    <DashboardCtx.Provider value={ctxValue}>
      <RefreshProvider>
      <RealtimeProvider currentTeamMemberId={currentTeamMemberId}>
        <TopBarProvider pathname={shellPathname}>
          {/* story #3756 — dashboard-shell-root가 --bottom-dock-inset·--mobile-tab-bar-h를
              소유(globals.css). MobileTabBar·BottomDock 둘 다 이 아래 자손이라 상속으로 그
              값을 읽는다.
              story #4131 — 같은 요소가 --shell-chrome-h도 소유한다(TopBar 몫 포함).
              story 5031 (5a): lg 이상은 모든 화면이 TopBar를 그린다(/settings 포함) — 그래서 이 요소는
              `data-topbar-hidden`을 싣지 않는다(globals.css의 그 분기는 «막대 없는 화면»을 위한 손잡이로만
              남음). 폰(lg 미만)의 설정만 막대가 없던 그대로라 `data-topbar-hidden-phone`을 싣는다 —
              globals.css가 lg 미만에서만 --shell-chrome-h의 막대 몫을 뺀다(lib/top-bar-phone.ts). */}
          {/* e2e/shell-chrome-overflow.4534.layout.spec.ts가 이 className을 소스에서 정규식으로 읽는다 — `className`이 `<SidebarProvider ` 바로 뒤여야 한다(다른 prop은 그 뒤). */}
          <SidebarProvider className="h-svh dashboard-shell-root" open={listColumnOpen} onOpenChange={setListColumnOpen} data-topbar-hidden-phone={barHiddenOnPhone(pathname) ? '' : undefined}>
            <ShellBody
              currentTeamMemberId={currentTeamMemberId}
              tabletCentered={tabletCentered}
              orgId={effectiveOrgId}
              orgMemberships={orgMemberships}
              projectId={effectiveProjectId}
              projectMemberships={projectMemberships}
              currentProjectSlug={scopedProjectSlug}
              userName={userName}
              navV3Flags={navV3Flags}
            >
              {pathUnresolved
                ? (reopenSpentFor === shellPathname ? (
                  <RouteErrorState
                    compact breakKeep reset={retryUnresolvedPath}
                    title={tCommon('projectOpenFailedTitle')} description={tCommon('projectOpenFailedDescription')}
                  />
                ) : null)
                // story 5031 — the page body belongs to ONE organization: when the shell's organization changes (the switcher · the org hint banner · an address of another organization) the body is mounted anew,
                // the same as a reload would give — every screen asks again with the new organization (its requests carry no organization in the URL: it rides on the session · X-Org-Id), instead of each screen
                // having to list the organization among its own dependencies. Same organization (another project · another page) = the same key = nothing is remounted. The frame (bars · panels · toasts · palette) is outside the key.
                : <Fragment key={effectiveOrgId ?? ''}>{children}</Fragment>}
            </ShellBody>
            {/* story #3260 — SidebarProvider 안(ShellBody와 형제)에 마운트해야
                useSidebar()로 실 사이드바 폭을 읽어 데스크톱 겹침을 피할 수 있다(2차 finding,
                support-widget-launcher.tsx 문서화 참고) — SidebarProvider 밖에 두면
                "useSidebar must be used within a SidebarProvider"로 크래시한다. "로그인 후
                화면만"은 이 자리가 (authenticated)/layout.tsx 하위 DashboardShell 안이라는
                사실 자체로 성립(별도 클라 체크 불요).
                story #3759 — 우하단 fixed 요소(토스트·지원 런처·칸반 배너) 전부가 이제
                BottomDock 하나가 소유한 컬럼 안에 산다(각자 fixed 좌표 계산 0). 런처
                가시성 플래그(isSupportWidgetEnabled)도 BottomDock이 자체 판단. */}
            <BottomDock />
            <KeyboardOpenWatcher /> {/* story 5148: `<html data-keyboard-open>` while the soft keyboard is up */}
          </SidebarProvider>
        </TopBarProvider>
        <SessionExpiredDialog />
      </RealtimeProvider>
      </RefreshProvider>
    </DashboardCtx.Provider>
    </EmbeddedServerProvider>
    </CommandPaletteProvider>
    </ToastProvider>
  );
}
