'use client';

// story 5115 — the organization's time zone, where a person can finally set it. The server already counts the organization's «today» in this
// zone (standups · jobs · reports) and now tells AI agents which day it is for the organization — but the zone had no screen, so most organizations
// had none and an agent asked at 00–09 h in Korea answered «nothing today» for what was done minutes ago.
// - the choices are the zones this browser knows (`Intl.supportedValuesOf`) + the one already stored; the first choice is «not set» (the server then reads dates in UTC)
// - this browser's own zone (the viewer's — the `tz` cookie's rule) is OFFERED as one press, never filled in: an existing organization is not changed without a save
// - a plain member sees the zone and cannot change it (the same people who may rename the organization)
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ds/button';
import { Field } from '@/components/ds/field';
import { NativeSelect } from '@/components/ds/select';
import { ReadOnlyField } from './settings-parts';
import { useToast } from '@/components/ui/toast';
import { fetchWithAuth } from '@/lib/db/client';
import { useViewerTimeZone } from '@/components/viewer-time-zone';

// a browser that cannot list its zones offers UTC, the stored zone and this browser's own zone (below) — no hand-typed city list
const FALLBACK_ZONES = ['UTC'];

function knownZones(): string[] {
  try {
    const list = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.('timeZone');
    if (list && list.length > 0) return list.includes('UTC') ? list : ['UTC', ...list];
  } catch { /* an older browser: the short list below */ }
  return FALLBACK_ZONES;
}

export function OrgTimezoneField({ orgId, timezone, canEdit, onSaved }: {
  orgId: string;
  /** the stored zone (IANA) or null = not set */
  timezone: string | null;
  canEdit: boolean;
  onSaved: (timezone: string | null) => void;
}) {
  const t = useTranslations('settings');
  const tc = useTranslations('common');
  const { addToast } = useToast();
  const viewerZone = useViewerTimeZone();
  const [draft, setDraft] = useState(timezone ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  // the draft follows a stored value that changed under it (another organization chosen · a save landed)
  const [seen, setSeen] = useState(timezone);
  if (seen !== timezone) { setSeen(timezone); setDraft(timezone ?? ''); }

  const zones = useMemo(() => {
    const all = knownZones();
    const extra = [timezone, viewerZone].filter((z): z is string => !!z && !all.includes(z));
    return [...new Set(extra), ...all];
  }, [timezone, viewerZone]);

  if (!canEdit) {
    return <ReadOnlyField label={t('orgTimezoneLabel')} hint={timezone ? undefined : t('orgTimezoneNotSetHint')}>{timezone ?? t('orgTimezoneNotSet')}</ReadOnlyField>;
  }

  const stored = timezone ?? '';
  const save = async () => {
    if (saving || draft === stored) return;
    setSaving(true);
    setError('');
    try {
      const res = await fetchWithAuth(`/api/organizations/${orgId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ timezone: draft === '' ? null : draft }),
      });
      if (!res.ok) { setError(t('orgTimezoneSaveFailed')); return; }
      onSaved(draft === '' ? null : draft);
      addToast({ type: 'success', title: t('orgTimezoneSaved') });
    } catch {
      setError(t('orgTimezoneSaveFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Field label={t('orgTimezoneLabel')} hint={timezone ? t('orgTimezoneHint') : t('orgTimezoneNotSetHint')} error={error || undefined}>
      {(control) => (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect {...control} className="min-w-0 flex-1" value={draft} onChange={(e) => setDraft(e.target.value)}>
              <option value="">{t('orgTimezoneNotSet')}</option>
              {zones.map((z) => <option key={z} value={z}>{z}</option>)}
            </NativeSelect>
            <Button variant="primary" disabled={draft === stored || saving} onClick={() => void save()}>
              {saving ? tc('saving') : tc('save')}
            </Button>
          </div>
          {viewerZone && viewerZone !== draft ? (
            <div>
              <Button variant="secondary" onClick={() => setDraft(viewerZone)} data-testid="org-timezone-use-browser">
                {t('orgTimezoneUseBrowser', { zone: viewerZone })}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </Field>
  );
}
