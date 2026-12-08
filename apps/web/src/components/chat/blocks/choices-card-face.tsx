'use client';

import { useTranslations } from 'next-intl';
import { Button } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { Chip } from '@/components/ds/chip';
import { Icon } from '@/components/ds/icon';
import { cn } from '@/lib/utils';

export interface ChoiceOption { label: string; hint?: string; recommended?: boolean }
export interface ChoicesCardData {
  question: string;
  /** the agent's own words about the decision (why it asks) */
  context?: string;
  options: ChoiceOption[];
  /** the person who answered, and which option — the card says it in place and the other options stop */
  chosen?: { index: number; by: string };
}

/** story 5061 (K1) — the PICTURE of a decision card (the buttons answer in K2; here they only stand in their places): the head says whose hand is needed (a needs-hand bar + word, not colour alone), the question is the strongest line,
 * every option is a full-width touch-sized row (label + one hint line), one option may carry «추천», and once chosen the card turns into «○○님이 B를 골랐어요» and the others rest. */
export function ChoicesCardFace({ data, onChoose }: { data: ChoicesCardData; onChoose?: (index: number) => void }) {
  const resolved = data.chosen !== undefined;
  const inner = <ChoicesBody data={data} onChoose={onChoose} />;
  // (the open state says «결정이 필요해요» as a chip in the head of the body — no bar down the card's side, 5158)
  return (
    <Card data-block="choices" data-state={resolved ? 'chosen' : 'open'} className="min-w-0 max-w-xl">{inner}</Card>
  );
}

/** story 5062 (one-card fix) — the decision's own parts WITHOUT a card of their own: what sits inside ONE message's card (`BlockCard`) between the head and the foot, or inside `ChoicesCardFace`'s card. `padded` = the card's own
 * 12 px of room (`ChoicesCardFace`); inside `BlockCard` the body already has it. */
export function ChoicesBody({ data, onChoose, padded = true, heading = 'h3', openState = true }: { data: ChoicesCardData; onChoose?: (index: number) => void; padded?: boolean; /** false = the card around this body already says «결정이 필요해요» in its own head (BlockCard's chip) — the open body then does not say it a second time (the answered line is always drawn) */ openState?: boolean; /** the question's heading level — one lower than the card's head when the body sits inside a message card (the head is the `h3`) */ heading?: 'h3' | 'h4' }) {
  const Heading = heading;
  const t = useTranslations('chats');
  const resolved = data.chosen !== undefined;
  return (
      <div className={cn('flex min-w-0 flex-col gap-3', padded && 'p-3')}>
        {resolved ? (
          <div className="flex items-center gap-1.5 text-ds-small font-semibold text-ds-ink-2">
            <Icon name="check_circle" className="shrink-0 text-ds-done" />
            <span>{t('blockChoicesAnswered')}</span>
          </div>
        ) : openState ? (
          <div><Chip tone="needs-hand" dot data-needs-hand="true">{t('blockChoicesNeedsHand')}</Chip></div>
        ) : null}
        <Heading className="m-0 min-w-0 text-ds-card-title font-semibold text-ds-ink [overflow-wrap:anywhere]">{data.question}</Heading>
        {data.context ? <p className="m-0 min-w-0 rounded-ds-control p-2 text-ds-small text-ds-ink-2 dark:bg-ds-surface-sunk [overflow-wrap:anywhere]">{data.context}</p> : null}
        <ul className="m-0 flex min-w-0 list-none flex-col gap-2 p-0">
          {data.options.map((o, i) => {
            const mine = data.chosen?.index === i;
            return (
              <li key={i}>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={resolved && !mine}
                  aria-pressed={resolved ? mine : undefined}
                  onClick={onChoose ? () => onChoose(i) : undefined}
                  // every option is the SAME face (one step above the card, one hairline) — «추천» is the chip alone (no bar down one side, and no brighter edge: the chosen answer's green edge must stay the strongest line on the card — 5158), never a filled button (a filled one reads as already chosen); the strong emphasis comes only on hover / press
                  className={cn('h-auto touch:min-h-ds-touch w-full justify-start gap-2.5 whitespace-normal border-transparent bg-ds-surface-soft py-2 text-left text-ds-ink hover:border-ds-action hover:bg-ds-surface-high dark:border-ds-line dark:hover:bg-ds-action-soft disabled:bg-ds-surface-soft', mine && 'border-ds-done bg-ds-surface-high ring-1 ring-ds-done dark:border-ds-done')}
                >
                  {resolved && mine ? <Icon name="check_circle" className="shrink-0 text-ds-done" /> : <span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center rounded-full border border-current text-ds-small">{i + 1}</span>}
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="min-w-0 font-semibold [overflow-wrap:anywhere]">{o.label}</span>
                    {o.hint ? <span className="min-w-0 text-ds-small font-normal opacity-80 [overflow-wrap:anywhere]">{o.hint}</span> : null}
                  </span>
                  {o.recommended && !resolved ? <Chip tone="action" className="shrink-0">{t('blockChoicesRecommended')}</Chip> : null}
                </Button>
              </li>
            );
          })}
        </ul>
        {resolved ? <p className="m-0 text-ds-small text-ds-ink-2">{t('blockChoicesBy', { name: data.chosen!.by, label: data.options[data.chosen!.index]?.label ?? '' })}</p> : <p className="m-0 text-ds-small text-ds-ink-3">{t('blockChoicesOnce')}</p>}
      </div>
  );
}
