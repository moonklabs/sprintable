'use client';
// story 5227 (goal 6 · the phone) — «설정 › 이 폰 › 컴퓨터와 채팅하기»: a computer this phone is already paired with but holds no chat key for gets a button that adds the key
// WITHOUT pairing again (contracts/pairing-v3-contract.md 14.6.1 · lib/phone-chat-add.ts). Only the computers the phone itself says it can add a key for are drawn (`chat_add.status` →
// `can_add`); with none, the card is not on the screen at all. One try at a time: a phone-fingerprint window, then the computer's own Touch ID window — leaving the screen ends the wait
// (no look is made after it) and the shell drops the new key.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ds/button';
import { usePhoneBridge } from '@/components/providers/phone-bridge-context';
import { chatAddStatus, runChatAdd, type ChatAddOutcome } from '@/lib/phone-chat-add';
import { readStartableKeyed } from '@/lib/phone-start';
import { SettingsSection } from './settings-section';

interface Row { setupId: string; name: string }
type Line = { kind: 'idle' } | { kind: 'asking' } | { kind: 'waiting' } | { kind: 'done'; outcome: ChatAddOutcome['kind'] };

/** one literal key per word — the person's line for each way a try can end (a cancel has none: the button is back) */
function outcomeLine(t: (key: string) => string, kind: ChatAddOutcome['kind']): string | null {
  switch (kind) {
    case 'added': return t('chatAddAdded');
    case 'declined': return t('chatAddDeclined');
    case 'mac_unavailable': return t('chatAddMacUnavailable');
    case 'full': return t('chatAddFull');
    case 'timed_out': return t('chatAddTimedOut');
    case 'busy': return t('chatAddBusy');
    case 'not_supported': return t('chatAddNotSupported');
    case 'unreachable': return t('chatAddUnreachable');
    case 'signed_out': return t('chatAddSignedOut');
    case 'failed': return t('chatAddFailed');
    case 'cancelled': return null;
  }
}

export function ChatAddCard() {
  const t = useTranslations('settings');
  const { inPhoneApp, phoneCall } = usePhoneBridge();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [lines, setLines] = useState<Record<string, Line>>({});
  const live = useRef(true);
  const tries = useRef(new Map<string, AbortController>()); // the one running try of each computer: leaving the screen aborts them all

  useEffect(() => {
    live.current = true;
    const running = tries.current;
    return () => { live.current = false; for (const c of running.values()) c.abort(); running.clear(); };
  }, []);

  // the computers this phone is paired with, then the ones the phone says it can add a chat key for (a read that fails draws nothing: this card is an extra, not a gate)
  useEffect(() => {
    if (!inPhoneApp) return;
    let stale = false;
    void (async () => {
      const got = await readStartableKeyed(phoneCall, () => stale).catch(() => null);
      if (stale || !got || got.kind !== 'view') { if (!stale) setRows([]); return; }
      const seen = new Set<string>(); const can: Row[] = [];
      for (const c of got.view.computers) {
        if (seen.has(c.setup_id)) continue; seen.add(c.setup_id);
        if (stale) return;
        if ((await chatAddStatus(phoneCall, c.setup_id)) === 'can_add') can.push({ setupId: c.setup_id, name: c.device_name });
      }
      if (!stale) setRows(can);
    })();
    return () => { stale = true; };
  }, [inPhoneApp, phoneCall]);

  const press = useCallback(async (row: Row) => {
    if (tries.current.size > 0) return; // one try at a time (one Touch ID window at a time on the computers)
    const ctl = new AbortController(); tries.current.set(row.setupId, ctl);
    const say = (line: Line) => { if (live.current) setLines((m) => ({ ...m, [row.setupId]: line })); };
    say({ kind: 'asking' });
    const outcome = await runChatAdd(row.setupId, { phoneCall, onPhase: () => say({ kind: 'waiting' }) }, ctl.signal);
    tries.current.delete(row.setupId);
    if (!live.current) return;
    say(outcome.kind === 'cancelled' ? { kind: 'idle' } : { kind: 'done', outcome: outcome.kind });
  }, [phoneCall]);

  const stop = useCallback((row: Row) => { tries.current.get(row.setupId)?.abort(); }, []);

  if (!inPhoneApp || rows === null || rows.length === 0) return null;
  // a computer whose key was added stays on the card with its line until the person leaves (the next visit finds `has_chat` and draws nothing)
  const busy = Object.values(lines).some((l) => l.kind === 'asking' || l.kind === 'waiting');
  return (
    <SettingsSection title={t('chatAddTitle')} description={t('chatAddHint')} testId="chat-add-card">
      <ul className="space-y-3">
        {rows.map((row) => {
          const line = lines[row.setupId] ?? { kind: 'idle' as const };
          const working = line.kind === 'asking' || line.kind === 'waiting';
          const added = line.kind === 'done' && line.outcome === 'added';
          const result = line.kind === 'done' ? outcomeLine(t, line.outcome) : null;
          return (
            <li key={row.setupId} className="space-y-1" data-testid="chat-add-row" data-state={line.kind === 'done' ? line.outcome : line.kind}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 break-words text-ds-body text-ds-ink" data-testid="chat-add-name">{row.name}</span>
                {line.kind === 'waiting' ? (
                  <Button type="button" variant="secondary" onClick={() => stop(row)} aria-label={t('chatAddCancelAria', { device: row.name })} data-testid="chat-add-cancel">{t('chatAddCancel')}</Button>
                ) : !added && !working ? (
                  <Button type="button" variant="secondary" disabled={busy} onClick={() => { void press(row); }} aria-label={t('chatAddPressAria', { device: row.name })} data-testid="chat-add-press">{t('chatAddPress')}</Button>
                ) : null}
              </div>
              {line.kind === 'asking' && <p className="break-keep text-ds-small text-ds-ink-3" role="status" data-testid="chat-add-asking">{t('chatAddAsking')}</p>}
              {line.kind === 'waiting' && <p className="break-keep text-ds-small text-ds-ink-3" role="status" data-testid="chat-add-waiting">{t('chatAddWaiting')}</p>}
              {result && <p className="break-keep text-ds-small text-ds-ink" role="status" data-testid="chat-add-result">{result}</p>}
            </li>
          );
        })}
      </ul>
    </SettingsSection>
  );
}
