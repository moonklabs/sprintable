// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import enMessages from '../../../messages/en.json';
import { __resetDesktopAppForTest, RELAY_ADDRESS_WAIT_MS, relayAddressNow, writeRelayAddress, type SprintableDesktop } from '@/lib/desktop-app';
import { RelayAddressRow } from './relay-address-row';

// story 5185 (relay stage 2, computer side): the relay address row of the own server's settings — the address now (default or the person's), a text to change it, and what the app answered. The app asks the person in its own box
// and keeps the OLD address when it refuses: the row shows only the address the app says it KEPT.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const r = enMessages.desktop.appSettings.relayAddress;
const k = koMessages.desktop.appSettings.relayAddress;

const DEFAULT = 'wss://relay.sprintable.ai';
const VIEW = { address: DEFAULT, own: false, default: DEFAULT } as const;
let mounts = 0; // (each mount is a fresh row: the row keeps the view it was given at its start)
let container: HTMLDivElement;
let root: Root;
const el = (id: string) => container.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const flush = async () => { for (let i = 0; i < 8; i += 1) await act(async () => { await Promise.resolve(); }); };
const bridgeOf = (set: (a: string | null) => Promise<unknown>, view: unknown = VIEW) => Object.freeze({ inApp: true, relayAddress: view, setRelayAddress: vi.fn(set) }) as unknown as SprintableDesktop & { setRelayAddress: ReturnType<typeof vi.fn> };
async function mount(b: SprintableDesktop, locale: 'ko' | 'en' = 'ko') {
  await act(async () => { root.render(<NextIntlClientProvider locale={locale} messages={locale === 'ko' ? koMessages : enMessages} timeZone="UTC"><RelayAddressRow key={(mounts += 1)} bridge={b} /></NextIntlClientProvider>); });
}
const type = async (value: string) => {
  const input = el('relay-address-input') as HTMLInputElement;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); });
};
const press = async (id: string) => { await act(async () => { el(id)!.click(); }); await flush(); };

beforeEach(() => { __resetDesktopAppForTest(); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { vi.useRealTimers(); await act(async () => { root.unmount(); }); container.remove(); __resetDesktopAppForTest(); });

describe('[SID:5185] the row draws what the app says', () => {
  it('the default address says it is the default; the person\'s own says it is theirs and offers the way back (ko · en)', async () => {
    await mount(bridgeOf(async () => ({ ok: true, ...VIEW })));
    expect(el('relay-address-current')!.textContent).toContain(`지금 주소: ${DEFAULT}`); expect(el('relay-address-kind')!.textContent).toBe(k.isDefault); expect(el('relay-address-reset')).toBeNull();
    await mount(bridgeOf(async () => ({ ok: true, ...VIEW }), { address: 'wss://a.example.com', own: true, default: DEFAULT }), 'en');
    expect(el('relay-address-current')!.textContent).toContain('Current address: wss://a.example.com'); expect(el('relay-address-kind')!.textContent).toBe(r.isOwn); expect(el('relay-address-reset')).not.toBeNull();
  });
  it('an app with no hand (a hosted server\'s window · an older app) or a value that is not the shape draws nothing', async () => {
    await mount(Object.freeze({ inApp: true }) as unknown as SprintableDesktop); expect(el('relay-address-row')).toBeNull();
    for (const bad of [{ address: '', own: false, default: DEFAULT }, { address: 'wss://a b', own: false, default: DEFAULT }, { address: 'wss://a.example.com', own: 'yes', default: DEFAULT }, null, 'x', [VIEW]]) {
      await mount(bridgeOf(async () => ({ ok: true, ...VIEW }), bad)); expect(el('relay-address-row'), JSON.stringify(bad)).toBeNull();
    }
    expect(relayAddressNow(Object.freeze({ inApp: true, relayAddress: VIEW }) as unknown as SprintableDesktop)).toBeNull(); // (the value without the hand is no row)
  });
});

describe('[SID:5185] changing it', () => {
  it('[바꾸기] is off for an empty text; the text goes to the app trimmed; what is drawn after is the address the app KEPT', async () => {
    const b = bridgeOf(async () => ({ ok: true, address: 'wss://relay-dev.sprintable.ai:8443', own: true, default: DEFAULT }));
    await mount(b);
    expect((el('relay-address-change') as HTMLButtonElement).disabled).toBe(true);
    await type('   '); expect((el('relay-address-change') as HTMLButtonElement).disabled).toBe(true);
    await type('  Relay-Dev.Sprintable.ai:8443  '); expect((el('relay-address-change') as HTMLButtonElement).disabled).toBe(false);
    await press('relay-address-change');
    expect(b.setRelayAddress).toHaveBeenCalledWith('Relay-Dev.Sprintable.ai:8443');
    expect(el('relay-address-current')!.textContent).toContain('wss://relay-dev.sprintable.ai:8443'); // (the app's normalised spelling, not the typed one)
    expect(el('relay-address-line')!.textContent).toContain(k.saved); expect((el('relay-address-input') as HTMLInputElement).value).toBe('');
    expect(el('relay-address-reset')).not.toBeNull();
  });
  it.each([['invalid', 'invalid'], ['declined', 'declined'], ['busy', 'busyOther'], ['failed', 'failed'], ['something_else', 'failed']] as const)('the app said %s: the line says it and the address stays', async (code, key) => {
    await mount(bridgeOf(async () => ({ ok: false, code, ...VIEW })));
    await type('wss://x.example.com'); await press('relay-address-change');
    expect(el('relay-address-line')!.textContent).toContain(k[key]); expect(el('relay-address-current')!.textContent).toContain(DEFAULT); expect(el('relay-address-kind')!.textContent).toBe(k.isDefault);
  });
  it('the way back sends null (the default) and shows what the app kept', async () => {
    const b = bridgeOf(async (a) => ({ ok: true, ...(a === null ? VIEW : { address: 'wss://a.example.com', own: true, default: DEFAULT }) }), { address: 'wss://a.example.com', own: true, default: DEFAULT });
    await mount(b); await press('relay-address-reset');
    expect(b.setRelayAddress).toHaveBeenCalledWith(null); expect(el('relay-address-kind')!.textContent).toBe(k.isDefault); expect(el('relay-address-reset')).toBeNull();
  });
  it('while the app\'s own box is open the row waits (one question at a time) and says so', async () => {
    let release: (v: unknown) => void = () => undefined;
    const b = bridgeOf(() => new Promise((res) => { release = res; }));
    await mount(b); await type('wss://x.example.com'); await press('relay-address-change');
    expect(el('relay-address-busy')!.textContent).toBe(k.busy); expect((el('relay-address-change') as HTMLButtonElement).disabled).toBe(true); expect(b.setRelayAddress).toHaveBeenCalledTimes(1);
    await act(async () => { release({ ok: true, address: 'wss://x.example.com', own: true, default: DEFAULT }); }); await flush();
    expect(el('relay-address-busy')).toBeNull(); expect(el('relay-address-kind')!.textContent).toBe(k.isOwn);
  });
});

describe('[SID:5185 · codex round] two presses in one tick · a late answer · the row after the wait', () => {
  it('two presses in the same tick send ONE write', async () => {
    const b = bridgeOf(() => new Promise(() => undefined));
    await mount(b); await type('wss://x.example.com');
    await act(async () => { el('relay-address-change')!.click(); el('relay-address-change')!.click(); });
    expect(b.setRelayAddress).toHaveBeenCalledTimes(1);
  });
  it('after the wait ran out the row is free again and says «failed»; an answer that comes later is drawn (the app changed the address)', async () => {
    vi.useFakeTimers();
    let release: (v: unknown) => void = () => undefined;
    const b = bridgeOf(() => new Promise((res) => { release = res; }));
    await mount(b); await type('wss://x.example.com');
    await act(async () => { el('relay-address-change')!.click(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(RELAY_ADDRESS_WAIT_MS + 1); });
    expect(el('relay-address-busy')).toBeNull(); expect(el('relay-address-line')!.textContent).toContain(k.failed); expect(el('relay-address-kind')!.textContent).toBe(k.isDefault);
    await act(async () => { release({ ok: true, address: 'wss://x.example.com', own: true, default: DEFAULT }); await Promise.resolve(); });
    expect(el('relay-address-kind')!.textContent).toBe(k.isOwn); expect(el('relay-address-current')!.textContent).toContain('wss://x.example.com'); expect(el('relay-address-line')!.textContent).toContain(k.saved);
  });
  it('the 64-character address is the longest the shape takes', () => {
    const at = (n: number) => relayAddressNow(Object.freeze({ inApp: true, relayAddress: { address: 'a'.repeat(n), own: true, default: DEFAULT }, setRelayAddress: async () => ({}) }) as unknown as SprintableDesktop);
    expect(at(64)).not.toBeNull(); expect(at(65)).toBeNull();
  });
});

describe('[SID:5185] the wait for the app\'s answer', () => {
  it('a hand that never answers ends as «no answer» after a person\'s time, never busy for good', async () => {
    vi.useFakeTimers();
    const b = bridgeOf(() => new Promise(() => undefined));
    const p = writeRelayAddress('wss://x.example.com', b);
    await vi.advanceTimersByTimeAsync(RELAY_ADDRESS_WAIT_MS - 1); let done = false; void p.then(() => { done = true; }); await Promise.resolve(); expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(2); expect(await p).toEqual({ kind: 'error' });
    expect(RELAY_ADDRESS_WAIT_MS).toBeGreaterThanOrEqual(60_000); // (the app asks the PERSON first)
  });
  it('an answer in no known shape · a throw · no hand are «error»; a refusal keeps the shape it was given', async () => {
    expect(await writeRelayAddress('x', bridgeOf(async () => 'ok'))).toEqual({ kind: 'error' });
    expect(await writeRelayAddress('x', bridgeOf(async () => { throw new Error('x'); }))).toEqual({ kind: 'error' });
    expect(await writeRelayAddress('x', Object.freeze({ inApp: true }) as unknown as SprintableDesktop)).toEqual({ kind: 'error' });
    expect(await writeRelayAddress('x', bridgeOf(async () => ({ ok: true })))).toEqual({ kind: 'error' }); // (a yes with no address is not a yes)
    expect(await writeRelayAddress('x', bridgeOf(async () => ({ ok: false, code: 'declined', address: '', own: false, default: '' })))).toEqual({ kind: 'refused', code: 'declined', address: null });
  });
});
