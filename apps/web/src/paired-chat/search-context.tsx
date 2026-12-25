'use client';

// story 5228 (search) — how a screen of the window opens the window's search: the wide window has it in the icon bar (wide-menu.tsx), a phone has an icon in the head of the screens that have a list (the web's own
// phone has it in its top bar, which this window does not draw).
import { createContext, useContext } from 'react';
import { useTranslations } from 'next-intl';
import { IconButton } from '@/components/ds/icon-button';

export const PairedSearchContext = createContext<(() => void) | null>(null);

/** the icon that opens the search — drawn on a phone only (the wide window's is in its icon bar); nothing where the window gives no search */
export function PairedSearchButton() {
  const open = useContext(PairedSearchContext);
  const t = useTranslations('nav');
  if (!open) return null;
  return <span className="lg:hidden"><IconButton icon="search" label={t('search')} onClick={open} data-testid="paired-search-open" /></span>;
}
