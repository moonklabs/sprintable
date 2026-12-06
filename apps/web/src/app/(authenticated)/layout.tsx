import { redirect } from 'next/navigation';
import { cookies, headers } from 'next/headers';
import { ACTIVATION_COLLAPSED_COOKIE, ACTIVATION_HINT_COOKIE, isActivationCollapsed, parseActivationHint } from '@/lib/activation-hint';
import { getServerSession } from '@/lib/db/server';
import { buildLoginRedirect } from '@/lib/auth/session-redirect';
import { AccountContextFailure } from '@/components/auth/account-context-failure';
import { onboardingRedirect, staysForNewOrgSetup } from '@/lib/auth/onboarding-next';
import { ME_REASON_MEMBERSHIP_ELSEWHERE, readMe404Reason } from '@/lib/auth/me-reason';
import { resolveProjectMemberships, resolveServerProjectId } from '@/lib/resolve-project-memberships';
import { DashboardShell } from '../dashboard/dashboard-shell';
import { isLocalModeServer } from '@/lib/embedded-api-origin';
import { StorageCapacityToastProvider } from '@/components/storage/storage-capacity-toast-provider';
import { CrossProjectToastProvider } from '@/components/chat/cross-project-toast-provider';
import { AuUsageBanner } from '@/ee/components/billing/au-usage-banner';
import { isPanelPath } from '@/components/desktop-panel/panel-path';
import { DesktopSetupDocWatch } from '@/components/desktop/desktop-setup-doc-watch';
import { readNavV3FlagsFromEnv } from '@/lib/nav-v3-flags-server';
import { logServerTiming, withServerTiming } from '@/lib/server-timing';
import { TabOwnerGate } from '@/components/auth/tab-owner-gate';
import { fastapiBaseUrl } from '@/lib/fastapi-url';
import { SP_RENEW_TRIED_COOKIE, SP_RENEW_UNCONFIRMED_COOKIE } from '@/lib/auth/cookies';

const ACTIVATION_SSR_WAIT_MS = 1_000;

interface MemberContext {
  id: string;
  org_id: string;
  project_id: string | null; // null = the person's organisation has no project (story 5041)
  project_name: string | null;
  name: string;
  role?: string;
  // story #2103 — BE가 여러 write action(게이트/HITL 승인·거부, 각종 삭제)을 "휴먼 멤버만
  // 가능"으로 명시적으로 403 거부한다. FE가 이 판정을 미리 반영하지 않고 버튼을 무조건
  // 노출한 자리(HITL 인라인 승인/반려, approvals-queue.tsx)가 #2091(게이트 상세)과 같은
  // 버그클래스로 확인됐다 — 계정의 human/agent 여부를 앱 전역에서 재사용 가능하게
  // DashboardContext로 흘려보낸다(신규 fetch 0, 이미 매 요청 fetch하던 /api/v2/me 재사용).
  type?: 'human' | 'agent';
}

interface OrgMembership {
  id: string;
  name: string;
  slug: string;
  role: string;
  // story #3674 — GET /api/v2/organizations 응답에 이미 실려오던 필드(BE #46da6450), FE가
  // 안 읽고 있었을 뿐. 「현재 org」의 timezone을 찾는 데만 쓴다(아래 currentOrgTimezone).
  timezone?: string | null;
}

/** story #4490 (Kadir 4903) — the body never renders by itself: it hands back the screen and whose session it is, and the
 * exported layout always puts TabOwnerGate around it. Every branch (the org-less setup page included) goes through the gate
 * by construction — a branch returning bare JSX is a type error. */
async function AuthenticatedLayoutBody({
  children,
}: {
  children: React.ReactNode;
}): Promise<{ userId: string; node: React.ReactNode }> {
  // AC3: proxy 가 주입한 x-pathname 으로 next 보존(server component 는 현재 경로 직접 못 읽음).
  const hdrs = await headers();
  const currentPath = hdrs.get('x-pathname') ?? '';
  // story #2093 — proxy.ts(route-resolve.ts `setResolvedHeaders`)가 `[ws]/[proj]` 경로를
  // 서버측에서 이미 resolve해 실어보낸 값. 계정 상태(me.org_id/project_id)는 URL에 org/project
  // 세그먼트가 없는 flat 라우트(/glance 등)에서만 신뢰하고, 경로가 있으면 이 값이 정본이다
  // ("화면이 그리는 컨텍스트의 정본은 URL" — 유나양 규격 §2093).
  const pathOrgId = hdrs.get('x-resolved-org-id') ?? undefined;
  const pathProjectId = hdrs.get('x-resolved-project-id') ?? undefined;
  // story #4219 D1 — proxy가 resolve한 project slug(인코딩돼 옴). 있으면 slug만 알려고 /projects/{id}를 다시 부르지 않는다.
  const pathProjectSlug = decodeHeaderValue(hdrs.get('x-resolved-project-slug'));

  // story #4017 CHANGES 2(페드루 PO 지적, 2026-09-17 15:31Z) — env 읽기는
  // readNavV3FlagsFromEnv() 한 곳(nav-v3-flags-server.ts)으로 — 이 함수 안에서 세
  // env 이름을 따로 또 읽지 않는다. 아래 buildLoginRedirect 호출(session 없음/401)의
  // 기본 착지도 이 값으로 정렬하려 원래 자리(§148 근방)보다 앞으로 당겼다.
  const navV3Flags = readNavV3FlagsFromEnv();

  const session = await getServerSession();
  if (!session) redirect(buildLoginRedirect(currentPath, navV3Flags));

  const fastapiUrl = fastapiBaseUrl();
  const authHeader = { Authorization: `Bearer ${session.access_token}` };

  const [meRes, membershipsRes, orgsRes] = await Promise.all([
    fetch(`${fastapiUrl}/api/v2/me`, { headers: authHeader, cache: 'no-store' }).catch(() => null),
    fetch(`${fastapiUrl}/api/v2/me/memberships`, { headers: authHeader, cache: 'no-store' }).catch(() => null),
    fetch(`${fastapiUrl}/api/v2/organizations`, { headers: authHeader, cache: 'no-store' }).catch(() => null),
  ]);

  // 401(인증 만료)만 /login 리다이렉트, 다른 에러(500 등)는 children 렌더링 유지
  // story 4915 · 11-12 (dev 로그인 풀림 재현): 요청이 «거절»돼(연결 끊김 · 거부 · 시간 초과 — 위 `.catch(() => null)`) meRes가 null이면 세션이 끝난 게 아니라 서버를 못 만난 것이다. 예전엔 이것도
  // /login으로 보내(쿠키는 그대로인데 화면만 로그인 — dev 교체 창 · 느린 응답 뒤 «자주 풀림») 5xx와 다르게 읽었다. 지금은 5xx와 같이 오류 경계(다시 시도)로 — 세션은 그대로.
  // 그 «못 만남»은 던지지 않고 이 레이아웃이 직접 «다시 시도» 화면을 돌려준다 — 레이아웃에서 던진 에러는 같은 세그먼트의 error.tsx가 못 잡는다(경계는 세그먼트의 children을 감싼다) → Next 기본 500 화면.
  if (!meRes) {
    console.warn(JSON.stringify({ message: 'authenticated_layout_account_context_failed', status: 'rejected' }));
    return { userId: session.user_id, node: <AccountContextFailure /> };
  }
  if (meRes.status === 401) redirect(buildLoginRedirect(currentPath, navV3Flags));

  // 🔴 org 없는 유저(신규 OAuth 가입자 등 — team_member 미생성 시 /me 404) → 온보딩으로.
  // auth/callback이 is_new_user 무관 /inbox 리다이렉트하는 결함을 layout에서 OAuth+email/pw 공통 커버
  // (org-less가 깨진 페이지 도달 자체 차단). /onboarding은 (authenticated) 밖이라 루프 없음.
  // story 4427 (나): an organization-less person on the desktop setup page stays there, without the shell (it needs an
  // organization) — the page shows the «새 조직» mode, or sends them to the one screen when an invite exists or the check fails
  if (meRes.status === 404) {
    // story 4762 — «a person who belongs to an organization the session does not name» is NOT organization-less (me.py `reason: membership_elsewhere`):
    // the onboarding (and the desktop setup's «새 조직» mode) would let them create a second organization. The session is out of step with the membership —
    // a new sign-in issues a token with the right claim (the proxy reads the same field the same way: only `no_membership` is «no organization»).
    // Any other 404 (no reason · an older backend · an unreadable body) keeps the old reading, as before.
    if ((await readMe404Reason(meRes)) === ME_REASON_MEMBERSHIP_ELSEWHERE) {
      // story 4904 — «the token names no organization the person belongs to» is not yet «the session ended»: a token minted before the organization existed (the same new
      // account in a second window) is one refresh away from the right claim. Renew ONCE, read again; only when the renewal was already tried (the marker the renew road
      // leaves for a minute) and it is still none is it the sign-in.
      const renewTried = (await cookies()).get(SP_RENEW_TRIED_COOKIE)?.value;
      // story 4915 (PR 2): the renew road could not CONFIRM anything just now (the refresh call was rejected · 5xx; it left this short cookie, cleared nothing) — not a sign-in, not another round
      // through the road (that would loop): the «다시 시도» screen. A retry after the cookie is gone goes through the road afresh.
      if (!renewTried && (await cookies()).get(SP_RENEW_UNCONFIRMED_COOKIE)?.value) return { userId: session.user_id, node: <AccountContextFailure /> };
      if (!renewTried) redirect(`/api/auth/renew?next=${encodeURIComponent(currentPath || '/')}`);
      redirect(buildLoginRedirect(currentPath, navV3Flags));
    }
    if (staysForNewOrgSetup(currentPath)) return { userId: session.user_id, node: children };
    redirect(onboardingRedirect(currentPath));
  }

  // 0746aab9: /me가 403(org 전환 후 project 접근/인가 실패) 등 비-2xx면, 조용히 null 컨텍스트로
  // 렌더하지 않고 에러 경계(error.tsx)로 넘긴다. 기존 `me = meRes.ok ? ... : null`이 403/500을
  // 삼켜 DashboardShell이 org/project 컨텍스트 없이 깨진 화면을 무에러로 렌더하던 footgun 제거.
  if (!meRes.ok) {
    // story 4915 — 같은 이유로 던지지 않고 «다시 시도» 화면을 돌려준다(5xx · 403 모두; 세션은 그대로). 서버 로그엔 상태만(값 없음) 남긴다.
    console.warn(JSON.stringify({ message: 'authenticated_layout_account_context_failed', status: meRes.status }));
    return { userId: session.user_id, node: <AccountContextFailure /> };
  }

  const me = (await meRes.json()) as MemberContext | null;
  if (!me?.org_id) {
    if (staysForNewOrgSetup(currentPath)) return { userId: session.user_id, node: children };
    redirect(onboardingRedirect(currentPath));
  }
  const memberships: { projectId: string; projectName: string; projectSlug?: string | null; orgId?: string | null }[] =
    membershipsRes?.ok ? ((await membershipsRes.json()) as { projectId: string; projectName: string; projectSlug?: string | null; orgId?: string | null }[]) : [];
  // story 4891 — a failed request is not «no projects»: the list above is `[]` for both, so the failure is told on its own.
  const projectMembershipsFailed = !membershipsRes?.ok;
  // story #2885 — sentinel(0-프로젝트 org) 오염 가드, 근거는 resolve-project-memberships.ts 참고.
  let projectMemberships = resolveProjectMemberships(memberships, me);

  const rawOrgs: OrgMembership[] = orgsRes?.ok ? ((await orgsRes.json()) as OrgMembership[]) : [];
  const orgMemberships = rawOrgs.map((o) => ({
    orgId: o.id,
    orgName: o.name,
    orgSlug: o.slug,
    role: o.role,
  }));
  // story #3674 — 「현재 org」(me.org_id)의 timezone. rawOrgs에서 그 org를 찾아서만 뽑는다
  // (OrgSwitcherItem은 스위처 UI 전용 공유 타입이라 안 건드린다 — 이 값은 그 목록과 무관하게
  // DashboardContext에 직접 흘려보낸다).
  const currentOrgTimezone = rawOrgs.find((o) => o.id === me?.org_id)?.timezone ?? null;

  // story #2093 — /me/memberships 는 JWT의 "현재 org" 클레임으로 스코프된다(BE
  // app/routers/me.py get_my_memberships). URL 경로가 계정 상태와 다른 org를 가리키면(cross-org
  // 딥링크·계정 상태가 stale한 경우) pathProjectId가 이 목록에 없어 표시용 이름을 못 찾는다.
  // 단건 조회(name+slug 동시)로 보강한다 — 사이드바/⌘K "문서" 바로가기 slug(story a539c649 S2)
  // 와 표시 이름이 같은 project를 가리키므로 PO 리뷰(§확認②) 지적대로 fetch 하나로 합쳤다.
  // pathProjectId가 없으면(flat 라우트) 계정 상태 project 기준으로 조회한다(기존 동작 유지).
  // ⛔카디르 QA 근본 재진단(2026-08-09, 실측 8회 재현) — 아래 project 조회(단건·리스트 둘 다)를
  // X-Org-Id 없이 부르면 BE get_verified_org_id가 **JWT 기본 org**로 스코프한다. 세션의
  // 현재/타겟 org(pathOrgId ?? me.org_id)가 JWT 기본 org와 다른 멀티org 계정에선 엉뚱한
  // org로 스코프돼 빈 결과/404가 난다(curl로 X-Org-Id 붙이면 정상 확認됨) — 이게 사이드바
  // bare-link 결함의 진짜 근본원인.
  const projectAuthHeader = { ...authHeader, 'X-Org-Id': pathOrgId ?? me?.org_id ?? '' };
  const projectInfoTargetId = pathProjectId ?? me?.project_id;
  // story #4032(CLS 처방 CHANGES-1, PO 지적) — activation 완주 여부를 서버가 org 컨텍스트가
  // 확定된 이 시점에 조회해 둔다(신규 왕복 1개, projectInfo와 병렬). JWT app_metadata
  // 빌더에 새 클레임을 얹는 대신(org/project 해소 이력 사고가 반복된 자리, 블래스트 반경
  // 과다) 이 레이아웃이 이미 하는 서버조회 패턴을 그대로 재사용한다 — 실패/불명이면
  // undefined로 흘려보내 클라이언트가 기존처럼 알아낸다(과다신뢰 없음).
  // story #4219 F1 — 체크리스트를 첫 문서 임계 경로에서 뺀다(표시용 힌트 쿠키 · lib/activation-hint 참고). 힌트가
  // 이 org의 것이면 서버 조회를 생략: complete → 배너 0(클라가 임계 경로 밖에서 한 번 다시 확인) · incomplete → 배너가
  // 자기 스켈레톤(같은 크기)으로 자리를 잡고 클라 조회로 채움. 힌트가 없을 때만 예전처럼 서버에서 기다린다.
  const cookieStore = await cookies();
  const activationOrgId = pathOrgId ?? me?.org_id;
  const activationHint = parseActivationHint(decodeHeaderValue(cookieStore.get(ACTIVATION_HINT_COOKIE)?.value), activationOrgId);
  const activationCollapsed = isActivationCollapsed(decodeHeaderValue(cookieStore.get(ACTIVATION_COLLAPSED_COOKIE)?.value), activationOrgId);
  // story #4219 D1 — 경로 프로젝트의 slug는 proxy resolve가 이미 줬고 이름은 멤버십에 있으면 단건 조회 불요.
  const needProjectInfo = Boolean(projectInfoTargetId)
    && !(pathProjectId && pathProjectSlug && projectMemberships.some((m) => m.projectId === pathProjectId));
  const [projectInfo, serverActivationComplete] = await Promise.all([
    needProjectInfo && projectInfoTargetId
      ? fetch(`${fastapiUrl}/api/v2/projects/${projectInfoTargetId}`, { headers: projectAuthHeader, cache: 'no-store' })
          .then((r) => (r.ok ? r.json() : null))
          .then((json: { name?: string; slug?: string | null } | null) => json)
          .catch(() => null)
      : Promise.resolve(null),
    activationHint
      ? Promise.resolve(undefined)
      // the document never waits longer than this for a display-only value. A hint is written only after a checklist answers, so a slow checklist leaves no hint and every page load comes here again
      // (measured 2026-12-07: 31-54 s per document). Giving up = «unknown»: the banner asks from the browser, as with any failure.
      : fetch(`${fastapiUrl}/api/v2/activation/checklist`, { headers: projectAuthHeader, cache: 'no-store', signal: AbortSignal.timeout(ACTIVATION_SSR_WAIT_MS) })
          .then((r) => (r.ok ? r.json() : null))
          .then((json: { all_complete?: boolean } | null) => json?.all_complete)
          .catch(() => undefined),
  ]);
  const activationChecklist = activationHint === 'complete' ? true : activationHint === 'incomplete' ? undefined : serverActivationComplete;
  // ⛔실측 결함(2026-08-09, PO puppeteer 재현 — 흐름 메뉴→/flow bare→dead-end 404) — 위 단건조회
  // (GET /projects/{id})가 정상 프로젝트(slug 有)인데도 이따금 slug 없이/실패 응답해 사이드바가
  // slug 없는 bare 링크만 만들었다(근본원인=위 X-Org-Id 누락). 리스트 엔드포인트(GET /projects)는
  // 같은 프로젝트를 직접 대조로 항상 정확히 낸다는 걸 확認했다 — 단건조회가 비면 그 자리에서
  // 포기하지 않고 리스트에서 한 번 더 찾는다.
  const projectInfoFallback = needProjectInfo && projectInfoTargetId && !projectInfo?.slug
    ? await fetch(`${fastapiUrl}/api/v2/projects`, { headers: projectAuthHeader, cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((list: Array<{ id?: string; name?: string; slug?: string | null }> | null) =>
          list?.find((p) => p.id === projectInfoTargetId) ?? null)
        .catch(() => null)
    : null;
  const currentProjectSlug = (pathProjectId ? pathProjectSlug : undefined) ?? projectInfo?.slug ?? projectInfoFallback?.slug ?? undefined;
  const projectInfoName = projectInfo?.name ?? projectInfoFallback?.name;

  const pathProjectKnown = pathProjectId ? projectMemberships.some((m) => m.projectId === pathProjectId) : true;
  if (pathProjectId && !pathProjectKnown && projectInfoName) {
    projectMemberships = [...projectMemberships, { projectId: pathProjectId, projectName: projectInfoName, projectSlug: currentProjectSlug, orgId: pathOrgId ?? me?.org_id ?? null }];
  }
  // PO 리뷰(§확認①) — 위 조회가 실패하면(네트워크·403 등) projectMemberships에 pathProjectId가
  // 안 들어간다. dashboard-shell.tsx가 이 경우 계정 상태의 옛 project_name으로 조용히
  // 폴백하지 않도록 `projectName` prop 자체를 pathProjectId 미스매치 시 넘기지 않는다 —
  // 틀린 이름을 보여주느니 이름을 비워 칩이 org만 보여주게 한다(유나양 §1-1: 모르면
  // 단정하지 않는다).
  // story #4003(E-UX-OVERHAUL·셸 통합 2/N) — v3 3화면(오늘·대화·연결·규칙) 자신의
  // `isTodayV3Enabled()` 등(today-v3.ts 등)과 동일한 env 게이트를 이 서버 레이아웃이
  // 유일하게 읽어 DashboardShell→AppSidebar/MobileTabBar로 값만 내려보낸다(그 화면
  // 파일들은 아직 develop에 없다 — 미착지 PR 4365/4370/4376에만 존재, 착지 뒤 3/N에서
  // 이 직접 읽기를 그 헬퍼 import로 교체 예정). 레거시 sidebar(client component)는
  // process.env를 못 읽어(non-NEXT_PUBLIC_) 이 서버 레이아웃이 유일한 읽기 지점 —
  // 위 §56에서 이미 읽은 navV3Flags를 그대로 재사용(재읽기 없음, story #4017 CHANGES 2).
  const projectNameForDisplay = (!pathProjectId || pathProjectId === me?.project_id)
    ? (me?.project_name ?? undefined)
    : undefined;

  return {
    userId: session.user_id,
    node: (
      <DashboardShell
        currentTeamMemberId={me?.id}
        orgId={me?.org_id}
        orgTimezone={currentOrgTimezone}
        // story #2545(카디르 라이브 재QA, 2026-08-10) — `me?.org_id`는 JWT `app_metadata.org_id`
        // 클레임(#2544가 "top-level org_id"라 부른 바로 그 필드 — backend/app/dependencies/
        // auth.py의 `jwt_org_id = auth.claims.get("app_metadata", {}).get("org_id")`와 동일
        // 필드. "top-level"은 app_metadata *안에서* org_id가 최상위라는 뜻이지, JWT payload
        // 자체의 최상위 필드라는 뜻이 아니다 — 오해 소지가 있어 명시한다)가 아니라, `/api/v2/me`가
        // (주로) `app_metadata.project_id` 클레임으로 찾은 TeamMember 행의 org다
        // (backend/app/routers/me.py). 두 클레임이 갈리면(예: org_id는 reset됐는데 project_id는
        // 옛 org를 여전히 가리키는 부분-stale JWT) me.org_id가 «이미 pathOrgId와 같다»고
        // 잘못 보고해 아래 자동 switch-org effect가 조기 return — 그 순간 실제 서명된
        // app_metadata.org_id 클레임은 여전히 다르다(카디르 실측).
        // getServerSession()이 이미 jwtVerify로 이 클레임을 직접 읽어둔 값을 그대로 흘려보낸다
        // (신규 fetch/디코드 0) — DashboardShell의 불일치 판정은 이 값을 우선한다.
        jwtOrgId={session.org_id ?? undefined}
        // story #4762 (AC2) — a new organization's `/me` claim is the organization id (sentinel); the one project it later gets is the only choice.
        projectId={resolveServerProjectId(projectMemberships, me)}
        projectName={projectNameForDisplay}
        currentProjectSlug={currentProjectSlug}
        userName={me?.name}
        role={me?.role}
        currentMemberType={me?.type}
        projectMemberships={projectMemberships}
        projectMembershipsFailed={projectMembershipsFailed}
        orgMemberships={orgMemberships}
        pathOrgId={pathOrgId}
        pathProjectId={pathProjectId}
        serverResolvedPath={pathProjectId ? currentPath : undefined}
        navV3Flags={navV3Flags}
        initialActivationComplete={activationChecklist}
        activationSeedFromHint={activationHint === 'complete'}
        activationOrgId={activationOrgId}
        initialActivationCollapsed={activationCollapsed}
        // story 4832 — whether this is the desktop app's own LOCAL server (read once per request); the shell hands it to every client component below (`useEmbeddedServer()`).
        // story 5025: a workspace SERVER HOST is not local mode (it serves several people and computers, and the phone relay goes through it) — only `isLocalModeServer()` is true for the app's own loopback server
        embedded={isLocalModeServer()}
      >
        <StorageCapacityToastProvider>
          <CrossProjectToastProvider>
            {/* 유나 design 스티어(PR#3592, 2026-08-28) — 컴포넌트 자체는 무패딩 유지(선례
                storage-capacity-banner 동형), 마운트 자리에서 페이지 정합 좌우 패딩(px-3,
                dashboard-shell.tsx의 ActivationChecklistBanner 래퍼와 동일 값 — 이 children이
                그 형제로 렌더되는 위치라 시각 정합)+하단 여백을 준다. empty:hidden으로 배너가
                null일 때 래퍼 자체도 완전히 접힌다(같은 패턴, activation-checklist-banner 선례). */}
            {/* story 5042 (C9): a page of the desktop app's work panel is one small view — no usage banner above it, no setup watcher beside it */}
            {isPanelPath(currentPath) ? children : (
              <>
                <div className="px-3 pt-3 mb-3 empty:hidden">
                  <AuUsageBanner />
                </div>
                {children}
                {/* story #4427 — 데스크톱 설정 진행 중 탭의 문서 · 가이드 열기 셈(설정 없는 탭은 아무것도 안 함) */}
                <DesktopSetupDocWatch />
              </>
            )}
          </CrossProjectToastProvider>
        </StorageCapacityToastProvider>
      </DashboardShell>
    ),
  };
}

/**
 * story #4219 C1 — dev 전용 서버 구간 마커(SERVER_TIMING_MARKERS=true일 때만): 이 레이아웃이 SSR 동안 낸 백엔드 호출별
 * 시작·시간·연결 재사용 여부를 로그 한 줄로(서버 컴포넌트는 응답 헤더를 못 단다). 이름·시간만. 꺼져 있으면 그대로 통과.
 */
export default async function AuthenticatedLayout(props: Parameters<typeof AuthenticatedLayoutBody>[0]) {
  const { value, spans, totalMs } = await withServerTiming(() => AuthenticatedLayoutBody(props));
  if (spans.length > 0) logServerTiming('layout', 'ssr', totalMs, spans);
  // story #4490 — the previous person's browser values go before anything below (every branch) reads them
  return <TabOwnerGate userId={value.userId}>{value.node}</TabOwnerGate>;
}

/** proxy가 인코딩해 실은 헤더·쿠키 값 풀기(잘못된 인코딩이면 없는 것으로). */
function decodeHeaderValue(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  try { return decodeURIComponent(value); } catch { return undefined; }
}
