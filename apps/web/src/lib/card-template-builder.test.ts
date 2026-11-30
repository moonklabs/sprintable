// story 5064 (K4 · W2) — the builder's model: leaves ↔ the recipe's `{{variable}}` strings · a block this screen cannot edit is kept EXACTLY · edits return new models · the checks name the block they are about.
import { describe, expect, it } from 'vitest';
import {
  BLOCK_ORDER, BLOCK_SPECS, addBlock, appendVariable, blockToRecipe, emptyModel, fromTemplate, leafToString, moveBlock, newBlock, recipeToBlock, refusalBlockIndex, refusalSlotIndex,
  builderKey, refusalReason, removeBlock, removeSlot, renameSlot, setField, stringToLeaf, toDefinition, usedVariables, validateModel, type BuilderModel, type KnownBlock,
} from './card-template-builder';

const SLOTS = [
  { name: 'title', kind: 'text', required: true, hint: '릴리스 이름 한 줄' },
  { name: 'state', kind: 'enum', required: false, options: ['working', 'done'] },
  { name: 'why', kind: 'text', required: false },
  { name: 'items', kind: 'list', required: false, item: [{ name: 'label', kind: 'text', required: true }] },
] as const;
const RECIPE = [
  { type: 'header', text: '{{title}}' },
  { type: 'status', state: '{{state}}' },
  { type: 'text', text: '이유: {{why}}' },
  { type: 'progress', items: '{{items}}' },
];
const TEMPLATE = { name: 'org.release_note', title: { ko: '릴리스 노트', en: '릴리스 노트' }, about: '릴리스 소식', slots: [...SLOTS] as never, blocks: RECIPE };

describe('leaves', () => {
  it('⭐text and chips ↔ the recipe string, both ways', () => {
    expect(stringToLeaf('이유: {{why}}')).toEqual([{ t: '이유: ' }, { v: 'why' }]);
    expect(stringToLeaf('{{ title }} v{{n}}!')).toEqual([{ v: 'title' }, { t: ' v' }, { v: 'n' }, { t: '!' }]);
    expect(leafToString([{ t: '이유: ' }, { v: 'why' }])).toBe('이유: {{why}}');
    expect(leafToString([{ v: 'title' }])).toBe('{{title}}'); // (a whole-leaf variable keeps any value on the server)
    expect(leafToString([])).toBeNull();
    expect(leafToString([{ t: '   ' }])).toBeNull();
  });
  it('an object placeholder ({{x.ref}}) is not for this screen: the string has no leaf', () => {
    expect(stringToLeaf('{{target.ref}}')).toBeNull();
    expect(stringToLeaf('{{target.kind}} x')).toBeNull();
  });
  it('appendVariable: a chip joins the words · a word field takes the chip alone', () => {
    expect(appendVariable([{ t: '이유: ' }], 'why')).toEqual([{ t: '이유: ' }, { v: 'why' }]);
    expect(appendVariable([{ t: 'done' }], 'state', true)).toEqual([{ v: 'state' }]);
  });
});

describe('block specs', () => {
  it('every block of the order has a spec with its own kind, and the fields the server takes', () => {
    expect(new Set(BLOCK_ORDER).size).toBe(BLOCK_ORDER.length);
    for (const k of BLOCK_ORDER) expect(BLOCK_SPECS[k].kind).toBe(k);
    expect(BLOCK_SPECS.header.fields.map((f) => f.key)).toEqual(['text']);
    expect(BLOCK_SPECS.status.fields.map((f) => f.key)).toEqual(['state', 'text']);
    expect(BLOCK_SPECS.divider.fields).toEqual([]);
    expect(BLOCK_SPECS.status.fields[0]!.words).toEqual(['working', 'waiting', 'done', 'blocked', 'failed']);
  });
});

describe('model → recipe', () => {
  it('⭐an empty optional field is left out · an empty required field is "" (the server then names it) · a yes/no is written only when it was set (an explicit false stays)', () => {
    const d = newBlock('details', 'x');
    expect(blockToRecipe(d)).toEqual({ type: 'details', text: '' });
    const filled = { ...d, values: { text: [{ t: '긴 글' }], summary: [{ t: '요약' }], open: true } } as KnownBlock;
    expect(blockToRecipe(filled)).toEqual({ type: 'details', text: '긴 글', summary: '요약', open: true });
    expect(blockToRecipe(newBlock('divider', 'd'))).toEqual({ type: 'divider' });
    expect(blockToRecipe(recipeToBlock({ type: 'details', text: 'a', open: false }, 'o'))).toEqual({ type: 'details', text: 'a', open: false }); // (an explicit false is not turned into «absent»)
    expect(blockToRecipe(recipeToBlock({ type: 'details', text: 'a' }, 'o'))).toEqual({ type: 'details', text: 'a' }); // (and an absent key stays absent)
  });
  it('⭐the whole model round-trips: the recipe a known block gave comes back the same', () => {
    const m = fromTemplate(TEMPLATE, 'release_note');
    expect(m.name).toBe('release_note');
    expect(m.blocks.map((b) => b.kind)).toEqual(['header', 'status', 'text', 'raw']); // (progress has a list field: kept, not edited)
    expect(toDefinition(m).blocks).toEqual(RECIPE);
    expect(toDefinition(m).slots).toEqual(SLOTS);
  });
});

describe('recipe → model: what cannot be edited is kept EXACTLY', () => {
  it.each([
    ['an unknown type', { type: 'map', url: 'x' }],
    ['a key the spec does not know', { type: 'header', text: 'a', extra: 1 }],
    ['a value that is not text', { type: 'text', text: 5 }],
    ['an object placeholder', { type: 'text', text: '{{target.ref}}' }],
    ['a list-field block', { type: 'progress', items: [{ label: 'a', status: 'done' }] }],
  ])('%s → raw · back out unchanged (and a copy, never the same object)', (_n, json) => {
    const b = recipeToBlock(json as Record<string, unknown>, 'r');
    expect(b.kind).toBe('raw');
    const back = blockToRecipe(b);
    expect(back).toEqual(json);
    expect(back).not.toBe(json);
  });
  it('a yes/no that is not a boolean is raw too', () => {
    expect(recipeToBlock({ type: 'details', text: 'a', open: 'yes' }).kind).toBe('raw');
    expect(recipeToBlock({ type: 'details', text: 'a', open: true }).kind).toBe('details');
  });
});

describe('edits return new models', () => {
  const base = fromTemplate(TEMPLATE, 'release_note');
  it('add · move · remove', () => {
    const m1 = addBlock(emptyModel(), 'header');
    expect(m1.blocks).toHaveLength(1);
    const m2 = addBlock(addBlock(m1, 'text'), 'divider');
    const ids = m2.blocks.map((b) => b.id);
    const moved = moveBlock(m2, ids[2]!, -1);
    expect(moved.blocks.map((b) => b.kind)).toEqual(['header', 'divider', 'text']);
    expect(moveBlock(m2, ids[0]!, -1)).toBe(m2); // (the top block cannot go up: the same model)
    expect(moveBlock(m2, ids[2]!, 1)).toBe(m2);
    expect(removeBlock(m2, ids[1]!).blocks.map((b) => b.kind)).toEqual(['header', 'divider']);
    expect(m2.blocks).toHaveLength(3); // (never edited in place)
  });
  it('setField sets one field of a known block and leaves a raw block alone', () => {
    const header = base.blocks[0]!;
    const m = setField(base, header.id, 'text', [{ t: 'v1 ' }, { v: 'title' }]);
    expect(toDefinition(m).blocks[0]).toEqual({ type: 'header', text: 'v1 {{title}}' });
    const raw = base.blocks[3]!;
    expect(setField(base, raw.id, 'items', [])).toEqual(base);
  });
  it('⭐usedVariables counts chips AND the placeholders inside a raw block', () => {
    expect([...usedVariables(base)].sort()).toEqual(['items', 'state', 'title', 'why']);
  });
  it('⭐renameSlot renames the variable, its chips and the placeholders of a raw block', () => {
    const m = renameSlot(base, 'items', 'steps');
    expect(m.slots.map((s) => s.name)).toEqual(['title', 'state', 'why', 'steps']);
    expect(toDefinition(m).blocks[3]).toEqual({ type: 'progress', items: '{{steps}}' });
    const m2 = renameSlot(base, 'why', 'reason');
    expect(toDefinition(m2).blocks[2]).toEqual({ type: 'text', text: '이유: {{reason}}' });
    expect(renameSlot(base, 'why', 'why')).toBe(base);
  });
  it('⭐removeSlot is refused while a block still uses the variable', () => {
    expect(removeSlot(base, 'why')).toEqual({ model: base, blocked: true });
    const free = { ...base, slots: [...base.slots, { name: 'spare', kind: 'text', required: false } as const] } as BuilderModel;
    const out = removeSlot(free, 'spare');
    expect(out.blocked).toBe(false);
    expect(out.model.slots.map((s) => s.name)).not.toContain('spare');
  });
});

describe('checks before saving', () => {
  const ok = { ...fromTemplate(TEMPLATE, 'release_note') };
  it('a sound model has no issue', () => {
    expect(validateModel(ok, { isNew: true })).toEqual([]);
    expect(validateModel(ok, { isNew: false })).toEqual([]);
  });
  it('⭐the name (new only) · the title · at least one block', () => {
    expect(validateModel({ ...ok, name: '' }, { isNew: true }).map((i) => i.code)).toEqual(['nameMissing']);
    expect(validateModel({ ...ok, name: 'Bad Name' }, { isNew: true }).map((i) => i.code)).toEqual(['nameInvalid']);
    expect(validateModel({ ...ok, name: 'Bad Name' }, { isNew: false })).toEqual([]); // (an existing template's name is not edited)
    expect(validateModel({ ...ok, title: '  ' }, { isNew: false }).map((i) => i.code)).toEqual(['titleMissing']);
    expect(validateModel({ ...ok, blocks: [] }, { isNew: false }).map((i) => i.code)).toContain('noBlocks');
  });
  it('⭐an empty required field points at its block (index + field)', () => {
    const m = addBlock(ok, 'next'); // (a `next` block's text is required)
    const issues = validateModel(m, { isNew: false });
    expect(issues).toEqual([{ code: 'fieldEmpty', blockId: m.blocks[4]!.id, blockIndex: 4, field: 'text' }]);
  });
  it('⭐a variable no block uses · a name the server would refuse · a word variable without words', () => {
    const m = { ...ok, slots: [...ok.slots, { name: 'spare', kind: 'text', required: false }, { name: 'Bad', kind: 'text', required: false }, { name: 'next', kind: 'text', required: false }, { name: 'pick', kind: 'enum', required: false }] } as BuilderModel;
    const codes = validateModel(m, { isNew: false }).map((i) => `${i.code}:${i.variable}`);
    expect(codes).toContain('variableUnused:spare');
    expect(codes).toContain('variableNameInvalid:Bad');
    expect(codes).toContain('variableNameInvalid:next'); // (a part every template already has)
    expect(codes).toContain('enumNoOptions:pick');
  });
  it('⭐a chip for a variable that is not in the list is named (the server would refuse the placeholder)', () => {
    const m = setField(ok, ok.blocks[0]!.id, 'text', [{ v: 'ghost' }]);
    expect(validateModel(m, { isNew: false }).filter((i) => i.code === 'variableUnknown')).toEqual([{ code: 'variableUnknown', variable: 'ghost' }]);
  });
  it('a variable name used twice is named', () => {
    const m = { ...ok, slots: [...ok.slots, { name: 'why', kind: 'text', required: false }] } as BuilderModel;
    expect(validateModel(m, { isNew: false }).map((i) => i.code)).toContain('variableNameTaken');
  });
});

describe('the builder key', () => {
  it('⭐a new template and a template NAMED «new» never share a key (the loader starts fresh for each)', () => {
    expect(builderKey(null)).not.toBe(builderKey('new'));
    expect(builderKey('a')).not.toBe(builderKey('b'));
    expect(builderKey('release_note')).toBe(builderKey('release_note'));
  });
});

describe('the server refusal → where it points', () => {
  it('blocks[n] / slots[n] (0-based) are read out; anything else points nowhere', () => {
    expect(refusalBlockIndex('blocks[2]: type \'map\' is not in the vocabulary')).toBe(2);
    expect(refusalBlockIndex('slots[1].kind: kind must be one of …')).toBeNull();
    expect(refusalSlotIndex('slots[1].kind: kind must be one of …')).toBe(1);
    expect(refusalBlockIndex('name: a lowercase word')).toBeNull();
  });
  it('⭐the `blocks[n]: ` head is cut from the text shown (the block is already pointed at) · other heads stay', () => {
    expect(refusalReason("blocks[12]: text is longer than 120 characters")).toBe('text is longer than 120 characters');
    expect(refusalReason('slots[1].kind: kind must be one of')).toBe('slots[1].kind: kind must be one of');
    expect(refusalReason('name: a lowercase word')).toBe('name: a lowercase word');
  });
});
