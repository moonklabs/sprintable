// @vitest-environment jsdom
//
// story 5161 AC0 · AC4 — the chat list head's «에이전트 N» button (N = switched-on agents) and the address `?hire=1` that reopens the window on «새로 들이기» (the way back from the desktop app).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({ count: 2, search: '', replace: vi.fn(), windowProps: null as null | Record<string, unknown> }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: h.replace }),
  useSearchParams: () => new URLSearchParams(h.search),
}));
vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => ({ orgId: 'org-1', projectId: 'p1' }) }));
vi.mock('./agents-window', () => ({
  AgentsWindow: (props: Record<string, unknown> & { onClose: () => void }) => {
    h.windowProps = props;
    return <div data-testid="window-stub"><button type="button" data-testid="window-close" onClick={props.onClose}>close</button></div>;
  },
}));

let container: HTMLDivElement; let root: Root;
const team = [
  { id: 'a', name: 'A', role: 'member', is_active: true },
  { id: 'b', name: 'B', role: 'member', is_active: false },
  { id: 'c', name: 'C', role: 'member', is_active: true },
  { id: 's', name: '시스템 발행', role: 'member', is_active: true, runtime_type: 'system-publisher' },
];
beforeEach(() => {
  h.count = 2; h.search = ''; h.replace.mockClear(); h.windowProps = null;
  window.history.replaceState({}, '', '/chats');
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.startsWith('/api/team-members?')) return new Response(JSON.stringify({ data: team }), { status: 200 });
    if (url === '/api/team-members/agent-count') return new Response(JSON.stringify({ data: { active: h.count } }), { status: 200 });
    return new Response('{}', { status: 404 });
  }));
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); document.body.innerHTML = ''; vi.unstubAllGlobals(); });

async function mount() {
  const { AgentsEntry } = await import('./agents-entry');
  await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><AgentsEntry /></NextIntlClientProvider>); });
  await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); });
}
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe('채팅 목록 머리의 «에이전트 N» 단추', () => {
  it('⭐N은 켜진 에이전트 수다(꺼진 것은 세지 않는다)', async () => {
    await mount();
    expect(q('chat-list-agents')!.textContent).toContain('에이전트 2');
  });

  it('⭐?hire=1로 열린 창을 닫은 뒤 단추를 다시 누르면 «새로 들이기»가 아니라 목록으로 열린다', async () => {
    h.search = 'hire=1';
    await mount();
    expect(h.windowProps).toMatchObject({ resume: true });
    await act(async () => { q('window-close')!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(q('window-stub')).toBeNull();
    await act(async () => { q('chat-list-agents')!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(h.windowProps).toMatchObject({ resume: false });
  });

  it('⭐목록은 창을 열 때 읽는다 — 열기 前엔 서버가 센 수만 받는다', async () => {
    await mount();
    const asked = () => (fetch as unknown as { mock: { calls: [string][] } }).mock.calls.map((c) => c[0]);
    expect(asked()).toEqual(['/api/team-members/agent-count']);
    await act(async () => { q('chat-list-agents')!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); });
    expect(asked()).toContain('/api/team-members?type=agent&include_inactive=true');
    expect(h.windowProps).toMatchObject({ state: 'ready' });
  });

  it('⭐창이 목록을 읽은 뒤엔 숫자가 목록의 것이다(창 안에서 바뀐 것이 바로 보인다)', async () => {
    h.count = 7; // the count read before the window opened is older than the list
    await mount();
    expect(q('chat-list-agents')!.textContent).toContain('에이전트 7');
    await act(async () => { q('chat-list-agents')!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); });
    expect(q('chat-list-agents')!.textContent).toContain('에이전트 2');
  });

  it('누르기 前엔 창이 없고, 누르면 열린다', async () => {
    await mount();
    expect(q('window-stub')).toBeNull();
    await act(async () => { q('chat-list-agents')!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(q('window-stub')).toBeTruthy();
    expect(h.windowProps).toMatchObject({ resume: false });
  });
});

describe('?hire=1 이어받기(AC4)', () => {
  it('⭐주소에 ?hire=1이 있으면 처음부터 창이 열려 있고 resume이 간다', async () => {
    h.search = 'hire=1';
    await mount();
    expect(q('window-stub')).toBeTruthy();
    expect(h.windowProps).toMatchObject({ resume: true });
  });

  it('⭐닫으면 주소에서 ?hire=를 걷는다(다른 쿼리는 그대로)', async () => {
    h.search = 'p=abc&hire=1';
    window.history.replaceState({}, '', '/chats?p=abc&hire=1');
    await mount();
    await act(async () => { q('window-close')!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(h.replace).toHaveBeenCalledWith('/chats?p=abc');
    expect(q('window-stub')).toBeNull();
  });

  it('⭐닫으면 이어받기 기록(sessionStorage)도 지운다 — 닫힌 창이 낸 채용은 끝난 것', async () => {
    window.sessionStorage.setItem('sprintable.recruit.resume.5161', '{}');
    await mount();
    await act(async () => { q('chat-list-agents')!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { q('window-close')!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(window.sessionStorage.getItem('sprintable.recruit.resume.5161')).toBeNull();
  });

  it('?hire= 없이 열었다 닫으면 주소를 건드리지 않는다', async () => {
    await mount();
    await act(async () => { q('chat-list-agents')!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { q('window-close')!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(h.replace).not.toHaveBeenCalled();
  });
});
