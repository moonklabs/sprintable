// @vitest-environment jsdom
//
// story #4532 (명세 B-2 · «폰 서명 · 권한 창 문구» ③) — the approvals card inside the phone app: [허용] · [거부] only when the
// shell's bridge was claimed and the request is answerable · the web passes `{id, decision}` only · one line in the button place
// for each way it ends · the advance lines for a phone without biometrics or a screen lock.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import enMessages from '../../../messages/en.json';
import type { PermissionRequest } from '@/lib/agent-permissions';
import { __resetPhoneBridgeForTest, claimPhoneBridge } from '@/lib/phone-bridge';
import { PhoneBridgeClaim } from '@/components/providers/phone-bridge-claim';
import { __resetDirectKeepForTest } from '@/lib/phone-direct-keep';

const fetchWithAuth = vi.fn();
vi.mock('@/lib/db/client', () => ({ fetchWithAuth: (...args: unknown[]) => fetchWithAuth(...args) }));
let onExtra: ((name: string, data: unknown) => void) | undefined; // story #4612: the hook's named-frame callback, kept
vi.mock('@/hooks/use-sse-notifications', () => ({
  useSseNotifications: (o: { onExtraEvent?: typeof onExtra }) => { onExtra = o.onExtraEvent; },
}));
vi.mock('@/hooks/use-flat-href', () => ({ useFlatHref: () => (href: string) => href }));
const { AgentPermissionRequests } = await import('./agent-permission-requests');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const req = (over: Partial<PermissionRequest> = {}): PermissionRequest => ({
  id: 'r1', request_id: 'q1', setup_id: 's1', device_name: 'SYJ-MacBook-Pro', agent_member_id: 'a1', agent_name: 'Dev', role: '개발',
  tool: 'Bash', summary: 'npm install', masked: false, truncated: false, workdir: null,
  created_at: new Date(Date.now() - 60_000).toISOString(), expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
  state: 'pending', answered_by_name: null, decision: null, device_reachable: true, recipient_reason: 'paired', answerable: true, session_key: 's-1', input_hash: `sha256:${'0'.repeat(64)}`, ...over,
});
const list = (requests: PermissionRequest[]) => new Response(JSON.stringify({ requests }), { status: 200 });

// the shell: answers each call from `shellAnswers` (a function of the call), records what the web sent
let sent: Array<{ type: string; args: Record<string, unknown> }> = [];
let shellAnswers: (type: string, args: Record<string, unknown>) => Record<string, unknown>;
function installShell() {
  window.__sprintablePhone = {
    claim(onReply) {
      delete window.__sprintablePhone;
      return (m) => {
        sent.push({ type: m.type, args: m.args });
        queueMicrotask(() => onReply({ id: m.id, ...shellAnswers(m.type, m.args) } as never));
      };
    },
  };
  claimPhoneBridge();
}
let auth = 'biometric';
let signAnswer: Record<string, unknown> = { ok: true, signed: 'SIGNED', phone_key_id: 'k-1' };
let answerResponse: () => Response = () => new Response(JSON.stringify({ state: 'answered' }), { status: 200 });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  sent = [];
  auth = 'biometric';
  signAnswer = { ok: true, signed: 'SIGNED', phone_key_id: 'k-1' };
  answerResponse = () => new Response(JSON.stringify({ state: 'answered' }), { status: 200 });
  shellAnswers = (type) => (type === 'device.auth' ? { ok: true, auth } : type === 'approval.sign' ? signAnswer : { ok: true });
  fetchWithAuth.mockReset();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  __resetDirectKeepForTest(); // (story 4993 ⓐ-3: one keeper per computer for the page's life — reset between tests)
  container.remove();
  __resetPhoneBridgeForTest();
  delete window.__sprintablePhone;
});

const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); }); };
async function render(rows: PermissionRequest[], locale: 'ko' | 'en' = 'ko') {
  fetchWithAuth.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return answerResponse();
    if (url === '/api/agent-permission-requests') return list(rows);
    throw new Error(`unexpected ${url}`);
  });
  await act(async () => {
    root.render(
      <PhoneBridgeClaim><NextIntlClientProvider locale={locale} messages={locale === 'ko' ? koMessages : enMessages} timeZone="Asia/Seoul">
        <AgentPermissionRequests />
      </NextIntlClientProvider></PhoneBridgeClaim>,
    );
  });
  await settle();
}
const buttons = () => [...container.querySelectorAll('button, a')].map((b) => b.textContent);
const touchHeights = (labels: string[]) => labels.map((l) => [...container.querySelectorAll('button')].find((x) => x.textContent === l)!.className.includes('touch:min-h-11'));
const phoneLines = () => [...container.querySelectorAll('[data-testid="agent-permission-phone-line"]')].map((p) => p.textContent);
const press = async (label: string) => {
  const b = [...container.querySelectorAll('button')].find((x) => x.textContent === label);
  if (!b) throw new Error(`no button ${label}: ${buttons().join(',')}`);
  await act(async () => { b.click(); });
  await settle();
};

describe('[4993 ⓐ-3] the road of each computer that has an approval waiting', () => {
  const keepsFor = () => sent.filter((x) => x.type === 'direct.keep').map((x) => x.args.setup_id as string).sort();
  const S1 = '0f0e0d0c-0b0a-4908-8706-050403020100'; const S2 = '11111111-2222-4333-8444-555555555555';
  const withCaps = () => { shellAnswers = (type) => (type === 'device.auth' ? { ok: true, auth } : type === 'shell.caps' ? { ok: true, caps: { direct: 1, direct_keep: 1 } } : type === 'direct.keep' ? { state: 'idle' } : { ok: true }); };
  it('two requests of two computers and one more of the first: each computer\'s road is kept ONCE; a request that names no session (not answerable by the road) holds nothing', async () => {
    withCaps(); installShell();
    await render([req({ id: 'r1', request_id: 'q1', setup_id: S1, session_key: 's-1' }), req({ id: 'r2', request_id: 'q2', setup_id: S2, session_key: 's-2' }), req({ id: 'r3', request_id: 'q3', setup_id: S1, session_key: 's-3' }), req({ id: 'r4', request_id: 'q4', setup_id: '22222222-3333-4444-8555-666666666666', session_key: null })]);
    await vi.waitFor(() => expect(keepsFor()).toEqual([S1, S2]));
  });
  it('no request waiting: nothing about a road is asked', async () => {
    withCaps(); installShell(); await render([]); await settle(); expect(sent.filter((x) => x.type === 'direct.keep' || x.type === 'shell.caps' && false)).toEqual([]);
  });
});

describe('[4532] approvals card inside the phone app', () => {
  it('[허용] → the shell gets {id, decision} only → the shell\'s signed goes to the answer route → «허용됨 · Bash», buttons gone', async () => {
    installShell();
    await render([req()]);
    expect(buttons()).toEqual(['허용', '거부']);
    expect(container.querySelector('[data-testid="agent-permission-line"]')).toBeNull();
    await press('허용');
    expect(sent.find((s) => s.type === 'approval.sign')).toEqual({ type: 'approval.sign', args: { id: 'r1', decision: 'allow' } });
    const post = fetchWithAuth.mock.calls.find(([, i]) => (i as RequestInit | undefined)?.method === 'POST')!;
    expect(post[0]).toBe('/api/agent-permission-requests/r1/answer');
    expect(JSON.parse((post[1] as RequestInit).body as string)).toEqual({ decision: 'allow', signed: 'SIGNED', phone_key_id: 'k-1' });
    expect(phoneLines()).toEqual(['허용됨 · Bash']);
    expect(buttons()).toEqual([]);
    expect(document.activeElement?.textContent).toBe('허용됨 · Bash'); // the result takes the pressed button's focus
  });

  it('[4993 5b-2] with the same-network road ready, [허용] goes to the computer over it — the request\'s own session and id in the row — and the server\'s answer route is not called; the same «허용됨» line', async () => {
    shellAnswers = (type) => (type === 'device.auth' ? { ok: true, auth } : type === 'approval.sign' ? signAnswer : type === 'shell.caps' ? { ok: true, caps: { direct: 1 } } : type === 'direct.status' ? { ok: true, state: 'ready' } : type === 'direct.send' ? { ok: true, sent: true } : type === 'direct.result' ? { ok: true, state: 'done' } : { ok: true });
    installShell();
    await render([req({ setup_id: '0f0e0d0c-0b0a-4908-8706-050403020100', session_key: 's-77', request_id: '99999999-aaaa-4bbb-8ccc-dddddddddddd' })]);
    await press('허용'); await vi.waitFor(() => expect(phoneLines()).toEqual(['허용됨 · Bash'])); // (the computer\'s word is asked for 200 ms after the send)
    const row = sent.find((x) => x.type === 'direct.send')!.args.row as { kind: string; session_key: string; payload: Record<string, unknown> };
    expect(row.kind).toBe('answer_approval'); expect(row.session_key).toBe('s-77'); expect(row.payload).toEqual({ session_key: 's-77', request_id: '99999999-aaaa-4bbb-8ccc-dddddddddddd', decision: 'allow', signed: 'SIGNED' });
    expect(fetchWithAuth.mock.calls.some(([, i]) => (i as RequestInit | undefined)?.method === 'POST')).toBe(false);
    expect(phoneLines()).toEqual(['허용됨 · Bash']); expect(buttons()).toEqual([]);
  });

  it('[4612] a change frame for a request answered HERE is not read on (its result line stays) — one for another request reads at once', async () => {
    installShell();
    await render([req({ id: 'r1' }), req({ id: 'r2', request_id: 'q2' })]);
    await press('허용'); // r1's [허용] (the first card)
    expect(phoneLines()).toEqual(['허용됨 · Bash']);
    const reads = () => fetchWithAuth.mock.calls.filter(([u, i]) => u === '/api/agent-permission-requests' && !(i as RequestInit | undefined)?.method).length;
    const before = reads();
    // the server's frame for the answer given here (its own push comes back to this screen too)
    await act(async () => { onExtra?.('agent.permission_request.changed', { event_type: 'agent.permission_request.changed', request_id: 'q1', state: 'answered' }); });
    await settle();
    expect(reads()).toBe(before);
    expect(phoneLines()).toEqual(['허용됨 · Bash']); // 4596 D-1: right after answering, the line stays
    // another request changed elsewhere (the terminal answered it · the daemon withdrew it): read at once
    await act(async () => { onExtra?.('agent.permission_request.changed', { event_type: 'agent.permission_request.changed', request_id: 'q2', state: 'withdrawn' }); });
    await settle();
    expect(reads()).toBe(before + 1);
  });

  it('[4596 AC1] answered here: the result line until the next read, then gone — three answers on one open page leave no card', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      installShell();
      await render([req({ id: 'r1' }), req({ id: 'r2', request_id: 'q2' }), req({ id: 'r3', request_id: 'q3' })]);
      for (const _ of [1, 2, 3]) await press('거부'); // each card's [거부] in turn (an answered card shows its line, no buttons)
      expect(phoneLines()).toEqual(['거부됨 · Bash', '거부됨 · Bash', '거부됨 · Bash']); // right after: each with its line
      const reads = fetchWithAuth.mock.calls.length;
      fetchWithAuth.mockImplementation(async () => list([])); // the server drops answered requests
      await act(async () => { vi.advanceTimersByTime(15_000); });
      await settle();
      expect(fetchWithAuth.mock.calls.length).toBe(reads + 1);
      expect(container.querySelectorAll('[data-testid="agent-permission-card"]').length).toBe(0); // the list is what waits
    } finally {
      vi.useRealTimers();
    }
  });

  it('[4596 AC1] a read that started before the answer does not take its card', async () => {
    const { afterRead } = await import('./agent-permission-requests');
    const row = req();
    const kept = new Map([[row.id, { row, answer: { kind: 'answered' as const, decision: 'deny' as const }, at: 2_000 }]]);
    expect(afterRead(kept, [], 1_000, 3_000).size).toBe(1); // that read began before the answer: it says nothing about it
    expect(afterRead(kept, [], 2_500, 3_000).size).toBe(0);
    const sending = new Map([[row.id, { row, answer: { kind: 'sending' as const, decision: 'deny' as const }, at: 2_000 }]]);
    expect(afterRead(sending, [], 2_500, 3_000).size).toBe(1); // still on its way
  });

  it('[4596 AC1 · 4580] the network question\'s first «allow…» waits for its request to come back (at most 2 min), not the next read', async () => {
    const { afterRead } = await import('./agent-permission-requests');
    const row = req({ tool: 'SandboxNetwork', runtime: 'claude', stage: 'ask' } as never);
    const kept = new Map([[row.id, { row, answer: { kind: 'answered' as const, decision: 'allow' as const }, at: 1_000 }]]);
    expect(afterRead(kept, [], 2_000, 2_000 + 60_000).size).toBe(1);
    expect(afterRead(kept, [], 2_000, 1_000 + 2 * 60_000).size).toBe(0);
    const denied = new Map([[row.id, { row, answer: { kind: 'answered' as const, decision: 'deny' as const }, at: 1_000 }]]);
    expect(afterRead(denied, [], 2_000, 2_500).size).toBe(0); // its [거부] ends it: no second card comes
  });

  it('[4596 AC2] «N분째 기다림» only on a card that still waits — not on one answered here, nor withdrawn · expired', async () => {
    installShell();
    await render([req({ id: 'r1' }), req({ id: 'r2', request_id: 'q2', state: 'expired', expires_at: new Date(Date.now() - 60_000).toISOString() })]);
    const waited = () => [...container.querySelectorAll('[data-testid="agent-permission-waited"]')].map((x) => x.textContent);
    expect(waited().length).toBe(1); // the pending one only
    await press('거부');
    expect(waited()).toEqual([]); // answered here: no «기다림»
    const { stillWaiting } = await import('./agent-permission-requests');
    expect(stillWaiting(req({ state: 'withdrawn' } as never), null)).toBe(false);
    expect(stillWaiting(req(), { kind: 'cancelled' })).toBe(true); // not confirmed on the OS prompt: it still waits
  });

  it('outside the phone app, or a request this phone cannot answer → the read-only line, no button', async () => {
    await render([req()]);
    expect(buttons()).toEqual([]);
    expect(container.querySelector('[data-testid="agent-permission-line"]')?.textContent).toBe('페어링된 폰에서 답할 수 있어요');
    await act(async () => { root.unmount(); });
    root = createRoot(container);
    installShell();
    await render([req({ answerable: false, session_key: null, input_hash: null })]); // a row this phone cannot answer carries no signing fields (4947): no buttons
    expect(buttons()).toEqual([]);
    await act(async () => { root.unmount(); });
    root = createRoot(container);
    await render([req({ device_reachable: false })]);
    expect(buttons()).toEqual([]);
    expect(container.querySelector('[data-testid="agent-permission-line"]')?.textContent).toContain('연결이 끊겨');
  });

  it('no biometrics on a phone with a screen lock: the buttons stay, with one line that the screen lock confirms', async () => {
    auth = 'screen_lock';
    installShell();
    await render([req()]);
    expect(buttons()).toEqual(['허용', '거부']);
    expect(phoneLines()).toEqual(['지문 · 얼굴이 꺼져 있어 화면 잠금으로 확인해요']);
    expect(document.activeElement).toBe(document.body); // a line drawn before any press takes no focus
  });

  it('fingerprint-only phone with none enrolled · no screen lock: the line and [설정 열기] instead of the buttons — back from settings, the buttons return', async () => {
    for (const [state, text] of [
      ['biometric_required', '이 폰은 지문으로만 답할 수 있어요 — 폰 설정에서 지문을 등록한 뒤 다시 눌러 주세요'],
      ['no_screen_lock', '화면 잠금이 없는 폰에서는 답할 수 없어요 — 폰 설정에서 화면 잠금을 켜 주세요'],
    ]) {
      auth = state;
      __resetPhoneBridgeForTest();
      installShell();
      await render([req()]);
      expect(phoneLines()).toEqual([text]);
      expect(buttons()).toEqual(['설정 열기']);
      await press('설정 열기');
      expect(sent.at(-1)).toEqual({ type: 'app.settings', args: {} });
      auth = 'biometric';
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
      await settle();
      expect(buttons()).toEqual(['허용', '거부']);
      await act(async () => { root.unmount(); });
      root = createRoot(container);
    }
  });

  it.each([
    [{ ok: false, code: 'cancelled' }, '보내지 않았어요 — 요청은 그대로예요', ['허용', '거부']],
    [{ ok: false, code: 'key_invalidated' }, '이 폰의 잠금 설정이 바뀌어 이 폰으로는 답할 수 없어요 — 이 폰을 컴퓨터와 다시 페어링해 주세요', ['다시 페어링']],
    // PO 07:47Z ①: the emulator's dead end — a key the server never knew was «보내지 못했어요 — 다시 눌러 주세요» forever
    [{ ok: false, code: 'not_registered' }, '이 폰은 이제 등록되어 있지 않아 답할 수 없어요 — 이 폰을 컴퓨터와 다시 페어링해 주세요', ['다시 페어링']], // Yuna 07:58Z
    // Kadir · PO 09:31Z ②: the shell's read had no session — sign in again; the request stays
    [{ ok: false, code: 'signed_out' }, '로그인이 풀려 보내지 못했어요 — 요청은 그대로예요. 다시 로그인한 뒤 눌러 주세요', ['다시 로그인']],
    [{ ok: false, code: 'biometric_required' }, '이 폰은 지문으로만 답할 수 있어요 — 폰 설정에서 지문을 등록한 뒤 다시 눌러 주세요', ['설정 열기']],
    [{ ok: false, code: 'not_pending' }, '이 요청에는 더 이상 답할 수 없어요', []],
    [{ ok: false, code: 'sign_failed' }, '보내지 못했어요 — 요청은 그대로예요. 다시 눌러 주세요', ['허용', '거부']],
  ])('the shell answers %j → its line and what can still be pressed', async (answer, text, left) => {
    signAnswer = answer;
    installShell();
    await render([req()]);
    await press('허용');
    expect(phoneLines()).toEqual([text]);
    expect(buttons()).toEqual(left);
    expect(fetchWithAuth.mock.calls.some(([, i]) => (i as RequestInit | undefined)?.method === 'POST')).toBe(false);
    // Yuna 07:48Z ①: a Korean line breaks between words, never inside one («주세 / 요» on the phone's width)
    expect(container.querySelector('[data-testid="agent-permission-phone-line"]')!.className).toMatch(/\bbreak-keep\b/);
  });

  it('signed out: [다시 로그인] goes to the sign-in page and back to this page (the request still waits there)', async () => {
    signAnswer = { ok: false, code: 'signed_out' };
    installShell();
    window.history.pushState({}, '', '/inbox?tab=gates');
    await render([req()]);
    await press('허용');
    const a = [...container.querySelectorAll('a')].find((x) => x.textContent === '다시 로그인');
    expect(a?.getAttribute('href')).toBe(`/login?next=${encodeURIComponent('/inbox?tab=gates')}&reason=session_expired`);
  });

  it('a sign refused for no fingerprint: back from settings able to confirm → the buttons return', async () => {
    signAnswer = { ok: false, code: 'biometric_required' };
    installShell();
    await render([req()]);
    await press('허용');
    expect(buttons()).toEqual(['설정 열기']);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); }); // auth reads «biometric»
    await settle();
    expect(buttons()).toEqual(['허용', '거부']);
    expect(phoneLines()).toEqual([]);
  });

  it('a sign refused for no fingerprint: still unable to confirm → the line and [설정 열기] stay', async () => {
    signAnswer = { ok: false, code: 'biometric_required' };
    installShell();
    await render([req()]);
    await press('허용');
    auth = 'biometric_required';
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await settle();
    expect(phoneLines()).toEqual(['이 폰은 지문으로만 답할 수 있어요 — 폰 설정에서 지문을 등록한 뒤 다시 눌러 주세요']);
    expect(buttons()).toEqual(['설정 열기']);
  });

  it('[다시 페어링] goes to the pairing screen', async () => {
    signAnswer = { ok: false, code: 'key_invalidated' };
    installShell();
    await render([req()]);
    await press('허용');
    // story 4780: this inbox is where the pairing is entered from — the pairing screen's [닫기] comes back here
    expect(container.querySelector('a')?.getAttribute('href')).toBe('/desktop/pair?from=%2Finbox');
  });

  it.each([
    [409, { error: { code: 'phone_not_paired' } }, '이 폰은 그 컴퓨터와 페어링되어 있지 않아 보내지 못했어요 — 요청은 그대로예요. 페어링된 폰이나 그 컴퓨터의 터미널에서 답해 주세요'],
    [409, { error: { code: 'already_answered' }, detail: { answered_by_name: 'Jay', decision: 'deny' } }, 'Jay님이 거부함'],
    [409, { error: { code: 'already_answered' } }, '이미 다른 곳에서 답한 요청이에요'],
    [410, { error: { code: 'expired' } }, '시간이 지나 여기서는 답할 수 없어요 — 그 컴퓨터의 터미널에서 답해 주세요'],
    [410, { error: { code: 'withdrawn' } }, '이 요청에는 더 이상 답할 수 없어요'],
    [409, { error: { code: 'device_unreachable' } }, '그 컴퓨터와 연결이 끊겨 지금 상태를 몰라요 — 다시 연결되면 여기서 바로 바뀌어요'],
  ])('the server answers %i %j → its line, no buttons', async (status, body, text) => {
    answerResponse = () => new Response(JSON.stringify(body), { status });
    installShell();
    await render([req()]);
    await press('허용');
    expect(phoneLines()).toEqual([text]);
    expect(buttons()).toEqual([]);
  });

  it('story 4994: in the guest desktop app (a COMPUTER) no screen lock / not registered / not ready / cannot open say «이 컴퓨터» — never «폰» — and there is no [설정 열기] that would open nothing', async () => {
    const ua = vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Sprintable/0.2.264 Chrome/140.0.0.0 Electron/44.4.5 Safari/537.36');
    try {
      // before any press: the shell says no screen lock (the key store is not usable)
      auth = 'no_screen_lock'; __resetPhoneBridgeForTest(); installShell(); await render([req()]);
      expect(phoneLines()).toEqual([koMessages.agentPermissions.phone.noScreenLockComputer]);
      expect(buttons(), 'no settings button on a computer').toEqual([]);
      await act(async () => { root.unmount(); }); root = createRoot(container);
      auth = 'biometric';
      for (const [answer, text] of [
        [{ ok: false, code: 'no_screen_lock' }, koMessages.agentPermissions.phone.noScreenLockComputer],
        [{ ok: false, code: 'not_registered' }, koMessages.agentPermissions.phone.notRegisteredComputer],
        [{ ok: false, code: 'vault_unavailable' }, koMessages.agentPermissions.phone.notReadyComputer],
        [{ ok: false, code: 'card_refused' }, koMessages.agentPermissions.phone.cannotOpenComputer],
      ] as const) {
        signAnswer = answer; __resetPhoneBridgeForTest(); installShell(); await render([req()]); await press('허용');
        expect(phoneLines(), JSON.stringify(answer)).toEqual([text]);
        await act(async () => { root.unmount(); }); root = createRoot(container);
      }
    } finally { ua.mockRestore(); }
    for (const m of [koMessages, enMessages]) for (const k of ['noScreenLockComputer', 'notRegisteredComputer', 'notReadyComputer', 'cannotOpenComputer'] as const) expect(m.agentPermissions.phone[k], k).not.toMatch(/폰|phone/i);
  });

  it('story 4994 (D-3): in the guest desktop app (a COMPUTER) the removed-device line does not call it a phone — ko and en', async () => {
    const MAC_APP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Sprintable/0.2.264 Chrome/140.0.0.0 Electron/44.4.5 Safari/537.36';
    const ua = vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(MAC_APP);
    try {
      for (const [locale, text] of [['ko', koMessages.agentPermissions.phone.notPairedComputer], ['en', enMessages.agentPermissions.phone.notPairedComputer]] as const) {
        answerResponse = () => new Response(JSON.stringify({ error: { code: 'phone_not_paired' } }), { status: 409 });
        installShell();
        await act(async () => { root.unmount(); }); root = createRoot(container);
        await render([req()], locale);
        await press(locale === 'ko' ? '허용' : 'Allow');
        expect(phoneLines(), locale).toEqual([text]);
        expect(text, locale).not.toMatch(/폰|phone/i);
      }
    } finally { ua.mockRestore(); }
  });

  it('reads in English', async () => {
    auth = 'screen_lock';
    installShell();
    await render([req()], 'en');
    expect(buttons()).toEqual(['Allow', 'Deny']);
    expect(phoneLines()).toEqual(['No fingerprint or face is set up, so your screen lock confirms it']);
    await press('Allow');
    expect(phoneLines()).toEqual(['Allowed · Bash']);
  });
});

// story #4580 AC2 (Yuna «4580 AC2» ① ② · 배치 ①' ②'): the network question on the phone — [허용…] first («주소를 확인하는 중…»), then
// the same card comes back with the host for a second answer; the first answer's line never stands on it
describe('[4580 AC2] the network question on the phone', () => {
  const net = (over: Partial<PermissionRequest> = {}) => req({ tool: 'SandboxNetwork', runtime: 'claude', summary: 'network', stage: 'ask', host: null, ...over });
  it('[허용…] → «주소를 확인하는 중…» · the second state comes with the host · its own buttons · [허용하고 이어 가기] → «허용됐어요 · {host} — …»', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      installShell();
      await render([net()]);
      expect(buttons()).toEqual(['허용…', '거부']);
      expect(touchHeights(['허용…', '거부'])).toEqual([true, true]); // [SID:4949] the phone's answer buttons are 44 high
      await press('허용…');
      expect(phoneLines()).toEqual(['주소를 확인하는 중…']);
      // the daemon reported the host: the next read brings the same request back at stage confirm
      fetchWithAuth.mockImplementation(async (url: string, init?: RequestInit) => (init?.method === 'POST' ? answerResponse() : list([net({ stage: 'confirm', host: 'gitlab.com' })])));
      await act(async () => { vi.advanceTimersByTime(15_000); });
      await settle();
      expect(phoneLines()).toEqual([]); // «확인하는 중…» does not stand on the second card
      expect(buttons()).toEqual(['허용하고 이어 가기', '허용하지 않기']);
      expect(touchHeights(['허용하고 이어 가기', '허용하지 않기'])).toEqual([true, true]); // [SID:4949] and the second stage's too
      expect(document.activeElement?.textContent).toBe('허용하지 않기'); // first focus: the side that keeps it closed
      await press('허용하고 이어 가기');
      expect(phoneLines()).toEqual(['허용됐어요 · gitlab.com — 에이전트가 다시 시도해요']);
    } finally {
      vi.useRealTimers();
    }
  });
  it('[거부] on the first card → «거부됨 · {tool}» · [허용하지 않기] on the second → «허용하지 않았어요»', async () => {
    installShell();
    await render([net()]);
    await press('거부');
    expect(phoneLines()).toEqual(['거부됨 · SandboxNetwork']);
    await act(async () => { root.unmount(); });
    root = createRoot(container);
    await render([net({ stage: 'confirm', host: 'gitlab.com' })]);
    await press('허용하지 않기');
    expect(phoneLines()).toEqual(['허용하지 않았어요']);
  });
});

describe('[4580 AC2 F2] the host could not be read', () => {
  it('[허용…] → «주소를 확인하는 중…» → the request ends host_unread → «주소를 확인하지 못해 이번 연결은 허용하지 못했어요», no buttons', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      installShell();
      const net = req({ tool: 'SandboxNetwork', runtime: 'claude', summary: 'network', stage: 'ask', host: null });
      await render([net]);
      await press('허용…');
      expect(phoneLines()).toEqual(['주소를 확인하는 중…']);
      fetchWithAuth.mockImplementation(async () => list([{ ...net, state: 'withdrawn', host_unread: true, answerable: false }]));
      await act(async () => { vi.advanceTimersByTime(15_000); });
      await settle();
      expect(phoneLines()).toEqual(['주소를 확인하지 못해 이번 연결은 허용하지 못했어요']);
      expect(buttons()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

// story #4604 (Yuna · 4596 AC4 run 13b · PO 20:06Z): the question's own words stand only while it asks — an answered · expired ·
// withdrawn card keeps its tool name and result line, never «[허용…]을 누르세요» or «{host}에 연결하려고 해요» with no button under it
describe('[4604] the question\'s words only while it asks', () => {
  const net = (over: Partial<PermissionRequest> = {}) => req({ tool: 'SandboxNetwork', runtime: 'claude', summary: 'network', stage: 'ask', host: null, ...over });
  const askLine = () => container.querySelector('[data-testid="agent-permission-net"]');
  const confirmBody = () => container.querySelector('[data-testid="agent-permission-net-confirm"]');
  const ko = koMessages.agentPermissions;
  const remount = async () => { await act(async () => { root.unmount(); }); root = createRoot(container); };

  it('the first card: the line while it asks → [거부] → only the tool and «거부됨 · …» (the D1 capture) · a press that comes back (cancelled) brings the buttons and the line back', async () => {
    installShell();
    await render([net()]);
    expect(askLine()?.textContent).toBe(ko.net.askLine);
    await press('거부');
    expect(phoneLines()).toEqual(['거부됨 · SandboxNetwork']);
    expect(buttons()).toEqual([]);
    expect(askLine()).toBeNull(); // mutant: the line drawn whatever the answer → RED
    expect(container.querySelector('[data-testid="agent-permission-tool"]')?.textContent).toBe('SandboxNetwork');
    // not confirmed on the OS prompt: the request still asks — its buttons and its words are back
    await remount();
    signAnswer = { ok: false, code: 'cancelled' };
    await render([net()]);
    await press('거부');
    expect(buttons()).toEqual(['허용…', '거부']);
    expect(askLine()?.textContent).toBe(ko.net.askLine);
  });

  it('the second card: «{host}에 연결하려고 해요» while it asks → [허용하지 않기] → only «허용하지 않았어요»', async () => {
    installShell();
    await render([net({ stage: 'confirm', host: 'gitlab.com' })]);
    expect(confirmBody()?.textContent).toContain('gitlab.com');
    await press('허용하지 않기');
    expect(phoneLines()).toEqual(['허용하지 않았어요']);
    expect(confirmBody()).toBeNull(); // mutant: the body drawn whatever the answer → RED
  });

  it('an expired card · a withdrawn one (host unread) — kept an hour — carry no line and no body, in the phone app and in a browser; a pending one in a browser keeps its line', async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    for (const phone of [true, false]) {
      await remount();
      if (phone) installShell();
      await render([
        net({ id: 'e1', state: 'expired', expires_at: past }),
        net({ id: 'w1', request_id: 'q2', state: 'withdrawn', host_unread: true, answerable: false }),
        net({ id: 'c1', request_id: 'q3', stage: 'confirm', host: 'gitlab.com', state: 'expired', expires_at: past }),
      ]);
      expect(container.querySelectorAll('[data-testid="agent-permission-card"]').length).toBe(3);
      expect(askLine()).toBeNull();
      expect(confirmBody()).toBeNull();
      __resetPhoneBridgeForTest();
    }
    await remount();
    await render([net()]); // a browser: the request still asks (answered on the phone) — its words stay
    expect(askLine()?.textContent).toBe(ko.net.askLine);
  });

  it('story 4994: the card\'s read-only line in the guest desktop app (a COMPUTER) does not send the person to «a phone»', async () => {
    const ua = vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Sprintable/0.2.264 Chrome/140.0.0.0 Electron/44.4.5 Safari/537.36');
    try {
      await remount(); installShell();
      await render([net({ recipient_reason: 'no_paired_phone' } as Partial<PermissionRequest>)]);
      expect(container.querySelector('[data-testid="agent-permission-line"]')?.textContent).toBe(koMessages.agentPermissions.line.noPairedComputer);
      __resetPhoneBridgeForTest();
      // pending, answerable by nobody here: the «answer on a paired device» line (no «폰»)
      await remount(); installShell();
      await render([net({ answerable: false } as Partial<PermissionRequest>)]);
      expect(container.querySelector('[data-testid="agent-permission-line"]')?.textContent).toBe(koMessages.agentPermissions.line.answerOnComputer);
      __resetPhoneBridgeForTest();
      for (const m of [koMessages, enMessages]) for (const k of ['noPairedComputer', 'answerOnComputer'] as const) expect(m.agentPermissions.line[k], k).not.toMatch(/폰|phone/i);
    } finally { ua.mockRestore(); }
  });

  it('(Yuna 4987) pending, but no button can come — no word from the computer · no paired phone → no «press [허용…]» line, the card\'s own line says why', async () => {
    for (const phone of [true, false]) {
      for (const [over, says] of [
        [{ device_reachable: false }, koMessages.agentPermissions.line.unknown],
        [{ recipient_reason: 'no_paired_phone' }, koMessages.agentPermissions.line.noPairedPhone],
      ] as const) {
        await remount();
        if (phone) installShell();
        await render([net(over as Partial<PermissionRequest>)]);
        expect(askLine(), JSON.stringify(over)).toBeNull(); // mutant: «asking» alone → the line stands with no button → RED
        expect(container.querySelector('[data-testid="agent-permission-line"]')?.textContent).toBe(says);
        __resetPhoneBridgeForTest();
      }
    }
  });
});

// story #4610 (run13b 20:45Z · R13B-4580-10-unconfirmed.png): several cards of one agent looked alike with no time — the PO read the top
// one as the question just answered in the terminal. Every card now says when it was asked, in the waiting chip's place; a card that
// still waits keeps «{n}분째 기다림» (it says the same) and nothing more.
describe('[4610] when each card was asked', () => {
  const head = () => [...container.querySelectorAll('[data-testid="agent-permission-card"]')].map((c) => ({
    waited: c.querySelector('[data-testid="agent-permission-waited"]')?.textContent ?? null,
    asked: c.querySelector('[data-testid="agent-permission-asked"]')?.textContent ?? null,
  }));
  const ago = (min: number) => new Date(Date.now() - min * 60_000 - 5_000).toISOString();
  const past = () => new Date(Date.now() - 60_000).toISOString();
  const remount = async () => { await act(async () => { root.unmount(); }); root = createRoot(container); };

  it('each card shape: waiting → the chip only · expired · withdrawn · no word from the computer → «{n}분 전 요청» — the phone app and a browser alike', async () => {
    for (const phone of [true, false]) {
      await remount();
      if (phone) installShell();
      await render([
        req({ id: 'p', created_at: ago(3) }),
        req({ id: 'e', request_id: 'q2', created_at: ago(7), state: 'expired', expires_at: past() }),
        req({ id: 'w', request_id: 'q3', tool: 'SandboxNetwork', runtime: 'claude', summary: 'network', stage: 'ask', host: null, created_at: ago(12), state: 'withdrawn', host_unread: true, answerable: false }),
        req({ id: 'u', request_id: 'q4', created_at: ago(20), device_reachable: false }),
      ]);
      expect(head(), `phone=${phone}`).toEqual([
        { waited: '3분째 기다림', asked: null }, // mutant: the time on every card → RED (two lines saying one thing)
        { waited: null, asked: '7분 전 요청' }, // mutant: no asked line → RED
        { waited: null, asked: '12분 전 요청' },
        { waited: null, asked: '20분 전 요청' },
      ]);
      __resetPhoneBridgeForTest();
    }
  });

  it('answered here: the chip gives way to «{n}분 전 요청» at once · in English «Asked {n} min ago»', async () => {
    installShell();
    await render([req({ created_at: ago(4) })]);
    expect(head()).toEqual([{ waited: '4분째 기다림', asked: null }]);
    await press('거부');
    expect(head()).toEqual([{ waited: null, asked: '4분 전 요청' }]);
    await remount();
    await render([req({ state: 'expired', expires_at: past(), created_at: ago(2) })], 'en');
    expect(head()).toEqual([{ waited: null, asked: 'Asked 2 min ago' }]);
  });

  it('(Yuna 4990) under a minute: «방금 요청» · «Asked just now», never «0분 전 요청»', async () => {
    const now = new Date(Date.now() - 5_000).toISOString();
    for (const [locale, says] of [['ko', '방금 요청'], ['en', 'Asked just now']] as const) {
      await remount();
      await render([req({ state: 'expired', expires_at: past(), created_at: now })], locale);
      expect(head(), locale).toEqual([{ waited: null, asked: says }]); // mutant: the plain «{n}분 전 요청» → «0분 전 요청» → RED
    }
  });
});


// story #4610 (Yuna `time-words.md` · the board's relativeTime steps): both chips say the age in one unit — «방금» under 60 s, then whole
// minutes · hours · days, rounded down. The nine rows of §3 are the expected values, the bounds exactly.
describe('[4610] time in steps (Yuna time-words.md §3)', () => {
  const S = 1000, M = 60 * S, H = 60 * M, D = 24 * H;
  // [age ms, ko waited, en waited, ko asked, en asked]
  const ROWS: Array<[number, string, string, string, string]> = [
    [5 * S, '방금 요청', 'Asked just now', '방금 요청', 'Asked just now'],
    [59 * S, '방금 요청', 'Asked just now', '방금 요청', 'Asked just now'],
    [1 * M, '1분째 기다림', 'Waiting 1 min', '1분 전 요청', 'Asked 1 min ago'],
    [59 * M + 59 * S, '59분째 기다림', 'Waiting 59 min', '59분 전 요청', 'Asked 59 min ago'],
    [1 * H, '1시간째 기다림', 'Waiting 1 h', '1시간 전 요청', 'Asked 1 h ago'],
    [11 * H + 24 * M, '11시간째 기다림', 'Waiting 11 h', '11시간 전 요청', 'Asked 11 h ago'], // run 13's «684분째»
    [23 * H + 59 * M, '23시간째 기다림', 'Waiting 23 h', '23시간 전 요청', 'Asked 23 h ago'],
    [24 * H, '1일째 기다림', 'Waiting 1 d', '1일 전 요청', 'Asked 1 d ago'],
    [3 * D + 5 * H, '3일째 기다림', 'Waiting 3 d', '3일 전 요청', 'Asked 3 d ago'],
  ];

  it('each row, at its exact age: ageParts → the ko · en copy of both keys (the real message files, parsed)', async () => {
    const { ageParts } = await import('@/lib/agent-permissions');
    const { createTranslator } = await import('next-intl');
    type T = (k: string, v?: Record<string, string | number>) => string;
    const ko = createTranslator({ locale: 'ko', messages: koMessages, namespace: 'agentPermissions' }) as unknown as T;
    const en = createTranslator({ locale: 'en', messages: enMessages, namespace: 'agentPermissions' }) as unknown as T;
    for (const [ms, koW, enW, koA, enA] of ROWS) {
      const p = ageParts(ms);
      // mutant: a bound off by one (≤ 60 s · ≤ 60 min · ≤ 24 h) or minutes only → a row RED
      expect([ko('waited', p), en('waited', p), ko('asked', p), en('asked', p)], `${ms} ms`).toEqual([koW, enW, koA, enA]);
    }
    expect(ageParts(-5 * S)).toEqual({ unit: 's', n: 0 }); // a clock a little behind the server's: never a negative age
  });

  it('on the card: a waiting chip and an asked line of the same age (away from the bounds) · ko and en', async () => {
    const remount = async () => { await act(async () => { root.unmount(); }); root = createRoot(container); };
    const text = (id: string) => container.querySelector(`[data-testid="agent-permission-${id}"]`)?.textContent ?? null;
    const past = new Date(Date.now() - 60_000).toISOString();
    for (const [ms, koW, enW, koA, enA] of [ROWS[0], ROWS[5], ROWS[8]]) {
      for (const [locale, w, a] of [['ko', koW, koA], ['en', enW, enA]] as const) {
        await remount();
        const created = new Date(Date.now() - ms).toISOString();
        await render([req({ id: 'p', created_at: created, expires_at: new Date(Date.now() + 30 * 60_000).toISOString() }),
          req({ id: 'e', request_id: 'q2', created_at: created, state: 'expired', expires_at: past })], locale);
        expect([text('waited'), text('asked')], `${ms} ${locale}`).toEqual([w, a]);
      }
    }
  });
});

const NOT_OPENABLE_KO = '이 요청은 여기서 열 수 없어요 — 그 컴퓨터에서 답해 주세요. 계속 이러면 폰을 그 컴퓨터와 다시 페어링해 주세요';

describe('[4590] a question only that computer\'s terminal answers (Yuna 4590-terminal-only-card.md §1 · §6)', () => {
  const terminal = (over: Partial<PermissionRequest> = {}) =>
    req({ terminal_only: true, answerable: false, session_key: null, input_hash: null, ...over });
  const line = () => container.querySelector('[data-testid="agent-permission-line"]')?.textContent;

  it('the line order, one table: expired > unknown > terminalOnly > noPairedPhone > answerOnPhone', async () => {
    const { permissionLine } = await import('@/lib/agent-permissions');
    const rows: Array<[Partial<PermissionRequest>, string]> = [
      [{ state: 'expired', terminal_only: true, device_reachable: false, recipient_reason: 'no_paired_phone' }, 'expired'],
      [{ terminal_only: true, device_reachable: false, recipient_reason: 'no_paired_phone' }, 'unknown'],
      [{ terminal_only: true, sealed: true, recipient_reason: 'no_paired_phone' }, 'terminalOnly'], // not noPairedPhone: no phone answers it anyway
      [{ terminal_only: true, sealed: true }, 'terminalOnly'],
      // [5195] no words (nothing sealed): the computer could not seal a request to any phone it trusts — not «terminal only», and not «no paired phone» either (the server's own list may hold this phone)
      [{ terminal_only: true, tool: null, tool_name: null, summary: null, recipient_reason: 'no_paired_phone' }, 'notOpenable'],
      [{ terminal_only: true, recipient_reason: 'no_paired_phone' }, 'terminalOnly'], // [5195] an unsealed row that still carries its words (an older computer's question) is the terminal's own
      [{ terminal_only: true, tool: null, tool_name: null, summary: null }, 'notOpenable'],
      [{ terminal_only: true }, 'terminalOnly'], // [5195] words present in plain text: not a placeholder
      [{ recipient_reason: 'no_paired_phone' }, 'noPairedPhone'],
      [{}, 'answerOnPhone'],
      [{ terminal_only: false }, 'answerOnPhone'],
    ];
    expect(rows.map(([over]) => permissionLine(req(over)))).toEqual(rows.map(([, want]) => want));
  });

  it('inside the phone app: the card with its chip and wait, no button, the one «cannot open here» line — never the phone lines, never «terminal only» (nothing sealed, no words)', async () => {
    installShell();
    await render([terminal({ recipient_reason: 'no_paired_phone', tool: null, tool_name: null, summary: null })]);
    expect(buttons()).toEqual([]);
    expect(container.querySelector('[data-testid="agent-permission-card"]')?.textContent).toContain('권한 요청');
    expect(container.querySelector('[data-testid="agent-permission-waited"]')?.textContent).toBe('1분째 기다림');
    expect(line()).toBe(NOT_OPENABLE_KO);
    expect(container.textContent).not.toContain('페어링된 폰');
    expect(container.textContent).not.toContain('터미널에서만');
    expect(container.querySelector('[data-testid="agent-permission-tool-unread"]')?.textContent).toBe('무엇을 요청했는지는 그 컴퓨터에서 볼 수 있어요');
  });

  it('[5195] an unsealed terminal-only row that still carries its words (an older computer) is the terminal\'s own question: its tool is named and the old line stays', async () => {
    installShell();
    await render([terminal({ recipient_reason: 'no_paired_phone' })]); // the default row names «Bash» and a summary
    expect(line()).toBe('이 요청은 그 컴퓨터의 터미널에서만 답할 수 있어요');
    expect(container.querySelector('[data-testid="agent-permission-tool"]')?.textContent).toBe('Bash');
    expect(container.querySelector('[data-testid="agent-permission-tool-unread"]')).toBeNull();
  });

  it('[4972] an ENDED card whose words the server let go: the agent and its state — no «see it in the terminal» line, no summary box, no folder', async () => {
    await render([req({ state: 'expired', tool: null, tool_name: null, summary: null, workdir: null, answerable: false, session_key: null, input_hash: null, expires_at: new Date(Date.now() - 5 * 60_000).toISOString() })]);
    expect(container.querySelector('[data-testid="agent-permission-card"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="agent-permission-tool"]')).toBeNull();
    expect(container.querySelector('[data-testid="agent-permission-tool-unread"]')).toBeNull();
    expect(container.querySelector('.font-mono')).toBeNull();
    expect(container.textContent).not.toContain('터미널에서 볼 수 있어요');
  });

  it('[4972] answering a card whose tool name is gone says what was done and nothing after the dot', async () => {
    installShell();
    await render([req({ tool: null, tool_name: null, summary: null })]);
    await press('허용');
    expect(phoneLines()).toEqual(['허용했어요']);
  });

  it('a tool not read: where to see it in its place, no summary box, no made-up name', async () => {
    await render([terminal({ tool: null, tool_name: null, summary: null })]);
    expect(container.querySelector('[data-testid="agent-permission-tool"]')).toBeNull();
    expect(container.querySelector('[data-testid="agent-permission-tool-unread"]')?.textContent).toBe('무엇을 요청했는지는 그 컴퓨터에서 볼 수 있어요'); // [5195] the same card's two lines say the same place (the computer), not «terminal» in one and «computer» in the other
    expect(container.querySelector('.font-mono')).toBeNull();
    expect(line()).toBe(NOT_OPENABLE_KO);
  });

  it('reads in English', async () => {
    await render([terminal({ tool: null, tool_name: null, summary: null })], 'en');
    expect(container.querySelector('[data-testid="agent-permission-tool-unread"]')?.textContent).toBe('What it asks is shown on that computer');
    expect(line()).toBe("This request can't be opened here — answer it on that computer. If this keeps happening, pair your phone with that computer again");
  });

  // [5195 AC2] the computer posts a words-less placeholder for an ORDINARY request when it cannot seal it to a phone it trusts; its own window answers that one with [허용] · [거부]. The card must not say a terminal is the only place.
  it('[5195] a row with no words says it cannot be opened here and to answer on that computer', async () => {
    await render([terminal({ tool: null, tool_name: null, summary: null })]);
    expect(line()).toBe(NOT_OPENABLE_KO);
    expect(line()).toContain('그 컴퓨터에서 답해 주세요');
    expect(line()).toContain('다시 페어링');
    expect(line()).not.toContain('터미널');
    // the SAME card also says where to see what it asks: the same place, no «terminal» anywhere on the card
    expect(container.querySelector('[data-testid="agent-permission-tool-unread"]')?.textContent).toBe('무엇을 요청했는지는 그 컴퓨터에서 볼 수 있어요');
    expect(container.querySelector('[data-testid="agent-permission-card"]')?.textContent).not.toContain('터미널');
  });

  // [5195] the tool line follows the ROW (an unsealed terminal-only row = the computer's placeholder), not the line above it: off / lost cards must not say «terminal» either
  it('[5195] an unsealed no-words row says «that computer» in its tool line whatever line the card shows (off · lost · expired window excluded)', async () => {
    for (const over of [{ remote_control_off: true }, { device_reachable: false }] as Array<Partial<PermissionRequest>>) {
      await render([terminal({ tool: null, tool_name: null, summary: null, ...over })]);
      expect(container.querySelector('[data-testid="agent-permission-tool-unread"]')?.textContent).toBe('무엇을 요청했는지는 그 컴퓨터에서 볼 수 있어요');
      expect(container.querySelector('[data-testid="agent-permission-card"]')?.textContent ?? '').not.toContain('터미널에서 볼');
    }
  });

  it('[5195] the guest desktop app (a COMPUTER) is not told to pair «a phone» on a row it cannot open', async () => {
    const ua = vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Sprintable/0.2.264 Chrome/140.0.0.0 Electron/44.4.5 Safari/537.36');
    try {
      await act(async () => { root.unmount(); }); root = createRoot(container); installShell();
      await render([terminal({ tool: null, tool_name: null, summary: null })]);
      expect(line()).toBe(koMessages.agentPermissions.line.notOpenableOnComputer);
      expect(line()).not.toMatch(/폰|phone/i);
      __resetPhoneBridgeForTest();
      for (const m of [koMessages, enMessages]) expect(m.agentPermissions.line.notOpenableOnComputer).not.toMatch(/폰|phone/i);
    } finally { ua.mockRestore(); }
  });

  it('[5195] a SEALED terminal-only row keeps its own line — a question that really is the terminal\'s', async () => {
    await render([terminal({ tool: null, tool_name: null, summary: null, sealed: true })]);
    expect(line()).toBe('이 요청은 그 컴퓨터의 터미널에서만 답할 수 있어요');
  });
});

describe('[4589] a request waiting while «원격 제어» is off (Yuna 4589-remote-off-card.md)', () => {
  const off = (over: Partial<PermissionRequest> = {}) =>
    req({ remote_control_off: true, answerable: false, session_key: null, input_hash: null, ...over });
  const line = () => container.querySelector('[data-testid="agent-permission-line"]')?.textContent;
  const OFF_KO = '원격 제어가 꺼져 있어 여기서는 답할 수 없어요 — 그 컴퓨터의 터미널에서 답해 주세요';

  it('the line order: expired > remoteControlOff > unknown > terminalOnly > noPairedPhone > answerOnPhone', async () => {
    const { permissionLine } = await import('@/lib/agent-permissions');
    const rows: Array<[Partial<PermissionRequest>, string]> = [
      [{ state: 'expired', remote_control_off: true, device_reachable: false }, 'expired'],
      [{ remote_control_off: true, device_reachable: false }, 'remoteControlOff'], // off silences the computer too — not «lost»
      [{ remote_control_off: true, recipient_reason: 'no_paired_phone' }, 'remoteControlOff'],
      [{ remote_control_off: true }, 'remoteControlOff'],
      // rebase onto 4590: off comes before a terminal-only question too (turning it on again leaves the terminal line)
      [{ remote_control_off: true, terminal_only: true }, 'remoteControlOff'],
      [{ remote_control_off: false, terminal_only: true, sealed: true }, 'terminalOnly'], // [5195] only a row whose words are sealed is a question the terminal answers
      [{ remote_control_off: false, terminal_only: true, tool: null, tool_name: null, summary: null }, 'notOpenable'], // [5195] a words-less row says only that it cannot be opened here
      [{ device_reachable: false }, 'unknown'],
      [{ remote_control_off: false }, 'answerOnPhone'],
    ];
    expect(rows.map(([over]) => permissionLine(req(over)))).toEqual(rows.map(([, want]) => want));
  });

  it('inside the phone app: «권한 요청» · still waiting · no button · the off line — never «연결이 끊겨», no link in the card', async () => {
    installShell();
    await render([off({ device_reachable: false })]);
    expect(buttons()).toEqual([]);
    expect(container.querySelector('[data-testid="agent-permission-card"]')?.textContent).toContain('권한 요청');
    expect(container.querySelector('[data-testid="agent-permission-waited"]')?.textContent).toBe('1분째 기다림');
    expect(line()).toBe(OFF_KO);
    expect(container.textContent).not.toContain('연결이 끊겨');
  });

  it('turned on again: the next read brings the buttons back (the row was never withdrawn)', async () => {
    installShell();
    await render([off()]);
    expect(buttons()).toEqual([]);
    await act(async () => { root.unmount(); });
    root = createRoot(container);
    installShell();
    await render([req()]); // the same row, read after it was turned on
    expect(buttons()).toEqual(['허용', '거부']);
  });

  it('reads in English', async () => {
    await render([off()], 'en');
    expect(line()).toBe("Remote control is off, so it can't be answered here — answer in that computer's terminal");
  });
});
