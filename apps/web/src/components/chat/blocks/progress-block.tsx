'use client';

import { useTranslations } from 'next-intl';
import { Button } from '@/components/ds/button';
import { Chip } from '@/components/ds/chip';
import { Icon, type IconName } from '@/components/ds/icon';
import { MeasureBar, SplitBar, STATUS_FILL } from './status-bars';
import { cn } from '@/lib/utils';
import type { ProgressBlock as ProgressBlockData, ProgressStatus } from './block-types';

/** status = colour AND a word AND an icon (never colour alone) */
const LOOK: Record<ProgressStatus, { icon: IconName; text: string; tone: 'neutral' | 'info' | 'done' | 'needs-hand'; labelKey: string }> = {
  pending: { icon: 'schedule', text: 'text-ds-ink-3', tone: 'neutral', labelKey: 'blockStatusPending' },
  active: { icon: 'play_arrow', text: 'text-ds-info', tone: 'info', labelKey: 'blockStatusActive' },
  done: { icon: 'check_circle', text: 'text-ds-done', tone: 'done', labelKey: 'blockStatusDone' },
  blocked: { icon: 'block', text: 'text-ds-needs-hand', tone: 'needs-hand', labelKey: 'blockStatusBlocked' },
};

/** a progress report: one bar for «how many are done», the count of each state, then one row per item (state mark · label · detail · its own bar when it has a percent) */
export function ProgressBlockFace({ block, onOpen }: { block: ProgressBlockData; onOpen?: (item: ProgressBlockData['items'][number]) => void }) {
  const t = useTranslations('chats');
  const total = block.items.length;
  const count = (s: ProgressStatus) => block.items.filter((i) => i.status === s).length;
  const done = count('done');
  return (
    <section aria-label={block.title} data-block="progress" className="flex min-w-0 flex-col gap-2.5">
      {total > 0 ? (
        <div className="flex min-w-0 flex-col gap-1.5">
          <SplitBar counts={{ pending: count('pending'), active: count('active'), done, blocked: count('blocked') }} label={block.title ?? t('blockProgressLabel')} valueText={t('blockProgressSummary', { done, total })} ariaValueText={t('blockProgressSummary', { done, total })} />
          <div className="flex flex-wrap gap-1.5">
            {(['blocked', 'active', 'pending'] as const).filter((s) => count(s) > 0).map((s) => (
              <Chip key={s} tone={LOOK[s].tone} dot>{t(LOOK[s].labelKey)} {count(s)}</Chip>
            ))}
          </div>
        </div>
      ) : null}
      <ul className="m-0 flex min-w-0 list-none flex-col p-0">
        {block.items.map((item, i) => {
          const look = LOOK[item.status];
          const body = (
            <>
              <Icon name={look.icon} className={cn('mt-0.5 shrink-0', look.text)} />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className={cn('min-w-0 text-ds-body text-ds-ink [overflow-wrap:anywhere]', item.status === 'done' && 'text-ds-ink-2')}>{item.label}</span>
                {item.detail ? <span className="min-w-0 text-ds-small text-ds-ink-3 [overflow-wrap:anywhere]">{item.detail}</span> : null}
                {typeof item.percent === 'number' ? <MeasureBar value={item.percent} max={100} fill={STATUS_FILL[item.status === 'pending' ? 'active' : item.status]} label={item.label} valueText={`${item.percent}%`} className="mt-1" /> : null}
              </span>
              <span className={cn('mt-0.5 shrink-0 text-ds-small font-semibold', look.text)}>{t(look.labelKey)}</span>
              {item.ref && onOpen ? <Icon name="chevron_right" className="mt-0.5 shrink-0 text-ds-ink-3" /> : null}
            </>
          );
          return (
            <li key={i} className="border-t border-ds-line first:border-t-0">
              {item.ref && onOpen ? (
                <Button type="button" variant="quiet" aria-label={t('blockOpenItemAria', { n: i + 1, label: item.label })} onClick={() => onOpen(item)} className="h-auto touch:min-h-ds-touch w-full min-w-0 items-start justify-start gap-2.5 whitespace-normal rounded-none px-0 py-2 text-left font-normal hover:bg-ds-surface-soft">{body}</Button>
              ) : (
                <div className="flex w-full min-w-0 items-start gap-2.5 py-2">{body}</div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
