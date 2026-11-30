/**
 * story #4274(E-MOBILE-SPEED · 민 기기 배포 27) — 탭 · 메뉴 목적지 loading.tsx 전수 가드.
 *
 * 왜: loading.tsx가 없는 목적지는 누른 뒤 서버 응답(RSC 450~670ms)을 다 받을 때까지 화면이 안 바뀐다(«전체» · «일감» 탭→주소 536~1000ms ·
 * 있는 «결재» · «대화»는 44~193ms).
 *
 * 목적지: nav-config(`resolveNavGroups` · `resolveChatCenterItem` · `OTHER_NAV_ITEMS`)와 탭 목적지(`resolveNavV3Destinations`)를 **v3 플래그
 * 전부 OFF · 전부 ON 두 판에서** 읽어 모은다(플래그를 켜면 «오늘» /today · «대화» /chat · «연결·규칙» /connect-rules · «일감» work-list로 바뀐다).
 * 모은 목록은 판마다 **따로** EXPECTED_OFF · EXPECTED_ON과 정확히 대조한다 — 늘거나 빠지거나 OFF/ON이 뒤바뀌면 RED(총량 하한 · 합집합 대조는
 * 하나 빠져도 · 방향이 바뀌어도 초록이었다 · 까디르 검수 P2).
 *
 * 단언:
 * 1. 모든 목적지 경로가 app/ 아래 실제 page.tsx로 풀린다(라우트 그룹 `(…)` 통과) — 못 풀리면 RED(조용히 버리지 않는다).
 * 2. 그 page.tsx를 덮는 loading.tsx가 있고, 그 loading은 화면 읽기 프로그램에 상태를 알린다 — loading 파일 자체나 그것이 import한
 *    `@/components/…` 스켈레톤 소스에 `role="status"` · `aria-busy="true"` · `sr-only` 라벨 셋 다(이름이 아니라 실제 소스를 본다).
 * 3. 일감 프레임 여섯 경로(WorkspaceFrameTabs의 탭)의 탭 줄은 `[ws]/[proj]/layout.tsx`(WorkTabsFrame)가 **한 곳에서** 쥔다(story #4291) —
 *    레이아웃은 형제 탭 이동에서 다시 그려지지 않아 로딩 경계가 떠도 탭 줄이 남는다. 그래서 자기 loading.tsx는 몸(`<WorkspaceFrameLoading />`)만
 *    그리고, `<WorkspaceFrameTabs`를 그리는 소스는 그 띠 하나뿐이다(화면 · 로더가 다시 품으면 탭 줄이 두 줄 · 자리가 다시 갈린다).
 * 4. 스켈레톤이 도착 페이지와 같은 폭 · 여백(유나 판정) — 목적지 전수를 EXPECTED_CONTAINERS(컨테이너 + 그 선언 파일) · NO_CONTAINER(이유)
 *    두 표로 덮고(합 = 목적지 · 겹침 0), 표의 컨테이너가 선언 파일에 그대로 있는지 + 그 목적지를 덮는 loading(조상 loader 포함)에 같은
 *    배치 토큰(mx-auto · w-full · max-w · p-* · lg:w/p-*)이 다 있는지 본다.
 * 5. 반대 방향 위험 — `next/navigation`의 redirect/permanentRedirect를 **import해서 부르는**(별칭 · 네임스페이스 import 포함) page.tsx ·
 *    layout.tsx는 어떤 loading.tsx 경계 아래에도 없다(스트리밍 경계 아래 redirect = React 오류 310 · story #3915). layout은 같은 폴더의
 *    loading.tsx보다 바깥이라 부모 폴더부터 본다.
 *
 * 못 잡는 것(선언): redirect를 다른 모듈에서 다시 내보내 부르는 경우(재수출 체인)는 못 본다 — 지금 app/ 안 0건.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHAT_CENTER_ITEM, OTHER_NAV_ITEMS, resolveNavGroups } from '@/lib/nav-config';
import { DEFAULT_NAV_V3_FLAGS, resolveNavV3Destinations, type NavV3Flags } from '@/lib/nav-v3-destinations';
import { WORKSPACE_FRAME_TABS } from '@/components/workspace/workspace-frame-tabs';

const APP_ROOT = __dirname;
const ALL_ON: NavV3Flags = { todayV3Enabled: true, chatV3Enabled: true, connectRulesV3Enabled: true };

type Dest = { kind: string; path: string };

/** 한 판(플래그 조합 하나)의 탭 + 메뉴 목적지. 키 = `resource:조각` 또는 정적 경로(쿼리 제외). */
function collectDestinationsFor(flags: NavV3Flags): Map<string, Dest> {
  const out = new Map<string, Dest>();
  {
    const dest = resolveNavV3Destinations(flags);
    const items: Dest[] = [
      dest.today, dest.work, dest.approvals, dest.chats, dest.more,
      ...resolveNavGroups(flags).flatMap((g) => g.items),
      CHAT_CENTER_ITEM,
      ...OTHER_NAV_ITEMS,
    ];
    for (const item of items) {
      const path = item.path.split('?')[0]!;
      out.set(item.kind === 'resource' ? `resource:${path}` : path, { kind: item.kind, path });
    }
  }
  return out;
}

/** 두 판(OFF · ON) 합집합 — loading · 상태 알림 · 컨테이너 단언은 어느 판이든 목적지가 되는 곳 전부에 건다. */
function collectDestinations(): Map<string, Dest> {
  return new Map([...collectDestinationsFor(DEFAULT_NAV_V3_FLAGS), ...collectDestinationsFor(ALL_ON)]);
}

/** 폴더 안에서 URL 조각들을 따라 page.tsx가 있는 폴더를 찾는다. 라우트 그룹 `(…)`은 URL에 안 나타나 그대로 통과. */
function findRouteDir(base: string, segs: string[]): string | null {
  if (segs.length === 0) return existsSync(join(base, 'page.tsx')) ? base : null;
  for (const name of readdirSync(base)) {
    const full = join(base, name);
    if (!statSync(full).isDirectory()) continue;
    if (name === segs[0]) {
      const hit = findRouteDir(full, segs.slice(1));
      if (hit) return hit;
    } else if (/^\(.+\)$/.test(name)) {
      const hit = findRouteDir(full, segs);
      if (hit) return hit;
    }
  }
  return null;
}

function routeDirOf(d: Dest): string | null {
  if (d.kind === 'resource') {
    const dir = join(APP_ROOT, '(authenticated)', '[ws]', '[proj]', ...d.path.split('/'));
    return existsSync(join(dir, 'page.tsx')) ? dir : null;
  }
  return findRouteDir(APP_ROOT, d.path.replace(/^\//, '').split('/').filter(Boolean));
}

/** 이 폴더부터 app/까지 거슬러 올라가며 처음 만나는 loading.tsx. */
function coveringLoading(dir: string): string | null {
  for (let d = dir; d.startsWith(APP_ROOT); d = dirname(d)) {
    const f = join(d, 'loading.tsx');
    if (existsSync(f)) return f;
    if (d === APP_ROOT) break;
  }
  return null;
}

function routeFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) routeFiles(full, out);
    else if (name === 'page.tsx' || name === 'layout.tsx') out.push(full);
  }
  return out;
}

/** `next/navigation`에서 import한 redirect/permanentRedirect를 부르는지 — 별칭(`redirect as go`) · 네임스페이스(`* as nav` → `nav.redirect(`) 포함. */
function callsNavigationRedirect(src: string): boolean {
  const locals: string[] = [];
  for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]next\/navigation['"]/g)) {
    for (const spec of m[1]!.split(',')) {
      const [imported, local] = spec.trim().split(/\s+as\s+/).map((x) => x.trim());
      if (imported === 'redirect' || imported === 'permanentRedirect') locals.push(local || imported);
    }
  }
  for (const m of src.matchAll(/import\s*\*\s*as\s+(\w+)\s+from\s*['"]next\/navigation['"]/g)) {
    locals.push(`${m[1]}.redirect`, `${m[1]}.permanentRedirect`);
  }
  const body = src.replace(/import[^;]*from\s*['"][^'"]+['"];?/g, '');
  return locals.some((name) => new RegExp(`(^|[^\\w.])${name.replace('.', '\\s*\\.\\s*')}\\s*\\(`).test(body));
}

/** 주석을 걷은 코드(주석 속 `role="status"` 설명 문구가 판정에 섞이지 않게). */
function codeOnly(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

/** story 4892 — `<SkeletonGroup label={…}>` with a NON-empty expression (an empty literal name — `label={''}` · `label={""}` · ``label={``}`` — would leave an unnamed status; `label="x"` is not the form the guard knows). */
const DS_SKELETON_GROUP_NAMED = /<SkeletonGroup\s+label=\{(?!\s*(?:''|""|``)\s*\})[^}]+\}/;
/** …and that `SkeletonGroup` must BE the ds one — imported from `@/components/ds/skeleton`; a local / other-path component with the same name proves nothing about role="status". */
const DS_SKELETON_GROUP_IMPORT = /import\s*\{[^}]*\bSkeletonGroup\b(?!\s+as\b)[^}]*\}\s*from\s*['"]@\/components\/ds\/skeleton['"]/;
/** …and the file must not define its own `SkeletonGroup` beside it (an aliased ds import + a local one of the same name would otherwise pass). */
const LOCAL_SKELETON_GROUP_DEF = /\b(?:function|const|let|var|class)\s+SkeletonGroup\b/;

/** loading 파일 자체 또는 그것이 import한 `@/components/…` 파일 중 하나가 «불러오는 중»을 제대로 알리는지 — 같은 소스에 `role="status"` ·
 * `aria-busy="true"` · 화면 읽기 프로그램용 라벨(`sr-only`) 셋 다(까디르 검수 P3 · role만 보면 라벨 없는 상태도 통과했다). */
function announcesStatus(loadingFile: string): boolean {
  const hasStatus = (f: string) => {
    const src = codeOnly(readFileSync(f, 'utf8'));
    // story 4892 — the ds SkeletonGroup (components/ds/skeleton.tsx) sets role="status" · aria-busy="true" · its name (`aria-label={label}`) ITSELF, so a placeholder built on it announces the state without
    // repeating the three literals; its `label` is required by the type. The exemption rests on that source — pinned by the test «ds SkeletonGroup는 …» below.
    const viaDsGroup = DS_SKELETON_GROUP_NAMED.test(src) && DS_SKELETON_GROUP_IMPORT.test(src) && !LOCAL_SKELETON_GROUP_DEF.test(src);
    return viaDsGroup || (/\srole="status"/.test(src) && /\saria-busy="true"/.test(src) && /className="[^"]*\bsr-only\b/.test(src));
  };
  if (hasStatus(loadingFile)) return true;
  const SRC_ROOT = join(APP_ROOT, '..');
  for (const m of readFileSync(loadingFile, 'utf8').matchAll(/from\s*['"]@\/(components\/[^'"]+)['"]/g)) {
    for (const ext of ['.tsx', '.ts']) {
      const f = join(SRC_ROOT, m[1]! + ext);
      if (existsSync(f) && hasStatus(f)) return true;
    }
  }
  return false;
}

// 판마다 따로 대조한다(까디르 검수 P2 — 합집합 하나로 대조하면 OFF/ON이 뒤바뀌어도 통과했다). 늘거나 빠지면 여기 고치고 loading.tsx를 같이 확인.
// story #4885(UI-2 AC4 PR 1) — 새 사이드바는 플래그 없이 하나라 두 판의 차이는 탭바의 v3 목적지(/today · /chat · work-list)뿐이다(/connect-rules는 꺼진 시안으로 더는 메뉴 목적지가 아니다).
const EXPECTED_OFF = [
  '/activity', '/channel', '/chats', '/content', '/content/channel-posts', '/inbox', '/loop-queue', '/more', '/org-briefing', '/organization/channels',
  '/organization/card-templates', '/organization/content-rules', '/organization/events', '/organization/generation-connectors', '/organization/insights-board',
  '/organization/members', '/organization/roles', '/organization/trust', '/organization/workforce', '/organization/workforce/api-keys',
  '/organization/workforce/runs', '/rewards', '/settings', 'resource:artifacts', 'resource:docs', 'resource:flow', 'resource:goals',
  'resource:loops', 'resource:storage',
].sort();
const EXPECTED_ON = [
  '/activity', '/channel', '/chats', '/content', '/content/channel-posts', '/inbox', '/loop-queue', '/more', '/org-briefing', '/organization/channels',
  '/organization/card-templates', '/organization/content-rules', '/organization/events', '/organization/generation-connectors', '/organization/insights-board',
  '/organization/members', '/organization/roles', '/organization/trust', '/organization/workforce', '/organization/workforce/api-keys',
  '/organization/workforce/runs', '/rewards', '/settings', 'resource:artifacts', 'resource:docs', 'resource:flow', 'resource:goals',
  'resource:loops', 'resource:storage', '/chat', '/today', 'resource:work-list',
].sort();

// 목적지 전수의 «페이지 컨테이너» 표(유나 «스켈레톤 = 페이지 컨테이너» · 까디르 검수 P2 — 첫 className만 · 조상 loader 건너뜀 · 하한 8 대신 목록 대조).
// source = 그 컨테이너 className이 실제로 선언된 파일(app/ 기준 상대 · `../`는 src/). 표에 없는 목적지는 NO_CONTAINER에 이유와 함께.
const EXPECTED_CONTAINERS: Record<string, { source: string; container: string }> = {
  '/organization/members': { source: '(authenticated)/organization/members/page.tsx', container: 'mx-auto w-full max-w-3xl space-y-3 p-6' },
  '/settings': { source: '(authenticated)/settings/page.tsx', container: 'mx-auto w-full max-w-3xl p-4 lg:p-6' },
  '/org-briefing': { source: '../components/org-briefing/org-briefing-shell.tsx', container: 'w-full space-y-6 p-4 lg:p-6' }, // story 5031 (5c): the home body fills the inset — the centred max-w-4xl column is gone (the skeleton in org-briefing/loading.tsx follows)
  '/more': { source: '(authenticated)/more/page.tsx', container: 'flex flex-col p-4' },
  '/today': { source: '../components/today-v3/today-v3-screen.tsx', container: 'min-h-0 w-full shrink-0 overflow-auto border-r border-border p-5 lg:w-98' },
  '/chat': { source: '../components/chat-v3/chat-v3-screen.tsx', container: 'flex flex-1 flex-col gap-3 p-5' },
};
// 폭 · 여백 컨테이너가 없는(전폭 · 자체 레이아웃) 목적지 — 기본 PageSkeleton(`space-y-6 p-6`) 또는 전용 스켈레톤.
const NO_CONTAINER: Record<string, string> = {
  '/activity': '활동 로그 뷰가 전폭 목록(컨테이너 없음)',
  '/chats': '대화 목록 전폭 · 전용 스켈레톤(chats/loading.tsx)',
  '/inbox': '결재함 전폭 목록',
  '/organization/workforce': '에이전트 화면 전폭',
  '/organization/channels': '4913 한 쪽 틀 — 폭 · 여백은 PageFrame(ds) 한 곳이 정한다 · 로딩도 같은 틀(OrgScreenLoading = PageFrame)이라 갈릴 수 없다(org-frame.guard가 로딩 파일이 그 틀을 쓰는지 본다)',
  '/organization/events': '4913 한 쪽 틀 — 폭 · 여백은 PageFrame(ds) 한 곳이 정한다 · 로딩도 같은 틀(OrgScreenLoading = PageFrame)이라 갈릴 수 없다(org-frame.guard가 로딩 파일이 그 틀을 쓰는지 본다)',
  '/organization/card-templates': '4913 한 쪽 틀 — 폭 · 여백은 PageFrame(ds) 한 곳이 정한다 · 로딩도 같은 틀(OrgScreenLoading = PageFrame)이라 갈릴 수 없다(org-frame.guard가 로딩 파일이 그 틀을 쓰는지 본다)',
  '/content': '4913 한 쪽 틀 — 폭 · 여백은 PageFrame(ds) 한 곳이 정한다 · 로딩도 같은 틀(OrgScreenLoading = PageFrame)이라 갈릴 수 없다(org-frame.guard가 로딩 파일이 그 틀을 쓰는지 본다)',
  '/organization/insights-board': '4913 한 쪽 틀 — 폭 · 여백은 PageFrame(ds) 한 곳이 정한다 · 로딩도 같은 틀(OrgScreenLoading = PageFrame)이라 갈릴 수 없다(org-frame.guard가 로딩 파일이 그 틀을 쓰는지 본다)',
  '/content/channel-posts': '4913 한 쪽 틀 — 폭 · 여백은 PageFrame(ds) 한 곳이 정한다 · 로딩도 같은 틀(OrgScreenLoading = PageFrame)이라 갈릴 수 없다(org-frame.guard가 로딩 파일이 그 틀을 쓰는지 본다)',
  '/organization/content-rules': '4913 한 쪽 틀 — 폭 · 여백은 PageFrame(ds) 한 곳이 정한다 · 로딩도 같은 틀(OrgScreenLoading = PageFrame)이라 갈릴 수 없다(org-frame.guard가 로딩 파일이 그 틀을 쓰는지 본다)',
  '/organization/generation-connectors': '4913 한 쪽 틀 — 폭 · 여백은 PageFrame(ds) 한 곳이 정한다 · 로딩도 같은 틀(OrgScreenLoading = PageFrame)이라 갈릴 수 없다(org-frame.guard가 로딩 파일이 그 틀을 쓰는지 본다)',
  '/organization/roles': '4913 한 쪽 틀 — 폭 · 여백은 PageFrame(ds) 한 곳이 정한다 · 로딩도 같은 틀(OrgScreenLoading = PageFrame)이라 갈릴 수 없다(org-frame.guard가 로딩 파일이 그 틀을 쓰는지 본다)',
  '/organization/trust': '4913 한 쪽 틀 — 폭 · 여백은 PageFrame(ds) 한 곳이 정한다 · 로딩도 같은 틀(OrgScreenLoading = PageFrame)이라 갈릴 수 없다(org-frame.guard가 로딩 파일이 그 틀을 쓰는지 본다)',
  '/organization/workforce/runs': '에이전트 실행 기록 전폭 목록(story #4885 새 입구 — 화면 자체는 그대로)',
  '/organization/workforce/api-keys': '에이전트 키 관리 화면(story #4885 새 입구 — 화면 자체는 그대로)',
  '/rewards': '리워드 화면(story #4885 «그 밖» — 화면 자체는 그대로)',
  '/channel': '채널 채팅 전폭(story #4885 «그 밖» — 화면 자체는 그대로)',
  '/loop-queue': '지금 개입할 것 큐(story 5031 «그 밖» 입구 — 화면 자체는 그대로 · 기본 PageSkeleton)',
  'resource:artifacts': '산출물 갤러리 전폭',
  'resource:docs': '문서 트리 · 편집기 전폭',
  'resource:flow': '일감 프레임 — 몸 스켈레톤 WorkspaceFrameLoading · 탭 줄은 레이아웃 띠(별 단언)',
  'resource:work-list': '일감 프레임 — 몸 스켈레톤 WorkspaceFrameLoading · 탭 줄은 레이아웃 띠(별 단언)',
  'resource:goals': '목표 전용 스켈레톤(EpicsSkeleton)',
  'resource:loops': '실행 목록 전폭',
  'resource:storage': '스토리지 2단(폰 1단) 전폭',
};

describe('story #4274 — 탭 · 메뉴 목적지 loading.tsx 전수(v3 플래그 OFF · ON)', () => {
  const destinations = collectDestinations();

  it('⭐목적지 목록이 판마다 정확히 같다 — 플래그 OFF · ON을 따로(뒤바뀌거나 늘거나 빠지면 RED)', () => {
    expect([...collectDestinationsFor(DEFAULT_NAV_V3_FLAGS).keys()].sort()).toEqual(EXPECTED_OFF);
    expect([...collectDestinationsFor(ALL_ON).keys()].sort()).toEqual(EXPECTED_ON);
  });

  it('⭐모든 목적지가 app/ 아래 실제 page.tsx로 풀린다(못 풀리면 RED · 조용히 버리지 않는다)', () => {
    const unresolved = [...destinations].filter(([, d]) => routeDirOf(d) === null).map(([k]) => k);
    expect(unresolved, `page.tsx로 안 풀리는 목적지: ${unresolved.join(', ')}`).toEqual([]);
  });

  it('⭐모든 목적지를 loading.tsx가 덮고, 그 loading은 상태를 알린다(자기 · import한 스켈레톤 소스에 role="status")', () => {
    const problems: string[] = [];
    for (const [k, d] of destinations) {
      const dir = routeDirOf(d);
      if (!dir) continue; // 위 단언이 잡는다
      const loading = coveringLoading(dir);
      if (!loading) { problems.push(`${k}: loading.tsx 없음`); continue; }
      if (!announcesStatus(loading)) problems.push(`${k}: ${relative(APP_ROOT, loading)} 상태 알림 없음`);
    }
    expect(problems).toEqual([]);
  });

  it('⭐SkeletonGroup 면제는 «이름이 비지 않은» label={…}만 — 빈 문자열 이름 · 따옴표 문자열 꼴 · label 없음은 인정하지 않는다', () => {
    expect(DS_SKELETON_GROUP_NAMED.test("<SkeletonGroup label={t('loading')} className=\"x\">")).toBe(true);
    expect(DS_SKELETON_GROUP_NAMED.test("<SkeletonGroup label={tc('loading')}>")).toBe(true);
    expect(DS_SKELETON_GROUP_NAMED.test("<SkeletonGroup label={''} className=\"x\">")).toBe(false);
    expect(DS_SKELETON_GROUP_NAMED.test('<SkeletonGroup label={""}>')).toBe(false);
    expect(DS_SKELETON_GROUP_NAMED.test('<SkeletonGroup label={``}>')).toBe(false);
    expect(DS_SKELETON_GROUP_NAMED.test('<SkeletonGroup label="x">')).toBe(false);
    expect(DS_SKELETON_GROUP_NAMED.test('<SkeletonGroup className="x">')).toBe(false);
  });

  it('⭐SkeletonGroup 면제는 ds 부품(@/components/ds/skeleton)에서 가져온 것만 — 이름만 같은 다른 컴포넌트는 인정하지 않는다', () => {
    expect(DS_SKELETON_GROUP_IMPORT.test("import { Skeleton, SkeletonGroup } from '@/components/ds/skeleton';")).toBe(true);
    expect(DS_SKELETON_GROUP_IMPORT.test('import { SkeletonGroup } from "@/components/ds/skeleton";')).toBe(true);
    expect(DS_SKELETON_GROUP_IMPORT.test("import { SkeletonGroup } from '@/components/ui/skeleton';")).toBe(false);
    expect(DS_SKELETON_GROUP_IMPORT.test("import { Skeleton } from '@/components/ds/skeleton';\nfunction SkeletonGroup() { return null; }")).toBe(false);
    expect(DS_SKELETON_GROUP_IMPORT.test("import { SkeletonGroupX } from '@/components/ds/skeleton';")).toBe(false);
    expect(DS_SKELETON_GROUP_IMPORT.test("import { SkeletonGroup as DsSkeletonGroup } from '@/components/ds/skeleton';")).toBe(false);
    expect(DS_SKELETON_GROUP_IMPORT.test("import { Skeleton, SkeletonGroup } from '@/components/ds/skeleton';")).toBe(true);
  });

  it('⭐announcesStatus: 이름만 같은 로컬 SkeletonGroup는 인정 안 함 · ds 부품에서 가져온 것은 인정', () => {
    const dir = mkdtempSync(join(tmpdir(), 'loading-guard-'));
    try {
      const local = join(dir, 'local.tsx');
      writeFileSync(local, "function SkeletonGroup({ children }: { label: string; children: unknown }) { return children; }\nexport default function Loading() { return <SkeletonGroup label={t('loading')}>x</SkeletonGroup>; }\n");
      const ds = join(dir, 'ds.tsx');
      writeFileSync(ds, "import { SkeletonGroup } from '@/components/ds/skeleton';\nexport default function Loading() { return <SkeletonGroup label={t('loading')}>x</SkeletonGroup>; }\n");
      const aliased = join(dir, 'aliased.tsx');   // the ds one imported under another name + a local one with the exempt name
      writeFileSync(aliased, "import { SkeletonGroup as DsSkeletonGroup } from '@/components/ds/skeleton';\nconst SkeletonGroup = ({ children }: { label: string; children: unknown }) => children;\nexport default function Loading() { return <SkeletonGroup label={t('loading')}>x</SkeletonGroup>; }\n");
      const both = join(dir, 'both.tsx');   // the ds import (unaliased) + a local definition of the same name
      writeFileSync(both, "import { SkeletonGroup } from '@/components/ds/skeleton';\nconst SkeletonGroup = ({ children }: { label: string; children: unknown }) => children;\nexport default function Loading() { return <SkeletonGroup label={t('loading')}>x</SkeletonGroup>; }\n");
      const other = join(dir, 'other.tsx');   // same name from somewhere else, no local definition
      writeFileSync(other, "import { SkeletonGroup } from './not-the-ds';\nexport default function Loading() { return <SkeletonGroup label={t('loading')}>x</SkeletonGroup>; }\n");
      expect(announcesStatus(both)).toBe(false);
      expect(announcesStatus(other)).toBe(false);
      expect(announcesStatus(aliased)).toBe(false);
      expect(announcesStatus(local)).toBe(false);
      expect(announcesStatus(ds)).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('⭐ds SkeletonGroup는 role="status" · aria-busy="true" · 이름(aria-label={label})을 부품 안에서 정한다 — 가드가 «SkeletonGroup + label»을 상태 알림으로 인정하는 근거', () => {
    const ds = codeOnly(readFileSync(join(APP_ROOT, '../components/ds/skeleton.tsx'), 'utf8'));
    expect(ds).toMatch(/role="status"/);
    expect(ds).toMatch(/aria-busy="true"/);
    expect(ds).toMatch(/aria-label=\{label\}/);
    expect(ds).toMatch(/label: string;/);   // the name is required, not optional
  });

  it('⭐일감 프레임 여섯 경로: 자기 loading.tsx는 몸 스켈레톤(<WorkspaceFrameLoading />)만 · 탭 줄은 품지 않음', () => {
    expect(WORKSPACE_FRAME_TABS.length).toBeGreaterThanOrEqual(6);
    const problems: string[] = [];
    for (const tab of WORKSPACE_FRAME_TABS) {
      const own = join(APP_ROOT, '(authenticated)', '[ws]', '[proj]', tab.path, 'loading.tsx');
      if (!existsSync(own)) { problems.push(`${tab.path}: 자기 loading.tsx 없음`); continue; }
      const src = codeOnly(readFileSync(own, 'utf8'));
      if (!/<WorkspaceFrameLoading\s*\/>/.test(src)) problems.push(`${tab.path}: <WorkspaceFrameLoading /> 아님`);
      if (/<WorkspaceFrameTabs\b/.test(src)) problems.push(`${tab.path}: 로더가 탭 줄을 품음(레이아웃 띠와 두 줄)`);
    }
    expect(problems).toEqual([]);
  });

  it('⭐탭 줄(<WorkspaceFrameTabs>)을 그리는 소스는 레이아웃 띠(WorkTabsFrame) 하나 · `[ws]/[proj]/layout.tsx`가 그 띠를 씌운다', () => {
    const SRC = join(APP_ROOT, '..');
    const renderers: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) { if (name !== 'node_modules') walk(full); continue; }
        if (!/\.tsx$/.test(name) || /\.test\.tsx$/.test(name)) continue;
        if (/<WorkspaceFrameTabs\b/.test(codeOnly(readFileSync(full, 'utf8')))) renderers.push(relative(SRC, full));
      }
    };
    walk(SRC);
    expect(renderers).toEqual(['components/workspace/work-tabs-frame.tsx']);
    const layout = join(APP_ROOT, '(authenticated)', '[ws]', '[proj]', 'layout.tsx');
    expect(existsSync(layout), '[ws]/[proj]/layout.tsx').toBe(true);
    expect(codeOnly(readFileSync(layout, 'utf8'))).toMatch(/<WorkTabsFrame\b/);
  });

  it('⭐컨테이너 표가 목적지 전수를 덮는다(표 ∪ 없음 목록 = 목적지 · 겹침 0)', () => {
    const covered = [...Object.keys(EXPECTED_CONTAINERS), ...Object.keys(NO_CONTAINER)].sort();
    expect(covered).toEqual([...destinations.keys()].sort());
    expect(Object.keys(EXPECTED_CONTAINERS).filter((k) => k in NO_CONTAINER)).toEqual([]);
  });

  it('⭐표의 컨테이너가 실제 소스에 있고, 그 목적지를 덮는 loading이 같은 폭 · 여백 토큰을 쓴다', () => {
    const LAYOUT_TOKEN = /^(mx-auto|w-full|max-w-\S+|p-\S+|px-\S+|py-\S+|(sm|md|lg):(p|w|max-w)-\S+)$/;
    const problems: string[] = [];
    for (const [k, { source, container }] of Object.entries(EXPECTED_CONTAINERS)) {
      const src = codeOnly(readFileSync(join(APP_ROOT, source), 'utf8'));
      if (!src.includes(`className="${container}"`)) { problems.push(`${k}: ${source}에 컨테이너 "${container}" 없음(화면이 바뀌면 표 갱신)`); continue; }
      const dir = routeDirOf(destinations.get(k)!);
      const loading = dir ? coveringLoading(dir) : null;
      if (!loading) { problems.push(`${k}: loading 없음`); continue; }
      const have = new Set((codeOnly(readFileSync(loading, 'utf8')).match(/className="([^"]*)"/g) ?? []).flatMap((m) => m.slice(11, -1).split(/\s+/)));
      const missing = container.split(/\s+/).filter((t) => LAYOUT_TOKEN.test(t) && !have.has(t));
      if (missing.length) problems.push(`${k}: ${relative(APP_ROOT, loading)}에 없는 배치 토큰 ${missing.join(' ')}`);
    }
    expect(problems).toEqual([]);
  });

  it('⭐v3 목적지(/today · /chat) loading은 v3 셸 뼈대(V3ShellLoading · v3-shell-root) 안에 그린다', () => {
    // 까디르 델타 — 표의 컨테이너 토큰만 보면 셸 감싸개(V3ShellLoading)를 빼도 초록이었다. 감싸개 사용 + 그 감싸개가 v3 셸 뿌리 클래스를 쓰는지.
    const shell = codeOnly(readFileSync(join(APP_ROOT, '../components/nav/v3-shell-loading.tsx'), 'utf8'));
    expect(shell).toMatch(/className="v3-shell-root\b/);
    // 유나 판정(4643) — v3 화면은 하단 탭바를 스스로 그린다 → 셸 loading에도(없으면 390에서 탭바가 사라졌다 돌아온다).
    expect(shell).toMatch(/<MobileTabBar\b/);
    const problems: string[] = [];
    for (const k of ['/today', '/chat']) {
      const dir = routeDirOf(destinations.get(k)!);
      const own = dir ? join(dir, 'loading.tsx') : null;
      if (!own || !existsSync(own)) { problems.push(`${k}: 자기 loading.tsx 없음`); continue; }
      if (!/<V3ShellLoading\b/.test(codeOnly(readFileSync(own, 'utf8')))) problems.push(`${k}: V3ShellLoading 감싸개 없음`);
    }
    expect(problems).toEqual([]);
  });

  it('⭐redirect를 import해 부르는 page · layout은 어떤 loading.tsx 경계 아래에도 없다(React 오류 310 · story #3915)', () => {
    const offenders = routeFiles(APP_ROOT)
      .filter((f) => callsNavigationRedirect(readFileSync(f, 'utf8')))
      .map((f) => ({ f, loading: coveringLoading(f.endsWith('layout.tsx') ? dirname(dirname(f)) : dirname(f)) }))
      .filter((x) => x.loading !== null)
      .map((x) => `${relative(APP_ROOT, x.f)} ← ${relative(APP_ROOT, x.loading!)}`);
    expect(offenders, `redirect가 스트리밍 경계 아래: ${offenders.join(', ')}`).toEqual([]);
  });

  it('redirect 검출기 — 별칭 · 네임스페이스 · 공백 변형을 잡고, import만 하고 안 부르면 안 잡는다', () => {
    expect(callsNavigationRedirect(`import { redirect } from 'next/navigation';\nexport default function P() { redirect('/x'); }`)).toBe(true);
    expect(callsNavigationRedirect(`import { notFound, redirect as go } from "next/navigation";\nexport default function P() { go ('/x'); }`)).toBe(true);
    expect(callsNavigationRedirect(`import * as nav from 'next/navigation';\nexport default function P() { nav . permanentRedirect('/x'); }`)).toBe(true);
    expect(callsNavigationRedirect(`import { redirect } from 'next/navigation';\nexport default function P() { return null; }`)).toBe(false);
    expect(callsNavigationRedirect(`import { notFound } from 'next/navigation';\nfunction redirect() {}\nexport default function P() { notFound(); }`)).toBe(false);
  });
});
