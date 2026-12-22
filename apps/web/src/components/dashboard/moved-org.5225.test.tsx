// @vitest-environment jsdom
//
// story 5225 (AC4) — an organization that was moved to another server is read-only here. What a person sees: the line on every screen, why a message was not sent (the text stays), why the account cannot be
// deleted here. The words come from the server's one state (`moved_to` on the organization · the refusal's `moved_to`).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import { MovedOrgBanner } from './moved-org-banner';
import { ChatInput } from '@/components/chat/chat-input';
import { DeleteAccountDialog } from '@/components/settings/delete-account-dialog';
import { throwForFailedResponse } from '@/lib/chat-attachment-error';
import { sendInstruction } from '@/lib/today-instruct';

const { ctx, fetchWithAuthMock } = vi.hoisted(() => ({ ctx: vi.fn(), fetchWithAuthMock: vi.fn() }));
vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => ctx() }));
vi.mock('@/lib/db/client', () => ({ fetchWithAuth: fetchWithAuthMock }));
vi.mock('@/hooks/use-flat-href', () => ({ useFlatHref: () => (h: string) => h }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NEW = 'https://team.example.com';
const M = koMessages.movedOrg;
const refusal = (moved_to: string) => new Response(JSON.stringify({ data: null, error: { code: 'ORG_MOVED', message: 'This workspace was moved', moved_to, org_id: 'o1' }, meta: null }), { status: 423 });

let container: HTMLDivElement;
let root: Root;
const show = async (node: React.ReactNode) => {
  await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">{node}</NextIntlClientProvider>); });
};
const settle = async () => { await act(async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); }); };
const org = (orgId: string, movedTo: string | null) => ({ orgId, orgName: orgId, orgSlug: orgId, role: 'member', movedTo });

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } });
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false } as MediaQueryList));
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [] }))));
  ctx.mockReturnValue({ orgId: 'o1', currentTeamMemberId: 'me', currentMemberType: 'human', projectMemberships: [], orgMemberships: [org('o1', NEW), org('o2', null)] });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  vi.unstubAllGlobals();
  fetchWithAuthMock.mockReset();
});

describe('[SID:5225] a moved organization, on the screen', () => {
  it('the line says it moved and where to write, with the way there, and cannot be closed', async () => {
    await show(<MovedOrgBanner />);
    expect(container.textContent).toContain(M.title);
    expect(container.textContent).toContain(NEW);
    expect(container.querySelector('a')?.getAttribute('href')).toBe(NEW);
    expect(container.querySelector('button')).toBeNull();
  });

  it('nothing on the person\'s other organization, nor before the server says it', async () => {
    ctx.mockReturnValue({ orgId: 'o2', orgMemberships: [org('o1', NEW), org('o2', null)] });
    await show(<MovedOrgBanner />);
    expect(container.textContent).toBe('');
    ctx.mockReturnValue({ orgId: 'o3', orgMemberships: [] });
    await show(<MovedOrgBanner />);
    expect(container.textContent).toBe('');
  });

  it('moved, but the address is not known: it still says so, with no way that leads nowhere', async () => {
    ctx.mockReturnValue({ orgId: 'o1', orgMemberships: [org('o1', '')] });
    await show(<MovedOrgBanner />);
    expect(container.textContent).toContain(M.bodyNoAddress);
    expect(container.querySelector('a')).toBeNull();
  });

  it('a refused message says why and where, and what was written stays in the box', async () => {
    const onSend = vi.fn(async () => { await throwForFailedResponse(refusal(NEW), 'plain'); });
    await show(<ChatInput threadId="c1" onSend={onSend} currentTeamMemberId="me" participants={[]} projectId="p1" />);
    const box = container.querySelector('textarea[data-slot="textarea"]') as HTMLTextAreaElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(box, '내일 회의 글');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { (container.querySelector('[data-testid="chat-send"]') as HTMLButtonElement).click(); });
    await settle();
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="send-refused-moved"]')?.textContent).toBe(M.sendRefused.replace('{address}', NEW));
    expect(container.textContent).not.toContain(koMessages.chats.sendFailed);
    expect(box.value).toBe('내일 회의 글');
  });

  it('the one-line instruction of the home screen carries the reason too; another refusal stays what it was', async () => {
    fetchWithAuthMock.mockResolvedValueOnce(refusal(NEW));
    expect(await sendInstruction('c1', 'x')).toEqual({ movedTo: NEW });
    fetchWithAuthMock.mockResolvedValueOnce(new Response('{"error":{"code":"FORBIDDEN","message":"no"}}', { status: 403 }));
    expect(await sendInstruction('c1', 'x')).toBe('refused');
  });

  it('the account window says which organization stops the deletion and where it went, apart from the ones the person can deal with', async () => {
    const plan = { closing: [], blocked: [{ id: 'o1', name: '우리 팀', reason: 'moved', moved_to: NEW }, { id: 'o9', name: '다른 팀', reason: 'other_members' }] };
    fetchWithAuthMock.mockImplementation(async () => new Response(JSON.stringify({ data: plan })));
    await show(<DeleteAccountDialog onClose={vi.fn()} onDeleted={vi.fn()} />);
    await settle();
    const moved = document.body.querySelector('[data-testid="delete-account-moved-org"]');
    expect(moved?.textContent).toContain('우리 팀');
    expect(moved?.textContent).toContain(NEW);
    expect([...document.body.querySelectorAll('[data-testid="delete-account-blocking-orgs"] li')].map((li) => li.textContent)).toEqual([expect.stringContaining('다른 팀')]);
    expect(document.body.querySelector<HTMLButtonElement>('[data-testid="delete-account-confirm"]')!.disabled).toBe(true);
  });
});
