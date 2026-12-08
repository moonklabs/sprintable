'use client';

import type { ComponentType } from 'react';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Check, ChevronDown, LayoutGrid, LayoutList, Search, Workflow, Plus } from 'lucide-react';
import { DndContext, DragEndEvent, KeyboardSensor, PointerSensor, useSensor, useSensors, DragOverlay, closestCenter } from '@dnd-kit/core';
import { KEYBOARD_SENSOR_OPTIONS, buildDndAccessibility, useKeyboardDropRefocus } from './board-dnd';
import { HeadFilterFold, useHeadFold } from './board-head-fold';
import { Button } from '@/components/ui/button';
import { isSystemPublisher } from '@/lib/runtime-capabilities';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { MenuSearchInput } from '@/components/ui/menu-search-input';
import { useRenderNonce } from '@/hooks/use-render-nonce';
import { useIsMobile } from '@/hooks/use-mobile';
import { useOrgSyncVersion } from '@/lib/project-context-client';
import { useOrgDomainLabels } from '@/hooks/use-org-domain-labels';
import { useMemberNameFallback } from '@/hooks/use-member-name-fallback';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useToast } from '@/components/ui/toast';
import { useDashboardContext } from '@/app/dashboard/dashboard-shell';
import { useSseNotifications } from '@/hooks/use-sse-notifications';
import { KanbanColumn } from './kanban-column';
import { KanbanTrustColumn } from './kanban-trust-column';
import { KanbanListView } from './kanban-list-view';
import { KanbanColumnsSkeleton, KanbanListRowsSkeleton, KanbanSkeleton } from './kanban-skeleton';
import { StoryDetailPanel } from './story-detail-panel';
import { StoryCard } from './story-card';
import { COLUMNS, TRUST_COLUMNS, TRUST_COLUMN_TO_STATUS, TRUST_COLUMN_FEEDER_STATUSES, normalizeAssigneePatch, type KanbanStory, type KanbanSprint, type KanbanEpic, type KanbanMember, type ColumnId, type TrustColumnId, type DependencyEdge, type GateItem, type LineStatusSummary } from './types';
import type { LabelData } from '@/components/ui/label-chip';
import { fetchWithAuth } from '@/lib/db/client';
import { memberDisplayLabel, memberNameById, memberRowLabels } from '@/lib/member-display';

/**
 * 터치는 드래그를 절대 시작하지 않게 — pointerType !== 'touch'만 드래그 활성(0d142311 prod 재발 근본 fix).
 * 마우스/펜 = 8px 드래그 유지 / 터치 = 센서 무시 → 네이티브 스크롤(touch-action pan-x pan-y 보장).
 * 타이밍 disambiguation(TouchSensor delay/tolerance) 포기·deterministic. 하이브리드(터치 노트북)도 마우스 드래그 유지.
 */
class MousePointerSensor extends PointerSensor {
  static activators = [
    {
      eventName: 'onPointerDown' as const,
      // 좌클릭만 드래그(button===0) — 우/휠/보조 클릭은 dnd 게이트(산티아고 QA RC·dnd-kit 기본 PointerSensor 동등).
      handler: ({ nativeEvent }: { nativeEvent: PointerEvent }) =>
        nativeEvent.isPrimary && nativeEvent.button === 0 && nativeEvent.pointerType !== 'touch',
    },
  ];
}

type DragOverlayCompatProps = {
  children?: React.ReactNode;
  adjustScale?: boolean;
  className?: string;
  dropAnimation?: unknown;
  modifiers?: unknown[];
  style?: React.CSSProperties;
  transition?: string | undefined;
  wrapperElement?: keyof React.JSX.IntrinsicElements;
  zIndex?: number;
};
const DragOverlayCompat = DragOverlay as unknown as ComponentType<DragOverlayCompatProps>;

interface Task {
  id: string;
  title: string;
  status: string;
}

interface KanbanBoardProps {
  projectId?: string;
  wsSlug: string;
  projSlug: string;
  /** story #4888 — 머리 줄 맨 앞에 서는 것(렌즈 칩). 있으면 렌즈 + 필터 + 보기 전환이 한 줄이다(폰은 가로로 미는 한 줄). */
  headLead?: React.ReactNode;
}

// story #4888 — 보드 머리 줄의 틀(불러오는 동안의 자리 표시와 실제 머리가 같은 틀이라 칩이 안 흔들린다)
// story #4923 — 낮은 창(높이 ≤ 520 · 맥 앱 작은 창 1100×420 · 데스크톱 폭 lg 이상만 — 폰 가로 보기는 그대로)에서 · story 4945: 한계를 520 → 600으로(맥 앱 웹 영역 539에서 열이 카드 2장뿐이었다 — 같은 간격 토큰만, 새 모양 0) 머리 높이 44 → 약 38(줄 하나 34 + 위아래 여백 4). 줄이 넘칠 때 거르기를 «거르기 · n» 단추 하나로 접는 것은 높이가 아니라 머리 폭 몫이다(board-head-fold.tsx).
const BOARD_HEAD_CLASS = 'focus-inset flex touch:min-h-ds-touch flex-shrink-0 flex-nowrap items-center gap-2 overflow-x-auto border-b border-border px-4 py-1.5 lg:[@media(max-height:600px)]:min-h-9 lg:[@media(max-height:600px)]:py-0.5 lg:flex-wrap lg:overflow-visible';

// WIP limit localStorage 키
function wipLimitKey(projectId: string | undefined, status: string): string {
  return `wip_limit_${projectId ?? 'default'}_${status}`;
}

// Done 컬럼 collapse localStorage
function doneCollapseKey(projectId: string | undefined): string {
  return `done_collapsed_${projectId ?? 'default'}`;
}

function loadDoneCollapse(projectId: string | undefined): boolean {
  if (typeof window === 'undefined') return false;
  return localStorage.getItem(doneCollapseKey(projectId)) === 'true';
}

function saveDoneCollapse(projectId: string | undefined, collapsed: boolean): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem(doneCollapseKey(projectId), String(collapsed));
}

function loadWipLimit(projectId: string | undefined, status: string): number | null {
  if (typeof window === 'undefined') return null;
  const raw = localStorage.getItem(wipLimitKey(projectId, status));
  if (raw === null) return null;
  const n = parseInt(raw, 10);
  return isNaN(n) ? null : n;
}

/** story #4888 — a column read to its end while a browser-side filter is on: page size (the route's maximum) and the most pages one column is read for (2,500 cards) */
const COMPLETE_PAGE_SIZE = 100;
// `done` page size, for every `done` request (first page, «더 보기», read-to-the-end). The backend board query (repositories/story.py list_board) serves at most 10 `done` cards per request and only those of the last 7 days,
// and the route asks for one more than `limit` to learn whether a next page exists: with limit 10 (or 100) it got 10 rows back, concluded «no next page» and sent no cursor — `done` could never page. 9 + 1 = 10 keeps the cursor honest.
const DONE_PAGE_SIZE = 9;
const COMPLETE_MAX_PAGES = 25;

function saveWipLimit(projectId: string | undefined, status: string, limit: number | null): void {
  if (typeof window === 'undefined') return;
  if (limit === null) {
    localStorage.removeItem(wipLimitKey(projectId, status));
  } else {
    localStorage.setItem(wipLimitKey(projectId, status), String(limit));
  }
}

// story #2933 H4 — doneCollapseKey와 동형 localStorage 패턴(project별).
function axisModeKey(projectId: string | undefined): string {
  return `board_axis_mode_${projectId ?? 'default'}`;
}

// PO 긴급 fix(선생님 지적, 2026-08-22) — 방향서 P0-04 원문 «5-status를 보조 뷰로 남기고
// 기본 상태는 신뢰 파이프라인으로» = 기본값은 'trust'가 스펙. localStorage 미설정 시 'status'로
// 낙하하던 게 실측 결함(#2933 done 선언 당시 전원이 놓친 사각) — 명시적으로 저장된 'status'
// 선택만 존중하고, 그 외(미설정 포함)엔 'trust'로 낙하한다.
function loadAxisMode(projectId: string | undefined): 'status' | 'trust' {
  if (typeof window === 'undefined') return 'trust';
  return localStorage.getItem(axisModeKey(projectId)) === 'status' ? 'status' : 'trust';
}

function saveAxisMode(projectId: string | undefined, mode: 'status' | 'trust'): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem(axisModeKey(projectId), mode);
}

export function KanbanBoard({ projectId, wsSlug, projSlug, headLead }: KanbanBoardProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  // story #2545(카디르 라이브 재QA 5단계) — org 불일치 자동교정(switch-org)이 이 fetchData
  // *後* 성공하면 projectId는 안 바뀌므로 재요청 트리거가 없었다. 다른 opt-in 컴포넌트들과
  // 동일 패턴 — orgSyncVersion을 트리거 effect 의존성에 얹는다.
  const orgSyncVersion = useOrgSyncVersion();
  const t = useTranslations('board');
  // story #4284 — 이름 없는 구성원 표시(common.memberUnnamed · lib/member-display).
  const tc = useTranslations('common');
  const locale = useLocale();
  const { addToast } = useToast();
  const [transitionError, setTransitionError] = useState<string | null>(null);
  // story #2154 — 이 배너는 4초 후 자동 setTransitionError(null)로만 해소되고, 재시도 直前에
  // 명시적으로 null 리셋하지 않는다(#2400이 남긴 latent gap). 4초 내 동일 사유가 재발하면
  // 텍스트가 안 바뀌어 재낭독이 안 될 수 있던 것을 nonce-key로 구조적으로 막는다.
  const [transitionErrorNonce, bumpTransitionErrorNonce] = useRenderNonce();
  const [stories, setStories] = useState<KanbanStory[]>([]);
  const [sprints, setSprints] = useState<KanbanSprint[]>([]);
  // story #4171 — sprints는 첫 그림 뒤에 온다. 그 사이·실패 시 칩이 «전체 스프린트»로 거짓말하지 않게.
  const [sprintsStatus, setSprintsStatus] = useState<'loading' | 'loaded' | 'failed'>('loading');
  const [epics, setEpics] = useState<KanbanEpic[]>([]);
  const [members, setMembers] = useState<KanbanMember[]>([]);
  // story #4284(유나 판정) — 담당자 필터의 행 라벨. 이름 없는 구성원이 같은 묶음(사람 · 에이전트)에 둘 이상이면 «이름 없는 구성원 · id 앞 8자»로
  // 가른다(멘션 목록과 같은 memberRowLabels · 이 목록엔 역할이 안 보여 늘 id 꼬리). 검색 전 전체 묶음으로 매겨 검색해도 라벨이 안 바뀐다.
  const assigneeRowLabels = new Map([
    ...memberRowLabels(members.filter((m) => m.type !== 'agent'), tc, () => ''),
    ...memberRowLabels(members.filter((m) => m.type === 'agent'), tc, () => ''),
  ]);
  const assigneeRowLabel = (m: KanbanMember) => assigneeRowLabels.get(m.id) ?? memberDisplayLabel(m.name, tc);
  // [SID:4300] 프로젝트 구성원 목록을 한 번이라도 받아 봤는지(성공 · 실패 모두) — 이름표 조직 범위 보충의 «없음» 판단 시점.
  // `loading`에 묶지 않는다: 다시 불러오는 동안 조직 이름이 잠깐 빠졌다 돌아오는 깜빡임을 안 만든다.
  const [membersLoaded, setMembersLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  // story #4307(유나 · PO 10:42Z) — 첫 불러오기가 끝났는지. 전면 스켈레톤(툴바까지 갈아끼움)은 첫 불러오기에만 — 그 뒤 스프린트 · 담당자 필터로
  // 다시 불러올 때는 툴바를 그대로 둔다(예전엔 툴바째 사라져 필터 버튼으로 돌아갈 초점이 body로 빠지고 보드 전체가 깜빡였다).
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  // story #4307(PO 10:51Z) — 스토리 목록(보드 몸통) 불러오기 실패. 예전엔 5xx면 빈 컬럼(«스토리 없음»이라는 거짓)이, 망 오류면 옛 필터의
  // 카드가 새 필터 칩 아래 그대로 남았다. 실패면 컬럼 자리에 오류 + «다시 시도»(busy는 풀림). 늦게 실패한 옛 요청은 runId로 무시.
  const [storiesLoadFailed, setStoriesLoadFailed] = useState(false);
  // CB-S4: status별 total count + cursor
  const [columnTotals, setColumnTotals] = useState<Record<string, number>>({});
  const [columnCursors, setColumnCursors] = useState<Record<string, string | null>>({});
  // story #4888 — set once a browser-side filter is used while a column still has more: from then on the columns are read to their end (see fetchAllPagesOfStatus)
  // The project that read-to-the-end was switched on for: `loadAllPages` is false at once when the project changes (no full read of the new project before a reset effect runs).
  const [loadAllFor, setLoadAllFor] = useState<string | null | undefined>(null);
  const loadAllPages = loadAllFor === projectId;
  // The project the cursors in `columnCursors` were read for — right after a project switch they are still the old project's, and must not switch read-to-the-end on for the new one.
  const [cursorsFor, setCursorsFor] = useState<string | null | undefined>(null);
  const [loadingMoreColumns, setLoadingMoreColumns] = useState<Record<string, boolean>>({});
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [epicsNextCursor, setEpicsNextCursor] = useState<string | null>(null);
  const [storyTasksNextCursor, setStoryTasksNextCursor] = useState<string | null>(null);
  // story #3703(FE 완전성-정직) — /api/tasks의 meta.totalCount(story_id 지정 시 BE 항상
  // 반환). 기존에도 fetch는 하고 있었지만 nextCursor만 뽑고 이 값은 버렸다.
  const [storyTasksTotalCount, setStoryTasksTotalCount] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadingMoreEpics, setLoadingMoreEpics] = useState(false);
  const [loadingMoreStoryTasks, setLoadingMoreStoryTasks] = useState(false);
  // story #3709(FE 완전성-정직, 3704 후속) — 조회 中(응답 前)엔 tasks=[]·totalCount=null이라
  // StoryDetailPanel이 "정말 0개"와 구별을 못 했다 — 이 플래그로 「불러오는 중」을 그린다.
  const [storyTasksLoading, setStoryTasksLoading] = useState(false);
  // story #3704(유나 발견+카디르 비블로커, #4054 재리뷰 中) — handleStoryClick은 이벤트
  // 핸들러라 형제(epic-swimlane-board.tsx/flow-node-story-panel.tsx)처럼 effect cleanup의
  // `cancelled` 클로저를 못 쓴다(재실행을 트리거할 의존성 배열이 없다) — 대신 클릭마다
  // 증가시키는 요청 순번으로 "가장 최근 클릭의 응답만 반영"을 흉내낸다.
  const storyTasksRequestRef = useRef(0);
  // story #4171 — fetchData 실행 순번. 새 실행이 시작되면 이전 실행의 늦은 결과를 버린다.
  const fetchRunRef = useRef(0);

  const selectedSprintId = searchParams.get('sprint_id') ?? '';
  // story #4171 — 목록은 이미 selectedSprintId로 필터돼 떠 있다. sprints 목록이 오기 전엔 «불러오는
  // 중», 실패·목록에 없음이면 «선택한 스프린트»(필터가 걸려 있다는 사실은 그대로 말한다).
  const sprintChipLabel = !selectedSprintId
    ? t('allSprints')
    : sprints.find((s) => s.id === selectedSprintId)?.title
      ?? (sprintsStatus === 'loading' ? t('sprintChipLoading') : t('sprintChipSelected'));
  const selectedEpicId = searchParams.get('epic_id') ?? '';
  const selectedAssigneeId = searchParams.get('assignee_id') ?? '';

  const [searchQuery, setSearchQuery] = useState('');
  const [showSearch, setShowSearch] = useState(false);
  const [assigneeTypeFilter, setAssigneeTypeFilter] = useState<'' | 'human' | 'agent'>('');
  // story #3043(PO+유나 IA 확定 ⓒ, 2026-08-25) — 예전엔 이 state가 뷰포트 무관 'board'로
  // 하드코딩돼 있었다(유나 실측: flow-client의 view='list' 세그로 진입해도 여기서 다시
  // 'board'로 떨어져 3.55배 가로 overflow가 재발 — 이름이 같은 두 「board/list」 개념 충돌).
  // null=아직 사용자가 명시로 안 고름(URL이나 클릭 없음) → isMobile로 유도한 기본값을 쓴다.
  // 사용자가 토글 버튼을 누르면(setViewMode 직접 호출) 그 이후엔 뷰포트 변화와 무관하게
  // 그 선택을 고정 존중(flow-client.tsx의 `?view=` 우선·isMobile 폴백과 동일한 위계).
  const [viewModeOverride, setViewMode] = useState<'board' | 'list' | null>(null);
  const isMobile = useIsMobile();
  const viewMode = viewModeOverride ?? (isMobile ? 'list' : 'board');
  // story #2933 H4(P0-H) — 5-status/6단계 신뢰축 컬럼 축 토글. viewMode(board/list)와 직교
  // (list 뷰는 이번 슬라이스 스코프 밖 — trust 축은 board 렌더 안에서만). doneCollapsed와
  // 동형 localStorage 패턴(project별) — 재방문해도 마지막 선택 유지.
  const [axisMode, setAxisMode] = useState<'status' | 'trust'>('trust');
  useEffect(() => {
    setAxisMode(loadAxisMode(projectId));
  }, [projectId]);
  const handleSetAxisMode = useCallback((next: 'status' | 'trust') => {
    setAxisMode(next);
    saveAxisMode(projectId, next);
  }, [projectId]);
  const [sprintSearch, setSprintSearch] = useState('');
  const [epicSearch, setEpicSearch] = useState('');
  const [assigneeSearch, setAssigneeSearch] = useState('');

  const updateFilter = useCallback((key: string, value: string) => {
    const params = new URLSearchParams(searchParams.toString());
    if (value) params.set(key, value);
    else params.delete(key);
    const storyId = searchParams.get('story');
    if (storyId) params.set('story', storyId);
    router.replace(`/${wsSlug}/${projSlug}/flow${params.size > 0 ? `?${params.toString()}` : ''}`, { scroll: false });
  }, [router, searchParams, wsSlug, projSlug]);

  // BOARD-03: done 컬럼 collapse 상태
  const [doneCollapsed, setDoneCollapsed] = useState(false);

  useEffect(() => {
    setDoneCollapsed(loadDoneCollapse(projectId));
  }, [projectId]);

  const handleToggleDoneCollapse = useCallback(() => {
    setDoneCollapsed((prev) => {
      const next = !prev;
      saveDoneCollapse(projectId, next);
      return next;
    });
  }, [projectId]);

  // AC1/AC5: WIP limit 상태 — 컬럼별 { limit: number|null, editing: boolean, draft: string }
  const [wipLimits, setWipLimits] = useState<Record<string, { limit: number | null; editing: boolean; draft: string }>>(() => {
    const initial: Record<string, { limit: number | null; editing: boolean; draft: string }> = {};
    for (const col of COLUMNS) {
      initial[col.id] = { limit: null, editing: false, draft: '' };
    }
    return initial;
  });

  // 클라이언트 마운트 후 localStorage에서 WIP limit 로드
  useEffect(() => {
    setWipLimits((prev) => {
      const next = { ...prev };
      for (const col of COLUMNS) {
        const stored = loadWipLimit(projectId, col.id);
        next[col.id] = { limit: stored, editing: false, draft: stored !== null ? String(stored) : '' };
      }
      return next;
    });
  }, [projectId]);

  const [executionMap, setExecutionMap] = useState<Record<string, { status: string; rule_name?: string | null; completed_at?: string | null }>>({});
  const [blockedByMap, setBlockedByMap] = useState<Record<string, string[]>>({});
  const [orgLabels, setOrgLabels] = useState<LabelData[]>([]);
  const [storyLabelsMap, setStoryLabelsMap] = useState<Record<string, LabelData[]>>({});
  const [selectedLabelIds, setSelectedLabelIds] = useState<string[]>([]);
  const [labelSearch, setLabelSearch] = useState('');
  const [storyGatesMap, setStoryGatesMap] = useState<Record<string, { id: string; gate_type: string; status: string }[]>>({});
  const [storyLineMap, setStoryLineMap] = useState<Record<string, LineStatusSummary>>({});

  const [selectedStory, setSelectedStory] = useState<KanbanStory | null>(null);
  const selectedStoryRef = useRef<KanbanStory | null>(null);
  selectedStoryRef.current = selectedStory;
  const [storyTasks, setStoryTasks] = useState<Task[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);

  // 드래그는 non-touch pointer(마우스/펜)만 8px 이동으로 시작. 터치는 센서가 잡지 않아
  // 네이티브 스크롤만 동작(0d142311: PointerSensor가 터치도 잡던 + TouchSensor 타이밍 fragile 근본 제거).
  // 모바일 status 변경은 long-press 메뉴/드롭다운 경로 — touch-drag-reorder 상실은 product intent.
  const sensors = useSensors(
    useSensor(MousePointerSensor, { activationConstraint: { distance: 8 } }),
    // 4908 키보드 끌기: Space로 집고 ↑↓←→로 옮기고 Space/Enter로 놓고 Esc로 취소(Enter 단독은 «열기»라 집지 않는다). 잠긴(파생) 열은 놓을 자리가 아니라 건너뛴다(droppable disabled).
    useSensor(KeyboardSensor, KEYBOARD_SENSOR_OPTIONS),
  );

  const epicMap: Record<string, string> = {};
  for (const e of epics) epicMap[e.id] = e.title;
  const projectMemberMap: Record<string, KanbanMember> = {};
  for (const m of members) {
    projectMemberMap[m.id] = m;
    const userId = (m as unknown as { user_id?: string | null }).user_id;
    if (userId) projectMemberMap[userId] = m;
  }

  // CB-S4: status별 stories fetch helper
  const fetchStoriesByStatus = useCallback(async (status: string, cursor?: string, pageSize?: number): Promise<{ stories: KanbanStory[]; total: number; nextCursor: string | null; ok: boolean }> => {
    const params = new URLSearchParams();
    if (projectId) params.set('project_id', projectId);
    if (selectedSprintId) params.set('sprint_id', selectedSprintId);
    if (selectedAssigneeId) params.set('assignee_id', selectedAssigneeId);
    // story #4888 — the list API already filters by goal (epic) on the server: send it, so the cursor pages are the filtered set (no read-to-end needed for this filter).
    if (selectedEpicId) params.set('epic_id', selectedEpicId);
    params.set('status', status);
    params.set('limit', String(status === 'done' ? DONE_PAGE_SIZE : (pageSize ?? 20)));
    if (cursor) params.set('cursor', cursor);
    const res = await fetchWithAuth(`/api/stories?${params}`);
    if (!res.ok) return { stories: [], total: 0, nextCursor: null, ok: false };
    // RC: 헤더 대신 JSON body meta에서 cursor/total 읽기 (proxy 헤더 strip 방지)
    // story #3761 후속(카디르 QA 지적, PR#4109 검수 中 발견) — 은퇴한 `total` 대신 정본
    // `totalCount` 읽기. 이 status 기반 호출은 buildCursorPageMeta 경로(pagination.ts)를
    // 타는데 그 meta엔 애초 total/totalCount 자체가 없다(hasMore/nextCursor만) — 이름을
    // 무엇으로 읽든 항상 undefined라 `?? stories.length` 폴백이 그대로 걸린다(동작 무변,
    // 순수 낱말 정본화).
    const json = await res.json() as { data?: KanbanStory[]; meta?: { nextCursor?: string | null; hasMore?: boolean; totalCount?: number | null } };
    const stories = json.data ?? [];
    const nextCursor = json.meta?.nextCursor ?? null;
    const total = json.meta?.totalCount ?? stories.length;
    return { stories, total, nextCursor, ok: true };
  }, [projectId, selectedSprintId, selectedAssigneeId, selectedEpicId]);

  // story #4888 (UI-5 «하다 나온 결함») — a filter that runs in the browser (목표 · 종류 · 라벨 · 검색) only sees the stories that are loaded: the first page of a column is 20 cards
  // (done: 10), so with such a filter on, card 21 onward silently dropped out of the result and the column number was the loaded count. While one of those filters is on, a column is
  // read to its end (pages of 100 — the most the route gives — up to COMPLETE_MAX_PAGES); a column that still has more after that keeps its cursor, so its number says «N+».
  const fetchAllPagesOfStatus = useCallback(async (status: string): Promise<{ stories: KanbanStory[]; total: number; nextCursor: string | null; ok: boolean }> => {
    const all: KanbanStory[] = [];
    let cursor: string | undefined;
    let next: string | null = null;
    for (let page = 0; page < COMPLETE_MAX_PAGES; page++) {
      const r = await fetchStoriesByStatus(status, cursor, COMPLETE_PAGE_SIZE);
      if (!r.ok) return { stories: all, total: all.length, nextCursor: next, ok: false };
      all.push(...r.stories);
      next = r.nextCursor;
      if (!next) break;
      cursor = next;
    }
    return { stories: all, total: all.length, nextCursor: next, ok: true };
  }, [fetchStoriesByStatus]);

  // E-POLISH (story 23ea0e1d): columnTotals는 fetchData에서 단 1회 세팅되므로
  // optimistic mutation이 setStories만 갱신하면 카운트 배지가 stale해진다.
  // 컬럼 멤버십을 바꾸는 모든 경로에서 이 헬퍼로 per-status total을 lockstep 조정한다.
  const adjustColumnTotal = useCallback((status: string, delta: number) => {
    setColumnTotals((prev) => ({ ...prev, [status]: Math.max(0, (prev[status] ?? 0) + delta) }));
  }, []);

  // story #2059: 보드 실시간 반영 — 새 EventSource를 여는 대신 기존 useSseNotifications의
  // extraEventNames 확장 지점을 구독한다(AC2, 이미 이 용도로 설계된 재사용 경로 —
  // hooks/use-sse-notifications.ts 자체 문서 참고). story.status_changed/assignee_changed는
  // ⚠️(2026-07-23 정정, #2139/#2132) 실제로는 _push_to_agent(member_id) 경로로 프로젝트
  // 접근 가능한 멤버에게 개별 전송된다 — org 전체에 브로드캐스트하던 publish_event()는
  // 아무도 구독하지 않던 죽은 레지스트리였고 오늘 삭제됐다(과거엔 이 코멘트가 그렇게 적어뒀으나
  // 실제 배달 경로가 아니었다). project_id 클라 필터는 여전히 그대로 필요하다(수신 대상 멤버가
  // 여러 프로젝트에 접근 가능해 필터 없이는 다른 프로젝트 카드까지 반응할 수 있음).
  // 이미 로드된(페이지네이션으로 fetch된) 카드만 in-place 패치 — 전체 재fetch를 하지 않으므로
  // 스크롤 위치·컬럼 순서가 흔들리지 않는다(AC3, #2050에서 배운 레이아웃 시프트 축과 동일 원리).
  // 아직 로드 안 된 카드(다른 컬럼 페이지네이션 밖)의 신규 진입은 이 스토리 스코프 밖으로 둔다.
  const { currentTeamMemberId, orgId, bottomDockBannerSlot, currentMemberType } = useDashboardContext();
  // story #3287([도메인탈고정·축1 Phase1]) — org별 표시 라벨 오버라이드. canonical
  // status(col.id, drag/전이/색상 전부 이걸로 판정)는 절대 안 바뀐다 — statusLabel()이
  // 있으면 그 문구로 컬럼 헤더 텍스트만 치환하고, 없으면(오버라이드 미설정) 기존
  // t(col.i18nKey) 그대로(회귀 0).
  const domainLabels = useOrgDomainLabels(orgId, locale);
  // [SID:4300] 이름표 = 프로젝트 범위 + 카드에 보이는 id(담당 · 검증자)가 거기 없을 때만 조직 범위(첫 화면 뒤 · 없을 때만 — PO 決).
  // 권한이 회수된 담당자 · 다른 프로젝트 에이전트가 카드에서 조용히 빠지던 것을 이름으로 채운다. 담당자 «고르는» 목록(members)은
  // 프로젝트 범위 그대로. OrgMember는 KanbanMember와 같은 모양({id, name, type, runtime_type} · #4284 뒤 name nullable).
  const boardNames = useMemberNameFallback(
    orgId, projectMemberMap,
    stories.flatMap((s) => [s.assignee_id, ...(s.assignee_ids ?? []), s.human_verified_by]),
    membersLoaded,
  );
  const memberMap = boardNames.memberMap as Record<string, KanbanMember>;

  // story #2137 — 카드(stories 배열)와 상세 패널(selectedStory)이 별도 state라, SSE 패치를
  // stories에만 적용하면 패널만 옛값에 고정된다(#2384·#2130과 같은 클래스의 3번째 재발 — 이번엔
  // "갱신 신호를 아예 안 듣는 표면"). patchStory 하나로 묶어 두 state를 항상 같이 갱신해
  // "한쪽만 패치" 자체를 구조적으로 불가능하게 만든다 — 이 handler에 새 이벤트 분기가 추가돼도
  // 자동으로 이 보장을 물려받는다.
  const patchStoryFromSse = useCallback((storyId: string, patch: Partial<KanbanStory>) => {
    setStories((prev) => prev.map((s) => (s.id === storyId ? { ...s, ...patch } : s)));
    setSelectedStory((prev) => (prev && prev.id === storyId ? { ...prev, ...patch } : prev));
  }, []);

  const handleBoardSseEvent = useCallback((eventName: string, data: unknown) => {
    const payload = data as {
      story_id?: string;
      project_id?: string;
      actor_id?: string;
      actor_name?: string;
      status?: string;
      assignee_id?: string | null;
      assignees?: string[];
      position?: number;
    };
    if (!payload.story_id || !payload.project_id || payload.project_id !== projectId) return;
    // 내 액션의 echo는 무시 — 이미 낙관 갱신했으므로 중복 패치·토스트 스팸을 방지한다.
    if (currentTeamMemberId && payload.actor_id === currentTeamMemberId) return;

    const existing = stories.find((s) => s.id === payload.story_id);
    if (!existing) return;

    const titleForToast = existing.title;
    if (eventName === 'story.status_changed' && payload.status && payload.status !== existing.status) {
      const newStatus = payload.status;
      patchStoryFromSse(payload.story_id, { status: newStatus });
      adjustColumnTotal(existing.status, -1);
      adjustColumnTotal(newStatus, +1);
    } else if (eventName === 'story.assignee_changed') {
      // story #2133 — normalizeAssigneePatch가 assignee_id/assignee_ids 정합을 강제한다.
      // 손으로 두 필드를 따로 계산하던 자리(#2130 근본)를 구조로 제거.
      const assigneePatch = normalizeAssigneePatch({ assignee_id: payload.assignee_id, assignee_ids: payload.assignees });
      patchStoryFromSse(payload.story_id, assigneePatch);
    } else if (eventName === 'story.position_changed' && typeof payload.position === 'number' && payload.position !== existing.position) {
      // story #2172 AC5 — BE는 이미 발행하고 있었으나(#2476) FE 구독이 없어 "프레임은 나가는데
      // 아무도 안 받는" 죽은 경로였다(#2131이 고친 "프레임이 출발조차 안 함"의 거울상). 컬럼
      // 렌더가 이미 position으로 정렬하므로(위 columnStories 계산부) position만 patch하면
      // 재정렬은 그 정렬 로직이 그대로 이어받는다 — 별도 재배치 코드 불요.
      patchStoryFromSse(payload.story_id, { position: payload.position });
    } else {
      return;
    }

    // AC4: 카드가 그냥 이동하지 않는다 — 누가 했는지 토스트로 드러낸다(안 그러면 사람은
    // 자기 화면이 오작동한 것으로 읽는다).
    const actorLabel = payload.actor_name ?? t('realtimeUnknownActor');
    addToast({
      type: 'info',
      title: eventName === 'story.status_changed'
        ? t('realtimeStatusChanged', { actor: actorLabel, title: titleForToast })
        : eventName === 'story.assignee_changed'
          ? t('realtimeAssigneeChanged', { actor: actorLabel, title: titleForToast })
          : t('realtimePositionChanged', { actor: actorLabel, title: titleForToast }),
    });
  }, [projectId, currentTeamMemberId, stories, adjustColumnTotal, addToast, t, patchStoryFromSse]);

  useSseNotifications({
    extraEventNames: ['story.status_changed', 'story.assignee_changed', 'story.position_changed'],
    onExtraEvent: handleBoardSseEvent,
  });

  const fetchData = useCallback(async () => {
    const runId = ++fetchRunRef.current;
    // story #4888 — a «더 보기» still on its way belongs to the old set (see handleLoadMore): its «loading» flag must not keep the new set's button disabled.
    setLoadingMoreColumns({});
    const stale = () => runId !== fetchRunRef.current;
    const sprintParams = projectId ? `?project_id=${projectId}` : '';
    const epicParams = new URLSearchParams();
    if (projectId) epicParams.set('project_id', projectId);
    epicParams.set('limit', '20');
    const memberParams = projectId ? `?project_id=${projectId}` : '';
    let storyIds: string[] = [];

    setLoading(true);
    setSprintsStatus('loading');
    // story #4275(E-MOBILE-SPEED · 민 기기 실측 +0.53~0.74초) — 부수 요청 중 1단 결과(story id)가 필요 없는 넷은 1단과
    // **같이** 출발한다. 의존 표(PR 본문): sprints(project_id) · dependencies/graph(인자 없음) · labels · item-labels(인자
    // 없음) · gates(pending · story) — 1단 응답 값을 안 쓴다. 실행 요약 · 라인 상태만 story id가 필요해 1단 뒤에 남는다.
    // 각 갈래는 제 실패만 삼키고(non-critical), 새 fetchData가 시작됐으면 늦게 온 결과로 새 상태를 덮지 않는다.
    // 유나 design(PR #4552) — 카드 높이를 바꾸는 배지(실행 요약·라인 상태·의존·라벨·대기 게이트)는 갈래마다 따로 반영하면
    // 카드가 여러 번 밀린다(390폭 최대 137px) — 출발만 당기고 반영은 아래에서 전부 모은 뒤 한 번에. 스프린트는 카드가 아니라
    // 필터 칩이라 오는 대로.
    const sprintsLeg = (async () => {
      try {
        const sprintsRes = await fetchWithAuth(`/api/sprints${sprintParams}`);
        if (!sprintsRes.ok) { if (!stale()) setSprintsStatus('failed'); return; }
        const json = await sprintsRes.json();
        if (!stale()) { setSprints(json.data); setSprintsStatus('loaded'); }
      } catch {
        // non-critical — 스프린트 필터 칩 드롭다운만 비어 있다(칩 라벨은 «선택한 스프린트»).
        if (!stale()) setSprintsStatus('failed');
      }
    })();
    const graphLeg = (async (): Promise<Record<string, string[]> | null> => {
      try {
        const graphRes = await fetchWithAuth('/api/dependencies/graph?item_type=story');
        if (!graphRes.ok) return null;
        const graphJson = await graphRes.json() as { edges?: DependencyEdge[] };
        const map: Record<string, string[]> = {};
        for (const edge of graphJson.edges ?? []) {
          if (edge.dep_type === 'blocks') {
            if (!map[edge.to_id]) map[edge.to_id] = [];
            map[edge.to_id].push(edge.from_id);
          }
        }
        return map;
      } catch {
        return null; // non-critical
      }
    })();
    // 라벨 정의와 스토리-라벨 연결은 서로 독립이라 함께 부르고, 짝짓기만 둘 다 온 뒤에 한다.
    const labelsLeg = (async (): Promise<{ labels: LabelData[]; byStory: Record<string, LabelData[]> | null } | null> => {
      try {
        const [labelsRes, ilRes] = await Promise.all([
          fetchWithAuth('/api/labels'),
          fetchWithAuth('/api/item-labels?item_type=story').catch(() => null),
        ]);
        if (!labelsRes.ok) return null;
        const labelsJson = await labelsRes.json() as LabelData[];
        if (!ilRes?.ok) return { labels: labelsJson, byStory: null };
        const itemLabels = await ilRes.json() as { item_id: string; label_id: string }[];
        const map: Record<string, LabelData[]> = {};
        for (const il of itemLabels) {
          const label = labelsJson.find((l) => l.id === il.label_id);
          if (label) (map[il.item_id] ??= []).push(label);
        }
        return { labels: labelsJson, byStory: map };
      } catch {
        return null; // non-critical
      }
    })();
    const gatesLeg = (async (): Promise<Record<string, { id: string; gate_type: string; status: string }[]> | null> => {
      try {
        const gatesRes = await fetchWithAuth('/api/gates?status=pending&work_item_type=story');
        if (!gatesRes.ok) return null;
        const gatesJson = await gatesRes.json() as GateItem[];
        const gmap: Record<string, { id: string; gate_type: string; status: string }[]> = {};
        for (const g of gatesJson) {
          if (!gmap[g.work_item_id]) gmap[g.work_item_id] = [];
          gmap[g.work_item_id].push({ id: g.id, gate_type: g.gate_type, status: g.status });
        }
        return gmap;
      } catch {
        return null; // non-critical
      }
    })();
    try {
      // CB-S4: status별 5회 독립 호출
      // story #3519(§16-7 2부, PO 確定 2026-09-05) — storyResults(보드의 실제 몸통, 주)와
      // epicsRes/membersRes(부수, ok?채움:방치)가 같은 Promise.all에 미격리로 묶여 있어,
      // 부수 하나가 네트워크단 reject하면 보드 주 데이터까지 조용히 텅 비었다 — 부수만 leg별로 격리한다.
      // story #4171(E-MOBILE-SPEED) — 스켈레톤은 카드 몸통(stories 5 · 카드의 goal 제목 · 담당자
      // 이름)만 기다린다. 예전엔 여기에 sprints(필터 칩 드롭다운 전용)가 같이 묶이고, 그 뒤 배지용
      // 6건이 순차로 줄 서 있어 목록이 전부 끝날 때까지 스켈레톤이었다(첫 화면 호출 폭포의 꼬리).
      const statuses = COLUMNS.map((c) => c.id);
      const [storyResults, epicsRes, membersRes] = await Promise.all([
        // story #4307 — 망 오류(throw)도 실패로 모은다(예전엔 그대로 새어 옛 카드가 남았다).
        Promise.all(statuses.map((s) => (loadAllPages ? fetchAllPagesOfStatus(s) : fetchStoriesByStatus(s)))).catch(() => null),
        fetchWithAuth(`/api/goals?${epicParams.toString()}`).catch(() => null),
        fetchWithAuth(`/api/members${memberParams}`).catch(() => null),
      ]);
      if (stale()) return;
      if (!storyResults || storyResults.some((r) => !r.ok)) {
        // 늦게 실패한 옛 요청은 위 stale 판정으로 이미 빠졌다 — 여기 온 건 지금 조건의 실패.
        setStoriesLoadFailed(true);
        return;
      }
      setStoriesLoadFailed(false);

      const allStories: KanbanStory[] = [];
      const newTotals: Record<string, number> = {};
      const newCursors: Record<string, string | null> = {};
      statuses.forEach((s, i) => {
        allStories.push(...storyResults[i].stories);
        newTotals[s] = storyResults[i].total;
        newCursors[s] = storyResults[i].nextCursor;
      });
      setStories(allStories);
      setColumnTotals(newTotals);
      setColumnCursors(newCursors);
      setCursorsFor(projectId);
      storyIds = allStories.map((s) => s.id);

      // 본문 파싱도 await라 그 사이 새 실행(프로젝트·org 전환)이 시작될 수 있다 — 파싱 뒤에도 가드.
      if (epicsRes?.ok) {
        const json = await epicsRes.json();
        if (stale()) return;
        setEpics(json.data); setEpicsNextCursor(json.meta?.nextCursor ?? null);
      }
      if (membersRes?.ok) {
        const json = await membersRes.json();
        if (stale()) return;
        setMembers(json.data);
      }
      setMembersLoaded(true);
    } finally {
      if (!stale()) {
        setLoading(false);
        setHasLoadedOnce(true);
      }
    }
    if (stale()) return;

    // 첫 그림 뒤 — story id가 필요한 두 갈래(실행 요약 · 라인 상태)만 여기서 출발한다. 나머지 넷은 위에서 1단과
    // 함께 이미 나가 있다(story #4275).

    const summaryLeg = (async (): Promise<Record<string, { status: string; rule_name?: string | null; completed_at?: string | null }> | null> => {
      if (!projectId || storyIds.length === 0) return null;
      try {
        const summaryParams = new URLSearchParams({ project_id: projectId });
        for (const sid of storyIds) summaryParams.append('story_ids', sid);
        const summaryRes = await fetchWithAuth(`/api/workflow-executions/story-summary?${summaryParams.toString()}`);
        return summaryRes.ok ? await summaryRes.json() : null;
      } catch {
        return null; // non-critical — skip silently
      }
    })();
    // S11 ①: workflow-line 상태 배치(보드 카드 badge)·N+1 0(1 fetch/200건·chunk·silent 캡 없음). storyIds 기준.
    const lineLeg = (async (): Promise<Record<string, LineStatusSummary> | null> => {
      if (storyIds.length === 0) return null;
      try {
        const chunks: string[][] = [];
        for (let i = 0; i < storyIds.length; i += 200) chunks.push(storyIds.slice(i, i + 200));
        const results = await Promise.all(chunks.map((chunk) =>
          fetchWithAuth(`/api/stories/workflow-line/status?ids=${chunk.join(',')}`)
            .then((r) => (r.ok ? (r.json() as Promise<LineStatusSummary[]>) : []))
            .catch(() => []),
        ));
        const lmap: Record<string, LineStatusSummary> = {};
        for (const arr of results) for (const s of arr) lmap[s.story_id] = s;
        return lmap;
      } catch {
        return null; // non-critical — line badge 없으면 카드는 기존대로 렌더.
      }
    })();

    const [summary, lineMap, blockedBy, labels, gates] = await Promise.all([summaryLeg, lineLeg, graphLeg, labelsLeg, gatesLeg]);
    if (!stale()) {
      // 한 번에(같은 틱의 setState들은 React가 한 렌더로 묶는다) — 카드 높이가 한 번만 바뀐다.
      if (summary) setExecutionMap(summary);
      if (lineMap) setStoryLineMap(lineMap);
      if (blockedBy) setBlockedByMap(blockedBy);
      if (labels) { setOrgLabels(labels.labels); if (labels.byStory) setStoryLabelsMap(labels.byStory); }
      if (gates) setStoryGatesMap(gates);
    }
    await sprintsLeg;
  }, [projectId, fetchStoriesByStatus, fetchAllPagesOfStatus, loadAllPages]);

  // CB-S4: 컬럼별 "더 보기" 핸들러
  const handleLoadMore = useCallback(async (status: string) => {
    const cursor = columnCursors[status];
    if (!cursor) return;
    setLoadingMoreColumns((prev) => ({ ...prev, [status]: true }));
    const runId = fetchRunRef.current;
    try {
      const result = await fetchStoriesByStatus(status, cursor);
      // story #4888 — a page that answers after the board was loaded again (goal / sprint / assignee / project changed) belongs to the old set: drop it.
      if (runId !== fetchRunRef.current) return;
      // A failed page must keep the cursor (a null cursor would say «nothing more» and hide the rest); the button stays and can be pressed again.
      if (!result.ok) return;
      setStories((prev) => [...prev, ...result.stories]);
      setColumnCursors((prev) => ({ ...prev, [status]: result.nextCursor }));
    } finally {
      if (runId === fetchRunRef.current) setLoadingMoreColumns((prev) => ({ ...prev, [status]: false }));
    }
  }, [columnCursors, fetchStoriesByStatus]);

  // story #4888 — «더 보기» of a trust column: next page of every status that feeds it and still has one.
  const handleLoadMoreTrust = useCallback(async (columnId: TrustColumnId) => {
    await Promise.all(TRUST_COLUMN_FEEDER_STATUSES[columnId].filter((st) => !!columnCursors[st]).map((st) => handleLoadMore(st)));
  }, [columnCursors, handleLoadMore]);

  useEffect(() => { void fetchData(); }, [fetchData, orgSyncVersion]);


  const handleStoryClick = useCallback(async (story: KanbanStory, { replace = false } = {}) => {
    setSelectedStory(story);
    // story #3704 blocker① — storyTasks 자신도 세 값(tasks/nextCursor/totalCount)과 한 묶음으로
    // 리셋한다. 전엔 이 줄이 빠져 있어, !res.ok(403/500 등)면 아래 if(res.ok) 블록을 통째로
    // 건너뛰고 직전 스토리의 태스크 목록이 새 스토리 패널 밑에 그대로 남았다(catch만 비웠다).
    setStoryTasks([]);
    setStoryTasksNextCursor(null);
    setStoryTasksTotalCount(null);
    // story #3709(FE 완전성-정직) — 조회 시작을 패널에 알린다(응답/실패/취소 어느 쪽이든
    // 아래에서 이 요청 자신이 마지막에 false로 내린다).
    setStoryTasksLoading(true);

    // story #3704 blocker② — 이 함수는 클릭마다 호출되는 이벤트 핸들러라 형제 두 곳처럼
    // effect cleanup의 `cancelled` 클로저를 못 쓴다. 요청 순번을 자기 클로저에 캡처해 두고,
    // 응답이 도착했을 때 "지금도 내가 최신 요청인지"를 대조 — A→B 연타에서 늦게 온 A의
    // 응답이 B 패널의 tasks/nextCursor/totalCount를 덮는 것을 막는다.
    const requestId = ++storyTasksRequestRef.current;

    // URL에 스토리 ID 반영
    const params = new URLSearchParams(searchParams);
    params.set('story', story.id);
    if (replace) {
      router.replace(`?${params.toString()}`, { scroll: false });
    } else {
      router.push(`?${params.toString()}`, { scroll: false });
    }

    try {
      const res = await fetchWithAuth(`/api/tasks?story_id=${story.id}&limit=20`);
      if (storyTasksRequestRef.current !== requestId) return; // 그 사이 더 최신 클릭이 있었다 — 이 응답은 버린다.
      if (res.ok) {
        const json = await res.json();
        // story #3704 후속(카디르 재-QA, PR#4055) — 위 대조는 fetch 직후일 뿐, res.json()
        // 자체가 비동기라 그 파싱 사이에 더 최신 클릭이 순번을 올릴 수 있다 — 상태 반영
        // «직전»(파싱 뒤)에 한 번 더 대조해야 그 창을 닫는다(안 닫으면 옛 결과가 새 클릭보다
        // 늦게 커밋될 수 있다).
        if (storyTasksRequestRef.current !== requestId) return;
        setStoryTasks(json.data ?? []);
        setStoryTasksNextCursor(json.meta?.nextCursor ?? null);
        setStoryTasksTotalCount(typeof json.meta?.totalCount === 'number' ? json.meta.totalCount : null);
      } else {
        setStoryTasks([]);
        setStoryTasksNextCursor(null);
        setStoryTasksTotalCount(null);
      }
      setStoryTasksLoading(false);
    } catch {
      if (storyTasksRequestRef.current !== requestId) return;
      setStoryTasks([]);
      setStoryTasksNextCursor(null);
      setStoryTasksTotalCount(null);
      setStoryTasksLoading(false);
    }
  }, [searchParams, router]);

  const handleCloseStory = useCallback(() => {
    setSelectedStory(null);

    // URL에서 스토리 ID 제거
    const params = new URLSearchParams(searchParams);
    params.delete('story');
    router.replace(params.toString() ? `?${params.toString()}` : window.location.pathname, { scroll: false });
  }, [searchParams, router]);

  // f1910a31: ?view=new → 백로그 인라인 컴포저 auto-open(client nav·풀로드 둘 다). nonce로 신호 전달해
  // 반복 진입도 재오픈되게 한다. one-shot으로 ?view=new를 즉시 제거(뒤로가기/재렌더 재오픈 방지·URL 정리).
  const [autoComposeNonce, setAutoComposeNonce] = useState(0);
  useEffect(() => {
    if (searchParams.get('view') !== 'new') return;
    setAutoComposeNonce((n) => n + 1);
    const params = new URLSearchParams(searchParams.toString());
    params.delete('view');
    router.replace(`/${wsSlug}/${projSlug}/flow${params.size > 0 ? `?${params.toString()}` : ''}`, { scroll: false });
  }, [searchParams, router, wsSlug, projSlug]);

  // URL에서 스토리 ID 읽어서 자동으로 패널 열기
  useEffect(() => {
    const storyId = searchParams.get('story');
    if (!storyId) return;
    if (selectedStoryRef.current?.id === storyId) return;

    const story = stories.find((s) => s.id === storyId);
    if (story) {
      void handleStoryClick(story, { replace: true });
    } else if (stories.length > 0) {
      // 현재 보드에 없는 스토리 — 직접 fetch 후 패널 오픈
      fetchWithAuth(`/api/stories/${storyId}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((json) => {
          const fetched = json?.data as KanbanStory | undefined;
          if (fetched && selectedStoryRef.current?.id !== storyId) {
            void handleStoryClick(fetched, { replace: true });
          }
        })
        .catch(() => {});
    }
  }, [searchParams, stories, handleStoryClick]);

  // URL에서 task_id 읽어서 해당 task의 story 패널 열기 (알림 딥링크 지원)
  useEffect(() => {
    const taskId = searchParams.get('task_id');
    if (!taskId || stories.length === 0) return;

    fetchWithAuth(`/api/tasks/${taskId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        const storyId = json?.data?.story_id as string | undefined;
        if (!storyId || selectedStoryRef.current?.id === storyId) return;
        const story = stories.find((s) => s.id === storyId);
        if (story) {
          void handleStoryClick(story, { replace: true });
        } else {
          fetchWithAuth(`/api/stories/${storyId}`)
            .then((r) => (r.ok ? r.json() : null))
            .then((json2) => {
              const fetched = json2?.data as KanbanStory | undefined;
              if (fetched && selectedStoryRef.current?.id !== storyId) {
                void handleStoryClick(fetched, { replace: true });
              }
            })
            .catch(() => {});
        }
      })
      .catch(() => {});
  }, [searchParams, stories, handleStoryClick]);

  // story #2187 — is_excluded=true(라이브 QA 임시 카드 등)는 무조건 숨긴다. 다른 필터와 달리
  // 토글이 없다 — 삭제 권한이 없어 화면에서라도 항상 빠져야 「«남은 일»을 과장」하지 않는다.
  const excludedCount = stories.filter((s) => s.is_excluded).length;

  const filteredStories = stories.filter((s) => {
    if (s.is_excluded) return false;
    if (selectedEpicId && s.epic_id !== selectedEpicId) return false;
    // 9f25e74a AC1: assignee 필터는 서버사이드(fetchStoriesByStatus ?assignee_id=)로 이관 — 클라 이중필터 제거(done 페이지네이션 경계 AC2 동시 해소).
    if (assigneeTypeFilter) {
      const assignee = s.assignee_id ? memberMap[s.assignee_id] : null;
      if (assigneeTypeFilter === 'agent' && assignee?.type !== 'agent') return false;
      if (assigneeTypeFilter === 'human' && assignee?.type === 'agent') return false;
    }
    if (selectedLabelIds.length > 0) {
      const storyLabelIds = (storyLabelsMap[s.id] ?? []).map((l) => l.id);
      const hasAny = selectedLabelIds.some((id) => storyLabelIds.includes(id));
      if (!hasAny) return false;
    }
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      const titleMatch = s.title?.toLowerCase().includes(q);
      // story #4284 — 원시 name만 보면 이름 없는 담당자는 보이는 라벨(«이름 없는 구성원»)로 못 찾았다 — 카드 · 필터와 같은 라벨로 찾는다.
      const assigneeName = s.assignee_id ? memberNameById(memberMap, s.assignee_id, tc, '').toLowerCase() : '';
      const assigneeMatch = assigneeName !== '' && assigneeName.includes(q);
      if (!titleMatch && !assigneeMatch) return false;
    }
    return true;
  });

  // counter fix: 필터 활성 시 column counter는 filtered(로드된) 개수, 비활성 시 백엔드 total(페이지네이션 "20+" 유지).
  const filterActive = Boolean(
    selectedEpicId || selectedAssigneeId || assigneeTypeFilter || selectedLabelIds.length > 0 || searchQuery,
  );
  // 9f25e74a AC1/AC2: assignee/sprint은 서버필터(cursor 페이지네이션) — 필터집합 cursor로 페이지네이션(누락 0).
  // 클라필터(epic/type/labels/search)는 불러온 것만 거르므로 story #4888부터 켜지는 순간 열을 끝까지 읽는다(아래 loadAllPages) — hasMore를 끄던 옛 방식은 21번째부터 조용히 뺐다.
  const clientFilterActive = Boolean(
    assigneeTypeFilter || selectedLabelIds.length > 0 || searchQuery,
  );

  // story #4888 — the first time a browser-side filter is on while some column still has more cards than were loaded, switch to reading the columns to their end
  // (fetchData then re-runs with `loadAllPages`). Switching a filter off does not undo it: what is loaded stays complete. A new project starts again from the first page.
  const someColumnHasMore = Object.values(columnCursors).some(Boolean);
  useEffect(() => {
    if (clientFilterActive && someColumnHasMore && !loadAllPages && !loading && cursorsFor === projectId) setLoadAllFor(projectId);
  }, [clientFilterActive, someColumnHasMore, loadAllPages, loading, projectId, cursorsFor]);

  // position 기준으로 정렬
  const storiesByColumn = (columnId: string): KanbanStory[] => {
    const col = filteredStories.filter((s) => s.status === columnId);
    return [...col].sort((a, b) => {
      const pa = a.position ?? 0;
      const pb = b.position ?? 0;
      return pa - pb;
    });
  };

  // 키보드로 놓은 카드는 다른 열로 옮겨 가며 다시 만들어진다(신뢰축은 응답 뒤 trust_stage로) — 그때 잃은 초점을 되돌린다.
  const markKeyboardDrop = useKeyboardDropRefocus(stories);

  // Esc로 끌기를 취소하면 놓기(onDragEnd)가 아니라 취소(onDragCancel)가 온다 — 끌기 표시(activeId · 놓을 수 있는 열 안내)를 거둔다.
  const handleDragCancel = () => setActiveId(null);

  const handleDragStart = (event: { active: { id: string | number } }) => {
    setActiveId(String(event.active.id));
  };

  const resolveColumnId = (overId: string): ColumnId | null => {
    // over.id가 컬럼 id인 경우
    const isColumn = COLUMNS.some((c) => c.id === overId);
    if (isColumn) return overId as ColumnId;

    // over.id가 story id인 경우 — 해당 story의 status를 컬럼으로 사용
    const targetStory = stories.find((s) => s.id === overId);
    if (targetStory) return targetStory.status as ColumnId;

    return null;
  };

  // story #2933 H4(P0-H, v4 아티팩트 e65f1016) — story→트러스트 컬럼 매핑. SSOT는 BE
  // trust_pipeline.derive_trust_stage()(H1이 story.trust_stage로 노출) — FE는 그 값을 그대로
  // 컬럼 판별자로 읽을 뿐 재계산하지 않는다(PO 지침 (a), 구 story-detail-panel:769류 폐기된
  // FE 재파생 반복 금지). done만 예외 — derive_trust_stage가 done을 None으로 반환해(파이프라인
  // 밖) trust_stage 하나만으론 done 여부를 못 가른다(같은 None이 "미지 status"와 안 구분되는
  // H1 스키마의 정직한 한계, story.py trust_stage 필드 주석과 동형) — status==='done'을 별도로
  // 대조해 7번째 «완료» 컬럼으로 보낸다.
  const storyTrustColumn = (s: KanbanStory): TrustColumnId | null => {
    if (s.status === 'done') return 'done';
    return (s.trust_stage as TrustColumnId | null) ?? null;
  };

  const isLockedTrustColumn = (columnId: TrustColumnId): boolean =>
    TRUST_COLUMNS.find((c) => c.id === columnId)?.locked ?? false;

  // 파생 3컬럼(needs_input/verified/merge_ready)은 드롭 타깃으로 절대 해소되지 않는다(잠금) —
  // v4 결정⑤ "파생서 카드 빼는 길=게이트 해소뿐". 컬럼 자체에 드롭하든 그 컬럼의 카드 위에
  // 드롭하든 동일하게 null(드롭 무효)을 반환해 handleTrustDragEnd가 조용히 무시하게 한다.
  const resolveTrustColumnId = (overId: string): TrustColumnId | null => {
    const asColumn = TRUST_COLUMNS.find((c) => c.id === overId);
    if (asColumn) return asColumn.locked ? null : asColumn.id;

    const targetStory = stories.find((s) => s.id === overId);
    if (targetStory) {
      const col = storyTrustColumn(targetStory);
      if (col && isLockedTrustColumn(col)) return null;
      return col;
    }
    return null;
  };

  const computeNewTrustPosition = (
    columnStories: KanbanStory[],
    storyId: string,
    overId: string,
  ): number => {
    const overStory = columnStories.find((s) => s.id === overId);
    if (!overStory) {
      const sorted = [...columnStories].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
      const last = sorted[sorted.length - 1];
      return last ? (last.position ?? 0) + 1000 : 1000;
    }
    const sorted = [...columnStories.filter((s) => s.id !== storyId)]
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    const overIdx = sorted.findIndex((s) => s.id === overId);
    if (overIdx === -1) {
      const last = sorted[sorted.length - 1];
      return last ? (last.position ?? 0) + 1000 : 1000;
    }
    const prev = sorted[overIdx - 1];
    const next = sorted[overIdx];
    const prevPos = prev?.position ?? (next.position ?? 0) - 2000;
    const nextPos = next?.position ?? prevPos + 2000;
    return Math.round((prevPos + nextPos) / 2);
  };

  // story #2933 H4 — handleDragEnd의 트러스트축 형제. 판별자만 다르다(status 동등비교 대신
  // storyTrustColumn 동등비교) — 그래서 PO 지침(b)이 저절로 성립한다: queued 컬럼이 backlog+
  // ready-for-dev 둘 다 담아도, "같은 트러스트 컬럼 안에서" 재정렬(예: backlog 카드를 그
  // 컬럼의 ready-for-dev 카드보다 위로 끌기)은 isSameTrustColumn=true라 position-only PATCH만
  // 타고 status는 절대 안 건드린다 — backlog 카드가 컬럼 내 이동만으로 승격되지 않는다.
  const handleTrustDragEnd = async (event: DragEndEvent) => {
    setActiveId(null);
    const { active, over } = event;
    if (event.activatorEvent instanceof KeyboardEvent) markKeyboardDrop(String(active.id));
    if (!over) return;
    if (over.id === active.id) return; // 제자리에 놓기 — 아무 일도 없다(자기 자신을 뺀 목록에서 자리를 찾으면 맨 아래로 보내지 않게)

    const storyId = String(active.id);
    const overId = String(over.id);
    const newTrustColumn = resolveTrustColumnId(overId);
    if (!newTrustColumn) return; // 파생 컬럼 드롭 시도 등 — 조용히 무효(스냅백, PATCH 0건).

    const story = stories.find((s) => s.id === storyId);
    if (!story) return;
    const oldTrustColumn = storyTrustColumn(story);
    if (!oldTrustColumn) return; // 드래그 시작 카드 자체가 파생 컬럼 소속 — useSortable disabled로 애초 안 잡히지만 방어.

    const isSameTrustColumn = oldTrustColumn === newTrustColumn;
    const targetColumnStories = stories.filter((s) => storyTrustColumn(s) === newTrustColumn);
    const newPosition = computeNewTrustPosition(targetColumnStories, storyId, overId);

    if (isSameTrustColumn) {
      setStories((prev) => prev.map((s) => (s.id === storyId ? { ...s, position: newPosition } : s)));
      void fetch(`/api/stories/${storyId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ position: newPosition }),
      });
      return;
    }

    // PO 지침④ — queued로의 이동은 항상 ready-for-dev로 승격(backlog 강등은 이 뷰에서 안 함).
    const newStatus = TRUST_COLUMN_TO_STATUS[newTrustColumn];
    if (!newStatus) return; // 이론상 도달 불가(resolveTrustColumnId가 이미 locked를 거름) — 방어.

    setStories((prev) =>
      prev.map((s) => (s.id === storyId ? { ...s, status: newStatus, position: newPosition } : s)),
    );

    try {
      const res = await fetch('/api/stories/bulk', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: [{ id: storyId, status: newStatus }] }),
      });
      if (!res.ok) {
        setStories((prev) =>
          prev.map((s) => (s.id === storyId ? { ...s, status: story.status, position: story.position } : s)),
        );
        const errJson = await res.json().catch(() => null);
        if (errJson?.error?.code === 'FORBIDDEN') {
          bumpTransitionErrorNonce();
          setTransitionError(t('transitionDenied'));
          setTimeout(() => setTransitionError(null), 4000);
        } else {
          // story #3638(유나 §8·«분기 안에서 일부만 알리는» 눈멂 ③) — FORBIDDEN 외의
          // 실 실패(500·네트워크 등)는 롤백만 하고 조용했다. epic-swimlane-board.tsx가
          // #3637에서 이미 쓴 storyMoveFailed를 형제 자리에도.
          addToast({ type: 'error', title: t('storyMoveFailed') });
        }
        return;
      }
      const okItems = await res.json().then((j) => j?.data ?? j).catch(() => null);
      const okItem = Array.isArray(okItems) ? okItems.find((x) => x?.id === storyId) : null;
      const violation = okItem?.violation ?? null;
      if (violation) addToast({ type: 'warning', title: t('transitionViolation') });
      // story #2933 H4 qa:changes(카디르+codex, 2026-08-22) — 위 낙관 갱신(L764-766)은
      // status/position만 바꿔 trust_stage는 이전 값 그대로 스프레드된다. queued→running
      // 이동은 카드가 옛 컬럼(queued)에 그대로 남고, done 카드를 다른 컬럼으로 옮기면
      // trust_stage=null이 유지돼(그 카드가 done이던 동안 원래 null이었으므로) status만
      // 바뀐 뒤에는 storyTrustColumn이 어느 컬럼과도 안 맞아 카드가 보드에서 실종된다. 서버가
      // 이제(backend/app/routers/stories.py bulk_update_stories에 _attach_trust_stage 배선
      // 추가) 계산해 돌려준 진짜 trust_stage를 응답 도착 시점에 병합 — 재파생 폴백 아님(PO
      // 조건② 그대로, BE 판정값을 그대로 반영할 뿐).
      if (okItem && 'trust_stage' in okItem) {
        setStories((prev) =>
          prev.map((s) => (s.id === storyId ? { ...s, trust_stage: okItem.trust_stage ?? null } : s)),
        );
      }
      void fetch(`/api/stories/${storyId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ position: newPosition }),
      });
    } catch {
      addToast({ type: 'error', title: t('storyMoveFailed') });
      setStories((prev) =>
        prev.map((s) => (s.id === storyId ? { ...s, status: story.status, position: story.position } : s)),
      );
    }
  };

  // story #2933 H4 — storiesByColumn의 트러스트축 형제(status 동등비교 대신 storyTrustColumn).
  const storiesByTrustColumn = (columnId: TrustColumnId): KanbanStory[] => {
    const col = filteredStories.filter((s) => storyTrustColumn(s) === columnId);
    return [...col].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  };

  // AC4: 드래그 완료 후 position gap 계산
  const computeNewPosition = (
    columnStories: KanbanStory[],
    storyId: string,
    overId: string,
    newStatus: ColumnId,
  ): number => {
    // 같은 컬럼 내 재정렬: over.id가 story id인 경우
    const overStory = columnStories.find((s) => s.id === overId);
    if (!overStory) {
      // 빈 컬럼이거나 컬럼 자체에 드롭 — 마지막에 추가
      const sorted = [...columnStories].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
      const last = sorted[sorted.length - 1];
      return last ? (last.position ?? 0) + 1000 : 1000;
    }

    const sorted = [...columnStories.filter((s) => s.id !== storyId && s.status === newStatus)]
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));

    const overIdx = sorted.findIndex((s) => s.id === overId);
    if (overIdx === -1) {
      const last = sorted[sorted.length - 1];
      return last ? (last.position ?? 0) + 1000 : 1000;
    }

    const prev = sorted[overIdx - 1];
    const next = sorted[overIdx];
    const prevPos = prev?.position ?? (next.position ?? 0) - 2000;
    const nextPos = next?.position ?? prevPos + 2000;
    return Math.round((prevPos + nextPos) / 2);
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    setActiveId(null);
    const { active, over } = event;
    if (event.activatorEvent instanceof KeyboardEvent) markKeyboardDrop(String(active.id));
    if (!over) return;
    if (over.id === active.id) return; // 제자리에 놓기 — 아무 일도 없다

    const storyId = String(active.id);
    const overId = String(over.id);
    const newStatus = resolveColumnId(overId);
    if (!newStatus) return;

    const story = stories.find((s) => s.id === storyId);
    if (!story) return;

    const isSameColumn = story.status === newStatus;

    // 정공법 A(c1cd484b): 어느 칸→어느 칸 자유 이동. FE 하드reject 제거 — 비정상 점프는
    // BE가 위반(warn)으로 기록하고 차단하지 않는다(메뉴 경로와 거동 일관). done reopen 허용.

    // AC4: 새 position 계산
    const targetColumnStories = stories.filter((s) => s.status === newStatus);
    const newPosition = computeNewPosition(targetColumnStories, storyId, overId, newStatus);

    // 낙관적 업데이트
    setStories((prev) =>
      prev.map((s) => (s.id === storyId ? { ...s, status: newStatus, position: newPosition } : s)),
    );
    // cross-column 이동만 카운트 변동 (same-column 재정렬은 무변경)
    if (!isSameColumn) {
      adjustColumnTotal(story.status, -1);
      adjustColumnTotal(newStatus, +1);
    }

    if (isSameColumn) {
      // 같은 컬럼 내 재정렬 — position만 PATCH (fire-and-forget)
      void fetch(`/api/stories/${storyId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ position: newPosition }),
      });
      return;
    }

    // 다른 컬럼으로 이동 — status + position PATCH
    try {
      const res = await fetch('/api/stories/bulk', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: [{ id: storyId, status: newStatus }] }),
      });
      if (!res.ok) {
        // 정공법 A: 전이 자체는 차단 안 됨 — 권한(FORBIDDEN) 등 실 실패만 롤백.
        setStories((prev) =>
          prev.map((s) => (s.id === storyId ? { ...s, status: story.status, position: story.position } : s)),
        );
        adjustColumnTotal(newStatus, -1);
        adjustColumnTotal(story.status, +1);
        const errJson = await res.json().catch(() => null);
        if (errJson?.error?.code === 'FORBIDDEN') {
          bumpTransitionErrorNonce();
          setTransitionError(t('transitionDenied'));
          setTimeout(() => setTransitionError(null), 4000);
        } else {
          // story #3638(유나 §8·«분기 안에서 일부만 알리는» 눈멂 ③, kanban-board.tsx:929) —
          // FORBIDDEN 외의 실 실패는 롤백만 하고 조용했다.
          addToast({ type: 'error', title: t('storyMoveFailed') });
        }
        return;
      }
      // 정공법 A: 비순차 점프는 BE가 violation(warn)으로 기록·차단X → 비차단 인디케이터 표시.
      const okItems = await res.json().then((j) => j?.data ?? j).catch(() => null);
      const violation = Array.isArray(okItems) ? okItems.find((x) => x?.id === storyId)?.violation : null;
      if (violation) addToast({ type: 'warning', title: t('transitionViolation') });
      // status 성공 후 position fire-and-forget
      void fetch(`/api/stories/${storyId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ position: newPosition }),
      });
    } catch {
      addToast({ type: 'error', title: t('storyMoveFailed') });
      // 롤백 (카운트도 원복)
      setStories((prev) =>
        prev.map((s) => (s.id === storyId ? { ...s, status: story.status, position: story.position } : s)),
      );
      adjustColumnTotal(newStatus, -1);
      adjustColumnTotal(story.status, +1);
    }
  };

  const handleEditStory = useCallback((storyId: string) => {
    const story = stories.find((s) => s.id === storyId);
    if (story) {
      void handleStoryClick(story);
    }
  }, [stories, handleStoryClick]);

  const handleChangeStatus = useCallback(async (storyId: string, newStatus: string) => {
    const story = stories.find((s) => s.id === storyId);
    if (!story || story.status === newStatus) return;
    // 메뉴로 상태를 바꾸면 카드가 다른 열로 옮겨 다시 서 초점이 body로 빠진다 — 키보드로 놓았을 때와 같은 길로 옮겨 간 카드에 초점을 돌려준다.
    markKeyboardDrop(storyId);

    // Optimistic update
    setStories((prev) =>
      prev.map((s) => (s.id === storyId ? { ...s, status: newStatus } : s)),
    );
    adjustColumnTotal(story.status, -1);
    adjustColumnTotal(newStatus, +1);

    // API call
    try {
      const res = await fetch('/api/stories/bulk', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: [{ id: storyId, status: newStatus }] }),
      });
      if (!res.ok) {
        // 정공법 A: 전이 자체는 차단 안 됨 — 권한(FORBIDDEN) 등 실 실패만 롤백.
        setStories((prev) =>
          prev.map((s) => (s.id === storyId ? { ...s, status: story.status } : s)),
        );
        adjustColumnTotal(newStatus, -1);
        adjustColumnTotal(story.status, +1);
        const errJson = await res.json().catch(() => null);
        if (errJson?.error?.code === 'FORBIDDEN') {
          bumpTransitionErrorNonce();
          setTransitionError(t('transitionDenied'));
          setTimeout(() => setTransitionError(null), 4000);
        } else {
          // story #3638(유나 §8·«분기 안에서 일부만 알리는» 눈멂 ③) — handleDragEnd/
          // handleTrustDragEnd와 동일 병(메뉴 경로 버전, 문서에는 미등재 — 3638 그라운딩
          // 중 발견한 세 번째 쌍둥이).
          addToast({ type: 'error', title: t('storyMoveFailed') });
        }
        return;
      }
      // 정공법 A: 비순차 점프 violation(warn) 비차단 표시(메뉴 경로도 드래그와 동일 거동).
      const okItems = await res.json().then((j) => j?.data ?? j).catch(() => null);
      const violation = Array.isArray(okItems) ? okItems.find((x) => x?.id === storyId)?.violation : null;
      if (violation) addToast({ type: 'warning', title: t('transitionViolation') });
    } catch {
      addToast({ type: 'error', title: t('storyMoveFailed') });
      // Rollback (카운트도 원복)
      setStories((prev) =>
        prev.map((s) => (s.id === storyId ? { ...s, status: story.status } : s)),
      );
      adjustColumnTotal(newStatus, -1);
      adjustColumnTotal(story.status, +1);
    }
  }, [stories, t, adjustColumnTotal, addToast, bumpTransitionErrorNonce, markKeyboardDrop]);

  const handleAssignStory = useCallback(async (storyId: string) => {
    // TODO: Implement proper member selection UI
    // For now, just open the detail panel
    const story = stories.find((s) => s.id === storyId);
    if (story) {
      void handleStoryClick(story);
    }
  }, [stories, handleStoryClick]);

  // ── 4908 카드 메뉴: 담당자 켜고 끄기 · 제목 바로 바꾸기 — 패널 «담당자» · 제목과 같은 PATCH(/api/stories/{id}), 같은 실패 문구, 열린 패널의 값도 같이 갱신 ──
  const storiesRef = useRef(stories);
  storiesRef.current = stories;
  const applyStoryPatch = useCallback((storyId: string, patch: Partial<KanbanStory>) => {
    setStories((prev) => prev.map((s) => (s.id === storyId ? { ...s, ...patch } : s)));
    setSelectedStory((prev) => (prev && prev.id === storyId ? { ...prev, ...patch } : prev));
  }, []);

  // 연타 · 순서가 뒤바뀐 응답에서 새 값을 덮지 않는 규칙(스토리마다): ① 다음 값은 «화면에 이미 그려진 마지막 값»에서 계산한다(직전 요청이 아직 안 끝나도) ② 응답(성공 · 실패)은 «가장 나중에 보낸 요청»의 것만 화면을 바꾼다 — 요청은 매번 전체 값(담당 전체 배열 · 제목)을 실어 마지막 요청이 서버를 결정한다 ③ 마지막 요청이 실패하면 «마지막으로 서버가 받은 값»으로 되돌린다.
  const pendingRef = useRef(new Map<string, { latestA: number; latestT: number; inflightA: number; inflightT: number; confirmedSeqA: number; confirmedSeqT: number; assigneeIds: string[]; confirmedAssigneeIds: string[]; title: string; confirmedTitle: string }>());
  const pendingFor = useCallback((story: KanbanStory) => {
    const map = pendingRef.current;
    let st = map.get(story.id);
    const ids = story.assignee_ids && story.assignee_ids.length > 0 ? story.assignee_ids : (story.assignee_id ? [story.assignee_id] : []);
    if (!st) {
      st = { latestA: 0, latestT: 0, inflightA: 0, inflightT: 0, confirmedSeqA: 0, confirmedSeqT: 0, assigneeIds: ids, confirmedAssigneeIds: ids, title: story.title, confirmedTitle: story.title };
      map.set(story.id, st);
    } else {
      // 필드마다 진행 중인 요청이 없으면 화면의 값(SSE 등으로 바뀌었을 수 있다)에서 다시 시작한다 — 담당자 요청이 진행 중이어도 제목은 따로 다시 시작한다(그 반대도).
      if (st.inflightA === 0) { st.assigneeIds = ids; st.confirmedAssigneeIds = ids; }
      if (st.inflightT === 0) { st.title = story.title; st.confirmedTitle = story.title; }
    }
    return st;
  }, []);

  const handleToggleAssignee = useCallback(async (storyId: string, memberId: string) => {
    const story = storiesRef.current.find((s) => s.id === storyId);
    if (!story) return;
    const st = pendingFor(story);
    const nextIds = st.assigneeIds.includes(memberId) ? st.assigneeIds.filter((id) => id !== memberId) : [...st.assigneeIds, memberId];
    st.assigneeIds = nextIds;
    const mine = ++st.latestA;
    st.inflightA += 1;
    applyStoryPatch(storyId, normalizeAssigneePatch({ assignee_ids: nextIds }));
    let ok = false;
    try {
      const res = await fetch(`/api/stories/${storyId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assignee_ids: nextIds }),
      });
      ok = res.ok;
      if (ok && mine === st.latestA) {
        const json = await res.json().catch(() => null) as { data?: { assignee_ids?: string[] | null } } | null;
        // 본문을 읽는 사이 더 나중 토글이 시작됐을 수 있다 — 다시 확인한 뒤에만 화면을 바꾼다.
        if (mine === st.latestA) {
          // 서버 값이 오면 그대로(손으로 assignee_id를 다시 계산하지 않는다 — normalizeAssigneePatch가 한 곳)
          const serverIds = json?.data?.assignee_ids ?? nextIds;
          st.assigneeIds = serverIds;
          applyStoryPatch(storyId, normalizeAssigneePatch({ assignee_ids: serverIds }));
        }
      }
    } catch {
      ok = false;
    } finally {
      st.inflightA -= 1;
    }
    if (ok) {
      // 서버가 받은 값은 «더 나중에 보낸» 요청의 것만 갱신한다(먼저 보낸 요청의 응답이 늦게 와도 확인값이 뒤로 가지 않는다).
      if (mine > st.confirmedSeqA) { st.confirmedSeqA = mine; st.confirmedAssigneeIds = nextIds; }
      return;
    }
    if (mine !== st.latestA) return; // 더 나중 요청이 있다 — 그 요청이 전체 값을 실어 서버를 결정한다
    st.assigneeIds = st.confirmedAssigneeIds;
    applyStoryPatch(storyId, normalizeAssigneePatch({ assignee_ids: st.confirmedAssigneeIds }));
    addToast({ type: 'error', title: t('assigneeChangeFailed') });
  }, [applyStoryPatch, addToast, t, pendingFor]);

  const handleRenameStory = useCallback(async (storyId: string, title: string) => {
    const story = storiesRef.current.find((s) => s.id === storyId);
    if (!story) return;
    const st = pendingFor(story);
    if (st.title === title) return;
    st.title = title;
    const mine = ++st.latestT;
    st.inflightT += 1;
    applyStoryPatch(storyId, { title });
    let ok = false;
    try {
      const res = await fetch(`/api/stories/${storyId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title }),
      });
      ok = res.ok;
    } catch {
      ok = false;
    } finally {
      st.inflightT -= 1;
    }
    if (ok) {
      if (mine > st.confirmedSeqT) { st.confirmedSeqT = mine; st.confirmedTitle = title; }
      return;
    }
    if (mine !== st.latestT) return;
    st.title = st.confirmedTitle;
    applyStoryPatch(storyId, { title: st.confirmedTitle });
    addToast({ type: 'error', title: t('titleSaveFailed') });
  }, [applyStoryPatch, addToast, t, pendingFor]);

  // «담당자 ▸» 후보: 시스템 발행 제외 · 중복 없음(패널 «담당자»와 같은 규칙).
  const assignableMembers = useMemo(
    () => members.filter((m, i, arr) => arr.findIndex((x) => x.id === m.id) === i && !isSystemPublisher(m.runtime_type)),
    [members],
  );
  // 삭제는 사람 전용 — 패널(HumanOnlyAction)과 같은 규칙. 에이전트 계정에는 메뉴 항목 자체가 없다(BE도 403).
  const isHuman = currentMemberType === 'human';

  const handleDeleteStory = useCallback(async (storyId: string) => {
    const story = stories.find((s) => s.id === storyId);
    // Optimistic update
    setStories((prev) => prev.filter((s) => s.id !== storyId));
    if (story) adjustColumnTotal(story.status, -1);

    try {
      const res = await fetch(`/api/stories/${storyId}`, {
        method: 'DELETE',
      });

      if (!res.ok) {
        // story #2485 — backend delete_story()는 generic HTTP상태 코드만 낸다(진짜
        // 비즈니스 code 없음, 그라운딩 확認) — raw 서버 message 노출 대신 고정 문구.
        addToast({ type: 'error', title: t('storyDeleteFailed') });
        await fetchData(); // 카운트/스토리 전량 재동기화 (수동 롤백 불필요)
      }
    } catch {
      addToast({ type: 'error', title: t('storyDeleteFailed') });
      await fetchData();
    }
  }, [stories, fetchData, addToast, adjustColumnTotal, t]);

  const handleKickoff = useCallback((_storyId: string, result: 'triggered' | 'no_match' | 'conflict' | 'error') => {
    const messages: Record<string, { title: string; type: 'success' | 'error' | 'info' | 'warning' }> = {
      triggered: { title: t('kickoffTriggered'), type: 'success' },
      no_match: { title: t('kickoffNoMatch'), type: 'info' },
      conflict: { title: t('kickoffConflict'), type: 'warning' },
      error: { title: t('kickoffError'), type: 'error' },
    };
    const msg = messages[result] ?? { title: t('kickoffError'), type: 'error' };
    addToast({ title: msg.title, type: msg.type });
  }, [t, addToast]);

  // story #4888 — 만들기 결과를 돌려준다(true = 만들어짐). 목록 보기의 «스토리 추가» 입구는 실패하면 입력칸과 제목을 그대로 남겨야 해서 결과가 필요하다(열 컴포저는 예전처럼 결과를 안 본다).
  const createStoryReporting = useCallback(async (columnId: string, title: string): Promise<boolean> => {
    if (!projectId) return false;
    try {
      const res = await fetch('/api/stories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project_id: projectId,
          title,
          status: columnId,
          priority: 'medium',
          ...(selectedSprintId ? { sprint_id: selectedSprintId } : {}),
          ...(selectedEpicId ? { epic_id: selectedEpicId } : {}),
        }),
      });
      if (!res.ok) {
        bumpTransitionErrorNonce();
        setTransitionError(t('createStoryFailed'));
        return false;
      }
      const json = await res.json();
      const created = json.data as KanbanStory;
      setStories((prev) => [...prev, created]);
      // 카드 렌더 컬럼(created.status)과 카운트를 동일 source로 정합 — BE가 status를 정규화해도 무어긋남
      adjustColumnTotal(created.status, +1);
      return true;
    } catch {
      bumpTransitionErrorNonce();
      setTransitionError(t('createStoryFailed'));
      return false;
    }
  }, [projectId, selectedSprintId, selectedEpicId, t, adjustColumnTotal, bumpTransitionErrorNonce]);

  const handleCreateStory = useCallback(async (columnId: string, title: string) => {
    await createStoryReporting(columnId, title);
  }, [createStoryReporting]);

  // story #2949 — 트러스트 뷰의 인라인 컴포저는 TrustColumnId(예: 'queued')를 넘긴다.
  // handleCreateStory는 그 값을 그대로 story.status로 POST하므로(classic 뷰는 컬럼id=status라
  // 문제 없음), TRUST_COLUMN_TO_STATUS(H4 확定 매핑, 드롭과 동일 규칙)로 실 status를 먼저
  // 해소한 뒤 위임한다 — 생성 로직 자체는 발명 0(같은 handleCreateStory 재사용).
  const handleCreateStoryTrust = useCallback((columnId: string, title: string) => {
    const status = TRUST_COLUMN_TO_STATUS[columnId as TrustColumnId] ?? columnId;
    return handleCreateStory(status, title);
  }, [handleCreateStory]);

  // AC1/AC5: WIP limit 핸들러
  const handleWipLimitEdit = useCallback((columnId: string) => {
    setWipLimits((prev) => ({
      ...prev,
      [columnId]: {
        ...prev[columnId],
        editing: true,
        draft: prev[columnId]?.limit !== null ? String(prev[columnId]?.limit) : '',
      },
    }));
  }, []);

  const handleWipLimitSave = useCallback((columnId: string) => {
    setWipLimits((prev) => {
      const draft = prev[columnId]?.draft ?? '';
      const n = parseInt(draft, 10);
      const limit = !isNaN(n) && n > 0 ? n : null;
      saveWipLimit(projectId, columnId, limit);
      return {
        ...prev,
        [columnId]: { limit, editing: false, draft: limit !== null ? String(limit) : '' },
      };
    });
  }, [projectId]);

  const handleWipLimitRemove = useCallback((columnId: string) => {
    saveWipLimit(projectId, columnId, null);
    setWipLimits((prev) => ({
      ...prev,
      [columnId]: { limit: null, editing: false, draft: '' },
    }));
  }, [projectId]);

  const handleWipLimitDraftChange = useCallback((columnId: string, value: string) => {
    setWipLimits((prev) => ({
      ...prev,
      [columnId]: { ...prev[columnId], draft: value },
    }));
  }, []);

  const activeStory = activeId ? stories.find((s) => s.id === activeId) : null;
  const dragStatus = activeStory?.status ?? null;

  // 4908 키보드 끌기 낭독(스크린리더) — dnd-kit 기본 안내는 영어라 한국어로: 집었을 때 · 옮기는 중 · 놓았을 때 · 취소했을 때.
  const dndTitleOf = (id: string | number) => stories.find((st) => st.id === String(id))?.title ?? '';
  const dndPlaceOf = (id: string | number) => {
    const sid = String(id);
    const onCard = stories.find((st) => st.id === sid);
    if (onCard) return onCard.title;
    const trustCol = TRUST_COLUMNS.find((c) => c.id === sid);
    if (trustCol) return t(trustCol.i18nKey);
    const classicCol = COLUMNS.find((c) => c.id === sid);
    return classicCol ? (domainLabels.statusLabel(classicCol.id) ?? t(classicCol.i18nKey)) : '';
  };
  const dndAccessibility = buildDndAccessibility(t, dndTitleOf, dndPlaceOf);

  // story #4923 — 보드 머리가 한 줄에 안 들어가면 거르기 묶음이 «거르기 · n» 단추 + 팝오버로 접힌다(lg 이상 · 폭 기준). n = 적용 중인 거르기 수(종류 탭 · 스프린트 · 목표 · 담당자 · 라벨 — 하나씩).
  const headRef = useRef<HTMLDivElement>(null);
  const activeFilterCount = (assigneeTypeFilter ? 1 : 0) + (selectedSprintId ? 1 : 0) + (selectedEpicId ? 1 : 0) + (selectedAssigneeId ? 1 : 0) + (selectedLabelIds.length > 0 ? 1 : 0);
  const headFolded = useHeadFold(headRef, `${loading && !hasLoadedOnce}|${orgLabels.length}|${excludedCount}|${showSearch}|${viewMode}`);
  // contentKey = 접힌 «줄»의 폭을 바꾸는 것만(첫 불러오기 · 숨긴 N · 검색 칸 열림 · 보기 전환 · 라벨 칩 유무). 거르기를 «고르는» 것(칩 글)은 접힌 줄을 안 바꾸고, 바뀌면 접힌 팝오버가 다시 서며 닫히므로 키에 넣지 않는다.

  // story #4307(유나 확정) — 전면 스켈레톤은 첫 불러오기만. 다시 불러오는 동안은 툴바 · 필터 버튼이 남고 컬럼(목록) 자리만 같은 스켈레톤 부품 +
  // aria-busy(툴바엔 안 검). 도중에 또 바꾸면 마지막 조건 응답만 반영된다(fetchData의 runId · stale 판정).
  // story #4888 — 첫 불러오는 동안에도 렌즈 칩(headLead)은 머리 줄 자리에 선다: 칩이 잠깐 사라졌다 나타나지 않고(링크 · 렌즈 이동이 끊기지 않고), 줄 틀이 같아 아래가 밀리지 않는다.
  if (loading && !hasLoadedOnce) {
    if (!headLead) return <KanbanSkeleton />;
    return (
      <div className="flex h-full flex-col overflow-hidden">
        <div data-testid="board-head" className={BOARD_HEAD_CLASS}>{headLead}</div>
        <div className="min-h-0 flex-1 overflow-hidden"><KanbanSkeleton /></div>
      </div>
    );
  }
  const refetching = loading && hasLoadedOnce;

  // story #2187 — is_excluded 카드가 조용히 사라지면 "삭제 대상" 카드의 존재 자체를 아무도 모르게 된다(만든 쪽도 못 치우는데 아무도 안 보면 영영 안 놓인다) — 그래서 숨긴 수를 항상 보이는 어포던스로 남긴다.
  // 4923 — 거르기 묶음이 접혀도 이 글은 접히지 않는다(HeadFilterFold의 excluded 자리).
  const excludedBadge = excludedCount > 0 ? (
    <span
      title={t('excludedCountTitle')}
      className="ml-1 rounded-md px-2 py-1 text-editorial-meta font-medium text-muted-foreground"
    >
      {t('excludedCountBadge', { count: excludedCount })}
    </span>
  ) : null;

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* story #3759 — 예전엔 이 배너가 직접 우하단 좌표(position fixed + bottom 오프셋)를
          계산했다(toast.tsx·지원 런처와 각자 따로). 지금은 셸의 BottomDock이 소유한 dock
          컬럼(같은 열의 넷째 식구)으로 포털한다 — bottomDockBannerSlot이 아직 없으면(마운트
          레이스의 짧은 순간) 그 프레임만 렌더를 건너뛴다(크래시 대신 무해한 스킵,
          dashboard-shell.tsx 주석 참고). */}
      {transitionError && bottomDockBannerSlot && createPortal(
        // story #2154 — handleDragEnd/handleChangeStatus/handleCreateStory가 실패 시점마다
        // bumpTransitionErrorNonce()를 함께 호출해, 4초 내 동일 사유가 재발해도 key가 바뀌어
        // 항상 새 DOM 노드로 재낭독된다(#2400이 남긴 latent gap 해소).
        // story #3007(로드맵 P2·PR-E, L1) — 토스트성 배너는 floating이라 --elev-overlay.
        // story 3466 후속(무효 유틸 4곳) — text-destructive-foreground는 이 테마에
        // 매핑이 없는 no-op(라이트 3.55·다크 3.00, AA 미달). trust-seal.tsx 선례.
        <div key={transitionErrorNonce} role="alert" aria-live="assertive" aria-atomic="true" className="pointer-events-auto rounded-md border border-destructive bg-destructive px-4 py-3 text-sm text-background shadow-[var(--elev-overlay)]">
          ⚠️ {transitionError}
        </div>,
        bottomDockBannerSlot,
      )}

      {/* Board header — story #4888(보드 머리 통째): 렌즈 칩(headLead) + 필터 + 검색 · 보기 전환이 **한 줄**이다. 넓은 화면(lg)은 모자라면 줄바꿈, 폰은 줄바꿈 없이 가로로 미는 한 줄
          (예전엔 폰에서 3줄로 접혀 113px · 첫 카드가 화면의 74% 아래). 눌리는 것은 터치에서 44. */}
      <div ref={headRef} data-testid="board-head" className={BOARD_HEAD_CLASS}>
        {headLead ? (
          <>
            {headLead}
            <div className="h-5 w-px shrink-0 bg-ds-line" aria-hidden="true" />
          </>
        ) : null}
        {/* Left: assignee type tabs + filter chips — 한 줄에 안 들어가면 «거르기 · n» 단추 + 팝오버로 접힌다(4923): 안의 조작은 펼친 줄과 팝오버가 같은 요소다 */}
        <HeadFilterFold
          folded={headFolded}
          count={activeFilterCount}
          label={t('filterFoldLabel')}
          labelActive={t('filterFoldLabelActive', { count: activeFilterCount })}
          popoverLabel={t('filterFoldPopoverLabel')}
          excluded={excludedBadge}
        >
          {([
            { id: '' as const, label: t('filterAll') },
            { id: 'human' as const, label: t('filterMembers') },
            { id: 'agent' as const, label: t('filterAgents') },
          ]).map(({ id, label }) => (
            <Button
              key={id || 'all'}
              type="button"
              variant="ghost"
              aria-pressed={assigneeTypeFilter === id}
              onClick={() => setAssigneeTypeFilter(id)}
              className={`h-auto min-h-0 min-w-0 touch:min-h-11 touch:min-w-11 rounded-md px-3 py-1.5 text-xs font-medium ${
                assigneeTypeFilter === id
                  ? 'bg-foreground/10 text-foreground'
                  : 'text-muted-foreground hover:bg-ds-surface-soft hover:text-foreground'
              }`}
            >
              {label}
            </Button>
          ))}

          <div className="mx-1 h-4 w-px bg-ds-line" />

          {/* Sprint chip */}
          <DropdownMenu onOpenChange={(open) => { if (!open) setSprintSearch(''); }}>
            <DropdownMenuTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  className={`h-7 min-h-0 min-w-0 touch:min-h-11 touch:min-w-11 gap-1 rounded-md border px-2 text-xs font-medium ${
                    selectedSprintId
                      ? 'border-ds-line-control bg-ds-surface-sunk text-primary'
                      : 'border-border text-muted-foreground hover:border-border hover:text-foreground'
                  }`}
                >
                  <span className="max-w-20 truncate">
                    {sprintChipLabel}
                  </span>
                  <ChevronDown className="size-3 shrink-0" />
                </Button>
              }
            />
            <DropdownMenuContent align="start" className="w-56">
              <div className="p-1">
                <MenuSearchInput
                  value={sprintSearch}
                  onChange={(e) => setSprintSearch(e.target.value)}
                  placeholder={t('searchSprints')}
                  className="h-7"
                />
              </div>
              <DropdownMenuSeparator />
              <div className="focus-inset max-h-[50vh] overflow-y-auto" tabIndex={-1}>
                <DropdownMenuGroup>
                  <DropdownMenuItem onClick={() => updateFilter('sprint_id', '')}>
                    <span className="flex-1">{t('allSprints')}</span>
                    {!selectedSprintId && <Check className="size-ds-icon-sm text-primary" />}
                  </DropdownMenuItem>
                  {(() => {
                    const filtered = sprints.filter((s) => s.title.toLowerCase().includes(sprintSearch.toLowerCase()));
                    if (filtered.length === 0) {
                      return <div className="px-2 py-1.5 text-xs text-muted-foreground">{t('noResults')}</div>;
                    }
                    return filtered.map((s) => (
                      <DropdownMenuItem key={s.id} onClick={() => updateFilter('sprint_id', s.id)}>
                        <span className="flex-1 truncate">{s.title}</span>
                        {s.id === selectedSprintId && <Check className="size-ds-icon-sm text-primary" />}
                      </DropdownMenuItem>
                    ));
                  })()}
                </DropdownMenuGroup>
              </div>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem onClick={() => router.push(`/${wsSlug}/${projSlug}/sprints`)}>
                  <span className="flex-1 text-xs text-muted-foreground">{t('manageSprints')}</span>
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Epic chip */}
          <DropdownMenu onOpenChange={(open) => { if (!open) setEpicSearch(''); }}>
            <DropdownMenuTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  className={`h-7 min-h-0 min-w-0 touch:min-h-11 touch:min-w-11 gap-1 rounded-md border px-2 text-xs font-medium ${
                    selectedEpicId
                      ? 'border-ds-line-control bg-ds-surface-sunk text-primary'
                      : 'border-border text-muted-foreground hover:border-border hover:text-foreground'
                  }`}
                >
                  <span className="max-w-20 truncate">
                    {selectedEpicId ? (epics.find((e) => e.id === selectedEpicId)?.title ?? t('allEpics')) : t('allEpics')}
                  </span>
                  <ChevronDown className="size-3 shrink-0" />
                </Button>
              }
            />
            <DropdownMenuContent align="start" className="w-56">
              <div className="p-1">
                <MenuSearchInput
                  value={epicSearch}
                  onChange={(e) => setEpicSearch(e.target.value)}
                  placeholder={t('searchEpics')}
                  className="h-7"
                />
              </div>
              <DropdownMenuSeparator />
              <div className="focus-inset max-h-[50vh] overflow-y-auto" tabIndex={-1}>
                <DropdownMenuGroup>
                  <DropdownMenuItem onClick={() => updateFilter('epic_id', '')}>
                    <span className="flex-1">{t('allEpics')}</span>
                    {!selectedEpicId && <Check className="size-ds-icon-sm text-primary" />}
                  </DropdownMenuItem>
                  {(() => {
                    const filtered = epics.filter((e) => e.title.toLowerCase().includes(epicSearch.toLowerCase()));
                    if (filtered.length === 0) {
                      return <div className="px-2 py-1.5 text-xs text-muted-foreground">{t('noResults')}</div>;
                    }
                    return filtered.map((e) => (
                      <DropdownMenuItem key={e.id} onClick={() => updateFilter('epic_id', e.id)}>
                        <span className="flex-1 truncate">{e.title}</span>
                        {e.id === selectedEpicId && <Check className="size-ds-icon-sm text-primary" />}
                      </DropdownMenuItem>
                    ));
                  })()}
                </DropdownMenuGroup>
              </div>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem onClick={() => router.push(`/${wsSlug}/${projSlug}/goals`)}>
                  <span className="flex-1 text-xs text-muted-foreground">{t('manageEpics')}</span>
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Assignee chip */}
          <DropdownMenu onOpenChange={(open) => { if (!open) setAssigneeSearch(''); }}>
            <DropdownMenuTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  className={`h-7 min-h-0 min-w-0 touch:min-h-11 touch:min-w-11 gap-1 rounded-md border px-2 text-xs font-medium ${
                    selectedAssigneeId
                      ? 'border-ds-line-control bg-ds-surface-sunk text-primary'
                      : 'border-border text-muted-foreground hover:border-border hover:text-foreground'
                  }`}
                >
                  <span className="max-w-20 truncate">
                    {/* story #4284 — 이름 없는 구성원을 골랐을 때 «모든 담당자»로 뜨던 것(거르고 있는데 안 거른다고 보임) → «이름 없는 구성원». */}
                    {selectedAssigneeId ? (() => {
                      const selected = members.find((m) => m.id === selectedAssigneeId);
                      return selected ? assigneeRowLabel(selected) : t('allAssignees');
                    })() : t('allAssignees')}
                  </span>
                  <ChevronDown className="size-3 shrink-0" />
                </Button>
              }
            />
            <DropdownMenuContent align="start" className="w-56">
              <div className="p-1">
                <MenuSearchInput
                  value={assigneeSearch}
                  onChange={(e) => setAssigneeSearch(e.target.value)}
                  placeholder={t('searchAssignees')}
                  className="h-7"
                />
              </div>
              <DropdownMenuSeparator />
              <div className="focus-inset max-h-[50vh] overflow-y-auto" tabIndex={-1}>
                <DropdownMenuGroup>
                  <DropdownMenuItem onClick={() => updateFilter('assignee_id', '')}>
                    <span className="flex-1">{t('allAssignees')}</span>
                    {!selectedAssigneeId && <Check className="size-ds-icon-sm text-primary" />}
                  </DropdownMenuItem>
                </DropdownMenuGroup>
                {(() => {
                  const q = assigneeSearch.toLowerCase();
                  // story #4284 — 이름이 null인 구성원에서 `m.name.toLowerCase()`가 throw해 일감 보드 전체가 오류 화면이었다. 보이는 라벨로 찾는다.
                  const matches = (m: KanbanMember) => assigneeRowLabel(m).toLowerCase().includes(q);
                  // 라벨을 행 데이터에 실어 `{m.label}`로 그린다(행마다 다른 글자 — verify:no-new-repeated-row-action-names).
                  const humans = members.filter((m) => m.type !== 'agent' && matches(m)).map((m) => ({ ...m, label: assigneeRowLabel(m) }));
                  const agents = members.filter((m) => m.type === 'agent' && matches(m)).map((m) => ({ ...m, label: assigneeRowLabel(m) }));
                  const hasResults = humans.length > 0 || agents.length > 0;
                  if (!hasResults) {
                    return <div className="px-2 py-1.5 text-xs text-muted-foreground">{t('noResults')}</div>;
                  }
                  return (
                    <>
                      {humans.length > 0 && (
                        <DropdownMenuGroup>
                          <DropdownMenuSeparator />
                          <DropdownMenuLabel className="text-xs text-muted-foreground">{t('filterMembers')}</DropdownMenuLabel>
                          {humans.map((m) => (
                            <DropdownMenuItem key={m.id} onClick={() => updateFilter('assignee_id', m.id)}>
                              <span className="flex-1 truncate">{m.label}</span>
                              {m.id === selectedAssigneeId && <Check className="size-ds-icon-sm text-primary" />}
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuGroup>
                      )}
                      {agents.length > 0 && (
                        <DropdownMenuGroup>
                          <DropdownMenuSeparator />
                          <DropdownMenuLabel className="text-xs text-muted-foreground">{t('filterAgents')}</DropdownMenuLabel>
                          {agents.map((m) => (
                            <DropdownMenuItem key={m.id} onClick={() => updateFilter('assignee_id', m.id)}>
                              <span className="flex-1 truncate">{m.label}</span>
                              {m.id === selectedAssigneeId && <Check className="size-ds-icon-sm text-primary" />}
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuGroup>
                      )}
                    </>
                  );
                })()}
              </div>
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Label chip filter */}
          {orgLabels.length > 0 && (
            <DropdownMenu onOpenChange={(open) => { if (!open) setLabelSearch(''); }}>
              <DropdownMenuTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    className={`h-7 min-h-0 min-w-0 touch:min-h-11 touch:min-w-11 gap-1 rounded-md border px-2 text-xs font-medium ${
                      selectedLabelIds.length > 0
                        ? 'border-ds-line-control bg-ds-surface-sunk text-primary'
                        : 'border-border text-muted-foreground hover:border-border hover:text-foreground'
                    }`}
                  >
                    <span className="max-w-20 truncate">
                      {selectedLabelIds.length > 0 ? t('labelsActive', { count: selectedLabelIds.length }) : t('allLabels')}
                    </span>
                    <ChevronDown className="size-3 shrink-0" />
                  </Button>
                }
              />
              <DropdownMenuContent align="start" className="w-56">
                <div className="p-1">
                  <MenuSearchInput
                    value={labelSearch}
                    onChange={(e) => setLabelSearch(e.target.value)}
                    placeholder={t('searchLabels')}
                    className="h-7"
                  />
                </div>
                <DropdownMenuSeparator />
                <div className="focus-inset max-h-[50vh] overflow-y-auto" tabIndex={-1}>
                  <DropdownMenuGroup>
                    <DropdownMenuItem onClick={() => setSelectedLabelIds([])}>
                      <span className="flex-1">{t('allLabels')}</span>
                      {selectedLabelIds.length === 0 && <Check className="size-ds-icon-sm text-primary" />}
                    </DropdownMenuItem>
                    {orgLabels
                      .filter((l) => l.name.toLowerCase().includes(labelSearch.toLowerCase()))
                      .map((label) => (
                        <DropdownMenuItem
                          key={label.id}
                          onClick={() => setSelectedLabelIds((prev) =>
                            prev.includes(label.id) ? prev.filter((id) => id !== label.id) : [...prev, label.id]
                          )}
                        >
                          <span className="flex items-center gap-1.5 flex-1 truncate">
                            <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: label.color ?? 'var(--muted-foreground)' }} />
                            {label.name}
                          </span>
                          {selectedLabelIds.includes(label.id) && <Check className="size-ds-icon-sm text-primary" />}
                        </DropdownMenuItem>
                      ))}
                  </DropdownMenuGroup>
                </div>
              </DropdownMenuContent>
            </DropdownMenu>
          )}

        </HeadFilterFold>

        {/* Right: search + view toggle */}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {/* Search toggle */}
          {showSearch ? (
            <Input
              type="search"
              autoFocus
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onBlur={() => { if (!searchQuery) setShowSearch(false); }}
              placeholder={t('searchPlaceholder')}
              className="h-7 w-36 touch:h-11"
            />
          ) : (
            <Button
              type="button"
              variant="ghost"
              title={t('searchPlaceholder')}
              aria-label={t('searchPlaceholder')}
              onClick={() => setShowSearch(true)}
              className={`size-7 min-h-0 min-w-0 touch:min-h-11 touch:min-w-11 rounded-md ${
                searchQuery ? 'bg-ds-action-soft text-primary' : 'text-muted-foreground hover:bg-ds-surface-soft hover:text-foreground'
              }`}
            >
              <Search className="size-ds-icon-sm" />
            </Button>
          )}

          {/* Board/List toggle */}
          <div className="flex items-center overflow-hidden rounded-md border border-border">
            <Button
              type="button"
              variant="ghost"
              aria-pressed={viewMode === 'board'}
              onClick={() => setViewMode('board')}
              aria-label={t('boardViewLabel')}
              title={t('boardViewLabel')}
              className={`size-7 min-h-0 min-w-0 touch:min-h-11 touch:min-w-11 rounded-none ${
                viewMode === 'board' ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-ds-surface-soft hover:text-muted-foreground'
              }`}
            >
              <LayoutGrid className="size-ds-icon-sm" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              aria-pressed={viewMode === 'list'}
              onClick={() => setViewMode('list')}
              aria-label={t('listViewLabel')}
              title={t('listViewLabel')}
              className={`size-7 min-h-0 min-w-0 touch:min-h-11 touch:min-w-11 rounded-none ${
                viewMode === 'list' ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-ds-surface-soft hover:text-muted-foreground'
              }`}
            >
              <LayoutList className="size-ds-icon-sm" />
            </Button>
          </div>

          {/* story #2933 H4(P0-H, 유나 판정 2026-08-22) — 5-status/6단계 신뢰축 컬럼 축 토글.
              애초 board/list 아이콘-토글 스타일(pill+bg-muted)을 그대로 이었었으나, 유나가
              PR#3358(I3) 위계 규율을 재확인 — 「프레임 레벨 토글=WorkspaceFrameTabs underline이
              정본·pill=flow 내부 뷰 탭 전용」. 이 토글은 아이콘 버튼 한 쌍(board/list)과 달리
              보드가 렌더하는 «컬럼 체계 자체»를 바꾸는 프레임급 전환이라 pill이 아니라
              workspace-frame-tabs.tsx와 동일한 underline 패턴(border-b-2+text-sm font-semibold,
              active=border-primary/text-foreground)을 직접 재사용한다(별도 컴포넌트 추출 없이
              — 이 자리 2탭뿐이라 workspace-frame-tabs.tsx의 라우팅 전용 구조를 억지로 씌우기보다
              그 시각 어휘만 인라인 차용, 신규 발명 아님). list 뷰에선 숨김(trust axis는 board
              렌더 전용, 이번 슬라이스 스코프). */}
          {viewMode === 'board' && (
            <div className="flex items-center gap-3 border-b border-border" role="tablist" aria-label={t('trustAxisView')}>
              <Button
                type="button"
                variant="ghost"
                role="tab"
                aria-selected={axisMode === 'status'}
                onClick={() => handleSetAxisMode('status')}
                className={`h-auto min-h-0 min-w-0 touch:min-h-11 touch:min-w-11 -mb-px whitespace-nowrap rounded-none border-x-0 border-t-0 border-b-2 px-0.5 pb-1.5 text-editorial-meta font-semibold ${
                  axisMode === 'status' ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'
                }`}
              >
                {t('trustClassicView')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                role="tab"
                aria-selected={axisMode === 'trust'}
                onClick={() => handleSetAxisMode('trust')}
                className={`h-auto min-h-0 min-w-0 touch:min-h-11 touch:min-w-11 -mb-px whitespace-nowrap rounded-none border-x-0 border-t-0 border-b-2 px-0.5 pb-1.5 text-editorial-meta font-semibold ${
                  axisMode === 'trust' ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'
                }`}
              >
                {t('trustAxisView')}
              </Button>
            </div>
          )}
        </div>
      </div>

      {/* Content area — story #4307: 다시 불러오는 동안 컬럼(목록) 자리만 스켈레톤 · aria-busy. */}
      <div
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
        aria-busy={refetching || undefined}
        data-testid="kanban-content-area"
      >
        {refetching ? (viewMode === 'list' ? <KanbanListRowsSkeleton /> : <KanbanColumnsSkeleton />) : storiesLoadFailed ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center" role="alert" data-testid="kanban-load-error">
            <p className="text-sm text-muted-foreground">{t('boardLoadFailed')}</p>
            <Button size="sm" variant="outline" onClick={() => void fetchData()} data-testid="kanban-load-retry">{tc('retry')}</Button>
          </div>
        ) : (<>
        {stories.length === 0 ? (
          // story bb78f14b(doc resource-view-firsttouch-identity-pattern §4 "보드" 행 — ⚠️과함
          // 주의 명시): 다른 4뷰(5요소)와 달리 여기는 3요소로 축소(아이콘+headline+CTA, explainer
          // 1문장) — 보드 자체가 이미 레인 시각이라 별도 visual/AI hint는 중복·클러터.
          // stories(unfiltered 원본)로 진짜 빈 프로젝트만 판정 — 필터/검색 결과 0건은 여기 안 타고
          // 기존 per-column "스토리가 없습니다" 그대로(에픽 PR#2209에서 배운 필터빈 vs 진짜빈 구분).
          // ⚠️컬럼 그리드를 대체하지 않고 그 위 배너로만 — CTA가 여는 인라인 컴포저
          // (autoComposeSignal)가 컬럼 내부 상태라, 컬럼 자체가 마운트돼 있어야 CTA 클릭이
          // 실제로 컴포저를 연다(대체했다면 신호를 받을 컬럼이 없어 무반응했을 것).
          //
          // story #2949(본편, PR#3378의 축 전환 브리지 대체) — 인라인 컴포저가 이제
          // KanbanTrustColumn(settable 4컬럼)에도 있어, 축 전환 없이 **현재 보이는 축의
          // settable 첫 컬럼**(trust=queued/status=backlog)이 바로 컴포저를 연다. #3378의
          // 임시 브리지(클릭 시 클래식으로 강제 전환)는 신호를 받을 컬럼이 없을 때만 필요했던
          // 처방이라 여기서 제거 — 축 전환 자체가 없으니 유나 #3378 design 판정이 지적한
          // "전환 시각 큐 부재"도 함께 소멸(전환이 안 일어나므로 큐가 지킬 대상이 없음).
          <div className="shrink-0 border-b border-border px-6 py-4">
            <EmptyState
              icon={<Workflow className="size-ds-icon-lg" />}
              title={t('boardEmptyTitle')}
              description={t('boardEmptyDescription')}
              action={
                <Button size="sm" onClick={() => setAutoComposeNonce((n) => n + 1)}>
                  <Plus className="size-ds-icon-sm" />
                  {t('boardEmptyCta')}
                </Button>
              }
              className="bg-transparent px-0 py-0"
            />
          </div>
        ) : null}
        <div className="min-h-0 flex-1 overflow-hidden">
        {viewMode === 'list' ? (
          <div className="focus-inset h-full overflow-y-auto">
            <KanbanListView
              stories={filteredStories}
              epicMap={epicMap}
              memberMap={memberMap}
              onStoryClick={handleStoryClick}
              onChangeStatus={handleChangeStatus}
              executionMap={executionMap}
              blockedByMap={blockedByMap}
              storyLabelsMap={storyLabelsMap}
              storyGatesMap={storyGatesMap}
              storyLineMap={storyLineMap}
              projectId={projectId}
              getStatusLabel={domainLabels.statusLabel}
              selectedStoryId={selectedStory?.id ?? null}
              assignableMembers={assignableMembers}
              onToggleAssignee={handleToggleAssignee}
              onRenameStory={handleRenameStory}
              onKickoffStory={handleKickoff}
              onEditStory={handleEditStory}
              onDeleteStory={isHuman ? handleDeleteStory : undefined}
              onCreateStory={(title) => createStoryReporting('backlog', title)}
            />
          </div>
        ) : axisMode === 'trust' ? (
          // story #2933 H4(P0-H) — 6단계 신뢰축+완료 7컬럼. handleTrustDragEnd가 파생 3컬럼
          // (needs_input/verified/merge_ready)으로의 드롭을 resolveTrustColumnId 단계에서
          // 이미 null 처리해 무효화하므로, 그 카드들의 useSortable도 locked=true로 애초에
          // 드래그 시작 자체를 막는다(이중 방어 — dnd-kit listeners 부재+drop 타깃 무효 둘 다).
          <DndContext
            sensors={sensors}
            accessibility={dndAccessibility}
            collisionDetection={closestCenter}
            onDragStart={handleDragStart}
            onDragEnd={handleTrustDragEnd}
            onDragCancel={handleDragCancel}
          >
            {/* story #4923(재오픈 · PO 11-14) — 낮은 데스크톱 창(높이 ≤ 520)에선 칸 안 스크롤 상자가 카드 한 장(78)을 통째로 못 담았다(1100×420 dev 실측: 상자 69px). 틀(206)은 그대로 두고(지원 단추 틈 · 문서 비스크롤 규칙 4913)
                칸 «바깥 여백»에서 24px를 낸다: 칸 줄 위아래 12 → 6(각 6씩 = 12) · 칸 안 위아래 12 → 8(8) · 칸 머리 아래 12 → 8(4) → 상자 69 → 93 = 카드 78 + 위아래 6 + 3. 카드 · 상자 안쪽 여백은 그대로. */}
            <div className="flex h-full gap-3 overflow-x-auto px-3 py-3 lg:[@media(max-height:600px)]:py-1.5">
              {TRUST_COLUMNS.map((col) => {
                const colStories = storiesByTrustColumn(col.id);
                return (
                  <KanbanTrustColumn
                    key={col.id}
                    id={col.id}
                    label={t(col.i18nKey)}
                    locked={col.locked}
                    stories={colStories}
                    epicMap={epicMap}
                    memberMap={memberMap}
                    onStoryClick={handleStoryClick}
                    onEditStory={handleEditStory}
                    onChangeStatus={handleChangeStatus}
                    onDeleteStory={isHuman ? handleDeleteStory : undefined}
                    assignableMembers={assignableMembers}
                    onToggleAssignee={handleToggleAssignee}
                    onRenameStory={handleRenameStory}
                    projectId={projectId}
                    onKickoffStory={handleKickoff}
                    executionMap={executionMap}
                    blockedByMap={blockedByMap}
                    storyLabelsMap={storyLabelsMap}
                    storyGatesMap={storyGatesMap}
                    storyLineMap={storyLineMap}
                    isDragging={activeId != null}
                    onCreateStory={handleCreateStoryTrust}
                    autoComposeSignal={col.id === 'queued' ? autoComposeNonce : 0}
                    getStatusLabel={domainLabels.statusLabel}
                    selectedStoryId={selectedStory?.id ?? null}
                    // The derived columns (locked) share their status with a settable column (needs_input ← in-progress, verified / merge_ready ← in-review): they show «N+» (there may be more) but no «더 보기» of their own —
                    // their cards appear as the settable column's pages are loaded (a second button for the same page would only mislead).
                    hasMore={TRUST_COLUMN_FEEDER_STATUSES[col.id].some((st) => !!columnCursors[st])}
                    moreViaFeeder={col.locked}
                    loadingMore={TRUST_COLUMN_FEEDER_STATUSES[col.id].some((st) => !!loadingMoreColumns[st])}
                    onLoadMore={() => handleLoadMoreTrust(col.id)}
                  />
                );
              })}
            </div>
            <DragOverlayCompat adjustScale={false} className="cursor-grabbing">
              {activeStory && (
                <div className="rotate-3 scale-105">
                  <StoryCard
                    story={activeStory}
                    epicName={activeStory.epic_id ? epicMap[activeStory.epic_id] : undefined}
                    assignee={activeStory.assignee_id ? memberMap[activeStory.assignee_id] : undefined}
                    assignees={(activeStory.assignee_ids ?? []).flatMap((id) => memberMap[id] ? [memberMap[id]] : [])}
                    onClick={() => {}}
                    lineStatus={storyLineMap[activeStory.id]}
                    verifiedBy={activeStory.human_verified_by ? memberMap[activeStory.human_verified_by] : undefined}
                    getStatusLabel={domainLabels.statusLabel}
                  />
                </div>
              )}
            </DragOverlayCompat>
          </DndContext>
        ) : (
          <DndContext
            sensors={sensors}
            accessibility={dndAccessibility}
            // closestCenter: 기본 rectIntersection은 모바일 narrow 가로스크롤 레이아웃에서 dragged rect가
            // 다중 컬럼에 걸쳐 over를 source로 오해소 → cross-column 이동 실패(story 1f81bc74 repro 확정).
            // center 기반은 멀티컨테이너 over 정확 해소·데스크탑 무회귀. 앱 내 DnD 충돌해소 primitive를
            // doc-tree.tsx와 closestCenter로 통일(디자인시스템 일관성).
            collisionDetection={closestCenter}
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
            onDragCancel={handleDragCancel}
          >
            {/* story #4923(재오픈 · PO 11-14) — 낮은 데스크톱 창(높이 ≤ 520)에선 칸 안 스크롤 상자가 카드 한 장(78)을 통째로 못 담았다(1100×420 dev 실측: 상자 69px). 틀(206)은 그대로 두고(지원 단추 틈 · 문서 비스크롤 규칙 4913)
                칸 «바깥 여백»에서 24px를 낸다: 칸 줄 위아래 12 → 6(각 6씩 = 12) · 칸 안 위아래 12 → 8(8) · 칸 머리 아래 12 → 8(4) → 상자 69 → 93 = 카드 78 + 위아래 6 + 3. 카드 · 상자 안쪽 여백은 그대로. */}
            <div className="flex h-full gap-3 overflow-x-auto px-3 py-3 lg:[@media(max-height:600px)]:py-1.5">
              {COLUMNS.map((col) => {
                const colStories = storiesByColumn(col.id);
                const wipState = wipLimits[col.id] ?? { limit: null, editing: false, draft: '' };
                const isExceeded = wipState.limit !== null && colStories.length > wipState.limit;
                return (
                  <KanbanColumn
                    key={col.id}
                    id={col.id}
                    label={domainLabels.statusLabel(col.id) ?? t(col.i18nKey)}
                    stories={colStories}
                    epicMap={epicMap}
                    memberMap={memberMap}
                    dragStatus={dragStatus}
                    onStoryClick={handleStoryClick}
                    onEditStory={handleEditStory}
                    onChangeStatus={handleChangeStatus}
                    onAssignStory={handleAssignStory}
                    onDeleteStory={isHuman ? handleDeleteStory : undefined}
                    assignableMembers={assignableMembers}
                    onToggleAssignee={handleToggleAssignee}
                    onRenameStory={handleRenameStory}
                    projectId={projectId}
                    onKickoffStory={handleKickoff}
                    wipLimit={wipState.limit}
                    wipExceeded={isExceeded}
                    wipEditing={wipState.editing}
                    wipDraft={wipState.draft}
                    onWipLimitEdit={() => handleWipLimitEdit(col.id)}
                    onWipLimitSave={() => handleWipLimitSave(col.id)}
                    onWipLimitRemove={() => handleWipLimitRemove(col.id)}
                    onWipDraftChange={(v) => handleWipLimitDraftChange(col.id, v)}
                    onCreateStory={handleCreateStory}
                    executionMap={executionMap}
                    blockedByMap={blockedByMap}
                    storyLabelsMap={storyLabelsMap}
                    storyGatesMap={storyGatesMap}
                    storyLineMap={storyLineMap}
                    totalCount={filterActive ? colStories.length : Math.max(colStories.length, columnTotals[col.id] ?? 0)}
                    hasMore={!!columnCursors[col.id]}
                    loadingMore={loadingMoreColumns[col.id] ?? false}
                    onLoadMore={() => handleLoadMore(col.id)}
                    collapsed={col.id === 'done' ? doneCollapsed : undefined}
                    onToggleCollapse={col.id === 'done' ? handleToggleDoneCollapse : undefined}
                    autoComposeSignal={col.id === 'backlog' ? autoComposeNonce : 0}
                    getStatusLabel={domainLabels.statusLabel}
                    selectedStoryId={selectedStory?.id ?? null}
                  />
                );
              })}
            </div>
            <DragOverlayCompat adjustScale={false} className="cursor-grabbing">
              {activeStory && (
                <div className="rotate-3 scale-105">
                  <StoryCard
                    story={activeStory}
                    epicName={activeStory.epic_id ? epicMap[activeStory.epic_id] : undefined}
                    assignee={activeStory.assignee_id ? memberMap[activeStory.assignee_id] : undefined}
                    assignees={(activeStory.assignee_ids ?? []).flatMap((id) => memberMap[id] ? [memberMap[id]] : [])}
                    onClick={() => {}}
                    lineStatus={storyLineMap[activeStory.id]}
                    verifiedBy={activeStory.human_verified_by ? memberMap[activeStory.human_verified_by] : undefined}
                    getStatusLabel={domainLabels.statusLabel}
                  />
                </div>
              )}
            </DragOverlayCompat>
          </DndContext>
        )}
        </div>
        </>)}
      </div>

      {/* Load more — story #4307: 다시 불러오는 동안엔 옛 커서라 숨긴다. */}
      {!refetching && (nextCursor || epicsNextCursor) ? (
        <div className="flex flex-shrink-0 flex-wrap items-center justify-center gap-2 border-t border-border p-2">
          {nextCursor ? (
            <Button
              variant="glass"
              size="sm"
              disabled={loadingMore}
              onClick={async () => {
                if (!nextCursor) return;
                setLoadingMore(true);
                const params = new URLSearchParams();
                if (selectedSprintId) params.set('sprint_id', selectedSprintId);
                if (projectId) params.set('project_id', projectId);
                params.set('limit', '50');
                params.set('cursor', nextCursor);
                const res = await fetchWithAuth(`/api/stories?${params}`);
                if (res.ok) {
                  const json = await res.json();
                  setStories((prev) => {
                    const existingIds = new Set(prev.map((s) => s.id));
                    return [...prev, ...(json.data ?? []).filter((s: KanbanStory) => !existingIds.has(s.id))];
                  });
                  setNextCursor(json.meta?.nextCursor ?? null);
                }
                setLoadingMore(false);
              }}
            >
              {loadingMore ? t('loading') : t('loadMore')}
            </Button>
          ) : null}
          {epicsNextCursor ? (
            <Button
              variant="glass"
              size="sm"
              disabled={loadingMoreEpics}
              onClick={async () => {
                if (!epicsNextCursor) return;
                setLoadingMoreEpics(true);
                const params = new URLSearchParams();
                if (projectId) params.set('project_id', projectId);
                params.set('limit', '50');
                params.set('cursor', epicsNextCursor);
                const res = await fetchWithAuth(`/api/goals?${params.toString()}`);
                if (res.ok) {
                  const json = await res.json();
                  setEpics((prev) => [...prev, ...(json.data ?? [])]);
                  setEpicsNextCursor(json.meta?.nextCursor ?? null);
                }
                setLoadingMoreEpics(false);
              }}
            >
              {loadingMoreEpics ? t('loading') : t('loadMore')}
            </Button>
          ) : null}
        </div>
      ) : null}

      {selectedStory && (
        <StoryDetailPanel
          key={selectedStory.id}
          story={selectedStory}
          tasks={storyTasks}
          tasksTotalCount={storyTasksTotalCount}
          tasksLoading={storyTasksLoading}
          memberMap={memberMap}
          // [SID:4300 · 까디르 4682 ①] 명단을 받기 전엔 «알 수 없는 구성원» 대신 빈 칸 — 딥링크(?story=)로 보드와 패널이 함께 열릴 때
          // 패널 기본값(true)이면 명단이 오기 전에 거짓 «알 수 없는»이 먼저 섰다가 이름으로 바뀌었다.
          memberMapLoaded={membersLoaded}
          members={members}
          getStatusLabel={domainLabels.statusLabel}
          getEntityTypeLabel={domainLabels.entityTypeLabel}
          nextTasksCursor={storyTasksNextCursor}
          loadingMoreTasks={loadingMoreStoryTasks}
          onLoadMoreTasks={async () => {
            if (!selectedStory || !storyTasksNextCursor) return;
            setLoadingMoreStoryTasks(true);
            // story #3704 후속(유나 design CHANGES, PR#4055 재리뷰 2026-09-09) — 「더 보기」는
            // handleStoryClick의 새 클릭이 아니라 «지금 열려있는 스토리 이어받기»라 순번을
            // 올리지 않고 캡처만 한다. 패널이 onNavigate로 다른 스토리(B)로 넘어가면
            // handleStoryClick이 순번을 올리므로, 이 응답이 늦게 와도 아래 대조에서 걸러진다
            // (안 걸렀을 때: A page2가 B 패널에 append되고 totalCount까지 A 것으로 덮인다).
            const requestId = storyTasksRequestRef.current;
            const res = await fetch(`/api/tasks?story_id=${selectedStory.id}&limit=20&cursor=${encodeURIComponent(storyTasksNextCursor)}`);
            if (storyTasksRequestRef.current !== requestId) { setLoadingMoreStoryTasks(false); return; }
            if (res.ok) {
              const json = await res.json();
              // story #3704 후속(카디르 재-QA, PR#4055) — res.json() 파싱 사이에도 다른
              // 스토리로 이동할 수 있다(handleStoryClick이 순번을 올린다) — 상태 반영 직전에
              // 한 번 더 대조.
              if (storyTasksRequestRef.current !== requestId) { setLoadingMoreStoryTasks(false); return; }
              setStoryTasks((prev) => {
                const existingIds = new Set(prev.map((t) => t.id));
                return [...prev, ...(json.data ?? []).filter((t: Task) => !existingIds.has(t.id))];
              });
              setStoryTasksNextCursor(json.meta?.nextCursor ?? null);
              setStoryTasksTotalCount(typeof json.meta?.totalCount === 'number' ? json.meta.totalCount : null);
            }
            setLoadingMoreStoryTasks(false);
          }}
          onClose={handleCloseStory}
          onStoryUpdate={(updated) => {
            // StoryDetailPanel은 onChangeStatus를 받지 않으므로 드로어 내 status 전이는
            // 이 콜백이 유일한 경로 — status가 실제로 바뀐 경우에만 카운트 lockstep 조정.
            const prevStory = stories.find((s) => s.id === updated.id);
            setSelectedStory(updated);
            setStories((prev) => prev.map((s) => s.id === updated.id ? { ...s, ...updated } : s));
            if (prevStory && prevStory.status !== updated.status) {
              adjustColumnTotal(prevStory.status, -1);
              adjustColumnTotal(updated.status, +1);
            }
          }}
          onDeleteSuccess={(id) => {
            const story = stories.find((s) => s.id === id);
            setStories((prev) => prev.filter((s) => s.id !== id));
            if (story) adjustColumnTotal(story.status, -1);
            setSelectedStory(null);
          }}
          storyMap={Object.fromEntries(stories.map((s) => [s.id, { title: s.title, status: s.status }]))}
          epicMap={epicMap}
          sprintMap={Object.fromEntries(sprints.map((s) => [s.id, s.title]))}
          projectId={projectId}
          onNavigate={(storyId) => {
            const s = stories.find((x) => x.id === storyId);
            if (s) void handleStoryClick(s);
          }}
        />
      )}
    </div>
  );
}
