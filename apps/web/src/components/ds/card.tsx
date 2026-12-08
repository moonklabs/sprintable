import type { HTMLAttributes } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

/**
 * UI-3(a9d56577) Card — doc §4 #9. 한 단계 올린 면(`surface`) + 헤어라인 + 모서리 8 · 그림자 0(story 5048 T0 ①: 모서리 4 → 8).
 * `selected` = action 2px 윤곽. `CardInset`은 카드 안 데이터 칸(한 단계 내린 면).
 * 「손 필요」는 카드 옆줄이 아니라 머리의 칩(색 + 글)으로 말한다(5158) — 카드를 부르는 쪽이 `<Chip tone="needs-hand">`를 머리에 둔다. 옆줄은 뜻을 글이 이미 싣는 자리에서 한 번 더 말하는 장식이라 걷었다.
 */
export const cardVariants = cva('rounded-ds-control border border-ds-line bg-ds-surface text-ds-ink', {
  variants: {
    selected: { true: 'border-ds-action ring-1 ring-ds-action', false: '' },
  },
  defaultVariants: { selected: false },
});

export type CardProps = HTMLAttributes<HTMLDivElement> & Pick<VariantProps<typeof cardVariants>, 'selected'>;

export function Card({ selected, className, children, ...props }: CardProps) {
  return (
    <div data-slot="ds-card" aria-current={selected || undefined} className={cn(cardVariants({ selected }), className)} {...props}>
      {children}
    </div>
  );
}

export function CardInset({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div data-slot="ds-card-inset" className={cn('rounded-ds-control border border-ds-line bg-ds-surface-sunk px-2 py-1.5 font-mono text-ds-mono-md text-ds-ink-2', className)} {...props} />;
}
