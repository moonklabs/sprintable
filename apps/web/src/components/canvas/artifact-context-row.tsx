'use client';

// story 5065 — the row above an artifact's own screen: the way back to the chat room (and line) it was opened from, and a small link to where it is attached (story · goal · doc). Only what exists is drawn; with neither, nothing at all.

import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { getEntityHref } from '@/components/chat/embed-card';
import { useFlatHref } from '@/hooks/use-flat-href';
import type { ChatReturn } from '@/lib/chat-return-href';

/** where the artifact is attached (story · goal · doc; at most one, all nullable) and that parent's title */
export interface ArtifactParent { kind: 'story' | 'epic' | 'doc'; id: string; title: string }

export function ArtifactContextRow({ backTo, parent }: { backTo: ChatReturn | null; parent: ArtifactParent | null }) {
  const t = useTranslations('canvas');
  const flatHref = useFlatHref();
  if (!backTo && !parent) return null;
  // the way back is a `replace`: it takes the artifact's own history entry (chat → artifact → «← 채팅으로» → the browser's Back must not land on the artifact again)
  return (
    <nav aria-label={t('detailContextNav')} data-testid="artifact-context" className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      {backTo ? (
        <Link replace href={flatHref(backTo.messageId ? `/chats/${backTo.roomId}?messageId=${backTo.messageId}` : `/chats/${backTo.roomId}`)} data-testid="artifact-back-to-chat" className="inline-flex min-h-ds-control touch:min-h-ds-touch shrink-0 items-center gap-1.5 rounded-ds-control text-ds-small text-ds-ink-2 outline-none hover:text-ds-ink focus-visible:ring-2 focus-visible:ring-ds-action">
          <ArrowLeft className="size-ds-icon-sm" aria-hidden />
          {t('detailBackToChat')}
        </Link>
      ) : <span />}
      {parent ? (
        <Link
          href={getEntityHref(parent.kind, parent.id, flatHref) ?? '#'}
          data-testid="artifact-parent-link"
          className="inline-flex min-h-ds-control touch:min-h-ds-touch min-w-0 max-w-full items-center gap-1.5 rounded-ds-control text-ds-small text-ds-ink-2 outline-none hover:text-ds-ink focus-visible:ring-2 focus-visible:ring-ds-action"
        >
          <span className="shrink-0">{t(parent.kind === 'story' ? 'detailParentStory' : parent.kind === 'epic' ? 'detailParentGoal' : 'detailParentDoc')}</span>
          <span aria-hidden className="shrink-0">›</span>
          <span className="min-w-0 truncate font-medium text-ds-ink">{parent.title}</span>
        </Link>
      ) : null}
    </nav>
  );
}
