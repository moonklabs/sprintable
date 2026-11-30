'use client';

import { Card } from '@/components/ds/card';
import { Icon } from '@/components/ds/icon';
import { ProgressBlockFace } from './progress-block';
import type { ChatBlock } from './block-types';

/**
 * story 5061 (K1) — one message's blocks as ONE card in the design system's layers: the HEAD (the first `header` block: an icon tile + the title, on the card face), the BODY (every other block in order, with a hairline between
 * the groups) and the FOOT (a trailing `context` line, small). A block this build does not know is skipped, never drawn as something else; with nothing left to draw the caller falls back to the message's own words.
 * `ref` blocks are drawn by the caller (it reads the object for the viewer) — handed in as `renderRef`.
 */
export function BlockCard({ blocks, renderRef, onOpenItem }: { blocks: ChatBlock[]; renderRef?: (kind: string, ref: string) => React.ReactNode; onOpenItem?: (item: { ref?: { kind: string; ref: string } }) => void }) {
  const head = blocks[0]?.type === 'header' ? blocks[0] : null;
  const rest = head ? blocks.slice(1) : blocks;
  const foot = rest.length > 0 && rest[rest.length - 1]!.type === 'context' ? (rest[rest.length - 1] as Extract<ChatBlock, { type: 'context' }>) : null;
  const body = foot ? rest.slice(0, -1) : rest;
  return (
    <Card data-block-card className="min-w-0 max-w-xl overflow-hidden">
      {head ? (
        <header className="flex min-w-0 items-center gap-2.5 border-b border-ds-line bg-ds-surface-high px-3 py-2.5">
          <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-ds-control bg-ds-action-soft text-ds-action-text"><Icon name="monitoring" /></span>
          <h3 className="m-0 min-w-0 text-ds-card-title font-semibold text-ds-ink [overflow-wrap:anywhere]">{head.text}</h3>
        </header>
      ) : null}
      <div className="flex min-w-0 flex-col gap-3 p-3">
        {body.map((b, i) => {
          switch (b.type) {
            case 'text': return <p key={i} className="m-0 min-w-0 whitespace-pre-wrap text-ds-body text-ds-ink [overflow-wrap:anywhere]">{b.text}</p>;
            case 'context': return <p key={i} className="m-0 min-w-0 text-ds-small text-ds-ink-3 [overflow-wrap:anywhere]">{b.text}</p>;
            case 'divider': return <hr key={i} className="m-0 border-0 border-t border-ds-line" />;
            case 'fields': return (
              <dl key={i} className="m-0 grid min-w-0 grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2">
                {b.fields.map((f, j) => (
                  <div key={j} className="min-w-0"><dt className="text-ds-small text-ds-ink-3">{f.label}</dt><dd className="m-0 min-w-0 text-ds-body text-ds-ink [overflow-wrap:anywhere]">{f.value}</dd></div>
                ))}
              </dl>
            );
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
            default: return null; // header (past the first) · an unknown type: not drawn
          }
        })}
      </div>
      {foot ? <footer className="border-t border-ds-line px-3 py-2 text-ds-small text-ds-ink-3 [overflow-wrap:anywhere]">{foot.text}</footer> : null}
    </Card>
  );
}
