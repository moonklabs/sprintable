'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useDashboardContext } from '@/app/dashboard/dashboard-shell';
import { Card } from '@/components/ds/card';
import { EntitySummaryError, getEntityHref } from '@/components/chat/embed-card';
import { useReadingPanel } from '@/components/chat/reading-panel-context';
import { useFlatHref } from '@/hooks/use-flat-href';
import type { ProgressBlock, ProgressItem, ProgressStatus } from './block-types';
import { ProgressBlockFace } from './progress-block';
import { readWorkSummary } from './under-refs-cache';

/**
 * story 5063 (K3) — the progress card the SERVER put under an agent's words: the work the agent reports on that was GIVEN to it. The message keeps POINTERS only (`kind` + `ref`); the title and the state of each row are read HERE, for the person
 * looking (their session — the server's own rules): a row the viewer may not see is «a story you cannot see», never the title; the state is the state NOW. No row is invented while it loads.
 */
export interface UnderRef { kind: 'story' | 'task'; ref: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** the pointers as the web reads them: 2..8 of `{kind: story|task, ref: uuid}`, no repeats — anything else is none (the words stand alone) */
export function parseUnderRefs(raw: unknown): UnderRef[] | null {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > 8) return null;
  const out: UnderRef[] = [];
  const seen = new Set<string>();
  for (const it of raw) {
    if (typeof it !== 'object' || it === null) return null;
    const { kind, ref } = it as { kind?: unknown; ref?: unknown };
    if ((kind !== 'story' && kind !== 'task') || typeof ref !== 'string' || !UUID.test(ref) || seen.has(`${kind}:${ref}`)) return null;
    seen.add(`${kind}:${ref}`);
    out.push({ kind, ref });
  }
  return out;
}

/** a story's / task's own state word → the four of a progress card */
export function progressStatusOf(kind: 'story' | 'task', raw: string | null): ProgressStatus {
  const s = (raw ?? '').toLowerCase().replace(/_/g, '-');
  if (s === 'done') return 'done';
  if (s === 'in-progress' || s === 'in-review') return 'active';
  if (kind === 'task' && s === 'doing') return 'active';
  return 'pending';
}

type Row = { state: 'loading' } | { state: 'ready'; title: string | null; status: string | null } | { state: 'hidden' } | { state: 'error' };

export function UnderRefsCard({ refs }: { refs: UnderRef[] }) {
  const t = useTranslations('chats');
  const flatHref = useFlatHref();
  const panel = useReadingPanel();
  // the shared read is per VIEWER (organization + member): the same tab after an account / organization switch reads again
  const ctx = useDashboardContext();
  const viewer = `${ctx.orgId ?? ''}|${ctx.currentTeamMemberId ?? ''}`;
  const key = viewer + '|' + refs.map((r) => `${r.kind}:${r.ref}`).join('|');
  const [done, setDone] = useState<{ key: string; rows: Row[] } | null>(null);
  useEffect(() => {
    let cancelled = false;
    void Promise.all(refs.map((r): Promise<Row> => readWorkSummary(r.kind, r.ref, viewer).then(
      (v) => ({ state: 'ready', title: v.title, status: v.status }),
      (e: unknown) => (e instanceof EntitySummaryError && (e.status === 404 || e.status === 403) ? { state: 'hidden' } : { state: 'error' }),
    ))).then((rows) => { if (!cancelled) setDone({ key, rows }); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` stands for `refs`
  }, [key]);
  const rows: Row[] = done && done.key === key ? done.rows : refs.map(() => ({ state: 'loading' as const }));
  if (rows.some((r) => r.state === 'loading')) {
    return <Card data-testid="chat-under-refs" data-state="loading" className="min-w-0 max-w-xl"><p className="m-0 p-3 text-ds-small text-ds-ink-3">{t('cardLoading')}</p></Card>;
  }
  const items: ProgressItem[] = refs.map((r, i) => {
    const row = rows[i]!;
    if (row.state === 'ready') return { label: row.title ?? r.ref, status: progressStatusOf(r.kind, row.status), ref: { kind: r.kind, ref: r.ref } };
    return { label: row.state === 'hidden' ? t(r.kind === 'story' ? 'underRefsHiddenStory' : 'underRefsHiddenTask') : t('underRefsRowError'), status: 'pending' };
  });
  const block: ProgressBlock = { type: 'progress', title: t('underRefsLabel'), items };
  return (
    <Card data-testid="chat-under-refs" data-state="ready" className="min-w-0 max-w-xl">
      <div className="p-3">
        <ProgressBlockFace
          block={block}
          onOpen={panel ? (item) => {
            const r = item.ref;
            if (!r) return;
            // 대상-프로젝트: 카드는 «종류 + 참조» 둘뿐이라 대상의 프로젝트를 모른다 — 이 주소는 옆 패널 아래쪽 «전체 보기» 폴백이고, 열린 미리보기가 응답의 자기 프로젝트로 다시 싣는다(EntityCard · embed-card와 같은 이유)
            panel.open({ kind: 'entity', entityType: r.kind as never, entityId: r.ref, title: item.label, status: null, href: getEntityHref(r.kind as never, r.ref, flatHref) });
          } : undefined}
        />
      </div>
    </Card>
  );
}
