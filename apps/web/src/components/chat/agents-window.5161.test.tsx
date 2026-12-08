// @vitest-environment jsdom
//
// story 5161 — the chat list's agents window: the list (switched-on first · switched-off folded) · a row's detail with the two-step take-out (switch off → delete) · who sees what (admin only) ·
// the key is shown once so a close before the copy asks · a phone is a full-screen sheet with «뒤로» · «에이전트 추가» holds the recruiting wizard (its [완료] closes the window).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import type { OrgAgentRow } from './use-org-agents';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({ isAdmin: true, phone: false, recruiterProps: null as null | Record<string, unknown>, finishAnswer: undefined as unknown }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/chats', useSearchParams: () => new URLSearchParams() }));
vi.mock('@/hooks/use-org-admin', () => ({ useOrgAdmin: () => ({ isAdmin: h.isAdmin, loaded: true }) }));
vi.mock('@/hooks/use-mobile', () => ({ useIsBelowLg: () => h.phone, useIsMobile: () => h.phone }));
vi.mock('@/hooks/use-flat-href', () => ({ useFlatHref: () => (p: string) => p }));
vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => ({ projectId: 'proj-1', orgId: 'org-1', projectMemberships: [], orgMemberships: [] }) }));
vi.mock('@/app/(authenticated)/organization/workforce/recruiter/recruiter-client', () => ({
  RecruiterClient: (props: Record<string, unknown> & { onLeaveAttempt?: (href: string) => void; onFinish?: () => boolean | void; onExit?: () => void; onKeyState?: (s: { keyShown: boolean; keyCopied: boolean }) => void }) => {
    h.recruiterProps = props;
    return (
      <div data-testid="recruiter-stub">
        <button type="button" data-testid="stub-show-key" onClick={() => props.onKeyState?.({ keyShown: true, keyCopied: false })}>show key</button>
        <button type="button" data-testid="stub-copy-key" onClick={() => props.onKeyState?.({ keyShown: true, keyCopied: true })}>copy key</button>
        <button type="button" data-testid="stub-leave" onClick={() => props.onLeaveAttempt?.('http://localhost/flow?view=list')}>leave</button>
        <button type="button" data-testid="stub-finish" onClick={() => { h.finishAnswer = props.onFinish?.(); }}>finish</button>
      </div>
    );
  },
}));

let container: HTMLDivElement; let root: Root;
const calls: Array<{ url: string; method: string; body: string }> = [];
let retireStatus = 200; let retireCode: string | null = null; let openStories: number | null = 2; let holdPlan: Promise<void> | null = null;
beforeEach(() => {
  h.finishAnswer = undefined; calls.length = 0; retireStatus = 200; retireCode = null; openStories = 2; holdPlan = null; h.isAdmin = true; h.phone = false; h.recruiterProps = null;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET', body: String(init?.body ?? '') });
    if (url.startsWith('/api/team-members/') && init?.method === 'PATCH') return new Response('{}', { status: 200 });
    if (url.startsWith('/api/agent-retire/')) {
      if (JSON.parse(String(init?.body)).dry_run === true) { if (holdPlan) await holdPlan; return new Response(JSON.stringify({ data: { open_stories: openStories } }), { status: 200 }); }
      return retireStatus === 200 ? new Response('{}', { status: 200 }) : new Response(JSON.stringify({ error: { code: retireCode } }), { status: retireStatus });
    }
    return new Response('{}', { status: 404 });
  }));
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); document.body.innerHTML = ''; vi.unstubAllGlobals(); });

const agents: OrgAgentRow[] = [
  { id: 'on1', name: '켜진 하나', role: 'member', is_active: true, runtime_type: 'claude-code' },
  { id: 'off1', name: '꺼진 하나', role: 'member', is_active: false, runtime_type: 'codex' },
  { id: 'pub', name: '시스템 발행', role: 'member', is_active: true, runtime_type: 'system-publisher' },
  { id: 'on2', name: '켜진 둘', role: 'member', is_active: true, runtime_type: 'claude-code' },
];

async function mount(opts: { resume?: boolean; state?: 'loading' | 'ready' | 'error' } = {}) {
  const onClose = vi.fn(); const onRefresh = vi.fn(async () => {}); const onNavigate = vi.fn();
  const { AgentsWindow } = await import('./agents-window');
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
        <AgentsWindow open onClose={onClose} agents={agents} state={opts.state ?? 'ready'} onRefresh={onRefresh} resume={opts.resume} onNavigate={onNavigate} />
      </NextIntlClientProvider>,
    );
  });
  await settle();
  return { onClose, onRefresh, onNavigate };
}
async function settle() { await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); }); }
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const press = async (el: Element | null | undefined) => { expect(el).toBeTruthy(); await act(async () => { (el as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); }); await settle(); };
// the LAST match: the confirm dialogs are portalled after the window, whose own detail buttons carry the same words
const dialogButton = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].filter((b) => (b.textContent ?? '').trim() === text && b.closest('[role="alertdialog"], [role="dialog"]')).at(-1);

describe('목록 칸', () => {
  it('⭐켜진 에이전트가 먼저 보이고 꺼진 것은 «비활성 N» 한 줄 뒤에 접혀 있다(펼쳐야 보임)', async () => {
    await mount();
    const active = q('agents-window-active')!;
    expect(active.textContent).toContain('켜진 하나');
    expect(active.textContent).toContain('켜진 둘');
    expect(active.textContent).not.toContain('꺼진 하나');
    expect(q('agents-window-inactive')).toBeNull();
    expect(q('agents-window-fold')!.textContent).toContain('비활성 1');
    await press(q('agents-window-fold'));
    expect(q('agents-window-inactive')!.textContent).toContain('꺼진 하나');
  });

  it('⭐줄의 둘째 줄은 에이전트를 가르는 런타임이다 — «구성원»은 쓰지 않고, 구성원이 아닌 역할만 덧붙인다', async () => {
    const keep = agents[0]!.role;
    agents[0]!.role = 'qa';
    try {
      await mount();
      const first = q('agents-window-row-on1')!.textContent ?? '';
      expect(first).toContain('Claude Code');
      expect(first).toContain('QA');
      const second = q('agents-window-row-on2')!.textContent ?? '';
      expect(second).toContain('Claude Code');
      expect(second).not.toContain('구성원');
      expect(q('agents-window-active')!.textContent).not.toContain('구성원');
    } finally { agents[0]!.role = keep; }
  });

  it('⭐줄 전체가 누름이다(오른쪽 › 하나) — 별도 «상세» 단추는 없고 Enter · 스페이스로 열리며 위아래 화살표가 줄을 옮긴다', async () => {
    await mount();
    expect(q('agents-window-active')!.textContent).not.toContain('상세');
    const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-agents-row]'));
    expect(rows.map((r) => r.getAttribute('role'))).toEqual(['button', 'button']);
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); }); // the dialog's own opening focus move has landed; this test then puts the focus on the first row
    rows[0]!.focus();
    await act(async () => { rows[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })); });
    expect(document.activeElement).toBe(rows[1]);
    await act(async () => { rows[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })); });
    expect(document.activeElement).toBe(rows[0]);
    await act(async () => { rows[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    expect(q('agents-window-detail')!.textContent).toContain('켜진 하나');
    // focus follows the view: into the detail, and back onto the same row
    expect(q('agents-window-detail')!.contains(document.activeElement)).toBe(true);
    await press(Array.from(q('agents-window-detail')!.querySelectorAll('button')).find((b) => b.textContent?.includes('목록으로')));
    expect(document.activeElement).toBe(q('agents-window-row-on1'));
  });

  it('줄의 화면 읽기 이름에 둘째 줄(런타임)도 들어간다 — 이름이 같은 에이전트도 가려 읽힌다', async () => {
    await mount();
    expect(q('agents-window-row-on1')!.getAttribute('aria-label')).toContain('Claude Code');
    expect(q('agents-window-row-on1')!.getAttribute('aria-label')).toContain('켜진 하나');
  });

  it('꺼진 에이전트만 있으면 빈 «켜짐» 상자 없이 접힘 줄만 나온다', async () => {
    const keep = agents.splice(0, agents.length, agents.find((a) => a.id === 'off1')!);
    try {
      await mount();
      expect(q('agents-window-active')).toBeNull();
      expect(q('agents-window-fold')!.textContent).toContain('비활성 1');
    } finally { agents.splice(0, agents.length, ...keep); }
  });

  it('관리자가 아니면 «에이전트 추가» 칸도 단추도 없고 목록만 본다', async () => {
    h.isAdmin = false;
    await mount();
    expect(q('agents-window-tabs')).toBeNull();
    expect(q('agents-window-hire')).toBeNull();
    expect(q('agents-window-active')!.textContent).toContain('켜진 하나');
    await press(q('agents-window-row-on1'));
    expect(q('agents-window-deactivate')).toBeNull();
    expect(q('agents-window-retire')).toBeNull();
    expect(q('agents-window-admin-only')).toBeTruthy();
  });

  it('칸은 «목록 · 에이전트 추가» 둘뿐이다(내보내기 칸은 없다)', async () => {
    await mount();
    expect(q('agents-window-tab-list')).toBeTruthy();
    expect(q('agents-window-tab-hire')).toBeTruthy();
    expect(document.querySelectorAll('[role="tab"]').length).toBe(2);
  });
});

describe('행 상세에서 내보내기 두 단계', () => {
  it('⭐켜진 에이전트: 1단계만 열려 있고 삭제 단추는 없다 — 비활성화는 확인을 거쳐 PATCH가 나간다', async () => {
    const { onRefresh } = await mount();
    await press(q('agents-window-row-on1'));
    expect(q('agents-window-retire')).toBeNull();
    expect(q('agents-window-step-two')!.textContent).toContain('1단계를 먼저');
    await press(q('agents-window-deactivate'));
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(0); // asked first, nothing sent yet
    await press(dialogButton('비활성화'));
    const patch = calls.find((c) => c.method === 'PATCH')!;
    expect(patch.url).toBe('/api/team-members/on1');
    expect(JSON.parse(patch.body)).toEqual({ is_active: false });
    expect(onRefresh).toHaveBeenCalled();
  });

  it('⭐꺼진 에이전트: 맡은 스토리를 먼저 확인해 열린 스토리 수를 보이고, 확인해야 삭제가 나간다', async () => {
    const { onRefresh } = await mount();
    await press(q('agents-window-fold'));
    await press(q('agents-window-row-off1'));
    await press(q('agents-window-retire'));
    expect(JSON.parse(calls.find((c) => c.url === '/api/agent-retire/off1')!.body)).toEqual({ dry_run: true });
    expect(q('agents-window-open-stories')!.textContent).toContain('2');
    expect(calls.filter((c) => c.url.startsWith('/api/agent-retire/') && JSON.parse(c.body).dry_run === false)).toHaveLength(0);
    await press(dialogButton('삭제'));
    expect(calls.filter((c) => c.url === '/api/agent-retire/off1').map((c) => JSON.parse(c.body).dry_run)).toEqual([true, false]);
    expect(onRefresh).toHaveBeenCalled();
    expect(q('agents-window-detail')).toBeNull(); // the agent is gone: back to the list
  });

  it('열린 스토리가 있어 서버가 거절하면 사람 말로 알린다', async () => {
    retireStatus = 409; retireCode = 'AGENT_RETIRE_BUSY';
    await mount();
    await press(q('agents-window-fold'));
    await press(q('agents-window-row-off1'));
    await press(q('agents-window-retire'));
    await press(dialogButton('삭제'));
    expect(document.body.textContent).toContain(koMessages.settings.agentRetireBusy);
  });

  it('⭐확인 결과가 오기 前에는 삭제 확인이 눌리지 않는다(열린 스토리 수를 보기 前에 지우지 못함)', async () => {
    let release!: () => void; holdPlan = new Promise<void>((r) => { release = r; });
    await mount();
    await press(q('agents-window-fold'));
    await press(q('agents-window-row-off1'));
    await press(q('agents-window-retire'));
    expect(q('agents-window-open-stories')!.textContent).toContain('맡은 스토리를 확인하는 중');
    const confirmBtn = dialogButton('삭제');
    await press(confirmBtn);
    expect(calls.filter((c) => c.url === '/api/agent-retire/off1' && JSON.parse(c.body).dry_run === false)).toHaveLength(0);
    await act(async () => { release(); }); await settle();
    expect(q('agents-window-open-stories')!.textContent).toContain('2');
  });

  it('열린 스토리가 0이면 «없어요»라고 말한다(빈 칸으로 두지 않는다)', async () => {
    openStories = 0;
    await mount();
    await press(q('agents-window-fold'));
    await press(q('agents-window-row-off1'));
    await press(q('agents-window-retire'));
    expect(q('agents-window-open-stories')!.textContent).toContain('열린 스토리는 없어요');
  });

  it('⭐조직에 서버 자신의 발행자뿐이면 빈 목록 상자가 아니라 «아직 없어요» 빈 화면이 나온다', async () => {
    const keep = agents.splice(0, agents.length, agents.find((a) => a.id === 'pub')!);
    try {
      await mount();
      expect(q('agents-window-active')).toBeNull();
      expect(document.body.textContent).toContain('아직 에이전트가 없어요');
    } finally { agents.splice(0, agents.length, ...keep); }
  });

  it('⭐서버 자신의 발행자(켜져 있음)는 켜진 목록에도 접힘에도 없고, «끄기»를 받을 길이 없다', async () => {
    await mount();
    expect(q('agents-window-row-pub')).toBeNull();
    expect(q('agents-window-active')!.textContent).not.toContain('시스템 발행');
    await press(q('agents-window-fold'));
    expect(q('agents-window-row-pub')).toBeNull();
  });
});

describe('키는 한 번만 보인다(AC3)', () => {
  it('⭐키가 화면에 있고 아직 복사 前이면 닫기 전에 한 번 묻는다 — 묻는 동안은 닫히지 않는다', async () => {
    h.phone = true; // the phone sheet's «뒤로» is the close press
    const { onClose } = await mount();
    await press(q('agents-window-tab-hire'));
    await press(q('stub-show-key'));
    await press(q('agents-window-back'));
    expect(onClose).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('키를 아직 복사하지 않았어요');
    await press(dialogButton('계속 보기'));
    expect(onClose).not.toHaveBeenCalled();
    await press(q('agents-window-back'));
    await press(dialogButton('그래도 닫기'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('⭐마법사의 [완료]도 키를 아직 복사하지 않았으면 한 번 묻는다', async () => {
    const { onClose } = await mount();
    await press(q('agents-window-tab-hire'));
    await press(q('stub-show-key'));
    await press(q('stub-finish'));
    expect(onClose).not.toHaveBeenCalled();
    expect(h.finishAnswer, 'the wizard is told the window stayed open (it must not mark the hire as left)').toBe(false);
    expect(document.body.textContent).toContain('키를 아직 복사하지 않았어요');
  });

  it('⭐키가 안 복사된 채 페이지를 떠나는 링크는 막히고, «그래도 닫기»를 골라야만 그리로 간다', async () => {
    const { onClose, onNavigate } = await mount();
    await press(q('agents-window-tab-hire'));
    await press(q('stub-show-key'));
    await press(q('stub-leave'));
    expect(onNavigate).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('키를 아직 복사하지 않았어요');
    await press(dialogButton('계속 보기'));
    expect(onNavigate).not.toHaveBeenCalled();
    await press(q('stub-leave'));
    await press(dialogButton('그래도 닫기'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledWith('http://localhost/flow?view=list');
  });

  it('⭐키가 안 복사된 채 탭을 닫거나 새로고침하면 브라우저가 한 번 묻고, 복사한 뒤에는 묻지 않는다', async () => {
    await mount();
    await press(q('agents-window-tab-hire'));
    const fire = () => { const ev = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(ev); return ev.defaultPrevented; };
    expect(fire()).toBe(false); // no key yet
    await press(q('stub-show-key'));
    expect(fire()).toBe(true);
    await press(q('stub-copy-key'));
    expect(fire()).toBe(false);
  });

  it('복사한 뒤에는 묻지 않고 바로 닫힌다', async () => {
    h.phone = true;
    const { onClose } = await mount();
    await press(q('agents-window-tab-hire'));
    await press(q('stub-show-key'));
    await press(q('stub-copy-key'));
    await press(q('agents-window-back'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('키가 없던 때는 묻지 않는다', async () => {
    h.phone = true;
    const { onClose } = await mount();
    await press(q('agents-window-back'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('폰 390 = 전체 화면 시트(AC5)', () => {
  it('⭐폰은 전체 화면 · «뒤로» 단추가 있고, 넓은 화면은 창 · 뒤로 단추가 없다', async () => {
    h.phone = true;
    await mount();
    expect(q('agents-window')!.getAttribute('data-phone')).toBe('true');
    expect(q('agents-window')!.className).toContain('h-dvh');
    expect(q('agents-window-back')).toBeTruthy();
    await act(async () => { root.unmount(); });
    root = createRoot(container);
    h.phone = false;
    await mount();
    expect(q('agents-window')!.getAttribute('data-phone')).toBe('false');
    expect(q('agents-window-back')).toBeNull();
  });
});

describe('에이전트 추가 칸', () => {
  it('채용 마법사를 창 모양으로 담는다 — 처음 열 땐 아직 마운트하지 않는다', async () => {
    await mount();
    expect(q('recruiter-stub')).toBeNull();
    await press(q('agents-window-tab-hire'));
    expect(q('recruiter-stub')).toBeTruthy();
    expect(h.recruiterProps).toMatchObject({ projectId: 'proj-1', orgId: 'org-1', inWindow: true, showTopBar: false });
  });

  it('⭐마법사의 [완료]는 창을 닫고 목록을 다시 읽는다', async () => {
    const { onClose, onRefresh } = await mount();
    await press(q('agents-window-tab-hire'));
    await press(q('stub-finish'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onRefresh).toHaveBeenCalled();
  });

  it('⭐앱에서 돌아온 길(resume)이면 «에이전트 추가»로 열리고 마법사에 resume이 간다', async () => {
    await mount({ resume: true });
    expect(q('agents-window-tab-hire')!.getAttribute('aria-selected')).toBe('true');
    expect(h.recruiterProps).toMatchObject({ resume: true });
  });
});
