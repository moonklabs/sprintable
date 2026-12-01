// story 5074 (K4b) (b) — the event dialect of the card builder, against the ONE contract file the server's gate tests read too (contracts/event-block-template-shapes.json).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  addActionRow, addFieldRow, canPublishWith, canonicalJson, eventIssues, eventLeafToString, eventStringToLeaf, newEventBlock, parseEventTemplate, payloadFieldsOf, removeRow, serializeEventTemplate, setBlockText, toEventTemplate,
  updateActionRow, updateFieldRow, chosenStatus, effectiveDefinition, targetChoices, targetState, type EventBlock, type EventTemplateModel, type TargetDef,
} from './event-card-builder';
import { applyDropWith, insertBlockAt, moveBlock, moveBlockTo, removeBlock } from './card-template-builder';

type Schema = Record<string, unknown>;
interface Contract {
  payloadSchemaOfCycle: Schema;
  templates: { name: string; payload_schema: string | Schema; template: unknown; server: 'ok' | 'refused'; webIssues: { code: string; blockIndex: number; rowIndex?: number; name?: string }[] }[];
  builds: { name: string; payload_schema: string | Schema; spec: Record<string, unknown>[]; template: unknown }[];
  publish: { name: string; current: Schema; target: Schema; verdict: 'fits' | 'misfit' | 'unprovable'; reasons?: { code: string; key: string }[]; payloads: Record<string, unknown>[] }[];
}
const FX = JSON.parse(readFileSync(join(__dirname, '../../../../contracts/event-block-template-shapes.json'), 'utf8')) as Contract;
const schemaOf = (s: string | Schema): Schema => (typeof s === 'string' ? (FX as unknown as Record<string, Schema>)[s.slice(1)]! : s);
const names = (s: Schema) => Object.keys((s.properties as Record<string, unknown>) ?? {});
const ok = (text: string): EventTemplateModel => { const p = parseEventTemplate(text); if (p.kind !== 'ok') throw new Error('unreadable'); return p.model; };

describe('the words of a template ↔ pieces', () => {
  it('⭐a `{{ns.name}}` token is a variable piece · anything else (spaces inside the braces · an unknown namespace · a half token) stays plain text · and it writes back the same', () => {
    for (const s of ['**{{payload.stage}}** 로', '{{t.a}} / {{label.b}} / {{ref.work_item}}', '{{ payload.x }}', '{{other.x}}', '{{payload.', '{{payload.a}}{{payload.b}}', '']) {
      expect(eventLeafToString(eventStringToLeaf(s))).toBe(s);
    }
    expect(eventStringToLeaf('a {{payload.x}} b')).toEqual([{ t: 'a ' }, { v: 'payload.x' }, { t: ' b' }]);
    expect(eventStringToLeaf('{{ payload.x }}')).toEqual([{ t: '{{ payload.x }}' }]);
    expect(eventStringToLeaf('{{t.a}}{{label.b}}{{ref.work_item}}')).toEqual([{ v: 't.a' }, { v: 'label.b' }, { v: 'ref.work_item' }]); // (all four namespaces are variables)
  });
});

describe('⭐every template the server stores is read and written back IDENTICAL (canonical JSON) — raw blocks included', () => {
  for (const c of FX.templates) {
    it(c.name, () => {
      const text = JSON.stringify(c.template, null, 2);
      const model = ok(text);
      expect(canonicalJson(toEventTemplate(model))).toBe(canonicalJson(c.template));
      // an untouched template written out again carries the same bytes as the canonical writer — and what is raw is exactly the shape the builder cannot show
      expect(canonicalJson(JSON.parse(serializeEventTemplate(model)))).toBe(canonicalJson(c.template));
    });
    it(`${c.name} — what the builder says before the save`, () => {
      const model = ok(JSON.stringify(c.template));
      expect(eventIssues(model, names(schemaOf(c.payload_schema)))).toEqual(c.webIssues);
    });
  }
  it('the three kinds of a block that must stay RAW: an unknown type · an unknown key · an action that is not `publish`', () => {
    const m = ok(JSON.stringify({ blocks: [{ type: 'divider' }, { type: 'header', text: 't', style: 'big' }, { type: 'actions', actions: [{ label: 'x', action: 'webhook', definition_key: 'k' }] }, { type: 'text', text: 'ok' }] }));
    expect(m.blocks.map((b) => b.kind)).toEqual(['raw', 'raw', 'raw', 'text']);
  });
});

describe('what cannot be shown as blocks is the JSON view\'s', () => {
  it('empty text = no template · broken JSON · not {blocks:[…]} · a block that is not an object · other top-level keys', () => {
    expect(parseEventTemplate('')).toEqual({ kind: 'ok', model: { blocks: [] } });
    expect(parseEventTemplate('  \n ')).toEqual({ kind: 'ok', model: { blocks: [] } });
    expect(parseEventTemplate('{ nope')).toEqual({ kind: 'unreadable', reason: 'json' });
    expect(parseEventTemplate('[1,2]')).toEqual({ kind: 'unreadable', reason: 'shape' });
    expect(parseEventTemplate('{"blocks": "x"}')).toEqual({ kind: 'unreadable', reason: 'shape' });
    expect(parseEventTemplate('{"blocks": [1]}')).toEqual({ kind: 'unreadable', reason: 'shape' });
    expect(parseEventTemplate('{"blocks": [], "version": 2}')).toEqual({ kind: 'unreadable', reason: 'shape' });
  });
  it('no block = no text (the dialog sends null for blank)', () => {
    expect(serializeEventTemplate({ blocks: [] })).toBe('');
  });
});

describe('⭐what the builder\'s own editing writes (the server takes every one — backend test_5074_event_block_template_contract)', () => {
  for (const b of FX.builds) {
    it(b.name, () => {
      let m: EventTemplateModel = { blocks: [] };
      for (const s of b.spec) {
        const nb = newEventBlock(s.kind as 'header' | 'text' | 'fields' | 'actions');
        m = { blocks: [...m.blocks, nb] };
        if (s.kind === 'header' || s.kind === 'text') m = setBlockText(m, nb.id, eventStringToLeaf(s.text as string));
        if (s.kind === 'fields') (s.rows as { label: string; value: string; optional?: boolean }[]).forEach((r, i) => {
          if (i > 0) m = addFieldRow(m, nb.id);
          m = updateFieldRow(m, nb.id, i, { label: eventStringToLeaf(r.label), value: eventStringToLeaf(r.value), ...(r.optional !== undefined ? { optional: r.optional } : {}) });
        });
        if (s.kind === 'actions') (s.rows as { label: string; definitionKey: string; humanOnly?: boolean; roles?: string[] }[]).forEach((r, i) => {
          if (i > 0) m = addActionRow(m, nb.id);
          m = updateActionRow(m, nb.id, i, { label: r.label, definitionKey: r.definitionKey, ...(r.humanOnly !== undefined ? { humanOnly: r.humanOnly } : {}), ...(r.roles !== undefined ? { roles: r.roles } : {}) });
        });
      }
      expect(canonicalJson(toEventTemplate(m))).toBe(canonicalJson(b.template));
      expect(eventIssues(m, names(schemaOf(b.payload_schema)))).toEqual([]);
    });
  }
});

describe('editing details', () => {
  const actions = (m: EventTemplateModel): EventBlock => m.blocks[0]!;
  it('⭐the `auth` key exists only while something is limited: on → off removes it · a role alone is an auth · an empty role list removes it', () => {
    const b = newEventBlock('actions');
    let m: EventTemplateModel = { blocks: [b] };
    m = updateActionRow(m, b.id, 0, { label: 'x', definitionKey: 'k', humanOnly: true });
    expect(toEventTemplate(m).blocks[0]).toEqual({ type: 'actions', actions: [{ label: 'x', action: 'publish', definition_key: 'k', auth: { human_only: true } }] });
    m = updateActionRow(m, b.id, 0, { humanOnly: false });
    expect(toEventTemplate(m).blocks[0]).toEqual({ type: 'actions', actions: [{ label: 'x', action: 'publish', definition_key: 'k' }] });
    m = updateActionRow(m, b.id, 0, { roles: ['pm', 'qa'] });
    expect(toEventTemplate(m).blocks[0]).toEqual({ type: 'actions', actions: [{ label: 'x', action: 'publish', definition_key: 'k', auth: { role: ['pm', 'qa'] } }] }); // (the auth had gone with the limit — a role alone makes a new one)
    m = updateActionRow(m, b.id, 0, { roles: [] });
    expect(toEventTemplate(m).blocks[0]).toEqual({ type: 'actions', actions: [{ label: 'x', action: 'publish', definition_key: 'k' }] });
    expect((actions(m) as { rows: unknown[] }).rows).toHaveLength(1);
  });
  it('rows come and go (a fields / actions block keeps existing with 0 rows — the screen says it needs one)', () => {
    const f = newEventBlock('fields');
    let m: EventTemplateModel = { blocks: [f] };
    m = addFieldRow(m, f.id);
    expect((m.blocks[0] as { rows: unknown[] }).rows).toHaveLength(2);
    m = removeRow(removeRow(m, f.id, 0), f.id, 0);
    expect((m.blocks[0] as { rows: unknown[] }).rows).toHaveLength(0);
    expect(eventIssues(m, [])).toEqual([{ code: 'fieldsNoRows', blockIndex: 0 }]);
  });
  it('the block operations of the card builder (remove · insert · move · drop) work on this model unchanged', () => {
    const a = newEventBlock('header', 'a'); const b = newEventBlock('text', 'b'); const c = newEventBlock('fields', 'c');
    const m: EventTemplateModel = { blocks: [a, b, c] };
    expect(removeBlock(m, 'b').blocks.map((x) => x.id)).toEqual(['a', 'c']);
    expect(insertBlockAt(removeBlock(m, 'b'), b, 1).blocks.map((x) => x.id)).toEqual(['a', 'b', 'c']);
    expect(moveBlock(m, 'a', 1).blocks.map((x) => x.id)).toEqual(['b', 'a', 'c']);
    expect(moveBlockTo(m, 'c', 0).blocks.map((x) => x.id)).toEqual(['c', 'a', 'b']);
    const drop = applyDropWith<EventBlock, EventTemplateModel>(m, 'palette:actions', 'b', (k) => (k === 'actions' ? newEventBlock('actions', 'n') : null));
    expect(drop.blocks.map((x) => x.id)).toEqual(['a', 'n', 'b', 'c']);
    expect(applyDropWith<EventBlock, EventTemplateModel>(m, 'palette:nonsense', 'b', () => null)).toBe(m);
  });
  it('the event\'s own fields come from its payload_schema text (not JSON → null: the screen says there is nothing to pick)', () => {
    expect(payloadFieldsOf('{"type":"object","properties":{"stage":{"type":"string","enum":["a","b"]},"n":{"type":"integer"}},"required":["stage"]}')).toEqual([
      { name: 'stage', type: 'string', required: true, enum: ['a', 'b'] }, { name: 'n', type: 'integer', required: false, enum: null },
    ]);
    expect(payloadFieldsOf('{ broken')).toBeNull();
    expect(payloadFieldsOf('[]')).toBeNull();
    expect(payloadFieldsOf('{}')).toEqual([]);
  });
  it('a payload schema that cannot be read skips the key cross-check (the server still does it)', () => {
    const m = ok('{"blocks":[{"type":"text","text":"{{payload.whatever}}"}]}');
    expect(eventIssues(m, null)).toEqual([]);
  });
});

describe('a schema that is not a plain object never makes the picker throw', () => {
  it('a boolean / null / odd property schema · required that is not a list of words · properties that is a list', () => {
    const closed = { type: 'object', additionalProperties: false };
    const odd: [Schema, Schema][] = [
      [{ ...closed, properties: { a: null } }, { ...closed, properties: { a: { type: 'string' } } }],
      [{ ...closed, properties: { a: { type: 'string' } } }, { ...closed, properties: { a: null } }],
      [{ ...closed, properties: { a: true } }, { ...closed, properties: { a: false } }],
      [{ type: 'object', required: [1, null] }, { type: 'object', required: ['a', 2] }],
      [{ type: 'object', properties: [] }, { type: 'object', properties: [] }],
    ];
    for (const [c, t] of odd) expect(() => canPublishWith(c, t)).not.toThrow();
    expect(canPublishWith(odd[2]![0], odd[2]![1]).verdict).toBe('unprovable');
    // …and each unreadable schema is answered «cannot be proven» (never «fits» · never a made-up misfit), in BOTH loops (a key both list · a key only the target lists)
    expect(canPublishWith(odd[0]![0], odd[0]![1])).toEqual({ verdict: 'unprovable', reasons: [{ code: 'unprovable', key: 'a', keyword: 'schema' }] });
    expect(canPublishWith(odd[1]![0], odd[1]![1])).toEqual({ verdict: 'unprovable', reasons: [{ code: 'unprovable', key: 'a', keyword: 'schema' }] });
    expect(canPublishWith({ type: 'object', properties: { a: false }, additionalProperties: false }, { ...closed, properties: { a: { type: 'string' } } }).verdict).toBe('unprovable');
    expect(canPublishWith({ type: 'object' }, { type: 'object', properties: { a: false } })).toEqual({ verdict: 'unprovable', reasons: [{ code: 'unprovable', key: 'a', keyword: 'schema' }] });
    expect(canPublishWith({ type: 'object' }, { type: 'object', properties: { a: null } }).verdict).toBe('unprovable');
    expect(canPublishWith({ type: 'object' }, { type: 'object', properties: { a: true } }).verdict).toBe('fits'); // (`true` = anything: nothing to check)
    expect(canPublishWith(odd[3]![0], odd[3]![1]).reasons.every((r) => typeof r.key === 'string')).toBe(true);
  });
});

describe('⭐can this card\'s payload be published as THAT event? (the server pair: backend test_5074_event_block_template_contract feeds every case to the real validate_event_payload)', () => {
  for (const c of FX.publish) {
    it(c.name, () => {
      const r = canPublishWith(c.current, c.target);
      expect(r.verdict).toBe(c.verdict);
      if (c.reasons) for (const want of c.reasons) expect(r.reasons).toContainEqual(expect.objectContaining(want));
    });
  }
});

describe('⭐the button\'s target list: whole · never hidden · the ones that can be picked first · platform defaults in their own group', () => {
  const CUR = { type: 'object', properties: { stage: { type: 'string' }, owner: { type: 'string' } }, required: ['stage', 'owner'], additionalProperties: false };
  const def = (key: string, schema: Record<string, unknown>, extra: Partial<TargetDef> = {}): TargetDef => ({ key, name: null, org_id: 'o1', enabled: true, payload_schema: schema, ...extra });
  const FITS = { type: 'object', properties: { stage: { type: 'string' }, owner: { type: 'string' } }, required: ['stage'], additionalProperties: false };
  const NEEDS_NOTE = { type: 'object', properties: { stage: { type: 'string' }, owner: { type: 'string' }, note: { type: 'string' } }, required: ['stage', 'note'], additionalProperties: false };
  const PATTERN = { type: 'object', properties: { stage: { type: 'string', pattern: '^[a-z]+$' }, owner: { type: 'string' } }, required: ['stage'], additionalProperties: false };
  it('a fitting one · one that may be refused · one that cannot work · a disabled one — each in its state, with the reason of the dimmed', () => {
    expect(targetState(def('a', FITS), CUR)).toEqual({ state: 'fits', why: null });
    expect(targetState(def('a', PATTERN), CUR)).toEqual({ state: 'unprovable', why: null });
    expect(targetState(def('a', NEEDS_NOTE), CUR)).toEqual({ state: 'dimmed', why: { code: 'required', key: 'note' } });
    expect(targetState(def('a', FITS, { enabled: false }), CUR)).toEqual({ state: 'dimmed', why: { code: 'disabled' } }); // (off wins over «fits»: the server answers 404 for it)
    expect(targetState(def('a', FITS), null)).toEqual({ state: 'unprovable', why: null }); // (the card's own schema cannot be read — nothing can be proven)
  });
  it('order: this organisation and platform defaults apart · fits → may be refused → dimmed · then by name · none dropped', () => {
    const defs = [
      def('org.o1.z', NEEDS_NOTE, { name: 'Z needs note' }), def('org.o1.m', PATTERN, { name: 'M pattern' }), def('org.o1.b', FITS, { name: 'B fits' }), def('org.o1.a', FITS, { name: 'A fits' }), def('org.o1.off', FITS, { name: 'Off', enabled: false }),
      def('preset.x', FITS, { name: 'Default X', org_id: null }), def('preset.y', NEEDS_NOTE, { name: 'Default Y', org_id: null }),
    ];
    const r = targetChoices(defs, CUR);
    expect(r.org.map((c) => c.key)).toEqual(['org.o1.a', 'org.o1.b', 'org.o1.m', 'org.o1.off', 'org.o1.z']);
    expect(r.platform.map((c) => c.key)).toEqual(['preset.x', 'preset.y']);
    expect(r.org.length + r.platform.length).toBe(defs.length);
    expect(r.platform.every((c) => c.platform) && r.org.every((c) => !c.platform)).toBe(true);
    expect(r.org.find((c) => c.key === 'org.o1.z')!.why).toEqual({ code: 'required', key: 'note' });
    expect(targetChoices([def('k', FITS)], CUR).org[0]!.name).toBe('k'); // (no name = the key)
  });
  it('an already chosen key: nothing to say when it fits (or is empty) · a line when it may be refused / no longer fits / is off / is not in the list', () => {
    const defs = [def('f', FITS), def('p', PATTERN), def('n', NEEDS_NOTE), def('off', FITS, { enabled: false })];
    expect(chosenStatus('', defs, CUR).status).toBe('ok');
    expect(chosenStatus('f', defs, CUR).status).toBe('ok');
    expect(chosenStatus('p', defs, CUR).status).toBe('unprovable');
    expect(chosenStatus('n', defs, CUR)).toEqual({ status: 'misfit', why: { code: 'required', key: 'note' } });
    expect(chosenStatus('off', defs, CUR).status).toBe('disabled');
    expect(chosenStatus('gone', defs, CUR).status).toBe('unknown');
  });
});

describe('⭐the same key in this organisation AND the platform defaults: ONE rule — the server\'s (the enabled ones of the key, this organisation\'s own before the platform\'s)', () => {
  const CUR = { type: 'object', properties: { stage: { type: 'string' } }, required: ['stage'], additionalProperties: false };
  const FITS = { type: 'object', properties: { stage: { type: 'string' } }, required: ['stage'], additionalProperties: false };
  const NEEDS_NOTE = { type: 'object', properties: { stage: { type: 'string' }, note: { type: 'string' } }, required: ['stage', 'note'], additionalProperties: false };
  const org = (key: string, schema: Record<string, unknown>, extra: Partial<TargetDef> = {}): TargetDef => ({ key, name: null, org_id: 'o1', enabled: true, payload_schema: schema, ...extra });
  const platform = (key: string, schema: Record<string, unknown>, extra: Partial<TargetDef> = {}): TargetDef => ({ ...org(key, schema, extra), org_id: null });
  it('the definition a press uses: org\'s own first · the platform\'s when the org\'s is off · none when nothing is on', () => {
    const o = org('k', FITS); const p = platform('k', NEEDS_NOTE);
    expect(effectiveDefinition([p, o], 'k')).toBe(o); // (the order of the list does not matter)
    expect(effectiveDefinition([o, p], 'k')).toBe(o);
    expect(effectiveDefinition([{ ...o, enabled: false }, p], 'k')).toBe(p); // (an organisation event that is turned off lets the platform default through)
    expect(effectiveDefinition([{ ...o, enabled: false }, { ...p, enabled: false }], 'k')).toBeNull();
    expect(effectiveDefinition([o], 'other')).toBeNull();
  });
  it('⭐a platform row covered by the organisation\'s own event is dimmed «shadowed» (a press would use the other) — and the organisation\'s is judged by ITS schema', () => {
    const o = org('k', NEEDS_NOTE); const p = platform('k', FITS); // (the platform one would fit — the one the server uses does not)
    const r = targetChoices([p, o], CUR);
    expect(r.platform[0]).toMatchObject({ key: 'k', state: 'dimmed', why: { code: 'shadowed' } });
    expect(r.org[0]).toMatchObject({ key: 'k', state: 'dimmed', why: { code: 'required', key: 'note' } });
    expect(targetState(p, CUR, [p, o])).toEqual({ state: 'dimmed', why: { code: 'shadowed' } });
    expect(targetState(p, CUR)).toEqual({ state: 'fits', why: null }); // (alone, with no organisation event of that key, it is judged by its own schema)
  });
  it('an organisation event that is off: its row is «off» and the platform row of the key is the one a press uses (picked by ITS schema)', () => {
    const o = org('k', NEEDS_NOTE, { enabled: false }); const p = platform('k', FITS);
    const r = targetChoices([o, p], CUR);
    expect(r.org[0]).toMatchObject({ state: 'dimmed', why: { code: 'disabled' } });
    expect(r.platform[0]).toMatchObject({ state: 'fits', why: null });
    expect(chosenStatus('k', [o, p], CUR).status).toBe('ok'); // (not «off»: the server falls through to the platform one)
  });
  it('⭐an already chosen key is read through the same rule — the warning is about the definition a press really uses, whatever the order of the list', () => {
    const o = org('k', NEEDS_NOTE); const p = platform('k', FITS);
    expect(chosenStatus('k', [p, o], CUR)).toEqual({ status: 'misfit', why: { code: 'required', key: 'note' } }); // (the platform row listed first fits — it is not the one used)
    expect(chosenStatus('k', [o, p], CUR).status).toBe('misfit');
    expect(chosenStatus('k', [{ ...o, enabled: false }, { ...p, enabled: false }], CUR)).toEqual({ status: 'disabled', why: { code: 'disabled' } });
    expect(chosenStatus('nope', [o, p], CUR).status).toBe('unknown');
  });
});
