// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import enMessages from '../../../messages/en.json';
import { __resetDesktopAppForTest, appUpdateOfferOf, desktopApp } from '@/lib/desktop-app';
import { DesktopThisComputerCard } from './desktop-this-computer-card';

// story 5142 (PO 12-04 «A 먼저»): the customer's app does not update itself — it TELLS «새 버전이 나왔어요» and the button says «새 버전 받기» (it opens the download page). The page adds no words of its own about restarting.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement; let root: Root;
const render = (locale: 'ko' | 'en' = 'ko') => act(async () => { root.render(<NextIntlClientProvider locale={locale} messages={locale === 'ko' ? koMessages : enMessages} timeZone="UTC"><DesktopThisComputerCard bridge={desktopApp()!} /></NextIntlClientProvider>); });
const q = (id: string) => container.querySelector(`[data-testid="${id}"]`);
const setBridge = (b: unknown) => { (window as unknown as { sprintableDesktop?: unknown }).sprintableDesktop = b; };
let push: (o: unknown) => void = () => undefined;
const bridge = (update: unknown) => Object.freeze({
  inApp: true as const, device: Object.freeze({ name: '테스트 MacBook' }), appVersion: '0.2.512 (abcdef1)', runtimes: Object.freeze([]),
  pickFolder: async () => null, startHere: async () => ({ ok: true as const }), setProjectFolder: async () => ({ ok: true as const }),
  startUpdate: vi.fn(async (..._a: unknown[]) => ({ ok: true as const })),
  subscribeUpdate: (l: (o: unknown) => void) => { push = l; l(update); return () => undefined; },
});
beforeEach(() => { __resetDesktopAppForTest(); setBridge(undefined); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); setBridge(undefined); __resetDesktopAppForTest(); });

describe('[SID:5142] the card in the customer\'s app (notice only)', () => {
  it('⭐a notice (mode download): «새 버전이 나왔어요 · 0.2.513» and the button «새 버전 받기» — not «지금 업데이트»; one press hands it to the app with no argument', async () => {
    const b = bridge({ version: '0.2.513', phase: 'available', mode: 'download' }); setBridge(b); await render();
    expect(q('desktop-update-text')!.textContent).toBe('새 버전이 나왔어요 · 0.2.513');
    const button = q('desktop-update-button') as HTMLButtonElement; expect(button.textContent).toBe('새 버전 받기');
    await act(async () => { button.click(); }); expect(b.startUpdate).toHaveBeenCalledTimes(1); expect(b.startUpdate.mock.calls[0]).toEqual([]);
  });
  it('the app that updates itself (no mode): the same line as before — «지금 업데이트»', async () => {
    setBridge(bridge({ version: '0.2.513', phase: 'available' })); await render();
    expect((q('desktop-update-button') as HTMLButtonElement).textContent).toBe('지금 업데이트');
  });
  it('⭐a change of MODE alone (the same version and phase) redraws the button — the card never keeps «업데이트» for what became a notice (or the reverse)', async () => {
    setBridge(bridge({ version: '0.2.513', phase: 'available' })); await render();
    expect((q('desktop-update-button') as HTMLButtonElement).textContent).toBe('지금 업데이트');
    await act(async () => { push({ version: '0.2.513', phase: 'available', mode: 'download' }); });
    expect((q('desktop-update-button') as HTMLButtonElement).textContent).toBe('새 버전 받기');
    await act(async () => { push({ version: '0.2.513', phase: 'available' }); });
    expect((q('desktop-update-button') as HTMLButtonElement).textContent).toBe('지금 업데이트');
  });
  it('english words exist too', async () => {
    setBridge(bridge({ version: '0.2.513', phase: 'available', mode: 'download' })); await render('en');
    expect((q('desktop-update-button') as HTMLButtonElement).textContent).toBe('Get the new version');
  });
  it('the closed shape: `mode` is the ONE literal «download» — anything else is dropped; a change of mode is a change (the card is redrawn)', () => {
    expect(appUpdateOfferOf({ version: '0.2.513', phase: 'available', mode: 'download' })).toEqual({ version: '0.2.513', phase: 'available', mode: 'download' });
    for (const bad of ['Download', 'install', true, 1, {}, null]) expect(appUpdateOfferOf({ version: '0.2.513', phase: 'available', mode: bad }), String(bad)).toEqual({ version: '0.2.513', phase: 'available' });
  });
});
