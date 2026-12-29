'use client';

// story 5236 (P3 · the keys of one agent on a CONNECTED computer) — the card inside the one agent's screen: the keys that are alive (a prefix and dates), «make a new key» and «end» one key.
// The three requests are rows of the allow table (contracts/wp-gateway-allow-v1.json: `GET · POST /api/agents/{id}/api-key`, `DELETE /api/agents/{id}/api-key/{keyId}`); the SERVER decides who may (a connection the owner
// made himself, owner/admin, an agent inside the pairing) and answers a refusal in a word — this screen only says the word in people's language.
// A make and an end are two rounds (services/gateway_agent_keys.py): round 1 = the same request without `request_handle` → 403 `secret_op_needs_approval` with a handle and a 4-digit number (no secret, no argument echoed);
// the owner's PHONE shows the whole request and the number; round 2 = the same body + the handle, asked again every KEY_POLL_MS until the phone said yes (the server answers `secret_op_not_authorized` until then).
// The plaintext key: it lives in ONE place — the state of the dialog that shows it — and nowhere else (no store · no console · no address · no error report). Closing the dialog, leaving the agent, or the window going away
// erases it, and what was copied is wiped from the clipboard 60 s after the copy (or at once when the dialog closes).
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Banner } from '@/components/ds/banner';
import { Button } from '@/components/ds/button';
import { Checkbox } from '@/components/ds/checkbox';
import { ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ds/dialog';
import { Input } from '@/components/ds/input';
import { NativeSelect } from '@/components/ds/select';
import { copyTextSafely } from '@/lib/clipboard';
import { probeClipDoor, type ClipDoor } from './clip-door';
import { fetchWithAuth } from '@/lib/db/client';
import { TEMP_TOOLSET_CATALOG } from '@/lib/toolset-catalog';
import { readLater } from './carried-fetch';
import { LLMS_URL } from '@/lib/llms-url';

/** how often «has the phone said yes?» is asked: 6 s = at most 10 a minute, a part of the road's own 60 a minute (story 5268) — a «later» answer's own time is followed when it is longer */
export const KEY_POLL_MS = 6_000;
/** the phone has 60 s to say yes (the server's REQUEST_OPEN_S); asking goes on a little longer than that and then stops */
export const KEY_ASK_WINDOW_MS = 65_000;
/** what was copied is wiped this long after the copy */
export const KEY_CLIPBOARD_CLEAR_MS = 60_000;
/** the create answer's body must arrive within this long once its headers did */
const BODY_WITHIN_MS = 20_000;
type Held = { text: string; timer: ReturnType<typeof setTimeout>; retried: boolean };
const CLIPBOARD_RETRY_MS = 5_000;
const CLIPBOARD_WITHIN_MS = 2_000; // a write (or the app's answer to a wipe) that gives no answer in this long is given up on for the moment

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HANDLE = /^[0-9a-zA-Z_-]{8,128}$/;
const CODE4 = /^\d{4}$/;
const EXPIRY_DAYS = { '30d': 30, '90d': 90, '180d': 180, '365d': 365 } as const;
type ExpiryChoice = keyof typeof EXPIRY_DAYS;

/** the groups a key may be given on a connected computer: every ordinary group (`core` is always in, the dangerous `admin` group is not offered here) */
const GROUPS = TEMP_TOOLSET_CATALOG.groups.filter((g) => !g.is_core && !g.is_destructive).map((g) => g.key);

export interface KeyRow { id: string; key_prefix: string; created_at: string | null; expires_at: string | null; revoked_at: string | null }

/** one entry of the list answer, or null when it is not a key the card can draw (prefix and dates only: the answer never holds a value) */
export function asKey(x: unknown): KeyRow | null {
  if (typeof x !== 'object' || x === null) return null;
  const r = x as Record<string, unknown>;
  if (typeof r.id !== 'string' || !UUID.test(r.id) || typeof r.key_prefix !== 'string') return null;
  const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
  return { id: r.id, key_prefix: r.key_prefix, created_at: text(r.created_at), expires_at: text(r.expires_at), revoked_at: text(r.revoked_at) };
}

/** the words the key rules answer with (`secret_op_*`, and the gateway's own). The server answers round 1 with the word as `error.code` (a structured detail), but every OTHER refusal of these rules is a plain string detail, which the server's
 *  envelope wraps as `{ code: 'FORBIDDEN' | 'RATE_LIMITED' …, message: <the word> }` — the first real walk (second computer · phone · own server) met exactly that: round 2's «no yes yet» came as code FORBIDDEN and the screen took it for a plain refusal. */
const RULE_WORD = /^(?:secret_op_[a-z_]{1,40}|gateway_route_not_allowed)$/;
/** the word of a refusal: `error.code` when it is one of the rules' words, else `error.message` when that is, else `error.code` as it is — never the body */
async function wordOf(res: Response): Promise<{ code: string; handle: string | null; number: string | null }> {
  try {
    const e = ((await res.json()) as { error?: { code?: unknown; message?: unknown; request_handle?: unknown; confirm_code?: unknown } }).error;
    return {
      code: typeof e?.code === 'string' && RULE_WORD.test(e.code) ? e.code : typeof e?.message === 'string' && RULE_WORD.test(e.message) ? e.message : typeof e?.code === 'string' ? e.code : '',
      handle: typeof e?.request_handle === 'string' && HANDLE.test(e.request_handle) ? e.request_handle : null,
      number: typeof e?.confirm_code === 'string' && CODE4.test(e.confirm_code) ? e.confirm_code : null,
    };
  } catch { return { code: '', handle: null, number: null }; }
}

/** waits for `p`, but gives it up (rejects) the moment the job is aborted: `fetchWithAuth` stops forwarding an abort once the headers are in, so a body that never ends must not hold the job */
function raced<T>(signal: AbortSignal, p: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) { reject(new Error('aborted')); return; }
    const on = (): void => reject(new Error('aborted'));
    signal.addEventListener('abort', on, { once: true });
    p.then((v) => { signal.removeEventListener('abort', on); resolve(v); }, (e: unknown) => { signal.removeEventListener('abort', on); reject(e); });
  });
}

/** gives `p` at most `ms` (rejects after that) — for answers nobody else will bound: a clipboard that never answers, a refresh that never settles */
function within<T>(ms: number, p: Promise<T>): Promise<T> {
  let id: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<never>((_, no) => { id = setTimeout(() => no(new Error('timeout')), ms); })]).finally(() => clearTimeout(id));
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(); return; }
    const done = (): void => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

type Outcome =
  | { kind: 'done'; res: Response }
  | { kind: 'refused'; code: string }
  /** asked no more: the person closed it, the window was hidden or left. `inFlight` = it was stopped while a try WITH the handle was out or its answer was being read, so the work may have been done without this screen knowing */
  | { kind: 'stopped'; inFlight: boolean }
  /** the phone did not say yes in time (or said no); `maybeDone` = an answer was lost on the way, so the work may have been done without this screen knowing */
  | { kind: 'unanswered'; maybeDone: boolean };

/** `body` is built for each asking: the handle goes INTO the body of a make (a DELETE has no body and carries it in the address) */
export interface Spec { method: 'POST' | 'DELETE'; url: (handle: string | null) => string; body?: (handle: string | null) => string }

/** the two rounds of one make / end. `onNumber` is told the 4-digit number the phone shows. Everything it asks is asked once at a time and never faster than KEY_POLL_MS. */
export async function askWithPhone(spec: Spec, signal: AbortSignal, onNumber: (n: string) => void): Promise<Outcome> {
  const send = (handle: string | null): Promise<Response> => fetchWithAuth(spec.url(handle), {
    method: spec.method, signal, ...(spec.body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: spec.body(handle) }),
  });
  let first: Response;
  try { first = await raced(signal, send(null)); } catch { return signal.aborted ? { kind: 'stopped', inFlight: false } : { kind: 'refused', code: 'unsent' }; }
  if (first.ok) return { kind: 'done', res: first };
  let said: Awaited<ReturnType<typeof wordOf>>;
  try { said = await raced(signal, wordOf(first)); } catch { return { kind: 'stopped', inFlight: false }; }
  if (first.status !== 403 || said.code !== 'secret_op_needs_approval' || said.handle === null || said.number === null) return { kind: 'refused', code: said.code || String(first.status) };
  onNumber(said.number);
  const began = Date.now();
  let maybeDone = false;
  let wait = KEY_POLL_MS;
  for (;;) {
    await pause(wait, signal);
    if (signal.aborted) return { kind: 'stopped', inFlight: maybeDone }; // (an earlier try whose answer was lost may have done the work)
    if (Date.now() - began > KEY_ASK_WINDOW_MS) return { kind: 'unanswered', maybeDone };
    wait = KEY_POLL_MS;
    let res: Response;
    try { res = await raced(signal, send(said.handle)); } catch {
      if (signal.aborted) return { kind: 'stopped', inFlight: true };
      maybeDone = true; // (no answer: the other side MAY have done it)
      continue;
    }
    if (res.ok) return { kind: 'done', res };
    if (res.status === 503) {
      maybeDone = true;
      try { const later = await raced(signal, readLater(res)); if (later.later && later.ms !== null) wait = Math.max(KEY_POLL_MS, later.ms); } catch { return { kind: 'stopped', inFlight: true }; }
      continue;
    }
    let word: Awaited<ReturnType<typeof wordOf>>;
    try { word = await raced(signal, wordOf(res)); } catch { return { kind: 'stopped', inFlight: true }; }
    if (res.status === 403 && word.code === 'secret_op_not_authorized') continue; // (no yes yet — or no for good: the window below ends it)
    return { kind: 'refused', code: word.code || String(res.status) };
  }
}

/** which of the person's words a refusal is told in: «the phone did not say yes» is the case that is not an error of the screen */
function refusalKind(code: string): 'notAllowed' | 'tooMany' | 'noAgent' | 'failed' {
  if (code === 'secret_op_forbidden' || code === 'gateway_route_not_allowed') return 'notAllowed';
  if (code === 'secret_op_rate_limited') return 'tooMany';
  if (code === '404') return 'noAgent';
  return 'failed';
}

type Notice = { tone: 'failed' | 'note'; text: string };
type Waiting = { what: 'make' | 'end'; number: string | null };
/** the plaintext — exists only as the state of the dialog that shows it */
interface Shown { apiKey: string; mcp: string | null }

export function PairedAgentKeys({ agentId, agentName }: { agentId: string; agentName: string }) {
  const t = useTranslations('chats');
  const ts = useTranslations('settings');
  const ta = useTranslations('agents');
  const tc = useTranslations('common');
  const scopeId = useId();
  const expiryId = useId();
  const dialogTitleId = useId();
  const [keys, setKeys] = useState<{ state: 'loading' } | { state: 'failed' } | { state: 'forbidden' } | { state: 'ready'; value: KeyRow[] }>({ state: 'loading' });
  const [scope, setScope] = useState<string[]>(GROUPS);
  const [expiry, setExpiry] = useState<ExpiryChoice>('90d');
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [endTarget, setEndTarget] = useState<KeyRow | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [copied, setCopied] = useState(false);
  const [clipDoor, setClipDoor] = useState<ClipDoor | null>(null); // the app's door to the clipboard's wipe — null while it is not known to be there: nothing is wiped and nothing is promised
  const doorKnown = useRef<Promise<ClipDoor | null> | null>(null); // the ONE question «does the app have the door?» — a wipe that comes before the answer waits for it (it is never dropped for a door that is not known yet)
  const [now, setNow] = useState(() => Date.now()); // «now» for the one question «has this key run out?» — moved by a timer to the next expiry, so a key that runs out while the card is open leaves the list
  const alive = useRef(true);
  const op = useRef<AbortController | null>(null);
  const readSeq = useRef(0);
  const held = useRef<Set<Held>>(new Set()); // one entry per copy this card made and not yet wiped — a copy never takes another copy's place
  const hidden = useRef(false); // the asking was stopped because the window was hidden
  const copySeq = useRef(0); // one number per copy press: only the LAST copy may tell the person that it failed
  const shownGen = useRef(0); // one number per dialog: a copy that finishes after its dialog was closed wipes at once

  /** wipes ONE copy through the app's door: the app clears the clipboard only when it holds exactly this text (what the person copied meanwhile is left alone); no door = nothing is wiped. An app that gives no answer is asked once more later */
  const wipeHeld = useCallback(async (h: Held): Promise<void> => {
    clearTimeout(h.timer); held.current.delete(h);
    const door = await (doorKnown.current ?? Promise.resolve(null));
    if (door === null) return;
    try { await within(CLIPBOARD_WITHIN_MS, door.wipeIfSame(h.text)); } catch {
      if (!h.retried) { h.retried = true; setTimeout(() => { void wipeHeld(h); }, CLIPBOARD_RETRY_MS); } // (an app that does not answer is all that is left to say; at most one retry per copy, ONE timer of 5 s that also runs after the card is gone — it is what takes the key off the clipboard then; the 60 s are a reduction, not a promise)
    }
  }, []);
  const wipeAll = useCallback(async (): Promise<void> => { await Promise.all([...held.current].map((h) => wipeHeld(h))); }, [wipeHeld]);

  const read = useCallback(async () => {
    const seq = ++readSeq.current;
    try {
      const res = await within(BODY_WITHIN_MS, fetchWithAuth(`/api/agents/${agentId}/api-key`)); // (a refresh that never settles is a failed read too)
      if (!res.ok) {
        let wt: ReturnType<typeof setTimeout> | undefined;
        const word = await Promise.race([wordOf(res), new Promise<never>((_, no) => { wt = setTimeout(() => no(new Error('body')), BODY_WITHIN_MS); })]).finally(() => clearTimeout(wt)); // (a refusal whose body never ends is a failed read too)
        if (seq !== readSeq.current || !alive.current) return;
        setKeys(res.status === 403 && (word.code === 'secret_op_forbidden' || word.code === 'gateway_route_not_allowed') ? { state: 'forbidden' } : { state: 'failed' });
        return;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const list = ((await Promise.race([res.json(), new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error('body')), BODY_WITHIN_MS); })]).finally(() => clearTimeout(timer))) as { data?: unknown }).data; // (a list whose body never ends is a failed read with its [다시 시도], not a card that loads for ever)
      if (!Array.isArray(list)) throw new Error('shape');
      if (seq !== readSeq.current || !alive.current) return;
      setNow(Date.now());
      setKeys({ state: 'ready', value: list.map(asKey).filter((k): k is KeyRow => k !== null && k.revoked_at === null) });
    } catch { if (seq === readSeq.current && alive.current) setKeys({ state: 'failed' }); }
  }, [agentId]);
  useEffect(() => { void read(); }, [read]);
  useEffect(() => { let on = true; const asked = probeClipDoor(); doorKnown.current = asked; void asked.then((d) => { if (on) setClipDoor(d); }); return () => { on = false; }; }, []);

  useEffect(() => {
    if (keys.state !== 'ready') return undefined;
    const next = Math.min(...keys.value.map((k) => (k.expires_at === null ? Infinity : Date.parse(k.expires_at))).filter((x) => Number.isFinite(x) && x > now));
    if (!Number.isFinite(next)) return undefined;
    const id = setTimeout(() => setNow(Date.now()), Math.min(next - now + 1_000, 2_000_000_000));
    return () => clearTimeout(id);
  }, [keys, now]);

  // leaving (another agent · the window going away): nothing in flight is kept, the plaintext and what was copied go
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; op.current?.abort(); void wipeAll(); };
  }, [wipeAll]);

  // a window that is hidden stops asking at once
  useEffect(() => {
    if (waiting === null) return undefined;
    const onChange = (): void => { if (document.visibilityState === 'hidden') { hidden.current = true; op.current?.abort(); } };
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, [waiting]);

  const run = useCallback(async (what: 'make' | 'end', spec: Spec) => {
    op.current?.abort();
    const ctl = new AbortController(); op.current = ctl; hidden.current = false;
    setNotice(null); setWaiting({ what, number: null });
    let out: Outcome;
    try { out = await askWithPhone(spec, ctl.signal, (n) => { if (alive.current && op.current === ctl && !ctl.signal.aborted) setWaiting({ what, number: n }); }); } catch { out = { kind: 'refused', code: 'unsent' }; }
    if (!alive.current || op.current !== ctl) return;
    if (out.kind === 'done' && what === 'make') {
      // (the card stays busy until the key's body is read: a second make cannot start under this one, and an answer that comes after the person stopped is dropped)
      let got: { apiKey: string; mcp: string | null } | null = null;
      try {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const body = await Promise.race([raced(ctl.signal, out.res.json()), new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error('body')), BODY_WITHIN_MS); })]).finally(() => clearTimeout(timer)) as { data?: { api_key?: unknown; mcp_config?: unknown } };
        const mcp = body.data?.mcp_config;
        if (typeof body.data?.api_key === 'string' && body.data.api_key) got = { apiKey: body.data.api_key, mcp: mcp == null ? null : typeof mcp === 'string' ? mcp : JSON.stringify(mcp, null, 2) };
      } catch { got = null; }
      if (!alive.current || op.current !== ctl) return;
      op.current = null; setWaiting(null);
      void read();
      if (got === null || ctl.signal.aborted) { setNotice({ tone: 'failed', text: t('chatOnlyAgentKeysMaybeMade') }); return; }
      shownGen.current += 1;
      setCopied(false);
      setShown(got);
      return;
    }
    op.current = null; setWaiting(null);
    if (out.kind === 'stopped') {
      if (out.inFlight) { setNotice({ tone: 'failed', text: t(what === 'make' ? 'chatOnlyAgentKeysMaybeMade' : 'chatOnlyAgentKeysMaybeEnded') }); void read(); }
      else setNotice({ tone: 'note', text: t(hidden.current ? 'chatOnlyAgentKeysHidden' : 'chatOnlyAgentKeysStopped') }); // (the request of round 1 may be on the owner's phone for up to a minute: the person is told it needs no answer)
      return;
    }
    if (out.kind === 'refused') { setNotice({ tone: 'failed', text: ((k) => (k === 'notAllowed' ? t('chatOnlyAgentKeysNotAllowed') : k === 'tooMany' ? t('chatOnlyAgentKeysTooMany') : k === 'noAgent' ? t('chatOnlyAgentKeysNoAgent') : t('chatOnlyAgentKeysFailed')))(refusalKind(out.code)) }); return; }
    if (out.kind === 'unanswered') {
      setNotice({ tone: 'failed', text: t(out.maybeDone ? (what === 'make' ? 'chatOnlyAgentKeysMaybeMade' : 'chatOnlyAgentKeysMaybeEnded') : 'chatOnlyAgentKeysDeclined') });
      if (out.maybeDone) void read();
      return;
    }
    setNotice({ tone: 'note', text: t('chatOnlyAgentKeysEnded') }); void read();
  }, [read, t]);

  const make = (): void => {
    const days = EXPIRY_DAYS[expiry];
    // (the time is taken ONCE, here, in whole seconds: the phone shows it and the server binds the yes to it — every asking afterwards carries this same text)
    const expiresAt = new Date(Math.floor(Date.now() / 1000) * 1000 + days * 86_400_000).toISOString();
    const chosen = [...scope].sort();
    void run('make', { method: 'POST', url: () => `/api/agents/${agentId}/api-key`, body: (h) => JSON.stringify(h === null ? { scope: chosen, expires_at: expiresAt } : { scope: chosen, expires_at: expiresAt, request_handle: h }) });
  };
  const end = (key: KeyRow): void => {
    void run('end', { method: 'DELETE', url: (h) => `/api/agents/${agentId}/api-key/${key.id}${h === null ? '' : `?request_handle=${encodeURIComponent(h)}`}` });
  };
  const stop = (): void => { op.current?.abort(); }; // (the running job ends itself: while it asks it just stops; while it reads a made key's body it says «the key may have been made»)

  const closeShown = (): void => { shownGen.current += 1; setShown(null); setCopied(false); void wipeAll(); };
  const copy = async (text: string): Promise<void> => {
    const gen = shownGen.current;
    const seq = ++copySeq.current;
    const h: Held = { text, retried: false, timer: setTimeout(() => { void wipeHeld(h); }, KEY_CLIPBOARD_CLEAR_MS) };
    held.current.add(h); // (registered BEFORE the write: a write that never answers may still land later, and the close · the 60 s wipe it)
    let r: Awaited<ReturnType<typeof copyTextSafely>>;
    const writing = copyTextSafely(text);
    try { r = await within(CLIPBOARD_WITHIN_MS * 2, writing); } catch {
      r = { ok: false } as Awaited<ReturnType<typeof copyTextSafely>>;
      // (the write gave no answer in time and the person is told «copy failed» — but if it lands later it is wiped, right when it lands)
      void writing.then((late) => { if (late.ok) void wipeHeld(h); });
    }
    if (!r.ok) { if (alive.current && gen === shownGen.current && seq === copySeq.current) setNotice({ tone: 'failed', text: tc('copyFailedSelectManually') }); return; }
    if (!alive.current || gen !== shownGen.current) { void wipeHeld(h); return; } // (the dialog was closed while the copy was still being made: what it wrote is wiped at once)
    setCopied(true);
  };
  const onboarding = shown ? ts('agentApiKeyOnboardingMessageBase', { agentName, apiKey: shown.apiKey, llmsUrl: LLMS_URL }) + (shown.mcp ? ts('agentApiKeyOnboardingMessageMcpSuffix', { mcpConfig: shown.mcp }) : '') : '';

  const busy = waiting !== null;
  const active = keys.state === 'ready' ? keys.value.filter((k) => !(k.expires_at !== null && Date.parse(k.expires_at) <= now)) : [];
  const toggle = (g: string, on: boolean): void => setScope((cur) => (on ? [...cur, g] : cur.filter((x) => x !== g)));

  return (
    <section className="flex min-w-0 flex-col gap-3" aria-label={t('chatOnlyAgentKeysTitle')} data-testid="paired-agent-keys">
      <h3 className="m-0 text-ds-body font-medium text-ds-ink">{t('chatOnlyAgentKeysTitle')}</h3>
      {keys.state === 'forbidden' ? <Banner tone="note">{t('chatOnlyAgentKeysNotAllowed')}</Banner> : null}
      {keys.state === 'failed' ? <Banner tone="failed" action={<Button type="button" variant="secondary" onClick={() => { setKeys({ state: 'loading' }); void read(); }}>{tc('retry')}</Button>}>{t('chatOnlyAgentKeysListFailed')}</Banner> : null}
      {notice ? <div data-testid="paired-agent-keys-notice"><Banner tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.text}</Banner></div> : null}
      {waiting ? (
        <div data-testid="paired-agent-keys-waiting">
          <Banner tone="needs-hand" action={<Button type="button" variant="secondary" onClick={stop} data-testid="paired-agent-keys-stop">{t('chatOnlyAgentKeysStop')}</Button>}>
            {waiting.number === null ? t('chatOnlyAgentKeysSending') : <>{t('chatOnlyAgentKeysWaiting')} <strong data-testid="paired-agent-keys-number">{t('chatOnlyAgentKeysNumber', { number: waiting.number })}</strong></>}
          </Banner>
        </div>
      ) : null}
      {keys.state === 'ready' ? (
        active.length === 0 ? <p className="m-0 text-ds-small text-ds-ink-3" data-testid="paired-agent-keys-empty">{t('chatOnlyAgentKeysEmpty')}</p> : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {active.map((k, index) => (
              <li key={k.id} className="flex flex-wrap items-center justify-between gap-2 rounded-ds-control bg-ds-surface-sunk p-3" data-testid="paired-agent-keys-row">
                <div className="min-w-0">
                  <p className="m-0 font-mono text-ds-small text-ds-ink">{k.key_prefix}...</p>
                  {k.expires_at ? <p className="m-0 text-ds-small text-ds-ink-3">{t('chatOnlyAgentKeysExpires', { date: k.expires_at.slice(0, 10) })}</p> : null}
                </div>
                <Button type="button" variant="danger" disabled={busy} onClick={() => setEndTarget(k)} aria-label={t('chatOnlyAgentKeysEndOne', { n: index + 1, prefix: k.key_prefix })} data-testid="paired-agent-keys-end">{t('chatOnlyAgentKeysEnd')}</Button>
              </li>
            ))}
          </ul>
        )
      ) : null}
      {keys.state === 'ready' ? (
        <div className="flex flex-col gap-3" data-testid="paired-agent-keys-form">
          <fieldset className="m-0 min-w-0 border-0 p-0">
            <legend id={scopeId} className="mb-1 text-ds-small font-medium text-ds-ink">{ta('toolPermissions.title')}</legend>
            <p className="m-0 mb-1 text-ds-small text-ds-ink-3">{ta('toolPermissions.coreAlways')}</p>
            <div className="focus-inset flex max-h-48 flex-col gap-1 overflow-y-auto" role="group" aria-labelledby={scopeId}>
              {GROUPS.map((g) => <Checkbox key={g} label={ta(`toolPermissions.groups.${g}`)} checked={scope.includes(g)} disabled={busy} onCheckedChange={(on) => toggle(g, on)} />)}
            </div>
          </fieldset>
          <div>
            <label htmlFor={expiryId} className="mb-1 block text-ds-small font-medium text-ds-ink">{ts('agentApiKeyExpiryLabel')}</label>
            <NativeSelect id={expiryId} className="w-48" value={expiry} disabled={busy} onChange={(e) => setExpiry(e.target.value as ExpiryChoice)}>
              <option value="30d">{ts('agentApiKeyExpiry30d')}</option>
              <option value="90d">{ts('agentApiKeyExpiry90d')}</option>
              <option value="180d">{ts('agentApiKeyExpiry180d')}</option>
              <option value="365d">{ts('agentApiKeyExpiry365d')}</option>
            </NativeSelect>
          </div>
          {active.length > 0 ? <p className="m-0 text-ds-small text-ds-ink-3">{t('chatOnlyAgentKeysReplaces')}</p> : null}
          {scope.length === 0 ? <p className="m-0 text-ds-small text-ds-ink-3" data-testid="paired-agent-keys-scope-needed">{t('chatOnlyAgentKeysScopeNeeded')}</p> : null}
          <div><Button type="button" variant="primary" disabled={busy || scope.length === 0} onClick={make} data-testid="paired-agent-keys-make">{active.length > 0 ? ts('agentApiKeyReplaceCta') : ts('agentApiKeyGenerate')}</Button></div>
          <p className="m-0 text-ds-small text-ds-ink-3">{t('chatOnlyAgentKeysPhoneNote')}</p>
        </div>
      ) : null}

      <ConfirmDialog
        open={endTarget !== null}
        onOpenChange={(open) => { if (!open) setEndTarget(null); }}
        title={ts('agentApiKeySingleRevokeDialogTitle')}
        description={t('chatOnlyAgentKeysEndBody', { prefix: endTarget?.key_prefix ?? '' })}
        cancelLabel={tc('cancel')}
        confirmLabel={t('chatOnlyAgentKeysEndConfirm')}
        tone="danger"
        onConfirm={() => { const k = endTarget; setEndTarget(null); if (k) end(k); }}
      />

      <Dialog open={shown !== null} onOpenChange={(open) => { if (!open) closeShown(); }}>
        <DialogContent className="sm:max-w-lg" aria-labelledby={dialogTitleId}>
          <DialogHeader>
            <DialogTitle id={dialogTitleId}>{ts('agentApiKeyGeneratedTitle')}</DialogTitle>
            <DialogDescription>{ts('agentApiKeyShownOnce')}</DialogDescription>
          </DialogHeader>
          {shown ? (
            <div className="flex flex-col gap-3">
              <label htmlFor="paired-agent-keys-value" className="text-ds-small font-medium text-ds-ink">{ts('agentApiKeyFieldLabel')}</label>
              <div className="flex gap-2">
                <Input id="paired-agent-keys-value" value={shown.apiKey} readOnly className="font-mono" onFocus={(e) => e.currentTarget.select()} />
                <Button type="button" variant="secondary" className="shrink-0" onClick={() => { void copy(shown.apiKey); }} data-testid="paired-agent-keys-copy">{copied ? ts('agentApiKeyKeyCopiedLabel') : ts('agentApiKeyCopyKeyCta')}</Button>
              </div>
              <Button type="button" variant="secondary" onClick={() => { void copy(onboarding); }} data-testid="paired-agent-keys-copy-onboarding">{ts('agentApiKeyCopyOnboardingCta')}</Button>
              {clipDoor !== null ? <p className="m-0 text-ds-small text-ds-ink-3" data-testid="paired-agent-keys-clipboard-note">{t('chatOnlyAgentKeysClipboard')}</p> : null}
            </div>
          ) : null}
          <DialogFooter><Button type="button" variant="primary" onClick={closeShown} data-testid="paired-agent-keys-done">{ts('agentApiKeyDone')}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
