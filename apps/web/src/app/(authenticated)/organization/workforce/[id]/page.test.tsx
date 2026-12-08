// @vitest-environment jsdom
//
// story #3519(§16-7 2부, PO 確定 2026-09-05) — fetchOrgContext의 projectRes/meRes 둘 다
// 부수(ok?채움:방치)인데 catch가 어디에도 없어, 하나가 네트워크단 reject하면 나머지도
// 조용히 못 채워지던 결함의 회귀가드. 전체 기능 스위트가 아니라 이 격리 하나만 좁게 검증.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../../../../messages/ko.json';

// story 4912 (A2) — the head now sets the top bar title; the top bar itself is not under test here
vi.mock('@/components/nav/top-bar-slot', () => ({ TopBarSlot: () => null }));

// story #3519 harness gotcha — useRouter가 매 렌더 새 객체를 반환하면 fetchAgent의
// useCallback identity가 매번 바뀌어 로드 useEffect가 무한 재실행된다(story 4889 前 fetchAgent가
// [id, router] 의존이었다 — 지금은 [id]뿐). router mock은 그래도 안정 참조로 고정해 둔다.
const { routerReplaceMock, routerPushMock, routerMock, paramId } = vi.hoisted(() => {
  const routerReplaceMock = vi.fn();
  const routerPushMock = vi.fn();
  const paramId = { current: 'agent-1' };
  return { paramId, routerReplaceMock, routerPushMock, routerMock: { replace: routerReplaceMock, push: routerPushMock } };
});
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: paramId.current }),
  useRouter: () => routerMock,
}));

// story 4912 (A2): the stub keeps the props the page passes it, so a test can play the manager's «keys read» callback
const { managerProps } = vi.hoisted(() => ({ managerProps: { current: null as null | { onKeysRead?: (n: number) => void } } }));
vi.mock('@/components/agents/agent-runs-list', () => ({ AgentRunsList: ({ agentId }: { agentId?: string }) => <div data-testid="stub-agent-runs-list" data-agent-id={agentId} /> }));
vi.mock('@/components/agents/agent-api-key-manager', () => ({
  AgentApiKeyManager: (props: { onKeysRead?: (n: number) => void }) => { managerProps.current = props; return <div data-testid="stub-agent-api-key-manager" />; },
}));
vi.mock('@/components/agents/agent-connection-settings-section', () => ({
  AgentConnectionSettingsSection: () => <div data-testid="stub-agent-connection-settings-section" />,
}));
vi.mock('@/components/agents/messaging-policy-section', () => ({
  MessagingPolicySection: () => <div data-testid="stub-messaging-policy-section" />,
}));
vi.mock('@/components/shared/avatar-edit-card', () => ({
  AvatarEditCard: () => <div data-testid="stub-avatar-edit-card" />,
}));
vi.mock('@/components/agents/member-notification-preferences-summary', () => ({ MemberNotificationPreferencesSummary: () => null }));
// story #3519 — projects prop 확인용. 실제 렌더 대신 개수만 텍스트로 노출한다.
// story #3994 CHANGES-2 — canEdit prop도 같이 노출(시스템 발행 상세에서 false로
// 좁혀지는지 이 스텁의 DOM으로 검증).
vi.mock('@/components/settings/agent-project-access-section', () => ({
  AgentProjectAccessSection: ({ projects, canEdit }: { projects: { id: string; name: string }[]; canEdit: boolean }) => (
    <div data-testid="project-access-projects-count" data-can-edit={String(canEdit)}>{projects.length}</div>
  ),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function wrap(node: React.ReactNode) {
  return <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">{node}</NextIntlClientProvider>;
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  routerReplaceMock.mockReset();
  routerPushMock.mockReset();
  paramId.current = 'agent-1';
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  vi.unstubAllGlobals();
  vi.resetModules();
});

const AGENT = {
  id: 'agent-1', name: '에이전트1', type: 'agent', role: 'member', project_id: 'proj-1',
  is_active: true, webhook_url: null, created_by: 'human-1', fakechat_port: null, runtime_type: 'claude-code',
};

function stubFetch(opts: { meReject?: boolean; agent?: typeof AGENT } = {}) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (typeof url !== 'string') return { ok: false, json: async () => null };
    if (url === '/api/team-members/agent-1') return { ok: true, json: async () => ({ data: opts.agent ?? AGENT }) };
    if (url.startsWith('/api/agents/') && url.endsWith('/api-key')) return { ok: true, json: async () => ({ data: [] }) };
    if (url === '/api/projects') return { ok: true, json: async () => ({ data: [{ id: 'p1', name: '프로젝트 A' }, { id: 'p2', name: '프로젝트 B' }] }) };
    if (url === '/api/me') {
      if (opts.meReject) throw new Error('network down');
      return { ok: true, json: async () => ({ data: { user_id: 'u1', role: 'admin' } }) };
    }
    if (url.startsWith('/api/webhooks/config')) return { ok: true, json: async () => ({ data: [] }) };
    return { ok: false, json: async () => null };
  }));
}

async function mount() {
  const { default: AgentDetailPage } = await import('./page');
  await act(async () => { root.render(wrap(<AgentDetailPage />)); });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
}

describe('AgentDetailPage — fetchOrgContext 격리(story #3519)', () => {
  it('/api/me가 네트워크 reject해도 /api/projects(주)는 그대로 채워진다', async () => {
    stubFetch({ meReject: true });
    await mount();
    expect(container.querySelector('[data-testid="project-access-projects-count"]')?.textContent).toBe('2');
  });
});

// story #4129 AC3 — 워크포스 상세도 목록과 같은 1줄(agent-management-tab.tsx의
// formatAgentRuntimeLine 공유)·배지를 보인다.
describe('AgentDetailPage — story #4129 런타임 신원 1줄 + 재기동 배지', () => {
  function stubFetchWithAgent(extra: Record<string, unknown>) {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (typeof url !== 'string') return { ok: false, json: async () => null };
      if (url === '/api/team-members/agent-1') return { ok: true, json: async () => ({ data: { ...AGENT, ...extra } }) };
      if (url.startsWith('/api/agents/') && url.endsWith('/api-key')) return { ok: true, json: async () => ({ data: [] }) };
      if (url === '/api/projects') return { ok: true, json: async () => ({ data: [] }) };
      if (url === '/api/me') return { ok: true, json: async () => ({ data: { user_id: 'u1', role: 'admin' } }) };
      if (url.startsWith('/api/webhooks/config')) return { ok: true, json: async () => ({ data: [] }) };
      return { ok: false, json: async () => null };
    }));
  }

  it('client_version·session_started_at이 있으면 런타임 1줄을 보인다', async () => {
    stubFetchWithAgent({ client_version: '2.1.0', session_started_at: new Date().toISOString() });
    await mount();
    expect(container.textContent).toContain('런타임 v2.1.0');
  });

  it('needs_restart=true면 «다시 시작 필요» 배지를 보인다', async () => {
    stubFetchWithAgent({ client_version: '2.1.0', needs_restart: true });
    await mount();
    expect(container.textContent).toContain('다시 시작 필요');
  });

  it('needs_restart=false/null이면 배지를 보이지 않는다', async () => {
    stubFetchWithAgent({ client_version: '2.1.0', needs_restart: null });
    await mount();
    expect(container.textContent).not.toContain('다시 시작 필요');
  });

  it('런타임 신원 데이터가 전부 없으면(마이그레이션 전 응답 등) 줄 자체를 숨긴다 — placeholder 없음', async () => {
    stubFetchWithAgent({});
    await mount();
    expect(container.textContent).not.toContain('런타임 v');
    expect(container.textContent).not.toContain('세션 시작');
  });
});

// story #3994 CHANGES-1(페드루 PO 판정 2026-09-17) — 이 상세 화면이 에이전트 종류
// 구분 없이 AgentApiKeyManager(키 발급)를 그려, 「시스템 발행」에도 키를 발급할 수
// 있는 모양이었다(발급된 키로 고객 에이전트가 그 이름을 사칭해 메시지를 보낼 수
// 있는 실 문제). 목록과 같은 중립 설명 1줄로 대체.
describe('AgentDetailPage — 시스템 발행 키 관리 숨김(story #3994 CHANGES-1)', () => {
  it('⭐일반 에이전트(claude-code) — 편집 가능한 것 전부 그대로 뜬다(회귀 0)', async () => {
    stubFetch({ agent: { ...AGENT, runtime_type: 'claude-code' } });
    await mount();
    expect(container.querySelector('[data-testid="stub-agent-api-key-manager"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="stub-agent-connection-settings-section"]')).not.toBeNull();
    // story 4912 (A2): the photo card opens from the avatar (a dialog) — the avatar is the door, the card is behind it
    expect(container.querySelector('[data-testid="agent-avatar-open"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="stub-messaging-policy-section"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="project-access-projects-count"]')?.getAttribute('data-can-edit')).toBe('true');
    // story 4912 (A2): activate / deactivate is an item of the head's «⋯» menu now
    expect(container.querySelector('[data-testid="agent-detail-actions"]')).not.toBeNull();
    // 「저장」 버튼 2개(런타임+webhook) — 시스템 발행이면 런타임 쪽은 읽기전용 분기라
    // 통째로 안 그려져 1개(webhook)만 남는다(아래 짝 테스트와 대칭 비교).
    expect([...container.querySelectorAll('button')].filter((b) => b.textContent === '저장').length).toBe(2);
    const webhookSwitch = container.querySelector('[role="switch"]');
    expect(webhookSwitch?.hasAttribute('data-disabled')).toBe(false);
    expect(container.querySelector('[data-testid="agent-detail-system-publisher-notice"]')).toBeNull();
    // story #3994 CHANGES-3(유나 재앵커 적발) — Fakechat(SSE) 인라인 섹션은 일반
    // 에이전트에겐 그대로 뜬다(회귀 0).
    expect(container.textContent).toContain('실시간 연결');
    // story #3994 CHANGES-4(페드루 PO C3/C4) — 런타임 카드·알림 채널 카드·알림
    // 설정 요약 카드도 일반 에이전트에겐 그대로 뜬다(회귀 0).
    expect(container.textContent).toContain('런타임 타입');
    expect(container.textContent).toContain('알림 채널');
    expect(container.textContent).toContain('알림 수신 설정 요약');
  });

  // story #3994 CHANGES-2(페드루 PO 판정 2026-09-17) — 유나 전수+PO 코드대조 결과
  // 「시스템 발행」에 손댈 수 있는 자리가 키 발급·연결 설정 말고도 더 있었다(런타임
  // 재저장·활성화 토글·아바타·webhook·메시지 정책·프로젝트 접근). canEdit을 한
  // 곳에서 좁혀 전부 읽기 전용으로.
  it('⭐「시스템 발행」— 편집 가능한 것 0(런타임 저장·활성 토글·아바타·webhook·메시지정책·프로젝트접근·키관리·연결설정·실시간연결·런타임카드·알림채널·알림요약)', async () => {
    stubFetch({ agent: { ...AGENT, name: '시스템 발행', runtime_type: 'system-publisher' } });
    await mount();
    expect(container.querySelector('[data-testid="stub-agent-api-key-manager"]')).toBeNull();
    expect(container.querySelector('[data-testid="stub-agent-connection-settings-section"]')).toBeNull();
    expect(container.querySelector('[data-testid="stub-avatar-edit-card"]')).toBeNull();
    expect(container.querySelector('[data-testid="stub-messaging-policy-section"]')).toBeNull();
    expect(container.querySelector('[data-testid="project-access-projects-count"]')?.getAttribute('data-can-edit')).toBe('false');
    expect([...container.querySelectorAll('button')].some((b) => b.textContent === '비활성화' || b.textContent === '활성화')).toBe(false);
    // story #3994 CHANGES-4(페드루 PO C4) — 알림 채널 카드 자체가 미렌더되어 그 안의
    // webhook 「저장」 버튼·Switch도 함께 사라진다(런타임 카드도 C3로 미렌더 — 저장
    // 버튼 0개, 웹훅 switch 자체가 DOM에 없음).
    expect([...container.querySelectorAll('button')].filter((b) => b.textContent === '저장').length).toBe(0);
    expect(container.querySelector('[role="switch"]')).toBeNull();
    const notice = container.querySelector('[data-testid="agent-detail-system-publisher-notice"]');
    expect(notice?.textContent).toBe('Sprintable이 자동으로 남기는 알림·기록의 보낸 이예요 — 따로 연결하지 않아도 돼요.');
    // story #3994 CHANGES-3(유나 재앵커 적발) — Fakechat(SSE) 인라인 섹션 미렌더
    // (연결 지시 + amber 거짓 경고 제거, 9번째 차단 자리).
    expect(container.textContent).not.toContain('실시간 연결');
    // story #3994 CHANGES-4(페드루 PO C3/C4) — 런타임 카드(거짓 red unsupported 배지)·
    // 알림 채널·알림 설정 요약 카드(거짓 webhookAdminOnly 사유) 미렌더.
    expect(container.textContent).not.toContain('런타임 타입');
    expect(container.textContent).not.toContain('알림 채널');
    expect(container.textContent).not.toContain('알림 수신 설정 요약');
  });
});

// story #4231 2차 · 까디르 QA(d5b64e7dc) — flat 링크 `?p=`를 싣느라 로드 효과가 프로젝트 전환마다 다시 돌면 안 된다(재fetch 0) ·
// 실패 시 되돌리는 주소는 그 순간의 목표 프로젝트를 싣는다(요청 전에 읽어 둔 옛 값 아님).
describe('AgentDetailPage — 프로젝트 전환과 flat 링크(story #4231)', () => {
  it('⭐프로젝트 전환(전환 대기 목표 변경)에도 에이전트를 다시 받지 않는다(fetch 횟수 불변)', async () => {
    stubFetch();
    await mount();
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const agentCalls = () => fetchMock.mock.calls.filter(([u]) => u === '/api/team-members/agent-1').length;
    const before = agentCalls();
    expect(before).toBeGreaterThan(0);
    const { setPendingProjectTarget } = await import('@/lib/pending-project-switch');
    await act(async () => { setPendingProjectTarget('proj-B'); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(agentCalls()).toBe(before);
    await act(async () => { setPendingProjectTarget(null); });
  });

  it('⭐조회 실패 «목록으로» — 눌린 그 순간의 목표 프로젝트를 싣는다(story 4889: 자동 되돌리기는 없어졌고 같은 규칙이 단추로 옮겨 감)', async () => {
    let resolveAgent!: (v: unknown) => void;
    stubFetch();
    const base = globalThis.fetch as unknown as (u: string) => Promise<unknown>;
    vi.stubGlobal('fetch', vi.fn((url: string) => (url === '/api/team-members/agent-1'
      ? new Promise((r) => { resolveAgent = r; })
      : base(url))));
    await mount();
    const { setPendingProjectTarget } = await import('@/lib/pending-project-switch');
    await act(async () => { setPendingProjectTarget('proj-B'); });
    await act(async () => { resolveAgent({ ok: false, status: 500, json: async () => null }); await Promise.resolve(); await Promise.resolve(); });
    expect(routerReplaceMock).not.toHaveBeenCalled(); // no silent bounce
    const back = [...container.querySelectorAll('button')].find((b) => b.textContent === '목록으로')!;
    await act(async () => { back.click(); });
    expect(routerPushMock).toHaveBeenCalledWith('/organization/workforce?tab=manage&p=proj-B');
    await act(async () => { setPendingProjectTarget(null); });
  });
});

// story 4889 (AC3 §5 #6) — the agent detail used to bounce to the list WITHOUT A WORD when the read failed, and `if (!agent) return null` could draw a blank page.
// Now the failure is said on the screen with a way out. Reverting either goes red.
describe('AgentDetailPage — 불러오기 실패는 말한다(story 4889 · §5 #6)', () => {
  function stubAgentReply(reply: () => unknown) {
    stubFetch();
    const base = globalThis.fetch as unknown as (u: string) => Promise<unknown>;
    vi.stubGlobal('fetch', vi.fn((url: string) => (url === '/api/team-members/agent-1' ? Promise.resolve(reply()) : base(url))));
  }
  const err = () => container.querySelector('[data-testid="agent-detail-load-error"]');
  const btn = (label: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === label);

  it('⭐404 → «에이전트를 찾을 수 없어요» + [목록으로] — 다시 시도는 없다 · 조용한 되돌리기(router.replace) 없음 · 빈 화면 아님', async () => {
    stubAgentReply(() => ({ ok: false, status: 404, json: async () => null }));
    await mount();
    expect(routerReplaceMock).not.toHaveBeenCalled();
    expect(err()?.getAttribute('data-kind')).toBe('notfound');
    expect(container.textContent).toContain('에이전트를 찾을 수 없어요');
    expect(btn('목록으로')).toBeTruthy();
    expect(btn('다시 시도')).toBeUndefined();
  });

  it('⭐서버 오류(500) → «에이전트를 불러오지 못했어요» + [다시 시도] [목록으로] — [다시 시도]를 누르면 다시 받아 화면이 선다', async () => {
    let ok = false;
    stubAgentReply(() => (ok ? { ok: true, json: async () => ({ data: AGENT }) } : { ok: false, status: 500, json: async () => null }));
    await mount();
    expect(routerReplaceMock).not.toHaveBeenCalled();
    expect(err()?.getAttribute('data-kind')).toBe('failed');
    expect(container.textContent).toContain('에이전트를 불러오지 못했어요');
    expect(btn('다시 시도')).toBeTruthy();
    expect(btn('목록으로')).toBeTruthy();
    ok = true;
    await act(async () => { btn('다시 시도')!.click(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(err()).toBeNull();
    expect(container.textContent).toContain('에이전트1');
  });

  it('⭐네트워크가 끊겨 읽기가 던져도(reject) 같은 «불러오지 못했어요» 상태 — 빈 화면 · 처리 안 된 거절 아님', async () => {
    stubFetch();
    const base = globalThis.fetch as unknown as (u: string) => Promise<unknown>;
    vi.stubGlobal('fetch', vi.fn((url: string) => (url === '/api/team-members/agent-1' ? Promise.reject(new Error('network down')) : base(url))));
    await mount();
    expect(err()?.getAttribute('data-kind')).toBe('failed');
    expect(btn('다시 시도')).toBeTruthy();
  });

  it('읽기가 성공하면 오류 상태는 없다(회귀 0)', async () => {
    stubFetch();
    await mount();
    expect(err()).toBeNull();
    expect(container.textContent).toContain('에이전트1');
  });
});

// story 4889 — one read at a time counts: a new id never shows the OLD agent (while reading or after its read failed), and an older read's late answer does not overwrite the newer page.
describe('AgentDetailPage — id가 바뀔 때(story 4889)', () => {
  const rerender = async () => {
    const { default: AgentDetailPage } = await import('./page');
    await act(async () => { root.render(wrap(<AgentDetailPage />)); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
  };

  it('⭐A를 보다가 B로 바뀌어 B의 읽기가 실패하면 A가 남지 않고 오류 상태가 선다 — 되돌리면 빨강', async () => {
    stubFetch(); // agent-1 ok · anything else (agent-2) → not ok
    await mount();
    expect(container.textContent).toContain('에이전트1');
    paramId.current = 'agent-2';
    await rerender();
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(container.querySelector('[data-testid="agent-detail-load-error"]')?.getAttribute('data-kind')).toBe('failed');
    expect(container.textContent).not.toContain('에이전트1');
  });

  it('⭐옛 id의 늦은 답이 새 id의 화면을 덮지 않는다', async () => {
    let resolveA!: (v: unknown) => void;
    stubFetch();
    const base = globalThis.fetch as unknown as (u: string) => Promise<unknown>;
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (url === '/api/team-members/agent-1') return new Promise((r) => { resolveA = r; });
      if (url === '/api/team-members/agent-2') return Promise.resolve({ ok: true, json: async () => ({ data: { ...AGENT, id: 'agent-2', name: '에이전트2' } }) });
      return base(url);
    }));
    await mount(); // A pending
    paramId.current = 'agent-2';
    await rerender(); // B answers first
    expect(container.textContent).toContain('에이전트2');
    await act(async () => { resolveA({ ok: true, json: async () => ({ data: AGENT }) }); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    expect(container.textContent).toContain('에이전트2');
    expect(container.textContent).not.toContain('에이전트1');
  });

  it('⭐옛 id의 답이 먼저 와도 새 id의 로딩을 끝내지 않는다(그 사이 오류 상태 · 옛 화면이 깜빡이지 않는다)', async () => {
    let resolveA!: (v: unknown) => void;
    let resolveB!: (v: unknown) => void;
    stubFetch();
    const base = globalThis.fetch as unknown as (u: string) => Promise<unknown>;
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (url === '/api/team-members/agent-1') return new Promise((r) => { resolveA = r; });
      if (url === '/api/team-members/agent-2') return new Promise((r) => { resolveB = r; });
      return base(url);
    }));
    await mount(); // A pending
    paramId.current = 'agent-2';
    await rerender(); // B pending too
    await act(async () => { resolveA({ ok: true, json: async () => ({ data: AGENT }) }); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    expect(container.querySelector('[data-testid="agent-detail-load-error"]')).toBeNull(); // still loading B — not an error, not A
    expect(container.textContent).not.toContain('에이전트1');
    await act(async () => { resolveB({ ok: true, json: async () => ({ data: { ...AGENT, id: 'agent-2', name: '에이전트2' } }) }); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    expect(container.textContent).toContain('에이전트2');
  });

  it('⭐A의 웹훅 주소가 B 화면에 남지 않는다 — id가 바뀌면 그 에이전트의 부수 상태(웹훅 · 키 유무 · 새 키)를 비우고, 옛 id의 늦은 답은 버린다(story 4889: 부수 상태 id 전환)', async () => {
    const hook = 'https://a.example/hook-of-agent-1';
    stubFetch();
    const base = globalThis.fetch as unknown as (u: string) => Promise<unknown>;
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (url.startsWith('/api/webhooks/config') && url.includes('member_id=agent-1')) return Promise.resolve({ ok: true, json: async () => ({ data: [{ id: 'w1', member_id: 'agent-1', url: hook, is_active: true }] }) });
      if (url.startsWith('/api/webhooks/config')) return Promise.resolve({ ok: false, json: async () => null }); // agent-2: no answer
      if (url === '/api/team-members/agent-2') return Promise.resolve({ ok: true, json: async () => ({ data: { ...AGENT, id: 'agent-2', name: '에이전트2' } }) });
      return base(url);
    }));
    const hasHook = () => [...container.querySelectorAll('input')].some((i) => (i as HTMLInputElement).value === hook);
    await mount();
    expect(hasHook()).toBe(true);
    paramId.current = 'agent-2';
    await rerender();
    expect(container.textContent).toContain('에이전트2');
    expect(hasHook()).toBe(false);
  });

  it('⭐옛 id의 웹훅 답이 B가 서고 난 뒤 늦게 와도 B 화면에 들어오지 않는다(늦은 답 버림)', async () => {
    const hook = 'https://a.example/late-hook';
    let releaseHook!: (v: unknown) => void;
    stubFetch();
    const base = globalThis.fetch as unknown as (u: string) => Promise<unknown>;
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (url.startsWith('/api/webhooks/config') && url.includes('member_id=agent-1')) return new Promise((r) => { releaseHook = r; });
      if (url.startsWith('/api/webhooks/config')) return Promise.resolve({ ok: true, json: async () => ({ data: [] }) });
      if (url === '/api/team-members/agent-2') return Promise.resolve({ ok: true, json: async () => ({ data: { ...AGENT, id: 'agent-2', name: '에이전트2' } }) });
      return base(url);
    }));
    await mount(); // agent-1 shown, its webhook read still pending
    paramId.current = 'agent-2';
    await rerender();
    expect(container.textContent).toContain('에이전트2');
    await act(async () => { releaseHook({ ok: true, json: async () => ({ data: [{ id: 'w1', member_id: 'agent-1', url: hook, is_active: true }] }) }); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    expect([...container.querySelectorAll('input')].some((i) => (i as HTMLInputElement).value === hook)).toBe(false);
  });

  it('⭐A→B 사이에 B의 웹훅을 A의 프로젝트로 묻지 않는다 — 다른 프로젝트의 두 에이전트(story 4889: 옛 agent가 한 번 남는 틈)', async () => {
    const calls: string[] = [];
    stubFetch();
    const base = globalThis.fetch as unknown as (u: string) => Promise<unknown>;
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      calls.push(url);
      if (url === '/api/team-members/agent-2') return Promise.resolve({ ok: true, json: async () => ({ data: { ...AGENT, id: 'agent-2', name: '에이전트2', project_id: 'proj-2' } }) });
      if (url.startsWith('/api/webhooks/config')) return Promise.resolve({ ok: true, json: async () => ({ data: [] }) });
      return base(url);
    }));
    await mount(); // agent-1 · proj-1
    paramId.current = 'agent-2';
    await rerender();
    expect(container.textContent).toContain('에이전트2');
    const forB = calls.filter((u) => u.startsWith('/api/webhooks/config') && u.includes('member_id=agent-2'));
    expect(forB.length).toBeGreaterThan(0);
    expect(forB.every((u) => u.includes('project_id=proj-2'))).toBe(true);
  });

  it('⭐(소스 핀) 지금 보이는 id를 쥔 ref는 렌더 중이 아니라 효과에서만 바뀐다 — 그리다 만 동시 렌더가 맞는 답을 버리게 하지 않는다', () => {
    const src = fs.readFileSync(path.join(__dirname, 'page.tsx'), 'utf8');
    expect(src).toMatch(/useEffect\(\(\) => \{ idRef\.current = id; \}, \[id\]\)/);
    expect(src.match(/idRef\.current = id/g)?.length).toBe(1); // only that one assignment (the effect's)
  });

  it('오류 상태는 알림 역할(role=alert)로 읽힌다', async () => {
    stubFetch();
    const base = globalThis.fetch as unknown as (u: string) => Promise<unknown>;
    vi.stubGlobal('fetch', vi.fn((url: string) => (url === '/api/team-members/agent-1' ? Promise.resolve({ ok: false, status: 500, json: async () => null }) : base(url))));
    await mount();
    expect(container.querySelector('[data-testid="agent-detail-load-error"]')?.getAttribute('role')).toBe('alert');
    expect(container.querySelector('[data-testid="agent-detail-load-error"]')?.getAttribute('data-slot')).toBe('ds-error-state'); // story 5048 ⑤: the whole-area error is the ds ErrorState (was a hand-wrapped EmptyState)
  });
});

// story 4889 (UI-6 · W2, AC3 §2) — the agent detail's one long scroll became four panels under a ds Tabs strip (실행 환경 · 키 · 알림 · 메시징 · 접근). Every section stays (the panels stay mounted);
// each lives in ITS panel; a panel with nothing to show this viewer is not offered. Reverting the regrouping makes these go red.
describe('AgentDetailPage — 네 구역 탭(story 4889 · W2)', () => {
  const triggers = () => [...container.querySelectorAll('[data-slot="ds-tabs-trigger"]')] as HTMLElement[];
  const labels = () => triggers().map((b) => b.textContent);
  /** the label of the tab whose panel holds this element */
  const panelOf = (testid: string): string | null => {
    const el = container.querySelector(`[data-testid="${testid}"]`);
    const panel = el?.closest('[role="tabpanel"]') as HTMLElement | null;
    const by = panel?.getAttribute('aria-labelledby');
    return by ? document.getElementById(by)?.textContent ?? null : null;
  };
  const selected = () => triggers().find((b) => b.getAttribute('aria-selected') === 'true')?.textContent ?? null;

  it('⭐«커맨드 미지원»은 속성이라 오류 색이 아니다 — claude-code(미지원)의 칩은 중립(실패 빨강 아님) · 아이콘도 ✕가 아니다 (C5 Two-Pass)', async () => {
    stubFetch({ agent: { ...AGENT, runtime_type: 'claude-code' } });
    await mount();
    const chip = container.querySelector('[data-testid="agent-detail-card-runtime"] [data-slot="ds-chip"], [data-testid="agent-detail-card-runtime"] span.inline-flex') as HTMLElement | null;
    expect(chip?.textContent).toContain('커맨드 미지원');
    expect(chip?.className).toContain('bg-ds-surface-high');
    expect(chip?.className).not.toContain('failed');
    const icon = chip?.querySelector('svg')?.getAttribute('class') ?? '';
    expect(icon, 'a dash, not the failure cross').toMatch(/minus/);
    expect(icon).not.toMatch(/-x\b|x-circle|circle-x/);
  });
  it('⭐미인식 런타임 값(registry 밖)은 그대로 실패 색 — 속성이 아니라 «모르는 값»이다', async () => {
    stubFetch({ agent: { ...AGENT, runtime_type: 'internal-beta' } });
    await mount();
    const chip = container.querySelector('[data-testid="agent-detail-card-runtime"] span.inline-flex') as HTMLElement | null;
    expect(chip?.className).toContain('failed');
  });

  it('⭐일반 에이전트(관리자): 구역 탭 다섯이 이 순서로 서고 첫 구역은 «실행 환경»', async () => {
    stubFetch({ agent: { ...AGENT, runtime_type: 'claude-code' } });
    await mount();
    expect(labels()).toEqual(['실행 환경', '실행 기록', '키', '알림 · 메시징', '접근']);
    expect(selected()).toBe('실행 환경');
    expect(container.querySelector('[data-testid="agent-detail-tabs"]')?.getAttribute('aria-label')).toBe('에이전트 상세 구역');
  });

  it('⭐각 구역은 자기 칸에 산다 — 연결 설정 · 런타임 → 실행 환경 · 키 관리 → 키 · 메시징 정책 → 알림 · 메시징 · 프로젝트 접근 → 접근(칸은 늘 마운트라 하나도 안 사라진다)', async () => {
    stubFetch({ agent: { ...AGENT, runtime_type: 'claude-code' } });
    await mount();
    expect(panelOf('stub-agent-connection-settings-section')).toBe('실행 환경');
    expect(panelOf('stub-agent-api-key-manager')).toBe('키');
    expect(panelOf('stub-messaging-policy-section')).toBe('알림 · 메시징');
    expect(panelOf('project-access-projects-count')).toBe('접근');
    // the header card is above the panels (state · name · avatar stay on every panel)
    expect(container.querySelector('[data-testid="agent-avatar-open"]')?.closest('[role="tabpanel"]')).toBeNull();
    expect(container.querySelector('[data-testid="agent-detail-head"]')?.closest('[role="tabpanel"]')).toBeNull();
  });

  it('⭐story 5035: «실행 기록» 구역 = 이 에이전트 것만(agent_id를 실어 거른다) · 열기 전엔 마운트도 안 한다(열면 서버를 세 번 부름)', async () => {
    stubFetch({ agent: { ...AGENT, runtime_type: 'claude-code' } });
    await mount();
    expect(container.querySelector('[data-testid="stub-agent-runs-list"]')).toBeNull();
    const runsTab = triggers().find((b) => b.textContent === '실행 기록')!;
    await act(async () => { runsTab.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    const list = container.querySelector('[data-testid="stub-agent-runs-list"]');
    expect(list).toBeTruthy();
    expect(list?.getAttribute('data-agent-id')).toBe(AGENT.id);
    expect(panelOf('stub-agent-runs-list')).toBe('실행 기록');
  });

  it('⭐구역 탭을 누르면 그 칸이 보이고(나머지는 숨김 · 마운트는 유지) 선택이 바뀐다', async () => {
    stubFetch({ agent: { ...AGENT, runtime_type: 'claude-code' } });
    await mount();
    const keysTab = triggers().find((b) => b.textContent === '키')!;
    await act(async () => { keysTab.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(selected()).toBe('키');
    const keysPanel = container.querySelector('[data-testid="stub-agent-api-key-manager"]')!.closest('[role="tabpanel"]') as HTMLElement;
    const runPanel = container.querySelector('[data-testid="stub-agent-connection-settings-section"]')!.closest('[role="tabpanel"]') as HTMLElement;
    expect(keysPanel.hidden).toBe(false);
    expect(runPanel.hidden).toBe(true);
    expect(container.querySelector('[data-testid="stub-agent-connection-settings-section"]')).not.toBeNull(); // still mounted
  });

  it('⭐「시스템 발행」: 알림 · 메시징 칸은 보이지 않고(그 구역의 카드가 전부 숨김) 키 칸은 중립 설명으로 남는다', async () => {
    stubFetch({ agent: { ...AGENT, runtime_type: 'system-publisher' } });
    await mount();
    expect(labels()).toEqual(['실행 환경', '실행 기록', '키', '접근']);
    expect(panelOf('agent-detail-system-publisher-notice')).toBe('키');
  });
});

// story 4889 — the detail's hand-drawn `animate-pulse` loading bars became the ds Skeleton group: ONE spoken «불러오는 중…», the bars decorative.
describe('AgentDetailPage — 불러오는 중(story 4889)', () => {
  it('⭐읽는 동안 ds SkeletonGroup(role=status · 안내 하나) + 장식 막대 셋 — 손으로 그린 animate-pulse 막대 아님', async () => {
    stubFetch();
    const base = globalThis.fetch as unknown as (u: string) => Promise<unknown>;
    vi.stubGlobal('fetch', vi.fn((url: string) => (url === '/api/team-members/agent-1' ? new Promise(() => {}) : base(url))));
    const { default: AgentDetailPage } = await import('./page');
    await act(async () => { root.render(wrap(<AgentDetailPage />)); });
    const group = container.querySelector('[data-testid="agent-detail-loading"]')!;
    expect(group.getAttribute('role')).toBe('status');
    expect(group.getAttribute('aria-label')).toBe(koMessages.common.loading);
    expect(group.querySelectorAll('[data-slot="ds-skeleton"]').length).toBe(3);
    expect(container.querySelector('.animate-pulse.bg-muted')).toBeNull();
  });
});

// story 4912 (A2) — the detail HEAD: one head card (avatar door · name · chips · «⋯» menu), the photo card behind the avatar, deactivate asks first (the list's rule), a read-only side summary,
// the back link kept, and no big «조직 에이전트» title (the top bar names the screen).
describe('AgentDetailPage — 상세 머리(story 4912 · A2)', () => {
  const patches: Array<{ url: string; body: string }> = [];
  function stubWithPatch(agent: Record<string, unknown> = {}, extra?: (url: string) => unknown) {
    patches.length = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (typeof url !== 'string') return { ok: false, json: async () => null };
      if (url === '/api/team-members/agent-1' && init?.method === 'PATCH') {
        patches.push({ url, body: String(init.body) });
        return { ok: true, json: async () => ({ data: { ...AGENT, ...agent, ...JSON.parse(String(init.body)) } }) };
      }
      if (url === '/api/team-members/agent-1') return { ok: true, json: async () => ({ data: { ...AGENT, ...agent } }) };
      if (url === '/api/team-members/agent-2') return { ok: true, json: async () => ({ data: { ...AGENT, ...agent, id: 'agent-2', name: '에이전트2' } }) };
      if (url.startsWith('/api/agents/') && url.endsWith('/api-key')) return { ok: true, json: async () => ({ data: [{ id: 'k1', key_prefix: 'sk_live_ab', created_at: '2026-08-01T00:00:00Z', last_used_at: null, revoked_at: null }] }) };
      if (url.startsWith('/api/agents/') && url.endsWith('/desktop-session')) {
        const v = extra?.(url);
        return { ok: true, json: async () => v ?? null };
      }
      if (url === '/api/projects') return { ok: true, json: async () => ({ data: [] }) };
      if (url === '/api/me') return { ok: true, json: async () => ({ data: { user_id: 'u1', role: 'admin' } }) };
      if (url.startsWith('/api/webhooks/config')) return { ok: true, json: async () => ({ data: [] }) };
      return { ok: false, json: async () => null };
    }));
  }
  const items = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  const openMenu = async () => { await act(async () => { (container.querySelector('[data-testid="agent-detail-actions"]') as HTMLElement).click(); }); };
  const settle = () => act(async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); });

  it('⭐머리 한 상자: 이름 · 칩(역할 · 커넥터) · (뒤로 링크는 5035에서 걷음) · 위 막대가 이름을 말하므로 큰 «조직 에이전트» 제목은 없다', async () => {
    stubWithPatch();
    await mount();
    const head = container.querySelector('[data-testid="agent-detail-head"]')!;
    expect(head.textContent).toContain('에이전트1');
    expect(head.querySelectorAll('[data-slot="ds-chip"]').length).toBeGreaterThanOrEqual(2);
    expect(container.querySelector('[data-testid="agent-detail-back"]'), 'story 5035: the list is beside the detail — no second door back to it').toBeNull();
    expect(container.querySelector('h1')).toBeNull();
    expect(container.textContent).not.toContain(koMessages.settings.orgAgentsTitle);
  });

  it('⭐아바타를 누르면 사진 카드가 창으로 열린다(전엔 머리 아래에 늘 있었다) — 누르기 前엔 안 그려진다', async () => {
    stubWithPatch();
    await mount();
    expect(document.querySelector('[data-testid="stub-avatar-edit-card"]')).toBeNull();
    await act(async () => { (container.querySelector('[data-testid="agent-avatar-open"]') as HTMLElement).click(); });
    await settle();
    expect(document.querySelector('[data-testid="stub-avatar-edit-card"]')).not.toBeNull();
  });

  it('⭐머리 «⋯» 메뉴의 «비활성화»는 확인창부터 연다 — 요청은 [비활성화]를 누를 때까지 안 나가고, 확인하면 PATCH {is_active:false}(목록과 같은 보호)', async () => {
    stubWithPatch();
    await mount();
    await openMenu();
    expect(items().map((i) => i.textContent)).toEqual([koMessages.settings.deactivateAgent]);
    await act(async () => { items()[0]!.click(); });
    await settle();
    expect(document.body.textContent).toContain(koMessages.settings.deactivateAgentDialogBody);
    expect(patches).toHaveLength(0);
    const confirm = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === koMessages.settings.deactivateAgentDialogConfirm)!;
    await act(async () => { confirm.click(); });
    await settle();
    expect(patches).toHaveLength(1);
    expect(JSON.parse(patches[0]!.body)).toEqual({ is_active: false });
  });

  it('⭐비활성 에이전트는 «활성화»가 바로 간다(확인창 없음 · 되돌릴 수 있는 방향)', async () => {
    stubWithPatch({ is_active: false });
    await mount();
    await openMenu();
    expect(items().map((i) => i.textContent)).toEqual([koMessages.settings.activateAgent]);
    await act(async () => { items()[0]!.click(); });
    await settle();
    expect(patches).toHaveLength(1);
    expect(JSON.parse(patches[0]!.body)).toEqual({ is_active: true });
    expect(document.body.textContent).not.toContain(koMessages.settings.deactivateAgentDialogBody);
  });

  it('⭐옆 요약 칸(읽기만): 컴퓨터 줄은 «지금 실행 중인 컴퓨터»가 옮겨 온 자리 · 활성 키 있음 — 머리 카드 안에는 그 줄이 없다', async () => {
    stubWithPatch({}, () => ({ setup_id: 's1', device_name: '스튜디오 맥', state: 'running', activity: 'working' }));
    await mount();
    const side = container.querySelector('[data-slot="ds-page-split-aside"]')!;
    expect(side.querySelector('[data-testid="agent-running-on"]')?.textContent).toContain('스튜디오 맥');
    expect(container.querySelector('[data-testid="agent-detail-head"] [data-testid="agent-running-on"]')).toBeNull();
    expect(side.textContent).toContain(koMessages.agents.detailSummaryKey);
    expect(side.textContent).toContain(koMessages.agents.detailSummaryKeyHas);
    expect(side.querySelector('button, a[href]:not([data-testid="agent-see-devices"])')).toBeNull(); // read-only: nothing to press in it
  });

  it('⭐「시스템 발행」: 아바타 문 · «⋯» 메뉴가 없다(읽기 전용)', async () => {
    stubWithPatch({ runtime_type: 'system-publisher', name: '시스템 발행' });
    await mount();
    expect(container.querySelector('[data-testid="agent-avatar-open"]')).toBeNull();
    expect(container.querySelector('[data-testid="agent-detail-actions"]')).toBeNull();
  });

  it('⭐창 상태는 그 에이전트 것이다 — 비활성화 확인창을 연 채 다른 에이전트로 이동하면 닫힌다(A에서 연 확인이 B를 비활성화하지 않는다)', async () => {
    stubWithPatch();
    await mount();
    await openMenu();
    await act(async () => { items()[0]!.click(); });
    await settle();
    expect(document.body.textContent).toContain(koMessages.settings.deactivateAgentDialogBody);
    paramId.current = 'agent-2';
    await act(async () => { const { default: Page } = await import('./page'); root.render(wrap(<Page />)); });
    await settle();
    await settle();
    expect(container.querySelector('[data-testid="agent-detail-head"]')?.textContent).toContain('에이전트2'); // the OTHER agent is on screen now (read answered) — and the dialog is not
    expect(document.body.textContent).not.toContain(koMessages.settings.deactivateAgentDialogBody);
    expect(patches).toHaveLength(0);
  });

  it('⭐비활성화를 두 번 눌러도 PATCH는 한 번만 나간다(확인 단추 · «활성화» 항목 모두 진행 중엔 눌리지 않는다)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    patches.length = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (typeof url !== 'string') return { ok: false, json: async () => null };
      if (url === '/api/team-members/agent-1' && init?.method === 'PATCH') { patches.push({ url, body: String(init.body) }); await gate; return { ok: true, json: async () => ({ data: { ...AGENT, is_active: false } }) }; }
      if (url === '/api/team-members/agent-1') return { ok: true, json: async () => ({ data: AGENT }) };
      if (url.startsWith('/api/agents/') && url.endsWith('/api-key')) return { ok: true, json: async () => ({ data: [] }) };
      if (url === '/api/projects') return { ok: true, json: async () => ({ data: [] }) };
      if (url === '/api/me') return { ok: true, json: async () => ({ data: { user_id: 'u1', role: 'admin' } }) };
      if (url.startsWith('/api/webhooks/config')) return { ok: true, json: async () => ({ data: [] }) };
      return { ok: false, json: async () => null };
    }));
    await mount();
    await openMenu();
    await act(async () => { items()[0]!.click(); });
    await settle();
    const confirm = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === koMessages.settings.deactivateAgentDialogConfirm)!;
    await act(async () => { confirm.click(); confirm.click(); });
    await settle();
    expect(patches).toHaveLength(1); // the second press did not send another one
    await act(async () => { release(); });
    await settle();
  });

  it('⭐옆 칸 «활성 키»: 키 목록 읽기가 실패하면 «없음»이라 말하지 않는다(줄 자체가 없다) — 읽기가 되면 있음/없음', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (typeof url !== 'string') return { ok: false, json: async () => null };
      if (url === '/api/team-members/agent-1') return { ok: true, json: async () => ({ data: AGENT }) };
      if (url.startsWith('/api/agents/') && url.endsWith('/api-key')) return { ok: false, json: async () => null }; // the key read FAILS
      if (url === '/api/projects') return { ok: true, json: async () => ({ data: [] }) };
      if (url === '/api/me') return { ok: true, json: async () => ({ data: { user_id: 'u1', role: 'admin' } }) };
      if (url.startsWith('/api/webhooks/config')) return { ok: true, json: async () => ({ data: [] }) };
      return { ok: false, json: async () => null };
    }));
    await mount();
    const side = container.querySelector('[data-slot="ds-page-split-aside"]')!;
    expect(side.textContent).not.toContain(koMessages.agents.detailSummaryKey);
    expect(side.textContent).not.toContain(koMessages.agents.detailSummaryKeyNone);
  });

  it('⭐마지막 키를 무효화하면(키 관리자가 «읽었더니 활성 0»을 알리면) 옆 칸이 «없음»으로 바뀐다 · 다시 발급해 1이 되면 «있음»', async () => {
    stubWithPatch(); // the key list read answers one active key → «있음»
    await mount();
    const side = () => container.querySelector('[data-slot="ds-page-split-aside"]')!.textContent ?? '';
    expect(side()).toContain(koMessages.agents.detailSummaryKeyHas);
    await act(async () => { managerProps.current?.onKeysRead?.(0); });
    expect(side()).toContain(koMessages.agents.detailSummaryKeyNone);
    expect(side()).not.toContain(koMessages.agents.detailSummaryKeyHas);
    await act(async () => { managerProps.current?.onKeysRead?.(1); });
    expect(side()).toContain(koMessages.agents.detailSummaryKeyHas);
  });

  // ---- story 4912 (B2) ----
  it('⭐D8: 상세 머리 칩이 목록과 같은 한 함수로 role을 글자로 바꾼다 — member는 «구성원»(원문 «member»가 새지 않는다) · 기본 직무 키는 i18n 이름 · 그 밖은 원문', async () => {
    stubWithPatch({ role: 'member' });
    await mount();
    const head = () => container.querySelector('[data-testid="agent-detail-head"]')!.textContent ?? '';
    expect(head()).toContain(koMessages.organization.roleGroupMember);
    expect(head()).not.toMatch(/(^|[^\w])member([^\w]|$)/);
    await act(async () => { root.unmount(); });
    root = createRoot(container);
    stubWithPatch({ role: 'qa' });
    await mount();
    expect(head()).toContain(koMessages.organization.trustRoleLabelQa);
    await act(async () => { root.unmount(); });
    root = createRoot(container);
    stubWithPatch({ role: 'my-custom-role' });
    await mount();
    expect(head()).toContain('my-custom-role');
  });

  it('⭐토글 가드는 «세대»다 — 요청이 나가 있는 동안 A→B→A로 돌아와 새 요청을 띄워도, 옛 요청이 끝나며 새 요청의 가드를 풀지 않는다(세 번째 PATCH가 안 나간다)', async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => { releaseFirst = r; });
    let patchCount = 0;
    patches.length = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (typeof url !== 'string') return { ok: false, json: async () => null };
      if (/^\/api\/team-members\/agent-[12]$/.test(url) && init?.method === 'PATCH') {
        patchCount += 1;
        patches.push({ url, body: String(init.body) });
        if (patchCount === 1) await firstGate; // the OLD request stays out; the second one never finishes either (so its guard is the one that must hold)
        else await new Promise<void>(() => {});
        return { ok: true, json: async () => ({ data: { ...AGENT, is_active: false } }) };
      }
      if (url === '/api/team-members/agent-1') return { ok: true, json: async () => ({ data: AGENT }) };
      if (url === '/api/team-members/agent-2') return { ok: true, json: async () => ({ data: { ...AGENT, id: 'agent-2', name: '에이전트2' } }) };
      if (url.startsWith('/api/agents/') && url.endsWith('/api-key')) return { ok: true, json: async () => ({ data: [] }) };
      if (url === '/api/projects') return { ok: true, json: async () => ({ data: [] }) };
      if (url === '/api/me') return { ok: true, json: async () => ({ data: { user_id: 'u1', role: 'admin' } }) };
      if (url.startsWith('/api/webhooks/config')) return { ok: true, json: async () => ({ data: [] }) };
      return { ok: false, json: async () => null };
    }));
    const rerender = async () => { await act(async () => { const { default: Page } = await import('./page'); root.render(wrap(<Page />)); }); await settle(); await settle(); };
    const deactivate = async () => {
      await openMenu(); await act(async () => { items()[0]!.click(); }); await settle();
      const confirm = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === koMessages.settings.deactivateAgentDialogConfirm)!;
      await act(async () => { confirm.click(); }); await settle();
    };
    await mount();
    await deactivate(); // request 1 (agent-1) is out
    expect(patches).toHaveLength(1);
    paramId.current = 'agent-2'; await rerender();
    paramId.current = 'agent-1'; await rerender(); // back on agent-1 — the id is the same as request 1's
    await deactivate(); // request 2 (a NEW request on agent-1) is out
    expect(patches).toHaveLength(2);
    await act(async () => { releaseFirst(); }); await settle(); // the OLD request ends: it must not clear request 2's guard
    await openMenu();
    expect(items()[0]!.hasAttribute('disabled') || items()[0]!.getAttribute('aria-disabled') === 'true', 'the menu item stays disabled while request 2 is out').toBe(true);
    expect(patches).toHaveLength(2);
  });

  it('⭐SSE 카드: 키 목록 읽기가 실패하면 «먼저 키를 발급하세요»(= 키 없음)라 말하지 않고 «읽지 못했어요 + 다시 시도»를 말한다 · 다시 시도하면 읽어 온다 · 진짜 빈 목록은 옛 문구 그대로', async () => {
    let keyOk = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (typeof url !== 'string') return { ok: false, json: async () => null };
      if (url === '/api/team-members/agent-1') return { ok: true, json: async () => ({ data: AGENT }) };
      if (url.startsWith('/api/agents/') && url.endsWith('/api-key')) return keyOk ? { ok: true, json: async () => ({ data: [] }) } : { ok: false, json: async () => null };
      if (url === '/api/projects') return { ok: true, json: async () => ({ data: [] }) };
      if (url === '/api/me') return { ok: true, json: async () => ({ data: { user_id: 'u1', role: 'admin' } }) };
      if (url.startsWith('/api/webhooks/config')) return { ok: true, json: async () => ({ data: [] }) };
      return { ok: false, json: async () => null };
    }));
    await mount();
    const failed = () => container.querySelector('[data-testid="agent-key-read-failed"]');
    expect(failed()).not.toBeNull();
    expect(failed()!.textContent).toContain(koMessages.agents.detailKeyReadFailed);
    expect(container.textContent).not.toContain(koMessages.settings.agentFakechatEnvKeyRequired); // a failed read is not «no key»
    keyOk = true; // the retry works now and the list is really empty
    await act(async () => { ([...failed()!.querySelectorAll('button')][0] as HTMLElement).click(); });
    await settle();
    expect(failed()).toBeNull();
    expect(container.textContent).toContain(koMessages.settings.agentFakechatEnvKeyRequired); // a real empty list keeps the old words
  });

  it('⭐SSE 카드 «다시 시도»는 읽는 동안 눌리지 않는다 — 같은 읽기를 겹쳐 띄워 옛 답이 새 답을 덮는 길을 막는다(codex)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let keyGets = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (typeof url !== 'string') return { ok: false, json: async () => null };
      if (url === '/api/team-members/agent-1') return { ok: true, json: async () => ({ data: AGENT }) };
      if (url.startsWith('/api/agents/') && url.endsWith('/api-key')) { keyGets += 1; if (keyGets === 1) return { ok: false, json: async () => null }; await gate; return { ok: true, json: async () => ({ data: [] }) }; }
      if (url === '/api/projects') return { ok: true, json: async () => ({ data: [] }) };
      if (url === '/api/me') return { ok: true, json: async () => ({ data: { user_id: 'u1', role: 'admin' } }) };
      if (url.startsWith('/api/webhooks/config')) return { ok: true, json: async () => ({ data: [] }) };
      return { ok: false, json: async () => null };
    }));
    await mount();
    const retry = () => ([...container.querySelectorAll('[data-testid="agent-key-read-failed"] button')][0] as HTMLButtonElement);
    expect(retry().disabled).toBe(false);
    await act(async () => { retry().click(); });
    await settle();
    expect(keyGets).toBe(2);
    expect(retry().disabled, 'the retry read is out: the button waits').toBe(true);
    await act(async () => { retry().click(); });
    expect(keyGets, 'a press while reading sends nothing').toBe(2);
    await act(async () => { release(); });
    await settle();
  });
});

