// story 5242 — a `form` block as the web reads it: the fields in order · the stored index · a form with a field this build cannot read is NOT drawn (a form missing a required field could never be sent).
import { describe, expect, it } from 'vitest';
import { isAnswerBlock } from './block-types';
import { parseBlocks } from './parse-blocks';

const FIELDS = [
  { id: 'when', kind: 'date', mode: 'datetime', label: 'When', required: true, min: '2026-01-01T00:00:00Z' },
  { id: 'note', kind: 'text', label: 'Note', max_length: 120, multiline: true, hint: 'short' },
  { id: 'ok', kind: 'check', label: 'Agree' },
  { id: 'tags', kind: 'multi', label: 'Tags', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }], min: 1, max: 2 },
  { id: 'level', kind: 'slider', label: 'Level', min: 0, max: 10, step: 2, default: 4 },
];

describe('parseBlocks — form', () => {
  it('⭐ keeps every field with its own words, and the form carries its STORED index', () => {
    const out = parseBlocks([{ type: 'hologram' }, { type: 'header', text: 'h' }, { type: 'form', title: 'T', submit_label: 'Go', fields: FIELDS }])!;
    const f = out.find((b) => b.type === 'form')!;
    expect(f).toMatchObject({ type: 'form', index: 2, title: 'T', submitLabel: 'Go' });
    expect(isAnswerBlock(f)).toBe(true);
    const fields = (f as { fields: unknown[] }).fields;
    expect(fields).toEqual([
      { id: 'when', kind: 'date', mode: 'datetime', label: 'When', required: true, min: '2026-01-01T00:00:00Z' },
      { id: 'note', kind: 'text', label: 'Note', hint: 'short', maxLength: 120, multiline: true },
      { id: 'ok', kind: 'check', label: 'Agree' },
      { id: 'tags', kind: 'multi', label: 'Tags', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }], min: 1, max: 2 },
      { id: 'level', kind: 'slider', label: 'Level', min: 0, max: 10, step: 2, default: 4 },
    ]);
  });
  it('⭐ a form with a field this build cannot read is not drawn at all', () => {
    for (const bad of [{ id: 'x', kind: 'color', label: 'x' }, { id: 'x', kind: 'multi', label: 'x', options: [{ value: 'a', label: 'A' }] }, { id: 'x', kind: 'slider', label: 'x', min: 5, max: 5 }, { kind: 'text', label: 'no id' }]) {
      expect(parseBlocks([{ type: 'header', text: 'h' }, { type: 'form', fields: [FIELDS[2], bad] }])!.some((b) => b.type === 'form')).toBe(false);
    }
    expect(parseBlocks([{ type: 'header', text: 'h' }, { type: 'form', fields: [] }])!.some((b) => b.type === 'form')).toBe(false);
  });
});
