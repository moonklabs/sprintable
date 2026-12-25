// @vitest-environment jsdom
//
// story 5245 (PO 12-25) — the room's «who is working» line says WHAT the agent does now, from the word the server put on that room's line (GET /working and the `conversation.working` event alike).
// Harness as chat-view.5046-delivery.test.tsx. Red when: a word of the closed list does not draw its line · a word outside the list draws anything (a tool name must never reach the screen) · no word changes the old line ·
// the next event does not change the line · a line that ends stays · several agents show a word · the web's list drifts from the server's · a message file lacks a key.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/chats/thread-1' }));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }));
const { useDashboardContextMock } = vi.hoisted(() => ({ useDashboardContextMock: vi.fn() }));
vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => useDashboardContextMock() }));

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  listeners: Record<string, Array<(e: { data: string }) => void>> = {};
  onopen: (() => void) | null = null; onerror: (() => void) | null = null; onmessage: ((e: { data: string }) => void) | null = null;
  readyState = 1;
  constructor(public url: string) { FakeEventSource.instances.push(this); }
  addEventListener(type: string, cb: (e: { data: string }) => void) { (this.listeners[type] ??= []).push(cb); }
  emit(type: string, data: unknown) { for (const cb of this.listeners[type] ?? []) cb({ data: JSON.stringify(data) }); }
  close() { /* noop */ }
}

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const A1 = 'a1111111-1111-4111-8111-111111111111';
const TARGETS = [{ agentId: A1, agentName: '미르코', runtimeType: 'claude-code' }];
const PARTICIPANTS = [{ member_id: 'me-1', name: '안나', type: 'human' }, { member_id: A1, name: '미르코', type: 'agent', runtime_type: 'claude-code' }];

type Call = { url: string; method: string; body?: Record<string, unknown> };
let calls: Call[];
let listAnswer: () => Record<string, unknown>[];
let sentAnswer: Record<string, unknown>;

/** `hostRun`: what the server's /working says per working agent — `true`/`false` (a host runs it or not), `'absent'` = an old server that has no `host_run` */
let hostRunNow: boolean | 'absent' = true;
/** a read of GET /working that is held on its way (a late answer) until the gate opens */
let workingGate: Promise<void> | null = null;
/** the next reads of GET /working fail (an error answer) while this is true */
let workingFails = false;
let membersAnswer: Array<Record<string, unknown>> = []; // what the @-picker's member list answers
function stubFetch(working = true, hostRun: boolean | 'absent' = true) {
  hostRunNow = hostRun;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    if (method === 'POST' && url.endsWith('/messages')) return { ok: true, status: 201, json: async () => sentAnswer };
    if (url.includes('/messages?')) return { ok: true, json: async () => ({ data: listAnswer(), meta: { next_cursor: null, has_more: false } }) };
    if (url.startsWith('/api/members')) return { ok: true, json: async () => ({ data: membersAnswer }) };
    if (url.endsWith('/working')) { const asOf = hostRunNow; if (workingGate) await workingGate; if (workingFails) return { ok: false, status: 500, json: async () => ({}) }; return { ok: true, json: async () => ({ data: working ? [{ member_id: A1, ...(asOf === 'absent' ? {} : { host_run: asOf }) }] : [] }) }; }
    return { ok: true, json: async () => ({ data: [] }) };
  }));
}

beforeEach(() => {
  calls = []; membersAnswer = []; listAnswer = () => []; sentAnswer = { data: {} }; workingGate = null; workingFails = false;
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } });
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} });
  useDashboardContextMock.mockReturnValue({ currentTeamMemberId: 'me-1', projectMemberships: [], orgMemberships: [], currentMemberType: 'human' });
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.unstubAllGlobals(); vi.resetModules(); vi.useRealTimers(); });

async function mount(threadId = 'thread-1', participants: typeof PARTICIPANTS | Array<Record<string, unknown>> = PARTICIPANTS) {
  // the provider comes from the SAME module graph as the view (`vi.resetModules()` after each test gives the view fresh modules; a provider imported once at the top would be a different context — the view would never hear the stream in the second test on)
  const { RealtimeProvider } = await import('@/components/realtime-provider');
  const { ChatView } = await import('./chat-view');
  const { ChatRailProvider } = await import('../../app/(authenticated)/chats/chat-rail-context');
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
        <RealtimeProvider currentTeamMemberId="me-1">
          <ChatRailProvider>
            <ChatView threadId={threadId} currentTeamMemberId="me-1" commandTargets={[...TARGETS]} participants={participants as typeof PARTICIPANTS} />
          </ChatRailProvider>
        </RealtimeProvider>
      </NextIntlClientProvider>,
    );
  });
  await settle();
}
async function settle() { for (let i = 0; i < 6; i += 1) await act(async () => { await Promise.resolve(); }); }

const emitRows = (rows: Array<Record<string, unknown>>) => { for (const es of FakeEventSource.instances) es.emit('conversation.working', { conversation_id: 'thread-1', working: rows.map((r) => ({ state: 'working', host_run: true, ...r })) }); };
const typingLine = () => container.querySelector('[aria-live="polite"]')?.textContent ?? null;

const LINES: Record<string, string> = {
  read: '미르코 님이 읽는 중', edit: '미르코 님이 고치는 중', run: '미르코 님이 명령 돌리는 중', search: '미르코 님이 찾는 중', web: '미르코 님이 웹 보는 중',
  think: '미르코 님이 생각 중', write: '미르코 님이 답 쓰는 중', ask: '미르코 님이 답을 기다리는 중', tool: '미르코 님이 도구 쓰는 중',
};

describe('story 5245 — what the working agent does now', () => {
  it.each(Object.entries(LINES))('the word «%s» draws its own line', async (word, line) => {
    stubFetch(false);
    await mount();
    await act(async () => { emitRows([{ member_id: A1, doing: word }]); });
    expect(typingLine()).toBe(line);
  });

  it('no word → the line as it always was', async () => {
    stubFetch(false);
    await mount();
    await act(async () => { emitRows([{ member_id: A1 }]); });
    expect(typingLine()).toBe('미르코 님이 입력 중');
  });

  it.each(['Bash', 'mcp__sprintable__send', 'Read', 'READ', '', 7, null, { word: 'read' }, ['read']])('a word that is not on the list (%j) draws nothing of it', async (bad) => {
    stubFetch(false);
    await mount();
    await act(async () => { emitRows([{ member_id: A1, doing: bad }]); });
    expect(typingLine()).toBe('미르코 님이 입력 중');
    expect(container.textContent).not.toMatch(/Bash|mcp__|READ/);
  });

  it('the next event changes the line, the one with no rows takes it away', async () => {
    stubFetch(false);
    await mount();
    await act(async () => { emitRows([{ member_id: A1, doing: 'read' }]); });
    expect(typingLine()).toBe(LINES.read);
    await act(async () => { emitRows([{ member_id: A1, doing: 'run' }]); });
    expect(typingLine()).toBe(LINES.run);
    await act(async () => { emitRows([]); });
    expect(typingLine()).toBeNull();
  });

  it('the first read (GET /working) carries the word too', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ url, method });
      if (url.includes('/messages?')) return { ok: true, json: async () => ({ data: [], meta: { next_cursor: null, has_more: false } }) };
      if (url.endsWith('/working')) return { ok: true, json: async () => ({ data: [{ member_id: A1, state: 'working', host_run: true, doing: 'search' }] }) };
      return { ok: true, json: async () => ({ data: [] }) };
    }));
    await mount();
    expect(typingLine()).toBe(LINES.search);
  });

  it('several agents: the line says how many, never a word', async () => {
    const A2 = 'a2222222-2222-4222-8222-222222222222';
    TARGETS.push({ agentId: A2, agentName: '디디', runtimeType: 'codex' });
    try {
      stubFetch(false);
      await mount('thread-1', [...PARTICIPANTS, { member_id: A2, name: '디디', type: 'agent', runtime_type: 'codex' }]);
      await act(async () => { emitRows([{ member_id: A1, doing: 'read' }, { member_id: A2, doing: 'run' }]); });
      expect(typingLine()).toBe('미르코 외 1명 입력 중');
    } finally { TARGETS.pop(); }
  });
});

describe('the lists hold together', () => {
  it('the web\'s closed list is the server\'s (model · migration · report)', async () => {
    const { DOING_WORDS } = await import('./chat-view');
    const model = fs.readFileSync(path.resolve(__dirname, '../../../../../backend/app/models/desktop_relay.py'), 'utf8');
    const words = /SESSION_DOING_WORDS = \(([^)]*)\)/.exec(model)?.[1]?.split(',').map((w) => w.trim().replace(/"/g, '')).filter(Boolean);
    expect([...DOING_WORDS]).toEqual(words);
  });

  it('both message files carry a line for every word and no other doing key', () => {
    const en = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../messages/en.json'), 'utf8')).chats as Record<string, string>;
    const ko = koMessages.chats as unknown as Record<string, string>;
    const want = ['doingRead', 'doingEdit', 'doingRun', 'doingSearch', 'doingWeb', 'doingThink', 'doingWrite', 'doingAsk', 'doingTool'];
    for (const m of [ko, en]) {
      expect(Object.keys(m).filter((k) => k.startsWith('doing')).sort()).toEqual([...want].sort());
      for (const k of want) expect(m[k]).toContain('{name}');
    }
  });
});
