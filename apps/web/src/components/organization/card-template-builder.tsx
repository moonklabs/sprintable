'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { DndContext, closestCenter, pointerWithin, useDraggable, useDroppable, type CollisionDetection, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useTranslations } from 'next-intl';
import { Banner } from '@/components/ds/banner';
import { Button } from '@/components/ds/button';
import { Checkbox } from '@/components/ds/checkbox';
import { Chip } from '@/components/ds/chip';
import { DataText } from '@/components/ds/data-text';
import { ConfirmDialog } from '@/components/ds/dialog';
import { Field } from '@/components/ds/field';
import { Icon } from '@/components/ds/icon';
import { IconButton } from '@/components/ds/icon-button';
import { Input, Textarea } from '@/components/ds/input';
import { ContextMenu, ContextMenuTrigger, Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ds/menu';
import { NativeSelect } from '@/components/ds/select';
import { useTouchSafePointerSensor } from '@/hooks/use-touch-safe-pointer-sensor';
import { BlockCard } from '@/components/chat/blocks/block-card';
import type { ChatBlockV2 } from '@/components/chat/blocks/block-types';
import {
  BLOCK_ORDER, BLOCK_SPECS, stringToLeaf, convertSlotKind, LIST_SLOT_KINDS, MAX_ENTRIES, emptyRow, isListValue, moveRow, withItemKeys, ITEM_KEY_KINDS, MAX_ITEM_KEYS, EDITABLE_SLOT_KINDS, isStringsValue, isGridValue, isNumbersValue, leafToString, addBlock, addSlot, appendVariable, isEditableSlot, mergeText, moveBlock, refusalBlockIndex, removeBlock, removeSlot, renameSlot,
  refusalReason, plainRefusal, applyDrop, insertBlockAt, moveBlockTo, DROP_END, PALETTE_DRAG_PREFIX, setField, toDefinition, updateSlot, usedVariables, validateModel, isVar,
  type BlockKind, type BuilderBlock, type BuilderModel, type FieldSpec, type FieldValue, type Issue, type ItemSpec, type KnownBlock, type Leaf, type ListRow, type ListValue, type StringsValue, type GridValue, type NumbersValue,
} from '@/lib/card-template-builder';
import { CardTemplateError, callShape, previewCardTemplate, sampleValues, saveCardTemplate, type CardTemplate, type CardTemplateSlot, type SlotKind } from '@/lib/card-templates';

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
    case 'fields': return t('blockFields');
    case 'stat': return t('blockStat');
    case 'progress': return t('blockProgress');
    case 'steps': return t('blockSteps');
    case 'checklist': return t('blockChecklist');
    case 'choices': return t('blockChoices');
    case 'actions': return t('blockActions');
    case 'ref': return t('blockRef');
    case 'table': return t('blockTable');
    case 'chart': return t('blockChart');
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
    case 'fields': return t('blockFieldsHint');
    case 'stat': return t('blockStatHint');
    case 'progress': return t('blockProgressHint');
    case 'steps': return t('blockStepsHint');
    case 'checklist': return t('blockChecklistHint');
    case 'choices': return t('blockChoicesHint');
    case 'actions': return t('blockActionsHint');
    case 'ref': return t('blockRefHint');
    case 'table': return t('blockTableHint');
    case 'chart': return t('blockChartHint');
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
    case 'fieldPairs': return t('fieldPairs');
    case 'fieldStats': return t('fieldStats');
    case 'fieldProgressTitle': return t('fieldProgressTitle');
    case 'fieldItems': return t('fieldItems');
    case 'fieldSteps': return t('fieldSteps');
    case 'fieldChecks': return t('fieldChecks');
    case 'itemLabel': return t('itemLabel');
    case 'itemValue': return t('itemValue');
    case 'itemStrike': return t('itemStrike');
    case 'itemUnit': return t('itemUnit');
    case 'itemStatus': return t('itemStatus');
    case 'itemDetail': return t('itemDetail');
    case 'itemPercent': return t('itemPercent');
    case 'itemState': return t('itemState');
    case 'itemTime': return t('itemTime');
    case 'itemNote': return t('itemNote');
    case 'fieldQuestion': return t('fieldQuestion');
    case 'fieldQuestionContext': return t('fieldQuestionContext');
    case 'fieldChoices': return t('fieldChoices');
    case 'fieldActions': return t('fieldActions');
    case 'choiceLabel': return t('choiceLabel');
    case 'choiceValue': return t('choiceValue');
    case 'choiceHint': return t('choiceHint');
    case 'choiceRecommended': return t('choiceRecommended');
    case 'actionLabel': return t('actionLabel');
    case 'actionValue': return t('actionValue');
    case 'actionStyle': return t('actionStyle');
    case 'actionConfirm': return t('actionConfirm');
    case 'fieldTarget': return t('fieldTarget');
    case 'fieldColumns': return t('fieldColumns');
    case 'fieldRows': return t('fieldRows');
    case 'fieldChartKind': return t('fieldChartKind');
    case 'fieldLabels': return t('fieldLabels');
    case 'fieldSeries': return t('fieldSeries');
    case 'seriesName': return t('seriesName');
    case 'seriesPoints': return t('seriesPoints');
    default: return t('fieldNextWho');
  }
}
function stateLabel(t: T, w: string): string {
  switch (w) {
    case 'working': case 'active': return t('blockStateWorking');
    case 'waiting': case 'pending': case 'wait': return t('blockStateWaiting');
    case 'done': return t('blockStateDone');
    case 'blocked': return t('blockStateBlocked');
    case 'pass': return t('wordPass');
    case 'primary': return t('wordPrimary');
    case 'danger': return t('wordDanger');
    case 'bar': return t('wordBar');
    case 'line': return t('wordLine');
    default: return t('blockStateFailed'); // (failed · fail)
  }
}
/** a refusal in plain words — `null` when the table does not know the sentence (the screen then shows the server's own text under «자세한 내용:») */
function refusalSentence(t: T, m: BuilderModel, detail: string): string | null {
  const r = plainRefusal(m, detail);
  if (!r) return null;
  const f = r.field;
  let where = '';
  if (f?.top) {
    const top = fieldLabel(t, f.top);
    const base = f.n ? t('rowTitle', { label: top, n: f.n }) : top;
    const cell = f.m ? `${base} · ${f.m}` : base;
    where = f.sub ? `${cell}: ${fieldLabel(t, f.sub)}` : cell;
  }
  const p = { where, ...r.params } as Record<string, string | number>;
  switch (r.code) {
    case 'tooLong': return t('refuseTooLong', p);
    case 'spaces': return t('refuseSpaces', p);
    case 'empty': return t('refuseEmpty', p);
    case 'emptyList': return t('refuseEmptyList', p);
    case 'tooMany': return t('refuseTooMany', p);
    case 'listSize': return t('refuseListSize', p);
    case 'oneOf': return t('refuseOneOf', p);
    case 'yesNo': return t('refuseYesNo', p);
    case 'rowWidth': return t('refuseRowWidth', p);
    case 'pointsCount': return t('refusePointsCount', p);
    case 'pointValue': return t('refusePointValue', p);
    case 'valueTwice': return t('refuseValueTwice', p);
    case 'oneRecommended': return t('refuseOneRecommended', p);
    case 'onePrimary': return t('refuseOnePrimary', p);
    case 'percent': return t('refusePercent', p);
    case 'refMissing': return t('refuseRefMissing', p);
    case 'unknownBlock': return t('refuseUnknownBlock', p);
    case 'varUnknown': return t('refuseVarUnknown', p);
    case 'varUnused': return t('refuseVarUnused', p);
    case 'varName': return t('refuseVarName', p);
    case 'varReserved': return t('refuseVarReserved', p);
    case 'varTwice': return t('refuseVarTwice', p);
    case 'enumOptions': return t('refuseEnumOptions', p);
    case 'nothingLeft': return t('refuseNothingLeft', p);
    case 'sampleLimit': return t('refuseSampleLimit', p);
    case 'templateBig': return t('refuseTemplateBig', p);
    default: return null;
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
    case 'listNoItemKeys': return t('issueListNoItemKeys', { name: i.variable ?? '' });
    case 'targetInvalid': return t('issueTargetInvalid', { n: (i.blockIndex ?? 0) + 1, name: i.variable ?? '' });
    case 'valueTwice': case 'valueSpaces': case 'onlyOne': {
      const b = m.blocks[i.blockIndex ?? 0];
      const n = (i.blockIndex ?? 0) + 1;
      const block = b && b.kind !== 'raw' ? blockLabel(t, b.kind) : '';
      const spec = b && b.kind !== 'raw' ? BLOCK_SPECS[b.kind].fields.find((x) => x.key === i.field)?.item?.fields.find((x) => x.key === i.rowField) : undefined;
      const field = spec ? fieldLabel(t, spec) : '';
      if (i.code === 'onlyOne') return t('issueOnlyOne', { n, block, field, row: (i.rowIndex ?? 0) + 1 });
      return t(i.code === 'valueTwice' ? 'issueValueTwice' : 'issueValueSpaces', { n, block, row: (i.rowIndex ?? 0) + 1, field });
    }
    case 'maxEntriesInvalid': return t('issueMaxEntriesInvalid', { name: i.variable ?? '' });
    case 'pointInvalid': case 'pointsNeedLabels': {
      const n = (i.blockIndex ?? 0) + 1;
      const b = m.blocks[i.blockIndex ?? 0];
      const block = b && b.kind !== 'raw' ? blockLabel(t, b.kind) : '';
      if (i.code === 'pointsNeedLabels') return t('issuePointsNeedLabels', { n, block, name: i.variable ?? '' });
      return t('issuePointInvalid', { n, block, row: (i.rowIndex ?? 0) + 1 });
    }
    case 'stringEmpty': case 'gridNeedsColumns': {
      const b = m.blocks[i.blockIndex ?? 0];
      const n = (i.blockIndex ?? 0) + 1;
      const block = b && b.kind !== 'raw' ? blockLabel(t, b.kind) : '';
      if (i.code === 'gridNeedsColumns') return t('issueGridNeedsColumns', { n, block, name: i.variable ?? '' });
      const spec = b && b.kind !== 'raw' ? BLOCK_SPECS[b.kind].fields.find((x) => x.key === i.field) : undefined;
      return t('issueStringEmpty', { n, block, field: spec ? fieldLabel(t, spec) : '', row: (i.rowIndex ?? 0) + 1 });
    }
    case 'listEmpty': case 'listTooLong': case 'listVariableInvalid': case 'rowFieldEmpty': {
      const b = m.blocks[i.blockIndex ?? 0];
      const n = (i.blockIndex ?? 0) + 1;
      const block = b && b.kind !== 'raw' ? blockLabel(t, b.kind) : '';
      if (i.code === 'listEmpty') return t('issueListEmpty', { n, block });
      if (i.code === 'listTooLong') return t('issueListTooLong', { n, block });
      if (i.code === 'listVariableInvalid') return t('issueListVariableInvalid', { n, block, name: i.variable ?? '' });
      const spec = b && b.kind !== 'raw' ? BLOCK_SPECS[b.kind].fields.find((x) => x.key === i.field)?.item?.fields.find((x) => x.key === i.rowField) : undefined;
      return t('issueRowFieldEmpty', { n, block, row: (i.rowIndex ?? 0) + 1, field: spec ? fieldLabel(t, spec) : '' });
    }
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

/** a word field (a fixed word, or a variable chip of a word-kind variable) — shared by a block's own word field and by the entries of a list */
function WordField({ label, words, leaf, onChange, enumSlots }: { label: string; words: readonly string[]; leaf: Leaf; onChange: (l: Leaf) => void; enumSlots: string[] }) {
  const t = useTranslations('cardTemplates');
  const fixed = leaf.length === 1 && !isVar(leaf[0]!) ? leaf[0]!.t : '';
  const chip = leaf.find(isVar);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <NativeSelect aria-label={label} className="w-auto" value={fixed} onChange={(e) => onChange(e.target.value ? [{ t: e.target.value }] : [])}>
        <option value="">{t('pickWord')}</option>
        {words.map((w) => <option key={w} value={w}>{stateLabel(t, w)}</option>)}
      </NativeSelect>
      {chip ? (
        <span className="inline-flex items-center gap-0.5"><Chip tone="action" mono icon="function">{chip.v}</Chip><IconButton variant="quiet" icon="close" iconSize="sm" className="size-6" label={t('removeChip', { name: chip.v })} onClick={() => onChange([])} /></span>
      ) : enumSlots.length > 0 ? (
        <NativeSelect aria-label={t('insertVariableFor', { label })} className="w-auto" value="" onChange={(e) => { if (e.target.value) onChange([{ v: e.target.value }]); }}>
          <option value="">{t('orVariable')}</option>
          {enumSlots.map((n) => <option key={n} value={n}>{n}</option>)}
        </NativeSelect>
      ) : null}
    </div>
  );
}

/** a list field: entries typed in rows, or the whole list taken from a LIST VARIABLE (never both) */
function ListEditor({ label, item, value, onChange, m, blockNo, points = 0, labelNames = null }: { label: string; item: ItemSpec; value: ListValue; onChange: (v: ListValue) => void; m: BuilderModel; blockNo: number; points?: number; labelNames?: string[] | null }) {
  const t = useTranslations('cardTemplates');
  const scalar = m.slots.filter((s) => s.kind === 'text' || s.kind === 'enum' || s.kind === 'int' || s.kind === 'bool').map((s) => s.name);
  const enumSlots = m.slots.filter((s) => s.kind === 'enum').map((s) => s.name);
  const listSlots = m.slots.filter((s) => s.kind === 'list').map((s) => s.name);
  const asVar = value.mode === 'var';
  const rows: ListRow[] = value.mode === 'rows' ? value.rows : [];
  const setRows = (next: ListRow[]) => onChange({ mode: 'rows', rows: next });
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid={`builder-list-${blockNo}`}>
      <Checkbox label={t('asVariable', { kind: kindLabel(t, 'list') })} aria-label={t('asVariableFor', { label, kind: kindLabel(t, 'list') })} checked={asVar} onCheckedChange={(c) => onChange(c === true ? { mode: 'var', name: listSlots[0] ?? '' } : { mode: 'rows', rows: [] })} />
      {value.mode === 'var' ? (
        listSlots.length > 0 ? (
          <NativeSelect aria-label={t('pickVariable', { label, kind: kindLabel(t, 'list') })} className="w-auto" value={value.name} onChange={(e) => onChange({ mode: 'var', name: e.target.value })}>
            {value.name === '' || !listSlots.includes(value.name) ? <option value={value.name}>{t('pickWord')}</option> : null}
            {listSlots.map((n) => <option key={n} value={n}>{n}</option>)}
          </NativeSelect>
        ) : <p className="m-0 text-ds-small text-ds-ink-3">{t('listVariableNone')}</p>
      ) : (
        <div className="flex min-w-0 flex-col gap-2">
          {rows.map((row, ri) => (
            <div key={ri} className="flex min-w-0 flex-col gap-1.5 rounded-ds-control border border-ds-line bg-ds-surface p-2" data-testid={`builder-row-${blockNo}-${ri}`}>
              <div className="flex min-w-0 items-center gap-1">
                <span className="min-w-0 flex-1 text-ds-small font-semibold text-ds-ink-2">{t('rowTitle', { label, n: ri + 1 })}</span>
                <IconButton variant="quiet" icon="expand_less" label={t('stringUp', { label, n: ri + 1 })} disabled={ri === 0} onClick={() => setRows(moveRow(rows, ri, -1))} />
                <IconButton variant="quiet" icon="expand_more" label={t('stringDown', { label, n: ri + 1 })} disabled={ri === rows.length - 1} onClick={() => setRows(moveRow(rows, ri, 1))} />
                <IconButton variant="quiet" icon="delete" label={t('stringRemove', { label, n: ri + 1 })} onClick={() => setRows(rows.filter((_, j) => j !== ri))} />
              </div>
              {item.fields.map((f) => {
                const fl = fieldLabel(t, f);
                const lbl = t('rowFieldLabel', { label, n: ri + 1, field: fl });
                const x = row[f.key];
                const set = (v: Leaf | boolean | number | undefined) => setRows(rows.map((r, j) => (j === ri ? { ...r, [f.key]: v } : r)));
                if (f.kind === 'yesno') return <Checkbox key={f.key} label={fl} aria-label={lbl} checked={x === true} onCheckedChange={(c) => set(c === true ? true : undefined)} />;
                if (f.kind === 'int') return <div key={f.key} className="flex min-w-0 flex-col gap-0.5"><span className="text-ds-small text-ds-ink-3">{fl}{f.required ? '' : ` · ${t('optional')}`}</span><Input aria-label={lbl} type="number" className="w-28" min={f.range?.[0]} max={f.range?.[1]} value={typeof x === 'number' ? x : ''} onChange={(e) => set(e.target.value === '' ? undefined : Math.trunc(Number(e.target.value)))} /></div>;
                if (f.kind === 'numbers') return <NumbersEditor key={f.key} label={fl} fieldLabel={lbl} value={isNumbersValue(x) ? x : { mode: 'items', items: [] }} onChange={(next) => set(next as never)} m={m} labelNames={labelNames} />;
                if (f.kind === 'word') return <div key={f.key} className="flex min-w-0 flex-col gap-0.5"><span className="text-ds-small text-ds-ink-3">{fl}</span><WordField label={lbl} words={f.words ?? []} leaf={Array.isArray(x) ? x : []} onChange={set} enumSlots={enumSlots} /></div>;
                return <div key={f.key} className="flex min-w-0 flex-col gap-0.5"><span className="text-ds-small text-ds-ink-3">{fl}{f.required ? '' : ` · ${t('optional')}`}</span><LeafEditor leaf={Array.isArray(x) ? x : []} onChange={set} variables={scalar} label={lbl} /></div>;
              })}
            </div>
          ))}
          <div className="flex min-w-0 items-center gap-2">
            <Button variant="secondary" disabled={rows.length >= item.max} onClick={() => setRows([...rows, emptyRow(item, points)])}><Icon name="add" />{t('stringAdd', { label })}</Button>
            {rows.length >= item.max ? <span className="text-ds-small text-ds-ink-3">{t('rowLimit', { max: item.max })}</span> : null}
          </div>
        </div>
      )}
    </div>
  );
}

/** a `strings` field (a table's column names): one text per line, or the whole list taken from a `strings` VARIABLE — never both */
function StringsEditor({ label, spec, value, onChange, m }: { label: string; spec: NonNullable<FieldSpec['strings']>; value: StringsValue; onChange: (v: StringsValue) => void; m: BuilderModel }) {
  const t = useTranslations('cardTemplates');
  const scalar = m.slots.filter((s) => s.kind === 'text' || s.kind === 'enum' || s.kind === 'int' || s.kind === 'bool').map((s) => s.name);
  const stringsSlots = m.slots.filter((s) => s.kind === 'strings').map((s) => s.name);
  const items = value.mode === 'items' ? value.items : [];
  const setItems = (next: Leaf[]) => onChange({ mode: 'items', items: next });
  const move = (i: number, by: number) => { const next = [...items]; const [x] = next.splice(i, 1); next.splice(i + by, 0, x!); setItems(next); };
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Checkbox label={t('asVariable', { kind: kindLabel(t, 'strings') })} aria-label={t('asVariableFor', { label, kind: kindLabel(t, 'strings') })} checked={value.mode === 'var'} onCheckedChange={(c) => onChange(c === true ? { mode: 'var', name: stringsSlots[0] ?? '' } : { mode: 'items', items: [] })} />
      {value.mode === 'var' ? (
        stringsSlots.length > 0 ? (
          <NativeSelect aria-label={t('pickVariable', { label, kind: kindLabel(t, 'strings') })} className="w-auto" value={value.name} onChange={(e) => onChange({ mode: 'var', name: e.target.value })}>
            {value.name === '' || !stringsSlots.includes(value.name) ? <option value={value.name}>{t('pickWord')}</option> : null}
            {stringsSlots.map((n) => <option key={n} value={n}>{n}</option>)}
          </NativeSelect>
        ) : <p className="m-0 text-ds-small text-ds-ink-3">{t('stringsVariableNone')}</p>
      ) : (
        <div className="flex min-w-0 flex-col gap-1.5">
          {items.map((l, i) => (
            <div key={i} className="flex min-w-0 items-start gap-1">
              <div className="min-w-0 flex-1"><LeafEditor leaf={l} onChange={(next) => setItems(items.map((x, j) => (j === i ? next : x)))} variables={scalar} label={t('stringItemFor', { label, n: i + 1 })} /></div>
              <IconButton variant="quiet" icon="expand_less" label={t('stringUp', { label, n: i + 1 })} disabled={i === 0} onClick={() => move(i, -1)} />
              <IconButton variant="quiet" icon="expand_more" label={t('stringDown', { label, n: i + 1 })} disabled={i === items.length - 1} onClick={() => move(i, 1)} />
              <IconButton variant="quiet" icon="delete" label={t('stringRemove', { label, n: i + 1 })} onClick={() => setItems(items.filter((_, j) => j !== i))} />
            </div>
          ))}
          <div className="flex min-w-0 items-center gap-2">
            <Button variant="secondary" disabled={items.length >= spec.max} onClick={() => setItems([...items, []])}><Icon name="add" />{t('stringAdd', { label })}</Button>
            {items.length >= spec.max ? <span className="text-ds-small text-ds-ink-3">{t('stringLimit', { max: spec.max })}</span> : null}
          </div>
        </div>
      )}
    </div>
  );
}

/** a `grid` field (a table's body): rows of cells as wide as the columns, or the whole grid taken from a `grid` VARIABLE */
function GridEditor({ label, spec, value, onChange, m, columns }: { label: string; spec: NonNullable<FieldSpec['grid']>; value: GridValue; onChange: (v: GridValue) => void; m: BuilderModel; columns: StringsValue }) {
  const t = useTranslations('cardTemplates');
  const gridSlots = m.slots.filter((s) => s.kind === 'grid').map((s) => s.name);
  const scalar = m.slots.filter((s) => s.kind === 'text' || s.kind === 'enum' || s.kind === 'int' || s.kind === 'bool').map((s) => s.name);
  const colLeaves = columns.mode === 'items' ? columns.items : null;
  const rows = value.mode === 'grid' ? value.rows : [];
  const setRows = (next: Leaf[][]) => onChange({ mode: 'grid', rows: next });
  const move = (i: number, by: number) => { const next = [...rows]; const [x] = next.splice(i, 1); next.splice(i + by, 0, x!); setRows(next); };
  const asVar = value.mode === 'var';
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Checkbox label={t('asVariable', { kind: kindLabel(t, 'grid') })} aria-label={t('asVariableFor', { label, kind: kindLabel(t, 'grid') })} checked={asVar} onCheckedChange={(c) => onChange(c === true ? { mode: 'var', name: gridSlots[0] ?? '' } : { mode: 'grid', rows: [] })} />
      {value.mode === 'var' ? (
        gridSlots.length > 0 ? (
          <NativeSelect aria-label={t('pickVariable', { label, kind: kindLabel(t, 'grid') })} className="w-auto" value={value.name} onChange={(e) => onChange({ mode: 'var', name: e.target.value })}>
            {value.name === '' || !gridSlots.includes(value.name) ? <option value={value.name}>{t('pickWord')}</option> : null}
            {gridSlots.map((n) => <option key={n} value={n}>{n}</option>)}
          </NativeSelect>
        ) : <p className="m-0 text-ds-small text-ds-ink-3">{t('gridVariableNone')}</p>
      ) : colLeaves === null ? (
        <p className="m-0 text-ds-small text-ds-ink-3">{t('gridNeedsFixedColumns')}</p>
      ) : colLeaves.length === 0 ? (
        <p className="m-0 text-ds-small text-ds-ink-3">{t('gridNoColumns')}</p>
      ) : (
        <div className="flex min-w-0 flex-col gap-2">
          {rows.map((row, ri) => (
            <div key={ri} className="flex min-w-0 flex-col gap-1.5 rounded-ds-control border border-ds-line bg-ds-surface p-2">
              <div className="flex min-w-0 items-center gap-1">
                <span className="min-w-0 flex-1 text-ds-small font-semibold text-ds-ink-2">{t('gridRowTitle', { n: ri + 1 })}</span>
                <IconButton variant="quiet" icon="expand_less" label={t('gridRowUp', { n: ri + 1 })} disabled={ri === 0} onClick={() => move(ri, -1)} />
                <IconButton variant="quiet" icon="expand_more" label={t('gridRowDown', { n: ri + 1 })} disabled={ri === rows.length - 1} onClick={() => move(ri, 1)} />
                <IconButton variant="quiet" icon="delete" label={t('gridRowRemove', { n: ri + 1 })} onClick={() => setRows(rows.filter((_, j) => j !== ri))} />
              </div>
              {colLeaves.map((cl, ci) => {
                const colName = leafToString(cl) || t('gridColumnUnnamed');
                const cell = row[ci] ?? [];
                const lbl = t('gridCell', { row: ri + 1, col: ci + 1, name: colName });
                const set = (next: Leaf) => setRows(rows.map((r, j) => (j === ri ? colLeaves.map((_, c) => (c === ci ? next : (r[c] ?? []))) : r)));
                return (
                  <div key={ci} className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-ds-small text-ds-ink-3">{colName}</span>
                    <LeafEditor leaf={cell} onChange={set} variables={scalar} label={lbl} />
                  </div>
                );
              })}
            </div>
          ))}
          <div className="flex min-w-0 items-center gap-2">
            <Button variant="secondary" disabled={rows.length >= spec.max} onClick={() => setRows([...rows, colLeaves.map(() => [] as Leaf)])}><Icon name="add" />{t('gridRowAdd')}</Button>
            {rows.length >= spec.max ? <span className="text-ds-small text-ds-ink-3">{t('gridRowLimit', { max: spec.max })}</span> : null}
          </div>
        </div>
      )}
    </div>
  );
}

/** a series' points: one number per label (typed), or the whole list from a `numbers` VARIABLE — typed points need the labels typed too (their number is the points' number) */
function NumbersEditor({ label, fieldLabel: lbl, value, onChange, m, labelNames }: { label: string; fieldLabel: string; value: NumbersValue; onChange: (v: NumbersValue) => void; m: BuilderModel; labelNames: string[] | null }) {
  const t = useTranslations('cardTemplates');
  const numbersSlots = m.slots.filter((s) => s.kind === 'numbers').map((s) => s.name);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="text-ds-small text-ds-ink-3">{label}</span>
      <Checkbox label={t('asVariable', { kind: kindLabel(t, 'numbers') })} aria-label={t('asVariableFor', { label: lbl, kind: kindLabel(t, 'numbers') })} checked={value.mode === 'var'} onCheckedChange={(c) => onChange(c === true ? { mode: 'var', name: numbersSlots[0] ?? '' } : { mode: 'items', items: Array.from({ length: labelNames?.length ?? 0 }, () => undefined) })} />
      {value.mode === 'var' ? (
        numbersSlots.length > 0 ? (
          <NativeSelect aria-label={t('pickVariable', { label: lbl, kind: kindLabel(t, 'numbers') })} className="w-auto" value={value.name} onChange={(e) => onChange({ mode: 'var', name: e.target.value })}>
            {value.name === '' || !numbersSlots.includes(value.name) ? <option value={value.name}>{t('pickWord')}</option> : null}
            {numbersSlots.map((n) => <option key={n} value={n}>{n}</option>)}
          </NativeSelect>
        ) : <p className="m-0 text-ds-small text-ds-ink-3">{t('numbersVariableNone')}</p>
      ) : labelNames === null ? (
        <p className="m-0 text-ds-small text-ds-ink-3">{t('pointsNeedLabelsHint')}</p>
      ) : labelNames.length === 0 ? (
        <p className="m-0 text-ds-small text-ds-ink-3">{t('pointsNoLabels')}</p>
      ) : (
        <div className="flex min-w-0 flex-wrap gap-2">
          {labelNames.map((ln, i) => (
            <div key={i} className="flex min-w-0 flex-col gap-0.5">
              <span className="text-ds-small text-ds-ink-3">{ln || t('pointUnnamed', { n: i + 1 })}</span>
              <Input aria-label={t('rowTitle', { label: lbl, n: i + 1 })} type="number" min={0} step="any" className="w-24" value={typeof value.items[i] === 'number' ? value.items[i] : ''} onChange={(e) => onChange({ mode: 'items', items: Array.from({ length: labelNames.length }, (_, j) => (j === i ? (e.target.value === '' ? undefined : Number(e.target.value)) : value.items[j])) })} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * which card a drop lands on is judged by the POINTER (the card under it), not by the centre of the dragged rectangle — the handle sits at a tall card's top-left, so that rectangle's centre hangs far below the pointer and picked the card under the
 * wrong one (the docs tree hit the same thing: «판정은 포인터로만», 4752). Over no card (a gap) → the nearest centre.
 */
const dropTarget: CollisionDetection = (args) => {
  const under = pointerWithin(args);
  return under.length > 0 ? under : closestCenter(args);
};

/** a palette entry: a click adds the block at the end (as before) · pulling it onto the card list puts a NEW block where it is let go (mouse only — the touch-safe sensor never starts a drag from a finger) */
function PaletteItem({ kind, onAdd }: { kind: BlockKind; onAdd: () => void }) {
  const t = useTranslations('cardTemplates');
  const { setNodeRef, listeners, transform, isDragging } = useDraggable({ id: `${PALETTE_DRAG_PREFIX}${kind}` });
  return (
    <Button ref={setNodeRef} variant="secondary" aria-label={t('addBlockAria', { label: blockLabel(t, kind) })} style={{ transform: CSS.Translate.toString(transform), opacity: isDragging ? 0.6 : 1, zIndex: isDragging ? 20 : undefined, position: isDragging ? 'relative' : undefined }}
      className="h-auto min-h-ds-touch w-full min-w-0 justify-start gap-2 whitespace-normal px-3 py-1.5 text-left font-normal" onClick={onAdd} {...listeners}>
      <Icon name={BLOCK_SPECS[kind].icon} className="shrink-0 text-ds-ink-2" />
      <span className="flex min-w-0 flex-col"><span className="text-ds-body text-ds-ink">{blockLabel(t, kind)}</span><span className="text-ds-small text-ds-ink-3">{blockHint(t, kind)}</span></span>
      <Icon name="add" className="ml-auto shrink-0 text-ds-ink-3" />
    </Button>
  );
}

/** the strip under the last card: dropping on it puts the block last (and is the only place to drop on when the card list is still empty) */
function DropEnd({ empty }: { empty: boolean }) {
  const t = useTranslations('cardTemplates');
  const { setNodeRef, isOver } = useDroppable({ id: DROP_END });
  return (
    <div ref={setNodeRef} data-testid="builder-drop-end" aria-hidden="true" className={`flex min-w-0 items-center justify-center rounded-ds-control text-ds-small text-ds-ink-3 ${empty ? 'min-h-16 border border-dashed border-ds-line-control' : 'min-h-3'} ${isOver ? 'border border-solid border-ds-action bg-ds-action-soft' : ''}`}>
      {empty || isOver ? t('dropEnd') : null}
    </div>
  );
}

/** the keys a block answers to when the BLOCK itself (not a field inside it) has the focus: Delete / Backspace removes it · ⌘ / Ctrl + ↑ ↓ moves it. ⌘↑ ↓ also work from its own buttons but never from a text field (they move the caret there). */
const isTypingTarget = (el: EventTarget | null) => el instanceof HTMLElement && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);

function BlockRow({ b, index, last, m, flagged, onEdit, onMove, onMoveEdge, onRemove }: {
  b: BuilderBlock; index: number; last: boolean; m: BuilderModel; flagged: boolean; onEdit: (key: string, v: FieldValue) => void; onMove: (by: -1 | 1) => void; onMoveEdge: (edge: 'top' | 'bottom') => void; onRemove: (viaKey?: boolean) => void;
}) {
  const t = useTranslations('cardTemplates');
  const { setNodeRef, setActivatorNodeRef, listeners, transform, transition, isDragging } = useSortable({ id: b.id });
  const rowStyle = { transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1 };
  const scalar = m.slots.filter((s) => s.kind !== 'list' && s.kind !== 'ref' && s.kind !== 'strings' && s.kind !== 'grid' && s.kind !== 'numbers').map((s) => s.name);
  const known = b.kind === 'raw' ? null : (b as KnownBlock);
  const spec = known ? BLOCK_SPECS[known.kind] : null;
  const rowName = known ? blockLabel(t, known.kind) : t('blockRaw');
  // the right-click menu and the ⋯ button carry the SAME entries (a right click alone would leave phones and keyboards out)
  const menuItems = (
    <>
      <MenuItem icon="expand_less" disabled={index === 0} onClick={() => onMove(-1)}>{t('menuUp')}</MenuItem>
      <MenuItem icon="expand_more" disabled={last} onClick={() => onMove(1)}>{t('menuDown')}</MenuItem>
      <MenuItem disabled={index === 0} onClick={() => onMoveEdge('top')}>{t('menuTop')}</MenuItem>
      <MenuItem disabled={last} onClick={() => onMoveEdge('bottom')}>{t('menuBottom')}</MenuItem>
      <MenuSeparator />
      <MenuItem icon="delete" variant="danger" onClick={() => onRemove()}>{t('menuRemove')}</MenuItem>
    </>
  );
  // a right click / a long press that starts in a text field is the FIELD's (its own menu: paste · spelling …): cut it in the capture phase, before Base UI's trigger handlers (which would open the block menu and, at the document, cancel the browser's menu).
  // The block menu stays for the frame · the head line · the empty places.
  // …and so is anything that starts OUTSIDE this frame in the page — the ⋯ menu's popup is a portal: out of the frame in the DOM, yet inside it in React's tree, so its entries' right clicks / long presses would reach this trigger too.
  const keepFieldOwnMenu = (e: React.SyntheticEvent) => { if (isTypingTarget(e.target) || !(e.target instanceof Node && e.currentTarget.contains(e.target))) e.stopPropagation(); };
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if ((e.metaKey || e.ctrlKey) && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && !isTypingTarget(e.target)) {
      e.preventDefault();
      const by = e.key === 'ArrowUp' ? -1 : 1;
      if (by === -1 ? index > 0 : !last) onMove(by); // (a moved block keeps the focus: React puts it back on the element that had it when that element is still in the page)
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && e.target === e.currentTarget && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); onRemove(true); }
  };
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<div ref={setNodeRef} style={rowStyle} onContextMenuCapture={keepFieldOwnMenu} onTouchStartCapture={keepFieldOwnMenu} role="group" tabIndex={0} aria-label={t('blockFrame', { n: index + 1, label: rowName })} aria-keyshortcuts="Delete Control+ArrowUp Control+ArrowDown Meta+ArrowUp Meta+ArrowDown" data-block-id={b.id} onKeyDown={onKeyDown}
      className={`flex min-w-0 flex-col gap-2 rounded-ds-control border p-3 outline-none focus-visible:ring-2 focus-visible:ring-ds-action focus-visible:ring-offset-1 focus-visible:ring-offset-ds-background ${flagged ? 'border-ds-failed bg-ds-failed-soft' : 'border-ds-line bg-ds-surface-high'}`} data-testid={`builder-block-${index}`} />}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <IconButton ref={setActivatorNodeRef} variant="quiet" icon="drag_indicator" label={t('blockDrag', { n: index + 1, label: rowName })} className="cursor-grab touch:hidden" {...listeners} />
        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-ds-surface-sunk text-ds-small text-ds-ink-2">{index + 1}</span>
        {spec ? <Icon name={spec.icon} className="shrink-0 text-ds-ink-2" /> : <Icon name="code" className="shrink-0 text-ds-ink-2" />}
        <span className="min-w-[4.5rem] flex-1 text-ds-body font-semibold text-ds-ink">{known ? blockLabel(t, known.kind) : t('blockRaw')}</span>
        <div className="ml-auto flex shrink-0 items-center">
        <IconButton variant="quiet" icon="expand_less" label={t('moveUp', { n: index + 1, label: rowName })} disabled={index === 0} onClick={() => onMove(-1)} />
        <IconButton variant="quiet" icon="expand_more" label={t('moveDown', { n: index + 1, label: rowName })} disabled={last} onClick={() => onMove(1)} />
        <IconButton variant="quiet" icon="delete" label={t('blockDelete', { n: index + 1, label: rowName })} onClick={() => onRemove()} />
        <Menu>
          <MenuTrigger render={<IconButton variant="quiet" icon="more_horiz" label={t('blockMore', { n: index + 1, label: rowName })} />} />
          <MenuContent align="end">{menuItems}</MenuContent>
        </Menu>
        </div>
      </div>
      {known && spec ? spec.fields.map((f) => {
        const label = fieldLabel(t, f);
        const v = known.values[f.key];
        if (f.kind === 'yesno') return <Checkbox key={f.key} label={label} checked={v === true} onCheckedChange={(c) => onEdit(f.key, c === true)} />;
        const leaf = Array.isArray(v) ? v : [];
        if (f.kind === 'strings') {
          const sv: StringsValue = isStringsValue(v) ? v : { mode: 'items', items: [] };
          return (
            <div key={f.key} className="flex min-w-0 flex-col gap-1">
              <span className="text-ds-small text-ds-ink-3">{label}</span>
              <StringsEditor label={label} spec={f.strings!} value={sv} onChange={(next) => onEdit(f.key, next)} m={m} />
            </div>
          );
        }
        if (f.kind === 'grid') {
          const gv: GridValue = isGridValue(v) ? v : { mode: 'grid', rows: [] };
          const cols = (known as KnownBlock).values[f.grid!.columnsKey];
          return (
            <div key={f.key} className="flex min-w-0 flex-col gap-1">
              <span className="text-ds-small text-ds-ink-3">{label}</span>
              <GridEditor label={label} spec={f.grid!} value={gv} onChange={(next) => onEdit(f.key, next)} m={m} columns={isStringsValue(cols) ? cols : { mode: 'items', items: [] }} />
            </div>
          );
        }
        if (f.kind === 'object') {
          const refSlots = m.slots.filter((x) => x.kind === 'ref').map((x) => x.name);
          const cur = typeof v === 'string' ? v : '';
          return (
            <div key={f.key} className="flex min-w-0 flex-col gap-1">
              <span className="text-ds-small text-ds-ink-3">{label}</span>
              {refSlots.length > 0 ? (
                <NativeSelect aria-label={label} className="w-auto" value={cur} onChange={(e) => onEdit(f.key, e.target.value)}>
                  {cur === '' || !refSlots.includes(cur) ? <option value={cur}>{t('pickWord')}</option> : null}
                  {refSlots.map((n) => <option key={n} value={n}>{n}</option>)}
                </NativeSelect>
              ) : <p className="m-0 text-ds-small text-ds-ink-3">{t('targetNone')}</p>}
            </div>
          );
        }
        if (f.kind === 'list') {
          const lv: ListValue = isListValue(v) ? v : { mode: 'rows', rows: [] };
          return (
            <div key={f.key} className="flex min-w-0 flex-col gap-1">
              <span className="text-ds-small text-ds-ink-3">{label}</span>
              <ListEditor label={label} item={f.item!} value={lv} onChange={(next) => onEdit(f.key, next)} m={m} blockNo={index}{...(known!.kind === 'chart' ? (() => { const lb = (known as KnownBlock).values.labels; const names = isStringsValue(lb) && lb.mode === 'items' ? lb.items.map((l) => leafToString(l) ?? '') : null; return { points: names?.length ?? 0, labelNames: names }; })() : {})} />
            </div>
          );
        }
        if (f.kind === 'word') {
          return (
            <div key={f.key} className="flex min-w-0 flex-col gap-1">
              <span className="text-ds-small text-ds-ink-3">{label}</span>
              <WordField label={label} words={f.words ?? []} leaf={leaf} onChange={(l) => onEdit(f.key, l)} enumSlots={m.slots.filter((x) => x.kind === 'enum').map((x) => x.name)} />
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
      </ContextMenuTrigger>
      <MenuContent align="start">{menuItems}</MenuContent>
    </ContextMenu>
  );
}

/** the keys one entry of a LIST variable has (name · kind · must be filled · choices) — what a list block's rows can use, and what the agent sends per entry */
function ItemKeys({ slot, onChange }: { slot: CardTemplateSlot; onChange: (s: CardTemplateSlot) => void }) {
  const t = useTranslations('cardTemplates');
  const keys = slot.item ?? [];
  const edit = (i: number, patch: Partial<CardTemplateSlot>) => onChange(withItemKeys(slot, (k) => k.map((x, j) => (j === i ? { ...x, ...patch } : x))));
  return (
    <div className="flex basis-full min-w-0 flex-col gap-1 rounded-ds-control border border-ds-line bg-ds-surface p-2" data-testid={`builder-itemkeys-${slot.name}`}>
      <span className="text-ds-small font-semibold text-ds-ink-2">{t('itemKeysTitle')}</span>
      {keys.map((k, i) => (
        <div key={`${i}:${k.kind}`} className="flex min-w-0 flex-wrap items-center gap-2">
          <Input aria-label={t('itemKeyName', { name: `${slot.name}.${k.name}` })} className="w-28 font-mono" defaultValue={k.name} onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== k.name && !keys.some((x) => x.name === v)) edit(i, { name: v }); else e.target.value = k.name; }} />
          <NativeSelect aria-label={t('itemKeyKind', { name: `${slot.name}.${k.name}` })} className="w-auto" value={k.kind} onChange={(e) => onChange(withItemKeys(slot, (kk) => kk.map((x, j) => (j === i ? convertSlotKind(x, e.target.value as SlotKind) : x))))}>
            {ITEM_KEY_KINDS.map((kd) => <option key={kd} value={kd}>{kindLabel(t, kd)}</option>)}
          </NativeSelect>
          <Checkbox label={t('requiredCheck')} aria-label={t('itemKeyRequired', { name: `${slot.name}.${k.name}` })} checked={k.required} onCheckedChange={(c) => edit(i, { required: c === true })} />
          {k.kind === 'enum' ? <Input aria-label={t('itemKeyOptions', { name: `${slot.name}.${k.name}` })} className="min-w-32 flex-1" defaultValue={(k.options ?? []).join(', ')} onBlur={(e) => edit(i, { options: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} /> : null}
          <IconButton variant="quiet" icon="delete" label={t('itemKeyRemove', { name: `${slot.name}.${k.name}` })} onClick={() => onChange(withItemKeys(slot, (kk) => kk.filter((_, j) => j !== i)))} />
        </div>
      ))}
      <Button variant="secondary" className="self-start" disabled={keys.length >= MAX_ITEM_KEYS} onClick={() => { let n = keys.length + 1; while (keys.some((x) => x.name === `key_${n}`)) n += 1; onChange(withItemKeys(slot, (kk) => [...kk, { name: `key_${n}`, kind: 'text', required: false }])); }}><Icon name="add" />{t('itemKeyAdd')}</Button>
    </div>
  );
}

function VariablesSection({ m, onChange: emit }: { m: BuilderModel; onChange: (m: BuilderModel) => void }) {
  const t = useTranslations('cardTemplates');
  const used = usedVariables(m);
  // the «can't delete — a block uses it» sentence is said only when someone TRIES to delete (the button stays a plain, clickable button — the ds one with `aria-disabled` takes no pointer events) — not under every variable that a block uses
  const [blocked, setBlocked] = useState<string | null>(null);
  const onChange = (next: BuilderModel) => { setBlocked(null); emit(next); }; // (any edit ends the sentence: it belongs to THAT press, not to a name)
  const addNew = () => {
    let n = m.slots.length + 1;
    while (m.slots.some((s) => s.name === `value_${n}`)) n += 1;
    onChange(addSlot(m, { name: `value_${n}`, kind: 'text', required: false }));
  };
  const setKind = (s: CardTemplateSlot, kind: SlotKind) => {
    onChange({ ...m, slots: m.slots.map((x) => (x.name === s.name ? convertSlotKind(s, kind) : x)) });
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
              {editable && (LIST_SLOT_KINDS as readonly string[]).includes(s.kind) ? (
                <div className="flex basis-full min-w-0 flex-col gap-0.5">
                  <span className="text-ds-small text-ds-ink-3">{t('maxEntriesLabel')}</span>
                  <Input aria-label={t('maxEntriesFor', { name: s.name })} type="number" min={1} max={MAX_ENTRIES} className="w-28" value={typeof s.max_entries === 'number' ? s.max_entries : ''} onChange={(e) => onChange(updateSlot(m, s.name, { max_entries: e.target.value === '' ? undefined : Number(e.target.value) } /* (kept as typed: 1.5 is flagged, never silently cut to 1) */))} />
                </div>
              ) : null}
              {editable && s.kind === 'list' ? <ItemKeys slot={s} onChange={(next) => onChange({ ...m, slots: m.slots.map((x) => (x.name === s.name ? next : x)) })} /> : null}
              <IconButton variant="quiet" icon="delete" label={t('varRemove', { name: s.name })} aria-describedby={inUse && blocked === s.name ? `var-inuse-${s.name}` : undefined} onClick={() => { if (inUse) setBlocked(s.name); else onChange(removeSlot(m, s.name).model); }} />
              {inUse && blocked === s.name ? <span id={`var-inuse-${s.name}`} role="status" className="basis-full text-ds-small text-ds-ink-3">{t('varInUse')}</span> : null}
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
  /** where a click on an in-app link goes once the person has agreed to leave unsaved changes (the page passes its router); default = a plain browser navigation */
  onNavigate?: (href: string) => void;
}

/** the builder: pick blocks · fill their text (words + variable chips) · name the variables · see the card both ways · save — an organisation admin's screen (the server refuses anyone else) */
export function CardTemplateBuilder({ initial, isNew, onSaved, onCancel, onNavigate }: CardTemplateBuilderProps) {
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

  // ── hands (story 5064 W3c-3a): after a delete by key the focus goes to the block that took its place (the focused one is gone) · ⌘S saves · leaving with unsaved changes asks first
  const pendingFocus = useRef<string | null>(null);
  const sensors = useTouchSafePointerSensor(5);
  // the block a person just removed (by the key · the button · the menu): one step back, with ⌘/Ctrl+Z (outside a text field — there it is the field's own undo) or the «되돌리기» button
  const [removed, setRemoved] = useState<{ block: BuilderBlock; index: number } | null>(null);
  const restoreRef = useRef<() => void>(() => {});
  const hasRemovedRef = useRef(false);
  useEffect(() => {
    const id = pendingFocus.current;
    if (!id) return;
    pendingFocus.current = null;
    Array.from(document.querySelectorAll<HTMLElement>('[data-block-id]')).find((el) => el.dataset.blockId === id)?.focus();
  }, [m.blocks]);
  const [baseline, setBaseline] = useState(() => JSON.stringify(initial));
  const dirty = useMemo(() => JSON.stringify(m) !== baseline, [m, baseline]);
  const [leave, setLeave] = useState<{ kind: 'cancel' } | { kind: 'link'; href: string } | null>(null);
  const saveRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') { e.preventDefault(); void saveRef.current(); }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z' && !isTypingTarget(e.target) && hasRemovedRef.current) { e.preventDefault(); restoreRef.current(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    if (!dirty) return;
    // closing the tab / reloading: the browser asks once
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    // a click on an in-app link (the sidebar · a breadcrumb): the browser's own warning never fires for a client-side move, so the click is caught here
    const onClick = (e: MouseEvent) => {
      const a = (e.target instanceof Element ? e.target.closest('a[href]') : null) as HTMLAnchorElement | null;
      if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if ((a.target && a.target !== '_self') || a.hasAttribute('download')) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin || (url.pathname === window.location.pathname && url.search === window.location.search)) return;
      e.preventDefault();
      e.stopPropagation();
      setLeave({ kind: 'link', href: url.pathname + url.search + url.hash });
    };
    document.addEventListener('click', onClick, true);
    return () => { window.removeEventListener('beforeunload', warn); document.removeEventListener('click', onClick, true); };
  }, [dirty]);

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
          const [all, required] = await Promise.all([previewCardTemplate(definition, sampleValues(definition, { mode: 'preview' })), previewCardTemplate(definition, sampleValues(definition, { mode: 'preview', onlyRequired: true }))]);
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
      setBaseline(JSON.stringify(m)); // (saved: nothing is unsaved any more — the page moves on)
      onSaved();
    } catch (e) {
      setRefusal({ detail: e instanceof Error ? e.message : t('errorGeneric'), status: e instanceof CardTemplateError ? e.status : 0 });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const refusalText = (detail: string) => refusalSentence(t, m, detail);
  saveRef.current = save;
  const removeById = (id: string, viaKey?: boolean) => {
    const at = m.blocks.findIndex((x) => x.id === id);
    const gone = m.blocks[at];
    if (!gone) return;
    if (viaKey) pendingFocus.current = (m.blocks[at + 1] ?? m.blocks[at - 1])?.id ?? null;
    setRemoved({ block: gone, index: at });
    edit(removeBlock(m, id));
  };
  const restoreRemoved = () => {
    if (!removed) return;
    pendingFocus.current = removed.block.id;
    edit(insertBlockAt(m, removed.block, removed.index));
    setRemoved(null);
  };
  restoreRef.current = restoreRemoved;
  hasRemovedRef.current = removed !== null;
  const onDragEnd = (e: DragEndEvent) => {
    const next = applyDrop(m, String(e.active.id), e.over ? String(e.over.id) : null);
    if (next !== m) { edit(next); }
  };
  const refusedBlock = refusal ? refusalBlockIndex(refusal.detail) : preview.kind === 'refused' ? refusalBlockIndex(preview.detail) : null;
  const flaggedIds = new Set(shownIssues.filter((i) => i.blockId).map((i) => i.blockId));
  const pseudo = { name: `org.${m.name || 'name'}`, title: { ko: m.title, en: m.title }, about: m.about, slots: m.slots, blocks: definition.blocks, source: 'org' } as CardTemplate;
  const byGroup: Record<string, BlockKind[]> = {};
  for (const k of BLOCK_ORDER) (byGroup[BLOCK_SPECS[k].group] ??= []).push(k);
  const groupLabel = (g: string) => (g === 'text' ? t('groupText') : g === 'info' ? t('groupInfo') : g === 'decision' ? t('groupDecision') : t('groupProgress'));

  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="card-template-builder">
      <ConfirmDialog open={leave !== null} onOpenChange={(open) => { if (!open) setLeave(null); }} title={t('leaveTitle')} description={t('leaveBody')} confirmLabel={t('leaveConfirm')} cancelLabel={t('leaveStay')} tone="danger"
        onConfirm={() => { const to = leave; setLeave(null); setBaseline(JSON.stringify(m)); if (to?.kind === 'link') (onNavigate ?? ((h: string) => window.location.assign(h)))(to.href); else onCancel(); }} />
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5"><span className="text-ds-small text-ds-ink-3">{t('title')}</span><h2 className="m-0 text-ds-card-title font-semibold text-ds-ink">{isNew ? t('builderNewTitle') : m.title || m.name}</h2></div>
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="quiet" onClick={() => (dirty ? setLeave({ kind: 'cancel' }) : onCancel())}>{t('cancel')}</Button>
          <Button variant="primary" disabled={saving} onClick={() => void save()}><Icon name="save" />{t('save')}</Button>
        </div>
      </div>
      <div className="grid min-w-0 gap-2 sm:grid-cols-[220px_220px_minmax(0,1fr)]">
        <Field label={t('nameLabel')}>{(c) => <Input {...c} value={m.title} onChange={(e) => edit({ ...m, title: e.target.value })} />}</Field>
        <Field label={t('callNameLabel')} hint={isNew ? t('callNameHint') : undefined}>{(c) => <Input {...c} className="font-mono" value={m.name} readOnly={!isNew} disabled={!isNew} onChange={(e) => edit({ ...m, name: e.target.value })} />}</Field>
        <Field label={`${t('aboutLabel')} (${t('aboutHint')})`}>{(c) => <Input {...c} value={m.about} onChange={(e) => edit({ ...m, about: e.target.value })} />}</Field>
      </div>
      {shownIssues.length > 0 ? <Banner tone="failed"><ul className="m-0 list-none p-0">{shownIssues.map((i, k) => <li key={k}>{issueText(t, m, i)}</li>)}</ul></Banner> : null}
      {refusal ? <Banner tone="failed">{refusal.status === 409 ? t('copyExists') : t('saveFailed')} {refusedBlock !== null ? t('refusedAtBlock', { n: refusedBlock + 1 }) : null} {refusalText(refusal.detail) ?? <>{t('brokenDetail')} <DataText>{refusalReason(refusal.detail)}</DataText></>}</Banner> : null}
      <DndContext sensors={sensors} collisionDetection={dropTarget} onDragEnd={onDragEnd}>
      <div className="grid min-w-0 gap-4 lg:grid-cols-[250px_minmax(0,1fr)_minmax(0,390px)]">
        <section className="hidden min-w-0 flex-col gap-2 rounded-ds-control border border-ds-line bg-ds-surface p-3 lg:flex" aria-label={t('paletteTitle')}>
          <div className="flex min-w-0 flex-col gap-0.5"><h3 className="m-0 text-ds-body font-semibold text-ds-ink">{t('paletteTitle')}</h3><p className="m-0 text-ds-small text-ds-ink-3">{t('paletteHint')}</p></div>
          {Object.entries(byGroup).map(([g, kinds]) => (
            <div key={g} className="flex min-w-0 flex-col gap-1">
              <span className="text-ds-small font-semibold text-ds-ink-3">{groupLabel(g)}</span>
              {kinds.map((k) => (
                <PaletteItem key={k} kind={k} onAdd={() => edit(addBlock(m, k))} />
              ))}
            </div>
          ))}
        </section>
        <div className="flex min-w-0 flex-col gap-4">
          <section className="flex min-w-0 flex-col gap-2 rounded-ds-control border border-ds-line bg-ds-surface p-3" aria-label={t('composeTitle')}>
            <div className="flex min-w-0 flex-col gap-0.5"><h3 className="m-0 text-ds-body font-semibold text-ds-ink">{t('composeTitle')}</h3><p className="m-0 text-ds-small text-ds-ink-3">{t('composeHint')}</p><p className="m-0 hidden text-ds-small text-ds-ink-3 lg:block">{t('keysHint')}</p></div>
            {removed ? (
              <div role="status" data-testid="builder-removed" className="flex min-w-0 items-center gap-2 rounded-ds-control border border-ds-line bg-ds-surface-sunk px-3 py-1.5 text-ds-small text-ds-ink-2">
                <span className="min-w-0 flex-1">{t('blockRemoved')}</span>
                <Button variant="quiet" onClick={restoreRemoved}><Icon name="undo" />{t('undoRemove')}</Button>
              </div>
            ) : null}
            <div className="flex min-w-0 flex-col gap-2">
              <SortableContext items={m.blocks.map((x) => x.id)} strategy={verticalListSortingStrategy}>
                {m.blocks.map((b, i) => (
                  <BlockRow key={b.id} b={b} index={i} last={i === m.blocks.length - 1} m={m} flagged={flaggedIds.has(b.id) || refusedBlock === i}
                    onEdit={(key, v) => edit(setField(m, b.id, key, v))} onMove={(by) => edit(moveBlock(m, b.id, by))}
                    onMoveEdge={(edge) => edit(moveBlockTo(m, b.id, edge === 'top' ? 0 : m.blocks.length - 1))}
                    onRemove={(viaKey) => removeById(b.id, viaKey)} />
                ))}
              </SortableContext>
              <DropEnd empty={m.blocks.length === 0} />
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
            ) : preview.kind === 'refused' ? <Banner tone="failed">{refusalText(preview.detail) ?? <>{t('brokenDetail')} <DataText>{refusalReason(preview.detail)}</DataText></>}</Banner> : <p className="m-0 text-ds-small text-ds-ink-3">{preview.kind === 'blocked' ? t('previewBlocked') : t('previewLoading')}</p>}
          </section>
          <section className="flex min-w-0 flex-col gap-2 rounded-ds-control border border-ds-line bg-ds-surface p-3" aria-label={t('callTitle')}>
            <div className="flex min-w-0 flex-col gap-0.5"><h3 className="m-0 text-ds-body font-semibold text-ds-ink">{t('callTitle')}</h3><p className="m-0 text-ds-small text-ds-ink-3">{t('callHint')}</p></div>
            <pre className="m-0 whitespace-pre-wrap rounded-ds-control border border-ds-line bg-ds-surface-sunk p-3 font-mono text-ds-mono-md text-ds-ink [overflow-wrap:anywhere]">{callShape(pseudo)}</pre>
          </section>
        </div>
      </div>
      </DndContext>
    </div>
  );
}
