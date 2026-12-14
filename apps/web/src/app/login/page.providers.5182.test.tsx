// @vitest-environment jsdom
//
// story 5182 AC3 — the Google button is drawn ONLY when Google sign-in really works on the server the page is talking to. These tests run the REAL hook (lib/auth/auth-providers.ts) against a stand-in for
// `GET /api/auth/providers`: a server with no Google settings (says false) → no Google link on the sign-in page, even when the old build flag says «on» (the flag no longer decides); a server with them → the link;
// and while the server has not answered, or cannot (offline · an error · an answer of the wrong shape) → none (a button we cannot vouch for is never shown).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';

const { loginWithPasswordMock, searchParamsRef } = vi.hoisted(() => ({ loginWithPasswordMock: vi.fn(), searchParamsRef: { current: new URLSearchParams() } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }), useSearchParams: () => searchParamsRef.current }));
vi.mock('@/lib/db/client', () => ({ loginWithPassword: loginWithPasswordMock }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const originalFlag = process.env['NEXT_PUBLIC_OAUTH_ENABLED'];
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); searchParamsRef.current = new URLSearchParams(); process.env['NEXT_PUBLIC_OAUTH_ENABLED'] = 'true'; });
afterEach(async () => {
  await act(async () => { root.unmount(); }); container.remove(); vi.resetModules(); vi.unstubAllGlobals();
  if (originalFlag === undefined) delete process.env['NEXT_PUBLIC_OAUTH_ENABLED']; else process.env['NEXT_PUBLIC_OAUTH_ENABLED'] = originalFlag;
});

type Answer = { kind: 'answer'; google: unknown; apple?: unknown } | { kind: 'status'; status: number } | { kind: 'throws' } | { kind: 'pending' };
function stand(answer: Answer): void {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (!String(url).includes('/api/auth/providers')) return new Response('{}', { status: 404 });
    if (answer.kind === 'throws') throw new TypeError('offline');
    if (answer.kind === 'pending') return await new Promise<Response>(() => {});
    if (answer.kind === 'status') return new Response('{}', { status: answer.status });
    return new Response(JSON.stringify({ data: { google: answer.google, apple: answer.apple ?? false } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }));
}
async function mount(): Promise<void> {
  const { default: Page } = await import('./page');
  await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><Page /></NextIntlClientProvider>); });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
}
const googleLink = (): Element | null => container.querySelector('a[href*="provider=google"], [data-testid="register-google"]');

describe('[SID:5182 AC3] the Google button follows what the server says (sign-in page)', () => {
  it('⭐a server with no Google settings (says false): no Google button — even with the old build flag on — and no «or continue with» divider left hanging over nothing', async () => {
    stand({ kind: 'answer', google: false }); await mount();
    expect(googleLink()).toBeNull();
    expect(container.textContent).not.toContain(koMessages.login.orContinueWith);
  });
  it('⭐a server with Apple only, on an Apple shell: the Apple button and the divider — and still no Google button', async () => {
    (window as unknown as { __SPRINTABLE_SHELL__?: { platform: string } }).__SPRINTABLE_SHELL__ = { platform: 'macos' };
    try {
      stand({ kind: 'answer', google: false, apple: true }); await mount();
      expect(container.querySelector('a[href*="provider=apple"]')).not.toBeNull();
      expect(container.textContent).toContain(koMessages.login.orContinueWith);
      expect(googleLink()).toBeNull();
    } finally { delete (window as unknown as { __SPRINTABLE_SHELL__?: unknown }).__SPRINTABLE_SHELL__; }
  });
  it('a server with Apple only on an ordinary browser: nothing at all (Apple is for the Apple shells)', async () => {
    stand({ kind: 'answer', google: false, apple: true }); await mount();
    expect(container.querySelector('a[href*="provider=apple"]')).toBeNull();
    expect(googleLink()).toBeNull();
    expect(container.textContent).not.toContain(koMessages.login.orContinueWith);
  });
  it('⭐a server with Google settings (says true): the Google button is there', async () => {
    stand({ kind: 'answer', google: true }); await mount();
    expect(googleLink()).not.toBeNull();
    expect(container.textContent).toContain(koMessages.login.orContinueWith);
  });
  it('before the server has answered: none (nothing is drawn on a guess)', async () => {
    stand({ kind: 'pending' }); await mount();
    expect(googleLink()).toBeNull();
  });
  it('the server cannot be asked (offline · an error status): none', async () => {
    stand({ kind: 'throws' }); await mount(); expect(googleLink()).toBeNull();
    await act(async () => { root.unmount(); }); root = createRoot(container);
    stand({ kind: 'status', status: 500 }); await mount(); expect(googleLink()).toBeNull();
  });
  it('an answer of the wrong shape (a string «true», a number) is not a yes', async () => {
    stand({ kind: 'answer', google: 'true' }); await mount(); expect(googleLink()).toBeNull();
    await act(async () => { root.unmount(); }); root = createRoot(container);
    stand({ kind: 'answer', google: 1 }); await mount(); expect(googleLink()).toBeNull();
  });
});
