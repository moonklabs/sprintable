// @vitest-environment jsdom
//
// story 5122 — «지우기»: a switched-OFF agent can be deleted from the list by the people who see the on/off toggle. The row's «⋯» menu offers it only on an agent that is OFF and is not the server's own
// publisher; opening it asks the server's PLAN first (`POST /api/agent-retire/{id}` with `dry_run: true` — nothing changes) for the count of the open stories the agent still holds; the dialog says plainly
// that it cannot be undone · the key is void · the past stays; confirming presses it (`dry_run: false`) and the row leaves the list.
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
const posts: Array<{ url: string; body: string }> = [];
let removed = false;
let runStatus = 200;
let runCode: string | null = null;
let openStories: number | null = 2;
let holdRun: Promise<void> | null = null;
beforeEach(() => { posts.length = 0; removed = false; runStatus = 200; runCode = null; openStories = 2; holdRun = null; container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); document.body.innerHTML = ''; vi.unstubAllGlobals(); });

async function mount(role: 'admin' | 'member' = 'admin') {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/me') return new Response(JSON.stringify({ data: { role } }), { status: 200 });
    if (url === '/api/projects') return new Response(JSON.stringify({ data: [] }), { status: 200 });
    if (url.startsWith('/api/team-members?')) {
      return new Response(JSON.stringify({ data: [
        { id: 'on', name: '켜진 에이전트', role: 'member', is_active: true, runtime_type: 'claude-code', project_id: null },
        ...(removed ? [] : [{ id: 'off', name: '꺼진 에이전트', role: 'member', is_active: false, runtime_type: 'codex', project_id: null }]),
        { id: 'pub', name: '시스템 발행', role: 'member', is_active: false, runtime_type: 'system-publisher', project_id: null },
      ] }), { status: 200 });
    }
    if (url.startsWith('/api/agent-retire/') && init?.method === 'POST') {
      const body = String(init.body); posts.push({ url, body });
      if (JSON.parse(body).dry_run === true) return new Response(JSON.stringify({ data: { dry_run: true, agents: 1, open_stories: openStories } }), { status: 200 });
      if (holdRun) await holdRun;
      if (runStatus === 200) { removed = true; return new Response(JSON.stringify({ data: { dry_run: false, agents: 1 } }), { status: 200 }); }
      return new Response(JSON.stringify({ error: { code: runCode } }), { status: runStatus });
    }
    return new Response('{}', { status: 404 });
  }));
  const { AgentManagementTab } = await import('./agent-management-tab');
  await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><AgentManagementTab /></NextIntlClientProvider>); });
  await act(async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); });
}
const row = (id: string) => container.querySelector(`[data-testid="agent-row-${id}"]`);
async function openMenu(id: string) {
  const more = row(id)!.querySelector('[data-slot="ds-row-actions-trigger"]') as HTMLElement;
  await act(async () => { more.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((e) => e.textContent ?? '');
}
const menuItem = (text: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((e) => (e.textContent ?? '').includes(text));
const dialogButton = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.textContent ?? '').trim() === text && b.closest('[role="alertdialog"], [role="dialog"]'));
async function settle() { await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); }); }

describe('에이전트 지우기(story 5122)', () => {
  it('⭐«지우기»는 꺼진 에이전트의 메뉴에 있다', async () => {
    await mount();
    expect(await openMenu('off')).toContain('지우기');
  });

  it('⭐켜진 에이전트의 메뉴엔 «지우기»가 없다(먼저 끄는 순서)', async () => {
    await mount();
    const items = await openMenu('on');
    expect(items.some((x) => /비활성화/.test(x))).toBe(true); // the menu is there (the toggle) — and no «지우기»
    expect(items).not.toContain('지우기');
  });

  it('⭐시스템 발행(서버 자신의 발행자)의 줄엔 «지우기»가 없다', async () => {
    await mount();
    const trigger = row('pub')!.querySelector('[data-slot="ds-row-actions-trigger"]');
    if (trigger) expect(await openMenu('pub')).not.toContain('지우기');
    else expect(trigger).toBeNull();
  });

  it('⭐관리자가 아니면 «지우기»도 «비활성화/활성화»도 없다(한 조건) — 줄에 메뉴 자체가 없다', async () => {
    await mount('member');
    expect(row('off')).not.toBeNull();
    expect(row('off')!.querySelector('[data-slot="ds-row-actions-trigger"]')).toBeNull();
  });

  it('⭐누르면 먼저 계획을 묻고(dry_run: true) 대화상자가 «되돌릴 수 없음 · 키 무효 · 지난 기록은 남음»과 담당 열린 스토리 수를 말한다 — 아직 지우지 않았다', async () => {
    await mount();
    await openMenu('off');
    await act(async () => { menuItem('지우기')!.click(); });
    await settle();
    expect(posts).toEqual([{ url: '/api/agent-retire/off', body: JSON.stringify({ dry_run: true }) }]);
    const text = document.body.textContent ?? '';
    expect(text).toContain('꺼진 에이전트 지우기');
    expect(text).toContain('되돌릴 수 없어요');
    expect(text).toContain('키는 쓸 수 없게');
    expect(text).toContain('지난 메시지와 스토리 기록은 남아요');
    expect(text).toContain('열린 스토리가 2개');
    expect(row('off')).not.toBeNull();
  });

  it('⭐담당 열린 스토리가 0이면 그 줄은 안 뜬다', async () => {
    openStories = 0;
    await mount();
    await openMenu('off');
    await act(async () => { menuItem('지우기')!.click(); });
    await settle();
    expect(document.body.textContent ?? '').not.toContain('열린 스토리가');
  });

  it('⭐지우기를 누르면 dry_run: false로 그 id에 나가고 줄이 목록에서 빠지고 «에이전트를 지웠어요.»가 뜬다', async () => {
    await mount();
    await openMenu('off');
    await act(async () => { menuItem('지우기')!.click(); });
    await settle();
    await act(async () => { dialogButton('지우기')!.click(); });
    await settle();
    expect(posts.map((p) => JSON.parse(p.body).dry_run)).toEqual([true, false]);
    expect(posts[1].url).toBe('/api/agent-retire/off');
    expect(row('off')).toBeNull();
    expect(container.textContent ?? '').toContain('에이전트를 지웠어요.');
  });

  it('⭐지우는 동안 확정 단추 글은 «지우는 중…»(낱말 — 점 셋이 아님)이고 두 단추가 잠긴다', async () => {
    let release!: () => void;
    holdRun = new Promise<void>((r) => { release = r; });
    await mount();
    await openMenu('off');
    await act(async () => { menuItem('지우기')!.click(); });
    await settle();
    await act(async () => { dialogButton('지우기')!.click(); });
    await settle();
    const pending = [...document.querySelectorAll<HTMLButtonElement>('button')].filter((b) => b.closest('[role="alertdialog"], [role="dialog"]'));
    expect(pending.map((b) => (b.textContent ?? '').trim())).toContain('지우는 중…');
    const footer = pending.filter((b) => ['취소', '지우는 중…'].includes((b.textContent ?? '').trim()));
    expect(footer.length).toBe(2);
    expect(footer.every((b) => b.disabled)).toBe(true);
    expect(document.body.textContent ?? '').not.toContain('...');
    await act(async () => { release(); });
    await settle();
    expect(row('off')).toBeNull();
  });

  it('취소하면 아무것도 지우지 않는다', async () => {
    await mount();
    await openMenu('off');
    await act(async () => { menuItem('지우기')!.click(); });
    await settle();
    await act(async () => { dialogButton('취소')!.click(); });
    await settle();
    expect(posts.map((p) => JSON.parse(p.body).dry_run)).toEqual([true]);
    expect(row('off')).not.toBeNull();
  });

  it('서버가 «바쁨»(AGENT_RETIRE_BUSY)이라 하면 다시 누르라는 말이 뜨고 줄은 남는다 · 다른 실패는 고정 문구', async () => {
    runStatus = 409; runCode = 'AGENT_RETIRE_BUSY';
    await mount();
    await openMenu('off');
    await act(async () => { menuItem('지우기')!.click(); });
    await settle();
    await act(async () => { dialogButton('지우기')!.click(); });
    await settle();
    expect(container.textContent ?? '').toContain('잠시 뒤 다시 눌러 주세요');
    expect(row('off')).not.toBeNull();
  });

  it('조건 함수: 보이는 사람은 비활성화 토글과 같다 — 관리자만, 꺼진 것만, 시스템 발행은 빼고', async () => {
    const { canManageAgentActivation, canRetireAgent } = await import('./agent-management-tab');
    expect(canManageAgentActivation(true)).toBe(true);
    expect(canManageAgentActivation(false)).toBe(false);
    expect(canRetireAgent({ is_active: false, runtime_type: 'codex' }, true)).toBe(true);
    expect(canRetireAgent({ is_active: true, runtime_type: 'codex' }, true)).toBe(false);
    expect(canRetireAgent({ is_active: false, runtime_type: 'codex' }, false)).toBe(false);
    expect(canRetireAgent({ is_active: false, runtime_type: 'system-publisher' }, true)).toBe(false);
  });
});
