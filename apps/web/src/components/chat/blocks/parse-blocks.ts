import { BLOCK_TYPES, PROGRESS_STATUSES, type ChatBlock, type ProgressItem } from './block-types';

/**
 * story 5061 (K1) — a message's `blocks` (whatever the server sent) → the blocks THIS build can draw, or null (the message then shows its own words).
 * The server (services/chat_blocks.py) already refuses what does not fit its closed list, so this is the other side of the same rule: a stored line that no longer fits is none, and a block of a type this build
 * does not know (an older web meeting a newer server) is SKIPPED — never drawn as something else. A known type with the wrong shape is skipped too (the card must not crash on it).
 */
const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isRef = (v: unknown): v is { kind: string; ref: string } => isObj(v) && isStr(v.kind) && isStr(v.ref);

function parseItem(raw: unknown): ProgressItem | null {
  if (!isObj(raw) || !isStr(raw.label) || !(PROGRESS_STATUSES as readonly unknown[]).includes(raw.status)) return null;
  const item: ProgressItem = { label: raw.label, status: raw.status as ProgressItem['status'] };
  if (isStr(raw.detail)) item.detail = raw.detail;
  if (typeof raw.percent === 'number' && Number.isFinite(raw.percent)) item.percent = Math.min(100, Math.max(0, raw.percent));
  if (isRef(raw.ref)) item.ref = { kind: raw.ref.kind, ref: raw.ref.ref };
  return item;
}

function parseBlock(raw: unknown): ChatBlock | null {
  if (!isObj(raw) || !(BLOCK_TYPES as readonly unknown[]).includes(raw.type)) return null;
  switch (raw.type) {
    case 'header': case 'text': case 'context':
      return isStr(raw.text) ? { type: raw.type, text: raw.text } : null;
    case 'divider': return { type: 'divider' };
    case 'fields': {
      const fields = Array.isArray(raw.fields) ? raw.fields.filter((f): f is { label: string; value: string } => isObj(f) && isStr(f.label) && isStr(f.value)).map((f) => ({ label: f.label, value: f.value })) : [];
      return fields.length > 0 ? { type: 'fields', fields } : null;
    }
    case 'ref': return isStr(raw.kind) && isStr(raw.ref) ? { type: 'ref', kind: raw.kind, ref: raw.ref } : null;
    case 'progress': {
      const items = Array.isArray(raw.items) ? raw.items.map(parseItem).filter((i): i is ProgressItem => i !== null) : [];
      if (items.length === 0) return null;
      return isStr(raw.title) ? { type: 'progress', title: raw.title, items } : { type: 'progress', items };
    }
    case 'table': {
      const columns = Array.isArray(raw.columns) ? raw.columns.filter(isStr) : [];
      if (columns.length === 0 || !Array.isArray(raw.rows)) return null;
      const rows = raw.rows.filter((r): r is unknown[] => Array.isArray(r)).map((r) => columns.map((_, i) => (typeof r[i] === 'string' ? (r[i] as string) : '')));
      return { type: 'table', columns, rows };
    }
    default: return null;
  }
}

export function parseBlocks(raw: unknown): ChatBlock[] | null {
  if (!Array.isArray(raw)) return null;
  const blocks = raw.map(parseBlock).filter((b): b is ChatBlock => b !== null);
  return blocks.length > 0 ? blocks : null;
}
