'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { DndContext, useDraggable, useDroppable, type DragEndEvent } from '@dnd-kit/core';
import { Check } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { actorRowLabels, memberLookup, memberOptionLabels } from '@/lib/member-display';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { OperatorInput, OperatorSelect, OperatorTextarea } from '@/components/ui/operator-control';
import { useToast } from '@/components/ui/toast';
import { TopBarSlot } from '@/components/nav/top-bar-slot';
import { useTouchSafePointerSensor } from '@/hooks/use-touch-safe-pointer-sensor';
import { cn } from '@/lib/utils';
import { useDashboardContext } from '@/app/dashboard/dashboard-shell';
import { requestRetroSynthesis } from '@/lib/retro-synthesis-request';
import { useMemberNameFallback } from '@/hooks/use-member-name-fallback';
import { useRetroRoute } from '../retro-context';
import {
  RETRO_PHASE_TO_STAGE,
  RETRO_STAGE_ORDER,
  RETRO_STAGE_VARIANTS,
  type RetroActionRecord,
  type RetroHypothesisResult,
  type RetroItemRecord,
  type RetroNextHypothesis,
  type RetroSessionPhase,
  type RetroSessionRecord,
  type RetroSynthesis,
  type RetroVisibleStage,
} from '@/services/retro-session';
import { OutcomeResultCard, type OutcomeResult } from '@/components/outcome/outcome-result-card';
import type { OutcomeStatus } from '@/components/outcome/outcome-status-badge';
import { SprintCloseCockpit } from '@/components/retro/sprint-close-cockpit';
import { EvidenceStrip } from '@/components/retro/evidence-strip';
import { Skeleton } from '@/components/ui/skeleton';
import { fetchWithAuth } from '@/lib/db/client';
import { copyTextSafely } from '@/lib/clipboard';
import { AI_NOT_CONNECTED_CODE } from '@/lib/ai-not-connected';
import { isSystemPublisher } from '@/lib/runtime-capabilities';

type RetroItemCategory = 'good' | 'bad' | 'improve';
type VisibleStage = RetroVisibleStage;

interface RetroMemberOption {
  id: string;
  name: string;
  // story #3997 CHANGES(카디르 「고르는 자리」 전수, 페드루 확定 2026-09-17) — 회고 액션
  // 배정 select에서 「시스템 발행」을 걸러내는 데 쓴다. 이름 칸(기존 배정 표시 · [SID:4300] actionNames
  // 해소)는 이 필드로 안 거른다 — 여기서 걸러지는 건 아래 select 후보뿐.
  type?: string;
  runtime_type?: string | null;
}

const STAGE_ORDER = RETRO_STAGE_ORDER;
const PHASE_TO_STAGE = RETRO_PHASE_TO_STAGE;
const STAGE_VARIANTS = RETRO_STAGE_VARIANTS;

// 다음/이전 버튼이 실제 PATCH할 BE phase — group/discuss를 건너뛰고 vote/action으로 직행.
// PATCH API(`/{id}/phase {phase}`)는 그대로, 스킵·역방향 전이는 디디의 병렬 BE 작업 완료 후 라이브 연결.
const STAGE_TO_PHASE: Record<VisibleStage, RetroSessionPhase> = {
  collect: 'collect',
  priority: 'vote',
  action: 'action',
  closed: 'closed',
};

const STAGE_NEXT: Partial<Record<VisibleStage, VisibleStage>> = {
  collect: 'priority',
  priority: 'action',
  action: 'closed',
};

const STAGE_PREV: Partial<Record<VisibleStage, VisibleStage>> = {
  priority: 'collect',
  action: 'priority',
  closed: 'action',
};

// B2(9f27af8f): 드래그-겹침 병합 카드 — draggable(자신을 옮김)+droppable(다른 카드가 이 위에 떨어짐)을
// 동시 등록. canMerge=false(우선순위 단계 아님)면 리스너 미부착 — 일반 카드처럼 정적 표시.
function MergeableItemCard({
  item,
  hasVoted,
  canVote,
  canMerge,
  childItems,
  onVote,
  onUngroup,
  t,
}: {
  item: RetroItemRecord;
  hasVoted: boolean;
  canVote: boolean;
  canMerge: boolean;
  childItems: RetroItemRecord[];
  onVote: (itemId: string) => void;
  onUngroup: (itemId: string) => void;
  t: (key: string, values?: Record<string, string | number>) => string;
}) {
  const draggable = useDraggable({ id: item.id, disabled: !canMerge });
  const droppable = useDroppable({ id: item.id, disabled: !canMerge });
  const style = draggable.transform
    ? { transform: `translate3d(${draggable.transform.x}px, ${draggable.transform.y}px, 0)` }
    : undefined;

  return (
    <div
      ref={(node) => { draggable.setNodeRef(node); droppable.setNodeRef(node); }}
      style={style}
      {...(canMerge ? draggable.listeners : {})}
      {...(canMerge ? draggable.attributes : {})}
      className={cn(
        'rounded-lg border bg-background p-2.5 transition',
        droppable.isOver ? 'border-primary ring-1 ring-primary' : 'border-border',
        canMerge && 'cursor-grab touch-none active:cursor-grabbing',
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="flex-1 text-sm text-foreground">{item.text}</p>
        <div className="flex shrink-0 items-center gap-1.5">
          {item.vote_count > 0 ? (
            <span className="text-xs text-muted-foreground">{t('votes', { count: item.vote_count })}</span>
          ) : null}
          {canVote ? (
            <Button
              variant={hasVoted ? 'outline' : 'glass'}
              size="sm"
              onClick={() => onVote(item.id)}
              disabled={hasVoted}
              className="h-6 px-2 text-xs"
            >
              {hasVoted ? t('alreadyVoted') : t('vote')}
            </Button>
          ) : null}
        </div>
      </div>

      {childItems.length > 0 ? (
        <div className="mt-2 space-y-1.5 border-t border-border pt-2">
          <Badge variant="chip">{t('mergedCount', { count: childItems.length })}</Badge>
          {childItems.map((child) => (
            <div key={child.id} className="flex items-center justify-between gap-2 pl-1 text-xs text-muted-foreground">
              <span className="min-w-0 flex-1 truncate">{child.text}</span>
              {canMerge ? (
                <button type="button" onClick={() => onUngroup(child.id)} className="shrink-0 hover:text-foreground">
                  {t('ungroup')}
                </button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * E-SPRINT-LOOP FE(5feac498) — T=0(session 도착 전) 셸 skeleton. 아직 어느 단계인지 몰라
 * 특정 stage UI를 흉내내지 않고, 종합 헤더+가설 카드+3열 아이템 그리드의 일반 형태만 예고한다
 * (핸드오프 §4 목업 T=0 형태 근사). DS-S11 Skeleton 재사용(신규토큰 0).
 */
function RetroEntrySkeleton() {
  return (
    <>
      <div className="space-y-3 rounded-xl border border-border bg-card p-4">
        <Skeleton variant="text" className="h-4 w-32" />
        <div className="flex gap-3">
          <Skeleton variant="text" className="h-3 w-20" />
          <Skeleton variant="text" className="h-3 w-20" />
        </div>
      </div>
      <div className="rounded-xl border border-border bg-card p-4 space-y-2">
        <Skeleton variant="text" className="h-3.5 w-2/3" />
        <Skeleton variant="text" className="h-3 w-2/5" />
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="space-y-3 rounded-xl border border-border bg-card p-4">
            <Skeleton variant="text" className="h-3.5 w-16" />
            <Skeleton variant="text" className="h-3 w-4/5" />
          </div>
        ))}
      </div>
    </>
  );
}

export default function RetroSessionPage() {
  const t = useTranslations('retro');
  const tc = useTranslations('common');
  const { projectId, wsSlug, projSlug } = useRetroRoute();
  const { currentTeamMemberId, orgId } = useDashboardContext();
  const params = useParams<{ id: string }>();
  const sessionId = params.id;

  const [session, setSession] = useState<RetroSessionRecord | null>(null);
  const [items, setItems] = useState<RetroItemRecord[]>([]);
  const [actions, setActions] = useState<RetroActionRecord[]>([]);
  // E-SPRINT-LOOP FE(5feac498) — progressive render: 셸(topbar·stepper)은 항상 렌더하고 섹션별로
  // skeleton→hydrate(핸드오프 §4). 전체화면 블로킹 `loading` 게이트를 없애 `!session`(아직 한 번도
  // 못 불러옴)으로 T=0 skeleton을, `session` 존재로 실 콘텐츠를 가른다 — 그룹핑/언그룹 등으로
  // load()가 재호출돼도 session은 null로 되돌아가지 않아 재로드 시 skeleton이 다시 뜨지 않는다.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [advancing, setAdvancing] = useState(false);
  const [advanceError, setAdvanceError] = useState<string | null>(null);
  // story #3986 CHANGES(페드루 PO C2) — 내보내기 markdown은 fetch 응답에만 있고
  // 화면 어디에도 안 떠 있다. 복사 실패했을 때만 그 내용을 선택 가능하게 노출한다.
  const [exportCopyFailedMarkdown, setExportCopyFailedMarkdown] = useState<string | null>(null);
  const [votedItemIds, setVotedItemIds] = useState<Set<string>>(new Set());
  const { addToast } = useToast();

  const [sprintOutcome, setSprintOutcome] = useState<{
    status: OutcomeStatus; hypothesis: string | null; result: OutcomeResult | null; metric?: string;
  } | null>(null);
  // E-SPRINT-LOOP FE(5feac498) §4 — 섹션별 로딩 플래그. session이 아직 안 왔으면(sprint_id 자체를
  // 모름) "로딩 중"·session 도착 후 sprint_id 없으면 즉시 "완료"(해당 없음)·있으면 fetch 완료까지.
  const [outcomeLoading, setOutcomeLoading] = useState(true);
  // hasSession=session!=null. 최초 1회만 false→true 전이(load() 재호출로 세션이 다시 null이 되는
  // 일은 없음) — 아래 두 effect가 group/ungroup의 load() 재호출마다 불필요 재fetch되지 않게 한다.
  const hasSession = session != null;

  useEffect(() => {
    if (!hasSession) return; // round-1 아직 — sprint_id를 모른다, outcomeLoading=true 유지.
    const sprintId = session?.sprint_id;
    if (!sprintId) { setSprintOutcome(null); setOutcomeLoading(false); return; }
    let cancelled = false;
    setOutcomeLoading(true);
    void (async () => {
      try {
        const res = await fetchWithAuth(`/api/sprints/${sprintId}`);
        if (!res.ok || cancelled) return;
        const { data } = await res.json() as { data?: { outcome_status?: string; success_hypothesis?: string | null; outcome_result?: OutcomeResult | null; metric_definition?: { metric?: string } | null } };
        if (data?.outcome_status && data.outcome_status !== 'n_a') {
          setSprintOutcome({ status: data.outcome_status as OutcomeStatus, hypothesis: data.success_hypothesis ?? null,
            result: data.outcome_result ?? null, metric: data.metric_definition?.metric });
        } else setSprintOutcome(null);
      } finally {
        if (!cancelled) setOutcomeLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // hasSession(1회만 false→true 전이) + sprint_id 값만 트리거 — session 객체 참조 자체는 phase
    // 전이·group/ungroup의 load() 재호출마다 바뀌므로 의도적으로 제외(불필요 재fetch 방지).
  }, [hasSession, session?.sprint_id]);

  // E-SPRINT-LOOP FE(1b9f4ecb) — 회고 = sprint-close 종합 cockpit(핸드오프 §5, additive+nullable
  // graceful). 소스=HypothesisSprintLink(BE story a4acc4d0, 디디 병행) — 미착지 구간엔 404를
  // 빈 배열로 흡수(선택 기능, 크래시 0). session.sprint_id 없거나 fetch 실패해도 폼은 정상 동작.
  const [hypotheses, setHypotheses] = useState<RetroHypothesisResult[]>([]);
  const [hypothesesLoading, setHypothesesLoading] = useState(true);
  // E-SPRINT-LOOP FE(5feac498 후속) — BE #1878(dev live 확인됨, RetroHypothesisItem.measure_after/
  // href 정합)로 retro-session 응답이 이제 hypotheses[]를 embed한다. embed가 있으면(하위 useEffect
  // round-2를 건너뛰고) 이 값을 그대로 쓴다 — 없으면(구버전 BE 하위호환) 기존 별도 fetch로 graceful
  // fallback. `undefined`(필드 자체 부재=구버전) vs `[]`(신버전·값 없음)를 구분해야 한다.
  const [hypothesesEmbedded, setHypothesesEmbedded] = useState(false);

  useEffect(() => {
    if (hypothesesEmbedded) return; // embed로 이미 채워짐 — round-2 fetch 불필요.
    if (!hasSession) return;
    const sprintId = session?.sprint_id;
    if (!sprintId) { setHypotheses([]); setHypothesesLoading(false); return; }
    let cancelled = false;
    setHypothesesLoading(true);
    void (async () => {
      try {
        const res = await fetchWithAuth(`/api/sprints/${sprintId}/hypotheses`);
        if (!res.ok || cancelled) { if (!cancelled) setHypotheses([]); return; }
        const json = await res.json() as { data?: RetroHypothesisResult[] };
        if (!cancelled) setHypotheses(json.data ?? []);
      } catch {
        if (!cancelled) setHypotheses([]);
      } finally {
        if (!cancelled) setHypothesesLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // 위 outcome effect와 동일 근거(hasSession 최초 전이 + sprint_id 값만 트리거) + embed 플래그.
  }, [hypothesesEmbedded, hasSession, session?.sprint_id]);

  // synthesis/next_hypotheses는 SessionResponse에 additive로 얹힐 예정(§5) — BE 미착지 구간엔
  // 필드 자체가 없어 undefined로 넘어오므로 null/빈배열로 기본값 처리(load()에서 함께 세팅).
  const [synthesis, setSynthesis] = useState<RetroSynthesis | null>(null);
  const [nextHypotheses, setNextHypotheses] = useState<RetroNextHypothesis[]>([]);

  // story #4336 PR2 ②(PO 04:32Z) — 종합은 늘 작업(requestRetroSynthesis가 202 + 작업을 끝까지 기다림). 화면을 떠나면 묻기만 멈춘다.
  const synthesisJobAbortRef = useRef<AbortController | null>(null);
  useEffect(() => () => synthesisJobAbortRef.current?.abort(), []);

  const handleGenerateSynthesis = useCallback(async (): Promise<boolean | typeof AI_NOT_CONNECTED_CODE> => {
    if (!projectId) return false;
    synthesisJobAbortRef.current?.abort();
    const controller = new AbortController();
    synthesisJobAbortRef.current = controller;
    try {
      const result = await requestRetroSynthesis({ sessionId, projectId, orgId, signal: controller.signal });
      if (!result) return false;
      if (result === AI_NOT_CONNECTED_CODE) return AI_NOT_CONNECTED_CODE; // story 5164: no AI on this server — the cockpit says so (one sentence, no «try again»)
      setSynthesis(result.synthesis);
      setNextHypotheses(result.next_hypotheses);
      return true;
    } catch {
      return false;
    }
  }, [orgId, projectId, sessionId]);

  const handleAdoptRecommendation = useCallback(async (rec: RetroNextHypothesis, statement: string): Promise<boolean> => {
    if (!projectId) return false;
    try {
      const res = await fetchWithAuth(`/api/retro-sessions/${sessionId}/next-hypotheses/adopt?project_id=${projectId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...rec, statement }),
      });
      return res.ok;
    } catch {
      return false;
    }
  }, [projectId, sessionId]);

  const [newItemText, setNewItemText] = useState<Record<RetroItemCategory, string>>({ good: '', bad: '', improve: '' });
  const [addingItem, setAddingItem] = useState<RetroItemCategory | null>(null);
  const [addItemError, setAddItemError] = useState<string | null>(null);
  // B1(9f27af8f): discuss 옵셔널 메모 — 세션-로컬 스크래치패드(BE 미저장, 정직하게 고지된 비영속 메모).
  const [discussNotes, setDiscussNotes] = useState('');

  const [newActionText, setNewActionText] = useState('');
  const [newActionAssigneeId, setNewActionAssigneeId] = useState('');
  const [addingAction, setAddingAction] = useState(false);
  const [addActionError, setAddActionError] = useState<string | null>(null);

  // B3(9f27af8f): 액션 담당자 선택용 멤버 목록 — org-level, 신규 fetch 1회.
  const [members, setMembers] = useState<RetroMemberOption[]>([]);
  // [SID:4300] 담당자 목록을 받아 봤는지(성공 · 실패 모두) — 이름 칸 보충의 «없음» 판단 시점.
  const [membersLoaded, setMembersLoaded] = useState(false);
  const [togglingActionId, setTogglingActionId] = useState<string | null>(null);
  const memberTable = useMemo(() => Object.fromEntries(members.map((member) => [member.id, member])), [members]);
  const actionAssigneeIds = useMemo(() => actions.map((action) => action.assignee_id), [actions]);
  const actionNames = useMemberNameFallback(orgId, memberTable, actionAssigneeIds, membersLoaded);
  // [SID:4311 PR 2] 액션 담당 칩 줄 — 같은 이름 담당자 둘이면 «· ID 앞 8자»(담당자 id마다 한 번 · 꼬리 규칙 한 곳).
  const actionAssigneeLabel = (id: string) => memberLookup(actionNames.memberMap, id, tc, { loaded: actionNames.loaded })?.label ?? '';
  const actionAssigneeLabels = actorRowLabels(actions.map((action) => ({ id: action.assignee_id, label: action.assignee_id ? actionAssigneeLabel(action.assignee_id) : null })));

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetchWithAuth('/api/team-members');
        if (!res.ok || cancelled) return;
        const json = await res.json().catch(() => null) as { data?: RetroMemberOption[] } | null;
        if (json?.data && !cancelled) setMembers(json.data);
      } finally {
        if (!cancelled) setMembersLoaded(true);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const load = useCallback(async () => {
    if (!projectId || !sessionId) return;
    setLoadError(null);
    try {
      const res = await fetchWithAuth(`/api/retro-sessions/${sessionId}?project_id=${projectId}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json() as {
        data: RetroSessionRecord & {
          items?: RetroItemRecord[];
          actions?: RetroActionRecord[];
          synthesis?: RetroSynthesis | null;
          next_hypotheses?: RetroNextHypothesis[];
          hypotheses?: RetroHypothesisResult[];
        };
      };
      // story f401139e — 이 엔드포인트는 이미 `project_id` 쿼리로 BE가 실제로 400을 주는
      // 자리(그라운딩 확認, goals/loops와 달리 여기는 원래도 안전)라 아래는 belt-and-suspenders:
      // BE가 언젠가 완화돼 다른 프로젝트 세션에 200을 주게 되더라도 옛 화면이 새 프로젝트 URL
      // 아래 그대로 남지 않도록, 응답의 project_id를 한 번 더 대조한다.
      if (json.data.project_id && json.data.project_id !== projectId) {
        throw new Error('project mismatch');
      }
      const loadedItems = json.data.items ?? [];
      setSession(json.data);
      setItems(loadedItems);
      setActions(json.data.actions ?? []);
      // E-SPRINT-LOOP FE(1b9f4ecb) — additive 필드(§5). BE 미착지 구간엔 undefined로 넘어와
      // null/빈배열 기본값(nullable graceful, "종합 생성" CTA로 이어짐).
      setSynthesis(json.data.synthesis ?? null);
      setNextHypotheses(json.data.next_hypotheses ?? []);
      // E-SPRINT-LOOP FE(5feac498 후속) — BE #1878 embed 소비. `undefined`(필드 자체 부재=구버전
      // BE)와 `[]`(신버전·값 없음)를 구분해야 하위 round-2 fetch를 잘못 스킵하지 않는다.
      if (json.data.hypotheses !== undefined) {
        setHypotheses(json.data.hypotheses);
        setHypothesesLoading(false);
        setHypothesesEmbedded(true);
      }
      // B4(9f27af8f): voted_by_me가 응답에 실리면 새로고침 후에도 투표 상태 복원(필드 부재 시 기존 동작 그대로).
      const hydratedVotes = loadedItems.filter((item) => item.voted_by_me).map((item) => item.id);
      if (hydratedVotes.length > 0) {
        setVotedItemIds((prev) => new Set([...prev, ...hydratedVotes]));
      }
    } catch {
      setLoadError(t('loadFailed'));
    }
  }, [projectId, sessionId, t]);

  useEffect(() => { void load(); }, [load]);

  // B1(9f27af8f): 양방향 스테이지 이동 — PATCH `/{id}/phase {phase}` API 그대로, group/discuss를
  // 건너뛰는 skip 전이·역방향 전이는 디디의 병렬 BE VALID_TRANSITIONS 작업이 배포된 후 라이브 연결.
  async function goToStage(targetStage: VisibleStage) {
    if (!session || !projectId || !currentStage) return;
    const targetPhase = STAGE_TO_PHASE[targetStage];
    const isForward = STAGE_ORDER.indexOf(targetStage) > STAGE_ORDER.indexOf(currentStage);
    const confirmKey = isForward ? 'stageForwardConfirm' : 'stageBackConfirm';
    if (!window.confirm(t(confirmKey, { stage: t(STAGE_KEYS[targetStage]) }))) return;
    setAdvancing(true);
    setAdvanceError(null);
    try {
      const res = await fetchWithAuth(`/api/retro-sessions/${sessionId}?project_id=${projectId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phase: targetPhase }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json() as { data: RetroSessionRecord };
      setSession(json.data);
    } catch {
      setAdvanceError(t('advanceFailed'));
    } finally {
      setAdvancing(false);
    }
  }

  async function addItem(category: RetroItemCategory) {
    const text = newItemText[category].trim();
    if (!text || !projectId || !currentTeamMemberId) return;
    setAddingItem(category);
    setAddItemError(null);
    try {
      const res = await fetchWithAuth(`/api/retro-sessions/${sessionId}/items?project_id=${projectId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category, text, author_id: currentTeamMemberId }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json() as { data: RetroItemRecord };
      setItems((prev) => [...prev, json.data]);
      setNewItemText((prev) => ({ ...prev, [category]: '' }));
    } catch {
      setAddItemError(t('addItemFailed'));
    } finally {
      setAddingItem(null);
    }
  }

  async function voteItem(itemId: string) {
    if (!projectId || votedItemIds.has(itemId)) return;
    setVotedItemIds((prev) => new Set([...prev, itemId]));
    try {
      const res = await fetchWithAuth(`/api/retro-sessions/${sessionId}/items/${itemId}/vote?project_id=${projectId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        // story #3637(유나 silent-failure-sweep-3632) — 체크가 조용히 해제되던 자리.
        // voteFailed 키는 이미 카탈로그에 있었으나 어디서도 안 쓰이고 있었다(새 키 0).
        addToast({ title: t('voteFailed'), type: 'error' });
        setVotedItemIds((prev) => { const next = new Set(prev); next.delete(itemId); return next; });
        return;
      }
      setItems((prev) => prev.map((item) => item.id === itemId ? { ...item, vote_count: item.vote_count + 1 } : item));
    } catch {
      addToast({ title: t('voteFailed'), type: 'error' });
      setVotedItemIds((prev) => { const next = new Set(prev); next.delete(itemId); return next; });
    }
  }

  // B2(9f27af8f, BE #1804): 병합 — BE가 vote_count/grouped_item_ids를 서버측에서 재계산하므로
  // 로컬 패치 대신 세션 전체를 재조회(다수 아이템이 함께 바뀜 — parent vote_count도 갱신됨).
  const [groupError, setGroupError] = useState<string | null>(null);

  async function groupItem(itemId: string, parentItemId: string) {
    if (!projectId) return;
    setGroupError(null);
    try {
      const res = await fetchWithAuth(`/api/retro-sessions/${sessionId}/items/${itemId}/group?project_id=${projectId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parent_item_id: parentItemId }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await load();
    } catch {
      setGroupError(t('groupFailed'));
    }
  }

  async function ungroupItem(itemId: string) {
    if (!projectId) return;
    setGroupError(null);
    try {
      const res = await fetchWithAuth(`/api/retro-sessions/${sessionId}/items/${itemId}/ungroup?project_id=${projectId}`, {
        method: 'POST',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await load();
    } catch {
      setGroupError(t('groupFailed'));
    }
  }

  function handleItemDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const activeItem = items.find((item) => item.id === active.id);
    if (!activeItem || activeItem.parent_item_id) return;
    void groupItem(String(active.id), String(over.id));
  }

  // story #1988(C): 순수 PointerSensor는 모바일 터치 스크롤을 드래그로 하이재킹한다 —
  // kanban-board.tsx 0d142311 fix와 동일하게 터치는 드래그 활성화 자체를 배제.
  const dndSensors = useTouchSafePointerSensor(8);

  async function addAction() {
    const text = newActionText.trim();
    if (!text || !projectId) return;
    setAddingAction(true);
    setAddActionError(null);
    try {
      const res = await fetchWithAuth(`/api/retro-sessions/${sessionId}/actions?project_id=${projectId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: text, assignee_id: newActionAssigneeId || null }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json() as { data: RetroActionRecord };
      setActions((prev) => [...prev, json.data]);
      setNewActionText('');
      setNewActionAssigneeId('');
    } catch {
      setAddActionError(t('addActionFailed'));
    } finally {
      setAddingAction(false);
    }
  }

  // B3(9f27af8f): 완료 토글 — PATCH /api/retro-sessions/:id/actions/:action_id
  async function toggleActionStatus(action: RetroActionRecord) {
    if (!projectId) return;
    const nextStatus = action.status === 'done' ? 'open' : 'done';
    setTogglingActionId(action.id);
    setAddActionError(null);
    try {
      const res = await fetchWithAuth(`/api/retro-sessions/${sessionId}/actions/${action.id}?project_id=${projectId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json() as { data: RetroActionRecord };
      setActions((prev) => prev.map((item) => item.id === action.id ? json.data : item));
    } catch {
      setAddActionError(t('addActionFailed'));
    } finally {
      setTogglingActionId(null);
    }
  }

  async function exportSession() {
    if (!projectId) return;
    try {
      const res = await fetchWithAuth(`/api/retro-sessions/${sessionId}/export?project_id=${projectId}`);
      // story #3638(유나 §8 별건 21건 — 이 문서의 v2.1 스캐너가 새로 잡은 자리) — 「내보내기」
      // 클릭이 실패해도 아무 일도 안 일어난 것처럼 보이던 자리(문구 0). exportCopied와
      // 동형 신규 1키.
      if (!res.ok) { addToast({ title: t('exportFailed'), type: 'error' }); return; }
      const json = await res.json() as { data: { markdown: string } };
      // story #3986(클래스 «거짓 성공 표시») — export 자체(fetch)와 클립보드 복사는
      // 다른 실패축이다. 공용 헬퍼로 클립보드만 정직하게 갈라 정본 문구로 알린다.
      const result = await copyTextSafely(json.data.markdown);
      if (!result.ok) {
        setExportCopyFailedMarkdown(json.data.markdown);
        addToast({ title: tc('copyFailedSelectManually'), type: 'error' });
        return;
      }
      setExportCopyFailedMarkdown(null);
      addToast({ title: t('exportCopied'), type: 'success' });
    } catch {
      addToast({ title: t('exportFailed'), type: 'error' });
    }
  }

  // 유나 가디언 should-fix: phaseCollect/Action/Closed는 이모지 프리픽스 재사용이라 stagePriority(무이모지)와
  // 한 스테퍼 안에서 불일치 — 스테퍼 전용 de-emoji 라벨로 분리(phaseX 키는 다른 소비부 없어 그대로 둠).
  type StageTranslationKey = 'stageCollect' | 'stagePriority' | 'stageAction' | 'stageClosed';
  const STAGE_KEYS: Record<VisibleStage, StageTranslationKey> = {
    collect: 'stageCollect',
    priority: 'stagePriority',
    action: 'stageAction',
    closed: 'stageClosed',
  };

  const currentPhase = session?.phase as RetroSessionPhase | undefined;
  const currentStage = currentPhase ? PHASE_TO_STAGE[currentPhase] : undefined;
  const nextStage = currentStage ? STAGE_NEXT[currentStage] : undefined;
  const prevStage = currentStage ? STAGE_PREV[currentStage] : undefined;
  const canAddItems = currentStage === 'collect';
  const canVote = currentStage === 'priority';
  const canMerge = currentStage === 'priority';
  const canAddActions = currentStage === 'action';
  const showItems = currentStage !== undefined;
  const showActions = currentStage === 'action' || currentStage === 'closed';

  const CATEGORIES: RetroItemCategory[] = ['good', 'bad', 'improve'];
  const CATEGORY_LABEL_KEY: Record<RetroItemCategory, 'categoryGood' | 'categoryBad' | 'categoryImprove'> = {
    good: 'categoryGood',
    bad: 'categoryBad',
    improve: 'categoryImprove',
  };
  const CATEGORY_COLORS: Record<RetroItemCategory, string> = {
    good: 'text-success',
    bad: 'text-destructive',
    improve: 'text-warning-strong',
  };
  const CATEGORY_DOT_COLORS: Record<RetroItemCategory, string> = {
    good: 'bg-success',
    bad: 'bg-destructive',
    improve: 'bg-warning',
  };

  return (
    <>
      <TopBarSlot
        title={
          <div className="flex items-center gap-2">
            <Link href={`/${wsSlug}/${projSlug}/retro`} className="text-xs text-muted-foreground hover:text-foreground">
              {t('backToList')}
            </Link>
            <span className="text-muted-foreground">/</span>
            {session ? (
              <h1 className="text-sm font-medium">{session.title}</h1>
            ) : (
              <>
                {/* story #3946(유나 확認·페드루 정정) — session이 아직 안 왔을 때 Skeleton은
                    h1이 아니라 페이지 h1이 0개가 되던 gap. 시각 무변(sr-only) — 세션 제목은
                    이 시점에 아직 모른다(지어내지 않는다), retro.title(목록 화면과 같은
                    정본 키)로 자리만 채운다. */}
                <h1 className="sr-only">{t('title')}</h1>
                <Skeleton variant="text" className="h-4 w-32" />
              </>
            )}
            {session && currentStage ? (
              <Badge variant={STAGE_VARIANTS[currentStage]}>
                {t(STAGE_KEYS[currentStage])}
              </Badge>
            ) : null}
          </div>
        }
        actions={
          session ? (
            <div className="flex items-center gap-2">
              {advanceError ? <span className="text-xs text-destructive" role="alert" aria-live="assertive" aria-atomic="true">{advanceError}</span> : null}
              {prevStage ? (
                <Button variant="outline" size="sm" onClick={() => void goToStage(prevStage)} disabled={advancing}>
                  {t('previousPhase')}
                </Button>
              ) : null}
              {nextStage ? (
                <Button variant="hero" size="sm" onClick={() => void goToStage(nextStage)} disabled={advancing}>
                  {advancing ? t('advancing') : t('nextPhase')}
                </Button>
              ) : null}
              {currentStage === 'closed' ? (
                <Button variant="outline" size="sm" onClick={() => void exportSession()}>
                  {t('export')}
                </Button>
              ) : null}
            </div>
          ) : null
        }
      />

      {exportCopyFailedMarkdown ? (
        <div className="space-y-1.5 border-b border-border p-3">
          <p role="alert" className="text-xs text-destructive">{tc('copyFailedSelectManually')}</p>
          <textarea
            readOnly
            value={exportCopyFailedMarkdown}
            onFocus={(e) => e.currentTarget.select()}
            className="w-full resize-none rounded border border-border bg-background p-2 font-mono text-base lg:text-xs text-foreground"
            rows={6}
            data-testid="retro-export-copy-failed-raw-markdown"
          />
        </div>
      ) : null}
      {/* story #4130 — 고정 툴바 없음(TopBarSlot은 포털) — 로컬 스크롤 경계를 걷어내고
          셸의 단일 스크롤러(:199)가 스크롤하게 둔다. */}
      <div className="focus-inset flex flex-col">
        {/* E-SPRINT-LOOP FE(5feac498) — 셸(stepper 프레임)은 항상 렌더(핸드오프 §4①). session
            도착 전엔 중립 skeleton 칩(어느 단계인지 아직 모름)·도착 후 실제 상태로 hydrate. */}
        {session && currentStage ? (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-border px-6 py-3">
            {STAGE_ORDER.map((stage, index) => {
              const currentIndex = STAGE_ORDER.indexOf(currentStage);
              const isActive = stage === currentStage;
              const isDone = index < currentIndex;
              return (
                <div key={stage} className="flex items-center gap-1.5">
                  {index > 0 ? <span className="text-muted-foreground">›</span> : null}
                  <Badge
                    variant={isActive ? STAGE_VARIANTS[stage] : isDone ? 'success' : 'outline'}
                    className={isDone ? 'opacity-50' : ''}
                  >
                    {t(STAGE_KEYS[stage])}
                  </Badge>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-border px-6 py-3">
            {STAGE_ORDER.map((stage) => <Skeleton key={stage} className="h-5 w-14 rounded-md" />)}
          </div>
        )}

        <div className="space-y-6 p-6">
          {loadError ? (
            <EmptyState
              title={loadError}
              description={t('loadFailedDescription')}
              action={<Button variant="hero" onClick={() => void load()}>{t('retry')}</Button>}
            />
          ) : !session ? (
            // E-SPRINT-LOOP FE(5feac498) — 전체화면 blocking 게이트 제거(핸드오프 §4①): T=0에
            // 셸(위 topbar/stepper)은 이미 렌더됐고, 본문은 이 skeleton으로 즉시 구조를 예고한다.
            <RetroEntrySkeleton />
          ) : (
            <>
              {/* E-SPRINT-LOOP FE(1b9f4ecb) — 종료 단계 = sprint-close 종합 cockpit(핸드오프 §4 A안).
                  hypotheses[]가 있으면(HypothesisSprintLink 배선 후) N-가설 cockpit이 레거시
                  단일 sprintOutcome 카드를 대체 — 없으면(BE 미착지·현재 상태) 레거시 카드 그대로
                  fallback해 회귀 0을 보장한다.
                  E-SPRINT-LOOP FE(5feac498) — T=session(round-1) hydrate 후에도 sprint 의존
                  데이터(round-2: hypotheses/outcome)가 아직이면 섹션 skeleton(§4 T=sprint 표기). */}
              {currentStage === 'closed' && hypotheses.length > 0 ? (
                <SprintCloseCockpit
                  hypotheses={hypotheses}
                  synthesis={synthesis}
                  nextHypotheses={nextHypotheses}
                  onGenerateSynthesis={handleGenerateSynthesis}
                  onAdoptRecommendation={handleAdoptRecommendation}
                />
              ) : currentStage === 'closed' && (hypothesesLoading || outcomeLoading) ? (
                <div className="space-y-2.5">
                  <Skeleton variant="text" className="h-3.5 w-40" />
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {[0, 1].map((i) => (
                      <div key={i} className="space-y-2 rounded-xl border border-border bg-card p-3.5">
                        <Skeleton variant="text" className="h-3.5 w-4/5" />
                        <Skeleton variant="text" className="h-3 w-2/5" />
                      </div>
                    ))}
                  </div>
                </div>
              ) : sprintOutcome ? (
                <div className="space-y-2">
                  <p className="text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">{t('linkedSprintOutcome')}</p>
                  <OutcomeResultCard
                    status={sprintOutcome.status}
                    hypothesis={sprintOutcome.hypothesis}
                    result={sprintOutcome.result}
                    pendingMetricLabel={sprintOutcome.metric}
                  />
                </div>
              ) : null}

              {/* 진행 단계(수집/우선순위/액션) 얇은 evidence 스트립(핸드오프 §4·목업 PART 5) —
                  종료 cockpit의 무거운 결과 프레임이 sentiment 수집을 압도하지 않도록 분리. */}
              {currentStage !== 'closed' ? <EvidenceStrip hypotheses={hypotheses} /> : null}

              {/* Items grid */}
              {showItems ? (
                <div className="space-y-2">
                  {canMerge ? <p className="text-xs text-muted-foreground">{t('mergeHint')}</p> : null}
                  {groupError ? <p className="text-xs text-destructive" role="alert" aria-live="assertive" aria-atomic="true">{groupError}</p> : null}
                  <DndContext sensors={dndSensors} onDragEnd={handleItemDragEnd}>
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                      {CATEGORIES.map((category) => {
                        // B2(9f27af8f): top-level만 렌더(child는 부모 카드 내부에서만 표시).
                        const categoryItems = items.filter((item) => item.category === category && !item.parent_item_id);
                        return (
                          <div key={category} className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
                            <h2 className={cn('flex items-center gap-1.5 text-sm font-semibold', CATEGORY_COLORS[category])}>
                              <span className={cn('h-2 w-2 rounded-full', CATEGORY_DOT_COLORS[category])} aria-hidden />
                              {t(CATEGORY_LABEL_KEY[category])}
                            </h2>

                            <div className="flex-1 space-y-2">
                              {categoryItems.length === 0 ? (
                                <p className="text-xs text-muted-foreground">{t('noItems')}</p>
                              ) : (
                                categoryItems.map((item) => (
                                  <MergeableItemCard
                                    key={item.id}
                                    item={item}
                                    hasVoted={votedItemIds.has(item.id)}
                                    canVote={canVote}
                                    canMerge={canMerge}
                                    childItems={items.filter((child) => child.parent_item_id === item.id)}
                                    onVote={voteItem}
                                    onUngroup={ungroupItem}
                                    t={t}
                                  />
                                ))
                              )}
                            </div>

                            {canAddItems ? (
                              <div className="space-y-2 border-t border-border pt-3">
                                {addItemError ? <p className="text-xs text-destructive" role="alert" aria-live="assertive" aria-atomic="true">{addItemError}</p> : null}
                                <OperatorTextarea
                                  value={newItemText[category]}
                                  onChange={(e) => setNewItemText((prev) => ({ ...prev, [category]: e.target.value }))}
                                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void addItem(category); } }}
                                  placeholder={t('addItemPlaceholder')}
                                  rows={2}
                                />
                                <Button
                                  variant="hero"
                                  size="sm"
                                  onClick={() => void addItem(category)}
                                  disabled={!newItemText[category].trim() || addingItem === category}
                                  className="w-full"
                                >
                                  {addingItem === category ? tc('adding') : t('addItem')}
                                </Button>
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </DndContext>
                </div>
              ) : null}

              {/* B1(9f27af8f): discuss = 비차단 옵셔널 메모(로컬 전용, BE 영속 모델 없음 — 정직하게 미저장 고지) */}
              {currentStage === 'action' ? (
                <details className="rounded-xl border border-dashed border-border bg-card p-4">
                  <summary className="cursor-pointer text-sm font-medium text-foreground">{t('discussNotesLabel')}</summary>
                  <p className="mt-1 text-xs text-muted-foreground">{t('discussNotesHint')}</p>
                  <OperatorTextarea
                    value={discussNotes}
                    onChange={(e) => setDiscussNotes(e.target.value)}
                    rows={3}
                    placeholder={t('discussNotesPlaceholder')}
                    className="mt-2"
                  />
                </details>
              ) : null}

              {/* Actions section */}
              {showActions ? (
                <div className="rounded-xl border border-border bg-card p-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-foreground">{t('actions')}</h2>
                    {actions.length > 0 ? (
                      <Badge variant="outline">
                        {t('actionProgress', { done: actions.filter((a) => a.status === 'done').length, total: actions.length })}
                      </Badge>
                    ) : null}
                  </div>

                  {actions.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t('noActions')}</p>
                  ) : (
                    <div className="space-y-2">
                      {actions.map((action) => {
                        const isDone = action.status === 'done';
                        return (
                          // [SID:4311 PR 2 · 유나 390 실측] 담당 칩(nowrap)에 꼬리가 붙으면 폭이 커져 제목이 한두 글자씩 여러 줄로 깨졌다 → 줄 넘김 허용:
                          // 제목이 12rem보다 좁아지면 칩이 제목 아래 줄로 내려간다(칩은 nowrap 그대로 · 꼬리 온전) · 넓은 화면은 한 줄 그대로.
                          <div key={action.id} data-testid="retro-action-row" className="flex flex-wrap items-start gap-x-2 gap-y-1 rounded-lg border border-border bg-background px-3 py-2">
                            <button
                              type="button"
                              role="checkbox"
                              aria-checked={isDone}
                              aria-label={action.title}
                              onClick={() => void toggleActionStatus(action)}
                              disabled={togglingActionId === action.id}
                              className={cn(
                                'flex h-5 w-5 shrink-0 items-center justify-center rounded border transition',
                                isDone ? 'border-success bg-success-tint text-success' : 'border-input bg-transparent',
                              )}
                            >
                              {isDone ? <Check className="size-ds-icon-sm" aria-hidden /> : null}
                            </button>
                            <p className={cn('min-w-0 flex-1 basis-[12rem] break-keep text-sm', isDone ? 'text-muted-foreground line-through' : 'text-foreground')}>
                              {action.title}
                            </p>
                            <Badge variant="chip">
                              {/* [SID:4300] 배정됐는데 목록(활성만 · 배정 선택지)에 없던 담당자가 «미배정»으로 보이던 거짓 — 표에 있으면 이름(빔 =
                                  «이름 없는 구성원»), 없으면 조직 범위(비활성 포함)로 보충, 그래도 없으면 «알 수 없는 구성원». 받는 동안 빈 칩. */}
                              {action.assignee_id
                                ? (actionAssigneeLabels.get(action.assignee_id) ?? actionAssigneeLabel(action.assignee_id))
                                : t('actionUnassigned')}
                            </Badge>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {canAddActions ? (
                    <div className="space-y-2 border-t border-border pt-3">
                      {addActionError ? <p className="text-xs text-destructive" role="alert" aria-live="assertive" aria-atomic="true">{addActionError}</p> : null}
                      <div className="flex flex-wrap gap-2">
                        <OperatorInput
                          type="text"
                          value={newActionText}
                          onChange={(e) => setNewActionText(e.target.value)}
                          onKeyDown={(e) => { if (e.key === 'Enter') void addAction(); }}
                          placeholder={t('addActionPlaceholder')}
                          className="flex-1"
                        />
                        <OperatorSelect value={newActionAssigneeId} onChange={(e) => setNewActionAssigneeId(e.target.value)} className="w-auto">
                          <option value="">{t('actionUnassigned')}</option>
                          {((pickable) => { const labels = memberOptionLabels(pickable, tc); return pickable.map((member) => (
                            <option key={member.id} value={member.id}>{labels.get(member.id)}</option>
                          )); })(members.filter((member) => !isSystemPublisher(member.runtime_type)))}
                        </OperatorSelect>
                        <Button
                          variant="hero"
                          size="sm"
                          onClick={() => void addAction()}
                          disabled={!newActionText.trim() || addingAction}
                        >
                          {addingAction ? tc('adding') : t('addAction')}
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>

    </>
  );
}
