'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useDashboardContext } from '@/app/dashboard/dashboard-shell';
import { Button } from '@/components/ds/button';
import { PageFrame } from '@/components/ds/page-frame';
import { PageHead } from '@/components/ds/page-head';
import { Skeleton } from '@/components/ds/skeleton';
import { useToast } from '@/components/ds/toast';
import { CardTemplateList } from '@/components/organization/card-template-list';
import { OrgScreenTitle } from '@/components/organization/org-screen-title';
import { useFlatHref } from '@/hooks/use-flat-href';
import { CardTemplateError, deleteCardTemplate, duplicateCardTemplate, fetchCardTemplates, type CardTemplate } from '@/lib/card-templates';

/** story 5064 (K4) — 조직 설정 › 카드 템플릿: the templates an organisation's admin built (agents send them as «a name + values»). W1: the list · open · copy · delete; the builder comes next. */
export default function OrganizationCardTemplatesPage() {
  const { orgId, orgMemberships } = useDashboardContext();
  const currentRole = orgMemberships.find((o) => o.orgId === orgId)?.role ?? 'member';
  const isAdmin = currentRole === 'admin' || currentRole === 'owner';
  const t = useTranslations('cardTemplates');
  const tc = useTranslations('common');
  const { addToast } = useToast();
  const router = useRouter();
  const flatHref = useFlatHref();
  const builderPath = (short?: string) => flatHref(`/organization/card-templates/builder${short ? `?name=${encodeURIComponent(short)}` : ''}`);
  const [templates, setTemplates] = useState<CardTemplate[]>([]);
  const [builtinCount, setBuiltinCount] = useState(0);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const list = await fetchCardTemplates();
      setTemplates(list.org);
      setBuiltinCount(list.builtinCount);
    } catch (error) {
      addToast({ type: 'error', title: t('errorGeneric'), body: error instanceof Error ? error.message : undefined });
    } finally {
      setLoading(false);
    }
  }, [addToast, t]);

  useEffect(() => { void refresh(); }, [refresh]);

  const onDelete = async (short: string) => {
    try {
      await deleteCardTemplate(short);
      addToast({ type: 'success', title: t('deleteDone') });
      await refresh();
    } catch (error) {
      addToast({ type: 'error', title: t('errorGeneric'), body: error instanceof CardTemplateError || error instanceof Error ? error.message : undefined });
    }
  };

  const onDuplicate = async (from: CardTemplate, newShort: string) => {
    await duplicateCardTemplate(from, newShort); // (the dialog shows a refusal under its own field)
    addToast({ type: 'success', title: t('copyDone') });
    await refresh();
  };

  return (
    <>
      <OrgScreenTitle>{t('title')}</OrgScreenTitle>
      <PageFrame width="reading">
        <PageHead description={t('description')} actions={isAdmin ? <Button variant="primary" onClick={() => router.push(builderPath())}>{t('newTemplate')}</Button> : undefined} />
        {loading ? (
          <div role="status" aria-busy="true" className="space-y-3">
            <span className="sr-only">{tc('loading')}</span>
            {[1, 2, 3].map((i) => <Skeleton key={i} className="h-14 w-full" />)}
          </div>
        ) : (
          <CardTemplateList templates={templates} builtinCount={builtinCount} isAdmin={isAdmin} onDelete={onDelete} onDuplicate={onDuplicate} onEdit={(short) => router.push(builderPath(short))} />
        )}
      </PageFrame>
    </>
  );
}
