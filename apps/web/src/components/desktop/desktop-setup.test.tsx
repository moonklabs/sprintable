// @vitest-environment jsdom
//
// story #4427 — 웹 설정 페이지: 기본값이 채워진 채 열림 · «시작» 한 번 = confirm 하나 · 실패 갈래 · 코드 없이 온 경우.
import { loadTailwindCascade } from '@/components/docs/lib/tailwind-cascade.test-helper';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import enMessages from '../../../messages/en.json';

const { ctx, sp, router } = vi.hoisted(() => ({ ctx: vi.fn(), sp: { value: null as URLSearchParams | null }, router: { replace: vi.fn(), push: vi.fn() } }));
vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => ctx() }));
// the query the router reports (the dashboard shell adds ?p= with a router replace)
vi.mock('next/navigation', async (orig) => ({ ...(await orig<typeof import('next/navigation')>()), useSearchParams: () => sp.value, useRouter: () => router }));
// story 4670: the end card draws the phone app's QR block (PhoneAppGet) when the app can be got — a published Android store by default;
// one test turns it off (no store · no opt-in page in this environment) for the §E ③f shape
const { phonePub } = vi.hoisted(() => ({ phonePub: { android: true, ios: false } }));
vi.mock('@/lib/phone-app-store', async (orig) => ({ ...(await orig<typeof import('@/lib/phone-app-store')>()), PHONE_APP_PUBLISHED: phonePub }));

import { ATTACHABLE_READ_LIMIT_MS, IN_APP_SETUP_WAIT_MS, DesktopSetup, DesktopSetupEntry, Failure, INSTALL, OpenInDesktopApp, SETUP_APP_LINK, SETUP_REOPEN_LINK, ToolsNotConnected, failureForCode, inviteUntilDate } from './desktop-setup';
import { pickEulReulJosa, pickEunNeunJosa } from '@/lib/korean-particle';
import { DesktopSetupDocWatch } from './desktop-setup-doc-watch';
import { SetupProgressView } from './desktop-setup-progress';
import { DEFAULT_NAV_V3_FLAGS, resolveNavV3Destinations } from '@/lib/nav-v3-destinations';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CODE = `${'A'.repeat(20)}_-${'b'.repeat(21)}`;
// what GET /api/desktop/recipes answers (4831): startable recipes only, each with the server's rows in flow order
const RECIPES: { id: string; key: string; name: string; description?: string; roles: { role: string; kind: 'human' | 'agent' | 'either'; stages: string[] }[] }[] = [
  {
    id: 'rec-1', key: 'org.marketing_loop', name: '마케팅 루프', description: '글감을 모으고 초안을 써요',
    roles: [{ role: '조사', kind: 'agent', stages: ['research'] }, { role: '작성', kind: 'either', stages: ['draft'] }, { role: '연출', kind: 'human', stages: ['review'] }],
  },
  { id: 'rec-2', key: 'org.research_one', name: '조사 한 명', roles: [{ role: '조사', kind: 'agent', stages: ['research'] }] },
];

let container: HTMLDivElement;
let root: Root;
let calls: { url: string; method?: string; body?: unknown }[];
/** What GET /api/desktop/recipes answers now (tests change it: empty · failing · a list). */
let recipesNow: () => Response = () => new Response(JSON.stringify({ recipes: RECIPES }), { status: 200 });
/** story #4565 — what GET /api/desktop/setup/agents answers now (none by default: the page as before). */
let agentsNow: () => Response = () => new Response('{}', { status: 404 });
/** What GET /api/desktop/setups/{id} answers now (the progress tests change it between polls). */
let statusNow: () => unknown = () => ({});
/** story 4670 — GET /api/organizations/{id}/remote-control (default 404: not known → no «폰에서도 다루기» row) and the PUT that switches it on. */
const REMOTE_OFF_OWNER = { enabled: false, can_change: true, enabled_at: null };
let remoteGet: () => Response = () => new Response('{}', { status: 404 });
let remotePut: () => Response = () => new Response(JSON.stringify({ data: { enabled: true, can_change: true, enabled_at: 'now' } }), { status: 200 });
const remoteGetOf = (v: object) => () => new Response(JSON.stringify({ data: v }), { status: 200 });

function stub(confirm: () => Response | Promise<Response>) {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, ...(init?.method ? { method: init.method } : {}), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.endsWith('/api/desktop/recipes')) return recipesNow();
    if (url.includes('/api/desktop/setup/agents')) return agentsNow();
    if (url.includes('/api/desktop/setup-codes/')) return confirm();
    if (url.includes('/api/desktop/setups/')) return new Response(JSON.stringify(statusNow()), { status: 200 });
    if (/\/api\/organizations\/[^/]+\/remote-control$/.test(url)) return init?.method === 'PUT' ? remotePut() : remoteGet();
    return new Response('{}', { status: 404 });
  }));
}

async function mount(node: React.ReactNode, role = 'owner') {
  ctx.mockReturnValue({ projectId: 'p-1', currentProjectSlug: 'proj', userName: '김지우', orgId: 'o-1', orgMemberships: [{ orgId: 'o-1', orgName: 'O', orgSlug: 'o', role }] });
  await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">{node}</NextIntlClientProvider>); });
  for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
}
const text = () => container.textContent ?? '';
/** the visible radio/checkbox part (a span role=radio|checkbox) — checked state is aria-checked */
const isOn = (el: Element | null | undefined) => el?.getAttribute('aria-checked') === 'true';
/** Change the address `#` and wait for the page's own `hashchange` handling (listeners run in the order they were added,
 * so the page's handler has run when this one does) — no sleeping. */
const setHash = async (h: string) => {
  await act(async () => {
    const fired = new Promise<void>((r) => window.addEventListener('hashchange', () => r(), { once: true }));
    window.location.hash = h;
    await fired;
  });
};
const startButton = () => [...container.querySelectorAll('button')].find((b) => b.textContent === '시작') as HTMLButtonElement;
// 4446: the recipe list is folded to the chosen one — open it the way a person does ([바꾸기] on the chosen card)
const openRecipes = async () => {
  const b = container.querySelector('[data-testid=setup-recipe-chosen] button') as HTMLButtonElement | null;
  if (b) await act(async () => { b.click(); });
};

beforeEach(() => { remoteGet = () => new Response('{}', { status: 404 }); remotePut = () => new Response(JSON.stringify({ data: { enabled: true, can_change: true, enabled_at: 'now' } }), { status: 200 }); agentsNow = () => new Response('{}', { status: 404 }); recipesNow = () => new Response(JSON.stringify({ recipes: RECIPES }), { status: 200 }); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.unstubAllGlobals(); sessionStorage.clear(); });
const events = () => calls.filter((c) => c.url.endsWith('/api/onboarding/events')).map((c) => c.body as { event: string; session_id: string });

describe('[SID:4427] desktop setup page', () => {
  it('opens with defaults: first recipe · human role «나 · 이름» · agent roles on the first runtime · folder ~/Sprintable/{recipe}', async () => {
    stub(() => new Response('{}', { status: 200 }));
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} />);
    await openRecipes();
    expect((container.querySelector('[role=radio][data-recipe-id][data-checked]') as HTMLElement).dataset.recipeId).toBe('rec-1');
    expect(text()).toContain('나 · 김지우');
    const selects = [...container.querySelectorAll('select[data-slot="select"]')] as HTMLSelectElement[];
    expect(selects.map((s) => s.value)).toEqual(['claude', 'claude']); // 조사 · 작성(either)
    expect(text()).toContain('~/Sprintable/마케팅 루프');
    expect(text()).toContain('에이전트 2개를 이 컴퓨터에 만들고 첫 작업을 맡겨요 · 연출은 내가 맡아요');
    // PO 00:41Z · Yuna v17, placed by 4446 (Yuna b2d15f85 ②): the tool note ends the flow just above the start row; the row
    // itself carries «시작» and its one line
    const row = container.querySelector('[data-testid=setup-start-row]') as HTMLElement;
    // story 4708 (Yuna `4708-copy-1016.md` row 4): after the app stopped deciding what is asked, the note no longer promises «그때마다 물어봐요»
    expect(row.previousElementSibling?.textContent).toBe('에이전트는 Sprintable 안의 일은 묻지 않고 해요. 이 컴퓨터의 파일 · 명령 · 다른 도구는 이 컴퓨터의 Claude Code · Codex · OpenCode 설정대로 묻거나 바로 해요.');
    expect(row.previousElementSibling?.textContent).not.toContain('그때마다');
    // the English note is pinned too (a literal — not read back from the JSON it comes from): no «ask each time» promise
    const enNote = (enMessages as unknown as { desktop: { setup: { toolNote: string } } }).desktop.setup.toolNote;
    expect(enNote).toBe("Agents work in Sprintable without asking. Files, commands and other tools on this computer follow this computer's Claude Code, Codex or OpenCode settings — they ask or go ahead as those settings say.");
    expect(enNote).not.toContain('ask each time');
    expect([...row.querySelectorAll('p')][0].textContent).toBe('에이전트 2개를 이 컴퓨터에 만들고 첫 작업을 맡겨요 · 연출은 내가 맡아요');
    expect(text()).not.toContain('발행'); // channel stage → later
    expect(startButton().disabled).toBe(false);
  });

  it('«시작» = one confirm with {role, runtime} for agent rows and the folder hint — nothing else is called', async () => {
    stub(() => new Response(JSON.stringify({ data: { work_item_id: 'w-1' } }), { status: 200 }));
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} />);
    await act(async () => { startButton().click(); });
    for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
    const posts = calls.filter((c) => c.body !== undefined);
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toContain('/api/desktop/setup-codes/confirm');
    expect(posts[0].url).not.toContain(CODE); // the code rides in the body only
    expect(posts[0].body).toEqual({ code: CODE, project_id: 'p-1', recipe_id: 'rec-1', roles: [{ role: '조사', runtime: 'claude' }, { role: '작성', runtime: 'claude' }], workdir_hint: '~/Sprintable/마케팅 루프' });
    expect(text()).toContain('에이전트를 시작하고 있어요');
  });

  it('only one runtime found → text, no picker, for an agent-only role', async () => {
    stub(() => new Response('{}'));
    await mount(<DesktopSetup code={CODE} runtimes={['codex']} />);
    expect(text()).toContain('Codex · 이 컴퓨터에 있음');
  });

  it('failures: nothing found ① · not an org admin ② · expired ④ · offline ⑤ — each with its one action', async () => {
    stub(() => new Response('{}'));
    await mount(<DesktopSetup code={CODE} runtimes={[]} />);
    expect(text()).toContain('이 컴퓨터에서 에이전트를 찾지 못했어요');
    expect(text()).toContain('curl -fsSL https://claude.ai/install.sh | bash');
    expect(text()).toContain('curl -fsSL https://github.com/openai/codex/releases/latest/download/install.sh | sh');
    expect(text()).not.toContain('npm install');
    expect(text()).toContain('Mac 앱 아래쪽 «에이전트 준비가 필요해요» 카드에서 [설치하고 로그인하기]를 한 번 누르면 이어져요.'); // story 4765
    expect((container.querySelector(`a[href="${SETUP_APP_LINK}"]`) as HTMLAnchorElement).textContent).toBe('다시 찾기');
    await act(async () => { root.unmount(); }); root = createRoot(container);

    stub(() => new Response('{}'));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />, 'member');
    expect(text()).toContain('에이전트를 만들려면 조직 관리자여야 해요');
    await act(async () => { root.unmount(); }); root = createRoot(container);

    stub(() => new Response(JSON.stringify({ error: { code: 'code_expired', message: 'x' } }), { status: 410 }));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    await act(async () => { startButton().click(); });
    for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
    expect(text()).toContain('설정 시간이 지났어요');
    // story 4669 (Yuna A-5): the expired card's button names what it does — a new code (the disconnected card keeps «앱에서 다시 시작»)
    expect(text()).toContain('새 코드로 다시 열면 처음부터 골라요');
    expect((container.querySelector(`a[href="${SETUP_APP_LINK}"]`) as HTMLAnchorElement).textContent).toBe('새 코드로 다시');
    await act(async () => { root.unmount(); }); root = createRoot(container);

    stub(() => { throw new TypeError('fetch failed'); });
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    await act(async () => { startButton().click(); });
    for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
    expect(text()).toContain('연결이 끊겼어요');
  });


  it('story 4721: a member who came for a recruited agent (agent=…) keeps it through [다시 확인] — the fragment carries the agent too', async () => {
    vi.stubGlobal('location', { ...window.location, pathname: '/desktop/setup', search: '', hash: '', reload: vi.fn() } as unknown as Location);
    let replaced = '';
    const replaceState = vi.spyOn(window.history, 'replaceState').mockImplementation((_s, _t, url) => { replaced = String(url); });
    stub(() => new Response('{}'));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} setupId="s-1" preselect="agent-1" />, 'member');
    await act(async () => { ([...container.querySelectorAll('button')].find((b) => b.textContent === '다시 확인') as HTMLButtonElement).click(); });
    expect(new URLSearchParams(replaced.split('#')[1]).get('agent')).toBe('agent-1');
    replaceState.mockRestore();
  });

  it('story 4721: the server refuses «시작» as not-admin (the page took them for an admin) → the member card, and [다시 확인] reloads WITH the setup values', async () => {
    const order: string[] = [];
    vi.stubGlobal('location', { ...window.location, pathname: '/desktop/setup', search: '', hash: '', reload: vi.fn(() => { order.push('reload'); }) } as unknown as Location);
    let replaced = '';
    const replaceState = vi.spyOn(window.history, 'replaceState').mockImplementation((_s, _t, url) => { replaced = String(url); order.push('replace'); });
    stub(() => new Response(JSON.stringify({ error: { code: 'not_org_admin', message: 'x' } }), { status: 403 }));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} setupId="s-1" />);
    await act(async () => { startButton().click(); });
    for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
    expect(text()).toContain('에이전트를 만들려면 조직 관리자여야 해요');
    await act(async () => { ([...container.querySelectorAll('button')].find((b) => b.textContent === '다시 확인') as HTMLButtonElement).click(); });
    expect(order).toEqual(['replace', 'reload']);
    expect(replaced.startsWith('/desktop/setup#')).toBe(true);
    const q = new URLSearchParams(replaced.split('#')[1]);
    expect([q.get('code'), q.get('setup'), q.get('runtimes')]).toEqual([CODE, 's-1', 'claude']); // not only the code: everything the page held
    replaceState.mockRestore();
  });
  it('[SID:5009] a reload keeps the runtime words the app said (rt-opencode) — else a modern app would read as «outdated» after [다시 확인]', async () => {
    vi.stubGlobal('location', { ...window.location, pathname: '/desktop/setup', search: '', hash: '', reload: vi.fn() } as unknown as Location);
    let replaced = '';
    const replaceState = vi.spyOn(window.history, 'replaceState').mockImplementation((_s, _t, url) => { replaced = String(url); });
    stub(() => new Response('{}'));
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'opencode']} setupId="s-1" appRuntimeWords={['rt-opencode']} />, 'member');
    await act(async () => { ([...container.querySelectorAll('button')].find((b) => b.textContent === '다시 확인') as HTMLButtonElement).click(); });
    expect(new URLSearchParams(replaced.split('#')[1]).get('caps') ?? '').toContain('rt-opencode');
    replaceState.mockRestore();
  });

  it('confirm codes → screens (closed list); an unknown code is not guessed', () => {
    expect(failureForCode('not_org_admin')).toBe('not-admin');
    expect(failureForCode('person_session_required')).toBe('not-admin');
    expect(failureForCode('code_used')).toBe('expired');
    expect(failureForCode('roles_invalid')).toBe('recipes-changed');
    expect(failureForCode('recipe_too_large')).toBe('recipe-too-big');
    expect(failureForCode('no_agent_role')).toBe('recipes-changed');
    expect(failureForCode('PLAN_LIMIT_EXCEEDED', 'agent')).toBe('agent-limit');
    expect(failureForCode('PLAN_LIMIT_EXCEEDED', 'storage')).toBeNull();
    expect(failureForCode(undefined)).toBeNull();
  });

  it('empty or «~» folder blocks «시작»', async () => {
    stub(() => new Response('{}'));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    await act(async () => { (container.querySelector('section[aria-labelledby=setup-folder] button') as HTMLButtonElement).click(); });
    const input = container.querySelector('section[aria-labelledby=setup-folder] input') as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => { setValue.call(input, '~'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    expect(startButton().disabled).toBe(true);
    expect(text()).toContain('홈 폴더 안의 한 폴더를 적어 주세요');
  });

  it('⑥(가) Claude blocked: Codex takes the roles, the blocked choice is only a turned-off option, one note line', async () => {
    stub(() => new Response(JSON.stringify({ data: {} }), { status: 200 }));
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} blocked={['claude']} />);
    expect(text()).toContain('Codex · 이 컴퓨터에 있음'); // 조사: only Codex left → text, no picker
    const select = container.querySelector('select[data-slot="select"]') as HTMLSelectElement; // 작성(either): Codex · 나 · (꺼진) Claude Code
    expect(select.value).toBe('codex');
    const off = [...select.options].find((o) => o.value === 'claude-blocked')!;
    expect(off.disabled).toBe(true);
    expect(off.textContent).toBe('Claude Code · 회사 설정으로 쓸 수 없어요');
    expect(container.querySelectorAll('[data-testid=setup-blocked-note]')).toHaveLength(1);
    await act(async () => { startButton().click(); });
    for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
    expect((calls.find((c) => c.body)!.body as { roles: unknown }).roles).toEqual([{ role: '조사', runtime: 'codex' }, { role: '작성', runtime: 'codex' }]);
  });

  it('⑥ only blocked runtimes found → the full ⑥ screen; nothing found at all → ①', async () => {
    stub(() => new Response('{}'));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} blocked={['claude']} />);
    expect(text()).toContain('회사 설정 때문에 이 컴퓨터에서는 연결할 수 없어요');
    expect(text()).not.toContain('에이전트를 찾지 못했어요');
  });

  it('⑥(나) cause unknown: a neutral card that does not claim the cause — with a Claude Code agent, how to answer its trust question', async () => {
    const retry = vi.fn();
    stub(() => new Response('{}'));
    await mount(<ToolsNotConnected onRetry={retry} claude />);
    expect(text()).toContain('에이전트에 Sprintable이 아직 연결되지 않았어요');
    // Yuna v27 · PO 12:11Z: the CLI's own English choice quoted as it is; which line starts selected differs by Claude Code
    // version (2.1.285 = No · 2.1.142 = Yes), so the text says where ❯ must be, not which key to press
    expect(text()).toContain('Claude Code 터미널이 작업 폴더를 믿을지 묻고 있다면 화살표 키로 ❯를 «Yes, I trust this folder»에 맞춘 뒤 Enter를 눌러 주세요. 그래도 연결되지 않으면 회사 설정이나 네트워크 때문일 수 있어요');
    await act(async () => { (container.querySelector('button') as HTMLButtonElement).click(); });
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('⑥(나) cause unknown with Codex only: no trust sentence (Codex does not ask it)', async () => {
    stub(() => new Response('{}'));
    await mount(<ToolsNotConnected onRetry={vi.fn()} claude={false} />);
    expect(text()).toContain('에이전트는 켜졌지만 Sprintable 작업을 받을 연결이 아직 만들어지지 않았어요. 회사 설정이나 네트워크 때문일 수 있어요');
    expect(text()).not.toMatch(/믿을지|trust/);
  });

  it('the setup values come after # and leave the address as soon as they are read (PO 09:45Z)', async () => {
    stub(() => new Response('{}'));
    window.history.replaceState(null, '', `/desktop/setup#code=${CODE}&setup=s-0&runtimes=claude`);
    await mount(<DesktopSetupEntry />);
    expect(window.location.hash).toBe('');
    expect(window.location.href).not.toContain(CODE);
    expect(text()).toContain('에이전트를 이 컴퓨터에서 시작해요');
    await act(async () => { root.unmount(); }); root = createRoot(container);
    window.history.replaceState(null, '', '/desktop/setup');
    stub(() => new Response('{}'));
    await mount(<DesktopSetupEntry />);
    expect(text()).toContain('데스크톱 앱에서 열어 주세요'); // nothing after # and nothing carried: a browser visit (AC5)
  });

  it('values that arrive after the page is up (same-document # change — the app reopens after an email login) are read and taken off the address (dev 실측 15:24Z)', async () => {
    stub(() => new Response('{}'));
    window.history.replaceState(null, '', '/desktop/setup');
    await mount(<DesktopSetupEntry />);
    expect(text()).toContain('데스크톱 앱에서 열어 주세요');
    await setHash(`code=${CODE}&setup=s-1&runtimes=claude`);
    for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
    expect(text()).toContain('에이전트를 이 컴퓨터에서 시작해요');
    await vi.waitFor(() => expect(window.location.hash).toBe('')); // state, not a tick count — the same race as the #progress case below
    await vi.waitFor(() => expect(window.location.href).not.toContain(CODE));
    // a newer code (the app restarted the setup) replaces the older one — «시작» sends the newer code
    const NEWER = `${'Z'.repeat(20)}_-${'y'.repeat(21)}`;
    await setHash(`code=${NEWER}&setup=s-2&runtimes=claude`);
    for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
    await vi.waitFor(() => expect(window.location.href).not.toContain(NEWER)); // state, not a tick count
    await act(async () => { startButton().click(); });
    for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
    expect((calls.find((c) => c.url.includes('/confirm'))!.body as { code: string }).code).toBe(NEWER);
    // an unrelated # (an in-page anchor) is left alone and changes nothing
    await setHash('section-2');
    expect(window.location.hash).toBe('#section-2');
  });

  it('[SID:4504] values that arrive in-page are kept even when another replace takes the # off the address before this page handles the change', async () => {
    stub(() => new Response('{}'));
    window.history.replaceState(null, '', '/desktop/setup');
    await mount(<DesktopSetupEntry />);
    expect(text()).toContain('데스크톱 앱에서 열어 주세요');
    // the app puts `#code=…` in (same document) and, before the page's hashchange handler runs, the shell's `?p=` normalization
    // replaces the address without it — the order a person met in the app (kindnessB 13:07:45Z · 4504 AC0)
    await act(async () => {
      const fired = new Promise<void>((r) => window.addEventListener('hashchange', () => r(), { once: true }));
      window.location.hash = `code=${CODE}&setup=s-1&runtimes=claude`;
      window.history.replaceState(null, '', '/desktop/setup?p=p-1');
      await fired;
    });
    for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
    expect(text()).toContain('에이전트를 이 컴퓨터에서 시작해요');
    expect(text()).not.toContain('데스크톱 앱에서 열어 주세요');
    expect(window.location.href).not.toContain(CODE);
  });

  it('when the router query changes (the shell adds ?p=), setup values back in the address are taken off again (dev 실측 15:31Z)', async () => {
    stub(() => new Response('{}'));
    sp.value = new URLSearchParams('');
    window.history.replaceState(null, '', `/desktop/setup#code=${CODE}&setup=s-0&runtimes=claude`);
    await mount(<DesktopSetupEntry />);
    expect(window.location.hash).toBe('');
    // the router's replace put the old address (with #) back and changed the query
    window.history.replaceState(null, '', `/desktop/setup?p=p-1#code=${CODE}&setup=s-0&runtimes=claude`);
    sp.value = new URLSearchParams('p=p-1');
    await mount(<DesktopSetupEntry />);
    expect(window.location.hash).toBe('');
    expect(window.location.search).toBe('?p=p-1');
    expect(text()).toContain('에이전트를 이 컴퓨터에서 시작해요'); // the form stays (values were in memory)
    sp.value = null;
  });

  it('every setup card wraps Korean by words (break-keep — Yuna 00:43Z: «없 / 어요» at 390)', async () => {
    stub(() => new Response('{}'));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    expect(container.firstElementChild!.className).toContain('break-keep');
    await act(async () => { root.unmount(); }); root = createRoot(container);
    recipesNow = () => new Response(JSON.stringify({ recipes: [] }), { status: 200 });
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    expect(container.firstElementChild!.className).toContain('break-keep');
    recipesNow = () => new Response(JSON.stringify({ recipes: RECIPES }), { status: 200 });
    await act(async () => { root.unmount(); }); root = createRoot(container);
    await mount(<OpenInDesktopApp />);
    expect(container.firstElementChild!.className).toContain('break-keep');
  });

  it('the list is the server\'s (4831): drawn as it comes; a key shown as a name or a people-only card never shows (display guard)', async () => {
    const extra = [
      { id: 'rec-key', key: 'org.moonklabs.work.gate_cycle', name: 'org.moonklabs.work.gate_cycle', roles: [{ role: '작업', kind: 'agent' as const, stages: ['a'] }] },
      { id: 'rec-people', key: 'org.people_only', name: '사람만', roles: [{ role: '검토', kind: 'human' as const, stages: ['a'] }] },
      // approval-only either role — the server sends it as a row; the web used to drop it (→ roles_invalid at «시작»)
      { id: 'rec-loop', key: 'preset.loop_agency', name: '루프 대행', roles: [{ role: '기획', kind: 'agent' as const, stages: ['plan'] }, { role: '검수', kind: 'either' as const, stages: ['approve'] }] },
    ];
    RECIPES.push(...extra);
    try {
      stub(() => new Response(JSON.stringify({ setup_id: 's', members: [], work_item_id: 'w' }), { status: 200 }));
      await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
      await openRecipes();
      const ids = [...container.querySelectorAll('[role=radio][data-recipe-id]')].map((i) => (i as HTMLElement).dataset.recipeId);
      expect(ids).toEqual(['rec-1', 'rec-2', 'rec-loop']);
      expect(text()).not.toContain('org.moonklabs.work.gate_cycle');
      await act(async () => { (container.querySelector('[role=radio][data-recipe-id=rec-loop]') as HTMLElement).click(); });
      await act(async () => { startButton().click(); });
      for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
      expect((calls.find((c) => c.url.includes('/confirm'))!.body as { roles: unknown }).roles).toEqual([{ role: '기획', runtime: 'claude' }, { role: '검수', runtime: 'claude' }]);
    } finally { RECIPES.splice(RECIPES.length - extra.length, extra.length); }
  });

  it('an empty list → «이 컴퓨터에서 시작할 수 있는 워크플로우가 없어요» · [다시 확인] reads the list again (Yuna 00:25Z); a failed read → «워크플로우 목록을 불러오지 못했어요» (not ⑤) · [다시 시도] reads the list again (not «시작»)', async () => {
    recipesNow = () => new Response(JSON.stringify({ recipes: [] }), { status: 200 });
    stub(() => new Response('{}'));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    expect(text()).toContain('이 컴퓨터에서 시작할 수 있는 워크플로우가 없어요');
    expect(text()).toContain('조직의 워크플로우에서 그런 워크플로우를 켠 뒤 다시 확인해 주세요');
    expect(container.querySelectorAll('a').length).toBe(0); // no link away (the code is in memory only)
    recipesNow = () => new Response(JSON.stringify({ recipes: RECIPES }), { status: 200 });
    await act(async () => { ([...container.querySelectorAll('button')].find((b) => b.textContent === '다시 확인') as HTMLButtonElement).click(); });
    for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
    expect(startButton()).toBeTruthy();
    await act(async () => { root.unmount(); }); root = createRoot(container);

    recipesNow = () => new Response('{}', { status: 503 });
    stub(() => new Response('{}'));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    // its own card: nothing is chosen yet, so ⑤'s «고른 레시피와 설정은 그대로» would be false (PO 01:00Z · Yuna v18)
    expect(text()).toContain('워크플로우 목록을 불러오지 못했어요');
    expect(text()).toContain('인터넷 연결을 확인하거나 잠시 뒤 다시 시도해 주세요.');
    expect(text()).not.toContain('고른 워크플로우와 설정은 그대로');
    recipesNow = () => new Response(JSON.stringify({ recipes: RECIPES }), { status: 200 });
    const before = calls.filter((c) => c.url.includes('/api/desktop/recipes')).length;
    await act(async () => { ([...container.querySelectorAll('button')].find((b) => b.textContent === '다시 시도') as HTMLButtonElement).click(); });
    for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
    expect(calls.filter((c) => c.url.includes('/api/desktop/recipes')).length).toBe(before + 1);
    expect(calls.some((c) => c.url.includes('/confirm'))).toBe(false);
    expect(startButton()).toBeTruthy();
    recipesNow = () => new Response(JSON.stringify({ recipes: RECIPES }), { status: 200 });
  });

  it('the web keeps no setup value anywhere (no storage) and has no login-page branch for the desktop (PO 09:58Z)', async () => {
    stub(() => new Response('{}'));
    window.history.replaceState(null, '', `/desktop/setup#code=${CODE}&setup=s-1&runtimes=claude`);
    await mount(<DesktopSetupEntry />);
    expect(JSON.stringify({ ...sessionStorage }) + JSON.stringify({ ...localStorage })).not.toContain(CODE);
    expect(events().filter((e) => e.event === 'desktop_setup_signed_in')).toEqual([]); // the shell sends it now
    const fs = await import('node:fs');
    const path = await import('node:path');
    const login = fs.readFileSync(path.join(__dirname, '../../app/login/page.tsx'), 'utf8');
    expect(login).not.toMatch(/desktop/i);
  });

  it('4426 · AC2: while a setup runs in this tab, opening a guide link sends desktop_doc_opened; other links and other tabs send nothing', async () => {
    stub(() => new Response('{}'));
    await mount(<><DesktopSetup code={CODE} runtimes={['claude']} setupId="s-2" /><DesktopSetupDocWatch /><a href="https://sprintable.ai/ko/blog/desktop" onClick={(e) => e.preventDefault()}>guide</a><a href="https://example.com/kanban" onClick={(e) => e.preventDefault()}>board</a></>);
    const [guide, board] = [...container.querySelectorAll('a')].filter((a) => ['guide', 'board'].includes(a.textContent ?? ''));
    await act(async () => { board!.click(); guide!.click(); });
    expect(events().map((e) => [e.event, e.session_id])).toEqual([['desktop_doc_opened', 's-2']]);
    sessionStorage.clear();
    await act(async () => { guide!.click(); });
    expect(events()).toHaveLength(1);
  });

  it('opened without a code (a browser, AC5): «데스크톱 앱에서 열어 주세요» with «앱 열기»', async () => {
    stub(() => new Response('{}'));
    await mount(<OpenInDesktopApp />);
    expect(text()).toContain('데스크톱 앱에서 열어 주세요');
    // story 4504 AC2: «take me back to my setup» — the app opens the setup it launched (never a second set of agents by accident)
    expect((container.querySelector(`a[href="${SETUP_REOPEN_LINK}"]`) as HTMLAnchorElement).textContent).toBe('앱 열기');
    expect(SETUP_REOPEN_LINK).toBe('ai.sprintable:/desktop/setup?intent=reopen');
    expect(container.querySelector(`a[href="${SETUP_APP_LINK}"]`)).toBeNull();
  });

  // story 4696 — on the DEV web a page reached without `app` (a plain browser tab) opens the dev setup app's own scheme; the prod web keeps ai.sprintable
  it('[4696] dev web: no `app` → the buttons open ai.sprintable.dev: · `app=check` keeps its own · the production web keeps the default', async () => {
    stub(() => new Response('{}'));
    const hrefs = () => [...container.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    try {
      vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://dev-app.sprintable.ai');
      sp.value = null;
      await mount(<OpenInDesktopApp />);
      expect(hrefs()).toEqual(['ai.sprintable.dev:/desktop/setup?intent=reopen']);
      await mount(<Failure failure="expired" />);
      expect(hrefs()).toContain('ai.sprintable.dev:/desktop/setup');
      expect(hrefs()).not.toContain('ai.sprintable:/desktop/setup');
      sp.value = new URLSearchParams({ app: 'evil' });
      await mount(<OpenInDesktopApp />);
      expect(hrefs()).toEqual(['ai.sprintable.dev:/desktop/setup?intent=reopen']);
      sp.value = new URLSearchParams('app=check');
      await mount(<OpenInDesktopApp />);
      expect(hrefs()).toEqual(['ai.sprintable.check:/desktop/setup?intent=reopen']);
      vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.sprintable.ai');
      sp.value = null;
      await mount(<OpenInDesktopApp />);
      expect(hrefs()).toEqual(['ai.sprintable:/desktop/setup?intent=reopen']);
    } finally { sp.value = null; vi.unstubAllEnvs(); }
  });

  // story #4626 — the page the check app opened (`?app=check`) sends its buttons back to the check app; a typed address
  // (no `app`) or a value off the closed table keeps the default links byte for byte
  it('[4626] ?app=check → the buttons open ai.sprintable.check: · off the table → the default links', async () => {
    stub(() => new Response('{}'));
    const hrefs = () => [...container.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    try {
      sp.value = new URLSearchParams('app=check');
      await mount(<OpenInDesktopApp />);
      expect(hrefs()).toEqual(['ai.sprintable.check:/desktop/setup?intent=reopen']);
      await mount(<Failure failure="expired" />);
      expect(hrefs()).toContain('ai.sprintable.check:/desktop/setup');
      expect(hrefs()).not.toContain(SETUP_APP_LINK);
      for (const off of ['evil', 'CHECK', 'ai.sprintable.check', '']) {
        sp.value = new URLSearchParams({ app: off });
        await mount(<OpenInDesktopApp />);
        expect(hrefs(), off).toEqual([SETUP_REOPEN_LINK]);
      }
    } finally { sp.value = null; }
  });
});

describe('[SID:4765] the install commands the page offers (other screens import them)', () => {
  it('INSTALL is exported, one command per runtime — claude\'s official installer and Codex\'s GitHub release installer (the README address answers 404)', () => {
    expect(INSTALL).toEqual({
      claude: 'curl -fsSL https://claude.ai/install.sh | bash',
      codex: 'curl -fsSL https://github.com/openai/codex/releases/latest/download/install.sh | sh',
      opencode: 'curl -fsSL https://opencode.ai/install | bash', // story 5009 — the same string as the app's table (desktop-electron/src/runtime-install.ts)
    });
    expect(JSON.stringify(INSTALL)).not.toContain('chatgpt.com');
  });
});

describe('[SID:4565] existing agents moved to this computer', () => {
  const DAN = 'a1111111-0000-4000-8000-000000000001';
  const MINI = 'a1111111-0000-4000-8000-000000000002';
  const GONE = 'a1111111-0000-4000-8000-000000000003';
  const OUT = 'a1111111-0000-4000-8000-000000000004';
  const AGENTS = [
    { id: DAN, name: '댄 어윈', runtime: 'claude', live_keys: 1, last_used_at: new Date(Date.now() - 5 * 60_000).toISOString(), in_project: true },
    { id: MINI, name: '미니', runtime: 'codex', live_keys: 2, last_used_at: null, in_project: true },
    { id: GONE, name: '고요', runtime: 'claude', live_keys: 0, last_used_at: null, in_project: true },
    { id: OUT, name: '바깥', runtime: 'claude', live_keys: 0, last_used_at: null, in_project: false },
  ];
  const selectOf = (role: string) => container.querySelector(`select[aria-label^="${role}"]`) as HTMLSelectElement;
  const choose = async (role: string, value: string) => {
    const sel = selectOf(role);
    await act(async () => { sel.value = value; sel.dispatchEvent(new Event('change', { bubbles: true })); });
  };
  const optionText = (sel: HTMLSelectElement, value: string) => [...sel.options].find((o) => o.value === value);

  it('none to move → the select as before (no groups) and nothing else changes', async () => {
    stub(() => new Response('{}', { status: 200 }));
    agentsNow = () => new Response(JSON.stringify({ agents: [] }), { status: 200 });
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} />);
    expect(container.querySelectorAll('optgroup')).toHaveLength(0);
    expect(calls.some((c) => c.url.includes('/api/desktop/setup/agents?project_id=p-1'))).toBe(true);
  });

  it('three groups in one select · a runtime not here or an agent picked for another role is a turned-off option with why', async () => {
    stub(() => new Response('{}', { status: 200 }));
    agentsNow = () => new Response(JSON.stringify({ agents: AGENTS }), { status: 200 });
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    const research = selectOf('조사');
    expect([...research.querySelectorAll('optgroup')].map((g) => g.label)).toEqual(['새로 만들기', '이미 있는 에이전트']); // agent row: no person
    expect([...selectOf('작성').querySelectorAll('optgroup')].map((g) => g.label)).toEqual(['새로 만들기', '이미 있는 에이전트', '사람']); // either row
    const mini = optionText(research, `agent:${MINI}`)!;
    expect([mini.disabled, mini.textContent]).toEqual([true, '미니 · Codex가 이 컴퓨터에 없어요']);
    // story 4678 (PO 04:37Z → P1′-a): not on the team yet is not an option here (a disabled line cannot hold [프로젝트에 추가]) — it is
    // in the list under the rows with its button (desktop-setup.4678.test)
    expect(optionText(research, `agent:${OUT}`)).toBeUndefined();
    await choose('조사', `agent:${DAN}`);
    const elsewhere = optionText(selectOf('작성'), `agent:${DAN}`)!;
    expect([elsewhere.disabled, elsewhere.textContent]).toEqual([true, '댄 어윈 · 다른 역할에 골랐어요']);
  });

  // ── story 4678 (P1′-a · Yuna §J): [프로젝트에 추가] on an agent the organization has that this project's team does not ──
  const OUT2 = 'a1111111-0000-4000-8000-000000000005';
  const ZED = 'a1111111-0000-4000-8000-000000000006'; // Codex, off the team — and Codex is not on this computer
  const outsider = (id: string, name: string, runtime = 'claude') => ({ id, name, runtime, live_keys: 0, last_used_at: null, in_project: false });
  let onTeam = new Set<string>();
  /** the agents list as the server tells it: whoever was put on the team reads `in_project: true` from then on */
  const agentsWith = (extra: object[] = []) => () => new Response(JSON.stringify({
    agents: [...AGENTS, ...extra].map((a) => ('id' in a && onTeam.has(String(a.id)) ? { ...a, in_project: true } : a)),
  }), { status: 200 });
  /** `post(n, memberId)` answers the n-th POST /api/projects/{id}/access (a throw = a dropped connection) */
  function stubGrant(post: (n: number, memberId: string) => Response | Promise<Response>) {
    onTeam = new Set();
    stub(() => new Response('{}', { status: 200 }));
    const base = globalThis.fetch as unknown as (i: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
    let n = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/projects/') && url.endsWith('/access')) {
        const body = JSON.parse(String(init?.body));
        calls.push({ url, method: init?.method, body });
        const res = await post(++n, body.member_id);
        if (res.ok || res.status === 409) onTeam.add(body.member_id);
        return res;
      }
      return base(input, init);
    }));
  }
  const putButtons = () => [...container.querySelectorAll('[data-testid=setup-put-on-team]')] as HTMLButtonElement[];
  const press = async (b: HTMLButtonElement) => { await act(async () => { b.click(); }); for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); }); };
  const posts = () => calls.filter((c) => c.url.includes('/api/projects/') && c.url.endsWith('/access'));
  const doneLine = () => container.querySelector('[data-testid=setup-put-on-team-done]') as HTMLElement;
  const failedLine = () => container.querySelector('[data-testid=setup-put-on-team-failed]') as HTMLElement | null;

  it('[SID:4678] not on the team → no option in the select; a line in an open list with [프로젝트에 추가] · a runtime this computer lacks gets no button', async () => {
    stubGrant(() => new Response('{}', { status: 201 }));
    agentsNow = agentsWith([outsider(ZED, '제드', 'codex')]);
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    expect(optionText(selectOf('조사'), `agent:${OUT}`)).toBeUndefined(); // reverted (a disabled option again) → defined
    const group = container.querySelector('[data-testid=setup-not-on-team]') as HTMLDetailsElement;
    expect(group.open).toBe(true); // AC3: open from the start — «넣기 → 고르기 → [시작]» is 3 hands, not 4 (a folded list needed one to open it)
    expect(group.querySelector('summary')!.textContent).toBe('프로젝트에 없는 에이전트 1개');
    expect(group.textContent).not.toContain('제드');
    const [b] = putButtons();
    expect(putButtons()).toHaveLength(1);
    expect([b.textContent, b.getAttribute('aria-label')]).toEqual(['프로젝트에 추가', '프로젝트에 추가 · 바깥']);
    expect(group.querySelector('[data-testid=setup-not-on-team-row]')!.textContent).toContain('바깥 · 이 프로젝트에 아직 없어요');
    expect(doneLine().textContent).toBe('');
  });

  it('[SID:4678 AC3] the list is OPEN from the start for one, two or more not on the team (the button is reachable without a hand to open it); none → not drawn; a person can fold it and a re-render leaves it as they left it', async () => {
    stubGrant(() => new Response('{}', { status: 201 }));
    agentsNow = agentsWith([outsider(OUT2, '바깥 둘')]);
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    let group = container.querySelector('[data-testid=setup-not-on-team]') as HTMLDetailsElement;
    expect(group.open).toBe(true);
    expect(group.querySelector('summary')!.textContent).toBe('프로젝트에 없는 에이전트 2개');
    expect(putButtons()).toHaveLength(2);
    // a person folds it; another agent goes onto the team (a re-render) → it stays folded (never forced open again)
    await act(async () => { group.open = false; });
    await press(putButtons()[0]);
    group = container.querySelector('[data-testid=setup-not-on-team]') as HTMLDetailsElement;
    expect(group.querySelector('summary')!.textContent).toBe('프로젝트에 없는 에이전트 1개');
    expect(group.open).toBe(false);
  });

  it('[SID:4678] [프로젝트에 추가] → one POST {member_id}, the list read again, the agent is an option (not picked), one line says so, focus goes to the role select, the code is not touched', async () => {
    stubGrant(() => new Response('{}', { status: 201 }));
    agentsNow = agentsWith();
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    const count = (m: (u: string) => boolean) => calls.filter((c) => m(c.url)).length;
    const recipesBefore = count((u) => u.endsWith('/api/desktop/recipes'));
    const agentsBefore = count((u) => u.includes('/api/desktop/setup/agents'));
    await press(putButtons()[0]);
    expect(posts()).toHaveLength(1);
    expect(posts()[0]).toMatchObject({ method: 'POST', body: { member_id: OUT, org_member_id: null, permission: 'granted' } });
    expect(posts()[0].url).toContain('/api/projects/p-1/access');
    expect(count((u) => u.includes('/api/desktop/setup/agents'))).toBe(agentsBefore + 1); // the server is the truth
    expect(count((u) => u.endsWith('/api/desktop/recipes'))).toBe(recipesBefore); // the recipe is not read again
    expect(count((u) => u.includes('/api/desktop/setup-codes/'))).toBe(0); // the code is not touched
    const opt = optionText(selectOf('조사'), `agent:${OUT}`)!;
    expect([opt.disabled, opt.textContent]).toEqual([false, '바깥']);
    expect(selectOf('조사').value).toBe('claude'); // not picked for them
    expect(container.querySelector('[data-testid=setup-not-on-team]')).toBeNull(); // the list is empty → gone
    expect(doneLine().textContent).toBe('바깥 · 프로젝트에 추가했어요 — 위 역할 칸에서 고를 수 있어요');
    expect(doneLine().getAttribute('role')).toBe('status');
    expect(document.activeElement).toBe(selectOf('조사')); // not the page (the pressed button is gone)
  });

  it('[SID:4678] another line left → focus goes to that line\'s button, never the page', async () => {
    stubGrant(() => new Response('{}', { status: 201 }));
    agentsNow = agentsWith([outsider(OUT2, '바깥 둘')]);
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    expect(container.querySelector('summary')!.textContent).toBe('프로젝트에 없는 에이전트 2개');
    await press(putButtons()[0]);
    expect(putButtons()).toHaveLength(1);
    expect((document.activeElement as HTMLElement).dataset.putOnTeam).toBe(OUT2); // reverted (focus not moved) → body
    expect(container.querySelector('summary')!.textContent).toBe('프로젝트에 없는 에이전트 1개');
  });

  it('[SID:4678] 409 (already on the team — another tab did it) is done, not a failure', async () => {
    stubGrant(() => new Response('{}', { status: 409 }));
    agentsNow = agentsWith();
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    await press(putButtons()[0]);
    expect(failedLine()).toBeNull();
    expect(doneLine().textContent).toBe('바깥 · 프로젝트에 추가했어요 — 위 역할 칸에서 고를 수 있어요'); // reverted (409 = failure) → the alert
    expect(optionText(selectOf('조사'), `agent:${OUT}`)!.disabled).toBe(false);
  });

  it('[SID:4678] a 500 or a dropped connection: the line stays with «프로젝트에 추가하지 못했어요 — 다시 눌러 주세요» under it, the button works again, the third press goes through', async () => {
    stubGrant((n) => {
      if (n === 1) return new Response('{}', { status: 500 });
      if (n === 2) throw new Error('offline');
      return new Response('{}', { status: 201 });
    });
    agentsNow = agentsWith();
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    for (const _ of [1, 2]) {
      await press(putButtons()[0]);
      expect(failedLine()!.textContent).toBe('프로젝트에 추가하지 못했어요 — 다시 눌러 주세요');
      expect(failedLine()!.getAttribute('role')).toBe('alert');
      expect(putButtons()).toHaveLength(1); // the line stays
      expect(putButtons()[0].getAttribute('aria-disabled')).toBeNull();
      expect(document.activeElement).toBe(putButtons()[0]);
      expect(optionText(selectOf('조사'), `agent:${OUT}`)).toBeUndefined();
    }
    await press(putButtons()[0]);
    expect(posts()).toHaveLength(3);
    expect(failedLine()).toBeNull();
    expect(optionText(selectOf('조사'), `agent:${OUT}`)!.disabled).toBe(false);
  });

  it('[SID:4678] while it works the button reads «추가하는 중…», ignores a second press and keeps focus', async () => {
    let release!: (r: Response) => void;
    const pending = new Promise<Response>((r) => { release = r; });
    stubGrant((n) => (n === 1 ? pending : new Response('{}', { status: 201 })));
    agentsNow = agentsWith();
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    const [b] = putButtons();
    b.focus();
    await act(async () => { b.click(); });
    expect([b.textContent, b.getAttribute('aria-disabled'), b.getAttribute('aria-label')]).toEqual(['추가하는 중…', 'true', null]);
    await act(async () => { b.click(); });
    expect(posts()).toHaveLength(1); // reverted (no guard) → 2
    expect(document.activeElement).toBe(b);
    await act(async () => { release(new Response('{}', { status: 201 })); });
    for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); });
    expect(doneLine().textContent).toContain('프로젝트에 추가했어요');
  });

  // PO 4678: the recruiter's agent (4680 preselect) that was not on the team lands on the first agent row once it is put on the team —
  // if nobody touched a row yet; «자동 선택 안 함» is for every other agent
  it('[SID:4678 × 4680] the recruiter\'s agent was not on the team: put on the team → it lands on the first agent row · a person who already picked keeps their pick', async () => {
    stubGrant(() => new Response('{}', { status: 201 }));
    agentsNow = agentsWith();
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} preselect={OUT} />);
    expect(selectOf('조사').value).toBe('claude'); // not on the team: nothing to land on yet
    await press(putButtons()[0]);
    expect(selectOf('조사').value).toBe(`agent:${OUT}`);
    expect(selectOf('작성').value).not.toBe(`agent:${OUT}`);

    await act(async () => { root.unmount(); }); root = createRoot(container);
    stubGrant(() => new Response('{}', { status: 201 }));
    agentsNow = agentsWith();
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} preselect={OUT} />);
    await choose('조사', 'codex'); // a person's pick first
    await press(putButtons()[0]);
    expect(selectOf('조사').value).toBe('codex'); // reverted (the preselect lands anyway) → the recruiter's agent
  });

  it('a moved agent with a live key: what the move does, when it was last seen · the start line counts new and moved apart · the body sends its id', async () => {
    stub(() => new Response(JSON.stringify({ data: { work_item_id: 'w-1' } }), { status: 200 }));
    agentsNow = () => new Response(JSON.stringify({ agents: AGENTS }), { status: 200 });
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} />);
    await choose('조사', `agent:${DAN}`);
    const note = container.querySelector('[data-testid=setup-moved-note]') as HTMLElement;
    expect([...note.querySelectorAll('p')].map((p) => p.textContent)).toEqual([
      '옮기면 이 에이전트에 연결해 둔 MCP 설정은 다시 쓸 수 없게 돼요 — 다른 곳에서 일하고 있었다면 거기서는 멈춰요', '마지막 연결 · 5분 전',
    ]);
    expect(note.querySelector('p')!.className).toContain('text-foreground'); // a result to read — not muted
    const row = container.querySelector('[data-testid=setup-start-row]') as HTMLElement;
    expect([...row.querySelectorAll('p')][0].textContent).toBe('에이전트 1개를 새로 만들고 1개를 이 컴퓨터로 옮겨 첫 작업을 맡겨요 · 연출은 내가 맡아요');
    await choose('작성', `agent:${MINI}`);
    expect([...row.querySelectorAll('p')][0].textContent).toBe('에이전트 2개를 이 컴퓨터로 옮겨 첫 작업을 맡겨요 · 연출은 내가 맡아요');
    // story 5123 (PO 12-03): MINI's keys were never used, but the move cuts them all — so the warning shows under it too (without «마지막 연결» — nothing to date); DAN's stays
    const notes = [...container.querySelectorAll('[data-testid=setup-moved-note]')];
    expect(notes).toHaveLength(2);
    expect(notes[1].querySelectorAll('p')).toHaveLength(1);
    await act(async () => { startButton().click(); });
    for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
    const post = calls.find((c) => c.url.includes('/api/desktop/setup-codes/confirm'))!;
    expect((post.body as { roles: unknown[] }).roles).toEqual([{ role: '조사', agent_id: DAN }, { role: '작성', agent_id: MINI }]);
  });

  // story 4680 (D2): the recruiter's [이 컴퓨터에서 시작] puts `agent=` in the address — that agent takes the first agent row
  it('[SID:4680] preselect: the first agent row starts with that agent · not in the project → nothing chosen · the body sends its id', async () => {
    stub(() => new Response(JSON.stringify({ data: { work_item_id: 'w-1' } }), { status: 200 }));
    agentsNow = () => new Response(JSON.stringify({ agents: AGENTS }), { status: 200 });
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} preselect={DAN} />);
    expect(selectOf('조사').value).toBe(`agent:${DAN}`); // reverted (no preselect) → 'claude'
    expect(selectOf('작성').value).not.toBe(`agent:${DAN}`); // the first agent row only
    await act(async () => { startButton().click(); });
    for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
    const post = calls.find((c) => c.url.includes('/api/desktop/setup-codes/confirm'))!;
    expect((post.body as { roles: { role: string; agent_id?: string }[] }).roles[0]).toEqual({ role: '조사', agent_id: DAN });
    await act(async () => { root.unmount(); }); root = createRoot(container); calls.length = 0;

    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} preselect={OUT} />);
    expect(selectOf('조사').value).toBe('claude'); // not on the team: never chosen (4565 · PO 04:37Z)
  });

  // PO 5065 ②: the preselect is spent the first time it lands — a person's later choice stands when the rows are built again
  // (another recipe · the list read again). Reverted (applied on every rebuild) → the recruiter's agent comes back and this fails.
  it('[SID:4680] preselect once: chosen another agent, then another recipe → the row is not pulled back to the recruiter\'s agent', async () => {
    stub(() => new Response('{}', { status: 200 }));
    agentsNow = () => new Response(JSON.stringify({ agents: AGENTS }), { status: 200 });
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} preselect={DAN} />);
    expect(selectOf('조사').value).toBe(`agent:${DAN}`);
    await choose('조사', 'claude');
    expect(selectOf('조사').value).toBe('claude');
    await openRecipes();
    const other = [...container.querySelectorAll('[role=radio][data-recipe-id]')].find((i) => (i as HTMLElement).dataset.recipeId === 'rec-2') as HTMLElement;
    await act(async () => { other.click(); });
    for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
    expect((container.querySelector('[role=radio][data-recipe-id][data-checked]') as HTMLElement).dataset.recipeId).toBe('rec-2');
    expect(selectOf('조사').value).toBe('claude'); // the spent preselect does not come back
  });

  // PO 6e245cf40 (나): the list may arrive AFTER the person already set a row (a slow read) — their choice stands; the preselect
  // is spent by the person's hand, not only by landing. Reverted (spent only when it lands) → the late list writes DAN over 'codex'.
  it('[SID:4680] preselect pending (list not here yet) · a person sets the row · the list arrives → the row keeps the person\'s choice', async () => {
    stub(() => new Response('{}', { status: 200 }));
    let release!: (r: Response) => void;
    const late = new Promise<Response>((r) => { release = r; });
    agentsNow = (() => late) as unknown as () => Response;
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} preselect={DAN} />);
    expect(selectOf('조사').value).toBe('claude'); // the recipe's default — the preselect has nothing to land on yet
    await choose('조사', 'codex');
    await act(async () => { release(new Response(JSON.stringify({ agents: AGENTS }), { status: 200 })); });
    for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
    expect(optionText(selectOf('조사'), `agent:${DAN}`)).toBeTruthy(); // the late list did arrive
    expect(selectOf('조사').value).toBe('codex');
  });

  // Kadir 5065 (codex round 2): the agent list may arrive BEFORE the recipes — then there is no row yet; the preselect must not
  // be spent on nothing, and the recipe's first rows (built by pick() from the mount render's closure) must see the list that
  // has arrived. Reverted (spent on «would land» · pick reads the closure's []) → the row stays 'claude' and the group is missing.
  it('[SID:4680] agents first, recipes later → the recruiter\'s agent still takes the first agent row (and the existing group is there)', async () => {
    stub(() => new Response('{}', { status: 200 }));
    agentsNow = () => new Response(JSON.stringify({ agents: AGENTS }), { status: 200 });
    let release!: (r: Response) => void;
    const late = new Promise<Response>((r) => { release = r; });
    recipesNow = (() => late) as unknown as () => Response;
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} preselect={DAN} />);
    expect(container.querySelector('select[data-slot="select"]')).toBeNull(); // no recipe yet, no rows
    await act(async () => { release(new Response(JSON.stringify({ recipes: RECIPES }), { status: 200 })); });
    for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
    expect(optionText(selectOf('조사'), `agent:${DAN}`)).toBeTruthy(); // the existing group, from the list that arrived first
    expect(selectOf('조사').value).toBe(`agent:${DAN}`);
    expect(selectOf('작성').value).not.toBe(`agent:${DAN}`);
  });

  // story 4701 (walk: «profile no» 2 of 7): with the recruiter's agent in the address, «시작» pressed BEFORE the agents list arrived sent
  // «새로 만들기» rows — a new Creator · Publisher — and the recruited agent was on no setup. Now «시작» waits for the list.
  // Reverted (`attachableHold` out of `canStart`) → the button is on while the list is late and the press posts a confirm with no agent_id.
  it('[SID:4701] preselect + list late: «시작» is off with the reading line (a press posts nothing) · the list arrives → on, and the body sends the recruiter\'s agent', async () => {
    stub(() => new Response(JSON.stringify({ data: { work_item_id: 'w-1' } }), { status: 200 }));
    let release!: (r: Response) => void;
    const late = new Promise<Response>((r) => { release = r; });
    agentsNow = (() => late) as unknown as () => Response;
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} preselect={DAN} />);
    expect(container.querySelector('select[data-slot="select"]')).not.toBeNull(); // the recipe's rows are here — only the list is not
    expect(startButton().disabled).toBe(true);
    expect(container.querySelector('[data-testid=setup-attachable-reading]')?.textContent).toBe('이미 있는 에이전트 목록을 불러오고 있어요');
    expect(container.querySelector('[data-testid=setup-attachable-reading]')?.getAttribute('role')).toBe('status'); // Yuna 4701-copy §1
    expect(container.querySelector('[data-testid=setup-attachable-retry]')).toBeNull();
    await act(async () => { startButton().click(); });
    for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
    expect(calls.some((c) => c.url.includes('/api/desktop/setup-codes/confirm'))).toBe(false);

    await act(async () => { release(new Response(JSON.stringify({ agents: AGENTS }), { status: 200 })); });
    for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
    expect(container.querySelector('[data-testid=setup-attachable-reading]')).toBeNull();
    expect(startButton().disabled).toBe(false);
    expect(selectOf('조사').value).toBe(`agent:${DAN}`);
    await act(async () => { startButton().click(); });
    for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
    const post = calls.find((c) => c.url.includes('/api/desktop/setup-codes/confirm'))!;
    expect((post.body as { roles: { role: string; agent_id?: string }[] }).roles[0]).toEqual({ role: '조사', agent_id: DAN });
  });

  // The read failing (a refusal · the network) never falls quietly to «새로 만들기»: «시작» stays off, the line says so, [다시 불러오기]
  // reads again — and what it reads lands the recruiter's agent. Reverted (a failed read counts as «done») → «시작» is on after the failure.
  it('[SID:4701] preselect + the list read fails → «시작» stays off · [다시 불러오기] reads again (the page is not reloaded) · then the agent lands', async () => {
    stub(() => new Response(JSON.stringify({ data: { work_item_id: 'w-1' } }), { status: 200 }));
    for (const failing of [() => new Response('{}', { status: 500 }), () => { throw new Error('offline'); }]) {
      agentsNow = failing as unknown as () => Response;
      await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} preselect={DAN} />);
      expect(startButton().disabled).toBe(true);
      expect(container.querySelector('[data-testid=setup-attachable-failed]')?.textContent).toBe('이미 있는 에이전트 목록을 불러오지 못했어요');
      expect(container.querySelector('[data-testid=setup-attachable-failed]')?.getAttribute('role')).toBe('alert'); // Yuna 4701-copy §2
      const retry = container.querySelector('[data-testid=setup-attachable-retry]') as HTMLButtonElement;
      expect(retry.textContent).toBe('목록 다시 불러오기');
      expect(retry.previousElementSibling).toBe(container.querySelector('[data-testid=setup-attachable-failed]')); // directly below the line
      const reads = () => calls.filter((c) => c.url.includes('/api/desktop/setup/agents')).length;
      const before = reads();
      agentsNow = () => new Response(JSON.stringify({ agents: AGENTS }), { status: 200 });
      await act(async () => { retry.click(); });
      for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
      expect(reads()).toBe(before + 1);
      expect(container.querySelector('[data-testid=setup-attachable-retry]')).toBeNull();
      expect(startButton().disabled).toBe(false);
      expect(selectOf('조사').value).toBe(`agent:${DAN}`);
      await act(async () => { root.unmount(); }); root = createRoot(container); calls.length = 0;
    }
  });

  // Yuna 4701-copy §2 (the press): the line goes back to «reading», the button STAYS with aria-disabled and ignores presses (keyboard focus
  // stays on it — not `disabled`); the list arriving takes it away and focus goes to «시작»; failing again leaves focus on the button.
  // Reverted (`disabled` instead of aria-disabled · no focus move) → the focus checks fail.
  it('[SID:4701] [목록 다시 불러오기]: reading again keeps the button (aria-disabled · presses ignored · focus kept) · arrives → focus on «시작» · fails again → focus stays', async () => {
    stub(() => new Response('{}', { status: 200 }));
    agentsNow = () => new Response('{}', { status: 500 });
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} preselect={DAN} />);
    const reads = () => calls.filter((c) => c.url.includes('/api/desktop/setup/agents')).length;
    let retry = container.querySelector('[data-testid=setup-attachable-retry]') as HTMLButtonElement;
    expect(retry.getAttribute('aria-disabled')).toBeNull();
    retry.focus();
    let release!: (r: Response) => void;
    agentsNow = (() => new Promise<Response>((r) => { release = r; })) as unknown as () => Response;
    const before = reads();
    await act(async () => { retry.click(); });
    for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
    expect(reads()).toBe(before + 1);
    retry = container.querySelector('[data-testid=setup-attachable-retry]') as HTMLButtonElement; // still here
    expect(retry.getAttribute('aria-disabled')).toBe('true');
    expect(retry.disabled).toBe(false);
    expect(document.activeElement).toBe(retry);
    expect(container.querySelector('[data-testid=setup-attachable-reading]')).not.toBeNull();
    await act(async () => { retry.click(); });                                   // a press while it reads is ignored
    expect(reads()).toBe(before + 1);

    await act(async () => { release(new Response('{}', { status: 500 })); });    // fails again → the failure line · the button · focus kept
    for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
    expect(container.querySelector('[data-testid=setup-attachable-failed]')).not.toBeNull();
    expect(document.activeElement).toBe(container.querySelector('[data-testid=setup-attachable-retry]'));

    agentsNow = (() => new Promise<Response>((r) => { release = r; })) as unknown as () => Response;
    await act(async () => { (container.querySelector('[data-testid=setup-attachable-retry]') as HTMLButtonElement).click(); });
    await act(async () => { release(new Response(JSON.stringify({ agents: AGENTS }), { status: 200 })); });
    for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
    expect(container.querySelector('[data-testid=setup-attachable-retry]')).toBeNull();
    expect(startButton().disabled).toBe(false);
    expect(document.activeElement).toBe(startButton());
  });

  // Yuna 4701-copy §3: a read that never answers is a silent failure — after the limit the page says «failed» (button reads again); an answer
  // that comes later still lands. Reverted (no limit) → the reading line goes on for ever.
  it('[SID:4701] a read that never answers → after the limit the failure line and the button (the limit is not a wall-clock wait here: faked timers)', async () => {
    stub(() => new Response('{}', { status: 200 }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let release!: (r: Response) => void;
      agentsNow = (() => new Promise<Response>((r) => { release = r; })) as unknown as () => Response;
      await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} preselect={DAN} />);
      expect(container.querySelector('[data-testid=setup-attachable-reading]')).not.toBeNull();
      await act(async () => { vi.advanceTimersByTime(ATTACHABLE_READ_LIMIT_MS - 1); });
      expect(container.querySelector('[data-testid=setup-attachable-reading]')).not.toBeNull(); // not yet
      await act(async () => { vi.advanceTimersByTime(1); });
      expect(container.querySelector('[data-testid=setup-attachable-reading]')).toBeNull();
      expect(container.querySelector('[data-testid=setup-attachable-failed]')).not.toBeNull();
      expect(container.querySelector('[data-testid=setup-attachable-retry]')).not.toBeNull();
      expect(startButton().disabled).toBe(true);
      await act(async () => { release(new Response(JSON.stringify({ agents: AGENTS }), { status: 200 })); }); // a late answer still lands
      for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
      expect(container.querySelector('[data-testid=setup-attachable-failed]')).toBeNull();
      expect(startButton().disabled).toBe(false);
      expect(selectOf('조사').value).toBe(`agent:${DAN}`);
    } finally { vi.useRealTimers(); }
  });

  // The road with no `agent=` (the first setup · a recipe) and the roads with no read to wait for are as they were: a late or failing list
  // never holds «시작» (the group is left out; «새로 만들기» works) — AC2. Reverted (the hold applied without a preselect) → «시작» is off here.
  it('[SID:4701] no preselect: a late or failing list does not hold «시작» · a preselect for a non-admin (no read) does not either', async () => {
    stub(() => new Response('{}', { status: 200 }));
    agentsNow = (() => new Promise<Response>(() => undefined)) as unknown as () => Response; // never arrives
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} />);
    expect(startButton().disabled).toBe(false);
    expect(container.querySelector('[data-testid=setup-attachable-reading]')).toBeNull();
    await act(async () => { root.unmount(); }); root = createRoot(container);

    agentsNow = () => new Response('{}', { status: 500 });
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} />);
    expect(startButton().disabled).toBe(false);
    expect(container.querySelector('[data-testid=setup-attachable-retry]')).toBeNull();
    await act(async () => { root.unmount(); }); root = createRoot(container); calls.length = 0;

    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} preselect={DAN} />, 'member');
    expect(calls.some((c) => c.url.includes('/api/desktop/setup/agents'))).toBe(false); // not an admin: the list is not asked for
    expect(container.querySelector('[data-testid=setup-attachable-reading]')).toBeNull(); // …so nothing waits for it
    expect(container.querySelector('[data-testid=setup-attachable-retry]')).toBeNull();
  });

  // ── story 4703 (Yuna 4703-copy-1015): the recruiter's agent (`agent=`) cannot take a row although the list is here ────────────────────
  // Before: it landed on no row and «시작» went on to the recipe's NEW agents without a word. Now «시작» is off, one line says why — from the
  // list and the found runtimes — and the person chooses (the way that keeps the agent first; «새로 만들기로 바꾸기» last).
  const FOREIGN = 'b2222222-0000-4000-8000-000000000001'; // another organization's agent: never in this organization's list
  const NOBODY = 'b2222222-0000-4000-8000-000000000002'; // an id that exists nowhere
  const holdBox = () => container.querySelector('[data-testid=setup-preselect-hold]') as HTMLElement | null;
  const reasonLine = () => container.querySelector('[data-testid=setup-preselect-reason]') as HTMLElement | null;
  const holdLabels = () => [...(holdBox()?.querySelectorAll('button, a') ?? [])].map((b) => (b.textContent ?? '').trim());
  const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); }); };
  const pressEl = async (el: Element) => { await act(async () => { (el as HTMLElement).click(); }); await settle(); };
  const confirmCalls = () => calls.filter((c) => c.url.includes('/api/desktop/setup-codes/confirm'));
  const listOf = (agents: object[]) => () => new Response(JSON.stringify({ agents }), { status: 200 });

  it('[SID:4703] ① the id is not in the list → «시작» off · the one line (no name · no id) · one button · pressing «시작» posts nothing · «새로 만들기로 바꾸기» → the count line, «시작» on and focused, and the body has NO agent_id', async () => {
    stub(() => new Response(JSON.stringify({ data: { work_item_id: 'w-1' } }), { status: 200 }));
    agentsNow = listOf(AGENTS);
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} preselect={FOREIGN} />);
    expect(startButton().disabled).toBe(true); // reverted (no `preselectHold` in canStart) → on, and a press creates new agents
    expect(reasonLine()?.textContent).toBe('고른 에이전트는 이 컴퓨터에서 시작할 수 없어요');
    expect(reasonLine()?.getAttribute('role')).toBe('status');
    expect(reasonLine()?.getAttribute('data-reason')).toBe('unlisted');
    expect(holdLabels()).toEqual(['새로 만들기로 바꾸기']);
    for (const a of AGENTS) expect(holdBox()!.textContent).not.toContain(a.name); // no name of anyone
    expect(holdBox()!.innerHTML).not.toContain(FOREIGN); // and not the id that was asked
    await act(async () => { startButton().click(); }); await settle();
    expect(confirmCalls()).toHaveLength(0);

    await pressEl(container.querySelector('[data-testid=setup-preselect-use-new]')!);
    expect(holdBox()).toBeNull();
    expect(text()).toContain('에이전트'); // the count line came back
    expect(startButton().disabled).toBe(false);
    expect(document.activeElement).toBe(startButton()); // Yuna: focus moves to «시작»
    await pressEl(startButton());
    const roles = (confirmCalls()[0]!.body as { roles: { agent_id?: string }[] }).roles;
    expect(roles.every((r) => r.agent_id === undefined)).toBe(true); // a person chose «새로 만들기» — only now
  });

  it('[SID:4703] ③ another organization\'s agent and an id nobody has → the SAME page (same DOM · same text · no call that carries the id)', async () => {
    const seen: Record<string, { html: string; start: boolean; calls: string[] }> = {};
    for (const [name, id] of [['foreign', FOREIGN], ['nobody', NOBODY]] as const) {
      stub(() => new Response('{}', { status: 200 }));
      agentsNow = listOf(AGENTS);
      await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} preselect={id} />);
      seen[name] = { html: holdBox()!.outerHTML, start: startButton().disabled, calls: calls.map((c) => `${c.method ?? 'GET'} ${c.url.replace(id, '<id>')}`) };
      expect(calls.some((c) => c.url.includes(id) || JSON.stringify(c.body ?? '').includes(id))).toBe(false); // the id is never sent anywhere
      await act(async () => { root.unmount(); }); root = createRoot(container);
    }
    expect(seen.foreign).toEqual(seen.nobody);
  });

  it('[SID:4703] an agent with no desktop runtime or one that is inactive is not in the list either → the same ① (nothing tells «exists» from «does not»)', async () => {
    stub(() => new Response('{}', { status: 200 }));
    agentsNow = listOf(AGENTS); // the server leaves them out of the list — the page cannot tell them from an id nobody has
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} preselect={'b2222222-0000-4000-8000-0000000000ff'} />);
    expect(reasonLine()?.getAttribute('data-reason')).toBe('unlisted');
    expect(reasonLine()?.textContent).toBe('고른 에이전트는 이 컴퓨터에서 시작할 수 없어요');
  });

  it('[SID:4703] ② outside the project → the line names it · [프로젝트에 추가] then [새로 만들기로 바꾸기] · putting it on the team lands it on the first agent row · focus «시작»', async () => {
    let inProject = false;
    stub(() => new Response('{}', { status: 200 }));
    agentsNow = () => new Response(JSON.stringify({ agents: AGENTS.map((a) => (a.id === OUT ? { ...a, in_project: inProject } : a)) }), { status: 200 });
    const base = globalThis.fetch as unknown as (i: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/projects/') && url.endsWith('/access')) { calls.push({ url, method: init?.method, body: JSON.parse(String(init?.body)) }); inProject = true; return new Response('{}', { status: 201 }); }
      return base(input, init);
    }));
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} preselect={OUT} />);
    expect(startButton().disabled).toBe(true);
    expect(reasonLine()?.textContent).toBe('바깥 · 이 프로젝트에 아직 없어요 — 프로젝트에 추가하면 이 컴퓨터에서 시작할 수 있어요');
    expect(holdLabels()).toEqual(['프로젝트에 추가', '새로 만들기로 바꾸기']); // the way that keeps the agent first
    await pressEl(container.querySelector('[data-testid=setup-preselect-put]')!);
    expect(calls.some((c) => c.url.includes('/access') && (c.body as { member_id: string }).member_id === OUT)).toBe(true);
    expect(holdBox()).toBeNull();
    expect(selectOf('조사').value).toBe(`agent:${OUT}`); // the recruiter's agent, on the first agent row (the preselect was not spent)
    expect(startButton().disabled).toBe(false);
    expect(document.activeElement).toBe(startButton());
  });

  it('[SID:4703] ② [프로젝트에 추가] fails → the failure line under it, focus stays on THAT button (not the list\'s), «시작» stays off', async () => {
    stub(() => new Response('{}', { status: 200 }));
    agentsNow = listOf(AGENTS);
    const base = globalThis.fetch as unknown as (i: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/projects/') && url.endsWith('/access')) { calls.push({ url, method: init?.method }); return new Response('{}', { status: 500 }); }
      return base(input, init);
    }));
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} preselect={OUT} />);
    await pressEl(container.querySelector('[data-testid=setup-preselect-put]')!);
    expect(container.querySelector('[data-testid=setup-put-on-team-failed]')).not.toBeNull();
    expect(document.activeElement).toBe(container.querySelector('[data-testid=setup-preselect-put]'));
    expect(holdBox()).not.toBeNull();
    expect(startButton().disabled).toBe(true);
  });

  it('[SID:4703] ③ its runtime is not on this computer → the line · the install row of THAT runtime · [다시 찾기] · [새로 만들기로 바꾸기] (no «프로젝트에 추가»)', async () => {
    stub(() => new Response('{}', { status: 200 }));
    agentsNow = listOf(AGENTS);
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} preselect={MINI} />); // MINI = codex, in the project
    expect(startButton().disabled).toBe(true);
    expect(reasonLine()?.getAttribute('data-reason')).toBe('runtime_missing');
    expect(reasonLine()?.textContent).toBe(`미니 · 이 컴퓨터에서 Codex${pickEulReulJosa('Codex')} 찾지 못했어요 — 설치하고 로그인한 뒤 다시 찾아 주세요`);
    expect(container.querySelector('[data-testid=setup-preselect-install] code')?.textContent).toContain('codex'); // the codex install command
    expect(container.querySelector('[data-testid=setup-preselect-install] code')?.textContent).not.toContain('claude.ai');
    expect(holdLabels()).toEqual(['복사', '다시 찾기', '새로 만들기로 바꾸기']);
    expect(container.querySelector('[data-testid=setup-preselect-look-again]')?.getAttribute('href')).toBe(SETUP_APP_LINK);
  });

  it('[SID:4703] ④ its runtime is blocked by the company → the blocked line (not blockedClaudeNote whole) · one button', async () => {
    stub(() => new Response('{}', { status: 200 }));
    agentsNow = listOf(AGENTS);
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} blocked={['claude']} preselect={DAN} />);
    expect(startButton().disabled).toBe(true);
    expect(reasonLine()?.getAttribute('data-reason')).toBe('runtime_blocked');
    expect(reasonLine()?.textContent).toBe(`댄 어윈 · Claude Code${pickEunNeunJosa('Claude Code')} 회사 설정 때문에 이 컴퓨터에서 Sprintable에 연결할 수 없어요`);
    expect(reasonLine()?.textContent).not.toContain('Codex가 맡아요'); // the second half of blockedClaudeNote would be false here
    expect(holdLabels()).toEqual(['새로 만들기로 바꾸기']);
  });

  it('[SID:4703] reasons together: one line — unlisted over blocked over missing over outside the project', async () => {
    stub(() => new Response('{}', { status: 200 }));
    // outside the project AND its runtime (codex) missing → the runtime line only
    agentsNow = listOf([{ id: MINI, name: '미니', runtime: 'codex', live_keys: 0, last_used_at: null, in_project: false }]);
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} preselect={MINI} />);
    expect(container.querySelectorAll('[data-testid=setup-preselect-reason]')).toHaveLength(1);
    expect(reasonLine()?.getAttribute('data-reason')).toBe('runtime_missing');
    expect(container.querySelector('[data-testid=setup-preselect-put]')).toBeNull();
  });

  it('[SID:4703] the roads that do not change: it lands (no line) · no preselect · a row set by hand lets the line go', async () => {
    stub(() => new Response('{}', { status: 200 }));
    agentsNow = listOf(AGENTS);
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} preselect={DAN} />);
    expect(holdBox()).toBeNull();
    expect(startButton().disabled).toBe(false);
    expect(selectOf('조사').value).toBe(`agent:${DAN}`);
    await act(async () => { root.unmount(); }); root = createRoot(container);

    stub(() => new Response('{}', { status: 200 }));
    agentsNow = listOf(AGENTS);
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} />);
    expect(holdBox()).toBeNull();
    expect(startButton().disabled).toBe(false);
    await act(async () => { root.unmount(); }); root = createRoot(container);

    stub(() => new Response('{}', { status: 200 }));
    agentsNow = listOf(AGENTS);
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} preselect={FOREIGN} />);
    expect(holdBox()).not.toBeNull();
    await choose('조사', 'codex'); // the person sets a row → the recruiter's agent is let go; the line no longer holds «시작»
    expect(holdBox()).toBeNull();
    expect(startButton().disabled).toBe(false);
  });

  // ── folded in from PR 5110's non-blocking list (PO 10-15 · Yuna 4703-copy §«Carried over») ─────────────────────────────────────────
  it('[SID:4701→4703] the retry button looks busy while it re-reads (aria-disabled dims it, like [프로젝트에 추가]) · after the list arrives focus goes to «시작», or to the first agent row\'s select when «시작» is still off', async () => {
    stub(() => new Response('{}', { status: 200 }));
    agentsNow = () => new Response('{}', { status: 500 });
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} preselect={FOREIGN} />);
    const retry = container.querySelector('[data-testid=setup-attachable-retry]') as HTMLButtonElement;
    expect(retry.className).toContain('aria-disabled:pointer-events-none');
    expect(retry.className).toContain('aria-disabled:opacity-50');
    agentsNow = listOf(AGENTS); // the list now arrives — but the recruiter's agent is not in it, so «시작» is off for ①
    await pressEl(retry);
    expect(container.querySelector('[data-testid=setup-attachable-retry]')).toBeNull();
    expect(startButton().disabled).toBe(true);
    expect(document.activeElement).toBe(container.querySelector('section select')); // not the page: the first agent row's select
  });

  it('no live key → no line under it (nothing would be cut)', async () => {
    stub(() => new Response('{}', { status: 200 }));
    agentsNow = () => new Response(JSON.stringify({ agents: AGENTS }), { status: 200 });
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    await choose('조사', `agent:${GONE}`);
    expect(container.querySelector('[data-testid=setup-moved-note]')).toBeNull();
  });

  it('not an owner or admin → the list is not asked for', async () => {
    stub(() => new Response('{}', { status: 200 }));
    agentsNow = () => new Response(JSON.stringify({ agents: AGENTS }), { status: 200 });
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />, 'member');
    expect(calls.some((c) => c.url.includes('/api/desktop/setup/agents'))).toBe(false);
  });
});

const SETUP_ID = '11111111-2222-4333-8444-555555555555';
type Sig = { tools_connected: { member_id: string; at: string }[]; first_task_handed_at: string | null; first_result_at: string | null; first_result_member_id?: string | null; workdir_fallback_at: string | null; blocked: { at: string; reason: string | null } | null };
const status = (state: string, sig: Partial<Sig> = {}) => ({
  setup_id: SETUP_ID, device_name: 'mac', state, recipe_name: '마케팅 루프', work_item_id: 'w-1',
  members: [
    { stage: 'research', role: '조사', member_id: 'm1', kind: 'agent', runtime: 'claude' },
    { stage: 'draft', role: '작성', member_id: 'm2', kind: 'agent', runtime: 'codex' },
    { stage: 'review', role: '연출', member_id: 'h1', kind: 'human', runtime: null },
  ],
  signals: { tools_connected: [], first_task_handed_at: null, first_result_at: null, workdir_fallback_at: null, blocked: null, ...sig },
});

// PO 10:40Z ② (Yuna 0747aadd v23) — the default recipe is «블로그 글» (preset.marketing.blog_article): when the list has it, it
// comes first and is chosen (seen on the first screen at 360 too) · no «recommended» mark; when it is not there, the server's first
describe('[SID:4427] the default recipe', () => {
  const recipe = (id: string, key: string, name: string, org_id: string | null) => ({
    id, key, name, org_id, roles: [{ role: '작성', kind: 'agent' as const, stages: ['draft'] }],
  });
  const radios = () => [...container.querySelectorAll('[role=radio][data-recipe-id]')] as HTMLElement[];

  it('«블로그 글» in the list: first, and chosen — not the server\'s first', async () => {
    recipesNow = () => new Response(JSON.stringify({ recipes: [
      recipe('r-kanban', 'preset.workflow.kanban_simple', '칸반 심플', null),
      recipe('r-video', 'preset.marketing.video_production', '영상 제작', null),
      recipe('r-blog', 'preset.marketing.blog_article', '블로그 글', null),
    ] }), { status: 200 });
    stub(() => new Response('{}', { status: 200 }));
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} />);
    await openRecipes();
    expect(radios().map((r) => r.dataset.recipeId)).toEqual(['r-blog', 'r-kanban', 'r-video']);
    expect(radios().find(isOn)?.dataset.recipeId).toBe('r-blog');
    expect(container.textContent).not.toMatch(/추천/);
  });

  it('no «블로그 글» (the org turned it off): the server\'s first stays first and chosen', async () => {
    recipesNow = () => new Response(JSON.stringify({ recipes: [
      recipe('r-kanban', 'preset.workflow.kanban_simple', '칸반 심플', null),
      recipe('r-video', 'preset.marketing.video_production', '영상 제작', null),
    ] }), { status: 200 });
    stub(() => new Response('{}', { status: 200 }));
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} />);
    await openRecipes();
    expect(radios().map((r) => r.dataset.recipeId)).toEqual(['r-kanban', 'r-video']);
    expect(radios().find(isOn)?.dataset.recipeId).toBe('r-kanban');
  });

  it("an org's own recipe with the same key is not the default (only the platform preset is)", async () => {
    recipesNow = () => new Response(JSON.stringify({ recipes: [
      recipe('r-kanban', 'preset.workflow.kanban_simple', '칸반 심플', null),
      recipe('r-own', 'preset.marketing.blog_article', '우리 블로그', 'org-1'),
    ] }), { status: 200 });
    stub(() => new Response('{}', { status: 200 }));
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} />);
    await openRecipes();
    expect(radios().find(isOn)?.dataset.recipeId).toBe('r-kanban');
  });
});

describe('[SID:4427] either rows can be «나» · no agent row · the recipe over the request limits (Kadir 4834 · PO 05:21Z ⒜ · Yuna v20/v21)', () => {
  const setOwnerSelect = async (role: string, value: string) => {
    const sel = container.querySelector(`select[aria-label*="${role}"]`) as HTMLSelectElement;
    await act(async () => { sel.value = value; sel.dispatchEvent(new Event('change', { bubbles: true })); });
  };
  const chooseLabel = '워크플로우 다시 고르기';

  it('an either row set to «나» goes in the body as {role, owner: me}; the human-only row still is not sent', async () => {
    stub(() => new Response('{}', { status: 200 }));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    await setOwnerSelect('작성', 'me');
    calls = [];
    await act(async () => { startButton().click(); });
    const sent = calls.find((c) => c.url.includes('/api/desktop/setup-codes/'))!.body as { roles: unknown[] };
    expect(sent.roles).toEqual([{ role: '조사', runtime: 'claude' }, { role: '작성', owner: 'me' }]);
  });

  it('agents found but every either row set to «나»: «시작» off and the count line becomes the reason (not ①)', async () => {
    recipesNow = () => new Response(JSON.stringify({ recipes: [{ id: 'rec-e', key: 'org.either', name: '둘 다 되는 한 명', roles: [{ role: '작성', kind: 'either', stages: ['draft'] }] }] }), { status: 200 });
    stub(() => new Response('{}', { status: 200 }));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    expect(startButton().disabled).toBe(false);
    await setOwnerSelect('작성', 'me');
    expect(startButton().disabled).toBe(true);
    expect(text()).toContain('에이전트가 맡는 역할이 하나는 있어야 시작할 수 있어요 — 역할 하나를 에이전트로 바꿔 주세요.');
    expect(text()).not.toContain('에이전트 0개');
    expect(text()).not.toContain('에이전트를 찾지 못했어요');
    await setOwnerSelect('작성', 'claude');
    expect(startButton().disabled).toBe(false);
  });

  it('the server still says no_agent_role → «워크플로우가 달라졌어요» (agents were found, so ① would be false · Yuna · PO 06:52Z)', async () => {
    stub(() => new Response(JSON.stringify({ data: null, error: { code: 'no_agent_role' } }), { status: 422 }));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    await act(async () => { startButton().click(); });
    expect(text()).toContain('워크플로우가 달라졌어요');
    expect(text()).not.toContain('이 컴퓨터에서 에이전트를 찾지 못했어요');
    expect([...container.querySelectorAll('button')].map((x) => x.textContent)).toEqual(['워크플로우 다시 불러오기']);
  });

  it('a recipe over the request limits (422 recipe_too_large) → «이 워크플로우는 여기서 시작할 수 없어요» [워크플로우 다시 고르기] back to the choice; no retry, no «잠시 뒤»; another 422 body fault is not this card', async () => {
    stub(() => new Response(JSON.stringify({ data: null, error: { code: 'recipe_too_large' } }), { status: 422 }));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    await act(async () => { startButton().click(); });
    expect(text()).toContain('이 워크플로우는 여기서 시작할 수 없어요');
    expect(text()).toContain('역할이 너무 많거나 역할 이름이 너무 길어요. 다른 워크플로우를 골라 주세요.');
    expect([...container.querySelectorAll('button')].map((b) => b.textContent)).toEqual([chooseLabel]);
    await act(async () => { [...container.querySelectorAll('button')].find((b) => b.textContent === chooseLabel)!.click(); });
    await openRecipes();
    expect(container.querySelector('[role=radio][data-recipe-id]')).not.toBeNull();
    // a body fault (roles_invalid · FastAPI's own 422 with detail) is not taken for this card
    for (const body of [{ data: null, error: { code: 'roles_invalid' } }, { detail: [{ type: 'too_long', loc: ['body', 'roles'], msg: 'x' }] }]) {
      await act(async () => { root.unmount(); });
      root = createRoot(container);
      stub(() => new Response(JSON.stringify(body), { status: 422 }));
      await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
      await act(async () => { startButton().click(); });
      expect(text()).not.toContain('이 워크플로우는 여기서 시작할 수 없어요');
    }
  });

  it('roles_invalid → «워크플로우가 달라졌어요» [워크플로우 다시 불러오기]: the list is read again and the choice comes back; the same confirm is not sent again (Yuna v22 · PO 06:08Z)', async () => {
    stub(() => new Response(JSON.stringify({ data: null, error: { code: 'roles_invalid' } }), { status: 422 }));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    await act(async () => { startButton().click(); });
    expect(text()).toContain('워크플로우가 달라졌어요');
    expect(text()).toContain('이 페이지를 연 뒤 워크플로우나 역할이 바뀌어 지금 고른 대로는 시작할 수 없어요. 목록을 다시 불러와 골라 주세요.');
    expect(text()).not.toContain('잠시 뒤');
    expect([...container.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['워크플로우 다시 불러오기']);
    calls = [];
    await act(async () => { [...container.querySelectorAll('button')].find((b) => b.textContent === '워크플로우 다시 불러오기')!.click(); });
    for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
    expect(calls.map((c) => c.url)).toEqual(['/api/desktop/recipes']);
    await openRecipes();
    expect(container.querySelector('[role=radio][data-recipe-id]')).not.toBeNull();
  });

  it('a platform preset (org_id null) is named in the viewer\'s language; an organization\'s recipe keeps its own name', async () => {
    recipesNow = () => new Response(JSON.stringify({ recipes: [
      { id: 'p-1', key: 'preset.workflow.two_step', name: 'Two step (raw)', org_id: null, roles: [{ role: '조사', kind: 'agent', stages: ['a'] }] },
      { id: 'o-1', key: 'preset.workflow.two_step', name: '우리 팀 두 단계', org_id: 'org-1', roles: [{ role: '조사', kind: 'agent', stages: ['a'] }] },
    ] }), { status: 200 });
    stub(() => new Response('{}', { status: 200 }));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    await openRecipes();
    expect(text()).toContain('제출·검토');
    expect(text()).not.toContain('Two step (raw)');
    expect(text()).toContain('우리 팀 두 단계');
  });
});

describe('[SID:4427] after «시작» — progress from the setup status (PO 12:25Z rules · Yuna v13 copy)', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'] }); vi.setSystemTime(Date.parse('2026-09-30T00:00:00Z')); });
  afterEach(() => { vi.useRealTimers(); });
  const tick = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); }); };
  const startSetup = async () => {
    stub(() => new Response(JSON.stringify({ setup_id: SETUP_ID, members: [], work_item_id: 'w-1' }), { status: 200 }));
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} setupId={SETUP_ID} />);
    await act(async () => { startButton().click(); });
    await tick(0);
  };
  const polls = () => calls.filter((c) => c.url.includes('/api/desktop/setups/')).length;
  const resultButton = () => [...container.querySelectorAll('a, button')].find((b) => b.textContent === '결과 보기') as HTMLElement;
  // story 4492 — «오늘로 가기»: its destination comes from the one destination module (no literal path)
  const wayOut = () => [...container.querySelectorAll('a')].find((b) => b.textContent === '홈으로 가기') ?? null;
  // flat links carry the tab's project (useFlatHref) — the same as the page's other flat links
  const TODAY_HREF = `${resolveNavV3Destinations(DEFAULT_NAV_V3_FLAGS).today.path}?p=p-1`;

  // PO 10:39Z ① (Mirko's probe) — a platform preset is named on the progress screen as the list names it (its translation by
  // key), not by the stored name: «3단계 칸반», not «칸반 심플» — also when the page is opened again (no name from the list)
  it('a platform preset is named by its translation on the progress screen, even when reopened without the list', async () => {
    statusNow = () => ({ ...status('waiting_for_app'), recipe_name: '칸반 심플', recipe: { key: 'preset.workflow.kanban_simple', name: '칸반 심플', org_id: null } });
    stub(() => new Response('{}', { status: 200 }));
    await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />);
    await tick(0);
    expect(text()).toContain('준비가 끝나면 «3단계 칸반»을 조사 에이전트에게 전달해요'); // ② waits (story 4492)
    expect(container.querySelector('header p')?.textContent).toContain('3단계 칸반');
    expect(text()).not.toContain('칸반 심플');
  });

  it("an org's own recipe keeps its own name (no translation for it)", async () => {
    statusNow = () => ({ ...status('waiting_for_app'), recipe: { key: 'org.marketing_loop', name: '마케팅 루프', org_id: 'org-1' } });
    stub(() => new Response('{}', { status: 200 }));
    await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />);
    await tick(0);
    expect(text()).toContain('준비가 끝나면 «마케팅 루프»를 조사 에이전트에게 전달해요'); // ② waits (story 4492)
  });

  // Yuna v24 · PO 11:19Z — the trust note is Claude Code's question: with only Codex agents it is not shown at all
  it('Codex agents only: no trust note between handed over and connected', async () => {
    const codexOnly = (sig: Partial<Sig>) => ({ ...status('handed_over', sig), members: [{ stage: 'research', role: '조사', member_id: 'm1', kind: 'agent', runtime: 'codex' }] });
    statusNow = () => codexOnly({ tools_connected: [] });
    stub(() => new Response('{}', { status: 200 }));
    await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />);
    await tick(0);
    expect(text()).toContain('에이전트를 준비하고 있어요');
    expect(container.querySelector('[data-testid=setup-trust-hint]')).toBeNull();
  });

  // story 4433 (Yuna v26): an agent that stopped before the first result — one block under the steps, the roles on one line,
  // the trust sentence only when a Claude Code agent is among them; ③ stops spinning; no field (today's server) → nothing
  it('[SID:4433] a stopped agent: the block under the steps · ③ a still ring · Claude → the trust sentence · started again → gone', async () => {
    const block = () => container.querySelector('[data-testid=setup-agent-stopped]');
    const third = () => container.querySelectorAll('ol > li[data-state]')[2] as HTMLElement | undefined;
    statusNow = () => status('handed_over', { tools_connected: [{ member_id: 'm1', at: 'x' }] });
    stub(() => new Response('{}', { status: 200 }));
    await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />);
    await tick(0);
    expect(block()).toBeNull(); // no agents_ended field
    expect(third()?.dataset.paused).toBeUndefined();

    const ended = (member_id: string, runtime: string, restarted_at: string | null = null) => ({ member_id, at: '2026-09-30T12:00:05Z', runtime, exit_code: 1, restarted_at });
    statusNow = () => ({ ...status('handed_over'), signals: { ...status('handed_over').signals, agents_ended: [ended('m1', 'claude')] } });
    await tick(2_000);
    expect(block()?.textContent).toContain('조사 에이전트가 멈췄어요 — 창 아래 «이 컴퓨터의 에이전트» 줄에서 그 에이전트를 눌러 [다시 시작]을 눌러 주세요.');
    expect(block()?.textContent).toContain('다시 시작하면 작업 폴더를 믿을지 다시 물을 수 있어요 — 물으면 화살표 키로 ❯를 «Yes, I trust this folder»에 맞춘 뒤 Enter를 눌러 주세요.');
    expect(third()?.dataset.paused).toBe('true');
    expect(block()?.textContent).not.toMatch(/↓/); // true on either Claude version: no fixed key direction (PO 12:11Z · Yuna v27)
    expect(container.querySelector('[data-testid=setup-trust-hint]')).toBeNull();
    // the block comes after the steps and before «결과 보기»
    expect(!!(container.querySelector('ol')!.compareDocumentPosition(block()!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(!!(block()!.compareDocumentPosition(container.querySelector('footer')!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);

    // two agents, Codex only among the stopped ones would drop the trust sentence; both here → one line, the flow's order
    statusNow = () => ({ ...status('handed_over'), signals: { ...status('handed_over').signals, agents_ended: [ended('m2', 'codex'), ended('m1', 'claude')] } });
    await tick(2_000);
    expect(block()?.textContent).toContain('조사 · 작성 에이전트가 멈췄어요');
    statusNow = () => ({ ...status('handed_over'), signals: { ...status('handed_over').signals, agents_ended: [ended('m2', 'codex')] } });
    await tick(2_000);
    expect(block()?.textContent).toContain('작성 에이전트가 멈췄어요');
    expect(block()?.textContent).not.toContain('믿을지');

    // started again after it stopped → the block goes and ③ spins again
    statusNow = () => ({ ...status('handed_over'), signals: { ...status('handed_over').signals, agents_ended: [ended('m2', 'codex', '2026-09-30T12:00:09Z')] } });
    await tick(2_000);
    expect(block()).toBeNull();
    expect(third()?.dataset.paused).toBeUndefined();
  });

  // story 4464 (PO r8 0dbcd38e): the first result came 45 s before Dev connected, and the page had stopped reading at the first
  // result — «개발자 에이전트는 아직 준비하고 있어요» stayed under three checks. Keep reading until every agent is settled.
  it('[SID:4464] after the first result, an agent still getting ready keeps the page reading; when it connects the line goes, then reading stops', async () => {
    const withResult = (connected: string[]) => status('handed_over', {
      tools_connected: connected.map((member_id) => ({ member_id, at: 'x' })),
      first_task_handed_at: '2026-09-30T12:00:02Z', first_result_at: '2026-09-30T12:00:30Z',
    });
    statusNow = () => withResult(['m1']);
    stub(() => new Response('{}', { status: 200 }));
    await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />);
    await tick(0);
    expect(text()).toContain('첫 결과가 나왔어요');
    expect(container.querySelector('[data-testid=setup-still-preparing]')?.textContent).toBe('작성 에이전트는 아직 준비하고 있어요');
    const before = polls();
    await tick(2_000);
    expect(polls()).toBe(before + 1); // still reading after the first result
    statusNow = () => withResult(['m1', 'm2']);
    await tick(2_000);
    expect(container.querySelector('[data-testid=setup-still-preparing]')).toBeNull();
    const settled = polls();
    await tick(10_000);
    expect(polls()).toBe(settled); // every agent settled → no more reading
  });

  // story 4468 (Qadir 4880 second line): [다시 확인] and the 2 s reading overlap — an older answer arriving after a newer one
  // put the page back (setSnap took whatever came last). Each reading is numbered; an answer older than the one shown is dropped.
  it('[SID:4468] an older answer that arrives late never covers a newer one', async () => {
    const before = status('handed_over', { tools_connected: [{ member_id: 'm1', at: 'x' }], first_task_handed_at: '2026-09-30T12:00:02Z' });
    const after = status('handed_over', {
      tools_connected: [{ member_id: 'm1', at: 'x' }, { member_id: 'm2', at: 'x' }],
      first_task_handed_at: '2026-09-30T12:00:02Z', first_result_at: '2026-09-30T12:00:30Z', first_result_member_id: 'm1',
    });
    let n = 0;
    let releaseSecond!: (r: Response) => void;
    stub(() => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (!String(input).includes('/api/desktop/setups/')) return new Response('{}', { status: 404 });
      n += 1;
      if (n === 2) return new Promise<Response>((r) => { releaseSecond = r; }); // the 2 s reading, slow
      return new Response(JSON.stringify(n === 1 ? before : after), { status: 200 });
    }));
    const third = () => container.querySelectorAll('ol > li[data-state]')[2] as HTMLElement | undefined;
    await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />);
    await tick(0);
    expect(third()?.dataset.state).toBe('running');
    await tick(2_000); // reading 2 goes out and hangs
    await tick(2_000); // reading 3 answers: the first result
    expect(third()?.dataset.state).toBe('done');
    await act(async () => { releaseSecond(new Response(JSON.stringify(before), { status: 200 })); });
    await tick(0); // reading 2's older answer lands last
    expect(third()?.dataset.state).toBe('done'); // not put back to «waiting for the first result»
  });

  it('[SID:4464 · Qadir 4880 · PO 12:04Z] after the first result an agent that never connects: ⑦ as a block under the three steps after 180 s; reading goes on (slower), and once it connects the block goes by itself; then reading stops', async () => {
    const withResult = (connected: string[]) => status('handed_over', {
      tools_connected: connected.map((member_id) => ({ member_id, at: 'x' })),
      first_task_handed_at: '2026-09-30T12:00:02Z', first_result_at: '2026-09-30T12:00:30Z',
    });
    statusNow = () => withResult(['m1']);
    stub(() => new Response('{}', { status: 200 }));
    await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />);
    await tick(0);
    expect(container.querySelector('[data-testid=setup-still-preparing]')).not.toBeNull();
    await tick(180_000);
    const block = container.querySelector('[data-testid=setup-agent-not-connected]');
    expect(block?.textContent).toContain('작성 에이전트에 Sprintable이 아직 연결되지 않았어요'); // only the role that did not connect
    expect(container.querySelectorAll('ol > li[data-state=done]').length).toBe(3); // the steps stay: a block, not a card over them
    expect(container.querySelector('[data-testid=setup-still-preparing]')).toBeNull(); // said once, by the block
    const waitingAt = polls();
    await tick(10_000);
    expect(polls()).toBeGreaterThan(waitingAt); // the block waits for the person: still reading (was: stopped here, block stuck)
    statusNow = () => withResult(['m1', 'm2']); // they trusted the folder — it connects
    await tick(10_000);
    expect(container.querySelector('[data-testid=setup-agent-not-connected]')).toBeNull(); // gone without [다시 확인]
    const end = polls();
    await tick(30_000);
    expect(polls()).toBe(end); // every agent in: reading stops
  });

  // PO 12:04Z — 선생님's first run as it was: Any's result in, Dev refused at start → [다시 시도] in the app. The block must go when
  // Dev connects; with reading stopped at the first result it stayed until the page was reloaded.
  it('[SID:4464 · PO 12:04Z] an agent that could not start keeps the page reading; after [다시 시도] it connects and the block goes, then reading stops', async () => {
    const base = status('handed_over', { tools_connected: [{ member_id: 'm1', at: 'x' }], first_task_handed_at: '2026-09-30T12:00:02Z', first_result_at: '2026-09-30T12:00:30Z' });
    statusNow = () => ({ ...base, signals: { ...base.signals, agents_start_failed: [
      { member_id: 'm2', runtime: 'codex', reason: 'runtime_missing', code: null, at: '2026-09-30T12:00:05Z', limit: null, first_member_id: null },
    ] } });
    stub(() => new Response('{}', { status: 200 }));
    await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />);
    await tick(0);
    expect(container.querySelector('[data-testid=setup-agent-start-failed]')).not.toBeNull();
    const first = polls();
    await tick(10_000);
    expect(polls()).toBeGreaterThan(first); // still reading
    statusNow = () => status('handed_over', { tools_connected: [{ member_id: 'm1', at: 'x' }, { member_id: 'm2', at: 'y' }], first_task_handed_at: '2026-09-30T12:00:02Z', first_result_at: '2026-09-30T12:00:30Z' });
    await tick(10_000); // [다시 시도] in the app → Dev connects (the server clears its failure)
    expect(container.querySelector('[data-testid=setup-agent-start-failed]')).toBeNull();
    const end = polls();
    await tick(30_000);
    expect(polls()).toBe(end);
  });

  // PO 12:18Z: an agent that had connected and then stopped after the result still waits for the person — the last other agent
  // connecting must not end the reading while its [다시 시작] block is on screen
  it('[SID:4464 · PO 12:18Z] A connected, then stopped after the first result; B connects last → still reading; A restarted → its block goes, then reading stops', async () => {
    const sig = (connected: string[], ended: boolean) => {
      const st = status('handed_over', { tools_connected: connected.map((member_id) => ({ member_id, at: 'x' })), first_task_handed_at: '2026-09-30T12:00:02Z', first_result_at: '2026-09-30T12:00:30Z' });
      return { ...st, signals: { ...st.signals, first_result_member_id: 'm1',
        agents_ended: ended ? [{ member_id: 'm1', runtime: 'claude', at: '2026-09-30T12:01:00Z', exit_code: 1 }] : [] } };
    };
    statusNow = () => sig(['m1'], true); // A (m1) connected, showed the result, then stopped · B (m2) still connecting
    stub(() => new Response('{}', { status: 200 }));
    await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />);
    await tick(0);
    expect(container.querySelector('[data-testid=setup-agent-stopped]')).not.toBeNull();
    statusNow = () => sig(['m1', 'm2'], true); // B connects — the last one to
    await tick(10_000);
    const afterB = polls();
    await tick(10_000);
    expect(polls()).toBeGreaterThan(afterB); // A's block still waits: reading goes on
    statusNow = () => sig(['m1', 'm2'], false); // A restarted (the server drops its end)
    await tick(10_000);
    expect(container.querySelector('[data-testid=setup-agent-stopped]')).toBeNull();
    const end = polls();
    await tick(30_000);
    expect(polls()).toBe(end);
  });

  it('[SID:4464 · PO 12:04Z] an agent that stopped after the first result keeps the page reading; restarted and connected, the block goes, then reading stops', async () => {
    const base = status('handed_over', { tools_connected: [{ member_id: 'm1', at: 'x' }], first_task_handed_at: '2026-09-30T12:00:02Z', first_result_at: '2026-09-30T12:00:30Z' });
    statusNow = () => ({ ...base, signals: { ...base.signals, agents_ended: [{ member_id: 'm2', runtime: 'codex', at: '2026-09-30T12:01:00Z', exit_code: 1 }] } });
    stub(() => new Response('{}', { status: 200 }));
    await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />);
    await tick(0);
    expect(container.querySelector('[data-testid=setup-agent-stopped]')).not.toBeNull();
    const first = polls();
    await tick(10_000);
    expect(polls()).toBeGreaterThan(first);
    statusNow = () => status('handed_over', { tools_connected: [{ member_id: 'm1', at: 'x' }, { member_id: 'm2', at: 'y' }], first_task_handed_at: '2026-09-30T12:00:02Z', first_result_at: '2026-09-30T12:00:30Z' });
    await tick(10_000); // [다시 시작] → a new session connects (the server clears the end with «restarted»)
    expect(container.querySelector('[data-testid=setup-agent-stopped]')).toBeNull();
    const end = polls();
    await tick(30_000);
    expect(polls()).toBe(end);
  });

  it('[SID:4433] ② done while another agent is not connected → ① drawn done · «… 에이전트는 아직 준비하고 있어요» muted under it, no pairs line', async () => {
    const first = () => container.querySelectorAll('ol > li[data-state]')[0] as HTMLElement | undefined;
    statusNow = () => status('handed_over', { tools_connected: [{ member_id: 'm1', at: 'x' }], first_task_handed_at: '2026-09-30T12:00:02Z' });
    stub(() => new Response('{}', { status: 200 }));
    await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />);
    await tick(0);
    expect(first()?.dataset.state).toBe('done');
    const line = container.querySelector('[data-testid=setup-still-preparing]');
    expect(line?.textContent).toBe('작성 에이전트는 아직 준비하고 있어요');
    expect(line?.className).toContain('text-muted-foreground');
    // ①'s own detail (the «역할 · 런타임» pairs only once every agent is ready) — still three steps for a screen reader
    // story 4492: the trust note sits under ① now (the gate is part of getting ready) — same condition as before
    expect(first()?.textContent).toBe('에이전트를 준비했어요작성 에이전트는 아직 준비하고 있어요창 아래 «이 컴퓨터의 에이전트»에서 «시작됨» 줄을 눌러, 터미널이 묻는 것에 답하면 이어져요.');
    expect(first()!.contains(line)).toBe(true);
    expect(container.querySelectorAll('ol > li').length).toBe(3);
    statusNow = () => status('handed_over', { tools_connected: [{ member_id: 'm1', at: 'x' }, { member_id: 'm2', at: 'x' }], first_task_handed_at: '2026-09-30T12:00:02Z' });
    await tick(2_000);
    expect(container.querySelector('[data-testid=setup-still-preparing]')).toBeNull();
    expect(first()?.textContent).toContain('조사 · Claude Code, 작성 · Codex');
  });

  // Yuna v29 · PO 15:59Z: a role name already ending in «에이전트» (ko) · «agent» / «에이전트» (en) gets no second one — the stopped
  // block · ②'s detail · the «still getting ready» line alike; the particle follows the name then
  it('[SID:4433] «에이전트» is not added twice: stopped block · ② detail · still-getting-ready line × role names × ko/en', async () => {
    const one = (name: string, sig: Record<string, unknown>) => ({ ...status('handed_over'), members: [{ stage: 'a', role: name, member_id: 'm1', kind: 'agent', runtime: 'claude' }], signals: { ...status('handed_over').signals, ...sig } });
    const two = (name: string) => ({ ...status('handed_over'), members: [{ stage: 'a', role: '조사', member_id: 'm0', kind: 'agent', runtime: 'claude' }, { stage: 'b', role: name, member_id: 'm1', kind: 'agent', runtime: 'codex' }],
      signals: { ...status('handed_over').signals, tools_connected: [{ member_id: 'm0', at: 'x' }], first_task_handed_at: '2026-09-30T12:00:02Z' } });
    const ended = [{ member_id: 'm1', at: '2026-09-30T12:00:05Z', runtime: 'claude', exit_code: 1, restarted_at: null }];
    const cases: [locale: 'ko' | 'en', name: string, stopped: string, handed: string, still: string][] = [
      ['ko', '에이전트', '에이전트가 멈췄어요 — ', '준비가 끝나면 «마케팅 루프»를 에이전트에게 전달해요', '에이전트는 아직 준비하고 있어요'],
      ['ko', '블로그 에이전트', '블로그 에이전트가 멈췄어요 — ', '준비가 끝나면 «마케팅 루프»를 블로그 에이전트에게 전달해요', '블로그 에이전트는 아직 준비하고 있어요'],
      ['ko', 'Writer', 'Writer 에이전트가 멈췄어요 — ', '준비가 끝나면 «마케팅 루프»를 Writer 에이전트에게 전달해요', 'Writer 에이전트는 아직 준비하고 있어요'],
      ['en', '에이전트', '에이전트 stopped — ', 'Once ready, «마케팅 루프» goes to 에이전트', '에이전트 is still getting ready'],
      ['en', 'Research Agent', 'Research Agent stopped — ', 'Once ready, «마케팅 루프» goes to Research Agent', 'Research Agent is still getting ready'],
      ['en', 'Writer', 'The Writer agent stopped — ', 'Once ready, «마케팅 루프» goes to the Writer agent', 'The Writer agent is still getting ready'],
    ];
    ctx.mockReturnValue({ projectId: 'p-1', currentProjectSlug: 'proj', userName: '김지우', orgId: 'o-1', orgMemberships: [{ orgId: 'o-1', orgName: 'O', orgSlug: 'o', role: 'owner' }] });
    stub(() => new Response('{}', { status: 200 }));
    for (const [locale, name, stopped, handed, still] of cases) {
      const render = async (st: unknown) => {
        statusNow = () => st as ReturnType<typeof status>;
        await act(async () => { root.unmount(); });
        root = createRoot(container);
        await act(async () => { root.render(<NextIntlClientProvider locale={locale} messages={locale === 'ko' ? koMessages : enMessages} timeZone="Asia/Seoul"><SetupProgressView setupId={SETUP_ID} recipeName="" /></NextIntlClientProvider>); });
        await tick(0);
      };
      await render(one(name, { agents_ended: ended }));
      expect(container.querySelector('[data-testid=setup-agent-stopped] p')?.textContent?.startsWith(stopped), `${locale} ${name} stopped: ${container.querySelector('[data-testid=setup-agent-stopped] p')?.textContent}`).toBe(true);
      await render(one(name, {}));
      expect(text(), `${locale} ${name} handed`).toContain(handed);
      await render(two(name));
      expect(container.querySelector('[data-testid=setup-still-preparing]')?.textContent, `${locale} ${name} still`).toBe(still);
    }
  });

  // PO 16:31Z (Kadir): the LAST role of a group decides, and a name with a trailing space is judged and drawn trimmed
  it('[SID:4433] a group: the last role decides «에이전트» · a trailing space is trimmed for the check and the words (ko/en)', async () => {
    const stoppedTwo = (a: string, b: string) => ({ ...status('handed_over'), members: [{ stage: 'a', role: a, member_id: 'm1', kind: 'agent', runtime: 'codex' }, { stage: 'b', role: b, member_id: 'm2', kind: 'agent', runtime: 'codex' }],
      signals: { ...status('handed_over').signals, agents_ended: ['m1', 'm2'].map((id) => ({ member_id: id, at: '2026-09-30T12:00:05Z', runtime: 'codex', exit_code: 1, restarted_at: null })) } });
    const cases: [locale: 'ko' | 'en', a: string, b: string, words: string][] = [
      ['ko', 'Writer', '에이전트', 'Writer · 에이전트가 멈췄어요 — '],
      ['ko', '에이전트', 'Writer', '에이전트 · Writer 에이전트가 멈췄어요 — '],
      ['en', 'Writer', '에이전트', 'Writer · 에이전트 stopped — '],
      ['en', '에이전트', 'Writer', 'The 에이전트 · Writer agents stopped — '],
      ['ko', 'Writer', '에이전트 ', 'Writer · 에이전트가 멈췄어요 — '],
      ['en', 'Writer', 'Research agent  ', 'Writer · Research agent stopped — '],
    ];
    ctx.mockReturnValue({ projectId: 'p-1', currentProjectSlug: 'proj', userName: '김지우', orgId: 'o-1', orgMemberships: [{ orgId: 'o-1', orgName: 'O', orgSlug: 'o', role: 'owner' }] });
    stub(() => new Response('{}', { status: 200 }));
    for (const [locale, a, b, words] of cases) {
      statusNow = () => stoppedTwo(a, b) as ReturnType<typeof status>;
      await act(async () => { root.unmount(); });
      root = createRoot(container);
      await act(async () => { root.render(<NextIntlClientProvider locale={locale} messages={locale === 'ko' ? koMessages : enMessages} timeZone="Asia/Seoul"><SetupProgressView setupId={SETUP_ID} recipeName="" /></NextIntlClientProvider>); });
      await tick(0);
      const got = container.querySelector('[data-testid=setup-agent-stopped] p')?.textContent ?? '';
      expect(got.startsWith(words), `${locale} [${a}|${b}] → ${got}`).toBe(true);
    }
  });

  // PO 16:41Z: a role name is trimmed once where the status is read — every place that shows it (stopped block · still getting
  // ready · ② detail · the «역할 · 런타임» pairs line) shows the trimmed name, and «에이전트» is judged on it
  it('[SID:4433] a trailing-space role name is trimmed in all four places (ko)', async () => {
    ctx.mockReturnValue({ projectId: 'p-1', currentProjectSlug: 'proj', userName: '김지우', orgId: 'o-1', orgMemberships: [{ orgId: 'o-1', orgName: 'O', orgSlug: 'o', role: 'owner' }] });
    const members = (a: string, b: string) => [{ stage: 'a', role: a, member_id: 'm1', kind: 'agent', runtime: 'claude' }, { stage: 'b', role: b, member_id: 'm2', kind: 'agent', runtime: 'codex' }];
    const at = (sig: Record<string, unknown>, a = '에이전트 ', b = 'Writer ') => ({ ...status('handed_over'), members: members(a, b), signals: { ...status('handed_over').signals, ...sig } });
    const ended = [{ member_id: 'm1', at: '2026-09-30T12:00:05Z', runtime: 'claude', exit_code: 1, restarted_at: null }];
    stub(() => new Response('{}', { status: 200 }));
    statusNow = () => at({ agents_ended: ended }) as ReturnType<typeof status>;
    await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />);
    await tick(0);
    expect(container.querySelector('[data-testid=setup-agent-stopped] p')?.textContent?.startsWith('에이전트가 멈췄어요 — ')).toBe(true);
    expect(text()).toContain('준비가 끝나면 «마케팅 루프»를 에이전트에게 전달해요'); // ② detail (waiting), first agent «에이전트 »
    // still getting ready: 조사 connected and handed · the other («에이전트 ») not yet
    statusNow = () => at({ tools_connected: [{ member_id: 'm2', at: 'x' }], first_task_handed_at: '2026-09-30T12:00:02Z' }) as ReturnType<typeof status>;
    await tick(2_000);
    expect(container.querySelector('[data-testid=setup-still-preparing]')?.textContent).toBe('에이전트는 아직 준비하고 있어요');
    // every agent ready: the pairs line with trimmed names (no «에이전트  · …»)
    statusNow = () => at({ tools_connected: [{ member_id: 'm1', at: 'x' }, { member_id: 'm2', at: 'x' }] }) as ReturnType<typeof status>;
    await tick(2_000);
    expect(text()).toContain('에이전트 · Claude Code, Writer · Codex');
  });

  it('[SID:4433] one agent and it stopped → ① ② ③ all still rings · two agents, one stopped → the other\'s steps spin', async () => {
    const paused = () => [...container.querySelectorAll('ol > li[data-state]')].map((li) => (li as HTMLElement).dataset.paused === 'true');
    const ended = (id: string) => [{ member_id: id, at: '2026-09-30T12:00:05Z', runtime: 'claude', exit_code: 1, restarted_at: null }];
    statusNow = () => ({ ...status('handed_over'), members: [{ stage: 'a', role: '조사', member_id: 'm1', kind: 'agent', runtime: 'claude' }], signals: { ...status('handed_over').signals, agents_ended: ended('m1') } });
    stub(() => new Response('{}', { status: 200 }));
    await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />);
    await tick(0);
    expect(paused()).toEqual([true, true, true]);
    expect(container.querySelectorAll('ol .animate-spin').length).toBe(0);
    // two agents, the second one (작성) stopped: ① and ② still wait for 조사, which is not stopped → they spin; ③ still (any stopped)
    statusNow = () => ({ ...status('handed_over'), signals: { ...status('handed_over').signals, agents_ended: ended('m2') } });
    await tick(2_000);
    expect(paused()).toEqual([false, false, true]);
    // story 4492: one spinner — the earliest step not done (①); ② waits with a still ring
    expect(container.querySelectorAll('ol .animate-spin').length).toBe(1);
  });

  it('the three steps · the trust note only between handed over and connected · «결과 보기» off until the result · the way out always (story 4492)', async () => {
    statusNow = () => status('waiting_for_app');
    await startSetup();
    expect(container.querySelector('h1')?.textContent).toBe('에이전트를 시작하고 있어요');
    expect(text()).toContain('에이전트를 준비하고 있어요');
    expect(text()).toContain('준비가 끝나면 «마케팅 루프»를 조사 에이전트에게 전달해요'); // ② waits (story 4492)
    expect(container.querySelector('[data-testid=setup-trust-hint]')).toBeNull();
    expect((resultButton() as HTMLButtonElement).disabled).toBe(true);
    // story 4492 (Yuna 06:41Z): one line under the buttons — it replaces «결과가 나오면 …» (both would say «일감» twice)
    expect(text()).toContain('떠나도 설정은 이 컴퓨터에서 이어져요 — 첫 결과는 일감에서 볼 수 있어요.');
    expect(text()).not.toContain('결과가 나오면');
    expect(wayOut()?.getAttribute('href')).toBe(TODAY_HREF);

    statusNow = () => status('handed_over', { tools_connected: [{ member_id: 'm1', at: 'x' }] });
    await tick(2_000);
    // story 4492 (Yuna 06:41Z): what to do, where — no agent name, no guess (the board line below says which)
    expect(container.querySelector('[data-testid=setup-trust-hint]')?.textContent).toBe('창 아래 «이 컴퓨터의 에이전트»에서 «시작됨» 줄을 눌러, 터미널이 묻는 것에 답하면 이어져요.');
    expect(wayOut()?.getAttribute('href')).toBe(TODAY_HREF);
    expect(container.querySelectorAll('ol > li').length).toBe(3); // the note is inside ②'s item: still three steps for a screen reader

    statusNow = () => status('handed_over', { tools_connected: [{ member_id: 'm1', at: 'x' }, { member_id: 'm2', at: 'x' }], workdir_fallback_at: 'x' });
    await tick(2_000);
    expect(text()).toContain('에이전트를 준비했어요');
    expect(text()).toContain('조사 · Claude Code, 작성 · Codex');
    expect(container.querySelector('[data-testid=setup-trust-hint]')).toBeNull();
    expect(container.querySelectorAll('ol > li').length).toBe(3); // the folder note is inside ①'s item
    expect(container.querySelector('[data-testid=setup-workdir-fallback]')?.textContent).toBe('고른 폴더를 쓸 수 없어 기본 폴더(~/Sprintable/마케팅 루프)에서 시작했어요 — 작업 폴더는 홈 폴더 안의 한 폴더여야 해요');

    statusNow = () => status('handed_over', { tools_connected: [{ member_id: 'm1', at: 'x' }, { member_id: 'm2', at: 'x' }], first_result_at: 'y' });
    await tick(2_000);
    expect(text()).toContain('첫 작업을 맡겼어요'); // a result means it was handed over
    expect(text()).toContain('첫 결과가 나왔어요');
    expect(container.querySelector('h1')?.textContent).toBe('에이전트를 시작했어요');
    expect(resultButton().getAttribute('href')).toBe('/o/proj/flow?story=w-1');
    expect(text()).not.toContain('결과가 나오면');
    expect(text()).toContain('떠나도 설정은 이 컴퓨터에서 이어져요 — 첫 결과는 일감에서 볼 수 있어요.');
    // the way out stays next to «결과 보기» (that one is the main button, first)
    const row = container.querySelector('[data-testid=setup-way-out]');
    expect([...(row?.querySelectorAll('a, button') ?? [])].map((b) => b.textContent)).toEqual(['결과 보기', '홈으로 가기']);
    const n = polls();
    await tick(10_000);
    expect(polls()).toBe(n); // stops once the result is in
  });

  // story 4670 (UX-1 · U2 · Yuna §E ③): once the setup is done, the end screen carries «폰에서도 다루려면» — the phone app's QR block and,
  // for an owner/admin, [폰 페어링 열기] (the app's deep link `intent=pair`); a member reads where pairing is done; nothing before the end
  it('[SID:4670] the end card «폰에서도 다루려면»: QR block · owner → [폰 페어링 열기] = ai.sprintable:/desktop/setup?intent=pair · member → the band line · not drawn before the setup is done', async () => {
    statusNow = () => status('waiting_for_app');
    stub(() => new Response('{}', { status: 200 }));
    await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />);
    await tick(0);
    expect(container.querySelector('[data-testid=setup-phone-card]')).toBeNull();
    statusNow = () => status('handed_over', { tools_connected: [{ member_id: 'm1', at: 'x' }, { member_id: 'm2', at: 'x' }], first_result_at: 'y' });
    await tick(2_000);
    const card = container.querySelector('[data-testid=setup-phone-card]');
    expect(card?.querySelector('h2')?.textContent).toBe('폰에서도 다루려면');
    expect(card?.textContent).toContain('폰 카메라로 QR을 찍어 폰 앱을 받고, 그 다음 [폰 페어링 열기]로 이 컴퓨터와 페어링해요.');
    expect(card?.querySelector('[data-testid=phone-app-get]')).not.toBeNull();
    const pair = card?.querySelector('[data-testid=setup-phone-pair]');
    expect(pair?.textContent).toBe('폰 페어링 열기');
    expect(pair?.getAttribute('href')).toBe('ai.sprintable:/desktop/setup?intent=pair');
    expect(card?.querySelector('[data-testid=setup-phone-member]')).toBeNull();
    // the way out stays as it was, the card after it
    expect([...(container.querySelector('[data-testid=setup-way-out]')?.querySelectorAll('a, button') ?? [])].map((b) => b.textContent)).toEqual(['결과 보기', '홈으로 가기']);
    // a member: the QR block and the band line — no button
    act(() => root.unmount()); root = createRoot(container);
    await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />, 'member');
    await tick(0);
    const member = container.querySelector('[data-testid=setup-phone-card]');
    expect(member?.querySelector('[data-testid=setup-phone-pair]')).toBeNull();
    expect(member?.querySelector('[data-testid=setup-phone-member]')?.textContent).toBe('페어링은 이 컴퓨터의 Sprintable 앱 아래 막대의 [폰 페어링]에서 해요.');
    expect(member?.querySelector('[data-testid=phone-app-get]')).not.toBeNull();
  });

  // story 4670 (Yuna §E ②): the «폰에서도 다루기» tick was on but the switch did not turn on — one line at the progress head; the setup went on
  it('[SID:4670] §E ② the head line «폰 다루기는 켜지 못했어요 — 끝나면 아래 카드에서 다시 켤 수 있어요.» only when the page says the switch failed', async () => {
    statusNow = () => status('handed_over', { tools_connected: [{ member_id: 'm1', at: 'x' }, { member_id: 'm2', at: 'x' }], first_result_at: 'y' });
    stub(() => new Response('{}', { status: 200 }));
    await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" phoneControlFailed />);
    await tick(0);
    expect(container.querySelector('[data-testid=setup-phone-control-failed]')?.textContent).toBe('폰 다루기는 켜지 못했어요 — 끝나면 아래 카드에서 다시 켤 수 있어요.');
    act(() => root.unmount()); root = createRoot(container);
    await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />);
    await tick(0);
    expect(container.querySelector('[data-testid=setup-phone-control-failed]')).toBeNull();
  });

  // §E ③e: the card's own line for the org's off switch — an owner turns it on in place (the session's org · one PUT)
  it('[SID:4670] §E ③e the card: org remote control off + can change → «원격 제어가 꺼져 있어요 — [켜기]»; [켜기] = one PUT (session org) and the line goes · a refusal says so, the line stays · on / not an owner → no line', async () => {
    statusNow = () => status('handed_over', { tools_connected: [{ member_id: 'm1', at: 'x' }, { member_id: 'm2', at: 'x' }], first_result_at: 'y' });
    remoteGet = remoteGetOf(REMOTE_OFF_OWNER);
    stub(() => new Response('{}', { status: 200 }));
    await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />);
    await tick(0);
    const line = () => container.querySelector('[data-testid=setup-phone-remote-off]');
    expect(line()?.textContent).toContain('원격 제어가 꺼져 있어요 —');
    // a refusal: says so, the line stays
    remotePut = () => new Response('{}', { status: 500 });
    await act(async () => { (container.querySelector('[data-testid=setup-phone-remote-on]') as HTMLButtonElement).click(); });
    await tick(0);
    expect(container.querySelector('[data-testid=setup-phone-remote-failed]')?.textContent).toBe('켜지 못했어요 — 잠시 뒤 다시 눌러 주세요');
    expect(line()).not.toBeNull();
    // the press that works
    remotePut = () => new Response(JSON.stringify({ data: { enabled: true, can_change: true, enabled_at: 'now' } }), { status: 200 });
    calls = [];
    await act(async () => { (container.querySelector('[data-testid=setup-phone-remote-on]') as HTMLButtonElement).click(); });
    await tick(0);
    const puts = calls.filter((c) => c.method === 'PUT');
    expect(puts.map((c) => c.url)).toEqual(['/api/organizations/o-1/remote-control']); // the session's org
    expect(puts[0]!.body).toEqual({ enabled: true });
    expect(line()).toBeNull();
    expect(container.querySelector('[data-testid=setup-phone-pair]')).not.toBeNull(); // the pairing button was never hidden
    // already on · cannot change · not read → no line at all
    for (const v of [{ enabled: true, can_change: true, enabled_at: 'x' }, { enabled: false, can_change: false, enabled_at: null }] as const) {
      act(() => root.unmount()); root = createRoot(container);
      remoteGet = remoteGetOf(v);
      stub(() => new Response('{}', { status: 200 }));
      await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />);
      await tick(0);
      expect(line()).toBeNull();
    }
    act(() => root.unmount()); root = createRoot(container);
    remoteGet = () => new Response('{}', { status: 404 });
    stub(() => new Response('{}', { status: 200 }));
    await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />);
    await tick(0);
    expect(line()).toBeNull();
  });

  // PO 5066 ① · Yuna §E ③f: no way to get the phone app here (nothing published · no opt-in page) → PhoneAppGet draws nothing, so the
  // card must not speak of a QR: the owner's body becomes «폰 앱을 받아 두었다면 …» with the button, and a member gets no card at all
  it('[SID:4670] no way to get the phone app → owner: «폰 앱을 받아 두었다면 [폰 페어링 열기]로 …», no QR block, the button · member: no card', async () => {
    phonePub.android = false;
    try {
      statusNow = () => status('handed_over', { tools_connected: [{ member_id: 'm1', at: 'x' }, { member_id: 'm2', at: 'x' }], first_result_at: 'y' });
      stub(() => new Response('{}', { status: 200 }));
      await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />);
      await tick(0);
      const card = container.querySelector('[data-testid=setup-phone-card]');
      expect(card?.getAttribute('data-app')).toBe('no');
      expect(card?.textContent).toContain('폰 앱을 받아 두었다면 [폰 페어링 열기]로 이 컴퓨터와 페어링해요.');
      expect(card?.textContent).not.toContain('QR');
      expect(card?.querySelector('[data-testid=phone-app-get]')).toBeNull();
      expect(card?.querySelector('[data-testid=setup-phone-pair]')?.getAttribute('href')).toBe('ai.sprintable:/desktop/setup?intent=pair');
      act(() => root.unmount()); root = createRoot(container);
      await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />, 'member');
      await tick(0);
      expect(container.querySelector('[data-testid=setup-phone-card]')).toBeNull();
      expect(container.querySelector('[data-testid=setup-way-out]')).not.toBeNull(); // the way out is still there
    } finally { phonePub.android = true; }
  });

  it('[SID:4492] ②\'s line: «준비가 끝나면 … 건네요» while it waits · «… 건네는 중이에요» once it runs (ko · bare · en)', async () => {
    const handedLine = () => (container.querySelectorAll('ol > li[data-state]')[1]!.querySelector('span > span + span')?.textContent ?? '');
    statusNow = () => status('handed_over', { tools_connected: [] }); // ② waits
    stub(() => new Response('{}', { status: 200 }));
    await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />);
    await tick(0);
    expect(handedLine()).toBe('준비가 끝나면 «마케팅 루프»를 조사 에이전트에게 전달해요');
    statusNow = () => status('handed_over', { tools_connected: [{ member_id: 'm1', at: 'x' }, { member_id: 'm2', at: 'x' }] }); // ② runs
    await tick(2_000);
    expect(handedLine()).toBe('«마케팅 루프»를 조사 에이전트에게 전달하는 중이에요');
  });

  it('[SID:4492] one spinner — the earliest step not done · the later ones wait (still ring · their own words) · the note under ①', async () => {
    const steps = () => [...container.querySelectorAll('ol > li[data-state]')].map((li) => ({
      state: (li as HTMLElement).dataset.state, spin: !!li.querySelector('.animate-spin'), label: li.querySelector('span > span')?.textContent,
    }));
    // the gate: handed over, the first agent's tools not connected yet
    statusNow = () => status('handed_over', { tools_connected: [] });
    stub(() => new Response('{}', { status: 200 }));
    await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />);
    await tick(0);
    expect(steps()).toEqual([
      { state: 'running', spin: true, label: '에이전트를 준비하고 있어요' },
      { state: 'waiting', spin: false, label: '첫 작업을 맡겨요' },
      { state: 'waiting', spin: false, label: '첫 결과를 받아요' },
    ]);
    const first = container.querySelectorAll('ol > li[data-state]')[0]!;
    expect(first.contains(container.querySelector('[data-testid=setup-trust-hint]'))).toBe(true);
    // every agent ready: ① done · ② spins · ③ waits
    statusNow = () => status('handed_over', { tools_connected: [{ member_id: 'm1', at: 'x' }, { member_id: 'm2', at: 'x' }] });
    await tick(2_000);
    expect(steps().map((x) => [x.state, x.spin])).toEqual([['done', false], ['running', true], ['waiting', false]]);
    expect(steps()[1]!.label).toBe('첫 작업을 맡기고 있어요');
    // the result: all done, nothing spins
    statusNow = () => status('handed_over', { tools_connected: [{ member_id: 'm1', at: 'x' }, { member_id: 'm2', at: 'x' }], first_result_at: 'y' });
    await tick(2_000);
    expect(steps().map((x) => [x.state, x.spin])).toEqual([['done', false], ['done', false], ['done', false]]);
  });

  it('«설정 진행 중» for doc counting (AC2): refreshed by every status read — a doc opened 31 min in still counts; gone once the result is in (PO 13:00Z)', async () => {
    const { activeSetupId } = await import('@/lib/desktop-setup');
    statusNow = () => status('handed_over', { tools_connected: [{ member_id: 'm1', at: 'x' }, { member_id: 'm2', at: 'x' }] });
    await startSetup();
    await tick(31 * 60_000);
    expect(activeSetupId()).toBe(SETUP_ID);
    statusNow = () => status('handed_over', { tools_connected: [{ member_id: 'm1', at: 'x' }, { member_id: 'm2', at: 'x' }], first_result_at: 'y' });
    await tick(2_000);
    expect(activeSetupId()).toBeNull();
  });

  it('⑦ «아직» after handed over + 180 s with a missing connection; it goes away when the connection comes', async () => {
    statusNow = () => status('handed_over', { tools_connected: [{ member_id: 'm1', at: 'x' }] });
    await startSetup();
    await tick(178_000);
    expect(text()).not.toContain('에이전트에 Sprintable이 아직 연결되지 않았어요');
    await tick(4_000);
    expect(text()).toContain('에이전트에 Sprintable이 아직 연결되지 않았어요');
    statusNow = () => status('handed_over', { tools_connected: [{ member_id: 'm1', at: 'x' }, { member_id: 'm2', at: 'x' }] });
    await tick(2_000);
    expect(text()).not.toContain('아직 연결되지 않았어요');
    expect(text()).toContain('에이전트를 준비했어요');
  });

  // story 4498 (Qadir 10:43 · PO 10:50Z · Yuna 10:51Z): a setup disconnected from the devices list answers 200 «disconnected» —
  // the page took it for «not handed over yet» and asked every 2 s forever, its «설정 진행 중» mark kept
  it('[SID:4498] disconnected before the result → the end card, reading stops, the «설정 진행 중» mark is cleared', async () => {
    const { activeSetupId } = await import('@/lib/desktop-setup');
    statusNow = () => status('handed_over', { tools_connected: [{ member_id: 'm1', at: 'x' }], first_task_handed_at: 'x' });
    await startSetup();
    expect(activeSetupId()).toBe(SETUP_ID);
    // no result yet: only «disconnected» can clear the mark here (a result clears it on its own)
    statusNow = () => status('disconnected', { tools_connected: [{ member_id: 'm1', at: 'x' }], first_task_handed_at: 'x' });
    await tick(2_000);
    expect(text()).toContain('이 기기는 연결이 끊겼어요');
    expect(text()).toContain('다시 쓰려면 앱에서 다시 시작해 주세요.');
    expect(text()).not.toContain('첫 결과가 나왔어요');
    expect(container.querySelector('ol > li[data-state]')).toBeNull();
    expect(text()).not.toMatch(/떠나도|이어져요/); // no «the setup goes on» line — nothing goes on
    const app = [...container.querySelectorAll('a')].find((a) => a.textContent === '앱에서 다시 시작') as HTMLAnchorElement;
    expect(app.getAttribute('href')).toBe(SETUP_APP_LINK);
    expect(wayOut()?.getAttribute('href')).toBe(TODAY_HREF);
    expect(activeSetupId()).toBeNull();
    const ended = polls();
    await tick(60_000);
    expect(polls()).toBe(ended); // an end: no more reading
  });

  it('[SID:4498] disconnected after the first result: the end card, nothing drawn «done» (nothing continues)', async () => {
    const both = [{ member_id: 'm1', at: 'x' }, { member_id: 'm2', at: 'x' }];
    statusNow = () => status('handed_over', { tools_connected: both, first_task_handed_at: 'x', first_result_at: 'y' });
    stub(() => new Response('{}', { status: 200 }));
    await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />);
    await tick(0);
    expect(text()).toContain('첫 결과가 나왔어요');
    statusNow = () => status('disconnected', { tools_connected: both, first_task_handed_at: 'x', first_result_at: 'y' });
    await act(async () => { root.unmount(); }); root = createRoot(container);
    await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />);
    await tick(0);
    expect(text()).toContain('이 기기는 연결이 끊겼어요');
    expect(text()).not.toContain('첫 결과가 나왔어요');
    expect(container.querySelector('ol > li[data-state]')).toBeNull();
  });

  it('[SID:4498] opened again at its address (code + setup), a disconnected setup shows the same end card at once', async () => {
    statusNow = () => status('disconnected');
    stub(() => new Response('{}', { status: 200 }));
    window.history.replaceState(null, '', `/desktop/setup#code=${CODE}&setup=${SETUP_ID}&runtimes=claude`);
    await mount(<DesktopSetupEntry />);
    await tick(0);
    await tick(0);
    expect(text()).toContain('이 기기는 연결이 끊겼어요');
    expect(text()).not.toContain('에이전트를 준비하고 있어요');
    const ended = polls();
    await tick(10_000);
    expect(polls()).toBe(ended);
  });

  it('blocked after start → ⑥ · the code ran out before the app took it → ④', async () => {
    statusNow = () => status('handed_over', { blocked: { at: 'x', reason: 'managed_mcp' } });
    await startSetup();
    expect(text()).toContain('회사 설정 때문에 이 컴퓨터에서는 연결할 수 없어요');
    await act(async () => { root.unmount(); }); root = createRoot(container);
    statusNow = () => status('not_handed_over');
    await startSetup();
    expect(text()).toContain('설정 시간이 지났어요');
  });
});

describe('[SID:4427] ③ limit and the recipe line (Yuna table)', () => {
  it('numbers only when the server gives both; otherwise the second sentence alone · [에이전트 정리하기]', async () => {
    stub(() => new Response(JSON.stringify({ error: { code: 'PLAN_LIMIT_EXCEEDED', resource: 'agent', needed: 2, available: 1 } }), { status: 402 }));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    await act(async () => { startButton().click(); });
    for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
    // story 4717 AC2: «새 에이전트» · no limit in this answer → no plan line (the number-less «모두 만들었어요» would contradict «1개만 더»)
    expect(text()).toContain('이 워크플로우는 새 에이전트 2개가 필요한데, 지금 1개만 더 만들 수 있어요. 쓰지 않는 에이전트를 정리하거나');
    expect(text()).not.toContain('모두 만들었어요');
    expect(([...container.querySelectorAll('a')].find((a) => a.textContent === '에이전트 정리하기') as HTMLAnchorElement).getAttribute('href')).toContain('/organization/workforce');
    await act(async () => { root.unmount(); }); root = createRoot(container);

    stub(() => new Response(JSON.stringify({ error: { code: 'PLAN_LIMIT_EXCEEDED', resource: 'agent', limit: 5, current: 5 } }), { status: 402 }));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    await act(async () => { startButton().click(); });
    for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
    // story 4717 AC2: the recruiter's words — billing closed here: «한도에 도달했어요» + the free plan's limit, no upgrade way
    expect(text()).toContain('한도에 도달했어요');
    expect(text()).toContain('무료 플랜은 에이전트를 5개까지 만들 수 있어요.');
    expect(text()).not.toContain('필요한데');
    expect(text()).not.toContain('요금제 업그레이드');
    await act(async () => { ([...container.querySelectorAll('button')].find((b) => b.textContent === '워크플로우 다시 고르기') as HTMLButtonElement).click(); });
    expect(startButton()).toBeTruthy(); // back to the choices
  });

  it('each recipe card says its roles in the rows\' order (orderedRecipeRoles · Yuna 12:49Z): «역할 3 · 연출 · 조사 · 작성»', async () => {
    stub(() => new Response('{}'));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    await openRecipes();
    expect(text()).toContain('역할 3 · 연출 · 조사 · 작성');
    expect(text()).toContain('역할 1 · 조사');
  });
});

describe('[SID:4427] en copy (Yuna 08:34Z)', () => {
  it('agent count is plural-aware in English', async () => {
    const { createTranslator } = await import('next-intl');
    const en = (await import('../../../messages/en.json')).default as Record<string, unknown>;
    const t = createTranslator({ locale: 'en', messages: en, namespace: 'desktop.setup' }) as unknown as (key: string, values?: Record<string, string | number>) => string;
    expect(t('startNote', { n: 1 })).toBe('Creates 1 agent on this computer and hands over the first task');
    expect(t('startNote', { n: 2 })).toBe('Creates 2 agents on this computer and hands over the first task');
    expect(t('startNoteWithMe', { n: 1, roles: 'Director', josa: '' })).toBe('Creates 1 agent on this computer and hands over the first task · you take Director');
  });
});

describe('[SID:4427] (나) no organization yet — «시작» also makes the organization (design doc 9a4cb445 · Yuna f6cfda19 v2)', () => {
  const INVITE = { invite_id: 'i-1', org_id: 'o-9', org_name: '뭉클랩', role: 'admin', invited_at: '2026-09-29T00:00:00Z', expires_at: `${new Date().getFullYear()}-10-06T12:00:00Z` }; // this year, midday UTC (any runner time zone keeps the day)
  let invitesNow: () => Response;
  let meName: string | null;
  let confirmNow: () => Response;
  /** story #4453 — the verification part of /api/auth/me (default: nothing said → no gate, as before). */
  let meVerify: { email_verified?: boolean; email_verification_required?: boolean; email?: string } = {};
  /** What POST /api/auth/refresh answers now (4429 ①: the new token that carries the new organization). */
  let refreshNow: () => Response | Promise<Response>;
  function stubNoOrg() {
    calls = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, ...(init?.method ? { method: init.method } : {}), body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (/\/api\/organizations\/[^/]+\/remote-control$/.test(url)) return remotePut();
      if (url.endsWith('/api/invites/mine')) return invitesNow();
      if (url.endsWith('/api/auth/me')) return new Response(JSON.stringify({ data: { display_name: meName, ...meVerify } }), { status: 200 });
      if (url.endsWith('/api/desktop/recipes/for-new-org')) return recipesNow();
      if (url.endsWith('/api/desktop/recipes')) return new Response('{"data":null,"error":{"code":"org_id_required"}}', { status: 400 });
      if (url.endsWith('/api/desktop/setup-codes/confirm-new-org')) return confirmNow();
      if (url.endsWith('/api/auth/refresh')) return refreshNow();
      if (url.endsWith('/api/current-project')) return new Response('{}', { status: 200 });
      if (url.includes('/api/desktop/setups/')) return new Response(JSON.stringify(statusNow()), { status: 200 });
      return new Response('{}', { status: 404 });
    }));
  }
  async function mountNoOrg(node: React.ReactNode) {
    ctx.mockReturnValue({ projectId: null, currentProjectSlug: null, userName: undefined, orgId: null, orgMemberships: [] });
    await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">{node}</NextIntlClientProvider>); });
    for (let i = 0; i < 10; i++) await act(async () => { await Promise.resolve(); });
  }
  const urls = () => calls.map((c) => c.url);
  const button = (label: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === label) as HTMLButtonElement | undefined;
  const flush = async () => { for (let i = 0; i < 10; i++) await act(async () => { await Promise.resolve(); }); };

  beforeEach(() => {
    invitesNow = () => new Response(JSON.stringify({ invites: [] }), { status: 200 });
    meName = '김지우';
    confirmNow = () => new Response(JSON.stringify({ setup_id: 's-1', members: [], work_item_id: 'w-1', org_id: 'o-new', project_id: 'p-new' }), { status: 200 });
    refreshNow = () => new Response('{}', { status: 200 });
    meVerify = {};
  });

  // story #4453 — the teacher chose a recipe, typed names, pressed «시작» and only then got 403 «verify your e-mail». The
  // gate now comes first, and opens in place (the setup values in the address stay) once the e-mail is verified.
  it('an unverified e-mail: the verify gate first — no recipe, no names, no «시작»; verified elsewhere → the setup in place', async () => {
    meVerify = { email_verified: false, email_verification_required: true, email: 'jiwoo@example.com' };
    stubNoOrg();
    await mountNoOrg(<DesktopSetup code={CODE} runtimes={['claude']} />);
    expect(container.querySelector('[data-testid=email-verify-gate]')?.querySelector('strong')?.textContent).toBe('jiwoo@example.com');
    expect(container.querySelector('[aria-labelledby=setup-recipe]')).toBeNull();
    expect(container.querySelector('[data-testid=setup-new-org]')).toBeNull();
    expect(button('시작')).toBeUndefined();
    expect(urls()).not.toContain('/api/desktop/setup-codes/confirm-new-org');
    meVerify = { email_verified: true, email_verification_required: true, email: 'jiwoo@example.com' };
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await flush();
    expect(container.querySelector('[data-testid=email-verify-gate]')).toBeNull();
    expect(container.querySelector('[data-testid=setup-new-org]')).not.toBeNull();
    expect(startButton().disabled).toBe(false);
  });

  it('an invited person, unverified: the gate (invites are listed only for a verified address); once verified → their invite card, not a new organization', async () => {
    meVerify = { email_verified: false, email_verification_required: true, email: 'jiwoo@example.com' };
    invitesNow = () => new Response(JSON.stringify({ invites: [] }), { status: 200 }); // what the server says while unverified
    stubNoOrg();
    await mountNoOrg(<DesktopSetup code={CODE} runtimes={['claude']} />);
    expect(container.querySelector('[data-testid=email-verify-gate]')).not.toBeNull();
    const invitesReadsBefore = urls().filter((u) => u.endsWith('/api/invites/mine')).length;
    meVerify = { email_verified: true, email_verification_required: true, email: 'jiwoo@example.com' };
    invitesNow = () => new Response(JSON.stringify({ invites: [INVITE] }), { status: 200 });
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await flush();
    expect(urls().filter((u) => u.endsWith('/api/invites/mine')).length).toBe(invitesReadsBefore + 1);
    expect(container.querySelector('[data-testid=setup-invited]')).not.toBeNull();
    expect(container.querySelector('[data-testid=setup-new-org]')).toBeNull();
    expect(urls()).not.toContain('/api/desktop/setup-codes/confirm-new-org');
  });

  it('a verified sign-up, or a server that does not ask for it: no gate at all', async () => {
    for (const v of [{ email_verified: true, email_verification_required: true }, { email_verified: false, email_verification_required: false }]) {
      meVerify = v;
      stubNoOrg();
      await mountNoOrg(<DesktopSetup code={CODE} runtimes={['claude']} />);
      expect(container.querySelector('[data-testid=email-verify-gate]')).toBeNull();
      expect(container.querySelector('[data-testid=setup-new-org]')).not.toBeNull();
    }
  });

  it('no invites → one line «새 조직 «김지우의 조직»도 함께 만들어요» above the recipes; the list comes from the new-organization path; no «admin 아님»', async () => {
    stubNoOrg();
    await mountNoOrg(<DesktopSetup code={CODE} runtimes={['claude']} />);
    const line = container.querySelector('[data-testid=setup-new-org]')!;
    expect(line.textContent).toContain('새 조직 «김지우의 조직»도 함께 만들어요');
    expect(line.textContent).not.toContain('이름은 나중에'); // only once the fields are open
    expect(urls()).toContain('/api/desktop/recipes/for-new-org');
    expect(urls()).not.toContain('/api/desktop/recipes');
    expect(text()).not.toContain('조직 관리자만');
    // the line sits above the recipe choice
    const recipeSection = container.querySelector('[aria-labelledby=setup-recipe]')!;
    expect(line.compareDocumentPosition(recipeSection) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(startButton().disabled).toBe(false);
  });

  it('the three [바꾸기] each say what they change to a screen reader; the shown word stays «바꾸기» (Qadir 4866 2nd line)', async () => {
    stubNoOrg();
    await mountNoOrg(<DesktopSetup code={CODE} runtimes={['claude']} />);
    const changes = [...container.querySelectorAll('button')].filter((b) => b.textContent === '바꾸기');
    expect(changes).toHaveLength(3);
    const names = changes.map((b) => b.getAttribute('aria-label') ?? '');
    expect(names).toEqual(['새 조직 · 프로젝트 이름 바꾸기', '워크플로우 바꾸기', '작업 폴더 바꾸기']);
    expect(new Set(names).size).toBe(3);
    for (const n of names) expect(n).toContain('바꾸기'); // the spoken name holds the shown word (label in name)
  });

  it('«시작» = one confirm-new-org with the names and no organization or project id; then refresh → current project → refresh → progress', async () => {
    stubNoOrg();
    await mountNoOrg(<DesktopSetup code={CODE} runtimes={['claude']} setupId="s-1" />);
    calls = [];
    await act(async () => { startButton().click(); });
    await flush();
    const sent = calls.filter((c) => c.url.includes('/api/desktop/setup-codes/'));
    expect(sent.map((c) => c.url)).toEqual(['/api/desktop/setup-codes/confirm-new-org']);
    expect(sent[0]!.body).toEqual({
      code: CODE, recipe_id: 'rec-1', roles: [{ role: '조사', runtime: 'claude' }, { role: '작성', runtime: 'claude' }],
      workdir_hint: '~/Sprintable/마케팅 루프', org_name: '김지우의 조직', project_name: '첫 프로젝트',
    });
    // story 4670 (AC1): the «폰에서도 다루기» tick is on by default for the owner-to-be → after the confirmation and the new token, the one PUT
    // for the org the server just made (`org_id` of the answer), then the progress
    expect(calls.filter((c) => !c.url.includes('/api/desktop/setups/')).map((c) => c.url)).toEqual([
      '/api/desktop/setup-codes/confirm-new-org', '/api/auth/refresh', '/api/current-project', '/api/auth/refresh', '/api/organizations/o-new/remote-control',
    ]);
    expect(calls.find((c) => c.url === '/api/organizations/o-new/remote-control')).toMatchObject({ method: 'PUT', body: { enabled: true } });
    expect(calls.find((c) => c.url === '/api/current-project')!.body).toEqual({ project_id: 'p-new' });
    expect(container.textContent).not.toContain('새 조직 «'); // the progress view
  });

  it('[SID:4670] the new organization: the tick «폰으로도 에이전트 다루기» is on by default with its help line; unticked → no switch call at all', async () => {
    stubNoOrg();
    await mountNoOrg(<DesktopSetup code={CODE} runtimes={['claude']} setupId="s-1" />);
    const row = container.querySelector('[data-testid=setup-phone-control]')!;
    expect(row).not.toBeNull();
    const box = row.querySelector('[role=checkbox]') as HTMLElement;
    expect(isOn(box)).toBe(true);
    expect(row.textContent).toContain('폰으로도 에이전트 다루기');
    expect(row.textContent).toContain('원격 제어를 켜면 페어링된 폰에서 에이전트를 멈추고, 지시하고, 권한 요청에 답할 수 있어요. 이 조직 전체에 적용되고, 나중에 끌 수 있어요.');
    // the row sits in the start row, above «시작»
    expect(container.querySelector('[data-testid=setup-start-row]')!.contains(row)).toBe(true);
    await act(async () => { box.click(); });
    expect(isOn(box)).toBe(false);
    calls = [];
    await act(async () => { startButton().click(); });
    await flush();
    expect(urls()).toContain('/api/desktop/setup-codes/confirm-new-org');
    expect(calls.some((c) => c.url.includes('/remote-control'))).toBe(false); // reverted (PUT whatever the tick says) → fails
  });

  it('[SID:4670] the new organization, the tick on, the switch refused: the setup still goes on to its progress (one PUT only · no retry loop)', async () => {
    remotePut = () => new Response('{}', { status: 500 });
    statusNow = () => status('waiting_for_app'); // a status that is still going — the progress card holds still (an empty status would read as expired)
    stubNoOrg();
    await mountNoOrg(<DesktopSetup code={CODE} runtimes={['claude']} setupId="s-1" />);
    calls = [];
    await act(async () => { startButton().click(); });
    await flush();
    expect(calls.filter((c) => c.url.includes('/remote-control'))).toHaveLength(1);
    expect(text()).toContain('에이전트를 시작하고 있어요'); // the progress, not an error card
    expect(container.querySelector('[data-testid=setup-phone-control]')).toBeNull(); // the form is gone
  });

  it('[바꾸기] opens both names (organization · first project) with «이름은 나중에 설정에서 바꿀 수 있어요.»; an empty name blocks «시작» with its reason; typed names are sent', async () => {
    stubNoOrg();
    await mountNoOrg(<DesktopSetup code={CODE} runtimes={['claude']} />);
    await act(async () => { button('바꾸기')!.click(); });
    const section = container.querySelector('[data-testid=setup-new-org]')!;
    const [org, project] = [...section.querySelectorAll('input')] as HTMLInputElement[];
    expect([org!.value, project!.value]).toEqual(['김지우의 조직', '첫 프로젝트']);
    expect(section.textContent).toContain('이름은 나중에 설정에서 바꿀 수 있어요.');
    const type = async (el: HTMLInputElement, v: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };
    await type(org!, '  ');
    expect(startButton().disabled).toBe(true);
    expect(section.textContent).toContain('조직 이름을 적어 주세요');
    await type(org!, '우리 팀');
    await type(project!, '');
    expect(startButton().disabled).toBe(true);
    expect(section.textContent).toContain('프로젝트 이름을 적어 주세요');
    await type(project!, '출시');
    expect(startButton().disabled).toBe(false);
    await act(async () => { startButton().click(); });
    await flush();
    const body = calls.find((c) => c.url.endsWith('/confirm-new-org'))!.body as { org_name: string; project_name: string };
    expect([body.org_name, body.project_name]).toEqual(['우리 팀', '출시']);
  });

  it('default name: over 40 characters or no display name → «내 조직» (never the e-mail)', async () => {
    meName = '가'.repeat(41);
    stubNoOrg();
    await mountNoOrg(<DesktopSetup code={CODE} runtimes={['claude']} />);
    expect(container.querySelector('[data-testid=setup-new-org]')!.textContent).toContain('새 조직 «내 조직»도 함께 만들어요');
    await act(async () => { root.unmount(); });
    root = createRoot(container);
    meName = null;
    stubNoOrg();
    await mountNoOrg(<DesktopSetup code={CODE} runtimes={['claude']} />);
    expect(container.querySelector('[data-testid=setup-new-org]')!.textContent).toContain('새 조직 «내 조직»도 함께 만들어요');
  });

  it('invited → the invite card instead of the form: who · as what · until when; no recipe read, no «시작»; each line has [들어가기]', async () => {
    invitesNow = () => new Response(JSON.stringify({ invites: [INVITE, { ...INVITE, invite_id: 'i-2', org_name: '다른 팀', role: 'member' }] }), { status: 200 });
    stubNoOrg();
    await mountNoOrg(<DesktopSetup code={CODE} runtimes={['claude']} />);
    const card = container.querySelector('[data-testid=setup-invited]')!;
    expect(card.textContent).toContain('초대받은 조직이 있어요');
    expect(card.textContent).toContain('뭉클랩에서 관리자로 초대했어요 · 10월 6일까지'); // this year: no year (Yuna 02:46Z)
    expect(card.textContent).toContain('다른 팀에서 구성원으로 초대했어요');
    expect(card.textContent).not.toContain('메일의 링크로'); // 4711 AC4 덧: the mail-link line is gone — the card has its own buttons now
    expect(container.querySelectorAll('[data-testid=setup-invited-join]')).toHaveLength(2); // a [들어가기] per line
    expect(container.querySelector('[data-testid=setup-invited-own-org]')!.textContent).toBe('내 조직을 새로 만들기');
    expect(urls().some((u) => u.includes('/api/desktop/recipes'))).toBe(false);
  });

  it('invite dates: month name + day, the year only when it is not this year (Yuna 02:46Z)', () => {
    const now = new Date('2026-09-30T03:00:00Z');
    expect(inviteUntilDate('2026-10-06T12:00:00Z', 'ko', 'Asia/Seoul', now)).toBe('10월 6일');
    expect(inviteUntilDate('2026-10-06T12:00:00Z', 'en', 'Asia/Seoul', now)).toBe('Oct 6');
    expect(inviteUntilDate('2027-01-06T12:00:00Z', 'ko', 'Asia/Seoul', now)).toBe('2027년 1월 6일');
    expect(inviteUntilDate('2027-01-06T12:00:00Z', 'en', 'Asia/Seoul', now)).toBe('Jan 6, 2027');
    // story #4443 PR2 — the viewer's day: 23:00Z on 10/6 is 10/7 in Seoul, still 10/6 in UTC
    expect(inviteUntilDate('2026-10-06T23:00:00Z', 'ko', 'Asia/Seoul', now)).toBe('10월 7일');
    expect(inviteUntilDate('2026-10-06T23:00:00Z', 'ko', 'UTC', now)).toBe('10월 6일');
    // Kadir 4865 ⓑ — an unreadable expires_at is empty text, not a throw during render (the year was read before the check)
    expect(inviteUntilDate('not-a-date', 'ko', 'Asia/Seoul', now)).toBe('');
  });

  it('the invite read fails → the card says so in place (story 4711 AC4: no «조직 만들기» screen to be sent to) and [다시 확인] reads again — not knowing is not «no invites»', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign } as unknown as Location);
    invitesNow = () => new Response('{}', { status: 503 });
    stubNoOrg();
    await mountNoOrg(<DesktopSetup code={CODE} runtimes={['claude']} />);
    expect(assign).not.toHaveBeenCalled(); // nowhere to be sent
    const card = container.querySelector('[data-testid=setup-invite-check-failed]')!;
    expect(card.textContent).toContain('초대를 확인하지 못했어요 — 확인한 뒤에 조직을 만들어요');
    expect(urls().some((u) => u.includes('/api/desktop/recipes'))).toBe(false);
    expect(container.querySelector('[data-testid=setup-new-org]')).toBeNull();
    // [다시 확인] reads the invites again; with none the page goes on as a new organization
    invitesNow = () => new Response(JSON.stringify({ invites: [] }), { status: 200 });
    await act(async () => { ([...container.querySelectorAll('button')].find((b) => b.textContent === '다시 확인') as HTMLButtonElement).click(); });
    for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
    expect(container.querySelector('[data-testid=setup-invite-check-failed]')).toBeNull();
  });

  it('refusals: an invite arrived meanwhile (409 pending_invites) → the invite card · an organization appeared (409 has_organization) → «이미 조직이 있어요» [다시 불러오기] · e-mail not verified · organization limit → the one-screen words', async () => {
    // [confirm's answer, what the invite read says afterwards, what the page then says]
    const cases: [Response, unknown[], (t: string) => void][] = [
      [new Response(JSON.stringify({ data: null, error: { code: 'pending_invites' } }), { status: 409 }), [INVITE], (t) => expect(t).toContain('초대받은 조직이 있어요')],
      [new Response(JSON.stringify({ data: null, error: { code: 'has_organization' } }), { status: 409 }), [], (t) => { expect(t).toContain('이미 조직이 있어요'); expect(button('다시 불러오기')).toBeTruthy(); }],
      [new Response(JSON.stringify({ data: null, error: { code: 'EMAIL_VERIFICATION_REQUIRED' } }), { status: 403 }), [], (t) => expect(t).toContain('이메일 인증이 필요해요')],
      [new Response(JSON.stringify({ data: null, error: { code: 'PLAN_LIMIT_EXCEEDED', resource: 'org', limit: 1 } }), { status: 402 }), [], (t) => expect(t).toContain('조직을 1개까지')],
      [new Response(JSON.stringify({ data: null, error: { code: 'code_expired' } }), { status: 410 }), [], (t) => expect(t).toContain('설정 시간이 지났어요')],
    ];
    for (const [answer, invitesAfter, check] of cases) {
      invitesNow = () => new Response(JSON.stringify({ invites: [] }), { status: 200 });
      confirmNow = () => answer;
      stubNoOrg();
      await mountNoOrg(<DesktopSetup code={CODE} runtimes={['claude']} />);
      invitesNow = () => new Response(JSON.stringify({ invites: invitesAfter }), { status: 200 });
      await act(async () => { startButton().click(); });
      await flush();
      check(text());
      await act(async () => { root.unmount(); });
      root = createRoot(container);
    }
  });

  it('4429 ④: 409 pending_invites but the invites read again come back empty → not stuck on «시작 중»: the choice comes back and «시작» works again', async () => {
    confirmNow = () => new Response(JSON.stringify({ data: null, error: { code: 'pending_invites' } }), { status: 409 });
    stubNoOrg();
    await mountNoOrg(<DesktopSetup code={CODE} runtimes={['claude']} />);
    await act(async () => { startButton().click(); });
    await flush();
    // the invite was withdrawn meanwhile: the new-organization choice again, not a spinner that never ends
    expect(container.querySelector('[data-testid=setup-invited]')).toBeNull();
    expect(startButton()).toBeTruthy();
    expect(startButton().disabled).toBe(false);
    expect(container.querySelector('[data-testid=setup-new-org]')).not.toBeNull();
  });

  it('4429 ②: «이미 조직이 있어요» [다시 불러오기] reloads WITH the setup values in the fragment (they are only in memory — a bare reload lost them and showed «앱에서 열기»)', async () => {
    const order: string[] = [];
    const reload = vi.fn(() => { order.push('reload'); });
    vi.stubGlobal('location', { ...window.location, pathname: '/desktop/setup', search: '', hash: '', reload } as unknown as Location);
    let replaced = '';
    const replaceState = vi.spyOn(window.history, 'replaceState').mockImplementation((_s, _t, url) => { replaced = String(url); order.push('replace'); });
    confirmNow = () => new Response(JSON.stringify({ data: null, error: { code: 'has_organization' } }), { status: 409 });
    stubNoOrg();
    await mountNoOrg(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} setupId="s-1" blocked={['codex']} />);
    await act(async () => { startButton().click(); });
    await flush();
    await act(async () => { button('다시 불러오기')!.click(); });
    expect(order).toEqual(['replace', 'reload']); // the values go back into the address first, then the reload
    expect(replaced.startsWith('/desktop/setup#')).toBe(true);
    expect(replaced).not.toMatch(/\?.*code=/); // only in the fragment, never a query
    const q = new URLSearchParams(replaced.split('#')[1]);
    expect([q.get('code'), q.get('setup'), q.get('runtimes'), q.get('blocked')]).toEqual([CODE, 's-1', 'claude,codex', 'codex']);
    replaceState.mockRestore();
  });

  it('4429 ③: 429 RATE_LIMITED → «잠깐 사이에 너무 자주 시도했어요. {time} 뒤에 다시 «시작»을 눌러 주세요.» in the error line\'s place, «시작» left on (Yuna f6cfda19 v5)', async () => {
    const cases: [Record<string, string>, string][] = [
      [{ 'Retry-After': '30' }, '30초'], [{ 'Retry-After': '61' }, '2분'], [{}, '잠시'],
    ];
    for (const [headers, time] of cases) {
      confirmNow = () => new Response(JSON.stringify({ data: null, error: { code: 'RATE_LIMITED', message: 'Too many requests' } }), { status: 429, headers });
      stubNoOrg();
      await mountNoOrg(<DesktopSetup code={CODE} runtimes={['claude']} />);
      await act(async () => { startButton().click(); });
      await flush();
      expect(container.querySelector('[data-testid=setup-rate-limited]')?.textContent).toBe(`잠깐 사이에 너무 자주 시도했어요. ${time} 뒤에 다시 «시작»을 눌러 주세요.`);
      expect(startButton().disabled).toBe(false); // trying again is true
      expect(text()).not.toContain('잠시 뒤 다시 시도해 주세요');
      await act(async () => { root.unmount(); });
      root = createRoot(container);
    }
  });

  // a 401 here goes through fetchWithAuth's own session-expired flow (one refresh, then the global «다시 로그인» dialog) — the
  // app-wide answer for a dead session; this card is for the answers that flow does not take: 5xx and offline
  it('4429 ①: the new token could not be had (5xx · offline, each after one retry) → «설정을 마쳤어요» with [다시 불러오기] instead of a progress view it cannot read', async () => {
    const answers: [string, () => Response | Promise<Response>][] = [
      ['500', () => new Response('{"data":null,"error":{"code":"internal"}}', { status: 500 })],
      ['503', () => new Response('{"data":null,"error":{"code":"UPSTREAM_UNREACHABLE"}}', { status: 503 })],
      ['offline', () => Promise.reject(new TypeError('Failed to fetch'))],
    ];
    for (const [name, answer] of answers) {
      refreshNow = answer;
      stubNoOrg();
      await mountNoOrg(<DesktopSetup code={CODE} runtimes={['claude']} setupId="s-1" />);
      await act(async () => { startButton().click(); });
      await flush();
      expect(text(), name).toContain('설정을 마쳤어요');
      expect(text(), name).toContain('에이전트는 이 컴퓨터에서 시작돼요. 진행 상황을 보려면 이 페이지를 다시 불러와 주세요.');
      expect(text(), name).not.toContain('앱이 가져가기를 기다리는 중'); // not a progress it cannot read
      expect(calls.filter((c) => c.url.endsWith('/api/auth/refresh')).length, name).toBeGreaterThanOrEqual(2); // one retry
      expect([...container.querySelectorAll('button')].map((b) => b.textContent), name).toEqual(['다시 불러오기']);
      await act(async () => { root.unmount(); });
      root = createRoot(container);
    }
  });

  it('4429 ①: a first refresh that fails and a retry that works → the progress view as usual', async () => {
    let n = 0;
    refreshNow = () => (++n === 1 ? new Response('{}', { status: 503 }) : new Response('{}', { status: 200 }));
    stubNoOrg();
    await mountNoOrg(<DesktopSetup code={CODE} runtimes={['claude']} setupId="s-1" />);
    await act(async () => { startButton().click(); });
    await flush(); await flush();
    expect(text()).not.toContain('설정을 마쳤어요');
    expect(calls.filter((c) => c.url.endsWith('/api/auth/refresh')).length).toBe(3); // 503 · retry ok · the second renewal ok
    // the progress's first read is on the next task (setTimeout 0): wait for it as a condition
    await vi.waitFor(() => expect(calls.some((c) => c.url.includes('/api/desktop/setups/s-1'))).toBe(true));
  });

  it('4429 ①: [다시 불러오기] reloads to the progress of THIS setup (#progress=<setup id> — no code), and that page renews the token first', async () => {
    refreshNow = () => new Response('{}', { status: 503 });
    stubNoOrg();
    await mountNoOrg(<DesktopSetup code={CODE} runtimes={['claude']} setupId="s-1" />);
    await act(async () => { startButton().click(); });
    await flush();
    const order: string[] = []; let replaced = '';
    vi.stubGlobal('location', { ...window.location, pathname: '/desktop/setup', search: '', hash: '', reload: vi.fn(() => { order.push('reload'); }) } as unknown as Location);
    const replaceState = vi.spyOn(window.history, 'replaceState').mockImplementation((_s, _t, url) => { replaced = String(url); order.push('replace'); });
    await act(async () => { button('다시 불러오기')!.click(); });
    expect(order).toEqual(['replace', 'reload']);
    expect(replaced).toBe('/desktop/setup#progress=s-1');
    expect(replaced).not.toContain(CODE);
    replaceState.mockRestore();
  });

  it('4429 ①: the page opened at #progress=<setup id> renews the token, then shows that setup\'s progress — or the same card again if it still cannot', async () => {
    for (const [ok, expectCard] of [[true, false], [false, true]] as const) {
      refreshNow = () => (ok ? new Response('{}', { status: 200 }) : new Response('{}', { status: 503 }));
      stubNoOrg();
      window.location.hash = '#progress=s-9';
      await mountNoOrg(<DesktopSetupEntry />);
      await flush();
      // the component takes the fragment off the address once it has handled it — wait for THAT (a fixed number of flush ticks was enough on a quiet machine and failed 1 run of 10 under load)
      await vi.waitFor(() => expect(window.location.hash, 'taken off the address').toBe(''));
      expect(calls.some((c) => c.url.endsWith('/api/auth/refresh'))).toBe(true);
      expect(text().includes('설정을 마쳤어요'), `ok=${ok}`).toBe(expectCard);
      expect(text()).not.toContain('데스크톱 앱에서 열어 주세요'); // never the «open in the app» card for this address
      if (ok) await vi.waitFor(() => expect(calls.some((c) => c.url.includes('/api/desktop/setups/s-9'))).toBe(true));
      else expect(calls.some((c) => c.url.includes('/api/desktop/setups/s-9'))).toBe(false);
      await act(async () => { root.unmount(); });
      root = createRoot(container);
    }
    // the same when #progress arrives after the page is up (a same-document change — the path the app's reopen takes too)
    refreshNow = () => new Response('{}', { status: 200 });
    stubNoOrg();
    window.location.hash = '';
    await mountNoOrg(<DesktopSetupEntry />);
    await setHash('#progress=s-8');
    await flush();
    // the s-8 setup call only happens once THIS change was handled (a queued event of the loop above cannot satisfy it) — and the handler takes the fragment off the address before it reads it: wait for that call FIRST, then the address
    await vi.waitFor(() => expect(calls.some((c) => c.url.includes('/api/desktop/setups/s-8'))).toBe(true));
    await vi.waitFor(() => expect(window.location.hash, 'taken off the address').toBe('')); // state, not a tick count (the same race as above — this line was the one that failed)
    expect(text()).not.toContain('데스크톱 앱에서 열어 주세요');
  });

  it('with an organization the page never asks for invites and reads the usual list', async () => {
    stub(() => new Response('{}', { status: 200 }));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    expect(calls.map((c) => c.url)).not.toContain('/api/invites/mine');
    expect(calls.map((c) => c.url)).toContain('/api/desktop/recipes');
    expect(container.querySelector('[data-testid=setup-new-org]')).toBeNull();
  });
});

describe('[SID:4446] the recipe is one card with [바꾸기]; «시작» is the last row (Yuna b2d15f85 · PO 00:31Z)', () => {
  const recipeInputs = () => [...container.querySelectorAll('[role=radio][data-recipe-id]')] as HTMLElement[];
  /** what a label's default action clicks when the card's TEXT is pressed: the hidden native input beside the visible radio */
  const hiddenOf = (el: HTMLElement) => el.closest('label')!.querySelector('input[type=radio]') as HTMLInputElement;
  // a person's mouse click (detail 1) — `.click()` and the click an arrow key sends both have detail 0 (choose only, no fold)
  // a person's mouse click: a press (pointerdown) on it first, then the click (detail 1) — 4504 AC4: the fold follows a press
  const realClick = async (el: HTMLElement) => { await act(async () => {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true }));
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
  }); };
  const keyChoose = async (el: HTMLElement) => { await act(async () => { el.focus(); el.click(); }); }; // as ↑/↓ does
  const chosen = () => container.querySelector('[data-testid=setup-recipe-chosen]') as HTMLElement | null;
  /** a person's press on a card in the browser's order (not in act — see the AC4 real-browser test) */
  const label_press = async (label: HTMLElement) => {
    const input = label.querySelector('input[type=radio]') as HTMLInputElement;
    label.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
    label.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, detail: 1 }));
    label.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true })); // released on the card
    label.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, detail: 1 }));
    label.addEventListener('click', (e) => e.preventDefault(), { once: true, capture: true });
    label.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    await act(async () => { await Promise.resolve(); });
    if (input.isConnected) await act(async () => { input.click(); });
  };

  it('folded at first: only the chosen recipe, no list, a [바꾸기] on it', async () => {
    stub(() => new Response('{}'));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    expect(recipeInputs()).toHaveLength(0);
    expect(chosen()?.textContent).toContain('마케팅 루프');
    expect(chosen()?.textContent).not.toContain('조사 한 명');
    expect(chosen()?.querySelector('button')?.textContent).toBe('바꾸기');
  });

  it('[바꾸기] opens the list with the chosen one first; picking one folds it again with that one chosen', async () => {
    stub(() => new Response('{}'));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    await openRecipes();
    expect(recipeInputs().map((i) => i.dataset.recipeId)).toEqual(['rec-1', 'rec-2']);
    expect(chosen()?.textContent).toContain('마케팅 루프'); // the card and its [바꾸기] stay while the list is open (Qadir 4869)
    // …as one line: the name only, no description or roles (Yuna 03:53Z); the list below holds the full cards
    const card = chosen()!;
    expect(card.querySelectorAll('.text-xs')).toHaveLength(0);
    expect(card.className).not.toMatch(/border-primary/);
    expect(container.querySelector('[data-testid=setup-recipe-list] label')!.querySelectorAll('.text-xs').length).toBeGreaterThan(0);
    await realClick(recipeInputs()[1]);
    expect(recipeInputs()).toHaveLength(0);
    expect(chosen()?.textContent).toContain('조사 한 명');
    // opened again: the newly chosen one is now first
    await openRecipes();
    expect(recipeInputs().map((i) => i.dataset.recipeId)).toEqual(['rec-2', 'rec-1']);
    expect(isOn(recipeInputs()[0])).toBe(true);
  });

  it('keyboard focus follows the fold (Yuna 00:54Z): opening → the chosen radio · picking → back on [바꾸기] · aria-expanded', async () => {
    stub(() => new Response('{}'));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    const change = chosen()!.querySelector('button') as HTMLButtonElement;
    expect(change.getAttribute('aria-expanded')).toBe('false');
    expect(change.getAttribute('aria-controls')).toBe('setup-recipe-list');
    await openRecipes();
    expect(document.activeElement).toBe(recipeInputs().find(isOn));
    // the same button, now «expanded», and what it controls is there (Qadir 4869: it was false forever, pointing at nothing)
    expect(chosen()!.querySelector('button')).toBe(change);
    expect(change.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById(change.getAttribute('aria-controls')!)).toBe(container.querySelector('[data-testid=setup-recipe-list]'));
    await realClick(recipeInputs()[1]);
    expect(document.activeElement).toBe(change);
    expect(change.getAttribute('aria-expanded')).toBe('false');
    expect(document.getElementById('setup-recipe-list')).toBeNull();
  });

  it('[바꾸기] again folds the list without changing the choice; moving focus onto it from the list does not fold', async () => {
    stub(() => new Response('{}'));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    await openRecipes();
    const change = chosen()!.querySelector('button') as HTMLButtonElement;
    await act(async () => { change.focus(); }); // Shift+Tab from the radio lands here: still open
    expect(recipeInputs()).toHaveLength(2);
    expect(change.getAttribute('aria-expanded')).toBe('true');
    await act(async () => { change.click(); });
    expect(recipeInputs()).toHaveLength(0);
    expect(chosen()?.textContent).toContain('마케팅 루프');
    expect(document.activeElement).toBe(change);
  });

  it('Enter or Space on a radio focus reached without choosing it (a screen reader can) chooses that one, then folds', async () => {
    for (const key of [' ', 'Enter']) {
      stub(() => new Response('{}'));
      await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
      await openRecipes();
      const other = recipeInputs().find((i) => !isOn(i))!;
      await act(async () => { other.focus(); }); // focus only — not checked
      expect(isOn(other)).toBe(false);
      await act(async () => { other.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });
      expect(recipeInputs()).toHaveLength(0);
      expect(chosen()?.textContent, `key «${key}»`).toContain('조사 한 명');
      await act(async () => { root.unmount(); });
      root = createRoot(container);
    }
  });

  it('keys (Yuna 02:56Z): arrows only choose — the list stays open, in the order it opened with; Enter folds, focus on [바꾸기]', async () => {
    recipesNow = () => new Response(JSON.stringify({ recipes: [...RECIPES, { id: 'rec-3', key: 'org.third', name: '셋째 일', roles: [{ role: '조사', kind: 'agent', stages: ['r'] }] }] }), { status: 200 });
    stub(() => new Response('{}'));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    await openRecipes();
    const order = recipeInputs().map((i) => i.dataset.recipeId);
    await keyChoose(recipeInputs()[1]);
    await keyChoose(recipeInputs()[2]);
    expect(recipeInputs().map((i) => i.dataset.recipeId)).toEqual(order); // open still, and not re-sorted under the keyboard
    expect(recipeInputs().find(isOn)?.dataset.recipeId).toBe('rec-3');
    await act(async () => { container.querySelector('[data-testid=setup-recipe-list]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(recipeInputs()).toHaveLength(0);
    expect(chosen()?.textContent).toContain('셋째 일');
    expect(document.activeElement).toBe(chosen()!.querySelector('button'));
  });

  it('[SID:4831] real arrow keys after a press that never got its click: the press mark is cleared by the key, the list stays open and only the choice moves (a stale mark must not fold an arrow)', async () => {
    recipesNow = () => new Response(JSON.stringify({ recipes: [...RECIPES, { id: 'rec-3', key: 'org.third', name: '셋째 일', roles: [{ role: '조사', kind: 'agent', stages: ['r'] }] }] }), { status: 200 });
    stub(() => new Response('{}'));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    await openRecipes();
    const first = recipeInputs().find(isOn)!;
    await act(async () => { first.focus(); });
    // a press on a card (it sets the press mark) whose release/click has not come yet
    await act(async () => { recipeInputs()[1].closest('label')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true })); });
    expect(recipeInputs()).toHaveLength(3);
    // a REAL arrow key on the focused radio (not .click()): the part moves the choice with its own click
    const arrow = async (key: string) => { await act(async () => { (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); }); };
    await arrow('ArrowDown');
    expect(recipeInputs()).toHaveLength(3); // still open
    expect(recipeInputs().indexOf(recipeInputs().find(isOn)!)).toBe(1); // …and the choice moved one card
    await arrow('ArrowDown');
    expect(recipeInputs()).toHaveLength(3);
    expect(recipeInputs().indexOf(recipeInputs().find(isOn)!)).toBe(2);
    await arrow('ArrowUp');
    expect(recipeInputs()).toHaveLength(3);
    expect(recipeInputs().indexOf(recipeInputs().find(isOn)!)).toBe(1);
    hasFocus.mockRestore();
  });

  it('focus leaving the list folds it: to another control, focus stays there; to nowhere, back on [바꾸기]', async () => {
    stub(() => new Response('{}'));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    await openRecipes();
    const other = container.querySelector('select') as HTMLSelectElement;
    await act(async () => { other.focus(); });
    expect(recipeInputs()).toHaveLength(0);
    expect(document.activeElement).toBe(other);
    // to nowhere inside a focused window (a click on the page's background): back on [바꾸기]
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    await openRecipes();
    await act(async () => { (document.activeElement as HTMLElement).blur(); });
    expect(recipeInputs()).toHaveLength(0);
    expect(document.activeElement).toBe(chosen()!.querySelector('button'));
    // the window itself lost focus (another app): folds, but focus is not pulled anywhere (PO 03:41Z)
    hasFocus.mockReturnValue(false);
    await openRecipes();
    await act(async () => { (document.activeElement as HTMLElement).blur(); });
    expect(recipeInputs()).toHaveLength(0);
    expect(document.activeElement).toBe(document.body);
    hasFocus.mockRestore();
  });

  it('[SID:4504] AC4 a person\'s mouse click on another card chooses it — the press moving focus off the radio does not fold the list first', async () => {
    stub(() => new Response('{}'));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    await openRecipes();
    expect(document.activeElement).toBe(recipeInputs().find(isOn)); // opening put focus on the chosen radio
    const label = recipeInputs()[1].closest('label') as HTMLLabelElement; // the card's text, not its small radio
    // a browser's order for one press on the card: pointerdown · mousedown → focus leaves the radio for nothing (a label's text
    // is not focusable) → pointerup · mouseup → click (detail 1) on the label, which the label passes to its radio
    await act(async () => {
      label.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
      label.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, detail: 1 }));
      (document.activeElement as HTMLElement).blur();
    });
    await act(async () => {
      label.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true }));
      label.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, detail: 1 }));
      label.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    expect(recipeInputs()).toHaveLength(0); // folded by the click
    expect(chosen()?.textContent).toContain('조사 한 명'); // …with the card that was pressed
    expect(document.activeElement).toBe(chosen()!.querySelector('button'));
    hasFocus.mockRestore();
  });

  it('[SID:4504] AC4 real-browser order: a click on another card\'s text (the label) chooses that card — the fold waits for the choice (live 2026-10-03 02:18Z: the card text did not choose, the radio did)', async () => {
    stub(() => new Response('{}'));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    await openRecipes();
    const label = recipeInputs()[1].closest('label') as HTMLLabelElement;
    // A browser's order for a click on a label's text: its listeners (React's, at the root) → a microtask checkpoint (React
    // flushes a discrete update there — the list folds) → only then the label's default action (a click on its radio → change).
    // jsdom runs that default action inside dispatchEvent, before the test's microtasks — the order that kept 4918's test green
    // while the card did not choose in the app. So the default action is held back here and done after the checkpoint, as a
    // browser does: preventDefault on the label's click, await a microtask, then the radio's click.
    const input = hiddenOf(recipeInputs()[1]);
    label.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
    label.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, detail: 1 }));
    (document.activeElement as HTMLElement).blur();
    label.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true })); // released on the card
    label.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, detail: 1 }));
    label.addEventListener('click', (e) => e.preventDefault(), { once: true, capture: true });
    label.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    await act(async () => { await Promise.resolve(); }); // the checkpoint: whatever the label's click updated is painted now
    if (input.isConnected) await act(async () => { input.click(); }); // the default action — only if the radio is still there
    for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(chosen()?.textContent).toContain('조사 한 명'); // the card that was pressed
    expect(recipeInputs()).toHaveLength(0); // folded after the choice
    hasFocus.mockRestore();
  });

  it('[SID:4504] AC4 a click on the chosen card itself folds without changing; arrow keys still only choose', async () => {
    stub(() => new Response('{}'));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    await openRecipes();
    const mine = recipeInputs()[0].closest('label') as HTMLLabelElement; // the chosen one is first
    await label_press(mine);
    for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(recipeInputs()).toHaveLength(0);
    expect(chosen()?.textContent).toContain('마케팅 루프');
    await openRecipes();
    await keyChoose(recipeInputs()[1]); // an arrow key: chooses, stays open
    expect(recipeInputs()).toHaveLength(2);
  });

  // story 4553: in the flex card label the radio was stretched to the card's height (align-items: stretch), so the keyboard focus
  // ring drew a card-tall capsule around a small circle. Measured on the real compiled Tailwind cascade.
  it('[SID:4553] the recipe radio keeps its own size in the card (align-self start · no shrink) — its focus ring is a ring', async () => {
    stub(() => new Response('{}'));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    await openRecipes();
    const radio = recipeInputs()[0]!;
    const cascade = await loadTailwindCascade(container, { viewportWidth: 1440 });
    expect(cascade.unparsable()).toEqual([]);
    expect(cascade.winner(radio, 'align-self')).toMatch(/self-start/);
    expect(cascade.winner(radio, 'flex-shrink')).toMatch(/shrink-0/);
    expect(radio.closest('label')!.className).toMatch(/\bflex\b/); // still a flex row: what made the stretch possible
  });

  // story 4516 (live 2026-10-03 · Min ①b): in a browser a press that is not on a radio moves focus off it BEFORE the release (a
  // press between cards lands on the list, which takes no focus → body) — that blur is held for the press's click. When no
  // radio click follows, the release settles it: released inside the list (or cancelled) → focus back on the chosen radio, list
  // open, choice unchanged — and the next click outside / Tab folds it; released outside → folded at once.
  for (const [what, end, folds] of [
    ['released between cards (the list\'s gap)', (list: HTMLElement) => list.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true })), false],
    ['released on another card', (list: HTMLElement) => list.querySelectorAll('label')[0].dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true })), false],
    ['a cancelled press (a touch that became a scroll)', (list: HTMLElement) => list.querySelectorAll('label')[1].dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, cancelable: true })), false],
    ['released outside the list', () => document.body.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true })), true],
  ] as const) {
    it(`[SID:4516] ${what}, in the browser's order (the press's blur first): no radio click follows — ${folds ? 'folded at once' : 'focus back on the chosen radio, then the next blur folds'}; the choice unchanged`, async () => {
      stub(() => new Response('{}'));
      await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
      const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
      await openRecipes();
      const list = container.querySelector('[data-testid=setup-recipe-list]') as HTMLElement;
      const card = recipeInputs()[1].closest('label') as HTMLLabelElement;
      const target = what.startsWith('released between') ? list : card;
      await act(async () => {
        target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
        (document.activeElement as HTMLElement).blur(); // the press took focus off the radio (to body) — held, the press decides
      });
      expect(recipeInputs()).toHaveLength(2); // held while pressing
      const focusSpy = vi.spyOn(HTMLElement.prototype, 'focus');
      await act(async () => { end(list); });
      // focus comes back without scrolling (a cancelled touch was a scroll — never pulled back · PO 06:26Z)
      if (!folds) { expect(focusSpy).toHaveBeenCalledTimes(1); expect(focusSpy.mock.calls[0][0]).toEqual({ preventScroll: true }); } // (a fold moves focus to [바꾸기] — not this change's)
      focusSpy.mockRestore();
      if (folds) {
        expect(recipeInputs()).toHaveLength(0);
      } else {
        expect(recipeInputs()).toHaveLength(2);
        expect(document.activeElement).toBe(recipeInputs().find(isOn)); // back in the list
        await act(async () => { (document.activeElement as HTMLElement).blur(); }); // then a click outside · Tab
        expect(recipeInputs()).toHaveLength(0);
      }
      expect(chosen()?.textContent).toContain('마케팅 루프');
      hasFocus.mockRestore();
    });
  }

  it('[SID:4516] released on the card it was pressed on: the mark waits for that card\'s radio click (a blur in between does not fold)', async () => {
    stub(() => new Response('{}'));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    await openRecipes();
    const card = recipeInputs()[1].closest('label') as HTMLLabelElement;
    await act(async () => {
      card.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
      card.querySelector('span')!.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true })); // on its text
      (document.activeElement as HTMLElement).blur();
    });
    expect(recipeInputs()).toHaveLength(2); // still open: the click on the radio is coming
    await act(async () => { hiddenOf(recipeInputs()[1]).click(); });
    expect(recipeInputs()).toHaveLength(0);
    expect(chosen()?.textContent).toContain('조사 한 명');
    hasFocus.mockRestore();
  });

  it('one recipe only: its card, no [바꾸기]', async () => {
    recipesNow = () => new Response(JSON.stringify({ recipes: [RECIPES[1]] }), { status: 200 });
    stub(() => new Response('{}'));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    expect(chosen()?.textContent).toContain('조사 한 명');
    expect(chosen()?.querySelector('button')).toBeNull();
  });

  it('«시작» and its one line are the card\'s last row, stuck to the bottom of what scrolls; the tool note sits just above', async () => {
    stub(() => new Response('{}'));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    const row = container.querySelector('[data-testid=setup-start-row]') as HTMLElement;
    expect(row.parentElement?.lastElementChild).toBe(row);
    expect(row.className).toMatch(/\bsticky\b/);
    expect(row.className).toMatch(/\bbottom-0\b/);
    expect(row.className).toMatch(/\bbg-card\b/);
    expect(row.contains(startButton())).toBe(true);
    expect(row.previousElementSibling?.textContent).toContain('에이전트는 Sprintable 안의 일은 묻지 않고');
  });
});

// story 4452 (선생님 check A · PO 04:35Z) — setup 576b352b: Any (claude) and Lead (claude) connected their tools, Dev (codex) was
// refused at start. The page lumped Dev into «not connected» and, 30 s after a person's input, the «연결 안 됨 · 폴더 믿기 · IT»
// card took the whole progress over. Now Dev has its own block with the real reason; the steps stay; no takeover card.
describe('[SID:4452] an agent the shell could not start', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'] }); vi.setSystemTime(Date.parse('2026-10-01T04:20:00Z')); });
  afterEach(() => { vi.useRealTimers(); });
  const tick = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); }); };
  const ANY = 'aaaaaaaa-0000-4000-8000-000000000001'; const DEV = 'aaaaaaaa-0000-4000-8000-000000000002'; const LEAD = 'aaaaaaaa-0000-4000-8000-000000000003';
  const setup576 = (failed: unknown[] | undefined) => ({
    setup_id: SETUP_ID, device_name: 'jayui-MacBookPro', state: 'handed_over', recipe_name: '칸반 심플', work_item_id: 'w-1',
    members: [
      { stage: 'task_created', role: 'Any', member_id: ANY, kind: 'agent', runtime: 'claude' },
      { stage: 'in_progress', role: 'Dev', member_id: DEV, kind: 'agent', runtime: 'codex' },
      { stage: 'done_check', role: 'Lead', member_id: LEAD, kind: 'agent', runtime: 'claude' },
    ],
    signals: {
      tools_connected: [{ member_id: ANY, at: '2026-10-01T04:17:06Z' }, { member_id: LEAD, at: '2026-10-01T04:17:09Z' }],
      first_task_handed_at: null, first_result_at: null, workdir_fallback_at: null, blocked: null,
      first_screen_human_input_at: '2026-10-01T04:19:12Z', // 48 s ago — past the 30 s that showed the takeover card
      ...(failed ? { agents_start_failed: failed } : {}),
    },
  });
  const block = () => container.querySelector('[data-testid=setup-agent-start-failed]');

  it('Dev refused at start (its adapter would not prepare): its own block with the reason · no «연결 안 됨» card · the steps stay', async () => {
    statusNow = () => setup576([{ member_id: DEV, at: '2026-10-01T04:17:10Z', reason: 'start_refused', code: 'adapter_prepare_failed', runtime: 'codex', limit: null, first_member_id: null }]);
    stub(() => new Response('{}', { status: 200 }));
    await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />);
    await tick(0);
    expect(text()).not.toContain('연결되지 않았어요'); // ⑦ «not connected» — the card that covered everything
    expect(container.querySelector('ol')).not.toBeNull(); // the progress is still there
    expect(block()?.textContent).toContain('개발자 에이전트를 시작하지 못했어요'); // the role as the page names it (Dev → 개발자)
    expect(block()?.textContent).toContain('Codex가 시작되지 않았어요 — 터미널에서 Codex를 한 번 실행해 첫 화면을 확인한 뒤 다시 시도해 주세요');
    expect(block()?.textContent).toContain('창 아래 «이 컴퓨터의 에이전트»의 알림에서 [다시 시도]를 눌러 주세요');
    expect(block()?.querySelector('button')).toBeNull(); // starting is the app's
    // ① waits only on Dev, which did not start: a still ring, not a spinner
    expect((container.querySelectorAll('ol > li[data-state]')[0] as HTMLElement).dataset.paused).toBe('true');
  });

  it('each reason by the next thing to do: session cap with its n · first agent not ready names that role · unknown code → the general line', async () => {
    statusNow = () => setup576([
      { member_id: DEV, at: '2026-10-01T04:17:10Z', reason: 'start_refused', code: 'session_limit', runtime: 'codex', limit: 3, first_member_id: null },
      { member_id: LEAD, at: '2026-10-01T04:17:10Z', reason: 'first_not_ready', code: 'timeout', runtime: 'claude', limit: null, first_member_id: ANY },
    ]);
    // Lead counts as failed only while it has no tools connection — take its connection out for this case
    const s = statusNow() as ReturnType<typeof setup576>; s.signals.tools_connected = s.signals.tools_connected.filter((c) => c.member_id !== LEAD);
    statusNow = () => s;
    stub(() => new Response('{}', { status: 200 }));
    await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />);
    await tick(0);
    const rows = [...container.querySelectorAll('[data-testid=setup-agent-start-failed-row]')].map((r) => [(r as HTMLElement).dataset.line, r.textContent]);
    expect(rows.map((r) => r[0])).toEqual(['sessionLimit', 'firstNotReady']); // the flow's order
    expect(rows[0]![1]).toContain('동시에 열 수 있는 세션은 3개예요');
    expect(rows[1]![1]).toContain('누구나 에이전트가 아직 준비되지 않아 띄우지 않았어요'); // the agent it waited on, by its role (Any → 누구나)
  });

  it('a role already named «에이전트» (the «반복 실험» recipe) gets no second «에이전트» — in the title and in the first agent\'s name, particle by that name (Yuna v29)', async () => {
    const s = setup576([{ member_id: LEAD, at: '2026-10-01T04:17:10Z', reason: 'first_not_ready', code: 'timeout', runtime: 'claude', limit: null, first_member_id: ANY }]);
    s.members = s.members.map((m) => (m.member_id === ANY || m.member_id === LEAD ? { ...m, role: '에이전트' } : m));
    // Dev connected here: an agent started and still unconnected after 30 s shows ⑦ over everything (Yuna's side note · not this case)
    s.signals.tools_connected = [...s.signals.tools_connected.filter((c) => c.member_id !== LEAD), { member_id: DEV, at: '2026-10-01T04:17:08Z' }];
    statusNow = () => s;
    stub(() => new Response('{}', { status: 200 }));
    await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />);
    await tick(0);
    const row = container.querySelector('[data-testid=setup-agent-start-failed-row]')!.textContent ?? '';
    expect(row).not.toContain('에이전트 에이전트');
    expect(row).toContain('에이전트를 시작하지 못했어요');
    expect(row).toContain('에이전트가 아직 준비되지 않아 띄우지 않았어요 — 에이전트가 작업 폴더를 믿도록 답한 뒤 다시 시도해 주세요');
  });

  it('one refused at start + one started and not connected + one connected, 30 s after input: both blocks on one page · no covering card (Yuna v32 · PO 06:06Z)', async () => {
    const s = setup576([{ member_id: DEV, at: '2026-10-01T04:17:10Z', reason: 'start_refused', code: 'adapter_prepare_failed', runtime: 'codex', limit: null, first_member_id: null }]);
    s.signals.tools_connected = s.signals.tools_connected.filter((c) => c.member_id !== LEAD); // Lead (Claude Code) waits on folder trust
    statusNow = () => s;
    stub(() => new Response('{}', { status: 200 }));
    await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />);
    await tick(0);
    expect(container.querySelector('ol')).not.toBeNull(); // the steps stay (no card took the page)
    expect(block()?.textContent).toContain('개발자 에이전트를 시작하지 못했어요');
    const nc = container.querySelector('[data-testid=setup-agent-not-connected]');
    expect(nc?.textContent).toContain('리드 에이전트에 Sprintable이 아직 연결되지 않았어요'); // only the agent it is about (Lead → 리드)
    expect(nc?.textContent).toContain('Yes, I trust this folder'); // Lead is Claude Code: the trust sentence
    expect(nc?.querySelector('button')?.textContent).toBe('다시 확인');
    // order on the page: the steps → start failed → ⑦
    expect(block()!.compareDocumentPosition(nc!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('no start failure: ⑦ stays the card, as before', async () => {
    const s = setup576(undefined);
    s.signals.tools_connected = s.signals.tools_connected.filter((c) => c.member_id !== LEAD);
    statusNow = () => s;
    stub(() => new Response('{}', { status: 200 }));
    await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />);
    await tick(0);
    expect(container.querySelector('ol')).toBeNull();
    expect(container.querySelector('[data-testid=setup-agent-not-connected]')).toBeNull();
    expect(text()).toContain('에이전트에 Sprintable이 아직 연결되지 않았어요');
  });

  it('it connected after all (the report is cleared by the server · or a connection is seen): no block · the usual progress', async () => {
    statusNow = () => { const s = setup576([{ member_id: DEV, at: '2026-10-01T04:17:10Z', reason: 'start_refused', code: 'spawn_failed', runtime: 'codex', limit: null, first_member_id: null }]); s.signals.tools_connected.push({ member_id: DEV, at: '2026-10-01T04:19:30Z' }); return s; };
    stub(() => new Response('{}', { status: 200 }));
    await mount(<SetupProgressView setupId={SETUP_ID} recipeName="" />);
    await tick(0);
    expect(block()).toBeNull();
  });
});

// story 4492 AC3 (PO 09:23Z (가) · Mirko 회차4 09:21Z): the app reopened the setup page with a code whose setup was already
// started (after «오늘로 가기» · back to /desktop/setup) and the web drew the start form again. Now: asked first, the answer decides.
describe('[SID:4492] a code whose setup was already started opens its progress, not the form', () => {
  const startedStatus = () => ({ ...status('handed_over'), members: [{ stage: 'research', role: '조사', member_id: 'm1', kind: 'agent', runtime: 'claude' }] });
  /** fetch: GET /api/desktop/setups/{id} answers `setup()`; recipes as usual; everything else 404. */
  function stubSetup(setup: () => Promise<Response>) {
    calls = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.endsWith('/api/desktop/recipes')) return recipesNow();
      if (url.includes('/api/desktop/setups/')) return setup();
      return new Response('{}', { status: 404 });
    }));
  }
  const open = async () => {
    window.history.replaceState(null, '', `/desktop/setup#code=${CODE}&setup=${SETUP_ID}&runtimes=claude`);
    await mount(<DesktopSetupEntry />);
  };
  const confirms = () => calls.filter((c) => c.url.includes('/api/desktop/setup-codes/')).length;

  it('started (200): the progress, the address becomes #progress=<id> (a reload keeps it) · no form · no «시작» · nothing confirmed', async () => {
    stubSetup(async () => new Response(JSON.stringify(startedStatus()), { status: 200 }));
    await open();
    expect(text()).toContain('에이전트를 시작하고 있어요');
    expect(window.location.hash).toBe(`#progress=${SETUP_ID}`);
    expect(window.location.href).not.toContain(CODE);
    expect(text()).not.toContain('에이전트를 이 컴퓨터에서 시작해요');
    expect(startButton()).toBeUndefined();
    expect(confirms()).toBe(0);
  });

  it('not started (404 — not confirmed, or another account\'s): the form as before', async () => {
    stubSetup(async () => new Response(JSON.stringify({ detail: { code: 'setup_not_found' } }), { status: 404 }));
    await open();
    expect(text()).toContain('에이전트를 이 컴퓨터에서 시작해요');
    expect(startButton()).toBeDefined();
    expect(window.location.hash).toBe('');
  });

  it('the ask fails (offline · 5xx): the form (a «시작» there is the server\'s same-person replay — nothing new is made)', async () => {
    stubSetup(async () => { throw new TypeError('Failed to fetch'); });
    await open();
    expect(text()).toContain('에이전트를 이 컴퓨터에서 시작해요');
    await act(async () => { root.unmount(); }); root = createRoot(container);
    stubSetup(async () => new Response('{}', { status: 503 }));
    await open();
    expect(text()).toContain('에이전트를 이 컴퓨터에서 시작해요');
  });

  it('while asking: the loading card only — no form drawn first, no «시작» to press in between', async () => {
    let answer!: (r: Response) => void;
    stubSetup(() => new Promise<Response>((r) => { answer = r; }));
    await open();
    expect(container.querySelector('[aria-label="불러오는 중"], svg.animate-spin')).not.toBeNull();
    expect(startButton()).toBeUndefined();
    expect(text()).not.toContain('에이전트를 이 컴퓨터에서 시작해요');
    await act(async () => { answer(new Response('{}', { status: 404 })); });
    for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
    expect(startButton()).toBeDefined();
  });
});

// story 4496 (PO 09:32Z (가) · Mirko 회차5): an organization with no project (or a tab with no project) — «시작» was off with no
// reason and no project field. Now: no project in the organization → the setup makes the first one; one → that one; more → pick.
describe('[SID:4496] no project in the tab: the setup makes the first one, or uses / lets the person pick one', () => {
  const MADE = '99999999-8888-4777-8666-555555555555';
  let confirmAnswer: () => Response;
  function stubAll() {
    calls = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.endsWith('/api/desktop/recipes')) return recipesNow();
      if (url.endsWith('/api/desktop/setup-codes/confirm')) return confirmAnswer();
      if (url.endsWith('/api/auth/refresh') || url.endsWith('/api/current-project')) return new Response('{}', { status: 200 });
      if (url.includes('/api/desktop/setups/')) return new Response(JSON.stringify(statusNow()), { status: 200 });
      return new Response('{}', { status: 404 });
    }));
  }
  async function mountWith(projects: { projectId: string; projectName: string; orgId?: string }[]) {
    ctx.mockReturnValue({ projectId: undefined, currentProjectSlug: undefined, userName: '김지우', orgId: 'o-1',
      orgMemberships: [{ orgId: 'o-1', orgName: 'O', orgSlug: 'o', role: 'owner' }], projectMemberships: projects });
    await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><DesktopSetup code={CODE} runtimes={['claude']} setupId={SETUP_ID} /></NextIntlClientProvider>); });
    for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
  }
  const press = async () => { await act(async () => { startButton().click(); }); for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); }); };
  const confirmBodyOf = () => calls.find((c) => c.url.endsWith('/setup-codes/confirm'))?.body as Record<string, unknown> | undefined;

  it('no project in the organization: «새 프로젝트 «첫 프로젝트»도 함께 만들어요» · «시작» on · the body names the project (no id) · the made one becomes the tab\'s', async () => {
    confirmAnswer = () => new Response(JSON.stringify({ setup_id: SETUP_ID, members: [], work_item_id: 'w-1', project_id: MADE }), { status: 200 });
    stubAll();
    await mountWith([{ projectId: 'other-org-p', projectName: '남의 조직', orgId: 'o-2' }]); // another organization's project does not count
    expect(text()).toContain('새 프로젝트 «첫 프로젝트»도 함께 만들어요');
    expect(container.querySelector('[aria-label="새 프로젝트 이름 바꾸기"]')).not.toBeNull();
    expect(startButton().disabled).toBe(false);
    await press();
    const body = confirmBodyOf()!;
    expect(body.project_name).toBe('첫 프로젝트');
    expect('project_id' in body).toBe(false);
    expect((calls.find((c) => c.url.endsWith('/api/current-project'))?.body as { project_id: string }).project_id).toBe(MADE);
  });

  it('one project in the organization: no line · that project is used · nothing named', async () => {
    confirmAnswer = () => new Response(JSON.stringify({ setup_id: SETUP_ID, members: [], work_item_id: 'w-1', project_id: null }), { status: 200 });
    stubAll();
    await mountWith([{ projectId: 'p-only', projectName: '있는 프로젝트', orgId: 'o-1' }]);
    expect(container.querySelector('[data-testid=setup-first-project]')).toBeNull();
    expect(container.querySelector('[data-testid=setup-project-pick]')).toBeNull();
    await press();
    const body = confirmBodyOf()!;
    expect(body.project_id).toBe('p-only');
    expect('project_name' in body).toBe(false);
  });

  it('several projects: a project field · «시작» off with its reason in the count line\'s place until one is picked · the picked one is sent', async () => {
    confirmAnswer = () => new Response(JSON.stringify({ setup_id: SETUP_ID, members: [], work_item_id: 'w-1' }), { status: 200 });
    stubAll();
    await mountWith([{ projectId: 'p-a', projectName: 'A', orgId: 'o-1' }, { projectId: 'p-b', projectName: 'B', orgId: 'o-1' }]);
    const pick = container.querySelector('[data-testid=setup-project-pick] select') as HTMLSelectElement;
    expect(pick).not.toBeNull();
    expect(container.querySelector('[data-testid=setup-first-project]')).toBeNull();
    expect(startButton().disabled).toBe(true);
    expect(text()).toContain('위에서 시작할 프로젝트를 골라 주세요'); // why «시작» is off (Yuna 10:05Z ②)
    expect(text()).not.toContain('에이전트 2개를 이 컴퓨터에 만들고');
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
      set.call(pick, 'p-b'); pick.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(startButton().disabled).toBe(false);
    expect(text()).not.toContain('위에서 시작할 프로젝트를 골라 주세요'); // picked: the count line is back
    expect(text()).toContain('이 컴퓨터에 만들고');
    await press();
    expect(confirmBodyOf()!.project_id).toBe('p-b');
  });

  it('the organization\'s project limit: «이 조직은 프로젝트를 1개까지 만들 수 있어요 — …» (no plan named)', async () => {
    confirmAnswer = () => new Response(JSON.stringify({ error: { code: 'PLAN_LIMIT_EXCEEDED', resource: 'project', limit: 1 } }), { status: 402 });
    stubAll();
    await mountWith([]);
    await press();
    expect(text()).toContain('이 조직은 프로젝트를 1개까지 만들 수 있어요 — 더 만들려면 요금제를 업그레이드해 주세요.');
    expect(text()).not.toContain('무료 플랜');
  });
});

// story 4494 (PO 10:00Z (a) · Yuna 10:11Z): a runtime installed only below its floor is «too old», not «not found» (4494 AC1)
describe('[SID:4494] old= — the page says a runtime is too old, not missing', () => {
  const OLD_CODEX = { runtime: 'codex' as const, version: '0.153.4', min: '0.156.1' };

  it('ⓐ nothing usable, only a too-old Codex: the no-agent card\'s place says «버전이 낮아» · no install command to copy · «다시 찾기»', async () => {
    stub(() => new Response('{}'));
    await mount(<DesktopSetup code={CODE} runtimes={[]} old={[OLD_CODEX]} />);
    expect(text()).toContain('이 컴퓨터의 Codex 버전(0.153.4)이 낮아 쓸 수 없어요');
    expect(text()).toContain('0.156.1 이상으로 업데이트한 뒤 다시 찾아 주세요.');
    expect(text()).not.toContain('에이전트를 찾지 못했어요');
    expect(text()).not.toContain('install.sh');
    expect((container.querySelector(`a[href="${SETUP_APP_LINK}"]`) as HTMLAnchorElement).textContent).toBe('다시 찾기');
  });

  it('ⓐ two too old: one title and body per runtime', async () => {
    stub(() => new Response('{}'));
    await mount(<DesktopSetup code={CODE} runtimes={[]} old={[{ runtime: 'claude', version: '1.0.0', min: '2.0.0' }, OLD_CODEX]} />);
    expect([...container.querySelectorAll('[data-testid=setup-too-old] h1')].map((h) => h.textContent)).toEqual([
      '이 컴퓨터의 Claude Code 버전(1.0.0)이 낮아 쓸 수 없어요', '이 컴퓨터의 Codex 버전(0.153.4)이 낮아 쓸 수 없어요',
    ]);
  });

  it('ⓑ Claude Code found, Codex too old: the form · under «찾은 에이전트» why Codex is not offered', async () => {
    stub(() => new Response('{}'));
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} old={[OLD_CODEX]} />);
    expect(text()).toContain('에이전트를 이 컴퓨터에서 시작해요');
    expect(container.querySelector('[data-testid=setup-too-old-skipped]')?.textContent).toBe('Codex는 버전(0.153.4)이 낮아 쓰지 않아요 — 0.156.1 이상이 필요해요');
  });

  it('no old: the screens as before (① with the install commands · no skipped line)', async () => {
    stub(() => new Response('{}'));
    await mount(<DesktopSetup code={CODE} runtimes={[]} />);
    expect(text()).toContain('이 컴퓨터에서 에이전트를 찾지 못했어요');
    expect(text()).toContain('install.sh');
    await act(async () => { root.unmount(); }); root = createRoot(container);
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    expect(container.querySelector('[data-testid=setup-too-old-skipped]')).toBeNull();
  });

  it('a broken old= in the address is ignored: ① as before', async () => {
    stub(() => new Response('{}'));
    window.history.replaceState(null, '', `/desktop/setup#code=${CODE}&setup=s-9&runtimes=&old=codex:0.153.4`);
    await mount(<DesktopSetupEntry />);
    expect(text()).toContain('이 컴퓨터에서 에이전트를 찾지 못했어요');
    expect(container.querySelector('[data-testid=setup-too-old]')).toBeNull();
  });

  it('a good old= in the address reaches the page: ⓐ', async () => {
    stub(() => new Response('{}'));
    window.history.replaceState(null, '', `/desktop/setup#code=${CODE}&setup=s-9&runtimes=&old=codex:0.153.4:0.156.1`);
    await mount(<DesktopSetupEntry />);
    expect(text()).toContain('이 컴퓨터의 Codex 버전(0.153.4)이 낮아 쓸 수 없어요');
  });
});

describe('[SID:4670] «폰으로도 에이전트 다루기» — the tick above «시작» for the person who can switch the org\'s remote control', () => {
  const confirmOk = () => new Response(JSON.stringify({ setup_id: SETUP_ID, members: [], work_item_id: 'w-1' }), { status: 200 });
  const puts = () => calls.filter((c) => c.method === 'PUT' && /\/remote-control$/.test(c.url));
  const row = () => container.querySelector('[data-testid=setup-phone-control]');
  const flushAll = async () => { for (let i = 0; i < 10; i++) await act(async () => { await Promise.resolve(); }); };

  it('owner · switch off → the row is there and ticked; «시작» = the confirmation first, then ONE PUT for this session\'s org with {enabled:true}', async () => {
    remoteGet = remoteGetOf(REMOTE_OFF_OWNER);
    stub(confirmOk);
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} setupId={SETUP_ID} />);
    expect(isOn(row()!.querySelector('[role=checkbox]'))).toBe(true);
    calls = [];
    await act(async () => { startButton().click(); });
    await flushAll();
    const order = calls.filter((c) => !c.url.includes('/api/desktop/setups/')).map((c) => `${c.method ?? 'GET'} ${c.url}`);
    expect(order).toEqual(['POST /api/desktop/setup-codes/confirm', 'PUT /api/organizations/o-1/remote-control']);
    expect(puts()[0]!.body).toEqual({ enabled: true });
    expect(text()).toContain('에이전트를 시작하고 있어요');
  });

  it('unticked → «시작» sends the confirmation and NO switch call, by any road', async () => {
    remoteGet = remoteGetOf(REMOTE_OFF_OWNER);
    stub(confirmOk);
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} setupId={SETUP_ID} />);
    await act(async () => { (row()!.querySelector('[role=checkbox]') as HTMLElement).click(); });
    calls = [];
    await act(async () => { startButton().click(); });
    await flushAll();
    expect(calls.some((c) => c.url === '/api/desktop/setup-codes/confirm')).toBe(true);
    expect(puts()).toHaveLength(0);
  });

  it('the confirmation fails → no switch call (the PUT never rides ahead of it)', async () => {
    remoteGet = remoteGetOf(REMOTE_OFF_OWNER);
    stub(() => new Response(JSON.stringify({ error: { code: 'recipes_changed' } }), { status: 409 }));
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} setupId={SETUP_ID} />);
    calls = [];
    await act(async () => { startButton().click(); });
    await flushAll();
    expect(calls.some((c) => c.url === '/api/desktop/setup-codes/confirm')).toBe(true);
    expect(puts()).toHaveLength(0);
  });

  it('no row — and no PUT — when the switch is already on · the person cannot change it (an admin)', async () => {
    for (const get of [
      remoteGetOf({ enabled: true, can_change: true, enabled_at: 'x' }),
      remoteGetOf({ enabled: false, can_change: false, enabled_at: null }),
    ]) {
      remoteGet = get;
      stub(confirmOk);
      await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} setupId={SETUP_ID} />);
      expect(row()).toBeNull();
      calls = [];
      await act(async () => { startButton().click(); });
      await flushAll();
      expect(puts()).toHaveLength(0);
      act(() => root.unmount()); root = createRoot(container);
    }
  });

  // Yuna §M: a read that FAILED is no longer «no row» — the box is drawn, unticked (never flip a value that could not be read to «on»)
  it('the value could not be read (a final answer) → the box is drawn UNTICKED · «시작» sends no switch call · ticking it by hand sends the one PUT', async () => {
    remoteGet = () => new Response('{}', { status: 404 });
    stub(confirmOk);
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} setupId={SETUP_ID} />);
    expect(isOn(row()!.querySelector('[role=checkbox]'))).toBe(false);
    calls = [];
    await act(async () => { startButton().click(); });
    await flushAll();
    expect(puts()).toHaveLength(0);
    act(() => root.unmount()); root = createRoot(container);
    stub(confirmOk);
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} setupId={SETUP_ID} />);
    await act(async () => { (row()!.querySelector('[role=checkbox]') as HTMLElement).click(); });
    calls = [];
    await act(async () => { startButton().click(); });
    await flushAll();
    expect(puts()).toHaveLength(1);
  });

  it('Yuna §M shape: a bordered box with the phone icon, a semibold label, a size-5 tick — inside the sticky footer, just above «시작»', async () => {
    remoteGet = remoteGetOf(REMOTE_OFF_OWNER);
    stub(confirmOk);
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} setupId={SETUP_ID} />);
    const footer = container.querySelector('[data-testid=setup-start-row]')!;
    const box = footer.querySelector('[data-testid=setup-phone-control]') as HTMLElement;
    expect(box.className).toContain('rounded-md border p-3');
    expect(box.querySelector('svg[aria-hidden=true]')).not.toBeNull();
    expect(box.querySelector('label span')!.className).toContain('font-semibold');
    expect(box.querySelector('[data-slot="checkbox"]')!.className).toContain('size-5');
    const kids = [...footer.children];
    expect(kids.indexOf(box)).toBe(kids.indexOf(kids.find((k) => k.tagName === 'BUTTON')!) - 1); // right above [시작]
  });

  it('the switch call is refused: the setup still goes on to its progress (no error card)', async () => {
    remoteGet = remoteGetOf(REMOTE_OFF_OWNER);
    remotePut = () => new Response('{}', { status: 403 });
    stub(confirmOk);
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} setupId={SETUP_ID} />);
    await act(async () => { startButton().click(); });
    await flushAll();
    expect(puts()).toHaveLength(1);
    expect(text()).toContain('에이전트를 시작하고 있어요');
  });
});

describe('[SID:4717] the plan\'s agent room before «시작» (AC1) and one way of saying the limit (AC2)', () => {
  const withRoom = (room: object) => () => new Response(JSON.stringify({ recipes: RECIPES, agent_room: room }), { status: 200 });
  const confirms = () => calls.filter((c) => c.url.includes('/api/desktop/setup-codes/confirm'));

  it('room enough → «시작» on and the count line says how many more can be made', async () => {
    stub(() => new Response('{}', { status: 200 }));
    recipesNow = withRoom({ limit: 3, current: 0, available: 3, tier: 'free' });
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    expect(container.querySelector('[data-testid=setup-agent-room]')?.textContent).toBe(' · 지금 3개 더 만들 수 있어요');
    expect(startButton().disabled).toBe(false);
    expect(container.querySelector('[data-testid=setup-room-short]')).toBeNull();
  });

  it('room short → «시작» off before the press: how many, the free plan\'s limit, the ways — and no confirmation is sent', async () => {
    stub(() => new Response('{}', { status: 200 }));
    recipesNow = withRoom({ limit: 3, current: 2, available: 1, tier: 'free' });
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    const short = container.querySelector('[data-testid=setup-room-short]') as HTMLElement;
    expect(short.textContent).toContain('이 워크플로우는 새 에이전트 2개가 필요한데, 지금 1개만 더 만들 수 있어요. 무료 플랜은 에이전트를 3개까지 만들 수 있어요.');
    expect(startButton().disabled).toBe(true);
    await act(async () => { startButton().click(); });
    expect(confirms()).toHaveLength(0);
    expect(([...short.querySelectorAll('a')].find((a) => a.textContent === '에이전트 정리하기') as HTMLAnchorElement).getAttribute('href')).toContain('/organization/workforce');
    expect(short.textContent).not.toContain('요금제 업그레이드'); // billing closed in this build
    expect(container.querySelector('[data-testid=setup-room-use-existing]')).toBeNull(); // no agent of the org can take a row
  });

  it('no room at all → its own sentence, never «0개만 더»', async () => {
    stub(() => new Response('{}', { status: 200 }));
    recipesNow = withRoom({ limit: 3, current: 3, available: 0, tier: 'free' });
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    expect(text()).toContain('이 워크플로우는 새 에이전트 2개가 필요한데, 지금은 더 만들 수 없어요.');
    expect(text()).not.toContain('0개만');
    expect(startButton().disabled).toBe(true);
  });

  it('an agent the organization has takes a row → one new agent fits and «시작» comes back on', async () => {
    const DAN = 'a1111111-0000-4000-8000-000000000001';
    stub(() => new Response('{}', { status: 200 }));
    recipesNow = withRoom({ limit: 3, current: 2, available: 1, tier: 'free' });
    agentsNow = () => new Response(JSON.stringify({ agents: [{ id: DAN, name: '댄 어윈', runtime: 'claude', live_keys: 0, last_used_at: null, in_project: true }] }), { status: 200 });
    await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
    expect(container.querySelector('[data-testid=setup-room-use-existing]')?.textContent).toBe('역할 칸에서 «이미 있는 에이전트»를 고르면 새로 만들지 않아요.');
    expect(startButton().disabled).toBe(true);
    const sel = container.querySelector('select[aria-label^="조사"]') as HTMLSelectElement;
    await act(async () => { sel.value = `agent:${DAN}`; sel.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(container.querySelector('[data-testid=setup-room-short]')).toBeNull();
    expect(startButton().disabled).toBe(false);
    expect(container.querySelector('[data-testid=setup-agent-room]')?.textContent).toBe(' · 지금 1개 더 만들 수 있어요');
  });

  it('no limit holds (null) or a shape the page does not read → nothing said, nothing held', async () => {
    for (const room of [null, { limit: 3, current: 2, available: 5, tier: 'free' }, { limit: -1, current: 0, available: 0 }]) {
      stub(() => new Response('{}', { status: 200 }));
      recipesNow = withRoom(room as object);
      await mount(<DesktopSetup code={CODE} runtimes={['claude']} />);
      expect(container.querySelector('[data-testid=setup-agent-room]'), JSON.stringify(room)).toBeNull();
      expect(container.querySelector('[data-testid=setup-room-short]')).toBeNull();
      expect(startButton().disabled).toBe(false);
      await act(async () => { root.unmount(); }); root = createRoot(container);
    }
  });
});

describe('[SID:4831] 담당 선택 · 도구 입력칸 (바탕 부품)', () => {
  it('담당 선택(역할마다)은 바탕 Select이되 한 줄 안에서 글자 폭을 쓴다(부품의 w-full을 물려받지 않는다) · 폭 상한 유지', async () => {
    stub(() => new Response('{}', { status: 200 }));
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} />);
    const owner = container.querySelector('select[data-slot="select"][aria-label]') as HTMLSelectElement;
    expect(owner).not.toBeNull();
    const cls = owner.className.split(/\s+/);
    expect(cls).toContain('w-auto');
    expect(cls).not.toContain('w-full');
    expect(cls).toContain('max-w-[55%]');
    expect(cls).toContain('shrink-0');
  });

  it('도구 입력칸은 바탕 Input이고 제안 목록(datalist)에 이어지며, 이름을 쓰고 엔터하면 칩이 더해지고 칸이 비워진다', async () => {
    stub(() => new Response('{}', { status: 200 }));
    await mount(<DesktopSetup code={CODE} runtimes={['claude', 'codex']} />);
    const box = container.querySelector('[data-testid="agent-tools"]') as HTMLElement;
    expect(box).not.toBeNull();
    const input = box.querySelector('input[data-slot="input"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input.getAttribute('list')).toBe('agent-tool-suggestions');
    expect(document.getElementById('agent-tool-suggestions')).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'aws');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(input.value).toBe('aws');
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    expect(box.textContent).toContain('aws');
    expect(input.value).toBe('');
  });
});

// story 4832 (AC2 «막다른 곳 0», PO 11-04): the setup page inside the desktop app (the bridge is there) without setup values is not a guest — «데스크톱 앱에서 열어 주세요 · 앱 열기» would offer the
// app to the app. The window waits for the values (a sign-in return can add them to the same page a moment later), then goes on to the start screen. A browser keeps the card.
describe('[SID:4832] the setup page without setup values, inside the desktop app', () => {
  const bridge = { inApp: true, device: { name: 'Mac' }, runtimes: [], pickFolder: async () => null, startHere: async () => ({ ok: true }), setProjectFolder: async () => ({ ok: true }) };
  const inApp = (on: boolean) => { if (on) (window as unknown as { sprintableDesktop?: unknown }).sprintableDesktop = bridge; else delete (window as unknown as { sprintableDesktop?: unknown }).sprintableDesktop; };
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const loadingMark = () => container.querySelector('[aria-label="설정을 불러오고 있어요"]');
  beforeEach(() => { router.replace.mockReset(); vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
  afterEach(() => { inApp(false); vi.useRealTimers(); });

  it('no «앱 열기» card: the loading mark; after the wait the window goes on to the start screen (once)', async () => {
    stub(() => new Response('{}'));
    window.history.replaceState(null, '', '/desktop/setup');
    inApp(true);
    await mount(<DesktopSetupEntry />);
    expect(text()).not.toContain('데스크톱 앱에서 열어 주세요');
    expect([...container.querySelectorAll('a')].some((a) => a.textContent === '앱 열기')).toBe(false);
    expect(loadingMark()).not.toBeNull();
    await wait(IN_APP_SETUP_WAIT_MS - 1);
    expect(router.replace).not.toHaveBeenCalled();
    await wait(1);
    expect(router.replace).toHaveBeenCalledTimes(1);
    expect(String(router.replace.mock.calls[0]![0])).toMatch(/^\/org-briefing(\?|$)/); // the start screen (the flag-off «오늘») with the project
    await wait(IN_APP_SETUP_WAIT_MS * 3);
    expect(router.replace).toHaveBeenCalledTimes(1);
  });

  it('values that arrive within the wait (the app adds them to the same page) show the card and the move never happens', async () => {
    stub(() => new Response('{}'));
    window.history.replaceState(null, '', '/desktop/setup');
    inApp(true);
    await mount(<DesktopSetupEntry />);
    await wait(IN_APP_SETUP_WAIT_MS - 1000);
    // jsdom queues the `hashchange` event with a timer, which the fake clock holds back until it is advanced a tick
    await act(async () => { window.location.hash = `code=${CODE}&setup=s-1&runtimes=claude`; await vi.advanceTimersByTimeAsync(5); });
    for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
    expect(text()).toContain('에이전트를 이 컴퓨터에서 시작해요');
    await wait(IN_APP_SETUP_WAIT_MS * 2);
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('values in the address at the wait\'s last moment (their event not yet delivered) are not sent away', async () => {
    stub(() => new Response('{}'));
    window.history.replaceState(null, '', '/desktop/setup');
    inApp(true);
    await mount(<DesktopSetupEntry />);
    // the address carries the values, but no `hashchange` has reached the page (replaceState fires none)
    window.history.replaceState(null, '', `/desktop/setup#code=${CODE}&setup=s-1&runtimes=claude`);
    await wait(IN_APP_SETUP_WAIT_MS);
    expect(router.replace).not.toHaveBeenCalled();
    window.history.replaceState(null, '', '/desktop/setup');
  });

  it('a `#progress=` in the address at the wait\'s last moment is not sent away either', async () => {
    stub(() => new Response('{}'));
    window.history.replaceState(null, '', '/desktop/setup');
    inApp(true);
    await mount(<DesktopSetupEntry />);
    window.history.replaceState(null, '', '/desktop/setup#progress=s-1');
    await wait(IN_APP_SETUP_WAIT_MS);
    expect(router.replace).not.toHaveBeenCalled();
    window.history.replaceState(null, '', '/desktop/setup');
  });

  it('with the values already in the address: the card at once — no wait, no move', async () => {
    stub(() => new Response('{}'));
    window.history.replaceState(null, '', `/desktop/setup#code=${CODE}&setup=s-0&runtimes=claude`);
    inApp(true);
    await mount(<DesktopSetupEntry />);
    expect(text()).toContain('에이전트를 이 컴퓨터에서 시작해요');
    expect(loadingMark()).toBeNull();
    await wait(IN_APP_SETUP_WAIT_MS * 2);
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('a browser (no bridge) keeps «데스크톱 앱에서 열어 주세요» with «앱 열기» and never moves', async () => {
    stub(() => new Response('{}'));
    window.history.replaceState(null, '', '/desktop/setup');
    inApp(false);
    await mount(<DesktopSetupEntry />);
    expect(text()).toContain('데스크톱 앱에서 열어 주세요');
    expect([...container.querySelectorAll('a')].some((a) => a.textContent === '앱 열기')).toBe(true);
    await wait(IN_APP_SETUP_WAIT_MS * 2);
    expect(router.replace).not.toHaveBeenCalled();
  });
});
