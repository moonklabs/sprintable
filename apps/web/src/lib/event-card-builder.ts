// story 5074 (K4b) (b) — the EVENT dialect of the card builder: an event definition's `block_template` (the v1 vocabulary header · text · fields · actions, `{{payload.X}}` / `{{ref.X}}` / `{{label.X}}` / `{{t.X}}`), as a model the
// builder screens can edit and as the exact JSON the server's gate (`validate_block_template` + `validate_block_template_refs`, event_definition_registry.py) takes. PURE: no React, no fetch.
//
// The rule it lives by is the card builder's «raw preservation»: anything not fully understood (a block type outside the four · an unknown key · a field row with an extra key · an action that is not `publish` …) keeps the block RAW and is written back
// IDENTICAL — an old definition opens and saves without losing a thing. The dialog keeps the ORIGINAL TEXT until the first edit, so an untouched open + save is byte-identical; after an edit the output is this file's canonical key order.
//
// `canPublishWith` answers the button picker's one question: «when this card's own payload is published as THAT event (the button posts `{ definition_key, payload: the card's payload }`), will the server's payload_schema check pass?»
// — `fits` (every payload the current schema allows passes) · `misfit` (some payload it allows is refused) · `unprovable` (the target schema has conditions beyond type / enum / required / additionalProperties that this function cannot decide).
// A contract file (contracts/event-block-template-shapes.json) is read by this file's tests AND by a backend test that feeds every case to the REAL server code — «fits» must pass there, «misfit» must be refused there.
import { isVar, newId, type Leaf, type RawBlock } from '@/lib/card-template-builder';

export type EventNamespace = 'payload' | 'ref' | 'label' | 't';
/** the one regular expression of the vocabulary (block-template.ts MUSTACHE_RE · the server's `_TEMPLATE_MUSTACHE_RE` reads the first two) */
const MUSTACHE = /\{\{(payload|ref|label|t)\.([a-zA-Z0-9_]+)\}\}/g;
/** what the server computes for `{{ref.X}}` (BLOCK_TEMPLATE_REF_VOCAB) */
export const EVENT_REF_VOCAB: readonly string[] = ['work_item'];

/** a text of the template → pieces: a `{{ns.name}}` token is a variable piece `{ v: 'ns.name' }`, everything else (even `{{ payload.x }}` with spaces, which no renderer reads) stays plain text */
export function eventStringToLeaf(s: string): Leaf {
  const out: Leaf = [];
  let last = 0;
  for (const m of s.matchAll(MUSTACHE)) {
    if (m.index! > last) out.push({ t: s.slice(last, m.index) });
    out.push({ v: `${m[1]}.${m[2]}` });
    last = m.index! + m[0].length;
  }
  if (last < s.length) out.push({ t: s.slice(last) });
  return out;
}
export const eventLeafToString = (leaf: Leaf): string => leaf.map((p) => (isVar(p) ? `{{${p.v}}}` : p.t)).join('');

export type EventBlockKind = 'header' | 'text' | 'fields' | 'actions';
export const EVENT_BLOCK_KINDS: readonly EventBlockKind[] = ['header', 'text', 'fields', 'actions'];
export interface EventFieldRow { label: Leaf; value: Leaf; /** `undefined` = the key is absent */ optional?: boolean }
export interface EventActionRow {
  label: string;
  definitionKey: string;
  /** `undefined` = no `auth` key at all */
  auth?: { humanOnly?: boolean; roles?: string[] };
}
export type EventBlock =
  | { id: string; kind: 'header' | 'text'; text: Leaf }
  | { id: string; kind: 'fields'; rows: EventFieldRow[] }
  | { id: string; kind: 'actions'; rows: EventActionRow[] }
  | RawBlock;
export interface EventTemplateModel { blocks: EventBlock[] }

const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const onlyKeys = (o: Record<string, unknown>, allowed: readonly string[]) => Object.keys(o).every((k) => allowed.includes(k));

function actionRowOf(a: unknown): EventActionRow | null {
  if (!isPlain(a) || !onlyKeys(a, ['label', 'action', 'definition_key', 'auth'])) return null;
  if (a.action !== 'publish' || typeof a.label !== 'string' || typeof a.definition_key !== 'string') return null;
  const row: EventActionRow = { label: a.label, definitionKey: a.definition_key };
  if (a.auth !== undefined) {
    const au = a.auth;
    if (!isPlain(au) || !onlyKeys(au, ['human_only', 'role'])) return null;
    if (au.human_only !== undefined && typeof au.human_only !== 'boolean') return null;
    if (au.role !== undefined && !(Array.isArray(au.role) && au.role.every((r) => typeof r === 'string'))) return null;
    row.auth = {};
    if (au.human_only !== undefined) row.auth.humanOnly = au.human_only;
    if (au.role !== undefined) row.auth.roles = [...(au.role as string[])];
  }
  return row;
}

function toBlock(json: Record<string, unknown>): EventBlock {
  const raw = (): RawBlock => ({ id: newId(), kind: 'raw', json });
  if (json.type === 'header' || json.type === 'text') {
    if (!onlyKeys(json, ['type', 'text']) || typeof json.text !== 'string') return raw();
    return { id: newId(), kind: json.type, text: eventStringToLeaf(json.text) };
  }
  if (json.type === 'fields') {
    if (!onlyKeys(json, ['type', 'fields']) || !Array.isArray(json.fields)) return raw();
    const rows: EventFieldRow[] = [];
    for (const f of json.fields) {
      if (!isPlain(f) || !onlyKeys(f, ['label', 'value', 'optional']) || typeof f.label !== 'string' || typeof f.value !== 'string') return raw();
      if (f.optional !== undefined && typeof f.optional !== 'boolean') return raw();
      rows.push({ label: eventStringToLeaf(f.label), value: eventStringToLeaf(f.value), ...(f.optional !== undefined ? { optional: f.optional } : {}) });
    }
    return { id: newId(), kind: 'fields', rows };
  }
  if (json.type === 'actions') {
    if (!onlyKeys(json, ['type', 'actions']) || !Array.isArray(json.actions)) return raw();
    const rows: EventActionRow[] = [];
    for (const a of json.actions) { const r = actionRowOf(a); if (!r) return raw(); rows.push(r); }
    return { id: newId(), kind: 'actions', rows };
  }
  return raw();
}

export type ParsedEventTemplate = { kind: 'ok'; model: EventTemplateModel } | { kind: 'unreadable'; reason: 'json' | 'shape' };

/** the dialog's `blockTemplate` text → the model. Empty text = no template (0 blocks). Text that is not JSON, or not `{ blocks: [object …] }`, cannot be shown as blocks: the screen then offers the JSON view only. */
export function parseEventTemplate(text: string): ParsedEventTemplate {
  if (text.trim() === '') return { kind: 'ok', model: { blocks: [] } };
  let json: unknown;
  try { json = JSON.parse(text); } catch { return { kind: 'unreadable', reason: 'json' }; }
  if (!isPlain(json) || !Array.isArray(json.blocks) || !json.blocks.every(isPlain)) return { kind: 'unreadable', reason: 'shape' };
  if (!onlyKeys(json, ['blocks'])) return { kind: 'unreadable', reason: 'shape' }; // (a template with other top-level keys is the JSON view's)
  return { kind: 'ok', model: { blocks: (json.blocks as Record<string, unknown>[]).map(toBlock) } };
}

function blockToJson(b: EventBlock): Record<string, unknown> {
  if (b.kind === 'raw') return b.json;
  if (b.kind === 'fields') return { type: 'fields', fields: b.rows.map((r) => ({ label: eventLeafToString(r.label), value: eventLeafToString(r.value), ...(r.optional !== undefined ? { optional: r.optional } : {}) })) };
  if (b.kind === 'actions') {
    return {
      type: 'actions',
      actions: b.rows.map((r) => ({
        label: r.label, action: 'publish', definition_key: r.definitionKey,
        ...(r.auth ? { auth: { ...(r.auth.humanOnly !== undefined ? { human_only: r.auth.humanOnly } : {}), ...(r.auth.roles !== undefined ? { role: r.auth.roles } : {}) } } : {}),
      })),
    };
  }
  return { type: b.kind, text: eventLeafToString(b.text) };
}
export const toEventTemplate = (m: EventTemplateModel): { blocks: Record<string, unknown>[] } => ({ blocks: m.blocks.map(blockToJson) });
/** the text the dialog stores: `''` when there is no block (the dialog sends `null` for blank), else the same two-space JSON it shows */
export const serializeEventTemplate = (m: EventTemplateModel): string => (m.blocks.length === 0 ? '' : JSON.stringify(toEventTemplate(m), null, 2));

/** JSON with every object's keys sorted — two templates that mean the same compare equal whatever order a database or a person wrote the keys in */
export function canonicalJson(v: unknown): string {
  const sort = (x: unknown): unknown => (Array.isArray(x) ? x.map(sort) : isPlain(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sort(x[k])])) : x);
  return JSON.stringify(sort(v));
}

// ── editing (each returns a NEW model) ────────────────────────────────────────────────────────────────────────────────────────────────
export function newEventBlock(kind: EventBlockKind, id: string = newId()): EventBlock {
  if (kind === 'header' || kind === 'text') return { id, kind, text: [] };
  if (kind === 'fields') return { id, kind, rows: [{ label: [], value: [] }] };
  return { id, kind, rows: [{ label: '', definitionKey: '' }] };
}
const mapBlock = (m: EventTemplateModel, id: string, f: (b: EventBlock) => EventBlock): EventTemplateModel => ({ ...m, blocks: m.blocks.map((b) => (b.id === id ? f(b) : b)) });

export const setBlockText = (m: EventTemplateModel, id: string, text: Leaf): EventTemplateModel =>
  mapBlock(m, id, (b) => (b.kind === 'header' || b.kind === 'text' ? { ...b, text } : b));

export function updateFieldRow(m: EventTemplateModel, id: string, index: number, patch: Partial<EventFieldRow>): EventTemplateModel {
  return mapBlock(m, id, (b) => (b.kind === 'fields' ? { ...b, rows: b.rows.map((r, i) => (i === index ? { ...r, ...patch } : r)) } : b));
}
export const addFieldRow = (m: EventTemplateModel, id: string): EventTemplateModel => mapBlock(m, id, (b) => (b.kind === 'fields' ? { ...b, rows: [...b.rows, { label: [], value: [] }] } : b));

/** the patch of an action row: `humanOnly` / `roles` set the `auth`; when nothing is limited any more the `auth` key goes away (a template carries no empty `auth`) */
export interface ActionPatch { label?: string; definitionKey?: string; humanOnly?: boolean; roles?: string[] }
export function updateActionRow(m: EventTemplateModel, id: string, index: number, patch: ActionPatch): EventTemplateModel {
  return mapBlock(m, id, (b) => {
    if (b.kind !== 'actions') return b;
    return { ...b, rows: b.rows.map((r, i) => {
      if (i !== index) return r;
      const next: EventActionRow = { label: patch.label ?? r.label, definitionKey: patch.definitionKey ?? r.definitionKey };
      const humanOnly = patch.humanOnly !== undefined ? patch.humanOnly : r.auth?.humanOnly;
      const roles = patch.roles !== undefined ? patch.roles : r.auth?.roles;
      const hasAuth = humanOnly === true || (roles !== undefined && roles.length > 0);
      if (hasAuth) next.auth = { ...(humanOnly !== undefined ? { humanOnly } : {}), ...(roles !== undefined && roles.length > 0 ? { roles } : {}) };
      return next;
    }) };
  });
}
export const addActionRow = (m: EventTemplateModel, id: string): EventTemplateModel => mapBlock(m, id, (b) => (b.kind === 'actions' ? { ...b, rows: [...b.rows, { label: '', definitionKey: '' }] } : b));
/** a row taken out of a fields / actions block (the block itself stays; the screen says the block needs a row) */
export function removeRow(m: EventTemplateModel, id: string, index: number): EventTemplateModel {
  return mapBlock(m, id, (b) => (b.kind === 'fields' ? { ...b, rows: b.rows.filter((_, i) => i !== index) } : b.kind === 'actions' ? { ...b, rows: b.rows.filter((_, i) => i !== index) } : b));
}

// ── what the server's gate would refuse (said before the save) ────────────────────────────────────────────────────────────────────────
export type EventIssueCode = 'textEmpty' | 'fieldsNoRows' | 'actionsNoRows' | 'actionLabelEmpty' | 'actionKeyEmpty' | 'payloadUnknown' | 'refUnknown';
export interface EventIssue { code: EventIssueCode; blockIndex: number; rowIndex?: number; name?: string }
const leavesOf = (b: EventBlock): Leaf[] => (b.kind === 'header' || b.kind === 'text' ? [b.text] : b.kind === 'fields' ? b.rows.flatMap((r) => [r.label, r.value]) : []);

/** `payloadNames` = the keys of the event's own payload_schema (`null` = that schema cannot be read: the cross-check is skipped, the server still does it) */
export function eventIssues(m: EventTemplateModel, payloadNames: readonly string[] | null): EventIssue[] {
  const out: EventIssue[] = [];
  m.blocks.forEach((b, blockIndex) => {
    if (b.kind === 'raw') return;
    if ((b.kind === 'header' || b.kind === 'text') && eventLeafToString(b.text).trim() === '') out.push({ code: 'textEmpty', blockIndex });
    if (b.kind === 'fields' && b.rows.length === 0) out.push({ code: 'fieldsNoRows', blockIndex });
    if (b.kind === 'actions') {
      if (b.rows.length === 0) out.push({ code: 'actionsNoRows', blockIndex });
      b.rows.forEach((r, rowIndex) => {
        if (r.label.trim() === '') out.push({ code: 'actionLabelEmpty', blockIndex, rowIndex });
        if (r.definitionKey.trim() === '') out.push({ code: 'actionKeyEmpty', blockIndex, rowIndex });
      });
    }
    // the server reads the namespaces `payload` and `ref` only (label · t are free): a payload key the event does not have, a ref kind the server cannot compute
    const seen = new Set<string>();
    for (const leaf of leavesOf(b)) {
      for (const p of leaf) {
        if (!isVar(p) || seen.has(p.v)) continue;
        seen.add(p.v);
        const [ns, ...rest] = p.v.split('.');
        const name = rest.join('.');
        if (ns === 'payload' && payloadNames !== null && !payloadNames.includes(name)) out.push({ code: 'payloadUnknown', blockIndex, name });
        if (ns === 'ref' && !EVENT_REF_VOCAB.includes(name)) out.push({ code: 'refUnknown', blockIndex, name });
      }
    }
  });
  return out;
}

// ── the event's own fields (the variable source) ──────────────────────────────────────────────────────────────────────────────────────
export interface PayloadField { name: string; type: string | null; required: boolean; enum: string[] | null }
/** the keys of a payload_schema TEXT (the dialog's payload field); `null` when it is not a JSON object — the picker then offers no payload chips and says so */
export function payloadFieldsOf(schemaText: string): PayloadField[] | null {
  let s: unknown;
  try { s = JSON.parse(schemaText); } catch { return null; }
  if (!isPlain(s)) return null;
  const props = isPlain(s.properties) ? s.properties : {};
  const req = Array.isArray(s.required) ? (s.required as unknown[]).filter((x): x is string => typeof x === 'string') : [];
  return Object.keys(props).map((name) => {
    const p = isPlain(props[name]) ? (props[name] as Record<string, unknown>) : {};
    return {
      name, type: typeof p.type === 'string' ? p.type : null, required: req.includes(name),
      enum: Array.isArray(p.enum) && p.enum.every((x) => typeof x === 'string') ? (p.enum as string[]) : null,
    };
  });
}

// ── can THIS card's payload be published as THAT event? ───────────────────────────────────────────────────────────────────────────────
export type PublishVerdict = 'fits' | 'misfit' | 'unprovable';
export type PublishReasonCode = 'required' | 'extra' | 'type' | 'enum' | 'unprovable';
export interface PublishReason { code: PublishReasonCode; key: string; /** the keyword that cannot be decided (code `unprovable`) */ keyword?: string }
export interface PublishFit { verdict: PublishVerdict; reasons: PublishReason[] }
type Schema = Record<string, unknown>;

/** the keywords that decide on their own at the top of a schema (anything else there — allOf · oneOf · patternProperties · minProperties · if/then … — is beyond this function) */
const TOP_UNDERSTOOD = new Set(['$schema', '$id', 'title', 'description', 'type', 'properties', 'required', 'additionalProperties']);
/** the keywords of one property this function reads itself; the rest are decided only when the current property carries the very same condition */
const PROP_READ = new Set(['type', 'enum', 'title', 'description', 'default', 'examples']);

const typesOf = (t: unknown): string[] | null => (typeof t === 'string' ? [t] : Array.isArray(t) && t.every((x) => typeof x === 'string') ? (t as string[]) : null);
const sameJson = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);

/** every JSON value type (`integer` is inside `number`) — a target `type` that lists all of them refuses nothing */
const typeTakesAll = (tt: string[]) => ['string', 'number', 'boolean', 'null', 'object', 'array'].every((x) => tt.includes(x));
/** does the type list of a TARGET property take this value (JSON Schema: a whole number is both `integer` and `number`) */
const typeTakesValue = (tt: string[], v: unknown): boolean => {
  if (v === null) return tt.includes('null');
  if (Array.isArray(v)) return tt.includes('array');
  if (typeof v === 'number') return tt.includes('number') || (Number.isInteger(v) && tt.includes('integer'));
  return tt.includes(typeof v);
};
/** a property's schema as an object: `true` (boolean schema) = anything = `{}` · `false` / null / anything else = not read here (null) */
const schemaOf = (v: unknown): Schema | null => (isPlain(v) ? (v as Schema) : v === true ? {} : null);
/** the schemas come from JSON a person wrote: `in` would also find `toString` · `constructor` … on the prototype — only the object's OWN keys are keys */
const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
/** pairs of words that bound one thing from below and above */
const RANGES: [string, string][] = [['minimum', 'maximum'], ['exclusiveMinimum', 'exclusiveMaximum'], ['minLength', 'maxLength'], ['minItems', 'maxItems'], ['minProperties', 'maxProperties']];
/**
 * does this property's schema contradict ITSELF so that no value can satisfy it? Only the contradictions that can be seen from the words read here (type · enum · const · a lower bound above its upper bound). `misfit` is a claim of a counter-example — a value `current` allows — so it is never claimed for a key whose schema is plainly empty. (Deeper contradictions — a pattern no enum value matches … — are not seen: the known limit.)
 */
const unsatisfiable = (p: Schema): boolean => {
  const ct = typesOf(p.type);
  if (Array.isArray(p.enum) && !(p.enum as unknown[]).some((v) => (ct ? typeTakesValue(ct, v) : true))) return true;
  if (has(p, 'const')) {
    if (ct && !typeTakesValue(ct, p.const)) return true;
    if (Array.isArray(p.enum) && !(p.enum as unknown[]).some((w) => sameJson(w, p.const))) return true;
  }
  return RANGES.some(([lo, hi]) => typeof p[lo] === 'number' && typeof p[hi] === 'number' && (p[lo] as number) > (p[hi] as number));
};
/** the words of a property that say nothing about which values are allowed */
const NOTE_ONLY = new Set(['title', 'description', 'default', 'examples']);

/**
 * `current` = the schema of the event the card is (its payload is what the button posts) · `target` = the event the button publishes.
 * `misfit` is claimed only when a counter-example exists (a payload `current` allows that `target` refuses): a key the target requires but current does not always carry · a key current may carry that a closed target does not know · a type or an enum the target does not take.
 * a key only the target lists, with conditions of its own, is `unprovable` when current is not closed (it may carry any value there) · `fits` only when nothing the target checks can fail: every condition of a shared key is a type / enum read above, or the very same condition current already puts on it. Otherwise `unprovable` — also when current itself says something this function does not read (a counter-example could be ruled out by it).
 */
export function canPublishWith(current: Schema, target: Schema): PublishFit {
  const misfit: PublishReason[] = [];
  const unprovable: PublishReason[] = [];
  const curProps = isPlain(current.properties) ? (current.properties as Record<string, unknown>) : {};
  const tgtProps = isPlain(target.properties) ? (target.properties as Record<string, unknown>) : {};
  const curReq = Array.isArray(current.required) ? (current.required as unknown[]).filter((x): x is string => typeof x === 'string') : [];
  const tgtReq = Array.isArray(target.required) ? (target.required as unknown[]).filter((x): x is string => typeof x === 'string') : [];
  // a closed current that requires a key it does not list admits NO payload at all — there is no counter-example to name (nor anything to «fit»)
  if (current.additionalProperties === false) {
    const unlisted = curReq.find((k) => !has(curProps, k));
    if (unlisted !== undefined) return { verdict: 'unprovable', reasons: [{ code: 'unprovable', key: unlisted, keyword: 'required' }] };
  }
  for (const k of tgtReq) if (!curReq.includes(k)) misfit.push({ code: 'required', key: k });
  const closed = target.additionalProperties === false;
  // how current treats a key it does not list: closed = never carried · open (absent / true) = any value · a schema = some values (beyond this check)
  const curAdd = current.additionalProperties;
  const curOpen = curAdd === undefined || curAdd === true;
  const curSchemaAdd = curAdd !== undefined && typeof curAdd !== 'boolean';
  // a closed target refuses any key it does not list: a CURRENT schema that is open may carry any such key (the counter-example exists) · one with a schema for the rest may or may not
  if (closed && curOpen) misfit.push({ code: 'extra', key: '*' });
  else if (closed && curSchemaAdd) unprovable.push({ code: 'unprovable', key: '*', keyword: 'additionalProperties' });
  if (target.type !== undefined && target.type !== 'object') unprovable.push({ code: 'unprovable', key: '', keyword: 'type' });
  // a target that takes only objects: a current that does not say «object» at the top lets through values that are not objects (`{}` takes «x») — never «fits»
  if (target.type === 'object') {
    const cty = typesOf(current.type);
    if (!cty || !cty.every((x) => x === 'object')) unprovable.push({ code: 'unprovable', key: '', keyword: 'type' });
  }
  for (const kw of Object.keys(target)) if (!TOP_UNDERSTOOD.has(kw)) unprovable.push({ code: 'unprovable', key: '', keyword: kw });
  if (target.additionalProperties !== undefined && typeof target.additionalProperties !== 'boolean') unprovable.push({ code: 'unprovable', key: '', keyword: 'additionalProperties' });
  const currentUnreadTop = Object.keys(current).some((kw) => !TOP_UNDERSTOOD.has(kw));
  // one key both schemas list (cp = current's schema of it · tp = the target's)
  const fitKey = (k: string, cp: Schema, tp: Schema) => {
    const ct = typesOf(cp.type); const tt = typesOf(tp.type);
    // (current's own other conditions — const · pattern · … — could leave no value outside the target's: then no counter-example is claimed)
    const cpOnlyNotes = Object.keys(cp).every((kw) => PROP_READ.has(kw));
    if (Array.isArray(cp.enum)) {
      // current lists its values: each one its own type takes is a payload value. Other conditions of its own (they may rule values out) = no counter-example can be named
      const vals = (cp.enum as unknown[]).filter((v) => (ct ? typeTakesValue(ct, v) : true));
      if (!cpOnlyNotes) { unprovable.push({ code: 'unprovable', key: k, keyword: 'enum' }); return; }
      const outOfList = Array.isArray(tp.enum) && vals.some((v) => !(tp.enum as unknown[]).some((w) => sameJson(v, w)));
      if (outOfList || (tt && vals.some((v) => !typeTakesValue(tt, v)))) { misfit.push({ code: outOfList ? 'enum' : 'type', key: k }); return; }
    } else {
      if (tt && !typeTakesAll(tt)) {
        if (ct) {
          if (!ct.every((x) => tt.includes(x) || (x === 'integer' && tt.includes('number')))) { misfit.push({ code: 'type', key: k }); return; }
        } else if (cpOnlyNotes) { misfit.push({ code: 'type', key: k }); return; }
        else unprovable.push({ code: 'unprovable', key: k, keyword: 'type' });
      }
      if (Array.isArray(tp.enum)) {
        const inEnum = (v: unknown) => (tp.enum as unknown[]).some((w) => sameJson(v, w));
        // current has no list of values: when its type has endlessly many values (or none is named) some value is outside the target's list; boolean / null have two / one value to look at
        const finite = ct !== null && ct.every((x) => x === 'boolean' || x === 'null');
        if (!finite) { if (cpOnlyNotes) { misfit.push({ code: 'enum', key: k }); return; } unprovable.push({ code: 'unprovable', key: k, keyword: 'enum' }); }
        else if (ct!.some((x) => (x === 'boolean' ? [true, false] : [null]).some((v) => !inEnum(v)))) { misfit.push({ code: 'enum', key: k }); return; }
      }
    }
    for (const kw of Object.keys(tp)) {
      if (PROP_READ.has(kw)) continue;
      if (!has(cp, kw) || !sameJson(cp[kw], tp[kw])) unprovable.push({ code: 'unprovable', key: k, keyword: kw });
    }
  };
  for (const k of Object.keys(curProps)) {
    const cp = schemaOf(curProps[k]);
    if (!cp || unsatisfiable(cp)) { unprovable.push({ code: 'unprovable', key: k, keyword: 'schema' }); continue; }
    if (!has(tgtProps, k)) { if (closed) misfit.push({ code: 'extra', key: k }); continue; }
    const tp = schemaOf(tgtProps[k]);
    if (!tp) { unprovable.push({ code: 'unprovable', key: k, keyword: 'schema' }); continue; }
    fitKey(k, cp, tp);
  }
  // the target's own keys that current does not list: a CLOSED current never carries them · an open one may carry any value · a current with a schema for the rest, some value
  for (const k of Object.keys(tgtProps)) {
    if (has(curProps, k) || curAdd === false) continue;
    const tp = schemaOf(tgtProps[k]);
    if (!tp) { unprovable.push({ code: 'unprovable', key: k, keyword: 'schema' }); continue; }
    if (Object.keys(tp).every((kw) => NOTE_ONLY.has(kw))) continue;
    // (PO: not a misfit — that would shut the common shape; but never «fits» either: current may carry any value under the key, the target would refuse a wrong one)
    unprovable.push({ code: 'unprovable', key: k, keyword: curOpen ? 'type' : 'additionalProperties' });
  }
  // current says something at the top this function does not read (patternProperties · oneOf · if/then · unevaluatedProperties …): it may let in keys or values the lists above never saw — no counter-example can be named, and «fits» cannot be said
  if (currentUnreadTop) {
    const reasons: PublishReason[] = [...misfit.map((r) => ({ code: 'unprovable' as const, key: r.key, keyword: 'current' })), ...unprovable];
    if (reasons.length === 0) reasons.push({ code: 'unprovable', key: '', keyword: Object.keys(current).find((kw) => !TOP_UNDERSTOOD.has(kw)) });
    return { verdict: 'unprovable', reasons };
  }
  if (misfit.length > 0) return { verdict: 'misfit', reasons: misfit };
  if (unprovable.length > 0) return { verdict: 'unprovable', reasons: unprovable };
  return { verdict: 'fits', reasons: [] };
}

// ── the button's target list (PO): the SAME list the server judges a press against — enabled org events ∪ platform defaults (org wins) — shown whole, never hidden ─────────────────────
/** one event definition as the events page lists it (GET /api/events/definitions): disabled ones are in the list too */
export interface TargetDef { key: string; name?: string | null; org_id: string | null; enabled: boolean; payload_schema: Record<string, unknown> }
/** `fits` = can be picked · `unprovable` = can be picked, with the line «the server may refuse» · `dimmed` = shown with its reason, cannot be picked */
export type TargetState = 'fits' | 'unprovable' | 'dimmed';
/** why a target is dimmed: off · covered by this organisation's own event of the same key (the server uses that one) · or the first counter-example of the check */
export type TargetWhy = { code: 'disabled' } | { code: 'shadowed' } | { code: PublishReasonCode; key: string };
export interface TargetChoice { key: string; name: string; platform: boolean; state: TargetState; /** why it is dimmed (the first reason) · null when it can be picked */ why: TargetWhy | null }
const STATE_ORDER: Record<TargetState, number> = { fits: 0, unprovable: 1, dimmed: 2 };

/**
 * the definition a press of `key` REALLY uses — the server's own rule (events.py `_enabled_event_definition`): among the ENABLED ones of that key this organisation's own comes before the platform default; none enabled = none (the server answers 404).
 * (An organisation's event that is turned off lets the platform default of the same key through.) Everything below reads a key through this one rule, so the list and the warning cannot say what the server would not do.
 */
export function effectiveDefinition(defs: readonly TargetDef[], key: string): TargetDef | null {
  const on = defs.filter((d) => d.key === key && d.enabled);
  return on.find((d) => d.org_id !== null) ?? on.find((d) => d.org_id === null) ?? null;
}

/** the schema check of ONE target (null = the card's own schema cannot be read: nothing can be proven) */
function judge(def: TargetDef, current: Schema | null): { state: TargetState; why: TargetWhy | null } {
  if (!current) return { state: 'unprovable', why: null };
  const r = canPublishWith(current, def.payload_schema);
  if (r.verdict === 'fits') return { state: 'fits', why: null };
  if (r.verdict === 'unprovable') return { state: 'unprovable', why: null };
  const first = r.reasons[0]!;
  return { state: 'dimmed', why: { code: first.code, key: first.key } };
}

/** the state of ONE row of the list (`all` = the whole list: a row covered by the organisation's own event of the same key is not what a press uses) */
export function targetState(def: TargetDef, current: Schema | null, all: readonly TargetDef[] = [def]): { state: TargetState; why: TargetWhy | null } {
  if (!def.enabled) return { state: 'dimmed', why: { code: 'disabled' } };
  if (effectiveDefinition(all, def.key) !== def) return { state: 'dimmed', why: { code: 'shadowed' } };
  return judge(def, current);
}

/** the picker's list: «this organisation» and «platform defaults» (platform = `org_id` null), each with what can be picked first, then what only may work, then what is shown dimmed */
export function targetChoices(defs: readonly TargetDef[], current: Schema | null): { org: TargetChoice[]; platform: TargetChoice[] } {
  const all: TargetChoice[] = defs.map((d) => ({ key: d.key, name: d.name?.trim() || d.key, platform: d.org_id === null, ...targetState(d, current, defs) }));
  const order = (a: TargetChoice, b: TargetChoice) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.name.localeCompare(b.name) || a.key.localeCompare(b.key);
  return { org: all.filter((c) => !c.platform).sort(order), platform: all.filter((c) => c.platform).sort(order) };
}

/** what to say under a button whose key is already chosen (the list or the schema may have changed since): nothing · a warning — never a block on saving. The key is read as the server reads it (`effectiveDefinition`). */
export type ChosenStatus = 'ok' | 'unprovable' | 'misfit' | 'disabled' | 'unknown';
export function chosenStatus(key: string, defs: readonly TargetDef[], current: Schema | null): { status: ChosenStatus; why: TargetWhy | null } {
  if (key.trim() === '') return { status: 'ok', why: null };
  const def = effectiveDefinition(defs, key);
  if (!def) return defs.some((d) => d.key === key) ? { status: 'disabled', why: { code: 'disabled' } } : { status: 'unknown', why: null };
  const s = judge(def, current);
  if (s.state === 'fits') return { status: 'ok', why: null };
  if (s.state === 'unprovable') return { status: 'unprovable', why: null };
  return { status: 'misfit', why: s.why };
}
