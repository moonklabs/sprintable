'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Banner } from '@/components/ds/banner';
import { Button } from '@/components/ds/button';
import { Checkbox } from '@/components/ds/checkbox';
import { Chip } from '@/components/ds/chip';
import { DataText } from '@/components/ds/data-text';
import { Field } from '@/components/ds/field';
import { Icon } from '@/components/ds/icon';
import { IconButton } from '@/components/ds/icon-button';
import { Input, Textarea } from '@/components/ds/input';
import { NativeSelect } from '@/components/ds/select';
import { BlockCard } from '@/components/chat/blocks/block-card';
import type { ChatBlockV2 } from '@/components/chat/blocks/block-types';
import {
  BLOCK_ORDER, BLOCK_SPECS, stringToLeaf, EDITABLE_SLOT_KINDS, addBlock, addSlot, appendVariable, isEditableSlot, mergeText, moveBlock, refusalBlockIndex, removeBlock, removeSlot, renameSlot,
  refusalReason, setField, toDefinition, updateSlot, usedVariables, validateModel, isVar,
  type BlockKind, type BuilderBlock, type BuilderModel, type FieldSpec, type Issue, type KnownBlock, type Leaf,
} from '@/lib/card-template-builder';
import { CardTemplateError, callShape, previewCardTemplate, requiredSampleValues, saveCardTemplate, type CardTemplate, type CardTemplateSlot, type SlotKind } from '@/lib/card-templates';

type T = ReturnType<typeof useTranslations>;

/** the words of a block's name / hint / group (literal keys — one meaning, one word) */
function blockLabel(t: T, kind: BlockKind): string {
  switch (kind) {
    case 'header': return t('blockHeader');
    case 'text': return t('blockText');
    case 'context': return t('blockContext');
    case 'code': return t('blockCode');
    case 'details': return t('blockDetails');
    case 'divider': return t('blockDivider');
    case 'status': return t('blockStatus');
    case 'next': return t('blockNext');
  }
}
function blockHint(t: T, kind: BlockKind): string {
  switch (kind) {
    case 'header': return t('blockHeaderHint');
    case 'text': return t('blockTextHint');
    case 'context': return t('blockContextHint');
    case 'code': return t('blockCodeHint');
    case 'details': return t('blockDetailsHint');
    case 'divider': return t('blockDividerHint');
    case 'status': return t('blockStatusHint');
    case 'next': return t('blockNextHint');
  }
}
function fieldLabel(t: T, f: FieldSpec): string {
  switch (f.labelKey) {
    case 'fieldTitle': return t('fieldTitle');
    case 'fieldText': return t('fieldText');
    case 'fieldCode': return t('fieldCode');
    case 'fieldCodeTitle': return t('fieldCodeTitle');
    case 'fieldSummary': return t('fieldSummary');
    case 'fieldOpen': return t('fieldOpen');
    case 'fieldState': return t('fieldState');
    case 'fieldStatusText': return t('fieldStatusText');
    case 'fieldNextText': return t('fieldNextText');
    default: return t('fieldNextWho');
  }
}
function stateLabel(t: T, w: string): string {
  switch (w) {
    case 'working': return t('blockStateWorking');
    case 'waiting': return t('blockStateWaiting');
    case 'done': return t('blockStateDone');
    case 'blocked': return t('blockStateBlocked');
    default: return t('blockStateFailed');
  }
}
function kindLabel(t: T, kind: SlotKind): string {
  switch (kind) {
    case 'text': return t('kindText');
    case 'enum': return t('kindEnum');
    case 'list': return t('kindList');
    case 'ref': return t('kindRef');
    case 'int': return t('kindInt');
    case 'bool': return t('kindBool');
    case 'strings': return t('kindStrings');
    case 'grid': return t('kindGrid');
    case 'numbers': return t('kindNumbers');
  }
}

/** the words for one check that failed — it names the block it is about */
function issueText(t: T, m: BuilderModel, i: Issue): string {
  switch (i.code) {
    case 'nameMissing': return t('issueNameMissing');
    case 'nameInvalid': return t('issueNameInvalid');
    case 'titleMissing': return t('issueTitleMissing');
    case 'noBlocks': return t('issueNoBlocks');
    case 'fieldEmpty': {
      const b = m.blocks[i.blockIndex ?? 0];
      const spec = b && b.kind !== 'raw' ? BLOCK_SPECS[b.kind] : null;
      const f = spec?.fields.find((x) => x.key === i.field);
      return t('issueFieldEmpty', { n: (i.blockIndex ?? 0) + 1, block: b && b.kind !== 'raw' ? blockLabel(t, b.kind) : '', field: f ? fieldLabel(t, f) : '' });
    }
    case 'variableUnused': return t('issueVariableUnused', { name: i.variable ?? '' });
    case 'variableNameInvalid': return t('issueVariableNameInvalid', { name: i.variable ?? '' });
    case 'variableNameTaken': return t('issueVariableNameTaken', { name: i.variable ?? '' });
    case 'enumNoOptions': return t('issueEnumNoOptions', { name: i.variable ?? '' });
    case 'variableUnknown': return t('issueVariableUnknown', { name: i.variable ?? '' });
  }
}

/** a text field: words and variable chips (never typed braces) — each plain piece is its own input, each chip has a × */
function LeafEditor({ leaf, onChange, variables, label, multiline, word }: { leaf: Leaf; onChange: (l: Leaf) => void; variables: string[]; label: string; multiline?: boolean; word?: boolean }) {
  const t = useTranslations('cardTemplates');
  const parts = leaf.length === 0 || isVar(leaf[leaf.length - 1]!) ? [...leaf, { t: '' }] : leaf;
  // a typed `{{name}}` is a variable chip at once — what the admin sees is what is saved (never plain-looking text that turns into a variable on reload)
  const setPart = (i: number, text: string) => { const next = parts.flatMap((p, j) => (j === i ? (stringToLeaf(text) ?? [{ t: text }]) : [p])); onChange(mergeText(next)); };
  const dropChip = (i: number) => onChange(mergeText(parts.filter((_, j) => j !== i)));
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1 rounded-ds-control border border-ds-line-control bg-ds-surface px-2 py-1">
      {parts.map((p, i) => (isVar(p) ? (
        <span key={i} className="inline-flex items-center gap-0.5">
          <Chip tone="action" mono icon="function">{p.v}</Chip>
          <IconButton variant="quiet" icon="close" iconSize="sm" className="size-6" label={t('removeChip', { name: p.v })} onClick={() => dropChip(i)} />
        </span>
      ) : multiline && i === parts.length - 1 ? (
        <Textarea key={i} aria-label={label} className="min-h-ds-touch min-w-0 flex-1 border-0" value={p.t} onChange={(e) => setPart(i, e.target.value)} />
      ) : (
        <Input key={i} aria-label={label} className="min-w-24 flex-1 border-0" value={p.t} onChange={(e) => setPart(i, e.target.value)} />
      )))}
      {variables.length > 0 ? (
        <NativeSelect aria-label={t('insertVariableFor', { label })} className="w-auto" value="" onChange={(e) => { if (e.target.value) onChange(appendVariable(leaf, e.target.value, word)); }}>
          <option value="">{t('insertVariable')}</option>
          {variables.map((v) => <option key={v} value={v}>{v}</option>)}
        </NativeSelect>
      ) : null}
    </div>
  );
}

function BlockRow({ b, index, last, m, flagged, onEdit, onMove, onRemove }: {
  b: BuilderBlock; index: number; last: boolean; m: BuilderModel; flagged: boolean; onEdit: (key: string, v: Leaf | boolean) => void; onMove: (by: -1 | 1) => void; onRemove: () => void;
}) {
  const t = useTranslations('cardTemplates');
  const scalar = m.slots.filter((s) => s.kind !== 'list' && s.kind !== 'ref' && s.kind !== 'strings' && s.kind !== 'grid' && s.kind !== 'numbers').map((s) => s.name);
  const known = b.kind === 'raw' ? null : (b as KnownBlock);
  const spec = known ? BLOCK_SPECS[known.kind] : null;
  const rowName = known ? blockLabel(t, known.kind) : t('blockRaw');
  return (
    <div className={`flex min-w-0 flex-col gap-2 rounded-ds-control border p-3 ${flagged ? 'border-ds-failed bg-ds-failed-soft' : 'border-ds-line bg-ds-surface-high'}`} data-testid={`builder-block-${index}`}>
      <div className="flex min-w-0 items-center gap-2">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-ds-surface-sunk text-ds-small text-ds-ink-2">{index + 1}</span>
        {spec ? <Icon name={spec.icon} className="shrink-0 text-ds-ink-2" /> : <Icon name="code" className="shrink-0 text-ds-ink-2" />}
        <span className="min-w-0 flex-1 text-ds-body font-semibold text-ds-ink">{known ? blockLabel(t, known.kind) : t('blockRaw')}</span>
        <IconButton variant="quiet" icon="expand_less" label={t('moveUp', { n: index + 1, label: rowName })} disabled={index === 0} onClick={() => onMove(-1)} />
        <IconButton variant="quiet" icon="expand_more" label={t('moveDown', { n: index + 1, label: rowName })} disabled={last} onClick={() => onMove(1)} />
        <IconButton variant="quiet" icon="delete" label={t('blockDelete', { n: index + 1, label: rowName })} onClick={onRemove} />
      </div>
      {known && spec ? spec.fields.map((f) => {
        const label = fieldLabel(t, f);
        const v = known.values[f.key];
        if (f.kind === 'yesno') return <Checkbox key={f.key} label={label} checked={v === true} onCheckedChange={(c) => onEdit(f.key, c === true)} />;
        const leaf = Array.isArray(v) ? v : [];
        if (f.kind === 'word') {
          const fixed = leaf.length === 1 && !isVar(leaf[0]!) ? leaf[0]!.t : '';
          const chip = leaf.find(isVar);
          return (
            <div key={f.key} className="flex min-w-0 flex-col gap-1">
              <span className="text-ds-small text-ds-ink-3">{label}</span>
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <NativeSelect aria-label={label} className="w-auto" value={fixed} onChange={(e) => onEdit(f.key, e.target.value ? [{ t: e.target.value }] : [])}>
                  <option value="">{t('pickWord')}</option>
                  {(f.words ?? []).map((w) => <option key={w} value={w}>{stateLabel(t, w)}</option>)}
                </NativeSelect>
                {chip ? <span className="inline-flex items-center gap-0.5"><Chip tone="action" mono icon="function">{chip.v}</Chip><IconButton variant="quiet" icon="close" iconSize="sm" className="size-6" label={t('removeChip', { name: chip.v })} onClick={() => onEdit(f.key, [])} /></span> : (
                  m.slots.some((s) => s.kind === 'enum') ? (
                    <NativeSelect aria-label={t('insertVariableFor', { label })} className="w-auto" value="" onChange={(e) => { if (e.target.value) onEdit(f.key, [{ v: e.target.value }]); }}>
                      <option value="">{t('orVariable')}</option>
                      {m.slots.filter((s) => s.kind === 'enum').map((s) => <option key={s.name} value={s.name}>{s.name}</option>)}
                    </NativeSelect>
                  ) : null)}
              </div>
            </div>
          );
        }
        return (
          <div key={f.key} className="flex min-w-0 flex-col gap-1">
            <span className="text-ds-small text-ds-ink-3">{label}{f.required ? '' : ` · ${t('optional')}`}</span>
            <LeafEditor leaf={leaf} onChange={(l) => onEdit(f.key, l)} variables={scalar} label={label} multiline={f.key === 'text' && (known.kind === 'text' || known.kind === 'code' || known.kind === 'details')} />
          </div>
        );
      }) : <p className="m-0 text-ds-small text-ds-ink-3">{t('rawHint')}</p>}
      {known && known.kind !== 'divider' ? <p className="m-0 flex items-center gap-1.5 text-ds-small text-ds-ink-3"><Icon name="info" size="sm" className="shrink-0" />{t('fallsHint')}</p> : null}
    </div>
  );
}

function VariablesSection({ m, onChange }: { m: BuilderModel; onChange: (m: BuilderModel) => void }) {
  const t = useTranslations('cardTemplates');
  const used = usedVariables(m);
  const addNew = () => {
    let n = m.slots.length + 1;
    while (m.slots.some((s) => s.name === `value_${n}`)) n += 1;
    onChange(addSlot(m, { name: `value_${n}`, kind: 'text', required: false }));
  };
  const setKind = (s: CardTemplateSlot, kind: SlotKind) => {
    const base: CardTemplateSlot = { name: s.name, kind, required: s.required, ...(s.hint ? { hint: s.hint } : {}) };
    if (kind === 'enum') base.options = ['option_1', 'option_2'];
    if (kind === 'int') base.range = [0, 100];
    onChange({ ...m, slots: m.slots.map((x) => (x.name === s.name ? base : x)) });
  };
  return (
    <section className="flex min-w-0 flex-col gap-2 rounded-ds-control border border-ds-line bg-ds-surface p-3" aria-label={t('slotsTitle')}>
      <div className="flex min-w-0 flex-col gap-0.5"><h3 className="m-0 text-ds-body font-semibold text-ds-ink">{t('slotsTitle')}</h3><p className="m-0 text-ds-small text-ds-ink-3">{t('varsHint')}</p></div>
      <div className="flex min-w-0 flex-col gap-1.5">
        {m.slots.map((s) => {
          const editable = isEditableSlot(s);
          const inUse = used.has(s.name);
          return (
            <div key={s.name} className="flex min-w-0 flex-wrap items-center gap-2 rounded-ds-control border border-ds-line bg-ds-surface-high px-3 py-2" data-testid={`builder-var-${s.name}`}>
              {editable ? <Input aria-label={t('varNameFor', { name: s.name })} className="w-32 font-mono" defaultValue={s.name} onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== s.name && !m.slots.some((x) => x.name === v)) onChange(renameSlot(m, s.name, v)); else e.target.value = s.name; }} /> : <DataText>{s.name}</DataText>}
              {editable ? (
                <NativeSelect aria-label={t('varKindFor', { name: s.name })} className="w-auto" value={s.kind} onChange={(e) => setKind(s, e.target.value as SlotKind)}>
                  {EDITABLE_SLOT_KINDS.map((k) => <option key={k} value={k}>{kindLabel(t, k)}</option>)}
                </NativeSelect>
              ) : <Chip>{kindLabel(t, s.kind)}</Chip>}
              {s.required ? <Chip tone="needs-hand" dot>{t('required')}</Chip> : <Chip tone="neutral">{t('optional')}</Chip>}
              {editable ? <Checkbox label={t('requiredCheck')} aria-label={t('requiredCheckFor', { name: s.name })} checked={s.required} onCheckedChange={(c) => onChange(updateSlot(m, s.name, { required: c === true }))} /> : <span className="text-ds-small text-ds-ink-3">{t('varLocked')}</span>}
              {editable ? <Input aria-label={t('varHintFor', { name: s.name })} className="min-w-32 flex-1" defaultValue={s.hint ?? ''} placeholder={t('varHint')} onBlur={(e) => onChange(updateSlot(m, s.name, { hint: e.target.value }))} /> : null}
              {editable && s.kind === 'enum' ? <Input aria-label={t('varOptionsFor', { name: s.name })} className="min-w-40 flex-1" defaultValue={(s.options ?? []).join(', ')} placeholder={t('varOptions')} onBlur={(e) => onChange(updateSlot(m, s.name, { options: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) }))} /> : null}
              {editable && s.kind === 'int' ? (
                <span className="inline-flex items-center gap-1"><Input aria-label={t('varRangeLowFor', { name: s.name })} type="number" className="w-20" defaultValue={s.range?.[0] ?? 0} onBlur={(e) => onChange(updateSlot(m, s.name, { range: [Number(e.target.value), s.range?.[1] ?? 100] }))} /><span>~</span><Input aria-label={t('varRangeHighFor', { name: s.name })} type="number" className="w-20" defaultValue={s.range?.[1] ?? 100} onBlur={(e) => onChange(updateSlot(m, s.name, { range: [s.range?.[0] ?? 0, Number(e.target.value)] }))} /></span>
              ) : null}
              <IconButton variant="quiet" icon="delete" label={t('varRemove', { name: s.name })} disabled={inUse} aria-describedby={inUse ? `var-inuse-${s.name}` : undefined} onClick={() => onChange(removeSlot(m, s.name).model)} />
              {inUse ? <span id={`var-inuse-${s.name}`} className="basis-full text-ds-small text-ds-ink-3">{t('varInUse')}</span> : null}
            </div>
          );
        })}
        <Button variant="secondary" className="self-start" onClick={addNew}><Icon name="add" />{t('varAdd')}</Button>
      </div>
    </section>
  );
}

type PreviewState = { kind: 'idle' } | { kind: 'blocked' } | { kind: 'loading' } | { kind: 'ok'; all: ChatBlockV2[]; required: ChatBlockV2[] } | { kind: 'refused'; detail: string };

export interface CardTemplateBuilderProps {
  initial: BuilderModel;
  isNew: boolean;
  onSaved: () => void;
  onCancel: () => void;
}

/** the builder: pick blocks · fill their text (words + variable chips) · name the variables · see the card both ways · save — an organisation admin's screen (the server refuses anyone else) */
export function CardTemplateBuilder({ initial, isNew, onSaved, onCancel }: CardTemplateBuilderProps) {
  const t = useTranslations('cardTemplates');
  const [m, setM] = useState<BuilderModel>(initial);
  const [shownIssues, setShownIssues] = useState<Issue[]>([]);
  const [refusal, setRefusal] = useState<{ detail: string; status: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false); // (taken at once — the disabled state only shows after the next render, a fast second press would send twice)
  const [preview, setPreview] = useState<PreviewState>({ kind: 'idle' });
  const issues = useMemo(() => validateModel(m, { isNew }), [m, isNew]);
  const definition = useMemo(() => toDefinition(m), [m]);
  const edit = (next: BuilderModel) => { setM(next); setRefusal(null); };

  // the preview is the SERVER's spread (the same check a save runs) — asked again a moment after the last edit; with local issues there is nothing to ask
  const previewKey = JSON.stringify(definition);
  const blockingIssues = issues.some((i) => i.code !== 'nameMissing' && i.code !== 'nameInvalid' && i.code !== 'titleMissing');
  useEffect(() => {
    if (blockingIssues) { setPreview({ kind: 'blocked' }); return; }
    setPreview({ kind: 'loading' });
    let live = true;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const [all, required] = await Promise.all([previewCardTemplate(definition), previewCardTemplate(definition, requiredSampleValues(definition.slots))]);
          if (live) setPreview({ kind: 'ok', all: all as unknown as ChatBlockV2[], required: required as unknown as ChatBlockV2[] });
        } catch (e) {
          if (live) setPreview({ kind: 'refused', detail: e instanceof Error ? e.message : '' });
        }
      })();
    }, 400);
    return () => { live = false; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key is the definition's text (a new object each edit would loop)
  }, [previewKey, blockingIssues]);

  const save = async () => {
    if (savingRef.current) return;
    if (issues.length > 0) { setShownIssues(issues); return; }
    setShownIssues([]);
    savingRef.current = true;
    setSaving(true);
    try {
      await saveCardTemplate({ name: m.name, title: m.title, about: m.about, definition, isNew });
      onSaved();
    } catch (e) {
      setRefusal({ detail: e instanceof Error ? e.message : t('errorGeneric'), status: e instanceof CardTemplateError ? e.status : 0 });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const refusedBlock = refusal ? refusalBlockIndex(refusal.detail) : preview.kind === 'refused' ? refusalBlockIndex(preview.detail) : null;
  const flaggedIds = new Set(shownIssues.filter((i) => i.blockId).map((i) => i.blockId));
  const pseudo = { name: `org.${m.name || 'name'}`, title: { ko: m.title, en: m.title }, about: m.about, slots: m.slots, source: 'org' } as CardTemplate;
  const byGroup: Record<string, BlockKind[]> = {};
  for (const k of BLOCK_ORDER) (byGroup[BLOCK_SPECS[k].group] ??= []).push(k);
  const groupLabel = (g: string) => (g === 'text' ? t('groupText') : g === 'info' ? t('groupInfo') : t('groupProgress'));

  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="card-template-builder">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5"><span className="text-ds-small text-ds-ink-3">{t('title')}</span><h2 className="m-0 text-ds-card-title font-semibold text-ds-ink">{isNew ? t('builderNewTitle') : m.title || m.name}</h2></div>
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="quiet" onClick={onCancel}>{t('cancel')}</Button>
          <Button variant="primary" disabled={saving} onClick={() => void save()}><Icon name="save" />{t('save')}</Button>
        </div>
      </div>
      <div className="grid min-w-0 gap-2 sm:grid-cols-[220px_220px_minmax(0,1fr)]">
        <Field label={t('nameLabel')}>{(c) => <Input {...c} value={m.title} onChange={(e) => edit({ ...m, title: e.target.value })} />}</Field>
        <Field label={t('callNameLabel')} hint={isNew ? t('callNameHint') : undefined}>{(c) => <Input {...c} className="font-mono" value={m.name} readOnly={!isNew} disabled={!isNew} onChange={(e) => edit({ ...m, name: e.target.value })} />}</Field>
        <Field label={`${t('aboutLabel')} (${t('aboutHint')})`}>{(c) => <Input {...c} value={m.about} onChange={(e) => edit({ ...m, about: e.target.value })} />}</Field>
      </div>
      {shownIssues.length > 0 ? <Banner tone="failed"><ul className="m-0 list-none p-0">{shownIssues.map((i, k) => <li key={k}>{issueText(t, m, i)}</li>)}</ul></Banner> : null}
      {refusal ? <Banner tone="failed">{refusal.status === 409 ? t('copyExists') : t('saveFailed')} {refusedBlock !== null ? t('refusedAtBlock', { n: refusedBlock + 1 }) : null} {t('brokenDetail')} <DataText>{refusalReason(refusal.detail)}</DataText></Banner> : null}
      <div className="grid min-w-0 gap-4 lg:grid-cols-[250px_minmax(0,1fr)_minmax(0,390px)]">
        <section className="hidden min-w-0 flex-col gap-2 rounded-ds-control border border-ds-line bg-ds-surface p-3 lg:flex" aria-label={t('paletteTitle')}>
          <div className="flex min-w-0 flex-col gap-0.5"><h3 className="m-0 text-ds-body font-semibold text-ds-ink">{t('paletteTitle')}</h3><p className="m-0 text-ds-small text-ds-ink-3">{t('paletteHint')}</p></div>
          {Object.entries(byGroup).map(([g, kinds]) => (
            <div key={g} className="flex min-w-0 flex-col gap-1">
              <span className="text-ds-small font-semibold text-ds-ink-3">{groupLabel(g)}</span>
              {kinds.map((k) => (
                <Button key={k} variant="secondary" aria-label={t('addBlockAria', { label: blockLabel(t, k) })} className="h-auto min-h-ds-touch w-full min-w-0 justify-start gap-2 whitespace-normal px-3 py-1.5 text-left font-normal" onClick={() => edit(addBlock(m, k))}>
                  <Icon name={BLOCK_SPECS[k].icon} className="shrink-0 text-ds-ink-2" />
                  <span className="flex min-w-0 flex-col"><span className="text-ds-body text-ds-ink">{blockLabel(t, k)}</span><span className="text-ds-small text-ds-ink-3">{blockHint(t, k)}</span></span>
                  <Icon name="add" className="ml-auto shrink-0 text-ds-ink-3" />
                </Button>
              ))}
            </div>
          ))}
        </section>
        <div className="flex min-w-0 flex-col gap-4">
          <section className="flex min-w-0 flex-col gap-2 rounded-ds-control border border-ds-line bg-ds-surface p-3" aria-label={t('composeTitle')}>
            <div className="flex min-w-0 flex-col gap-0.5"><h3 className="m-0 text-ds-body font-semibold text-ds-ink">{t('composeTitle')}</h3><p className="m-0 text-ds-small text-ds-ink-3">{t('composeHint')}</p></div>
            <div className="flex min-w-0 flex-col gap-2">
              {m.blocks.map((b, i) => (
                <BlockRow key={b.id} b={b} index={i} last={i === m.blocks.length - 1} m={m} flagged={flaggedIds.has(b.id) || refusedBlock === i}
                  onEdit={(key, v) => edit(setField(m, b.id, key, v))} onMove={(by) => edit(moveBlock(m, b.id, by))} onRemove={() => edit(removeBlock(m, b.id))} />
              ))}
            </div>
            <details className="lg:hidden">
              <summary className="flex min-h-ds-touch cursor-pointer list-none items-center justify-center gap-1.5 rounded-ds-control border border-ds-line-control bg-ds-surface-sunk px-4 text-ds-body font-medium text-ds-ink"><Icon name="add" />{t('paletteTitle')}</summary>
              <div className="mt-2 grid min-w-0 grid-cols-2 gap-1">
                {BLOCK_ORDER.map((k) => <Button key={k} variant="secondary" aria-label={t('addBlockAria', { label: blockLabel(t, k) })} className="h-auto min-h-ds-touch w-full min-w-0 justify-start gap-2 whitespace-normal px-3 py-1.5 text-left font-normal" onClick={() => edit(addBlock(m, k))}><Icon name={BLOCK_SPECS[k].icon} className="shrink-0 text-ds-ink-2" />{blockLabel(t, k)}</Button>)}
              </div>
            </details>
          </section>
          <VariablesSection m={m} onChange={edit} />
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <section className="flex min-w-0 flex-col gap-2 rounded-ds-control border border-ds-line bg-ds-surface p-3" aria-label={t('previewTitle')}>
            <div className="flex min-w-0 flex-col gap-0.5"><h3 className="m-0 text-ds-body font-semibold text-ds-ink">{t('previewTitle')}</h3><p className="m-0 text-ds-small text-ds-ink-3">{t('previewHint')}</p></div>
            {preview.kind === 'ok' ? (
              <>
                <div className="flex min-w-0 flex-col gap-1"><span className="flex items-center gap-1.5 text-ds-small font-semibold text-ds-ink-3"><Icon name="visibility" size="sm" />{t('previewAll')}</span><BlockCard blocks={preview.all} /></div>
                <div className="flex min-w-0 flex-col gap-1"><span className="flex items-center gap-1.5 text-ds-small font-semibold text-ds-ink-3"><Icon name="visibility" size="sm" />{t('previewRequired')}</span><BlockCard blocks={preview.required} /></div>
              </>
            ) : preview.kind === 'refused' ? <Banner tone="failed">{t('brokenDetail')} <DataText>{refusalReason(preview.detail)}</DataText></Banner> : <p className="m-0 text-ds-small text-ds-ink-3">{preview.kind === 'blocked' ? t('previewBlocked') : t('previewLoading')}</p>}
          </section>
          <section className="flex min-w-0 flex-col gap-2 rounded-ds-control border border-ds-line bg-ds-surface p-3" aria-label={t('callTitle')}>
            <div className="flex min-w-0 flex-col gap-0.5"><h3 className="m-0 text-ds-body font-semibold text-ds-ink">{t('callTitle')}</h3><p className="m-0 text-ds-small text-ds-ink-3">{t('callHint')}</p></div>
            <pre className="m-0 whitespace-pre-wrap rounded-ds-control border border-ds-line bg-ds-surface-sunk p-3 font-mono text-ds-mono-md text-ds-ink [overflow-wrap:anywhere]">{callShape(pseudo)}</pre>
          </section>
        </div>
      </div>
    </div>
  );
}
