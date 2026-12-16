'use client';

import type { HTMLAttributes, ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';
import { Icon, type IconName } from './icon';

/**
 * UI-3(a9d56577) Chip · Tag — doc §4 #5. 칩 = 상태(점 + 글) · 필터 · 커맨드 · AI 표시, 태그 = 고정폭 꼬리표(에이전트).
 * 4928: 칩 글은 본문 글꼴이 기본이다(한국어 낱말 사이가 고정폭에선 2.4배로 벌어진다) — 칩 전체가 데이터일 때만 `mono`.
 * 색은 «뜻»일 때만(`needs-hand` 손 필요 · `done` 끝남 · `failed` 실패 · `info` AI 표시 / 중립 안내 · `action` 선택) — 그 밖에는 중립.
 * 경계는 항상 중립 `ds-line`(뜻 색은 글과 옅은 바탕에만) — 색만으로 뜻을 싣지 않게 점 · 아이콘 · 글이 함께 간다.
 */
export const chipVariants = cva(
  'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-ds-tag border text-ds-mono-md tabular-nums',
  {
    variants: {
      tone: {
        neutral: 'border-ds-line text-ds-ink-2 dark:bg-ds-surface-high', // light: the word in a thin line (no fill) · dark: the line and the face it always had
        'needs-hand': 'border-transparent bg-ds-needs-hand-soft text-ds-needs-hand dark:border-ds-line',
        done: 'border-transparent bg-ds-done-soft text-ds-done dark:border-ds-line',
        failed: 'border-transparent bg-ds-failed-soft text-ds-failed dark:border-ds-line',
        info: 'border-transparent bg-ds-info-soft text-ds-info dark:border-ds-line',
        action: 'border-transparent bg-ds-action-soft text-ds-action-text dark:border-ds-line',
      },
      // 4928: 기본 = 본문 글꼴(한국어 상태 · 이름). 칩 전체가 데이터(영문 키 · 모델 이름 · 형식 · 번호)면 mono — 호출처가 명시한다.
      mono: { true: 'font-mono', false: 'font-sans' },
      // story 5048 T0 ②a(키트): 태그 높이 28 · 좌우 12 = md(기본). story 5186: sm = 촘촘한 줄 전용 20 · 좌우 8(글 12 한 줄이 들어가는 칩) — 기본이 아니다, 호출부가 size="sm"로 고른다.
      size: { md: 'h-ds-tag px-3', sm: 'h-ds-tag-sm px-2' },
    },
    defaultVariants: { tone: 'neutral', mono: false, size: 'md' },
  },
);

const DOT_BG: Record<NonNullable<VariantProps<typeof chipVariants>['tone']>, string> = {
  neutral: 'bg-ds-ink-3',
  'needs-hand': 'bg-ds-needs-hand-bar',
  done: 'bg-ds-done',
  failed: 'bg-ds-failed',
  info: 'bg-ds-info',
  action: 'bg-ds-action',
};

type ChipMarker = { dot?: false; icon?: IconName } | { dot: true; icon?: never };

export type ChipProps = Omit<HTMLAttributes<HTMLSpanElement>, 'children'> & VariantProps<typeof chipVariants> & ChipMarker & { children: ReactNode };

/** 글 앞 표시는 점(상태) **또는** 아이콘 하나 — 둘을 같이 주면(타입이 막는다) 점만 그린다. */
export function Chip({ tone = 'neutral', mono = false, size = 'md', dot = false, icon, className, children, ...props }: ChipProps) {
  return (
    <span data-slot="ds-chip" data-tone={tone} className={cn(chipVariants({ tone, mono, size }), className)} {...props}>
      {dot ? <span aria-hidden="true" data-chip-dot className={cn('size-1.5 shrink-0 rounded-full', DOT_BG[tone ?? 'neutral'])} /> : null}
      {icon && !dot ? <Icon name={icon} size={12} /> : null}
      {children}
    </span>
  );
}

/** 고정폭 꼬리표(mono-sm 11px) — 중립. 색을 입히지 않는다(에이전트 구분은 모양 + 이 꼬리표). */
export function Tag({ className, children, ...props }: HTMLAttributes<HTMLSpanElement> & { children: ReactNode }) {
  return (
    <span
      data-slot="ds-tag"
      className={cn('inline-flex shrink-0 items-center rounded-ds-tag border border-ds-line dark:bg-ds-surface-high px-2 font-mono text-ds-mono-sm tracking-wider text-ds-ink-3', className)}
      {...props}
    >
      {children}
    </span>
  );
}

/** 「에이전트」 꼬리표 — 현행 `chats.agent` 키를 그대로 쓴다(ko «에이전트» · en «Agent»). */
export function AgentTag({ className }: { className?: string }) {
  const t = useTranslations('chats');
  return <Tag data-slot="ds-agent-tag" className={className}>{t('agent')}</Tag>;
}
