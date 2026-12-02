'use client';

import Link from 'next/link';
import { ArrowUpRight, Bookmark, FileText, MessageSquare, Paperclip, type LucideIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { resolveDeeplinkHref } from '@/lib/storage/format';
import type { AssetSourceLink, AssetSourceLinkType } from '@/lib/storage/types';
import { useFlatHref } from '@/hooks/use-flat-href';

interface StorageSourceUsageListProps {
  links: AssetSourceLink[];
  /** 삭제 다이얼로그용 컴팩트 변형(패딩 7/9, 서브라인 1줄). */
  compact?: boolean;
}

const TYPE_ICON: Record<AssetSourceLinkType, LucideIcon> = {
  story: Bookmark,
  doc: FileText,
  conversation_message: MessageSquare,
  manual: Paperclip,
};

// story #2023 ⓒ(핸드오프 §5-1): conversation은 원래 --brand-soft 유틸리티 부재로 bg-ds-action-soft
// 근사였다 — 브랜드 블루는 인간 서명 축인데 이 자리는 첨부파일 "출처 분류"(story/doc/
// conversation/manual) 축이라 서명과 무관하다. 브랜드 계열을 아예 안 쓰고 중립 계열(secondary)
// 로 간다 — manual(muted)과는 다른 톤이라 4분류 시각 구분은 유지된다.
const TYPE_TINT: Record<AssetSourceLinkType, string> = {
  story: 'bg-info-tint text-foreground',
  doc: 'bg-success-tint text-foreground',
  conversation_message: 'bg-secondary text-secondary-foreground',
  manual: 'bg-muted text-muted-foreground',
};

export function StorageSourceUsageList({ links, compact = false }: StorageSourceUsageListProps) {
  const flatHref = useFlatHref(); // story #4231 3차 — flat 목적지는 현재 프로젝트(`?p=`)를 싣는다
  const t = useTranslations('storage');

  const typeLabel = (type: AssetSourceLinkType): string => {
    switch (type) {
      case 'story':
        return t('typeStory');
      case 'doc':
        return t('typeDoc');
      case 'conversation_message':
        return t('typeConversation');
      case 'manual':
        return t('typeManual');
    }
  };

  const shortId = (id: string): string => (id.length > 12 ? `${id.slice(0, 8)}` : id);

  const subtitleFor = (link: AssetSourceLink): string | null => {
    switch (link.type) {
      case 'story':
      case 'doc':
        return `${typeLabel(link.type)} · ${shortId(link.id)}`;
      case 'conversation_message':
        return typeLabel(link.type);
      case 'manual':
        return null;
    }
  };

  return (
    <div className="space-y-[7px]">
      {links.map((link, idx) => {
        const href = link.type === 'manual' ? null : resolveDeeplinkHref(link, flatHref);
        const isLinked = href != null;
        const subtitle = subtitleFor(link);
        const Icon = TYPE_ICON[link.type];
        const title = link.type === 'conversation_message' ? `"${link.title}"` : link.title;

        const inner = (
          <>
            <span
              className={cn(
                'grid size-6 shrink-0 place-items-center rounded-[0.375rem]',
                TYPE_TINT[link.type],
              )}
            >
              <Icon className="size-3" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-xs font-semibold text-foreground">{title}</span>
              {subtitle ? (
                <span
                  className={cn(
                    'mt-0.5 block text-xs text-muted-foreground',
                    compact ? 'truncate' : '',
                  )}
                >
                  {subtitle}
                </span>
              ) : null}
            </span>
            {isLinked ? <ArrowUpRight className="mt-[3px] size-ds-icon-sm shrink-0 text-muted-foreground" /> : null}
          </>
        );

        const baseClass = cn(
          'flex items-start gap-[9px] rounded-[0.5rem] border border-border bg-background',
          compact ? 'px-[9px] py-[7px]' : 'px-[10px] py-[9px]',
        );

        if (isLinked && href) {
          return (
            <Link key={`${link.type}-${link.id}-${idx}`} href={href} className={cn(baseClass, 'cursor-pointer touch:min-h-ds-touch hover:bg-muted')}>
              {inner}
            </Link>
          );
        }

        // manual / 링크 불가 → 평문(기본 커서·hover 없음·arrow 없음)
        return (
          <div key={`${link.type}-${link.id}-${idx}`} className={cn(baseClass, 'cursor-default')}>
            {inner}
          </div>
        );
      })}
    </div>
  );
}
