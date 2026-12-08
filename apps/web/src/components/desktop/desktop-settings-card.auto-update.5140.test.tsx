// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import enMessages from '../../../messages/en.json';
import { __resetDesktopAppForTest, desktopSettingsOf } from '@/lib/desktop-app';
import { DesktopSettingsCard } from './desktop-settings-card';

// story 5140: «에이전트가 작업하지 않을 때 자동으로 업데이트» — a switch in the app's own settings, drawn ONLY when the app gives the value (an older app has no such setting → no switch); it shows what the app KEPT and a press writes ONE key.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement; let root: Root;
const render = (locale: 'ko' | 'en' = 'ko') => act(async () => { root.render(<NextIntlClientProvider locale={locale} messages={locale === 'ko' ? koMessages : enMessages} timeZone="UTC"><DesktopSettingsCard /></NextIntlClientProvider>); });
const q = (id: string) => container.querySelector(`[data-testid="${id}"]`);
const setBridge = (b: unknown) => { (window as unknown as { sprintableDesktop?: unknown }).sprintableDesktop = b; };
const BASE = { kinds: { needs_hand: true, finished: true, failed: true }, thisComputerOff: false, dockBadge: true, trayIcon: true, keepRunning: false };
const bridge = (settings: Record<string, unknown>, setSettings = vi.fn(async (_p: unknown) => ({ ok: true as const, settings: desktopSettingsOf(settings)! }))) => Object.freeze({
  inApp: true as const, device: Object.freeze({ name: '테스트 MacBook' }), runtimes: Object.freeze([]), pickFolder: async () => null, startHere: async () => ({ ok: true as const }), setProjectFolder: async () => ({ ok: true as const }),
  settings: desktopSettingsOf(settings), setSettings, subscribeSettings: (l: (s: unknown) => void) => { l(desktopSettingsOf(settings)); return () => undefined; },
});
beforeEach(() => { __resetDesktopAppForTest(); setBridge(undefined); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); setBridge(undefined); __resetDesktopAppForTest(); });

describe('[SID:5140] the auto-update switch', () => {
  it('⭐an app that does NOT give the setting (older): no switch — the cell is what it was (seven switches)', async () => {
    setBridge(bridge(BASE)); await render();
    expect(q('desktop-settings-card')).not.toBeNull(); expect(q('desktop-setting-autoUpdateWhenIdle')).toBeNull(); expect(container.querySelectorAll('[role=switch]').length).toBe(7);
  });
  it('⭐an app that gives it: the switch shows the KEPT value (off by default) with the PO\'s words word for word', async () => {
    setBridge(bridge({ ...BASE, autoUpdateWhenIdle: false })); await render();
    const row = q('desktop-setting-autoUpdateWhenIdle')!; expect(row).not.toBeNull(); expect(container.querySelectorAll('[role=switch]').length).toBe(8);
    expect(row.querySelector('[role=switch]')!.getAttribute('aria-checked')).toBe('false');
    expect(row.textContent).toContain('에이전트가 작업하지 않을 때 자동으로 업데이트');
    expect(q('desktop-setting-autoUpdateWhenIdle-note')!.textContent).toBe('새 버전이 나오면, 모든 에이전트가 10분 넘게 작업하지 않을 때 앱이 알아서 업데이트하고 다시 시작해요. 꺼 두면 지금처럼 알림만 보여요.');
    __resetDesktopAppForTest(); await act(async () => { root.unmount(); }); root = createRoot(container);
    setBridge(bridge({ ...BASE, autoUpdateWhenIdle: true })); await render();
    expect(q('desktop-setting-autoUpdateWhenIdle')!.querySelector('[role=switch]')!.getAttribute('aria-checked')).toBe('true');
  });
  it('a press writes exactly ONE key — the app answers with the value as kept', async () => {
    const setSettings = vi.fn(async (_p: unknown) => ({ ok: true as const, settings: desktopSettingsOf({ ...BASE, autoUpdateWhenIdle: true })! }));
    setBridge(bridge({ ...BASE, autoUpdateWhenIdle: false }, setSettings)); await render();
    await act(async () => { (q('desktop-setting-autoUpdateWhenIdle')!.querySelector('[role=switch]') as HTMLElement).click(); });
    expect(setSettings).toHaveBeenCalledTimes(1); expect(setSettings.mock.calls[0]![0]).toEqual({ autoUpdateWhenIdle: true });
  });
  it('a value that is not a boolean is no value (no switch that could lie) — and the other switches stay', async () => {
    setBridge(bridge({ ...BASE, autoUpdateWhenIdle: 'yes' })); await render();
    expect(q('desktop-setting-autoUpdateWhenIdle')).toBeNull(); expect(container.querySelectorAll('[role=switch]').length).toBe(7);
  });
  it('the english words exist too (the dead-key scan reads literal t() calls)', async () => {
    setBridge(bridge({ ...BASE, autoUpdateWhenIdle: false })); await render('en');
    expect(q('desktop-setting-autoUpdateWhenIdle')!.textContent).toContain('Update automatically when agents are resting'); expect(q('desktop-setting-autoUpdateWhenIdle-note')!.textContent).toContain('10 minutes');
  });
});
