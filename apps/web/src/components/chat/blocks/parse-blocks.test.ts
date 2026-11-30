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
    expect(parseBlocks([{ type: 'text', text: 'a' }, { type: 'sparkle', data: [1] }, { type: 'text', text: 'b' }])).toEqual([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]);
  });
  it('nothing this build can draw = null (the words are shown)', () => {
    expect(parseBlocks([{ type: 'sparkle' }, { type: 'image', images: [] }, { type: 'links', items: [] }])).toBeNull(); // (image · links · the K2 pictures: the server does not take them yet)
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

  // story 5066 (K5) — the v2 blocks
  it('every v2 type is read (and a struck-through field value)', () => {
    const raw = [
      { type: 'status', state: 'working', text: '3/5' }, { type: 'stat', items: [{ label: 'a', value: '9', unit: '/ 10', delta: { dir: 'up', text: '+2', good: true } }, { label: 'b', value: '1' }] },
      { type: 'steps', items: [{ label: 's', state: 'done', time: '10:02' }, { label: 't', state: 'active' }] }, { type: 'checklist', items: [{ label: 'c', state: 'pass', note: 'n' }, { label: 'd', state: 'wait' }] },
      { type: 'code', title: 'run', text: 'x' }, { type: 'details', summary: 's', text: 't', open: true }, { type: 'next', text: 'n', who: 'w' },
      { type: 'chart', kind: 'line', labels: ['a', 'b'], series: [{ name: 'n', points: [1, 2.5] }] }, { type: 'fields', fields: [{ label: 'o', value: 'x', strike: true }, { label: 'p', value: 'y' }] },
    ];
    expect(parseBlocks(raw)).toEqual(raw);
  });
  it('a v2 block with a word outside its list or without its body is skipped, never thrown on', () => {
    const bad = [
      { type: 'status', state: 'finished' }, { type: 'stat', items: [{ label: 'a' }] }, { type: 'steps', items: [{ label: 's', state: 'half' }] }, { type: 'checklist', items: [] },
      { type: 'code' }, { type: 'details', summary: 's' }, { type: 'next', text: '' }, { type: 'chart', kind: 'pie', labels: ['a'], series: [{ name: 'n', points: [1] }] }, { type: 'chart', kind: 'bar', labels: [], series: [] },
    ];
    expect(parseBlocks([...bad, { type: 'text', text: 'ok' }])).toEqual([{ type: 'text', text: 'ok' }]);
  });
  it('⭐a chart series that does not fit its labels is NOT drawn — never filled with zeros · a negative or odd point drops the series · none left = no chart', () => {
    const chart = (points: unknown[]) => parseBlocks([{ type: 'chart', kind: 'bar', labels: ['a', 'b', 'c'], series: [{ name: 'n', points }, { name: 'ok', points: [1, 2, 3] }] }]) as Array<{ series: Array<{ name: string }> }> | null;
    for (const bad of [[1, 'x', 3], [1, 2], [1, -2, 3], [1, null, 3], [1, Infinity, 3]]) expect(chart(bad)![0]!.series.map((s) => s.name)).toEqual(['ok']);
    expect(parseBlocks([{ type: 'chart', kind: 'bar', labels: ['a'], series: [{ name: 'n', points: [-1] }] }])).toBeNull();
  });
  it('a list longer than the server ever serves is cut (no unbounded work)', () => {
    const raw = Array.from({ length: 500 }, () => ({ type: 'text', text: 't' }));
    expect(parseBlocks(raw)).toHaveLength(20);
  });
});
