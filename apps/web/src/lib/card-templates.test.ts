// story 5064 (K4 · fix) — the ONE sample rule: both builder previews and «what the agent sends» fill the variables the same way (their own names), the server's English «Sample» is not used, a table's grid sample fits its typed columns.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PREVIEW_SAMPLE_UUID, SAMPLE_WORD_MAX, callShape, sampleSizes, sampleValue, sampleValues, sampleWord } from './card-templates';
import { fromTemplate, toDefinition } from './card-template-builder';

const S = (s: Record<string, unknown>) => s as never;

describe('sampleValue — one rule per kind (a variable stands in as its own name)', () => {
  it('⭐text · strings · grid · list show the variable (or key) NAME — never the server word «Sample»', () => {
    expect(sampleValue(S({ name: 'title', kind: 'text', required: true, hint: '릴리스 이름 한 줄' }))).toBe('title'); // (a hint is a description, not a sample: it can be long)
    expect(sampleValue(S({ name: 'cols', kind: 'strings', required: false, max_entries: 6 }))).toEqual(['cols']);
    expect(sampleValue(S({ name: 'body', kind: 'grid', required: false, max_entries: 20 }))).toEqual([['body']]);
    expect(sampleValue(S({ name: 'steps', kind: 'list', required: false, max_entries: 5, item: [{ name: 'label', kind: 'text', required: true }, { name: 'status', kind: 'enum', required: true, options: ['pending', 'done'] }] }))).toEqual([{ label: 'label', status: 'pending' }]);
    expect(JSON.stringify([sampleValue(S({ name: 'a', kind: 'text', required: true })), sampleValue(S({ name: 'b', kind: 'strings', required: true }))])).not.toContain('Sample');
  });
  it('⭐a long variable name (up to 32) is cut to 12 for a sample — the smallest text limit of a block is 12 (a metric\'s unit) — in text · strings · grid cells · list entries; an enum word is never cut', () => {
    const long = 'a_very_long_variable_name_xxxxxx'; // 32
    expect(long).toHaveLength(32);
    expect(SAMPLE_WORD_MAX).toBe(12);
    expect(sampleWord(long)).toBe('a_very_long_');
    expect(sampleValue(S({ name: long, kind: 'text', required: true }))).toBe('a_very_long_');
    expect(sampleValue(S({ name: long, kind: 'strings', required: true }))).toEqual(['a_very_long_']);
    expect(sampleValue(S({ name: long, kind: 'grid', required: true }), 'send', 2)).toEqual([['a_very_long_', 'a_very_long_']]);
    expect(sampleValue(S({ name: 'l', kind: 'list', required: true, item: [{ name: long, kind: 'text', required: true }] }))).toEqual([{ [long]: 'a_very_long_' }]);
    expect(sampleValue(S({ name: 'e', kind: 'enum', required: true, options: ['an_option_word_longer_than_twelve'] }))).toBe('an_option_word_longer_than_twelve');
  });
  it('enum = its first word · int = its lowest value · bool = true · numbers = 1..n', () => {
    expect(sampleValue(S({ name: 's', kind: 'enum', required: false, options: ['working', 'done'] }))).toBe('working');
    expect(sampleValue(S({ name: 'n', kind: 'int', required: false, range: [3, 9] }))).toBe(3);
    expect(sampleValue(S({ name: 'b', kind: 'bool', required: false }))).toBe(true);
    expect(sampleValue(S({ name: 'p', kind: 'numbers', required: false, max_entries: 5 }), 'send', 3)).toEqual([1, 2, 3]);
  });
  it('⭐a linked item: the preview carries an id the server takes (a UUID) · the text the agent reads keeps the readable «<id>»', () => {
    const ref = S({ name: 'target', kind: 'ref', required: true });
    expect(sampleValue(ref, 'preview')).toEqual({ kind: 'story', ref: PREVIEW_SAMPLE_UUID });
    expect(PREVIEW_SAMPLE_UUID).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(sampleValue(ref, 'send')).toEqual({ kind: 'story', ref: '<id>' });
  });
});

describe('sampleValues — every variable, or only the required ones, by that rule', () => {
  const slots = [{ name: 'title', kind: 'text', required: true }, { name: 'state', kind: 'enum', required: false, options: ['working', 'done'] }] as never;
  it('⭐full = all variables · required-only = the required ones — the same value for the same variable in both', () => {
    const def = { slots, blocks: [] };
    expect(sampleValues(def)).toEqual({ title: 'title', state: 'working' });
    expect(sampleValues(def, { onlyRequired: true })).toEqual({ title: 'title' });
    expect(sampleValues({ slots: [], blocks: [] }, { onlyRequired: true })).toEqual({});
  });
  it('⭐a grid variable that fills a table with TYPED columns is as wide as the columns (the server refuses any other row width) · columns from a variable = 1', () => {
    const blocks = [{ type: 'table', columns: ['항목', '상태', '담당'], rows: '{{body}}' }];
    expect(sampleSizes(blocks)).toEqual({ body: 3 });
    expect(sampleValues({ slots: [{ name: 'body', kind: 'grid', required: false, max_entries: 20 }] as never, blocks })).toEqual({ body: [['body', 'body', 'body']] });
    expect(sampleSizes([{ type: 'table', columns: '{{cols}}', rows: '{{body}}' }, { type: 'table', columns: ['a'], rows: [['x']] }])).toEqual({});
  });
  it('⭐a chart with TYPED labels: the numbers variable that fills a series is as long as the labels (the server refuses any other count) · labels from a variable = 1', () => {
    const blocks = [{ type: 'chart', kind: 'bar', labels: ['1월', '2월', '3월'], series: [{ name: 'a', points: '{{p}}' }, { name: 'b', points: [1, 2, 3] }] }];
    expect(sampleSizes(blocks)).toEqual({ p: 3 });
    expect(sampleValues({ slots: [{ name: 'p', kind: 'numbers', required: false, max_entries: 12 }] as never, blocks })).toEqual({ p: [1, 2, 3] });
    expect(sampleSizes([{ type: 'chart', kind: 'bar', labels: '{{l}}', series: [{ name: 'a', points: '{{p}}' }] }])).toEqual({});
  });
  it('⭐heads / labels that are themselves a variable are as many words as the list paired with them — a numbers variable shared by a chart with typed labels and a chart with labels from a variable fits BOTH (the same for a grid shared by two tables)', () => {
    const charts = [{ type: 'chart', kind: 'line', labels: ['1월', '2월', '3월'], series: [{ name: 'a', points: '{{trend}}' }] }, { type: 'chart', kind: 'line', labels: '{{labels}}', series: [{ name: 'b', points: '{{trend}}' }] }];
    expect(sampleSizes(charts)).toEqual({ trend: 3, labels: 3 });
    expect(sampleSizes([...charts].reverse())).toEqual({ trend: 3, labels: 3 }); // (the order of the blocks does not matter)
    const tables = [{ type: 'table', columns: ['a', 'b'], rows: '{{body}}' }, { type: 'table', columns: '{{cols}}', rows: '{{body}}' }];
    expect(sampleSizes(tables)).toEqual({ body: 2, cols: 2 });
    expect(sampleSizes([{ type: 'table', columns: '{{cols}}', rows: '{{body}}' }])).toEqual({}); // (nothing sizes either: both stay one sample wide)
    const slots = [{ name: 'labels', kind: 'strings', required: false, max_entries: 12 }, { name: 'trend', kind: 'numbers', required: false, max_entries: 12 }] as never;
    expect(sampleValues({ slots, blocks: charts })).toEqual({ labels: ['labels', 'labels', 'labels'], trend: [1, 2, 3] });
  });
  it('two blocks that need different sizes of one variable: the FIRST wins (the later block is the one the server names) — the same in either order of the same two blocks', () => {
    const three = { type: 'chart', kind: 'bar', labels: ['a', 'b', 'c'], series: [{ name: 's', points: '{{p}}' }] };
    const five = { type: 'chart', kind: 'bar', labels: ['a', 'b', 'c', 'd', 'e'], series: [{ name: 's', points: '{{p}}' }] };
    expect(sampleSizes([three, five])).toEqual({ p: 3 });
    expect(sampleSizes([five, three])).toEqual({ p: 5 });
  });
  it('callShape: the text under «에이전트가 보내는 형식» uses the same values', () => {
    const t = { name: 'org.x', title: { ko: 'x', en: 'x' }, about: '', slots, blocks: [], source: 'org' } as never;
    expect(callShape(t)).toBe('preset: "org.x"\nvalues: {\n  "title": "title",\n  "state": "working"\n}');
  });
});

describe('the previews the builder asks for are accepted by the SERVER (contracts/card-template-slot-shapes.json · previewCases — the backend test expands each one with the real preview code)', () => {
  const FX = JSON.parse(readFileSync(join(__dirname, '../../../../contracts/card-template-slot-shapes.json'), 'utf8')) as { previewCases: { why: string; definition: { slots: unknown[]; blocks: Record<string, unknown>[] }; values: Record<string, unknown>; requiredValues: Record<string, unknown> }[] };
  it('⭐for every case the builder produces exactly the file\'s full and required-only values', () => {
    expect(FX.previewCases.length).toBeGreaterThanOrEqual(4);
    for (const c of FX.previewCases) {
      const def = { slots: c.definition.slots as never, blocks: c.definition.blocks };
      expect(sampleValues(def, { mode: 'preview' }), c.why).toEqual(c.values);
      expect(sampleValues(def, { mode: 'preview', onlyRequired: true }), c.why).toEqual(c.requiredValues);
      // (and the definition is what the screen would send: a model made from it writes the same blocks back)
      expect(toDefinition(fromTemplate({ name: 'org.abc', title: { ko: 't', en: 't' }, about: '', slots: def.slots, blocks: def.blocks } as never, 'abc')).blocks, c.why).toEqual(def.blocks);
    }
  });
});
