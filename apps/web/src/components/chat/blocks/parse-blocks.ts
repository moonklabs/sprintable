import { BLOCK_TYPES, CHART_KINDS, CHECK_STATES, DELTA_DIRS, PROGRESS_STATUSES, STATE_WORDS, STEP_STATES, type ActionItem, type CheckState, type FormField, type ChoiceOption, type ChatBlock, type Delta, type ProgressItem, type StateWord, type StepState } from './block-types';

/**
 * story 5061 (K1) — a message's `blocks` (whatever the server sent) → the blocks THIS build can draw, or null (the message then shows its own words).
 * The server (services/chat_blocks.py) already refuses what does not fit its closed list, so this is the other side of the same rule: a stored line that no longer fits is none, and a block of a type this build
 * does not know (an older web meeting a newer server) is SKIPPED — never drawn as something else. A known type with the wrong shape is skipped too (the card must not crash on it).
 */
/** the server never serves more (services/chat_blocks.py MAX_BLOCKS) — a list longer than that is cut here, so an odd value can never make this part do unbounded work */
const MAX_PARSED_BLOCKS = 20;
const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => (list as readonly unknown[]).includes(v);
const isRef = (v: unknown): v is { kind: string; ref: string } => isObj(v) && isStr(v.kind) && isStr(v.ref);

function parseItem(raw: unknown): ProgressItem | null {
  if (!isObj(raw) || !isStr(raw.label) || !(PROGRESS_STATUSES as readonly unknown[]).includes(raw.status)) return null;
  const item: ProgressItem = { label: raw.label, status: raw.status as ProgressItem['status'] };
  if (isStr(raw.detail)) item.detail = raw.detail;
  if (typeof raw.percent === 'number' && Number.isFinite(raw.percent)) item.percent = Math.min(100, Math.max(0, raw.percent));
  if (isRef(raw.ref)) item.ref = { kind: raw.ref.kind, ref: raw.ref.ref };
  return item;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function parseFormField(raw: unknown): FormField | null {
  if (!isObj(raw) || !isStr(raw.id) || !isStr(raw.label)) return null;
  const base = { id: raw.id, label: raw.label, ...(isStr(raw.hint) ? { hint: raw.hint } : {}), ...(raw.required === true ? { required: true } : {}) };
  switch (raw.kind) {
    case 'text': return { ...base, kind: 'text', maxLength: isNum(raw.max_length) && raw.max_length >= 1 ? Math.min(2000, Math.floor(raw.max_length)) : 500, ...(raw.multiline === true ? { multiline: true } : {}) };
    case 'date': return { ...base, kind: 'date', mode: raw.mode === 'datetime' ? 'datetime' : 'date', ...(isStr(raw.min) ? { min: raw.min } : {}), ...(isStr(raw.max) ? { max: raw.max } : {}) };
    case 'check': return { ...base, kind: 'check' };
    case 'multi': {
      const options = Array.isArray(raw.options) ? raw.options.filter(isObj).filter((o) => isStr(o.value) && isStr(o.label)).map((o) => ({ value: o.value as string, label: o.label as string })) : [];
      if (options.length < 2) return null;
      return { ...base, kind: 'multi', options, ...(isNum(raw.min) ? { min: raw.min } : {}), ...(isNum(raw.max) ? { max: raw.max } : {}) };
    }
    case 'slider': {
      if (!isNum(raw.min) || !isNum(raw.max) || raw.max <= raw.min) return null;
      const step = isNum(raw.step) && raw.step > 0 ? raw.step : 1;
      return { ...base, kind: 'slider', min: raw.min, max: raw.max, step, ...(isNum(raw.default) ? { default: raw.default } : {}) };
    }
    default: return null;
  }
}

function parseBlock(raw: unknown, index: number): ChatBlock | null {
  if (!isObj(raw) || !(BLOCK_TYPES as readonly unknown[]).includes(raw.type)) return null;
  switch (raw.type) {
    case 'header': case 'text': case 'context':
      return isStr(raw.text) ? { type: raw.type, text: raw.text } : null;
    case 'divider': return { type: 'divider' };
    case 'fields': {
      const fields = Array.isArray(raw.fields) ? raw.fields.filter((f): f is { label: string; value: string; strike?: unknown } => isObj(f) && isStr(f.label) && isStr(f.value)).map((f) => (f.strike === true ? { label: f.label, value: f.value, strike: true } : { label: f.label, value: f.value })) : [];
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
    case 'status': {
      if (!oneOf(STATE_WORDS, raw.state)) return null;
      const state: StateWord = raw.state;
      return isStr(raw.text) ? { type: 'status', state, text: raw.text } : { type: 'status', state };
    }
    case 'stat': {
      const items = Array.isArray(raw.items) ? raw.items.flatMap((it) => {
        if (!isObj(it) || !isStr(it.label) || !isStr(it.value)) return [];
        const one: { label: string; value: string; unit?: string; delta?: Delta } = { label: it.label, value: it.value };
        if (isStr(it.unit)) one.unit = it.unit;
        if (isObj(it.delta) && oneOf(DELTA_DIRS, it.delta.dir) && isStr(it.delta.text)) one.delta = typeof it.delta.good === 'boolean' ? { dir: it.delta.dir, text: it.delta.text, good: it.delta.good } : { dir: it.delta.dir, text: it.delta.text };
        return [one];
      }) : [];
      return items.length > 0 ? { type: 'stat', items } : null;
    }
    case 'steps': {
      const items = Array.isArray(raw.items) ? raw.items.flatMap((it) => {
        if (!isObj(it) || !isStr(it.label) || !oneOf(STEP_STATES, it.state)) return [];
        const state: StepState = it.state;
        return [isStr(it.time) ? { label: it.label, state, time: it.time } : { label: it.label, state }];
      }) : [];
      return items.length > 0 ? { type: 'steps', items } : null;
    }
    case 'checklist': {
      const items = Array.isArray(raw.items) ? raw.items.flatMap((it) => {
        if (!isObj(it) || !isStr(it.label) || !oneOf(CHECK_STATES, it.state)) return [];
        const state: CheckState = it.state;
        return [isStr(it.note) ? { label: it.label, state, note: it.note } : { label: it.label, state }];
      }) : [];
      return items.length > 0 ? { type: 'checklist', items } : null;
    }
    case 'code': return isStr(raw.text) ? (isStr(raw.title) ? { type: 'code', text: raw.text, title: raw.title } : { type: 'code', text: raw.text }) : null;
    case 'details': {
      if (!isStr(raw.text)) return null;
      const out: ChatBlock = { type: 'details', text: raw.text };
      if (isStr(raw.summary)) out.summary = raw.summary;
      if (typeof raw.open === 'boolean') out.open = raw.open;
      return out;
    }
    case 'next': return isStr(raw.text) ? (isStr(raw.who) ? { type: 'next', text: raw.text, who: raw.who } : { type: 'next', text: raw.text }) : null;
    case 'chart': {
      if (!oneOf(CHART_KINDS, raw.kind)) return null;
      const labels = Array.isArray(raw.labels) ? raw.labels.filter(isStr) : [];
      const series = Array.isArray(raw.series) ? raw.series.flatMap((sr) => {
        if (!isObj(sr) || !isStr(sr.name) || !Array.isArray(sr.points)) return [];
        const pts: unknown[] = sr.points;
        // a series that does not fit its labels (a different count · a point that is not a finite number ≥ 0) is NOT drawn — never filled with zeros (a zero is a value; the card would say something nobody sent)
        if (pts.length !== labels.length || !pts.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0)) return [];
        return [{ name: sr.name, points: pts as number[] }];
      }) : [];
      return labels.length > 0 && series.length > 0 ? { type: 'chart', kind: raw.kind, labels, series } : null;

    }
    case 'choices': {
      // (a press is answered by the STORED value — an option without one cannot be pressed, so it is not drawn; fewer than two left = not a question)
      const options = Array.isArray(raw.options)
        ? raw.options.filter(isObj).filter((o) => isStr(o.value) && isStr(o.label)).map((o): ChoiceOption => ({
          value: o.value as string, label: o.label as string,
          ...(isStr(o.hint) ? { hint: o.hint } : {}), ...(o.recommended === true ? { recommended: true } : {}),
        }))
        : [];
      if (!isStr(raw.question) || options.length < 2) return null;
      return { type: 'choices', index, question: raw.question, ...(isStr(raw.context) ? { context: raw.context } : {}), options };
    }
    case 'actions': {
      const actions = Array.isArray(raw.actions)
        ? raw.actions.filter(isObj).filter((a) => isStr(a.value) && isStr(a.label)).map((a): ActionItem => ({
          value: a.value as string, label: a.label as string,
          ...(a.style === 'primary' || a.style === 'danger' ? { style: a.style } : {}), ...(isStr(a.confirm) ? { confirm: a.confirm } : {}),
        }))
        : [];
      return actions.length > 0 ? { type: 'actions', index, actions } : null;
    }
    case 'form': {
      // (story 5242: a form with a field this build cannot read is NOT drawn at all — a form missing a required field could never be sent)
      if (!Array.isArray(raw.fields) || raw.fields.length === 0) return null;
      const fields: FormField[] = [];
      for (const f of raw.fields.slice(0, 10)) {
        const one = parseFormField(f);
        if (!one) return null;
        fields.push(one);
      }
      return { type: 'form', index, ...(isStr(raw.title) ? { title: raw.title } : {}), ...(isStr(raw.submit_label) ? { submitLabel: raw.submit_label } : {}), fields };
    }
    default: return null;
  }
}

export function parseBlocks(raw: unknown): ChatBlock[] | null {
  if (!Array.isArray(raw)) return null;
  // (the cap cuts the drawn list only; a block's `index` is its place in the STORED list — what a press names to the server)
  const blocks = raw.slice(0, MAX_PARSED_BLOCKS).map((b, i) => parseBlock(b, i)).filter((b): b is ChatBlock => b !== null);
  return blocks.length > 0 ? blocks : null;
}
