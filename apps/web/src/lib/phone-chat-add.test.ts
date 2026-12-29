import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { PhoneAnswer } from './phone-bridge';
import { CHAT_ADD_CALL_MS, CHAT_ADD_POLL_MS, CHAT_ADD_WAIT_MS, chatAddStatus, runChatAdd, type ChatAddDeps, type ChatAddOutcome } from './phone-chat-add';

// story 5227 (goal 6 · D2) — the page's side of «add the chat key to a computer I am already paired with». Since table v11 the shell carries the ask over the data door: the page asks, looks and may give up — there is no server on this road.
// The shell is a fake that records what it was asked.
const SETUP = '11111111-2222-4333-8444-555555555555';
const ASK_OK: PhoneAnswer = { id: 'x', ok: true, command_id: 'pressKey12' };
const PENDING: PhoneAnswer = { id: 'r', ok: true, pending: true };

interface World { calls: Array<{ type: string; args: Record<string, unknown> }>; deps: ChatAddDeps; clock: { t: number }; waits: number[] }
function world(o: { ask?: PhoneAnswer | (() => Promise<PhoneAnswer>); results?: Array<PhoneAnswer | 'throw' | 'hang'>; onWait?: (n: number) => void; waitMs?: number } = {}): World {
  const calls: World['calls'] = []; const clock = { t: 1_000_000 }; const waits: number[] = [];
  let resultN = 0;
  const deps: ChatAddDeps = {
    phoneCall: async (type, args) => {
      calls.push({ type, args });
      if (type === 'chat_add.ask') return typeof o.ask === 'function' ? o.ask() : (o.ask ?? ASK_OK);
      if (type === 'chat_add.result') {
        const next = (o.results ?? [])[resultN++];
        if (next === 'throw') throw new Error('bridge');
        if (next === 'hang') return new Promise<PhoneAnswer>(() => undefined);
        return next ?? PENDING;
      }
      return { id: 'z', ok: true };
    },
    wait: async (ms) => { waits.push(ms); clock.t += ms; o.onWait?.(waits.length); },
    now: () => clock.t,
    limits: o.waitMs !== undefined ? { waitMs: o.waitMs, pollMs: CHAT_ADD_POLL_MS } : undefined,
  };
  return { calls, deps, clock, waits };
}
const types = (w: World) => w.calls.map((c) => c.type);
const done = (state: string): PhoneAnswer => ({ id: 'r', ok: true, chat_state: state });
const refused = (word: string): PhoneAnswer => ({ id: 'r', ok: false, why: 'refused', refused: word });

describe('chat add — the page asks, looks and may give up (story 5227 · D2)', () => {
  it('asks the shell, looks every second while the computer checks, and ends on the shell\'s own word with no `end` call', async () => {
    const w = world({ results: [PENDING, PENDING, done('ok')] });
    const out = await runChatAdd(SETUP, w.deps, new AbortController().signal);
    expect(out).toEqual({ kind: 'added' });
    expect(types(w)).toEqual(['chat_add.ask', 'chat_add.result', 'chat_add.result', 'chat_add.result']); // (no `end`: the shell finished the try)
    expect(w.calls[0].args).toEqual({ setup_id: SETUP });
    for (const c of w.calls.slice(1)) expect(c.args).toEqual({ setup_id: SETUP, command_id: 'pressKey12' });
    expect(w.waits).toEqual([CHAT_ADD_POLL_MS, CHAT_ADD_POLL_MS, CHAT_ADD_POLL_MS]);
  });

  it('the page has no server on this road: it makes no fetch of its own and imports none', () => {
    const src = readFileSync(join(__dirname, 'phone-chat-add.ts'), 'utf8');
    expect(src).not.toMatch(/fetchWithAuth|\bfetch\s*\(|\/api\/desktop\/computers|from '@\/lib\/db\/client'/);
    expect(src).not.toContain("'chat_add.answer'"); // (the answer never passes through the page any more)
  });

  it('reads NOTHING when it is not waiting: no look before the ask is accepted, none after an end', async () => {
    const refusedAsk = world({ ask: { id: 'x', ok: false, why: 'cancelled' } });
    expect(await runChatAdd(SETUP, refusedAsk.deps, new AbortController().signal)).toEqual({ kind: 'cancelled' });
    expect(types(refusedAsk)).toEqual(['chat_add.ask']); // the fingerprint was refused: no look, nothing to end
    const ended = world({ results: [refused('chat_busy')] });
    expect(await runChatAdd(SETUP, ended.deps, new AbortController().signal)).toEqual({ kind: 'busy' });
    expect(types(ended)).toEqual(['chat_add.ask', 'chat_add.result']);
  });

  it('the screen leaving while the fingerprint window is open: no look, the shell\'s try is ended', async () => {
    const ctl = new AbortController();
    const w = world({ ask: async () => { ctl.abort(); return ASK_OK; } });
    const phases: string[] = []; w.deps.onPhase = (ph) => { phases.push(String(ph)); };
    expect(await runChatAdd(SETUP, w.deps, ctl.signal)).toEqual({ kind: 'cancelled' });
    expect(types(w)).toEqual(['chat_add.ask', 'chat_add.end']);
    expect(phases).toEqual([]); // (a screen that has left is not told «waiting»)
    expect(w.calls[1].args).toEqual({ setup_id: SETUP, command_id: 'pressKey12' });
  });

  it('the screen leaving while the computer checks: the wait ends at once, no look after it, the shell\'s try is ended', async () => {
    const ctl = new AbortController();
    const w = world({ results: [PENDING, PENDING], onWait: (n) => { if (n === 2) ctl.abort(); } });
    expect(await runChatAdd(SETUP, w.deps, ctl.signal)).toEqual({ kind: 'cancelled' });
    expect(types(w)).toEqual(['chat_add.ask', 'chat_add.result', 'chat_add.end']);
  });

  it('a look that comes back after the screen left changes nothing (even an «added» is not reported as one for a screen that is gone)', async () => {
    const ctl = new AbortController();
    const w = world({});
    const base = w.deps.phoneCall;
    w.deps.phoneCall = async (type, args) => { const r = await base(type, args); if (type === 'chat_add.result') { ctl.abort(); return done('ok'); } return r; };
    expect(await runChatAdd(SETUP, w.deps, ctl.signal)).toEqual({ kind: 'cancelled' });
    expect(types(w)).toEqual(['chat_add.ask', 'chat_add.result', 'chat_add.end']); // (the shell is told to let go — it keeps nothing it has not stored)
  });

  it('no answer within the wait: «timed out», the shell\'s try is ended, and no look after the end of the time', async () => {
    const w = world({ waitMs: 3_000 });
    expect(await runChatAdd(SETUP, w.deps, new AbortController().signal)).toEqual({ kind: 'timed_out' });
    expect(types(w)).toEqual(['chat_add.ask', 'chat_add.result', 'chat_add.result', 'chat_add.end']); // (3 waits of 1 s: the third wait reaches the end of the time, no look)
  });

  it('the real 120 seconds: about 119 looks at most, then the end', async () => {
    const w = world({});
    expect(await runChatAdd(SETUP, w.deps, new AbortController().signal)).toEqual({ kind: 'timed_out' });
    const looks = w.calls.filter((c) => c.type === 'chat_add.result').length;
    expect(looks).toBeGreaterThanOrEqual(CHAT_ADD_WAIT_MS / CHAT_ADD_POLL_MS - 2); expect(looks).toBeLessThanOrEqual(CHAT_ADD_WAIT_MS / CHAT_ADD_POLL_MS);
    expect(types(w).at(-1)).toBe('chat_add.end');
  });

  it('a look the shell does not answer (it throws · it never comes back) is not an end: the next look goes on', async () => {
    vi.useFakeTimers(); // (the one look that never comes back is cut by the page's own call limit — that limit is a real timer)
    try {
      const w = world({ results: ['throw', 'hang', done('presence_declined')] });
      const run = runChatAdd(SETUP, w.deps, new AbortController().signal);
      await vi.advanceTimersByTimeAsync(CHAT_ADD_CALL_MS + 1);
      expect(await run).toEqual({ kind: 'declined' });
      expect(w.calls.filter((c) => c.type === 'chat_add.result')).toHaveLength(3);
    } finally { vi.useRealTimers(); }
  });

  it('what the shell\'s result can say: the shell no longer holds the try → timed out; an answer it would not take → failed; a word of the door → its outcome', async () => {
    const say = async (r: PhoneAnswer) => { const w = world({ results: [r] }); const out = await runChatAdd(SETUP, w.deps, new AbortController().signal); return { out, ended: types(w).includes('chat_add.end') }; };
    expect(await say({ id: 'r', ok: false, why: 'answer_not_waited' })).toEqual({ out: { kind: 'timed_out' }, ended: false });
    for (const why of ['answer_not_for_this_request', 'answer_unreadable', 'answer_bad_shape', 'answer_stale', 'store_failed', 'something_new']) expect((await say({ id: 'r', ok: false, why })).out).toEqual({ kind: 'failed' });
    expect((await say({ id: 'r', ok: false, why: 'refused', refused: 'a_word_nobody_knows' })).out).toEqual({ kind: 'failed' });
    const map: Array<[string, ChatAddOutcome['kind']]> = [['chat_busy', 'busy'], ['stopped', 'cancelled'], ['ask_stale', 'timed_out'], ['envelope_stale', 'timed_out'], ['envelope_expired', 'timed_out'], ['poll_unknown', 'timed_out'],
      ['not_supported', 'not_supported'], ['envelope_not_supported', 'not_supported'], ['unknown_key', 'not_supported'], ['envelope_unknown_sender', 'not_supported'], ['envelope_replay', 'failed'], ['chat_exists', 'failed']];
    for (const [word, kind] of map) expect((await say(refused(word))).out).toEqual({ kind });
  });

  it('every word the ask can be refused with is read: the known ones by their line, the rest as a failure — none leaves the page without an outcome', async () => {
    const map: Record<string, ChatAddOutcome['kind']> = { cancelled: 'cancelled', biometric_required: 'cancelled', no_screen_lock: 'failed', key_invalidated: 'failed', busy: 'busy', not_supported: 'not_supported', host_not_pinned: 'not_supported', host_not_sealing: 'not_supported', not_phone_app: 'not_supported', not_reachable: 'unreachable' };
    for (const why of contract.ask_why) {
      const w = world({ ask: { id: 'x', ok: false, why } });
      const out = await runChatAdd(SETUP, w.deps, new AbortController().signal);
      expect(out.kind, why).toBe(map[why] ?? 'failed');
      expect(types(w)).toEqual(['chat_add.ask']);
    }
    expect(await runChatAdd(SETUP, world({ ask: { id: 'x', ok: false, code: 'not_phone_app' } }).deps, new AbortController().signal)).toEqual({ kind: 'not_supported' });
  });

  it('a look that went out before the end of the time and comes back after it still gives the computer\'s true word (the key may already be kept): no look goes out after the end', async () => {
    const w = world({ waitMs: 3_000 });
    const base = w.deps.phoneCall;
    let late = false;
    w.deps.phoneCall = async (type, args) => {
      if (type === 'chat_add.result' && !late) { late = true; w.calls.push({ type, args }); w.clock.t += 10_000; return done('ok'); } // (the look is out at 1 s; the shell answers at 11 s)
      return base(type, args);
    };
    expect(await runChatAdd(SETUP, w.deps, new AbortController().signal)).toEqual({ kind: 'added' });
    expect(types(w)).toEqual(['chat_add.ask', 'chat_add.result']); // (no second look · no `end`: the shell finished the try)
  });

  it('every closed word of the door (the contract\'s list = the table\'s) ends in an outcome that is never a success; a word that is not listed is a failure', async () => {
    const words = contract.refused_words;
    expect(words.length).toBeGreaterThanOrEqual(22); expect(new Set(words).size).toBe(words.length);
    const mapped = ['chat_busy', 'stopped', 'ask_stale', 'envelope_stale', 'envelope_expired', 'poll_unknown', 'not_supported', 'envelope_not_supported', 'unknown_key', 'envelope_unknown_sender']; // (the words this page reads by name)
    for (const word of mapped) expect(words, word).toContain(word);
    for (const word of [...words, 'a_word_the_table_does_not_have']) {
      const w = world({ results: [refused(word)] });
      const out = await runChatAdd(SETUP, w.deps, new AbortController().signal);
      expect(out.kind, word).not.toBe('added');
      expect(['busy', 'cancelled', 'timed_out', 'not_supported', 'failed'], word).toContain(out.kind);
      if (!mapped.includes(word)) expect(out.kind, word).toBe('failed');
    }
  });

  it('an ask that is accepted without a press key, or a bridge that throws, is a failure and nothing is left to end', async () => {
    for (const ask of [{ id: 'x', ok: true } as PhoneAnswer, { id: 'x', ok: true, command_id: '' } as PhoneAnswer]) {
      const w = world({ ask });
      expect(await runChatAdd(SETUP, w.deps, new AbortController().signal)).toEqual({ kind: 'failed' });
      expect(types(w)).toEqual(['chat_add.ask']);
    }
    const t = world({ ask: async () => { throw new Error('bridge'); } });
    expect(await runChatAdd(SETUP, t.deps, new AbortController().signal)).toEqual({ kind: 'failed' });
  });

  it('chat_add.status: a state the page knows, else nothing is offered', async () => {
    const say = (a: PhoneAnswer) => chatAddStatus(async () => a, SETUP);
    expect(await say({ id: 'x', ok: true, state: 'can_add' })).toBe('can_add');
    expect(await say({ id: 'x', ok: true, state: 'has_chat' })).toBe('has_chat');
    expect(await say({ id: 'x', ok: true, state: 'surprise' })).toBeNull();
    expect(await say({ id: 'x', ok: false, code: 'not_phone_app' })).toBeNull();
  });
});

const file = join(__dirname, '..', '..', '..', '..', 'contracts', 'chat-add-bridge.json');
const bytes = readFileSync(file);
const contract = JSON.parse(bytes.toString('utf8')) as { version: number; calls: Record<string, unknown>; limits: { wait_ms: number; poll_ms: number }; chat_state: Record<string, string>; ask_why: string[]; answer_why: string[]; refused: string; refused_words: string[] };
describe('contracts/chat-add-bridge.json — the web holds the mobile repository\'s file byte for byte', () => {
  it('is version 2 with exactly the four calls the page makes and the limits it keeps', () => {
    expect(contract.version).toBe(2);
    expect(Object.keys(contract.calls)).toEqual(['chat_add.status', 'chat_add.ask', 'chat_add.end', 'chat_add.result']);
    expect(contract.limits).toEqual({ wait_ms: CHAT_ADD_WAIT_MS, poll_ms: CHAT_ADD_POLL_MS });
    const src = readFileSync(join(__dirname, 'phone-chat-add.ts'), 'utf8');
    for (const name of Object.keys(contract.calls)) expect(src).toContain(`'${name}'`);
  });
  it('every chat_state word the contract names is read here (the page maps each; an unknown one is a failure)', async () => {
    for (const state of Object.keys(contract.chat_state)) {
      const w = world({ results: [done(state)] });
      const out = await runChatAdd(SETUP, w.deps, new AbortController().signal);
      expect(out.kind, state).not.toBe('cancelled');
      if (state !== 'out_of_time') expect(out.kind, state).not.toBe('timed_out');
    }
    expect((await runChatAdd(SETUP, world({ results: [done('a_state_nobody_knows')] }).deps, new AbortController().signal))).toEqual({ kind: 'failed' });
  });
  it('is the same bytes as the mobile repository committed (sha256 pin)', () => {
    expect(createHash('sha256').update(bytes).digest('hex')).toBe('5a93c75e1e2480b1ae96aa180168c192c6e5d3d98aec07a529bf09a1d28ff6cc');
  });
});
