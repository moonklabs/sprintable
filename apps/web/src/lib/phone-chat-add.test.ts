import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PhoneAnswer } from './phone-bridge';
import { CHAT_ADD_POLL_MS, CHAT_ADD_WAIT_MS, chatAddStatus, runChatAdd, type ChatAddDeps } from './phone-chat-add';

// story 5227 (goal 6) — the page's side of «add the chat key to a computer I am already paired with». The shell is a fake that records what it was asked; the server is a fake that records every request.
const SETUP = '11111111-2222-4333-8444-555555555555';
const SERVER_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const ENVELOPE = { h: 'sealed-ask' };
const ANSWER = { h: 'sealed-answer' };
const ASK_OK: PhoneAnswer = { id: 'x', ok: true, command_id: 'pressKey12', envelope: ENVELOPE, phone_key_id: 'phonekey1' };

function json(status: number, body: unknown): Response { return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }); }

interface World {
  calls: Array<{ type: string; args: Record<string, unknown> }>;
  requests: Array<{ method: string; url: string; body?: string; signal?: AbortSignal | null }>;
  deps: ChatAddDeps;
  clock: { t: number };
}
function world(o: { ask?: PhoneAnswer | (() => Promise<PhoneAnswer>); answer?: PhoneAnswer; post?: Response; gets?: Array<Response | 'throw'>; onWait?: (n: number) => void; waitMs?: number } = {}): World {
  const calls: World['calls'] = []; const requests: World['requests'] = []; const clock = { t: 1_000_000 };
  let getN = 0; let waits = 0;
  const deps: ChatAddDeps = {
    phoneCall: async (type, args) => {
      calls.push({ type, args });
      if (type === 'chat_add.ask') return typeof o.ask === 'function' ? o.ask() : (o.ask ?? ASK_OK);
      if (type === 'chat_add.answer') return o.answer ?? { id: 'y', ok: true, chat_state: 'ok' };
      return { id: 'z', ok: true };
    },
    fetch: async (url, init) => {
      const method = init?.method ?? 'GET';
      requests.push({ method, url, body: typeof init?.body === 'string' ? init.body : undefined, signal: init?.signal });
      if (method === 'POST') return o.post ?? json(201, { command_id: SERVER_ID, expires_at: 'x' });
      if (method === 'DELETE') return json(200, { deleted: true });
      const next = (o.gets ?? [])[getN++];
      if (next === 'throw') throw new Error('network');
      return next ?? json(200, { state: 'delivered', code: null, envelope: null });
    },
    wait: async (ms) => { waits += 1; clock.t += ms; o.onWait?.(waits); },
    now: () => clock.t,
    limits: o.waitMs !== undefined ? { waitMs: o.waitMs, pollMs: CHAT_ADD_POLL_MS } : undefined,
  };
  return { calls, requests, deps, clock };
}
const gets = (w: World) => w.requests.filter((r) => r.method === 'GET');
const types = (w: World) => w.calls.map((c) => c.type);

describe('chat add — the page carries the ask and the answer (story 5227 · goal 6)', () => {
  it('asks the shell, POSTs exactly what it sealed, waits, hands the answer over once and ends without a DELETE', async () => {
    const w = world({ gets: [json(200, { state: 'delivered', code: null, envelope: null }), json(200, { state: 'done', code: null, envelope: ANSWER })] });
    const out = await runChatAdd(SETUP, w.deps, new AbortController().signal);
    expect(out).toEqual({ kind: 'added' });
    expect(types(w)).toEqual(['chat_add.ask', 'chat_add.answer']); // (no `end`: the answer was handed over)
    expect(w.calls[0].args).toEqual({ setup_id: SETUP });
    expect(w.calls[1].args).toEqual({ setup_id: SETUP, command_id: 'pressKey12', envelope: ANSWER }); // exactly what the server gave
    const post = w.requests[0];
    expect(post.method).toBe('POST'); expect(post.url).toBe(`/api/desktop/computers/${SETUP}/chat-add`);
    expect(JSON.parse(post.body ?? '')).toEqual({ idempotency_key: 'pressKey12', phone_key_id: 'phonekey1', envelope: ENVELOPE });
    expect(gets(w)).toHaveLength(2);
    expect(w.requests.some((r) => r.method === 'DELETE')).toBe(false); // (reading deleted the row)
    expect(gets(w)[0].url).toBe(`/api/desktop/computers/${SETUP}/chat-add/${SERVER_ID}`);
  });

  it('reads NOTHING when it is not waiting: no look before the POST, none once the answer is taken', async () => {
    const w = world({ gets: [json(200, { state: 'done', code: null, envelope: ANSWER })] });
    await runChatAdd(SETUP, w.deps, new AbortController().signal);
    expect(w.requests.map((r) => r.method)).toEqual(['POST', 'GET']); // the POST comes first; exactly one look; nothing after the answer
    const refused = world({ ask: { id: 'x', ok: false, why: 'cancelled' } });
    expect(await runChatAdd(SETUP, refused.deps, new AbortController().signal)).toEqual({ kind: 'cancelled' });
    expect(refused.requests).toHaveLength(0); // the fingerprint was refused: nothing went to the server, nothing was looked for
  });

  it('the screen leaving while the POST is out: no look, the row the POST made is deleted, the shell drops its key', async () => {
    const ctl = new AbortController();
    const w = world({});
    const base = w.deps.fetch!;
    w.deps.fetch = async (url, init) => { const r = await base(url, init); if ((init?.method ?? 'GET') === 'POST') ctl.abort(); return r; };
    expect(await runChatAdd(SETUP, w.deps, ctl.signal)).toEqual({ kind: 'cancelled' });
    expect(w.requests.map((r) => `${r.method} ${r.url.endsWith(SERVER_ID) ? 'row' : 'computer'}`)).toEqual(['POST computer', 'DELETE row']);
    expect(types(w)).toEqual(['chat_add.ask', 'chat_add.end']);
  });

  it('a POST that never comes back ends by its own limit: a failure, the shell key dropped, no look — and the screen leaving meanwhile does not wait for it', async () => {
    for (const leave of [false, true]) {
      const ctl = new AbortController();
      const w = world({});
      w.deps.limits = { postMs: 30 };
      w.deps.fetch = (url, init) => { w.requests.push({ method: init?.method ?? 'GET', url, signal: init?.signal }); return new Promise<Response>((_res, rej) => { init?.signal?.addEventListener('abort', () => rej(new Error('aborted'))); }); };
      if (leave) setTimeout(() => ctl.abort(), 5);
      const out = await runChatAdd(SETUP, w.deps, ctl.signal);
      expect(out).toEqual({ kind: leave ? 'cancelled' : 'failed' });
      expect(types(w)).toEqual(['chat_add.ask', 'chat_add.end']);
      expect(w.requests.map((r) => r.method)).toEqual(['POST']); // no look, and no id to delete
    }
  });

  it('a POST whose headers came but whose body never ends is bounded too (the limit covers the whole post)', async () => {
    const w = world({}); w.deps.limits = { postMs: 30 };
    w.deps.fetch = async (url, init) => { w.requests.push({ method: init?.method ?? 'GET', url, signal: init?.signal }); return { ok: true, status: 201, json: () => new Promise(() => {}) } as unknown as Response; };
    expect(await runChatAdd(SETUP, w.deps, new AbortController().signal)).toEqual({ kind: 'failed' });
    expect(types(w)).toEqual(['chat_add.ask', 'chat_add.end']); expect(w.requests.map((r) => r.method)).toEqual(['POST']);
  });

  it('a look that comes back after the 120 seconds does not hand its answer to the shell', async () => {
    const w = world({ waitMs: 5000 });
    const base = w.deps.fetch!;
    w.deps.fetch = async (url, init) => { if ((init?.method ?? 'GET') === 'GET') { w.clock.t += 60_000; return json(200, { state: 'done', code: null, envelope: ANSWER }); } return base(url, init); };
    expect(await runChatAdd(SETUP, w.deps, new AbortController().signal)).toEqual({ kind: 'timed_out' });
    expect(types(w)).toEqual(['chat_add.ask', 'chat_add.end']);
  });

  it('every look carries the screen\'s signal (an abort ends a request in flight); the DELETE does not (it runs after the abort)', async () => {
    const ctl = new AbortController();
    const w = world({ gets: [json(200, { state: 'delivered', code: null, envelope: null }), json(200, { state: 'done', code: null, envelope: ANSWER })] });
    await runChatAdd(SETUP, w.deps, ctl.signal);
    for (const r of w.requests.filter((x) => x.method === 'GET')) expect(r.signal).toBe(ctl.signal);
    const left = new AbortController();
    const w2 = world({ onWait: () => left.abort() });
    await runChatAdd(SETUP, w2.deps, left.signal);
    const del = w2.requests.find((r) => r.method === 'DELETE');
    expect(del).toBeDefined(); expect(del?.signal ?? null).toBeNull();
  });

  it('a wait that crosses the 120 seconds is NOT followed by a look (the end is checked after the wait too)', async () => {
    const w = world({ waitMs: 3000 });
    w.deps.wait = async (ms) => { w.clock.t += ms + 5000; }; // (one slow wait jumps past the end)
    expect(await runChatAdd(SETUP, w.deps, new AbortController().signal)).toEqual({ kind: 'timed_out' });
    expect(gets(w)).toHaveLength(0);
    expect(w.requests.some((r) => r.method === 'DELETE')).toBe(true);
  });

  it('the screen leaving while a look is out does not hand a read answer to the shell (it says cancelled and drops the key)', async () => {
    const ctl = new AbortController();
    const w = world({});
    const base = w.deps.fetch!;
    w.deps.fetch = async (url, init) => {
      if ((init?.method ?? 'GET') === 'GET') { w.requests.push({ method: 'GET', url, signal: init?.signal }); ctl.abort(); return json(200, { state: 'done', code: null, envelope: ANSWER }); }
      return base(url, init);
    };
    expect(await runChatAdd(SETUP, w.deps, ctl.signal)).toEqual({ kind: 'cancelled' });
    expect(types(w)).toEqual(['chat_add.ask', 'chat_add.end']);
    expect(w.requests.some((r) => r.method === 'DELETE')).toBe(false); // (reading already deleted the row)
  });

  it('the screen leaving while the fingerprint window is open posts nothing, looks for nothing and tells the shell to drop its key', async () => {
    const ctl = new AbortController();
    const w = world({ ask: async () => { ctl.abort(); return ASK_OK; } });
    expect(await runChatAdd(SETUP, w.deps, ctl.signal)).toEqual({ kind: 'cancelled' });
    expect(w.requests).toHaveLength(0);
    expect(types(w)).toEqual(['chat_add.ask', 'chat_add.end']);
    expect(w.calls[1].args).toEqual({ setup_id: SETUP, command_id: 'pressKey12' });
  });

  it('leaving the screen during the wait stops the looks at once, deletes the server row and tells the shell to drop its key', async () => {
    const ctl = new AbortController();
    const w = world({ onWait: (n) => { if (n === 3) ctl.abort(); } });
    expect(await runChatAdd(SETUP, w.deps, ctl.signal)).toEqual({ kind: 'cancelled' });
    expect(gets(w)).toHaveLength(2); // the third wait was cut: no third look
    expect(w.requests.filter((r) => r.method === 'DELETE')).toHaveLength(1);
    expect(types(w)).toEqual(['chat_add.ask', 'chat_add.end']);
    const after = w.requests.length;
    await new Promise((r) => setTimeout(r, 5));
    expect(w.requests).toHaveLength(after); // nothing more goes out
  });

  it('gives up at the end of the 120 seconds counted from the POST: bounded looks, the row deleted, the key dropped', async () => {
    const w = world({});
    expect(await runChatAdd(SETUP, w.deps, new AbortController().signal)).toEqual({ kind: 'timed_out' });
    expect(gets(w).length).toBeLessThanOrEqual(Math.ceil(CHAT_ADD_WAIT_MS / CHAT_ADD_POLL_MS));
    expect(gets(w).length).toBeGreaterThan(1);
    expect(w.requests.filter((r) => r.method === 'DELETE')).toHaveLength(1);
    expect(types(w)).toEqual(['chat_add.ask', 'chat_add.end']);
  });

  it('a look that fails (429 · 5xx · no network) is not an end; a 404 is (the row is gone — nothing to delete)', async () => {
    const w = world({ gets: [json(429, {}), 'throw', json(503, {}), json(200, { state: 'done', code: null, envelope: ANSWER })] });
    expect(await runChatAdd(SETUP, w.deps, new AbortController().signal)).toEqual({ kind: 'added' });
    expect(gets(w)).toHaveLength(4);
    const gone = world({ gets: [json(404, { error: { code: 'chat_add_ask_not_found' } })] });
    expect(await runChatAdd(SETUP, gone.deps, new AbortController().signal)).toEqual({ kind: 'timed_out' });
    expect(gone.requests.some((r) => r.method === 'DELETE')).toBe(false);
    expect(types(gone)).toEqual(['chat_add.ask', 'chat_add.end']);
  });

  it.each([
    ['presence_declined', 'declined'], ['presence_unavailable', 'mac_unavailable'], ['lid_closed', 'mac_unavailable'], ['no_touch_id', 'mac_unavailable'],
    ['pins_full', 'full'], ['out_of_time', 'timed_out'], ['no_invitation', 'failed'], ['other', 'failed'], ['a_word_nobody_knows', 'failed'],
  ])('the computer says %s → %s', async (state, kind) => {
    const w = world({ gets: [json(200, { state: 'done', code: null, envelope: ANSWER })], answer: { id: 'y', ok: true, chat_state: state } });
    expect(await runChatAdd(SETUP, w.deps, new AbortController().signal)).toEqual({ kind });
  });

  it('an answer the shell would not take (not this ask · unreadable) is a failure and nothing is said twice', async () => {
    const w = world({ gets: [json(200, { state: 'done', code: null, envelope: ANSWER })], answer: { id: 'y', ok: false, why: 'answer_not_for_this_request' } });
    expect(await runChatAdd(SETUP, w.deps, new AbortController().signal)).toEqual({ kind: 'failed' });
    expect(types(w)).toEqual(['chat_add.ask', 'chat_add.answer']);
    expect(gets(w)).toHaveLength(1);
  });

  it('a computer that ends the command without an answer is its closed word, and the shell drops the key', async () => {
    const w = world({ gets: [json(200, { state: 'rejected', code: 'chat_busy', envelope: null })] });
    expect(await runChatAdd(SETUP, w.deps, new AbortController().signal)).toEqual({ kind: 'busy' });
    expect(types(w)).toEqual(['chat_add.ask', 'chat_add.end']);
    const other = world({ gets: [json(200, { state: 'failed', code: 'whatever', envelope: null })] });
    expect(await runChatAdd(SETUP, other.deps, new AbortController().signal)).toEqual({ kind: 'failed' });
  });

  it.each([
    [json(409, { error: { code: 'device_unreachable' } }), 'unreachable'],
    [json(409, { error: { code: 'phone_not_paired' } }), 'not_supported'],
    [json(429, {}), 'busy'], [json(401, {}), 'signed_out'], [json(404, {}), 'not_supported'], [json(500, {}), 'failed'],
  ])('a refused POST (%#) ends it as %s with no look and the key dropped', async (post, kind) => {
    const w = world({ post });
    expect(await runChatAdd(SETUP, w.deps, new AbortController().signal)).toEqual({ kind });
    expect(w.requests.map((r) => r.method)).toEqual(['POST']);
    expect(types(w)).toEqual(['chat_add.ask', 'chat_add.end']);
  });

  it.each([
    ['cancelled', 'cancelled'], ['biometric_required', 'cancelled'], ['busy', 'busy'], ['host_not_pinned', 'not_supported'], ['host_not_sealing', 'not_supported'], ['not_supported', 'not_supported'],
    ['not_phone_app', 'not_supported'], ['vault_unavailable', 'failed'], ['sign_failed', 'failed'],
  ])('the shell refuses the ask (%s) → %s: nothing goes to the server', async (why, kind) => {
    const w = world({ ask: { id: 'x', ok: false, why } });
    expect(await runChatAdd(SETUP, w.deps, new AbortController().signal)).toEqual({ kind });
    expect(w.requests).toHaveLength(0);
    expect(types(w)).toEqual(['chat_add.ask']); // (no key was made: nothing to end)
  });

  it('an ask answer without its press key, envelope or phone key is a failure that posts nothing', async () => {
    for (const bad of [{ id: 'x', ok: true, envelope: ENVELOPE, phone_key_id: 'k' }, { id: 'x', ok: true, command_id: 'p', phone_key_id: 'k' }, { id: 'x', ok: true, command_id: 'p', envelope: ENVELOPE }] as PhoneAnswer[]) {
      const w = world({ ask: bad });
      expect(await runChatAdd(SETUP, w.deps, new AbortController().signal)).toEqual({ kind: 'failed' });
      expect(w.requests).toHaveLength(0);
    }
  });

  it('chat_add.status: a state the page knows, else nothing is offered', async () => {
    const say = (a: PhoneAnswer) => chatAddStatus(async () => a, SETUP);
    expect(await say({ id: 'x', ok: true, state: 'can_add' })).toBe('can_add');
    expect(await say({ id: 'x', ok: true, state: 'has_chat' })).toBe('has_chat');
    expect(await say({ id: 'x', ok: true, state: 'surprise' })).toBeNull();
    expect(await say({ id: 'x', ok: false, code: 'not_phone_app' })).toBeNull();
  });
});

describe('contracts/chat-add-bridge.json — the web holds the mobile repository\'s file byte for byte', () => {
  const file = join(__dirname, '..', '..', '..', '..', 'contracts', 'chat-add-bridge.json');
  const bytes = readFileSync(file);
  const contract = JSON.parse(bytes.toString('utf8')) as { version: number; calls: Record<string, unknown>; limits: { wait_ms: number; poll_ms: number }; chat_state: Record<string, string>; ask_why: string[] };
  it('has exactly the four calls the page makes and the limits it keeps', () => {
    expect(Object.keys(contract.calls)).toEqual(['chat_add.status', 'chat_add.ask', 'chat_add.answer', 'chat_add.end']);
    expect(contract.limits).toEqual({ wait_ms: CHAT_ADD_WAIT_MS, poll_ms: CHAT_ADD_POLL_MS });
    const src = readFileSync(join(__dirname, 'phone-chat-add.ts'), 'utf8');
    for (const name of Object.keys(contract.calls)) expect(src).toContain(`'${name}'`);
  });
  it('every chat_state word the contract names is read here (the page maps each; an unknown one is a failure)', async () => {
    for (const state of Object.keys(contract.chat_state)) {
      const w = world({ gets: [json(200, { state: 'done', code: null, envelope: ANSWER })], answer: { id: 'y', ok: true, chat_state: state } });
      const out = await runChatAdd(SETUP, w.deps, new AbortController().signal);
      expect(out.kind).not.toBe('cancelled');
    }
  });
  it('is the same bytes as the mobile repository committed (sha256 pin)', () => {
    expect(createHash('sha256').update(bytes).digest('hex')).toBe('0b99d7edd7946dcc2247792bee20add2ab63602f005552f390a98ec812ee3ec7');
  });
});
