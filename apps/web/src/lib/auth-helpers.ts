import { cache } from 'react';
import { cookies } from 'next/headers';
import { gatewayUpstreamHeaders } from './gateway-token';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type User = any;

export const CURRENT_PROJECT_COOKIE = 'sprintable_current_project_id';

export interface ProjectMembership {
  id: string;
  org_id: string;
  project_id: string;
  project_name: string;
}

export function resolveCurrentProjectMembership(
  memberships: ProjectMembership[],
  currentProjectId: string | null,
): ProjectMembership | null {
  if (currentProjectId) {
    const explicitMembership = memberships.find((membership) => membership.project_id === currentProjectId);
    if (explicitMembership) return explicitMembership;
  }

  // explicit cookie가 없더라도 active membership이 하나뿐이면 그 membership이 current project가 된다.
  if (memberships.length === 1) {
    const [onlyMembership] = memberships;
    return onlyMembership ?? null;
  }

  // 다중 membership에서는 명시적 선택 없이는 current project를 암묵적으로 고르지 않는다.
  return null;
}

async function getCurrentProjectIdCookie() {
  const cookieStore = await cookies();
  return cookieStore.get(CURRENT_PROJECT_COOKIE)?.value ?? null;
}

// story #3926 — getMyProjectMemberships·getMyMembershipContext·getMyTeamMember은 실
// 소비처 0(grep 확認 — team-members/route.ts는 getServerSession을 직접 쓰고, 이 함수들을
// 안 부른다. route.test.ts의 getMyTeamMember 목은 route.ts가 실제로 안 부르는 죽은
// 픽스처). 그래서 project_name 폴백은 실 렌더 경로가 없어 next-intl 배선(no-fiction —
// 없는 렌더 경로에 검증 못 할 t() 배선을 새로 짓지 않음) 대신 한국어 리터럴로만 고친다.
export const getMyProjectMemberships = cache(async (// eslint-disable-next-line @typescript-eslint/no-explicit-any -- @supabase/supabase-js not in web package.json
  db: any, user: User): Promise<ProjectMembership[]> => {
  const { data, error } = await db
    .from('team_members')
    .select('id, org_id, project_id, projects(id, name)')
    .eq('user_id', user.id)
    .eq('type', 'human')
    .eq('is_active', true)
    .order('created_at', { ascending: true });

  if (error || !data) return [];

  return data
    .map((membership) => {
      const project = Array.isArray(membership.projects)
        ? membership.projects.find(Boolean)
        : membership.projects;

      return {
        id: membership.id as string,
        org_id: membership.org_id as string,
        project_id: membership.project_id as string,
        project_name: (project as { id: string; name: string } | null)?.name ?? '이름 없는 프로젝트',
      };
    })
    .filter((membership) => Boolean(membership.project_id));
});

export interface MembershipContext {
  me: {
    id: string;
    org_id: string;
    project_id: string;
    project_name: string;
  } | null;
  memberships: ProjectMembership[];
}

/**
 * 한 번의 호출로 memberships + current team member를 함께 반환.
 * Layout에서 duplicate fetch를 방지한다.
 */
export async function getMyMembershipContext(// eslint-disable-next-line @typescript-eslint/no-explicit-any -- @supabase/supabase-js not in web package.json
  db: any, user: User): Promise<MembershipContext> {
  const memberships = await getMyProjectMemberships(db, user);
  const me = await resolveTeamMemberFromMemberships(db, user, memberships);
  return { me, memberships };
}

/**
 * 현재 auth user의 team_member를 조회.
 * 없으면 자동 생성 (온보딩에서 누락된 케이스 fallback).
 */
export const getMyTeamMember = cache(async (// eslint-disable-next-line @typescript-eslint/no-explicit-any -- @supabase/supabase-js not in web package.json
  db: any, user: User) => {
  const memberships = await getMyProjectMemberships(db, user);
  return resolveTeamMemberFromMemberships(db, user, memberships);
});

async function resolveTeamMemberFromMemberships(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- @supabase/supabase-js not in web package.json
  db: any,
  user: User,
  memberships: ProjectMembership[],
) {
  const currentProjectId = await getCurrentProjectIdCookie();

  if (memberships.length > 0) {
    const selectedMembership = resolveCurrentProjectMembership(memberships, currentProjectId);
    if (!selectedMembership) return null;

    return {
      id: selectedMembership.id,
      org_id: selectedMembership.org_id,
      project_id: selectedMembership.project_id,
      project_name: selectedMembership.project_name,
    };
  }

  // fallback self-heal은 레거시/온보딩 누락 복구용으로만 사용한다.
  // current project cookie는 기존 membership 선택에만 사용하며,
  // membership이 0개인 상태에서는 권한 부여 source로 신뢰하지 않는다.
  const { data: orgMember } = await db
    .from('org_members')
    .select('org_id')
    .eq('user_id', user.id)
    .maybeSingle();

  if (!orgMember) return null;

  const { data: projects, error: projectsError } = await db
    .from('projects')
    .select('id, name')
    .eq('org_id', orgMember.org_id)
    .order('created_at', { ascending: true })
    .limit(2);

  if (projectsError) return null;

  // 다중 프로젝트 org에서는 명시적 project membership이 없는 사용자를
  // 자동으로 아무 프로젝트에 붙이지 않는다.
  if (!projects || projects.length !== 1) return null;

  const [project] = projects;
  if (!project) return null;

  const { checkMemberLimit } = await import('./check-feature');
  const memberCheck = await checkMemberLimit(db, orgMember.org_id);
  if (!memberCheck.allowed) return null;

  const { getTranslations } = await import('next-intl/server');
  const tc = await getTranslations('common');
  const name = user.user_metadata?.name
    || user.user_metadata?.full_name
    || user.email
    || tc('unknown');

  const { data: memberId, error: rpcError } = await db
    .rpc('ensure_my_team_member', {
      _org_id: orgMember.org_id,
      _project_id: project.id,
      _name: name,
    });

  if (rpcError || !memberId) return null;

  return {
    id: memberId as string,
    org_id: orgMember.org_id as string,
    project_id: project.id as string,
    project_name: project.name as string,
  };
}

export interface AuthContext {
  id: string;
  org_id: string;
  project_id: string;
  project_name: string;
  type?: 'human' | 'agent';
  scope?: string[];
  rateLimitExceeded?: boolean;
  rateLimitRemaining?: number;
  rateLimitResetAt?: number;
}

// story 7d6b770b: authz-only(org/project 스코프만 필요) 라우트가 소비하는 축소 shape.
// id/project_name/type/scope는 light path(JWT claim)에선 안 채워지므로 optional로 남긴다 —
// 이 필드들이 실제로 필요한 라우트는 애초에 getOrgProjectAuthContext를 쓰면 안 된다(9건
// "needs_full_identity" 버킷은 getAuthContext 유지).
export type OrgProjectAuthContext = Pick<AuthContext, 'org_id' | 'project_id' | 'type'>
  & Partial<Pick<AuthContext, 'id' | 'project_name' | 'scope' | 'rateLimitExceeded' | 'rateLimitRemaining' | 'rateLimitResetAt'>>;

function getRawApiKey(request: Request): string | null {
  // x-api-key 헤더는 Authorization 헤더가 CDN에서 strip될 때를 위한 fallback
  const authHeader = request.headers.get('Authorization');
  const xApiKey = request.headers.get('x-api-key');
  return authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : (xApiKey ?? null);
}

async function resolveApiKeyAuthContext(rawApiKey: string, request: Request): Promise<AuthContext | null> {
  try {
    const { fastapiCall } = await import('@sprintable/storage-api');
    // story 5215 — a second computer's request: this is often the FIRST call of a route, before anything of lib/storage is loaded, so its four headers are handed over here, from the request itself (none for an API key)
    const upstream = gatewayUpstreamHeaders(request.headers);
    const apiKeyMember = await fastapiCall<{
      id: string; org_id: string; project_id: string | null; project_name: string | null;
      type: 'human' | 'agent'; scope?: string[];
    }>('GET', '/api/v2/me', rawApiKey, ...(Object.keys(upstream).length > 0 ? [{ headers: upstream }] : []));

    if (!apiKeyMember) return null;

    const { checkRateLimit } = await import('./rate-limiter');
    const { allowed, remaining, resetAt } = checkRateLimit(apiKeyMember.id);
    return {
      id: apiKeyMember.id,
      org_id: apiKeyMember.org_id,
      // story 5216 (piece A): a second computer bound to the whole organization has no project — `null` from `/me` is the empty string here, as for a person with none (never a default project)
      project_id: apiKeyMember.project_id ?? '',
      project_name: apiKeyMember.project_name ?? '',
      type: apiKeyMember.type,
      scope: apiKeyMember.scope,
      rateLimitExceeded: !allowed,
      rateLimitRemaining: remaining,
      rateLimitResetAt: resetAt,
    };
  } catch {
    // API key 인증 실패 — OAuth 경로로 계속(호출부가 판단)
    return null;
  }
}

async function resolveHumanAuthContextFromMe(accessToken: string): Promise<AuthContext | null> {
  const { fastapiCall } = await import('@sprintable/storage-api');
  // story 5041 (④ lap): a person who belongs to an organisation with NO project gets `project_id: null` from `/me` (it used to be the ORGANISATION's id standing in for a project — which the next call took for a project and
  // answered «project_ids not in org»). `AuthContext.project_id` stays a string for the 22 routes that read it: none is the empty string — a route that needs a project then says «project required» instead of «not found»
  const meData = await fastapiCall<{ id: string; org_id: string; project_id: string | null; project_name: string | null } | null>(
    'GET', '/api/v2/me', accessToken
  ).catch(() => null);
  if (!meData) return null;

  return {
    id: meData.id,
    org_id: meData.org_id,
    project_id: meData.project_id ?? '',
    project_name: meData.project_name ?? '',
    type: 'human' as const,
  };
}

/**
 * Dual auth: OAuth 또는 API Key로 인증
 *
 * 1. Authorization Bearer 토큰이 있으면 API Key 인증 시도
 * 2. 없으면 OAuth 세션 인증 시도
 * 3. 둘 다 실패하면 null 반환
 *
 * Rate limiting:
 * - 에이전트(API Key): 300 req/min
 * - 사람(OAuth): rate limit 없음
 *
 * @returns team_member context { id, org_id, project_id, project_name, type?, rateLimitExceeded? }
 */
export const getAuthContext = cache(async (request: Request): Promise<AuthContext | null> => {
  // 1. API Key 인증 — FastAPI /api/v2/me에 rawApiKey를 Bearer 토큰으로 전달
  const rawApiKey = getRawApiKey(request);
  if (rawApiKey) {
    const apiKeyContext = await resolveApiKeyAuthContext(rawApiKey, request);
    if (apiKeyContext) return apiKeyContext;
    // API key 인증 실패 — OAuth 경로로 계속
  }

  // 2. OAuth 세션 — JWT 쿠키 파싱
  const { getServerSession } = await import('./db/server');
  const session = await getServerSession();
  if (!session) return null;

  // FastAPI로 team member 조회
  return resolveHumanAuthContextFromMe(session.access_token);
});

/**
 * story 7d6b770b: getAuthContext의 경량 변형 — org/project 스코프 authz만 필요하고
 * member_id(id)/project_name/type/scope는 안 쓰는 BFF 라우트 전용("pure proxy gate"
 * 버킷, 63건 — FastAPI가 같은 토큰으로 재검증하므로 이 값들이 FE측 authz 결정에 쓰이지
 * 않는 라우트). JWT app_metadata에 org_id·project_id가 **둘 다** 있으면 GET /api/v2/me
 * 재호출 없이 그 claim을 쓴다(신규 네트워크 호출 0) — 없거나 malformed면 fail-closed로
 * 기존 /me 경로로 fallback(기능 무손, 절대 fail-open 아님).
 *
 * ⚠️기존 getAuthContext()의 계약/동작은 이 함수 도입으로 전혀 바뀌지 않는다(94개 기존
 * 호출부 무변경) — 이 함수를 명시적으로 opt-in한 라우트만 영향받는다.
 *
 * API 키(에이전트) 경로는 이 light path를 타지 않고 항상 기존 /me 경로를 그대로 쓴다 —
 * API 키는 이 JWT claim shape이 아니고, rate-limit 키잉(checkRateLimit)에 apiKeyMember.id가
 * 필요해 애초에 /me 응답이 필요하다.
 */
export const getOrgProjectAuthContext = cache(async (request: Request): Promise<OrgProjectAuthContext | null> => {
  const rawApiKey = getRawApiKey(request);
  if (rawApiKey) {
    const apiKeyContext = await resolveApiKeyAuthContext(rawApiKey, request);
    if (apiKeyContext) return apiKeyContext;
    // API key 인증 실패 — OAuth 경로로 계속
  }

  const { getServerSession } = await import('./db/server');
  const session = await getServerSession();
  if (!session) return null;

  if (session.org_id && session.project_id) {
    return {
      org_id: session.org_id,
      project_id: session.project_id,
      type: 'human' as const,
    };
  }

  // fail-closed: claim 없거나 malformed면 기존 /me 왕복으로 fallback(스킵 최적화 포기,
  // 기능은 항상 보존).
  return resolveHumanAuthContextFromMe(session.access_token);
});
