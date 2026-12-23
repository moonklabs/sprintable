// @vitest-environment jsdom
// story #5215 — reading the room list again (the live stream came back · a poll · a window back to the front) keeps as many rooms as the person had loaded. It used to put the first 30 in
// their place: a second computer's stream is renewed about once a minute, so the rest of the list, and a channel in it, went away every minute under «no channel yet».
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import koMessages from '../../../messages/ko.json';
import { ChatListView, CHAT_PROJECT_FILTER_KEY } from './chat-list-view';

vi.mock('@/hooks/use-auto-refresh', () => ({ useAutoRefresh: () => {} }));
const given = vi.hoisted(() => ({ context: {} as Record<string, unknown>, sse: {} as { onReconnect?: () => void; onPoll?: () => Promise<boolean> } }));
vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => given.context }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), useSearchParams: () => new URLSearchParams('') }));
vi.mock('@/hooks/use-chat-sse', () => ({ useChatSse: (opts: typeof given.sse) => { given.sse = opts; return { connected: true, polling: false }; } }));
vi.mock('@/components/realtime-provider', () => ({ useSseMultiplexerContext: () => ({ isAlive: () => true, connected: true, subscribe: () => () => {}, subscribeMessage: () => () => {}, subscribeReconnect: () => () => {} }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** the server's list: `limit` (1–100, as conversations.py) rooms from `offset`; the LAST room is the project's channel */
let rooms: Array<Record<string, unknown>>;
let asked: Array<{ limit: number; offset: number; project: string | null; agents: boolean }>;
let answer: (ask: { limit: number; offset: number; agents: boolean }) => number | Promise<number>; // the status (200 = the rooms), now or when the test lets it come
const serve = (count: number, channel = true) => {
  rooms = Array.from({ length: count }, (_, i) => ({ id: `room-${i}`, type: 'group', title: `방 ${i}`, project_id: 'p1', participants: [], unread_count: 0, last_message: null, ...(channel && i === count - 1 ? { is_project_channel: true, project_name: '첫 프로젝트', title: '첫 프로젝트' } : {}) }));
};
const OK = () => 200;
const held = () => { let come: (status: number) => void = () => {}; const status = new Promise<number>((resolve) => { come = resolve; }); return { status, come: async (answered = 200) => { come(answered); await settle(); } }; };

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  asked = []; answer = OK; given.sse = {};
  given.context = { projectMemberships: [{ projectId: 'p1', projectName: 'P1' }, { projectId: 'p2', projectName: 'P2' }], role: 'member' };
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname !== '/api/conversations') return { ok: true, status: 200, json: async () => ({ data: [] }) };
    const ask = { limit: Number(url.searchParams.get('limit')), offset: Number(url.searchParams.get('offset')), project: url.searchParams.get('project_id'), agents: url.searchParams.get('include_agent_conversations') === 'true' };
    asked.push(ask);
    const status = ask.limit > 100 ? 422 : await answer(ask);
    return { ok: status === 200, status, json: async () => ({ data: rooms.slice(ask.offset, ask.offset + ask.limit).map((r) => (ask.agents ? { ...r, id: `agents-${String(r.id)}`, is_project_channel: false } : r)), total: rooms.length, limit: ask.limit, offset: ask.offset }) };
  }));
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.unstubAllGlobals(); window.sessionStorage.removeItem(CHAT_PROJECT_FILTER_KEY); });

const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
const open = async (projectId = 'p1') => {
  await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><ChatListView projectId={projectId} currentTeamMemberId="me-1" /></NextIntlClientProvider>); });
  await settle();
};
const button = (words: string) => [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(words));
const more = async () => { await act(async () => { button(koMessages.common.loadMore)!.click(); }); await settle(); };
const reconnect = async () => { await act(async () => { given.sse.onReconnect!(); }); await settle(); };
/** an administrator, on the agents' list → how many of its rooms are on the screen */
const openAgents = async () => {
  given.context = { ...given.context, role: 'admin', orgId: 'org-5215', orgMemberships: [{ orgId: 'org-5215', orgName: 'O', orgSlug: 'o', role: 'admin' }] };
  await open();
  await act(async () => { (at('chat-list-options') as HTMLElement).click(); });
  await settle();
  await act(async () => { ([...document.querySelectorAll('[data-testid="chat-list-tabs"] button')].find((b) => b.textContent?.includes('에이전트')) as HTMLElement).click(); });
  await settle();
  return () => container.querySelectorAll('[data-row-key*="agents-"]').length;
};
/** the same after more than 10 s (sooner, the list waits: list-refresh-gate.ts), and it did ask */
const reconnectLater = async (ms = 11_000) => { const now = Date.now(); const clock = vi.spyOn(Date, 'now').mockReturnValue(now + ms); asked = []; await reconnect(); clock.mockRestore(); expect(asked.length).toBeGreaterThan(0); };
/** «프로젝트로 걸러 보기» of the options → this project */
const pickProject = async (id: string) => {
  await act(async () => { (at('chat-list-options') as HTMLElement).click(); });
  await settle();
  const select = document.querySelector('[data-testid="project-filter"]') as HTMLSelectElement;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, id); select.dispatchEvent(new Event('change', { bubbles: true })); });
  await settle();
};
const shown = () => container.querySelectorAll('[data-row-key]').length;
const at = (id: string) => container.querySelector(`[data-testid="${id}"]`);

describe('the room list keeps its depth when it is read again (story #5215)', () => {
  it('42 rooms loaded with «더 보기» are 42 after the live stream comes back, the channel among them', async () => {
    serve(42);
    await open();
    expect(shown()).toBe(30);
    await more();
    expect(shown()).toBe(42);
    asked = [];
    await reconnect();
    expect(shown()).toBe(42);
    expect(at('chat-list-channels')?.textContent).toContain('첫 프로젝트');
    expect(at('chat-list-channels-empty')).toBeNull();
    expect(asked).toHaveLength(1); // one question, as before
  });

  it('a list nobody made longer is read again as it was: the first 30', async () => {
    serve(42);
    await open();
    asked = [];
    await reconnect();
    expect(asked.map((a) => [a.limit, a.offset])).toEqual([[30, 0]]);
    expect(shown()).toBe(30);
  });

  it('more than the server gives at once is asked for in parts, and is whole again', async () => {
    serve(130);
    await open();
    for (let i = 0; i < 4; i += 1) await more();
    expect(shown()).toBe(130);
    asked = [];
    await reconnect();
    expect(asked.map((a) => [a.limit, a.offset])).toEqual([[100, 0], [50, 100]]);
    expect(shown()).toBe(130);
  }, 30_000); // (130 rows drawn five times: over 5 s on a busy machine)

  it('when one of the parts fails the list stays as it was, and says nothing of a failure', async () => {
    serve(130);
    await open();
    for (let i = 0; i < 4; i += 1) await more();
    answer = ({ offset }) => (offset === 100 ? 503 : 200);
    let ok: boolean | undefined;
    await act(async () => { ok = await given.sse.onPoll!(); });
    await settle();
    expect(ok).toBe(false); // the poll still learns of it
    expect(shown()).toBe(130);
    expect(at('chat-list-load-error')).toBeNull();
  }, 30_000);

  it('the first look still says that it failed, and so does a list the person may no longer read', async () => {
    serve(42);
    answer = () => 503;
    await open();
    expect(at('chat-list-load-error')).not.toBeNull();
    answer = OK;
    await act(async () => { button(koMessages.common.retry)!.click(); });
    await settle();
    expect(shown()).toBe(30);
    answer = () => 403;
    await reconnect();
    expect(shown()).toBe(0);
    expect(at('chat-list-load-error')).not.toBeNull();
  });

  it('a «더 보기» that is still on its way when the list is read again is not lost', async () => {
    serve(42);
    await open();
    const late = held();
    answer = ({ offset }) => (offset === 30 ? late.status : 200);
    await more();
    expect(shown()).toBe(30);
    await reconnect();
    expect(shown()).toBe(42);
    await late.come(); // overtaken: it adds nothing
    expect(shown()).toBe(42);
  });

  it('a second reading that is still on its way when «더 보기» answers does not put the first 30 back', async () => {
    serve(42);
    await open();
    const late = held();
    answer = ({ offset }) => (offset === 0 ? late.status : 200);
    await reconnect();
    await more();
    expect(shown()).toBe(42);
    await late.come();
    expect(shown()).toBe(42);
  });

  it('a «더 보기» that fails after a second reading brought its rooms does not shorten the next reading', async () => {
    serve(42);
    await open();
    const [again, page] = [held(), held()];
    answer = ({ offset }) => (offset === 0 ? again.status : page.status);
    await reconnect();
    await more();
    answer = OK; // (the rest of the second reading)
    await again.come();
    expect(shown()).toBe(42);
    await page.come(503);
    expect(shown()).toBe(42);
    await reconnectLater();
    expect(shown()).toBe(42);
  });

  it('a room that moved between two pages is not shown twice', async () => {
    serve(42);
    await open();
    rooms.unshift({ ...rooms[0], id: 'room-new', title: '새 방' }); // room-29 is now the first of the second page too
    await more();
    const keys = [...container.querySelectorAll('[data-row-key]')].map((row) => row.getAttribute('data-row-key'));
    expect(new Set(keys).size).toBe(keys.length);
    expect(shown()).toBe(42);
  });

  it('the agents\' list keeps its depth too', async () => {
    serve(42);
    const agents = await openAgents();
    expect(agents()).toBe(30);
    await more();
    expect(agents()).toBe(42);
    asked = [];
    await reconnect();
    expect(asked.filter((a) => a.agents).map((a) => [a.limit, a.offset])).toEqual([[60, 0]]);
    expect(agents()).toBe(42);
  });

  it('the agents\' list: a second reading that is still on its way when «더 보기» answers does not put the first 30 back', async () => {
    serve(42);
    const agents = await openAgents();
    const late = held();
    answer = ({ offset, agents: theirs }) => (theirs && offset === 0 ? late.status : 200); // (only theirs: it is asked for once the person's own list has answered)
    await reconnect();
    await more();
    expect(agents()).toBe(42);
    await late.come();
    expect(agents()).toBe(42);
  });

  it('the agents\' list: a «더 보기» that fails after a second reading brought its rooms does not shorten the next reading', async () => {
    serve(42);
    const agents = await openAgents();
    const [again, page] = [held(), held()];
    answer = ({ offset, agents: theirs }) => (!theirs ? 200 : offset === 0 ? again.status : page.status);
    await reconnect();
    await more();
    answer = OK;
    await again.come();
    expect(agents()).toBe(42);
    await page.come(503);
    await reconnectLater();
    expect(agents()).toBe(42);
  });

  it('another project in the filter starts again at the first 30', async () => {
    serve(42);
    window.sessionStorage.setItem(CHAT_PROJECT_FILTER_KEY, 'p1');
    await open();
    await more();
    asked = [];
    await pickProject('p2');
    expect(asked.map((a) => [a.project, a.limit, a.offset])).toEqual([['p2', 30, 0]]);
  });
});

describe('a list that was read stays when a later reading fails (story #5215)', () => {
  /** what was asked since `asked` was emptied: [project, the agents' list or the person's own] */
  const questions = () => asked.map((a) => [a.project, a.agents ? 'agents' : 'own']);
  const rows = () => [...container.querySelectorAll('[data-row-key]')].map((row) => row.textContent ?? '').join('\n');

  it.each([['refused', () => 503], ['not answered at all', () => Promise.reject(new Error('no network'))]])('a reading that is %s leaves the rooms there, again and again; the next one that is answered brings the new list', async (_how, fails) => {
    serve(12);
    await open();
    answer = fails;
    asked = [];
    await reconnect();
    expect(questions()).toEqual([[null, 'own']]);
    expect(shown()).toBe(12);
    await reconnectLater();
    expect(shown()).toBe(12);
    expect(at('chat-list-load-error')).toBeNull();
    serve(5);
    rooms[0]!.title = '다시 이어진 뒤의 방';
    answer = OK;
    await reconnectLater(22_000);
    expect(shown()).toBe(5);
    expect(rows()).toContain('다시 이어진 뒤의 방');
  });

  it('the agents\' list stays too', async () => {
    serve(12);
    const agents = await openAgents();
    answer = () => 503;
    asked = [];
    await reconnect();
    expect(questions()).toContainEqual(['p1', 'agents']);
    expect(agents()).toBe(12);
    expect(at('chat-list-load-error')).toBeNull();
  });

  it('another project in the filter whose rooms cannot be read: the failure is said, and none of the rooms before stands there', async () => {
    serve(12);
    window.sessionStorage.setItem(CHAT_PROJECT_FILTER_KEY, 'p1');
    await open();
    expect(shown()).toBe(12);
    answer = () => 503;
    asked = [];
    await pickProject('p2');
    expect(questions()).toEqual([['p2', 'own']]);
    expect(shown()).toBe(0);
    expect(at('chat-list-load-error')).not.toBeNull();
  });

  it('another organization whose rooms cannot be read: the same', async () => {
    serve(12);
    given.context = { ...given.context, orgId: 'org-a' };
    await open();
    expect(shown()).toBe(12);
    answer = () => 503;
    given.context = { ...given.context, orgId: 'org-b' };
    asked = [];
    await open();
    expect(questions()).toEqual([[null, 'own']]); // (the organization is not in the question: the page's fetch adds it as a header)
    expect(shown()).toBe(0);
    expect(at('chat-list-load-error')).not.toBeNull();
  });

  it('the agents\' list of another project that cannot be read: the same', async () => {
    serve(12);
    const agents = await openAgents();
    expect(agents()).toBe(12);
    answer = ({ agents: theirs }) => (theirs ? 503 : 200);
    asked = [];
    await open('p2');
    expect(questions()).toEqual([['p2', 'agents']]);
    expect(agents()).toBe(0);
    expect(at('chat-list-load-error')).not.toBeNull();
  });
});

describe('«no channel yet» is only said when every room is here (story #5215)', () => {
  it('the first 30 hold no channel and more rooms are left: no sentence and no «0», then the channel comes with «더 보기»', async () => {
    serve(42);
    await open();
    expect(at('chat-list-channels-empty')).toBeNull();
    expect(at('chat-list-channels-count')).toBeNull();
    await more();
    expect(at('chat-list-channels-count')?.textContent).toBe('1');
  });

  it('every room is here and none is a channel: it is said', async () => {
    serve(12, false);
    await open();
    expect(at('chat-list-channels-empty')?.textContent).toBe(koMessages.chats.channelsEmpty);
    expect(at('chat-list-channels-count')?.textContent).toBe('0');
  });
});
