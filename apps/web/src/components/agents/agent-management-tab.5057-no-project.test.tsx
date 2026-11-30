// @vitest-environment jsdom
//
// story 5057 — an agent that holds NO project (`project_id: null`) is in the org list, says «프로젝트 없음», and is switched off like any other (the list's own `PATCH {is_active}`); an agent that has a project carries no such chip.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, replace: vi.fn() }) }));
vi.mock('@/hooks/use-agent-states', () => ({ useAgentStates: () => ({ rows: [], loaded: true, readAt: Date.now() }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement; let root: Root;
const patches: Array<{ url: string; body: string }> = [];
beforeEach(() => { patches.length = 0; container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); document.body.innerHTML = ''; vi.unstubAllGlobals(); });

async function mount() {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/me') return new Response(JSON.stringify({ data: { role: 'admin' } }), { status: 200 });
    if (url === '/api/projects') return new Response(JSON.stringify({ data: [] }), { status: 200 });
    if (url.startsWith('/api/team-members?')) {
      return new Response(JSON.stringify({ data: [
        { id: 'a1', name: '떠돌이', role: 'member', is_active: true, runtime_type: 'claude-code', project_id: null },
        { id: 'a3', name: '옛 서버 응답', role: 'member', is_active: true, runtime_type: 'codex' }, // (an older server never says `project_id` at all — absent is not «no project»)
        { id: 'a2', name: '자리 있음', role: 'member', is_active: true, runtime_type: 'codex', project_id: '0d6e953f-6d43-42c1-a87c-b023544497db' },
      ] }), { status: 200 });
    }
    if (url.startsWith('/api/team-members/') && init?.method === 'PATCH') { patches.push({ url, body: String(init.body) }); return new Response('{}', { status: 200 }); }
    return new Response('{}', { status: 404 });
  }));
  const { AgentManagementTab } = await import('./agent-management-tab');
  await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><AgentManagementTab /></NextIntlClientProvider>); });
  await act(async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); });
}
const row = (id: string) => container.querySelector(`[data-testid="agent-row-${id}"]`)!;

describe('에이전트 목록 — 프로젝트 없는 에이전트(story 5057)', () => {
  it('⭐project_id가 null인 줄은 «프로젝트 없음» 칩이 뜨고, 프로젝트가 있는 줄엔 없다', async () => {
    await mount();
    expect(row('a1')).not.toBeNull();
    expect(row('a1').textContent).toContain('프로젝트 없음');
    expect(row('a2').textContent).not.toContain('프로젝트 없음');
    expect(row('a3').textContent).not.toContain('프로젝트 없음'); // absent ≠ null
  });

  it('⭐그 줄의 «⋯» 메뉴에서 끄면 목록 자신의 PATCH {is_active:false}가 그 id로 나간다', async () => {
    await mount();
    const more = row('a1').querySelector('[data-slot="ds-row-actions-trigger"]') as HTMLElement;
    await act(async () => { more.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    const off = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((e) => e.textContent?.includes('비활성화'));
    expect(off, '비활성화 메뉴').toBeTruthy();
    await act(async () => { off!.click(); });
    const confirm = [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => /비활성화/.test(b.textContent ?? '') && b.closest('[role="alertdialog"], [role="dialog"]'));
    if (confirm) await act(async () => { confirm.click(); });
    await act(async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); });
    expect(patches).toEqual([{ url: '/api/team-members/a1', body: JSON.stringify({ is_active: false }) }]);
  });
});
