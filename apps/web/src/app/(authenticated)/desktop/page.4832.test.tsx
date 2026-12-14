// @vitest-environment jsdom
//
// story 4832 — the two remote-control pages (`/desktop/remote` — the confirm the app opens with `#code=…`; `/desktop/remote-on` — the band's «켜기») are one line of guidance on the
// app's own (local) server: it has no middle server for a phone to relay through, so there is no remote control to turn on. A hosted server draws the page it drew before.
// The pages ask `isEmbeddedServer()` and name no variable; that one helper is stood in for here (story 4825's guard lets only the reading code and the tests that must SET the
// deployment variable name it — and the helper's own test pins the exact value).
import { describe, expect, it, vi } from 'vitest';

const embedded = vi.hoisted(() => ({ on: false, serverHost: false }));
vi.mock('@/lib/embedded-api-origin', () => ({ isEmbeddedServer: () => embedded.on || embedded.serverHost, isServerHost: () => embedded.serverHost }));
vi.mock('@/components/desktop/desktop-remote-confirm', () => ({ DesktopRemoteConfirm: () => null }));
vi.mock('@/components/desktop/desktop-remote-on', () => ({ DesktopRemoteOn: () => null }));

type Page = { default: () => { props: { children: { type: unknown } } } };

describe('[SID:4832] /desktop/remote · /desktop/remote-on in local mode', () => {
  // story 5185 (12-14): `/desktop/remote-on` is NOT in this list any more — the app's own server has its own phone relay now, and the band's [켜고 페어링] ends on this page (see the test below)
  it.each([
    ['./remote/page', 'DesktopRemoteConfirm', '@/components/desktop/desktop-remote-confirm'],
  ])('%s: the guidance line on the local server, the page\'s own component on any other', async (page, compName, compPath) => {
    const { PhoneRelayLocalNotice } = await import('@/components/desktop/phone-relay-local-notice');
    const comp = ((await import(compPath)) as Record<string, unknown>)[compName];
    const mod = (await import(page)) as Page;
    embedded.on = true;
    expect(mod.default().props.children.type).toBe(PhoneRelayLocalNotice);
    embedded.on = false;
    expect(mod.default().props.children.type).toBe(comp);
    // story 5024 (AC2): a SERVER HOST is the middle server — its owner turns the org's remote control on here, so the page's own component is drawn (not the local guidance)
    embedded.serverHost = true;
    expect(mod.default().props.children.type).toBe(comp);
    embedded.serverHost = false;
  });
});

// story 5185 (PO 12-14): the app's window says «the organization's remote control is off» and its [켜고 페어링] opens `/desktop/remote-on#then=pair`. On the app's own server that page used to be the guidance line «no remote
// control here» (story 4832; commit a179a51f8 · the phone relay did not reach the app's own server then) — a dead end now that it has its own relay (relay2), which stays paused until the switch is on. The page draws its own component there.
describe('[SID:5185] /desktop/remote-on on the app\'s own server', () => {
  it('draws the page\'s own component (the owner\'s [켜기]) — on the app\'s own server, on a server host and on a hosted server alike; never the guidance line', async () => {
    const { PhoneRelayLocalNotice } = await import('@/components/desktop/phone-relay-local-notice');
    const { DesktopRemoteOn } = await import('@/components/desktop/desktop-remote-on');
    const mod = (await import('./remote-on/page')) as Page;
    for (const [on, serverHost] of [[true, false], [false, true], [false, false]] as const) {
      embedded.on = on; embedded.serverHost = serverHost;
      expect(mod.default().props.children.type, `embedded ${String(on)} · server host ${String(serverHost)}`).toBe(DesktopRemoteOn);
      expect(mod.default().props.children.type).not.toBe(PhoneRelayLocalNotice);
    }
    embedded.on = false; embedded.serverHost = false;
  });
});
