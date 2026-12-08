'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowUpCircle, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  detectApprovalIntent, detectCompletionIntent, detectAssignmentIntent,
  extractEntityRefs, firstRefOfType, type IntentSuggestionKind, type EntityRef,
} from '@/lib/intent-suggestion-classifier';
import { isSuggestionDismissed, dismissSuggestion } from '@/lib/intent-suggestion-dismissal';
import type { EntityStatusFetchState } from '@/components/chat/entity-status-labels';
import { useDashboardContext } from '@/app/dashboard/dashboard-shell';
import { useFlatHref } from '@/hooks/use-flat-href';

interface IntentSuggestionCardProps {
  messageId: string;
  content: string;
  /** AC1과 동형(reference-suggestion-row.tsx) — 보낸 사람 본인의 메시지 아래에서만 묻는다. */
  isMine: boolean;
  /** chat-view.tsx가 대화당 1회 배치조회한 「타입:id → 상태」 캐시 — B2(#2669)와 동일 재사용,
   * 이 카드 전용의 추가 fetch를 만들지 않는다(승인/완료 두 축 모두 이 캐시만으로 판정). */
  entityStatusByKey?: Record<string, EntityStatusFetchState>;
}

type Suggestion = { kind: IntentSuggestionKind; ref: EntityRef; label: string; endpoint: string; body: Record<string, unknown> };

type ActionState = { status: 'idle' } | { status: 'submitting' } | { status: 'done' } | { status: 'failed' };
const IDLE: ActionState = { status: 'idle' };

function rawStatusOf(entityStatusByKey: Record<string, EntityStatusFetchState> | undefined, ref: EntityRef): string | null {
  // use-entity-status-batch.ts는 키를 `${type}:${id}`.toLowerCase()로 저장한다 — 여기서도
  // 똑같이 낮춰야 조회가 맞는다(안 맞추면 항상 "아직 모름"으로 새는 조용한 미스매치).
  const state = entityStatusByKey?.[`${ref.type}:${ref.id}`.toLowerCase()];
  return state?.kind === 'resolved' ? state.raw : null;
}

/** story #2638 — 승인/완료/배정 3축을 우선순위 순으로 딱 하나만 고른다(과잉 카드 방지,
 * classifier.ts의 "메시지당 최대 1건" 절제와 동형). 순수 함수 — 테스트가 직접 부른다. */
export function computeSuggestion(
  content: string, entityStatusByKey: Record<string, EntityStatusFetchState> | undefined,
): Suggestion | null {
  const refs = extractEntityRefs(content);

  if (detectApprovalIntent(content)) {
    const ref = firstRefOfType(refs, ['doc']);
    if (ref && rawStatusOf(entityStatusByKey, ref) === 'draft') {
      return {
        kind: 'approval', ref, label: 'intentSuggestionApprovalCta',
        endpoint: `/api/docs/${ref.id}/transition`, body: { status: 'pending' },
      };
    }
  }
  if (detectCompletionIntent(content)) {
    const ref = firstRefOfType(refs, ['story', 'task']);
    const status = ref ? rawStatusOf(entityStatusByKey, ref) : null;
    if (ref && status !== null && status !== 'done') {
      return {
        kind: 'completion', ref, label: 'intentSuggestionCompletionCta',
        endpoint: ref.type === 'story' ? `/api/stories/${ref.id}` : `/api/tasks/${ref.id}`,
        body: { status: 'done' },
      };
    }
  }
  if (detectAssignmentIntent(content)) {
    const ref = firstRefOfType(refs, ['story', 'task']);
    if (ref) {
      return {
        kind: 'assignment', ref, label: 'intentSuggestionAssignmentCta',
        endpoint: ref.type === 'story' ? `/api/stories/${ref.id}` : `/api/tasks/${ref.id}`,
        // handleConfirm이 currentTeamMemberId로 치환해 보낸다 — 여기 body는 순수 판정용
        // 자리표시(실제 요청에 안 실림).
        body: {},
      };
    }
  }
  return null;
}

export function IntentSuggestionCard({ messageId, content, isMine, entityStatusByKey }: IntentSuggestionCardProps) {
  const flatHref = useFlatHref(); // story #4231 — flat 링크 `?p=`
  const t = useTranslations('chats');
  const { currentTeamMemberId } = useDashboardContext();
  const [dismissedLocally, setDismissedLocally] = useState(false);
  const [state, setState] = useState<ActionState>(IDLE);

  const suggestion = useMemo(
    () => (isMine ? computeSuggestion(content, entityStatusByKey) : null),
    [isMine, content, entityStatusByKey],
  );

  if (!suggestion) return null;
  if (dismissedLocally || isSuggestionDismissed(messageId, suggestion.kind)) return null;
  if (state.status === 'done') return null;

  const handleDismiss = () => {
    dismissSuggestion(messageId, suggestion.kind);
    setDismissedLocally(true);
  };

  // story #3004 — 'approval'은 이제 handleConfirm에 안 닿는다(위 렌더가 Link로 갈라놨다).
  // 남는 kind는 completion/assignment 둘 다 PATCH.
  const handleConfirm = async () => {
    setState({ status: 'submitting' });
    try {
      let body = suggestion.body;
      if (suggestion.kind === 'assignment') {
        if (!currentTeamMemberId) { setState({ status: 'failed' }); return; }
        body = { assignee_id: currentTeamMemberId };
      }
      const res = await fetch(suggestion.endpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) { setState({ status: 'failed' }); return; }
      setState({ status: 'done' });
    } catch {
      setState({ status: 'failed' });
    }
  };

  return (
    <div className="mt-1 flex items-center gap-2 rounded-md border border-dashed border-ds-line-control px-2.5 py-1.5 text-xs text-foreground dark:bg-ds-surface-sunk">
      <ArrowUpCircle className="size-ds-icon-sm shrink-0 text-primary" aria-hidden />
      <span className="flex-1">{t(suggestion.label)}</span>
      {state.status === 'failed' && <span className="text-destructive">{t('intentSuggestionFailed')}</span>}
      {suggestion.kind === 'approval' ? (
        // story #3004(선생님 정책 확定 2026-08-24) — approver_member_id가 서버 필수이 되며
        // 이 슬림 카드에서 직접 제출하던 경로를 걷어냈다(결재자 픽커를 놓을 공간이 없다 —
        // Pedro 리뷰 PR #3435). 문서 페이지(doc-gate-section.tsx, 픽커 실물 보유)로
        // route-first 딥링크한다.
        <Link
          // 대상-프로젝트: 의도 제안 참조는 문서 id뿐이라 대상 프로젝트를 모른다(문서 페이지가 착지 뒤 자기 프로젝트로 연다).
          href={flatHref(`/docs?id=${suggestion.ref.id}`)}
          onClick={handleDismiss}
          className="rounded border border-ds-line-control px-1.5 py-0.5 font-medium text-primary hover:bg-ds-action-soft touch:inline-flex touch:min-h-ds-touch touch:min-w-ds-touch touch:items-center touch:justify-center"
        >
          {t('intentSuggestionGoToDoc')}
        </Link>
      ) : (
        <button
          type="button"
          onClick={() => void handleConfirm()}
          disabled={state.status === 'submitting'}
          className="rounded border border-ds-line-control px-1.5 py-0.5 font-medium text-primary hover:bg-ds-action-soft disabled:opacity-60 touch:inline-flex touch:min-h-ds-touch touch:min-w-ds-touch touch:items-center touch:justify-center"
        >
          {state.status === 'submitting' ? t('intentSuggestionSubmitting') : t('intentSuggestionConfirm')}
        </button>
      )}
      <button type="button" onClick={handleDismiss} className="shrink-0 text-muted-foreground hover:text-foreground touch:inline-flex touch:min-h-ds-touch touch:min-w-ds-touch touch:items-center touch:justify-center" aria-label={t('intentSuggestionDismiss')}>
        <X className="size-ds-icon-sm" aria-hidden />
      </button>
    </div>
  );
}
