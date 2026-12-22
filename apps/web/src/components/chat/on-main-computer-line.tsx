'use client';

import { useTranslations } from 'next-intl';
import { Icon } from '@/components/ds/icon';

/**
 * story 5215 — on the second computer's chat screen a card or a file of a message is not read (its request is not carried there): one quiet line stands in its place and says where it can be seen.
 * No button: there is nothing to press here. `words` = what the message itself says about it (the card's own line · the file's name).
 */
export function OnMainComputerLine({ what, words }: { what: 'card' | 'file'; words?: string }) {
  const t = useTranslations('chats');
  return (
    <div data-testid={`on-main-computer-${what}`} className="min-w-0 max-w-full rounded-ds-bubble border border-ds-line px-3.5 py-2.5 text-sm text-ds-ink-2 [overflow-wrap:anywhere]">
      {words?.trim() ? <p className="m-0 whitespace-pre-wrap text-foreground">{words}</p> : null}
      <p className="m-0 flex items-center gap-1.5 text-ds-small">
        <Icon name={what === 'file' ? 'attach_file' : 'desktop_windows'} size="sm" className="shrink-0" />
        {what === 'file' ? t('chatOnlyFileElsewhere') : t('chatOnlyCardElsewhere')}
      </p>
    </div>
  );
}
