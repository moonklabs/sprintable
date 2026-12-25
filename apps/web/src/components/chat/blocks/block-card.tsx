'use client';

import { Card } from '@/components/ds/card';
import { Chip } from '@/components/ds/chip';
import { cn } from '@/lib/utils';
import { Icon } from '@/components/ds/icon';
import { ProgressBlockFace } from './progress-block';
import { ActionsBlockFace, ChartBlockFace, ChecklistBlockFace, ChoiceListFace, CodeBlockFace, DetailsBlockFace, ImageBlockFace, InputBlockFace, LinksBlockFace, NextBlockFace, StatBlockFace, StatusBlockFace, StepsBlockFace } from './v2-blocks';
import { isAnswerBlock, type AnswerBlock, type ChatBlockV2 } from './block-types';
import type { IconName } from '@/components/ds/icon';

/**
 * story 5061 (K1) — one message's blocks as ONE card in the design system's layers: the HEAD (the first `header` block: an icon tile + the title, on the card face), the BODY (every other block in order, with a hairline between
 * the groups) and the FOOT (a trailing `context` line, small). A block this build does not know is skipped, never drawn as something else; with nothing left to draw the caller falls back to the message's own words.
 * `ref` blocks are drawn by the caller (it reads the object for the viewer) — handed in as `renderRef`.
 */
/** the card's own frame parts (K5): the KIND icon of the head tile · a chip on the head's right (the card's state) · a small foot line (who · when · «갱신됨») · a notice band on top («고쳐짐 · 새 판 보기») */
export interface BlockFrame { icon?: IconName; chip?: React.ReactNode; foot?: React.ReactNode; notice?: React.ReactNode; /** story 5062: the word of «a person's hand is needed» — the card then wears the needs-hand bar WITH its word (never the colour alone); absent = a plain card */ needsHand?: string }

export function BlockCard({ blocks, renderRef, onOpenItem, frame, answerSlot, renderText, renderBlock }: { blocks: ChatBlockV2[]; /** story 5067: how the card's WORDS are drawn (head · text · field values) — the event card gives its own (entity chips · «missing» marks · bold/code); without it the words are plain text */ renderText?: (text: string) => React.ReactNode; /** story 5067: draws a block itself in the body — return `undefined` to leave it to the card (the event card hands its pressable «publish» buttons this way: not an answer block, so no `answerSlot`) */ renderBlock?: (block: ChatBlockV2) => React.ReactNode | undefined; /** story 5062: draws a PRESSABLE block (`choices` · `actions`) inside this one card — without it such a block is not drawn (nothing to answer to) */ answerSlot?: (block: AnswerBlock) => React.ReactNode; renderRef?: (kind: string, ref: string) => React.ReactNode; onOpenItem?: (item: { label: string; ref?: { kind: string; ref: string } }) => void; frame?: BlockFrame }) {
  const head = blocks[0]?.type === 'header' ? blocks[0] : null;
  const rest = head ? blocks.slice(1) : blocks;
  const foot = rest.length > 0 && rest[rest.length - 1]!.type === 'context' ? (rest[rest.length - 1] as Extract<ChatBlockV2, { type: 'context' }>) : null;
  const body = foot ? rest.slice(0, -1) : rest;
  // (no empty strip: a head with nothing under it is the head alone — no body band, no rule under the head. The foot carries its OWN top rule, so a head with only a foot gets one line, not two)
  const hasBelow = body.length > 0;
  // a decision that waits for a person's hand says so as a chip (colour + word) — in the head's right side, or on a row of its own when the card has no head (5158: no bar down the card's side)
  const needsHandChip = frame?.needsHand ? <Chip tone="needs-hand" dot data-needs-hand="true">{frame.needsHand}</Chip> : null;
  return (
    <Card data-block-card className="min-w-0 max-w-xl overflow-hidden">
      {frame?.notice ? <div className="border-b border-ds-line bg-ds-needs-hand-soft px-3 py-2 text-ds-small font-semibold text-ds-needs-hand">{frame.notice}</div> : null}
      {head ? (
        <header className={cn('flex min-w-0 items-center gap-2.5 px-3 py-2.5', hasBelow && 'border-b border-ds-line')}>
          <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-ds-control text-ds-action-text dark:bg-ds-action-soft"><Icon name={frame?.icon ?? 'monitoring'} /></span>
          <h3 className="m-0 min-w-0 flex-1 text-ds-card-title font-semibold text-ds-ink [overflow-wrap:anywhere]">{renderText ? renderText(head.text) : head.text}</h3>
          {needsHandChip ? <span className="shrink-0">{needsHandChip}</span> : null}
          {frame?.chip ? <span className="shrink-0">{frame.chip}</span> : null}
        </header>
      ) : needsHandChip ? <div className="px-3 pt-3">{needsHandChip}</div> : null}
      {body.length > 0 || !head ? <div className="flex min-w-0 flex-col gap-3 p-3">
        {body.map((b, i) => {
          const own = renderBlock?.(b);
          if (own !== undefined) return <div key={i} className="min-w-0">{own}</div>;
          switch (b.type) {
            case 'text': return <TextFace key={i} text={b.text} renderText={renderText} />;
            case 'context': return <p key={i} className="m-0 min-w-0 text-ds-small text-ds-ink-3 [overflow-wrap:anywhere]">{b.text}</p>;
            case 'divider': return <hr key={i} className="m-0 border-0 border-t border-ds-line" />;
            case 'fields': return <FieldsFace key={i} fields={b.fields} renderText={renderText} />;
            case 'progress': return <ProgressBlockFace key={i} block={b} onOpen={onOpenItem} />;
            case 'ref': return <div key={i}>{renderRef?.(b.kind, b.ref) ?? null}</div>;
            case 'table': return (
              <div key={i} className="min-w-0">
                <table className="w-full table-fixed border-collapse text-left text-ds-small">
                  <thead><tr>{b.columns.map((c, j) => <th key={j} scope="col" className="border-b border-ds-line px-2 py-1.5 font-semibold text-ds-ink-2 [overflow-wrap:anywhere]">{c}</th>)}</tr></thead>
                  <tbody>{b.rows.map((r, j) => <tr key={j} className="border-b border-ds-line last:border-b-0">{r.map((c, k) => <td key={k} className="px-2 py-1.5 align-top text-ds-ink [overflow-wrap:anywhere]">{c}</td>)}</tr>)}</tbody>
                </table>
              </div>
            );
            case 'status': return <StatusBlockFace key={i} block={b} />;
            case 'stat': return <StatBlockFace key={i} block={b} />;
            case 'steps': return <StepsBlockFace key={i} block={b} />;
            case 'checklist': return <ChecklistBlockFace key={i} block={b} />;
            case 'code': return <CodeBlockFace key={i} block={b} />;
            case 'details': return <DetailsBlockFace key={i} block={b} />;
            case 'image': return <ImageBlockFace key={i} block={b} />;
            case 'links': return <LinksBlockFace key={i} block={b} />;
            case 'next': return <NextBlockFace key={i} block={b} />;
            case 'chart': return <ChartBlockFace key={i} block={b} />;
            case 'actions': return isAnswerBlock(b) ? (answerSlot ? <div key={i} className="min-w-0">{answerSlot(b)}</div> : null) : <ActionsBlockFace key={i} block={b} />;
            case 'choices': return isAnswerBlock(b) ? (answerSlot ? <div key={i} className="min-w-0">{answerSlot(b)}</div> : null) : <ChoiceListFace key={i} block={b} />;
            case 'form': return isAnswerBlock(b) ? (answerSlot ? <div key={i} className="min-w-0">{answerSlot(b)}</div> : null) : null;
            case 'input': return <InputBlockFace key={i} block={b} />;
            default: return null; // header (past the first) · an unknown type: not drawn
          }
        })}
      </div> : null}
      {foot || frame?.foot ? <footer className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 border-t border-ds-line px-3 py-2 text-ds-small text-ds-ink-3 [overflow-wrap:anywhere]">{foot ? <span className="min-w-0">{foot.text}</span> : null}{frame?.foot}</footer> : null}
    </Card>
  );
}

/** the card's paragraph — also drawn on its own by a card that holds a block template's text (the approval card's resolved note) */
export function TextFace({ text, renderText }: { text: string; renderText?: (text: string) => React.ReactNode }) {
  return <p className="m-0 min-w-0 whitespace-pre-wrap text-ds-body text-ds-ink [overflow-wrap:anywhere]">{renderText ? renderText(text) : text}</p>;
}

/** the card's label/value grid */
export function FieldsFace({ fields, renderText }: { fields: Array<{ label: string; value: string; strike?: boolean }>; renderText?: (text: string) => React.ReactNode }) {
  return (
    <dl className="m-0 grid min-w-0 grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2">
      {fields.map((f, j) => (
        <div key={j} className="min-w-0"><dt className="text-ds-small text-ds-ink-3 [overflow-wrap:anywhere]">{f.label}</dt><dd className={cn('m-0 min-w-0 text-ds-body text-ds-ink [overflow-wrap:anywhere]', f.strike && 'text-ds-ink-3 line-through')}>{renderText ? renderText(f.value) : f.value}</dd></div>
      ))}
    </dl>
  );
}
