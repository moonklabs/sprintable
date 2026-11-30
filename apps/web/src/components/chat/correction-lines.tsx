'use client';

import { useTranslations } from 'next-intl';
import { Button } from '@/components/ds/button';
import { Icon } from '@/components/ds/icon';
import { CorrectedNotice } from '@/components/chat/blocks/v2-blocks';

/**
 * story 5066 (K5c-3) — the two ends of a CORRECTION, on the message that was corrected and on the message that corrects.
 *  - on the earlier message: «수정됨 · 수정본 보기» (the word says it — colour is only the helper) and, where the screen can jump to a message, a button that goes to the correcting one;
 *  - on the correcting message: «이전 메시지» — a button that goes back to the message it corrects.
 * `onGoTo` absent (a screen that cannot jump — a thread panel) = the words only, never a button that leads nowhere. A touch part is at least 44 high (the card rule).
 */
export function CorrectionLines({ correctedById, correctsId, onGoTo }: { correctedById: string | null; correctsId: string | null; onGoTo?: (messageId: string) => void }) {
  const t = useTranslations('chats');
  if (!correctedById && !correctsId) return null;
  const line = 'flex min-h-ds-touch min-w-0 max-w-full items-center text-ds-sm text-ds-ink-2 [@media(pointer:fine)]:min-h-0';
  // (a pointer-follow button: the DS Button, quiet — no frame, left-aligned, the words wrap)
  const btn = 'h-auto w-auto max-w-full justify-start gap-1.5 whitespace-normal rounded-ds-control px-0 py-0 text-left font-normal text-ds-ink-2 hover:text-ds-ink [@media(pointer:fine)]:min-h-0';
  return (
    <div data-testid="chat-bubble-correction" className="flex min-w-0 max-w-full flex-col items-start gap-0.5">
      {correctedById && (onGoTo
        ? <Button type="button" variant="quiet" data-testid="chat-bubble-corrected" onClick={() => onGoTo(correctedById)} className={`${line} ${btn}`}><CorrectedNotice /></Button>
        : <span data-testid="chat-bubble-corrected" className={line}><CorrectedNotice followable={false} /></span>)}
      {correctsId && (onGoTo
        ? <Button type="button" variant="quiet" data-testid="chat-bubble-corrects" onClick={() => onGoTo(correctsId)} className={`${line} ${btn}`}><Icon name="undo" /><span className="underline">{t('blockCorrectionOf')}</span></Button>
        : <span data-testid="chat-bubble-corrects" className={`${line} gap-1.5`}><Icon name="undo" /><span>{t('blockCorrectionOf')}</span></span>)}
    </div>
  );
}
