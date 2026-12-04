// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import { __resetDesktopAppForTest, appUpdateOfferOf, desktopApp } from '@/lib/desktop-app';
import { DesktopThisComputerCard } from './desktop-this-computer-card';

// story 5145 (AC3): when the update cannot go (the app is open from the installer or the Downloads folder) or failed, the «이 컴퓨터» card says WHY and WHAT TO DO in the two plain sentences the APP made — the page adds no words of its own.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement; let root: Root;
const render = () => act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="UTC"><DesktopThisComputerCard bridge={desktopApp()!} /></NextIntlClientProvider>); });
const q = (id: string) => container.querySelector(`[data-testid="${id}"]`);
const setBridge = (b: unknown) => { (window as unknown as { sprintableDesktop?: unknown }).sprintableDesktop = b; };
let push: (o: unknown) => void = () => undefined;
const WHY = '앱이 설치 파일(디스크 이미지) 안에서 열려 있어서 업데이트할 수 없어요.'; const TODO = '‘응용 프로그램’ 폴더로 옮긴 뒤 다시 열어야 업데이트돼요.';
const bridge = (update: unknown) => Object.freeze({
  inApp: true as const, device: Object.freeze({ name: '테스트 MacBook' }), appVersion: '0.2.510 (a8c4ef9)', runtimes: Object.freeze([]),
  pickFolder: async () => null, startHere: async () => ({ ok: true as const }), setProjectFolder: async () => ({ ok: true as const }),
  startUpdate: vi.fn(async (..._a: unknown[]) => ({ ok: true as const })),
  subscribeUpdate: (l: (o: unknown) => void) => { push = l; l(update); return () => undefined; },
});
beforeEach(() => { __resetDesktopAppForTest(); setBridge(undefined); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); setBridge(undefined); __resetDesktopAppForTest(); });

describe('[SID:5145] the card says why the update cannot go', () => {
  it('⭐an offer with the app\'s two sentences: they are drawn as they are, right under the update line — for «available» and for «failed»', async () => {
    for (const phase of ['available', 'failed'] as const) {
      setBridge(bridge({ version: '0.2.511', phase, why: WHY, todo: TODO })); await render();
      expect(q('desktop-update-why')?.textContent).toBe(`${WHY} ${TODO}`);
      expect(q('desktop-update-button')).not.toBeNull(); // (the press stays: the app answers it with its «move it» question)
      await act(async () => { root.unmount(); }); root = createRoot(container); __resetDesktopAppForTest();
    }
  });
  it('no sentences from the app (a normal place · an older app): no extra line — the update line is what it was', async () => {
    setBridge(bridge({ version: '0.2.511', phase: 'available' })); await render();
    expect(q('desktop-update-line')).not.toBeNull(); expect(q('desktop-update-why')).toBeNull();
  });
  it('while it downloads or installs the lines are not drawn (nothing to say then) · a push that takes the sentences away takes the line away', async () => {
    setBridge(bridge({ version: '0.2.511', phase: 'downloading', why: WHY, todo: TODO })); await render();
    expect(q('desktop-update-why')).toBeNull();
    await act(async () => { push({ version: '0.2.511', phase: 'failed', why: WHY, todo: TODO }); }); expect(q('desktop-update-why')).not.toBeNull();
    await act(async () => { push({ version: '0.2.511', phase: 'failed' }); }); expect(q('desktop-update-why')).toBeNull();
  });
  it('the closed shape: both sentences or none, short, strings — anything else is dropped (the page never draws half a message or markup)', () => {
    expect(appUpdateOfferOf({ version: '0.2.511', phase: 'failed', why: WHY, todo: TODO })).toEqual({ version: '0.2.511', phase: 'failed', why: WHY, todo: TODO });
    for (const bad of [{ why: WHY }, { todo: TODO }, { why: '', todo: TODO }, { why: WHY, todo: 'x'.repeat(201) }, { why: 1, todo: TODO }]) expect(appUpdateOfferOf({ version: '0.2.511', phase: 'failed', ...bad })).toEqual({ version: '0.2.511', phase: 'failed' });
    const html = appUpdateOfferOf({ version: '0.2.511', phase: 'failed', why: '<img src=x onerror=alert(1)>', todo: 'ok' });
    expect(html?.why).toBe('<img src=x onerror=alert(1)>'); // (kept as TEXT: it is drawn as a text node, never as markup)
  });
  it('the sentences are text, never markup', async () => {
    setBridge(bridge({ version: '0.2.511', phase: 'failed', why: '<b>x</b>', todo: '<i>y</i>' })); await render();
    const p = q('desktop-update-why')!; expect(p.querySelector('b,i')).toBeNull(); expect(p.textContent).toBe('<b>x</b> <i>y</i>');
  });
});
