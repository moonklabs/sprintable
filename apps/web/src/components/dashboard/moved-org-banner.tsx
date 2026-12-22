'use client';

import { useTranslations } from 'next-intl';
import { useDashboardContext } from '@/app/dashboard/dashboard-shell';
import { Banner } from '@/components/ds/banner';
import { Button } from '@/components/ds/button';

/**
 * story 5225 — the organization in view was moved to another server: this one only shows it. Says so and where to write now, on every screen of the shell, and cannot be closed (what a person writes here
 * is not kept). The server says it with the organization (`GET /api/v2/organizations` · `moved_to`), the same state that refuses the writes.
 */
export function MovedOrgBanner() {
  const t = useTranslations('movedOrg');
  const { orgId, orgMemberships } = useDashboardContext();
  const movedTo = orgMemberships.find((o) => o.orgId === orgId)?.movedTo;
  if (movedTo === null || movedTo === undefined) return null;
  return (
    <Banner
      tone="needs-hand"
      action={movedTo ? <Button asChild variant="secondary"><a href={movedTo} target="_blank" rel="noreferrer">{t('open')}</a></Button> : undefined}
    >
      <span data-testid="moved-org-banner">
        <b className="font-semibold">{t('title')}</b> {movedTo ? t('body', { address: movedTo }) : t('bodyNoAddress')}
      </span>
    </Banner>
  );
}
