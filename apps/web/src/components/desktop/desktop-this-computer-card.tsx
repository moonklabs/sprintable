'use client';

// story 4970 — inside the desktop app the «데스크톱 앱» slot says which computer this is and which build runs, instead of offering the download (선생님 11-16).
// Nothing new is written: the title and the two lines are the card's own words (`title` · `deviceChipAria` · `versionLabel`); the values are the ones the app already gives the page
// (`device.name` — the app's own panel — and `appVersion`, 4970's one added value). story 5141: an app that gives NO version is not hidden behind a missing line — it is said: «an older app that does not tell its version» and
// one way out, the public download of this channel's build (`/desktop/get/macos`, the same redirect the sign-in page offers). The page never guesses a number for it.
import { useState, useSyncExternalStore } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { appUpdate, appVersionOf, pressAppUpdate, subscribeAppUpdate, type SprintableDesktop } from '@/lib/desktop-app';

export function DesktopThisComputerCard({ bridge, hideTitle = false }: { bridge: SprintableDesktop; hideTitle?: boolean }) {
  const t = useTranslations('desktop');
  const version = appVersionOf(bridge);
  const name = bridge.device.name.trim();
  // story 4971 ③: a newer build the app found — a notice and ONE press (the app downloads it, checks it and restarts into it; nothing happens unasked)
  const offer = useSyncExternalStore(subscribeAppUpdate, appUpdate, () => null);
  const [pressing, setPressing] = useState(false);
  const canPress = !!offer && (offer.phase === 'available' || offer.phase === 'failed') && typeof bridge.startUpdate === 'function' && !pressing;
  const press = async () => { setPressing(true); try { await pressAppUpdate(bridge); } finally { setPressing(false); } };
  return (
    <Card className="space-y-2 p-4" data-testid="desktop-this-computer-card">
      {hideTitle ? null : <p className="text-ds-card-title font-semibold text-ds-ink">{t('title')}</p>}
      {name ? <p className="text-ds-small text-ds-ink-3" data-testid="desktop-this-computer-name">{t('deviceChipAria', { name })}</p> : null}
      {version ? <p className="text-ds-small text-ds-ink-3" data-testid="desktop-this-computer-version">{t('versionLabel', { version })}</p> : (
        <p className="text-ds-small text-ds-ink" data-testid="desktop-this-computer-old-app" role="status">
          {t('oldAppNoVersion')}{' '}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- a file download (a route handler that redirects to the file), not a page: <Link> would try a client navigation to it (the sign-in page's «Mac 앱 받기» is the same link) */}
          <a href="/desktop/get/macos" className="inline-flex touch:min-h-ds-touch items-center font-medium text-brand-text underline underline-offset-2" data-testid="desktop-this-computer-old-app-get">{t('oldAppGet')}</a>
        </p>
      )}
      {offer ? (
        <div className="flex flex-wrap items-center gap-2" data-testid="desktop-update-line" data-phase={offer.phase}>
          <p className="text-ds-small text-ds-ink" data-testid="desktop-update-text" role="status">
            {offer.phase === 'available' ? t('updateAvailable', { version: offer.version })
              : offer.phase === 'downloading' ? t('updateDownloading', { version: offer.version })
              : offer.phase === 'installing' ? t('updateInstalling', { version: offer.version })
              : t('updateFailed', { version: offer.version })}
          </p>
          {offer.why && offer.todo && (offer.phase === 'available' || offer.phase === 'failed') ? (
            <p className="basis-full text-ds-small text-ds-ink-3" data-testid="desktop-update-why" role="status">{offer.why} {offer.todo}</p>
          ) : null}
          {offer.phase === 'available' || offer.phase === 'failed' ? (
            <Button type="button" size="md" variant="primary" disabled={!canPress} onClick={() => { void press(); }} data-testid="desktop-update-button">
              {offer.phase === 'failed' ? t('updateRetry') : offer.mode === 'download' ? t('updateGet') : t('updateNow')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}
