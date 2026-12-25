// story 5227 (goal 6 · the phone) — add the CHAT key to a computer this phone is already paired with (contracts/pairing-v3-contract.md 14.6.1 · contracts/chat-add-bridge.json).
//
// The shell can read the server but never write to it, so the PAGE carries the ask and the answer through the server, as the direct road does (lib/phone-direct.ts):
//   `chat_add.ask`    the shell makes a NEW chat key, asks for ONE fingerprint and seals the ask → POST it (/api/desktop/computers/{id}/chat-add: the server holds it for the computer and reads nothing)
//   look for the computer's sealed answer (GET · every CHAT_ADD_POLL_MS · only inside the CHAT_ADD_WAIT_MS that start with the POST — the computer's own system window may be open for a minute before it answers)
//   `chat_add.answer` hands that answer to the shell EXACTLY as the server gave it: the shell opens it against its own ask and keeps the key only for `chat_state: ok`
//   `chat_add.end`    the person left, gave up or the time ran out: the shell drops the new key (and the page DELETEs the server's row if nobody read it)
// What the page never does: read an envelope, change it, keep it, hold a key or a token, hand an answer over twice, or look for an answer when it is not waiting for one (before the POST · after an answer, a refusal, a give-up or the end of the time
// there is no GET at all). Never throws: every way it ends is one outcome kind, and the screen turns it into one line.
import { fetchWithAuth } from '@/lib/db/client';
import type { PhoneAnswer } from './phone-bridge';

/** the longest the page waits for the computer's answer, counted from the POST (the server keeps the ask for the same 120 seconds) */
export const CHAT_ADD_WAIT_MS = 120_000;
/** one look for the answer; the server takes one a half second (a look sooner is a 429) and one Touch ID window at a time on the computer — no need to be quicker than this */
export const CHAT_ADD_POLL_MS = 2_000;
/** a local call that must answer at once (`chat_add.status` · `chat_add.answer` · `chat_add.end`) — the ask is NOT boxed: the fingerprint window is the person's own time (the bridge's 5 minutes) */
export const CHAT_ADD_CALL_MS = 10_000;
/** the POST is not bound to the screen (its id is needed to delete a row it made) — so it has its own end: a post that has not come back in this time is a failure and nothing is held */
export const CHAT_ADD_POST_MS = 15_000;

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
  | { kind: 'unreachable' } // the server says that computer has not been heard from
  | { kind: 'signed_out' }
  | { kind: 'failed' };

type Call = (type: string, args: Record<string, unknown>) => Promise<PhoneAnswer>;
export interface ChatAddDeps {
  phoneCall: Call;
  /** the page's authenticated fetch by default */ fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  /** waiting that ends at once when the signal does (timers by default) */ wait?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** the page's wall clock (Date.now by default) */ now?: () => number;
  /** limits (the contract's own by default) */ limits?: { waitMs?: number; pollMs?: number; postMs?: number };
  /** told once the ask is on the server and the page waits for the computer — until then the person is at the fingerprint window of the phone */ onPhase?: (phase: 'waiting') => void;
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
  busy: 'busy', not_supported: 'not_supported', host_not_pinned: 'not_supported', host_not_sealing: 'not_supported',
};
const STATE_OUTCOME: Record<string, ChatAddOutcome['kind']> = {
  ok: 'added', presence_declined: 'declined', presence_unavailable: 'mac_unavailable', lid_closed: 'mac_unavailable', no_touch_id: 'mac_unavailable',
  pins_full: 'full', out_of_time: 'timed_out', no_invitation: 'failed', other: 'failed',
};
/** the closed words a computer ends a command with when it never answers (the server's `code` on a `done` · `failed` · `rejected` row) */
const REFUSAL_OUTCOME: Record<string, ChatAddOutcome['kind']> = { chat_busy: 'busy', not_supported: 'not_supported', ask_stale: 'timed_out', stopped: 'cancelled' };

/**
 * ONE try, from the press to its end. `signal` is the screen: aborting it (the person left · pressed «cancel») ends the wait at once — no further look, the shell drops its key, the server's row goes.
 * Resolves with the one outcome; never rejects.
 */
export async function runChatAdd(setupId: string, deps: ChatAddDeps, signal: AbortSignal): Promise<ChatAddOutcome> {
  const call = deps.phoneCall; const send = deps.fetch ?? fetchWithAuth; const wait = deps.wait ?? defaultWait; const now = deps.now ?? Date.now;
  const postMs = deps.limits?.postMs ?? CHAT_ADD_POST_MS; const waitMs = deps.limits?.waitMs ?? CHAT_ADD_WAIT_MS; const pollMs = deps.limits?.pollMs ?? CHAT_ADD_POLL_MS;
  let pressKey: string | null = null; let handedOver = false;
  const endShell = async (): Promise<void> => { if (pressKey !== null && !handedOver) { handedOver = true; await callBoxed(call, 'chat_add.end', { setup_id: setupId, command_id: pressKey }, CHAT_ADD_CALL_MS); } };
  try {
    const asked = await start(call, 'chat_add.ask', { setup_id: setupId }).catch(() => null);
    if (!asked) return { kind: 'failed' };
    if (asked.ok !== true) {
      const why = typeof asked.why === 'string' ? asked.why : '';
      if (asked.code === 'not_phone_app' || why === 'not_phone_app') return { kind: 'not_supported' };
      return { kind: ASK_WHY[why] ?? 'failed' } as ChatAddOutcome;
    }
    if (typeof asked.command_id !== 'string' || asked.command_id === '' || !isObj(asked.envelope) || typeof asked.phone_key_id !== 'string' || asked.phone_key_id === '') { return { kind: 'failed' }; }
    pressKey = asked.command_id; const envelope = asked.envelope;
    if (signal.aborted) return { kind: 'cancelled' }; // the screen went while the fingerprint window was open: nothing was posted

    // the POST, the status and the id it made — the WHOLE of it (headers and body) is bounded by its own end, not the screen's: a post that already left must come back with its id so a row it made can be deleted
    const postEnd = new AbortController(); let postTimer: ReturnType<typeof setTimeout> | undefined;
    const posted = async (): Promise<{ id: string } | { kind: ChatAddOutcome['kind'] }> => {
      const res = await send(`/api/desktop/computers/${setupId}/chat-add`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idempotency_key: pressKey, phone_key_id: asked.phone_key_id, envelope }), signal: postEnd.signal });
      if (!res.ok) {
        if (res.status === 401) return { kind: 'signed_out' };
        if (res.status === 429) return { kind: 'busy' };
        if (res.status === 409) {
          const body = (await res.json().catch(() => null)) as { error?: { code?: unknown } | unknown; code?: unknown } | null;
          const code = isObj(body) ? (isObj(body.error) ? body.error.code : body.code) : undefined;
          return { kind: code === 'device_unreachable' ? 'unreachable' : code === 'phone_not_paired' ? 'not_supported' : 'failed' };
        }
        return { kind: res.status === 404 ? 'not_supported' : 'failed' };
      }
      const made = (await res.json()) as { command_id?: unknown };
      return typeof made.command_id === 'string' && made.command_id !== '' ? { id: made.command_id } : { kind: 'failed' };
    };
    let serverId: string;
    try {
      const timedOut = new Promise<{ kind: ChatAddOutcome['kind'] }>((resolve) => { postTimer = setTimeout(() => { postEnd.abort(); resolve({ kind: 'failed' }); }, postMs); });
      const got = await Promise.race([posted(), timedOut]);
      if ('kind' in got) return signal.aborted && got.kind === 'failed' ? { kind: 'cancelled' } : got;
      serverId = got.id;
    } catch { return { kind: signal.aborted ? 'cancelled' : 'failed' }; } finally { clearTimeout(postTimer); } // (a post that never came back has no id: a row it made ends by the server's own 120 s)

    if (!signal.aborted) { try { deps.onPhase?.('waiting'); } catch { /* the screen's own failure */ } } // (a screen that left while the post was out: no wait, the row just made goes in the cleanup below)
    const url = `/api/desktop/computers/${setupId}/chat-add/${serverId}`;
    let read = false; // the server hands the answer over ONCE and deletes it on reading — a row that was read needs no DELETE
    try {
      const deadline = now() + waitMs; const realDeadline = Date.now() + waitMs; // (the page's clock and the real one: either ends the wait)
      while (now() < deadline && Date.now() < realDeadline) {
        await wait(pollMs, signal);
        if (signal.aborted || now() >= deadline || Date.now() >= realDeadline) break; // (no look after the end: not after an abort, not after the 120 s)
        let r: { state?: unknown; code?: unknown; envelope?: unknown };
        try {
          const got = await send(url, { signal });
          if (got.status === 404) { read = true; return { kind: 'timed_out' }; } // (the row ended: nothing more will come)
          if (got.status === 401) return { kind: 'signed_out' };
          if (!got.ok) continue; // a look that failed (a «too fast» 429 · a 5xx) is not an end
          r = (await got.json()) as typeof r;
        } catch { continue; }
        if (isObj(r.envelope) && (signal.aborted || now() >= deadline || Date.now() >= realDeadline)) { read = true; return { kind: signal.aborted ? 'cancelled' : 'timed_out' }; } // (a look that came back after the screen left or after the 120 s: the answer is not handed to the shell) // (the screen went while the look was out: the answer is not handed to the shell)
        if (isObj(r.envelope)) {
          read = true; handedOver = true;
          const done = await callBoxed(call, 'chat_add.answer', { setup_id: setupId, command_id: pressKey, envelope: r.envelope }, CHAT_ADD_CALL_MS);
          if (!done || done.ok !== true) return { kind: 'failed' }; // (an answer the shell would not take — not for this ask, not readable: nothing was kept)
          return { kind: STATE_OUTCOME[String(done.chat_state)] ?? 'failed' } as ChatAddOutcome;
        }
        if (r.state === 'rejected' || r.state === 'failed' || r.state === 'done') { read = true; return { kind: REFUSAL_OUTCOME[String(r.code)] ?? 'failed' } as ChatAddOutcome; } // (the computer ended without an answer: the server already deleted the row)
      }
      return { kind: signal.aborted ? 'cancelled' : 'timed_out' };
    } finally {
      if (!read) { try { await send(url, { method: 'DELETE' }); } catch { /* the row has its own end (120 s) */ } }
    }
  } catch { return { kind: 'failed' }; } finally { await endShell(); }
}
