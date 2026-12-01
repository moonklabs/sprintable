'use client';

import { useEffect, useMemo, useState } from 'react';
import { Check, Clock, Lock, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatHitlReply, type HitlRequest } from '@/lib/hitl-classifier';

export interface HitlAnswer {
  decision: 'allow' | 'deny';
  reason?: string;
}

interface HitlApprovalCardProps {
  request: HitlRequest;
  createdAt: string;
  /** story #2572 AC3: 이 요청 뒤에 이미 human allow/deny 답이 관측됐으면(다른 기기 포함) 버튼을 잠근다. */
  answer: HitlAnswer | null;
  onRespond: (content: string) => Promise<void>;
}

export function HitlApprovalCard({ request, createdAt, answer, onRespond }: HitlApprovalCardProps) {
  const t = useTranslations('chats');
  const deadline = useMemo(
    () => new Date(createdAt).getTime() + request.timeoutSec * 1000,
    [createdAt, request.timeoutSec],
  );
  const [submitting, setSubmitting] = useState(false);
  const [showDenyInput, setShowDenyInput] = useState(false);
  const [reason, setReason] = useState('');
  const [sendError, setSendError] = useState(false);

  const isSettled = answer !== null;

  // AC3: 만료 표시 — 아직 미응답인 동안에만 1초 tick으로 재평가(응답 후엔 재렌더 불필요).
  const [, forceTick] = useState(0);
  useEffect(() => {
    if (isSettled) return;
    const id = setInterval(() => forceTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [isSettled]);

  const isExpired = !isSettled && Date.now() >= deadline;
  // AC3: 중복 클릭 방지 — 이미 응답됨(타 기기 포함) · 만료됨 · 전송 중 모두 잠금.
  const locked = isSettled || isExpired || submitting;

  const respond = async (content: string) => {
    setSendError(false);
    setSubmitting(true);
    try {
      await onRespond(content);
      setShowDenyInput(false);
    } catch {
      setSendError(true);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-w-0 max-w-full rounded-xl rounded-tl-sm border border-warning-border bg-warning-bg px-3.5 py-3">
      {/* 유나 design:changes(2026-08-11) — tint 배경 위 계열색 글자(text-warning)는 라이트에서
          2.06:1로 AA 미달(DS 규칙 #2420 v3: tint/subtle 배경 위 글자는 --foreground). 경고
          정체성은 bg-warning-bg+border+아이콘이 이미 싣는다. */}
      <div className="mb-1.5 flex items-center gap-1.5 text-editorial-meta font-medium text-foreground">
        <Lock className="h-3 w-3" aria-hidden />
        {t('hitlRequestLabel')}
      </div>

      <code className="mb-1.5 inline-block max-w-full truncate rounded bg-overlay-fill-2 px-1.5 py-0.5 font-mono text-xs text-foreground">
        {request.toolName}
      </code>

      <pre className="mb-2.5 max-h-32 overflow-auto scrollbar-visible whitespace-pre-wrap break-all rounded-lg bg-overlay-fill-1 p-2 font-mono text-editorial-meta leading-relaxed text-muted-foreground">
        {request.inputSummary}
      </pre>

      {isSettled ? (
        <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-foreground">
          {answer.decision === 'allow' ? <Check className="size-ds-icon-sm text-primary" /> : <X className="size-ds-icon-sm text-destructive" />}
          {answer.decision === 'allow' ? t('hitlApproved') : t('hitlDenied')}
          {answer.reason && <span className="font-normal text-muted-foreground">— {answer.reason}</span>}
        </div>
      ) : isExpired ? (
        // 유나 design:changes — 만료는 사람의 결정(허용/거부)과 다른 성질(시스템 종료)이라
        // 같은 무게를 주지 않는다: muted + Clock으로 위계를 낮춘다.
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Clock className="size-ds-icon-sm" aria-hidden />
          {t('hitlExpired')}
        </div>
      ) : showDenyInput ? (
        <div className="flex flex-col gap-1.5 sm:flex-row">
          <Input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={t('hitlDenyReasonPlaceholder')}
            disabled={locked}
            className="h-8 flex-1 touch:min-h-ds-touch"
            autoFocus
          />
          <div className="flex gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="destructive"
              onClick={() => void respond(formatHitlReply('deny', reason))}
              disabled={locked}
              className="flex-1 touch:min-h-ds-touch sm:flex-none"
            >
              {t('hitlDenySubmit')}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setShowDenyInput(false)} disabled={submitting} className="touch:min-h-ds-touch touch:min-w-ds-touch">
              {t('hitlCancel')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex gap-1.5">
          <Button
            type="button"
            size="sm"
            onClick={() => void respond(formatHitlReply('allow'))}
            disabled={locked}
            className="flex-1 touch:min-h-ds-touch"
          >
            {/* story 5079 — the person answers an agent's approval request with these two: on a touch screen each is a 44 high press (the drawn size stays on a mouse) */}
            <Check className="size-ds-icon-sm" aria-hidden />
            {t('hitlAllow')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            onClick={() => setShowDenyInput(true)}
            disabled={locked}
            className="flex-1 touch:min-h-ds-touch"
          >
            <X className="size-ds-icon-sm" aria-hidden />
            {t('hitlDeny')}
          </Button>
        </div>
      )}

      {sendError && (
        // 유나 design:changes — text-destructive on bg-warning-bg = 4.37:1(AA 4.5 미달, 라이트).
        <p role="alert" aria-live="assertive" className="mt-1.5 text-editorial-meta text-foreground">
          {t('hitlSendFailed')}
        </p>
      )}
    </div>
  );
}
