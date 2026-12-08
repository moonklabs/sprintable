// @vitest-environment jsdom
//
// story 5157 (K2) — the home model reads in-progress stories on EVERY screen (the shell mounts it) and uses id · title · status · assignees · updated_at · project_id of them.
// Its request asks for rows only: the long text columns were ~65% of that body (61 rows: 417 KB on the restored copy).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

// one stable object: a new one per call would change the provider's effect inputs on every render
const { mux } = vi.hoisted(() => ({ mux: { isAlive: () => true, subscribe: () => () => {}, subscribeMessage: () => () => {}, subscribeReconnect: () => () => {}, connected: true } }));
vi.mock('@/components/realtime-provider', () => ({ useSseMultiplexerContext: () => mux }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let calls: string[] = [];
const todayOf = () => ({ needs_me: [], needs_me_count: 0, agent_progress: [], completed_today: [], published_today: { count: 0, by_channel: [] }, usage: { platform: [], ad_spend: { m: 0 } } });
const ok = (data: unknown) => ({ ok: true, status: 200, json: async () => ({ data }) });

beforeEach(() => {
  calls = [];
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    calls.push(url);
    if (url === '/api/today') return ok(todayOf());
    if (url.startsWith('/api/notifications') || url.startsWith('/api/members') || url === '/api/agents/desktop-sessions') return ok([]);
    return ok([]);
  }));
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.unstubAllGlobals(); vi.resetModules(); });

describe('홈 모델 — 진행 중 스토리 읽기는 행만(story 5157 K2)', () => {
  it('⭐ /api/stories?status=in-progress 요청에 slim=true가 실린다 — 지우면 RED', async () => {
    const { HomeModelProvider } = await import('./home-model-provider');
    await act(async () => { root.render(<HomeModelProvider viewerMemberId={null} projectId="proj-1"><span /></HomeModelProvider>); });
    await act(async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); });
    const storyUrls = calls.filter((u) => u.startsWith('/api/stories'));
    expect(storyUrls.length).toBe(1);
    const q = new URL(storyUrls[0]!, 'http://x').searchParams;
    expect(q.get('status')).toBe('in-progress');
    expect(q.get('slim')).toBe('true');
  });
});
