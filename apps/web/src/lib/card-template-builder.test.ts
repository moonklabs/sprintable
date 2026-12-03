// story 5064 (K4 · W2) — the builder's model: leaves ↔ the recipe's `{{variable}}` strings · a block this screen cannot edit is kept EXACTLY · edits return new models · the checks name the block they are about.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BLOCK_ORDER, BLOCK_SPECS, addBlock, appendVariable, blockToRecipe, emptyModel, fromTemplate, leafToString, moveBlock, newBlock, recipeToBlock, refusalBlockIndex, refusalSlotIndex,
  plainRefusal, insertBlockAt, moveBlockTo, applyDrop, DROP_END, PALETTE_DRAG_PREFIX, convertSlotKind, LIST_SLOT_KINDS, isValidMaxEntries, builderKey, emptyRow, isListValue, moveRow, updateList, withItemKeys, isEditableSlot, BLOCK_SPECS as SPECS, refusalReason, removeBlock, removeSlot, renameSlot, setField, stringToLeaf, toDefinition, usedVariables, validateModel, type BuilderModel, type KnownBlock,
} from './card-template-builder';

const SLOTS = [
  { name: 'title', kind: 'text', required: true, hint: '릴리스 이름 한 줄' },
  { name: 'state', kind: 'enum', required: false, options: ['working', 'done'] },
  { name: 'why', kind: 'text', required: false },
  { name: 'items', kind: 'list', required: false, item: [{ name: 'label', kind: 'text', required: true }], max_entries: 10 },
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
    expect(m.blocks.map((b) => b.kind)).toEqual(['header', 'status', 'text', 'progress']); // (W3a: a progress block is edited — here its list is taken whole from a variable)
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
    ['a block kind this screen does not know (a future one)', { type: 'future_block', x: 1 }],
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
    const withRaw = fromTemplate({ ...TEMPLATE, blocks: [{ type: 'future_block', x: 1 }] } as never, 'release_note');
    expect(withRaw.blocks[0]!.kind).toBe('raw');
    expect(setField(withRaw, withRaw.blocks[0]!.id, 'items', [])).toEqual(withRaw);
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

describe('W3a — the blocks with a list field', () => {
  const PROGRESS_JSON = { type: 'progress', title: '진행', items: [{ label: 'API 정리', status: 'done', percent: 100 }, { label: '{{todo}} 연결', status: 'active', detail: '60%' }] };
  it('⭐a progress block comes in as rows and goes out EXACTLY the same (text · word · number · chips)', () => {
    const b = recipeToBlock(PROGRESS_JSON, 'p');
    expect(b.kind).toBe('progress');
    expect(blockToRecipe(b)).toEqual(PROGRESS_JSON);
  });
  it('⭐a list taken whole from a variable is `{{name}}` on the wire and a variable mode in the model', () => {
    const b = recipeToBlock({ type: 'progress', items: '{{items}}' }, 'p');
    expect(b.kind).toBe('progress');
    expect((b as KnownBlock).values.items).toEqual({ mode: 'var', name: 'items' });
    expect(blockToRecipe(b)).toEqual({ type: 'progress', items: '{{items}}' });
  });
  it.each([
    ['an entry with a key the spec does not know (an item ref)', { type: 'progress', items: [{ label: 'a', status: 'done', ref: { kind: 'story', ref: 'x' } }] }],
    ['a delta on a stat entry', { type: 'stat', items: [{ label: 'a', value: '1', delta: { dir: 'up', text: '+1' } }] }],
    ['a percent that is not a whole number', { type: 'progress', items: [{ label: 'a', status: 'done', percent: 1.5 }] }],
    ['a list that is a literal sentence', { type: 'steps', items: 'a sentence' }],
    ['an object placeholder inside an entry', { type: 'checklist', items: [{ label: '{{x.ref}}', state: 'pass' }] }],
  ])('%s → the whole block stays raw (kept exactly)', (_n, json) => {
    const b = recipeToBlock(json as Record<string, unknown>, 'r');
    expect(b.kind).toBe('raw');
    expect(blockToRecipe(b)).toEqual(json);
  });
  it('every list block has a spec whose entry fields the server takes (words · limits)', () => {
    expect(SPECS.fields.fields[0]!.item!.max).toBe(10);
    expect(SPECS.progress.fields[1]!.item!.fields.map((f) => f.key)).toEqual(['label', 'status', 'detail', 'percent']);
    expect(SPECS.steps.fields[0]!.item!.fields[1]!.words).toEqual(['done', 'active', 'pending', 'failed']);
    expect(SPECS.checklist.fields[0]!.item!.fields[1]!.words).toEqual(['pass', 'fail', 'wait']);
    expect(SPECS.stat.fields[0]!.item!.max).toBe(6);
  });
  it('⭐rows: add · edit · move · remove, each a new model; an empty required entry field is named with its row', () => {
    let m = addBlock(emptyModel(), 'steps');
    const id = m.blocks[0]!.id;
    const item = SPECS.steps.fields[0]!.item!;
    m = updateList(m, id, 'items', (lv) => (lv.mode === 'rows' ? { mode: 'rows', rows: [...lv.rows, emptyRow(item), emptyRow(item)] } : lv));
    m = { ...m, title: 't', name: 'abc' };
    const issues = validateModel(m, { isNew: true });
    expect(issues.filter((i) => i.code === 'rowFieldEmpty').map((i) => `${i.rowIndex}:${i.rowField}`)).toEqual(['0:label', '0:state', '1:label', '1:state']);
    const moved = updateList(m, id, 'items', (lv) => (lv.mode === 'rows' ? { mode: 'rows', rows: moveRow(lv.rows, 1, -1) } : lv));
    expect(isListValue((moved.blocks[0] as KnownBlock).values.items)).toBe(true);
    expect(moveRow([{ a: [] }], 0, -1)).toEqual([{ a: [] }]);
  });
  it('⭐an empty list · a list variable that does not exist or is not a list are named', () => {
    const base = { ...addBlock(emptyModel(), 'checklist'), title: 't', name: 'abc' };
    expect(validateModel(base, { isNew: true }).map((i) => i.code)).toContain('listEmpty');
    const id = base.blocks[0]!.id;
    const ghost = updateList(base, id, 'items', () => ({ mode: 'var', name: 'ghost' }));
    expect(validateModel(ghost, { isNew: true }).map((i) => `${i.code}:${i.variable ?? ''}`)).toContain('listVariableInvalid:ghost');
    const textVar = { ...ghost, slots: [{ name: 'ghost', kind: 'text', required: false } as never] };
    expect(validateModel(textVar, { isNew: true }).map((i) => i.code)).toContain('listVariableInvalid');
    const okVar = { ...ghost, slots: [{ name: 'ghost', kind: 'list', required: false, max_entries: 10, item: [{ name: 'label', kind: 'text', required: true }, { name: 'state', kind: 'enum', required: true, options: ['pass'] }] } as never] };
    expect(validateModel(okVar, { isNew: true })).toEqual([]);
  });
  it('⭐usedVariables / renameSlot reach the list variable and the chips inside entries', () => {
    let m = addBlock(emptyModel(), 'progress');
    const id = m.blocks[0]!.id;
    m = updateList(m, id, 'items', () => ({ mode: 'rows', rows: [{ label: [{ v: 'who' }, { t: ' 일' }], status: [{ t: 'done' }] }] }));
    expect([...usedVariables(m)]).toEqual(['who']);
    const renamed = renameSlot({ ...m, slots: [{ name: 'who', kind: 'text', required: false }] }, 'who', 'owner');
    expect(toDefinition(renamed).blocks[0]).toEqual({ type: 'progress', items: [{ label: '{{owner}} 일', status: 'done' }] });
    const viaVar = updateList(m, id, 'items', () => ({ mode: 'var', name: 'steps' }));
    expect([...usedVariables(viaVar)]).toEqual(['steps']);
    expect(toDefinition(renameSlot({ ...viaVar, slots: [{ name: 'steps', kind: 'list', required: false, item: [] }] }, 'steps', 'todo')).blocks[0]).toEqual({ type: 'progress', items: '{{todo}}' });
  });
  it('list variables: editable when every entry key is a plain kind (text · enum · number · yes/no) · a ref key keeps the variable as it is · keys edit as a list', () => {
    expect(isEditableSlot({ name: 'l', kind: 'list', required: false, item: [{ name: 'a', kind: 'text', required: true }] })).toBe(true);
    expect(isEditableSlot({ name: 'l', kind: 'list', required: false, item: [{ name: 'a', kind: 'ref', required: true }] })).toBe(false);
    expect(isEditableSlot({ name: 'g', kind: 'grid', required: false })).toBe(true);
    expect(isEditableSlot({ name: 'n', kind: 'numbers', required: false })).toBe(true);
    const s = withItemKeys({ name: 'l', kind: 'list', required: false, item: [] }, (k) => [...k, { name: 'a', kind: 'text', required: true }]);
    expect(s.item).toEqual([{ name: 'a', kind: 'text', required: true }]);
  });
  it('a list variable with no entry keys is named', () => {
    const m = { ...emptyModel(), title: 't', name: 'abc', slots: [{ name: 'l', kind: 'list', required: false, max_entries: 10, item: [] } as never], blocks: [{ ...addBlock(emptyModel(), 'text').blocks[0]! }] };
    expect(validateModel(m as BuilderModel, { isNew: true }).map((i) => i.code)).toContain('listNoItemKeys');
  });
});

describe('W3b — the blocks a person answers (choices · actions)', () => {
  const CHOICES = { type: 'choices', question: '어디로 배포할까요?', options: [{ label: '스테이징', value: 'staging', recommended: true }, { label: '운영', value: 'prod', hint: '되돌리기 어려워요' }] };
  const ACTIONS = { type: 'actions', actions: [{ label: '승인', value: 'approve', style: 'primary' }, { label: '거절', value: 'reject', style: 'danger', confirm: '정말 거절할까요?' }] };
  const withRows = (kind: 'choices' | 'actions', rows: Record<string, unknown>[]) => {
    const key = kind === 'choices' ? 'options' : 'actions';
    let m = { ...addBlock(emptyModel(), kind), title: 't', name: 'abc' };
    const b = m.blocks[0]!;
    if (b.kind === 'raw') throw new Error('raw');
    m = fromTemplate({ name: 'org.abc', title: { ko: 't', en: 't' }, about: '', slots: [], blocks: [{ type: kind, ...(kind === 'choices' ? { question: 'q' } : {}), [key]: rows }] } as never, 'abc');
    return m;
  };
  it('⭐both are edited (not raw) and write back exactly what the server stored — including the keys that are absent', () => {
    for (const json of [CHOICES, ACTIONS]) {
      const b = recipeToBlock(json);
      expect(b.kind).toBe(json.type);
      expect(blockToRecipe(b)).toEqual(json);
    }
  });
  it('an entry with a key the spec does not know keeps the block RAW (nothing lost)', () => {
    expect(recipeToBlock({ type: 'actions', actions: [{ label: 'a', value: 'a', icon: 'x' }] }).kind).toBe('raw');
    expect(recipeToBlock({ type: 'choices', question: 'q', options: [{ label: 'a', value: 'a', extra: 1 }, { label: 'b', value: 'b' }] }).kind).toBe('raw');
  });
  it('specs match the server: choices 2..6 · actions 1..4 · one value is one answer · one recommended · one primary', () => {
    expect([SPECS.choices.fields[2]!.item!.min, SPECS.choices.fields[2]!.item!.max]).toEqual([2, 6]);
    expect([SPECS.actions.fields[0]!.item!.min, SPECS.actions.fields[0]!.item!.max]).toEqual([1, 4]);
    expect(SPECS.actions.fields[0]!.item!.fields.find((f) => f.key === 'style')!.words).toEqual(['primary', 'danger']);
    expect(SPECS.choices.group).toBe('decision');
    expect(BLOCK_ORDER).toEqual(expect.arrayContaining(['choices', 'actions']));
  });
  it('⭐a value used twice · a value with spaces at its ends · two recommended · two primary are each named with block, row and field', () => {
    const twice = validateModel(withRows('actions', [{ label: 'a', value: 'x' }, { label: 'b', value: 'x' }]), { isNew: true });
    expect(twice.filter((i) => i.code === 'valueTwice').map((i) => `${i.blockIndex}:${i.rowIndex}:${i.rowField}`)).toEqual(['0:1:value']);
    const spaces = validateModel(withRows('actions', [{ label: 'a', value: ' x' }]), { isNew: true });
    expect(spaces.filter((i) => i.code === 'valueSpaces').map((i) => i.rowIndex)).toEqual([0]);
    const rec = validateModel(withRows('choices', [{ label: 'a', value: 'a', recommended: true }, { label: 'b', value: 'b', recommended: true }]), { isNew: true });
    expect(rec.filter((i) => i.code === 'onlyOne').map((i) => `${i.rowIndex}:${i.rowField}`)).toEqual(['1:recommended']); // (the second one is too many — named with its row)
    const prim = validateModel(withRows('actions', [{ label: 'a', value: 'a', style: 'primary' }, { label: 'b', value: 'b', style: 'primary' }]), { isNew: true });
    expect(prim.filter((i) => i.code === 'onlyOne').map((i) => `${i.rowIndex}:${i.rowField}`)).toEqual(['1:style']);
  });
  it('⭐the value problems are shown even while the number of answers is out of range (both at once)', () => {
    const one = validateModel(withRows('choices', [{ label: 'a', value: ' yes' }]), { isNew: true });
    expect(one.map((i) => i.code).sort()).toEqual(['listEmpty', 'valueSpaces']);
    const seven = validateModel(withRows('choices', Array.from({ length: 7 }, (_, k) => ({ label: `l${k}`, value: k < 2 ? 'dup' : `v${k}` }))), { isNew: true });
    expect(seven.map((i) => i.code).sort()).toEqual(['listTooLong', 'valueTwice']);
  });
  it('a good block passes · explicit false recommended counts as none · a variable value is not judged', () => {
    expect(validateModel(withRows('choices', [{ label: 'a', value: 'a', recommended: false }, { label: 'b', value: 'b', recommended: true }]), { isNew: true })).toEqual([]);
    const m = withRows('actions', [{ label: 'a', value: '{{v}}' }, { label: 'b', value: '{{v}}' }]);
    expect(validateModel({ ...m, slots: [{ name: 'v', kind: 'text', required: true }] }, { isNew: true }).some((i) => i.code === 'valueTwice')).toBe(false);
  });
});

describe('W3b — the linked item (ref) block and the ref variable', () => {
  const REF = { type: 'ref', kind: '{{target.kind}}', ref: '{{target.ref}}' };
  it('⭐one ref variable fills both keys: edited, and written back as `{{x.kind}}` + `{{x.ref}}`', () => {
    const b = recipeToBlock(REF);
    expect(b.kind).toBe('ref');
    expect((b as { values: Record<string, unknown> }).values.target).toBe('target');
    expect(blockToRecipe(b)).toEqual(REF);
  });
  it('⭐a fixed kind / id, two different variables, or an extra key keeps the block RAW (nothing lost)', () => {
    for (const json of [{ type: 'ref', kind: 'story', ref: '11111111-1111-4111-8111-111111111111' }, { type: 'ref', kind: '{{a.kind}}', ref: '{{b.ref}}' }, { ...REF, extra: 1 }, { type: 'ref', kind: '{{a.kind}}', ref: '{{a.kind}}' }]) {
      const b = recipeToBlock(json);
      expect(b.kind).toBe('raw');
      expect(blockToRecipe(b)).toEqual(json);
    }
  });
  it('the variable it points at counts as used · rename reaches it · a ref variable is editable', () => {
    const m = fromTemplate({ name: 'org.abc', title: { ko: 't', en: 't' }, about: '', slots: [{ name: 'target', kind: 'ref', required: true }], blocks: [REF] } as never, 'abc');
    expect([...usedVariables(m)]).toEqual(['target']);
    const r = renameSlot(m, 'target', 'linked');
    expect(toDefinition(r).blocks[0]).toEqual({ type: 'ref', kind: '{{linked.kind}}', ref: '{{linked.ref}}' });
    expect(toDefinition(r).slots[0]).toMatchObject({ name: 'linked', kind: 'ref' });
    expect(isEditableSlot({ name: 'x', kind: 'ref', required: true })).toBe(true);
  });
  it('⭐no variable chosen · a variable that is not a ref · a missing variable are each named', () => {
    const base = { ...addBlock(emptyModel(), 'ref'), title: 't', name: 'abc' };
    expect(validateModel(base, { isNew: true }).map((i) => i.code)).toEqual(['fieldEmpty']);
    const id = base.blocks[0]!.id;
    const text = { ...setField(base, id, 'target', 'why' as never), slots: [{ name: 'why', kind: 'text', required: true } as never] };
    expect(validateModel(text, { isNew: true }).filter((i) => i.code === 'targetInvalid').map((i) => i.variable)).toEqual(['why']);
    const good = { ...setField(base, id, 'target', 'target' as never), slots: [{ name: 'target', kind: 'ref', required: true } as never] };
    expect(validateModel(good, { isNew: true })).toEqual([]);
    expect(BLOCK_ORDER).toContain('ref');
  });
});

describe('K4 fix — the variable shapes the builder writes are the ones the SERVER takes (contracts/card-template-slot-shapes.json)', () => {
  // the same file the backend test feeds to the server's own parser (slot_from_json) — the web tests stub the server, so this is the only tie
  const SHAPES = JSON.parse(readFileSync(join(__dirname, '../../../../contracts/card-template-slot-shapes.json'), 'utf8')) as { slots: Record<string, unknown>[]; itemKeys: Record<string, unknown>[]; refused: { why: string; slot: Record<string, unknown> }[] };
  const fresh = (name: string) => ({ name, kind: 'text' as const, required: false });
  it('⭐every kind the server has is converted to exactly the shape in the file (a list-like kind gets max_entries 10)', () => {
    expect(SHAPES.slots.map((x) => x.kind)).toEqual(['text', 'enum', 'list', 'ref', 'int', 'bool', 'strings', 'grid', 'numbers']);
    for (const shape of SHAPES.slots) expect(convertSlotKind(fresh('v'), shape.kind as never)).toEqual(shape);
  });
  it('the entry keys the screen offers are converted to exactly the shapes in the file', () => {
    for (const shape of SHAPES.itemKeys) expect(convertSlotKind(fresh('k'), shape.kind as never)).toEqual(shape);
  });
  it('⭐a list-like variable without a valid max_entries is refused before saving (what the server would answer with 422) — and each shape the server refuses is flagged', () => {
    const base = { ...addBlock(emptyModel(), 'header'), title: 't', name: 'abc' };
    for (const c of SHAPES.refused) {
      const m = { ...base, slots: [c.slot as never] };
      expect(validateModel(m, { isNew: true }).some((i) => i.code === 'maxEntriesInvalid' && i.variable === 'v'), c.why).toBe(true);
    }
    expect(LIST_SLOT_KINDS).toEqual(['list', 'strings', 'grid', 'numbers']);
    expect([0, 31, 1.5, undefined, '10'].map(isValidMaxEntries)).toEqual([false, false, false, false, false]);
    expect([1, 10, 30].map(isValidMaxEntries)).toEqual([true, true, true]);
  });
  it('converting between list-like kinds keeps a valid max_entries · a plain kind drops it', () => {
    const list = { ...fresh('v'), kind: 'list' as const, max_entries: 25 };
    expect(convertSlotKind(list, 'strings').max_entries).toBe(25);
    expect(convertSlotKind(list, 'text')).toEqual({ name: 'v', kind: 'text', required: false });
    expect(convertSlotKind({ ...list, max_entries: 99 }, 'grid').max_entries).toBe(10);
  });
});

describe('W3b — the table block (a plain list of column names · a grid of rows)', () => {
  const TYPED = { type: 'table', columns: ['이름', '상태'], rows: [['API', '완료'], ['화면', '진행 중']] };
  const VARS = { type: 'table', columns: '{{cols}}', rows: '{{body}}' };
  const modelOf = (json: Record<string, unknown>, slots: unknown[] = []) => ({ ...fromTemplate({ name: 'org.abc', title: { ko: 't', en: 't' }, about: '', slots, blocks: [json] } as never, 'abc'), title: 't' });
  it('⭐typed columns and rows are edited (not raw) and written back exactly · the two variable forms too', () => {
    for (const json of [TYPED, VARS, { type: 'table', columns: '{{cols}}', rows: [] }, { type: 'table', columns: ['a'], rows: [] }]) {
      const b = recipeToBlock(json);
      expect(b.kind).toBe('table');
      expect(blockToRecipe(b)).toEqual(json);
    }
  });
  it('⭐anything the builder cannot show keeps the block RAW (a non-text cell · an object placeholder · an extra key · a table that is not a whole variable · a row that is not as wide as the columns)', () => {
    for (const json of [{ ...TYPED, extra: 1 }, { type: 'table', columns: ['a'], rows: [[1]] }, { type: 'table', columns: ['a'], rows: [['{{t.ref}}']] }, { type: 'table', columns: ['a'], rows: 'not a variable' }, { type: 'table', columns: [1], rows: [] }, { type: 'table', columns: ['a', 'b'], rows: [['x']] }, { type: 'table', columns: ['a'], rows: [['x', 'y']] }]) {
      const b = recipeToBlock(json as never);
      expect(b.kind).toBe('raw');
      expect(blockToRecipe(b)).toEqual(json);
    }
  });
  it('the variables a table uses count as used · a rename reaches columns · rows and the chips inside cells', () => {
    const json = { type: 'table', columns: '{{cols}}', rows: '{{body}}' };
    expect([...usedVariables(modelOf(json))].sort()).toEqual(['body', 'cols']);
    const r = renameSlot(modelOf(json, [{ name: 'cols', kind: 'strings', required: true, max_entries: 6 }, { name: 'body', kind: 'grid', required: true, max_entries: 20 }]), 'body', 'lines');
    expect(toDefinition(r).blocks[0]).toEqual({ type: 'table', columns: '{{cols}}', rows: '{{lines}}' });
    const cell = modelOf({ type: 'table', columns: ['a'], rows: [['{{who}}']] }, [{ name: 'who', kind: 'text', required: true }]);
    expect([...usedVariables(cell)]).toEqual(['who']);
    expect(toDefinition(renameSlot(cell, 'who', 'owner')).blocks[0]).toEqual({ type: 'table', columns: ['a'], rows: [['{{owner}}']] });
  });
  it('⭐changing the columns resizes every typed row (a new column starts empty · a dropped column takes its cells with it)', () => {
    let m = modelOf(TYPED);
    const id = m.blocks[0]!.id;
    m = setField(m, id, 'columns', { mode: 'items', items: [stringToLeaf('이름')!, stringToLeaf('상태')!, stringToLeaf('담당')!] });
    expect((toDefinition(m).blocks[0] as { rows: string[][] }).rows).toEqual([['API', '완료', ''], ['화면', '진행 중', '']]);
    m = setField(m, id, 'columns', { mode: 'items', items: [stringToLeaf('이름')!] });
    expect((toDefinition(m).blocks[0] as { rows: string[][] }).rows).toEqual([['API'], ['화면']]);
  });
  it('⭐checks: no column · an empty column · too many columns or rows · a wrong variable · typed rows under columns from a variable — each named; zero rows is fine', () => {
    const codes = (json: Record<string, unknown>, slots: unknown[] = []) => validateModel(modelOf(json, slots), { isNew: false }).filter((i) => !['variableUnused'].includes(i.code)).map((i) => `${i.code}${i.rowIndex !== undefined ? ':' + i.rowIndex : ''}`);
    expect(codes({ type: 'table', columns: [], rows: [] })).toEqual(['listEmpty']);
    expect(codes({ type: 'table', columns: ['a', '', 'c'], rows: [] })).toEqual(['stringEmpty:1']);
    expect(codes({ type: 'table', columns: ['1', '2', '3', '4', '5', '6', '7'], rows: [] })).toEqual(['listTooLong']);
    expect(codes({ type: 'table', columns: ['a'], rows: Array.from({ length: 21 }, () => ['x']) })).toEqual(['listTooLong']);
    expect(codes({ type: 'table', columns: ['a'], rows: [] })).toEqual([]);
    expect(codes({ type: 'table', columns: '{{cols}}', rows: '{{body}}' }, [{ name: 'cols', kind: 'text', required: true }, { name: 'body', kind: 'grid', required: true, max_entries: 5 }])).toEqual(['listVariableInvalid']);
    expect(codes({ type: 'table', columns: '{{cols}}', rows: [['x']] }, [{ name: 'cols', kind: 'strings', required: true, max_entries: 5 }])).toEqual(['gridNeedsColumns']);
    expect(codes({ type: 'table', columns: '{{cols}}', rows: '{{body}}' }, [{ name: 'cols', kind: 'strings', required: true, max_entries: 5 }, { name: 'body', kind: 'grid', required: true, max_entries: 5 }])).toEqual([]);
  });
});

describe('W3b — the chart block (a look · typed labels · 1..4 series of one number per label)', () => {
  const TYPED = { type: 'chart', kind: 'bar', labels: ['1월', '2월', '3월'], series: [{ name: '신규', points: [3, 5, 8] }, { name: '이탈', points: [1, 0, 2.5] }] };
  const modelOf = (json: Record<string, unknown>, slots: unknown[] = []) => ({ ...fromTemplate({ name: 'org.abc', title: { ko: 't', en: 't' }, about: '', slots, blocks: [json] } as never, 'abc'), title: 't' });
  it('⭐typed labels and points · the variable forms · labels and points from variables — edited (not raw) and written back exactly', () => {
    for (const json of [TYPED, { type: 'chart', kind: 'line', labels: '{{l}}', series: [{ name: 's', points: '{{p}}' }] }, { type: 'chart', kind: 'line', labels: ['a', 'b'], series: [{ name: 's', points: '{{p}}' }] }]) {
      const b = recipeToBlock(json);
      expect(b.kind).toBe('chart');
      expect(blockToRecipe(b)).toEqual(json);
    }
  });
  it('⭐anything not shown exactly keeps the block RAW — an extra key · a non-number point · a different number of points than labels · points that are not a whole variable · a series entry with an extra key', () => {
    for (const json of [{ ...TYPED, extra: 1 }, { type: 'chart', kind: 'bar', labels: ['a'], series: [{ name: 's', points: ['x'] }] }, { type: 'chart', kind: 'bar', labels: ['a', 'b'], series: [{ name: 's', points: [1] }] }, { type: 'chart', kind: 'bar', labels: ['a'], series: [{ name: 's', points: 'not a variable' }] }, { type: 'chart', kind: 'bar', labels: ['a'], series: [{ name: 's', points: [1], color: 'red' }] }, { type: 'chart', kind: 'bar', labels: ['a'], series: [{ name: 's', points: [Number.NaN] }] }]) {
      const b = recipeToBlock(json as never);
      expect(b.kind, JSON.stringify(json)).toBe('raw');
    }
  });
  it('the variables a chart uses count as used · a rename reaches labels, points and the chips in series names', () => {
    const json = { type: 'chart', kind: 'bar', labels: '{{l}}', series: [{ name: '{{who}}', points: '{{p}}' }] };
    const m = modelOf(json, [{ name: 'l', kind: 'strings', required: true, max_entries: 6 }, { name: 'p', kind: 'numbers', required: true, max_entries: 6 }, { name: 'who', kind: 'text', required: true }]);
    expect([...usedVariables(m)].sort()).toEqual(['l', 'p', 'who']);
    const r = renameSlot(renameSlot(m, 'p', 'nums'), 'who', 'owner');
    expect(toDefinition(r).blocks[0]).toEqual({ type: 'chart', kind: 'bar', labels: '{{l}}', series: [{ name: '{{owner}}', points: '{{nums}}' }] });
  });
  it('⭐changing the labels resizes every series\' typed points (a new label starts empty · a dropped label takes its points)', () => {
    let m = modelOf(TYPED);
    const id = m.blocks[0]!.id;
    m = setField(m, id, 'labels', { mode: 'items', items: [stringToLeaf('1월')!, stringToLeaf('2월')!, stringToLeaf('3월')!, stringToLeaf('4월')!] });
    expect((toDefinition(m).blocks[0] as { series: { points: (number | null)[] }[] }).series.map((s) => s.points)).toEqual([[3, 5, 8, null], [1, 0, 2.5, null]]);
    m = setField(m, id, 'labels', { mode: 'items', items: [stringToLeaf('1월')!] });
    expect((toDefinition(m).blocks[0] as { series: { points: number[] }[] }).series.map((s) => s.points)).toEqual([[3], [1]]);
  });
  it('⭐a model edited by hand whose typed points are not as many as the typed labels is named (the server refuses any other count) — fewer or more', () => {
    const m0 = modelOf({ type: 'chart', kind: 'bar', labels: ['a', 'b'], series: [{ name: 's', points: [1, 2] }] });
    const id = m0.blocks[0]!.id;
    for (const items of [[1], [1, 2, 3]]) {
      const m = updateList(m0, id, 'series', (lv) => (lv.mode === 'rows' ? { mode: 'rows', rows: lv.rows.map((r) => ({ ...r, points: { mode: 'items' as const, items } })) } : lv));
      expect(validateModel(m, { isNew: false }).map((i) => `${i.code}:${i.rowIndex}`), JSON.stringify(items)).toEqual(['pointInvalid:0']);
    }
  });
  it('a new series starts with one empty point per label', () => {
    const item = SPECS.chart.fields[2]!.item!;
    expect(emptyRow(item, 3).points).toEqual({ mode: 'items', items: [undefined, undefined, undefined] });
    expect(emptyRow(item).points).toEqual({ mode: 'items', items: [] });
  });
  it('⭐checks: an empty or negative point · labels from a variable under typed points · a wrong variable for the points · no series · too many series · each named with block and series', () => {
    const codes = (json: Record<string, unknown>, slots: unknown[] = []) => validateModel(modelOf(json, slots), { isNew: false }).filter((i) => i.code !== 'variableUnused').map((i) => `${i.code}${i.rowIndex !== undefined ? ':' + i.rowIndex : ''}`);
    expect(codes(TYPED)).toEqual([]);
    expect(codes({ type: 'chart', kind: 'bar', labels: ['a', 'b'], series: [{ name: 's', points: [1, 2] }, { name: 't', points: [3, -1] }] })).toEqual(['pointInvalid:1']);
    expect(codes({ type: 'chart', kind: 'bar', labels: '{{l}}', series: [{ name: 's', points: [1] }] }, [{ name: 'l', kind: 'strings', required: true, max_entries: 6 }])).toEqual(['pointsNeedLabels:0']);
    expect(codes({ type: 'chart', kind: 'bar', labels: ['a'], series: [{ name: 's', points: '{{p}}' }] }, [{ name: 'p', kind: 'text', required: true }])).toEqual(['listVariableInvalid:0']);
    expect(codes({ type: 'chart', kind: 'bar', labels: ['a'], series: [] })).toEqual(['listEmpty']);
    expect(codes({ type: 'chart', kind: 'bar', labels: ['a'], series: Array.from({ length: 5 }, (_, i) => ({ name: `s${i}`, points: [1] })) })).toEqual(['listTooLong']);
    expect(codes({ type: 'chart', kind: 'bar', labels: ['a'], series: [{ name: '', points: [1] }] })).toEqual(['rowFieldEmpty:0']);
  });
});

describe('W3c — the server\'s refusals in the builder\'s own words (plainRefusal)', () => {
  const m = (blocks: Record<string, unknown>[], slots: unknown[] = []) => fromTemplate({ name: 'org.abc', title: { ko: 't', en: 't' }, about: '', slots, blocks } as never, 'abc');
  const model = m([{ type: 'header', text: '{{title}}' }, { type: 'chart', kind: 'bar', labels: ['a', 'b'], series: [{ name: 's', points: [1, 2] }] }, { type: 'fields', fields: [{ label: 'x', value: 'y' }] }, { type: 'table', columns: ['a'], rows: [['x']] }], [{ name: 'title', kind: 'text', required: true }]);
  const keys = (d: string) => { const r = plainRefusal(model, d); return r ? `${r.code}|${r.field?.top?.key ?? ''}${r.field?.sub ? '.' + r.field.sub.key : ''}${r.field?.n ? '#' + r.field.n : ''}${r.field?.m ? ':' + r.field.m : ''}|${JSON.stringify(r.params)}` : null; };
  it('⭐the length limits name the FIELD from the block\'s own spec — a header text · a series name · a label in a list · a table cell', () => {
    expect(keys('blocks[0]: text is longer than 120 characters')).toBe('tooLong|text|{"max":120}');
    // the SAVE check's own shape: it spreads the recipe twice and names which spread broke
    expect(keys('blocks[0]: text is longer than 120 characters (with every slot filled)')).toBe('tooLong|text|{"max":120}');
    expect(keys('blocks[1]: series[0].name is longer than 24 characters (with only the required slots filled)')).toBe('tooLong|series.name#1|{"max":24}');
    expect(keys('blocks[3]: rows[0] must be a list of exactly 3 cells (with every slot filled)')).toBe('rowWidth||{"row":1,"cols":3}');
    expect(keys('blocks[1]: series[1].points must be a list of exactly 3 numbers (with every slot filled)')).toBe('pointsCount||{"row":2,"count":3}');
    expect(keys('blocks: nothing is left to draw with only the required slots filled — make a slot required or add a block without a placeholder')).toBe('nothingLeft||{}');
    expect(keys('blocks[1]: series[0].name is longer than 24 characters')).toBe('tooLong|series.name#1|{"max":24}');
    expect(keys('blocks[1]: labels[1] is longer than 20 characters')).toBe('tooLong|labels#2|{"max":20}');
    expect(keys('blocks[2]: fields[0].label is longer than 40 characters')).toBe('tooLong|fields.label#1|{"max":40}');
    expect(keys('blocks[3]: rows[2][1] is longer than 120 characters')).toBe('tooLong|rows#3:2|{"max":120}');
  });
  it('the list and word rules · the width and count rules · the answer rules', () => {
    expect(keys('blocks[1]: labels must be a non-empty list')).toBe('emptyList|labels|{}');
    expect(keys('blocks[1]: labels has more than 12 entries')).toBe('tooMany|labels|{"max":12}');
    expect(keys('blocks[2]: fields has more than 10 pairs')).toBe('tooMany|fields|{"max":10}');
    expect(keys("blocks[1]: kind must be one of ['bar', 'line']")).toBe('oneOf|kind|{}');
    expect(keys('blocks[3]: rows[0] must be a list of exactly 3 cells')).toBe('rowWidth||{"row":1,"cols":3}');
    expect(keys('blocks[1]: series[1].points must be a list of exactly 3 numbers')).toBe('pointsCount||{"row":2,"count":3}');
    expect(keys('blocks[1]: series[0].points[2] must be a finite number, 0 or more')).toBe('pointValue||{"row":1,"point":3}');
    expect(keys("blocks[0]: options[1].value 'a' is used twice")).toBe('valueTwice||{"row":2}');
    expect(keys('blocks[0]: at most one option may be recommended')).toBe('oneRecommended||{}');
    expect(keys('blocks[0]: at most one action may be primary')).toBe('onePrimary||{}');
    expect(keys('blocks[0]: options must be a list of 2..6 entries')).toBe('listSize||{"min":2,"max":6}');
  });
  it('the template\'s own rules: a variable the blocks do not use · a name the server refuses · one a form already has · a sample the variable\'s own limit forbids', () => {
    expect(keys('slots.p: is not used by any block')).toBe('varUnused||{"name":"p"}');
    expect(keys('slots[0].name: name must be a lowercase word (a-z, 0-9, _) of at most 32 characters')).toBe('varName||{}');
    expect(keys("slots[0].name: 'next' is a part every form already has — pick another name")).toBe('varReserved||{"name":"next"}');
    expect(keys('slots: a slot name is used twice')).toBe('varTwice||{}');
    expect(keys('slots.p: a sample value does not fit its slot (values.p: has more than 5 entries)')).toBe('sampleLimit||{"name":"p"}');
    expect(keys('blocks: nothing is left to draw with only the required slots filled — make a slot required or add a block without a placeholder')).toBe('nothingLeft||{}');
  });
  it('⭐a sentence this table does not know → null (the screen shows the server\'s own text, as before)', () => {
    expect(plainRefusal(model, 'blocks[0]: something the server says that is new')).toBeNull();
    expect(plainRefusal(model, 'the form \'org.x\' already exists')).toBeNull();
  });
});

describe('W3c — blocks put in / taken to a place · what a drop does', () => {
  const three = () => ({ ...emptyModel(), blocks: [newBlock('header', 'a'), newBlock('text', 'b'), newBlock('context', 'c')] });
  const ids = (m: { blocks: { id: string }[] }) => m.blocks.map((b) => b.id).join('');
  it('insertBlockAt puts a block at a place (clamped) · moveBlockTo takes one to a place (clamped · unknown id = same model)', () => {
    expect(ids(insertBlockAt(three(), newBlock('stat', 'x'), 1))).toBe('axbc');
    expect(ids(insertBlockAt(three(), newBlock('stat', 'x'), 99))).toBe('abcx');
    expect(ids(insertBlockAt(three(), newBlock('stat', 'x'), -5))).toBe('xabc');
    expect(ids(moveBlockTo(three(), 'a', 2))).toBe('bca');
    expect(ids(moveBlockTo(three(), 'c', 0))).toBe('cab');
    expect(ids(moveBlockTo(three(), 'a', 99))).toBe('bca');
    const m = three();
    expect(moveBlockTo(m, 'zz', 1)).toBe(m);
    expect(moveBlockTo(m, 'b', 1)).toBe(m);
  });
  it('⭐a block dropped over a block takes that block\'s place (down and up) · over the strip = last · over nothing / itself / an unknown id = nothing', () => {
    expect(ids(applyDrop(three(), 'a', 'c'))).toBe('bca'); // dragged down onto the last
    expect(ids(applyDrop(three(), 'c', 'a'))).toBe('cab'); // dragged up onto the first
    expect(ids(applyDrop(three(), 'a', 'b'))).toBe('bac');
    expect(ids(applyDrop(three(), 'a', DROP_END))).toBe('bca');
    const m = three();
    expect(applyDrop(m, 'a', null)).toBe(m);
    expect(applyDrop(m, 'a', 'a')).toBe(m);
    expect(applyDrop(m, 'a', 'nope')).toBe(m);
    expect(applyDrop(m, 'nope', 'b')).toBe(m);
  });
  it('⭐a palette item dropped over a block = a NEW block in front of it · over the strip = last · a kind that does not exist = nothing', () => {
    const over = applyDrop(three(), `${PALETTE_DRAG_PREFIX}stat`, 'b');
    expect(over.blocks).toHaveLength(4);
    expect(over.blocks[1]!.kind).toBe('stat');
    expect(ids({ blocks: [over.blocks[0]!, over.blocks[2]!, over.blocks[3]!] })).toBe('abc');
    const last = applyDrop(three(), `${PALETTE_DRAG_PREFIX}divider`, DROP_END);
    expect(last.blocks[3]!.kind).toBe('divider');
    const m = three();
    expect(applyDrop(m, `${PALETTE_DRAG_PREFIX}__proto__`, 'b')).toBe(m);
    expect(applyDrop(m, `${PALETTE_DRAG_PREFIX}nonsense`, 'b')).toBe(m);
  });
});

