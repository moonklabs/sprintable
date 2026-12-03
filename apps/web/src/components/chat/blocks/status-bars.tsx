'use client';

import { cn } from '@/lib/utils';
import type { ProgressStatus } from './block-types';

/** the colour of a state's share of a bar — the SAME tokens as the state chips under it (done green · in progress blue · blocked amber · waiting grey) */
export const STATUS_FILL: Record<ProgressStatus, string> = {
  done: 'bg-ds-done',
  active: 'bg-ds-info',
  blocked: 'bg-ds-needs-hand-bar',
  pending: 'bg-ds-surface-highest',
};
const ORDER: ProgressStatus[] = ['done', 'active', 'blocked', 'pending'];

const TRACK = 'flex h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-ds-surface-highest';

/** ONE bar that says the split: every state is a stretch of its own colour in proportion to its count (done · in progress · blocked · waiting) — the chips under it carry the same colours AND the words */
export function SplitBar({ counts, label, valueText, ariaValueText }: { counts: Record<ProgressStatus, number>; label: string; valueText: string; ariaValueText: string }) {
  const total = ORDER.reduce((n, s) => n + counts[s], 0);
  return (
    <div className="flex min-w-0 items-center gap-2">
      <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={total} aria-valuenow={counts.done} aria-valuetext={ariaValueText} className={TRACK}>
        {ORDER.map((s) => counts[s] > 0 && s !== 'pending' ? <span key={s} data-fill={s} className={cn('h-full', STATUS_FILL[s])} style={{ flexGrow: counts[s], flexBasis: 0 }} /> : null)}
        {counts.pending > 0 ? <span data-fill="pending" className="h-full" style={{ flexGrow: counts.pending, flexBasis: 0 }} /> : null}
      </div>
      <span className="shrink-0 font-mono text-ds-small tabular-nums text-ds-ink-2">{valueText}</span>
    </div>
  );
}

/** a bar of ONE measure in one colour: an item's percent in the colour of ITS state · an object's measure (a sprint's tasks) in the info colour */
export function MeasureBar({ value, max, fill, label, valueText, className }: { value: number; max: number; fill: string; label: string; valueText: string; className?: string }) {
  const ratio = max > 0 && Number.isFinite(value) ? Math.min(Math.max(value / max, 0), 1) : 0;
  return (
    <div className={cn('flex min-w-0 items-center gap-2', className)}>
      <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={Math.min(Math.max(value, 0), max)} className={TRACK}>
        <span className={cn('h-full rounded-full', fill)} style={{ width: `${ratio * 100}%` }} />
      </div>
      <span className="shrink-0 font-mono text-ds-small tabular-nums text-ds-ink-2">{valueText}</span>
    </div>
  );
}
