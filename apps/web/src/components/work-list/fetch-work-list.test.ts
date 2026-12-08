// @vitest-environment jsdom
//
// story #3844(카디르 QA 발견, PR#4268) — fetch-work-list.ts는 실사고 ②(team-members가
// 무-페이지네이션 소스인데 규약 A로 잘못 모델링해 데이터 0건에도 "전부 불러오지
// 못했어요" 배너가 항상 뜨던 결함)를 이 파일에서 고쳤는데 이 파일 자체엔 테스트가
// 0이었다 — 회귀를 아무도 못 잡는 상태.
// story #3857(AC2) — agent-runs는 FE 프록시(api/agent-runs/route.ts)가 BE X-Total-Count/
// X-Next-Cursor를 meta로 재발행하게 되어(AC1) team-members와 반대로 규약 A(fetchPage)
// 경로로 옮겨졌다 — #3844 당시의 "응답 길이===limit" 보수 휴리스틱(AGENT_RUNS_LIMIT)은
// 은퇴. 이 파일 목(mock)도 agent-runs를 regulationAEnvelope로 갱신하고, agent-runs
// hasMore가 partial에 실제로 반영되는지 잠그는 describe 블록을 추가한다.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchWithAuthMock } = vi.hoisted(() => ({ fetchWithAuthMock: vi.fn() }));
vi.mock('@/lib/db/client', () => ({ fetchWithAuth: fetchWithAuthMock }));

const { fetchWorkList } = await import('./fetch-work-list');

function jsonResponse(body: unknown): { ok: true; json: () => Promise<unknown> } {
  return { ok: true, json: async () => body };
}

// 규약 A 소스(goals/stories/tasks/agent-runs) — camelCase meta 필수. hasMore는 기본
// false로 고정해 이 헬퍼 자체가 partial에 기여하지 않게 한다(개별 테스트가 필요시 override).
function regulationAEnvelope(items: unknown[], hasMore = false) {
  return jsonResponse({ data: items, meta: { limit: 100, hasMore, nextCursor: hasMore ? 'cursor-1' : null } });
}

// 무-페이지네이션 소스(gates-inbox/team-members/visual-artifacts/hypotheses) — FE 프록시가
// 순수 배열만 돌려주고 meta는 항상 null(apiSuccess(data) 관례).
function plainArrayEnvelope(items: unknown[]) {
  return jsonResponse({ data: items, meta: null });
}

function mockFetchWorkListSources(overrides: { teamMembers?: unknown[]; agentRunsHasMore?: boolean } = {}) {
  fetchWithAuthMock.mockImplementation(async (url: string) => {
    if (url.includes('/api/goals')) return regulationAEnvelope([]);
    if (url.includes('/api/stories')) return regulationAEnvelope([]);
    if (url.includes('/api/tasks')) return regulationAEnvelope([]);
    if (url.includes('/api/agent-runs')) return regulationAEnvelope([], overrides.agentRunsHasMore ?? false);
    // story #4448 — GET /api/gates/inbox passes the backend's bare list through (gates/inbox/route.ts: proxyToFastapi): the real
    // answer is an array, not { data }
    if (url.includes('/api/gates/inbox')) return jsonResponse([]);
    if (url.includes('/api/team-members')) return plainArrayEnvelope(overrides.teamMembers ?? []);
    if (url.includes('/api/visual-artifacts')) return plainArrayEnvelope([]);
    if (url.includes('/api/hypotheses')) return plainArrayEnvelope([]);
    throw new Error(`mockFetchWorkListSources: 예상 밖 URL — ${url}`);
  });
}

beforeEach(() => {
  fetchWithAuthMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('fetchWorkList — team-members는 무-페이지네이션 소스라 partial에 기여하지 않는다(카디르 QA, PR#4268 실사고② 회귀가드)', () => {
  it('team-members가 데이터 0건이어도 partial=false(다른 소스도 전부 hasMore:false)', async () => {
    mockFetchWorkListSources({ teamMembers: [] });
    const { workList } = await fetchWorkList('proj-1');
    expect(workList.partial).toBe(false);
  });

  it('team-members가 데이터를 여럿 반환해도(meta 없이) partial=false — malformed로 새지 않는다', async () => {
    mockFetchWorkListSources({
      teamMembers: [
        { id: 'm1', type: 'human', name: '사람' },
        { id: 'm2', type: 'agent', name: '미르코' },
      ],
    });
    const { workList } = await fetchWorkList('proj-1');
    expect(workList.partial).toBe(false);
  });

  // ⭐되돌리면 RED — fetch-work-list.ts가 team-members를 fetchEnvelope 대신 규약 A
  // fetchPage로 읽게 되돌아가면, 이 목(mock)은 team-members에 meta:null을 주므로
  // parseCursorMeta가 malformed 판정(hasMore:null) → isPartial()이 true로 접어 아래
  // 단언이 깨진다. 이 목 응답 자체를 바꾸지 않고 fetch-work-list.ts 쪽 구현만 되돌려도
  // 잡히는 자리라는 게 이 테스트의 요점(다음 사람이 fetchPage로 오인해 바꾸는 재발 방지).
  it('team-members 응답에 meta가 없다는 사실 자체가 partial 오탐의 재발 지점이다', async () => {
    mockFetchWorkListSources({ teamMembers: [{ id: 'm1', type: 'human', name: '사람' }] });
    const { workList } = await fetchWorkList('proj-1');
    expect(workList.partial).toBe(false);
  });
});

describe('fetchWorkList — agent-runs hasMore가 partial에 반영된다(story #3857 AC2)', () => {
  it('agent-runs.meta.hasMore=true면 partial=true(다른 소스는 전부 hasMore:false)', async () => {
    mockFetchWorkListSources({ agentRunsHasMore: true });
    const { workList } = await fetchWorkList('proj-1');
    expect(workList.partial).toBe(true);
  });

  it('agent-runs.meta.hasMore=false·다른 소스도 전부 false면 partial=false', async () => {
    mockFetchWorkListSources({ agentRunsHasMore: false });
    const { workList } = await fetchWorkList('proj-1');
    expect(workList.partial).toBe(false);
  });
});


// story #4448 — the inbox was read as { data } from a bare array, so it was always empty: the work list never showed a row as
// «서명 대기 · 승인 대기 · 답 대기» (every row fell back to the task's own status). The mock answered { data: [] } and stayed green.
describe('fetchWorkList — the inbox answer is a bare array and drives the row states (#4448)', () => {
  it('⭐ each pending inbox item turns its row into the waiting state — signature · approval · answer', async () => {
    const story = (id: string) => ({ id, title: `스토리 ${id}`, epic_id: null, status: 'in-progress' });
    const task = (id: string, storyId: string) => ({ id, story_id: storyId, assignee_id: null, title: `일 ${id}`, status: 'in-progress' });
    fetchWithAuthMock.mockImplementation(async (url: string) => {
      if (url.includes('/api/goals')) return regulationAEnvelope([]);
      if (url.includes('/api/stories')) return regulationAEnvelope([story('s1'), story('s2'), story('s3')]);
      if (url.includes('/api/tasks')) return regulationAEnvelope([task('t1', 's1'), task('t2', 's2'), task('t3', 's3')]);
      if (url.includes('/api/agent-runs')) return regulationAEnvelope([]);
      if (url.includes('/api/gates/inbox')) {
        return jsonResponse([
          { source: 'gate', id: 'g1', work_item_id: 't1', work_item_type: 'task', status: 'pending', gate_type: 'external_publish', risk_grade: 'high' },
          { source: 'gate', id: 'g2', work_item_id: 't2', work_item_type: 'task', status: 'pending', gate_type: 'approval', risk_grade: 'low' },
          { source: 'hitl', id: 'h1', work_item_id: 's3', status: 'pending', title: '질문', prompt: '어느 쪽으로 할까요?' },
        ]);
      }
      if (url.includes('/api/team-members')) return plainArrayEnvelope([]);
      if (url.includes('/api/visual-artifacts')) return plainArrayEnvelope([]);
      if (url.includes('/api/hypotheses')) return plainArrayEnvelope([]);
      throw new Error(`unexpected URL ${url}`);
    });
    const { workList } = await fetchWorkList('proj-1');
    const rows = workList.groups.flatMap((goal) => goal.stories.flatMap((st) => st.rows));
    const stateOf = (taskId: string) => rows.find((r) => r.workItemId === taskId)?.state;
    expect(stateOf('t1')).toBe('awaiting_signature');
    expect(stateOf('t2')).toBe('awaiting_approval');
    expect(stateOf('t3')).toBe('awaiting_answer');
  });

  it('an inbox answer that is not an array (a shape outside the contract) is a failed read — never a silent empty inbox', async () => {
    mockFetchWorkListSources();
    const base = fetchWithAuthMock.getMockImplementation()!;
    fetchWithAuthMock.mockImplementation(async (url: string) => (url.includes('/api/gates/inbox') ? jsonResponse({ data: [] }) : base(url)));
    await expect(fetchWorkList('proj-1')).rejects.toThrow(/not an array/);
  });
});


// story 5157 (K2) — the work list draws id · title · epic · status of a story and nothing else; its list asks for rows only (the long text columns were ~65% of the body).
describe('fetchWorkList — the story list is asked for rows only (5157 K2)', () => {
  it('⭐ the /api/stories request carries slim=true — remove it and this goes RED', async () => {
    mockFetchWorkListSources();
    await fetchWorkList('proj-1');
    const storyUrls = fetchWithAuthMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/api/stories'));
    expect(storyUrls.length).toBe(1);
    expect(new URL(storyUrls[0]!, 'http://x').searchParams.get('slim')).toBe('true');
  });
});
