// @vitest-environment jsdom
//
// story 5227 (goal 6 · the phone · D2) — «설정 › 이 폰 › 컴퓨터와 채팅하기»: only a computer the phone says it can add a chat key for is drawn; one press runs the whole try (fingerprint · wait · the shell's result);
// leaving the screen ends the wait. The shell is a fake that records every call; the server is asked only for the computer list — the chat-add ask never goes through it (the shell carries it over the data door).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import enMessages from '../../../messages/en.json';
import { PhoneBridgeContext } from '@/components/providers/phone-bridge-context';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const requests: Array<{ method: string; url: string }> = [];
vi.mock('@/lib/db/client', () => ({
  fetchWithAuth: async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'; requests.push({ method, url });
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (url === '/api/remote-devices') return json(200, { devices: [{ id: 'phone-key-1', confirm_number: '324 642' }] });
    if (url.startsWith('/api/desktop/startable')) return json(200, { remote_control: true, computers: [
      { setup_id: 'setup-a', device_name: 'Studio Mac', reachable: true, agents: [] }, { setup_id: 'setup-b', device_name: 'Office Mac', reachable: true, agents: [] }] });
    return json(404, { error: 'not_found' });
  },
}));
import { ChatAddCard } from './chat-add-card';

let host: HTMLDivElement; let root: Root;
beforeEach(() => { vi.useFakeTimers(); requests.length = 0; host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); vi.useRealTimers(); });

type Answer = { id: string; ok: boolean; code?: string; [k: string]: unknown };
interface Shell { calls: Array<{ type: string; args: Record<string, unknown> }>; status: Record<string, string>; ask: () => Promise<Answer>; answerState: string; pendingLooks: number }
function shell(over: Partial<Shell> = {}): Shell & { call: (type: string, args?: Record<string, unknown>) => Promise<Answer> } {
  const s: Shell = { calls: [], status: { 'setup-a': 'can_add', 'setup-b': 'has_chat' }, ask: async () => ({ id: 'a', ok: true, command_id: 'pressKey12' }), answerState: 'ok', pendingLooks: 1, ...over };
  return { ...s, call: async (type, args = {}) => {
    s.calls.push({ type, args });
    if (type === 'device.key.info') return { id: 'k', ok: true, key_number: '324 642' };
    if (type === 'chat_add.status') return { id: 's', ok: true, state: s.status[String(args.setup_id)] ?? 'no_pin' };
    if (type === 'chat_add.ask') return s.ask();
    if (type === 'chat_add.result') { if (s.pendingLooks > 0) { s.pendingLooks -= 1; return { id: 'r', ok: true, pending: true }; } return { id: 'r', ok: true, chat_state: s.answerState }; }
    return { id: 'e', ok: true };
  } };
}
async function draw(call: (type: string, args?: Record<string, unknown>) => Promise<Answer>, opts: { inPhoneApp?: boolean; messages?: typeof koMessages; locale?: string } = {}) {
  await act(async () => {
    root.render(
      <PhoneBridgeContext.Provider value={{ inPhoneApp: opts.inPhoneApp ?? true, phoneCall: call }}>
        <NextIntlClientProvider locale={opts.locale ?? 'ko'} messages={opts.messages ?? koMessages} timeZone="UTC"><ChatAddCard /></NextIntlClientProvider>
      </PhoneBridgeContext.Provider>,
    );
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  return host;
}
const q = (id: string) => host.querySelector(`[data-testid="${id}"]`);
const qa = (id: string) => [...host.querySelectorAll(`[data-testid="${id}"]`)];
const tick = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const chatAddRequests = () => requests.filter((r) => r.url.includes('chat-add'));

describe('[SID:5227] ChatAddCard — add the chat key to a computer this phone is already paired with', () => {
  it('draws only the computers the phone says it can add a key for', async () => {
    const sh = shell(); await draw(sh.call);
    expect(qa('chat-add-row')).toHaveLength(1);
    expect(q('chat-add-name')?.textContent).toBe('Studio Mac');
    expect(host.querySelector('h2')?.textContent).toBe(koMessages.settings.chatAddTitle);
    expect(q('chat-add-press')?.textContent).toBe(koMessages.settings.chatAddPress);
  });

  it('draws nothing at all when no computer can take a key (none paired · all already chat) and nothing outside the phone app', async () => {
    const none = shell({ status: { 'setup-a': 'has_chat', 'setup-b': 'no_pin' } }); await draw(none.call);
    expect(host.innerHTML).toBe('');
    await act(async () => { root.unmount(); }); root = createRoot(host);
    const outside = shell(); await draw(outside.call, { inPhoneApp: false });
    expect(host.innerHTML).toBe(''); expect(outside.calls).toHaveLength(0);
  });

  it('a press runs the try: fingerprint line, then the computer line, then «on» — and the button is gone', async () => {
    const sh = shell({ pendingLooks: 2 });
    await draw(sh.call);
    await act(async () => { (q('chat-add-press') as HTMLButtonElement).click(); });
    await tick(0);
    expect(q('chat-add-waiting')?.textContent).toBe(koMessages.settings.chatAddWaiting);
    expect(q('chat-add-cancel')).not.toBeNull();
    await tick(1000); await tick(1000); await tick(1000);
    expect(q('chat-add-result')?.textContent).toBe(koMessages.settings.chatAddAdded);
    expect(q('chat-add-press')).toBeNull();
    expect(sh.calls.filter((c) => c.type.startsWith('chat_add.') && c.type !== 'chat_add.status').map((c) => c.type)).toEqual(['chat_add.ask', 'chat_add.result', 'chat_add.result', 'chat_add.result']);
    expect(chatAddRequests()).toEqual([]); // (the page sends nothing to a server for the ask)
    const seen = sh.calls.length; await tick(10_000); expect(sh.calls).toHaveLength(seen); // (nothing is looked for after the answer)
  });

  it('[그만두기] ends the wait at once: no further look, the shell told, the button back and no failure line', async () => {
    const sh = shell({ pendingLooks: 99 }); await draw(sh.call);
    await act(async () => { (q('chat-add-press') as HTMLButtonElement).click(); });
    await tick(2000); const looks = () => sh.calls.filter((c) => c.type === 'chat_add.result'); const before = looks().length; expect(before).toBeGreaterThan(0);
    await act(async () => { (q('chat-add-cancel') as HTMLButtonElement).click(); });
    await tick(0);
    expect(q('chat-add-press')).not.toBeNull(); expect(q('chat-add-result')).toBeNull();
    await tick(20_000); expect(looks()).toHaveLength(before);
    expect(sh.calls.filter((c) => c.type === 'chat_add.end')).toHaveLength(1);
  });

  it('leaving the screen while it waits ends the wait the same way (no look after it)', async () => {
    const sh = shell({ pendingLooks: 99 }); await draw(sh.call);
    await act(async () => { (q('chat-add-press') as HTMLButtonElement).click(); });
    await tick(2000); const looks = () => sh.calls.filter((c) => c.type === 'chat_add.result'); const before = looks().length;
    await act(async () => { root.unmount(); }); root = createRoot(host);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(looks()).toHaveLength(before);
    expect(sh.calls.filter((c) => c.type === 'chat_add.end')).toHaveLength(1);
  });

  it('one try at a time: the other computer\'s button is off while one runs', async () => {
    const sh = shell({ status: { 'setup-a': 'can_add', 'setup-b': 'can_add' }, pendingLooks: 99 }); await draw(sh.call);
    expect(qa('chat-add-press')).toHaveLength(2);
    await act(async () => { (qa('chat-add-press')[0] as HTMLButtonElement).click(); });
    await tick(0);
    expect((qa('chat-add-press')[0] as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { (qa('chat-add-cancel')[0] as HTMLButtonElement).click(); });
  });

  it('two presses in the same instant make ONE try (one fingerprint window, one ask)', async () => {
    const sh = shell({ pendingLooks: 99 }); await draw(sh.call);
    const press = q('chat-add-press') as HTMLButtonElement;
    await act(async () => { press.click(); press.click(); });
    await tick(0);
    expect(sh.calls.filter((c) => c.type === 'chat_add.ask')).toHaveLength(1);
    await act(async () => { (q('chat-add-cancel') as HTMLButtonElement).click(); });
  });

  it.each([
    ['presence_declined', 'chatAddDeclined'], ['lid_closed', 'chatAddMacUnavailable'], ['pins_full', 'chatAddFull'], ['out_of_time', 'chatAddTimedOut'],
  ])('the computer says %s → the line %s (ko and en both exist)', async (state, key) => {
    const sh = shell({ answerState: state, pendingLooks: 0 });
    await draw(sh.call);
    await act(async () => { (q('chat-add-press') as HTMLButtonElement).click(); });
    await tick(1000);
    const ko = (koMessages.settings as Record<string, string>)[key]; const en = (enMessages.settings as Record<string, string>)[key];
    expect(q('chat-add-result')?.textContent).toBe(ko);
    expect(en).toBeTruthy(); expect(en).not.toBe(ko);
    expect(q('chat-add-press')).not.toBeNull(); // (the person may press again)
  });

  it('no ready connection to that computer (the shell says not_reachable) is the «not connected» line, and no look follows', async () => {
    const sh = shell({ ask: async () => ({ id: 'a', ok: false, why: 'not_reachable' }) }); await draw(sh.call);
    await act(async () => { (q('chat-add-press') as HTMLButtonElement).click(); });
    await tick(0);
    expect(q('chat-add-result')?.textContent).toBe(koMessages.settings.chatAddUnreachable);
    expect(sh.calls.some((c) => c.type === 'chat_add.result')).toBe(false);
  });

  it('a refused fingerprint is no failure line and asks for nothing more', async () => {
    const sh = shell({ ask: async () => ({ id: 'a', ok: false, why: 'cancelled' }) }); await draw(sh.call);
    await act(async () => { (q('chat-add-press') as HTMLButtonElement).click(); });
    await tick(0);
    expect(q('chat-add-result')).toBeNull(); expect(q('chat-add-press')).not.toBeNull();
    expect(sh.calls.some((c) => c.type === 'chat_add.result')).toBe(false);
  });
});
