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
export type FieldKind = 'text' | 'word' | 'yesno';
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
}
export type BlockKind = 'header' | 'text' | 'context' | 'code' | 'details' | 'divider' | 'status' | 'next';
export interface BlockSpec {
  kind: BlockKind;
  group: 'text' | 'info' | 'progress' | 'decision';
  icon: IconName;
  labelKey: string;
  hintKey: string;
  fields: readonly FieldSpec[];
}

/** the words of a `status` block (STATE_WORDS in chat_blocks.py) */
export const STATE_WORDS = ['working', 'waiting', 'done', 'blocked', 'failed'] as const;

export const BLOCK_SPECS: Record<BlockKind, BlockSpec> = {
  header: { kind: 'header', group: 'text', icon: 'title', labelKey: 'blockHeader', hintKey: 'blockHeaderHint', fields: [{ key: 'text', labelKey: 'fieldTitle', kind: 'text', required: true, max: 120 }] },
  text: { kind: 'text', group: 'text', icon: 'description', labelKey: 'blockText', hintKey: 'blockTextHint', fields: [{ key: 'text', labelKey: 'fieldText', kind: 'text', required: true, max: 2000 }] },
  context: { kind: 'context', group: 'text', icon: 'format_quote', labelKey: 'blockContext', hintKey: 'blockContextHint', fields: [{ key: 'text', labelKey: 'fieldText', kind: 'text', required: true, max: 200 }] },
  code: { kind: 'code', group: 'text', icon: 'code', labelKey: 'blockCode', hintKey: 'blockCodeHint', fields: [{ key: 'text', labelKey: 'fieldCode', kind: 'text', required: true, max: 2000 }, { key: 'title', labelKey: 'fieldCodeTitle', kind: 'text', required: false, max: 40 }] },
  details: { kind: 'details', group: 'text', icon: 'unfold_more', labelKey: 'blockDetails', hintKey: 'blockDetailsHint', fields: [{ key: 'text', labelKey: 'fieldText', kind: 'text', required: true, max: 2000 }, { key: 'summary', labelKey: 'fieldSummary', kind: 'text', required: false, max: 80 }, { key: 'open', labelKey: 'fieldOpen', kind: 'yesno', required: false }] },
  divider: { kind: 'divider', group: 'info', icon: 'remove', labelKey: 'blockDivider', hintKey: 'blockDividerHint', fields: [] },
  status: { kind: 'status', group: 'progress', icon: 'tune', labelKey: 'blockStatus', hintKey: 'blockStatusHint', fields: [{ key: 'state', labelKey: 'fieldState', kind: 'word', required: true, words: STATE_WORDS }, { key: 'text', labelKey: 'fieldStatusText', kind: 'text', required: false, max: 80 }] },
  next: { kind: 'next', group: 'progress', icon: 'arrow_forward', labelKey: 'blockNext', hintKey: 'blockNextHint', fields: [{ key: 'text', labelKey: 'fieldNextText', kind: 'text', required: true, max: 160 }, { key: 'who', labelKey: 'fieldNextWho', kind: 'text', required: false, max: 40 }] },
};
export const BLOCK_ORDER: readonly BlockKind[] = ['header', 'text', 'context', 'code', 'details', 'divider', 'status', 'next'];
export const isKnownKind = (t: unknown): t is BlockKind => typeof t === 'string' && Object.prototype.hasOwnProperty.call(BLOCK_SPECS, t);

// ── the model ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** a field's value: a leaf (text · word — a word may be a variable chip) · a yes/no (fixed; `undefined` = the key is absent, which is not the same text as an explicit `false`) */
export type FieldValue = Leaf | boolean | undefined;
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
    else values[f.key] = undefined;
  }
  return { id, kind, values };
}

// ── model → what the server takes ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** one block as the recipe carries it (an empty optional field is left out · an empty required field is `""` so the server names it) */
export function blockToRecipe(b: BuilderBlock): Record<string, unknown> {
  if (b.kind === 'raw') return structuredClone(b.json);
  const out: Record<string, unknown> = { type: b.kind };
  for (const f of BLOCK_SPECS[b.kind].fields) {
    const v = b.values[f.key];
    if (f.kind === 'yesno') {
      if (typeof v === 'boolean') out[f.key] = v; // (an explicit false stays — only an absent key stays absent)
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
    if (v === undefined) { values[f.key] = []; continue; }
    if (typeof v !== 'string') return raw();
    const leaf = stringToLeaf(v);
    if (leaf === null) return raw();
    values[f.key] = leaf;
  }
  return { id, kind: type, values };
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
export const removeBlock = (m: BuilderModel, id: string): BuilderModel => ({ ...m, blocks: m.blocks.filter((b) => b.id !== id) });
export function moveBlock(m: BuilderModel, id: string, by: -1 | 1): BuilderModel {
  const i = m.blocks.findIndex((b) => b.id === id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= m.blocks.length) return m;
  const blocks = [...m.blocks];
  [blocks[i], blocks[j]] = [blocks[j]!, blocks[i]!];
  return { ...m, blocks };
}
export function setField(m: BuilderModel, id: string, key: string, value: FieldValue): BuilderModel {
  return { ...m, blocks: m.blocks.map((b) => (b.id === id && b.kind !== 'raw' ? { ...b, values: { ...b.values, [key]: value } } : b)) };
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
    else for (const v of Object.values(b.values)) if (Array.isArray(v)) leafVariables(v).forEach((n) => used.add(n));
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
    blocks: m.blocks.map((b) => (b.kind === 'raw' ? { ...b, json: swap(b.json) as Record<string, unknown> } : { ...b, values: Object.fromEntries(Object.entries(b.values).map(([k, v]) => [k, Array.isArray(v) ? v.map((p) => (isVar(p) && p.v === from ? { v: to } : p)) : v])) })),
  };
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
export type IssueCode = 'variableUnknown' | 'nameMissing' | 'nameInvalid' | 'titleMissing' | 'noBlocks' | 'fieldEmpty' | 'variableUnused' | 'variableNameInvalid' | 'variableNameTaken' | 'enumNoOptions';
export interface Issue { code: IssueCode; blockId?: string; blockIndex?: number; field?: string; variable?: string }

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
      if (!f.required) continue;
      const v = b.values[f.key];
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
export function refusalSlotIndex(detail: string): number | null {
  const m = /^slots\[(\d+)\]/.exec(detail);
  return m ? Number(m[1]) : null;
}

/** the key that starts the builder fresh: «no name» (a new template) and `?name=new` (a template NAMED new — the server's name rule takes it) must never share a key */
export const builderKey = (name: string | null): string => (name === null ? 'template:new' : `template:edit:${name}`);

/** the variable kinds the screen can edit now (the rest are kept as they are — W3) */
export const EDITABLE_SLOT_KINDS: readonly SlotKind[] = ['text', 'enum', 'int', 'bool'];
export const isEditableSlot = (s: CardTemplateSlot): boolean => (EDITABLE_SLOT_KINDS as readonly string[]).includes(s.kind);
