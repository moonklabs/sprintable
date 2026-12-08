'use client';

import type { ComponentType } from 'react';
import { useEffect, useRef, useState } from 'react';
import { useDroppable } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { useTranslations } from 'next-intl';
import { ChevronDown, ChevronUp, Plus } from 'lucide-react';
import { StoryCard } from './story-card';
import type { KanbanStory, KanbanMember, LineStatusSummary } from './types';
import { VALID_TRANSITIONS } from './types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { LAYER } from '@/components/ds/layers';


type SortableContextCompatProps = {
  children?: React.ReactNode;
  items: readonly unknown[];
  strategy: unknown;
  disabled?: boolean;
};
const SortableContextCompat = SortableContext as unknown as ComponentType<SortableContextCompatProps>;

const STATUS_COLOR: Record<string, { dot: string; tint: string }> = {
  'backlog': { dot: 'bg-ds-ink-3', tint: 'bg-ds-surface-sunk' },
  'ready-for-dev': { dot: 'bg-ds-ink-3', tint: 'bg-ds-surface-sunk' },
  'in-progress': { dot: 'bg-ds-needs-hand-bar', tint: 'bg-warning-tint' },
  'in-review': { dot: 'bg-ds-info', tint: 'bg-success-tint' },
  'done': { dot: 'bg-ds-done', tint: 'bg-success-tint' },
};

interface KanbanColumnProps {
  id: string;
  label: string;
  stories: KanbanStory[];
  epicMap: Record<string, string>;
  memberMap: Record<string, KanbanMember>;
  dragStatus?: string | null;
  onStoryClick: (story: KanbanStory) => void;
  onEditStory?: (storyId: string) => void;
  onChangeStatus?: (storyId: string, newStatus: string) => void;
  onAssignStory?: (storyId: string) => void;
  onDeleteStory?: (storyId: string) => void;
  projectId?: string;
  onKickoffStory?: (storyId: string, result: 'triggered' | 'no_match' | 'conflict' | 'error') => void;
  // AC1/AC5: WIP limit
  wipLimit?: number | null;
  wipExceeded?: boolean;
  wipEditing?: boolean;
  wipDraft?: string;
  onWipLimitEdit?: () => void;
  onWipLimitSave?: () => void;
  onWipLimitRemove?: () => void;
  onWipDraftChange?: (value: string) => void;
  // Inline create
  onCreateStory?: (columnId: string, title: string) => Promise<void> | void;
  executionMap?: Record<string, { status: string; rule_name?: string | null; completed_at?: string | null }>;
  blockedByMap?: Record<string, string[]>;
  storyLabelsMap?: Record<string, { id: string; name: string; color: string | null }[]>;
  storyGatesMap?: Record<string, { id: string; gate_type: string; status: string }[]>;
  storyLineMap?: Record<string, LineStatusSummary>;
  // CB-S4: board query
  totalCount?: number;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  // BOARD-03: done column collapse
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  // f1910a31: ?view=new → 인라인 컴포저 auto-open. nonce가 바뀔 때마다(0→1, 1→2…) 재오픈.
  autoComposeSignal?: number;
  /** story #3287 AC4 — StoryCard로 그대로 threading(설명은 story-card.tsx 참고). */
  getStatusLabel?: (canonicalSlug: string) => string | undefined;
  /** 4908 — 상세 패널이 열려 있는 카드(열린 카드 층). */
  selectedStoryId?: string | null;
  /** 4908 — 카드 메뉴 «담당자 ▸» 후보 · 켜고 끄기 · 제목 바로 바꾸기(호출부 소유). */
  assignableMembers?: KanbanMember[];
  onToggleAssignee?: (storyId: string, memberId: string) => void;
  onRenameStory?: (storyId: string, title: string) => void;
}

export function KanbanColumn({
  id, label, stories, epicMap, memberMap, dragStatus, onStoryClick,
  onEditStory, onChangeStatus, onAssignStory, onDeleteStory,
  wipLimit, wipExceeded, wipEditing, wipDraft,
  onWipLimitEdit, onWipLimitSave, onWipLimitRemove, onWipDraftChange,
  onCreateStory, projectId, onKickoffStory, executionMap, blockedByMap, storyLabelsMap, storyGatesMap, storyLineMap,
  totalCount, hasMore, loadingMore, onLoadMore,
  collapsed, onToggleCollapse,
  autoComposeSignal, getStatusLabel, selectedStoryId = null, assignableMembers, onToggleAssignee, onRenameStory,
}: KanbanColumnProps) {
  const { setNodeRef, isOver } = useDroppable({ id });
  const t = useTranslations('board');
  const inputRef = useRef<HTMLInputElement>(null);
  const [composing, setComposing] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // f1910a31: ?view=new 신호(nonce>0)면 인라인 컴포저 open. 컴포저 input의 autoFocus가 포커스 처리.
  useEffect(() => {
    if (autoComposeSignal && autoComposeSignal > 0) setComposing(true);
  }, [autoComposeSignal]);

  const startCompose = () => {
    setDraftTitle('');
    setComposing(true);
  };
  const cancelCompose = () => {
    setComposing(false);
    setDraftTitle('');
  };
  const submitCompose = async () => {
    const title = draftTitle.trim();
    if (!title || !onCreateStory || submitting) return;
    setSubmitting(true);
    try {
      await onCreateStory(id, title);
      setDraftTitle('');
      setComposing(false);
    } finally {
      setSubmitting(false);
    }
  };

  const isDragging = dragStatus != null;
  const isValidTarget = isDragging && (VALID_TRANSITIONS[dragStatus] ?? []).includes(id);
  const isInvalidTarget = isDragging && !isValidTarget && dragStatus !== id;

  const statusColor = STATUS_COLOR[id] ?? STATUS_COLOR['backlog'];
  // AC1: WIP 초과 시 빨간 강조
  // 4908 — 열 면은 «내용 칸 층»(LAYER.panel)이 기본이다. WIP 초과(붉은 면) · 놓을 수 있는 열(녹색 테두리)은 같은 속성을 다른 값으로 덮어야 해서(Tailwind 생성 순서상 클래스 두 개가 겹치면 뒤쪽이 이긴다) 면 · 테두리를 한 곳에서 하나만 고른다.
  const colClass = wipExceeded
    ? 'border-transparent bg-destructive-tint ring-1 ring-destructive'
    : isOver && isValidTarget
      ? `${LAYER.panel} border-ds-line ring-1 ring-ds-action`
      : isValidTarget
        ? `${LAYER.panel} border-ds-done`
        : isInvalidTarget
          ? `${LAYER.panel} border-ds-line opacity-45`
          : `${LAYER.panel} border-ds-line`; // E-MODERN A: status 색 tint 배경 전면 제거(색=신호만·헤더 dot이 유일 상태색)

  return (
    <div
      ref={setNodeRef}
      data-board-column={id}
      className={`flex h-full flex-col rounded-xl border p-3 transition lg:[@media(max-height:600px)]:py-1.5 ${collapsed ?'w-13 min-w-13' : 'w-70 min-w-60'} ${colClass}`}
    >
      {isDragging && isValidTarget && (
        // story #2590(TIER3) — tint 위 계열색 글자는 text-foreground(#2420 규칙).
        <div className="mb-3 rounded-md border border-success-border/30 bg-success-tint px-2 py-1 text-center text-micro font-medium text-foreground">
          {t('validDrop')}
        </div>
      )}

      {/* 컬럼 헤더 */}
      <div className={`mb-3 flex flex-col gap-2 lg:[@media(max-height:600px)]:mb-2 ${collapsed ? 'items-center' : ''}`}>
        <div className={`flex gap-3 ${collapsed ? 'flex-col items-center' : 'items-center justify-between touch:flex-wrap'}`}> {/* story 5109 ⓒ: on a phone the header's three icon buttons are 44 boxes — the actions group drops under a long title instead of squeezing it (touch:flex-wrap · touch:ml-auto below) */}
          {collapsed ? (
            <>
              <button
                type="button"
                aria-label={t('expandDoneColumn')}
                onClick={onToggleCollapse} aria-expanded={!collapsed}
                className={`flex h-5 w-5 touch:size-ds-touch items-center justify-center rounded transition ${wipExceeded ? 'text-foreground' : 'text-muted-foreground'}`}
              >
                <ChevronDown className="size-ds-icon-sm" />
              </button>
              {/* story #3865(AC1, PO CHANGES 2026-09-14 11:40Z 정정) — 이 컬럼 wrapper는
                  wipExceeded일 때만 bg-destructive-tint를 입는다(colClass) — 평시(미초과)엔
                  tint 자체가 없어 muted-foreground가 원래 대비 그대로 안전하다. wipExceeded일
                  때만 ink로 올리는 조건부 교체(평시 시안 변경 0, PO CHANGES 처방①). */}
              <span className={`text-editorial-meta tabular-nums ${wipExceeded ? 'text-destructive' : 'text-muted-foreground'}`}>
                {totalCount !== undefined ? (hasMore ? `${totalCount}+` : totalCount) : stories.length}
              </span>
            </>
          ) : (
            <>
              {/* story #2969 §1.3-b(doc proofline-system-layer-2969, PR-5) — 컬럼헤더=소헤딩
                  (Heading 무게, sans 유지 — 한글이라 caps/mono 금지). 크기(text-xs)는 불변. */}
              {/* 유나 design:changes(PR#3687, 2026-09-01) — org 커스텀 라벨은 길이가
                  자유(«아이디어 검토 대기열»)라 고정폭 컬럼(w-70)에서 wip 카운트·
                  버튼을 밀어낼 수 있었다. h3에 min-w-0(flex item이 컨텐츠 크기로
                  안 밀어붙이게)+텍스트 자체에 truncate, 잘려도 title로 전체 문구 확인. */}
              <h3 className="flex min-w-0 items-center gap-2 text-xs font-extrabold text-foreground lg:[@media(max-height:600px)]:leading-5"> {/* story 5048 T0 ②d: 글자 16/24 — 낮은 창(≤ 600)에서는 제목 줄높이 20으로(열 칸 ≥ 90) */}
                <span className={`size-1.5 shrink-0 rounded-full ${statusColor.dot}`} aria-hidden="true" />
                <span className="truncate" title={label}>{label}</span>
              </h3>
              <div className="flex shrink-0 items-center gap-1.5 touch:ml-auto">
                {/* AC1: WIP 초과 배지 */}
                {wipExceeded && (
                  <Badge variant="destructive" className="text-micro">
                    {t('wipLimitExceeded')}
                  </Badge>
                )}
                {/* AC1: WIP limit 배지 (설정된 경우) */}
                {wipLimit !== null && wipLimit !== undefined && !wipExceeded && (
                  <Badge variant="outline" className={`text-micro ${wipExceeded ? 'text-foreground' : 'text-muted-foreground'}`}>
                    {t('wipLimitLabel')}: {wipLimit}
                  </Badge>
                )}
                {/* 카드 수 — pill/shadow/mono 제거·tabular(정렬 유지·결 정갈). story #3865(AC1,
                    PO CHANGES 2026-09-14 11:40Z 정정) — wipExceeded일 때만 ink, 평시엔
                    muted-foreground 유지(평시 시안 변경 0). */}
                <span className={`text-xs tabular-nums lg:[@media(max-height:600px)]:leading-5 ${wipExceeded ? 'text-destructive' : 'text-muted-foreground'}`}>
                  {totalCount !== undefined ? (hasMore ? `${totalCount}+` : totalCount) : stories.length}
                </span>
                {/* AC5: WIP limit 편집 버튼 */}
                <button
                  type="button"
                  aria-label={t('wipLimitSet')}
                  title={t('wipLimitSet')}
                  onClick={onWipLimitEdit}
                  className={`flex h-5 w-5 touch:size-ds-touch items-center justify-center rounded transition ${wipExceeded ? 'text-foreground' : 'text-muted-foreground'}`}
                >
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
                    <path d="M11.013 1.427a1.75 1.75 0 012.474 2.474L4.92 12.47l-3.265.905.905-3.265 8.453-8.683z" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                </button>
                {/* BOARD-03: done 컬럼 접기 버튼 */}
                {onToggleCollapse && (
                  <button
                    type="button"
                    aria-label={t('collapseDoneColumn')}
                    onClick={onToggleCollapse} aria-expanded={!collapsed}
                    className={`flex h-5 w-5 touch:size-ds-touch items-center justify-center rounded transition ${wipExceeded ? 'text-foreground' : 'text-muted-foreground'}`}
                  >
                    <ChevronUp className="size-ds-icon-sm" />
                  </button>
                )}
                {onCreateStory ? (
                  <button
                    type="button"
                    aria-label={t('addStory')}
                    title={t('addStory')}
                    onClick={startCompose}
                    className={`flex h-5 w-5 touch:size-ds-touch items-center justify-center rounded transition hover:bg-muted ${wipExceeded ? 'text-foreground' : 'text-muted-foreground'}`}
                  >
                    <Plus className="size-ds-icon-sm" />
                  </button>
                ) : null}
              </div>
            </>
          )}
        </div>

        {/* AC5: WIP limit 편집 UI */}
        {!collapsed && wipEditing && (
          <div className="flex items-center gap-2">
            <Input
              ref={inputRef}
              type="number"
              min={1}
              value={wipDraft ?? ''}
              onChange={(e) => onWipDraftChange?.(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') onWipLimitSave?.();
                if (e.key === 'Escape') onWipLimitRemove?.();
              }}
              placeholder={t('wipLimitLabel')}
              className="h-7 w-24"
              autoFocus
            />
            <Button size="sm" variant="default" className="h-7 px-2 text-xs" onClick={onWipLimitSave}>
              {t('wipLimitSave')}
            </Button>
            <Button size="sm" variant="ghost" className={`h-7 px-2 text-xs ${wipExceeded ? 'text-foreground' : 'text-muted-foreground'}`} onClick={onWipLimitRemove}>
              {t('wipLimitRemove')}
            </Button>
          </div>
        )}
      </div>

      {!collapsed && composing ? (
        <div className="mb-2 rounded-xl border border-ds-line-control bg-background/50 p-2">
          <Input
            autoFocus
            value={draftTitle}
            onChange={(e) => setDraftTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void submitCompose();
              } else if (e.key === 'Escape') {
                cancelCompose();
              }
            }}
            placeholder={t('addStoryPlaceholder')}
            className="h-8 text-base lg:text-sm"
          />
          <div className="mt-2 flex items-center gap-2">
            <Button
              size="sm"
              variant="default"
              className="h-7 px-2 text-xs"
              onClick={() => void submitCompose()}
              disabled={submitting || !draftTitle.trim()}
            >
              {t('addStorySubmit')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className={`h-7 px-2 text-xs ${wipExceeded ? 'text-foreground' : 'text-muted-foreground'}`}
              onClick={cancelCompose}
            >
              {t('addStoryCancel')}
            </Button>
          </div>
        </div>
      ) : null}

      {!collapsed && (
        <>
          <SortableContextCompat items={stories.map((s) => s.id)} strategy={verticalListSortingStrategy}>
            {/* story #2062: overflow-y-auto가 패딩 0이면 #2057 포커스 링(outline-offset 2px+
                width 2px=4px 돌출)이 이 스크롤 클리핑 박스에 위·좌·우 3면이 잘린다(CSS 스펙상
                overflow-y만 지정해도 overflow-x가 auto로 계산돼 좌우도 클리핑 박스가 된다).
                p-1.5(6px)로 4px 돌출분보다 넉넉한 여백을 준다. */}
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto p-1.5 [&>*]:shrink-0">
              {stories.length === 0 && !composing ? (
                <div className="flex min-h-25 items-center justify-center px-4 text-center">
                  <p className={`text-xs ${wipExceeded ? 'text-foreground' : 'text-muted-foreground'}`}>{t('noStories')}</p>
                </div>
              ) : null}
              {stories.map((story) => (
                <StoryCard
                  key={story.id}
                  story={story}
                  epicName={story.epic_id ? epicMap[story.epic_id] : undefined}
                  assignee={story.assignee_id ? memberMap[story.assignee_id] : undefined}
                  assignees={(story.assignee_ids ?? []).flatMap((id) => memberMap[id] ? [memberMap[id]] : [])}
                  onClick={() => onStoryClick(story)}
                  onEdit={onEditStory}
                  onChangeStatus={onChangeStatus}
                  onAssign={onAssignStory}
                  onDelete={onDeleteStory}
                  projectId={projectId}
                  onKickoff={onKickoffStory}
                  lastExecution={executionMap?.[story.id] ?? null}
                  blockedBy={blockedByMap?.[story.id] ?? []}
                  labels={storyLabelsMap?.[story.id] ?? []}
                  gates={storyGatesMap?.[story.id] ?? []}
                  lineStatus={storyLineMap?.[story.id]}
                  verifiedBy={story.human_verified_by ? memberMap[story.human_verified_by] : undefined}
                  getStatusLabel={getStatusLabel}
                  selected={selectedStoryId === story.id}
                  assignableMembers={assignableMembers}
                  onToggleAssignee={onToggleAssignee}
                  onRename={onRenameStory}
                />
              ))}
            </div>
          </SortableContextCompat>

          {/* CB-S4: 더 보기 버튼 */}
          {hasMore && (
            <div className="mt-2 px-1">
              <button
                type="button"
                onClick={onLoadMore}
                disabled={loadingMore}
                className={`w-full rounded-md px-3 py-1.5 text-xs hover:bg-ds-surface-soft disabled:opacity-50 ${wipExceeded ? 'text-foreground' : 'text-muted-foreground'}`}
              >
                {/* story #3776(1층B) — "불러오는 중..."/"더 보기", board ns의 기존 loading/loadMore 키 재사용. */}
                {loadingMore ? t('loading') : t('loadMore')}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
