// @vitest-environment jsdom
//
// story 5236 (P3) — the KEYS card of one agent on a connected computer (`PairedAgentKeys`): make · end a key, each by the owner's phone. What is held here:
//  · the two rounds (the same request, then again with the handle), every request a row of the allow table, the argument fixed once (the same scope · the same expiry in every asking);
//  · asking again is slow (never more than 12 in a minute — it shares the road's 60) and STOPS at once: the person stops it · the window is hidden · the card goes · the phone's time is over · the key is there;
//  · the plaintext is in ONE place: the dialog that shows it — no store · no console · no address · no request · and it is gone when the dialog closes or the card goes; what was copied is wiped after 60 s (at once on close).
import fs from 'node:fs';
import path from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ko from '../../messages/ko.json';
import en from '../../messages/en.json';

vi.mock('next/navigation', () => import('./shims/navigation'));
vi.mock('next/link', () => import('./shims/link'));
vi.mock('next/image', () => import('./shims/image'));

import { createHash } from 'node:crypto';
import { PairedAgentKeys, KEY_POLL_MS, KEY_ASK_WINDOW_MS, KEY_CLIPBOARD_CLEAR_MS } from './agent-keys';
import { CLIP_PREFIX, CLIP_PROBE_MS } from './clip-door';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Row { method: string; path: string; query: string[]; active: boolean }
const table = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../../../contracts/wp-gateway-allow-v1.json'), 'utf8')) as { allow: Row[] };
const carried = (method: string, url: string): boolean => {
  const u = new URL(url, 'http://x');
  return table.allow.some((r) => r.active && r.method === method && new RegExp(`^${r.path.replace(/\{[^}]+\}/g, '[^/]+')}$`).test(u.pathname) && [...u.searchParams.keys()].every((k) => r.query.includes(k)));
};

const AGENT = '44444444-4444-4444-8444-444444444441';
const KEY_ID = '99999999-9999-4999-8999-999999999991';
const HANDLE = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const SECRET = 'sk-never-seen-anywhere-else-7f3a91c2';
const keyRow = { id: KEY_ID, team_member_id: AGENT, key_prefix: 'sk-abc123', scope: ['stories'], expires_at: '2027-03-01T00:00:00Z', revoked_at: null, last_used_at: null, created_at: '2026-12-01T00:00:00Z' };

interface Asked { method: string; url: string; body: string | null; at: number }
let asked: Asked[];
let respond: (a: Asked) => Response | Promise<Response>;
let container: HTMLDivElement;
let root: Root;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
// the refusals are NOT made up here: they are the server's real answers, from the file the server's own test holds to (backend/tests/test_5236_secret_op_refusal_shapes.py) — if the server's shape moves, that test and the file move, and this screen is tested on the new one
const SHAPES = (JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../../../contracts/secret-op-refusal-shapes-v1.json'), 'utf8')) as { shapes: Record<string, { status: number; error: Record<string, string> }> }).shapes;
const refusal = (name: string, extra: Record<string, string> = {}) => json({ data: null, error: { ...SHAPES[name]!.error, ...extra }, meta: null }, SHAPES[name]!.status);
const needs = () => refusal('needs_approval', { request_handle: HANDLE, confirm_code: '4821' });
const notYet = () => refusal('not_authorized');
const made = () => json({ data: { id: 'k2', key_prefix: 'sk-new999', api_key: SECRET, mcp_config: { servers: {} } } }, 201);
const isKeys = (a: Asked) => a.url.startsWith(`/api/agents/${AGENT}/api-key`);
const writes = () => asked.filter((a) => isKeys(a) && a.method !== 'GET');

/** the app's door to the clipboard's wipe (desktop-electron/src/paired-clipboard-door.ts — its own test holds the app to this): by default this window has NONE (403) */
let doorAsked: Asked[] = [];
let doorRespond: (a: Asked) => Response | Promise<Response> = () => new Response(null, { status: 403 });
/** a system clipboard the PAGE CAN WRITE BUT NOT READ (no `readText` at all), and the app's door as the app answers it: a wipe clears the clipboard only when it holds exactly the text whose sha256 was named */
function systemClipboard() {
  const st = { text: '', door: true };
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(async (x: string) => { st.text = x; }) } });
  doorRespond = (a) => {
    if (!st.door) return new Response(null, { status: 403 });
    if (a.url === `${CLIP_PREFIX}ping`) return new Response(null, { status: 204 });
    if (a.url === `${CLIP_PREFIX}wipe` && a.method === 'POST' && /^[0-9a-f]{64}$/.test(a.body ?? '') && st.text !== '' && createHash('sha256').update(st.text).digest('hex') === a.body) { st.text = ''; return json({ wiped: true }); }
    return json({ wiped: false });
  };
  return st;
}

beforeEach(() => {
  vi.useFakeTimers();
  // (the page asks the platform's async digest; its answer comes from the machine's own thread, which no fake clock moves — on a slower machine the wipe request would go out after the assertion. The test answers the same digest in the same turn instead.)
  vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (_a: AlgorithmIdentifier, d: BufferSource) => { const h = createHash('sha256').update(d as Uint8Array).digest(); return h.buffer.slice(h.byteOffset, h.byteOffset + h.byteLength); });
  asked = []; doorAsked = []; doorRespond = () => new Response(null, { status: 403 });
  respond = (a) => (a.method === 'GET' ? json({ data: [keyRow] }) : json({ error: { code: 'x' } }, 502));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const a: Asked = { method: (init?.method ?? 'GET').toUpperCase(), url: String(input), body: typeof init?.body === 'string' ? init.body : null, at: Date.now() };
    if (a.url.startsWith(CLIP_PREFIX)) { doorAsked.push(a); return doorRespond(a); } // (the app's own door: never a request of the road to the other computer)
    asked.push(a);
    return respond(a);
  }));
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove(); document.body.innerHTML = '';
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
});

const tick = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const mount = async () => {
  await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={ko}><PairedAgentKeys agentId={AGENT} agentName="산티아고" /></NextIntlClientProvider>); });
  await tick(50);
};
const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const press = async (id: string) => { await act(async () => { q(id)!.click(); }); await tick(50); };
const confirm = async (label: string) => { await act(async () => { ([...document.querySelectorAll('button')].find((b) => b.textContent === label) as HTMLButtonElement).click(); }); await tick(50); };
const notCarried = () => [...new Set(asked.filter((a) => !carried(a.method, a.url.split('#')[0]!)).map((a) => `${a.method} ${a.url}`))];
/** the phone says yes `ms` after the first asking: before that the server answers «not authorized» to every asking with the handle */
const phoneSaysYesAfter = (ms: number, work: () => Response) => {
  let began = 0;
  respond = (a) => {
    if (a.method === 'GET') return json({ data: [keyRow] });
    if (began === 0) { began = a.at; return needs(); }
    return a.at - began >= ms ? work() : notYet();
  };
};

describe('make a key', () => {
  it('⭐ two rounds: the same body again with the handle, the argument fixed once (scope · expiry), every request a row of the table, the number shown, the key shown when the phone said yes — and no asking after', async () => {
    phoneSaysYesAfter(20_000, made);
    await mount();
    expect(q('paired-agent-keys-row')?.textContent).toContain('sk-abc123...');
    await press('paired-agent-keys-make');
    expect(q('paired-agent-keys-number')?.textContent).toBe('확인 번호 4821');
    await tick(KEY_POLL_MS * 4);
    const w = writes();
    expect(w.length).toBe(5); // (the first + four askings: at 6 · 12 · 18 → no; at 24 → yes)
    const bodies = w.map((x) => JSON.parse(x.body ?? '{}') as { scope: string[]; expires_at: string; request_handle?: string });
    expect(bodies[0]!.request_handle).toBeUndefined();
    for (const b of bodies.slice(1)) expect(b.request_handle).toBe(HANDLE);
    expect(new Set(bodies.map((b) => b.expires_at)).size).toBe(1);
    expect(new Set(bodies.map((b) => JSON.stringify(b.scope))).size).toBe(1);
    expect(bodies[0]!.scope).toEqual([...bodies[0]!.scope].sort());
    expect(bodies[0]!.scope).not.toContain('admin'); expect(bodies[0]!.scope).not.toContain('core');
    expect(bodies[0]!.expires_at).toMatch(/\.000Z$/);
    expect(Date.parse(bodies[0]!.expires_at) - Date.now()).toBeGreaterThan(89 * 86_400_000);
    expect((document.getElementById('paired-agent-keys-value') as HTMLInputElement).value).toBe(SECRET);
    expect(q('paired-agent-keys-waiting')).toBeNull();
    const after = writes().length; await tick(5 * 60_000);
    expect(writes().length).toBe(after); // (done: nothing is asked any more)
    expect(notCarried()).toEqual([]);
  });

  it('⭐ asking again is slow: never more than 12 in any minute, and it ends when the phone\'s time is over («not approved or time ran out»)', async () => {
    respond = (a) => (a.method === 'GET' ? json({ data: [keyRow] }) : a.body && a.body.includes('request_handle') ? notYet() : needs());
    await mount();
    await press('paired-agent-keys-make');
    await tick(3 * 60_000);
    const at = writes().map((x) => x.at);
    for (const start of at) expect(at.filter((t) => t >= start && t < start + 60_000).length).toBeLessThanOrEqual(12);
    expect(Math.max(...at) - Math.min(...at)).toBeLessThanOrEqual(KEY_ASK_WINDOW_MS + KEY_POLL_MS);
    expect(q('paired-agent-keys-waiting')).toBeNull();
    expect(q('paired-agent-keys-notice')?.textContent).toContain('폰에서 승인하지 않았거나 시간이 지났어요');
    expect(q('paired-agent-keys-notice')?.textContent).not.toContain('발급됐을 수');
  });

  it('⭐ the word of a refusal is read from the MESSAGE when the code is the envelope\'s generic one, and from the code when the server puts the word there: a 403 with another message ends the asking as a refusal, never as «not yet»', async () => {
    // (a) the server's real shape (code FORBIDDEN · message = the word) keeps asking until the phone says yes
    phoneSaysYesAfter(20_000, made);
    await mount();
    await press('paired-agent-keys-make');
    await tick(25_000);
    expect(q('paired-agent-keys-value') ?? document.getElementById('paired-agent-keys-value')).not.toBeNull();
    expect(writes().length).toBeGreaterThanOrEqual(3);
    await act(async () => { root.unmount(); }); asked = []; root = createRoot(container);
    // (b) the word as the CODE (a server that structures it, as it does round 1) is the same word
    let began = 0;
    respond = (a) => (a.method === 'GET' ? json({ data: [keyRow] }) : began === 0 ? ((began = a.at), needs()) : a.at - began >= 20_000 ? made() : json({ error: { code: 'secret_op_not_authorized', message: 'secret_op_not_authorized' } }, 403));
    await mount();
    await press('paired-agent-keys-make');
    await tick(25_000);
    expect(document.getElementById('paired-agent-keys-value')).not.toBeNull();
    await act(async () => { root.unmount(); }); asked = []; root = createRoot(container);
    // (c) a 403 whose message is not one of the rules' words is a refusal: one more try is NOT made, the notice says it failed
    respond = (a) => (a.method === 'GET' ? json({ data: [keyRow] }) : a.body && a.body.includes('request_handle') ? json({ data: null, error: { code: 'FORBIDDEN', message: 'something else' }, meta: null }, 403) : needs());
    await mount();
    await press('paired-agent-keys-make');
    await tick(30_000);
    expect(writes().length).toBe(2);
    expect(q('paired-agent-keys-notice')?.textContent).toContain('요청을 보내지 못했어요');
  });
  it('⭐ a «later» answer\'s own time is followed (the next asking is not before it), and a lost answer ends as «the key may have been made», never as a plain «no»', async () => {
    let n = 0;
    respond = (a) => {
      if (a.method === 'GET') return json({ data: [keyRow] });
      if (!a.body?.includes('request_handle')) return needs();
      n += 1;
      return n === 1 ? json({ error: { code: 'later', retry_after_ms: 20_000 } }, 503) : notYet();
    };
    await mount();
    await press('paired-agent-keys-make');
    await tick(KEY_POLL_MS + 100);
    expect(writes().length).toBe(2); // (the first asking got «later 20 s»)
    await tick(15_000); expect(writes().length).toBe(2); // (6 s + 15 s < 6 s + 20 s: still waiting)
    await tick(6_000); expect(writes().length).toBe(3);
    await tick(3 * 60_000);
    expect(q('paired-agent-keys-notice')?.textContent).toContain('키가 발급됐을 수 있어요');
  });

  it('⭐ it stops asking at once: [그만두기] · the window hidden · the card gone', async () => {
    respond = (a) => (a.method === 'GET' ? json({ data: [keyRow] }) : a.body && a.body.includes('request_handle') ? notYet() : needs());
    await mount();
    await press('paired-agent-keys-make');
    await tick(KEY_POLL_MS * 2 + 100);
    const n = writes().length;
    await press('paired-agent-keys-stop');
    await tick(60_000);
    expect(writes().length).toBe(n);
    expect(q('paired-agent-keys-waiting')).toBeNull();
    // hidden
    await press('paired-agent-keys-make');
    await tick(KEY_POLL_MS + 100);
    const m = writes().length;
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await tick(60_000);
    expect(writes().length).toBe(m);
    expect(q('paired-agent-keys-notice')?.textContent).toContain('창이 가려져서');
    // gone
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    await press('paired-agent-keys-make');
    await tick(KEY_POLL_MS + 100);
    const k = writes().length;
    await act(async () => { root.unmount(); });
    await tick(60_000);
    expect(writes().length).toBe(k);
    root = createRoot(container);
  });

  it('the choices of the form: the dangerous «admin» group is not offered, «no expiry» is not offered, a key needs at least one group', async () => {
    await mount();
    const options = [...document.querySelectorAll('select option')].map((o) => (o as HTMLOptionElement).value);
    expect(options).toEqual(['30d', '90d', '180d', '365d']);
    expect(document.body.textContent).not.toContain('위험');
    const boxes = [...document.querySelectorAll('[role="checkbox"]')] as HTMLElement[];
    expect(boxes.length).toBeGreaterThan(5);
    await act(async () => { for (const b of boxes) b.click(); });
    expect((q('paired-agent-keys-make') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('the plaintext key', () => {
  const spyOutputs = () => (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
  const everywhere = (): string => [document.documentElement.outerHTML, JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage }), location.href, asked.map((a) => `${a.url} ${a.body ?? ''}`).join('\n')].join('\n');

  it('⭐ it is in the dialog and nowhere else — no store, no console, no address, no request — and closing the dialog erases it from the screen', async () => {
    const out = spyOutputs();
    phoneSaysYesAfter(0, made);
    await mount();
    await press('paired-agent-keys-make');
    await tick(KEY_POLL_MS + 100);
    expect(document.body.textContent).toContain('API 키가 발급됐어요');
    expect((document.getElementById('paired-agent-keys-value') as HTMLInputElement).value).toBe(SECRET);
    // (the input's value is a property, not text: the rest of the page, the stores, the address and every request hold nothing)
    expect(document.documentElement.outerHTML.replace(SECRET, '')).not.toContain(SECRET);
    expect(JSON.stringify({ ...localStorage })).not.toContain(SECRET); expect(JSON.stringify({ ...sessionStorage })).not.toContain(SECRET);
    expect(location.href).not.toContain(SECRET);
    expect(asked.map((a) => `${a.url} ${a.body ?? ''}`).join('\n')).not.toContain(SECRET);
    await press('paired-agent-keys-done');
    expect(document.getElementById('paired-agent-keys-value')).toBeNull();
    expect(everywhere()).not.toContain(SECRET);
    expect(out.flatMap((s) => s.mock.calls).flat().join(' ')).not.toContain(SECRET);
  });

  it('⭐ the card going away (another agent · the window) erases it too, and an answer that comes after is dropped', async () => {
    let release: (() => void) | null = null;
    respond = (a) => {
      if (a.method === 'GET') return json({ data: [keyRow] });
      if (!a.body?.includes('request_handle')) return needs();
      return new Promise<Response>((resolve) => { release = () => resolve(made()); });
    };
    await mount();
    await press('paired-agent-keys-make');
    await tick(KEY_POLL_MS + 100);
    await act(async () => { root.unmount(); });
    await act(async () => { release?.(); await vi.advanceTimersByTimeAsync(100); });
    expect(everywhere()).not.toContain(SECRET);
    root = createRoot(container);
  });

  it('⭐ what was copied is wiped from the clipboard after 60 s — and at once when the dialog closes; a clipboard that now holds something else is left alone; the page names only the key\'s sha256 and never reads the clipboard', async () => {
    const sys = systemClipboard();
    phoneSaysYesAfter(0, made);
    await mount();
    await press('paired-agent-keys-make'); await tick(KEY_POLL_MS + 100);
    await press('paired-agent-keys-copy');
    expect(sys.text).toBe(SECRET);
    await tick(KEY_CLIPBOARD_CLEAR_MS - 1_000); expect(sys.text).toBe(SECRET);
    await tick(1_500); expect(sys.text).toBe('');
    // closing wipes at once
    await press('paired-agent-keys-copy'); expect(sys.text).toBe(SECRET);
    await press('paired-agent-keys-done'); expect(sys.text).toBe('');
    // something else was copied meanwhile: not touched
    phoneSaysYesAfter(0, made);
    await press('paired-agent-keys-make'); await tick(KEY_POLL_MS + 100);
    await press('paired-agent-keys-copy');
    sys.text = 'the person\'s own text';
    await tick(KEY_CLIPBOARD_CLEAR_MS + 100); expect(sys.text).toBe('the person\'s own text');
    // what went to the app: only 64 hex letters, never the key (and the window has no way to read the clipboard)
    const wipes = doorAsked.filter((a) => a.url === `${CLIP_PREFIX}wipe`);
    expect(wipes.length).toBeGreaterThanOrEqual(3);
    for (const w of wipes) { expect(w.method).toBe('POST'); expect(w.body).toMatch(/^[0-9a-f]{64}$/); expect(w.body).not.toContain(SECRET); }
    expect('readText' in (navigator.clipboard as object)).toBe(false);
  });

  it('⭐ a window whose app has NO clipboard door neither wipes nor promises a wipe — the promise line is shown only when the door answered', async () => {
    const sys = systemClipboard(); sys.door = false;
    phoneSaysYesAfter(0, made);
    await mount();
    await press('paired-agent-keys-make'); await tick(KEY_POLL_MS + 100);
    expect(q('paired-agent-keys-clipboard-note')).toBeNull();
    await press('paired-agent-keys-copy'); expect(sys.text).toBe(SECRET);
    await tick(KEY_CLIPBOARD_CLEAR_MS + 1_000); expect(sys.text).toBe(SECRET);
    await press('paired-agent-keys-done'); expect(sys.text).toBe(SECRET);
    expect(doorAsked.map((a) => a.url)).toEqual([`${CLIP_PREFIX}ping`]); // (it asked once whether the door is there, and nothing more)
    const withDoor = systemClipboard();
    await act(async () => { root.unmount(); }); root = createRoot(container);
    phoneSaysYesAfter(0, made);
    await mount();
    await press('paired-agent-keys-make'); await tick(KEY_POLL_MS + 100);
    expect(q('paired-agent-keys-clipboard-note')?.textContent).toContain('60초'); expect(withDoor.door).toBe(true);
  });

  it('⭐ a copy and a close that come BEFORE the app has answered the door question are not dropped: the wipe waits for the answer and then goes through', async () => {
    const sys = systemClipboard(); const inner = doorRespond; let answer: (() => void) | null = null;
    doorRespond = (a) => (a.url.endsWith('/ping') ? new Promise<Response>((res) => { answer = () => res(inner(a) as Response); }) : inner(a));
    phoneSaysYesAfter(0, made);
    await mount();
    await press('paired-agent-keys-make'); await tick(KEY_POLL_MS + 100);
    await press('paired-agent-keys-copy'); expect(sys.text).toBe(SECRET);
    await press('paired-agent-keys-done'); // (the door question is still open: the close cannot wipe yet)
    expect(sys.text).toBe(SECRET);
    await act(async () => { answer?.(); await vi.advanceTimersByTimeAsync(50); });
    expect(sys.text).toBe('');
  });

  it('⭐ an app whose door question is never answered in time is «no door»: the copy and the close wait for the question only that long, then nothing is wiped blind — and a late «yes» does not turn the wipe on', async () => {
    const sys = systemClipboard(); const inner = doorRespond; let answer: (() => void) | null = null;
    doorRespond = (a) => (a.url.endsWith('/ping') ? new Promise<Response>((res) => { answer = () => res(inner(a) as Response); }) : inner(a));
    phoneSaysYesAfter(0, made);
    await mount();
    await press('paired-agent-keys-make'); await tick(KEY_POLL_MS + 100);
    await press('paired-agent-keys-copy'); await press('paired-agent-keys-done');
    expect(sys.text).toBe(SECRET);
    await tick(CLIP_PROBE_MS + 500); // (the limit passed: the held wipe stopped waiting)
    await act(async () => { answer?.(); await vi.advanceTimersByTimeAsync(50); }); // (the «yes» that comes after the limit)
    await tick(KEY_CLIPBOARD_CLEAR_MS + 6_000);
    expect(sys.text).toBe(SECRET);
    expect(doorAsked.filter((a) => a.url.endsWith('/wipe')).length).toBe(0);
  });

  it('a door that answers «yes» only after the limit does not bring the promise line back while the dialog is still open', async () => {
    const sys = systemClipboard(); const inner = doorRespond; let answer: (() => void) | null = null;
    doorRespond = (a) => (a.url.endsWith('/ping') ? new Promise<Response>((res) => { answer = () => res(inner(a) as Response); }) : inner(a));
    phoneSaysYesAfter(0, made);
    await mount();
    await press('paired-agent-keys-make'); await tick(KEY_POLL_MS + 100);
    expect(q('paired-agent-keys-done')).not.toBeNull(); // (the dialog is open — the line would be on screen if the door counted)
    await tick(CLIP_PROBE_MS + 500);
    await act(async () => { answer?.(); await vi.advanceTimersByTimeAsync(50); });
    expect(q('paired-agent-keys-done')).not.toBeNull();
    expect(q('paired-agent-keys-clipboard-note')).toBeNull();
    await press('paired-agent-keys-copy'); await tick(KEY_CLIPBOARD_CLEAR_MS + 1_000);
    expect(sys.text).toBe(SECRET); // (no door, no wipe, no promise)
  });

  it('an app that gives no answer to a wipe is asked once more, later (and once only)', async () => {
    const sys = systemClipboard(); const inner = doorRespond; let silent = true;
    doorRespond = (a) => (a.url.endsWith('/wipe') && silent ? new Response(null, { status: 503 }) : inner(a));
    phoneSaysYesAfter(0, made);
    await mount();
    await press('paired-agent-keys-make'); await tick(KEY_POLL_MS + 100);
    await press('paired-agent-keys-copy'); await tick(KEY_CLIPBOARD_CLEAR_MS + 100);
    expect(sys.text).toBe(SECRET); expect(doorAsked.filter((a) => a.url.endsWith('/wipe')).length).toBe(1);
    silent = false; await tick(6_000);
    expect(sys.text).toBe(''); expect(doorAsked.filter((a) => a.url.endsWith('/wipe')).length).toBe(2);
  });
});

describe('end a key · refusals', () => {
  it('⭐ ending a key is two rounds too: the key id in the path, the handle in the query, only after the person said «무효화 요청» — and the list is read again', async () => {
    respond = (a) => {
      if (a.method === 'GET') return json({ data: [keyRow] });
      return a.url.includes('request_handle=') ? json({ data: { ok: true } }) : needs();
    };
    await mount();
    await press('paired-agent-keys-end');
    expect(writes().length).toBe(0); // (a question first)
    await confirm('무효화 요청');
    expect(q('paired-agent-keys-number')?.textContent).toBe('확인 번호 4821');
    await tick(KEY_POLL_MS + 100);
    expect(writes().map((w) => `${w.method} ${w.url}`)).toEqual([`DELETE /api/agents/${AGENT}/api-key/${KEY_ID}`, `DELETE /api/agents/${AGENT}/api-key/${KEY_ID}?request_handle=${HANDLE}`]);
    expect(q('paired-agent-keys-notice')?.textContent).toContain('키를 무효화했어요');
    expect(asked.filter((a) => a.method === 'GET').length).toBeGreaterThanOrEqual(2);
    expect(notCarried()).toEqual([]);
  });

  it('a connection that may not (the server\'s word) is told in plain words and gets no form; too many requests and an unknown failure have their own words', async () => {
    respond = () => refusal('forbidden');
    await mount();
    expect(document.body.textContent).toContain('이 컴퓨터로는 키를 발급하거나 무효화할 수 없어요');
    expect(q('paired-agent-keys-form')).toBeNull();
    respond = (a) => (a.method === 'GET' ? json({ data: [] }) : refusal('rate_limited'));
    await act(async () => { root.unmount(); }); root = createRoot(container); await mount();
    await press('paired-agent-keys-make');
    expect(q('paired-agent-keys-notice')?.textContent).toContain('요청이 너무 잦아요');
    respond = (a) => (a.method === 'GET' ? json({ data: [] }) : json({ error: { code: 'weird' } }, 500));
    await press('paired-agent-keys-make');
    expect(q('paired-agent-keys-notice')?.textContent).toContain('요청을 보내지 못했어요');
    expect(document.body.textContent).not.toContain('secret_op_');
  });
});

describe('codex round 1 · the edges of the plaintext and of the list', () => {
  it('⭐ the card stays busy until the key\'s body is read: no second make under it, and a body that comes after [그만두기] shows nothing', async () => {
    let finish: (() => void) | null = null;
    respond = (a) => {
      if (a.method === 'GET') return json({ data: [keyRow] });
      if (!a.body?.includes('request_handle')) return needs();
      const body = new ReadableStream({ start(c) { finish = () => { c.enqueue(new TextEncoder().encode(JSON.stringify({ data: { api_key: SECRET } }))); c.close(); }; } });
      return new Response(body, { status: 201, headers: { 'content-type': 'application/json' } });
    };
    await mount();
    await press('paired-agent-keys-make');
    await tick(KEY_POLL_MS + 100); // (the 201 headers are in, the body is not)
    expect((q('paired-agent-keys-make') as HTMLButtonElement).disabled).toBe(true);
    expect(q('paired-agent-keys-waiting')).not.toBeNull();
    await press('paired-agent-keys-stop');
    await act(async () => { finish?.(); await vi.advanceTimersByTimeAsync(100); });
    expect(document.getElementById('paired-agent-keys-value')).toBeNull();
    expect(document.documentElement.outerHTML).not.toContain(SECRET);
    expect(q('paired-agent-keys-waiting')).toBeNull(); // (stopping while the body is read ends the job at once, and says the key may have been made — it does not stay «waiting» and does not show a key)
    expect(q('paired-agent-keys-notice')?.textContent).toContain('키가 발급됐을 수 있어요');
  });

  it('⭐ the window hidden while the key\'s body is being read drops the key too (it is not shown while hidden)', async () => {
    let finish: (() => void) | null = null;
    respond = (a) => {
      if (a.method === 'GET') return json({ data: [keyRow] });
      if (!a.body?.includes('request_handle')) return needs();
      const body = new ReadableStream({ start(c) { finish = () => { c.enqueue(new TextEncoder().encode(JSON.stringify({ data: { api_key: SECRET } }))); c.close(); }; } });
      return new Response(body, { status: 201, headers: { 'content-type': 'application/json' } });
    };
    await mount();
    await press('paired-agent-keys-make');
    await tick(KEY_POLL_MS + 100);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(50); });
    await act(async () => { finish?.(); await vi.advanceTimersByTimeAsync(100); });
    expect(document.getElementById('paired-agent-keys-value')).toBeNull();
    expect(document.documentElement.outerHTML).not.toContain(SECRET);
  });

  it('a key that runs out while the card is open leaves the list at its time', async () => {
    const soon = { ...keyRow, expires_at: new Date(Date.now() + 30_000).toISOString() };
    respond = () => json({ data: [soon] });
    await mount();
    expect(document.querySelectorAll('[data-testid="paired-agent-keys-row"]').length).toBe(1);
    await tick(29_000); expect(document.querySelectorAll('[data-testid="paired-agent-keys-row"]').length).toBe(1);
    await tick(3_000); expect(document.querySelectorAll('[data-testid="paired-agent-keys-row"]').length).toBe(0);
    expect(q('paired-agent-keys-empty')).not.toBeNull();
  });

  it('⭐ a copy still being made when the dialog closes is wiped as soon as it is done; and a window with no clipboard API (the old-style copy) is wiped the same way', async () => {
    // pending write
    const sys = systemClipboard(); let done: (() => void) | null = null;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (x: string) => new Promise<void>((r) => { done = () => { sys.text = x; r(); }; }) } });
    phoneSaysYesAfter(0, made);
    await mount();
    await press('paired-agent-keys-make'); await tick(KEY_POLL_MS + 100);
    await act(async () => { q('paired-agent-keys-copy')!.click(); });
    await press('paired-agent-keys-done');
    await act(async () => { done?.(); await vi.advanceTimersByTimeAsync(100); });
    expect(sys.text).toBe('');
    // no clipboard API: the old-style copy (a selected textarea + execCommand)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: vi.fn(() => { sys.text = (document.activeElement as HTMLTextAreaElement).value; return true; }) });
    phoneSaysYesAfter(0, made);
    await press('paired-agent-keys-make'); await tick(KEY_POLL_MS + 100);
    await press('paired-agent-keys-copy');
    expect(sys.text).toBe(SECRET);
    await press('paired-agent-keys-done');
    expect(sys.text).toBe('');
  });

  it('the onboarding message (it holds the key and the MCP setup) is copied once and wiped like the key', async () => {
    const sys = systemClipboard();
    phoneSaysYesAfter(0, made);
    await mount();
    await press('paired-agent-keys-make'); await tick(KEY_POLL_MS + 100);
    await press('paired-agent-keys-copy-onboarding');
    expect(sys.text).toContain(SECRET); expect(sys.text).toContain('servers');
    await tick(KEY_CLIPBOARD_CLEAR_MS + 100);
    expect(sys.text).toBe('');
  });

  it('a key that has run out is not shown as usable, several live keys are all listed, and the words say that a new key ends EVERY key in use', async () => {
    const dead = { ...keyRow, id: '99999999-9999-4999-8999-999999999992', key_prefix: 'sk-old', expires_at: '2020-01-01T00:00:00Z' };
    const second = { ...keyRow, id: '99999999-9999-4999-8999-999999999993', key_prefix: 'sk-two222' };
    respond = () => json({ data: [dead, keyRow, second] });
    await mount();
    const rows = [...document.querySelectorAll('[data-testid="paired-agent-keys-row"]')].map((r) => r.textContent);
    expect(rows.length).toBe(2); expect(rows.join(' ')).not.toContain('sk-old');
    expect(document.body.textContent).toContain('새 키를 발급하면 지금 쓰는 키는 모두 무효화돼요');
    expect([...document.querySelectorAll('[data-testid="paired-agent-keys-end"]')].map((b) => b.getAttribute('aria-label'))).toEqual(['키 1번(sk-abc123...) 무효화', '키 2번(sk-two222...) 무효화']);
    respond = () => json({ data: [dead] });
    await act(async () => { root.unmount(); }); root = createRoot(container); await mount();
    expect(q('paired-agent-keys-empty')).not.toBeNull();
  });

  it('⭐ a stalled ANSWER BODY of an asking (the refusal of round 1 · of a poll) does not hold the job: [그만두기] and a hidden window end it at once, and a number that comes late is not shown', async () => {
    const stalled = (): { res: Response; release: () => void } => {
      let release = (): void => undefined;
      const body = new ReadableStream({ start(c) { release = () => { c.enqueue(new TextEncoder().encode(JSON.stringify({ error: { code: 'secret_op_needs_approval', request_handle: HANDLE, confirm_code: '4821' } }))); c.close(); }; } });
      return { res: new Response(body, { status: 403, headers: { 'content-type': 'application/json' } }), release };
    };
    // round 1's body stalls
    let s1 = stalled();
    respond = (a) => (a.method === 'GET' ? json({ data: [keyRow] }) : s1.res);
    await mount();
    await press('paired-agent-keys-make');
    expect(q('paired-agent-keys-waiting')).not.toBeNull();
    await press('paired-agent-keys-stop');
    expect(q('paired-agent-keys-waiting')).toBeNull();
    await act(async () => { s1.release(); await vi.advanceTimersByTimeAsync(100); });
    expect(q('paired-agent-keys-waiting')).toBeNull(); expect(q('paired-agent-keys-number')).toBeNull();
    // a poll's body stalls, the window is hidden
    s1 = stalled();
    respond = (a) => (a.method === 'GET' ? json({ data: [keyRow] }) : a.body?.includes('request_handle') ? s1.res : needs());
    await press('paired-agent-keys-make');
    await tick(KEY_POLL_MS + 100);
    expect(q('paired-agent-keys-waiting')).not.toBeNull();
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(50); });
    expect(q('paired-agent-keys-waiting')).toBeNull();
    expect(q('paired-agent-keys-notice')?.textContent).toContain('키가 발급됐을 수 있어요'); // (a try was out: the stronger word wins over «the window was hidden»)
  });

  it('⭐ the first request and a try that is still out when [그만두기] is pressed do not hold the job; a try that was out is told as «may have been done», a stop between two tries is silent', async () => {
    // round 1 never answers
    let never = true;
    respond = (a) => (a.method === 'GET' ? json({ data: [keyRow] }) : never ? new Promise<Response>(() => undefined) : needs());
    await mount();
    await press('paired-agent-keys-make');
    await press('paired-agent-keys-stop');
    expect(q('paired-agent-keys-waiting')).toBeNull();
    expect(q('paired-agent-keys-notice')?.textContent).toContain('그만뒀어요');
    // a try with the handle is out
    never = false;
    respond = (a) => (a.method === 'GET' ? json({ data: [keyRow] }) : a.body?.includes('request_handle') ? new Promise<Response>(() => undefined) : needs());
    await press('paired-agent-keys-make');
    await tick(KEY_POLL_MS + 100);
    await press('paired-agent-keys-stop');
    expect(q('paired-agent-keys-waiting')).toBeNull();
    expect(q('paired-agent-keys-notice')?.textContent).toContain('키가 발급됐을 수 있어요');
    // between two tries: silent
    respond = (a) => (a.method === 'GET' ? json({ data: [keyRow] }) : a.body?.includes('request_handle') ? notYet() : needs());
    await press('paired-agent-keys-make');
    await tick(KEY_POLL_MS + 100);
    await press('paired-agent-keys-stop');
    expect(q('paired-agent-keys-notice')?.textContent).toContain('그만뒀어요'); // (the request of round 1 may be on the phone: told it needs no answer — and NOT «may have been made»)
    expect(q('paired-agent-keys-notice')?.textContent).not.toContain('발급됐을 수');
    // a lost answer earlier, then stopped between two tries: still «may have been made»
    let n = 0;
    respond = (a) => (a.method === 'GET' ? json({ data: [keyRow] }) : a.body?.includes('request_handle') ? (n += 1) === 1 ? json({ error: { code: 'later' } }, 503) : notYet() : needs());
    await press('paired-agent-keys-make');
    await tick(KEY_POLL_MS + 100); // (the first try got «later»: its answer says nothing about what the server did)
    await press('paired-agent-keys-stop');
    expect(q('paired-agent-keys-notice')?.textContent).toContain('키가 발급됐을 수 있어요');
  });

  it('a list whose body never ends is a failed read with a retry (not a card that loads for ever)', async () => {
    respond = () => new Response(new ReadableStream({ start() { /* never ends */ } }), { status: 200, headers: { 'content-type': 'application/json' } });
    await mount();
    expect(document.body.textContent).not.toContain('키 목록을 불러오지 못했어요');
    await tick(21_000);
    expect(document.body.textContent).toContain('키 목록을 불러오지 못했어요');
  });

  it('a copy that fails late tells nothing when its dialog is gone or a newer copy came after it', async () => {
    const calls: { text: string; fail: () => void; ok: () => void }[] = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (x: string) => (x === '' ? Promise.resolve() : new Promise<void>((res, rej) => { calls.push({ text: x, ok: () => res(), fail: () => rej(new Error('no')) }); })), readText: async () => '' } });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: vi.fn(() => false) }); // (the old-style copy fails too: the copy as a whole fails)
    phoneSaysYesAfter(0, made);
    await mount();
    await press('paired-agent-keys-make'); await tick(KEY_POLL_MS + 100);
    // an older copy fails after a newer one was pressed
    await act(async () => { q('paired-agent-keys-copy')!.click(); });
    await act(async () => { q('paired-agent-keys-copy-onboarding')!.click(); });
    await act(async () => { calls[0]!.fail(); await vi.advanceTimersByTimeAsync(50); });
    expect(q('paired-agent-keys-notice')).toBeNull();
    // the last copy fails with its dialog still open: told
    await act(async () => { calls[1]!.fail(); await vi.advanceTimersByTimeAsync(50); });
    expect(q('paired-agent-keys-notice')).not.toBeNull();
    // a copy that fails after the dialog was closed: not told
    await act(async () => { q('paired-agent-keys-notice')!.querySelector('button')?.click(); });
    await act(async () => { q('paired-agent-keys-copy')!.click(); });
    await press('paired-agent-keys-done');
    await act(async () => { calls[2]!.fail(); await vi.advanceTimersByTimeAsync(50); });
    expect(q('paired-agent-keys-notice')).toBeNull();
  });

  it('a refused list whose body never ends is a failed read with a retry too', async () => {
    respond = () => new Response(new ReadableStream({ start() { /* never ends */ } }), { status: 500, headers: { 'content-type': 'application/json' } });
    await mount();
    await tick(21_000);
    expect(document.body.textContent).toContain('키 목록을 불러오지 못했어요');
  });

  it('a list request that never settles (e.g. a stuck refresh) is a failed read with a retry', async () => {
    respond = () => new Promise<Response>(() => undefined);
    await mount();
    await tick(21_000);
    expect(document.body.textContent).toContain('키 목록을 불러오지 못했어요');
  });

  it('⭐ an app that never answers a wipe does not hold the card: the dialog closes at once, the wipe is asked once more later, and never more than that', async () => {
    const sys = systemClipboard(); const inner = doorRespond;
    doorRespond = (a) => (a.url.endsWith('/wipe') ? new Promise<Response>(() => undefined) : inner(a));
    phoneSaysYesAfter(0, made);
    await mount();
    await press('paired-agent-keys-make'); await tick(KEY_POLL_MS + 100);
    await act(async () => { q('paired-agent-keys-copy')!.click(); });
    await press('paired-agent-keys-done');
    expect(q('paired-agent-keys-done')).toBeNull(); // (the dialog is gone: the key is not kept on screen for an app that does not answer)
    await tick(2_500);
    expect(doorAsked.filter((a) => a.url.endsWith('/wipe')).length).toBe(1);
    await tick(200_000);
    expect(doorAsked.filter((a) => a.url.endsWith('/wipe')).length).toBe(2); // (once more, and no more)
    expect(sys.text).toBe(SECRET); // (an app that never answers cannot be made to wipe: the page does not wipe blind)
  });

  it('⭐ a copy write that never answers does not hold the key: the dialog closes, and the key that lands late is wiped when it lands', async () => {
    const sys = systemClipboard(); let land: (() => void) | null = null;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (x: string) => new Promise<void>((res) => { land = () => { sys.text = x; res(); }; }) } });
    phoneSaysYesAfter(0, made);
    await mount();
    await press('paired-agent-keys-make'); await tick(KEY_POLL_MS + 100);
    await act(async () => { q('paired-agent-keys-copy')!.click(); });
    await press('paired-agent-keys-done');
    await tick(1_000);
    expect(sys.text).toBe(''); // (the close asked the app; nothing was on the clipboard yet)
    await act(async () => { land?.(); await vi.advanceTimersByTimeAsync(50); });
    expect(sys.text).toBe(''); // (it landed after the dialog was gone: wiped right when it landed)
  });

  it('an app that gives no answer to the wipe of a closed dialog is asked once more a little later', async () => {
    const sys = systemClipboard(); const inner = doorRespond; let stuck = true;
    doorRespond = (a) => (a.url.endsWith('/wipe') && stuck ? new Promise<Response>(() => undefined) : inner(a));
    phoneSaysYesAfter(0, made);
    await mount();
    await press('paired-agent-keys-make'); await tick(KEY_POLL_MS + 100);
    await act(async () => { q('paired-agent-keys-copy')!.click(); });
    await press('paired-agent-keys-done');
    await tick(2_500); stuck = false;
    expect(sys.text).toBe(SECRET);
    await tick(6_000);
    expect(sys.text).toBe('');
    expect(doorAsked.filter((a) => a.url.endsWith('/wipe')).length).toBe(2);
  });

  it('a copy write that never answers, with the dialog still open, ends as «copy failed — select by hand» after a few seconds', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => new Promise<void>(() => undefined), readText: async () => '' } });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: vi.fn(() => false) });
    phoneSaysYesAfter(0, made);
    await mount();
    await press('paired-agent-keys-make'); await tick(KEY_POLL_MS + 100);
    await act(async () => { q('paired-agent-keys-copy')!.click(); });
    expect(q('paired-agent-keys-notice')).toBeNull();
    await tick(4_500);
    expect(q('paired-agent-keys-notice')).not.toBeNull();
  });

  it('⭐ a copy write that lands AFTER the 4 s bound (and after the dialog closed) is wiped when it lands', async () => {
    const sys = systemClipboard(); let land: (() => void) | null = null;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (x: string) => new Promise<void>((res) => { land = () => { sys.text = x; res(); }; }) } });
    phoneSaysYesAfter(0, made);
    await mount();
    await press('paired-agent-keys-make'); await tick(KEY_POLL_MS + 100);
    await act(async () => { q('paired-agent-keys-copy')!.click(); });
    await press('paired-agent-keys-done');
    await tick(6_000);
    await act(async () => { land?.(); await vi.advanceTimersByTimeAsync(50); });
    expect(sys.text).toBe('');
  });

  it('⭐ an OLD copy that lands late does not take the place of a newer copy: the newer one is still wiped, and the old one\'s wipe leaves the newer text alone', async () => {
    const sys = systemClipboard(); const lands: (() => void)[] = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (x: string) => new Promise<void>((res) => { const n = lands.length; lands.push(() => { if (n !== 0) sys.text = x; res(); }); }) } });
    phoneSaysYesAfter(0, made);
    await mount();
    await press('paired-agent-keys-make'); await tick(KEY_POLL_MS + 100);
    await act(async () => { q('paired-agent-keys-copy')!.click(); });
    await tick(5_000); // (copy A is past its bound: told «failed»)
    await act(async () => { q('paired-agent-keys-copy-onboarding')!.click(); });
    await act(async () => { lands[1]?.(); await vi.advanceTimersByTimeAsync(50); }); // (copy B lands)
    await act(async () => { lands[0]?.(); await vi.advanceTimersByTimeAsync(50); }); // (copy A answers late; the clipboard still holds B — A's wipe must not touch it)
    expect(sys.text).toContain(SECRET); expect(sys.text.length).toBeGreaterThan(SECRET.length);
    await tick(KEY_CLIPBOARD_CLEAR_MS + 1_000);
    expect(sys.text).toBe(''); // (nothing of this card is left on the clipboard)
  });

  it('⭐ an older copy that answers OK after a newer copy (inside the bound) does not take the newer copy\'s place: the newer one is wiped at its own time', async () => {
    const sys = systemClipboard(); const lands: (() => void)[] = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (x: string) => new Promise<void>((res) => { const n = lands.length; lands.push(() => { if (n !== 0) sys.text = x; res(); }); }) } });
    phoneSaysYesAfter(0, made);
    await mount();
    await press('paired-agent-keys-make'); await tick(KEY_POLL_MS + 100);
    await act(async () => { q('paired-agent-keys-copy')!.click(); });
    await act(async () => { q('paired-agent-keys-copy-onboarding')!.click(); });
    await act(async () => { lands[1]?.(); await vi.advanceTimersByTimeAsync(50); });
    await act(async () => { lands[0]?.(); await vi.advanceTimersByTimeAsync(50); }); // (A answers OK, after B, inside its 4 s)
    expect(sys.text).not.toBe('');
    await tick(KEY_CLIPBOARD_CLEAR_MS + 1_000);
    expect(sys.text).toBe('');
  });

  it('⭐ copy A worked, copy B was refused: closing still wipes A (every copy has its own entry)', async () => {
    const sys = systemClipboard();
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (x: string) => { if (x.includes('Onboard') || x.includes('llms.txt')) throw new Error('refused'); sys.text = x; } } });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: vi.fn(() => false) });
    phoneSaysYesAfter(0, made);
    await mount();
    await press('paired-agent-keys-make'); await tick(KEY_POLL_MS + 100);
    await act(async () => { q('paired-agent-keys-copy')!.click(); });
    expect(sys.text).toBe(SECRET);
    await act(async () => { q('paired-agent-keys-copy-onboarding')!.click(); });
    expect(sys.text).toBe(SECRET); // (B was refused: the clipboard still holds A)
    await press('paired-agent-keys-done');
    await tick(100);
    expect(sys.text).toBe('');
  });

  it('⭐ one word for one thing: the keys screen says 발급 / 무효화 (as the settings screen does) — never 만들 / 끄기 / 꺼 — and the same in English (generate / revoke)', () => {
    const own = (m: object): string[] => Object.entries(m).filter(([k, v]) => k.startsWith('chatOnlyAgentKeys') && typeof v === 'string').map(([, v]) => v as string);
    const koWords = own(ko.chats);
    const enWords = own(en.chats);
    expect(koWords.length).toBeGreaterThan(20);
    expect(koWords.filter((w) => /끄기|끌 |꺼|껐|끈|만들/.test(w))).toEqual([]);
    expect(enWords.filter((w) => /\b(mak(e|es|ing)|made|end(s|ed)?)\b/i.test(w))).toEqual([]);
  });

  it('with no permission picked the make button is locked AND a line says why', async () => {
    respond = () => json({ data: [] });
    await mount();
    expect(q('paired-agent-keys-scope-needed')).toBeNull();
    for (const box of [...document.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[]) { if (box.checked) await act(async () => { box.click(); }); }
    expect(q('paired-agent-keys-scope-needed')?.textContent).toBe('권한을 하나 이상 골라 주세요.');
    expect((q('paired-agent-keys-make') as HTMLButtonElement).disabled).toBe(true);
  });

  it('the onboarding message names the llms.txt address from the ONE constant the settings screen also uses (no hand-copied address)', () => {
    const here = fs.readFileSync(path.join(__dirname, 'agent-keys.tsx'), 'utf8');
    const settings = fs.readFileSync(path.join(__dirname, '../components/agents/agent-api-key-manager.tsx'), 'utf8');
    expect(here).toContain("import { LLMS_URL } from '@/lib/llms-url'");
    expect(settings).toContain("import { LLMS_URL } from '@/lib/llms-url'");
    expect(here).not.toContain('sprintable.ai/llms.txt');
    expect(settings).not.toContain('sprintable.ai/llms.txt');
  });
});

describe('[SID:5236] the end-a-key dialog tells that a connected agent stops within about a minute (the MCP door re-checks a key it has seen only every 60 s — measured in the key walk: 15 s later the same request was refused)', () => {
  it('both languages say so, with the number of minutes', () => {
    const body = (m: unknown): string => (m as { chats: Record<string, string> }).chats.chatOnlyAgentKeysEndBody;
    expect(body(en)).toMatch(/within about a minute/);
    expect(body(ko)).toMatch(/1분쯤 안에/);
  });
});

