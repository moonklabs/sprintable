'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Banner } from '@/components/ds/banner';
import { Chip } from '@/components/ds/chip';
import { CountBadge } from '@/components/ds/count-badge';
import { DataText } from '@/components/ds/data-text';
import { EmptyState } from '@/components/ds/empty-state';
import { Field } from '@/components/ds/field';
import { RowList, RowListItem, type RowAction } from '@/components/ds/row-list';
import { Button } from '@/components/ds/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useViewerTimeZone } from '@/components/viewer-time-zone';
import { formatViewerRelativeTime } from '@/lib/storage/format';
import {
  CardTemplateError, NAME_PATTERN, callShape, copyName, shortName, templateTitle,
  type CardTemplate, type CardTemplateSlot, type SlotKind,
} from '@/lib/card-templates';

/** the words for each variable kind (one meaning, one word — the same words as the builder) */
function kindLabel(t: ReturnType<typeof useTranslations>, kind: SlotKind): string {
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

export interface CardTemplateListProps {
  templates: CardTemplate[];
  builtinCount: number;
  isAdmin: boolean;
  onDelete: (short: string) => Promise<void>;
  onDuplicate: (from: CardTemplate, newShort: string) => Promise<void>;
  /** the full name of the template whose detail starts open (a deep link · a still picture of the open state) */
  defaultExpanded?: string | null;
  /** an admin's «열기» (menu · double-click · Enter) opens the builder on this template (the short name); without it, «열기» unfolds the detail. The chevron always unfolds. */
  onEdit?: (short: string) => void;
}

/** the organisation's templates as rows: open (expand) · double-click / Enter · «⋯» and right-click menu (열기 · 복제 · 삭제) — the writes are the admin's only; a member only reads */
export function CardTemplateList({ templates, builtinCount, isAdmin, onDelete, onDuplicate, defaultExpanded = null, onEdit }: CardTemplateListProps) {
  const t = useTranslations('cardTemplates');
  const [expanded, setExpanded] = useState<string | null>(defaultExpanded);
  const [deleteTarget, setDeleteTarget] = useState<CardTemplate | null>(null);
  const [copyTarget, setCopyTarget] = useState<CardTemplate | null>(null);

  return (
    <>
      {!isAdmin ? <Banner tone="info">{t('notAdmin')}</Banner> : null}
      <p className="m-0 text-ds-small text-ds-ink-3">{t('listHint', { count: builtinCount })}</p>
      <RowList aria-label={t('listTitle')} data-testid="card-template-list" header={{ title: t('listTitle'), count: <CountBadge count={templates.length} />, level: 2 }}>
        {templates.length > 0 ? templates.map((tpl, index) => (
          <TemplateRow
            key={tpl.name}
            tpl={tpl}
            index={index}
            isAdmin={isAdmin}
            expanded={expanded === tpl.name}
            onExpandedChange={(open) => setExpanded(open ? tpl.name : null)}
            onEdit={isAdmin && onEdit ? () => onEdit(shortName(tpl.name)) : undefined}
            onCopy={() => setCopyTarget(tpl)}
            onDelete={() => setDeleteTarget(tpl)}
          />
        )) : (
          <div role="listitem"><EmptyState size="inline" title={t('emptyTitle')} /></div>
        )}
      </RowList>
      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}
        title={t('deleteTitle')}
        description={t('deleteBody', { name: deleteTarget ? deleteTarget.name : '' })}
        cancelLabel={t('cancel')}
        confirmLabel={t('deleteConfirm')}
        onConfirm={() => { const target = deleteTarget; setDeleteTarget(null); if (target) void onDelete(shortName(target.name)); }}
      />
      <CopyDialog target={copyTarget} onOpenChange={(open) => { if (!open) setCopyTarget(null); }} onCopy={onDuplicate} />
    </>
  );
}

function TemplateRow({ tpl, index, isAdmin, expanded, onExpandedChange, onEdit, onCopy, onDelete }: {
  tpl: CardTemplate; index: number; isAdmin: boolean; expanded: boolean; onExpandedChange: (open: boolean) => void; onEdit?: () => void; onCopy: () => void; onDelete: () => void;
}) {
  const t = useTranslations('cardTemplates');
  const locale = useLocale();
  const tz = useViewerTimeZone();
  const title = templateTitle(tpl, locale);
  const open = () => (onEdit ? onEdit() : onExpandedChange(!expanded));
  const actions: RowAction[] = [{ key: 'open', label: t('open'), onSelect: open }];
  if (isAdmin) {
    actions.push({ key: 'copy', label: t('copy'), onSelect: onCopy });
    actions.push({ key: 'delete', label: t('delete'), variant: 'danger', separatorBefore: true, onSelect: onDelete });
  }
  const blocks = tpl.blocks?.length ?? 0;
  const meta = [t('metaCounts', { slots: tpl.slots.length, blocks }), tpl.updated_at ? t('metaUpdated', { when: formatViewerRelativeTime(tpl.updated_at, locale, tz) }) : null].filter(Boolean).join(' · ');
  return (
    <RowListItem
      data-testid={`card-template-row-${shortName(tpl.name)}`}
      title={title}
      subtitle={<DataText>{tpl.name}</DataText>}
      statusMark={tpl.broken ? <Chip tone="failed" dot>{t('needsFix')}</Chip> : <Chip tone="done" dot>{t('inUse')}</Chip>}
      actions={actions}
      actionsLabel={t('rowActionsLabel', { n: index + 1, label: title })}
      expanded={expanded}
      onExpandedChange={onExpandedChange}
      expandLabel={t('open')}
      onOpen={open}
      footnote={meta}
      detail={<TemplateDetail tpl={tpl} />}
    />
  );
}

/** what a template is for · its variables · what an agent sends — read-only; the same for an admin and a member */
function TemplateDetail({ tpl }: { tpl: CardTemplate }) {
  const t = useTranslations('cardTemplates');
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid={`card-template-detail-${shortName(tpl.name)}`}>
      {tpl.broken ? (
        <Banner tone="failed">
          {t('brokenBody')}
          {tpl.broken_reason ? <> {t('brokenDetail')} <DataText>{tpl.broken_reason}</DataText></> : null}
        </Banner>
      ) : null}
      {tpl.about ? <p className="m-0 text-ds-small text-ds-ink-2 [overflow-wrap:anywhere]">{tpl.about}</p> : null}
      <section className="flex min-w-0 flex-col gap-1.5" aria-label={t('slotsTitle')}>
        <h3 className="m-0 text-ds-body font-semibold text-ds-ink">{t('slotsTitle')}</h3>
        {tpl.slots.map((s) => <SlotLine key={s.name} slot={s} />)}
      </section>
      <section className="flex min-w-0 flex-col gap-1.5" aria-label={t('callTitle')}>
        <h3 className="m-0 text-ds-body font-semibold text-ds-ink">{t('callTitle')}</h3>
        <p className="m-0 text-ds-small text-ds-ink-3">{t('callHint')}</p>
        <pre className="m-0 whitespace-pre-wrap rounded-ds-control border border-ds-line bg-ds-surface-sunk p-3 font-mono text-ds-mono-md text-ds-ink [overflow-wrap:anywhere]">{callShape(tpl)}</pre>
      </section>
    </div>
  );
}

function SlotLine({ slot }: { slot: CardTemplateSlot }) {
  const t = useTranslations('cardTemplates');
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-ds-control border border-ds-line bg-ds-surface-high px-3 py-2">
      <DataText>{slot.name}</DataText>
      <span className="text-ds-small text-ds-ink-2">{kindLabel(t, slot.kind)}</span>
      {slot.required ? <Chip tone="needs-hand" dot>{t('required')}</Chip> : <span className="text-ds-small text-ds-ink-3">{t('optional')}</span>}
      {slot.hint ? <span className="min-w-0 flex-1 text-ds-small text-ds-ink-3 [overflow-wrap:anywhere]">{slot.hint}</span> : null}
    </div>
  );
}

/** «복제»: a copy under a new short name (the server's name rule is checked here first and again by the server) */
function CopyDialog({ target, onOpenChange, onCopy }: { target: CardTemplate | null; onOpenChange: (open: boolean) => void; onCopy: (from: CardTemplate, newShort: string) => Promise<void> }) {
  const t = useTranslations('cardTemplates');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [lastTarget, setLastTarget] = useState<CardTemplate | null>(null);
  if (target !== lastTarget) { // (a fresh target: a fresh name and no old error)
    setLastTarget(target);
    setName(target ? copyName(shortName(target.name)) : '');
    setError(null);
  }
  const valid = NAME_PATTERN.test(name);
  const submit = async () => {
    if (!target || !valid || busy) return;
    setBusy(true);
    try {
      await onCopy(target, name);
      onOpenChange(false);
    } catch (e) {
      setError(e instanceof CardTemplateError && e.status === 409 ? t('copyExists') : e instanceof Error ? e.message : t('errorGeneric'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={target !== null} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('copyTitle')}</DialogTitle>
          <DialogDescription>{t('copyBody')}</DialogDescription>
        </DialogHeader>
        <Field label={t('copyNameLabel')} hint={t('copyNameHint')} error={error ?? (name && !valid ? t('nameInvalid') : undefined)}>
          {(control) => <Input {...control} value={name} onChange={(e) => { setName(e.target.value); setError(null); }} className="font-mono text-base lg:text-sm" />}
        </Field>
        <DialogFooter>
          <Button variant="quiet" onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
          <Button variant="primary" disabled={!valid || busy} onClick={() => void submit()}>{t('copyConfirm')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
