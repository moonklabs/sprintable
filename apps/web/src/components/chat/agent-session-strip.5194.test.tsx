// @vitest-environment jsdom
//
// story 5194 — inside the phone app, an agent that waits on a person's permission says «결재함에서 답할 수 있어요» only where an answer can be given there:
// the server has a request row for this person, or the phone itself holds a live card of this session (`arrival.state` → yes). «no» says «cannot answer here» —
// but never in the first seconds (the state reaches the server before the card reaches the phone); «unsure» (an older app · a list not settled) keeps today's line.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import enMessages from '../../../messages/en.json';
import { PhoneBridgeClaim } from '@/components/providers/phone-bridge-claim';
import { __resetDirectKeepForTest } from '@/lib/phone-direct-keep';

const AGENT = '22222222-3333-4444-8555-666666666666';
const CONV = '33333333-4444-4555-8666-777777777777';

const fetchWithAuth = vi.fn();
// story 4978 (C1b-phone): the provider's record key handoff watch is a stand-in here (it would ask the shell and the server on its own — its file tests it)
vi.mock('@/lib/phone-handoff-watch', () => ({ startHandoffWatch: () => undefined, stopHandoffWatch: () => undefined, ON_OPEN_MS: 60_000, AFTER_PAIRING_MS: 600_000 }));
vi.mock('@/lib/db/client', () => ({ fetchWithAuth: (...args: unknown[]) => fetchWithAuth(...args) }));
vi.mock('@/hooks/use-flat-href', () => ({ useFlatHref: () => (p: string) => p }));
vi.mock('next/link', () => ({ default: ({ href, children, ...rest }: { href: string; children: unknown }) => <a href={href} {...rest}>{children as never}</a> }));
vi.mock('@/hooks/use-sse-notifications', () => ({ useSseNotifications: () => {} }));
let phone = true;
const phoneCall = vi.fn();
vi.mock('@/lib/phone-bridge', () => ({
  isPhoneApp: () => phone,
  phoneCall: (...a: unknown[]) => phoneCall(...a),
  claimPhoneBridge: () => {},
  subscribePhoneApp: () => () => {},
}));
let remoteOffNow: { owner: boolean; names: { owners: string; hasOwners: 'yes' | 'no' }; connectedSetups: number } | null = null; // story 4994: the org's «remote control off» (null = on · not known)
vi.mock('@/components/desktop/remote-off', async (orig) => ({ ...(await orig<typeof import('@/components/desktop/remote-off')>()), useRemoteOff: () => remoteOffNow }));
const { AgentSessionStrip, CARD_GRACE_MS, CARD_ASK_EVERY_MS } = await import('./agent-session-strip');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const res = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status });
let sessionView: Record<string, unknown>;
/** the BFF: the session read · the command post · its polls (in order, the last repeats) · a message post */
function server(post: Response, polls: Response[] = [], message = res(201, { data: { id: 'm-1' } })) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  let i = 0;
  fetchWithAuth.mockImplementation(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url.endsWith('/desktop-session')) return res(200, sessionView);
    if (url.endsWith('/desktop-commands') && init?.method === 'POST') return post.clone();
    if (url.includes('/desktop-commands/')) return polls[Math.min(i++, polls.length - 1)]!.clone();
    if (url.endsWith('/messages') && init?.method === 'POST') return message.clone();
    throw new Error(`unexpected ${url}`);
  });
  return calls;
}

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  window.localStorage?.clear(); // drafts (useFieldDraft) do not leak between cases
  phone = true;
  remoteOffNow = null;
  phoneCall.mockReset();
  fetchWithAuth.mockReset();
  sessionView = { device_name: 'SYJ-MacBook-Pro', state: 'working', remote_control: true, can_command: true, pending_permission_request_id: null, instruct_now: true };
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => { root.unmount(); }); __resetDirectKeepForTest(); /* (the direct road's keeper is one per computer for the page's life: a test's screen must not leave it — or its timers — for the next; reset while the fake timers are still the ones it used) */ vi.useRealTimers(); container.remove(); document.body.innerHTML = ''; });

async function settle(n = 6) { for (let i = 0; i < n; i++) await act(async () => { await Promise.resolve(); }); }
async function render(locale: 'ko' | 'en' = 'ko', onRecordsOpener?: (open: (() => void) | null) => void) {
  await act(async () => {
    root.render(
      <PhoneBridgeClaim><NextIntlClientProvider locale={locale} messages={locale === 'ko' ? koMessages : enMessages} timeZone="Asia/Seoul">
        <AgentSessionStrip agentId={AGENT} conversationId={CONV} onRecordsOpener={onRecordsOpener} />
      </NextIntlClientProvider></PhoneBridgeClaim>,
    );
  });
  await settle();
}
// (rig above: as agent-session-strip.phone.test.tsx)
const ko = koMessages.chats.agentSession;
const enMessagesAgent = enMessages.chats.agentSession;

const SESSION = 'sess-5194';
const REREAD_MS = 30_000; // (the strip's own re-read of the session: agent-session-strip.tsx)
const line = () => container.querySelector('[data-testid="agent-session-line"]');
const text = () => line()?.textContent ?? null;
/** the phone's answer to `arrival.state` (changed by the test); every other bridge call is refused as an older app would */
let arrival: 'yes' | 'no' | 'unsure' | 'refused' | 'throws' | 'throws-now' | 'pending' | 'manual' = 'no';
const manual: Array<(v: unknown) => void> = []; // answers the test settles by hand (out of order)
const asked = () => phoneCall.mock.calls.filter((c) => c[0] === 'arrival.state');
function bridge() {
  phoneCall.mockImplementation((type: string) => {
    if (arrival === 'throws-now' && type === 'arrival.state') throw new Error('bridge down at once'); // a call that throws before it returns a promise
    return answer(type);
  });
}
async function answer(type: string): Promise<unknown> {
    if (type !== 'arrival.state') return { ok: false, code: 'bad_request' };
    if (arrival === 'refused') return { ok: false, code: 'bad_request' };
    if (arrival === 'throws') throw new Error('bridge down');
    if (arrival === 'pending') return new Promise(() => undefined); // never answers
    if (arrival === 'manual') return new Promise((resolve) => { manual.push(resolve); });
    return { ok: true, card: arrival };
}
const waiting = (over: Record<string, unknown> = {}) => { sessionView = { ...sessionView, state: 'waiting_permission', session_key: SESSION, pending_permission_request_id: null, ...over }; };
const tick = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); await settle(); };

describe('[5194] the permission-wait line inside the phone app', () => {
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: false }); arrival = 'no'; manual.length = 0; bridge(); server(res(201, {})); });
  afterEach(() => { vi.useRealTimers(); });

  it('the phone holds a live card of this session (the QR road: no server row) → today\'s promise, a link', async () => {
    arrival = 'yes'; waiting();
    await render();
    expect(text()).toBe(ko.line.inboxPhone);
    expect(line()?.tagName).toBe('A');
    expect(asked()[0]![1]).toEqual({ session_key: SESSION });
  });

  it('a server row for this person → the promise, and the phone is not even asked', async () => {
    arrival = 'no'; waiting({ pending_permission_request_id: 'p-1' });
    await render(); await tick(20_000);
    expect(text()).toBe(ko.line.inboxPhone);
    expect(asked().length).toBe(0);
  });

  it('no row · no card: «checking» first — the warning is NOT drawn in the grace (the state comes before the card) — then the plain line, no link, no promise', async () => {
    arrival = 'no'; waiting();
    await render();
    expect(text()).toBe(ko.line.inboxChecking);
    await tick(CARD_GRACE_MS - 1_000);
    expect(text(), 'still checking a second before the grace ends').toBe(ko.line.inboxChecking);
    await tick(2_000);
    expect(text()).toBe(ko.line.notPairedPhone);
    expect(line()?.tagName, 'no link: nothing to open').toBe('P');
    expect(text()).not.toContain(ko.line.inboxPhone);
    expect(ko.line.notPairedPhone).toContain('[폰 페어링]'); // the app\'s own button name
  });

  it('the order the PO pinned: the state is first, the card arrives inside the grace → never the warning, the promise appears', async () => {
    arrival = 'no'; waiting();
    const seen: Array<string | null> = [];
    await render(); seen.push(text());
    await tick(CARD_ASK_EVERY_MS); seen.push(text());
    arrival = 'yes';                                  // the card reaches the phone at its next poll
    await tick(CARD_ASK_EVERY_MS); seen.push(text());
    await tick(CARD_GRACE_MS); seen.push(text());     // well past the grace
    expect(seen).toEqual([ko.line.inboxChecking, ko.line.inboxChecking, ko.line.inboxPhone, ko.line.inboxPhone]);
    expect(seen).not.toContain(ko.line.notPairedPhone);
  });

  it('after the warning, a card that arrives turns it back into the promise (it is asked again)', async () => {
    arrival = 'no'; waiting();
    await render(); await tick(CARD_GRACE_MS + 1_000);
    expect(text()).toBe(ko.line.notPairedPhone);
    arrival = 'yes'; await tick(CARD_ASK_EVERY_MS);
    expect(text()).toBe(ko.line.inboxPhone);
  });

  it('the numbers are the PO\'s: 15 s of grace, asked again every 4 s', () => {
    expect(CARD_GRACE_MS).toBe(15_000);
    expect(CARD_ASK_EVERY_MS).toBe(4_000);
  });

  it('the same session waits AGAIN: the old «no» and the old grace are not carried into the new spell', async () => {
    arrival = 'no'; waiting();
    await render(); await tick(CARD_GRACE_MS + 1_000);
    expect(text()).toBe(ko.line.notPairedPhone);
    sessionView = { ...sessionView, state: 'working' };
    await tick(REREAD_MS); // the strip reads the session again: no longer waiting
    expect(text()).not.toBe(ko.line.notPairedPhone);
    arrival = 'pending'; waiting(); // waits again, same session key; the phone has not answered yet
    await tick(REREAD_MS);
    expect(text(), 'the new spell starts at «checking», not at the old warning').toBe(ko.line.inboxChecking);
  });

  it('answers that come out of order: a slow earlier «no» never overwrites a later «yes»', async () => {
    arrival = 'manual'; waiting();
    await render(); // ask 1 is out
    await tick(CARD_ASK_EVERY_MS); // ask 2 is out
    expect(manual.length).toBe(2);
    await act(async () => { manual[1]!({ ok: true, card: 'yes' }); }); await settle();
    expect(text()).toBe(ko.line.inboxPhone);
    await act(async () => { manual[0]!({ ok: true, card: 'no' }); }); await settle();
    await tick(CARD_GRACE_MS);
    expect(text(), 'the older «no» is dropped').toBe(ko.line.inboxPhone);
  });

  it('«unsure» (a list not settled) and an older app (the call refused) and a throwing bridge keep today\'s promise — a warning is never made of «I do not know»', async () => {
    for (const a of ['unsure', 'refused', 'throws', 'throws-now'] as const) {
      await act(async () => { root.unmount(); }); root = createRoot(container);
      arrival = a; waiting();
      await render(); await tick(CARD_GRACE_MS + 5_000);
      expect(text(), a).toBe(ko.line.inboxPhone);
    }
  });

  it('the first answer is not in yet → «checking» (never the promise, never the warning)', async () => {
    arrival = 'pending'; waiting();
    await render(); await tick(CARD_GRACE_MS + 5_000);
    expect(text()).toBe(ko.line.inboxChecking);
  });

  it('no session key in the view (an older server) → today\'s promise, nothing asked', async () => {
    arrival = 'no'; waiting({ session_key: null });
    await render(); await tick(20_000);
    expect(text()).toBe(ko.line.inboxPhone);
    expect(asked().length).toBe(0);
  });

  it('a browser (not the phone app): the web\'s own line, nothing asked', async () => {
    phone = false; arrival = 'no'; waiting();
    await render(); await tick(20_000);
    expect(text()).toBe(ko.line.inbox);
    expect(asked().length).toBe(0);
  });

  it('an agent that does not wait for a permission: the phone is never asked', async () => {
    arrival = 'no'; sessionView = { ...sessionView, state: 'working', session_key: SESSION };
    await render(); await tick(20_000);
    expect(asked().length).toBe(0);
  });

  it('English: both new lines exist', async () => {
    arrival = 'no'; waiting();
    await render('en');
    expect(text()).toBe(enMessagesAgent.line.inboxChecking);
    await tick(CARD_GRACE_MS + 1_000);
    expect(text()).toBe(enMessagesAgent.line.notPairedPhone);
    expect(enMessagesAgent.line.notPairedPhone).toContain('[Pair phone]');
  });

  it('the terminal-only question keeps its own line (no ask, no promise) — as before', async () => {
    arrival = 'no'; waiting({ pending_permission_request_id: 'p-1', ask_terminal_only: true });
    await render(); await tick(20_000);
    expect(text()).toBe(koMessages.agentPermissions.line.terminalOnly);
    expect(asked().length).toBe(0);
  });
});
