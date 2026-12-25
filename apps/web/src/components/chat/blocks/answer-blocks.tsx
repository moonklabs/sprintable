'use client';

import { useCallback, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ds/button';
import { ConfirmDialog } from '@/components/ds/dialog';
import { Icon } from '@/components/ds/icon';
import { announceChatBlockAnswered, parseAnswer, type BlockAnswer, type BlockAnswers } from '@/lib/chat-block-answers';
import { fetchWithAuth } from '@/lib/db/client';
import type { ActionsBlock, ChoicesBlock } from './block-types';
import { ChoicesBody } from './choices-card-face';

/**
 * story 5062 (K2) — the blocks a PERSON answers by pressing. The press goes to the server (`POST …/messages/{id}/blocks/{index}/answer`, the STORED block's index) which keeps it once, leaves one line in
 * the room for the agent, and answers with the answer that stands; the card then turns in place into «○○님의 선택: B» through the same announcement every other open copy hears. A second press (409) carries
 * the answer that already stands, and the card shows THAT — never the press that lost.
 */
type PressResult = { kind: 'ok' | 'stood'; answer: BlockAnswer } | { kind: 'failed' };

export function usePress(conversationId: string, messageId: string, blockIndex: number) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // story 5242: WHY it did not go (a form says more than «press again»): 0 = the request never answered (a lost line · a refusing gateway) · else the server's status
  const [status, setStatus] = useState<number | null>(null);
  const busyRef = useRef(false);
  const send = useCallback(async (payload: { value: string } | { values: Record<string, unknown> }): Promise<void> => {
    if (busyRef.current) return; // (one press at a time — the server keeps the first anyway)
    busyRef.current = true;
    setBusy(true);
    setFailed(false);
    setStatus(null);
    let result: PressResult = { kind: 'failed' };
    try {
      const res = await fetchWithAuth(`/api/conversations/${conversationId}/messages/${messageId}/blocks/${blockIndex}/answer`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => null)) as { data?: { answer?: unknown } | null; answer?: unknown; error?: { answer?: unknown } | null } | null;
      if (res.ok) {
        const a = parseAnswer(body?.data?.answer ?? body?.answer);
        if (a) result = { kind: 'ok', answer: a };
      } else if (res.status === 409) {
        const a = parseAnswer(body?.error?.answer);
        if (a) result = { kind: 'stood', answer: a };
      } else {
        setStatus(res.status);
      }
    } catch {
      setStatus(0); // (a network failure: the card stays open and says so)
    }
    busyRef.current = false;
    setBusy(false);
    if (result.kind === 'failed') { setFailed(true); return; }
    announceChatBlockAnswered({ conversationId, messageId, blockIndex, answer: result.answer });
  }, [conversationId, messageId, blockIndex]);
  const press = useCallback((value: string): Promise<void> => send({ value }), [send]);
  return { press, send, busy, failed, status };
}

export function ChoicesAnswerBlock({ block, conversationId, messageId, answers }: { block: ChoicesBlock; conversationId: string; messageId: string; answers: BlockAnswers | null }) {
  const t = useTranslations('chats');
  const { press, busy, failed } = usePress(conversationId, messageId, block.index);
  const answer = answers?.[String(block.index)];
  const chosenAt = answer ? block.options.findIndex((o) => o.value === answer.value) : -1;
  // (no card of its own: it sits INSIDE the message's one card — `BlockCard`'s `answerSlot`)
  return (
    <div data-block="choices" data-state={answer && chosenAt >= 0 ? 'chosen' : 'open'} data-block-answer-index={block.index} className="flex min-w-0 flex-col gap-1.5">
      <ChoicesBody
        padded={false}
        openState={false}
        heading="h4"
        data={{
          question: block.question,
          context: block.context,
          options: block.options.map((o) => ({ label: o.label, hint: o.hint, recommended: o.recommended })),
          chosen: answer && chosenAt >= 0 ? { index: chosenAt, by: answer.by.name ?? '' } : undefined,
        }}
        onChoose={answer || busy ? undefined : (i) => { const o = block.options[i]; if (o) void press(o.value); }}
      />
      {failed ? <p role="status" className="m-0 text-ds-small text-ds-failed">{t('blockAnswerFailed')}</p> : null}
    </div>
  );
}

export function ActionsAnswerBlock({ block, conversationId, messageId, answers }: { block: ActionsBlock; conversationId: string; messageId: string; answers: BlockAnswers | null }) {
  const t = useTranslations('chats');
  const tc = useTranslations('common');
  const { press, busy, failed } = usePress(conversationId, messageId, block.index);
  const [confirming, setConfirming] = useState<number | null>(null);
  const answer = answers?.[String(block.index)];
  const asking = confirming !== null ? block.actions[confirming] : undefined;
  return (
    <div data-block="actions" data-state={answer ? 'pressed' : 'open'} data-block-answer-index={block.index} className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-col gap-2">
        <ul className="m-0 flex min-w-0 list-none flex-wrap gap-2 p-0">
          {block.actions.map((a, i) => {
            const mine = answer?.value === a.value;
            return (
              <li key={a.value} className="min-w-0">
                <Button
                  type="button"
                  variant={a.style === 'danger' ? 'danger' : a.style === 'primary' ? 'primary' : 'secondary'}
                  disabled={Boolean(answer) && !mine}
                  aria-pressed={answer ? mine : undefined}
                  iconStart={mine ? <Icon name="check_circle" /> : undefined}
                  onClick={answer || busy ? undefined : () => (a.confirm ? setConfirming(i) : void press(a.value))}
                  className="h-auto min-h-ds-control-sm whitespace-normal py-2 text-left [overflow-wrap:anywhere]"
                >
                  {a.label}
                </Button>
              </li>
            );
          })}
        </ul>
        {answer ? <p className="m-0 text-ds-small text-ds-ink-2">{t('blockChoicesBy', { name: answer.by.name ?? '', label: answer.label })}</p> : null}
        {failed ? <p role="status" className="m-0 text-ds-small text-ds-failed">{t('blockAnswerFailed')}</p> : null}
      </div>
      <ConfirmDialog
        open={asking !== undefined}
        onOpenChange={(open) => { if (!open) setConfirming(null); }}
        title={t('blockActionConfirmTitle', { label: asking?.label ?? '' })}
        description={asking?.confirm ?? ''}
        confirmLabel={t('blockActionConfirmYes')}
        cancelLabel={tc('cancel')}
        tone={asking?.style === 'danger' ? 'danger' : 'default'}
        loading={busy}
        onConfirm={() => { if (asking) { const v = asking.value; setConfirming(null); void press(v); } }}
      />
    </div>
  );
}
