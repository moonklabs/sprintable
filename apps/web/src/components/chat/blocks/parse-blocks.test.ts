import { describe, expect, it } from 'vitest';
import { parseBlocks } from './parse-blocks';

// story 5061 (K1) — the web side of the closed list: a block this build does not know is SKIPPED (an older web · a newer server), nothing left = null (the message shows its own words), and a known type with the wrong shape never crashes the card.
const ID = '0d6e953f-6d43-42c1-a87c-b023544497db';

describe('parseBlocks', () => {
  it('every type of the vocabulary is read', () => {
    const raw = [
      { type: 'header', text: 'H' }, { type: 'text', text: 'T' }, { type: 'fields', fields: [{ label: 'a', value: 'b' }] }, { type: 'divider' }, { type: 'context', text: 'c' },
      { type: 'ref', kind: 'story', ref: ID }, { type: 'progress', title: 'P', items: [{ label: 'i', status: 'done', detail: 'd', percent: 50, ref: { kind: 'doc', ref: ID } }] },
      { type: 'table', columns: ['a', 'b'], rows: [['1', '2']] },
    ];
    expect(parseBlocks(raw)).toEqual(raw);
  });
  it('⭐a type this build does not know is skipped — the known ones around it are still drawn', () => {
    expect(parseBlocks([{ type: 'text', text: 'a' }, { type: 'chart', data: [1] }, { type: 'text', text: 'b' }])).toEqual([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]);
  });
  it('nothing this build can draw = null (the words are shown)', () => {
    expect(parseBlocks([{ type: 'chart' }])).toBeNull();
    for (const bad of [null, undefined, 'x', {}, [], [1, null]]) expect(parseBlocks(bad)).toBeNull();
  });
  it('a known type with the wrong shape is skipped, never thrown on', () => {
    expect(parseBlocks([{ type: 'fields', fields: 'nope' }, { type: 'progress', items: [{ label: 'x', status: 'finished' }] }, { type: 'table', columns: [], rows: [] }, { type: 'text', text: 'ok' }])).toEqual([{ type: 'text', text: 'ok' }]);
  });
  it('a table row of the wrong width is made the table\'s width (a missing cell is empty) · a percent is held to 0..100', () => {
    expect(parseBlocks([{ type: 'table', columns: ['a', 'b'], rows: [['1']] }])).toEqual([{ type: 'table', columns: ['a', 'b'], rows: [['1', '']] }]);
    const p = parseBlocks([{ type: 'progress', items: [{ label: 'x', status: 'active', percent: 250 }] }]) as Array<{ items: Array<{ percent: number }> }>;
    expect(p[0]!.items[0]!.percent).toBe(100);
  });
});
