// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import enMessages from '../../../messages/en.json';
import { __resetDesktopAppForTest } from '@/lib/desktop-app';
import { DesktopThisComputerCard } from './desktop-this-computer-card';

// story 5141 (선생님 12-04: «앱 현재 버전을 확인할 수 없는 거 자체가 정신병»): inside the desktop app the «이 컴퓨터» card ALWAYS says which build this is — «버전 0.2.N» when the app gives it, and when it gives none the card says so:
// «an older app that does not tell its version» + [새로 받기] (the public download of THIS channel's build). The page never invents a number, and an older app is never left with a silently missing line.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;
const render = (locale: 'ko' | 'en' = 'ko') => act(async () => { root.render(<NextIntlClientProvider locale={locale} messages={locale === 'ko' ? koMessages : enMessages} timeZone="UTC"><DesktopThisComputerCard bridge={(window as unknown as { sprintableDesktop: never }).sprintableDesktop} /></NextIntlClientProvider>); });
const q = (id: string) => container.querySelector(`[data-testid="${id}"]`);
const setBridge = (b: unknown) => { (window as unknown as { sprintableDesktop?: unknown }).sprintableDesktop = b; };
const bridge = (over: Record<string, unknown> = {}) => Object.freeze({
  inApp: true as const, device: Object.freeze({ name: '테스트 MacBook' }), runtimes: Object.freeze([]),
  pickFolder: async () => null, startHere: async () => ({ ok: true as const }), setProjectFolder: async () => ({ ok: true as const }),
  startUpdate: vi.fn(async (..._a: unknown[]) => ({ ok: true as const })), subscribeUpdate: (l: (o: unknown) => void) => { l(over.update ?? null); return () => undefined; },
  ...over,
});
beforeEach(() => { __resetDesktopAppForTest(); setBridge(undefined); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); setBridge(undefined); __resetDesktopAppForTest(); });

describe('[SID:5141] the «이 컴퓨터» card says which build this is — or says it cannot', () => {
  it('⭐AC1 an app that gives its version: «버전 0.2.149» and NO old-app line (both languages)', async () => {
    for (const lang of ['ko', 'en'] as const) {
      __resetDesktopAppForTest(); setBridge(bridge({ appVersion: '0.2.149' })); await render(lang);
      const messages = lang === 'ko' ? koMessages : enMessages;
      expect(q('desktop-this-computer-version')?.textContent, lang).toBe(messages.desktop.versionLabel.replace('{version}', '0.2.149'));
      expect(q('desktop-this-computer-old-app'), lang).toBeNull();
    }
  });
  it('⭐AC1 an app that gives NO version (an older app): the old-app line + [새로 받기] to this channel\'s public download — and no version line, no number', async () => {
    setBridge(bridge()); await render('ko');
    expect(q('desktop-this-computer-version')).toBeNull();
    const line = q('desktop-this-computer-old-app');
    expect(line?.textContent).toContain(koMessages.desktop.oldAppNoVersion);
    const get = q('desktop-this-computer-old-app-get') as HTMLAnchorElement;
    expect(get.textContent).toBe(koMessages.desktop.oldAppGet);
    expect(get.getAttribute('href')).toBe('/desktop/get/macos'); // the channel's own redirect (the sign-in page offers the same) — never an address the page made up
    expect(line?.textContent ?? '').not.toMatch(/\d+\.\d+\.\d+/);
    await render('en');
    expect(q('desktop-this-computer-old-app')?.textContent).toContain(enMessages.desktop.oldAppNoVersion);
    expect(q('desktop-this-computer-old-app-get')?.textContent).toBe(enMessages.desktop.oldAppGet);
  });
  it('a build string that is not a short string counts as «no version» (the page does not show what it cannot trust)', async () => {
    for (const bad of ['', 12, null, 'x'.repeat(65)]) {
      __resetDesktopAppForTest(); setBridge(bridge({ appVersion: bad })); await render();
      expect(q('desktop-this-computer-version'), String(bad)).toBeNull();
      expect(q('desktop-this-computer-old-app'), String(bad)).not.toBeNull();
    }
  });
  it('the words do not claim more than the page knows: «may be an older one» (a missing or unusable version is not proof of an old build — codex 5141)', () => {
    expect(koMessages.desktop.oldAppNoVersion).toMatch(/오래된 앱일 수 있어요/); expect(enMessages.desktop.oldAppNoVersion).toMatch(/may be an older/);
  });
  it('the words say it plainly: no internal word (appVersion · bridge · channel · DMG) in either language', () => {
    for (const m of [koMessages.desktop, enMessages.desktop]) expect(`${m.oldAppNoVersion} ${m.oldAppGet}`).not.toMatch(/appVersion|bridge|channel|DMG|manifest|브리지|채널/i);
  });
  it('the old-app line sits beside the update line, never replaces it: an older app that DOES have the update path still shows its offer', async () => {
    setBridge(bridge({ update: { version: '0.2.150', phase: 'available' } })); await render();
    expect(q('desktop-this-computer-old-app')).not.toBeNull(); expect(q('desktop-update-line')).not.toBeNull();
  });
});
