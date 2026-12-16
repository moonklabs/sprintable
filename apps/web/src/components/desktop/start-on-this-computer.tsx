'use client';
// [SID:5212] «이 컴퓨터에서 켜기» — the way back for an agent made in the Mac app's own window whose first door was missed.
//
// The app asks ONE question after the form's [만들기] («이 Mac에 에이전트 1개를 설정할까요?» · [설정하기]). A person who missed it or pressed [취소] had no place left to turn: no screen of the agent
// started it (chat · row menu · detail), and the app does not ask again after a restart. This is that place. It only OPENS the road — the app's own question (Mac box) is still asked before anything is
// written on this computer, and this file chooses no run mode and no permission: it asks the app for the page where the person moves the agent here ([옮기기]).
//
// Shown only when ALL of these hold (the page's own judgements — nothing new is invented here). PO 12-15 (4 cases): never connected → shown · bound to THIS computer but not running (the box's [취소]) → shown ·
// bound to ANOTHER computer → not shown · running on this computer → not shown.
//   · the page runs inside the Mac app (the bridge exists)            — a browser never shows it
//   · the agent's row of the shared live read (/api/agents/desktop-sessions — one row per agent, the list and the DM strip read the same) says:
//       – no live session (a session that is `stopped` is not running)
//       – bound to no computer AND the agent has never connected (`verified === false`, the same word as the «연결 안 됨» chips) · or bound to THIS computer (the app says this computer took that setup — by ID, never by name)
//     «bound» is the live key a computer handed out (a move revokes the old one) — what `verified` («once connected, ever») cannot say.
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ds/button'; // the design library's button — no hand-made button, no colour of its own
import { useAgentStates } from '@/hooks/use-agent-states';
import type { AgentStateRow } from '@/lib/agent-state-list';
import { desktopApp, subscribeDesktopApp, type SprintableDesktop } from '@/lib/desktop-app';

/** the part of the live read's row the rule needs */
export type OfferRow = Pick<AgentStateRow, 'state' | 'bound_setup_id' | 'bound_device_name'>;

/** the whole rule in one place (pure — tested on its own). `row` = this agent's row of the live read (null = the read has no row for it).
 *  `boundHere` = the app's answer to «did this computer take the setup the agent is bound to?» (null = not asked yet · unanswered · an app without the hand). «Which computer» is the setup ID's answer, never the name:
 *  two Macs of one team can carry the same name. The name (`bound_device_name`) is only ever shown, never compared. */
export function startOfferShown(i: { inApp: boolean; statesLoaded: boolean; row: OfferRow | null | undefined; neverConnected: boolean | null | undefined; boundHere: boolean | null | undefined; systemPublisher?: boolean }): boolean {
  if (!i.inApp || i.systemPublisher) return false;
  if (!i.statesLoaded) return false; // the first live read has not answered: no flash of a button that the answer would take away
  if (i.row && i.row.state !== null && i.row.state !== 'stopped') return false; // a computer shows a live session of it — it runs
  if (i.row && i.row.bound_setup_id !== null) return i.boundHere === true; // bound: only to THIS computer (another computer's agent is moved deliberately, on the move screen)
  return i.neverConnected === true; // bound to none: only an agent that never connected (unknown — null · undefined — is not «never»: under-showing beats a false start button)
}

/** the agent LIST's row menu: the same rule, fed from the list's own agent record and the shared live read (one place, so the menu cannot drift from the band and the detail page).
 *  `owned` = the app's answers per setup id (see `useOwnedSetups`). */
export function rowMenuOffersStart(i: { bridge: SprintableDesktop | undefined; statesLoaded: boolean; row: OfferRow | null | undefined; verified: boolean | null | undefined; owned: ReadonlyMap<string, boolean>; systemPublisher: boolean }): boolean {
  return startOfferShown({
    inApp: !!i.bridge, statesLoaded: i.statesLoaded, row: i.row, neverConnected: i.verified === false,
    boundHere: i.row?.bound_setup_id ? (i.owned.get(i.row.bound_setup_id) ?? null) : null, systemPublisher: i.systemPublisher,
  });
}

/** the ids among `rows` that the rule has to ask the app about: bound, and not running */
export function boundIdsToAsk(rows: readonly OfferRow[]): string[] {
  const out = new Set<string>();
  for (const r of rows) if (r.bound_setup_id && (r.state === null || r.state === 'stopped')) out.add(r.bound_setup_id);
  return [...out];
}

/** ask the app once per id «is this setup this computer's?» — an app without the hand, a refusal or a throw is «no» (a miss hides the button, it never shows a wrong one) */
export function useOwnedSetups(bridge: SprintableDesktop | undefined, ids: readonly string[]): ReadonlyMap<string, boolean> {
  const [known, setKnown] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const key = [...new Set(ids)].sort().join(',');
  useEffect(() => {
    if (!bridge || key === '') return;
    let off = false;
    for (const id of key.split(',')) {
      const ask = bridge.ownsSetup;
      const answer: Promise<boolean> = typeof ask === 'function' ? Promise.resolve().then(() => ask.call(bridge, id)).then((v) => v === true, () => false) : Promise.resolve(false);
      void answer.then((v) => { if (!off) setKnown((prev) => (prev.get(id) === v ? prev : new Map(prev).set(id, v))); });
    }
    return () => { off = true; };
  }, [bridge, key]);
  return known;
}

export type StartAnswer = { ok: true } | { ok: false; line: 'declined' | 'appBusy' | 'boxOpen' | 'failed' };

/** the app's answer (`{ok}` · `{ok:false, code}`) as the line the person reads; a throw is «failed».
 *  `box_open` (story 5212, PO 12-16): the app's confirmation box of an earlier setup is still open — the app brought it to the front and started nothing; the line asks the person to answer it (never «restart the app») */
export function startAnswerOf(r: { ok: true } | { ok: false; code: string } | null | undefined): StartAnswer {
  if (r && r.ok === true) return { ok: true };
  const code = r && r.ok === false ? r.code : '';
  return { ok: false, line: code === 'declined' ? 'declined' : code === 'busy' ? 'appBusy' : code === 'box_open' ? 'boxOpen' : 'failed' };
}

/** press: the page the app opens has the move chosen and THIS agent preselected (an app from before ignores the kind and opens the plain page — the person still reaches «이미 있는 에이전트 옮기기») */
export async function pressStartOnThisComputer(bridge: Pick<SprintableDesktop, 'startHere'>, agentId: string): Promise<StartAnswer> {
  try { return startAnswerOf(await bridge.startHere({ agentId, kind: 'move' })); } catch { return { ok: false, line: 'failed' }; }
}

/** the offer for one agent: the bridge when the offer is shown, else null (the hooks only run where this is mounted — a browser mounts the plain parts) */
export function useStartOffer(agentId: string, neverConnected: boolean | null | undefined, systemPublisher = false): SprintableDesktop | null {
  const bridge = useSyncExternalStore<SprintableDesktop | undefined>(subscribeDesktopApp, desktopApp, () => undefined);
  const { rows, loaded } = useAgentStates();
  const row = rows.find((r) => r.agent_id === agentId) ?? null;
  const owned = useOwnedSetups(bridge, row ? boundIdsToAsk([row]) : []);
  const boundHere = row?.bound_setup_id ? (owned.get(row.bound_setup_id) ?? null) : null;
  const shown = startOfferShown({ inApp: !!bridge, statesLoaded: loaded, row, neverConnected, boundHere, systemPublisher });
  return shown && bridge ? bridge : null;
}

type Press = 'idle' | 'busy' | 'ok' | 'declined' | 'appBusy' | 'boxOpen' | 'failed';

/** [이 컴퓨터에서 켜기] + the line under it (the app's answer, said) */
export function StartOnThisComputerButton({ bridge, agentId, agentName }: { bridge: SprintableDesktop; agentId: string; agentName: string | null }) {
  const t = useTranslations('desktop.startOnThisComputer');
  const tc = useTranslations('common');
  const [state, setState] = useState<Press>('idle');
  const press = async () => {
    if (state === 'busy') return;
    setState('busy');
    const a = await pressStartOnThisComputer(bridge, agentId);
    setState(a.ok ? 'ok' : a.line);
  };
  const line = state === 'ok' ? t('opened') : state === 'declined' ? t('declined') : state === 'appBusy' ? t('appBusy') : state === 'boxOpen' ? t('boxOpen') : state === 'failed' ? t('failed') : state === 'busy' ? t('busy') : null;
  return (
    <span className="flex flex-col items-end gap-1" data-testid="start-on-this-computer">
      <Button type="button" variant="secondary" size="md" loading={state === 'busy'} aria-label={t('aria', { name: agentName || tc('agentUnnamed') })} onClick={() => void press()} data-testid="start-on-this-computer-button">
        {t('label')}
      </Button>
      {line ? (
        <span role={state === 'ok' || state === 'busy' ? 'status' : 'alert'} aria-live={state === 'ok' || state === 'busy' ? 'polite' : 'assertive'} className="text-ds-body text-ds-ink" data-testid="start-on-this-computer-line" data-state={state}>{line}</span>
      ) : null}
    </span>
  );
}

/** the sentence that names the Mac box's own buttons — for the screens that carry the offer */
export function StartOnThisComputerHint() {
  const t = useTranslations('desktop.startOnThisComputer');
  return <span data-testid="start-on-this-computer-hint">{t('hint')}</span>;
}

function DetailOffer({ agentId, agentName, neverConnected, systemPublisher, bridge }: { agentId: string; agentName: string | null; neverConnected: boolean | null | undefined; systemPublisher: boolean; bridge: SprintableDesktop }) {
  const offer = useStartOffer(agentId, neverConnected, systemPublisher);
  if (!offer) return null;
  return (
    <div className="flex flex-col items-start gap-2" data-testid="start-on-this-computer-detail">
      <p className="text-ds-body text-ds-ink-2"><StartOnThisComputerHint /></p>
      <StartOnThisComputerButton bridge={bridge} agentId={agentId} agentName={agentName} />
    </div>
  );
}

/** the agent detail page's place for the offer: nothing at all in a browser (no read is made) */
export function AgentDetailStartOffer({ agentId, agentName, neverConnected, systemPublisher }: { agentId: string; agentName: string | null; neverConnected: boolean | null | undefined; systemPublisher: boolean }) {
  const bridge = useSyncExternalStore<SprintableDesktop | undefined>(subscribeDesktopApp, desktopApp, () => undefined);
  if (!bridge) return null;
  return <DetailOffer agentId={agentId} agentName={agentName} neverConnected={neverConnected} systemPublisher={systemPublisher} bridge={bridge} />;
}
