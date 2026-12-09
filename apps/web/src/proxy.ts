import { jwtVerify } from 'jose';
import { NextRequest, NextResponse } from 'next/server';
import { cookieBase, markSessionChanged, SP_AT_MAX_AGE_SECONDS } from '@/lib/auth/cookies';
import { SESSION_EXPIRED_REASON } from '@/lib/auth/session-redirect';
import { isSafeInternalPath } from '@/lib/auth/internal-path';
import { isRecentlySuperseded } from '@/lib/auth/switch-epoch';
import { carryOnToTarget, embeddedApiTarget, embeddedHostRefusal } from '@/lib/embedded-api-origin';
import { readNavV3FlagsFromEnv } from '@/lib/nav-v3-flags-server';
import { resolveNavV3Destinations } from '@/lib/nav-v3-destinations';
import { MIGRATED_RESOURCES, RENAMED_RESOURCES, RETIRED_RESOURCES } from '@/lib/legacy-resource-tables';
import { PHONE_LANDING_NEXT_PARAM, PHONE_LANDING_PATH, SHELL_COOKIE, SHELL_COOKIE_MAX_AGE_SECONDS, SHELL_NAV_HEADER } from '@/lib/phone-landing-address';
import { SESSION_UNCONFIRMED_PATH } from '@/lib/auth/session-unconfirmed';
import {
  fetchResolve,
  looksLikeWorkspaceSegment,
  resolveLegacyResourcePath,
  RESOLVE_CACHE_TTL_SECONDS,
  signResolveCache,
  SP_RESOLVE_CACHE_COOKIE,
  verifyResolveCache,
} from '@/lib/route-resolve';
import { formatServerTiming, isServerTimingEnabled, logServerTiming, MW_T0_HEADER, withServerTiming } from '@/lib/server-timing';
import { resolveLocale } from '@/i18n/locale-negotiation';
import { fastapiBaseUrl } from '@/lib/fastapi-url';

// story #2595 — connect-guide.txt는 static public asset이라 서버 컴포넌트가 아니고, i18n/request.ts의 getLocale()
// (next-intl RSC config · 비동기 cookies()/headers())을 못 부른다 — 이 파일(proxy)은 NextRequest 동기 API로 도는 별개
// 실행 경로다. story #4289 — 규칙 사본을 걷고 i18n/locale-negotiation.ts의 resolveLocale 하나를 같이 읽는다(값만 꺼내
// 넘김). 전엔 두 사본이 같이 «지원 목록 순서(en 먼저) · includes»라 «ko 첫째 · en 둘째» 브라우저가 영어 문서를 받았다.
function resolveConnectGuideLocale(request: NextRequest): string {
  return resolveLocale({ cookie: request.cookies.get('locale')?.value, acceptLanguage: request.headers.get('accept-language') });
}

const PUBLIC_EXACT = [
  '/',
  '/llms.txt',
  '/llms-full.txt',
  // story #4763 (PO 10-26) — the Mac app download for a person with no account (the first screen's «Mac 앱 받기»): a redirect to the file and nothing else, only where
  // DESKTOP_DOWNLOAD_ENABLED is on (route.ts §desktop/get/macos). EXACT, not a prefix — the card's /desktop/downloads/macos.json stays behind a session.
  '/desktop/get/macos',
  '/desktop/get/windows', // [SID:4998] the Windows app: the same public redirect (route.ts §desktop/get/windows) — EXACT
  '/desktop/get/linux', // [SID:4999] the Linux app: the same public redirect (route.ts §desktop/get/linux) — EXACT
  // story 5047 (C14) — the page the Mac app's quick-ask window (⌥Space) shows: a static shell with no data (app/quick/page.tsx). The window may show NO other page (desktop-electron/src/quick-ask.ts isQuickUrl), so a signed-out visit
  // must not be redirected to /login: the page itself says «로그인이 필요해요» (every data call behind it is still checked). EXACT, not a prefix.
  '/quick',
  // story 4915 (PR 2) — the «다시 시도» page the proxy rewrites an unconfirmed page load to (static, no data; a direct visit is harmless)
  '/session-unconfirmed',
  '/llms-baos.txt',
  // 45a5a006: 공개 정적 문서(app 자체 온보딩 가이드, 랜딩과 내용 상이해 리다이렉트 대상 아님) —
  // 누락 시 인증 미들웨어가 보호 라우트로 오인해 /login 307(공개 문서가 로그인 뒤에 묶이는 버그).
  '/onboarding-guide.txt',
  // story #2405/#2595 — 사용자용 연결 안내(채용 완료 화면 ②「깨우기」 카드가 이리로
  // 링크한다). 위와 같은 이유로 공개여야 한다 — 링크를 공유받은 사람이 로그인 벽에
  // 막히면 안 된다. 실제 공개 처리는 이 목록이 아니라 proxy() 맨 위의 locale-rewrite
  // 분기가 한다(그 분기가 이 pathname에 대해 항상 먼저 return하므로 이 목록엔 절대
  // 안 걸린다) — 그래도 "이 경로는 의도적으로 공개"라는 선언을 여기 남겨 두는 건,
  // 그 분기를 나중에 지우거나 옮길 때 이 목록을 훑는 사람이 왜 없어도 되는지
  // 헷갈리지 않게 하기 위함.
  '/connect-guide.txt',
  // story #2595 — the rewrite target files. Someone can request these directly (bookmark,
  // crawler, an old cached link) without going through the base /connect-guide.txt rewrite
  // above — without this, they'd fall through to the auth-protected branch and 307 to
  // /login (caught by the RED test in proxy.test.ts before this line was added).
  '/connect-guide.en.txt',
  '/connect-guide.ko.txt',
];

// Fully public paths — no token check at all
const PUBLIC_PREFIX = [
  // Auth endpoints — open by design
  '/api/auth/',
  '/api/oss/',
  '/api/webhook/',
  // Public doc share (b1574f5a) — unauthenticated token-based viewer + its data proxy
  '/api/public/',
  // UI public routes
  '/share/',
  '/login',
  // story 4891 — `/signup` is not listed any more: next.config.ts redirects it to `/register` before this proxy runs, and a public `/signup` prefix made the workspace pages of any
  // organization with the slug `signup` (or `signup-2`) public. `signup` is NOT a reserved workspace slug: with the prefix gone it is an ordinary slug, and reserving it would break the
  // organizations that already have it (looksLikeWorkspaceSegment would stop resolving their pages).
  '/register',
  '/forgot-password',
  '/reset-password',
  '/verify-email',
  // story #ab2a503f — 이메일 확인 링크가 여는 착지 페이지. 클릭 시점엔 세션이 없는 게
  // 정상(위 /verify-email·/reset-password와 동일 이유).
  '/set-password/confirm',
  // story #3923 — onboarding_activation.py가 실 온보딩 메일에 심는 실 구독해지 링크
  // (`{app_url}/unsubscribe?token=...`)의 착지 페이지. unsubscribe/page.tsx 자체 주석이
  // "이메일 링크 클릭이 진입점이라 세션이 없을 수 있다"고 명시(verify-email과 동형)하는데
  // 이 목록에 없어 실제로는 비로그인 방문자가 /login 307로 튕겨 나갔다(#3923 캡처 中 실측
  // 발견 — 「이 화면은 pre-auth」라는 코드 주석 전제가 실제 라우팅과 어긋난 사각).
  '/unsubscribe',
  '/auth/callback',
  '/auth/login',
  // story 26170479: 세션을 만드는 공개 엔드포인트(호출 시점엔 세션이 없는 게 정상) — 누락
  // 시 위 인증가드가 보호 라우트로 오인해 /login 307(민군 축c 실측으로 발견).
  '/auth/native',
  // e-mobile-oauth-native-handoff-contract §5/§10.1 — 격리 rail consume 착지도 동일하게 세션
  // 생성 전 호출된다(/auth/native와 같은 이유, PR#2224 교훈 선제 적용).
  '/auth/oauth-handoff',
  // §10.2: App Link/Universal Link 검증파일 — OS 레벨 검증기가 인증 쿠키 없이 호출.
  '/.well-known/',
  '/apple-app-site-association',
  // [P1] iOS TestFlight 구글 로그인 후 404 인시던트 — AASA 미서빙으로 유니버설 링크 복귀가
  // 실패하면 인앱 브라우저가 이 경로를 직접 로드한다(?code=...). native 핸드오프 콜백은
  // 이 응답에 웹 세션 쿠키를 절대 세팅하지 않으므로(route.ts §7.4/§10.1 — 격리 rail) 쿠키가
  // 없는 게 정상 — /auth/native·/auth/oauth-handoff(story 26170479/PR#2224)와 동일한
  // "세션 생성 전 라우트가 보호 라우트로 오인돼 307" 결함 클래스. 실측(next start + curl)으로
  // 발견: 이 목록 누락 시 /login?next=%2Fnative%2Foauth-return 307로 튕겨 폴백 페이지가
  // 렌더되지 않았다.
  '/native/oauth-return',
  // story 4712 — «브라우저 이어받기»: the Mac app opens this in the browser at its first run, often with no web session yet. The page checks
  // the session itself (no session → the plain sign-in with `next` back here, no «session expired» banner) and makes no code — only its POST does.
  '/native/continue',
  '/invite',
  '/internal-dogfood',
  '/terms',
  '/privacy',
  // story #2606 — 결제 화면(Toss 체크아웃 다이얼로그)·푸터에서 링크되는 공개 법적 문서.
  // /terms·/privacy처럼 로그인 없이 봐야 하는데, 새 라우트 추가 시 이 목록 등록을
  // 놓치면(위 두 개와 별개 가드 — route-resolve.ts RESERVED_FIRST_SEGMENTS와는 다른 축)
  // 방문자가 보호 라우트로 오인돼 /login 307로 튕긴다.
  '/refund-policy',
  // [SID:3807] 슬라이스12 AC2(PO 確定 2026-09-11) — 데스크톱 컴패니언(sprintable-mobile)의
  // check_for_updates가 인증 세션 없이 호출하는 업데이트 매니페스트 자리. 실 파일은 mobile
  // 레포 CI(PR #95)가 만들어 GCS 공개읽기 버킷에 올린 걸 이 경로가 그대로 중계만 한다
  // (route.ts §desktop/updates/macos.json, 본문 desktop-updates.ts).
  '/desktop/updates/',
];

/**
 * story 4891 — a public prefix without a trailing «/» names a PAGE and what is under it (`/login`, `/login/…`), not every path that merely starts with those letters. It was a plain
 * `startsWith`, so `/login-2/…` was public too — and a reserved workspace slug gets the suffix `-2` (an organization named «login» or «signup» becomes `login-2` / `signup-2`):
 * its workspace pages would skip the session check here. A prefix that ends with «/» (`/api/auth/`, `/.well-known/`) still matches by `startsWith`. (No real route started with a
 * public prefix without a «/» after it — checked against `app/` when this changed.)
 */
export function matchesPublicPrefix(pathname: string, prefix: string): boolean {
  if (prefix.endsWith('/')) return pathname.startsWith(prefix);
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export const SP_AT_COOKIE = 'sp_at';
export const SP_RT_COOKIE = 'sp_rt';

function getJwtSecretBytes(): Uint8Array {
  const secret = process.env['JWT_SECRET'] ?? '';
  return new TextEncoder().encode(secret);
}

async function verifyAccessToken(token: string): Promise<{ exp?: number } | null> {
  try {
    const { payload } = await jwtVerify(token, getJwtSecretBytes());
    if (payload['type'] !== 'access') return null;
    return { exp: payload.exp };
  } catch {
    return null;
  }
}

// @/lib/auth-helpers.ts 의 CURRENT_PROJECT_COOKIE 와 동일 값 — 그 모듈은 next/headers(cookies())
// 를 top-level import 해 proxy.ts(별도 번들 경계)로 끌어오면 런타임 불일치 위험이 있어 리터럴만
// 복제(둘 다 이 문자열이 바뀔 일은 없음 — 서버-발급 세션 쿠키 이름).
const CURRENT_PROJECT_COOKIE = 'sprintable_current_project_id';

// ⛔카디르 QA 2차 재진단(2026-08-09, 실측 8회 재현 — bare /flow·되돌이 전부 여전히 org-briefing
// 튕김) — 옛 getOrgIdFromAccessToken()이 JWT app_metadata.org_id 클레임을 직접 디코드했는데,
// 멀티org 계정은 이 클레임이 **로그인 시점 org로 고정**돼 세션이 실제로 일하는 org(=/api/v2/me
// 검증값)와 달라질 수 있다(curl 대조: JWT org로 X-Org-Id 조회→404, me.org_id로 조회→200 —
// layout.tsx는 이미 /api/v2/me를 써서 이 함정을 안 밟았다). 같은 SSOT(/api/v2/me)로 맞춘다 —
// JWT 클레임 직접 디코드 대신 실 조회.
/**
 * What `/api/v2/me` says about this session's organization — three answers, not two (story 4714 AC6):
 *  · `org`     the server answered and the person works in `orgId`;
 *  · `none`    the server answered 404 NOT_FOUND with `reason: 'no_membership'` (`me.py`): the account exists but has no organization yet — a brand-new person;
 *  · `unauthenticated` story 4890 — the server answered 401: it does not know this session (an access token that still verifies by its signature, but whose account is gone — a deleted account's old phone session — or whose session the server ended). That is an EXPIRY, not «unknown»: a page load goes to the sign-in like any other ended session;
 *  · `unknown` anything else (a 5xx, a network error, a 200 without an org, a 404 that is not that answer): the call did not tell us — `why` names which
 *    (a fixed word, never a value: it goes to the log), `transient` says whether it is the kind that a second look can mend (a 5xx · a network
 *    error) as opposed to an answer the server meant (a 4xx — e.g. `membership_elsewhere`: the session names an organization the person does not belong to — or a 200 that names
 *    no organization: `/` would go on to the authenticated layout, read the same answer as «no organization» and send the person to the onboarding).
 * Only `none` may send a person to the onboarding: an `unknown` is a moment of trouble, and an organization member must never be bounced to
 * «create an organization» because of it. Since story 4762 a TRANSIENT unknown is not left on a Next 404 either: a flat address goes back to `/` (the session
 * picks the road again) — see `redirectLegacyResourcePath`. A meant answer passes through as before (`/` would send that person to the authenticated layout's
 * own `/me` 404 → onboarding, where they could create an organization they do not need).
 */
type OrgLookup = { kind: 'org'; orgId: string } | { kind: 'none' } | { kind: 'unauthenticated' } | { kind: 'unknown'; why: string; transient: boolean };
async function lookupVerifiedOrg(fastapiUrl: string, accessToken: string): Promise<OrgLookup> {
  try {
    const res = await fetch(`${fastapiUrl}/api/v2/me`, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (res.status === 404) {
      // the machine-readable field the backend writes for exactly this answer (`me.py` NO_MEMBERSHIP_REASON) — never the message's words, so a
      // rewording of the message can not quietly bring the 404 trap back. Without it (an older backend during a rollout, a gateway's 404, a 404
      // of another route) the answer is `unknown`: pass through, never a redirect.
      const body = await res.json().catch(() => null) as { error?: { code?: unknown; reason?: unknown } } | null;
      return body?.error?.code === 'NOT_FOUND' && body?.error?.reason === 'no_membership' ? { kind: 'none' } : { kind: 'unknown', why: 'me_404_other', transient: false };
    }
    if (res.status === 401) return { kind: 'unauthenticated' };
    if (!res.ok) return { kind: 'unknown', why: `me_status_${res.status}`, transient: res.status >= 500 };
    // a 200 whose body cannot be read (empty · not JSON) is NOT a transport failure: it must not fall into the catch below (that one is «transient» → `/`) — the server answered,
    // so it is a meant answer like the 4xx ones (pass through). `null` · `{}` · an empty id are the same: no organization named.
    const me = await res.json().catch(() => undefined) as { org_id?: unknown } | null | undefined;
    if (me === undefined) return { kind: 'unknown', why: 'me_200_unparseable', transient: false };
    return typeof me?.org_id === 'string' && me.org_id !== '' ? { kind: 'org', orgId: me.org_id } : { kind: 'unknown', why: 'me_200_without_org', transient: false }; // an empty id is not an organization
  } catch {
    return { kind: 'unknown', why: 'me_unreachable', transient: true };
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// story #3208(PO customer-zero, 2026-08-29) — bare `/artifacts/{id}` 레거시 리다이렉트가
// 아래 일반 경로(쿠키/JWT로 «현재» projectId를 추측 → 그 project에서 리소스를 찾는 꼴)를
// 그대로 타면, 아티팩트가 **다른** project 소속일 때 항상 실패한다(아티팩트는 정확히 하나의
// project에 속하지 «현재 보고 있는» project에 속하는 게 아니다 — doc의 #2168과 동형 클래스).
// 아티팩트 자신의 실제 project를 `GET /api/v2/visual-artifacts/preview`(BE 신설, org 스코프
// 조회 + has_project_access 검증)로 직접 물어 해소한다 — 추측 0, 진짜 위치.
async function resolveArtifactOwnProject(
  fastapiUrl: string, orgId: string, artifactId: string, accessToken: string,
): Promise<{ orgSlug: string; projectSlug: string } | null> {
  try {
    const res = await fetch(`${fastapiUrl}/api/v2/visual-artifacts/preview?id=${artifactId}`, {
      headers: { Authorization: `Bearer ${accessToken}`, 'X-Org-Id': orgId },
    });
    if (!res.ok) return null;
    const json = await res.json() as { data?: { org_slug?: string; project_slug?: string | null } };
    const orgSlug = json.data?.org_slug;
    const projectSlug = json.data?.project_slug;
    if (!orgSlug || !projectSlug) return null;
    return { orgSlug, projectSlug };
  } catch {
    return null;
  }
}

// story #1998(급, 선생님 실사용 "보드가 404") — access token의 app_metadata.project_id를
// CURRENT_PROJECT_COOKIE 부재 시 fallback으로 쓴다. 근본원인: 이 쿠키는 onboarding-form.tsx·
// switch-project·switch-org 명시 액션에서만 SET되고 평범한 로그인(POST /api/auth/login)에서는
// 전혀 SET되지 않는다(grep 확認·curl 재현: 로그인 직후 쿠키잔에 sp_at/sp_rt만 있고 이 쿠키는
// 없음) — 즉 온보딩 세션이 만료/새 기기/쿠키 삭제 후 "그냥 로그인"한 리턴 유저는 전원 이 안전망이
// 무력화돼 bare 레거시 링크(board·loops·docs 등, MIGRATED_RESOURCES)가 즉시 404. JWT 자체엔
// 로그인 시점 project_id가 이미 실려있으므로(app_metadata, org_id와 동일 위치) 그걸 재사용하면
// 추가 DB조회 없이 이 갭을 메운다 — 쿠키가 있으면 쿠키 우선(명시 switch-project 결과 존중).
async function getProjectIdFromAccessToken(token: string): Promise<string | null> {
  try {
    const { payload } = await jwtVerify(token, getJwtSecretBytes());
    const projectId = (payload['app_metadata'] as Record<string, unknown> | undefined)?.['project_id'];
    return typeof projectId === 'string' ? projectId : null;
  } catch {
    return null;
  }
}

// story #2393(2026-08-01) — MIGRATED_RESOURCES/RENAMED_RESOURCES/RETIRED_RESOURCES를
// `lib/legacy-resource-tables.ts`로 옮겼다(위에서 import). route-resolve.ts의
// RESERVED_FIRST_SEGMENTS가 이 표들에서 직접 파생해야 하는데, route-resolve.ts는 proxy.ts에
// 이미 import되는 쪽(fetchResolve 등)이라 proxy.ts가 반대로 route-resolve.ts를 import하면
// 순환참조가 된다 — 이 표들을 어느 쪽도 import하지 않는 leaf 모듈로 빼서 그 순환을 피했다.
// 아래 재수출은 기존 소비처(`scripts/verify-no-orphan-resource-routes.ts`가 `../src/proxy`
// 에서 가져오던 경로)가 안 깨지게 유지한다 — 값은 여전히 legacy-resource-tables.ts가 SSOT다.
export { RENAMED_RESOURCES, RETIRED_RESOURCES };

/** story #4253 — 해소된 org/project slug로 옛 flat 자원 경로를 scoped 경로로 보내는 307(+ resolve 캐시). `?p=` · 쿠키 → JWT 두 경로가 같이 쓴다.
 * 착지 URL에서 `p`는 뗀다 — 경로가 프로젝트를 대신한다(scoped 경로에선 아무도 읽지 않아 남으면 경로와 어긋날 수만 있다). */
async function legacyResourceRedirect(
  request: NextRequest,
  resourceName: string,
  pathname: string,
  slugs: NonNullable<Awaited<ReturnType<typeof resolveLegacyResourcePath>>>,
  orgId: string,
  projectId: string,
): Promise<NextResponse> {
  const rest = pathname.slice(`/${resourceName}`.length); // '' | '/{sub}' | '/{sub}/{sub2}'
  const url = request.nextUrl.clone();
  url.pathname = `/${slugs.orgSlug}/${slugs.projectSlug}/${finalResourcePath(resourceName, rest)}`;
  url.searchParams.delete(RESOLVE_RETRY_PARAM); // 성공 착지 URL에 내부 마커가 새지 않게
  url.searchParams.delete('p');
  const response = sessionDependentRedirect(url);
  // story #4219 G2(PO 판정) — 이 307이 가리키는 `/{org}/{project}`를 방금 org 소속(단건 조회 = /resolve와 같은 판정)·project
  // 접근(has_project_access)까지 확인했으니, 그 결과를 기존 sp_resolve_cache(서명·50초 만료) 규칙 그대로 심는다 — 이어지는
  // 문서 요청의 proxy가 /resolve 왕복(dev 콜드 ≈50ms)을 건너뛴다. 캐시 키가 이 307의 목적지 slug와 같아서 다른 org/project로
  // 가는 요청엔 안 맞는다(verifyResolveCache가 slug 불일치 = 미스). 역할을 모르면(옛 백엔드) 심지 않는다. project를 read replica
  // 목록 폴백으로 찾았으면(primaryVerified=false) 심지 않는다 — replica 지연 중 회수된 권한으로 서명하지 않게(까디르 P2).
  if (slugs.orgRole && slugs.primaryVerified) {
    const token = await signResolveCache(slugs.orgSlug, slugs.projectSlug, {
      orgId, orgSlug: slugs.orgSlug, orgRole: slugs.orgRole, projectId, projectSlug: slugs.projectSlug,
    });
    response.cookies.set(SP_RESOLVE_CACHE_COOKIE, token, { ...cookieBase(), maxAge: RESOLVE_CACHE_TTL_SECONDS });
  }
  return response;
}

/**
 * story a539c649(S2 최초 도입·S3에서 리소스 파라미터화) — 옛 flat `/{resource}/*` 를
 * default(현재 org+project) 로 해소해 301. 해소 불가(로그인 직후 project 미선택 등)면 null
 * — 호출부가 개입 없이 통과시켜 Next 자체 404.
 */
async function redirectLegacyResourcePath(
  request: NextRequest,
  pathname: string,
  accessToken: string,
): Promise<NextResponse | null> {
  const segments = pathname.split('/').filter(Boolean);
  const resourceName = segments[0];
  if (!resourceName || !(resourceName in MIGRATED_RESOURCES)) return null;
  const excluded = MIGRATED_RESOURCES[resourceName] ?? [];
  if (excluded.some((sub) => pathname.startsWith(`/${resourceName}/${sub}`))) return null;

  const fastapiUrl = fastapiBaseUrl();
  const orgLookup = await lookupVerifiedOrg(fastapiUrl, accessToken);
  // story 4714 AC6 — 서버가 «이 계정은 조직이 없다»고 답한 새 사람(me 404 Member not found)은 org-briefing도 project picker도 못 가는 자리다.
  // 앱은 늘 `/glance`로 열어서(셸 HOME_PATH) 폰으로 처음 온 사람이 여기서 Next 404에 갇혔다 — 온보딩(`/onboarding`)으로 보낸다. 세션 의존 307
  // (no-store)이고 쿼리는 뗀다(조직이 없는 사람에겐 옮겨 갈 스토리 · 프로젝트가 없다). «모름»(me 5xx · 네트워크 · 모양이 다른 404)은 아래처럼
  // 개입 없이 통과 — 조직이 있는 사람을 순간의 실패로 온보딩에 튕기지 않는다.
  if (orgLookup.kind === 'none') return redirectToOnboarding(request);
  // story 4890 (item 15) — «a deleted account = an ended session». The phone opens `/glance` with the old session of an account that was deleted: the access token still verifies by its
  // signature (so the checks above let it through) but `/api/v2/me` answers 401 — and the old reading («a meant answer passes through») left a page that does not exist: a Next 404, with no step
  // to take (measured on dev: `/glance` → 404, while `/chats` with the same cookies → 307 → /login?reason=session_expired). A page load now goes where every ended session goes. Only a page load
  // (the same line as the transient «unknown» below: a fetch · RSC · prefetch · POST passes through untouched); the cookies are left as the layout's own 401 path leaves them.
  if (orgLookup.kind === 'unauthenticated') return isDocumentRead(request) ? loginRedirect(request, true) : null;
  // story 4762 (AC7) — 일시적인 «모름»은 «통과»가 아니라 «세션으로 길을 다시 고르기»다. 폰 앱은 늘 `/glance`로 열고, 가입 직후의 몇 분 동안 me가 «모름»을 낸 적이 있다
  // (Android 실측 10-24: 같은 세션이 3분 동안 `/glance` → Next 404 «This page could not be found.» · 다음 걸음 없음 · 다시 로그인하면 정상). 통과시키면
  // 이 주소엔 페이지가 없어서 그 자체가 막다른 곳이다. `/`는 세션이 오늘 길(org-briefing)로 보내는 실 페이지(이 표의 이름이 아님 · 되돌이 없음).
  // 범위는 일부러 좁다(codex 검수 두 바퀴): ① 일시적인 것만(5xx · 네트워크) — 서버가 뜻을 담아 한 답(4xx, 예: membership_elsewhere · org 없는 200)은 이전처럼 통과 —
  // 그 사람을 `/`로 보내면 인증 레이아웃이 같은 me를 «조직 없음»으로 읽고 온보딩 → 이미 있는 조직을 또 만들 수 있다 ② 페이지 로드(문서 읽기)만 — fetch · <img> ·
  // JSON · POST · HEAD · RSC · prefetch는 통과(메서드와 본문을 `/`로 옮기지 않는다; Next는 RSC 404 뒤 전체 로드로 다시 오므로 그때 이 줄이 받는다).
  // 그 순간의 me 모양은 문서 읽기마다 로그 한 줄(고정 단어만 — 값 · 경로 · 쿼리 0 · 다른 종류의 요청은 안 남겨 로그가 요청 수만큼 불지 않는다)로 남겨,
  // 뿌리를 다음 맥 바퀴에서 같이 잡는다.
  if (orgLookup.kind === 'unknown') {
    if (!isDocumentRead(request)) return null;
    console.warn(JSON.stringify({ message: 'proxy_org_lookup_unknown', why: orgLookup.why, resource: resourceName, shell: isShellRequest(request), redirected: orgLookup.transient }));
    return orgLookup.transient ? redirectToSessionHome(request) : null;
  }
  // 위에서 org · none · unknown을 다 다뤘으므로 여기는 org뿐(타입 좁히기).
  if (orgLookup.kind !== 'org') return null;
  const orgId = orgLookup.orgId;

  // story #3208 — artifacts는 «현재 project 추측»이 아니라 «자기 자신이 속한 project»로
  // 해소한다(doc #2168과 동형). id가 UUID 모양일 때만 시도하고, 실패하면(대상 없음·접근권
  // 없음·백엔드 오류) 아래 일반 경로로 자연히 폴백한다(회귀 0 — 기존 동작을 대체하는 게
  // 아니라 artifacts에 한해 우선순위가 더 높은 해소 경로를 추가하는 것).
  if (resourceName === 'artifacts' && segments[1] && UUID_RE.test(segments[1])) {
    const ownSlugs = await resolveArtifactOwnProject(fastapiUrl, orgId, segments[1], accessToken);
    if (ownSlugs) {
      const rest = pathname.slice(`/${resourceName}`.length);
      const url = request.nextUrl.clone();
      url.pathname = `/${ownSlugs.orgSlug}/${ownSlugs.projectSlug}/${resourceName}${rest}`;
      url.searchParams.delete(RESOLVE_RETRY_PARAM);
      return sessionDependentRedirect(url);
    }
  }

  // story #4253 — 링크가 실은 `?p=`(대상 자기 프로젝트 · #4231 · #4244)를 **먼저** 시도한다. 예전엔 쿠키 → JWT만 봐서, 다른 프로젝트 문서 ·
  // 스토리 링크(`/docs?id=…&p=C`)가 현재(쿠키 B) 프로젝트 셸로 착지했다. org 소속 · project 접근은 resolveLegacyResourcePath 안에서 확인된다
  // (GET /projects/{id}는 has_project_access가 없으면 404 · 목록 폴백은 보이는 프로젝트만) — p로 접근 못 하는 프로젝트를 열 수는 없고,
  // 실패하면(모양 불일치 · 다른 org · 접근 없음 · 없는 프로젝트) 아래 기존 순서(쿠키 → JWT)로 간다.
  const linkProjectId = request.nextUrl.searchParams.get('p');
  if (linkProjectId && UUID_RE.test(linkProjectId)) {
    const linkSlugs = await resolveLegacyResourcePath(fastapiUrl, orgId, linkProjectId, accessToken);
    if (linkSlugs) return legacyResourceRedirect(request, resourceName, pathname, linkSlugs, orgId, linkProjectId);
  }

  // story #1998: 쿠키 우선(명시 switch-project 결과) — 없으면 JWT app_metadata.project_id로 fallback.
  const projectId = request.cookies.get(CURRENT_PROJECT_COOKIE)?.value
    ?? await getProjectIdFromAccessToken(accessToken);
  // story #2212 — 여기서 그냥 null(→ Next 404)을 주던 것이 결함이었다. "프로젝트를 못 정했다"는
  // 사고가 아니라 코드 주석에 그대로 선언된 설계였지만("해소 불가면 null"), 그 선택 자체가
  // dead-end라 처방 대상이다. org는 확定됐으니 org-briefing(프로젝트 불필요 페이지)으로 보내고
  // 원래 목적지를 ?next=로 보존 — use-unified-switcher.ts의 switchProject/switchOrgAndProject가
  // 이 next를 읽어 프로젝트 선택 직후 그리로 돌려보낸다("고르면 여기로 돌아온다").
  // ⛔되돌이 방지(오르테가 지적) — 이미 이 왕복을 한 번 거쳐온 요청(RESOLVE_RETRY_PARAM 존재)이
  // 또 실패하면 다시 org-briefing으로 튕기지 않는다 — 프로젝트를 골라도 안 되는 것이면 무한
  // 왕복 대신 정직하게 멈춘다(Next 자체 404).
  if (!projectId) {
    if (request.nextUrl.searchParams.has(RESOLVE_RETRY_PARAM)) return null;
    return redirectToProjectPicker(request, pathname);
  }

  const slugs = await resolveLegacyResourcePath(fastapiUrl, orgId, projectId, accessToken);
  // org/project는 둘 다 확定됐는데 BE 해소만 실패한 경우(예: 그 project가 삭제/접근철회)도
  // 같은 안내로 보낸다(AC4: "404가 맞는 경우에도 다음 발이 붙는다") — 단, 이것도 되돌이 방지 적용.
  if (!slugs) {
    if (request.nextUrl.searchParams.has(RESOLVE_RETRY_PARAM)) return null;
    return redirectToProjectPicker(request, pathname);
  }

  const home = await legacyResourceRedirect(request, resourceName, pathname, slugs, orgId, projectId);
  // story 4714 (AC3 · AC4): the phone app's own home request (the header only a shell-started load carries, or the cookie planted on it — story 4906: a login's client-side move to `/glance` carries only the cookie) — the bare address only, no query (a notification's org hint or a
  // link's `?story=` is a deep link, not the app opening) — is the phone app OPENING: it lands by
  // what the server knows, not always on the home. Another flat address a shell started (a notification's path) is the usual redirect, untouched.
  return pathname === '/glance' && !request.nextUrl.search && isShellRequest(request) ? viaPhoneLanding(home, request) : home;
}

/**
 * story #4170 AC4(PO 리뷰) — 옛 flat 주소(`/glance` 등)의 목적지는 **세션**(현재 org·project 쿠키/토큰)으로
 * 정해진다. 301(+Cache-Control 없음)이면 브라우저가 디스크에 캐시해 2회차부터 서버에 안 묻는다(크롬 실측
 * `fromDiskCache: true`) — 프로젝트를 바꾸거나 같은 기기에서 다른 계정으로 들어와도 캐시된 옛 목적지로 간다.
 * 그래서 307 + `Cache-Control: no-store`. 경로만으로 정해지는 이름 바꿈(`/{ws}/{proj}/board`→`/flow`,
 * redirectRenamedResourcePath·redirectRetiredResourcePath)은 누구에게나 같으니 301 그대로.
 * 트레이드오프: 캐시 덕에 2회차부터 0이던 이 홉의 서버 처리(0.12~0.2초)가 매번 한 번 든다 — 정확성이 먼저이고,
 * 같은 PR이 홉 2→1로 번 왕복(0.3~0.45초)이 그보다 크다.
 */
function sessionDependentRedirect(url: URL): NextResponse {
  const response = NextResponse.redirect(url, 307);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

/**
 * a page load: GET, the browser asking for an HTML document (`Accept` names text/html and `Sec-Fetch-Dest` is `document` — or absent, as an older WebView may omit it),
 * not a Next RSC fetch or prefetch (those come back as a full load when they fail), not a `fetch()` (`*\/*`) · `<img>` · JSON call, and never a POST or HEAD (a method and body must
 * not be moved to another address). A browser's main-frame navigation — the phone shell's `/glance` load included — always asks `text/html`.
 */
function isDocumentRead(request: NextRequest): boolean {
  if (request.method !== 'GET' || request.headers.has('rsc') || request.headers.has('next-router-prefetch')) return false;
  const dest = request.headers.get('sec-fetch-dest');
  return (request.headers.get('accept') ?? '').includes('text/html') && (dest === null || dest === 'document');
}

/** story 4762 (AC7) — the server could not tell the person's organization just now: `/` lets the session choose the road again (no query, never cached). */
function redirectToSessionHome(request: NextRequest): NextResponse {
  const url = request.nextUrl.clone();
  url.pathname = '/';
  url.search = '';
  return sessionDependentRedirect(url);
}

/** story 4714 AC6 — a person with no organization yet: the onboarding is where they go (no query: nothing of a link they carried applies to them). */
function redirectToOnboarding(request: NextRequest): NextResponse {
  const url = request.nextUrl.clone();
  url.pathname = '/onboarding';
  url.search = '';
  return sessionDependentRedirect(url);
}

/**
 * story 4906 (F · PO 11-12) — «this request comes from the phone app»: the shell's own load header (only a shell-started load carries it) OR the cookie the proxy planted on that first load
 * (`SHELL_COOKIE` — every later request of the same webview carries it: a login form's client-side move to `/glance`, an RSC fetch, a prefetch). A browser has neither.
 */
function isShellRequest(request: NextRequest): boolean {
  return request.headers.has(SHELL_NAV_HEADER) || request.cookies.get(SHELL_COOKIE)?.value === '1';
}

/** Plant the shell cookie on a response to a shell-started load (the header is the proof; a client cannot gain anything from forging it — the only effect is the landing redirect for `/glance`). */
function markShell(request: NextRequest, response: Response): Response {
  if (!request.headers.has(SHELL_NAV_HEADER) || request.cookies.get(SHELL_COOKIE)?.value === '1') return response;
  const secure = request.nextUrl.protocol === 'https:' ? '; Secure' : '';
  response.headers.append('set-cookie', `${SHELL_COOKIE}=1; Path=/; Max-Age=${SHELL_COOKIE_MAX_AGE_SECONDS}; HttpOnly; SameSite=Lax${secure}`);
  // a response that sets a cookie must not be replayed to someone else by a shared cache (a CDN would hand `sp_shell=1` to ordinary browsers): keep a guard the response already has,
  // otherwise make it private + no-store (a shell-started load is a dynamic page load; the shell sends `Cache-Control: no-cache` on it anyway — lib/initialSource.js)
  if (!/\b(no-store|private)\b/i.test(response.headers.get('cache-control') ?? '')) response.headers.set('cache-control', 'private, no-store');
  return response;
}

/**
 * story 4714 (AC3 · AC4) — the phone app opens `/glance` (its home address) with the shell's own load header. For a person WITH an organization and a
 * project the home it resolved to is not gone to at once: the same 307 points at `/phone-landing?next=/` (the person's home — story 4906) instead, which reads what the server knows
 * (a paired computer · a live session) and sends the person to the chat list · the start screen · that very home. Only the Location changes — the
 * status, `no-store` and the resolve cache cookie the redirect carried stay.
 */
function viaPhoneLanding(response: NextResponse, request: NextRequest): NextResponse {
  if (!response.headers.get('location')) return response;
  const url = request.nextUrl.clone();
  url.pathname = PHONE_LANDING_PATH;
  url.search = '';
  // story 4906 (F · PO 11-12): the home «nothing to open instead» goes to is the person's HOME — the site root, which the session sends on to «오늘» (the Home tab; where the pairing
  // entrance for a phone that is not paired lives) — NOT the address `/glance` resolved to. `/glance` is the shell's old home name and the web renamed it to `/flow` (story #2224: «glance is one
  // piece of /flow»), so a phone with nothing to open landed on the empty 일감 board — one tab away from the Home that carries the first-run pairing banner (measured on dev 11-12, 6 taps to
  // pair instead of 5). The resolve above still ran (an organization and a project exist — the person is not stranded); its address is just not the place the person lands.
  url.searchParams.set(PHONE_LANDING_NEXT_PARAM, '/');
  response.headers.set('location', url.toString());
  return response;
}

/**
 * story #4170(E-MOBILE-SPEED) — 옛 flat 리소스가 이름까지 바뀐 것(RENAMED)·은퇴한 것(RETIRED)이면 org/project를
 * 채우는 이 301에서 최종 이름까지 한 번에 간다. 예전엔 `/glance` → `/{ws}/{proj}/glance`(301) →
 * `/{ws}/{proj}/flow`(301) 두 홉이었다 — 로그인 상태 셸 진입마다 왕복 1회(dev 실측 홉 사이 0.3~0.45초)가
 * 샜다. 두 번째 홉이 하던 규칙을 그대로 쓴다: rename은 하위 경로를 들고 가고(같은 행의 새 이름),
 * 은퇴는 하위 경로를 버린다(redirectRetiredResourcePath와 같은 이유 — 다른 id 공간).
 */
function finalResourcePath(resourceName: string, rest: string): string {
  const renamed = RENAMED_RESOURCES[resourceName];
  if (renamed) return `${renamed}${rest}`;
  const retired = RETIRED_RESOURCES[resourceName];
  if (retired) return retired;
  return `${resourceName}${rest}`;
}

// story #2212 — org-briefing 왕복이 한 번 더 실패했을 때 무한 왕복을 막기 위한 내부 마커(오르테가
// 지적). redirectToProjectPicker가 next 목적지에 심고, redirectLegacyResourcePath가 "이미 한 번
// 튕겼던 요청인가"를 판별하는 데만 쓴다 — 사용자에게 노출될 일 없는(성공 시 delete) 순수 내부 신호.
const RESOLVE_RETRY_PARAM = '_prRetry';

// story #2212(오르테가 지적, open-redirect 방어) — next로 실어 보내는 값은 반드시 내부 경로여야
// 한다. 여기(생성 쪽)의 originalPathname은 항상 request.nextUrl.pathname에서 유도돼 구조적으로
// 안전하지만, 진짜 위험한 소비 지점은 use-unified-switcher.ts(그쪽은 사용자가 URL로 조작 가능한
// ?next=를 읽어 router.push한다) — 방어는 그쪽에도 동일하게 있어야 한다(양쪽 다, 한쪽만으론 뚫림).
// story 4936 — the guard is lib/auth/internal-path.ts `isSafeInternalPath` (imported above): control characters · backslash · `//` · origin re-parse · every decoded form. The old inline one let `/<TAB>/x` through.

// story #4017 CHANGES 2(페드루 PO 지적, 2026-09-17 15:31Z) — env 읽기는
// readNavV3FlagsFromEnv() 한 곳(nav-v3-flags-server.ts)으로, 목적지 문자열은
// resolveNavV3Destinations() 한 곳(nav-v3-destinations.ts)으로만 — 여기서 '/today'·
// '/org-briefing' 리터럴을 다시 조립하지 않는다. 북마크 등으로 `/org-briefing`을 직접
// 방문하는 경우는 이 리다이렉트를 안 거치므로 레거시 그대로(#4017 AC 스코프 — 적기만,
// 이 카드에서 안 고침).
function redirectToProjectPicker(request: NextRequest, originalPathname: string): NextResponse {
  const url = request.nextUrl.clone();
  url.pathname = resolveNavV3Destinations(readNavV3FlagsFromEnv()).today.path;
  const targetSearch = new URLSearchParams(request.nextUrl.search);
  targetSearch.set(RESOLVE_RETRY_PARAM, '1');
  const targetQuery = targetSearch.toString();
  const next = originalPathname + (targetQuery ? `?${targetQuery}` : '');
  url.search = '';
  if (isSafeInternalPath(next)) url.searchParams.set('next', next);
  return NextResponse.redirect(url, 302); // 302 — 이 목적지는 계정 상태(현재 프로젝트)에 의존, 영구 아님
}

/**
 * story 8fc51517(계층 리네이밍 B1, doc hierarchy-renaming-url-implementation-design §ⓑ) —
 * `/{ws}/{proj}/{resource}` 안의 **경로 리터럴**이 신 용어로 바뀔 때(에픽→목표 등)의 301.
 * `redirectLegacyResourcePath`(위)와 다른 관심사 — 저건 ws/proj 세그먼트 자체가 없던 옛 flat
 * URL을 org/project 재조회로 채워 넣는 것이고, 이건 ws/proj가 **이미 URL에 있으므로** 3번째
 * 세그먼트(리소스명)만 신 이름으로 교체하면 된다(org/project 재조회 fetch 불요, 훨씬 가벼움).
 * `RENAMED_RESOURCES`(이 rename표)와 `RETIRED_RESOURCES`(폐기표, id 폐기 — 아래 함수와 짝)의
 * 정의와 상세 주석은 `lib/legacy-resource-tables.ts`(위에서 import) 참조.
 */
function redirectRenamedResourcePath(request: NextRequest, pathname: string): NextResponse | null {
  const segments = pathname.split('/').filter(Boolean);
  const resourceName = segments[2]; // [ws]/[proj]/{resourceName}/...
  if (!resourceName) return null;
  const newName = RENAMED_RESOURCES[resourceName];
  if (!newName) return null;
  const url = request.nextUrl.clone();
  segments[2] = newName;
  url.pathname = '/' + segments.join('/');
  return NextResponse.redirect(url, 301);
}

function redirectRetiredResourcePath(request: NextRequest, pathname: string): NextResponse | null {
  const segments = pathname.split('/').filter(Boolean);
  const resourceName = segments[2]; // [ws]/[proj]/{resourceName}/...
  if (!resourceName) return null;
  const newName = RETIRED_RESOURCES[resourceName];
  if (!newName) return null;
  const url = request.nextUrl.clone();
  // id 등 하위 세그먼트는 «버린다» — 폐기된 리소스의 id는 후계 리소스의 id 공간과 다르므로,
  // 들고 가면 우연히 같은 id의 남의 항목이 열릴 위험이 있다(못 찾는 404보다 무겁다).
  url.pathname = '/' + segments.slice(0, 2).join('/') + '/' + newName;
  return NextResponse.redirect(url, 301);
}

// bf305fa0 멀티계정 — active 포인터(switch가 set). 없으면 단일계정(back-compat).
const ACTIVE_ACCOUNT_COOKIE = 'sp_active_account';
// account-vault.ts와 동일 값 — 그 모듈은 next/headers(cookies())를 임포트해 middleware/proxy
// 런타임에서 못 씀(ACTIVE_ACCOUNT_COOKIE와 동일 이유로 이미 로컬 재정의된 관례를 따름).
const VAULT_PREFIX = 'sp_acct_rt_';
/** story 5131 — the pointer cookie is client-controlled and becomes part of a cookie NAME the proxy writes: only the characters an account id really has (a uuid · a slug) are accepted, anything else is not named (the dead vault cookie then stays — as before this story) */
const VAULT_ACCOUNT_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * RC2(stale Set-Cookie suppression): refresh 결과를 sp_at/sp_rt 에 적용해도 되는지 판정.
 *  1) server-authoritative epoch — refreshed sub 가 최근 switch 로 superseded 된 계정이면 억제(결정적·
 *     request cookie snapshot 무관). switch 後 도착한 떠난-계정 late refresh 를 확실히 차단.
 *     switch-back(다시 active) 시엔 switch route 가 clearSuperseded 하므로 정상 refresh 는 통과(RC3 보존).
 *  2) active 포인터 일치(보조) — 포인터 있으면 sub == 포인터.
 * 포인터 없고 superseded 도 아니면 단일계정 back-compat 으로 허용.
 */
async function refreshMatchesActive(request: NextRequest, accessToken: string): Promise<boolean> {
  let sub: string | undefined;
  try {
    const { payload } = await jwtVerify(accessToken, getJwtSecretBytes());
    sub = typeof payload.sub === 'string' ? payload.sub : undefined;
  } catch {
    return false;
  }
  if (!sub) return false;
  if (isRecentlySuperseded(sub)) return false; // RC2: switch 가 supersede 한 계정의 stale refresh 억제
  const pointer = request.cookies.get(ACTIVE_ACCOUNT_COOKIE)?.value;
  if (pointer && sub !== pointer) return false;
  return true;
}

// #2124 ㉯(선생님 실측·오르테가군 판정 2026-07-27): 지우는 것은 "이 토큰은 진짜 죽었다"(백엔드가
// 명시 401로 거부)일 때만이어야 한다 — 5xx/네트워크에러/타임아웃은 "확인 못 했다"이지 "죽었다"가
// 아니다. 예전엔 `!res.ok`(401도 429도 503도 전부 동일) + `catch`(네트워크에러도 동일)를 구분
// 없이 전부 "실패"로 뭉쳐 clearAuthCookies로 이어졌다 — 일시 장애 한 번에 멀쩡한 30일 세션이
// 영구 삭제되는 근본(㉢, dev vitest로 트리거 도달 실증·proxy.test.ts). status==401만 "invalid"
// (backend가 실제로 검사해 거부한 것 — TOKEN_REVOKED/INVALID_TOKEN/USER_NOT_FOUND 전부 401로
// 통일돼 있음, backend/app/routers/auth.py 실측)로 좁히고 나머지는 전부 "transient"로 분리한다.
type RefreshOutcome =
  | { kind: 'ok'; accessToken: string; refreshToken: string }
  | { kind: 'invalid'; deadVault?: string } // 백엔드가 401로 명시 거부 — 이 토큰은 진짜 죽음, 지워도 안전. story 5131: `deadVault` = the name of the account-vault cookie (sp_acct_rt_<active>) whose token was among the refused ones — it is cleared too
  | { kind: 'superseded' } // story 4778: 401 TOKEN_SUPERSEDED — 전환이 방금 이 토큰을 끝내고 새 토큰을 냈음(세션은 옮겨 갔을 뿐) — 지우면 안 됨(전환의 새 쿠키가 곧 덮음)
  | { kind: 'transient' }; // 5xx·429·네트워크에러·타임아웃·응답 파싱 실패 — 죽었는지 모름, 지우면 안 됨

/** the `error.code` of a JSON error body; none when the body is empty · not JSON · not the usual shape (a 401 without the word is dead as before) */
async function readErrorCode(res: Response): Promise<string | undefined> {
  try {
    const body = await res.json() as { error?: { code?: string } } | null;
    return body?.error?.code;
  } catch {
    return undefined;
  }
}

/**
 * story 4948 (PR 2) — ONE refresh in flight per refresh token, in this server instance. The proxy renews for EVERY request whose access token is missing · expired · inside its last 5 minutes (the proactive refresh), so a page that opens
 * with a dozen requests at once asked for a dozen rotations of the SAME token (19 measured on dev: 19 live children of one parent, 19 Set-Cookie pairs, the backend queueing them on the person's lock 0.85 s apart = 16 s). The backend
 * survives that on purpose (a straggler inside the 180 s window forks an independent child), but it is a dozen rows and a dozen cookie changes for one renewal. Requests that carry the SAME token while one rotation of it is still running
 * now share its answer, for as long as that rotation is young (`REFRESH_JOIN_WINDOW_MS`). Only what is IN FLIGHT is shared — nothing is kept after it settles (no TTL cache: a finished answer is never replayed, so a logout that lands right after cannot be undone by a late request carrying the old token).
 * The key is a hash of the token (the token itself is not a map key); another instance still asks the backend on its own — its fork stays the safety net.
 */
/** how long after a rotation STARTED another request may still join it: the requests of one page load leave within moments of each other; a rotation older than this is not joined, so a slow or hung one never holds the others (and the window in which a logout can land between a rotation and a joiner stays small) */
export const REFRESH_JOIN_WINDOW_MS = 3000;
/** a rotation still unanswered after this long is forgotten by the map (its request goes on by itself): a hung backend must not make the map grow with one entry per distinct token */
const REFRESH_ENTRY_TTL_MS = 30_000;
/** at most this many rotations are held at once: past it a new one is not registered (it runs alone, as before this story) — a stalled backend plus many different bogus refresh cookies cannot grow the map, and each registration sweeps at most this many entries */
export const REFRESH_IN_FLIGHT_MAX = 1000;
const refreshesInFlight = new Map<string, { flight: Promise<RefreshOutcome>; startedAt: number }>();
/** how many rotations the map holds right now (tests · diagnostics) */
export function pendingRefreshCount(): number { return refreshesInFlight.size; }

async function refreshKey(rt: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rt));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function refreshWithToken(rt: string): Promise<RefreshOutcome> {
  const key = await refreshKey(rt);
  // no `await` between the lookup and the registration: two callers that resumed from the hash one after the other see each other
  const running = refreshesInFlight.get(key);
  if (running && Date.now() - running.startedAt < REFRESH_JOIN_WINDOW_MS) return running.flight;
  const now = Date.now();
  for (const [k, e] of refreshesInFlight) if (now - e.startedAt >= REFRESH_ENTRY_TTL_MS) refreshesInFlight.delete(k); // hung rotations are dropped from the map, not awaited
  if (refreshesInFlight.size >= REFRESH_IN_FLIGHT_MAX) return refreshWithTokenOnce(rt); // the map is full: this one runs alone and is not registered
  const entry = { flight: undefined as unknown as Promise<RefreshOutcome>, startedAt: now };
  // the slot is freed when THIS flight settles — and only if it is still the one registered (a newer flight for the same token must not be deleted by an older one's `finally`)
  entry.flight = refreshWithTokenOnce(rt).finally(() => { if (refreshesInFlight.get(key) === entry) refreshesInFlight.delete(key); });
  refreshesInFlight.set(key, entry);
  return entry.flight;
}

async function refreshWithTokenOnce(rt: string): Promise<RefreshOutcome> {
  const fastapiUrl = fastapiBaseUrl();
  try {
    const res = await fetch(`${fastapiUrl}/api/v2/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: rt }),
    });
    if (res.status === 401) {
      // story 4778 (AC2b) — the backend's word for «this token was ended by a switch a moment ago» is TOKEN_SUPERSEDED: the session is alive on a newer pair the browser is about to hold. Any other 401 is dead.
      return (await readErrorCode(res)) === 'TOKEN_SUPERSEDED' ? { kind: 'superseded' } : { kind: 'invalid' };
    }
    if (!res.ok) return { kind: 'transient' };
    const json = await res.json() as { data?: { access_token: string; refresh_token: string } };
    const tokens = json.data;
    // 200인데 payload가 기대 shape가 아닌 것도 "토큰이 죽었다"는 신호가 아니다(예: 응답 파싱
    // 실패·백엔드 계약 드리프트) — transient로 취급해 재시도 여지를 남긴다.
    if (typeof tokens?.access_token !== 'string' || !tokens.access_token || typeof tokens.refresh_token !== 'string' || !tokens.refresh_token) return { kind: 'transient' };
    return { kind: 'ok', accessToken: tokens.access_token, refreshToken: tokens.refresh_token };
  } catch {
    return { kind: 'transient' };
  }
}

async function tryRefreshViaFastapi(request: NextRequest): Promise<RefreshOutcome> {
  const rt = request.cookies.get(SP_RT_COOKIE)?.value;
  let primaryOutcome: RefreshOutcome = { kind: 'invalid' }; // sp_rt 자체가 없음 = 시도할 것도 없음
  if (rt) {
    primaryOutcome = await refreshWithToken(rt);
    if (primaryOutcome.kind === 'ok') return primaryOutcome;
  }

  // #2124 ㉮(선생님 실측 2026-07-27): 멀티계정 switch/add-account 後 clearAuthCookies가 sp_at/sp_rt만
  // 지우고 금고(sp_acct_rt_*)·sp_active_account는 안 건드리는 ㉢과 맞물려, sp_rt가 없거나 죽어도
  // **활성 계정의 금고 토큰은 여전히 살아있는** 상태가 남는다 — 그런데 여기가 지금까지 그 금고의
  // 존재 자체를 몰랐다(proxy.ts 전체 grep 0건이었던 자리). "매일 방문해도 늘 로그아웃"의 근본 —
  // 이미 그 상태에 빠진 사용자를 여기서 꺼낸다.
  // ⛔경계(오르테가군 지시, 표면 확장 금지):
  //   · sp_active_account가 가리키는 **그 계정의** 금고 항목만 본다(금고에 있는 아무 토큰이나 X).
  //   · 쿠키 값을 그대로 신뢰하지 않는다 — refreshWithToken이 백엔드 검증을 그대로 거친다(추가
  //     신뢰 경계 확장 0, 기존 rotate 경로 재사용).
  //   · sp_active_account가 가리키는 계정이 금고에 없으면 조용히 다른 걸로 넘어가지 않고 기존
  //     동작(폴백의 폴백 없음 — primaryOutcome 그대로 반환).
  const activeAccountId = request.cookies.get(ACTIVE_ACCOUNT_COOKIE)?.value;
  if (!activeAccountId) return primaryOutcome;
  const vaultRt = request.cookies.get(`${VAULT_PREFIX}${activeAccountId}`)?.value;
  if (!vaultRt) return primaryOutcome;
  const vaultOutcome = await refreshWithToken(vaultRt);
  if (vaultOutcome.kind === 'ok') return vaultOutcome;
  // 둘 다 실패 — 어느 한쪽이라도 transient(확인 못 함)면 안전 쪽(transient)으로 합산한다.
  // 예: sp_rt는 진짜 죽었지만(invalid) 금고 시도가 마침 네트워크 에러(transient)면, 그 금고
  // 토큰이 사실 살아있었을 수도 있으므로 지우면 안 된다 — "덜 확信한 쪽"을 최종 판정으로.
  // story 4778: a superseded answer is also «not dead» — it wins over transient (it is the more specific: the session moved on), and neither is cleared
  if (primaryOutcome.kind === 'superseded' || vaultOutcome.kind === 'superseded') return { kind: 'superseded' };
  if (primaryOutcome.kind === 'transient' || vaultOutcome.kind === 'transient') return { kind: 'transient' };
  // story 5131 — BOTH tries were refused (401, not superseded): the vault token is dead too, so its cookie goes with sp_at/sp_rt. clearAuthCookies used to leave it, and the NEXT request (no sp_rt now) took this very
  // fallback again with the same dead token — one backend call per request, for as long as the page kept asking (dev 11-27: 79 refusals of one key in 5 minutes, ua=node = this server). A vault token that is
  // ALIVE is never reached here (it returns `ok` above), and another account's vault cookie is not named.
  return vaultOutcome.kind === 'invalid' && VAULT_ACCOUNT_ID.test(activeAccountId) ? { kind: 'invalid', deadVault: `${VAULT_PREFIX}${activeAccountId}` } : { kind: 'invalid' };
}

// story cd10e123(P0) 근본 수정 — AC1(551bbbee)이 만든 single-flight in-memory dedupe(아래 옛
// singleFlightRefresh)는 Cloud Run 멀티인스턴스(prod maxScale=10)에서 인스턴스 간 공유가 안 돼
// 무의미했다: 하드리프레시의 병렬 인증요청이 다른 인스턴스로 라우팅되면 각자 독립 Map으로
// 같은 refresh_token을 rotate 시도 → 원자적 single-use rotation(e5225c0a)에 의해 두 번째
// 인스턴스는 TOKEN_REVOKED 401 → clearAuthCookies() → 세션 살아있는데 강제 로그아웃.
//
// 근본 fix는 BE로 옮겼다 — `/api/v2/auth/refresh`가 이제 grace-window(기본 5s) 내 재사용된
// 토큰에 한해 하드 401 대신 독립적인 새 rotation을 fork 발급한다(PR #2377). dedupe가 인스턴스
// 경계와 무관하게 필요 없어진 것 — FE는 그냥 매 요청마다 직접 refresh를 호출하면 된다(아래).

function applyTokenCookies(
  response: NextResponse,
  accessToken: string,
  refreshToken: string,
): void {
  const base = cookieBase();
  response.cookies.set(SP_AT_COOKIE, accessToken, { ...base, maxAge: SP_AT_MAX_AGE_SECONDS });
  response.cookies.set(SP_RT_COOKIE, refreshToken, { ...base, maxAge: 30 * 24 * 60 * 60 });
  markSessionChanged(response); // story 4762 — a protected `/api/*` fetch can pass through this refresh: tell the page's fetch gate (harmless on a document)
}

// story e5225c0a(P0): refresh 최종 실패(BE 가 401 반환·rotation 실패) 시 sp_at/sp_rt 를 지운다.
// 안 지우면 30일 sp_rt 쿠키가 매 요청마다 실패한 refresh 를 재시도해 401 무한 재생산(산티아고
// prod 로그 실측: /auth/refresh 239건 중 230건 401). RC2(refreshMatchesActive=false, 다른/
// superseded 계정의 late refresh 억제)와는 다른 경우 — 그건 refresh 자체는 성공했으므로
// 쿠키를 유지해야 한다(clearAuthCookies 를 이 경우엔 호출하지 않음).
//
// ⚠️3차 재진단(산티아고 prod gcloud 실측 근본 확定): prod FE Cloud Run엔
// `NEXT_PUBLIC_COOKIE_DOMAIN=app.sprintable.ai`가 Secret Manager로 설정돼(dev엔 없음)
// cookieBase() SET 시 Domain 속성이 붙는다. bare `response.cookies.delete(name)`는 Domain
// 없이 나가 브라우저가 다른 쿠키로 취급 — 삭제가 조용히 no-op되고 죽은 sp_rt가 남아 401이
// 무한 재생산됐다(1·2차 fix가 못 잡은 진짜 근본). SET과 완전히 동일한 속성(...cookieBase())
// 으로 값 빈 문자열+maxAge=0 — 반드시 동일 쿠키로 매칭되게 한다.
function clearAuthCookies(response: NextResponse, deadVault?: string, keepAccessToken = false): void {
  const base = cookieBase();
  if (!keepAccessToken) response.cookies.set(SP_AT_COOKIE, '', { ...base, maxAge: 0 });
  response.cookies.set(SP_RT_COOKIE, '', { ...base, maxAge: 0 });
  // story 5131 — the account-vault cookie whose token the backend refused too (same attributes as when it was set: a clear with other attributes is another cookie to the browser, see above). Only that one:
  // a pointer (sp_active_account) and the vault entries of other accounts are not touched — switching accounts works as before.
  if (deadVault && deadVault.startsWith(VAULT_PREFIX)) response.cookies.set(deadVault, '', { ...base, maxAge: 0 });
  markSessionChanged(response); // story 4762 — same as applyTokenCookies
}

/** Rebuild request headers with updated sp_at/sp_rt so route handlers see fresh tokens */
function buildRefreshedHeaders(
  request: NextRequest,
  tokens: { accessToken: string; refreshToken: string },
): Headers {
  const headers = new Headers(request.headers);
  const existing = headers.get('cookie') ?? '';
  const replace = (str: string, name: string, value: string) =>
    str.includes(`${name}=`)
      ? str.replace(new RegExp(`${name}=[^;]*`), `${name}=${value}`)
      : str ? `${str}; ${name}=${value}` : `${name}=${value}`;
  headers.set('cookie', replace(replace(existing, SP_AT_COOKIE, tokens.accessToken), SP_RT_COOKIE, tokens.refreshToken));
  return headers;
}

// story #2745(선생님 지적 2026-08-18) — sp_at/sp_rt/활성계정 금고 중 아무 신호도 없는 «익명 첫
// 진입»까지 loginRedirect가 무조건 reason=session_expired를 실어 보내던 것이 근본원인이었다
// (재현: /legal/refund 같은 보호 라우트에 쿠키 0개 브라우저로 진입 → /login 리다이렉트에 «세션이
// 만료되어…» 토스트). "만료"는 살아있던 세션이 죽었다는 주장인데, 애초에 세션 신호가 하나도
// 없었으면 그 주장이 성립하지 않는다 — sp_at·sp_rt·활성계정 금고(sp_acct_rt_<id>) 중 하나라도
// 있었을 때만 "만료"라 부를 근거가 있다.
function hadAnySessionSignal(request: NextRequest): boolean {
  if (request.cookies.get(SP_AT_COOKIE)?.value) return true;
  if (request.cookies.get(SP_RT_COOKIE)?.value) return true;
  const activeAccountId = request.cookies.get(ACTIVE_ACCOUNT_COOKIE)?.value;
  return Boolean(activeAccountId && request.cookies.get(`${VAULT_PREFIX}${activeAccountId}`)?.value);
}

/** AC3: 인증 실패 → /login?next=<현재경로>(&reason=session_expired — 실제로 세션이 있었을 때만). */
function loginRedirect(request: NextRequest, sessionExpired: boolean): NextResponse {
  const url = request.nextUrl.clone();
  const nextTarget = request.nextUrl.pathname + request.nextUrl.search;
  url.pathname = '/login';
  url.search = '';
  // story 4936: the `next` this puts in the sign-in address comes from the request's own path — a link someone sends (`/%09/evil.com`) is a request too — so it is planted only when it is an internal path (the login page checks it again on the way out)
  if (isSafeInternalPath(nextTarget)) url.searchParams.set('next', nextTarget); // searchParams.set 이 encode
  if (sessionExpired) url.searchParams.set('reason', SESSION_EXPIRED_REASON);
  return NextResponse.redirect(url);
}

// story e5225c0a(P0)+#2124 ㉯: refresh 시도 후 세션을 못 살렸을 때의 공통 응답. `clearCookies`=true
// (RefreshOutcome.kind === 'invalid' — 백엔드가 401로 명시 거부한 경우만)일 때만 clearAuthCookies
// 호출. 'transient'(5xx·네트워크에러 등, 죽었는지 확인 못 함)는 쿠키를 보존해 다음 방문에 다시
// 시도할 여지를 남긴다(㉢ 수정 — 일시 장애로 멀쩡한 세션이 영구 삭제되던 것). refreshMatchesActive
// =false(RC2, superseded 계정의 늦은 refresh)는 refresh 자체는 성공이므로 쿠키를 그대로 둔다 —
// 이 세 실패 사유를 여기서 한 번만 구분해 양쪽 호출부의 분기를 통일한다.
// sessionExpired(story #2745): 호출부가 hadAnySessionSignal() 등으로 판정해 넘긴다 — 세션 신호가
// 애초에 없었던 익명 첫 진입은 false로 넘어와 loginRedirect가 reason을 안 붙인다.
function handleUnauthenticated(request: NextRequest, isApiPath: boolean, clearCookies: boolean, sessionExpired: boolean, unconfirmed = false, deadVault?: string): NextResponse {
  // story 4915 (PR 2): «the refresh call could not be confirmed» (rejected · timed out · 5xx — RefreshOutcome 'transient') is NOT «signed out». A page load used to be sent to /login anyway (cookies kept, but the
  // person saw the sign-in while the session was alive — the same defect as the authenticated layout's `!meRes`). Now a document read or a client navigation (a Next RSC fetch, not a prefetch) is REWRITTEN to the
  // public «다시 시도» page (the address stays; cookies are never touched). It is a rewrite, NOT «let the request continue»: handlers behind the proxy that do no session check of their own (the card's
  // /desktop/downloads/macos.json) must not be reached without a session. Prefetches and non-page requests (a fetch · an image · JSON) keep the old answer.
  // «a client navigation» is told apart by what the real Next passes the proxy: its `RSC` request header is NOT visible here (measured on a real Next dev server: `rsc` absent, `Accept: text/x-component` and the `_rsc`
  // query present) — so the header, the `_rsc` parameter and the RSC content type all count (the unit tests' hand-made requests carry the header, the real server does not).
  const clientNavigation = request.headers.has('rsc') || request.nextUrl.searchParams.has('_rsc') || (request.headers.get('accept') ?? '').includes('text/x-component');
  const prefetch = request.headers.has('next-router-prefetch') || request.headers.has('next-router-segment-prefetch');
  if (unconfirmed && !isApiPath && (isDocumentRead(request) || (clientNavigation && !prefetch))) {
    const url = request.nextUrl.clone();
    url.pathname = SESSION_UNCONFIRMED_PATH;
    url.search = '';
    const rewritten = NextResponse.rewrite(url, { request: { headers: request.headers } }); // the headers WITHOUT what a client sent as x-resolved-* (stripped at the entrance)
    rewritten.headers.set('Cache-Control', 'no-store');
    return rewritten;
  }
  const response = isApiPath ? NextResponse.next({ request }) : loginRedirect(request, sessionExpired);
  if (clearCookies) clearAuthCookies(response, deadVault);
  return response;
}

// story #2212 — 근본원인(curl 재현으로 확定, 2026-07-27): accessToken이 없거나(만료 등) 무효라
// refresh를 타는 두 분기가, refresh 성공 후 **바로 `NextResponse.next()`로 원 pathname을 그대로
// 통과**시켰다. bare flat 링크(`/board` 등)는 그 pathname 자체엔 대응하는 페이지가 없어(오직
// `/{ws}/{proj}/board`만 존재) redirectLegacyResourcePath를 거치지 못한 채 Next 라우터가 즉시
// 404 — 새로 발급된 토큰은 org_id/project_id 둘 다 정상인데도(다음 요청은 정상 301) 이 요청
// 자체는 구제되지 않았다. "세션 만료 후 재로그인 직후 첫 진입만 404, 재진입은 정상"이라는 선생님
// 재현과 정확히 일치(curl: corrupt sp_at+valid sp_rt → 새 토큰 발급되지만 응답은 404 · 그 새
// 토큰으로 재요청 → 301 정상). 고침: refresh 성공 시에도 그 새 토큰으로 이 요청 자체를
// resolveAndRespond까지 마저 태운다(API 경로는 라우트 핸들러가 직접 인증하므로 제외 — 기존 그대로).
async function respondWithRefreshedToken(
  request: NextRequest,
  pathname: string,
  tokens: { accessToken: string; refreshToken: string },
  isApiPath: boolean,
): Promise<NextResponse> {
  const headers = buildRefreshedHeaders(request, tokens);
  const response = isApiPath
    ? NextResponse.next({ request: { headers } })
    : await (async () => {
        const freshClaims = await verifyAccessToken(tokens.accessToken);
        return freshClaims
          ? resolveAndRespond(request, pathname, tokens.accessToken, freshClaims, headers)
          : NextResponse.next({ request: { headers } });
      })();
  applyTokenCookies(response, tokens.accessToken, tokens.refreshToken);
  return response;
}

// story a539c649/8fc51517/#2212 — 유효한 accessToken이 있을 때(원 요청이든, 방금 refresh로
// 받은 것이든) 실제로 응답을 만드는 본체. 두 호출부(정상 경로·refresh-직후 경로)가 완전히
// 같은 해소 순서를 타야 #2212 같은 우회가 다시 안 생긴다 — 로직을 여기 하나로 모은다.
async function resolveAndRespond(
  request: NextRequest,
  pathname: string,
  accessToken: string,
  claims: { exp?: number },
  baseHeaders: Headers,
): Promise<NextResponse> {
  // Proactive refresh if expiring within 5 minutes.
  // AC3: x-pathname 주입 — (authenticated)/layout 이 /me 401 시 next 보존 redirect 에 사용(server component
  // 는 현재 경로를 직접 못 읽음).
  const now = Math.floor(Date.now() / 1000);
  const fwdHeaders = new Headers(baseHeaders);
  fwdHeaders.set('x-pathname', pathname + request.nextUrl.search);

  // story a539c649(S2 최초·S3 일반화) — 이관 완료된 리소스(MIGRATED_RESOURCES)의 옛 flat
  // `/{resource}/*`(ws/proj 세그먼트 없음)는 목적지 페이지가 이제 없다. 여기서 잡아
  // default(현재 org+project) 해소 후 301 — 안 잡으면 사이드바 밖 외부 딥링크 호출부(알림·
  // 게이트·챗 등, 전부 bare 링크였음)가 전부 즉시 404 나던 것을 막는 안전망(PO 승인 스코프,
  // 한계=route-resolve.ts 헤더 참고).
  const legacyResourceRedirect = await redirectLegacyResourcePath(request, pathname, accessToken);
  if (legacyResourceRedirect) return legacyResourceRedirect;

  // story 8fc51517 — [ws]/[proj]/{resource} 경로 리터럴 rename(에픽→목표 등). org/project는
  // 이미 URL에 있으므로 fetch 없이 순수 문자열 치환(legacyResourceRedirect보다 가벼움).
  const renamedResourceRedirect = redirectRenamedResourcePath(request, pathname);
  if (renamedResourceRedirect) return renamedResourceRedirect;

  // story #2378 — 폐기된 리소스(RETIRED_RESOURCES). rename과 달리 id를 버리고 후계 리소스의
  // 목록 루트로만 보낸다(위 redirectRetiredResourcePath 주석 참조 — id 공간이 다른데 그대로
  // 옮기면 우연히 같은 id의 남의 항목이 열릴 수 있다).
  const retiredResourceRedirect = redirectRetiredResourcePath(request, pathname);
  if (retiredResourceRedirect) return retiredResourceRedirect;

  // story a539c649(S-route-project) S1 — path 위계 resolve. fwdHeaders 를 response 구성 *전에*
  // 채워야 downstream RSC/route handler 가 x-resolved-* 를 실제로 읽을 수 있다(x-pathname 과
  // 동일 관례 — response.headers.set 은 브라우저행 응답 헤더일 뿐 forwarded request 에 안 실림).
  const resolved = await resolveWorkspaceProject(request, pathname, accessToken, fwdHeaders);
  if (resolved.kind === 'redirect') return resolved.response;

  const response = NextResponse.next({ request: { headers: fwdHeaders } });
  if (resolved.kind === 'set-cache') {
    response.cookies.set(SP_RESOLVE_CACHE_COOKIE, resolved.token, { ...cookieBase(), maxAge: RESOLVE_CACHE_TTL_SECONDS });
  }

  if (claims.exp !== undefined && claims.exp - now < 300) {
    const outcome = await tryRefreshViaFastapi(request);
    // RC2: stale refresh(다른 계정)면 적용 안 함 — 현 active 세션 유지. transient/invalid는
    // 이 프로액티브 갱신에서 아무것도 안 함(기존 access token이 아직 유효해 이 요청 자체는
    // 문제 없음 — 실패해도 clearAuthCookies 대상 아님, 다음 요청이 다시 시도).
    if (outcome.kind === 'ok' && (await refreshMatchesActive(request, outcome.accessToken))) {
      applyTokenCookies(response, outcome.accessToken, outcome.refreshToken);
    } else if (outcome.kind === 'invalid' && (request.cookies.get(SP_RT_COOKIE)?.value || outcome.deadVault)) {
      // (only when a refresh cookie was really presented: with none in the browser there is nothing to clear, and a Set-Cookie + session-changed header on every request of the window would be noise)
      // story 5131 — the backend REFUSED the refresh token (and the vault one): they are dead for good, so they go — the still-valid ACCESS cookie stays (this request, and the ones until it runs out, are fine without
      // them: the session ends at its expiry exactly as before). Left in the browser they were presented on EVERY request of the access cookie's last five minutes: dev 11-27 08:41:47–08:46:46Z, 79 refusals of
      // one key two seconds apart — the loop ended by itself at the access cookie's expiry, when the missing-access branch above cleared them. «Not confirmed» (transient) and «superseded» answers keep everything.
      clearAuthCookies(response, outcome.deadVault, true);
    }
  }

  // story #3179(S3c) 조사(카디르 QA 정정 — 배열명 오기) — 이 분기는 죽은 코드였다: '/login'은
  // PUBLIC_PREFIX에 있어(§L64 근방, startsWith prefix로 매칭) proxy()가 항상 그 앞에서 조기
  // 반환한다 — resolveAndRespond까지 「이미 로그인된 채 /login 방문」 요청이 도달할 길이 없다
  // (그래서 원래도 '/inbox' 타깃이 실제로 한 번도 안 쓰였다). 로그인 랜딩(AC2)의 진짜 메커니즘은
  // lib/auth/session-redirect.ts의 safeNextPath/buildLoginRedirect(login/page.tsx의
  // router.replace(safeNextPath(nextParam)) 소비) — 거기를 고쳤다. 여기 죽은 분기는 혼동을
  // 남기지 않게 제거한다.

  return response;
}

// story #3204(acquisition 계측) — 가입 출처 first-touch 캡처. 기존 oauth_state_*/
// oauth_tos_* 등과 동형 관례(별개 단순 쿠키 4개, JSON blob 발명 없음). 30일(=sp_rt와
// 동일 윈도우) — 그 안에 가입하면 register()/oauth_callback()이 이 값을 users 컬럼에
// 1회 옮겨 담는다. **first-touch**: 이미 하나라도 세팅돼 있으면 재방문에 덮어쓰지
// 않는다(첫 유입 채널만 귀속). httpOnly(FE JS가 아니라 register/oauth 콜백 route.ts만
// 읽는다) — 클라 조작 표면을 줄인다.
const SIGNUP_ATTRIBUTION_COOKIES = {
  source: 'sp_attr_src', medium: 'sp_attr_medium', campaign: 'sp_attr_campaign', referrer: 'sp_attr_ref',
} as const;
const SIGNUP_ATTRIBUTION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

function captureSignupAttribution(request: NextRequest, response: NextResponse): void {
  const alreadyCaptured = Object.values(SIGNUP_ATTRIBUTION_COOKIES).some(
    (name) => request.cookies.get(name)?.value,
  );
  if (alreadyCaptured) return; // first-touch만 — 재방문 덮어쓰기 안 함.

  const params = request.nextUrl.searchParams;
  const utmSource = params.get('utm_source');
  const utmMedium = params.get('utm_medium');
  const utmCampaign = params.get('utm_campaign');

  // 동일 출처 내부 이동은 "출처"가 아니다(예: 로그인→가입 링크 클릭) — 외부 referer만.
  let externalReferrer: string | null = null;
  const referer = request.headers.get('referer');
  if (referer) {
    try {
      externalReferrer = new URL(referer).origin === request.nextUrl.origin ? null : referer;
    } catch {
      externalReferrer = null;
    }
  }

  if (!utmSource && !utmMedium && !utmCampaign && !externalReferrer) return; // 신호 없음(direct) — 쿠키 안 남김.

  const base = { ...cookieBase(), maxAge: SIGNUP_ATTRIBUTION_MAX_AGE_SECONDS };
  if (utmSource) response.cookies.set(SIGNUP_ATTRIBUTION_COOKIES.source, utmSource, base);
  if (utmMedium) response.cookies.set(SIGNUP_ATTRIBUTION_COOKIES.medium, utmMedium, base);
  if (utmCampaign) response.cookies.set(SIGNUP_ATTRIBUTION_COOKIES.campaign, utmCampaign, base);
  if (externalReferrer) response.cookies.set(SIGNUP_ATTRIBUTION_COOKIES.referrer, externalReferrer, base);
}

/**
 * story #4219 C1 — dev 전용 서버 구간 마커(SERVER_TIMING_MARKERS=true일 때만). 요청 처리 중 나간 백엔드 호출별 시작·시간·연결
 * 재사용 여부를 `Server-Timing` 헤더와 로그 한 줄로 — 이름·시간만(경로·id 0). 꺼져 있으면 그대로 통과(동작 변화 0).
 */
// story 4824 — inside the desktop app's own server `/api/v2/*` is forwarded here, at request time, to the backend port the app chose at launch (see lib/embedded-api-origin.ts);
// every other server keeps the build-time rewrite in next.config.ts. The proxy below runs in full first — only the destination of «carry on» changes.
export async function proxy(request: NextRequest) {
  // story 4825 — first of all in this proxy: inside the app's own server a foreign Host name (a DNS-rebinding page) is refused before anything else here runs
  // (requests Next answers before the proxy is reached are covered at the server's entrance — story 4824 AC7)
  const foreignHost = embeddedHostRefusal(request);
  if (foreignHost) return foreignHost;
  const response = markShell(request, await proxyWithTiming(request)) as Awaited<ReturnType<typeof proxyWithTiming>>;
  const target = embeddedApiTarget(request.nextUrl.pathname, request.nextUrl.search);
  return target ? carryOnToTarget(response, target) : response;
}

async function proxyWithTiming(request: NextRequest) {
  if (!isServerTimingEnabled()) return proxyImpl(request);
  // story #4299 — 미들웨어 시작 시각을 요청 헤더로(route handler가 «미들웨어 + 라우터 대기»를 잰다). 클라이언트가 보낸 같은 이름은 덮어씀.
  const stamped = withMiddlewareStart(request);
  const { value: response, spans, totalMs } = await withServerTiming(() => proxyImpl(stamped));
  if (spans.length > 0) {
    response.headers.set('Server-Timing', formatServerTiming('proxy', totalMs, spans));
    const pathname = request.nextUrl.pathname;
    logServerTiming('proxy', pathname === '/glance' ? 'glance' : request.headers.has('rsc') ? 'rsc' : 'document', totalMs, spans);
  }
  return response;
}

async function proxyImpl(incoming: NextRequest) {
  // story #4219 D1(PO 리뷰) — x-resolved-*는 이 proxy가 resolve한 값만 레이아웃·라우트에 닿아야 한다. 클라이언트가 같은
  // 이름으로 보낸 위조 헤더를 **입구에서 한 번** 지운 요청으로 바꿔, 아래 모든 갈래(API 통과 · 토큰 갱신 뒤 두 곳 · 공개 경로
  // 통과 · rewrite · 기본 resolve)가 이 요청의 헤더만 넘긴다(원본 요청 전달 0). 위조 헤더가 없으면 원본 그대로(동작 변화 0).
  const request = withoutClientResolvedHeaders(incoming);
  const pathname = request.nextUrl.pathname;

  // story #2595 — /connect-guide.txt is locale-branched: rewrite (not redirect, so the URL
  // in the browser/llms.txt link stays stable) to the matching per-locale file. Runs before
  // the generic PUBLIC_EXACT passthrough below so both direct hits and the in-app link
  // (recruiter-client.tsx, unchanged href="/connect-guide.txt") land on the right language.
  if (pathname === '/connect-guide.txt') {
    const locale = resolveConnectGuideLocale(request);
    const url = request.nextUrl.clone();
    url.pathname = `/connect-guide.${locale}.txt`;
    // rewrite는 request 옵션이 없으면 들어온 원본 헤더를 넘긴다 — 입구에서 지운 헤더로 명시.
    return NextResponse.rewrite(url, { request: { headers: request.headers } });
  }

  // story 4948 — the root `/` is public (a first visit has no session), but its page (`RootPage` → `getServerSession`) reads the ACCESS cookie only: with the access cookie gone (its 1-hour max-age) and the refresh cookie alive,
  // `/` sent the person to /login while the session was fine (a page under /chats renewed it at once). The Mac app opens `/` every time it starts, so every start after an hour without a renewal showed the sign-in.
  // Only `/`: another public page that is opened signed-in (a login, the terms) has nothing to renew.
  if (pathname === '/') {
    const renewed = await renewSessionForRoot(request);
    if (renewed) return renewed;
  }

  const isPublicPath =
    PUBLIC_EXACT.includes(pathname) ||
    PUBLIC_PREFIX.some((prefix) => matchesPublicPrefix(pathname, prefix));

  if (isPublicPath) {
    const response = NextResponse.next({ request });
    captureSignupAttribution(request, response);
    return response;
  }

  // Authenticated API routes — try token refresh but never redirect to /login
  const isApiPath = pathname.startsWith('/api/');

  // Agent API keys are for MCP/HTTP API only — block UI route access
  const authHeader = request.headers.get('Authorization');
  if (!isApiPath && authHeader?.startsWith('Bearer ')) {
    return new NextResponse(
      JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Agent API keys cannot access UI routes' } }),
      { status: 403, headers: { 'Content-Type': 'application/json' } },
    );
  }

  const accessToken = request.cookies.get(SP_AT_COOKIE)?.value;

  if (!accessToken) {
    // story #2745: accessToken이 원래 없는 이 분기는 "익명 첫 진입"과 "쿠키 다 지워진 죽은 세션"이
    // 섞여 있다 — sp_rt/활성계정 금고 신호로 실제 판정(둘 다 없으면 애초에 세션이 없었던 것).
    const sessionExpired = hadAnySessionSignal(request);
    const outcome = await tryRefreshViaFastapi(request);
    if (outcome.kind !== 'ok') return handleUnauthenticated(request, isApiPath, outcome.kind === 'invalid', sessionExpired, outcome.kind === 'transient', outcome.kind === 'invalid' ? outcome.deadVault : undefined);
    // RC2: stale refresh(다른 계정)면 적용 안 함 — 잘못된 계정으로 복귀 방지(쿠키는 유지).
    if (!(await refreshMatchesActive(request, outcome.accessToken))) {
      return handleUnauthenticated(request, isApiPath, false, sessionExpired);
    }
    return respondWithRefreshedToken(request, pathname, outcome, isApiPath);
  }

  const claims = await verifyAccessToken(accessToken);

  if (!claims) {
    // access token invalid/expired — try refresh. accessToken 쿠키가 실재했으므로(이 분기 진입
    // 조건) 이건 항상 진짜 "만료"다 — sessionExpired=true 고정.
    const outcome = await tryRefreshViaFastapi(request);
    if (outcome.kind !== 'ok') return handleUnauthenticated(request, isApiPath, outcome.kind === 'invalid', true, outcome.kind === 'transient', outcome.kind === 'invalid' ? outcome.deadVault : undefined);
    // RC2: stale refresh(다른 계정)면 적용 안 함 — 잘못된 계정으로 복귀 방지(쿠키는 유지).
    if (!(await refreshMatchesActive(request, outcome.accessToken))) {
      return handleUnauthenticated(request, isApiPath, false, true);
    }
    return respondWithRefreshedToken(request, pathname, outcome, isApiPath);
  }

  return resolveAndRespond(request, pathname, accessToken, claims, request.headers);
}

/**
 * story 4948 — the root `/` with no usable access token but a session signal: renew ONCE here, as a protected page would, so `RootPage` reads the fresh access cookie (it is forwarded on this very request) and goes on to
 * the signed-in home. `null` = leave the request to the public passthrough: anything but a document read (a POST / a HEAD / a prefetch / an RSC fetch is not a page load), a Firebase session, a first visit with no signal, a live access token, a stale refresh for another account (RC2),
 * and a «superseded» answer. A refresh that could not be confirmed is answered with the «다시 시도» page (a rewrite; nothing is cleared: the next visit asks again). A refresh the backend REFUSED (401, not superseded) is a dead session: the cookies are cleared — the same line every other branch draws.
 */
async function renewSessionForRoot(request: NextRequest): Promise<NextResponse | null> {
  if (!isDocumentRead(request)) return null; // a page load only: not a prefetch · an RSC fetch · a HEAD · a POST (each would spend one more rotation for nothing)
  if (request.cookies.get('__Host-sp_fs')?.value) return null; // lib/auth/firebase-session.ts SP_FS_COOKIE (a literal: that module is not imported into the proxy): a Firebase session is read by the page itself, nothing here to renew
  if (!hadAnySessionSignal(request)) return null;
  const accessToken = request.cookies.get(SP_AT_COOKIE)?.value;
  if (accessToken && (await verifyAccessToken(accessToken))) return null;
  const outcome = await tryRefreshViaFastapi(request);
  if (outcome.kind === 'ok') {
    if (!(await refreshMatchesActive(request, outcome.accessToken))) return null;
    const response = NextResponse.next({ request: { headers: buildRefreshedHeaders(request, outcome) } });
    applyTokenCookies(response, outcome.accessToken, outcome.refreshToken);
    response.headers.set('Cache-Control', 'private, no-store'); // a response that sets the session cookies is never replayed to someone else by a shared cache (markShell's line) — not left to RootPage being dynamic
    captureSignupAttribution(request, response); // `/` stays a public page: its first-touch capture is not skipped by the early return
    return response;
  }
  if (outcome.kind === 'invalid') {
    const response = NextResponse.next({ request });
    clearAuthCookies(response, outcome.deadVault);
    response.headers.set('Cache-Control', 'private, no-store'); // the same: a response that clears the session cookies is not shared either
    captureSignupAttribution(request, response); // a dead session is an effectively anonymous visit: the first touch is still recorded
    return response;
  }
  if (outcome.kind === 'transient') {
    // «could not be confirmed» (a 503 · the network · a deploy's few seconds) is NOT «signed out»: the page load is REWRITTEN to the public «다시 시도» page (cookies untouched), as every protected page load does since 4915 PR 2 —
    // never handed to RootPage, which would show the sign-in to a person whose session is alive (the Mac app opening `/` while the server was being replaced)
    const response = handleUnauthenticated(request, false, false, true, true);
    captureSignupAttribution(request, response);
    return response;
  }
  return null;
}

type ResolveWiringResult =
  | { kind: 'skip' }
  | { kind: 'set-cache'; token: string }
  | { kind: 'redirect'; response: NextResponse };

/**
 * story a539c649(S-route-project) S1 — `/{ws}/{proj}/...` path 위계 resolve. RESERVED_FIRST_
 * SEGMENTS 와 안 겹치는 첫 세그먼트에만 시도해 기존 flat 라우트 전부 무회귀 통과시킨다(오르테가군
 * 확定 스코프). flat→path 301 은 여기서 안 켠다 — 목적지 페이지가 아직 없어(S2/S3 몫) 걸면 즉시
 * 404. S1 은 미들웨어 단(캐시 hit/miss·resolve 성공/실패·구 slug 301-chase)만 증명한다.
 *
 * `fwdHeaders` 를 직접 mutate 해 downstream 으로 x-resolved-* 를 실어 보낸다(캐시 hit 이어도
 * 매 요청 동일하게 — 헤더가 fetch 왕복에 안 걸리므로 hit/miss 무관 항상 채운다).
 */
async function resolveWorkspaceProject(
  request: NextRequest,
  pathname: string,
  accessToken: string,
  fwdHeaders: Headers,
): Promise<ResolveWiringResult> {
  // story #2039 AC3 (2차 발견) — `pathname`은 WHATWG URL 표준대로 비ASCII 세그먼트를 항상
  // percent-encoded로 준다(`장사왕` → `%EC%9E%A5%EC%82%AC%EC%99%95`, 원문 유니코드로 넣어도
  // 동일). 그 인코딩된 문자열을 그대로 fetchResolve에 넘기면 URLSearchParams가 `%`를 다시
  // `%25`로 인코딩해 **이중 인코딩**된 쿼리스트링이 나간다 — 백엔드가 한 번만 디코드하므로
  // 여전히 `%EC%9E%A5...` 문자열로 남아 DB의 raw 한글 slug(`장사왕`)와 매칭되지 않는다(형식
  // 게이트를 없앤 이후에도 남아있던 두 번째 결함, resolve 자체는 불렸지만 조회가 실패했을
  // 것 — 원 재현 로그의 "구 링크 여전히 404"가 형식게이트 하나만으로는 완전히 안 풀렸을
  // 자리). 디코드는 세그먼트 단위로 한다(경로 구분자 `/`가 디코드로 새로 생기지 않게).
  const decodeSegment = (segment: string | undefined): string | undefined => {
    if (!segment) return segment;
    try {
      return decodeURIComponent(segment);
    } catch {
      return segment; // 잘못된 percent-sequence — 원문 그대로(fail-safe, resolve가 not_found로 정직히 실패)
    }
  };
  const segments = pathname.split('/').filter(Boolean).map(decodeSegment) as string[];
  const wsSlug = segments[0];
  if (!looksLikeWorkspaceSegment(wsSlug)) return { kind: 'skip' };
  const projSlug = looksLikeWorkspaceSegment(segments[1]) ? segments[1] : undefined;

  const cached = request.cookies.get(SP_RESOLVE_CACHE_COOKIE)?.value;
  if (cached) {
    const hit = await verifyResolveCache(cached, wsSlug, projSlug);
    if (hit) {
      setResolvedHeaders(fwdHeaders, hit);
      return { kind: 'skip' }; // 캐시 hit — fetch 생략, 쿠키 재설정 불요(아직 유효)
    }
  }

  const fastapiUrl = fastapiBaseUrl();
  const outcome = await fetchResolve(fastapiUrl, wsSlug, projSlug, accessToken);

  if (outcome.kind === 'not_found') return { kind: 'skip' }; // resolve 실패 — 개입 없이 통과(Next 자체 404)

  if (outcome.kind === 'redirect') {
    const url = request.nextUrl.clone();
    const nextSegments = [...segments];
    if (outcome.workspace) nextSegments[0] = outcome.workspace;
    if (outcome.project && nextSegments.length > 1) nextSegments[1] = outcome.project;
    url.pathname = '/' + nextSegments.join('/');
    // story #4170 AC4b(까디르 QA) — 옛 slug → 새 slug. 백엔드 resolve.py가 «옛 slug는 다른 entity에 재점유될 수
    // 있다 · 긴 캐시 금지»라고 적은 경로라, 캐시된 301이면 재점유 뒤에도 옛 목적지로 간다 — 세션 의존 flat
    // 리다이렉트와 같은 부류로 307 + no-store.
    return { kind: 'redirect', response: sessionDependentRedirect(url) };
  }

  setResolvedHeaders(fwdHeaders, outcome.context);
  const token = await signResolveCache(wsSlug, projSlug, outcome.context);
  return { kind: 'set-cache', token };
}

function setResolvedHeaders(
  fwdHeaders: Headers,
  context: { orgId: string; orgRole: string; orgSlug?: string; projectId?: string; projectSlug?: string },
): void {
  fwdHeaders.set('x-resolved-org-id', context.orgId);
  fwdHeaders.set('x-resolved-org-role', context.orgRole);
  if (context.projectId) fwdHeaders.set('x-resolved-project-id', context.projectId);
  // story #4219 D1 — resolve가 이미 준 slug를 넘겨, 레이아웃이 slug만 알려고 /projects/{id}를 다시 부르지 않게.
  // slug는 ASCII가 아닐 수 있어 인코딩(헤더 값은 ByteString).
  if (context.orgSlug) fwdHeaders.set('x-resolved-org-slug', encodeURIComponent(context.orgSlug));
  if (context.projectSlug) fwdHeaders.set('x-resolved-project-slug', encodeURIComponent(context.projectSlug));
}

export function stripClientResolvedHeaders(fwdHeaders: Headers): void {
  for (const key of [...fwdHeaders.keys()]) {
    if (key.toLowerCase().startsWith('x-resolved-')) fwdHeaders.delete(key);
  }
}

// story #4299 — dev 전용(SERVER_TIMING_MARKERS · proxy()의 켜진 갈래에서만 부름). 미들웨어 시작 시각(같은 프로세스 시계의
// epoch ms)을 실은 요청 — proxyImpl의 모든 갈래가 이 요청의 헤더를 넘기므로(#4219 D1) route handler까지 닿는다.
export function withMiddlewareStart(request: NextRequest, wall: () => number = Date.now): NextRequest {
  const headers = new Headers(request.headers);
  headers.set(MW_T0_HEADER, String(wall()));
  return new NextRequest(request, { headers });
}

/** 클라이언트가 보낸 x-resolved-*를 지운 요청. 없으면 원본 그대로(새 객체 0 · 동작 변화 0). */
export function withoutClientResolvedHeaders(request: NextRequest): NextRequest {
  if (![...request.headers.keys()].some((k) => k.toLowerCase().startsWith('x-resolved-'))) return request;
  const headers = new Headers(request.headers);
  stripClientResolvedHeaders(headers);
  return new NextRequest(request, { headers });
}

export const config = {
  // story #2022: manifest.webmanifest(PWA manifest, story #2022 신설)가 favicon.ico와 달리
  // 이 matcher 제외 목록에 없어 인증 미들웨어에 걸려 /login 307로 리다이렉트됐다 — PWA 설치
  // 프롬프트·크롤러는 쿠키 없이 manifest를 fetch하므로 실사용 환경에서 매니페스트가 항상
  // 깨진 상태였을 것(로컬 실측으로 발견).
  // story #2026: 같은 클래스 재발 — public/fonts/*.woff2도 확장자 목록에 없어 미인증
  // 요청이 /login 307로 리다이렉트됐다(로컬 dev로 document.fonts 상태가 전부 error인 것을
  // 발견해 역추적). @font-face src fetch는 crossorigin 쿠키 미동봉 케이스가 있어 static
  // 폰트 파일은 favicon.ico와 동일하게 인증 예외가 맞다.
  //
  // PO 지적(#2026 리뷰): 같은 형태가 두 번(매니페스트·폰트) 났으니 다음(아이콘·사운드·
  // 비디오·소스맵)도 조용히 막힐 것 — 확장자를 하나씩 나열하는 대신 **정적 자산 확장자
  // 전 카테고리**를 미리 열어 같은 결함 클래스를 구조로 막는다. 전체 확장자 무조건 허용
  // (`.*\.[^/]+$`)은 하지 않는다 — 동적 세그먼트 값(문서 slug·공유 토큰 등)이 우연히
  // 점을 포함하면 인증이 우회되는 별도 위험이 생기기 때문에, 알려진 정적 자산 카테고리로
  // 범위를 한정한다. ⚠️ `.txt`/`.json`은 의도적으로 제외 — 다운로드·export류 인증 라우트가
  // 이 확장자로 응답할 수 있어(PUBLIC_EXACT가 이미 알려진 공개 .txt를 개별 처리 중) 넣으면
  // 그런 라우트의 인증을 통째로 우회시키는 자리다.
  //
  // story 5172 — `api/storage/local/` (and only that prefix) does not go through this proxy. That route (the local-storage signed PUT/GET) checks its own HMAC signature, reads no cookie, session or
  // x-resolved-* header and sets its own nosniff, so it uses nothing the proxy gives — but the proxy buffers the request body, and Next's default for that is 10 MB: a bigger attachment was saved as its
  // first 10 MB while the upload answered 200 (measured on the Mac copy, 5171 gap 3). Widening the buffer instead (proxyClientMaxBodySize) would open 100 MB buffering on every path of the hosted builds.
  // `api/storage/local/` ends with a slash on purpose: `/api/storage/localx` and `/api/storage/other` still go through the proxy (src/proxy.storage-local-matcher.5172.test.ts).
  matcher: [
    '/((?!_next/static|_next/image|api/storage/local/|favicon.ico|manifest.webmanifest|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|webmanifest|woff2?|ttf|otf|eot|mp3|mp4|webm|ogg|wav|map|pdf)$).*)',
  ],
};
