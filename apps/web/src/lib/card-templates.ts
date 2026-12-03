// story 5064 (K4) — an ORGANISATION's own card templates (the forms an agent sends as «a name + values»): the shapes the list answers with and the calls the screen makes.
// The server (`/api/v2/chat-presets`, through the BFF `/api/chat-presets`) answers `{ data: [...] }`: the product's forms first (`source: 'builtin'`), then this organisation's own (`source: 'org'`).
import { fetchWithAuth } from '@/lib/db/client';

/** the closed list of variable kinds the server takes (`SLOT_KINDS` in org_chat_presets.py) */
export type SlotKind = 'text' | 'enum' | 'list' | 'ref' | 'int' | 'bool' | 'strings' | 'grid' | 'numbers';

/** one variable as the list serves it (and as a saved template stores it) */
export interface CardTemplateSlot {
  name: string;
  kind: SlotKind;
  required: boolean;
  hint?: string;
  options?: string[];
  range?: [number, number];
  max_entries?: number;
  item?: CardTemplateSlot[];
}

export interface CardTemplate {
  /** the full name an agent calls: `org.<short>` */
  name: string;
  title: { ko: string; en: string };
  about: string;
  slots: CardTemplateSlot[];
  source: 'builtin' | 'org';
  /** the template can no longer be spread (the block vocabulary moved under it): the card goes out as words */
  broken?: boolean;
  broken_reason?: string;
  blocks?: Record<string, unknown>[];
  version?: number;
  updated_at?: string;
  /** a member id */
  updated_by?: string;
}

export interface CardTemplateList {
  /** this organisation's own templates, in the order the server gave */
  org: CardTemplate[];
  /** how many of the product's own (built-in) templates there are — they are always usable */
  builtinCount: number;
}

/** `org.release_note` → `release_note` */
export function shortName(full: string): string {
  return full.startsWith('org.') ? full.slice('org.'.length) : full;
}

/** the words an admin sees for a template: the title in the viewer's language, else the other one, else the short name */
export function templateTitle(t: CardTemplate, locale: string): string {
  const own = locale === 'en' ? t.title.en : t.title.ko;
  return own || t.title.ko || t.title.en || shortName(t.name);
}

export class CardTemplateError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function failure(res: Response): Promise<CardTemplateError> {
  const body = await res.json().catch(() => null) as { detail?: unknown; error?: { message?: string } } | null;
  const detail = typeof body?.detail === 'string' ? body.detail : body?.error?.message;
  return new CardTemplateError(res.status, detail ?? `HTTP ${res.status}`);
}

export async function fetchCardTemplates(): Promise<CardTemplateList> {
  const res = await fetchWithAuth('/api/chat-presets');
  if (!res.ok) throw await failure(res);
  const json = await res.json() as { data: CardTemplate[] };
  const all = json.data;
  return { org: all.filter((t) => t.source === 'org'), builtinCount: all.filter((t) => t.source === 'builtin').length };
}

export async function deleteCardTemplate(short: string): Promise<void> {
  const res = await fetchWithAuth(`/api/chat-presets/${encodeURIComponent(short)}`, { method: 'DELETE' });
  if (!res.ok) throw await failure(res);
}

/** save a copy under a new short name (the same variables and blocks) */
export async function duplicateCardTemplate(from: CardTemplate, newShort: string): Promise<void> {
  const res = await fetchWithAuth('/api/chat-presets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: newShort, title: from.title.ko, about: from.about, slots: from.slots, blocks: from.blocks ?? [] }),
  });
  if (!res.ok) throw await failure(res);
}

/** a first guess for the name of a copy: `<short>_copy`, cut to the 40 characters a name may have */
export function copyName(short: string): string {
  return `${short}_copy`.slice(0, 40);
}

/** the server's rule for a template name: a lowercase word (a-z · 0-9 · _), 2..40 characters, starting with a letter (`NAME_RE` in org_chat_presets.py) */
export const NAME_PATTERN = /^[a-z][a-z0-9_]{1,39}$/;

/**
 * THE sample rule (one for both previews and for «what the agent sends»): every variable stands in as ITS OWN NAME — the one word on this screen that is never in the wrong language and always says
 * where the variable lands (a text → `title` · a list of texts → `[cols]` · a list of rows → `[{label: "label"}]`); an enum shows its first word, a number its lowest value. The server's own sample
 * («Sample» · a fixed id) is not used: it showed an English word on a Korean screen and a different word than the other preview.
 * `mode: 'preview'` differs in ONE thing — a linked item needs an id the server accepts (a UUID); the shape the agent reads keeps the readable `<id>`.
 * A sample word is the name cut to 12 characters: a variable name may have 32, and the smallest text limit of a block is 12 (a metric's unit) — a longer sample would make the preview itself refused. (An enum shows its own
 * first option, uncut: the server takes only a word from the list.)
 * `width` is how many cells a grid row (or entries a list) needs to fit the block that takes it whole (see `sampleSizes`).
 */
export const SAMPLE_WORD_MAX = 12;
export const sampleWord = (name: string): string => name.slice(0, SAMPLE_WORD_MAX);
export const PREVIEW_SAMPLE_UUID = '00000000-0000-4000-8000-000000000001';
export function sampleValue(s: CardTemplateSlot, mode: 'send' | 'preview' = 'send', width = 1): unknown {
  const cells = (): string[] => Array.from({ length: Math.max(1, width) }, () => sampleWord(s.name));
  switch (s.kind) {
    case 'text': return sampleWord(s.name);
    case 'enum': return s.options?.[0] ?? '';
    case 'int': return s.range?.[0] ?? 1;
    case 'bool': return true;
    case 'strings': return cells();
    case 'numbers': return Array.from({ length: Math.max(1, width) }, (_, i) => i + 1);
    case 'grid': return [cells()];
    case 'ref': return { kind: 'story', ref: mode === 'preview' ? PREVIEW_SAMPLE_UUID : '<id>' };
    case 'list': return [Object.fromEntries((s.item ?? []).map((i) => [i.name, sampleValue(i, mode)]))];
    default: return null;
  }
}

/** how wide / long the sample of a list-like variable must be to fit the block that takes it whole — and to fit the variable paired with it in that block: a table with TYPED columns needs rows of exactly that many cells · a chart with TYPED labels needs one number per label (the server refuses any other count) */
export function sampleSizes(blocks: Record<string, unknown>[]): Record<string, number> {
  const sizes: Record<string, number> = {};
  const whole = (x: unknown): string | null => { const m = typeof x === 'string' ? /^\{\{\s*([a-z][a-z0-9_]*)\s*\}\}$/.exec(x) : null; return m ? m[1]! : null; };
  const seriesPoints = (b: Record<string, unknown>): string[] => (Array.isArray(b.series) ? (b.series as Record<string, unknown>[]).map((s) => whole(s?.points)).filter((p): p is string => p !== null) : []);
  // 1) TYPED column heads / labels size the list that fills them (a table's grid rows · a chart's series points)
  for (const b of blocks) {
    if (b.type === 'table' && Array.isArray(b.columns) && b.columns.length > 0) { const g = whole(b.rows); if (g) sizes[g] ??= b.columns.length; } // (the FIRST block that sizes a variable wins — two blocks that need different sizes cannot both be met by any value: the later one is the one the server names)
    if (b.type === 'chart' && Array.isArray(b.labels) && b.labels.length > 0) for (const p of seriesPoints(b)) sizes[p] ??= b.labels.length;
  }
  // 2) heads / labels that are themselves a variable are as many words as the list paired with them (a template that uses the same numbers variable in a chart with typed labels AND in one with labels from a variable must fit both)
  for (const b of blocks) {
    if (b.type === 'table') { const c = whole(b.columns); const g = whole(b.rows); if (c && g && sizes[g] !== undefined) sizes[c] = sizes[g]!; }
    if (b.type === 'chart') { const l = whole(b.labels); const p = seriesPoints(b).find((n) => sizes[n] !== undefined); if (l && p) sizes[l] = sizes[p]!; }
  }
  return sizes;
}

/** the sample values of a template's variables — every variable, or only the required ones (the second preview) — by the one rule above */
export function sampleValues(definition: TemplateDefinition, opts: { onlyRequired?: boolean; mode?: 'send' | 'preview' } = {}): Record<string, unknown> {
  const sizes = sampleSizes(definition.blocks);
  return Object.fromEntries(definition.slots.filter((s) => !opts.onlyRequired || s.required).map((s) => [s.name, sampleValue(s, opts.mode ?? 'send', sizes[s.name])]));
}

/** the call an agent makes for this template: `preset` + `values` as text */
export function callShape(t: CardTemplate): string {
  const values = sampleValues({ slots: t.slots, blocks: (t.blocks ?? []) as Record<string, unknown>[] });
  return `preset: ${JSON.stringify(t.name)}\nvalues: ${JSON.stringify(values, null, 2)}`;
}

// ── W2: the builder's calls ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface TemplateDefinition { slots: CardTemplateSlot[]; blocks: Record<string, unknown>[] }

/** save a NEW template (`POST`) or an edit of an existing one (`PUT` by its short name) — the server's 409 (name taken) · 422 (where it does not fit) come back as a `CardTemplateError` carrying its text */
export async function saveCardTemplate(args: { name: string; title: string; about: string; definition: TemplateDefinition; isNew: boolean }): Promise<CardTemplate> {
  const body = { title: args.title.trim(), about: args.about.trim(), slots: args.definition.slots, blocks: args.definition.blocks };
  const res = args.isNew
    ? await fetchWithAuth('/api/chat-presets', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: args.name, ...body }) })
    : await fetchWithAuth(`/api/chat-presets/${encodeURIComponent(args.name)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw await failure(res);
  return (await res.json() as { data: CardTemplate }).data;
}

/** the card blocks the server would draw for these values (omitted = every variable filled with a sample) — nothing is saved */
export async function previewCardTemplate(definition: TemplateDefinition, values?: Record<string, unknown>): Promise<Record<string, unknown>[]> {
  const res = await fetchWithAuth('/api/chat-presets/preview', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...definition, ...(values ? { values } : {}) }),
  });
  if (!res.ok) throw await failure(res);
  return (await res.json() as { data: { blocks: Record<string, unknown>[] } }).data.blocks;
}

