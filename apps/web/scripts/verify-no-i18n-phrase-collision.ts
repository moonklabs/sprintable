/**
 * story #2367 회귀가드 — 「같은 파일이 렌더하는 두 문구가, «수와 함께 서는» 자리에서 부분
 * 문자열로 겹치면」CI가 잡는다. #2352(「막힘 28」↔「막힘 0」)·#2365(「승인 대기 30」↔「승인
 * 대기」)가 같은 병을 두 번 냈다 — 세 번째를 사고로 만나지 않으려고 정적 스캔으로 올린다.
 *
 * ⭐스코프 경위(오르테가군 판정, 2026-07-31 — 실측 넷을 대 보고 정한 것) — 처음엔 import를
 * 따라가는 전이적 폐쇄(「부모가 자식을 렌더하면 자식의 문구도 부모 화면의 일부」)로 시도했으나
 * depth 1만 가도 681건, 무제한이면 2172건까지 폭발했다(page.tsx 하나가 앱의 절반을 끌어옴).
 * 파일 자신의 키만 봐도(258건) 대부분이 「같은 개념을 여러 자리서 말한다」(docs.save="저장"
 * ↔ statusSaved="저장 완료" — 정상)였지 「다른 두 셈을 같은 말로 헷갈린다」(#2352·#2365의
 * 진짜 모양)가 아니었다. 그래서 축을 둘로 좁혔다:
 *   ①스코프 = «한 파일 안»만(전이적 폐쇄 없음)
 *   ②그 중에서도 «최소 한쪽이 수와 함께 서는» 쌍만(아래 isNumberAdjacent) — #2352·#2365
 *     둘 다 한쪽이 카운터였다(28·30). docs.save↔statusSaved류는 수가 안 붙어 저절로 빠진다.
 *     처음엔 "호출 자리에 2번째 인자가 있는가"·"근접(±150자)에 `value={` prop이 있는가"도
 *     같이 넣어 119건이 나왔으나, 표본을 열어 보니 form 필드가 몰린 파일(goals-client.tsx
 *     등)에서 근접 `value={`가 «전혀 무관한 옆 input»까지 우연히 잡아 노이즈였다 — 데이터
 *     근거가 약한 휴리스틱이라 뺐다. ko.json 값 자체의 `{n}`류 보간 하나만 남기니(가장 정밀한
 *     신호 — "이 문구 템플릿 자체가 수를 담는다"는 사실이지 근접 추정이 아니다) 40건으로
 *     줄었고 표본이 실제로 #2352·#2365과 같은 모양(짧은 라벨 ⊂ 카운터 달린 긴 문구)이었다.
 *
 * ⛔이 v1은 #2352·#2365 «원 사고 자체»를 재현 못한다 — 둘 다 서로 다른 파일(next-maker-
 * header.tsx ↔ flow-client.tsx)이 원인이었다. AC2(양성대조)는 «같은 파일 안»에서 같은
 * 모양(라벨+수)을 만든 합성 픽스처로 세운다 — 크로스파일은 #2744처럼 손수 테스트 영역.
 *
 * AC4 — 이 가드가 «못 잡는 것» 넷. 선언 안 하면 다음 사람이 "이게 다 본다"로 읽는다.
 *   ㉠크로스파일(다른 컴포넌트가 같은 화면에 서는 경우) — #2352·#2365 원 사고 자체가 이 모양.
 *     정적 분석으로 "같은 화면인가"를 못 재 v1 스코프 밖(위 경위 그대로).
 *   ㉡동적 키 조합 — `t(\`status_${x}\`)`처럼 키 이름이 런타임에 조립되면 정규식이 문자열
 *     리터럴을 못 뽑는다(까심 1차 표본에서 5개 소비처가 이 모양으로 실측됨).
 *   ㉢en.json 미검사 — 이번 판은 ko.json만 본다.
 *   ㉣「수와 함께」판정 자체가 근사다 — ko.json 값이 `{n}`류 보간 자리를 갖는지만 본다.
 *     next-maker-header.tsx의 실제 사고 모양(`<ZeroStageCell value={n} label={t('key')} />`
 *     — 수가 문자열 «밖»에서 형제 prop으로 서는 경우)은 이 신호로 못 잡는다(위 경위 그대로
 *     — 근접 휴리스틱은 노이즈가 더 커서 뺐다). 실제 렌더 결과를 실행해 보지도 않는다.
 *     ⭐⭐(유나양 실측, 2026-07-31) — 그래서 이 스캔은 «값 안에 수가 있는» 충돌만 본다.
 *     수가 «따로» 렌더되는 자리(수 카드 라벨류 — flow.nextMakerPendingApproval="게이트
 *     승인 대기"·glance.exceptionKindGatePending="결재 대기" 등, 넷 다 numberAdjacent=false로
 *     실측 확認)는 못 잡는다 — #2365가 정확히 그 종류였다. 즉 «이 가드를 낳은 사례 자체를
 *     이 가드가 못 잡는다». 안 적으면 다음 사람이 "이 축은 CI가 본다"로 읽고 손을 놓는다.
 *
 * AC5 — 오탐(지금은 안 겹치는데 걸리는 것)은 EXEMPT_PAIRS에 "왜"·"언제 다시 볼지"와 함께
 * 등재한다. 이유 없는 예외는 다음 사람이 못 읽는다.
 *
 * ⚠️CI 안전장치 — 이 스텝은 `ci` job(required check) 안에 있다. 이 스토리 자신은 카피를
 * 안 고치므로(AC6) 이번 첫 스캔이 잡은 40건이 그대로 남는데, 그걸 그냥 FAIL로 두면 이
 * PR도 다른 모든 PR도 영원히 막힌다 — verify-no-new-md-breakpoint.ts의 ALLOWLIST와 같은
 * 관례로 GRANDFATHER_BASELINE(아래, #2367 최초 스캔 40건)을 얼린다. «새» 충돌(baseline
 * 밖)만 FAIL — grandfather는 매 실행 로그에 그대로 찍혀 "원래 그런 것"으로 안 묻힌다.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// story #2410 회귀(카디르 QA, PR #2790, 2026-08-01) — SRC_ROOT를 `process.cwd()` 기준으로
// 잡았다가 루트에서 도는 `pnpm vitest run`(CI)이 이 모듈을 import하는 순간 ENOENT로 죽었다.
// scanRepository() 추출 전엔 main()이 CLI 전용이라 cwd가 항상 apps/web이라 안 터졌던 것 —
// 같은 레포 같은 날 #2774(verify-no-orphan-resource-routes.ts)와 동일한 병. 스크립트 자기
// 위치(import.meta.url) 기준으로 고정하면 호출부의 cwd와 무관해진다.
const SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');
const MESSAGES_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../messages', 'ko.json');
const EXT_RE = /\.(tsx?|jsx?)$/;
const TEST_RE = /\.(test|spec)\.[tj]sx?$/;

export interface CollisionPair {
  keyA: string;
  keyB: string;
  valueA: string;
  valueB: string;
  file: string;
}

// ── 파일이 직접 쓰는 (namespace, key) + 「수와 함께 서는가」 ─────────────────

const USE_TRANSLATIONS_RE = /\bconst\s+(\w+)\s*=\s*useTranslations(?:<[^>()]*>)?\(\s*(?:['"]([^'"]+)['"])?\s*\)/g;

/** 파일 안의 `const X = useTranslations('ns')` 바인딩을 전부 뽑는다. 네임스페이스 없이
 * 부르는 형태(`useTranslations()`)는 이 축의 대상이 아니라 건너뛴다(안전한 쪽 누락). */
export function parseTranslationBindings(content: string): Map<string, string> {
  const bindings = new Map<string, string>();
  for (const m of content.matchAll(USE_TRANSLATIONS_RE)) {
    if (m[2]) bindings.set(m[1], m[2]);
  }
  return bindings;
}

/** 바인딩된 변수로 부르는 `varName('key')` 호출을 전부 (namespace.key) 집합으로 뽑는다.
 * ⛔동적 키(`varName(\`...${x}\`)`)는 문자열 리터럴이 아니라 이 정규식이 원래 못 본다
 * (AC4㉡ — countDynamicKeyCalls가 이걸 센다). */
export function parseKeyUsages(content: string, bindings: Map<string, string>): Set<string> {
  const used = new Set<string>();
  for (const [varName, namespace] of bindings) {
    const re = new RegExp(`(?<![\\w.])${varName}\\(\\s*['"]([A-Za-z0-9_.]+)['"]`, 'g');
    for (const m of content.matchAll(re)) {
      used.add(`${namespace}.${m[1]}`);
    }
  }
  return used;
}

/** AC4㉡ 카운트용 — 바인딩된 변수를 템플릿 리터럴로 부르는 자리(정적으로 못 뽑는 동적 키). */
export function countDynamicKeyCalls(content: string, bindings: Map<string, string>): number {
  let count = 0;
  for (const varName of bindings.keys()) {
    const re = new RegExp(`(?<![\\w.])${varName}\\(\\s*\`[^\`]*\\$\\{`, 'g');
    count += [...content.matchAll(re)].length;
  }
  return count;
}

// ── ko.json 평평화(중첩 네임스페이스 지원 — proofCapsule.claim.* 등) ──────────

export function flattenMessages(obj: Record<string, unknown>, prefix = ''): Map<string, string> {
  const flat = new Map<string, string>();
  for (const [k, v] of Object.entries(obj)) {
    const qualified = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') {
      flat.set(qualified, v);
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const [nk, nv] of flattenMessages(v as Record<string, unknown>, qualified)) {
        flat.set(nk, nv);
      }
    }
  }
  return flat;
}

// story #2410 — 이름(isNumberAdjacent)과 «재는 것»을 맞춘다. 예전 PLACEHOLDER_VALUE_RE는
// 보간 자리가 «있기만 하면» true였다 — 그게 이름·런타임처럼 «수가 아닌» 보간까지 「수와
// 함께 선다」로 잘못 읽어 EXEMPT_PAIRS가 7건까지 쌓인 근본원인이었다(#2404: {runtime} ·
// #2406: {name}). 47개(GRANDFATHER_BASELINE 40 + EXEMPT_PAIRS 7)에 실제로 쓰이는 보간
// 이름을 전수 대조해(2026-08-02) 「절대 수가 아님을 값을 직접 읽어 확認한」 이름만 배제
// 목록에 올린다 — 나머지(미확認·모호한 것 포함)는 «안전한 쪽»(예전과 동일하게 true)으로
// 남긴다. 모르는 이름을 마음대로 false로 내리면 그게 새 오탐이 아니라 새 «누락»(놓친 진짜
// 충돌)이 되고, 이 가드는 놓치는 쪽보다 과하게 잡는 쪽이 안전하다(EXEMPT_PAIRS로 되돌릴
// 수 있지만 누락은 그 자체로 안 보인다).
//
// 배제 근거(각 이름의 실제 ko.json 값을 직접 읽고 판정, 파일 하단 커밋 참조):
//   name       — 사람/에이전트 이름("{name} 비활성화"·"{name}이(가)...")
//   runtime    — MCP 런타임 이름("{runtime} MCP 설정" — claude-code 등)
//   filename·promptFile — 파일 이름
//   gate       — 게이트 이름/사유 문자열("{gate} 대기 중")
//   role       — 역할 이름(PM/Engineer 등)
//   project    — 프로젝트 이름
//   teamId     — Slack 워크스페이스 ID(문자열 식별자, 카운트 아님)
//   dir        — 방향 기호(↑/↓), 수치 아님
//   sources·excludes — 수집 범위를 나타내는 라벨 목록
//   slug       — 조직 slug(예: "moonklabs" — teamId와 같은 축, 문자열 식별자·카운트 아님).
//                story #2666 — eventKeyPrefixHint의 원래 값이 "org.{조직 slug}."처럼 ICU
//                무효 자리표시자였던 걸 "org.{slug}."로 고치며 처음 이 가드에 노출됐다
//                (전엔 파싱 실패로 스캔 자체가 이 문구를 못 봤다).
//   tier       — 요금제 이름(free/starter/team/business — role·project와 같은 축, 카운트
//                아님). story #2909②(카디르 QA, PR#3321, 2026-08-21) — billing-tab.tsx
//                신규 문안(changeTierDialogTitle="{tier}로 플랜 변경" 등)이 이 이름을 몰라
//                「진짜 카운트가 있다」로 오판해, «플랜»·«취소» 같은 짧은 기존 라벨과 부분
//                문자열로 겹쳤다(카디르군 실측 4건, 전부 이 이름 하나가 원인). "실제로 채우는
//                값을 먼저 읽는다"(위 규율) — checkoutDialogTitle의 기존 {tier}도 동일 축이며
//                지금까지 우연히 이 스캔에 안 걸렸을 뿐 이름·경로류가 맞다.
//   date       — YYYY-MM-DD 형식 캘린더 날짜(story #2989, PR#3423 리뷰 — 구독 종료일
//                표시). payment-method-section.tsx가 채우는 값은
//                `outcome.currentPeriodEnd?.slice(0, 10)`(예: "2026-09-24") — teamId·slug와
//                같은 축의 «불투명 포맷 값»이지 «N개/N건류 카운트»가 아니다(자릿수가 늘거나
//                줄어도 문법이 안 바뀜 — 이 가드가 지키려는 «수와 함께 서는 문구» 축과 무관).
//   provider   — OAuth 로그인 provider 이름(story #3149, linked-accounts-section.tsx —
//                `{provider}`를 채우는 값은 코드상 항상 'Google'|'Apple' 리터럴 둘 중
//                하나뿐, role·project·tier와 같은 축의 카테고리 라벨이지 카운트가 아니다.
//                CI가 settings.linkedAccountsLinkedSuccess/linkedAccountsUnlinkedSuccess를
//                settings.linkedAccountsConnect="연결"과 충돌로 잡았는데, EXEMPT_PAIRS(개별
//                쌍 예외)가 아니라 여기(이름 자체가 비수치임을 선언)가 맞는 자리다 — 이
//                이름을 쓰는 다음 키가 생겨도 자동으로 같은 판정을 받는다(EXEMPT_PAIRS는
//                그 다음 키를 또 개별 등재해야 한다).
//   channel    — 채널 표시 이름(story #3583, 2026-09-06 — channelConnectAction<->
//                channelConnectOwnerOnlyReason이 channels/page.tsx에서 처음 같은 파일에
//                동시 노출돼 걸렸다). ko.json 전체 {channel} 보간 9곳을 직접 읽어 확認 —
//                전부 "Threads"·"GA4" 류 채널 표시 이름이지 수가 아니다. role·project·
//                slug·tier와 같은 축(카테고리/식별자 라벨). EXEMPT_PAIRS 개별 등재 대신
//                여기 등재 — 앞으로 {channel} 보간 키가 늘어도 자동으로 같은 판정을 받는다.
// ⛔새 이름을 여기 더하기 前에(PO 지적, 2026-08-02): 그 이름이 실제로 채우는 ko.json 값을
// 먼저 읽는다. 정말 이름·경로류(수가 아님)면 더한다. 그런데 만약 «숫자인» 값인데 여기 걸려
// EXEMPT_PAIRS에 다시 나타난다면, 그건 denylist 후보가 아니라 «진짜 충돌»이다 — 그 경우
// denylist를 늘려 조용히 덮지 말고 그 충돌 자체를 고치거나(문구 수정) EXEMPT_PAIRS에
// 이유와 함께 등재한다. 이 목록은 "수가 아님이 확認된 것"만 오는 자리이지 "오탐을 없애는
// 자리"가 아니다 — 그 둘을 섞으면 이 스토리(#2410)가 고친 바로 그 병(가드가 자기가 뭘
// 재는지 모르게 되는 것)이 재발한다.
const NON_NUMBER_PLACEHOLDER_NAMES = new Set([
  'name', 'runtime', 'filename', 'promptFile', 'gate', 'role', 'project', 'teamId', 'dir',
  'sources', 'excludes', 'slug', 'tier', 'date', 'provider', 'channel',
  // story #3698(IA·후속) — commandPalette.goDestination="{label}{particle} 이동". 둘 다
  // 문자열(nav 라벨·한글 조사 으로/로)이지 카운터가 아니다 — command-palette.tsx 안에서
  // 'navigate'="이동"과 부분문자열로 겹치는 건 «이동» 섹션 헤더와 «항목별 이동 문구»라
  // 애초에 사람이 헷갈릴 자리가 아니다(#2352·#2365류 "다른 두 셈이 같은 말"이 아니다).
  'label', 'particle',
  // story #4580 AC2 — {host}: a DNS name the server's one host rule passed (agent_run_profile.clean_host · host-rule-vectors.json:
  // at least one dot, the last label a letter — never a number). ko.json's three uses read directly (2026-10-07): runProfileAllowedHostRemoved
  // «뺐어요 · {host}» · agentPermissions.net.confirmTitle · net.allowedGo — every one fills the same host, the slug · channel axis.
  'host',
  // story #4583 — {owners}: the org owners' display names joined by remote-off.tsx formatOwners («송윤재» · «A · B» · «A 외 n명» —
  // the «n» is already inside the names text, never a number this line stands next to) — the `name` axis. {hasOwners}: an ICU
  // select key ('yes' | 'no') that only decides whether the «({owners})» parenthesis is drawn — renders nothing itself. ko.json's
  // uses read directly (2026-10-07): the six «… 조직 소유자{hasOwners, select, yes {({owners})} other {}} …» lines of remote control off.
  'owners', 'hasOwners',
  // story #3900(§⑤ 어조 가드 사각 3) — 플레이스홀더 뒤 받침 의존 조사(이/가·을/를)를
  // korean-particle 헬퍼로 뽑아 넣는 {josa}. 'particle'과 같은 결(한글 문법 조사·절대 수가
  // 아님) — verify.evidenceSignedBy="{name}{josa} 남김"·recruiter.verifyGuideMcp="…{runtime}{josa} 열어…"
  // 등 6키가 이 이름을 쓴다. 개별 EXEMPT_PAIRS 대신 규칙(이 이름은 수-인접이 아님)으로 안다.
  'josa',
  // story 4713 AC2 — {iga} · {euro}: the same kind of name as {josa} (a Korean grammar particle from the korean-particle helpers — pickIGaJosa · pickEuroJosa —
  // never a number): desktop.setup.quick.traceDefault «이 폴더에 {file}{iga} 있어요 · 에이전트는 {runtime}{euro} 골라 뒀어요». Two particles stand in one line, so
  // one {josa} cannot serve both; the scoped honorific guard forbids a fixed particle after a placeholder, which is why they are placeholders at all.
  'iga', 'euro',
  // story #4599 — {folder}: a folder's words. ko.json's three uses read directly (2026-10-07): docs.docTreeMovedIntoFolder
  // «{title}, {folder} 폴더로 이동했어요.» (a folder's name) · chats.agentSession.line.waitingSystemFolder / …FolderPhone
  // «macOS가 그 컴퓨터 화면에서 {folder} 쓸지 묻고 있어요 …» filled from a closed list of folder words with their particle
  // («문서 폴더를» · «데스크탑 폴더를» · «다운로드 폴더를» · «네트워크 볼륨을» · «iCloud Drive를») — the `name` · `channel` axis,
  // never a count. The pairs it raised (state.stopped «끝» · button.endSession / endDialog.confirm «세션 끝내기» inside that line)
  // are the line naming the button that stands beside it — the designed copy (Yuna §①), not two counts in one word.
  'folder',
  // story #4624 — {phone} · {device}: a phone's label and a computer's name. ko.json's uses read directly (2026-10-08): {phone} only in
  // desktop.remoteDevices (confirmRemove · confirmRemovePhone · phoneRemoved · removed · alreadyRemoved — «뺐어요 · {phone}» etc., the
  // phone's own label, Yuna 14:15Z «the name in the label place») · {device} in desktop.disconnect* («{device} 연결 끊기» …), the
  // device head «{device} · {org}», remoteDevices.pairedWith «짝: {device}» / confirmRemove, phonePairing.confirm / paired — always a
  // computer's name. The `name` · `channel` axis, never a count.
  'phone', 'device',
  // story 4693 — {file}: one of the two instruction-file names the desktop app looks for in a project's folder — «CLAUDE.md» · «AGENTS.md» (a closed table in
  // the app, Yuna 10-15 yuna/4693-copy.md). ko/en lines: recruiter.folderTraceTitle / folderTraceBody · nav.switcherFolderTrace — always a file's name before
  // «파일이» / «파일을», the `filename` axis, never a count.
  'file',
  // story 4695 — {org}: an organization's name (Yuna 4695-pairing-copy.md takenOtherOrgNamed — «이 폰은 {org} 조직의 컴퓨터와 이미 페어링돼 있어…»; the
  // server names the organization the phone is paired in, to a member of it) — a name, never a count (the `name` · `project` axis).
  'org',
]);
const PLACEHOLDER_NAME_RE = /\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g;

export function isNumberAdjacent(value: string): boolean {
  for (const m of value.matchAll(PLACEHOLDER_NAME_RE)) {
    if (!NON_NUMBER_PLACEHOLDER_NAMES.has(m[1]!)) return true;
  }
  return false;
}

// story #3582(유나 관측 · #3929 Design review 2026-09-06 09:39Z 비차단 · PO 確定) —
// 카탈로그에 글자·숫자가 하나도 없는 값(「—」·「...」·「↳」·「≥」·「≤」류)이 9건 있다. 이
// 가드가 잡으려는 병은 "«같은 뜻을 다르게»가 아니라 «다른 두 셈이 같은 말로 헷갈린다»"
// 인데, 값이 순수 구두점/기호면 «구»(phrase)를 담지 않으니 애초에 이 축의 대상이 아니다
// (3402·3575가 정확히 이 모양으로 3번 EXEMPT를 늘렸다 — 매 사유 문장마다 "—" 하나가
// originAuthorUnknown과 겹쳐 걸렸다). 비교 쌍을 만들기 «전»에 제외한다 — 인스턴스별
// EXEMPT 승인 대신 규칙이 이 축 자체를 안다.
const LETTER_OR_NUMBER_RE = /\p{L}|\p{N}/u;
export function hasLetterOrNumber(value: string): boolean {
  return LETTER_OR_NUMBER_RE.test(value);
}

// story #3808(페드루 PO 지적 2026-09-12 18:18Z) — 4233에서 EXEMPT 6건이 한 PR에 쌓인 근본
// 원인: 이 가드가 «다른 사실을 같은 낱말로»(#2352·#2365의 진짜 모양)와 «같은 키의 확장형»
// (예: generationBudgetRemainingCompact <-> …CompactOverLimit — 뒤엣것이 앞엣것 그대로+
// 접미만 붙인 같은 값의 변형)을 구별 못 했다. 처방=근본: 두 키가 (a) 같은 네임스페이스이고
// (b) 한쪽 키의 로컬 이름이 다른 쪽 로컬 이름의 «접두사»(=상대가 그 이름에 접미만 덧붙인
// 확장형)면, 값이 부분문자열로 겹쳐도(원래부터 항상 겹친다 — 확장 값이 원본 값을 그대로
// 품는 구조) 충돌로 안 잡는다. EXEMPT_PAIRS는 "그 자체로 안 겹치지만 가드가 몰라서 거는"
// 자리인데, 이 클래스는 애초에 «같은 개념의 표준 확장 관례»라 인스턴스마다 승인받을 이유가
// 없다(§channel류·§tier류 NON_NUMBER_PLACEHOLDER_NAMES와 같은 결 — 개별 EXEMPT 대신 규칙
// 자체가 안다).
//
// ⛔값 포함 관계만으로는 못 가른다(그건 이 함수를 부르는 자리에서 이미 참으로 확인된
// 전제다) — 반드시 «키 이름 자체»가 접두-확장 관계인지를 같이 봐야 한다. 값이 우연히
// 부분문자열로 겹치는데 키 이름은 전혀 무관한 진짜 충돌(#2352 「막힘」<->「막힘 신호 · {n}」
// 류, 키 이름 blocked<->blockedCount처럼 이것도 실은 접두-확장 모양이지만 «다른 사실»을
// 가리키는 경우가 실재)까지 이 규칙이 삼키면 과확장이다 — 그래서 GRANDFATHER_LIVE_COUNT_TEST가
// 이 함수 도입 전후로 «몇 건이 실제로 이 클래스에 걸려 사라지는지»를 숫자로 고정해
// 조용한 과확장을 못 지나가게 막는다(양성대조: 진짜 충돌 표본은 여전히 RED — 아래 테스트).
export function isKeyStemExtension(keyA: string, keyB: string): boolean {
  const nsA = keyA.slice(0, keyA.indexOf('.'));
  const nsB = keyB.slice(0, keyB.indexOf('.'));
  if (nsA === '' || nsB === '' || nsA !== nsB) return false;
  const localA = keyA.slice(nsA.length + 1);
  const localB = keyB.slice(nsB.length + 1);
  if (localA === localB) return false;
  return localA.startsWith(localB) || localB.startsWith(localA);
}

// ── 충돌 판정 ────────────────────────────────────────────────────────────

/** 서로 다른 키의 값이 부분문자열 관계(포함하거나 포함되는)면서 «최소 한쪽이 수와 함께
 * 서면» 그 쌍을 낸다. docs.save↔statusSaved류(수 없음)는 저절로 빠진다.
 *
 * ⛔story #2410에서 "값이 완전히 동일하면 numberAdjacent 무관하게 항상 잡는다"는 분기를
 * 한 번 넣었다가 «되돌렸다» — 실측하니 완전동일-정적라벨 쌍(예: docs.preview="미리보기"
 * <-> docs.formatPreview="미리보기", "완료"·"저장 중..." 등)이 29건 «신규 FAIL»로 쏟아졌다.
 * 이건 이 가드가 원래부터 저절로 빼려던 그 모양(docs.save↔statusSaved류) 그 자체다 — 수와
 * 무관하게 완전동일이면 다 잡는다는 건 이 가드의 존재 이유(#2352·#2365 — «수와 함께 서는»
 * 축)를 무시한 과확장이었다. 값을 실행해 보지 않고 판단부터 넣으면 이렇게 걸린다는 걸
 * 스스로 보인 자리라 남겨 둔다. */
export function findSubstringCollisions(
  phrases: Map<string, { value: string; numberAdjacent: boolean }>,
): Array<{ keyA: string; keyB: string; valueA: string; valueB: string }> {
  const entries = [...phrases.entries()].filter(([, v]) => v.value.trim().length > 0);
  const collisions: Array<{ keyA: string; keyB: string; valueA: string; valueB: string }> = [];
  for (let i = 0; i < entries.length; i += 1) {
    for (let j = i + 1; j < entries.length; j += 1) {
      const [keyA, a] = entries[i];
      const [keyB, b] = entries[j];
      if (!a.numberAdjacent && !b.numberAdjacent) continue;
      if (isKeyStemExtension(keyA, keyB)) continue;
      if (a.value.includes(b.value) || b.value.includes(a.value)) {
        collisions.push({ keyA, keyB, valueA: a.value, valueB: b.value });
      }
    }
  }
  return collisions;
}

// story #3758(BE·표시명·결함 클래스 별건④, 유나 2회차 CHANGES 2026-09-09 — 손목록이 두 번
// 새 나갔다고 스스로 지적하며 요청한 자 축) — 「구성원」/「멤버」 동의어 충돌. 이건
// findSubstringCollisions의 부분문자열 축(#2352·#2365, numberAdjacent 필요)과 다른
// 별개 축이다: 두 값이 서로를 포함하지 않아도(부분문자열 무관) 같은 개념을 다른 낱말로
// 부르면 그 자체가 결함(nav.orgMembers=「구성원」이 정본 진입점, 페드루/유나 定 2026-09-09).
// numberAdjacent 무관 — 「멤버 추가」/「구성원이 없습니다」처럼 수 없는 라벨도 걸려야
// 한다(#2352·#2365가 잡는 "두 «수»가 헷갈리는" 병이 아니라 다른 병이므로 그 축의
// 전제를 안 빌려온다). baseline=0(그랜드파더/exempt 없음 — 발견되면 그 자리에서 고친다,
// 페드루 지시 "0 아니면 그 목록이 처방").
const MEMBER_SYNONYM_A = '구성원';
const MEMBER_SYNONYM_B = '멤버';

export function findMemberSynonymCollisions(
  phrases: Map<string, { value: string; numberAdjacent: boolean }>,
): Array<{ keyA: string; keyB: string; valueA: string; valueB: string }> {
  const entries = [...phrases.entries()].filter(([, v]) => v.value.trim().length > 0);
  const collisions: Array<{ keyA: string; keyB: string; valueA: string; valueB: string }> = [];
  for (let i = 0; i < entries.length; i += 1) {
    for (let j = i + 1; j < entries.length; j += 1) {
      const [keyA, a] = entries[i];
      const [keyB, b] = entries[j];
      const aHasGu = a.value.includes(MEMBER_SYNONYM_A);
      const aHasMem = a.value.includes(MEMBER_SYNONYM_B);
      const bHasGu = b.value.includes(MEMBER_SYNONYM_A);
      const bHasMem = b.value.includes(MEMBER_SYNONYM_B);
      if ((aHasGu && bHasMem) || (aHasMem && bHasGu)) {
        collisions.push({ keyA, keyB, valueA: a.value, valueB: b.value });
      }
    }
  }
  return collisions;
}

// AC5 — 지금은 실제로 안 겹치지만 이 스캔이 걸릴 수 있는 자리. 항목마다 이유+재검토 시점.
// «영구 정상»으로 코드로 확認된 것만 여기 온다 — GRANDFATHER_BASELINE(아래, 미triage 채무)과
// 다르다.
//
// ✅story #2410(2026-08-02)에서 아래 일곱을 «재평가»해 전부 걷어냈다 — 예전엔 여기 있었다:
//   recruiter.{equipDone,next,stepComplete,stepVerify} <-> recruiter.verifyGuideMcp (#2404, {runtime})
//   settings.{deactivateAgent,activateAgent,deactivateAgentDialogConfirm} <-> settings.deactivateAgentDialogTitle (#2406, {name})
// 근본원인(isNumberAdjacent가 이름·런타임 보간까지 "수와 함께 선다"로 오판)을 고치니 이
// 일곱 전부 이 스캔에서 «다시 안 걸린다»(재현 확認 — tsx로 실행해 exemptHit 0/7, 신규
// FAIL도 0건인 것까지 봤다). 즉 «지금 정말 안전한데 가드가 몰라서 면제해 둔» 상태에서
// «가드가 스스로 안 겹친다는 걸 아는» 상태로 옮겨졌다 — EXEMPT_PAIRS는 이제 빈 목록이 맞고,
// 앞으로 이름·런타임류 보간이 다시 오탐으로 걸리면 그건 NON_NUMBER_PLACEHOLDER_NAMES에
// 새 이름을 더할 자리이지 여기 되돌아올 자리가 아니다.
//
// story #2792(2026-08-02) — `recruiter.verifyGuideMcpStdio`(verifyGuideMcp의 stdio 전용
// 짝)도 같은 `{runtime}` 보간을 쓴다. rebase 前(#2410/#2790 이전 기준 worktree)에는 이
// denylist가 없어 신규 짝 4개를 여기 추가했었으나, rebase 뒤 재스캔(신규 0건·exempt 0건)으로
// «필요 없음»이 실측 확認돼 다시 뺐다 — NON_NUMBER_PLACEHOLDER_NAMES의 `runtime`이 이미
// 덮는다(PO 지적: rebase 안 하면 #2790이 오늘 한 일이 부분적으로 되돌아간다).
//
// story #2413(2026-08-02, PO 승인) — sprints.days <-> sprints.overdueBadge.
// ①왜 안전한가 — sprints.days는 값이 "일"(한 글자 단위 접미사, 보간조차 없다)이라
// «어떤 N일 문구에도» 부분문자열로 걸린다. #2352/#2365가 잡으려는 "두 셈이 헷갈리는" 병이
// 아니라 «키 값이 너무 짧아» 생기는 것이다 — {days}(overdueBadge의 실제 보간)가 숫자라서
// 면제하는 게 아니다(숫자면 오히려 #2410 규칙상 "진짜 충돌"로 읽혀야 한다). 충돌의 원인은
// {days}가 아니라 짧은 단위-접미사 키 자체다 — 이 구별이 안 되면 #2410 후속에서 엉뚱한
// 곳(보간 이름 쪽)을 고치게 된다.
// ②언제 걷는가 — 가드가 "한 글자·단위 접미사 값의 키"를 부분문자열 검사 대상에서 빼면
// 이 면제는 불필요해진다. #2410과는 다른 축(보간 이름이 아니라 키 길이)이라 별도 후속
// 후보로 남긴다.
// rebase 재확認(2026-08-02, PO 요청) — origin/develop 최신(#2790/#2792/#2793/#2794 반영)
// 기준으로 재스캔해도 이 항목은 여전히 필요하다(아래 게이트 로그로 확認) — #2792의 임시
// 항목과 달리 이건 #2410의 근본 fix로 해소되는 축이 아니라서 그대로 남는다.
// story #2485(2026-08-06) — settings.tabProjects/roleMember <-> onboarding/settings의
// PLAN_LIMIT_EXCEEDED 안내문 2쌍이었다. sprints.days와 같은 축(길이 짧은 일반명사 키가
// 긴 문장에 우연히 포함) — #2352/#2365가 잡으려는 "같은 화면에 선 두 «수»가 헷갈리는"
// 병이 아니다: tabProjects/roleMember 양쪽 다 그 자체엔 수가 없다(단순 라벨). 겹치는
// 건 오직 "프로젝트"/"멤버"라는 공통 명사 부분이지, 두 카운트가 시각적으로 혼동되는
// 상황이 아니다. story #3758(2026-09-09, 낱말 정 1회차 — settings.roleMember "멤버"→
// "구성원") — roleMember 쪽 짝이 그 순간엔 죽은 예외였다(양성대조: exemptHit 41→40).
// ⚠️정정(같은 스토리 2회차, 유나 CHANGES) — `memberLimitExceededError`도 "멤버를"→
// "구성원을"로 같이 바뀌면서 **같은 파일(add-member-modal.tsx) 안에서 "구성원"이라는
// 낱말로 다시 충돌**이 살아났다(부분문자열 축 그대로, 겹치는 낱말만 멤버→구성원으로
// 이동). "면제는 그 이유가 사라지면 함께 사라진다"는 맞았으나, 이유(두 값이 같은
// 파일에서 짧은 라벨과 긴 문장으로 겹친다는 사실 자체)는 안 사라졌다 — 겹치는
// «낱말»이 바뀐 것과 «겹침 자체»가 없어진 것은 다른 사실이라 재등재한다. tabProjects
// 짝은 그대로 아래 남아 있다.
// story #2955(2026-08-23, docs-index.tsx) — docs.title="문서"(마스트헤드 H1, 수 없음)
// <-> docs.indexDocCount="{count}개 문서"(dek의 총 문서 수). 같은 파일에 이미 그라운핑된
// 동형 쌍(docs.title <-> docs.searchResultCount="{count}개 문서 일치", 위 GRANDFATHER_
// BASELINE #2367 최초 스캔에 등재)과 정확히 같은 클래스 — «두 개의 수가 헷갈리는» 병이
// 아니라 "제목(수 없음)"과 "그 제목 명사를 포함하는 카운트 문장"이 같은 화면에 서는
// 흔한 정상 패턴이다(H1 "문서" 다음 "24개 문서"라는 산문이 오는 건 혼동을 안 낳는다).
// 카디르 QA/유나 design 리뷰가 이 추가의 승인 자리(가드 규율 §41번째 항목부터).
// story #2958(2026-08-23, goals-client.tsx/goal-trust-rail.tsx) — #2955와 정확히 같은 클래스
// 2건(③은 story #3698에서 자동 해소 — 아래 참고). ①②는 마스트헤드 dek의 "활성 N·완료 M"
// 카운트(goals.indexCountActive/indexCountDone)와 상태 필터 칩의 "활성"/"완료"(goals.
// statusActive/statusDone) — 제목류 단문+그 단문을 포함하는 카운트 문장, #2955의
// docs.title<->docs.indexDocCount와 동형.
// story #3402(2026-09-04, 유나 design review·페드루 PO 판정) — content.channelPostsTextTooLong/
// channelPostsRateLimitedUntil(둘 다 {max}/{current}/{time} 보간이 있어 numberAdjacent=true)
// <-> content.originAuthorUnknown("—" 한 글자, 보간 없음)가 겪던 오탐. 겹치는 건 오직 문장
// 중간의 「—」 구두점 하나뿐 — originAuthorUnknown이 "—"를 값으로 쓰는 건 «값을 모른다»는
// 자리표시 기호(이 화면 전역에서 「키 부재→—」 관례)이지 이 두 문장이 말하는 "한도"·"reset
// 시각"과 같은 개념을 가리키는 게 전혀 아니다. ⚠️story #3582(PO 確定 2026-09-06) — 이런
// "값에 글자·숫자가 0개"인 오탐이 매 사유 문장마다 EXEMPT를 한 줄씩 늘리는 패턴이라(3575가
// errorChannelVideoUploadFailedWithStatus 짝으로 세 번째를 늘렸다), 인스턴스별 승인 대신
// hasLetterOrNumber() 사전 제외로 규칙 자체에 이 축을 흡수했다 — originAuthorUnknown이
// 낀 세 쌍(3402 2·3575 1) 전부 그래서 삭제(양성대조: 제외 로직을 끄면 다시 RED가 되어야
// 한다).
export const EXEMPT_PAIRS = new Set<string>([
  // story 5220 (the story's edit history) — the activity row «설명을 고쳤어요 ({before}자 → {after}자)» says WHICH field was edited by its own name, so it contains `board.description` («설명»),
  // the label of the description field: the word is the point of the sentence. Not the shape this guard is for (#2352/#2365: two COUNTED phrases read as one another): the label
  // counts nothing, and the sentence is drawn only in the activity tab's rows while the label heads the description section; tests find the label by role/exact text.
  // Look again if the label ever carries a count («설명 · {n}»).
  'board.activityDescriptionEdited <-> board.description',
  // story 5220 — the same shape for the acceptance criteria: the history row «완료 조건을 고쳤어요 ({before}자 → {after}자)» names the field it edited by its screen name, which is `board.acceptanceCriteria`
  // («완료 조건», the section label). The label counts nothing; the sentence is drawn only in the activity tab's rows. Look again if the label ever carries a count.
  'board.acceptanceCriteria <-> board.activityAcceptanceEdited',
  // story 4892 (UI-9 상세 열 — the «읽기 | 고치기» pair) — `docs.modeRead` («읽기») is the exact label of one side of the mode switch in the reading screen's header; `docs.readMinutes`
  // («읽기 {minutes}분») is the byline's reading time. Not the shape this guard is for (#2352/#2365: two COUNTED phrases read as one another): the label counts nothing — it names a
  // side of a switch — and the byline's number is its whole point; they sit in different places (header switch / article byline) and tests find the switch by role + name.
  // Look again if the label ever carries a number («읽기 · {n}»).
  'docs.modeRead <-> docs.readMinutes',
  // story #4733 (S4b · Yuna 4733 sheet §2/§4/§5 — «세션 관리» on the phone) — three pairs that are the sheet's own words on purpose:
  //  · `startOne` («세션 시작», the row button) inside `out.alone` («이 중 {k}개는 먼저 따로 종료했어요 — 모든 세션 시작을 누르면 함께 시작해요.») and `startAll`
  //    («모든 세션 시작») inside it: the sentence POINTS at the card's own button by its label, so the label's words are the point. The row button is drawn only in the
  //    idle card (no step open), the sentence only in the card after the sessions ended (the two never stand together).
  //  · `endedRow` («세션을 종료했어요 · {time} — …») and `out.head` («세션을 종료했어요 · {time}»): one head sentence for one act at two units (an agent that ended on its
  //    own / the computer) — the sheet keeps ONE word per act whatever the unit (its rule 1). They are also never on the screen together.
  // Look again if the idle card and the card after ever draw at once.
  'desktop.phoneSessions.out.alone <-> desktop.phoneSessions.startOne',
  'desktop.phoneSessions.out.alone <-> desktop.phoneSessions.startAll',
  'desktop.phoneSessions.endedRow <-> desktop.phoneSessions.out.head',
  // story 4717 (agent room before «시작») — the room lines («이 레시피는 새 에이전트 {need}개가 필요한데, 지금 {left}개만 더 만들 수 있어요.» ·
  // «…지금은 더 만들 수 없어요.») contain «레시피», the recipe card's own label (`desktop.setup.recipe`). Not the shape this guard is for
  // (#2352/#2365: two counted phrases read as one another): the label counts nothing — it names the card the person chose — and the
  // sentence says what THAT recipe needs, so the same word is the point (the old failure card said the same: «이 레시피는 에이전트 {need}개가
  // 필요한데»). Look again if the recipe label ever carries a count («레시피 · {n}»).
  // story 4734 (Yuna 4734-pairing-unit-copy-1020.md §A) — the computer's line counts its setups («에이전트 {count}개 · 설정 {n}곳»: `desktop.devices.setupCount` is the
  // second half of that line), and three sentences elsewhere say «설정 {n}곳» again with the SAME number on purpose: the big confirm's scope («이 컴퓨터에서 연결한
  // 설정 {n}곳이 모두 끊기고, …») and its button («설정 {n}곳 모두 끊기») must read the same count the line showed (the sheet: «the press confirms the same thing the
  // paragraph said»), and the in-between line («폰 페어링이 설정 {n}곳 중 {k}곳에만 …») names the connected setups of that same line. They are never on screen together
  // as two readings of one number (the dialog covers the list; the in-between line sits inside the fold, not beside the count). Look again if the counts could differ
  // (the dialog counting more than the line).
  'desktop.devices.allScope <-> desktop.devices.setupCount',
  'desktop.devices.allButton <-> desktop.devices.setupCount',
  'desktop.devices.pairGap <-> desktop.devices.setupCount', // (the guard's pair key is in key order)
  'desktop.setup.recipe <-> desktop.setup.room.shortNone',
  'desktop.setup.recipe <-> desktop.setup.room.short',
  // story #4630 (Yuna «4630» ①) — the result line «다른 로그인 {n}개를 끝냈어요 — 길어야 1시간 안에 로그아웃되고, …» contains
  // «로그아웃», the confirmation dialog's button. Not the shape this guard is for (#2352/#2365: two counted phrases read as one
  // another): the button is a verb inside the dialog, the line a sentence under the card's own button; «로그아웃» is the same act on
  // purpose (Yuna split «끝냈어요» now · «로그아웃» within an hour). Look again if the line ever becomes a label or a count title.
  'settings.otherSessionsConfirmButton <-> settings.otherSessionsDone',
  // story #4458 (PO 10:56Z · Yuna 11:00Z) — the held campaign's needs_check sentence («…으로 만들어져 시작하지 않았어요 — …» · {amount}
  // = a money amount) contains «시작», the start dialog's confirm button label. Not the shape
  // this guard is for (#2352/#2365: two counted phrases read as one another): the sentence and the button are never on the card
  // at the same time — the sentence shows only in the needs_check state, where the start button and its confirm dialog are not
  // drawn (no retry, no start). «시작» is the card's own verb on purpose (Yuna). Look again if the needs_check branch ever draws
  // the start dialog.
  'cage.boostExecutionStartConfirm <-> cage.boostNeedsCheckCreatedBudgetDiffers',
  // story #4486 (Yuna 02:54Z) — the cap line («쓴 광고비가 총예산({amount})에 닿아 홍보를 멈췄어요 — …» · {amount} = a money amount)
  // contains «총예산», the sealed facts' budget label. Not the shape this guard is for (#2352/#2365: two counted phrases read as one
  // another): the label is drawn only inside the start confirmation (not started) and the link-existing dialog (needs_check), and
  // the cap line only on a paused card — never on screen together. «총예산» is the same word on purpose (it names that budget).
  // Look again if the paused card ever draws the sealed facts.
  'cage.adsBoostBudgetLabel <-> cage.boostPausedCapReached',
  // story #4532 (명세 B-2 결과 줄 · Yuna «폰 서명 · 권한 창 문구» ③) — the phone app's result line «거부됨 · {tool}» contains «거부», the
  // [거부] button. Not the shape this guard is for (#2352/#2365: two counted phrases read as one another): the result line replaces
  // the buttons — once an answer went through, [허용] · [거부] are not drawn (the only lines drawn next to the buttons are «보내지
  // 않았어요» and «보내지 못했어요»). Same words as the desktop band on purpose. Look again if a sent answer ever keeps its buttons.
  'agentPermissions.phone.denied <-> agentPermissions.phone.deny',
  // story #4534 (relay contract v1.12 · Yuna 04:41Z) — the DM strip's «사용 한도» chip and two lines that begin «사용 한도에 걸려 멈췄어요
  // — {time}…» ({time} = a time). Not the shape this guard is for (#2352/#2365: two counted phrases read as one another): they are
  // never drawn together — the «사용 한도» chip stands only for waiting_input + self_resume (Claude), `paused` only under the
  // paused_limit chip («한도로 쉬는 중»), `limitErrorAhead` only under the error chip («오류») (limitLine · agent-session-limit.ts).
  // Look again if limitLine ever gives one of those lines to a waiting_input row.
  'chats.agentSession.line.paused <-> chats.agentSession.state.usage_limit',
  'chats.agentSession.line.limitErrorAhead <-> chats.agentSession.state.usage_limit',
  // story #3592(§22-18 정본, 2026-09-07) — 행 액션 접근 이름 재발 가드가 새로 심은
  // aria-label 템플릿 11쌍. 전부 이 가드가 잡으려는 "화면에 «보이는» 두 문구가
  // 헷갈린다"(#2352·#2365) 모양이 아니다 — aria-label은 스크린리더 전용이라 애초에
  // 「화면에서 겹쳐 보인다」가 구조적으로 성립하지 않는다(사람 눈에는 둘 중 하나만
  // 항상 보인다: 시각적 라벨 아니면 보조기술 이름). 짧은 라벨이 그 라벨을 포함하는
  // 긴 문구에 들어간 정상 패턴(docs.title<->docs.indexDocCount류)이거나, 같은
  // 템플릿 «형태»를 여러 형제 컨트롤이 공유해 생기는 자기충돌(AC7 — 그 자리에 실제
  // 보이는 라벨을 그대로 품기는 게 규칙이라 형태가 같아지는 게 오히려 의도).
  'content.commentsConvertToTaskAriaLabel <-> content.commentsSectionTitle',
  'content.commentsMoreAriaLabel <-> content.commentsSectionTitle',
  'content.commentsReplyAriaLabel <-> content.commentsSectionTitle',
  'content.commentsRetryAriaLabel <-> content.commentsSectionTitle',
  'content.commentsResubmitAriaLabel <-> content.commentsSectionTitle',
  'content.commentsSectionTitle <-> content.commentsViewOnChannelAriaLabel',
  // 위 6건 전부 — commentsSectionTitle="댓글"(제목, 보간 없음)이 모든 댓글별
  // aria-label 템플릿("{n}번째 댓글...")의 부분 문자열이라 6개 전부와 겹친다.
  // "댓글"은 눈에 보이는 섹션 제목이고 aria-label은 그 밑 목록 행의 보조기술
  // 전용 이름이라 실제 화면에서 두 문구가 나란히 «겹쳐 읽힐» 자리가 없다.
  'content.commentsMoreAriaLabel <-> content.commentsMoreLabel',
  // commentsMoreLabel="더보기"(<summary> 안 눈에 보이는 낱말) <-> commentsMoreAriaLabel
  // ("{n}번째 댓글 더보기") — AC11이 요구하는 그 자체(보이는 라벨을 aria-label이
  // «품어야» 통과하는 부분 문자열 검산)라 겹치는 게 정상이자 필수.
  'content.commentsConvertToTaskAriaLabel <-> content.commentsViewOnChannelAriaLabel',
  // 두 템플릿 다 "{n}번째 댓글을 {label}"로 형태가 완전히 같다(§22-18 표가 두
  // 컨트롤에 같은 어순을 지정) — {label} 자리에 실제로는 서로 다른 값("작업으로
  // 전환"/"채널에서 보기")이 들어가 렌더 결과는 갈린다, 템플릿 문자열 자체의
  // 우연한 형태 일치일 뿐.
  'content.commentsResubmitAriaLabel <-> content.commentsRetryAriaLabel',
  // 4913 C2 — `organization.eventApplySuccessToast <-> organization.eventEditSubmit`(story #4049) 항목을 지웠다: 이 가드는 «같은 파일 안»의 겹침만 잡는데, 정의 만들기·고치기 창이 events/page.tsx에서 components/organization/event-definition-dialogs.tsx로 옮겨 가며(저장 단추 eventEditSubmit) 토스트와 한 파일에 서지 않는다 — 죽은 예외(scanRepository 실측 확認).
  // story #4043 Tier1(2026-09-19) — eventsTitle/eventRowActionAriaLabel이 "이벤트"→
  // "레시피"/"워크플로우"로 낱말 정정되며 원래의 부분문자열 충돌이 사라졌다(죽은 예외,
  // scanRepository 실측 확認 — organization.eventRowActionAriaLabel <->
  // organization.eventsTitle 항목 자체를 제거).
  'goals.indexCountActive <-> goals.statusActive',
  'goals.indexCountDone <-> goals.statusDone',
  // story #3698(IA·후속) — goals.outcomeLabel <-> goals.trustRailOutcomeJudged 항목은 여기
  // 있었으나(#2958), NON_NUMBER_PLACEHOLDER_NAMES에 'label'이 추가되며(commandPalette.
  // goDestination 처방) trustRailOutcomeJudged("결과 확定 · {label}", {n} 없이 {label}
  // 하나뿐)가 더는 numberAdjacent가 아니게 됐다 — 애초에 "혼동 여지 실질 0"이라고 적어
  // 뒀던 그 판단이 이제 구조로도 맞아떨어진 것(EXEMPT였던 게 아예 후보에서 빠짐, 죽은
  // 예외 축적 아님 — 아래 회귀가드가 "선언된 건 전부 실제로 걸린다"를 지킨다).
  // story 4892 (UI-9 문서 화면): `docs.indexDocCount <-> docs.title` left the list — the docs first screen was rebuilt (head line = title + count), `indexDocCount` is gone, so the exemption would be dead.
  'sprints.days <-> sprints.overdueBadge',
  // story 4891 (settings list rebuild): `onboarding.projectLimitExceededError <-> settings.tabProjects` is no longer exempted — the tab's label is now read only from settings-nav.ts (a data list), not in a file that also reads the long sentence, so the pair does not meet any more (the dead-exemption guard below asks for its removal).
  // story #3758 2회차(위 docstring 정정 참고) — memberLimitExceededError가 "구성원을"로
  // 바뀌며 add-member-modal.tsx 안에서 roleMember="구성원"(단순 라벨)과 다시 겹친다.
  // tabProjects 짝과 완전히 동형(짧은 라벨 vs 그 라벨을 포함하는 긴 안내문) — 실제
  // 화면에서 역할 배지("구성원")와 플랜 한도 안내문("...구성원을 5명까지...")이 헷갈릴
  // 자리가 아니다.
  'settings.memberLimitExceededError <-> settings.roleMember',
  // story #3758 3회차(페드루 그라운딩 지적 — 역할 select/badge가 t() 없이 "Admin"/"Member"
  // 원문 리터럴을 그리던 미번역 자리를 settings.roleMember/roleAdmin으로 고치며 신규
  // 사용) — 같은 파일(org-members-section.tsx) 안에서 "구성원"(역할 라벨, 짧은 단순
  // 명사)이 그 목록의 헤더("구성원 ({count})")·행 aria-label("{n}번째 구성원 {label}")과
  // 부분문자열로 겹친다. docs.title<->docs.indexDocCount류와 정확히 같은 클래스 — 역할
  // 배지("구성원")와 목록 카운트/행 순번이 화면에서 실제로 헷갈릴 자리가 아니다.
  'settings.orgMemberRowActionAriaLabel <-> settings.roleMember',
  // story #3735(UI 점검 B·E절, 유나 定 2026-09-10) — orgMembersListHeading이 "구성원
  // ({count})"에서 "구성원"(수는 옆 CountBadge로 이동)으로 바뀌며 numberAdjacent를
  // 잃었다 — settings.orgMembersListHeading <-> settings.roleMember 짝은 양쪽 다
  // numberAdjacent가 아니게 돼 이 스캔축(부분문자열+numberAdjacent 필요) 자체가 더는
  // 안 걸린다(죽은 예외 제거, 재등재 불요 — 가드가 스스로 안 겹친다는 걸 안다).
  //
  // 대신 값이 짧아지며 같은 파일(org-members-section.tsx) 안 다른 numberAdjacent
  // 문구 둘과 새로 부분문자열로 겹친다. 둘 다 docs.title<->docs.indexDocCount류(짧은
  // 라벨이 그 라벨을 포함하는 긴 문구의 일부일 뿐인 정상 패턴) — 화면에서 실제로
  // 헷갈릴 자리가 아니다.
  // ① memberLimitExceededError("무료 플랜은 구성원을 {limit}명까지 초대할 수
  //    있습니다", 플랜 한도 초과 토스트) — 섹션 제목("구성원")과 이 토스트 문장이
  //    동시에 눈에 들어올 일이 없다(토스트는 실패 시에만·제목은 상시).
  'settings.memberLimitExceededError <-> settings.orgMembersListHeading',
  // ② orgMemberRowActionAriaLabel("{n}번째 구성원 {label}", 행 액션 버튼의 접근성
  //    이름·시각적으로 안 보임) — 섹션 제목("구성원")과 스크린리더 전용 문구라
  //    헷갈릴 표면 자체가 없다.
  'settings.orgMemberRowActionAriaLabel <-> settings.orgMembersListHeading',
  // story #3422(2026-09-04, ②-c FailureActionBadge) — channelPostsFailureAutoRetryAt
  // ({time} 보간 있음) <-> channelPostsFailureRetryCta("다시 시도", 보간 없음). 겹치는
  // 건 "다시 시도"라는 흔한 동사구 하나뿐 — auto_retry(자동, 버튼 없음)와 dead_letter
  // (수동 재시도 버튼)는 §17-13에서 의도적으로 다른 kind로 갈라 둔 서로 다른 개념이다.
  // #2352/#2365가 잡으려는 "같은 화면의 두 «수»가 헷갈리는" 병이 아니다.
  'content.channelPostsFailureAutoRetryAt <-> content.channelPostsFailureRetryCta',
  // channelPostsFailureVoided<->channelPostsFailureVoidedWithReason(옛 등재, 위 사유
  // 그대로 여전히 안전) — story #3808(isKeyStemExtension 도입, 2026-09-12) 이후
  // 죽은 예외로 걷어냄: 같은 네임스페이스 + "…Voided"가 "…VoidedWithReason"의
  // 접두사라 이제 이 스캔 자체가 확장형으로 안 잡는다(재등재 불요).
  // story #3500(doc a0da40c9 §19-5, 디자인 유나 確定 2026-09-05) —
  // generationBudgetRemainingLabel("남음", 카드 헤더 3값 중 하나의 라벨) <->
  // generationBudgetRemainingCompact("남음 {remaining}", 상신 표면 전용 한 줄 — §19-5
  // "submit surface는 남음만"). 짧은 라벨이 그 라벨을 포함하는 긴 문구에 들어간
  // 정상 패턴(docs.title<->docs.indexDocCount류) — 같은 개념("남음")을 두 표면에서
  // 일관되게 쓰라는 게 디자인 지시 그 자체다.
  'content.generationBudgetRemainingCompact <-> content.generationBudgetRemainingLabel',
  // story #3808(PR5a, 2026-09-12) — apiUsageBudgetRemainingLabel("남음", 카드 헤더
  // 라벨) <-> apiUsageBudgetRemainingCompact("남음 {remaining}", 상신 표면 전용 한
  // 줄). generationBudgetRemainingCompact<->Label 바로 위 항목과 동형(다른 지갑의
  // 같은 §19-5 패턴 재사용) — 짧은 라벨이 그 라벨을 포함하는 긴 문구에 들어간 정상
  // 패턴, "남음"을 두 표면에서 일관되게 쓰라는 같은 디자인 지시.
  'content.apiUsageBudgetRemainingCompact <-> content.apiUsageBudgetRemainingLabel',
  // story #3808(PR5a CHANGES, 유나 04:17Z 확定) — apiUsageBudgetSuspended("X API
  // 지출 한도 {limit} · 발행 정지")가 apiUsageBudgetLimitLabel("한도")을 부분
  // 문자열로 포함한다. 위 두 항목과 다른 형태의 정상 사례: 이 둘은 «같은 화면에
  // 동시에» 서지 않는다(ApiUsageBudgetIndicator는 limitMinor===0이면 Suspended
  // 분기 하나만 그리고 즉시 return — LimitLabel이 쓰이는 "full" 3값 분기는
  // limitMinor>0일 때만 도달, 서로 배타적 렌더 경로). #2352/#2365가 잡으려는
  // "같은 화면의 두 «수»가 헷갈리는" 병이 성립할 자리 자체가 없다.
  'content.apiUsageBudgetLimitLabel <-> content.apiUsageBudgetSuspended',
  // story #3747(ⓐ 겹침 기반 충돌 배너, 2026-09-09, 3501 §20 재구조화 뒤 등재 갱신) —
  // contentRules.versionConflictFieldWithName("{name}님이 「{field}」을(를) 먼저
  // 저장했습니다", 행 단위 충돌 배너) <-> contentRules.saveAction("저장", 버튼 라벨)·
  // contentRules.contentRulesRowSaveSuccessToast("저장했습니다", 성공 토스트). 겹치는
  // 건 "저장"이라는 낱말뿐 — 하나는 "저장하다"는 동사 버튼/내 성공 결과고 하나는
  // "(남이) 저장한" 과거 수동형 서술이라 화면에서 실제로 헷갈릴 자리가 아니다
  // (#2352/#2365가 잡으려는 "같은 화면의 두 «수»가 헷갈리는" 병이 아니다 — {field}는
  // 규칙 이름이지 숫자가 아니다). 옛 등재(contentRules.saveAction <->
  // contentRules.versionConflictPriorChanged)는 그 키 자체가 이 스토리에서 걷혀 죽은
  // 예외였다 — 같은 개념의 새 키 쌍으로 교체.
  'contentRules.saveAction <-> contentRules.versionConflictFieldWithName',
  'contentRules.contentRulesRowSaveSuccessToast <-> contentRules.versionConflictFieldWithName',
  // story #3747(되돌리기 결함 fast-follow, 2026-09-09) — 유나 定으로 신설된
  // versionConflictFieldSelfOtherTab("다른 탭에서 「{field}」을(를) 먼저 저장했습니다.")도
  // WithName과 같은 문구 골격(«…을(를) 먼저 저장했습니다»)이라 위와 동일한 근거로
  // "저장"이라는 낱말만 겹친다 — 동사 버튼/성공 토스트 vs 과거 수동형 서술이라
  // 헷갈릴 자리가 아니다.
  'contentRules.saveAction <-> contentRules.versionConflictFieldSelfOtherTab',
  'contentRules.contentRulesRowSaveSuccessToast <-> contentRules.versionConflictFieldSelfOtherTab',
  // story #3517(§22-②·⑨, 2026-09-05) — content.commentsSectionTitleWithCount
  // ("댓글 {count}", 목록 얼굴 제목)·content.commentsDeletedCountLabel("지워진 댓글
  // {count}건", 헤더 부속 줄)·content.commentsSectionTitle("댓글", 미수집/오류 얼굴
  // 제목) 셋이 전부 "댓글"을 공유한다 — #2352/#2365가 잡으려는 "같은 화면의 두 «수»가
  // 헷갈리는" 병이 아니라, 세 얼굴에서 같은 개념("댓글")을 일관되게 쓰는 것 자체가
  // §22-②의 의도다(세 얼굴 문구를 서로 다른 낱말로 갈랐으면 그게 오히려 결함).
  'content.commentsDeletedCountLabel <-> content.commentsSectionTitleWithCount',
  // commentsSectionTitle<->commentsSectionTitleWithCount(옛 등재, 위 사유 그대로 여전히
  // 안전) — story #3808(isKeyStemExtension, 2026-09-12) 이후 죽은 예외로 걷어냄: "…Title"이
  // "…TitleWithCount"의 접두사인 같은 네임스페이스 확장형이라 재등재 불요.
  'content.commentsDeletedCountLabel <-> content.commentsSectionTitle',
  // story #3550(PR#3912, 페드루 PO 승인 2026-09-06) — content.channelPostsImageAttachmentPosition
  // ("{position}번째", 장 위치 라벨) <-> channelPostsImageMoveUpAction/MoveDownAction/
  // RemoveActionLabel(전부 "{position}번째 ..." 접근성 이름). 같은 이미지 슬롯의 같은
  // position 값을 위치 라벨과 접근성 이름 두 표면에 일관되게 쓰는 의도된 반복 —
  // #2352/#2365가 잡으려는 "다른 두 셈이 헷갈리는" 병이 아니다(짧은 라벨이 그
  // 라벨을 포함하는 긴 문구에 들어간 정상 패턴 — story #3735(2026-09-09)에서
  // insightsBoard.columnD1<->sortD1류 그 자체는 재워딩으로 사라졌다, 예시만 남김).
  'content.channelPostsImageAttachmentPosition <-> content.channelPostsImageMoveDownAction',
  'content.channelPostsImageAttachmentPosition <-> content.channelPostsImageMoveUpAction',
  'content.channelPostsImageAttachmentPosition <-> content.channelPostsImageRemoveActionLabel',
  // channelPostsImageRemoveAction<->channelPostsImageRemoveActionLabel(옛 등재, §17-20⑧
  // 사유 그대로 여전히 안전) — story #3808(isKeyStemExtension, 2026-09-12) 이후 죽은
  // 예외로 걷어냄: "…RemoveAction"이 "…RemoveActionLabel"의 접두사인 같은 네임스페이스
  // 확장형이라 재등재 불요.
  // story #3556(§17-23③·페드루 PO 승인 2026-09-06) — content.channelPostsImageUploading
  // ("업로드 중…") <-> content.channelPostsVideoUploading("업로드 중… {pct}%") — 영상만
  // {pct}. §17-23③ "퍼센트를 단계 문구 안에·이미지 쪽 문구 형을 그대로 따른다"는
  // 지시 자체가 이 부분문자열 포함을 요구한다(docs.title<->docs.indexDocCount류
  // 정상 패턴).
  'content.channelPostsImageUploading <-> content.channelPostsVideoUploading',
  // story #3560(제작 작업대 검증 시트, 페드루 PO 승인 2026-09-06) —
  // verify.verificationSheetSummaryAllPass("{total}항목 모두 통과", 접힘 요약) <->
  // verify.verificationSheetColumnName("항목", 펼침 표 컬럼 헤더) — 같은 검증 시트
  // 행 안에서 동시에 뜬다. 같은 낱말=같은 뜻(검증 «항목») — 요약 문장이 열 제목
  // 낱말을 그대로 품는 것은 두 문장이 한 세계를 말하는 정상 패턴(docs.title<->
  // docs.indexDocCount류)이지 #2352/#2365가 잡으려는 "다른 두 셈이 헷갈리는" 병이
  // 아니다. 유나 §17-24 원문 확定값 — 재작명 대상 아님.
  'verify.verificationSheetColumnName <-> verify.verificationSheetSummaryAllPass',
  // story #3586(BE #3933, 유나 §17-23 확定 2026-09-06 · PO 승인 2026-09-06) —
  // content.channelPostsVideoCoverAspectRatioRejected(완결 오류 문장, actual/target
  // 값 보간) <-> content.channelPostsCoverAttachLabel("커버", 첨부 버튼 라벨). 완결
  // 오류 문장 vs 첨부 버튼 라벨 — 같은 대상("커버")을 다른 레지스터로 부르는 것이지
  // #2352/#2365가 잡으려는 "다른 것을 세는 두 수가 헷갈리는" 병이 아니다(가드 표적
  // 클래스 밖). actual/target을 NON_NUMBER_PLACEHOLDER_NAMES에 넣지 않는다(PO 지적
  // — 그 이름들은 다른 자리에서 진짜 수를 실을 수 있어 자를 무디게 만든다).
  'content.channelPostsCoverAttachLabel <-> content.channelPostsVideoCoverAspectRatioRejected',
  // story #3596(유나 §22-16 ⑦, 페드루 PO 追加 2026-09-07) — content.commentsReplyDialogTitle
  // ("답변", 다이얼로그 제목) <-> content.commentsReplyAlreadySentCount("이 댓글에
  // 이미 보낸 답변 {count}건", 대상 댓글 블록의 한 줄). 겹치는 건 "답변"이라는
  // 이 화면 전역의 공통 명사 하나뿐 — 제목 라벨과 개수 안내 문장은 서로 다른
  // 자리(다이얼로그 헤더 vs 본문 안내)에서 다른 걸 말한다. #2352/#2365가 잡으려는
  // "같은 화면의 두 «수»가 헷갈리는" 병이 아니다(count는 이 안내 문장에만 있다).
  'content.commentsReplyAlreadySentCount <-> content.commentsReplyDialogTitle',
  // story #3606(잔여, 페드루 PO 정정 2026-09-07, 유나 판정) — org-members-section.tsx가
  // 이 스토리에서 처음으로 settings.invite("초대", 버튼 라벨)를 이 파일 안에서 다른
  // "초대"류 문구와 같이 렌더하게 됐다. ⚠️초안 사유("초대 카드·대기 목록이 같이 안
  // 선다")는 거짓이었다 — 초대 폼 카드(버튼 자리)와 대기 목록 카드는 실제로 같은
  // 화면의 형제 섹션이라 대기 초대가 1건이라도 있으면 같이 선다(유나 실측 정정).
  // 근거는 둘째 문장뿐: orgInviteRowActionAriaLabel은 항상 «순번/개수와 함께»만
  // 서는 aria-label 문장인 반면 settings.invite는 그 자체로 완결된 짧은 버튼
  // 라벨이다 — #2352/#2365가 잡으려는 병은 "같은 화면의 두 «수»가 헷갈리는" 것인데,
  // invite 자체엔 수가 없어 그 축의 혼동이 성립하지 않는다(memberLimitExceededError도
  // 동형 — 수({limit})는 있지만 문장 전체가 정책 한도 안내라 "초대" 단어 하나가
  // 버튼과 헷갈릴 리스크가 아니다).
  'settings.invite <-> settings.memberLimitExceededError',
  'settings.invite <-> settings.orgInviteRowActionAriaLabel',
  // story #3735 CHANGES(유나 재검토 2026-09-10) — settings.orgInvitesListHeading이
  // "초대 대기 ({count})"에서 "초대 대기"(수는 옆 CountBadge로 이동, orgMembersListHeading과
  // 같은 처방)로 바뀌며 numberAdjacent를 잃었다 — 위 짝은 양쪽 다 numberAdjacent가
  // 아니게 돼 이 스캔축 자체가 더는 안 걸린다(죽은 예외 제거, 재등재 불요).
  // story #3641 — 버튼 라벨(행위) ↔ 그 행위가 불가한 이유 문장. «두 셈» 혼동이 아니고
  // 보간도 수가 아니라 상태 문자열({status})이라 AC4㉣ 근사가 성립하지 않는다.
  // 다시 볼 때: 가드가 보간을 숫자형으로 좁히면 이 예외는 저절로 불필요해진다.
  'common.cancel <-> content.channelPostsCommandNotCancellable',
  // story #3723(2026-09-09, story-detail-panel.tsx 탭 라벨 i18n화) — board.tasks<->
  // tasksCountLabel·board.comments<->commentsCountLabel(위 사유 그대로 여전히 안전,
  // TabsTrigger 배타 상태) — story #3808(isKeyStemExtension, 2026-09-12) 이후 둘 다
  // 죽은 예외로 걷어냄: "tasks"/"comments"가 각각 "tasksCountLabel"/"commentsCountLabel"의
  // 접두사인 같은 네임스페이스 확장형이라 재등재 불요.
  // story #3789(2026-09-10, settings/page.tsx 신설 키 4건) — 조직 삭제 다이얼로그·탭이
  // 신설되며 그 안의 짧은 일반명사 라벨이 같은 파일의 긴 문장에 우연히 포함됐다. 아래
  // 셋은 onboarding.projectLimitExceededError<->settings.tabProjects(#2485, 위 393행)와
  // 정확히 같은 클래스 — 「프로젝트」·「플랜」·「삭제」모두 그 자체엔 수가 없는 짧은
  // 라벨/탭 제목/버튼 동사고, 헷갈리는 건 «두 개의 서로 다른 수»가 아니라 그 라벨을
  // 포함하는 긴 안내 문장 하나뿐이다(docs.title<->docs.indexDocCount류 정상 패턴).
  // (story 4891: `settings.orgDeleteImpactProjects <-> settings.tabProjects` removed for the same reason — see above.)
  // (story 4891 ⑤a: `onboarding.projectLimitExceededError <-> settings.orgPlanLabel` removed — the organization card moved out of settings/page.tsx
  // into organization-section.tsx, where the page's limit toast is not read any more, so the pair no longer collides (the guard names a dead exemption).)
  // (story 4891 ⑥: `settings.deleteProject <-> settings.orgDeleteImpactProjects` removed — the project list (and its «삭제» button) moved out of settings/page.tsx into
  // projects-section.tsx / project-delete-dialog.tsx, while the organization-delete window is org-delete-dialog.tsx, so the two no longer stand in one file and the pair no longer collides.)
  // orgDeleteConfirmCta="영구 삭제"(다이얼로그 확인 버튼 라벨) <-> orgDeleteImpactProjects
  // ("프로젝트 {count}개 영구 삭제", 영향도 문장 조각) — 이 스토리(#3789) 자체가 요구한
  // 의도된 분리다: 유나 定 §5 "「영구 삭제」가 두 뜻이다 — 반드시 둘로 갈라야 한다"(버튼
  // 라벨 vs 문장 조각, en에서 `Delete permanently` vs `deleted permanently`로 애초에
  // 같은 문자열일 수 없다). 한국어 자연문이 "영구 삭제"라는 같은 구를 버튼과 서술 양쪽에
  // 쓰는 것 자체가 정상이라 부분문자열 겹침은 이 설계의 결과이지 결함이 아니다.
  'settings.orgDeleteConfirmCta <-> settings.orgDeleteImpactProjects',
  // story #3805(Phase3·3-1 PR 3, 페드루 PO 定 2026-09-11 10:36Z) — engagement/page.tsx
  // 한 행 안에서 답변 CTA 버튼(commentsReplyCta="답변")과 읽기전용 답변함 마커
  // (engagementAnsweredAt="답변함 · {time}")가 부분문자열로 겹친다. #2352/#2365가
  // 잡으려는 병은 "같은 화면의 두 «수»가 헷갈린다"(예: 막힘 28 vs 막힘 0)인데, 이 쌍은
  // 그 모양이 아니다 — 한쪽은 동사형 버튼(눌러서 답변을 «시작»), 다른 한쪽은 이미
  // 발송된 답글의 발송 시각을 보여주는 정적 라벨(수가 아니라 상대시각 문자열)이라
  // «두 수를 헷갈릴» 여지 자체가 없다(테이블 컬럼도 다르다 — 상태 열 vs 액션 열).
  'content.commentsReplyCta <-> content.engagementAnsweredAt',
  // story #3808(Phase3·3-3 PR5b-2, 페드루 PO 確定 2026-09-12) — 스레드 상태 낱말 두
  // 문구가 "스레드 {total}건 중 {published}건 발행"이라는 같은 골격을 공유하고
  // (Complete가 Partial의 접두 그대로), 상세 화면 하나가 배열 마지막 세그먼트의
  // status로 딱 한 쪽만 렌더한다(§3402 B3 배지와 같은 상호배타 렌더 축 — 실패
  // 세그먼트 있으면 Partial, 전부 published면 Complete, 동시에 서지 않는다) —
  // apiUsageBudgetLimitLabel<->Suspended 항목과 동형("같은 화면의 두 «수»가
  // 헷갈리는" #2352/#2365 병이 성립할 자리 자체가 없다).
  'content.channelPostsThreadStatusComplete <-> content.channelPostsThreadStatusPartial',
  // 둘 다 publishCta("발행", 발행 버튼의 보이는 글자)와 "발행"이라는 낱말만 겹친다 —
  // 하나는 누르는 동사형 버튼, 하나는 이미 벌어진 발행 결과를 세는 서술문이라
  // contentRules.saveAction<->versionConflictFieldWithName(§20 "저장" 쌍)과 같은
  // 근거로 헷갈릴 자리가 아니다.
  'content.channelPostsThreadStatusComplete <-> content.publishCta',
  'content.channelPostsThreadStatusPartial <-> content.publishCta',
  // story #3808(PR5b-2 CHANGES, 2026-09-12 07:08Z) — channelPostsThreadContinueHint
  // ("{fromSeq}번째부터 나머지 {remaining}건을 이어서 발행합니다.", 스레드 부분 실패
  // 재개 안내)가 channelPostsPublishContinueCta("이어서 발행", Threads 컨테이너
  // partialSuccess 전용 버튼 라벨)를 부분문자열로 포함한다. 두 문구는 서로 다른
  // 채널 클래스의 서로 다른 축(partialSuccess=publicationStatus==='container_created'
  // vs isThreadPartialFailure=X 스레드 thread_segments 미완주)이라 같은 draft에서
  // 동시에 서지 않는다 — apiUsageBudgetLimitLabel<->Suspended와 같은 상호배타 근거.
  'content.channelPostsPublishContinueCta <-> content.channelPostsThreadContinueHint',
  // publishCta("발행")와는 "저장" 쌍(contentRules.saveAction<->versionConflictField
  // WithName)과 같은 이유로 안 겹친다 — 동사형 버튼 vs 재개 안내 서술문.
  'content.channelPostsThreadContinueHint <-> content.publishCta',
  // channelPostsThreadSegmentRemove<->channelPostsThreadSegmentRemoveActionLabel(옛 등재,
  // §17-20⑧ 사유 그대로 여전히 안전) — story #3808(isKeyStemExtension, 2026-09-12)
  // 이후 죽은 예외로 걷어냄: "…Remove"가 "…RemoveActionLabel"의 접두사인 같은
  // 네임스페이스 확장형이라 재등재 불요.
  // story #3815(PR4, 페드루 PO 決定 2026-09-12 14:49Z) — publishSuccess("{time}에
  // 공개됐습니다.", 발행 성공 토스트 서술문)이 channelPostsYoutubePrivacyPublic
  // ("공개", YouTube 공개범위 select의 옵션 라벨)을 부분문자열로 포함한다. 하나는
  // 이미 벌어진 발행 결과를 알리는 토스트, 하나는 편집 중인 select의 옵션 값이라
  // 화면·시점·요소가 전부 달라(testid로 각각 pin) 헷갈릴 자리가 아니다.
  'content.channelPostsYoutubePrivacyPublic <-> content.publishSuccess',
  // story #3815(PR4, 페드루 PO 決定 2026-09-12 14:49Z) — channelYoutubeUsageLine
  // ("오늘 사용량 {used}/{limit} · 플랫폼 공유", 연결 카드 사용량 줄)이
  // channelExpiringToday("오늘", 만료 임박 칩 낱말)를 부분문자열로 포함한다.
  // 하나는 사용량 수치 줄, 하나는 만료 상태 칩이라 같은 연결 행에 동시에 서도
  // (testid 서로 다름) "오늘"이 가리키는 대상이 헷갈릴 자리가 아니다.
  'channelConnect.channelExpiringToday <-> channelConnect.channelYoutubeUsageLine',
  // story #3815(PR4 CHANGES 3, 페드루 PO 決定 2026-09-12 15:38Z) — 「{n}초」는
  // 문구가 아니라 단위 서식 프리미티브라 같은 낱말이 다른 축에서 서는 게 정상.
  // 축 다름: channelPostsVideoSpecDurationSeconds=제약 상한(60초 밑 채널만
  // 닿는 폴백, 지금 화면 표본엔 실제로 안 뜬다 — 테스트로만 잠근다) vs
  // channelPostsVideoMetaDuration=업로드된 실제 영상 길이.
  'content.channelPostsVideoMetaDuration <-> content.channelPostsVideoSpecDurationSeconds',
  // story #3815(PR4 CHANGES 3, 페드루 PO 決定 2026-09-12 15:38Z) — 「최대
  // {maxBytes}」도 단위 서식 프리미티브(수와 함께 서는 흔한 조사형). 영상
  // 규격 줄과 이미지(커버) 규격 줄이 실제로 같은 화면에 나란히 서지만
  // GB/MB 단위·전체 문맥이 갈라 혼동 여지 없음(이미지 3종끼리도 이미 이
  // 낱말을 공유 中 — 새 축 아님).
  'content.channelPostsCoverSpecTag <-> content.channelPostsVideoSpecTagSize',
  'content.channelPostsImageSpecTag <-> content.channelPostsVideoSpecTagSize',
  'content.channelPostsImageSpecTagWithMin <-> content.channelPostsVideoSpecTagSize',
  // story #3808(배포 81 라이브 회차 적기, 페드루 PO 決定 2026-09-12 16:13Z) —
  // 「한도」는 단독 라벨(카드 헤더 "한도 {금액}") vs 복합구("한도 초과 {N}원")로
  // 문맥이 갈리고, 같은 행에 나란히 서도 «같은 사실 같은 낱말»(둘 다 그 한도를
  // 가리킨다)이라 충돌이 아니라 정합.
  'content.budgetRemainingOverLimit <-> content.generationBudgetLimitLabel',
  // story #3808 CHANGES(페드루 PO 決定 2026-09-12 16:26Z) — compact 전용 over-limit
  // 키 분리(en "left" 어순 처방)의 자연스런 부작용 6건. 두 근거만 쓴다:
  // (a) 같은 compact 슬롯의 isOverLimit 삼항 분기(정상/초과 상호배타 — 동시에
  //     안 선다, channelPostsThreadStatusComplete/Partial과 같은 근거)
  // (b) 단독 라벨 vs 복합구·같은 사실 같은 낱말(위 budgetRemainingOverLimit <->
  //     generationBudgetLimitLabel 쌍과 같은 근거).
  //
  // story #3808 후속(페드루 PO 지적 2026-09-12 18:18Z) — 이 6건이 한 PR에 쌓인 게
  // 가드의 진짜 갭이었다: (a) 두 건은 "…Compact"가 "…CompactOverLimit"의 접두사인
  // «같은 키의 확장형»(다른 사실이 아니라 같은 상태 슬롯의 값 변형)인데, 그때는
  // 가드가 이 클래스를 몰라 매번 EXEMPT 승인을 새로 받아야 했다. isKeyStemExtension
  // 도입 뒤 이 (a) 두 건은 죽은 예외로 걷어냈다(재확認: 도입 전후 재스캔 — 이 2건만
  // exemptHit에서 빠지고 newFindings는 그대로 0). (b) 네 건은 «단독 라벨 vs 그 라벨을
  // 포함하는 복합구»(키 이름 자체는 접두 관계가 아님, 다른 stem)라 이 새 규칙 밖 —
  // 여전히 EXEMPT_PAIRS로 남긴다.
  'content.apiUsageBudgetRemainingCompactOverLimit <-> content.apiUsageBudgetRemainingLabel', // (b)
  'content.budgetRemainingOverLimit <-> content.generationBudgetRemainingCompactOverLimit', // (b)
  'content.generationBudgetLimitLabel <-> content.generationBudgetRemainingCompactOverLimit', // (b)
  'content.generationBudgetRemainingCompactOverLimit <-> content.generationBudgetRemainingLabel', // (b)
  // story #3880(§⑤ 낱말 드리프트, 2026-09-14) — conversationTitle="대화"(LayerLabel 4층
  // 구획 eyebrow, uppercase 헤딩 스타일)와 conversationChatProofCount="대화 근거 {count}건
  // 보기"(그 구획 밑 body 텍스트 링크)는 workcell.tsx의 같은 Conversation 패널 안에서
  // 같이 서지만, 위 commentsSectionTitle류(섹션 제목 vs 그 섹션의 행 문구)와 동형 —
  // "대화"는 짧은 섹션 헤딩, "대화 근거 N건 보기"는 그 섹션 본문의 별개 링크 문구라
  // 시각적 위계(작은 eyebrow vs 본문 링크)로 이미 구분된다. conversationTitle은
  // §②(채팅→대화) 기존 낱말 재사용이라 새 낱말 발명도 아님.
  'workcell.conversationChatProofCount <-> workcell.conversationTitle',
  // story #3880 — evidenceTitle="근거"(Evidence LayerLabel eyebrow, 서로 다른 구획)도
  // 같은 파일의 conversationChatProofCount="대화 근거 {count}건 보기"(Conversation 구획
  // 본문 링크)와 부분문자열로 겹친다 — 위와 동형 근거(다른 구획·다른 위계, eyebrow vs
  // 본문 링크). evidenceTitle은 기존 proofCapsule.evidence.label의 "근거" 낱말 재사용.
  'workcell.conversationChatProofCount <-> workcell.evidenceTitle',
  // story #5165 — viewEvidence="근거"(Conversation 구획의 보기 전환 단추 «실행 · 근거 · 결정», 증거→근거
  // 용어 정리로 «증거»에서 바뀜)도 위 evidenceTitle과 같은 낱말이라 같은 문구와 겹친다 — 위와 동형 근거
  // (짧은 전환 단추 vs 본문 링크, 다른 위계). «근거»는 evidenceTitle·proofCapsule이 이미 쓰는 낱말.
  'workcell.conversationChatProofCount <-> workcell.viewEvidence',
  // story #3880 CHANGES②③(PO 화면 리뷰, 2026-09-14 17:00Z 유나 §⑤ 3880-d 확定·PO 승인
  // 2026-09-14 17:10Z) — confidenceCaption="단계 {done}/{total}"(workcell.tsx:227,
  // 파이프라인 진행바 옆 캡션)과 runStage="단계"(workcell.tsx:430, Run 패널 필드 라벨)가
  // 부분문자열로 겹친다. PO 정정: 구획·위계가 다르다는 근거가 아니라 «같은 개념» —
  // 둘 다 신뢰 파이프라인의 "단계"를 가리킨다(confidenceCaption은 그 단계를 세고,
  // runStage는 그 단계에 이름을 붙인다). 같은 사실=같은 낱말이 맞는 것이고, 다른
  // 낱말이었다면 그게 결함이었을 것 — 위 conversationChatProofCount류(다른 구획·다른
  // 개념이라 exempt)와는 반대 근거로 exempt.
  'workcell.confidenceCaption <-> workcell.runStage',
  // story #3884(대화 이벤트 카드 「대상」 참조 토큰화 + preset 고정 문구 ko/en 한 벌) —
  // eventCard.reasonLabel="사유"(block_template 「사유」 필드 라벨, fields 행의 짧은
  // 표제어·값은 별도 셀)가 approval-request-card.tsx에서 같은 preset.gate.verdict
  // 템플릿을 twin 소비하며 같은 파일에 놓인 chats.approvalRequestEscalationReason=
  // "사유: {reason}"/chats.approvalRequestResolutionNote="사유: {note}"(별개 렌더
  // 자리 — 카드 상단 요약 줄에 쓰는 완결 문장, fields 행이 아니다)의 부분 문자열이라
  // 걸린다. 화면에서 겹쳐 보이는 두 자리가 아니다: 전자는 fields 테이블의 한
  // 행("사유" 표제어 | 값 셀), 후자는 그 위/아래 요약 줄에 오는 완결 문장 — 같은
  // 개념(사유)을 두 다른 표현 형태(표제어 vs 문장)로 쓰는 정상 패턴(§②-1
  // 스토리/문서/에픽/작업류와 동형 "같은 사실=같은 낱말" 원칙의 자연스런 결과이지,
  // 실수로 낳은 근접 중복이 아니다).
  'chats.approvalRequestEscalationReason <-> eventCard.reasonLabel',
  'chats.approvalRequestResolutionNote <-> eventCard.reasonLabel',
  // story #4116(CI RED, 페드루 PO 지적 2026-09-21) — organization.gcRevokeAriaLabel
  // ("{n}번째 연산 커넥터 {label} 해지", 해지 버튼 접근 이름, story #3592 §22-18 정본 —
  // channels/page.tsx::channelRowActionAriaLabel과 동형)이 같은 파일의 gcTitle("연산
  // 커넥터", 화면 제목)·gcRevokeAction("해지", 그 버튼의 보이는 라벨)을 부분문자열로
  // 품는다. 위 comments*AriaLabel 6건(2026-09-07 등재)과 정확히 같은 클래스 — aria-label은
  // 스크린리더 전용이라 사람 눈에는 항상 시각적 라벨(gcTitle·gcRevokeAction) 아니면
  // 보조기술 이름(gcRevokeAriaLabel) 중 하나만 보인다("화면에서 겹쳐 보인다"가 구조적으로
  // 성립하지 않음). gcRevokeAriaLabel이 그 행의 보이는 라벨("해지")과 화면 제목("연산
  // 커넥터")을 그대로 품는 건 AC11이 요구하는 그 자체(보조기술 이름이 실제로 무엇을
  // 가리키는지 전달)라 겹치는 게 정상.
  'organization.gcRevokeAriaLabel <-> organization.gcTitle',
  'organization.gcRevokeAction <-> organization.gcRevokeAriaLabel',
  // story #4117(CI RED, 페드루 PO 판정 2026-09-21) — organization.gcRevokedAt("해지
  // 시각 {time}", 등록/해지 시각 행)이 같은 파일의 gcRevokeAction("해지", 해지 버튼
  // 라벨)을 부분문자열로 품는다. page.tsx 렌더 조건이 서로 배타적이라(gcRevokedAt은
  // `c.status === 'revoked' && c.revoked_at`일 때만, gcRevokeAction 버튼은
  // `isOwnerOrAdmin && c.status === 'active'`일 때만 그림) 두 문구가 같은 행에
  // 같이 서지 않는다 — #4116 gcRevokeAriaLabel 짝과 같은 자리(화면에서 실제로
  // 겹쳐 보일 표면 자체가 없음).
  'organization.gcRevokeAction <-> organization.gcRevokedAt',
  // story #4120(2026-09-21) — guideFileDeliveryNoteMcp에 {josa}/{promptJosa} 파라미터가
  // 늘며 이 가드의 세그먼트 경계가 바뀌어 새로 걸렸다. 실제 겹침은 recruiter.back("이전",
  // 위저드 STEP1~4 뒤로가기 버튼 라벨)과 guideFileDeliveryNoteMcp 문장 안의 "에이전트에게"
  // 낱말이 "이전"을 부분문자열로 우연히 품는 것뿐(에이전트≠이전, 관련 없는 낱말의
  // 음절 겹침) — docs.title<->docs.indexDocCount류와 동형(짧은 낱말이 완전히 다른
  // 뜻의 긴 낱말 속 음절로 재등장). "이전" 버튼과 이 안내문이 같은 화면(STEP5)에 같이
  // 서도 헷갈릴 표면이 아니다(하나는 버튼 라벨, 하나는 본문 문장 속 낱말 조각).
  'recruiter.back <-> recruiter.guideFileDeliveryNoteMcp',
  // story #4015(§③ 색↔사람 할 일·유나·PO 확定 2026-09-17) — 새 발행-실패 안내 문구 3쌍.
  // 셋 다 한 화면에 «동시에» 안 뜨거나(상호 배타·코드로 확認) 의도적 보간이라 겹쳐 읽힐
  // 자리가 없다(#2352·#2365의 «두 문구가 나란히 헷갈린다» 모양 아님). GRANDFATHER 아님.
  //   ① 재발행 안내는 deriveFailureAction=undefined 갈래에서만 뜬다
  //      (page.tsx:2641 `if (failureAction !== undefined) return null` 뒤 :2654),
  //      「다시 시도」 확認 버튼(channelPostsRetryConfirmAction)은 FailureActionBadge
  //      (:2331 `failureAction && …` 게이트)의 onRetryClick(:2346)이 여는 ConfirmDialog
  //      (:2370) — 배지가 서려면 failureAction이 «정의»돼야 하니 undefined 갈래인 재발행
  //      안내와 상호 배타(한 화면 동시 X).
  'content.channelPostsPublicationFailedRepublishNotice <-> content.channelPostsRetryConfirmAction',
  //   ② 둘 다 publicationFailed 알림의 command_status별 분기(page.tsx:2646-2655 삼항)라
  //      렌더당 정확히 하나만 뜬다(상호 배타).
  'content.channelPostsPublicationFailedNotice <-> content.channelPostsPublicationFailedRepublishNotice',
  //   ③ 재발행 안내가 발행 버튼 이름을 «의도적으로» {action}에 보간한다(page.tsx:2654,
  //      `t(view.isRepublish ? 'publishRepublishCta' : 'publishCta')` — 안내 속 이름이
  //      실제 버튼 텍스트와 «같은 키»여야 하는 게 목적, #4015 CHANGES 2) — 겹침이 설계다.
  'content.channelPostsPublicationFailedRepublishNotice <-> content.publishCta',
  // story #4409 — «다시 시도»(Yuna 23:18Z, the needs-check retry button) sits inside «{seconds}초 뒤 다시 시도할 수 있어요.» (the spend
  // refresh rate-limit line). Both live in boost-execution-control.tsx but in exclusive states: the button only in the
  // «확인 필요» state (a start stopped as dead_letter/needs_check), the rate-limit line only while the boost runs or is paused —
  // never on screen together. Look again if the needs-check state ever renders next to the spend refresh.
  'cage.boostExecutionSpendRefreshRateLimited <-> cage.boostNeedsCheckRetry',
  // story #4412 — «총예산» (the approved-conditions label) sits inside the budget-mismatch line on purpose: Yuna aligned the line
  // to that word (same concept, same word). They are never on screen together: the line lives in the card of a start that
  // needs a check and is cleared when the «link existing campaign» confirmation (which shows the label) opens; the start
  // confirmation belongs to another state of the card. Look again if the result line ever stays under an open confirmation.
  'cage.adsBoostBudgetLabel <-> cage.boostAdoptBudgetMismatch',
  // story #4429 ③ (Yuna f6cfda19 v5): the rate-limit line names the button it asks to press again — «…다시 «시작»을 눌러
  // 주세요» sits right under that «시작» on purpose (the same word, so the person knows which one). Not two phrases that could
  // be mistaken for each other.
  'desktop.setup.rateLimited <-> desktop.setup.start',
  // story 4711: the same line, drawn by the first-setup card too — «…다시 «시작»을 눌러 주세요» under that card's own «시작» button
  // (`quick.start`), the same word on purpose as above (4429 ③). Not two phrases that could be mistaken for each other.
  'desktop.setup.quick.start <-> desktop.setup.rateLimited',
]);

// ⛔⭐오르테가군 지적(2026-07-31) — 이 목록에 «새로» 넣는 것은 PO 승인을 거친다. 이유 없이
// 넣지 않는다. 이 길을 그냥 열어 두면 "새 충돌이 FAIL 났을 때 담당이 baseline에 넣고 지나가는"
// 것이 가능해지고, 그건 오늘 하루 종일 잡은 「가드에 걸리면 답이 셋(고친다·정말 안전을
// 증명한다·가드를 줄인다) 중 가드를 줄이는 쪽」이 된다. 41번째 항목부터는 PR 설명에 «왜»와
// «언제 재검토하는지»를 반드시 남기고, design:pass/qa:pass 리뷰가 그 승인 자리다 — 조용히
// 추가된 것이 없는지는 이 파일의 diff 자체가 리뷰 대상이 된다는 뜻이다.
//
// 아래 40건은 #2367 «최초 스캔»의 스냅샷이라 이 규율의 예외다(2026-07-31 실측, AC7 —
// 이 수는 story #2367에도 판단으로 남겨 코드 diff만으로 사라지지 않게 한다. GRANDFATHER_
// BASELINE_COUNT_TEST가 크기 40을 고정해 조용한 증감을 리뷰 없이 못 지나가게 막는다).
// verify-no-new-md-breakpoint.ts의 ALLOWLIST와 같은 관례: 새로 등장하는 충돌만 막고 기존
// 채무는 개별 triage(다음 스토리)로 넘긴다. ⛔이 목록에 넣는 것 자체가 "이 스토리는 카피를
// 고치는 일이 아니다"(AC6)를 지키는
// 방법이다 — 여기 있는 40건 «중 실제로 몇 건이 진짜 결함인지»는 이 스토리가 판정하지 않는다.
// 그래도 매 실행 로그에 grandfather 카운트로 찍혀 "원래 그런 것"으로 조용히 묻히지 않는다.
// story #2410(PO 지적, 2026-08-02): 이 40건 중 18건은 isNumberAdjacent 정밀화(이름·런타임류
// 배제) 여파로 이 스캔에 «안 걸리게» 됐었다 — 그동안 「진짜 결함인지 몰랐던」게 아니라
// 「애초에 numberAdjacent가 아니었던」 것으로 밝혀진 것. 당시(#2410 원 PR)엔 이 18건을 Set에서
// 걷어낼지를 "이 PR이 정하지 않는다"로 명시 유보했었다.
//
// story #2410 후속(카디르, 2026-08-17, PO 승인) — 그 유보를 마저 정리한다. isNumberAdjacent
// 정밀화 자체가 이미 "이 18건은 numberAdjacent가 아니다"라고 결론 낸 상태라, "판단 안 됨"으로
// Set에 남겨 두는 건 실체 없는 유령 채무를 "아직 모름"으로 오독시키는 쪽이 더 나쁘다 —
// GRANDFATHER_BASELINE(선언 40건)과 GRANDFATHER_LIVE_COUNT_TEST(실 걸림 22건)의 간극 자체가
// 이 18건이었으므로, 걷어내면 둘이 같아진다(선언=실걸림=20, #2519의 소스삭제 2건 반영 후).
// 제거된 18건: board.backlinksEmptyFallback<->board.backlinksEmptyScoped · canvas.resolveAction<->
// canvas.resolvedByNote · dashboard.ccAgentStuck<->dashboard.ccWaitingGateReason ·
// recruiter.back<->recruiter.{guideFileDeliveryNoteConnector,guideFileDeliveryNoteMcp,kitOrientingGuideBody} ·
// recruiter.equipCreatedTitle<->recruiter.{equipDone,stepComplete} ·
// recruiter.equipDone<->recruiter.{guideFileDeliveryNoteConnector,kitOrientingTitle} ·
// recruiter.guideFileDeliveryNoteConnector<->recruiter.{kitOrientingGuideBody,stepComplete} ·
// recruiter.kitOrientingTitle<->recruiter.stepComplete · settings.projectCreated<->settings.tabProjects ·
// settings.slackIntegration.{mappedElsewhereHint,pendingHint}<->settings.slackIntegration.saveLabel ·
// settings.slackIntegration.workspaceConnectedSummary<->settings.slackIntegration.workspaceLabel ·
// standup.feedback<->standup.feedbackDialogTitle
// 재확認(2026-08-17): 제거 후 전체 재스캔 — grandfatherHit=20(Set 크기와 일치)·newFindings=0
// (이 18건이 「새 충돌」로 재부상하지 않았다). Set 크기 40→38(#2519)→20(이번), 실 걸림 수
// GRANDFATHER_LIVE_COUNT_TEST 22→20(#2519)→20(이번, 변화 없음 — 애초에 이 18건은 살아있던
// 채무가 아니었으므로).
//
// story #2519(2026-08-16, 고아 컴포넌트 정리) — 위 18건과는 다른 성질의 제거 2건(이미 반영,
// 아래 Set에는 포함 안 됨). `settings.slackIntegration.saveLabel <-> settings.slackIntegration.
// savePending`·`settings.slackIntegration.savePending <-> settings.slackIntegration.saveRow`는
// #2410 이후에도 실제로 계속 걸리고 있었는데(스캔 정밀화 문제가 아니라 진짜 충돌), 그 값
// 자체(고아 컴포넌트 `SlackIntegrationSettingsSection` 전용 i18n 네임스페이스)가 그 스토리에서
// 완전히 삭제됐다 — "판정 보류"가 아니라 "그 문자열이 이제 존재하지 않는다"라 Set에서도 뺀다
// (#2410의 판단 유보 대상과 다름, 소스가 사라진 건 재검토할 것도 없다).
//
// story #3808(페드루 PO 지적, 2026-09-12 18:18Z) — isKeyStemExtension 도입 여파로 3건 제거
// (같은 축인 #2410의 isNumberAdjacent 정밀화 선례 그대로: "판단 보류"가 아니라 "이제 이
// 클래스가 아니라는 게 밝혀졌다"). 아래 세 쌍 전부 같은 네임스페이스 + 한쪽 키 로컬 이름이
// 다른 쪽의 «접두사»(확장형)라 이 스캔에 더는 안 걸린다(재확認: isKeyStemExtension 도입
// 전후로 재스캔 — 이 3건이 grandfatherHit에서 정확히 빠지고 newFindings는 그대로 0):
//   chats.agent<->chats.agentCount · goals.spExceeded<->goals.spExceededDetail ·
//   storage.delete<->storage.deleteImpact
// Set 크기 20→17, GRANDFATHER_LIVE_COUNT_TEST 20→17(둘이 계속 일치).
//
// story #3918(2026-09-15) — 17→16. dashboard.ccQueueTruncated/dashboard.ccWaitingTitle
// 둘 다 삭제(ActionZone(command-center) 은퇴 코드 정리 — /dashboard는 이미 /chats로
// 리다이렉트돼 실 소비처 0, story #3179). "판단 보류"가 아니라 그 쌍 자체가 없어진 것 —
// 재확認: 삭제 前후 재스캔, 이 1건이 grandfatherHit에서 정확히 빠지고 newFindings는 그대로 0.
// story #4888(UI-5 목표 화면, 2026-11-11) — 15→13. goals.spExceededDetail <-> goals.title · goals.steerCappedNote <-> goals.steerCurated:
// 목표 화면을 머리 · 행 · 상세 열 파일로 나누면서 두 키가 «같은 파일에서 함께 쓰이던 자리»가 없어졌다(제목은 머리, 포인트 초과 문구는 상세 열 / 조타 개수 안내는 목록, 조타 마커는 행).
// «판단 보류»가 아니라 그 쌍 자체가 없어진 것 — 선언 수와 실걸림 수가 계속 일치한다.
export const GRANDFATHER_BASELINE = new Set<string>([
  'cage.pendingSummary <-> cage.trustScorePending',
  'chats.agentCount <-> chats.agentSection',
  'chats.agentCount <-> chats.personCount',
  'chats.participantsOthers <-> chats.personCount',
  'docs.searchResultCount <-> docs.title',
  'goals.fieldPriority <-> goals.steerCappedNote',
  'hypotheses.target <-> retro.hTargetLine',
  'inbox.bellAriaLabelCount <-> inbox.panelTitle',
  'presence.fabLabelWorking <-> presence.panelTitle',
  'retro.recConfMid <-> retro.tallyMeasuring',
  'standup.blockersRollupTitle <-> standup.today',
  'storage.capacityUpgrade <-> storage.capacityWarnDesc',
  'verify.chatProofCount <-> verify.chatProofSectionTitle',
]);

export function pairKey(keyA: string, keyB: string): string {
  return [keyA, keyB].sort().join(' <-> ');
}

// ── 파일 순회 ────────────────────────────────────────────────────────────

function walk(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if (EXT_RE.test(entry) && !TEST_RE.test(entry)) out.push(full);
  }
}

export interface RepositoryScanResult {
  files: string[];
  totalDynamicCalls: number;
  newFindings: Map<string, CollisionPair>;
  grandfathered: Map<string, CollisionPair>;
  exemptHit: Set<string>;
  grandfatherHit: Set<string>;
  // story #3582 — 글자·숫자 0개라 비교 쌍 자체를 안 만든 (namespace.key) 집합.
  symbolOnlyExcluded: Set<string>;
  // story #3758 — 「구성원」/「멤버」 동의어 충돌(파일 스코프, numberAdjacent 무관).
  // baseline 0 — exempt/grandfather 없음, 걸리면 그 자리에서 고친다.
  memberSynonymFindings: Map<string, CollisionPair>;
}

/** main()에서 뽑아낸 전 저장소 스캔 — story #2410, GRANDFATHER_LIVE_COUNT_TEST가 이걸 불러
 * "지금 실제로 걸리는 grandfather 수"를 고정한다(console.log 경고만으로는 다음 사람이
 * 노이즈로 읽고 넘기는 것을 막는다, PO 지적).
 *
 * story #3758(카디르 qa:changes 2026-09-09 — findMemberSynonymCollisions 자체는 순수
 * 함수 유닛 테스트 38건이 지키지만, 그 함수를 이 스캔 파이프라인 안에서 실제로 호출하는지
 * (호출부 자체를 지우는 뮤테이션)는 아무 테스트도 안 쟀다 — 「함수가 있다」와 「배선이
 * 닫혔다」는 다른 사실). 옵션 인자로 `srcRoot`/`messagesPath`를 받아 임시 픽스처 디렉터리를
 * 겨냥할 수 있게 열어 둔다(scanRepoCounts, verify-repeated-row-action-names.ts와 동형
 * 관례) — main()·기존 모든 그랜드파더/exempt 테스트는 인자 생략으로 실 저장소 그대로. */
export function scanRepository(
  overrides: { srcRoot?: string; messagesPath?: string } = {},
): RepositoryScanResult {
  const srcRoot = overrides.srcRoot ?? SRC_ROOT;
  const messagesPath = overrides.messagesPath ?? MESSAGES_PATH;
  const files: string[] = [];
  walk(srcRoot, files);
  const messages = flattenMessages(JSON.parse(readFileSync(messagesPath, 'utf8')));

  let totalDynamicCalls = 0;
  const newFindings = new Map<string, CollisionPair>();
  const grandfathered = new Map<string, CollisionPair>();
  const exemptHit = new Set<string>();
  const grandfatherHit = new Set<string>();
  const symbolOnlyExcluded = new Set<string>();
  const memberSynonymFindings = new Map<string, CollisionPair>();

  for (const abs of files) {
    const content = readFileSync(abs, 'utf8');
    const bindings = parseTranslationBindings(content);
    if (bindings.size === 0) continue;
    const usages = parseKeyUsages(content, bindings);
    totalDynamicCalls += countDynamicKeyCalls(content, bindings);

    const phrases = new Map<string, { value: string; numberAdjacent: boolean }>();
    for (const qualifiedKey of usages) {
      const value = messages.get(qualifiedKey);
      if (value === undefined) continue;
      // story #3582 — 비교 쌍을 만들기 전에 제외(글자·숫자 0개 값).
      if (!hasLetterOrNumber(value)) { symbolOnlyExcluded.add(qualifiedKey); continue; }
      phrases.set(qualifiedKey, { value, numberAdjacent: isNumberAdjacent(value) });
    }

    const rel = path.relative(srcRoot, abs).split(path.sep).join('/');
    for (const c of findSubstringCollisions(phrases)) {
      const pk = pairKey(c.keyA, c.keyB);
      const pair: CollisionPair = { keyA: c.keyA, keyB: c.keyB, valueA: c.valueA, valueB: c.valueB, file: rel };
      if (EXEMPT_PAIRS.has(pk)) {
        exemptHit.add(pk);
      } else if (GRANDFATHER_BASELINE.has(pk)) {
        grandfatherHit.add(pk);
        if (!grandfathered.has(pk)) grandfathered.set(pk, pair);
      } else if (!newFindings.has(pk)) {
        newFindings.set(pk, pair);
      }
    }

    // story #3758 — 「구성원」/「멤버」 동의어 축(baseline 0, exempt/grandfather 없음).
    // 파일 스코프라 (file, pairKey) 조합으로 키를 삼는다 — 같은 (keyA,keyB) 쌍이라도
    // 두 파일에서 각각 독립적으로 걸리면 둘 다 별개 finding.
    for (const c of findMemberSynonymCollisions(phrases)) {
      const mk = `${rel}::${pairKey(c.keyA, c.keyB)}`;
      if (!memberSynonymFindings.has(mk)) {
        memberSynonymFindings.set(mk, { keyA: c.keyA, keyB: c.keyB, valueA: c.valueA, valueB: c.valueB, file: rel });
      }
    }
  }

  return {
    files, totalDynamicCalls, newFindings, grandfathered, exemptHit, grandfatherHit,
    symbolOnlyExcluded, memberSynonymFindings,
  };
}

function main(): void {
  const {
    files, totalDynamicCalls, newFindings, grandfathered, exemptHit, grandfatherHit,
    symbolOnlyExcluded, memberSynonymFindings,
  } = scanRepository();

  const staleExempt = [...EXEMPT_PAIRS].filter((pk) => !exemptHit.has(pk));
  const staleGrandfather = [...GRANDFATHER_BASELINE].filter((pk) => !grandfatherHit.has(pk));

  console.log(
    `[AC7] i18n 문구 충돌 스캔(같은 파일·수와 함께 서는 쌍만) — 파일 ${files.length}개 · ` +
      `동적 키 호출(정적 미포착) ${totalDynamicCalls}건(AC4㉡) · grandfather(미triage 채무, 안 막음) ${grandfatherHit.size}건 · ` +
      `exempt ${EXEMPT_PAIRS.size}건 · en.json 미검사(AC4㉢)`,
  );
  // story #3582 — 이 가드가 «못 잡는 것»(AC4 관례와 같은 결) 선언: 글자·숫자 0개 값은
  // «구»를 담지 않으므로 비교 쌍 자체를 안 만든다.
  console.log(
    `  ℹ️ 글자·숫자 없는 값이라 비교 제외(이 가드가 못 잡는 축) ${symbolOnlyExcluded.size}건: ${[...symbolOnlyExcluded].sort().join(', ')}`,
  );
  if (staleExempt.length > 0) {
    console.log(`  ⚠️ exempt로 등재됐으나 이번 스캔에서 안 걸린(죽은 문서 후보): ${staleExempt.join(', ')}`);
  }
  if (staleGrandfather.length > 0) {
    console.log(`  ⚠️ grandfather로 등재됐으나 이번 스캔에서 안 걸린(고쳐졌다면 목록에서 빼도 되는): ${staleGrandfather.join(', ')}`);
  }
  if (grandfathered.size > 0) {
    console.log(`\n📋 grandfather(#2367 최초 스캔 40건 — AC6: 이 스토리는 안 고친다, 목록만 낸다):`);
    for (const c of [...grandfathered.values()].sort((a, b) => a.file.localeCompare(b.file))) {
      console.log(`  - [${c.file}] ${c.keyA}="${c.valueA}" <-> ${c.keyB}="${c.valueB}"`);
    }
  }

  let failed = false;

  if (newFindings.size > 0) {
    failed = true;
    console.log(`\n❌ FAIL: 새 부분문자열 충돌 ${newFindings.size}건(grandfather 밖 — 신규):`);
    for (const c of [...newFindings.values()].sort((a, b) => a.file.localeCompare(b.file))) {
      console.log(`  - [${c.file}] ${c.keyA}="${c.valueA}" <-> ${c.keyB}="${c.valueB}"`);
    }
    console.log(
      '\n→ 「같은 파일이 렌더하는, 수와 함께 서는 두 문구가 부분문자열로 겹친다」 — #2352·#2365와 같은 클래스.' +
        ' 정말 안 겹치는 게 맞으면 EXEMPT_PAIRS에, 지금은 못 고치지만 알고 있는 채무면 GRANDFATHER_BASELINE에 이유와 함께 등재.',
    );
  }

  if (memberSynonymFindings.size > 0) {
    failed = true;
    console.log(`\n❌ FAIL: 「구성원」/「멤버」 동의어 충돌 ${memberSynonymFindings.size}건(baseline 0 — exempt/grandfather 없음):`);
    for (const c of [...memberSynonymFindings.values()].sort((a, b) => a.file.localeCompare(b.file))) {
      console.log(`  - [${c.file}] ${c.keyA}="${c.valueA}" <-> ${c.keyB}="${c.valueB}"`);
    }
    console.log(
      '\n→ story #3758(페드루/유나 定 2026-09-09) — 「구성원」이 정본(nav.orgMembers 진입점 기준),' +
        ' 「멤버」는 phase-out 대상. 한 파일 안에 둘이 같이 서면 그 파일에서 「구성원」으로 통일할 것' +
        '(조사 이/가·을/를·은/는은 받침 유무에 맞춰 손으로 — 기계 치환 금지, #3758 리뷰 실사고).',
    );
  }

  if (failed) {
    process.exit(1);
  }

  console.log(
    `OK: 새 부분문자열 충돌 0건(grandfather ${grandfathered.size}건은 위 목록대로 남아있음 — 신규만 막는다) · ` +
      `「구성원」/「멤버」 동의어 충돌 0건`,
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
