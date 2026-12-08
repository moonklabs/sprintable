'use client';

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ds/button';
import { Chip } from '@/components/ds/chip';
import { Icon, type IconName } from '@/components/ds/icon';
import { cn } from '@/lib/utils';
import { LABEL_CAP, columnAt, labelLeft, shownLabelIndices, valuesFit } from './chart-axis';
import { CLOCK_SAMPLE_TEXT } from '@/components/viewer-time-zone';
import type { MockActionsBlock, ChartBlock, ChecklistBlock, MockChoiceListBlock, CodeBlock, DetailsBlock, ImageBlock, InputBlock, LinksBlock, NextBlock, StatBlock, StateWord, StatusBlock, StepsBlock } from './block-types';

/**
 * story 5066 (K5) — the faces of the v2 blocks. A block says only MEANING (a state · a number · a step); the look is the design system's. Every state is colour + WORD + icon (never colour alone), every pressable part is
 * 44 high on touch, nothing widens its card (long words wrap), and a part with nothing to show is not drawn.
 */
const STATE_LOOK: Record<StateWord, { tone: 'info' | 'needs-hand' | 'done' | 'failed' | 'neutral'; labelKey: string }> = {
  working: { tone: 'info', labelKey: 'blockStateWorking' },
  waiting: { tone: 'neutral', labelKey: 'blockStateWaiting' },
  done: { tone: 'done', labelKey: 'blockStateDone' },
  blocked: { tone: 'needs-hand', labelKey: 'blockStateBlocked' },
  failed: { tone: 'failed', labelKey: 'blockStateFailed' },
};

/** the state as a chip WITH its word (also what the card head shows) */
export function StateChip({ state }: { state: StateWord }) {
  const t = useTranslations('chats');
  return <Chip tone={STATE_LOOK[state].tone} dot>{t(STATE_LOOK[state].labelKey)}</Chip>;
}

export function StatusBlockFace({ block }: { block: StatusBlock }) {
  return (
    <div data-block="status" className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <StateChip state={block.state} />
      {block.text ? <span className="min-w-0 text-ds-body text-ds-ink [overflow-wrap:anywhere]">{block.text}</span> : null}
    </div>
  );
}

const DELTA_ICON: Record<'up' | 'down' | 'flat', IconName> = { up: 'trending_up', down: 'arrow_forward', flat: 'remove' };
export function StatBlockFace({ block }: { block: StatBlock }) {
  const t = useTranslations('chats');
  return (
    <dl data-block="stat" className="m-0 grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-4">
      {block.items.map((it, i) => (
        <div key={i} className="flex min-w-0 flex-col gap-0.5 rounded-ds-control px-3 py-2 dark:bg-ds-surface-sunk">
          <dt className="min-w-0 text-ds-small text-ds-ink-3 [overflow-wrap:anywhere]">{it.label}</dt>
          <dd className="m-0 flex min-w-0 flex-wrap items-baseline gap-x-1">
            <span className="min-w-0 font-mono text-ds-card-title font-semibold tabular-nums text-ds-ink [overflow-wrap:anywhere]">{it.value}</span>
            {it.unit ? <span className="min-w-0 text-ds-small text-ds-ink-3 [overflow-wrap:anywhere]">{it.unit}</span> : null}
          </dd>
          {it.delta ? (
            <dd className={cn('m-0 flex min-w-0 items-center gap-1 text-ds-small', it.delta.good === true ? 'text-ds-done' : it.delta.good === false ? 'text-ds-needs-hand' : 'text-ds-ink-3')}>
              <Icon name={DELTA_ICON[it.delta.dir]} className={cn(it.delta.dir === 'down' && 'rotate-90')} />
              <span className="min-w-0 [overflow-wrap:anywhere]">{it.delta.text}</span>
              <span className="sr-only">{t(it.delta.dir === 'up' ? 'blockDeltaUp' : it.delta.dir === 'down' ? 'blockDeltaDown' : 'blockDeltaFlat')}</span>
            </dd>
          ) : null}
        </div>
      ))}
    </dl>
  );
}

const STEP_LOOK: Record<'done' | 'active' | 'pending' | 'failed', { icon: IconName; text: string; labelKey: string }> = {
  done: { icon: 'check_circle', text: 'text-ds-done', labelKey: 'blockStatusDone' },
  active: { icon: 'play_arrow', text: 'text-ds-info', labelKey: 'blockStatusActive' },
  pending: { icon: 'schedule', text: 'text-ds-ink-3', labelKey: 'blockStatusPending' },
  failed: { icon: 'cancel', text: 'text-ds-failed', labelKey: 'blockStateFailed' },
};
export function StepsBlockFace({ block }: { block: StepsBlock }) {
  const t = useTranslations('chats');
  return (
    <ol data-block="steps" className="m-0 flex min-w-0 list-none flex-col p-0">
      {block.items.map((s, i) => {
        const look = STEP_LOOK[s.state];
        return (
          <li key={i} className="relative flex min-w-0 items-start gap-2.5 pb-3 last:pb-0">
            {i < block.items.length - 1 ? <span aria-hidden="true" className="absolute left-2 top-5 h-full w-px bg-ds-line" /> : null}
            <Icon name={look.icon} className={cn('relative mt-0.5 shrink-0 rounded-full bg-ds-surface', look.text)} />
            <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
              <span className={cn('min-w-0 text-ds-body [overflow-wrap:anywhere]', s.state === 'pending' ? 'text-ds-ink-3' : 'text-ds-ink')}>{s.label}</span>
              <span className={cn('text-ds-small font-semibold', look.text)}>{t(look.labelKey)}</span>
              {s.time ? <span className="font-mono text-ds-small tabular-nums text-ds-ink-3">{s.time}</span> : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

const CHECK_LOOK: Record<'pass' | 'fail' | 'wait', { icon: IconName; text: string; labelKey: string }> = {
  pass: { icon: 'check_circle', text: 'text-ds-done', labelKey: 'blockCheckPass' },
  fail: { icon: 'cancel', text: 'text-ds-failed', labelKey: 'blockCheckFail' },
  wait: { icon: 'schedule', text: 'text-ds-ink-3', labelKey: 'blockCheckWait' },
};
export function ChecklistBlockFace({ block }: { block: ChecklistBlock }) {
  const t = useTranslations('chats');
  return (
    <ul data-block="checklist" className="m-0 flex min-w-0 list-none flex-col p-0">
      {block.items.map((it, i) => {
        const look = CHECK_LOOK[it.state];
        return (
          <li key={i} className="flex min-w-0 items-start gap-2.5 border-t border-ds-line py-2 first:border-t-0">
            <Icon name={look.icon} className={cn('mt-0.5 shrink-0', look.text)} />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="min-w-0 text-ds-body text-ds-ink [overflow-wrap:anywhere]">{it.label}</span>
              {it.note ? <span className="min-w-0 text-ds-small text-ds-ink-3 [overflow-wrap:anywhere]">{it.note}</span> : null}
            </span>
            <span className={cn('mt-0.5 shrink-0 text-ds-small font-semibold', look.text)}>{t(look.labelKey)}</span>
          </li>
        );
      })}
    </ul>
  );
}

export function CodeBlockFace({ block }: { block: CodeBlock }) {
  const t = useTranslations('chats');
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  // copies the block's text — exactly as sent, plain text — and says so for a moment (colour is not the only sign: the icon changes and a status line is read out); a browser that refuses (no permission · no clipboard) just leaves the button as it was
  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(block.text);
    } catch {
      return;
    }
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  };
  return (
    <figure data-block="code" className="m-0 flex min-w-0 flex-col overflow-hidden rounded-ds-control border border-ds-line bg-ds-surface-sunk">
      <figcaption className="flex min-w-0 items-center justify-between gap-2 border-b border-ds-line pl-3 text-ds-small text-ds-ink-3">
        <span className="min-w-0 [overflow-wrap:anywhere]">{block.title ?? ''}</span>
        <Button type="button" variant="quiet" aria-label={t('blockCopy')} onClick={onCopy} className="size-ds-control-sm touch:size-ds-touch shrink-0 p-0"><Icon name={copied ? 'check' : 'content_copy'} /></Button>
        <span role="status" className="sr-only">{copied ? t('blockCopied') : ''}</span>
      </figcaption>
      <pre className="m-0 whitespace-pre-wrap p-3 font-mono text-ds-mono-md text-ds-ink [overflow-wrap:anywhere]">{block.text}</pre>
    </figure>
  );
}

/** long text is folded by default (the first lines show, «자세히» opens the rest) — a native disclosure: no script, 44 high to press */
export function DetailsBlockFace({ block }: { block: DetailsBlock }) {
  const t = useTranslations('chats');
  return (
    <details data-block="details" open={block.open} className="group min-w-0 rounded-ds-control border border-ds-line">
      <summary className="flex min-h-ds-control touch:min-h-ds-touch cursor-pointer list-none items-center justify-between gap-2 px-3 text-ds-body font-medium text-ds-ink-2 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 [overflow-wrap:anywhere]">{block.summary ?? t('blockDetails')}</span>
        <Icon name="expand_more" className="shrink-0 transition-transform group-open:rotate-180" />
      </summary>
      <p className="m-0 whitespace-pre-wrap border-t border-ds-line px-3 py-2.5 text-ds-body text-ds-ink [overflow-wrap:anywhere]">{block.text}</p>
    </details>
  );
}

export function ImageBlockFace({ block }: { block: ImageBlock }) {
  return (
    <div data-block="image" className={cn('grid min-w-0 gap-2', block.images.length > 1 ? 'grid-cols-2' : 'grid-cols-1')}>
      {block.images.map((im, i) => (
        <figure key={i} className="m-0 flex min-w-0 flex-col gap-1">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={im.src} alt={im.alt} className="aspect-video w-full rounded-ds-control border border-ds-line object-cover dark:bg-ds-surface-sunk" />
          {im.caption ? <figcaption className="min-w-0 text-ds-small text-ds-ink-3 [overflow-wrap:anywhere]">{im.caption}</figcaption> : null}
        </figure>
      ))}
    </div>
  );
}

const LINK_ICON: Record<'pr' | 'file' | 'link' | 'doc', IconName> = { pr: 'merge', file: 'attach_file', link: 'link', doc: 'description' };
export function LinksBlockFace({ block }: { block: LinksBlock }) {
  return (
    <ul data-block="links" className="m-0 flex min-w-0 list-none flex-col p-0">
      {block.items.map((it, i) => (
        <li key={i} className="border-t border-ds-line first:border-t-0">
          <Button type="button" variant="quiet" className="h-auto touch:min-h-ds-touch w-full min-w-0 items-center justify-start gap-2.5 whitespace-normal rounded-none px-0 py-2 text-left font-normal hover:bg-ds-surface-soft">
            <Icon name={LINK_ICON[it.kind]} className="shrink-0 text-ds-ink-3" />
            <span className="flex min-w-0 flex-1 flex-col"><span className="min-w-0 text-ds-body text-ds-ink [overflow-wrap:anywhere]">{it.label}</span>{it.meta ? <span className="min-w-0 text-ds-small text-ds-ink-3 [overflow-wrap:anywhere]">{it.meta}</span> : null}</span>
            <Icon name="north_east" className="shrink-0 text-ds-ink-3" />
          </Button>
        </li>
      ))}
    </ul>
  );
}

/** the NEXT line every report ends on (410 of 560 agent messages did): one strip, a step lower than the body — who · what */
export function NextBlockFace({ block }: { block: NextBlock }) {
  const t = useTranslations('chats');
  return (
    <div data-block="next" className="flex min-w-0 items-start gap-2 rounded-ds-control px-3 py-2 dark:bg-ds-surface-sunk">
      <Icon name="arrow_forward" className="mt-0.5 shrink-0 text-ds-ink-3" />
      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="text-ds-small font-semibold text-ds-ink-2">{t('blockNextLabel')}</span>
        {block.who ? <Chip>{block.who}</Chip> : null}
        <span className="min-w-0 text-ds-body text-ds-ink [overflow-wrap:anywhere]">{block.text}</span>
      </span>
    </div>
  );
}

/** a small graph from numbers only (≤24 points · ≤3 series): the SVG is the shapes, the names and values are HTML lines drawn over/under it (so their letters keep their size on a phone — an SVG's own text shrinks with the picture), the words are also a table for readers that do not see it */
const SERIES_FILL = ['text-ds-info', 'text-ds-done', 'text-ds-needs-hand'] as const;
export function ChartBlockFace({ block }: { block: ChartBlock }) {
  const t = useTranslations('chats');
  const W = 320;
  const H = 120;
  const all = block.series.flatMap((s) => s.points);
  const max = Math.max(1, ...all);
  const n = Math.max(1, block.labels.length, ...block.series.map((s) => s.points.length));
  const x = (i: number) => ((i + 0.5) * W) / n; // n equal columns: a bar / a point stands in the middle of its own
  const y = (v: number) => H - 8 - (v / max) * (H - 24);
  const bw = Math.max(4, Math.min(24, W / (n * (block.series.length + 1))));
  // the real widths of the names and the values (a hidden row measures them) and of the picture: what is drawn depends on what fits (story 5077)
  const areaRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [m, setM] = useState<{ w: number; lw: number[]; vw: number[] } | null>(null);
  useEffect(() => {
    const area = areaRef.current;
    const meas = measureRef.current;
    if (!area || !meas) return;
    const read = () => {
      const widths = (kind: string) => Array.from(meas.querySelectorAll<HTMLElement>(`[data-m="${kind}"]`)).map((el) => el.offsetWidth + 1);
      const next = { w: area.clientWidth, lw: widths('l').map((v) => Math.min(v, LABEL_CAP)), vw: widths('v') };
      setM((prev) => (prev && prev.w === next.w && prev.lw.join() === next.lw.join() && prev.vw.join() === next.vw.join() ? prev : next));
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(read);
    ro.observe(area);
    ro.observe(meas.firstElementChild ?? meas);
    return () => ro.disconnect();
  }, [block]);
  const slot = m ? m.w / n : 0;
  const shown = m ? shownLabelIndices(block.labels.length, slot, m.lw, undefined, m.w) : []; // (over the names there really are — extra points past the last name have none to draw)
  const valuesOn = block.series.length === 1 && m !== null && valuesFit(m.vw, slot, n);
  // a press or a hover anywhere on the picture picks the NEAREST column (a column is ~25 px wide on a phone: nobody hits it exactly); dragging sideways carries the pick along
  const [pickedRaw, setActive] = useState<number | null>(null);
  const active = pickedRaw !== null && pickedRaw < n ? pickedRaw : null; // (a pick past the end of a replaced, shorter chart is no pick)
  const pressed = useRef(false);
  const pick = (e: ReactPointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setActive(columnAt(e.clientX - r.left, r.width, n));
  };
  const stopPress = () => { pressed.current = false; };
  return (
    <figure data-block="chart" className="relative m-0 flex min-w-0 flex-col gap-1.5 overflow-hidden">
      <div
        ref={areaRef}
        data-chart-area
        aria-hidden="true"
        className="relative min-w-0 touch-pan-y select-none pt-5"
        onPointerDown={(e) => { pressed.current = true; try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* a pointer that cannot be captured still picks */ } pick(e); }}
        onPointerMove={(e) => { if (pressed.current || e.pointerType === 'mouse') pick(e); }}
        onPointerUp={stopPress}
        onPointerCancel={stopPress}
        onPointerLeave={(e) => { if (e.pointerType === 'mouse' && !pressed.current) setActive(null); }}
      >
        {active !== null ? <span data-chart-band className="pointer-events-none absolute inset-y-0 rounded-ds-control bg-ds-info-soft" style={{ left: `${(active / n) * 100}%`, width: `${100 / n}%` }} /> : null}
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={block.series.map((s) => `${s.name}: ${s.points.join(', ')}`).join(' / ')} className="relative block h-auto w-full text-ds-ink-3">
          <line x1="0" y1={H - 8} x2={W} y2={H - 8} stroke="currentColor" strokeOpacity="0.4" />
          {block.series.map((s, si) => (
            <g key={si} className={SERIES_FILL[si % 3]}>
              {block.kind === 'bar'
                ? s.points.map((v, i) => <rect key={i} x={x(i) - (block.series.length * bw) / 2 + si * bw} y={y(v)} width={bw - 1} height={H - 8 - y(v)} rx="1.5" fill="currentColor" />)
                : (
                  <>
                    <polyline fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" points={s.points.map((v, i) => `${x(i)},${y(v)}`).join(' ')} />
                    {s.points.map((v, i) => <circle key={i} cx={x(i)} cy={y(v)} r="2.5" fill="currentColor" />)}
                  </>
                )}
            </g>
          ))}
        </svg>
        {valuesOn && m ? block.series[0]!.points.map((v, i) => (
          <span key={i} data-chart-value className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap text-ds-small text-ds-ink-2" style={{ left: `${((i + 0.5) / n) * 100}%`, top: `${20 + (y(v) * m.w) / W - 11}px` }} /* its centre sits 11 px above the bar's top (half a line + a gap) — a centred shift, not a push off the picture */>{v}</span>
        )) : null}
        <div className="relative h-4.5">
          {m ? shown.map((i) => {
            const w = Math.min(m.lw[i] ?? 0, m.w);
            return <span key={i} data-chart-label className="absolute top-0 truncate whitespace-nowrap text-center text-ds-small text-ds-ink-3" style={{ left: `${labelLeft(i, n, slot, w, m.w)}px`, width: `${w}px` }}>{block.labels[i] ?? ''}</span>;
          }) : null}
        </div>
      </div>
      <div data-chart-readout aria-hidden="true" className="flex min-h-4.5 min-w-0 flex-wrap items-center gap-x-3 text-ds-small text-ds-ink">
        {active !== null ? (
          <>
            <span className="min-w-0 font-semibold [overflow-wrap:anywhere]">{block.labels[active] ?? ''}</span>
            {block.series.map((s, si) => <span key={si} className="flex items-center gap-1"><span className={cn('size-2 rounded-full bg-current', SERIES_FILL[si % 3])} />{s.name} {s.points[active] ?? ''}</span>)}
          </>
        ) : null}
      </div>
      <figcaption className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-ds-small text-ds-ink-3">
        {block.series.map((s, si) => <span key={si} data-chart-legend className="flex items-center gap-1"><span aria-hidden="true" className={cn('size-2 rounded-full bg-current', SERIES_FILL[si % 3])} />{s.name}</span>)}
      </figcaption>
      <div aria-hidden="true" data-chart-measure className="relative h-0 overflow-hidden">
        <div ref={measureRef} className="pointer-events-none invisible absolute left-0 top-0">
          <div className="flex w-max whitespace-nowrap text-ds-small">
            {block.labels.map((l, i) => <span key={`l${i}`} data-m="l" className="shrink-0">{l}</span>)}
            {block.series[0]?.points.map((v, i) => <span key={`v${i}`} data-m="v" className="shrink-0">{v}</span>)}
          </div>
        </div>
      </div>
      <table className="sr-only"><caption>{t('blockChartTable')}</caption><tbody>{block.series.map((s, si) => <tr key={si}><th scope="row">{s.name}</th>{s.points.map((v, i) => <td key={i}>{block.labels[i] ?? ''} {v}</td>)}</tr>)}</tbody></table>
    </figure>
  );
}

// ── the K2 pictures: where the buttons · choices · fields STAND (the answer round-trip is K2; input comes after it) ──
export function ActionsBlockFace({ block }: { block: MockActionsBlock }) {
  return (
    <div data-block="actions" className="flex min-w-0 flex-wrap gap-2">
      {block.items.map((a, i) => <Button key={i} type="button" variant={a.tone === 'primary' ? 'primary' : a.tone === 'danger' ? 'danger' : 'secondary'} className="touch:min-h-ds-touch">{a.label}</Button>)}
    </div>
  );
}

export function ChoiceListFace({ block }: { block: MockChoiceListBlock }) {
  const t = useTranslations('chats');
  return (
    <ul data-block="choices" className="m-0 flex min-w-0 list-none flex-col gap-2 p-0">
      {block.options.map((o, i) => {
        const pct = block.total && typeof o.votes === 'number' ? Math.round((o.votes / block.total) * 100) : null;
        return (
          <li key={i}>
            <Button type="button" variant="secondary" className="h-auto touch:min-h-ds-touch w-full justify-start gap-2.5 whitespace-normal border-transparent py-2 text-left text-ds-ink hover:border-ds-action hover:bg-ds-surface-high dark:border-ds-line dark:bg-ds-surface-high dark:hover:bg-ds-action-soft">
              <span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center rounded-full border border-current text-ds-small">{i + 1}</span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="min-w-0 font-semibold [overflow-wrap:anywhere]">{o.label}</span>
                {o.hint ? <span className="min-w-0 text-ds-small font-normal opacity-80 [overflow-wrap:anywhere]">{o.hint}</span> : null}
                {pct !== null ? <span className="mt-1 flex min-w-0 items-center gap-2"><span className="flex h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-ds-surface-highest"><span className="h-full rounded-full bg-ds-info" style={{ width: `${pct}%` }} /></span><span className="shrink-0 font-mono text-ds-small tabular-nums">{o.votes} · {pct}%</span></span> : null}
              </span>
              {o.recommended ? <Chip tone="action" className="shrink-0">{t('blockChoicesRecommended')}</Chip> : null}
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

export function InputBlockFace({ block }: { block: InputBlock }) {
  return (
    <div data-block="input" className="flex min-w-0 flex-col gap-1.5">
      <span className="text-ds-small font-semibold text-ds-ink-2">{block.label}</span>
      <div className="flex min-h-ds-control touch:min-h-ds-touch min-w-0 items-center justify-between gap-2 rounded-ds-control border border-ds-line-control bg-ds-surface px-3 text-ds-body text-ds-ink-3">
        <span className="min-w-0 [overflow-wrap:anywhere]">{block.placeholder ?? ''}</span>
        {block.kind === 'date' ? <Icon name="calendar_month" className="shrink-0" /> : block.kind === 'choice' ? <Icon name="expand_more" className="shrink-0" /> : null}
      </div>
    </div>
  );
}

/** «갱신됨 · 15:20 · 3번째» — the same card changed in place (a PR · an incident · a progress report); the old state stays in the steps' own times */
export function UpdatedLine({ time, n }: { time: string | null; n: number }) {
  const t = useTranslations('chats');
  // `time` is TEXT in the viewer's own zone, or null until it is known (the first render and hydration): then the line holds its place invisibly — a clock time is never drawn there (the repo's rule for clock times, story #4443)
  return <span className={cn('flex items-center gap-1', time === null && 'invisible')} aria-hidden={time === null ? true : undefined}><Icon name="refresh" />{t('blockUpdatedAt', { time: time ?? CLOCK_SAMPLE_TEXT, n })}</span>;
}

/** the band on top of a card that a later message corrected: the word says it (colour is only the helper) and points at the new version */
export function CorrectedNotice({ followable = true }: { followable?: boolean }) {
  const t = useTranslations('chats');
  // `followable` false = nowhere to go from here (a screen that cannot jump to a message): the word only, never a pointer that leads nowhere
  return <span className="flex min-w-0 items-center gap-1.5"><Icon name="edit_note" /><span>{t('blockCorrected')}</span>{followable && <><span aria-hidden="true">·</span><span className="flex items-center gap-0.5 underline">{t('blockCorrectedOpen')}<Icon name="chevron_right" /></span></>}</span>;
}
