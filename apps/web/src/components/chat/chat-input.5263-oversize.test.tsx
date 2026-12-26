// @vitest-environment jsdom
//
// story 5263 — the main computer's composer: a file over the attachment limit is NOT taken, and the person reads why BEFORE anything goes up. A file of exactly the limit is taken as before.
// (Found by the two-app walk: a 100 MiB file never left the main computer — see src/lib/attachment-limit.ts.)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import { ATTACHMENT_MAX_BYTES } from '@/lib/attachment-limit';
import { ChatInput } from './chat-input';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { useDashboardContextMock } = vi.hoisted(() => ({ useDashboardContextMock: vi.fn() }));
vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => useDashboardContextMock() }));

let container: HTMLDivElement; let root: Root;
beforeEach(() => {
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false } as MediaQueryList));
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 0; });
  useDashboardContextMock.mockReturnValue({ currentTeamMemberId: 'me-1', projectMemberships: [], orgMemberships: [], currentMemberType: 'human' });
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const chips = () => [...container.querySelectorAll('span.max-w-40')].map((s) => s.textContent);
const failed = () => container.querySelector('[data-testid="chat-file-failed"]')?.textContent ?? null;
/** a file that says it is `size` bytes (no 100 MiB buffer is made) */
const fileOf = (name: string, size: number) => { const f = new File(['x'], name, { type: 'application/pdf' }); Object.defineProperty(f, 'size', { value: size }); return f; };
async function render(files: File[]) {
  await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><ChatInput threadId="c1" onSend={vi.fn()} projectId="p1" incomingFiles={{ nonce: 1, files }} /></NextIntlClientProvider>); });
}

describe('ChatInput — a file over the attachment limit (5263)', () => {
  it('⭐a file of exactly the limit is taken; nothing is said against it', async () => {
    await render([fileOf('exact.pdf', ATTACHMENT_MAX_BYTES)]);
    expect(chips()).toEqual(['exact.pdf']);
    expect(failed()).toBeNull();
  });
  it('⭐one byte over: not attached, and the person reads the reason in words (before an upload)', async () => {
    await render([fileOf('over.pdf', ATTACHMENT_MAX_BYTES + 1)]);
    expect(chips()).toEqual([]); // reverted (no check) → the chip is there → RED
    expect(failed()).toBe(koMessages.chats.chatOnlyFileTooLarge); // reverted → null → RED
  });
  it('the others of the same pick are still taken', async () => {
    await render([fileOf('ok.pdf', 1000), fileOf('over.pdf', ATTACHMENT_MAX_BYTES + 1)]);
    expect(chips()).toEqual(['ok.pdf']);
    expect(failed()).toBe(koMessages.chats.chatOnlyFileTooLarge);
  });
});
