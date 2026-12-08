'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import type { ChatMessage } from '@/hooks/use-chat-sse';
import type { EntityStatusFetchState } from './entity-status-labels';
import type { ReadingPanelTarget } from './reading-panel';
import type { EventDefinitionSummary } from '@/lib/block-template';
import { ChatMarkdown } from './chat-bubble';
import { MaterialChip } from '@/components/ui/material-chip';
import { computeReportDensity, RESULT_KICKER_LABEL } from '@/lib/chat-report-density';

/**
 * story 5150 — a message that was opened once stays open: the folded card shows a summary, the body is on the screen only after «view full», and a card that folds again every time the list redraws (a scroll
 * that unmounts the row · a reload · the thread panel) sends the person back to the same tap before they can select a line. Kept per message id, in this tab only (sessionStorage: gone when the tab closes), a
 * short list (the newest MAX) — nothing about WHAT was read, only that this message id was opened. A storage that cannot be read or written leaves the card as it was (folded on each draw).
 */
const OPENED_KEY = 'sprintable:report-opened';
const OPENED_MAX = 200;
function readOpened(): string[] {
  try { const v = JSON.parse(window.sessionStorage.getItem(OPENED_KEY) ?? '[]') as unknown; return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []; } catch { return []; }
}
export function wasOpened(messageId: string | null | undefined): boolean {
  return typeof window !== 'undefined' && typeof messageId === 'string' && messageId !== '' && readOpened().includes(messageId);
}
export function rememberOpened(messageId: string | null | undefined, open: boolean): void {
  if (typeof window === 'undefined' || typeof messageId !== 'string' || messageId === '') return;
  try {
    const rest = readOpened().filter((id) => id !== messageId);
    window.sessionStorage.setItem(OPENED_KEY, JSON.stringify((open ? [...rest, messageId] : rest).slice(-OPENED_MAX)));
  } catch { /* no storage: the card simply folds again next time */ }
}

interface ReportMessageSummaryProps {
  /** story 5150 — this message's id, for «opened once stays open» (absent: the card is never remembered) */
  messageId?: string | null;
  content: string;
  messageKind?: string | null;
  isMine: boolean;
  references: ChatMessage['references'];
  entityStatusByKey?: Record<string, EntityStatusFetchState>;
  onOpenReadingPanel?: (target: ReadingPanelTarget) => void;
  eventDefinitionsByKey?: Record<string, EventDefinitionSummary> | null;
  /** story 5091 — the pointers of the progress card drawn under these words (forwarded to ChatMarkdown) */
  coveredByCard?: ReadonlyArray<{ kind: string; ref: string }> | null;
}

/**
 * story #ec57c80c(v2 3호, 아티팩트 2fdc81aa) — 에이전트 report성 메시지 밀도 재설계. 소스
 * (메시지 content)는 무변경 — 표현 층 전용. 발동 조건(computeReportDensity) 미충족이거나
 * 펼친 상태면 기존 `ChatMarkdown` 경로 그대로(회귀 0, 사본 분화 금지) — 새 마크업은 접힌
 * 상태(kicker+리드+최상위 목록+더 보기)일 때만 나타난다.
 */
export function ReportMessageSummary({
  messageId, content, messageKind, isMine, references, entityStatusByKey, onOpenReadingPanel, eventDefinitionsByKey, coveredByCard,
}: ReportMessageSummaryProps) {
  const t = useTranslations('chats');
  // (codex 5150: read at first render, not in an effect — a card that came up folded and unfolded a moment later would send the person back to the tap. A server render cannot disagree with this: the chat's rows are
  // made only after the client fetched or was pushed its messages — nothing of the message list is rendered on the server — so there is no markup to hydrate against.)
  const [expanded, setExpandedRaw] = useState(() => wasOpened(messageId));
  const setExpanded = (open: boolean) => { rememberOpened(messageId, open); setExpandedRaw(open); };
  const density = computeReportDensity(content, messageKind);

  if (!density || expanded) {
    return (
      <>
        <ChatMarkdown
          content={content} isMine={isMine} references={references} entityStatusByKey={entityStatusByKey}
          onOpenReadingPanel={onOpenReadingPanel} eventDefinitionsByKey={eventDefinitionsByKey} coveredByCard={coveredByCard}
        />
        {density ? (
          <button
            type="button"
            onClick={() => setExpanded(false)}
            data-copy-ui=""
            className={`mt-1 text-editorial-meta font-medium hover:underline touch:inline-flex touch:min-h-ds-touch touch:min-w-ds-touch touch:items-center ${isMine ? 'text-ds-on-mine-link' : 'text-primary'}`}
          >
            {t('reportCollapse')}
          </button>
        ) : null}
      </>
    );
  }

  // story #5c29454b(③ result 카드, doc result-card-final-spec-5c29454b) — 판정 dot은
  // kicker가 정확히 «판정»일 때만(요청/핸드오프/확인 kicker엔 성공/반려 개념이 없다).
  const isVerdictKicker = density.kicker === RESULT_KICKER_LABEL;
  const verdictDotClass = isVerdictKicker
    ? density.verdictTone === 'success'
      ? 'bg-success'
      : density.verdictTone === 'destructive'
        ? 'bg-destructive'
        : isMine ? 'bg-ds-on-mine-2' : 'bg-muted-foreground'
    : null;
  // story 5048 T0 ①: this card sits on the own-message face (dark in light · white in dark) — the fixed ink / brand colours below would not read there, so own cards use the on-mine set
  const evidenceLabelClass = isMine ? 'text-ds-on-mine-2' : 'text-ds-ink-2';
  const nextBoxClass = isMine ? 'border-ds-on-mine-2' : 'border-ds-line-control dark:bg-ds-surface-sunk';
  const nextArrowClass = isMine ? 'text-ds-on-mine' : 'text-brand-text';
  const nextLabelClass = isMine ? 'text-ds-on-mine' : 'text-primary';
  const nextTextClass = isMine ? 'text-ds-on-mine' : 'text-foreground';
  const viewFullClass = isMine ? 'text-ds-on-mine-link' : 'text-primary';

  return (
    // story 4855 — the folded card shows a SUMMARY of the message: copying the whole message takes the source, not these lines (data-copy-source)
    <div data-copy-source="">
      {density.kicker ? (
        // story #3052(2984-S4) — MaterialChip(S1, 헤어라인+fill 0) 채택, bg-proof-blue-soft
        // 채움 폐지(§2 doc ⓒ kicker 판정 — 순수 SHIFT, 신호 아님).
        // story #5c29454b — 판정 dot(그래픽 신호, 텍스트는 계속 중립)을 chip 앞에 붙인다.
        <div data-copy-ui="" className="mb-1.5 flex items-center gap-1.5">
          {verdictDotClass ? <span className={`size-1.5 shrink-0 rounded-full ${verdictDotClass}`} aria-hidden /> : null}
          <MaterialChip className={isMine ? 'border-ds-on-mine-2 text-ds-on-mine-2' : undefined}>{density.kicker}</MaterialChip>
        </div>
      ) : null}
      <p className={`mb-1.5 text-sm font-medium leading-relaxed [overflow-wrap:anywhere] ${density.kicker ? '' : 'mt-0'}`}>
        {density.lead}
      </p>
      {density.topLevelItems.length > 0 ? (
        <>
          <p data-copy-ui="" className={`mb-1 mt-2.5 text-micro font-bold uppercase tracking-wide ${evidenceLabelClass}`}>
            {t('reportEvidenceLabel')}
          </p>
          <ul className="mb-1.5 flex flex-col gap-0.5">
            {density.topLevelItems.map((item, i) => (
              <li key={i} className="text-sm leading-relaxed [overflow-wrap:anywhere]">{item.text}</li>
            ))}
          </ul>
        </>
      ) : null}
      {density.nextAction ? (
        // story #5c29454b — 「다음 행동」 존. 원문에 명시적 구분자(다음:/→ 다음/Next:)가
        // 있을 때만 뜬다(no-fiction — 지어낸 다음 행동 금지, computeReportDensity 참조).
        <div className={`mt-2.5 flex gap-2 rounded-lg border px-2.5 py-2 ${nextBoxClass}`}>
          <span className={`font-bold ${nextArrowClass}`} aria-hidden>→</span>
          <p className="[overflow-wrap:anywhere]">
            <span data-copy-ui="" className={`font-semibold ${nextLabelClass}`}>{t('reportNextActionLabel')}</span>
            <span className={`text-xs ${nextTextClass}`}> {density.nextAction}</span>
          </p>
        </div>
      ) : null}
      <button
        type="button"
        onClick={() => setExpanded(true)}
        data-copy-ui=""
        className={`mt-1.5 text-editorial-meta font-semibold hover:underline touch:inline-flex touch:min-h-ds-touch touch:min-w-ds-touch touch:items-center ${viewFullClass}`}
      >
        {t('reportViewFull')}
      </button>
    </div>
  );
}
