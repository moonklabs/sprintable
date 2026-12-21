'use client';

// story 5185 (relay stage 2, computer side · the customer's first action): the relay address of THIS computer's own server — the address phones use to reach it. A row only when the app gives the value AND the hand (the window
// of the app's own server). The page sends the text the person typed; the APP asks the person in its own box, judges the text (a relay name that fits a QR), keeps the OLD address when it refuses, and answers the address AS KEPT —
// so the row shows only what the app says it KEPT, never what it was merely asked for.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Banner } from '@/components/ds/banner';
import { Button } from '@/components/ds/button';
import { Field } from '@/components/ds/field';
import { Input } from '@/components/ds/input';
import { relayAddressNow, writeRelayAddress, type RelayAddressView, type RelayAddressWrite, type SprintableDesktop } from '@/lib/desktop-app';

type Line = null | 'saved' | 'invalid' | 'declined' | 'busy' | 'failed';

export function RelayAddressRow({ bridge }: { bridge: SprintableDesktop }) {
  const t = useTranslations('desktop.appSettings.relayAddress');
  const [view, setView] = useState<RelayAddressView | null>(() => relayAddressNow(bridge));
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<Line>(null);
  const alive = useRef(true);
  const inFlight = useRef(false); // (state is read after a render: two presses in one tick would both see «not busy»)
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  if (!view) return null;

  const send = async (next: string | null): Promise<void> => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setLine(null);
    const draw = (r: RelayAddressWrite): void => {
      if (r.kind === 'ok') { setView(r.address); setText(''); setLine('saved'); }
      else if (r.kind === 'refused') { if (r.address) setView(r.address); setLine(r.code); }
      else setLine('failed');
    };
    // an answer that comes after the wait ran out is drawn too (the app may have changed the address then)
    const r = await writeRelayAddress(next, bridge, (late) => { if (alive.current && late.kind === 'ok') draw(late); });
    inFlight.current = false;
    if (!alive.current) return; // the row is gone: nothing to draw
    draw(r);
    setBusy(false);
  };
  const submit = (e: FormEvent): void => { e.preventDefault(); if (text.trim() !== '') void send(text.trim()); };
  const message = { saved: t('saved'), invalid: t('invalid'), declined: t('declined'), busy: t('busyOther'), failed: t('failed') };

  return (
    <form onSubmit={submit} className="space-y-2" data-testid="relay-address-row">
      <h3 className="text-ds-body font-semibold text-ds-ink-2">{t('title')}</h3>
      <p className="text-ds-small text-ds-ink-3">{t('note')}</p>
      <p className="text-ds-body text-ds-ink" data-testid="relay-address-current">
        {t('current', { address: view.address })}
        <span className="ml-2 text-ds-small text-ds-ink-3" data-testid="relay-address-kind">{view.own ? t('isOwn') : t('isDefault')}</span>
      </p>
      <Field label={t('inputLabel')} hint={t('hint')}>
        {(control) => (
          <Input {...control} type="text" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={text} disabled={busy} maxLength={128}
            onChange={(e) => setText(e.target.value)} data-testid="relay-address-input" />
        )}
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={busy || text.trim() === ''} aria-label={t('changeAria')} data-testid="relay-address-change">{t('change')}</Button>
        {view.own ? <Button type="button" variant="quiet" disabled={busy} onClick={() => { void send(null); }} data-testid="relay-address-reset">{t('reset')}</Button> : null}
      </div>
      {busy ? <p className="text-ds-small text-ds-ink-3" role="status" data-testid="relay-address-busy">{t('busy')}</p> : null}
      {line && !busy ? <div data-testid="relay-address-line"><Banner tone={line === 'saved' ? 'info' : 'failed'}>{message[line]}</Banner></div> : null}
    </form>
  );
}
