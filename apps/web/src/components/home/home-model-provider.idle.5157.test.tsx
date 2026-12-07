// @vitest-environment jsdom
//
// story 5157 J — what the home asks of the server while nobody does anything (measured on dev: 31 requests a minute from one open home). Each of the three is pinned so that undoing it fails:
//   J1 an «agent session changed» event reads the agent states ALONE (one request) — it used to re-read all five reads of the home, one of them the 45-query snapshot;
//   J2 the unread notifications are read without the backend COUNT (`count=false`) — the home counts the rows it read;
//   J3 a window nobody can see does not tick; coming back to it reads once.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const { muxState } = vi.hoisted(() => {
  const state = { alive: true, handlers: {} as Record<string, Array<(data: string) => void>>, mux: null as unknown };
  state.mux = {
    isAlive: () => state.alive,
    subscribe: (name: string, h: (data: string) => void) => {
      (state.handlers[name] ??= []).push(h);
      return () => { state.handlers[name] = (state.handlers[name] ?? []).filter((x) => x !== h); };
    },
    subscribeMessage: () => () => {}, subscribeReconnect: () => () => {}, connected: true,
  };
  return { muxState: state };
});
vi.mock('@/components/realtime-provider', () => ({ useSseMultiplexerContext: () => muxState.mux }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let calls: string[] = [];
let visibility: 'visible' | 'hidden' = 'visible';
let sessions: unknown[] = [];

const todayOf = () => ({ needs_me: [], needs_me_count: 0, agent_progress: [], completed_today: [], published_today: { count: 0, by_channel: [] }, usage: { platform: [], ad_spend: { m: 0 } } });
const ok = (data: unknown) => ({ ok: true, status: 200, json: async () => ({ data }) });
const waitRow = () => ({ agent_id: 'a1', agent_name: '에이전트', conversation_id: null, conversation_project_id: null, bound_setup_id: null, bound_device_name: null, setup_id: 's1', device_name: '맥',
  state: 'working', activity: 'working', state_at: '2026-11-14T05:00:00Z', limit: null, first_screen: { ask: 'trust' }, device_is_mine: true });

beforeEach(() => {
  vi.useFakeTimers();
  muxState.alive = true; muxState.handlers = {}; calls = []; visibility = 'visible'; sessions = [];
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    calls.push(url);
    if (url === '/api/today') return ok(todayOf());
    if (url === '/api/agents/desktop-sessions') return ok(sessions);
    if (url.startsWith('/api/notifications')) return ok([]);
    return ok(null);
  }));
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); vi.resetModules();
  delete (document as unknown as { visibilityState?: unknown }).visibilityState;
});

async function flush() { await act(async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); }); }
async function mount() {
  const { HomeModelProvider, useHomeModel } = await import('./home-model-provider');
  function Probe() { const { model } = useHomeModel(); return <span data-testid="badge">{model ? String(model.badge) : 'none'}</span>; }
  await act(async () => { root.render(<HomeModelProvider viewerMemberId={null} projectId={undefined}><Probe /></HomeModelProvider>); });
  await flush();
}
const badge = () => container.querySelector('[data-testid="badge"]')?.textContent;
const emit = async (name: string, data = '{}') => { await act(async () => { for (const h of muxState.handlers[name] ?? []) h(data); }); };
const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); await flush(); };
const count = (pred: (u: string) => boolean) => calls.filter(pred).length;

describe('홈 모델 — 가만히 있을 때 서버에 묻는 양(story 5157 J)', () => {
  it('⭐J2 홈 열기: 알림 읽기는 count=false로 가고 백엔드 개수 길(/api/notifications/count)은 0번이다 — 파라미터를 지우면 RED', async () => {
    await mount();
    const notif = calls.filter((u) => u.startsWith('/api/notifications'));
    expect(notif.length).toBeGreaterThan(0);
    for (const u of notif) expect(new URL(u, 'http://x').searchParams.get('count')).toBe('false');
    expect(count((u) => u.startsWith('/api/notifications/count'))).toBe(0);
  });

  it('⭐J1 에이전트 세션 이벤트 하나 → 요청 1개(desktop-sessions)뿐 — 스냅샷 · 알림 · 스토리 · 멤버는 다시 읽지 않고, 터미널 기다림은 배지에 든다', async () => {
    const { HOME_EVENT_COALESCE_MS } = await import('./home-model-provider');
    await mount();
    expect(badge()).toBe('0');
    calls = [];
    sessions = [waitRow()];
    await emit('desktop.session_changed');
    await advance(HOME_EVENT_COALESCE_MS);
    expect(calls).toEqual(['/api/agents/desktop-sessions']);
    expect(badge()).toBe('1');
    // and when it goes away the badge goes with it — still one request
    calls = []; sessions = [];
    await emit('desktop.session_changed');
    await advance(HOME_EVENT_COALESCE_MS);
    expect(calls).toEqual(['/api/agents/desktop-sessions']);
    expect(badge()).toBe('0');
  });

  it('J1 한꺼번에 온 세션 이벤트는 한 번만 읽는다', async () => {
    const { HOME_EVENT_COALESCE_MS } = await import('./home-model-provider');
    await mount(); calls = [];
    await emit('desktop.session_changed'); await emit('desktop.session_changed'); await emit('desktop.session_changed');
    await advance(HOME_EVENT_COALESCE_MS);
    expect(count((u) => u === '/api/agents/desktop-sessions')).toBe(1);
  });

  it('J1 세션 이벤트 직후(300ms 안) 알림이 오면 «전체 읽기»가 이긴다 — 알림의 읽기가 세션 읽기에 먹히지 않는다', async () => {
    const { HOME_EVENT_COALESCE_MS, HOME_NOTICE_MIN_INTERVAL_MS } = await import('./home-model-provider');
    await mount();
    await advance(HOME_NOTICE_MIN_INTERVAL_MS); // the notice throttle counts from the last read's start
    calls = [];
    await emit('desktop.session_changed');
    await emit('dispatched', '{}');
    await advance(HOME_EVENT_COALESCE_MS);
    expect(count((u) => u === '/api/today')).toBe(1);
  });

  it('J1 아직 한 번도 못 읽었으면(읽을 모델이 없으면) 세션 이벤트는 전체 읽기로 떨어진다', async () => {
    const { HOME_EVENT_COALESCE_MS } = await import('./home-model-provider');
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => { calls.push(url); if (url === '/api/today') await gate; return url === '/api/today' ? ok(todayOf()) : url === '/api/agents/desktop-sessions' ? ok([]) : ok([]); }));
    await mount(); // the first read is held at /api/today: no model yet
    calls = [];
    await emit('desktop.session_changed');
    await advance(HOME_EVENT_COALESCE_MS);
    expect(count((u) => u === '/api/today')).toBe(1); // a full read, not a lone sessions read onto nothing
    release(); await flush();
  });

  it('⭐J1 세션만 읽기가 돌고 있어도 60초 틱은 전체 읽기를 시작한다(세션만 읽기가 «읽는 중» 표시를 쥐면 RED) — 스냅샷 · 알림 · 스토리가 다음 틱까지 묵지 않게', async () => {
    const { HOME_EVENT_COALESCE_MS, HOME_POLL_MS } = await import('./home-model-provider');
    await mount();
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push(url);
      if (url === '/api/agents/desktop-sessions') { await gate; return ok(sessions); }
      if (url === '/api/today') return ok(todayOf());
      return ok([]);
    }));
    await advance(HOME_POLL_MS - HOME_EVENT_COALESCE_MS - 1_000); // the next tick is ~1 s away
    calls = [];
    await emit('desktop.session_changed');
    await advance(HOME_EVENT_COALESCE_MS); // the lone read starts and is held
    expect(calls).toEqual(['/api/agents/desktop-sessions']);
    await advance(2_000); // the tick falls on the held read
    expect(count((u) => u === '/api/today')).toBe(1);
    release(); await flush();
  });

  it('⭐J3 보이지 않는 창: 60초 틱이 돌아도 요청 0 — 틱의 «보이나» 검사를 지우면 RED', async () => {
    const { HOME_POLL_MS } = await import('./home-model-provider');
    await mount();
    visibility = 'hidden'; calls = [];
    await advance(HOME_POLL_MS * 5);
    expect(calls).toEqual([]);
  });

  it('J3 보이게 되면 한 번 다시 읽는다(기존 «돌아옴» 규칙) · 보이는 창은 60초마다 읽는다', async () => {
    const { HOME_POLL_MS } = await import('./home-model-provider');
    await mount();
    visibility = 'hidden'; await advance(HOME_POLL_MS * 3); calls = [];
    visibility = 'visible';
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await flush();
    expect(count((u) => u === '/api/today')).toBe(1);
    calls = [];
    await advance(HOME_POLL_MS);
    expect(count((u) => u === '/api/today')).toBe(1); // a visible window still gets its 60-second read (nothing else carries the progress · the stories)
  });
});
