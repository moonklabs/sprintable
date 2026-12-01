// story 5064 (K4 · W2) — the BUILDER's model: what an organisation admin edits on the screen, and the two ways across to what the server stores (`slots` + a recipe of K1 blocks whose string leaves may hold `{{variable}}`).
// Pure functions only (no React, no network) — the screen is a thin skin over this; the tests pin it.
//
// One block = one `BLOCK_SPECS` entry (its fields: text · word · yes/no). A block this screen cannot edit yet (a list-field block, one saved another way) is carried as a `raw` block: shown, kept, serialized back EXACTLY — editing around it never erases it.
import type { IconName } from '@/components/ds/icon';
import type { CardTemplate, CardTemplateSlot, SlotKind } from '@/lib/card-templates';

// ── leaves: text with variable chips ────────────────────────────────────────────────────────────────────────────────────────────────────
/** a piece of a text field: plain words or a variable chip (`{{name}}` on the wire) */
export type Part = { t: string } | { v: string };
export type Leaf = Part[];

/** the server's placeholder (PLACEHOLDER in org_chat_presets.py): `{{name}}` or `{{name.kind}}` / `{{name.ref}}` */
const PLACEHOLDER = /\{\{\s*([a-z][a-z0-9_]*)(?:\.([a-z]+))?\s*\}\}/g;

export const isVar = (p: Part): p is { v: string } => 'v' in p;

/** the leaf → the string the recipe carries; `null` when the leaf is empty (nothing typed · no chip) */
export function leafToString(leaf: Leaf): string | null {
  const s = leaf.map((p) => (isVar(p) ? `{{${p.v}}}` : p.t)).join('');
  return s.trim() === '' ? null : s;
}

/** the string of the recipe → the leaf; `null` when it has a placeholder with a suffix (`{{x.ref}}` — an object slot, not for this screen yet) */
export function stringToLeaf(s: string): Leaf | null {
  const out: Leaf = [];
  let last = 0;
  for (const m of s.matchAll(PLACEHOLDER)) {
    if (m[2] !== undefined) return null;
    if (m.index! > last) out.push({ t: s.slice(last, m.index) });
    out.push({ v: m[1]! });
    last = m.index! + m[0].length;
  }
  if (last < s.length) out.push({ t: s.slice(last) });
  return mergeText(out);
}

/** neighbouring plain pieces are one piece (typing never splits a word into parts) */
export function mergeText(leaf: Leaf): Leaf {
  const out: Leaf = [];
  for (const p of leaf) {
    const prev = out[out.length - 1];
    if (!isVar(p) && prev && !isVar(prev)) out[out.length - 1] = { t: prev.t + p.t };
    else if (isVar(p) || p.t !== '') out.push(p);
  }
  return out;
}

export const leafVariables = (leaf: Leaf): string[] => leaf.filter(isVar).map((p) => p.v);

// ── block specs ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** `object`: a whole OBJECT variable (a `ref` one — a story · a doc · …) taken for two keys at once: `{{name.kind}}` and `{{name.ref}}` */
export type FieldKind = 'text' | 'word' | 'yesno' | 'int' | 'list' | 'object' | 'strings' | 'grid' | 'numbers';
export interface FieldSpec {
  key: string;
  /** the words for the field's name (an i18n key under `cardTemplates`) */
  labelKey: string;
  kind: FieldKind;
  required: boolean;
  /** the longest the server takes */
  max?: number;
  /** a word field: the words the server takes */
  words?: readonly string[];
  /** a number field: the range the server takes */
  range?: readonly [number, number];
  /** a list field: what one entry has (the server's item shape) and how many entries it takes */
  item?: ItemSpec;
  /** a `strings` field (a plain list of short texts — a table's column names): how many it takes and how long each may be */
  strings?: { min: number; max: number; itemMax: number };
  /** a `grid` field (rows of cells — a table's body): the most rows, the longest cell, and the `strings` field whose length every row must have */
  grid?: { max: number; cellMax: number; columnsKey: string };
}
/** one entry of a list field: its fields (text · word · yes/no · number — never a list inside a list) and the number of entries */
export interface ItemSpec {
  fields: readonly FieldSpec[]; min: number; max: number;
  /** the key whose (fixed) values must differ between entries · and the key whose `is` value at most ONE entry may have (the server's rules for a person's answer: one value is one answer · one recommended · one primary) */
  uniqueKey?: string;
  atMostOne?: { key: string; is: true | string };
}
export type BlockKind = 'header' | 'text' | 'context' | 'code' | 'details' | 'divider' | 'status' | 'next' | 'fields' | 'stat' | 'progress' | 'steps' | 'checklist' | 'choices' | 'actions' | 'ref' | 'table' | 'chart';
export interface BlockSpec {
  kind: BlockKind;
  group: 'text' | 'info' | 'progress' | 'decision';
  icon: IconName;
  labelKey: string;
  hintKey: string;
  fields: readonly FieldSpec[];
}

/** the words of the blocks (chat_blocks.py: STATE_WORDS · PROGRESS_STATUSES · STEP_STATES · CHECK_STATES) */
export const STATE_WORDS = ['working', 'waiting', 'done', 'blocked', 'failed'] as const;
export const PROGRESS_WORDS = ['pending', 'active', 'done', 'blocked'] as const;
export const STEP_WORDS = ['done', 'active', 'pending', 'failed'] as const;
export const CHECK_WORDS = ['pass', 'fail', 'wait'] as const;
export const ACTION_WORDS = ['primary', 'danger'] as const;
export const CHART_WORDS = ['bar', 'line'] as const;

export const BLOCK_SPECS: Record<BlockKind, BlockSpec> = {
  header: { kind: 'header', group: 'text', icon: 'title', labelKey: 'blockHeader', hintKey: 'blockHeaderHint', fields: [{ key: 'text', labelKey: 'fieldTitle', kind: 'text', required: true, max: 120 }] },
  text: { kind: 'text', group: 'text', icon: 'description', labelKey: 'blockText', hintKey: 'blockTextHint', fields: [{ key: 'text', labelKey: 'fieldText', kind: 'text', required: true, max: 2000 }] },
  context: { kind: 'context', group: 'text', icon: 'format_quote', labelKey: 'blockContext', hintKey: 'blockContextHint', fields: [{ key: 'text', labelKey: 'fieldText', kind: 'text', required: true, max: 200 }] },
  code: { kind: 'code', group: 'text', icon: 'code', labelKey: 'blockCode', hintKey: 'blockCodeHint', fields: [{ key: 'text', labelKey: 'fieldCode', kind: 'text', required: true, max: 2000 }, { key: 'title', labelKey: 'fieldCodeTitle', kind: 'text', required: false, max: 40 }] },
  details: { kind: 'details', group: 'text', icon: 'unfold_more', labelKey: 'blockDetails', hintKey: 'blockDetailsHint', fields: [{ key: 'text', labelKey: 'fieldText', kind: 'text', required: true, max: 2000 }, { key: 'summary', labelKey: 'fieldSummary', kind: 'text', required: false, max: 80 }, { key: 'open', labelKey: 'fieldOpen', kind: 'yesno', required: false }] },
  divider: { kind: 'divider', group: 'info', icon: 'remove', labelKey: 'blockDivider', hintKey: 'blockDividerHint', fields: [] },
  status: { kind: 'status', group: 'progress', icon: 'tune', labelKey: 'blockStatus', hintKey: 'blockStatusHint', fields: [{ key: 'state', labelKey: 'fieldState', kind: 'word', required: true, words: STATE_WORDS }, { key: 'text', labelKey: 'fieldStatusText', kind: 'text', required: false, max: 80 }] },
  next: { kind: 'next', group: 'progress', icon: 'arrow_forward', labelKey: 'blockNext', hintKey: 'blockNextHint', fields: [{ key: 'text', labelKey: 'fieldNextText', kind: 'text', required: true, max: 160 }, { key: 'who', labelKey: 'fieldNextWho', kind: 'text', required: false, max: 40 }] },
  // ── the blocks with a LIST field (W3a): the entries are typed in rows, or taken whole from a list variable ──
  fields: { kind: 'fields', group: 'info', icon: 'view_list', labelKey: 'blockFields', hintKey: 'blockFieldsHint', fields: [{ key: 'fields', labelKey: 'fieldPairs', kind: 'list', required: true, item: { min: 1, max: 10, fields: [
    { key: 'label', labelKey: 'itemLabel', kind: 'text', required: true, max: 40 }, { key: 'value', labelKey: 'itemValue', kind: 'text', required: true, max: 200 }, { key: 'strike', labelKey: 'itemStrike', kind: 'yesno', required: false }] } }] },
  stat: { kind: 'stat', group: 'info', icon: 'bar_chart', labelKey: 'blockStat', hintKey: 'blockStatHint', fields: [{ key: 'items', labelKey: 'fieldStats', kind: 'list', required: true, item: { min: 1, max: 6, fields: [
    { key: 'label', labelKey: 'itemLabel', kind: 'text', required: true, max: 40 }, { key: 'value', labelKey: 'itemValue', kind: 'text', required: true, max: 24 }, { key: 'unit', labelKey: 'itemUnit', kind: 'text', required: false, max: 12 }] } }] },
  progress: { kind: 'progress', group: 'progress', icon: 'checklist', labelKey: 'blockProgress', hintKey: 'blockProgressHint', fields: [{ key: 'title', labelKey: 'fieldProgressTitle', kind: 'text', required: false, max: 80 }, { key: 'items', labelKey: 'fieldItems', kind: 'list', required: true, item: { min: 1, max: 20, fields: [
    { key: 'label', labelKey: 'itemLabel', kind: 'text', required: true, max: 120 }, { key: 'status', labelKey: 'itemStatus', kind: 'word', required: true, words: PROGRESS_WORDS }, { key: 'detail', labelKey: 'itemDetail', kind: 'text', required: false, max: 160 }, { key: 'percent', labelKey: 'itemPercent', kind: 'int', required: false, range: [0, 100] }] } }] },
  steps: { kind: 'steps', group: 'progress', icon: 'play_arrow', labelKey: 'blockSteps', hintKey: 'blockStepsHint', fields: [{ key: 'items', labelKey: 'fieldSteps', kind: 'list', required: true, item: { min: 1, max: 12, fields: [
    { key: 'label', labelKey: 'itemLabel', kind: 'text', required: true, max: 80 }, { key: 'state', labelKey: 'itemState', kind: 'word', required: true, words: STEP_WORDS }, { key: 'time', labelKey: 'itemTime', kind: 'text', required: false, max: 24 }] } }] },
  checklist: { kind: 'checklist', group: 'progress', icon: 'check_box', labelKey: 'blockChecklist', hintKey: 'blockChecklistHint', fields: [{ key: 'items', labelKey: 'fieldChecks', kind: 'list', required: true, item: { min: 1, max: 20, fields: [
    { key: 'label', labelKey: 'itemLabel', kind: 'text', required: true, max: 120 }, { key: 'state', labelKey: 'itemState', kind: 'word', required: true, words: CHECK_WORDS }, { key: 'note', labelKey: 'itemNote', kind: 'text', required: false, max: 160 }] } }] },
  // ── the blocks a PERSON answers by pressing (W3b · chat_blocks.py `choices` / `actions`) ──
  choices: { kind: 'choices', group: 'decision', icon: 'checklist', labelKey: 'blockChoices', hintKey: 'blockChoicesHint', fields: [
    { key: 'question', labelKey: 'fieldQuestion', kind: 'text', required: true, max: 200 }, { key: 'context', labelKey: 'fieldQuestionContext', kind: 'text', required: false, max: 300 },
    { key: 'options', labelKey: 'fieldChoices', kind: 'list', required: true, item: { min: 2, max: 6, uniqueKey: 'value', atMostOne: { key: 'recommended', is: true }, fields: [
      { key: 'label', labelKey: 'choiceLabel', kind: 'text', required: true, max: 80 }, { key: 'value', labelKey: 'choiceValue', kind: 'text', required: true, max: 64 },
      { key: 'hint', labelKey: 'choiceHint', kind: 'text', required: false, max: 120 }, { key: 'recommended', labelKey: 'choiceRecommended', kind: 'yesno', required: false }] } }] },
  actions: { kind: 'actions', group: 'decision', icon: 'play_arrow', labelKey: 'blockActions', hintKey: 'blockActionsHint', fields: [
    { key: 'actions', labelKey: 'fieldActions', kind: 'list', required: true, item: { min: 1, max: 4, uniqueKey: 'value', atMostOne: { key: 'style', is: 'primary' }, fields: [
      { key: 'label', labelKey: 'actionLabel', kind: 'text', required: true, max: 40 }, { key: 'value', labelKey: 'actionValue', kind: 'text', required: true, max: 64 },
      { key: 'style', labelKey: 'actionStyle', kind: 'word', required: false, words: ACTION_WORDS }, { key: 'confirm', labelKey: 'actionConfirm', kind: 'text', required: false, max: 120 }] } }] },
  // ── a table (W3b): column names (a plain list of texts) and rows of cells (every row as wide as the columns) — each may be typed here or taken whole from a `strings` / `grid` variable ──
  table: { kind: 'table', group: 'info', icon: 'table', labelKey: 'blockTable', hintKey: 'blockTableHint', fields: [
    { key: 'columns', labelKey: 'fieldColumns', kind: 'strings', required: true, strings: { min: 1, max: 6, itemMax: 40 } },
    { key: 'rows', labelKey: 'fieldRows', kind: 'grid', required: true, grid: { max: 20, cellMax: 120, columnsKey: 'columns' } }] },
  // ── a chart (W3b): the kind · the labels (a plain list of texts) · 1..4 series, each a name and ONE number per label (typed, or the whole list from a `numbers` variable) ──
  chart: { kind: 'chart', group: 'info', icon: 'monitoring', labelKey: 'blockChart', hintKey: 'blockChartHint', fields: [
    { key: 'kind', labelKey: 'fieldChartKind', kind: 'word', required: true, words: CHART_WORDS },
    { key: 'labels', labelKey: 'fieldLabels', kind: 'strings', required: true, strings: { min: 1, max: 12, itemMax: 20 } },
    { key: 'series', labelKey: 'fieldSeries', kind: 'list', required: true, item: { min: 1, max: 4, fields: [
      { key: 'name', labelKey: 'seriesName', kind: 'text', required: true, max: 24 }, { key: 'points', labelKey: 'seriesPoints', kind: 'numbers', required: true }] } }] },
  // ── a linked item (W3b · chat_blocks.py `ref`): the card shows the story / doc / … a variable points at; `kind` + `ref` both come from ONE ref variable ──
  ref: { kind: 'ref', group: 'info', icon: 'link', labelKey: 'blockRef', hintKey: 'blockRefHint', fields: [{ key: 'target', labelKey: 'fieldTarget', kind: 'object', required: true }] },
};
export const BLOCK_ORDER: readonly BlockKind[] = ['header', 'text', 'context', 'code', 'details', 'fields', 'stat', 'divider', 'table', 'chart', 'ref', 'progress', 'steps', 'checklist', 'status', 'next', 'choices', 'actions'];
export const isKnownKind = (t: unknown): t is BlockKind => typeof t === 'string' && Object.prototype.hasOwnProperty.call(BLOCK_SPECS, t);

// ── the model ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** one entry of a list field: its fields' values (a leaf for text · word · a yes/no · a whole number; `undefined` = absent) */
/** a `numbers` field (a chart series' points): the numbers typed here (one per label · `undefined` = not filled yet), or the whole list taken from a `numbers` VARIABLE */
export type NumbersValue = { mode: 'var'; name: string } | { mode: 'items'; items: (number | undefined)[] };
export type ListRow = Record<string, Leaf | boolean | number | NumbersValue | undefined>;
/** a list field: the entries typed here, or the whole list taken from a LIST VARIABLE (`"{{items}}"` on the wire) */
export type ListValue = { mode: 'var'; name: string } | { mode: 'rows'; rows: ListRow[] };
/** a field's value: a leaf (text · word — a word may be a variable chip) · a yes/no (`undefined` = the key is absent, which is not the same text as an explicit `false`) · a whole number · a list */
/** a `strings` field: the texts typed here (one leaf each), or the whole list taken from a `strings` VARIABLE (`"{{name}}"` on the wire) */
export type StringsValue = { mode: 'var'; name: string } | { mode: 'items'; items: Leaf[] };
/** a `grid` field: the rows of cells typed here, or the whole grid taken from a `grid` VARIABLE */
export type GridValue = { mode: 'var'; name: string } | { mode: 'grid'; rows: Leaf[][] };
export type FieldValue = Leaf | boolean | number | ListValue | StringsValue | GridValue | string | undefined;
const modeOf = (v: unknown): string | null => (!!v && typeof v === 'object' && !Array.isArray(v) && 'mode' in v ? String((v as { mode: unknown }).mode) : null);
export const isListValue = (v: unknown): v is ListValue => modeOf(v) === 'var' || modeOf(v) === 'rows';
export const isNumbersValue = (v: unknown): v is NumbersValue => modeOf(v) === 'var' || modeOf(v) === 'items';
export const isStringsValue = (v: unknown): v is StringsValue => modeOf(v) === 'var' || modeOf(v) === 'items';
export const isGridValue = (v: unknown): v is GridValue => modeOf(v) === 'var' || modeOf(v) === 'grid';
export interface KnownBlock { id: string; kind: BlockKind; values: Record<string, FieldValue> }
/** a block this screen cannot edit: kept as it is (`json` is the recipe block exactly as stored) */
export interface RawBlock { id: string; kind: 'raw'; json: Record<string, unknown> }
export type BuilderBlock = KnownBlock | RawBlock;

export interface BuilderModel {
  /** the short name (no `org.`) */
  name: string;
  title: string;
  about: string;
  slots: CardTemplateSlot[];
  blocks: BuilderBlock[];
}

let counter = 0;
export const newId = (): string => `b${Date.now().toString(36)}${(counter++).toString(36)}`;

export function emptyModel(): BuilderModel {
  return { name: '', title: '', about: '', slots: [], blocks: [] };
}

export function newBlock(kind: BlockKind, id: string = newId()): KnownBlock {
  const values: Record<string, FieldValue> = {};
  for (const f of BLOCK_SPECS[kind].fields) {
    if (f.kind === 'text') values[f.key] = [];
    else if (f.kind === 'word') values[f.key] = [];
    else if (f.kind === 'list') values[f.key] = { mode: 'rows', rows: [] };
    else if (f.kind === 'object') values[f.key] = '';
    else if (f.kind === 'strings') values[f.key] = { mode: 'items', items: [] };
    else if (f.kind === 'grid') values[f.key] = { mode: 'grid', rows: [] };
    else values[f.key] = undefined; // (yes/no · number: the key is absent until it is set)
  }
  return { id, kind, values };
}

// ── model → what the server takes ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** one block as the recipe carries it (an empty optional field is left out · an empty required field is `""` so the server names it) */
export function blockToRecipe(b: BuilderBlock): Record<string, unknown> {
  if (b.kind === 'raw') return structuredClone(b.json);
  if (b.kind === 'ref') { const t = typeof b.values.target === 'string' ? b.values.target : ''; return { type: 'ref', kind: t ? `{{${t}.kind}}` : '', ref: t ? `{{${t}.ref}}` : '' }; }
  const out: Record<string, unknown> = { type: b.kind };
  for (const f of BLOCK_SPECS[b.kind].fields) {
    const v = b.values[f.key];
    if (f.kind === 'yesno') {
      if (typeof v === 'boolean') out[f.key] = v; // (an explicit false stays — only an absent key stays absent)
      continue;
    }
    if (f.kind === 'int') {
      if (typeof v === 'number') out[f.key] = v;
      continue;
    }
    if (f.kind === 'strings') {
      const sv: StringsValue = isStringsValue(v) ? v : { mode: 'items', items: [] };
      out[f.key] = sv.mode === 'var' ? (sv.name ? `{{${sv.name}}}` : '') : sv.items.map((l) => leafToString(l) ?? '');
      continue;
    }
    if (f.kind === 'grid') {
      const gv: GridValue = isGridValue(v) ? v : { mode: 'grid', rows: [] };
      out[f.key] = gv.mode === 'var' ? (gv.name ? `{{${gv.name}}}` : '') : gv.rows.map((r) => r.map((c) => leafToString(c) ?? ''));
      continue;
    }
    if (f.kind === 'list') {
      const lv: ListValue = isListValue(v) ? v : { mode: 'rows', rows: [] };
      out[f.key] = lv.mode === 'var' ? (lv.name ? `{{${lv.name}}}` : '') : lv.rows.map((row) => rowToRecipe(f.item!, row));
      continue;
    }
    const s = Array.isArray(v) ? leafToString(v) : null;
    if (s !== null) out[f.key] = s;
    else if (f.required) out[f.key] = '';
  }
  return out;
}

/** one entry of a list field as the recipe carries it (the same rules as a block: an empty optional key is left out · an empty required one is `""`) */
export function rowToRecipe(item: ItemSpec, row: ListRow): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of item.fields) {
    const v = row[f.key];
    if (f.kind === 'yesno') { if (typeof v === 'boolean') out[f.key] = v; continue; }
    if (f.kind === 'int') { if (typeof v === 'number') out[f.key] = v; continue; }
    if (f.kind === 'numbers') {
      const nv = isNumbersValue(v) ? v : { mode: 'items' as const, items: [] };
      out[f.key] = nv.mode === 'var' ? (nv.name ? `{{${nv.name}}}` : '') : nv.items.map((n) => (typeof n === 'number' ? n : null)); // (an empty point is `null`, never a made-up 0: the save check names it first)
      continue;
    }
    const s = Array.isArray(v) ? leafToString(v) : null;
    if (s !== null) out[f.key] = s;
    else if (f.required) out[f.key] = '';
  }
  return out;
}

export interface Definition { slots: CardTemplateSlot[]; blocks: Record<string, unknown>[] }
export function toDefinition(m: BuilderModel): Definition {
  return { slots: m.slots.map((s) => structuredClone(s)), blocks: m.blocks.map(blockToRecipe) };
}

// ── what the server stored → model ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** one recipe block → a block this screen edits, or a `raw` one (an unknown type · a key the spec does not know · a value that is not text · an object placeholder) */
export function recipeToBlock(json: Record<string, unknown>, id: string = newId()): BuilderBlock {
  const raw = (): RawBlock => ({ id, kind: 'raw', json: structuredClone(json) });
  const type = json.type;
  if (!isKnownKind(type)) return raw();
  if (type === 'ref') {
    // exactly `{kind: "{{x.kind}}", ref: "{{x.ref}}"}` of ONE variable is edited; a fixed kind / id (or two different variables) stays as it is
    if (Object.keys(json).some((k) => !['type', 'kind', 'ref'].includes(k))) return raw();
    const k = typeof json.kind === 'string' ? /^\{\{\s*([a-z][a-z0-9_]*)\.kind\s*\}\}$/.exec(json.kind) : null;
    const r = typeof json.ref === 'string' ? /^\{\{\s*([a-z][a-z0-9_]*)\.ref\s*\}\}$/.exec(json.ref) : null;
    return k && r && k[1] === r[1] ? { id, kind: 'ref', values: { target: k[1]! } } : raw();
  }
  const spec = BLOCK_SPECS[type];
  const known = new Set(['type', ...spec.fields.map((f) => f.key)]);
  if (Object.keys(json).some((k) => !known.has(k))) return raw();
  const values: Record<string, FieldValue> = {};
  for (const f of spec.fields) {
    const v = json[f.key];
    if (f.kind === 'yesno') {
      if (v !== undefined && typeof v !== 'boolean') return raw();
      values[f.key] = v;
      continue;
    }
    if (f.kind === 'int') {
      if (v !== undefined && !(typeof v === 'number' && Number.isInteger(v))) return raw();
      values[f.key] = v;
      continue;
    }
    if (f.kind === 'strings') {
      const sv = recipeToStrings(v);
      if (sv === null) return raw();
      values[f.key] = sv;
      continue;
    }
    if (f.kind === 'grid') {
      const gv = recipeToGrid(v);
      if (gv === null) return raw();
      // typed rows must be as wide as the typed columns: a stored table that is not (the server refuses one at save, but never guess) stays RAW — nothing is padded or cut behind the admin's back
      const cols = values[f.grid!.columnsKey];
      if (gv.mode === 'grid' && isStringsValue(cols) && cols.mode === 'items' && gv.rows.some((r) => r.length !== cols.items.length)) return raw();
      values[f.key] = gv;
      continue;
    }
    if (f.kind === 'list') {
      const lv = recipeToList(f.item!, v);
      if (lv === null) return raw();
      // a chart: typed points must be as many as the typed labels (the server refuses any other count; never guess) — otherwise the block stays RAW
      const labels = values.labels;
      if (type === 'chart' && lv.mode === 'rows' && isStringsValue(labels) && labels.mode === 'items' && lv.rows.some((r) => isNumbersValue(r.points) && r.points.mode === 'items' && r.points.items.length !== labels.items.length)) return raw();
      values[f.key] = lv;
      continue;
    }
    if (v === undefined) { values[f.key] = []; continue; }
    if (typeof v !== 'string') return raw();
    const leaf = stringToLeaf(v);
    if (leaf === null) return raw();
    values[f.key] = leaf;
  }
  return { id, kind: type, values };
}

const WHOLE_VAR = /^\{\{\s*([a-z][a-z0-9_]*)\s*\}\}$/;
/** a `strings` field of the recipe → its value: `"{{name}}"` (a strings variable taken whole) · an array of texts — anything else is `null` (the block stays raw) */
function recipeToStrings(v: unknown): StringsValue | null {
  if (v === undefined) return { mode: 'items', items: [] };
  if (typeof v === 'string') { const m = WHOLE_VAR.exec(v); return m ? { mode: 'var', name: m[1]! } : null; }
  if (!Array.isArray(v)) return null;
  const items: Leaf[] = [];
  for (const x of v) { if (typeof x !== 'string') return null; const l = stringToLeaf(x); if (l === null) return null; items.push(l); }
  return { mode: 'items', items };
}
/** a `grid` field of the recipe → its value: `"{{name}}"` (a grid variable taken whole) · an array of arrays of texts — anything else is `null` */
function recipeToGrid(v: unknown): GridValue | null {
  if (v === undefined) return { mode: 'grid', rows: [] };
  if (typeof v === 'string') { const m = WHOLE_VAR.exec(v); return m ? { mode: 'var', name: m[1]! } : null; }
  if (!Array.isArray(v)) return null;
  const rows: Leaf[][] = [];
  for (const r of v) {
    if (!Array.isArray(r)) return null;
    const cells: Leaf[] = [];
    for (const c of r) { if (typeof c !== 'string') return null; const l = stringToLeaf(c); if (l === null) return null; cells.push(l); }
    rows.push(cells);
  }
  return { mode: 'grid', rows };
}

/** a list field of the recipe → its value: `"{{name}}"` (a list variable taken whole) · entries whose every key the spec knows and whose values this screen can show — anything else is `null` (the whole block stays raw) */
function recipeToList(item: ItemSpec, v: unknown): ListValue | null {
  if (v === undefined) return { mode: 'rows', rows: [] };
  if (typeof v === 'string') {
    const m = /^\{\{\s*([a-z][a-z0-9_]*)\s*\}\}$/.exec(v);
    return m ? { mode: 'var', name: m[1]! } : null;
  }
  if (!Array.isArray(v)) return null;
  const known = new Set(item.fields.map((f) => f.key));
  const rows: ListRow[] = [];
  for (const e of v) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) return null;
    const entry = e as Record<string, unknown>;
    if (Object.keys(entry).some((k) => !known.has(k))) return null;
    const row: ListRow = {};
    for (const f of item.fields) {
      const x = entry[f.key];
      if (f.kind === 'yesno') { if (x !== undefined && typeof x !== 'boolean') return null; row[f.key] = x as boolean | undefined; continue; }
      if (f.kind === 'int') { if (x !== undefined && !(typeof x === 'number' && Number.isInteger(x))) return null; row[f.key] = x as number | undefined; continue; }
      if (f.kind === 'numbers') {
        if (typeof x === 'string') { const m = WHOLE_VAR.exec(x); if (!m) return null; row[f.key] = { mode: 'var', name: m[1]! }; continue; }
        if (!Array.isArray(x) || x.some((n) => typeof n !== 'number' || !Number.isFinite(n))) return null;
        row[f.key] = { mode: 'items', items: x as number[] };
        continue;
      }
      if (x === undefined) { row[f.key] = []; continue; }
      if (typeof x !== 'string') return null;
      const leaf = stringToLeaf(x);
      if (leaf === null) return null;
      row[f.key] = leaf;
    }
    rows.push(row);
  }
  return { mode: 'rows', rows };
}

export function fromTemplate(t: Pick<CardTemplate, 'name' | 'title' | 'about' | 'slots' | 'blocks'>, short: string): BuilderModel {
  return {
    name: short,
    title: t.title.ko,
    about: t.about,
    slots: (t.slots ?? []).map((s) => structuredClone(s)),
    blocks: (t.blocks ?? []).map((b) => recipeToBlock(b as Record<string, unknown>)),
  };
}

// ── edits (each returns a NEW model) ────────────────────────────────────────────────────────────────────────────────────────────────────
export const addBlock = (m: BuilderModel, kind: BlockKind): BuilderModel => ({ ...m, blocks: [...m.blocks, newBlock(kind)] });
/** (the block operations below only read `.blocks[].id`: any model with a block list works — the card builder's, the event dialect's) */
export const removeBlock = <M extends { blocks: { id: string }[] }>(m: M, id: string): M => ({ ...m, blocks: m.blocks.filter((b) => b.id !== id) });

/** a block put back (or a new one put in) at a place; the place is clamped into the list */
export function insertBlockAt<B extends { id: string }, M extends { blocks: B[] }>(m: M, block: B, index: number): M {
  const at = Math.max(0, Math.min(index, m.blocks.length));
  const blocks = [...m.blocks];
  blocks.splice(at, 0, block);
  return { ...m, blocks };
}
/** a block taken to a place (the others shift by one); out-of-range places are clamped · an unknown id changes nothing */
export function moveBlockTo<M extends { blocks: { id: string }[] }>(m: M, id: string, to: number): M {
  const from = m.blocks.findIndex((b) => b.id === id);
  if (from < 0) return m;
  const at = Math.max(0, Math.min(to, m.blocks.length - 1));
  if (at === from) return m;
  const blocks = [...m.blocks];
  const [b] = blocks.splice(from, 1);
  blocks.splice(at, 0, b!);
  return { ...m, blocks };
}
/** the drag ids: a palette item is `palette:<kind>`, the strip under the last block is `canvas-end`, a block is its own id */
export const PALETTE_DRAG_PREFIX = 'palette:';
export const DROP_END = 'canvas-end';
/**
 * what a drop does. A block dropped over a block takes that block's place (the others shift) · a block over the strip under the list goes last · a palette item dropped over a block is a NEW block put in front of it ·
 * over the strip = a new block last · over nothing (or an id that is not in the list · a kind that does not exist) = nothing changes.
 */
export function applyDropWith<B extends { id: string }, M extends { blocks: B[] }>(m: M, activeId: string, overId: string | null, create: (kind: string) => B | null): M {
  if (!overId || activeId === overId) return m;
  const overIndex = overId === DROP_END ? m.blocks.length : m.blocks.findIndex((b) => b.id === overId);
  if (overIndex < 0) return m;
  if (activeId.startsWith(PALETTE_DRAG_PREFIX)) {
    const fresh = create(activeId.slice(PALETTE_DRAG_PREFIX.length)); // (a kind that does not exist = nothing)
    return fresh ? insertBlockAt(m, fresh, overIndex) : m;
  }
  const from = m.blocks.findIndex((b) => b.id === activeId);
  if (from < 0) return m;
  // moving down over a block = it takes that block's place (index − 0 after the removal shifts everything one up, so the same number is right both ways)
  return moveBlockTo(m, activeId, overId === DROP_END ? m.blocks.length - 1 : overIndex);
}
/** the card builder's drop: a palette entry names one of the 18 server blocks */
export const applyDrop = (m: BuilderModel, activeId: string, overId: string | null): BuilderModel =>
  applyDropWith<BuilderBlock, BuilderModel>(m, activeId, overId, (kind) => (Object.prototype.hasOwnProperty.call(BLOCK_SPECS, kind) ? newBlock(kind as BlockKind) : null));
export function moveBlock<M extends { blocks: { id: string }[] }>(m: M, id: string, by: -1 | 1): M {
  const i = m.blocks.findIndex((b) => b.id === id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= m.blocks.length) return m;
  const blocks = [...m.blocks];
  [blocks[i], blocks[j]] = [blocks[j]!, blocks[i]!];
  return { ...m, blocks };
}
export function setField(m: BuilderModel, id: string, key: string, value: FieldValue): BuilderModel {
  return { ...m, blocks: m.blocks.map((b) => {
    if (b.id !== id || b.kind === 'raw') return b;
    const values = { ...b.values, [key]: value };
    // a table's columns changed: every typed row is as wide as the columns again (a new column starts empty · a dropped column takes its cells with it — like a sheet)
    if (b.kind === 'table' && key === 'columns' && isStringsValue(value) && value.mode === 'items' && isGridValue(values.rows) && values.rows.mode === 'grid') {
      const width = value.items.length;
      values.rows = { mode: 'grid', rows: values.rows.rows.map((r) => Array.from({ length: width }, (_, c) => r[c] ?? [])) };
    }
    // a chart's labels changed: every series' typed points are as many as the labels again (a new label starts empty · a dropped label takes its points with it)
    if (b.kind === 'chart' && key === 'labels' && isStringsValue(value) && value.mode === 'items' && isListValue(values.series) && values.series.mode === 'rows') {
      const n = value.items.length;
      values.series = { mode: 'rows', rows: values.series.rows.map((r) => (isNumbersValue(r.points) && r.points.mode === 'items' ? { ...r, points: { mode: 'items' as const, items: Array.from({ length: n }, (_, i) => (r.points as { items: (number | undefined)[] }).items[i]) } } : r)) };
    }
    return { ...b, values };
  }) };
}

/** a list field's value changed by `fn` (add · remove · move an entry · switch to a list variable · edit one entry's field) — a new model */
export function updateList(m: BuilderModel, blockId: string, key: string, fn: (lv: ListValue) => ListValue): BuilderModel {
  return { ...m, blocks: m.blocks.map((b) => {
    if (b.id !== blockId || b.kind === 'raw') return b;
    const cur = b.values[key];
    return { ...b, values: { ...b.values, [key]: fn(isListValue(cur) ? cur : { mode: 'rows', rows: [] }) } };
  }) };
}
/** a new, empty entry of a list field (every key absent / empty) */
export function emptyRow(item: ItemSpec, points = 0): ListRow {
  const row: ListRow = {};
  for (const f of item.fields) row[f.key] = f.kind === 'yesno' || f.kind === 'int' ? undefined : f.kind === 'numbers' ? { mode: 'items', items: Array.from({ length: points }, () => undefined) } : [];
  return row;
}
export function moveRow(rows: ListRow[], i: number, by: -1 | 1): ListRow[] {
  const j = i + by;
  if (i < 0 || j < 0 || j >= rows.length) return rows;
  const out = [...rows];
  [out[i], out[j]] = [out[j]!, out[i]!];
  return out;
}

/** every variable name the blocks use (a raw block's placeholders count too — they are theirs) */
export function usedVariables(m: BuilderModel): Set<string> {
  const used = new Set<string>();
  const scan = (x: unknown) => {
    if (typeof x === 'string') for (const p of x.matchAll(PLACEHOLDER)) used.add(p[1]!);
    else if (Array.isArray(x)) x.forEach(scan);
    else if (x && typeof x === 'object') Object.values(x).forEach(scan);
  };
  for (const b of m.blocks) {
    if (b.kind === 'raw') scan(b.json);
    else {
      for (const v of Object.values(b.values)) {
        if (Array.isArray(v)) leafVariables(v).forEach((n) => used.add(n));
        else if (typeof v === 'string') { if (v) used.add(v); }
        else if (modeOf(v) === 'var') { const name = (v as { name: string }).name; if (name) used.add(name); }
        else if (modeOf(v) === 'items') (v as { items: Leaf[] }).items.forEach((l) => leafVariables(l).forEach((n) => used.add(n)));
        else if (modeOf(v) === 'grid') (v as { rows: Leaf[][] }).rows.forEach((r) => r.forEach((l) => leafVariables(l).forEach((n) => used.add(n))));
        else if (isListValue(v) && v.mode === 'rows') for (const row of v.rows) for (const x of Object.values(row)) { if (Array.isArray(x)) leafVariables(x).forEach((n) => used.add(n)); else if (modeOf(x) === 'var') { const name = (x as { name: string }).name; if (name) used.add(name); } }
      }
    }
  }
  return used;
}

export const slotNames = (m: BuilderModel): string[] => m.slots.map((s) => s.name);
export const addSlot = (m: BuilderModel, slot: CardTemplateSlot): BuilderModel => ({ ...m, slots: [...m.slots, slot] });
export const updateSlot = (m: BuilderModel, name: string, patch: Partial<CardTemplateSlot>): BuilderModel => ({ ...m, slots: m.slots.map((s) => (s.name === name ? { ...s, ...patch } : s)) });

/** rename a variable everywhere it is used (chips in leaves · placeholders inside a raw block) */
export function renameSlot(m: BuilderModel, from: string, to: string): BuilderModel {
  if (from === to) return m;
  const swapStr = (s: string) => s.replace(PLACEHOLDER, (all, n: string, suffix?: string) => (n === from ? `{{${to}${suffix ? `.${suffix}` : ''}}}` : all));
  const swap = (x: unknown): unknown => (typeof x === 'string' ? swapStr(x) : Array.isArray(x) ? x.map(swap) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, swap(v)])) : x);
  return {
    ...m,
    slots: m.slots.map((s) => (s.name === from ? { ...s, name: to } : s)),
    blocks: m.blocks.map((b) => (b.kind === 'raw' ? { ...b, json: swap(b.json) as Record<string, unknown> } : { ...b, values: Object.fromEntries(Object.entries(b.values).map(([k, v]) => [k, renameInValue(v, from, to)])) })),
  };
}

function renameLeaf(l: Leaf, from: string, to: string): Leaf { return l.map((p) => (isVar(p) && p.v === from ? { v: to } : p)); }
function renameInValue(v: FieldValue, from: string, to: string): FieldValue {
  if (Array.isArray(v)) return renameLeaf(v, from, to);
  if (typeof v === 'string') return v === from ? to : v;
  if (modeOf(v) === 'var') { const name = (v as { name: string }).name; return name === from ? { mode: 'var', name: to } : (v as FieldValue); }
  if (modeOf(v) === 'items') return { mode: 'items', items: (v as { items: Leaf[] }).items.map((l) => renameLeaf(l, from, to)) };
  if (modeOf(v) === 'grid') return { mode: 'grid', rows: (v as { rows: Leaf[][] }).rows.map((r) => r.map((l) => renameLeaf(l, from, to))) };
  if (isListValue(v)) {
    return { mode: 'rows', rows: (v as { rows: ListRow[] }).rows.map((row) => Object.fromEntries(Object.entries(row).map(([k, x]) => [k, Array.isArray(x) ? renameLeaf(x, from, to) : modeOf(x) === 'var' && (x as { name: string }).name === from ? { mode: 'var', name: to } : x])) as ListRow) };
  }
  return v;
}

/** delete a variable: refused (the model is returned unchanged · `blocked` says so) while a block still uses it — the admin takes the chip out first */
export function removeSlot(m: BuilderModel, name: string): { model: BuilderModel; blocked: boolean } {
  if (usedVariables(m).has(name)) return { model: m, blocked: true };
  return { model: { ...m, slots: m.slots.filter((s) => s.name !== name) }, blocked: false };
}

/** put a variable chip at the end of a leaf (a word field: the chip replaces everything — a word is one chip or one word) */
export function appendVariable(leaf: Leaf, name: string, replace = false): Leaf {
  return replace ? [{ v: name }] : mergeText([...leaf, { v: name }]);
}

// ── checks before saving (the server checks again — these say it in the screen's own words, next to the block) ─────────────────────────
export type IssueCode = 'pointInvalid' | 'pointsNeedLabels' | 'stringEmpty' | 'gridNeedsColumns' | 'maxEntriesInvalid' | 'targetInvalid' | 'valueTwice' | 'valueSpaces' | 'onlyOne' | 'listNoItemKeys' | 'listEmpty' | 'listTooLong' | 'rowFieldEmpty' | 'listVariableInvalid' | 'variableUnknown' | 'nameMissing' | 'nameInvalid' | 'titleMissing' | 'noBlocks' | 'fieldEmpty' | 'variableUnused' | 'variableNameInvalid' | 'variableNameTaken' | 'enumNoOptions';
export interface Issue { code: IssueCode; blockId?: string; blockIndex?: number; field?: string; variable?: string; rowIndex?: number; rowField?: string }

const NAME_RE = /^[a-z][a-z0-9_]{1,39}$/;
const SLOT_NAME_RE = /^[a-z][a-z0-9_]{0,31}$/;
/** the parts every template already has (COMMON in chat_presets.py) — a variable may not take these names */
export const COMMON_NAMES = ['next', 'next_who', 'details', 'details_title', 'footnote'] as const;

export function validateModel(m: BuilderModel, opts: { isNew: boolean }): Issue[] {
  const issues: Issue[] = [];
  if (opts.isNew) {
    if (!m.name) issues.push({ code: 'nameMissing' });
    else if (!NAME_RE.test(m.name)) issues.push({ code: 'nameInvalid' });
  }
  if (!m.title.trim()) issues.push({ code: 'titleMissing' });
  if (m.blocks.length === 0) issues.push({ code: 'noBlocks' });
  m.blocks.forEach((b, blockIndex) => {
    if (b.kind === 'raw') return;
    for (const f of BLOCK_SPECS[b.kind].fields) {
      const v = b.values[f.key];
      if (f.kind === 'object') {
        const name = typeof v === 'string' ? v : '';
        if (!name) issues.push({ code: 'fieldEmpty', blockId: b.id, blockIndex, field: f.key });
        else if (m.slots.find((x) => x.name === name)?.kind !== 'ref') issues.push({ code: 'targetInvalid', blockId: b.id, blockIndex, field: f.key, variable: name });
        continue;
      }
      if (f.kind === 'strings' || f.kind === 'grid') {
        const at = { blockId: b.id, blockIndex, field: f.key };
        const want = f.kind === 'strings' ? 'strings' : 'grid';
        const sv = f.kind === 'strings' ? (isStringsValue(v) ? v : { mode: 'items' as const, items: [] }) : (isGridValue(v) ? v : { mode: 'grid' as const, rows: [] });
        if (sv.mode === 'var') {
          if (m.slots.find((x) => x.name === sv.name)?.kind !== want) issues.push({ code: 'listVariableInvalid', ...at, variable: sv.name });
        } else if (f.kind === 'strings') {
          const items = (sv as { items: Leaf[] }).items;
          if (items.length < f.strings!.min) issues.push({ code: 'listEmpty', ...at });
          else if (items.length > f.strings!.max) issues.push({ code: 'listTooLong', ...at });
          else items.forEach((l, rowIndex) => { if (leafToString(l) === null) issues.push({ code: 'stringEmpty', ...at, rowIndex }); });
        } else {
          const rows = (sv as { rows: Leaf[][] }).rows;
          if (rows.length > f.grid!.max) issues.push({ code: 'listTooLong', ...at });
          // typed rows need columns typed too: with the columns taken from a variable the width is only known when the agent sends it
          const cols = b.values[f.grid!.columnsKey];
          if (rows.length > 0 && isStringsValue(cols) && cols.mode === 'var') issues.push({ code: 'gridNeedsColumns', ...at, variable: cols.name });
        }
        continue;
      }
      if (f.kind === 'list') {
        const lv: ListValue = isListValue(v) ? v : { mode: 'rows', rows: [] };
        const at = { blockId: b.id, blockIndex, field: f.key };
        if (lv.mode === 'var') {
          const slot = m.slots.find((x) => x.name === lv.name);
          if (!slot || slot.kind !== 'list') issues.push({ code: 'listVariableInvalid', ...at, variable: lv.name });
        } else if (lv.rows.length < f.item!.min) issues.push({ code: 'listEmpty', ...at });
        else if (lv.rows.length > f.item!.max) issues.push({ code: 'listTooLong', ...at });
        else lv.rows.forEach((row, rowIndex) => {
          for (const rf of f.item!.fields) {
            if (rf.kind === 'numbers') {
              // a series' points: one number (0 or more) per label — typed, or the whole list from a `numbers` variable
              const x = isNumbersValue(row[rf.key]) ? (row[rf.key] as NumbersValue) : { mode: 'items' as const, items: [] };
              const labels = b.values.labels;
              if (x.mode === 'var') {
                if (m.slots.find((s) => s.name === x.name)?.kind !== 'numbers') issues.push({ code: 'listVariableInvalid', ...at, rowIndex, rowField: rf.key, variable: x.name });
              } else if (isStringsValue(labels) && labels.mode === 'var') {
                issues.push({ code: 'pointsNeedLabels', ...at, rowIndex, rowField: rf.key, variable: labels.name }); // (labels from a variable: how many points is only known when the agent sends them)
              } else if (x.items.length === 0 || (isStringsValue(labels) && labels.mode === 'items' && x.items.length !== labels.items.length) || x.items.some((n) => typeof n !== 'number' || !Number.isFinite(n) || n < 0)) {
                // (the screen keeps the count equal to the labels' — a model edited by hand may not: the server refuses any other count, so it is named here)
                issues.push({ code: 'pointInvalid', ...at, rowIndex, rowField: rf.key });
              }
              continue;
            }
            if (!rf.required) continue;
            const x = row[rf.key];
            if (!Array.isArray(x) || leafToString(x) === null) issues.push({ code: 'rowFieldEmpty', ...at, rowIndex, rowField: rf.key });
          }
        });
        // a person's answer: the machine value is the answer (no spaces at its ends · never twice), and at most one entry is the recommended / primary one
        const { uniqueKey, atMostOne } = f.item!;
        if (uniqueKey && lv.mode === 'rows') { // (also while the count is out of range: both problems are shown at once, not one after the other)
          const seenValues = new Set<string>();
          lv.rows.forEach((row, rowIndex) => {
            const x = row[uniqueKey];
            const s = Array.isArray(x) ? leafToString(x) : null;
            if (s === null || s.includes('{{')) return; // (empty: said above · a variable: only known when the agent sends it)
            if (s !== s.trim()) issues.push({ code: 'valueSpaces', ...at, rowIndex, rowField: uniqueKey });
            else if (seenValues.has(s)) issues.push({ code: 'valueTwice', ...at, rowIndex, rowField: uniqueKey });
            seenValues.add(s);
          });
        }
        if (atMostOne && lv.mode === 'rows') {
          const hits = lv.rows.flatMap((row, rowIndex) => ((atMostOne.is === true ? row[atMostOne.key] === true : Array.isArray(row[atMostOne.key]) && leafToString(row[atMostOne.key] as Leaf) === atMostOne.is) ? [rowIndex] : []));
          if (hits.length > 1) issues.push({ code: 'onlyOne', ...at, rowIndex: hits[1], rowField: atMostOne.key }); // (the SECOND one is the one that is too many)
        }
        continue;
      }
      if (!f.required) continue;
      if (!Array.isArray(v) || leafToString(v) === null) issues.push({ code: 'fieldEmpty', blockId: b.id, blockIndex, field: f.key });
    }
  });
  const used = usedVariables(m);
  const defined = new Set(m.slots.map((s) => s.name));
  for (const name of used) if (!defined.has(name)) issues.push({ code: 'variableUnknown', variable: name });
  const seen = new Set<string>();
  for (const s of m.slots) {
    if (!SLOT_NAME_RE.test(s.name) || (COMMON_NAMES as readonly string[]).includes(s.name)) issues.push({ code: 'variableNameInvalid', variable: s.name });
    else if (seen.has(s.name)) issues.push({ code: 'variableNameTaken', variable: s.name });
    seen.add(s.name);
    if (s.kind === 'enum' && (!s.options || s.options.length === 0)) issues.push({ code: 'enumNoOptions', variable: s.name });
    if (s.kind === 'list' && (!s.item || s.item.length === 0)) issues.push({ code: 'listNoItemKeys', variable: s.name });
    if ((LIST_SLOT_KINDS as readonly string[]).includes(s.kind) && !isValidMaxEntries(s.max_entries)) issues.push({ code: 'maxEntriesInvalid', variable: s.name });
    if (!used.has(s.name)) issues.push({ code: 'variableUnused', variable: s.name });
  }
  return issues;
}

// ── the server's refusal → where it points ──────────────────────────────────────────────────────────────────────────────────────────────
/** the server's 422 text is `field: reason` (`blocks[1]: …` · `slots[2].kind: …` · `name: …`); the block index (0-based) it points at, if any */
export function refusalBlockIndex(detail: string): number | null {
  const m = /^blocks\[(\d+)\]/.exec(detail);
  return m ? Number(m[1]) : null;
}
/** the server's text without its `blocks[n]: ` head — the screen already points at the block (red + «n번째 블록에서 거절됐어요»), so the number is not said twice in two counts */
export function refusalReason(detail: string): string {
  return detail.replace(/^blocks\[\d+\]:\s*/, '');
}
/**
 * a server refusal in the builder's own words: WHICH rule broke (a short code the screen turns into a plain Korean/English sentence) and WHERE (the block's field, resolved from the block's spec — never a guess). `null` for any sentence this table does not
 * know: the screen then shows the server's own text, as before. Every sentence below was read from the raise sites of `chat_blocks.py` (the block vocabulary) and `org_chat_presets.py` (the save check); the builder's own checks catch most of them first —
 * this is for what only the server can say (a text over its length limit · a variable name the server refuses · a count the variable's own limit forbids).
 */
export interface FieldRef { top?: FieldSpec; sub?: FieldSpec; n?: number; m?: number }
export interface PlainRefusal { code: string; field?: FieldRef; params: Record<string, string | number> }
const bareField = (m: BuilderModel, blockIndex: number | null, what: string): FieldRef | undefined => {
  const b = blockIndex === null ? undefined : m.blocks[blockIndex];
  if (!b || b.kind === 'raw') return undefined;
  const mm = /^([a-z_]+)(?:\[(\d+)\])?(?:\[(\d+)\])?(?:\.([a-z_]+))?$/.exec(what);
  if (!mm) return undefined;
  const top = BLOCK_SPECS[b.kind].fields.find((f) => f.key === mm[1]);
  if (!top) return undefined;
  const sub = mm[4] ? top.item?.fields.find((f) => f.key === mm[4]) : undefined;
  return { top, ...(sub ? { sub } : {}), ...(mm[2] !== undefined ? { n: Number(mm[2]) + 1 } : {}), ...(mm[3] !== undefined ? { m: Number(mm[3]) + 1 } : {}) };
};
export function plainRefusal(m: BuilderModel, detail: string): PlainRefusal | null {
  let blockIndex: number | null = null;
  let body = detail;
  const bh = /^blocks\[(\d+)\]:\s*([\s\S]*)$/.exec(detail);
  if (bh) { blockIndex = Number(bh[1]); body = bh[2]!; }
  const slot = /^slots(?:\[(\d+)\]|\.([a-z][a-z0-9_]*))?(?:\.([a-z_]+))?:\s*([\s\S]*)$/.exec(detail);
  const slotName = slot ? (slot[2] ?? (slot[1] !== undefined ? m.slots[Number(slot[1])]?.name : undefined) ?? '') : '';
  if (slot) body = slot[4]!;
  else if (!bh) { const plain = /^(?:blocks|name|title|about)(?:\.[a-z_]+)?:\s*([\s\S]*)$/.exec(detail); if (plain) body = plain[1]!; } // (the server's `field: reason` for the template as a whole)
  // the save check spreads the recipe twice and appends which spread broke to the block's sentence (`… (with every slot filled)` · `… (with only the required slots filled)`)
  body = body.replace(/ \(with (?:every slot|only the required slots) filled\)$/, '');
  const f = (what: string) => bareField(m, blockIndex, what);
  let r: RegExpExecArray | null;
  // ── the text / number / list limits of a block (blocks[n]: …)
  if ((r = /^(.+?) is longer than (\d+) characters$/.exec(body))) return { code: 'tooLong', field: f(r[1]!), params: { max: Number(r[2]) } };
  if ((r = /^(.+?) must be a non-empty string without spaces at its ends$/.exec(body))) return { code: 'spaces', field: f(r[1]!), params: {} };
  if ((r = /^(.+?) must be a non-empty string$/.exec(body))) return { code: 'empty', field: f(r[1]!), params: {} };
  if ((r = /^(.+?) must be a non-empty list$/.exec(body))) return { code: 'emptyList', field: f(r[1]!), params: {} };
  if ((r = /^(.+?) has more than (\d+) (?:entries|pairs)$/.exec(body))) return { code: 'tooMany', field: f(r[1]!), params: { max: Number(r[2]) } };
  if ((r = /^(options|actions) must be a list of (\d+)\.\.(\d+) entries$/.exec(body))) return { code: 'listSize', field: f(r[1]!), params: { min: Number(r[2]), max: Number(r[3]) } };
  if ((r = /^(.+?) must be one of \[.*\]$/.exec(body))) return { code: 'oneOf', field: f(r[1]!), params: {} };
  if ((r = /^(.+?) must be true or false$/.exec(body))) return { code: 'yesNo', field: f(r[1]!), params: {} };
  if ((r = /^rows\[(\d+)\] must be a list of exactly (\d+) cells$/.exec(body))) return { code: 'rowWidth', params: { row: Number(r[1]) + 1, cols: Number(r[2]) } };
  if ((r = /^series\[(\d+)\]\.points must be a list of exactly (\d+) numbers$/.exec(body))) return { code: 'pointsCount', params: { row: Number(r[1]) + 1, count: Number(r[2]) } };
  if ((r = /^series\[(\d+)\]\.points\[(\d+)\] must be a finite number, 0 or more$/.exec(body))) return { code: 'pointValue', params: { row: Number(r[1]) + 1, point: Number(r[2]) + 1 } };
  if ((r = /^(?:options|actions)\[(\d+)\]\.value .+ is used twice$/.exec(body))) return { code: 'valueTwice', params: { row: Number(r[1]) + 1 } };
  if (/^at most one option may be recommended$/.test(body)) return { code: 'oneRecommended', params: {} };
  if (/^at most one action may be primary$/.test(body)) return { code: 'onePrimary', params: {} };
  if ((r = /^items\[(\d+)\]\.percent must be an integer 0\.\.100$/.exec(body))) return { code: 'percent', params: { row: Number(r[1]) + 1 } };
  if (/^the .+ does not exist or you may not see it$/.test(body)) return { code: 'refMissing', params: {} };
  if ((r = /^type '(.*)' is not in the vocabulary/.exec(body))) return { code: 'unknownBlock', params: { type: r[1]! } };
  // ── the template's own rules (variables · names · size)
  if ((r = /^\{\{(.+?)\}\} names no slot/.exec(body))) return { code: 'varUnknown', params: { name: r[1]! } };
  if (/is not used by any block$/.test(body)) return { code: 'varUnused', params: { name: slotName } };
  if (/^name must be a lowercase word/.test(body)) return { code: 'varName', params: {} };
  if ((r = /^'?(.+?)'? is a part every form already has/.exec(body))) return { code: 'varReserved', params: { name: r[1]!.replace(/^'|'$/g, '') } };
  if (/^a slot name is used twice$/.test(body)) return { code: 'varTwice', params: {} };
  if ((r = /^options must be 1\.\.(\d+) different words of at most (\d+) characters$/.exec(body))) return { code: 'enumOptions', params: { max: Number(r[1]), len: Number(r[2]), name: slotName } };
  if (/^nothing is left to draw/.test(body)) return { code: 'nothingLeft', params: {} };
  if (/^a sample value does not fit its slot/.test(body)) return { code: 'sampleLimit', params: { name: slotName } };
  if (/is nested more than|^is larger than|^must be plain JSON/.test(body)) return { code: 'templateBig', params: {} };
  return null;
}
export function refusalSlotIndex(detail: string): number | null {
  const m = /^slots\[(\d+)\]/.exec(detail);
  return m ? Number(m[1]) : null;
}

/** the key that starts the builder fresh: «no name» (a new template) and `?name=new` (a template NAMED new — the server's name rule takes it) must never share a key */
export const builderKey = (name: string | null): string => (name === null ? 'template:new' : `template:edit:${name}`);

/** the variable kinds the screen can edit now (the rest are kept as they are — W3) */
export const EDITABLE_SLOT_KINDS: readonly SlotKind[] = ['text', 'enum', 'int', 'bool', 'list', 'ref', 'strings', 'grid', 'numbers'];
/** the kinds one KEY of a list variable's entry may have (the server: ITEM_KINDS minus ref — a list inside a list is not allowed) */
export const ITEM_KEY_KINDS: readonly SlotKind[] = ['text', 'enum', 'int', 'bool'];
export const MAX_ITEM_KEYS = 8;
/** a variable this screen edits: a plain kind, or a list whose entry keys are all of the plain kinds (a list with a ref key is kept as it is) */
export const isEditableSlot = (s: CardTemplateSlot): boolean => (EDITABLE_SLOT_KINDS as readonly string[]).includes(s.kind) && (s.kind !== 'list' || (s.item ?? []).every((k) => (ITEM_KEY_KINDS as readonly string[]).includes(k.kind)));
/** the variable kinds that carry a list (the server: LIST_KINDS) — each needs `max_entries`, a whole number 1..30, with NO default on the server side (a saved variable without it is refused: «max_entries must be a whole number 1..30») */
export const LIST_SLOT_KINDS: readonly SlotKind[] = ['list', 'strings', 'grid', 'numbers'];
export const MAX_ENTRIES = 30;
export const DEFAULT_MAX_ENTRIES = 10;
export const isValidMaxEntries = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= MAX_ENTRIES;
/** a variable turned into another KIND: the attributes that kind needs are filled in (the server refuses a variable without them) and the others are dropped — the one place that knows every kind's required attributes (a shared fixture `contracts/card-template-slot-shapes.json` ties it to the server's own parser) */
export function convertSlotKind(s: CardTemplateSlot, kind: SlotKind): CardTemplateSlot {
  const base: CardTemplateSlot = { name: s.name, kind, required: s.required, ...(s.hint ? { hint: s.hint } : {}) };
  if (kind === 'enum') base.options = ['option_1', 'option_2'];
  if (kind === 'int') base.range = [0, 100];
  if (kind === 'list') base.item = defaultItemKeys();
  if ((LIST_SLOT_KINDS as readonly string[]).includes(kind)) base.max_entries = isValidMaxEntries(s.max_entries) ? s.max_entries : DEFAULT_MAX_ENTRIES;
  return base;
}
/** the first key of a new list variable's entries */
export const defaultItemKeys = (): CardTemplateSlot[] => [{ name: 'label', kind: 'text', required: true }];
/** an entry key's edits (add · patch · remove): the slot's `item` list, as a new slot */
export function withItemKeys(slot: CardTemplateSlot, fn: (keys: CardTemplateSlot[]) => CardTemplateSlot[]): CardTemplateSlot { return { ...slot, item: fn([...(slot.item ?? [])]) }; }
