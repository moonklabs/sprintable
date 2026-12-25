'use client';

import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { useTranslations } from 'next-intl';
import { Banner } from '@/components/ds/banner';
import { Button } from '@/components/ds/button';
import { Icon } from '@/components/ds/icon';
import { fetchWithAuth } from '@/lib/db/client';
import { insidePhoneApp, useFileSaver } from '@/lib/chat-only-screen';
import { receiveFile } from '@/paired-chat/attachment-pieces';
import { OnMainComputerLine } from './on-main-computer-line';

/**
 * story 5232 C — a file of a message on a second computer or a phone. Where the app can save one (`useFileSaver()` is not null) the person gets «받기»; the page then asks the main computer for the file in pieces
 * (paired-chat/attachment-pieces.ts) and the app writes it, checks it and opens it ONLY when the person presses «열기» (and only a kind the app judges safe — otherwise «폴더에서 보기» alone).
 * Where the app cannot (no saver) or the main computer is an older one (no `piece` in its answer) the file keeps the quiet line «on the main computer» (OnMainComputerLine) — nothing here is a dead button.
 */
type State =
  | { at: 'idle' }
  | { at: 'receiving'; done: number; of: number }
  | { at: 'ready'; id: string; openable: boolean; opened: boolean | null }
  | { at: 'failed'; why: 'failed' | 'bad_sum' | 'too_large' }
  | { at: 'elsewhere' };

function sizeText(bytes: number | undefined, locale: string): string | null {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return null;
  const units = ['B', 'KB', 'MB', 'GB'];
  let n = bytes; let u = 0;
  while (n >= 1024 && u < units.length - 1) { n /= 1024; u++; }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: u === 0 ? 0 : 1 }).format(n)} ${units[u]}`;
}

/** story 5254 — a press elsewhere on the screen (the large view's «download») starts the very same receive: it does nothing while one is under way or done, and starts again after a failure */
export interface ReceivedFileHandle { receive: () => void }

export function ReceivedFile({ conversationId, messageId, index, name, size, locale, ref, onUnavailable, onPhase }: { conversationId: string; messageId: string; index: number; name: string; size?: number; locale: string; ref?: Ref<ReceivedFileHandle>; /** called once the main computer says it cannot give this file here (an older one): a button elsewhere that pressed this receive must go, it would do nothing */ onUnavailable?: () => void; /** where the receive stands, each time it changes: a button elsewhere that presses this receive is shown (or held) by it */ onPhase?: (at: State['at']) => void }) {
  const t = useTranslations('chats');
  const saver = useFileSaver();
  // the words of the phone differ on purpose (contract «the words of the buttons»): its «open» hands the file to the system's list of apps, and its second button opens the system's «where to save» window — not a folder
  const phone = insidePhoneApp();
  const openWord = phone ? t('chatFileOpenPhone') : t('chatFileOpen');
  const revealWord = phone ? t('chatFileSavePhone') : t('chatFileReveal');
  const [state, setState] = useState<State>({ at: 'idle' });
  const run = useRef<AbortController | null>(null);
  const pressed = useRef(false); // (one press at a time: a second press while the first is answered does nothing — and it is let go again whatever the app does, even a throw)
  const once = async (act: () => Promise<void>): Promise<void> => {
    if (pressed.current) return;
    pressed.current = true;
    try { await act(); } finally { pressed.current = false; }
  };
  useEffect(() => () => run.current?.abort(), []);

  const receive = () => once(async () => {
    if (saver === null) return; // (the card is not drawn then: only a press through the handle could reach here)
    const ctl = new AbortController();
    run.current = ctl;
    setState({ at: 'receiving', done: 0, of: 1 });
    const r = await receiveFile({
      fetchIt: (url, init) => fetchWithAuth(url, init), conversationId, messageId, index, saver, id: crypto.randomUUID(), signal: ctl.signal,
      onProgress: (done, of) => { if (!ctl.signal.aborted) setState({ at: 'receiving', done, of }); },
    });
    if (ctl.signal.aborted) return;
    if (r.ok) setState({ at: 'ready', id: r.id, openable: r.openable, opened: null });
    else if (r.why === 'not_available') { setState({ at: 'elsewhere' }); onUnavailable?.(); }
    else setState({ at: 'failed', why: r.why });
  });

  useEffect(() => { onPhase?.(state.at); }, [state.at, onPhase]);
  // a press elsewhere: receive; once it is received the same press shows the file in its folder (the card's own «폴더에서 보기»); while it is under way the caller holds its button (onPhase)
  useImperativeHandle(ref, () => ({ receive: () => {
    if (saver === null) return;
    if (state.at === 'idle' || state.at === 'failed') void receive();
    else if (state.at === 'ready') void once(async () => { try { await saver.reveal(state.id); } catch { /* the app says nothing more */ } });
  } }));

  if (saver === null || state.at === 'elsewhere') return <OnMainComputerLine what="file" words={name} />;

  const meta = sizeText(size, locale);
  return (
    <div data-testid="received-file" className="min-w-0 max-w-full rounded-ds-bubble border border-ds-line px-3.5 py-2.5 text-sm text-ds-ink-2 [overflow-wrap:anywhere]">
      <p className="m-0 flex items-center gap-1.5 text-ds-ink">
        <Icon name="attach_file" size="sm" className="shrink-0" />
        <span className="min-w-0">{name}{meta ? <span className="ml-1.5 text-ds-small text-ds-ink-2">{meta}</span> : null}</span>
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {(state.at === 'idle' || state.at === 'failed') && (
          <Button type="button" size="md" aria-label={`${t('chatFileReceive')} · ${name}`} onClick={() => void receive()}>{t('chatFileReceive')}</Button>
        )}
        {state.at === 'receiving' && <span role="status" className="text-ds-small">{t('chatFileReceiving', { percent: Math.min(100, Math.floor((state.done / Math.max(1, state.of)) * 100)) })}</span>}
        {state.at === 'ready' && state.openable && (
          <Button type="button" size="md" aria-label={`${openWord} · ${name}`} onClick={() => void once(async () => { let ok = false; try { ok = await saver.open(state.id); } catch { ok = false; } setState({ ...state, opened: ok }); })}>{openWord}</Button>
        )}
        {state.at === 'ready' && (
          <Button type="button" size="md" aria-label={`${revealWord} · ${name}`} onClick={() => void once(async () => { try { await saver.reveal(state.id); } catch { /* the app says nothing more: the person may press again */ } })}>{revealWord}</Button>
        )}
      </div>
      {state.at === 'failed' && <div className="mt-2"><Banner tone="failed">{state.why === 'bad_sum' ? t('chatFileBadSum') : state.why === 'too_large' ? t('chatFileTooLarge') : t('chatFileFailed')}</Banner></div>}
      {state.at === 'ready' && state.opened === false && <div className="mt-2"><Banner tone="failed">{phone ? t('chatFileNotOpenedPhone') : t('chatFileNotOpened')}</Banner></div>}
    </div>
  );
}
