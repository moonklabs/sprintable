import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_ROUTER_EXPORT_WHITELIST, ROUTE_FILE_BASENAME_RE, scanFileContent, scanRepo } from './verify-route-file-exports';
import { measureFsReads } from './test-utils/fs-work';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/app');

describe('ROUTE_FILE_BASENAME_RE — story #3760 AC1', () => {
  it('page/layout/template/loading/error/not-found/default.tsx 전부 매치한다', () => {
    for (const name of ['page.tsx', 'layout.tsx', 'template.tsx', 'loading.tsx', 'error.tsx', 'not-found.tsx', 'default.tsx']) {
      expect(ROUTE_FILE_BASENAME_RE.test(name)).toBe(true);
    }
  });

  // route.ts는 HTTP 메서드 named export가 정상 계약이라 이 가드의 대상 밖이어야 한다.
  it('route.ts는 매치하지 않는다(스캔 대상 밖 — HTTP 메서드 export가 정상)', () => {
    expect(ROUTE_FILE_BASENAME_RE.test('route.ts')).toBe(false);
  });

  it('무관 파일명은 매치하지 않는다', () => {
    expect(ROUTE_FILE_BASENAME_RE.test('component.tsx')).toBe(false);
    expect(ROUTE_FILE_BASENAME_RE.test('page.test.tsx')).toBe(false);
  });
});

describe('scanFileContent — story #3760 AC1/AC2(셀프테스트)', () => {
  // 양성대조(AC2) — 화이트리스트 밖 named export(#4105 실사고 재현: publishHistorySenderLabel류
  // 헬퍼)는 반드시 RED여야 한다.
  it('⭐화이트리스트 밖 named export function → RED(#4105 실사고 재현)', () => {
    const src = `
      export default function Page() { return null; }
      export function helper() { return 1; }
    `;
    const violations = scanFileContent(src, 'fake/page.tsx');
    expect(violations).toEqual([{ file: 'fake/page.tsx', line: 3, name: 'helper' }]);
  });

  it('⭐화이트리스트 밖 named export const → RED', () => {
    const src = `
      export default function Page() { return null; }
      export const notAllowed = 42;
    `;
    const violations = scanFileContent(src, 'fake/page.tsx');
    expect(violations).toEqual([{ file: 'fake/page.tsx', line: 3, name: 'notAllowed' }]);
  });

  // 음성대조(AC2) — Next.js 화이트리스트 4종(metadata·revalidate·viewport·generateMetadata)은
  // 전부 GREEN이어야 한다(지금 develop의 실제 9건과 동형).
  it('metadata/revalidate/viewport/generateMetadata → 전부 GREEN(위반 0)', () => {
    const src = `
      export const metadata = { title: 'x' };
      export const revalidate = 300;
      export const viewport = { width: 'device-width' };
      export async function generateMetadata() { return {}; }
      export default function Page() { return null; }
    `;
    expect(scanFileContent(src, 'fake/page.tsx')).toEqual([]);
  });

  it('나머지 화이트리스트(dynamic·dynamicParams·fetchCache·runtime·preferredRegion·maxDuration·generateStaticParams·experimental_ppr·generateViewport) 전부 GREEN', () => {
    const src = `
      export const dynamic = 'force-static';
      export const dynamicParams = true;
      export const fetchCache = 'auto';
      export const runtime = 'nodejs';
      export const preferredRegion = 'auto';
      export const maxDuration = 5;
      export async function generateStaticParams() { return []; }
      export const experimental_ppr = true;
      export function generateViewport() { return {}; }
    `;
    expect(scanFileContent(src, 'fake/page.tsx')).toEqual([]);
  });

  // story #3760 CHANGES(카디르 QA, #4108) — export type/interface는 «놓친» 게 아니라
  // 의도된 정책(타입 전용 export는 컴파일 시 완전히 지워져 Next가 검사하는 런타임 export
  // 객체에 애초에 안 나타난다)이다. 이전 diff엔 이 정책이 셀프테스트로 박혀있지 않아
  // "잡든 안 잡든 표시가 안 됐다" — 이 테스트가 그 정책을 명시로 고정한다.
  it('export type/export interface는 정책상 무시된다(GREEN — 타입 전용은 런타임 export 객체에 안 나타남)', () => {
    const src = `
      export type PageProps = { params: { id: string } };
      export interface Metadata2 { title: string; }
      export default function Page() { return null; }
    `;
    expect(scanFileContent(src, 'fake/page.tsx')).toEqual([]);
  });

  // story #3760 CHANGES(카디르 QA, #4108) — export enum은 타입이 아니라 런타임 객체(값)로
  // 컴파일된다 — export type/interface와 다른 축, 화이트리스트 밖이면 잡혀야 한다.
  it('⭐export enum(런타임 객체) — 화이트리스트 밖이면 RED', () => {
    const src = `
      export enum Status { Draft, Published }
      export default function Page() { return null; }
    `;
    const violations = scanFileContent(src, 'fake/page.tsx');
    expect(violations).toEqual([{ file: 'fake/page.tsx', line: 2, name: 'Status' }]);
  });

  // story #3760 CHANGES(카디르 QA, #4108) — `export * as ns from '...'`은 `export * from`
  // (타깃을 못 읽어 fail-closed)과 다르다: 로컬 이름(ns)이 정적으로 있으므로 화이트리스트와
  // 직접 대조 가능하다 — 화이트리스트 밖이면 RED.
  it('⭐export * as ns from(네임스페이스 값 재수출) — 화이트리스트 밖이면 RED', () => {
    const src = `
      export * as helpers from './helpers';
      export default function Page() { return null; }
    `;
    const violations = scanFileContent(src, 'fake/page.tsx');
    expect(violations).toEqual([{ file: 'fake/page.tsx', line: 2, name: 'helpers' }]);
  });

  it('export * as metadata from — 이름이 화이트리스트 안이면 GREEN(이례적이지만 정직하게 통과)', () => {
    const src = `
      export * as metadata from './metadata-namespace';
      export default function Page() { return null; }
    `;
    expect(scanFileContent(src, 'fake/page.tsx')).toEqual([]);
  });

  // 재수출 형(AC2) — `export { x }`가 화이트리스트 밖 이름이면 RED, 안이면 GREEN. 재명명
  // (`export { y as metadata }`)은 "밖에서 보이는 이름"(metadata) 기준으로 판정한다.
  it('⭐export { x } 재수출 — 화이트리스트 밖이면 RED', () => {
    const src = `
      const helper = () => 1;
      export { helper };
      export default function Page() { return null; }
    `;
    const violations = scanFileContent(src, 'fake/page.tsx');
    expect(violations).toEqual([{ file: 'fake/page.tsx', line: 3, name: 'helper' }]);
  });

  it('export { x as metadata } 재명명 — 밖에서 보이는 이름이 화이트리스트면 GREEN', () => {
    const src = `
      const meta = { title: 'x' };
      export { meta as metadata };
      export default function Page() { return null; }
    `;
    expect(scanFileContent(src, 'fake/page.tsx')).toEqual([]);
  });

  // export * from(AC2) — 타깃을 resolve 안 하므로 뭐가 나가는지 모른다. fail-closed RED.
  it('⭐export * from — 재수출 대상을 모르므로 fail-closed RED', () => {
    const src = `
      export * from './helpers';
      export default function Page() { return null; }
    `;
    const violations = scanFileContent(src, 'fake/page.tsx');
    expect(violations).toHaveLength(1);
    expect(violations[0]?.file).toBe('fake/page.tsx');
  });

  it('export default function/class/화살표(ExportAssignment) 전부 "default" 이름으로 화이트리스트 통과', () => {
    expect(scanFileContent('export default function Page() { return null; }', 'a.tsx')).toEqual([]);
    expect(scanFileContent('export default class Page {}', 'b.tsx')).toEqual([]);
    expect(scanFileContent('const Page = () => null;\nexport default Page;', 'c.tsx')).toEqual([]);
  });

  // 주석 속 가짜 export — AST가 주석을 노드로 안 보므로 오탐 0(구조적, 별도 필터 불요).
  it('⭐주석 안의 export는 안 잡힌다(오탐 0 — AST가 comment를 trivia로 자연 배제)', () => {
    const src = `
      // export function fakeCommentExport() {}
      /* export const alsoFake = 1; */
      export default function Page() { return null; }
    `;
    expect(scanFileContent(src, 'fake/page.tsx')).toEqual([]);
  });

  it('파싱 실패(문법 오류)면 조용히 통과하지 않고 throw한다(story #2710 AC4 동형)', () => {
    expect(() => scanFileContent('export function {{{ broken', 'broken.tsx')).toThrow(/파싱 실패/);
  });
});

describe('scanRepo — story #3760 AC1/AC4(실 트리 실행)', () => {
  // AC4 — 지금 develop 위반 0건(PO 실측 2026-09-09 23:37Z: 파일 100·named export 9·전부
  // 화이트리스트) pin. 되돌리면(화이트리스트 밖 export가 실 트리에 들어오면) RED.
  // story #3805(PR 2[FE], 페드루 실측 2026-09-11 10:13Z) — content/channel-posts/
  // engagement/page.tsx 신설로 100→101(named export 위반 0건은 그대로 — default export만).
  // story #3807(AC3, 페드루 PO 確定 2026-09-11) — (authenticated)/desktop/page.tsx
  // 신설로 101→102(named export 위반 0건은 그대로 — default export만).
  // story #3845(§① 2026-09-14) — 독립 /standup 라우트 은퇴(page.tsx·loading.tsx 삭제,
  // legacy-resource-tables.ts RENAMED_RESOURCES 301로 흡수)로 102→100.
  // story #3844(2026-09-14) — work-list/page.tsx 신설로 100→101.
  // story #3902 — 부하 시 vitest 기본 5000ms를 넘길 수 있는 실 전수 스캔(측정: 동시부하
  // 재현 5회 = 273·259·238·187·307ms 중 최댓값 307ms → ×3 ≈ 921ms → 1000ms로 반올림).
  // story #3915(2026-09-15) — workforce/recruiter·workforce/hitl·settings/members/
  // agents/[id] 세 page.tsx 삭제(React 오류 코드 310 근본원인 — loading.tsx 스트리밍
  // 경계 아래 redirect() 호출을 next.config.ts redirects()로 이관, page.tsx 자체가
  // 불요해짐. hitl·[id] 디렉토리도 dangling 없이 통째 제거)로 101→98.
  // story #4116(2026-09-21) — organization/generation-connectors/page.tsx 신설로 98→99.
  // story #3962(2026-09-17) — `/today`(v3 첫 화면, (authenticated) 밖 신규 라우트
  // 그룹) page.tsx+layout.tsx 신설로 99→101(develop 착지).
  // story #3972(2026-09-16) — app/chat/layout.tsx+page.tsx 신설(시안 ② 3단 허브,
  // 기능 플래그 뒤)로 101→103(develop 착지).
  // story #3982(2026-09-17) — `/connect-rules`(v3 「연결·규칙」 화면, (authenticated)
  // 밖 신규 라우트 그룹) page.tsx+layout.tsx 신설로 103→105(develop 착지).
  // [SID:4021](2026-09-17, rebase 시점 재정정 2026-09-22) — onboarding/first-instruction/
  // page.tsx 신설(컴패니언 «첫 지시»가 여는 웹 진입·3995 선행)로 105→106(develop 착지).
  // story #4008(2026-09-17, rebase 시점 재정정 2026-09-22) — app/chat/layout.tsx 삭제 +
  // app/(v3)/layout.tsx 신설(그룹 레이아웃 하나로 통합, RealtimeProvider 공급) +
  // app/chat/page.tsx가 app/(v3)/chat/page.tsx로 이동 — 이 브랜치 자체 기준 순증감 0
  // (−1 챗 레이아웃, +1 v3 그룹 레이아웃, 이동은 파일 수 불변). develop 착지분 106.
  // story #3989(「일감」 흡수 3/N, rebase 시점 재정정 2026-09-22) — [ws]/[proj]/hypotheses/
  // page.tsx 신규(일감 「가설」 보기)로 106→107(이 브랜치 자체 기준 +1).
  // story #4221 — 죽은 app/dashboard/settings/error.tsx 삭제(그 경로는 redirect뿐이라 오류 경계가 뜰 일이 없음)로 107→106.
  // story #4274 — 탭 · 메뉴 목적지 loading.tsx 12개 신설([ws]/[proj] · more · org-briefing · content · organization/ 여덟)로 106→118,
  // 까디르 검수 P2(v3 플래그 ON 목적지 today · connect-rules · (v3)/chat loading.tsx 셋)로 118→121, 일감 프레임 탭 줄을 품는 loading.tsx
  // 넷(work-list · flow · epics · hypotheses — sprints · retro는 기존 파일 교체)으로 121→125(위반 0건 그대로 — default export만).
  // story #4291 — `[ws]/[proj]/layout.tsx`(일감 탭 띠 WorkTabsFrame) 하나로 125→126(default export만).
  // story #4326(까디르 4688) — `organization/workforce/runs/loading.tsx`(실행 목록 상단바 폴백) 하나로 126→127(default export만).
  // story #4333 — 시한은 기본(행 가드 · 벽시계 예산 폐기). 일의 양은 결정적으로 — 한 스캔에서 같은 파일을 두 번 읽으면 RED(measureFsReads).
  it('실 트리(apps/web/src/app) — 라우트 파일 150개·위반 0건', () => {
    const { result: __scan, maxPerFile, files: __filesRead } = measureFsReads(() => scanRepo(APP_ROOT));
    const { violations, fileCount } = __scan;
    expect(maxPerFile.count, `${maxPerFile.file} — 한 스캔에서 두 번 이상 읽음(일이 늘었다)`).toBeLessThanOrEqual(1);
    expect(__filesRead, '읽기를 실제로 셌다(헛돌지 않게)').toBeGreaterThan(0);
    // story #4490 — `onboarding/layout.tsx`(브라우저 주인 확인 TabOwnerGate) 하나로 128→129(default export만).
    // story #4548 — `desktop/remote/page.tsx`(원격 제어 켜기 웹 확인) 하나로 129→130(default export만).
    // story #4532 — `desktop/pair/page.tsx`(폰 앱 안 짝짓기 화면) 하나로 130→131(default export만).
    // story 4670 — `desktop/remote-on/page.tsx`(원격 제어를 켜는 확인 한 장) 하나로 131→132(default export만).
    // story 4712 — `native/continue/page.tsx`(«브라우저 이어받기» 확인 한 장) 하나로 132→133(default export만).
    // story 4714 — `phone-landing/page.tsx`(폰 앱을 열 때의 착지 가름) · `phone-start/page.tsx`(폰 앱의 «맥에서 시작» 화면) 둘로 133→135(default export · dynamic만).
    // story 4763 — `login/layout.tsx`(서버 레이아웃: 받기 스위치를 로그인 화면으로 내림 · default export만)로 135→136.
    // story #4885(«팀» 탭줄) — `organization/workforce/layout.tsx` · `organization/members/layout.tsx`(서버 레이아웃: 탭줄 + children · default export만) 둘로 136→138.
    // story 4886 — `design-system/page.tsx`(ds 견본 화면: default · generateMetadata) 하나로 138→139.
    // story 4910 — `[ws]/[proj]/artifacts/loading.tsx`(상단바 폴백 · default export만) 하나로 139→140.
    // story 4915 — `session-unconfirmed/page.tsx`(세션 확인 실패 때의 공개 «다시 시도» 화면 · default export만) 하나로 140→141.
    // story 4912 (B1) — `organization/workforce/api-keys/loading.tsx`(상단바 폴백 경계 · default export만) 하나로 141→142.
    // 4913 D물결 — `content/channel-posts/loading.tsx`(채널 포스트가 옛 스켈레톤을 따로 쥔다) · `content/[draftId]/loading.tsx`(상세가 옛 스켈레톤을 따로 쥔다) 둘 — default export만 — 로 142→144, 채널 포스트 D물결이 `content/channel-posts/{[draftId],calendar,engagement}/loading.tsx` 셋(옛 스켈레톤을 따로 쥔다)을 더해 144→147.
    // story 4983 (P5) — `phone-files/page.tsx`(폰 앱의 «프로젝트 파일» 화면 · default export · dynamic만) 하나로 147→148.
    // story 5031 (C1) — `loop-queue/loading.tsx`(«지금 개입할 것»이 메뉴 목적지가 되어 로딩 화면을 가짐 · default export만) 하나로 148→149.
    // story 5042 (C9) — `desktop/panel/work-item/[agentId]/page.tsx`(데스크톱 앱 작업 패널의 일감 탭이 여는 한 장 · default export만) 하나로 149→150.
    // story 5047 (C14) — `quick/page.tsx`(Mac 앱 빠른 묻기 창이 보이는 한 장 · default export만) 하나로 150→151.
    // story 5048 ⑤ — `not-found.tsx`(루트 «없는 길» — Next 기본 영어 404 대신 ds EmptyState · default export만) 하나로 151→152.
    // story 5064 (K4) — `organization/card-templates/page.tsx` · `loading.tsx`(조직의 카드 템플릿 목록 + 그 로딩 · default export만) 둘로 152→154 · W2: `card-templates/builder/page.tsx` · `loading.tsx`(만들기 화면 + 그 로딩 · default export만) 둘로 154→156.
    expect(fileCount).toBe(156);
    expect(violations).toEqual([]);
  });
});

describe('APP_ROUTER_EXPORT_WHITELIST — story #3760 AC1', () => {
  it('카드 본문이 명시한 14개와 정확히 일치한다(수 자체가 회귀가드 — 조용히 늘거나 줄면 걸림)', () => {
    expect([...APP_ROUTER_EXPORT_WHITELIST].sort()).toEqual([
      'default',
      'dynamic',
      'dynamicParams',
      'experimental_ppr',
      'fetchCache',
      'generateMetadata',
      'generateStaticParams',
      'generateViewport',
      'maxDuration',
      'metadata',
      'preferredRegion',
      'revalidate',
      'runtime',
      'viewport',
    ]);
  });
});
