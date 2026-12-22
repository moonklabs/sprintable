'use client';

import { useTranslations } from 'next-intl';
import { Button } from '@/components/ds/button';

/** story 5227 — the stream is back but the read of what was missed has failed: say that lines may be missing, and offer the read again (it is also asked for again by itself, see use-catch-up.ts) */
export function MissedLinesStrip({ onRefresh }: { onRefresh: () => void }) {
  const t = useTranslations('chats');
  return (
    <div className="flex flex-shrink-0 flex-wrap items-center justify-center gap-2 border-b border-ds-line bg-ds-surface px-4 py-1.5" data-testid="missed-lines-strip">
      <span role="status" className="text-ds-small text-ds-ink-2">{t('missedLines')}</span>
      <Button type="button" variant="quiet" onClick={onRefresh}>{t('refreshNow')}</Button>
    </div>
  );
}
