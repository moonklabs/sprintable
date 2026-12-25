'use client';

import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ds/button';
import { Checkbox } from '@/components/ds/checkbox';
import { DatePicker } from '@/components/ds/date-picker';
import { Field } from '@/components/ds/field';
import { Input, Textarea } from '@/components/ds/input';
import { Slider } from '@/components/ds/slider';
import type { BlockAnswers } from '@/lib/chat-block-answers';
import { useChatOnlyScreen } from '@/lib/chat-only-screen';
import { runtimeTimeZone } from '@/lib/viewer-time-zone';
import { useViewerTimeZone } from '@/components/viewer-time-zone';
import { usePress } from './answer-blocks';
import type { FormBlock, FormField } from './block-types';
import { displayOf, initialDraft, localToday, problemsOf, timeKey, valuesOf, type Draft, type Problem } from './form-values';

/**
 * story 5242 — a `form` block: the fields an agent asked for, in the message's one card, sent ONCE. The send goes through the same press road as a button (`usePress`: one at a time · the server keeps the first ·
 * a second send says what stands) with `{ values }` instead of `{ value }`. Until the required fields are filled the button does not press and says which are missing; after the send the card keeps what was sent, read-only.
 * On a second computer's screen a send that never answers is most often an older main-computer app that does not carry `values` yet: the card says so, never nothing.
 */
export function FormAnswerBlock({ block, conversationId, messageId, answers }: { block: FormBlock; conversationId: string; messageId: string; answers: BlockAnswers | null }) {
  const t = useTranslations('chats');
  const locale = useLocale();
  const chatOnly = useChatOnlyScreen();
  const timeZone = useViewerTimeZone() ?? runtimeTimeZone() ?? 'UTC';
  const { send, busy, failed, status } = usePress(conversationId, messageId, block.index);
  const [draft, setDraft] = useState<Draft>(() => initialDraft(block.fields));
  const [touched, setTouched] = useState<Record<string, true>>({});
  const [today] = useState(() => localToday(timeZone));
  const answer = answers?.[String(block.index)];
  const problems = useMemo(() => problemsOf(block.fields, draft, timeZone), [block.fields, draft, timeZone]);
  const missing = block.fields.filter((f) => problems[f.id]);
  const set = (id: string, v: Draft[string]) => { setDraft((d) => ({ ...d, [id]: v })); setTouched((x) => ({ ...x, [id]: true })); };
  const problemText = (f: FormField, p: Problem): string => (p === 'required' ? t('blockFormRequired') : p === 'time' ? t('blockFormNeedTime') : p === 'range' ? t('blockFormOutOfRange') : t('blockFormPickCount'));
  const errorOf = (f: FormField) => (touched[f.id] && problems[f.id] ? problemText(f, problems[f.id]!) : undefined);

  if (answer) {
    const sent = answer.values ?? {};
    return (
      <div data-block="form" data-state="sent" data-block-answer-index={block.index} className="flex min-w-0 flex-col gap-2">
        {block.title ? <h4 className="m-0 text-ds-body font-semibold text-ds-ink">{block.title}</h4> : null}
        <dl className="m-0 flex min-w-0 flex-col gap-1">
          {block.fields.filter((f) => sent[f.id] !== undefined).map((f) => (
            <div key={f.id} className="flex min-w-0 flex-col">
              <dt className="text-ds-small text-ds-ink-3">{f.label}</dt>
              <dd className="m-0 whitespace-pre-wrap text-ds-body text-ds-ink [overflow-wrap:anywhere]">{displayOf(f, sent[f.id], locale, timeZone, t('blockFormYes'), t('blockFormNo'))}</dd>
            </div>
          ))}
        </dl>
        <p className="m-0 text-ds-small text-ds-ink-2">{t('blockFormSentBy', { name: answer.by.name ?? '' })}</p>
      </div>
    );
  }

  const submit = () => {
    if (missing.length > 0 || busy) { setTouched(Object.fromEntries(block.fields.map((f) => [f.id, true as const]))); return; }
    void send({ values: valuesOf(block.fields, draft, timeZone) });
  };
  const failure = !failed ? null : status === 422 ? t('blockFormInvalid') : chatOnly ? t('blockFormMainAppOld') : t('blockAnswerFailed');

  return (
    <form data-block="form" data-state="open" data-block-answer-index={block.index} className="flex min-w-0 flex-col gap-3" noValidate onSubmit={(e) => { e.preventDefault(); submit(); }}>
      {block.title ? <h4 className="m-0 text-ds-body font-semibold text-ds-ink">{block.title}</h4> : null}
      {block.fields.map((f) => {
        const label = f.required ? `${f.label} ${t('blockFormRequiredMark')}` : f.label;
        const error = errorOf(f);
        const v = draft[f.id];
        if (f.kind === 'text') {
          return (
            <Field key={f.id} label={label} hint={f.hint} error={error}>
              {(c) => (f.multiline
                ? <Textarea {...c} value={String(v ?? '')} maxLength={f.maxLength} rows={3} disabled={busy} onChange={(e) => set(f.id, e.target.value)} />
                : <Input {...c} value={String(v ?? '')} maxLength={f.maxLength} disabled={busy} onChange={(e) => set(f.id, e.target.value)} />)}
            </Field>
          );
        }
        if (f.kind === 'date') {
          return (
            <Field key={f.id} label={label} hint={f.hint} error={error}>
              {(c) => (
                <div className="flex min-w-0 flex-wrap gap-2">
                  <div className="min-w-0 flex-1">
                    <DatePicker
                      value={typeof v === 'string' && v ? v : null}
                      onChange={(iso) => set(f.id, iso)}
                      today={today}
                      min={f.mode === 'date' ? f.min : f.min?.slice(0, 10)}
                      max={f.mode === 'date' ? f.max : f.max?.slice(0, 10)}
                      locale={locale}
                      labels={{ date: f.label, placeholder: t('blockFormPickDate'), previousMonth: t('blockFormPrevMonth'), nextMonth: t('blockFormNextMonth') }}
                      disabled={busy}
                      invalid={c['aria-invalid'] === true}
                    />
                  </div>
                  {f.mode === 'datetime' ? (
                    <Input type="time" aria-label={t('blockFormTime', { label: f.label })} value={String(draft[timeKey(f.id)] ?? '')} disabled={busy} onChange={(e) => set(timeKey(f.id), e.target.value)} className="w-32" />
                  ) : null}
                </div>
              )}
            </Field>
          );
        }
        if (f.kind === 'check') {
          return (
            <div key={f.id} className="flex min-w-0 flex-col gap-1">
              <Checkbox label={label} checked={v === true} disabled={busy} onCheckedChange={(on) => set(f.id, on === true)} />
              {error ? <p role="status" className="m-0 text-ds-small text-ds-failed">{error}</p> : f.hint ? <p className="m-0 text-ds-small text-ds-ink-3">{f.hint}</p> : null}
            </div>
          );
        }
        if (f.kind === 'multi') {
          const picked = Array.isArray(v) ? v : [];
          return (
            <fieldset key={f.id} className="m-0 flex min-w-0 flex-col gap-1 border-0 p-0">
              <legend className="p-0 text-ds-small font-semibold text-ds-ink">{label}</legend>
              {f.options.map((o) => (
                <Checkbox
                  key={o.value}
                  label={o.label}
                  checked={picked.includes(o.value)}
                  disabled={busy}
                  onCheckedChange={(on) => set(f.id, on === true ? [...picked.filter((x) => x !== o.value), o.value] : picked.filter((x) => x !== o.value))}
                />
              ))}
              {error ? <p role="status" className="m-0 text-ds-small text-ds-failed">{error}</p> : f.hint ? <p className="m-0 text-ds-small text-ds-ink-3">{f.hint}</p> : null}
            </fieldset>
          );
        }
        const n = typeof v === 'number' ? v : f.min;
        return (
          <Field key={f.id} label={<span className="flex items-baseline justify-between gap-2"><span>{label}</span><span className="text-ds-ink-2" data-slider-value>{n}</span></span>} hint={f.hint} error={error}>
            {() => <Slider value={n} min={f.min} max={f.max} step={f.step} aria-label={f.label} disabled={busy} onChange={(x) => set(f.id, x)} />}
          </Field>
        );
      })}
      <div className="flex min-w-0 flex-col gap-1">
        <div>
          <Button type="submit" variant="primary" loading={busy} disabled={missing.length > 0}>{block.submitLabel ?? t('blockFormSubmit')}</Button>
        </div>
        {missing.length > 0 ? <p role="status" className="m-0 text-ds-small text-ds-ink-3">{t('blockFormMissing', { fields: missing.map((f) => f.label).join(', ') })}</p> : null}
        {failure ? <p role="status" className="m-0 text-ds-small text-ds-failed">{failure}</p> : null}
      </div>
    </form>
  );
}
