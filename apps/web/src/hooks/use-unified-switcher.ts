'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { beginPendingProjectTarget, endPendingProjectTarget } from '@/lib/pending-project-switch';
import { TAB_PROJECT_STORAGE_KEY } from '@/lib/project-context-client';
import { fetchWithAuth, switchOrg as switchOrgSession, switchProject as switchProjectSession } from '@/lib/db/client';
import { canGrantProjectAccess } from '@/lib/project-access-role';
import { desktopApp } from '@/lib/desktop-app';
import { isSafeInternalPath } from '@/lib/auth/internal-path';
import { homeAsTilde } from '@/lib/home-tilde';
import { useJsonFieldDraft } from '@/hooks/use-json-field-draft';
import { useRenderNonce } from '@/hooks/use-render-nonce';

/**
 * [SID:4681] (Yuna §K): the plan-limit answer of a refused project create — `{ error: { code: 'PLAN_LIMIT_EXCEEDED', limit, tier, resource } }`
 * (the legacy `detail` envelope too, as the organization dialog reads it) — or null for any other answer. `free` = the tier is free or
 * not said (the banner's reason differs for a paid plan). A 402 for another resource is not this banner's.
 */
async function planLimitOf(res: { json: () => Promise<unknown> }): Promise<{ limit: number; free: boolean } | null> {
  try {
    const j = await res.json() as { error?: Record<string, unknown>; detail?: unknown } | null;
    const e = j?.error ?? (j?.detail && typeof j.detail === 'object' ? j.detail as Record<string, unknown> : null);
    if (!e || e.code !== 'PLAN_LIMIT_EXCEEDED') return null;
    if (e.resource !== undefined && e.resource !== 'project') return null;
    return { limit: typeof e.limit === 'number' ? e.limit : 1, free: e.tier === undefined || e.tier === 'free' };
  } catch {
    return null;
  }
}

export interface OrgSwitcherItem {
  orgId: string;
  orgName: string;
  orgSlug: string;
  role?: string;
  /** story 5225: this organization lives on another server now (its address; '' = the address is not known) and is read-only here */
  movedTo?: string | null;
}

export interface ProjectSwitcherItem {
  projectId: string;
  projectName: string;
}

export interface UseUnifiedSwitcherArgs {
  orgs: OrgSwitcherItem[];
  currentOrgId?: string;
  projects: ProjectSwitcherItem[];
  currentProjectId?: string;
}

async function fetchProjectSlug(projectId: string): Promise<string | null> {
  return fetch(`/api/projects/${projectId}`)
    .then((r) => (r.ok ? r.json() : null))
    .then((json: { data?: { slug?: string | null } } | null) => json?.data?.slug ?? null)
    .catch(() => null);
}

// story #2212(오르테가 지적, open-redirect 방어) — `?next=`는 사용자가 URL로 조작 가능한
// 값이다(예: 남이 보낸 링크의 쿼리스트링). 여기가 실제 소비·router.push 지점이라 이 가드가
// 없으면 로그인 상태로 외부 사이트로 튕겨 보내는 open-redirect가 된다(`//evil.com`,
// `https://evil.com`, `/\evil.com` 등). proxy.ts의 redirectToProjectPicker에도 같은 형태의
// 가드가 있지만(생성 쪽 방어는 originalPathname이 항상 안전해 이론상 불필요에 가깝다), 진짜
// 열린 문은 여기다 — 방어는 양쪽 다.
// story 4936 — the guard is lib/auth/internal-path.ts `isSafeInternalPath` (the old `startsWith('/')` one let `/<TAB>/evil.com` through: the browser deletes the tab and the router leaves the app). One function for every `next`.

// story f401139e — switchProject/switchOrgAndProject 예전엔 현재 searchParams를 통째로
// 이월하고 `p`만 갈아끼웠다. `withSwitchedSlugs`는 pathname 세그먼트[0]/[1](org/project slug)만
// 바꿀 뿐 세그먼트[2:]나 쿼리파라미터 안의 리소스 id는 그대로 두므로, `?story=`/`?id=` 같은
// 리소스-scoped 파라미터가 새 프로젝트로 그대로 넘어가면 존재하지도 않는(또는 다른 프로젝트
// 소속) 리소스를 새 URL 아래서 열려고 시도하게 된다(`flow?story=`는 로컬 필터링 목록에서
// 찾는 구현이라 우연히 안전했을 뿐 — 그라운딩 확認, 설계가 아니었다). 화이트리스트 방식으로
// 뒤집는다: 프로젝트-무관 UI 상태만 명시로 이월하고, 나머지는 기본적으로 버린다 — 이후
// 새 쿼리파라미터가 추가돼도 여기 명시로 추가하지 않는 한 자동으로 안전하다.
//
// 드랍(리소스/필터-scoped, 재검토 시 이 목록 갱신):
//   story·hypothesis·goal·id·slug — 리소스 id/슬러그 직참조(flow·sprints·docs 등)
//   task_id·epic_id·sprint_id·assignee_id — kanban 보드 필터(값이 특정 프로젝트에 종속)
//   from·pn·messageId — chats/[conversation_id]의 프로젝트-교차 진입 컨텍스트
//   agent_id — channel 페이지의 프로젝트 종속 에이전트 참조
const PROJECT_AGNOSTIC_QUERY_PARAMS = ['view', 'tab'] as const;

function withProjectAgnosticParams(searchParams: URLSearchParams): URLSearchParams {
  const sp = new URLSearchParams();
  for (const key of PROJECT_AGNOSTIC_QUERY_PARAMS) {
    const value = searchParams.get(key);
    if (value !== null) sp.set(key, value);
  }
  return sp;
}

// story #2039 AC4 — 라이브 재현 확認(2026-07-20): switchProject/switchOrgAndProject가 URL 경로는
// 그대로 두고 `?p=`만 갈아끼워서 ①목록이 안 바뀐 것처럼 보이고 ②사이드바를 누르는 순간에야 새
// 프로젝트 slug로 이동해 그 slug가 미정규화(한글 등)면 404가 터진다(#2039 본체와 결합해 증폭).
// `/{ws}/{proj}/...` 아래 라우트는 `[ws]` 밑에 `[proj]`만 존재(다른 org-레벨 세그먼트 없음)라
// pathname 첫 세그먼트가 현재 org slug와 일치하면 그 경로는 반드시 project-scoped이고, 둘째
// 세그먼트가 project slug다 — 그 둘만 교체하면 나머지(리소스+하위 경로)는 그대로 보존된다.
// 현재 화면 유지가 컨텍스트 보존에 맞다고 판단(PO 동의) — 기본 화면으로 보내는 대안은 기각.
export function withSwitchedSlugs(
  pathname: string,
  currentOrgSlug: string | undefined,
  newOrgSlug: string,
  newProjectSlug: string,
): string | null {
  const segments = pathname.split('/').filter(Boolean);
  if (segments.length < 2 || !currentOrgSlug || segments[0] !== currentOrgSlug) return null;
  segments[0] = newOrgSlug;
  segments[1] = newProjectSlug;
  return `/${segments.join('/')}`;
}

/**
 * story #2076 — UnifiedSwitcher(사이드바, ≥1024)와 신규 ContextSwitcherChip(top-bar 칩+
 * 바텀시트, <1024)가 공유하는 전환 로직. 원래 unified-switcher.tsx에 있던 상태·핸들러를
 * 그대로 추출했다 — 동작을 재구현하지 않고 "재사용"한 것(#2039 AC4가 이 스위칭 경로에서
 * 고친 slug-path 보존·optimistic rollback·per-tab sessionStorage 동기 전부를 두 표현이
 * 똑같이 물려받는다). 컨테이너(DropdownMenu vs Sheet)만 두 곳이 각자 고른다 — `open`은
 * 훅이 들고 있지만 그 값을 어느 UI 프리미티브의 open/onOpenChange에 묶을지는 호출부 몫이다.
 */
/** story #4370 — 새 프로젝트 폼 초안(이름 · 설명). */
interface NewProjectDraft { name: string; description: string }
const EMPTY_NEW_PROJECT: NewProjectDraft = { name: '', description: '' };

export function useUnifiedSwitcher({ orgs, currentOrgId, projects, currentProjectId }: UseUnifiedSwitcherArgs) {
  const tSwitcher = useTranslations('nav');
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, setPending] = useState(false);
  // story #4226(PO · 까디르 QA cd595a263) — 프로젝트 전환 «대기 중 목표»의 수명은 주소 비교로 추측하지 않고 프레임워크 신호로:
  // `?p=` 이동(router.push)을 이 전환 자신의 transition 안에서 부르고, 그 transition이 끝나면(isPending true → false — 커밋이든
  // 같은 URL 이동 등 다른 이동에 밀렸든 · push가 던졌든) 목표를 해제한다. 전환 도중 이 훅이 사라져도 해제.
  const [navPending, startNavTransition] = useTransition();
  const navWasPending = useRef(false);
  // 까디르 재QA — 이 인스턴스가 세운 목표의 세대 토큰. 해제는 자기 토큰으로만(다른 인스턴스가 새로 세운 목표를 지우지 않는다).
  const myPendingToken = useRef<number | null>(null);
  const releaseMyPendingTarget = () => {
    if (myPendingToken.current === null) return;
    endPendingProjectTarget(myPendingToken.current);
    myPendingToken.current = null;
  };
  useEffect(() => {
    if (navWasPending.current && !navPending) releaseMyPendingTarget();
    navWasPending.current = navPending;
  }, [navPending]);
  useEffect(() => () => { releaseMyPendingTarget(); }, []);
  const pushWithPendingTarget = (url: string, projectId: string) => {
    myPendingToken.current = beginPendingProjectTarget(projectId);
    // transition 콜백 안에서 던진 오류는 React가 에러 경계로 보낸다(호출부로 안 온다) — 콜백 안에서 잡아 두고 전환기 호출부로 다시
    // 던진다(develop과 같은 전파 · finally의 busy 해제도 그대로). 목표 해제는 따로 하지 않는다 — push가 던져도 transition은 시작·종료되어
    // 위 effect(isPending true → false)가 해제한다(해제 기전 하나).
    let pushError: unknown = null;
    startNavTransition(() => {
      try { router.push(url); } catch (err) { pushError = err; }
    });
    if (pushError !== null) throw pushError;
  };
  const [open, setOpen] = useState(false);
  const [createOrgOpen, setCreateOrgOpen] = useState(false);
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  // story #4370(유나 판정 (가)) — 새 프로젝트 폼은 여러 줄 칸(설명)이 든 폼이라 폼 전체(이름 · 설명)가 조직별 초안: 창이 닫히거나
  // 페이지를 새로 열어도 남고, 보이는 «취소»(clearNewProjectDraft)와 만들기 성공에서만 지운다.
  const [newProjectForm, setNewProjectForm, clearNewProjectDraft] = useJsonFieldDraft<NewProjectDraft>(
    { surface: 'project-create', targetId: currentOrgId ?? null, field: 'form' }, EMPTY_NEW_PROJECT,
  );
  const newProjectName = newProjectForm.name;
  const newProjectDesc = newProjectForm.description;
  const setNewProjectName = (v: string) => setNewProjectForm((f) => ({ ...f, name: v }));
  const setNewProjectDesc = (v: string) => setNewProjectForm((f) => ({ ...f, description: v }));
  const [creating, setCreating] = useState(false);
  // [SID:4681] (D3 · piece ②) — the agents the person checked for the new project (ids · all off to start · not a draft: a check list
  // is re-read from the server each time the dialog opens, so a stale saved pick could name an agent that is gone)
  const [newProjectAgentIds, setNewProjectAgentIds] = useState<string[]>([]);
  // [SID:4681] — after a make: the project exists but some grants failed (the count) · null = nothing to say. Shown beside the
  // trigger (the dialog closed and the switch happened — the project is real; the missing grants are given again in the project's settings).
  const [createProjectNotice, setCreateProjectNotice] = useState<string | null>(null);
  // [SID:4681] (D3 · piece ③) — the folder picked in the app's chooser for the new project (app only · the field is not drawn in a
  // browser · not a draft: a path the app handed to THIS page is the only one it accepts — `not_picked` otherwise); kept on this Mac
  // right after the make (`setProjectFolder`) and sent as the project's `workdir_hint` (① · shown as text, never opened by the server)
  const [newProjectFolder, setNewProjectFolder] = useState<string | null>(null);
  // [SID:4681] ③ — the project exists but the folder could not be kept on this Mac (Yuna §H: its own line, apart from the grants' one)
  const [createProjectFolderNotice, setCreateProjectFolderNotice] = useState<string | null>(null);

  // story #3147(doc mobile-switcher-redesign-spec-4758744a §③) — 검색 state 신규. 데스크톱
  // UnifiedSwitcher(lg:)는 이 필드를 안 쓰므로(호출부가 안 읽으면 그냥 죽은 값) 회귀 0.
  const [searchQuery, setSearchQuery] = useState('');

  const [otherOrgProjects, setOtherOrgProjects] = useState<Record<string, ProjectSwitcherItem[]>>({});
  const [loadingOrgIds, setLoadingOrgIds] = useState<Set<string>>(new Set());
  // story #2468(P0, 2026-08-06 미르코 라이브 재현) — 프로젝트 생성 「무반응」의 정체는 조용한
  // 403이었다. 실패를 담아 다이얼로그에 명시로 보여준다(어떤 실패든 침묵하지 않는 게 근본 — a
  // 만으론 다음 다른 실패가 또 조용히 묻힌다).
  const [createProjectError, setCreateProjectError] = useState<string | null>(null);
  // [SID:4681] (Yuna §K · PO 10-14 · walk 7): the plan's project limit (402 PLAN_LIMIT_EXCEEDED) is not a «try again later» — it has its own banner
  const [createProjectLimit, setCreateProjectLimit] = useState<{ limit: number; free: boolean } | null>(null);
  const [createProjectLimitNonce, bumpCreateProjectLimitNonce] = useRenderNonce();
  // story #2544 — switchOrg/switchOrgAndProject는 `localOrgId`를 optimistic으로 먼저 찍고
  // (아래 참고) try에 catch 없이 finally만 있었다. `fetch` 자체가 던지면(네트워크 실패 등)
  // else 분기(revert)를 절대 못 타 — 실제 전환은 실패했는데 드롭다운은 "전환됨"으로 영구
  // 고정된다(카디르 QA 라이브 재현의 정확한 모양: 선택·체크는 되는데 다음 org로 실제 안 감).
  // #2468이 프로젝트 생성 경로에서 이미 고친 것과 같은 클래스(침묵 실패) — 여기 재발.
  const [switchOrgError, setSwitchOrgError] = useState<string | null>(null);

  const [localOrgId, setLocalOrgId] = useState<string | undefined>(currentOrgId);

  useEffect(() => {
    setLocalOrgId(currentOrgId);
  }, [currentOrgId]);

  const currentOrg = orgs.find((o) => o.orgId === localOrgId);
  const otherOrgs = orgs.filter((o) => o.orgId !== localOrgId);
  // [SID:4681] (Kadir codex · PO (나)): only an org owner/admin may grant (the server's rule) — a member sees no check list and no grant
  // is sent (every one would be a 403, and the «접근 권한» screen the notice names is owner/admin only too)
  const canGrantAccess = canGrantProjectAccess(currentOrg?.role);

  const displayOrg = currentOrg?.orgName ?? 'Organization';

  // story #2093 후속 — `projects`(서버 `/me/memberships`, JWT "현재 org" 클레임 스코프) prop은
  // localOrgId(=URL 경로 resolve 결과, #2093 이후)와 다른 org를 가리킬 수 있다(cross-org 진입 —
  // 계정 상태가 stale하거나 초대/딥링크로 다른 org에 들어온 경우). 그 상태에서 `projects`를
  // 그대로 "현재 조직 섹션"에 그리면 다른 org의 프로젝트가 마치 이 org 소속인 것처럼 보인다
  // (라이브 재현: 계정상태=HITL Dogfood, URL=뭉클랩일 때 "뭉클랩" 헤더 아래 "Dogfood Project"가
  // 뜸). "다른 조직"에 이미 있는 X-Org-Id lazy-fetch를 현재 조직에도 똑같이 적용해 스코프
  // 불일치 자체를 없앤다 — 정본은 항상 방금 그 org로 헤더를 찍어 다시 조회한 응답이다.
  const currentOrgFetched = localOrgId ? otherOrgProjects[localOrgId] : undefined;
  const currentOrgLoading = localOrgId ? loadingOrgIds.has(localOrgId) : false;
  // fetch 전(혹은 org 없음)엔 서버 prop을 낙관적으로 보여준다 — 대부분(같은 org)은 이 값이 곧
  // fetch 결과와 같아 깜빡임이 없고, 다르면 fetch 완료 즉시 정본으로 교체된다.
  const currentOrgProjects = currentOrgFetched ?? projects;
  const currentProject = currentOrgProjects.find((p) => p.projectId === currentProjectId);
  const displayProject = currentProject?.projectName ?? '';
  // story #3147 — 검색은 표시용 파생일 뿐(currentOrgProjects 원본은 그대로 두고 필터 뷰만
  // 만든다) — 현재 프로젝트 판정(currentProject 등)이 검색어에 영향받지 않게.
  const filteredCurrentOrgProjects = searchQuery.trim()
    ? currentOrgProjects.filter((p) => p.projectName.toLowerCase().includes(searchQuery.trim().toLowerCase()))
    : currentOrgProjects;

  useEffect(() => {
    if (!open) return;
    const orgsToFetch = localOrgId ? [{ orgId: localOrgId }, ...otherOrgs] : otherOrgs;
    for (const org of orgsToFetch) {
      if (otherOrgProjects[org.orgId] !== undefined || loadingOrgIds.has(org.orgId)) continue;
      setLoadingOrgIds((prev) => new Set([...prev, org.orgId]));
      fetchWithAuth(`/api/projects`, { headers: { 'X-Org-Id': org.orgId } })
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { data?: Array<{ id?: string; projectId?: string; name?: string; projectName?: string }> } | null) => {
          const mapped = (data?.data ?? []).map((p) => ({
            projectId: p.id ?? p.projectId ?? '',
            projectName: p.name ?? p.projectName ?? '',
          }));
          setOtherOrgProjects((prev) => ({ ...prev, [org.orgId]: mapped }));
        })
        .catch(() => {
          setOtherOrgProjects((prev) => ({ ...prev, [org.orgId]: [] }));
        })
        .finally(() => {
          setLoadingOrgIds((prev) => { const n = new Set(prev); n.delete(org.orgId); return n; });
        });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, localOrgId]);

  async function switchOrg(nextOrgId: string) {
    if (!nextOrgId || nextOrgId === localOrgId || pending) return;
    const prevOrgId = localOrgId;
    setPending(true);
    setSwitchOrgError(null);
    setLocalOrgId(nextOrgId);
    try {
      const res = await switchOrgSession(nextOrgId); // story 4778 — the page's one flight
      const json = await res.json().catch(() => null) as { data?: { ok?: boolean } } | null;
      if (res.ok && json?.data?.ok) {
        // story #2468(a) — 이 경로는 대상 org의 특정 프로젝트를 아직 모른다(그건 이후
        // switchProject/createProject가 정한다). 전환 前 org의 project_id를 그대로 두면
        // fetch 인터셉터(project-context-client.ts)가 그 stale id를 X-Project-Id로 계속
        // 실어 보내 — 새 org엔 없는 프로젝트라 BE가 403(멤버십 검증 실패)을 낸다. 실측:
        // 0-프로젝트 org로 전환 후 "새 프로젝트" 생성 시도가 이 stale 헤더 때문에 조용히 막혔다.
        if (typeof window !== 'undefined') window.sessionStorage.removeItem(TAB_PROJECT_STORAGE_KEY);
        router.refresh();
      } else {
        setLocalOrgId(prevOrgId);
        setSwitchOrgError(tSwitcher('switcherSwitchOrgError'));
      }
    } catch {
      // story #2544 — fetch 자체 실패(네트워크 등)도 실패다. catch 없이 finally만 있으면
      // 위 optimistic setLocalOrgId(nextOrgId)가 절대 안 풀린다(핵심 재현 지점).
      setLocalOrgId(prevOrgId);
      setSwitchOrgError(tSwitcher('switcherSwitchOrgError'));
    } finally {
      setPending(false);
    }
  }

  async function switchOrgAndProject(nextOrgId: string, projectId: string) {
    if (pending) return;
    const prevOrgId = localOrgId;
    setPending(true);
    setSwitchOrgError(null);
    setLocalOrgId(nextOrgId);
    try {
      const orgRes = await switchOrgSession(nextOrgId); // story 4778
      if (!orgRes.ok) {
        setLocalOrgId(prevOrgId);
        setSwitchOrgError(tSwitcher('switcherSwitchOrgError'));
        return;
      }
      await switchProjectSession(projectId).catch(() => null); // story 4778
      if (typeof window !== 'undefined') window.sessionStorage.setItem(TAB_PROJECT_STORAGE_KEY, projectId);
      // story #2212 — proxy.ts가 "프로젝트 미확定" 404 대신 /org-briefing?next=<원 목적지>로
      // 보낸 경우, 여기서 그 next를 읽어 프로젝트 선택 "직후" 원래 가려던 곳으로 돌려보낸다
      // ("고르면 여기로 돌아온다"). CURRENT_PROJECT_COOKIE는 위 switch-project 응답이 이미
      // Set-Cookie로 반영했으므로 이 시점에 next로 이동하면 그 목적지는 정상 해소된다.
      const nextRaw = searchParams.get('next');
      const nextTarget = isSafeInternalPath(nextRaw) ? nextRaw : null;
      if (nextTarget) {
        router.push(nextTarget);
        // story 5031 — the same order as the general path below (`push` then `refresh`): the organization changed, and the shell (its layout) is not re-rendered by a push — only a refresh brings the new organization's
        // props, which is what mounts the page body anew (dashboard-shell.tsx keys it by the shell's organization). Without it this one way left the destination under the OLD organization's header and data.
        router.refresh();
        return;
      }
      const sp = withProjectAgnosticParams(searchParams);
      sp.set('p', projectId);
      const newOrgSlug = orgs.find((o) => o.orgId === nextOrgId)?.orgSlug;
      const newSlug = newOrgSlug ? await fetchProjectSlug(projectId) : null;
      const switchedPath = newOrgSlug && newSlug ? withSwitchedSlugs(pathname, currentOrg?.orgSlug, newOrgSlug, newSlug) : null;
      pushWithPendingTarget(`${switchedPath ?? pathname}?${sp.toString()}`, projectId); // story #4226 — 커밋 전 탭 링크가 옛 프로젝트를 박지 않게
      router.refresh();
    } catch {
      // story #2544 — switchOrg와 동일 함정: orgRes 이후(switch-project/slug 해소/router.push)
      // 어디서든 던지면 org는 이미 전환됐는데 UI만 이전 상태로 안 돌아가는 반쪽짜리 실패가 된다.
      // org 전환 자체는 이미 성공했을 수 있어 prevOrgId로 되돌리지 않는다 — 다음 router.refresh
      // (사용자가 재시도·재진입 시)가 실제 서버 상태를 다시 반영하게 둔다. 에러만 명시한다.
      setSwitchOrgError(tSwitcher('switcherSwitchOrgError'));
    } finally {
      setPending(false);
    }
  }

  async function switchProject(nextProjectId: string) {
    if (!nextProjectId || nextProjectId === currentProjectId || pending) return;
    setPending(true);
    try {
      if (typeof window !== 'undefined') window.sessionStorage.setItem(TAB_PROJECT_STORAGE_KEY, nextProjectId);
      // story #2212 — next 목적지는 middleware가 CURRENT_PROJECT_COOKIE를 보고 판정하므로,
      // 기존 경로(낙관적 push 먼저·fetch 나중)와 달리 여기선 push 전에 반드시 fetch가 반영돼야
      // 한다(안 그러면 next로 이동해도 쿠키가 아직 안 실려 다시 같은 처방으로 튕긴다).
      const nextRaw = searchParams.get('next');
      const nextTarget = isSafeInternalPath(nextRaw) ? nextRaw : null;
      if (nextTarget) {
        await switchProjectSession(nextProjectId).catch(() => null); // story 4778
        router.push(nextTarget);
        return;
      }
      const sp = withProjectAgnosticParams(searchParams);
      sp.set('p', nextProjectId);
      const orgSlug = currentOrg?.orgSlug;
      const newSlug = orgSlug ? await fetchProjectSlug(nextProjectId) : null;
      const switchedPath = orgSlug && newSlug ? withSwitchedSlugs(pathname, orgSlug, orgSlug, newSlug) : null;
      pushWithPendingTarget(`${switchedPath ?? pathname}?${sp.toString()}`, nextProjectId); // story #4226 — 커밋 전 탭 링크가 옛 프로젝트를 박지 않게
      await switchProjectSession(nextProjectId).catch(() => null); // story 4778
      router.refresh();
    } finally {
      setPending(false);
    }
  }

  /**
   * [SID:4681] (D3 · piece ②) — right after the project is made, each checked agent gets a grant (the existing endpoint, one call
   * each · POST /api/projects/{id}/access {member_id}); 409 (already granted) counts as done. A failed grant does not undo the
   * project: the count goes to `createProjectNotice`, the dialog closes and the switch happens as before.
   */
  async function grantAgents(projectId: string, agentIds: string[]): Promise<{ granted: number; failed: number }> {
    let granted = 0;
    let failed = 0;
    for (const memberId of agentIds) {
      try {
        const r = await fetchWithAuth(`/api/projects/${projectId}/access`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ member_id: memberId, org_member_id: null, permission: 'granted' }),
        });
        if (r.ok || r.status === 409) granted += 1;
        else failed += 1;
      } catch {
        failed += 1;
      }
    }
    return { granted, failed };
  }

  /**
   * [SID:4681] (D3 · piece ③) — the folder, kept on this Mac by the app (D1 `setProjectFolder`: the app checks the path again — one its
   * own chooser handed to this page, inside home, not its own folder). `{problem}` or no app or a throw = not kept: the project stays,
   * the notice says so (the agent picks a folder when it starts — 4565). True when kept.
   */
  async function keepProjectFolder(projectId: string, folder: string): Promise<boolean> {
    const app = desktopApp();
    if (!app) return false;
    try {
      const r = await app.setProjectFolder({ projectId, path: folder });
      return 'ok' in r && r.ok === true;
    } catch {
      return false;
    }
  }

  async function createProject(name: string, description: string, opts: { agentIds?: string[]; folder?: string | null } = {}): Promise<boolean> {
    if (!name.trim() || creating) return false;
    setCreating(true);
    setCreateProjectError(null);
    setCreateProjectLimit(null);
    setCreateProjectNotice(null);
    setCreateProjectFolderNotice(null);
    const folder = opts.folder === undefined ? newProjectFolder : opts.folder;
    try {
      const res = await fetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          description: description.trim() || null,
          ...(currentOrgId ? { org_id: currentOrgId } : {}),
          // [SID:4681] ③: the picked folder as the project's text hint (① · 5061) — only when one was picked, and with home as `~`
          // (PO 5067 review): the hint is a server value every project member reads, so the Mac user's name never rides in it (the
          // setup's defaultWorkdirHint is `~/…` too); the app's own setProjectFolder below gets the absolute path
          ...(folder ? { workdir_hint: homeAsTilde(folder) } : {}),
        }),
      });
      if (!res.ok) {
        // story #2468(b, 근본) — 예전엔 여기서 그냥 false만 반환했다. 호출부(unified-switcher.tsx·
        // context-switcher-chip.tsx)는 그 결과를 `void`로 버려 실패가 화면 어디에도 안 뜨고
        // 다이얼로그만 그대로 남았다 — "버튼 무반응"으로 보인 정체. 원인이 뭐든(403/기타) 침묵
        // 하지 않는다: (a)가 이번 원인(stale project_id 헤더)은 없앴지만, 다음 다른 실패가 또
        // 조용히 묻히지 않도록 실패 표시 자체를 근본으로 남긴다.
        // [SID:4681] (Yuna §K): only the plan's project limit (402 PLAN_LIMIT_EXCEEDED) gets the upgrade banner — the dialog keeps what was
        // typed and picked; every other failure (5xx · network · 403) keeps the one line above
        const limit = res.status === 402 ? await planLimitOf(res) : null;
        if (limit) {
          setCreateProjectLimit(limit);
          bumpCreateProjectLimitNonce();
          return false;
        }
        setCreateProjectError(tSwitcher('switcherCreateProjectError'));
        return false;
      }
      const data = await res.json() as { id?: string; data?: { id: string } };
      const newId = data.id ?? data.data?.id;
      // [SID:4681] ③: the folder first — kept on this Mac under the new project's id (before the grants: the folder is the app's
      // one-call hand, the grants are n server calls)
      if (newId && folder && !(await keepProjectFolder(newId, folder))) setCreateProjectFolderNotice(tSwitcher('switcherFolderNotSaved'));
      // [SID:4681]: the grants before the dialog closes (the person sees «만드는 중» until the agents are in)
      const agentIds = opts.agentIds ?? newProjectAgentIds;
      if (newId && canGrantAccess && agentIds.length > 0) {
        const r = await grantAgents(newId, agentIds);
        if (r.failed > 0) setCreateProjectNotice(tSwitcher('switcherAccessPartial', { failed: r.failed }));
      }
      setCreateProjectOpen(false);
      clearNewProjectDraft();
      setNewProjectAgentIds([]);
      setNewProjectFolder(null);
      setCreateProjectError(null);
      if (newId) await switchProject(newId);
      else router.refresh();
      return true;
    } catch {
      setCreateProjectError(tSwitcher('switcherCreateProjectError'));
      return false;
    } finally {
      setCreating(false);
    }
  }

  function handleOrgCreated(orgId: string) {
    window.location.href = `/onboarding?step=project&orgId=${orgId}`;
  }

  // story #3147 — 닫힐 때 검색어를 비운다(다음에 열었을 때 지난 검색이 남아 목록이 이유
  // 없이 걸러진 채로 보이는 것 방지). 데스크톱(UnifiedSwitcher)은 검색 UI 자체가 없어
  // searchQuery를 읽지 않으므로 이 초기화가 그쪽엔 아무 영향이 없다.
  function setOpenAndClearSearch(nextOpen: boolean) {
    setOpen(nextOpen);
    if (!nextOpen) setSearchQuery('');
  }

  // story #2468(b) — 다이얼로그를 열고 닫을 때마다 이전 실패 문구를 지운다. 안 지우면 재시도
  // 성공 뒤 다시 열었을 때(취소→재오픈) 낡은 에러가 새 시도처럼 보일 수 있다.
  function setCreateProjectOpenAndClearError(nextOpen: boolean) {
    setCreateProjectError(null);
    setCreateProjectLimit(null);
    if (nextOpen) { setNewProjectAgentIds([]); setCreateProjectNotice(null); setNewProjectFolder(null); setCreateProjectFolderNotice(null); } // [SID:4681]: every box off · no folder each time the dialog opens · the last make's notices go (Yuna §F · §H)
    setCreateProjectOpen(nextOpen);
  }

  return {
    pending,
    open, setOpen: setOpenAndClearSearch,
    createOrgOpen, setCreateOrgOpen,
    createProjectOpen, setCreateProjectOpen: setCreateProjectOpenAndClearError,
    createProjectError,
    createProjectLimit,
    createProjectLimitNonce,
    createProjectNotice, // [SID:4681]
    createProjectFolderNotice, // [SID:4681] ③
    switchOrgError,
    newProjectName, setNewProjectName,
    newProjectDesc, setNewProjectDesc,
    newProjectAgentIds, setNewProjectAgentIds, // [SID:4681]
    canGrantAccess, // [SID:4681] (PO (나)): the check list is drawn only for an owner/admin
    newProjectFolder, setNewProjectFolder, // [SID:4681] ③ (app only)
    clearNewProjectDraft,
    creating,
    searchQuery, setSearchQuery,
    otherOrgProjects,
    loadingOrgIds,
    currentOrg,
    currentProject,
    currentOrgProjects,
    filteredCurrentOrgProjects,
    currentOrgLoading: currentOrgLoading && currentOrgFetched === undefined,
    otherOrgs,
    displayOrg,
    displayProject,
    currentProjectId,
    switchOrg,
    switchOrgAndProject,
    switchProject,
    createProject,
    handleOrgCreated,
  };
}
