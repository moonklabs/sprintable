'use client';

// story 4889 (W7~W10 · AC3 §2 «이 컴퓨터» 화면째): the page's one line saying what the screen holds. The cards below were six separate pieces with no head; now the page reads: note → two columns (the app · the phone) →
// the connected computers across the full width. 4913: the TITLE is the app frame's top bar's (DesktopScreenTitle) — no body <h1> here (the frame rule G1).
import { useSyncExternalStore } from 'react';
import { useTranslations } from 'next-intl';
import { desktopApp, subscribeDesktopApp, type SprintableDesktop } from '@/lib/desktop-app';

export function DesktopPageHead({ serverHost = false, ownServer = false }: { serverHost?: boolean; ownServer?: boolean }) {
  const t = useTranslations('desktop');
  // story 5185 (PO 12-14): the app's own server (`ownServer`) draws ONE phone card — the org's «원격 제어» switch — and no «연결된 기기» list, no download: the other two lines promise things this screen does not have there, so it says what it holds.
  // story 4970: inside the app there is no «getting the app» (the person is in it) — the same sentence without that clause (the one mark is desktopApp(), never a user-agent guess)
  const inApp = useSyncExternalStore<SprintableDesktop | undefined>(subscribeDesktopApp, desktopApp, () => undefined);
  return (
    <header data-testid="desktop-page-head">
      <p className="break-keep text-sm text-muted-foreground">{t(serverHost ? 'pageNoteServerHost' : ownServer ? 'pageNoteOwnServer' : inApp ? 'pageNoteInApp' : 'pageNote')}</p>
    </header>
  );
}
