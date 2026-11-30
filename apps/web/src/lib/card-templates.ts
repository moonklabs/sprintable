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

/** one value of each kind, shaped the way an agent would send it — the «what the agent sends» sample */
export function sampleValue(s: CardTemplateSlot): unknown {
  switch (s.kind) {
    case 'text': return s.hint || s.name;
    case 'enum': return s.options?.[0] ?? '';
    case 'int': return s.range?.[0] ?? 1;
    case 'bool': return true;
    case 'strings': return [s.hint || s.name];
    case 'numbers': return [1, 2];
    case 'grid': return [[s.hint || s.name]];
    case 'ref': return { kind: 'story', ref: '<id>' };
    case 'list': return [Object.fromEntries((s.item ?? []).map((i) => [i.name, sampleValue(i)]))];
    default: return null;
  }
}

/** the call an agent makes for this template: `preset` + `values` as text */
export function callShape(t: CardTemplate): string {
  const values = Object.fromEntries(t.slots.map((s) => [s.name, sampleValue(s)]));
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

/** sample values for the REQUIRED variables only — the «only what must be filled» spread */
export function requiredSampleValues(slots: CardTemplateSlot[]): Record<string, unknown> {
  return Object.fromEntries(slots.filter((s) => s.required).map((s) => [s.name, sampleValue(s)]));
}
