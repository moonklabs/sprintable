// story 5227 (goal 6 · the phone) — add the CHAT key to a computer this phone is already paired with (contracts/pairing-v3-contract.md 14.6.1 · contracts/chat-add-bridge.json, version 2).
//
// Since table v11 the SHELL carries the ask itself, over the sealed data door the phone already has with that computer (contracts/wp-request-path-contract.md §17) — no server, no web login on this road. The page only:
//   `chat_add.ask`    the shell makes a NEW chat key, asks for ONE fingerprint, seals the ask and starts carrying it → `{ ok, command_id }`
//   `chat_add.result` look how far it is (every CHAT_ADD_POLL_MS · only inside the CHAT_ADD_WAIT_MS that start with the ask): `pending` while the computer's own Touch ID window may be open, then the computer's chat state or a closed word
//   `chat_add.end`    the person left, gave up or the time ran out: the shell drops the new key
// What the page never does: read an envelope, hold a key or a token, send anything to a server for this, look for an answer when it is not waiting for one (before the ask · after an answer, a refusal, a give-up or the end of the time there is no look at all).
// Never throws: every way it ends is one outcome kind, and the screen turns it into one line.
import type { PhoneAnswer } from './phone-bridge';

/** the longest the page waits for the computer's answer, counted from the ask (the computer keeps an ask for the same 120 seconds) */
export const CHAT_ADD_WAIT_MS = 120_000;
/** one look at the shell's result; a look is a short local call — the shell's own pacing toward the computer (one poll after another, 0.5 s apart) is not the page's concern */
export const CHAT_ADD_POLL_MS = 1_000;
/** a local call that must answer at once (`chat_add.status` · `chat_add.result` · `chat_add.end`) — the ask is NOT boxed: the fingerprint window is the person's own time (the bridge's 5 minutes) */
export const CHAT_ADD_CALL_MS = 10_000;

export type ChatAddState = 'can_add' | 'has_chat' | 'no_pin' | 'not_supported';
export type ChatAddOutcome =
  | { kind: 'added' } // the computer took the key; it waits in the shell until a connection proves it
  | { kind: 'declined' } // the person said no on the computer
  | { kind: 'mac_unavailable' } // the computer could not ask (nobody to ask · lid closed · no Touch ID)
  | { kind: 'full' } // the computer holds as many phones as it takes
  | { kind: 'timed_out' } // no answer in time (or the computer's window ran out)
  | { kind: 'cancelled' } // the person said no on the fingerprint window, or left the screen
  | { kind: 'busy' } // another try is on the shell / the computer, or a press came too soon
  | { kind: 'not_supported' } // this build · this pairing · that computer cannot add a chat key (the person pairs again with the QR)
  | { kind: 'unreachable' } // the phone has no ready connection to that computer right now
  | { kind: 'failed' };

type Call = (type: string, args: Record<string, unknown>) => Promise<PhoneAnswer>;
export interface ChatAddDeps {
  phoneCall: Call;
  /** waiting that ends at once when the signal does (timers by default) */ wait?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** the page's wall clock (Date.now by default) */ now?: () => number;
  /** limits (the contract's own by default) */ limits?: { waitMs?: number; pollMs?: number };
  /** told once the ask is on its way and the page waits for the computer — until then the person is at the fingerprint window of the phone */ onPhase?: (phase: 'waiting') => void;
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const TIMED_OUT = Symbol('timed out');
function within<T>(p: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(TIMED_OUT), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, () => { clearTimeout(t); resolve(TIMED_OUT); });
  });
}
function start(call: Call, type: string, args: Record<string, unknown>): Promise<PhoneAnswer> { try { return Promise.resolve(call(type, args)); } catch (e) { return Promise.reject(e); } }
async function callBoxed(call: Call, type: string, args: Record<string, unknown>, ms: number): Promise<PhoneAnswer | null> { const r = await within(start(call, type, args), ms); return r === TIMED_OUT ? null : r; }
function defaultWait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(); return; }
    const done = () => { clearTimeout(t); signal.removeEventListener('abort', done); resolve(); };
    const t = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });
}

/** where this phone stands for one computer, from what the shell itself holds — `null` when the shell does not answer (or says nothing the page knows): then nothing is offered */
export async function chatAddStatus(call: Call, setupId: string): Promise<ChatAddState | null> {
  const a = await callBoxed(call, 'chat_add.status', { setup_id: setupId }, CHAT_ADD_CALL_MS);
  if (!a || a.ok !== true) return null;
  return a.state === 'can_add' || a.state === 'has_chat' || a.state === 'no_pin' || a.state === 'not_supported' ? a.state : null;
}

const ASK_WHY: Record<string, ChatAddOutcome['kind']> = {
  cancelled: 'cancelled', biometric_required: 'cancelled', no_screen_lock: 'failed', key_invalidated: 'failed',
  busy: 'busy', not_supported: 'not_supported', host_not_pinned: 'not_supported', host_not_sealing: 'not_supported', not_reachable: 'unreachable',
};
const STATE_OUTCOME: Record<string, ChatAddOutcome['kind']> = {
  ok: 'added', presence_declined: 'declined', presence_unavailable: 'mac_unavailable', lid_closed: 'mac_unavailable', no_touch_id: 'mac_unavailable',
  pins_full: 'full', out_of_time: 'timed_out', no_invitation: 'failed', other: 'failed',
};
/** the computer's closed words at the door (contract `refused` = the table's `chatAddCommand.refusedWords`); a word not listed here is a failure */
const REFUSAL_OUTCOME: Record<string, ChatAddOutcome['kind']> = {
  chat_busy: 'busy', stopped: 'cancelled',
  ask_stale: 'timed_out', envelope_stale: 'timed_out', envelope_expired: 'timed_out', poll_unknown: 'timed_out', // (too old · the computer no longer holds that ask)
  not_supported: 'not_supported', envelope_not_supported: 'not_supported', unknown_key: 'not_supported', envelope_unknown_sender: 'not_supported', // (this pairing cannot add a chat key: the person pairs again with the QR)
};

/**
 * ONE try, from the press to its end. `signal` is the screen: aborting it (the person left · pressed «cancel») ends the wait at once — no further look, the shell drops its key.
 * Resolves with the one outcome; never rejects.
 */
export async function runChatAdd(setupId: string, deps: ChatAddDeps, signal: AbortSignal): Promise<ChatAddOutcome> {
  const call = deps.phoneCall; const wait = deps.wait ?? defaultWait; const now = deps.now ?? Date.now;
  const waitMs = deps.limits?.waitMs ?? CHAT_ADD_WAIT_MS; const pollMs = deps.limits?.pollMs ?? CHAT_ADD_POLL_MS;
  let pressKey: string | null = null; let over = false; // `over`: the shell itself ended the try (an answer, a refusal): there is nothing to end
  const endShell = async (): Promise<void> => { if (pressKey !== null && !over) { over = true; await callBoxed(call, 'chat_add.end', { setup_id: setupId, command_id: pressKey }, CHAT_ADD_CALL_MS); } };
  try {
    const asked = await start(call, 'chat_add.ask', { setup_id: setupId }).catch(() => null);
    if (!asked) return { kind: 'failed' };
    if (asked.ok !== true) {
      const why = typeof asked.why === 'string' ? asked.why : '';
      if (asked.code === 'not_phone_app' || why === 'not_phone_app') return { kind: 'not_supported' };
      return { kind: ASK_WHY[why] ?? 'failed' } as ChatAddOutcome;
    }
    if (typeof asked.command_id !== 'string' || asked.command_id === '') return { kind: 'failed' };
    pressKey = asked.command_id;
    if (signal.aborted) return { kind: 'cancelled' }; // the screen went while the fingerprint window was open: the shell's try ends below

    try { deps.onPhase?.('waiting'); } catch { /* the screen's own failure */ }
    const deadline = now() + waitMs; const realDeadline = Date.now() + waitMs; // (the page's clock and the real one: either ends the wait)
    while (now() < deadline && Date.now() < realDeadline) {
      await wait(pollMs, signal);
      if (signal.aborted || now() >= deadline || Date.now() >= realDeadline) break; // (no look after the end: not after an abort, not after the 120 s)
      const r = await callBoxed(call, 'chat_add.result', { setup_id: setupId, command_id: pressKey }, CHAT_ADD_CALL_MS);
      if (r === null) continue; // a look the shell did not answer in time is not an end
      if (signal.aborted) break; // (a look that came back after the screen left: whatever it says, the person is gone — the shell's try ends below)
      if (r.ok === true) {
        if (r.pending === true) continue;
        over = true; // (the shell finished the try with the computer's own word: the key is kept or dropped there)
        return { kind: STATE_OUTCOME[String(r.chat_state)] ?? 'failed' } as ChatAddOutcome;
      }
      const why = typeof r.why === 'string' ? r.why : '';
      if (why === 'answer_not_waited') { over = true; return { kind: 'timed_out' }; } // (the shell no longer holds the try: its own 120 s ran out)
      over = true;
      return { kind: (why === 'refused' ? REFUSAL_OUTCOME[String(r.refused)] : undefined) ?? 'failed' } as ChatAddOutcome; // (an answer the shell would not take — not for this ask, not readable · a word of the door)
    }
    return { kind: signal.aborted ? 'cancelled' : 'timed_out' };
  } catch { return { kind: 'failed' }; } finally { await endShell(); }
}
