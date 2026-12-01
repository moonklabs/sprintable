'use client';

import { useTranslations } from 'next-intl';
import { Chip } from '@/components/ds/chip';
import { IconButton } from '@/components/ds/icon-button';
import { Input, Textarea } from '@/components/ds/input';
import { NativeSelect } from '@/components/ds/select';
import { appendVariable, isVar, mergeText, stringToLeaf, type Leaf } from '@/lib/card-template-builder';

/** a text field: words and variable chips (never typed braces) — each plain piece is its own input, each chip has a × */
export function LeafEditor({ leaf, onChange, variables, label, multiline, word, parse = stringToLeaf }: { leaf: Leaf; onChange: (l: Leaf) => void; variables: string[]; label: string; multiline?: boolean; word?: boolean; /** how typed text is cut into words and variable chips (the card template's own by default · the event card's has namespaces) */ parse?: (text: string) => Leaf | null }) {
  const t = useTranslations('cardTemplates');
  const parts = leaf.length === 0 || isVar(leaf[leaf.length - 1]!) ? [...leaf, { t: '' }] : leaf;
  // a typed `{{name}}` is a variable chip at once — what the admin sees is what is saved (never plain-looking text that turns into a variable on reload)
  const setPart = (i: number, text: string) => { const next = parts.flatMap((p, j) => (j === i ? (parse(text) ?? [{ t: text }]) : [p])); onChange(mergeText(next)); };
  const dropChip = (i: number) => onChange(mergeText(parts.filter((_, j) => j !== i)));
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1 rounded-ds-control border border-ds-line-control bg-ds-surface px-2 py-1">
      {parts.map((p, i) => (isVar(p) ? (
        <span key={i} className="inline-flex items-center gap-0.5">
          <Chip tone="action" mono icon="function">{p.v}</Chip>
          <IconButton variant="quiet" icon="close" iconSize="sm" className="size-6" label={t('removeChip', { name: p.v })} onClick={() => dropChip(i)} />
        </span>
      ) : multiline && i === parts.length - 1 ? (
        <Textarea key={i} aria-label={label} className="touch:min-h-ds-touch min-w-0 flex-1 border-0" value={p.t} onChange={(e) => setPart(i, e.target.value)} />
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
