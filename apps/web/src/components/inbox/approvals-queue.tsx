'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Radio, RadioGroup } from '@/components/ds/radio';
import { CheckCircle, ChevronDown, ChevronUp, XCircle } from 'lucide-react';
import { deriveRiskLevel, usesSignatureFlow, deriveDiffFacts, isDecisionGate, deriveDecisionFacts, isRecipePublishGate, reviewedDraftOf } from '@/components/cage/gate-risk';
import { gateNeedsAction } from '@/components/cage/gate-evidence';
import { GateUndoButton, UNDO_WINDOW_MS } from '@/components/cage/gate-undo-button';
import { GateDiscussDialog } from '@/components/cage/gate-discuss-dialog';
import { GateSignatureApproval } from '@/components/cage/gate-signature-approval';
import { gateTypeLabel } from '@/lib/gate-type-label';
import { gateApproveLabelKey, sigApproveAndSignLabelKey } from '@/lib/newsletter-gate-approve-label';
import { adsBoostObjectiveLabel } from '@/lib/ads-boost-objective-label';
import { formatMinorCurrency, type GenerationBudgetCurrency } from '@/components/content/generation-budget-indicator';
import { formatScheduledAt } from '@/lib/schedule-format';
import { recipeStageLabel } from '@/lib/recipe-stage-label';
import { stageRoleLabel } from '@/lib/stage-role';
import { useDashboardContext } from '@/app/dashboard/dashboard-shell';
import type { GateInboxItem, GateItem, HitlInboxItem } from '@/components/kanban/types';
import { ProofCapsule, type ProofState } from '@/components/proof-capsule/proof-capsule';
import { useSseNotifications } from '@/hooks/use-sse-notifications';

import { INBOX_GATES_HELD_URL, INBOX_GATES_PENDING_URL, takePrefetchedOrFetch, type InboxPrefetchScope } from './inbox-prefetch';
import { fetchGateById } from '@/lib/fetch-gate';
import { buildGateTransitionBody, buildHitlDecisionBody, classifyGateTransitionErrorCode } from '@/lib/gate-decision-payload';
import { useFlatHref } from '@/hooks/use-flat-href';
import { useViewerTimeZone } from '@/components/viewer-time-zone';
import { ListDetailShell } from '@/components/ds/list-detail-shell';
import { useListSelection, selectNextAfterLeft } from '@/hooks/use-list-selection';
import { PermissionCard, useAgentPermissionRequests } from '@/components/inbox/agent-permission-requests';
import { agentOnDevice, permissionLine, requestAge, rowSummary, shownToolName, toolUnreadOnComputer, type PermissionRequest } from '@/lib/agent-permissions';
import { useListDetailWide } from '@/hooks/use-list-detail-wide';
import { GateQueueList, type GateQueueMenuItem, type GateQueueRow, type GateQueueSection } from './gate-queue-list';
import { useTeamTimeZone } from '@/components/team-time-zone';
import { useToast } from '@/components/ui/toast';
import { copyTextSafely } from '@/lib/clipboard';

// story #1960(P2-S4) — 결재함 통합 큐. Gate 3종(게이트·문서결재·머지게이트, gate_type/
// work_item_type discriminator로 단일 Gate 테이블에 자연 수렴 — #1954에서 확定된 스코프
// 그대로 재사용) 단일 목록. decision(inbox_items)은 별도 표면(story #2923 AQ1부터 attention
// 탭의 AttentionQueueView가 흡수 — 구 DecisionsWaiting 패널은 폐기됨) — 이 큐엔 편입하지
// 않는다(PO+디디+유나 확定, #1954/#1960).
//
// 정렬(긴급도) — `?sort=urgency`(story #1973, 배포 완료)가 SLA overdue 최상위→age(created_at)
// 오래된 순 정렬을 내려준다. `status` 필터는 여전히 하드 필터라(list_gates가 `Gate.status==
// status`로 배타 조회) pending/held는 별도 쿼리가 필요 — pending 목록 뒤에 held 목록을 그대로
// 이어붙이면 "held 최하단" 요건이 만족된다(각 목록 내부 정렬은 BE가 이미 보장, 클라 재정렬 불요).
//
// 개인화(담당자 스코프) — story #1974(디디+미르코, high, 선생님 실사용 지적으로 등재).
// `assigned_to_me=true`(디디 BE 계약 shape 확定, 2026-07-17)로 "내가 승인 가능한 것만"
// 스코프. BE 배포 전엔 FastAPI가 미인식 쿼리파라미터를 무시하므로 안전한 no-op(기존과
// 동일 org-wide) — 배포되면 자동 개인화. fetchGates()를 단일 함수로 캡슐화해 이 지점만
// 교체하면 되도록 설계했다 — 컴포넌트 나머지는 무영향.
//
// story #2054(P0): Gate/HitlRequest 두 체계가 같은 승인 병목(merge)에서 서로를 못 보던 결함
// 해소 — `/api/gates`(Gate 단독)에서 `/api/gates/inbox`(Gate+HitlRequest 통합, `source`로
// 판별)로 교체한다. 데이터모델은 안 합치고(디디 BE·오르테가 판정) 이 read-layer만 통합했다.
// HitlRequest 항목은 상세 페이지가 없어(간단한 park 요청이라 `/gates/[id]`급 화면이 불필요)
// 이 큐 안에서 바로 승인/반려하는 인라인 액션으로 둔다 — Gate 항목은 기존대로 클릭 시
// `/gates/{id}` 상세로 이동.
interface FetchGatesResult {
  items: GateInboxItem[];
  // story #3521(유나 §22-2, PO 確定 2026-09-05) — story #3519가 두 leg를 catch(() => [])로
  // 격리해 무한 스켈레톤은 고쳤지만, 그 결과 "leg 실패"와 "진짜 0건"이 똑같은 빈 배열로
  // 합류해 화면이 못 갈랐다("없음"과 "못 불러옴"이 같은 빈 카드). leg별 실패를 값으로
  // 따로 들고 나와 호출부가 셋(있음·없음·못 불러옴)을 갈리게 한다.
  pendingFailed: boolean;
  heldFailed: boolean;
}

// story #4276 — inbox/loading.tsx가 먼저 출발시킨 같은 요청이 있으면 그 응답을 한 번 넘겨받는다(규칙은 inbox-prefetch.ts).
async function fetchGates(scope: InboxPrefetchScope): Promise<FetchGatesResult> {
  const [pendingResult, heldResult] = await Promise.allSettled([
    takePrefetchedOrFetch(INBOX_GATES_PENDING_URL, scope)
      .then((r) => (r.ok ? r.json() as Promise<GateInboxItem[]> : Promise.reject(new Error(`status ${r.status}`)))),
    takePrefetchedOrFetch(INBOX_GATES_HELD_URL, scope)
      .then((r) => (r.ok ? r.json() as Promise<GateInboxItem[]> : Promise.reject(new Error(`status ${r.status}`)))),
  ]);
  return {
    items: [
      ...(pendingResult.status === 'fulfilled' ? pendingResult.value : []),
      ...(heldResult.status === 'fulfilled' ? heldResult.value : []),
    ],
    pendingFailed: pendingResult.status === 'rejected',
    heldFailed: heldResult.status === 'rejected',
  };
}

function isHitl(item: GateInboxItem): item is HitlInboxItem {
  return item.source === 'hitl';
}

function isHeld(gate: GateItem): boolean {
  return gate.status === 'held' || !!gate.held_until;
}

// story #3038 AC4(페드루 전언, PO #3188 오서명 실사고) — row 밀도(ProofCapsule)는 claim
// 텍스트 1줄뿐이라 gateBody 카드처럼 별도 행을 못 얹는다. 같은 work_item(스토리)의 merge
// 게이트가 여러 개(PR마다 1개, story #2893)면 제목만으론 동명 2장이 되므로, 있으면
// 그 1줄 안에 PR 번호를 이어붙여 게이트 자신을 구분 가능하게 한다.
// story #3113(실사고·선생님 2026-08-26) — agent_decision_request 게이트는 work_item_summary가
// 항상 null이라(BE 구조상 이 gate_type엔 title을 낼 work_item이 없다) 해시로만 식별됐다.
// neutral_facts.question이 있으면 그걸 identity로 쓴다(#3038 AC1과 동형 — 해시는 항상 보조).
function gateRowClaimLabel(gate: GateItem): string {
  const decisionFacts = isDecisionGate(gate) ? deriveDecisionFacts(gate) : null;
  const identity = decisionFacts?.question ?? gate.work_item_summary?.title ?? `#${gate.work_item_id.slice(0, 8)}`;
  return gate.pr_number ? `${identity} · PR #${gate.pr_number}` : identity;
}

// story #1961(P2-S5) — gates/[id]/page.tsx의 canAct 판정과 동일 규칙(중복 빌드 봉쇄 취지상
// 판정 로직을 새로 짓지 않고 그대로 재사용 — gateNeedsAction만 import, doc/canonicalize
// 특례·can_approve 게이팅까지 canonical 상세와 1:1).
function isDocGate(gate: GateItem): boolean {
  return gate.work_item_type === 'doc' || gate.gate_type === 'doc_approval';
}
function isCanonicalizeGate(gate: GateItem): boolean {
  return gate.gate_type === 'artifact_canonicalize';
}
function needsAction(gate: GateItem): boolean {
  return gate.status === 'pending' && (gateNeedsAction(gate) || isDocGate(gate) || isCanonicalizeGate(gate));
}
// story 22affaf2(PO 결정, 2026-08-16) — 구 #1961 AC "고위험 항목 인라인 승인 버튼 0"을
// 뒤집는다: 「함에서 승인/거절 못 함」의 실체가 고위험 인라인 부재였다(저위험은 이미
// #1961/#2631로 인라인 완비). 이제 위험도와 무관하게 인라인 처리 가능 — 고위험은
// GateSignatureApproval을 큐 안에서 Dialog로 열어 서명 플로우(근거열람+사유 없인 승인
// 비활성)를 그대로 거친다(서명 생략이 아니다, 아래 렌더 분기 참조). usesSignatureFlow는
// 이제 "인라인 가능 여부"가 아니라 "그 인라인이 원탭인지 서명모달인지"만 가른다.
function canInlineResolve(gate: GateItem): boolean {
  return needsAction(gate) && gate.can_approve === true && !isHeld(gate);
}

// AC §3.1 "노화 표시" — BE 신규 필드 불요, 기존 created_at으로 직접 계산(오르테가군 판정).
function formatAge(createdAt: string, t: ReturnType<typeof useTranslations>): string {
  const days = Math.floor((Date.now() - new Date(createdAt).getTime()) / 86_400_000);
  if (days <= 0) return t('queueAgeToday');
  return t('queueAgeDays', { days });
}

// story 22affaf2(유나 design⑤) — undo 어포던스에 "N분 내 취소 가능" 미세 힌트를 곁들인다
// (안전망 인지 자체가 오발 방지의 일부 — 버튼만 덜렁 있는 것보다 "아직 취소 가능한 창"임을
// 명시). 5분 경과분은 null(호출부가 이미 UNDO_WINDOW_MS로 버튼 자체를 안 그린다 — 힌트도
// 버튼과 같은 조건으로 사라진다).
function formatUndoRemaining(resolvedAtMs: number, t: ReturnType<typeof useTranslations>): string | null {
  const remainingMs = UNDO_WINDOW_MS - (Date.now() - resolvedAtMs);
  if (remainingMs <= 0) return null;
  const minutes = Math.max(1, Math.ceil(remainingMs / 60_000));
  return t('gateUndoRemaining', { minutes });
}

export function ApprovalsQueue() {
  const teamTz = useTeamTimeZone(); // story #4443 PR3b — a promised time is the team's (the org's zone)
  const flatHref = useFlatHref(); // story #4231 — flat 링크 `?p=`
  // story #4241 — 결재함은 조직 전체 목록이다. 행 링크는 «현재 프로젝트»가 아니라 결재 자신의 프로젝트를 싣는다(다른 프로젝트 결재를 열면
  // 셸도 그 프로젝트로 — 셸·본문 두 세계 방지). 프로젝트 무관 대상(null)은 지금처럼 현재 프로젝트. flatHref는 이미 실은 p를 보존한다.
  const gateHref = (gate: GateItem) =>
    flatHref(gate.project_id ? `/gates/${gate.id}?p=${encodeURIComponent(gate.project_id)}` : `/gates/${gate.id}`);
  const t = useTranslations('cage');
  // story #3565 — ccGateType*/ccGateGeneric 키는 Command Center가 처음 세운
  // 'dashboard' 네임스페이스에 산다(공용 헬퍼로 옮긴 것은 로직뿐, 키 위치는
  // 그대로) — 이 화면 자체 t는 'cage'라 별도로 받는다.
  const tDashboard = useTranslations('dashboard');
  // story #3806(정정2, 페드루 PO 리뷰 2026-09-11 13:00Z) — 봉인 5필드 표시는 §1
  // 「결재 카드」 그 자체(이 큐 카드)에 있어야 한다는 실측 지적. formatMinorCurrency
  // (content ns)·formatScheduledAt 재사용 — gate-evidence.tsx와 동일 포맷터.
  const tContent = useTranslations('content');
  // story #4082(유나 design CHANGES 2026-09-21) — recipe-detail-view.tsx가 쓰는 같은
  // SSOT(organization 네임스페이스)로 stage/role 낱말을 통일.
  const tOrg = useTranslations('organization');
  const tCommon = useTranslations('common');
  const { addToast } = useToast();
  // story 4950 — «질문 복사» in a row's right-click menu: the row's own title (a decision's title IS its question) goes to the clipboard; a refusal is said in words, never a silent no-op
  const copyTitle = (title: string) => { void copyTextSafely(title).then((r) => { if (!r.ok) addToast({ type: 'error', title: tCommon('copyFailedSelectManually') }); }); };
  const locale = useLocale();
  const displayTimezone = useViewerTimeZone(); // story #4443 PR2b — the viewer's zone (null until known)
  const router = useRouter();
  // story #2103 — BE `PATCH /api/v1/hitl-requests/{id}`가 human-only 불변식이다(gates.py
  // transition_gate_endpoint와 동형, resolved.type != "human" → 403). #2091(게이트 상세)과
  // 같은 버그클래스: 이 큐는 그 판정을 미리 안 보고 에이전트 계정에도 승인/반려 버튼을
  // 무조건 열었다. Gate와 달리 HitlInboxItem엔 per-item can_approve 필드가 없어(BE 응답
  // shape 차이) 계정 자체의 type(human/agent, DashboardContext #2103 신규)으로 게이팅한다.
  const { orgMemberships, currentMemberType, currentTeamMemberId, projectId } = useDashboardContext();
  // story #4276 — 선출발 응답을 넘겨받을 때 범위 대조용(loadGates 의존성은 그대로 두려고 ref로).
  const prefetchScopeRef = useRef<InboxPrefetchScope>({ memberId: currentTeamMemberId, projectId });
  useEffect(() => {
    prefetchScopeRef.current = { memberId: currentTeamMemberId, projectId };
  }, [currentTeamMemberId, projectId]);
  const canResolveHitl = currentMemberType === 'human';
  const [items, setItems] = useState<GateInboxItem[]>([]);
  const [loading, setLoading] = useState(true);
  // story #3521(유나 §22-2, PO 確定 2026-09-05) — pending/held 둘 중 하나라도 leg 실패면
  // true. items가 비어도 이 값이 true면 "없음"이 아니라 "못 불러옴" 얼굴을 그린다.
  const [loadFailed, setLoadFailed] = useState(false);
  // PO 리뷰(PR#2948, 2026-08-12) — 단일 string|null이면 게이트 A in-flight 중 B를 클릭 후
  // A가 먼저 끝나면 finally의 setResolving(null)이 "전역" 값을 지워 B도 아직 in-flight인데
  // B 버튼이 재활성화된다(AC3 "중복 실행 0"이 다중 게이트 동시조작에서 깨지는 창). id별로
  // 독립적으로 추적해야 한 게이트의 완료가 다른 게이트의 disabled 상태를 건드리지 않는다.
  const [resolvingIds, setResolvingIds] = useState<Set<string>>(new Set());
  // story #1961(P2-S5) — 저위험 gate를 인라인으로 승인/반려한 결과. 목록에서 즉시 지우지
  // 않고(hitl과 다른 결정) "완료 상태 + 기록 링크"로 그 자리에서 바로 바꾼다 — AC "승인 후
  // 완료 상태+서명 기록 링크 즉시"가 재조회나 페이지 전환 없이 서야 하기 때문. resolvingIds에
  // id가 있는 동안 버튼이 비활성화되고, 성공하면 이 맵에 값이 생겨 버튼 자체가 사라지므로(아래
  // 렌더 분기) 중복 탭이 두 번째 요청을 만들 수 없다(요청 자체가 안 나감).
  const [resolvedGates, setResolvedGatesState] = useState<Record<string, 'approved' | 'rejected'>>({});
  // the decided requests as of THIS moment: a request that finishes reads who else has been decided meanwhile (two requests can be in flight at once), so the value is kept in a ref that is updated
  // synchronously with every change — a render's closure would still hold the value from when the request was SENT.
  const resolvedRef = useRef(resolvedGates);
  const setResolvedGates = (update: (prev: Record<string, 'approved' | 'rejected'>) => Record<string, 'approved' | 'rejected'>) => {
    resolvedRef.current = update(resolvedRef.current);
    setResolvedGatesState(resolvedRef.current);
  };
  const [gateErrors, setGateErrors] = useState<Record<string, string>>({});
  // story #2631 — 오클릭 정정 5분 창. items[]의 gate 객체는 resolveGate() 성공 후에도
  // 갱신되지 않는 스냅샷(status=pending 그대로) — resolver_id/resolved_at을 못 믿으므로
  // isUndoEligible(gate,...)을 못 쓴다. 대신 "이 세션에서 내가 방금 해소했다"는 사실 자체가
  // 곧 "본인+지금"이므로, 해소 성공 시각만 로컬로 잰다(서버 재조회 0 — AC 비용 절감).
  const [resolvedAtMs, setResolvedAtMs] = useState<Record<string, number>>({});
  // story #2631 — 「보류(논의 필요)」 다이얼로그. 목록이라 한 번에 하나만 연다(대상 id 하나로 충분).
  const [discussTargetId, setDiscussTargetId] = useState<string | null>(null);
  const [discussSubmitting, setDiscussSubmitting] = useState(false);
  const [discussError, setDiscussError] = useState<string | null>(null);
  // story 22affaf2 — 고위험 인라인 서명 모달. 목록이라 한 번에 하나만 연다(대상 id 하나로
  // 충분, discussTargetId와 동형). resolving/error는 resolvingIds/gateErrors를 그대로
  // 공유한다(별도 병렬 state를 새로 만들지 않는다 — 이 컴포넌트 전체가 이미 id 키로
  // 추적하는 관례를 그대로 따른다).
  const [signatureTargetId, setSignatureTargetId] = useState<string | null>(null);
  const signatureGate = signatureTargetId
    ? (items.find((it) => !isHitl(it) && it.id === signatureTargetId) as GateItem | undefined)
    : undefined;

  // story #3113(실사고·선생님 2026-08-26) — 결정 게이트(agent_decision_request)는 이 큐에서
  // 원탭 승인 전에 question/assumption/options 전문을 읽고 안을 골라야 한다. 접기/펼치기는
  // 카드마다 독립(id 키 Set, 다른 상태 추적과 동형). 선택안은 승인 시 note에 실려 영구
  // 기록(resolution_note)된다 — BE 신규 필드 없이 기존 자유텍스트 note로 충분(AC3).
  // 4909 (선생님 «내용을 열 수가 없어 보지도 못하고 승인» · PO 11-13): a decision request WITH options opens EXPANDED in the detail column (the question · assumption · options are in front of the person before any approval — that is what the fold of 3113 was for), and
  // the fold stays as it was: this set holds the requests whose state the person TOGGLED away from that start (expanded → folded; a request without options starts folded and toggles open). Approve still waits for a chosen option.
  const [toggledDecisionIds, setToggledDecisionIds] = useState<Set<string>>(new Set());
  const [selectedOptionByGateId, setSelectedOptionByGateId] = useState<Record<string, string>>({});
  // 4909 (라) — 서명 창으로 승인해도 «어느 안이었는지»가 메모에 남는다. 한 번에 승인 길은 선택안을 note에 싣는데(위 primaryOnClick) 서명 창 길(고위험 결정 게이트)은
  // 사유만 실어 고른 안이 어디에도 기록되지 않았다. 안이 있는 결정 게이트면 «선택: …» 줄 + 사유 줄. (반려는 «요청 자체를 반려»라 안을 싣지 않는다 — 한 번에 길과 같은 규칙.)
  const signatureSelectedOption = signatureGate && isDecisionGate(signatureGate) && (deriveDecisionFacts(signatureGate)?.options.length ?? 0) > 0
    ? selectedOptionByGateId[signatureGate.id]
    : undefined;

  // story 4909 (UI-R1 AC3) — the queue as a «list + detail» screen: which row the detail shows, and (narrow) whether its sheet is up.
  // The rows are the same items as before, in two sections — what needs a hand (decisions · approvals · signatures · HITL) and what is on hold. Nothing is picked for the person but a ROW:
  // an option is never chosen in advance (the detail opens «not chosen yet» and approve stays off until the person chooses).
  const wide = useListDetailWide();
  const [sheetOpen, setSheetOpen] = useState(false);
  // an approvals list that could not be read in full is never drawn partly (one leg may have answered): the old screen hid it behind the error, and so does this one — the requests below do not depend on it
  const approvals = loadFailed ? [] : items;
  const handItems = approvals.filter((it) => isHitl(it) || !isHeld(it));
  const heldItems = approvals.filter((it) => !isHitl(it) && isHeld(it));
  // 2d-2 — the «에이전트 권한 요청» section: the SAME hook the standalone group used (one reader on this screen = one SSE subscription + one 15 s clock; the old block on the inbox tab is gone).
  // The web only looks at these (the phone app answers), so a row here has no menu and deciding one never moves the detail (`advanceAfterDecided` below only walks the approvals).
  const perm = useAgentPermissionRequests();
  // story 4972 (push landing): a permission-request notice opens `/inbox?tab=gates&request=<id>` — that request's card is picked (and, narrow, its sheet is up) ONCE the list has it; a request the list does not have after the first read (ended ·
  // not this person's) is one line above the list instead of a sheet. Handled once per id: the person's own picks afterwards are never taken back.
  const wantedId = useSearchParams()?.get('request') ?? null;
  // «the person moved» (any pick through `select` below): from then on this notice's landing never takes a pick back; a NEW notice (another `request`) is a new intent and lands again
  const personMoved = useRef(false);
  const landedFor = useRef<{ id: string | null; sheet: boolean }>({ id: null, sheet: false });
  const wantedRow = wantedId ? perm.shown.find((r) => r.id === wantedId) ?? null : null;
  const tPerm = useTranslations('agentPermissions');
  const permKeyOf = (r: PermissionRequest) => `perm:${r.id}`;
  // the requests take part in the pick only once the approvals have loaded: whichever read answered first must not decide the first pick (the first approval comes first whenever there is one)
  const pickable = loading ? [] : perm.shown;
  const { selectedKey, select: rawSelect } = useListSelection(
    [handItems.map((it) => ({ key: it.id })), pickable.map((r) => ({ key: permKeyOf(r) })), heldItems.map((it) => ({ key: it.id }))],
    handItems[0]?.id ?? heldItems[0]?.id ?? (pickable[0] ? permKeyOf(pickable[0]) : null) ?? null, // an approval (needing a hand, else on hold) always comes before a request
  );
  // what the person is looking at right now — read when a request finishes (it may finish after they picked another row)
  const select = (key: string) => { personMoved.current = true; rawSelect(key); };
  const selectedKeyRef = useRef<string | null>(selectedKey);
  useEffect(() => { selectedKeyRef.current = selectedKey; });
  useEffect(() => {
    if (landedFor.current.id !== wantedId) { landedFor.current = { id: wantedId, sheet: false }; personMoved.current = false; }
    if (!wantedId || loading || !wantedRow || personMoved.current) return;
    // (a list that was emptied and refilled — the approvals' retry — drops the pick: it lands again, until the person moves)
    if (selectedKey !== permKeyOf(wantedRow)) rawSelect(permKeyOf(wantedRow));
    if (!wide && !landedFor.current.sheet) { landedFor.current.sheet = true; setSheetOpen(true); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantedId, loading, wantedRow?.id, selectedKey]);
  const requestGone = wantedId !== null && !loading && perm.loaded && wantedRow === null;
  const goneLine = requestGone ? <p className="mb-3 text-sm text-muted-foreground" data-testid="permission-request-gone">{tPerm('requestGone')}</p> : null;
  // a request was decided here: if its detail is on screen, the detail moves to the NEXT request of the same section that is still undecided (the decided row stays in the list, marked «승인 완료» / «반려됨»,
  // and can be picked again for the undo line). Nothing to move to → the detail stays.
  const sectionsRef = useRef({ hand: handItems, held: heldItems });
  useEffect(() => { sectionsRef.current = { hand: handItems, held: heldItems }; });
  const advanceAfterDecided = (id: string) => {
    if (selectedKeyRef.current !== id) return;
    // the sections and the decided set as they are NOW (not as they were when the request was sent) — a request that finished a moment ago is not a «next» one
    const { hand, held } = sectionsRef.current;
    const section = hand.some((it) => it.id === id) ? hand : held;
    const next = selectNextAfterLeft(section.filter((it) => it.id === id || !resolvedRef.current[it.id]).map((it) => ({ key: it.id })), id);
    if (next !== null && next !== id) select(next);
  };
  const toggleDecisionExpanded = (id: string) => {
    setToggledDecisionIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const discuss = async (id: string, reason: string): Promise<boolean> => {
    setDiscussSubmitting(true);
    setDiscussError(null);
    try {
      const res = await fetch(`/api/gates/${id}/discuss`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason }),
      });
      if (res.ok) { setDiscussTargetId(null); return true; }
      const body = await res.json().catch(() => null) as { error?: { message?: string } } | null;
      setDiscussError(body?.error?.message ?? t('gateTransitionErrorGeneric'));
      return false;
    } catch {
      // story #2631 — PO 리뷰(PR#3068) 지적: try/finally뿐이면 네트워크 실패 시 무표시+
      // unhandled rejection. 챗 카드(approval-request-card.tsx)와 패리티.
      setDiscussError(t('gateTransitionErrorGeneric'));
      return false;
    } finally {
      setDiscussSubmitting(false);
    }
  };

  // story #2631 — 오클릭 정정 성공 시 로컬 「해소됨」 상태를 지워 다시 액션 가능한(pending)
  // 카드로 되돌린다 — 목록 자체는 애초에 resolveGate()가 items에서 안 지웠으므로(hitl과
  // 다른 결정, 위 주석) 재조회 없이 그 자리서 되살릴 수 있다.
  const undoGate = (id: string) => {
    setResolvedGates((prev) => { const next = { ...prev }; delete next[id]; return next; });
    setResolvedAtMs((prev) => { const next = { ...prev }; delete next[id]; return next; });
  };

  // story #3521(유나 §22-2, PO 確定 2026-09-05) — 「다시 시도」 버튼이 재사용할 수 있게
  // 마운트 로드를 함수로 뺀다. loading은 여전히 finally에서 해소(feedback-loading-finally
  // 하우스룰) — fetchGates가 이제 Promise.allSettled라 원리적으로 안 던지지만, 방어선은
  // 유지한다.
  const loadGates = useCallback(() => {
    let cancelled = false;
    setLoading(true);
    setLoadFailed(false);
    void fetchGates(prefetchScopeRef.current)
      .then((result) => {
        if (cancelled) return;
        setItems(result.items);
        setLoadFailed(result.pendingFailed || result.heldFailed);
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => loadGates(), [loadGates]);

  // story #2985 AC2(PO 계약 확定 2026-08-24) — 다른 승인자가 큐에 있는 게이트를 먼저
  // 해소하면, 이 화면도 새로고침 없이 갱신된다. resolveGate()가 본인 해소 시 이미 쓰는
  // resolvedGates 오버레이를 그대로 재사용(신규 렌더 분기 0) — resolvedAtMs는 일부러
  // 안 채운다(그건 "이 세션에서 내가 방금 해소했다"는 undo 자격 신호라 남이 해소한 건에는
  // undo 버튼이 뜨면 안 된다, 위 resolvedAtMs 주석 참조). BE 계약은 approval-request-
  // card.tsx/gates/[id]/page.tsx와 동일(notify_gate_card_recipients_resolved, 신규 배관 0).
  // ⚠️items를 deps에 넣지 않는다(items.some(...) 멤버십 가드는 fetchGates 완료 前 빈
  // 배열을 캡처한 stale effect가 재구독으로 안 씻겨나가는 함정이 있다). 대신 무조건 기록 —
  // items에 없는 gate_id가 들어와도 그 키는 그냥 안 쓰일 뿐(렌더는 items.map()이 도는
  // 항목만 resolvedGates[gate.id]를 읽는다).
  //
  // story #3069(P1, 2026-08-25 PO 실측·디디 그라운딩) — 이 세 이벤트를 예전엔
  // `useSseMultiplexerContext()`가 준 mux에 직접 `mux.subscribe(...)`로만 걸었다. mux는
  // (그 시절 피처플래그 off이거나) 이 컴포넌트 마운트 시점에 미연결이면 null을
  // 주고, 그 경우 `if (!mux) return;`으로 조용히 no-op — 즉 폴백 경로가 아예 없어 세 이벤트
  // 전부가 페이지 전체에서 리스너 자체를 잃었다(BE는 정상 발화·delivered 마킹했는데도 화면
  // 카드는 0건, 실사고 재현). `use-chat-sse.ts`/`use-sse-notifications.ts`(원 3훅)는 이미
  // mux 없으면 자체 독립 EventSource로 폴백하는 설계라 그 사이드에선 안 죽었다 — 이 컴포넌트만
  // 그 불변식(мux 유무 무관 항상 최소 1곳에서 리스닝)을 안 지켰던 것.
  // 처방: 새 EventSource를 직접 열지 않고(발명 0) `useSseNotifications`의 `extraEventNames`
  // 경로를 재사용한다 — 그 훅이 mux에 이름별로 구독하므로 이 컴포넌트는 mux 존재 여부를 더 이상 알 필요가 없다(그 훅의 dedup · 재연결 · 커서 승격은
  // mux가 맡는다). story #4698 — 훅의 독립 폴백 EventSource는 지웠다: mux 無(Provider 밖)는 스트림 없음이고, 스트림은 RealtimeProvider 하나뿐이다.
  const handleGateEvent = useCallback((eventName: string, data: unknown) => {
    if (typeof data !== 'object' || data === null) return;
    const payload = data as { gate_id?: string; status?: 'approved' | 'rejected' };
    if (!payload.gate_id) return;

    if (eventName === 'conversation.gate_resolved') {
      if (!payload.status) return;
      setResolvedGates((prev) => ({ ...prev, [payload.gate_id!]: payload.status! }));
      return;
    }

    if (eventName === 'conversation.gate_delegated') {
      // story #3001(위임) — 이 큐는 assigned_to_me=true로 이미 스코프돼 있다. 지정자가
      // 위임으로 밀려나면 그 게이트는 더 이상 "내 할 일"이 아니므로(재조회하면 안 옴), 목록
      // 에서 바로 제거한다 — gate_resolved(완료 오버레이 유지)와 다르게 여긴 실제 삭제가
      // 재조회 결과와 정확히 일치한다.
      setItems((prev) => prev.filter((it) => it.id !== payload.gate_id));
      return;
    }

    if (eventName === 'conversation.gate_created') {
      // story #3044(PO 실사고 표본②, 2026-08-25) — fetchGates()는 마운트 1회뿐이고 위 두
      // SSE는 기존 항목의 상태 변화만 다뤄, "새 게이트가 생겼다"를 알리는 신호가 없었다
      // (이미 열어둔 탭에 새 게이트가 생기면 하드 리로드 전까진 영원히 안 뜸 — gate
      // 2a14c177 실사고). BE가 notify_gate_created_to_recipients(approval_delivery.py)로
      // 심는 conversation.gate_created를 구독 — payload는 gate_id뿐이라(다른 두 이벤트와
      // 동형, 최소 payload 관례) 단건 GET으로 채워 prepend한다. 이미 목록에 있으면(레이스
      // — fetchGates()가 방금 같은 걸 받아왔거나 중복 이벤트) 지어내지 않고 skip.
      void (async () => {
        try {
          if (!payload.gate_id) return;
          const result = await fetchGateById<GateItem>(payload.gate_id); // story #4253 — 공용(날 GateResponse)
          if (result.kind !== 'ok') return;
          const gate = result.gate;
          setItems((prev) => (prev.some((it) => it.id === gate.id) ? prev : [gate, ...prev]));
        } catch { /* fetch 실패 — 무시(다음 하드 리로드가 흡수) */ }
      })();
    }
  }, []);

  useSseNotifications({
    extraEventNames: ['conversation.gate_resolved', 'conversation.gate_delegated', 'conversation.gate_created'],
    onExtraEvent: handleGateEvent,
  });

  // story #2054 AC3: HitlRequest는 상세 페이지가 없어 이 큐 안에서 바로 승인/반려한다 —
  // 승인 후 원래 작업(report-done)이 통과하는지는 사용자 왕복(재시도)으로 확認된다.
  const resolveHitl = async (id: string, status: 'approved' | 'rejected') => {
    setResolvingIds((prev) => new Set(prev).add(id));
    setGateErrors((prev) => { const next = { ...prev }; delete next[id]; return next; });
    try {
      const res = await fetch(`/api/v1/hitl-requests/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildHitlDecisionBody({ status })),
      });
      if (res.ok) setItems((prev) => prev.filter((it) => it.id !== id));
      // 4909 (다) — 실패(비정상 응답 · 네트워크 예외)가 화면에 아무 말 없이 지나가던 것: 카드에 «처리하지 못했어요» 한 줄을 남기고 카드는 그대로 둔다(다시 누를 수 있게).
      else setGateErrors((prev) => ({ ...prev, [id]: t('gateTransitionErrorGeneric') }));
    } catch {
      setGateErrors((prev) => ({ ...prev, [id]: t('gateTransitionErrorGeneric') }));
    } finally {
      setResolvingIds((prev) => { const next = new Set(prev); next.delete(id); return next; });
    }
  };

  // story #4190 — 409 gate_draft_changed 뒤 그 행 하나만 최신으로 바꾼다(목록 전체 재조회 없이 — 다른 행의 오류·완료
  // 표시를 보존).
  const refetchGateRow = async (id: string) => {
    const result = await fetchGateById<GateItem>(id); // story #4253 — 공용(날 GateResponse)
    if (result.kind !== 'ok') return;
    const fresh = result.gate;
    setItems((prev) => prev.map((it) => (it.id === id && !isHitl(it) ? { ...it, ...fresh } : it)));
  };

  // story #1961(P2-S5) — 저위험 gate 원탭 승인/반려, gates/[id]/page.tsx의 transition()과
  // 동일 엔드포인트·body. story 22affaf2 — 고위험 서명 플로우(GateSignatureApproval)도
  // 이제 이 함수를 그대로 쓴다(note=서명 사유) — 별도 함수를 새로 짓지 않는다(canonical
  // 상세의 transition()과 body shape을 1:1로 맞춘 이유이기도 함).
  const resolveGate = async (id: string, status: 'approved' | 'rejected', note: string | null = null, evidenceViewed?: boolean): Promise<boolean | void> => {
    setResolvingIds((prev) => new Set(prev).add(id));
    setGateErrors((prev) => { const next = { ...prev }; delete next[id]; return next; });
    try {
      // story #2975 회귀 자체발견(#2982 작업 중) — 이 큐의 인라인 승인(원탭·서명모달 둘 다
      // 이 함수 하나를 공유)이 reviewed_head_sha를 전혀 안 보냈다. gates/[id]/page.tsx만
      // #2975에서 고쳐졌고 이 큐는 빠져 있어, #3410 착지 後 known SHA가 있는 merge 게이트를
      // 이 큐에서 승인하면 항상 409(gate_head_changed)로 거부되는 라이브 회귀였다 — items[]
      // 에서 찾아 동일 계약으로 채운다.
      const g = items.find((it) => it.id === id && !isHitl(it)) as GateItem | undefined;
      const res = await fetch(`/api/gates/${id}/transition`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // story #2027 AC2 — gates/[id]/page.tsx와 동일 계약(evidence_viewed는 고위험 서명
        // 플로우 onApprove에서만 true로 실린다, 아래 GateSignatureApproval 배선 참조).
        // story #4190 — 레시피 발행 게이트면 서명 모달의 초안 카드가 그린 (draft_id, version)도 같이(없으면 키 없음).
        body: JSON.stringify(buildGateTransitionBody({
          status, note, evidenceViewed, reviewedHeadSha: g?.github_check_run_sha ?? null,
          reviewedDraft: g ? reviewedDraftOf(g) : null,
        })),
      });
      if (res.ok) {
        setResolvedGates((prev) => ({ ...prev, [id]: status }));
        setResolvedAtMs((prev) => ({ ...prev, [id]: Date.now() }));
        advanceAfterDecided(id);
        // story 22affaf2 — 서명 모달을 거친 성공이면 그 자리서 닫는다(다른 gate의 모달을
        // 잘못 닫지 않도록 대상 id 일치 확認).
        setSignatureTargetId((cur) => (cur === id ? null : cur));
        return true;  // story #4370 — 서명 사유 초안을 지우는 신호(finally는 그대로 돈다)
      } else {
        const body = await res.json().catch(() => null) as { error?: { message?: string; code?: string; current_status?: string } } | null;
        const code = body?.error?.code;
        const errorKind = classifyGateTransitionErrorCode(code);
        // story #2975·#2982(PO 확定) — code 부착 거부는 raw BE 문구(한국어 평문·i18n 안 됨)
        // 대신 사람 문구로. gate_already_resolved는 이 시점부터 서버 진실을 아는 것이므로
        // (current_status), 재조회 없이도 즉시 「완료」 카드로 전환할 수 있다(AC1 — 죽은
        // 버튼이 다시 안 뜬다) — approved/rejected만 이 큐의 표시 슬롯이 있고, 그 외
        // (held/voided 등)는 표시할 슬롯이 없어 목록에서만 제거(클릭-스루로 상세에서 확認).
        if (errorKind === 'already_resolved') {
          const cur = body?.error?.current_status;
          if (cur === 'approved' || cur === 'rejected') {
            setResolvedGates((prev) => ({ ...prev, [id]: cur }));
          } else {
            setItems((prev) => prev.filter((it) => it.id !== id));
          }
          setSignatureTargetId((c) => (c === id ? null : c));
        }
        const reason = errorKind === 'head_changed' ? t('gateHeadChangedError')
          : errorKind === 'draft_changed' ? t('gateDraftChangedError')
          : errorKind === 'already_resolved' ? t('gateAlreadyResolvedError')
          : (body?.error?.message ?? t('gateTransitionErrorGeneric'));
        setGateErrors((prev) => ({ ...prev, [id]: reason }));
        // story #4190(유나 자리별 동작) — 그 행을 재조회해 서명 모달의 초안 카드를 최신 버전으로(모달은 열린 채 — 다시 보고
        // 승인). 문장은 다음 승인·반려까지 남는다(resolveGate 첫 줄이 지운다).
        if (errorKind === 'draft_changed') void refetchGateRow(id);
      }
    } catch {
      // 4909 (다) — fetch 자체가 던진 경우(네트워크)도 같은 줄: 예전엔 try/finally뿐이라 아무 말 없이 «눌렀는데 아무 일도 없는» 화면이었다(서명 창은 error prop으로 같은 문장을 보인다).
      setGateErrors((prev) => ({ ...prev, [id]: t('gateTransitionErrorGeneric') }));
    } finally {
      setResolvingIds((prev) => { const next = new Set(prev); next.delete(id); return next; });
    }
  };

  if (loading) return <>{perm.offLine}<p className="text-xs text-muted-foreground">{t('gateInboxLoading')}</p></>;

  // story #3521(유나 §22-2, PO 確定 2026-09-05) — "없음"보다 먼저 검사한다. leg가 실패했으면
  // items가 비어 있어도 그건 진짜 0건이 아니라 못 불러온 것 — 다른 문구+다시 시도.
  // 2d-2: permission requests are rows of this list too — they are still drawn when the approvals could not be read (the error block above them) or there are none (no «nothing» block over a list that has rows).
  const hasPerm = perm.shown.length > 0;
  const loadErrorBlock = (
    <div
      className="rounded-xl border border-dashed border-destructive bg-destructive-tint px-4 py-5 text-center"
      data-testid="gate-inbox-load-error"
    >
      <p className="text-sm text-foreground">{t('gateInboxLoadError')}</p>
      <Button variant="outline" size="sm" className="mt-2" onClick={loadGates}>
        {t('gateInboxRetry')}
      </Button>
    </div>
  );
  if (loadFailed && !hasPerm) return <>{perm.offLine}{goneLine}{loadErrorBlock}</>;

  if (items.length === 0 && !loadFailed && !hasPerm) {
    return (
      <>
        {perm.offLine}
        {goneLine}
        <div className="rounded-xl px-4 py-5 text-center dark:border dark:border-dashed dark:border-border dark:bg-ds-surface-sunk">
          <p className="text-sm text-muted-foreground">{t('gateInboxEmpty')}</p>
        </div>
      </>
    );
  }

  // the card of ONE request — everything the old list showed per card (kind · title · facts · options · the action buttons · the failure line · the undo line). It now lives in the detail column.
  const renderItemCard = (item: GateInboxItem, index: number) => {
        if (isHitl(item)) {
          return (
            <div key={item.id} className="flex flex-col gap-1.5 rounded-xl border border-info bg-info-tint px-4 py-3">
              <div className="flex w-full flex-wrap items-center gap-1.5">
                <Badge variant="chip">{t('hitlRequestBadge')}</Badge>
                <span className="ml-auto shrink-0 text-micro text-foreground">{formatAge(item.created_at, t)}</span>
              </div>
              <p className="text-sm text-foreground">{item.title}</p>
              <p className="line-clamp-2 text-editorial-meta text-foreground">{item.prompt}</p>
              {gateErrors[item.id] ? (
                <p
                  className="rounded-lg border border-destructive bg-destructive-tint px-2.5 py-1.5 text-editorial-meta text-foreground"
                  role="alert"
                  aria-live="assertive"
                  data-testid="hitl-resolve-error"
                >
                  {t('gateTransitionError', { reason: gateErrors[item.id] })}
                </p>
              ) : null}
              {canResolveHitl ? (
                // story #3592(§17-20 ⑧·§22-18 동형)·story #3606(잔여, 페드루 PO 確定
                // 2026-09-07) — gateApprove도 gateReject와 같은 자리(같은 map·같은
                // index)라 같은 기존 키(gateRowActionAriaLabel) 재사용으로 마감.
                <div className="mt-1 flex justify-end gap-1.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 gap-1 text-foreground hover:text-destructive hover:ring-1 hover:ring-inset hover:ring-destructive"
                    disabled={resolvingIds.has(item.id)}
                    onClick={() => void resolveHitl(item.id, 'rejected')}
                    aria-label={t('gateRowActionAriaLabel', { n: index + 1, label: t('gateReject') })}
                  >
                    <XCircle className="size-ds-icon-md" />
                    {t('gateReject')}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    // story #2607 — workflow-line-editor-section.tsx의 동일 패턴(#2590 TIER3)과
                    // 같은 결함: rest는 투명 배경이라 text-success 그대로 통과하지만, hover만
                    // bg-success-tint(계열색 10~12% 알파)가 붙어 대비 미달. hover 글자만
                    // text-foreground로(#2420 규칙) — 그 fix를 놓친 자리였다.
                    className="h-7 gap-1 text-success hover:bg-success-tint hover:text-foreground"
                    disabled={resolvingIds.has(item.id)}
                    onClick={() => void resolveHitl(item.id, 'approved')}
                    aria-label={t('gateRowActionAriaLabel', { n: index + 1, label: t('gateApprove') })}
                  >
                    <CheckCircle className="size-ds-icon-md" />
                    {t('gateApprove')}
                  </Button>
                </div>
              ) : (
                <p className="mt-1 text-right text-editorial-meta text-foreground">{t('gateReadonlyNotAuthorized')}</p>
              )}
            </div>
          );
        }

        const gate = item;
        const held = isHeld(gate);
        const orgName = orgMemberships.find((o) => o.orgId === gate.org_id)?.orgName;
        const resolved = resolvedGates[gate.id];
        const inlineResolvable = !resolved && canInlineResolve(gate);
        const diffFacts = deriveDiffFacts(gate);
        // story #3113(실사고·선생님 2026-08-26) — agent_decision_request는 work_item_summary가
        // 항상 null이라 title 자리가 해시로만 채워졌다. question이 있으면 그걸 1행 요지로
        // 쓰고(AC1), 해시는 아래 보조 캡션으로 강등(#3038 AC1과 동형 패턴).
        const decisionFacts = isDecisionGate(gate) ? deriveDecisionFacts(gate) : null;
        const decisionExpanded = ((decisionFacts?.options.length ?? 0) > 0) !== toggledDecisionIds.has(gate.id); // starts expanded when it has options (see toggledDecisionIds)
        const gateBody = (
          <>
            <div className="flex w-full flex-wrap items-center gap-1.5">
              {/* story #3565(유나 §17-24 전수, 페드루 PO 確定 2026-09-06) — gate_type
                  원시값(예: "external_publish")을 그대로 찍던 것을 사람 낱말로.
                  미등재 값은 일반 「게이트」로(원시 snake_case 노출 경로 0). */}
              <Badge variant="chip">{gateTypeLabel(tDashboard, gate.gate_type)}</Badge>
              {held ? (
                <Badge variant="secondary">{t('heldBadge')}</Badge>
              ) : null}
              <span className="ml-auto shrink-0 text-micro text-muted-foreground">{formatAge(gate.created_at, t)}</span>
            </div>
            {/* PO 실측(390px, 2026-08-16) — items-start 부모(flex-col)에서 truncate는 자기
                content 폭까지 shrink-to-fit돼 ellipsis가 걸릴 폭 기준 자체가 없다(카드
                우변에서 그냥 잘림). w-full로 폭을 부모 카드 전체로 고정해야 truncate가 실제로
                동작한다. decisionFacts.question은 문장형이라 1행 truncate 대신 line-clamp-2
                (짧은 제목류와 다른 콘텐츠 성격 — 잘림보다 2행 노출이 "요지"에 더 가깝다). */}
            <p
              className={decisionFacts ? 'w-full text-sm text-foreground line-clamp-2' : 'w-full truncate text-sm text-foreground'}
              title={decisionFacts?.question ?? gate.work_item_summary?.title ?? `#${gate.work_item_id.slice(0, 8)}`}
            >
              {decisionFacts?.question ?? gate.work_item_summary?.title ?? `#${gate.work_item_id.slice(0, 8)}`}
            </p>
            {decisionFacts ? (
              <p className="text-editorial-meta text-muted-foreground">#{gate.work_item_id.slice(0, 8)}</p>
            ) : null}
            {/* story #3806(Phase3·3-2 PR5, 유나 §절 §1 「결재 카드 봉인 5필드」 — 정정2,
                페드루 PO 리뷰 2026-09-11 13:00Z 실측) — 이 큐 카드 자체가 「결재 카드」다.
                상세 페이지(GateEvidence)에만 있던 봉인 표시를 여기에도 낸다(같은 포맷터
                재사용, 새 표시 로직 0). ads_boost가 아닌 gate_type은 sealed_ads_budget_
                minor가 항상 null이라 이 블록이 안 그려진다. */}
            {gate.gate_type === 'ads_boost' && gate.sealed_ads_budget_minor != null ? (
              <p className="text-editorial-meta text-muted-foreground" data-testid="inbox-ads-boost-sealed">
                {gate.sealed_ads_currency
                  ? formatMinorCurrency(gate.sealed_ads_budget_minor, gate.sealed_ads_currency as GenerationBudgetCurrency, locale, tContent)
                  : gate.sealed_ads_budget_minor}
                {gate.sealed_ads_starts_at && gate.sealed_ads_ends_at ? (
                  <>
                    {' · '}
                    {formatScheduledAt(gate.sealed_ads_starts_at, teamTz, displayTimezone).display}
                    {' ~ '}
                    {formatScheduledAt(gate.sealed_ads_ends_at, teamTz, displayTimezone).display}
                  </>
                ) : null}
                {gate.sealed_ads_objective ? ` · ${adsBoostObjectiveLabel(gate.sealed_ads_objective, tContent)}` : ''}
              </p>
            ) : null}
            {/* story #3038 AC4(페드루 전언, PO #3188 오서명 실사고) — 같은 work_item(스토리)의
                merge 게이트가 여러 개(PR마다 1개, story #2893)면 제목만으론 동명 2장이 된다.
                pr_number·head SHA는 이미 GateResponse에 있었지만(from_attributes 자동 채움)
                카드가 안 그려 판별자가 못 됐다 — 이 게이트 자신의 고유 식별을 1행에 표기. */}
            {gate.pr_number ? (
              <p className="text-editorial-meta font-medium text-muted-foreground">
                PR #{gate.pr_number}
                {gate.github_check_run_sha ? ` · ${gate.github_check_run_sha.slice(0, 7)}` : ''}
              </p>
            ) : null}
            {/* story #4082([E-RECIPE-1] 진행 위치 표시) AC2 — recipe_gate_hooks.py::
                maybe_create_stage_gate가 denorm한 neutral_facts.stage(+stage_role). 레시피
                게이트가 아니면(stage 키 자체가 없으면) 이 블록은 안 그려진다 — 비레시피
                게이트 회귀 0(신규 필드 읽기만, 없는 값은 없다고). 유나 design CHANGES —
                raw slug 대신 recipe-stage-label.ts/stage-role.ts SSOT(recipe-detail-view.tsx
                와 동일 낱말표). */}
            {typeof gate.neutral_facts?.stage === 'string' ? (
              <p className="text-editorial-meta text-muted-foreground">
                {t('gateStageLabel')}: {recipeStageLabel(gate.neutral_facts.stage, tOrg)}
                {typeof gate.neutral_facts.stage_role === 'string' ? ` (${stageRoleLabel(gate.neutral_facts.stage_role, tOrg)})` : ''}
              </p>
            ) : null}
            {orgName ? <p className="text-editorial-meta text-muted-foreground">{orgName}</p> : null}
            {diffFacts ? (
              <p className="text-editorial-meta text-muted-foreground">
                {t('diffFactsFileCount', { count: diffFacts.fileCount })}
                {diffFacts.touchesMigration ? ` · ${t('diffFactsMigrationTouch')}` : ''}
              </p>
            ) : null}
          </>
        );

        // story #3113(AC2) — 「읽지 않고는 승인 버튼이 정보 없이 눌리는」 실사고 처방.
        // gateBody는 두 사이트(resolved 카드·inlineResolvable 카드)에서 <button onClick=
        // {router.push}>{gateBody}</button>로 감싸져 렌더된다 — 그 안에 펼치기 버튼·라디오
        // input을 넣으면 버튼 안에 버튼(invalid HTML, 클릭 버블링도 깨짐)이 된다. 그래서
        // 이 블록은 gateBody 밖, inlineResolvable 카드에서만(아래 렌더) 그 버튼의 형제로
        // 얹는다 — resolved/click-through 경로는 title 1행(question)+hash 캡션으로 이미
        // AC1을 만족하고, 전문은 /gates/{id} 상세(이 스토리에서 함께 갱신)로 확認 가능하다.
        const decisionExpandSection = decisionFacts ? (
          <div className="w-full">
            <button
              type="button"
              onClick={() => toggleDecisionExpanded(gate.id)} aria-expanded={decisionExpanded}
              className="mt-1 flex items-center gap-1 text-ds-small font-medium text-ds-action hover:underline"
            >
              {decisionExpanded ? <ChevronUp className="size-ds-icon-sm" /> : <ChevronDown className="size-ds-icon-sm" />}
              {t(decisionExpanded ? 'decisionCollapse' : 'decisionExpand')}
            </button>
            {decisionExpanded ? (
              <div className="mt-1.5 space-y-2 rounded-ds-control border border-ds-line p-2.5">
                <p className="text-ds-small whitespace-pre-wrap text-ds-ink">{decisionFacts.question}</p>
                {decisionFacts.assumption ? (
                  <p className="text-ds-small whitespace-pre-wrap text-ds-ink-2">
                    <span className="font-medium text-ds-ink">{t('decisionAssumptionLabel')}</span> {decisionFacts.assumption}
                  </p>
                ) : null}
                {decisionFacts.options.length > 0 ? (
                  <div className="space-y-1">
                    <p id={`decision-options-label-${gate.id}`} className="text-ds-small font-medium text-ds-ink">{t('decisionOptionsLabel')}</p>
                    <RadioGroup
                      aria-labelledby={`decision-options-label-${gate.id}`}
                      name={`decision-option-${gate.id}`}
                      value={selectedOptionByGateId[gate.id] ?? null}
                      onValueChange={(value) => setSelectedOptionByGateId((prev) => ({ ...prev, [gate.id]: String(value) }))}
                      className="gap-1"
                    >
                      {decisionFacts.options.map((option) => (
                        <Radio key={option} value={option} label={option} />
                      ))}
                    </RadioGroup>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null;

        // story 22affaf2 — canInlineResolve(can_approve && needsAction && !held)를 만족하는
        // 항목만 이 2단 구조(제목=상세 이동 버튼 + 그 아래 승인/거절/보류 행)로 렌더한다 —
        // 이제 위험도와 무관(구 #1961 AC "고위험 인라인 0"은 이 스토리로 뒤집혔다, 위
        // canInlineResolve 주석 참조). 그 외(unknown 미배선·held·권한없음·이미 인라인
        // 처리됨)만 기존 그대로 «행 전체가 상세로 가는 단일 버튼».
        if (!inlineResolvable) {
          if (resolved) {
            return (
              <div key={gate.id} className="rounded-ds-control border border-ds-line bg-ds-surface px-4 py-3">
                <button
                  type="button"
                  onClick={() => router.push(gateHref(gate))}
                  className="flex w-full flex-col items-start gap-1 text-left"
                >
                  {gateBody}
                </button>
                <div className="mt-2 flex items-center justify-between gap-2 border-t border-border pt-2">
                  {/* 유나 design:changes(2026-08-10) — 승인 텍스트 text-success on bg-card(흰)는
                      light AA 미달(text-xs). 의미는 아이콘 색으로 전하고, 글자는 항상
                      text-foreground(반려는 원래 muted-foreground로 AA 통과·그대로 유지). */}
                  <span className="flex items-center gap-1 text-xs font-medium">
                    {resolved === 'approved' ? (
                      <CheckCircle className="size-ds-icon-sm text-success" />
                    ) : (
                      <XCircle className="size-ds-icon-sm text-muted-foreground" />
                    )}
                    <span className={resolved === 'approved' ? 'text-foreground' : 'text-muted-foreground'}>
                      {t(resolved === 'approved' ? 'queueResolvedApproved' : 'queueResolvedRejected')}
                    </span>
                  </span>
                  <Link href={gateHref(gate)} className="text-xs font-medium text-primary hover:underline">
                    {t('queueViewRecord')}
                  </Link>
                </div>
                {/* story #2631 — 오클릭 정정(방금 본인이 이 세션에서 해소한 게이트, 5분 창).
                    story 22affaf2(유나 design⑤) — 남은 시간 힌트를 버튼 옆에 subtle하게
                    곁들인다(안전망 인지 자체가 오발 방지의 일부). */}
                {resolvedAtMs[gate.id] && Date.now() - resolvedAtMs[gate.id]! < UNDO_WINDOW_MS ? (
                  <div className="mt-2 flex items-center justify-end gap-2">
                    <span className="text-editorial-meta text-muted-foreground">{formatUndoRemaining(resolvedAtMs[gate.id]!, t)}</span>
                    <GateUndoButton gateId={gate.id} onUndone={() => undoGate(gate.id)} />
                  </div>
                ) : null}
              </div>
            );
          }
          // story #2926(P0-F F3, 유나 확定①) — 「밀도는 항목의 액션 무게를 따른다」. 이
          // 항목(inlineResolvable=false·미해소 — held/무권한/unknown 등 클릭-스루만 가능)은
          // 경량이라 ProofCapsule density="row"로 셸만 교체한다. 3버튼 인라인 결재 카드·
          // resolved 카드는 2923(결재함 완전목록 overflow=card로 정식화될 표면)이 다룰
          // 영역이라 F3 스코프에서 명시적으로 뺐다(선점 금지).
          //
          // ⛔정보 축소 고지 — InlineRow는 risk/gate_type 배지·org 컨텍스트를 담을 슬롯이
          // 없다(row 밀도 자체의 기존 한계, Attention Queue 원안 문서에 이미 "위험도 표시는
          // row에서 생략 가능"으로 명시돼 있던 것 그대로 — F3이 새로 만든 제약이 아니다).
          // claim(제목)+state(pending=결재 대기·held=보류)+age(duration)만 남는다.
          //
          // story #2926(잔여 fast-follow, 카디르 F2 QA LOW①·②) — stateLabel 문구는
          // deriveGateProofState()의 통일 키(gateStatusPending/Held)로 F1/F2와 맞춘다.
          // proofState는 의도적으로 amber 고정 유지(F1/F2와 다름) — 이 분기는 !resolved만
          // 타므로 여기 오는 gate.status는 실질 pending/held뿐이고, held도 "아직 조치 대기"
          // 의미라 이 큐에서는 amber가 맞다(F1/F2가 held를 종결취급=red로 보는 것과 다른
          // 문맥 — 색은 갈리지만 문구는 같은 개념이라 통일한다).
          return (
            <button
              key={gate.id}
              type="button"
              onClick={() => router.push(gateHref(gate))}
              className="block w-full text-left"
            >
              <ProofCapsule
                density="row"
                proofState={'amber' as ProofState}
                stateLabel={held ? t('gateStatusHeld') : t('gateStatusPending')}
                claim={gateRowClaimLabel(gate)}
                duration={formatAge(gate.created_at, t)}
              />
            </button>
          );
        }

        // story 22affaf2(유나 design①③) — 저위험 원탭·고위험 서명모달 둘 다 이 하나의 카드
        // chrome을 쓴다(분기는 primary 라벨+onClick만 — 새 카드 컴포넌트를 만들지 않는다).
        // isSigFlow===true면 [승인하고 서명]/[변경 요청] 둘 다 서명 모달을 여는 것으로
        // 통일한다(canonical 상세와 동형 — GateSignatureApproval 화면 하나가 승인/거절
        // 둘 다 담당, canSign이 서명 생략을 막는다). 저위험은 기존처럼 즉시 transition.
        const isSigFlow = usesSignatureFlow(deriveRiskLevel(gate));
        // story #3113(AC3) — options가 있는 결정 게이트는 안을 고르기 전엔 승인 버튼이
        // 안 눌린다(정보 없이 눌리는 구조 자체를 버튼 단에서 막는다). 거절은 "이 결정 요청
        // 자체를 반려"라는 뜻이라 안 선택을 요구하지 않는다.
        const requiresOptionChoice = decisionFacts !== null && decisionFacts.options.length > 0;
        const selectedOption = selectedOptionByGateId[gate.id];
        // story #3369(§3-1-2-1, 페드루 PO 2026-09-03 06:56Z) — reapproval_required=true는
        // 작성자가 재상신하기 전까지 승인 자체가 서버에서 409 SITE_POST_RESUBMIT_REQUIRED로
        // 막힌다(gates.py). "할 일 없는 카드"를 "할 일 있는 카드"처럼 두지 않는다 — 승인·반려
        // 둘 다 비활성.
        const isResubmitWaiting = gate.reapproval_required === true;
        const disabled = resolvingIds.has(gate.id) || isResubmitWaiting;
        // story #3813(Phase3·3-4 PR4, 페드루 PO CHANGES 2026-09-12) — 같은 판별을
        // gates/[id]/page.tsx·gate-signature-approval.tsx와 공유(newsletter-gate-
        // approve-label.ts 한 곳).
        // story #4190(유나 «본 버전 대조» 3) — 레시피 발행 게이트의 저위험 원탭은 승인하지 않고 초안 카드가 있는 서명 모달을
        // 연다 — 이름도 «초안 보고 승인»(누르면 승인된다는 약속과 동작이 갈리지 않게).
        const opensDraftReview = !isSigFlow && isRecipePublishGate(gate);
        const primaryLabel = isSigFlow ? t(sigApproveAndSignLabelKey(gate))
          : opensDraftReview ? t('gateReviewDraftToApprove') : t(gateApproveLabelKey(gate));
        const primaryOnClick = () => {
          if (isSigFlow || opensDraftReview) setSignatureTargetId(gate.id);
          // story #3113(AC3) — 선택안을 note에 실어 resolution_note로 영구 기록한다(BE 신규
          // 필드 없이 기존 자유텍스트 필드 재사용 — 결과 조회 시 "어느 안"이었는지 그대로 읽힌다).
          else void resolveGate(gate.id, 'approved', requiresOptionChoice ? t('decisionSelectedNote', { option: selectedOption }) : null);
        };
        // story #3334(선생님 실사용 4바퀴 T1' 적출) — 반려(변경 요청)는 이제 gate_type/위험도
        // 무관 사유 필수(서버 422, gates.py transition_gate_endpoint). 예전엔 저위험 게이트만
        // 이 else 분기로 사유 없이 즉시 반려됐다 — 그 즉시제출 경로를 없애고 반려는 항상 이미
        // 있는 서명 다이얼로그(GateSignatureApproval, 사유 textarea 보유)로 통일한다. 승인은
        // 기존처럼 저위험 원탭 그대로(primaryOnClick, 변경 없음 — 이 스토리는 반려 축만 다룬다).
        const rejectOnClick = () => setSignatureTargetId(gate.id);

        return (
          <div key={gate.id} className="rounded-ds-control border border-ds-line bg-ds-surface px-4 py-3">
            <button
              type="button"
              onClick={() => router.push(gateHref(gate))}
              className="flex w-full flex-col items-start gap-1 text-left"
            >
              {gateBody}
            </button>
            {decisionExpandSection}
            {isResubmitWaiting ? (
              // §3-1-2-1 — 판정이 아니라 관측(§3-2와 같은 원칙): 작성자가 손볼 차례라는
              // 사실만 전달하고, 승인/반려 버튼은 아래에서 비활성으로 그 사실을 강제한다.
              // story #3806(정정3, 페드루 PO 리뷰 2026-09-11 13:00Z) — 「작성자가 본문을
              // 수정해...」는 글 게이트(doc/content) 전용 문장이다. ads_boost는 본문이
              // 아니라 예산·기간이 바뀌는 축이라 §1 원문 그대로 별도 문장을 쓴다.
              <p className="mt-2 rounded-lg dark:bg-ds-surface-sunk px-2.5 py-1.5 text-editorial-meta text-muted-foreground">
                {gate.gate_type === 'ads_boost' ? t('adsBoostReapprovalWaiting') : t('gateReapprovalResubmitWaiting')}
              </p>
            ) : null}
            {gateErrors[gate.id] ? (
              <p
                className="mt-2 rounded-lg border border-destructive bg-destructive-tint px-2.5 py-1.5 text-editorial-meta text-foreground"
                role="alert"
                aria-live="assertive"
              >
                {t('gateTransitionError', { reason: gateErrors[gate.id] })}
              </p>
            ) : null}
            {/* story 22affaf2(유나 design①) — 모바일(≤390px) 2단 스택: 행1=primary 전폭,
                행2=변경요청+보류 각 flex-1. 데스크톱(≥sm)=단일 우측정렬 행, primary 최우측.
                order 유틸+wrapper의 sm:contents로 DOM은 한 세트만 유지한다(버튼 중복 렌더
                금지 — 테스트·접근성 트리 둘 다 단일 소스여야 함). */}
            {/* story 4909 (UI-R1 AC3 step 2b) — the action bar is PINNED to the bottom of the detail column: when the card is taller than the column (a decision with a long question, options, facts)
                the person scrolls the card and the buttons stay in reach. The select hint rides in the same bar, so «안을 골라야 승인할 수 있어요» is never scrolled away from the button it explains. */}
            <div className="sticky bottom-0 z-10 -mx-4 -mb-3 mt-2 bg-ds-surface px-4 pb-3" data-testid="gate-detail-actions">
            <div className="flex flex-col gap-1.5 border-t border-ds-line pt-2 sm:flex-row sm:items-center sm:justify-end">
              {/* story #3592(§17-20 ⑧·§22-18 동형)·story #3606(잔여, 페드루 PO 確定
                  2026-09-07) — primaryLabel(승인류) 버튼도 같은 기존 키로 마감.
                  disabled 중엔 화면이 "..."를 보이므로 label도 그 값 그대로(그때
                  보이는 낱말 통째 — §22-18 원칙, 고정 낱말 지어내지 않음). */}
              <div className="order-2 flex gap-1.5 sm:contents">
                <Button
                  size="sm"
                  variant="ghost"
                  className="order-1 h-8 flex-1 gap-1 text-ds-body text-muted-foreground hover:text-destructive hover:ring-1 hover:ring-inset hover:ring-destructive sm:order-1 sm:flex-none"
                  disabled={disabled}
                  onClick={rejectOnClick}
                  aria-label={t('gateRowActionAriaLabel', { n: index + 1, label: t('sigReject') })}
                >
                  {/* story #4558 — 줄 단추도 같은 낱말 «반려»(키 sigReject · 옛 «변경 요청») · 연필(«고쳐 달라»)이 아니라 XCircle. */}
                  <XCircle className="size-ds-icon-md" />
                  {t('sigReject')}
                </Button>
                {/* story #2631(PO 결정③) — 「보류(논의 필요)」는 결재함 전 게이트 타입 단일 표면. */}
                <Button
                  size="sm"
                  variant="ghost"
                  className="order-2 h-8 flex-1 text-ds-body text-muted-foreground sm:order-2 sm:flex-none"
                  disabled={disabled}
                  onClick={() => setDiscussTargetId(gate.id)}
                  aria-label={t('gateRowActionAriaLabel', { n: index + 1, label: t('gateDiscussSubmit') })}
                >
                  {t('gateDiscussSubmit')}
                </Button>
              </div>
              <Button
                size="sm"
                className="order-1 h-9 w-full gap-1.5 text-ds-body sm:order-3 sm:h-8 sm:w-auto"
                disabled={disabled || (requiresOptionChoice && !selectedOption)}
                onClick={primaryOnClick}
                aria-label={t('gateRowActionAriaLabel', { n: index + 1, label: disabled && !isSigFlow ? t('gateApproving') : primaryLabel })}
              >
                <CheckCircle className="size-ds-icon-md" />
                {/* story #3608(유나 §22-18 ④-2, PO 確定 2026-09-07) — "..."는 보는
                    사람에게도 아무 말을 안 한다("3번째 항목 ..."로 접근 이름이
                    끝나던 원인). 낱말("승인 중…")로 바꾸면 접근 이름은 §22-18
                    ④(보이는 라벨 통째)로 저절로 따라온다 — 새 aria 장치 0. */}
                {disabled && !isSigFlow ? t('gateApproving') : primaryLabel}
              </Button>
            </div>
            {requiresOptionChoice && !selectedOption ? (
              <p className="mt-1.5 text-right text-editorial-meta text-muted-foreground">{t('decisionSelectHint')}</p>
            ) : null}
            </div>
          </div>
        );
  };

  const onSelectRow = (key: string) => {
    select(key);
    if (!wide) setSheetOpen(true);
  };
  // the right-click menu of ONE row (Mac / desktop): the actions the detail column's card ALSO has — approve · reject · hold · open the page — never a right-click-only action.
  // An approval that needs an option NEVER decides from the menu: «승인» picks the row (its detail opens) so the option is chosen there; a signature-flow approval opens the signature dialog, as its button does.
  // the one title of a gate row (a decision's QUESTION · else its work item's title · else the short id) — the row shows it and «질문 복사 / 제목 복사» copies exactly it
  const gateTitleOf = (item: GateItem): string => (isDecisionGate(item) ? deriveDecisionFacts(item)?.question : null) ?? item.work_item_summary?.title ?? `#${item.work_item_id.slice(0, 8)}`;
  const menuFor = (item: GateInboxItem): GateQueueMenuItem[] => {
    if (isHitl(item)) {
      if (!canResolveHitl) return []; // an agent account sees no approve / reject here (and gets the browser's own menu)
      return [
        { id: 'approve', icon: 'check_circle', label: t('gateApprove'), disabled: resolvingIds.has(item.id), onSelect: () => void resolveHitl(item.id, 'approved') },
        { id: 'reject', icon: 'cancel', label: t('gateReject'), disabled: resolvingIds.has(item.id), onSelect: () => void resolveHitl(item.id, 'rejected') },
        { id: 'copy', icon: 'content_copy', label: t('queueMenuCopyTitle'), onSelect: () => copyTitle(item.title) },
      ];
    }
    const gate = item;
    const open: GateQueueMenuItem = { id: 'open', icon: 'open_in_new', label: t('queueMenuOpen'), onSelect: () => router.push(gateHref(gate)) };
    const copy: GateQueueMenuItem = { id: 'copy', icon: 'content_copy', label: isDecisionGate(gate) ? t('queueMenuCopyQuestion') : t('queueMenuCopyTitle'), onSelect: () => copyTitle(gateTitleOf(gate)) };
    if (isHeld(gate) || resolvedGates[gate.id] || !canInlineResolve(gate)) return [open, copy];
    const decisionFacts = isDecisionGate(gate) ? deriveDecisionFacts(gate) : null;
    const needsOption = decisionFacts !== null && decisionFacts.options.length > 0;
    const isSigFlow = usesSignatureFlow(deriveRiskLevel(gate));
    const opensDraftReview = !isSigFlow && isRecipePublishGate(gate);
    const blocked = resolvingIds.has(gate.id) || gate.reapproval_required === true;
    return [
      needsOption
        ? { id: 'approve', icon: 'check_circle', label: t('queueMenuApproveChoose'), disabled: blocked, onSelect: () => onSelectRow(gate.id) }
        : {
          id: 'approve', icon: 'check_circle', disabled: blocked,
          label: isSigFlow ? t(sigApproveAndSignLabelKey(gate)) : opensDraftReview ? t('gateReviewDraftToApprove') : t(gateApproveLabelKey(gate)),
          onSelect: () => { if (isSigFlow || opensDraftReview) setSignatureTargetId(gate.id); else void resolveGate(gate.id, 'approved', null); },
        },
      { id: 'reject', icon: 'cancel', label: t('sigReject'), disabled: blocked, onSelect: () => setSignatureTargetId(gate.id) },
      { id: 'hold', icon: 'pause', label: t('gateDiscussSubmit'), disabled: blocked, onSelect: () => setDiscussTargetId(gate.id) },
      open,
      copy,
    ];
  };

  const rowOf = (item: GateInboxItem): GateQueueRow => {
    if (isHitl(item)) return { key: item.id, chip: t('hitlRequestBadge'), title: item.title, subtitle: formatAge(item.created_at, t), menu: menuFor(item) };
    const done = resolvedGates[item.id];
    return {
      key: item.id,
      chip: gateTypeLabel(tDashboard, item.gate_type),
      title: gateTitleOf(item),
      subtitle: [`#${item.work_item_id.slice(0, 8)}`, item.pr_number ? `PR #${item.pr_number}${item.github_check_run_sha ? ` · ${item.github_check_run_sha.slice(0, 7)}` : ''}` : null, formatAge(item.created_at, t)].filter(Boolean).join(' · '),
      doneLabel: done === 'approved' ? t('queueResolvedApproved') : done === 'rejected' ? t('queueResolvedRejected') : undefined,
      menu: menuFor(item),
    };
  };
  // a permission request as a row: «에이전트 · 컴퓨터» · the tool (or the line that says it was not read) · when it was asked. No menu — the web only looks.
  const permRowOf = (r: PermissionRequest): GateQueueRow => ({
    key: permKeyOf(r),
    chip: permissionLine(r) === 'unknown' ? tPerm('chipUnknown') : tPerm('chip'),
    title: agentOnDevice(r.agent_name, r.device_name),
    // story 4949: the summary (which file · which command) sits between the tool and the age — three alike rows are told apart without opening them
    subtitle: [shownToolName(r, locale) ?? (r.sealed === true ? tPerm('sealed.locked') : tPerm(toolUnreadOnComputer(r) ? 'toolUnreadComputer' : 'toolUnread')), rowSummary(r), tPerm('asked', requestAge(r, perm.now))].filter((x): x is string => x !== null).join(' · '),
  });
  const sections: GateQueueSection[] = [
    { id: 'hand', title: t('queueSectionHand'), rows: handItems.map(rowOf) },
    { id: 'perm', title: tPerm('groupTitle'), rows: perm.shown.map(permRowOf) },
    { id: 'held', title: t('queueSectionHeld'), rows: heldItems.map(rowOf) },
  ];
  const selectedItem = approvals.find((it) => it.id === selectedKey) ?? null;
  const selectedPerm = selectedItem ? null : perm.shown.find((r) => permKeyOf(r) === selectedKey) ?? null;
  // a double-click on a row opens the request's own page (`/gates/{id}`, the project it belongs to) — the same place the card's click-through button goes; a HITL request has no page
  const openRow = (key: string) => {
    const target = approvals.find((it) => it.id === key);
    if (target && !isHitl(target)) router.push(gateHref(target));
  };
  // the detail block: wide → THIS column is the scroller (the pinned action bar sticks to its bottom); narrow → the sheet's own body scrolls, so it stays a plain block and the bar sticks to the sheet's bottom
  const detailTitle = selectedItem ? rowOf(selectedItem).title : selectedPerm ? permRowOf(selectedPerm).title : '';
  const sheetLabel = t('queueSheetLabel', { title: detailTitle });

  return (
    <>
      {perm.offLine}
      {goneLine}
      {loadFailed ? <div className="mb-3">{loadErrorBlock}</div> : null}
      <ListDetailShell
        testId="gates-screen"
        wide={wide}
        fill
        list={<GateQueueList sections={sections} selectedKey={selectedKey} onSelect={onSelectRow} onOpen={openRow} />}
        detail={selectedItem
          ? <div className="focus-inset space-y-2 lg:h-full lg:overflow-y-auto" data-testid="gate-queue-detail">{renderItemCard(selectedItem, approvals.indexOf(selectedItem))}</div>
          : selectedPerm
            ? (
              // the same card the standalone group drew (phone-app-only buttons, the one read-only line elsewhere) — the stage is in its key so the network question's second card starts fresh
              <div className="focus-inset space-y-2 lg:h-full lg:overflow-y-auto" data-testid="gate-queue-detail">
                <PermissionCard key={`${selectedPerm.id}:${selectedPerm.stage ?? 'ask'}`} request={selectedPerm} now={perm.now} phone={perm.phone} auth={perm.auth} stale={perm.stale}
                  answer={perm.answerFor(selectedPerm)} onAnswer={(decision) => perm.onAnswer(selectedPerm, decision)} onOpen={() => perm.onOpen(selectedPerm)} />
              </div>
            )
            : <p className="m-0 rounded-ds-control border border-dashed border-ds-line px-4 py-6 text-center text-ds-small text-ds-ink-3">{t('queueDetailEmpty')}</p>}
        detailLabel={t('queueDetailLabel')}
        sheetLabel={sheetLabel}
        sheetOpen={sheetOpen && (selectedItem !== null || selectedPerm !== null)}
        onSheetOpenChange={setSheetOpen}
      />
      <GateDiscussDialog
        open={discussTargetId !== null}
        onOpenChange={(open) => { if (!open) setDiscussTargetId(null); }}
        onSubmit={(reason) => (discussTargetId ? discuss(discussTargetId, reason) : Promise.resolve(false))}
        submitting={discussSubmitting}
        error={discussError}
        targetId={discussTargetId}
      />
      {/* story 22affaf2(유나 design③) — 고위험 인라인 서명 모달. canonical 상세와 동일
          컴포넌트(GateSignatureApproval)를 nav 없이 Dialog로 연다 — 어휘·게이팅(canSign)
          둘 다 상세와 1:1이라 화면마다 다른 규칙을 새로 만들지 않는다. */}
      <Dialog
        open={signatureGate !== undefined}
        onOpenChange={(open) => {
          if (!open && !(signatureTargetId && resolvingIds.has(signatureTargetId))) setSignatureTargetId(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {signatureGate ? (signatureGate.work_item_summary?.title ?? `#${signatureGate.work_item_id.slice(0, 8)}`) : ''}
            </DialogTitle>
            {/* story #3038 AC4 — 서명 모달도 방어적으로 동형 표기(카드 단계에서 이미 구분
                가능해졌지만, 모달 단독으로도 "이게 그 PR 맞나" 재확認 가능하게). */}
            {signatureGate?.pr_number ? (
              <p className="text-editorial-meta text-muted-foreground">
                PR #{signatureGate.pr_number}
                {signatureGate.github_check_run_sha ? ` · ${signatureGate.github_check_run_sha.slice(0, 7)}` : ''}
              </p>
            ) : null}
          </DialogHeader>
          {signatureGate ? (
            // story #2975(유나양 design 판정) 갭 자체발견(#2982 작업 중) — 동형 처방(SHA
            // 변경 시 evidenceViewed/reason 강제 리셋). page.tsx만 #2975에서 고쳐졌었다.
            // story #4190 — 초안 버전이 바뀌어도(409 뒤 행 재조회) 같은 리셋: 새 버전을 다시 보고 서명하게.
            <GateSignatureApproval
              key={`${signatureGate.id}:${signatureGate.github_check_run_sha ?? ''}:${reviewedDraftOf(signatureGate)?.version ?? ''}`}
              gate={signatureGate}
              resolving={resolvingIds.has(signatureGate.id)}
              error={gateErrors[signatureGate.id]}
              chosenOption={signatureSelectedOption ?? null}
              onApprove={(reason) => resolveGate(
                signatureGate.id, 'approved',
                signatureSelectedOption ? `${t('decisionSelectedNote', { option: signatureSelectedOption })}${reason ? `\n${reason}` : ''}` : reason,
                true,
              )}
              onReject={(reason) => resolveGate(signatureGate.id, 'rejected', reason)}
              // story #4370(까디르 P3) — 창을 닫아도(✕ · 바깥 · Esc) 사유 초안은 남는다. 버릴 보이는 길 = «취소»(초안 지움 + 창 닫기).
              onCancel={() => setSignatureTargetId(null)}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
