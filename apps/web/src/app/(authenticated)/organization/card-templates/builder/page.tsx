'use client';

import { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useDashboardContext } from '@/app/dashboard/dashboard-shell';
import { Banner } from '@/components/ds/banner';
import { Button } from '@/components/ds/button';
import { PageFrame } from '@/components/ds/page-frame';
import { Skeleton } from '@/components/ds/skeleton';
import { useToast } from '@/components/ds/toast';
import { CardTemplateBuilder } from '@/components/organization/card-template-builder';
import { OrgScreenTitle } from '@/components/organization/org-screen-title';
import { useFlatHref } from '@/hooks/use-flat-href';
import { builderKey, emptyModel, fromTemplate, type BuilderModel } from '@/lib/card-template-builder';
import { fetchCardTemplates } from '@/lib/card-templates';

type Load = { kind: 'loading' } | { kind: 'ready'; model: BuilderModel; isNew: boolean } | { kind: 'missing' } | { kind: 'failed' };

/** story 5064 (K4 · W2) — 카드 템플릿 만들기 · 고치기: `?name=<짧은 이름>` 이 있으면 그 템플릿을 불러 고치고, 없으면 새로 만든다. 관리자만(서버도 거절한다). */
function BuilderScreen() {
  const { orgId, orgMemberships } = useDashboardContext();
  const currentRole = orgMemberships.find((o) => o.orgId === orgId)?.role ?? 'member';
  const isAdmin = currentRole === 'admin' || currentRole === 'owner';
  const t = useTranslations('cardTemplates');
  const router = useRouter();
  const flatHref = useFlatHref();
  const name = useSearchParams().get('name');
  const back = () => router.push(flatHref('/organization/card-templates'));
  return (
    <>
      <OrgScreenTitle>{t('title')}</OrgScreenTitle>
      <PageFrame width="wide">
        {isAdmin ? <BuilderLoader key={builderKey(name)} name={name} back={back} go={(href) => router.push(href)} /> : (
          <div className="flex flex-col gap-3"><Banner tone="info">{t('notAdmin')}</Banner><Button variant="secondary" className="self-start" onClick={back}>{t('backToList')}</Button></div>
        )}
      </PageFrame>
    </>
  );
}

/** the template to edit is read once per name (the parent keys this by the name, so a new name is a fresh start — no state is set inside the effect's body, only when the answer arrives) */
function BuilderLoader({ name, back, go }: { name: string | null; back: () => void; go: (href: string) => void }) {
  const t = useTranslations('cardTemplates');
  const tc = useTranslations('common');
  const { addToast } = useToast();
  const [load, setLoad] = useState<Load>(name ? { kind: 'loading' } : { kind: 'ready', model: emptyModel(), isNew: true });

  useEffect(() => {
    if (!name) return;
    let live = true;
    void fetchCardTemplates().then((list) => {
      if (!live) return;
      const found = list.org.find((x) => x.name === `org.${name}`);
      setLoad(found ? { kind: 'ready', model: fromTemplate(found, name), isNew: false } : { kind: 'missing' });
    }).catch(() => { if (live) setLoad({ kind: 'failed' }); });
    return () => { live = false; };
  }, [name]);

  if (load.kind === 'loading') return <div role="status" aria-busy="true" className="space-y-3"><span className="sr-only">{tc('loading')}</span>{[1, 2, 3].map((i) => <Skeleton key={i} className="h-14 w-full" />)}</div>;
  if (load.kind === 'ready') return <CardTemplateBuilder initial={load.model} isNew={load.isNew} onCancel={back} onNavigate={go} onSaved={() => { addToast({ type: 'success', title: t('saved') }); back(); }} />;
  return <div className="flex flex-col gap-3"><Banner tone="failed">{load.kind === 'missing' ? t('templateMissing') : t('errorGeneric')}</Banner><Button variant="secondary" className="self-start" onClick={back}>{t('backToList')}</Button></div>;
}

export default function OrganizationCardTemplateBuilderPage() {
  return <Suspense><BuilderScreen /></Suspense>;
}
