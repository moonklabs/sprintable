// story 5062 (K2) — `choices` / `actions` on the web side: the same closed shape as the server's, and the block's index in the STORED list survives a skipped block before it.
import { describe, expect, it } from 'vitest';
import { parseBlocks } from './parse-blocks';

const opts = [{ value: 'a', label: 'A' }, { value: 'b', label: 'B', hint: 'h', recommended: true }];

describe('parseBlocks — choices · actions', () => {
  it('reads both and keeps ONLY their own keys', () => {
    const blocks = parseBlocks([
      { type: 'choices', question: 'Q?', context: 'why', options: [{ ...opts[0], onclick: 'x' }, opts[1]], color: 'red' },
      { type: 'actions', actions: [{ value: 'go', label: 'Go', style: 'primary', confirm: 'sure?', url: 'https://x' }, { value: 'no', label: 'No', style: 'rainbow' }] },
    ]);
    expect(blocks).toEqual([
      { type: 'choices', index: 0, question: 'Q?', context: 'why', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B', hint: 'h', recommended: true }] },
      { type: 'actions', index: 1, actions: [{ value: 'go', label: 'Go', style: 'primary', confirm: 'sure?' }, { value: 'no', label: 'No' }] },
    ]);
  });
  it('⭐ the index is the STORED position: a block this build skips before it does not shift it', () => {
    const blocks = parseBlocks([{ type: 'header', text: 'H' }, { type: 'hologram', x: 1 }, { type: 'divider' }, { type: 'choices', question: 'Q', options: opts }]);
    expect(blocks!.map((b) => b.type)).toEqual(['header', 'divider', 'choices']);
    expect(blocks!.find((b) => b.type === 'choices')).toMatchObject({ index: 3 });
  });
  it('an option without a value cannot be pressed (not drawn); fewer than two left is not a question; no action left is no block', () => {
    expect(parseBlocks([{ type: 'choices', question: 'Q', options: [{ label: 'A' }, { value: 'b', label: 'B' }] }])).toBeNull();
    expect(parseBlocks([{ type: 'choices', options: opts }])).toBeNull();
    expect(parseBlocks([{ type: 'actions', actions: [{ label: 'x' }] }])).toBeNull();
  });
});
