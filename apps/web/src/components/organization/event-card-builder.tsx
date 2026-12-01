'use client';

// story 5074 (K4b) (c) — build an event definition's card shape (`block_template`) with blocks instead of «advanced JSON».
// The model, the rules and the button-target judgement are pure (lib/event-card-builder.ts, tested against the server's own gate); the canvas parts are the card builder's (block-canvas.tsx).
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { BlockCard } from '@/components/chat/blocks/block-card';
import { renderTextWithMissingMarkers } from '@/components/chat/event-block-card';
import type { ChatBlockV2 } from '@/components/chat/blocks/block-types';
import { Banner } from '@/components/ds/banner';
import { Button } from '@/components/ds/button';
import { Checkbox } from '@/components/ds/checkbox';
import { Icon, type IconName } from '@/components/ds/icon';
import { IconButton } from '@/components/ds/icon-button';
import { Input } from '@/components/ds/input';
import { Menu, MenuContent, MenuGroup, MenuItem, MenuLabel, MenuTrigger } from '@/components/ds/menu';
import { renderBlockTemplate, type BlockTemplate } from '@/lib/block-template';
import { PALETTE_DRAG_PREFIX, applyDropWith, insertBlockAt, isVar, moveBlock, moveBlockTo, removeBlock } from '@/lib/card-template-builder';
import {
  EVENT_BLOCK_KINDS, EVENT_REF_VOCAB, addActionRow, addFieldRow, chosenStatus, effectiveDefinition, eventIssues, eventStringToLeaf, newEventBlock, parseEventTemplate, payloadFieldsOf, removeRow, serializeEventTemplate,
  setBlockText, targetChoices, toEventTemplate, updateActionRow, updateFieldRow,
  type EventBlock, type EventBlockKind, type EventIssue, type EventTemplateModel, type TargetChoice, type TargetDef, type TargetWhy,
} from '@/lib/event-card-builder';
import { BlockCanvasDnd, BlockFrame, BlockList, PaletteItem, useBlockHands } from './block-canvas';
import { LeafEditor } from './leaf-editor';

type T = ReturnType<typeof useTranslations>;
type Schema = Record<string, unknown>;

const KIND_ICON: Record<EventBlockKind, IconName> = { header: 'title', text: 'description', fields: 'view_list', actions: 'touch_app' };
const KIND_LABEL: Record<EventBlockKind, 'blockHeader' | 'blockText' | 'blockFields' | 'blockActions'> = { header: 'blockHeader', text: 'blockText', fields: 'blockFields', actions: 'blockActions' };
const KIND_HINT: Record<EventBlockKind, 'blockHeaderHint' | 'blockTextHint' | 'blockFieldsHint' | 'blockActionsHint'> = { header: 'blockHeaderHint', text: 'blockTextHint', fields: 'blockFieldsHint', actions: 'blockActionsHint' };

/** (one object for «nothing to show», so what is memoised on the model does not change on every render) */
const NO_BLOCKS: EventTemplateModel = { blocks: [] };
const isKind = (k: string): k is EventBlockKind => (EVENT_BLOCK_KINDS as readonly string[]).includes(k);
const blockName = (t: T, b: EventBlock) => (b.kind === 'raw' ? 'JSON' : t(KIND_LABEL[b.kind]));
const blockIcon = (b: EventBlock): IconName => (b.kind === 'raw' ? 'code' : KIND_ICON[b.kind]);

/** the words of why a target cannot be picked */
function whyText(t: T, why: TargetWhy): string {
  if (why.code === 'disabled') return t('whyDisabled');
  if (why.code === 'shadowed') return t('whyShadowed');
  if (why.code === 'required') return t('whyRequired', { key: why.key });
  if (why.code === 'extra') return why.key === '*' ? t('whyExtraAll') : t('whyExtra', { key: why.key });
  if (why.code === 'type') return t('whyType', { key: why.key });
  if (why.code === 'enum') return t('whyEnum', { key: why.key });
  return t('targetMayRefuse');
}

function issueText(t: T, i: EventIssue): string {
  const n = i.blockIndex + 1; const row = (i.rowIndex ?? 0) + 1; const name = i.name ?? '';
  switch (i.code) {
    case 'textEmpty': return t('issueTextEmpty', { n });
    case 'fieldsNoRows': return t('issueFieldsNoRows', { n });
    case 'actionsNoRows': return t('issueActionsNoRows', { n });
    case 'actionLabelEmpty': return t('issueActionLabelEmpty', { n, row });
    case 'actionKeyEmpty': return t('issueActionKeyEmpty', { n, row });
    case 'payloadUnknown': return t('issuePayloadUnknown', { n, name });
    case 'refUnknown': return t('issueRefUnknown', { n, name });
  }
}

/** the button's target: the whole list (never hidden) — what can be picked on top, what only may work next, the rest dimmed with the reason · the platform's defaults in their own group */
function TargetPicker({ value, onPick, choices, defs, label }: { value: string; onPick: (key: string) => void; choices: { org: TargetChoice[]; platform: TargetChoice[] }; defs: readonly TargetDef[]; label: string }) {
  const t = useTranslations('eventCardBuilder');
  const all = [...choices.org, ...choices.platform];
  // the name shown is the one of the definition a press REALLY uses (an organisation event that is off lets the platform one of the same key through — the first row of the list with that key would name the wrong one)
  const used = effectiveDefinition(defs, value);
  const shownName = used ? used.name?.trim() || used.key : value;
  const item = (c: TargetChoice, i: number) => (
    <MenuItem key={`${c.platform ? 'p' : 'o'}${i}:${c.key}`} disabled={c.state === 'dimmed'} onClick={() => onPick(c.key)} data-testid={`target-${c.key}`}>
      <span className="flex min-w-0 flex-col">
        {/* (what cannot be picked is dimmed — the name and the key; its reason stays at full strength so it can be read) */}
        <span className={`min-w-0 truncate ${c.state === 'dimmed' ? 'opacity-55' : ''}`}>{c.name}</span>
        {c.name !== c.key ? <span className={`min-w-0 truncate font-mono text-ds-small text-ds-ink-3 ${c.state === 'dimmed' ? 'opacity-55' : ''}`}>{c.key}</span> : null}
        {c.state === 'dimmed' && c.why ? <span className="text-ds-small text-ds-ink-3">{whyText(t, c.why)}</span> : null}
        {c.state === 'unprovable' ? <span className="text-ds-small text-ds-ink-3">{t('targetMayRefuse')}</span> : null}
      </span>
    </MenuItem>
  );
  return (
    <Menu>
      <MenuTrigger render={<Button variant="secondary" aria-label={`${label}: ${shownName || t('actionTargetPick')}`} className="min-w-0 max-w-full justify-start" />}>
        <span className="min-w-0 truncate">{shownName || t('actionTargetPick')}</span>
        <Icon name="expand_more" className="ml-auto shrink-0" />
      </MenuTrigger>
      <MenuContent align="start" className="max-h-[60vh] overflow-y-auto p-1">
        {all.length === 0 ? <div className="px-3 py-2 text-ds-small text-ds-ink-3">{t('noTargets')}</div> : null}
        {choices.org.length > 0 ? <MenuGroup><MenuLabel>{t('groupOrg')}</MenuLabel>{choices.org.map(item)}</MenuGroup> : null}
        {choices.platform.length > 0 ? <MenuGroup><MenuLabel>{t('groupPlatform')}</MenuLabel>{choices.platform.map(item)}</MenuGroup> : null}
      </MenuContent>
    </Menu>
  );
}

/** one button of an actions block */
function ActionRowEditor({ row, index, blockId, edit, model, choices, defs, current }: {
  row: Extract<EventBlock, { kind: 'actions' }>['rows'][number]; index: number; blockId: string; model: EventTemplateModel; edit: (m: EventTemplateModel) => void;
  choices: { org: TargetChoice[]; platform: TargetChoice[] }; defs: readonly TargetDef[]; current: Schema | null;
}) {
  const t = useTranslations('eventCardBuilder');
  const status = chosenStatus(row.definitionKey, defs, current);
  const roles = row.auth?.roles ?? [];
  const warning = status.status === 'unknown' ? t('chosenUnknown')
    : status.status === 'disabled' ? t('chosenDisabled')
    : status.status === 'misfit' && status.why ? t('chosenMisfit', { why: whyText(t, status.why) })
    : status.status === 'unprovable' ? t('targetMayRefuse') : null;
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-ds-control border border-ds-line bg-ds-surface p-2" data-testid={`action-row-${index}`}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Input aria-label={t('actionLabel')} placeholder={t('actionLabel')} className="min-w-32 flex-1" value={row.label} onChange={(e) => edit(updateActionRow(model, blockId, index, { label: e.target.value }))} />
        <TargetPicker value={row.definitionKey} choices={choices} defs={defs} label={t('actionTarget')} onPick={(key) => edit(updateActionRow(model, blockId, index, { definitionKey: key }))} />
        <IconButton variant="quiet" icon="close" label={t('actionRemove', { n: index + 1 })} onClick={() => edit(removeRow(model, blockId, index))} />
      </div>
      {warning ? <p role="status" className="flex items-start gap-1.5 text-ds-small text-ds-ink-2" data-testid={`action-warning-${index}`}><Icon name="warning" size="sm" className="mt-0.5 shrink-0" />{warning}</p> : null}
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
        <Checkbox label={t('actionHumanOnly')} checked={row.auth?.humanOnly === true} onCheckedChange={(c) => edit(updateActionRow(model, blockId, index, { humanOnly: c === true }))} />
        <RolesInput roles={roles} label={t('actionRoles')} onChange={(next) => edit(updateActionRow(model, blockId, index, { roles: next }))} />
      </div>
    </div>
  );
}

const parseRoles = (text: string): string[] => text.split(',').map((x) => x.trim()).filter(Boolean);

/**
 * the roles that may press a button, typed as «pm, qa». The roles are saved on EVERY change (a window closed with Esc keeps what was typed); the text stays as typed — a comma at the end is not cut away while the person is still writing the next role —
 * and when the roles change from somewhere else (a row removed above · the JSON view) the field shows those roles instead of its old text.
 */
function RolesInput({ roles, label, onChange }: { roles: string[]; label: string; onChange: (roles: string[]) => void }) {
  const [typed, setTyped] = useState(() => roles.join(', '));
  const same = parseRoles(typed).join('\u0000') === roles.join('\u0000');
  return (
    <Input aria-label={label} placeholder={label} className="min-w-40 flex-1" value={same ? typed : roles.join(', ')}
      onChange={(e) => { setTyped(e.target.value); onChange(parseRoles(e.target.value)); }} />
  );
}

export interface EventCardBuilderProps {
  /** the `block_template` text the dialog keeps ('' = none) */
  value: string;
  /** called with the new text on every edit ('' when no block is left) */
  onChange: (text: string) => void;
  /** the event's own `payload_schema` text (its fields are the variables of the card) */
  payloadSchemaText: string;
  /** the events the buttons may send: the list the events page already holds (disabled ones too) */
  definitions: readonly TargetDef[];
  /** «JSON 보기» (for a shape the blocks cannot show) */
  onShowJson: () => void;
}

export function EventCardBuilder({ value, onChange, payloadSchemaText, definitions, onShowJson }: EventCardBuilderProps) {
  const t = useTranslations('eventCardBuilder');
  // the model is the dialog's text read once — and again only when the text is changed from OUTSIDE (the JSON view): our own edits come back as the text we just wrote
  const [last, setLast] = useState(value);
  const [parsed, setParsed] = useState(() => parseEventTemplate(value));
  if (value !== last) { setLast(value); setParsed(parseEventTemplate(value)); }
  const model: EventTemplateModel = parsed.kind === 'ok' ? parsed.model : NO_BLOCKS;
  const edit = (m: EventTemplateModel) => { const text = serializeEventTemplate(m); setLast(text); setParsed({ kind: 'ok', model: m }); onChange(text); };
  const hands = useBlockHands<EventTemplateModel>({
    model, onChange: edit, guard: false,
    ops: {
      remove: removeBlock, insert: insertBlockAt,
      drop: (m, activeId, overId) => applyDropWith<EventBlock, EventTemplateModel>(m, activeId, overId, (kind) => (isKind(kind) ? newEventBlock(kind) : null)),
    },
  });
  const fields = useMemo(() => payloadFieldsOf(payloadSchemaText), [payloadSchemaText]);
  const variables = useMemo(() => [...(fields ?? []).map((f) => `payload.${f.name}`), ...EVENT_REF_VOCAB.map((r) => `ref.${r}`)], [fields]);
  const current = useMemo<Schema | null>(() => { try { const v = JSON.parse(payloadSchemaText) as unknown; return v && typeof v === 'object' && !Array.isArray(v) ? (v as Schema) : null; } catch { return null; } }, [payloadSchemaText]);
  const choices = useMemo(() => targetChoices(definitions, current), [definitions, current]);
  const issues = eventIssues(model, fields ? fields.map((f) => f.name) : null);
  const flagged = new Set(issues.map((i) => i.blockIndex));
  const add = (kind: EventBlockKind) => edit({ blocks: [...model.blocks, newEventBlock(kind)] });
  const preview = useMemo(() => previewBlocks(model, fields), [model, fields]);

  if (parsed.kind === 'unreadable') {
    return (
      <Banner tone="note" action={<Button variant="secondary" onClick={onShowJson}>{t('showJson')}</Button>}>
        <span className="flex min-w-0 flex-col"><span className="font-semibold">{t('unreadableTitle')}</span><span>{t('unreadableBody')}</span></span>
      </Banner>
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="event-card-builder">
      <BlockCanvasDnd hands={hands}>
        <div className="flex min-w-0 flex-col gap-1.5">
          <span className="text-ds-small font-semibold text-ds-ink-3">{t('paletteTitle')}</span>
          <div className="grid min-w-0 grid-cols-1 gap-1.5 sm:grid-cols-2">
            {EVENT_BLOCK_KINDS.map((k) => <PaletteItem key={k} dragId={`${PALETTE_DRAG_PREFIX}${k}`} label={t(KIND_LABEL[k])} hint={t(KIND_HINT[k])} icon={KIND_ICON[k]} onAdd={() => add(k)} />)}
          </div>
        </div>
        <BlockList hands={hands} ids={model.blocks.map((b) => b.id)}>
          {model.blocks.map((b, i) => (
            <BlockFrame key={b.id} id={b.id} index={i} last={i === model.blocks.length - 1} flagged={flagged.has(i)} name={blockName(t, b)} icon={blockIcon(b)}
              onMove={(by) => edit(moveBlock(model, b.id, by))} onMoveEdge={(edge) => edit(moveBlockTo(model, b.id, edge === 'top' ? 0 : model.blocks.length - 1))} onRemove={(viaKey) => hands.removeById(b.id, viaKey)}>
              {b.kind === 'header' || b.kind === 'text' ? (
                <LeafEditor leaf={b.text} variables={variables} label={t(b.kind === 'header' ? 'headerField' : 'textField')} multiline={b.kind === 'text'} parse={eventStringToLeaf} onChange={(l) => edit(setBlockText(model, b.id, l))} />
              ) : b.kind === 'fields' ? (
                <div className="flex min-w-0 flex-col gap-2">
                  {b.rows.map((r, ri) => {
                    const sole = r.value.length === 1 && isVar(r.value[0]!);
                    return (
                      <div key={ri} className="flex min-w-0 flex-col gap-1.5 rounded-ds-control border border-ds-line bg-ds-surface p-2" data-testid={`field-row-${ri}`}>
                        <div className="flex min-w-0 flex-wrap items-start gap-2">
                          <div className="min-w-40 flex-1"><LeafEditor leaf={r.label} variables={variables} label={t('fieldName')} parse={eventStringToLeaf} onChange={(l) => edit(updateFieldRow(model, b.id, ri, { label: l }))} /></div>
                          <div className="min-w-40 flex-1"><LeafEditor leaf={r.value} variables={variables} label={t('fieldValue')} parse={eventStringToLeaf} onChange={(l) => edit(updateFieldRow(model, b.id, ri, { value: l }))} /></div>
                          <IconButton variant="quiet" icon="close" label={t('rowRemove', { n: ri + 1 })} onClick={() => edit(removeRow(model, b.id, ri))} />
                        </div>
                        <Checkbox label={sole ? t('fieldOptional') : `${t('fieldOptional')} (${t('fieldOptionalNeedsVariable')})`} disabled={!sole} checked={r.optional === true} onCheckedChange={(c) => edit(updateFieldRow(model, b.id, ri, { optional: c === true ? true : undefined }))} />
                      </div>
                    );
                  })}
                  <Button variant="secondary" className="self-start" aria-label={t('rowAddFor', { n: i + 1 })} onClick={() => edit(addFieldRow(model, b.id))}><Icon name="add" />{t('rowAdd')}</Button>
                </div>
              ) : b.kind === 'actions' ? (
                <div className="flex min-w-0 flex-col gap-2">
                  {b.rows.map((r, ri) => <ActionRowEditor key={ri} row={r} index={ri} blockId={b.id} model={model} edit={edit} choices={choices} defs={definitions} current={current} />)}
                  <Button variant="secondary" className="self-start" aria-label={t('actionAddFor', { n: i + 1 })} onClick={() => edit(addActionRow(model, b.id))}><Icon name="add" />{t('actionAdd')}</Button>
                </div>
              ) : b.kind === 'raw' ? (
                <pre className="max-h-40 overflow-auto rounded-ds-control bg-ds-surface-sunk p-2 font-mono text-ds-small text-ds-ink-2">{JSON.stringify(b.json, null, 2)}</pre>
              ) : null}
            </BlockFrame>
          ))}
          {model.blocks.length === 0 ? <p className="text-ds-small text-ds-ink-3">{t('emptyHint')}</p> : null}
        </BlockList>
      </BlockCanvasDnd>
      {issues.length > 0 ? (
        <ul className="flex min-w-0 flex-col gap-0.5 text-ds-small text-ds-failed-text" data-testid="event-card-issues">{issues.map((i, k) => <li key={k}>{issueText(t, i)}</li>)}</ul>
      ) : null}
      {preview ? (
        <div className="flex min-w-0 flex-col gap-1" data-testid="event-card-preview">
          <span className="flex items-center gap-1.5 text-ds-small font-semibold text-ds-ink-3"><Icon name="visibility" size="sm" />{t('previewTitle')}</span>
          <BlockCard blocks={preview.blocks} renderText={(text) => renderTextWithMissingMarkers(text, (href) => href)} renderBlock={(block) => (preview.actions.get(block) ? <PreviewButtons labels={preview.actions.get(block)!} /> : undefined)} />
          <span className="text-ds-small text-ds-ink-3">{t('previewNote')}</span>
        </div>
      ) : null}
    </div>
  );
}

/** the buttons of the preview: they look like the card's, and do nothing (the card in the chat publishes an event on a press — a preview must never) */
function PreviewButtons({ labels }: { labels: string[] }) {
  const t = useTranslations('eventCardBuilder');
  return (
    <div className="flex flex-wrap items-start gap-2">
      {labels.map((l, i) => <Button key={i} type="button" variant="secondary" tabIndex={-1} aria-disabled="true" aria-label={t('previewButton', { n: i + 1, label: l })} className="h-auto min-h-ds-control-sm max-w-full cursor-default whitespace-normal py-2 text-left [overflow-wrap:anywhere]">{l || '·'}</Button>)}
    </div>
  );
}

/** the card as the chat draws it, with example values (a word per field of the event · the refs by their name) — null when there is nothing to draw */
function previewBlocks(model: EventTemplateModel, fields: ReturnType<typeof payloadFieldsOf>): { blocks: ChatBlockV2[]; actions: Map<ChatBlockV2, string[]> } | null {
  if (model.blocks.length === 0) return null;
  const known = toEventTemplate(model).blocks.filter((b) => ['header', 'text', 'fields', 'actions'].includes(String(b.type)));
  if (known.length === 0) return null;
  const payload: Record<string, unknown> = {};
  for (const f of fields ?? []) payload[f.name] = f.enum?.[0] ?? (f.type === 'integer' || f.type === 'number' ? 1 : f.type === 'boolean' ? true : f.name);
  const refs: Record<string, string | null> = {};
  for (const r of EVENT_REF_VOCAB) refs[r] = r;
  const rendered = renderBlockTemplate({ blocks: known } as unknown as BlockTemplate, payload, refs, {}, {});
  const actions = new Map<ChatBlockV2, string[]>();
  const out: ChatBlockV2[] = [];
  const headAt = rendered.findIndex((b) => b.type === 'header');
  rendered.forEach((b, i) => {
    if (b.type === 'header') out.push(i === headAt ? { type: 'header', text: b.text } : { type: 'text', text: `**${b.text}**` });
    else if (b.type === 'text') out.push({ type: 'text', text: b.text });
    else if (b.type === 'fields') out.push({ type: 'fields', fields: b.fields.map((f) => ({ label: f.label, value: f.value })) });
    else { const slot = { type: 'actions', items: b.actions.map((a) => ({ label: a.label })) } as unknown as ChatBlockV2; actions.set(slot, b.actions.map((a) => a.label)); out.push(slot); }
  });
  return { blocks: out, actions };
}
