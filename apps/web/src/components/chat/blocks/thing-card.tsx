'use client';

import { useTranslations } from 'next-intl';
import { Button } from '@/components/ds/button';
import { Chip } from '@/components/ds/chip';
import { Icon, type IconName } from '@/components/ds/icon';
import { MeasureBar } from './status-bars';
import { cn } from '@/lib/utils';

export type ThingTone = 'neutral' | 'info' | 'done' | 'needs-hand' | 'failed';
export interface ThingCardData {
  icon: IconName;
  /** the kind as a WORD («스토리 · 문서 · 스프린트») — the icon is only the helper */
  kindLabel: string;
  title: string;
  /** «5061» — an object's own number, when it has one */
  number?: number;
  status?: { label: string; tone: ThingTone };
  /** one short meta line (owner · due) */
  meta?: string;
  /** a bar when the object has a measure (a sprint's tasks · an epic's stories) */
  measure?: { done: number; total: number; label: string };
  /** a two-line excerpt (a document) */
  excerpt?: string;
}

/** the new look of an OBJECT card (a story · a doc · a sprint): a kind tile + kind word + number on the head line, the title as the strongest line, the state as a coloured chip WITH its word, one meta line, an optional measure bar — and the whole card opens the object. Reads for the viewer exactly as the old card did (the data comes from the viewer's own read); only the face is new. */
export function ThingCardFace({ data, onOpen }: { data: ThingCardData; onOpen?: () => void }) {
  const t = useTranslations('chats');
  const inner = (
    <>
      <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-ds-control text-ds-action-text dark:bg-ds-action-soft">
        <Icon name={data.icon} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ds-small text-ds-ink-3">
          <span className="font-semibold text-ds-ink-2">{data.kindLabel}</span>
          {typeof data.number === 'number' ? <span className="font-mono">{data.number}</span> : null}
          {data.status ? <Chip tone={data.status.tone} dot className="ml-auto">{data.status.label}</Chip> : null}
        </span>
        <span className="line-clamp-2 min-w-0 text-ds-card-title font-semibold text-ds-ink [overflow-wrap:anywhere]">{data.title}</span>
        {data.excerpt ? <span className="line-clamp-2 min-w-0 text-ds-small text-ds-ink-2 [overflow-wrap:anywhere]">{data.excerpt}</span> : null}
        {data.measure ? <MeasureBar value={data.measure.done} max={data.measure.total} fill="bg-ds-info" label={data.measure.label} valueText={`${data.measure.done}/${data.measure.total}`} /> : null}
        {data.meta ? <span className="min-w-0 text-ds-small text-ds-ink-3 [overflow-wrap:anywhere]">{data.meta}</span> : null}
      </span>
      {onOpen ? <span className="flex shrink-0 items-center gap-0.5 self-center text-ds-small font-semibold text-ds-action-text"><span className="sr-only sm:not-sr-only">{t('blockOpen')}</span><Icon name="chevron_right" /></span> : null}
    </>
  );
  const cls = 'flex w-full min-w-0 max-w-xl items-start gap-3 rounded-ds-control border border-ds-line bg-ds-surface p-3 text-left'; // (the same width cap as the block card: a wide room does not stretch one object across the screen)
  return onOpen ? (
    <Button type="button" variant="quiet" onClick={onOpen} data-block="thing" className={cn(cls, 'h-auto touch:min-h-ds-touch whitespace-normal justify-start font-normal hover:bg-ds-surface-soft')}>{inner}</Button>
  ) : (
    <div data-block="thing" className={cls}>{inner}</div>
  );
}
