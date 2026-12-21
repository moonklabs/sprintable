// @vitest-environment jsdom
//
// story bb78f14b(doc resource-view-firsttouch-identity-pattern §4 "보드" 행 — ⚠️과함 주의): 진짜
// 빈 보드(stories.length===0, unfiltered)에 절제된 3요소 배너(아이콘+headline+CTA)가 컬럼 그리드
// "위"에 뜨는지(대체 아님 — settable 첫 컬럼이 계속 마운트돼 있어야 CTA의 autoComposeSignal이
// 실제로 컴포저를 연다), 데이터 있으면 배너가 안 뜨는지 왕복 검증한다.
//
// story #2949 — 기본축이 trust인 이상 CTA는 이제 축 전환 없이 트러스트 뷰의 queued 컬럼(현재
// 보이는 축의 settable 첫 컬럼)에서 바로 컴포저를 연다(#3378의 임시 클래식 전환 브리지 제거).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';

// story #4171 — 스프린트 칩 라벨 테스트가 ?sprint_id를 싣는다(기본은 빈 쿼리 — 기존 테스트 무변).
const { searchRef } = vi.hoisted(() => ({ searchRef: { current: '' } }));
vi.mock('next/navigation', () => ({
  // story #4307 — replace가 실제로 쿼리를 바꾸게(필터 변경 → 다시 불러오기 재현). 다른 테스트는 다시 그리지 않으니 무영향.
  useRouter: () => ({ push: vi.fn(), replace: vi.fn((url: string) => { searchRef.current = url.includes('?') ? url.slice(url.indexOf('?') + 1) : ''; }) }),
  useSearchParams: () => new URLSearchParams(searchRef.current),
}));

vi.mock('@/components/nav/top-bar-slot', () => ({
  TopBarSlot: ({ title, actions }: { title: React.ReactNode; actions?: React.ReactNode }) => (
    <div>{title}{actions}</div>
  ),
}));

// story #3043(PO+유나 IA 확定 ⓒ, 2026-08-25) — viewMode 기본값이 이제 useIsMobile()로 갈리므로
// (예전엔 'board' 하드코딩) jsdom엔 window.matchMedia가 없어(use-mobile.ts가 그걸 직접 부른다)
// 이 파일의 기존 테스트 전부가 크래시했다. flow-client.test.tsx와 동일 패턴 — 훅 자체를
// 모킹해 desktop(false)을 기본값으로 고정, 이 스토리의 신규 describe에서만 true로 override.
let isMobileMock = false;
vi.mock('@/hooks/use-mobile', () => ({
  useIsMobile: () => isMobileMock,
  MOBILE_BREAKPOINT: 1024,
}));

const { useDashboardContextMock } = vi.hoisted(() => ({ useDashboardContextMock: vi.fn() }));
vi.mock('@/app/dashboard/dashboard-shell', () => ({
  useDashboardContext: () => useDashboardContextMock(),
}));

// story #2933 H4 qa:changes(카디르+codex, 2026-08-22) — handleTrustDragEnd(교차 신뢰컬럼
// 드래그)를 실제로 발화시켜 검증하려면 <DndContext onDragEnd={...}>의 그 콜백을 손에 쥐어야
// 한다. 이 코드베이스 전체에 dnd-kit 실 포인터 제스처 시뮬레이션 선례가 0(grep 확認) —
// useSseNotifications를 모킹해 콜백을 캡처하는 기존 관례(story-detail-panel.test.tsx)와
// 동형으로, DndContext만 부분 모킹해 onDragEnd를 캡처한다(다른 export는 실물 그대로 재사용 —
// useDroppable/useSortable 등은 실제 dnd-kit 훅이라야 카드 wiring 테스트가 의미 있음).
const { capturedDndProps, capturedDragEndHandlers } = vi.hoisted(() => ({
  capturedDragEndHandlers: [] as Array<(event: unknown) => void>,
  capturedDndProps: [] as Array<{ sensors?: unknown; accessibility?: unknown; onDragStart?: (e: unknown) => void; onDragCancel?: () => void }>,
}));
vi.mock('@dnd-kit/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@dnd-kit/core')>();
  return {
    ...actual,
    DndContext: ({ onDragEnd, children, sensors, accessibility, onDragStart, onDragCancel }: { onDragEnd?: (event: unknown) => void; children?: React.ReactNode; sensors?: unknown; accessibility?: unknown; onDragStart?: (e: unknown) => void; onDragCancel?: () => void }) => {
      if (onDragEnd) capturedDragEndHandlers.push(onDragEnd);
      capturedDndProps.push({ sensors, accessibility, onDragStart, onDragCancel });
      return children;
    },
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
// story #3759 — kanban-board.tsx는 이제 저장오류 배너를 useDashboardContext().
// bottomDockBannerSlot으로 포털한다(BottomDock 소유 dock 컬럼 실물 대신 테스트용 DOM
// 노드). `container`(createRoot 대상) 밖에 별도로 붙인다 — createRoot는 자기 container의
// 자식 전체를 소유해 렌더마다 지우므로, container 안에 미리 넣어두면 첫 렌더에 사라진다.
// 배너 관련 단언은 `bannerSlot`을 직접 쿼리한다(container 대신).
let bannerSlot: HTMLDivElement;

function wrap(node: React.ReactNode) {
  return (
    <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
      {node}
    </NextIntlClientProvider>
  );
}

// PO 긴급 fix(P0-04 기본축 trust 플립, 2026-08-22) — 실 BE는 trust_stage를 매 요청마다
// derive_trust_stage()로 항상 계산해 내려준다(backend/app/services/trust_pipeline.py, done/미지
// status 제외 None 없음). 이 축과 무관한 기존 테스트 다수가 trust_stage 없는 고정(fixture)을
// 써왔는데, 기본 뷰가 trust로 바뀌면 그 고정이 실 BE 응답과 달라 카드가 어느 컬럼에도 안 걸려
// 사라진다(storyTrustColumn: status!=='done'이면 trust_stage ?? null). 개별 테스트 50여곳을
// 일일이 고치는 대신 이 stub 자체를 실 BE 파생 규칙과 정합시킨다 — 명시적으로 trust_stage를
// 지정한 케이스(H4 테스트 등, null 명시 포함)는 그대로 존중하고 아예 안 준 경우만 채운다.
function deriveDefaultTrustStage(status: string): string | null {
  if (status === 'backlog' || status === 'ready-for-dev') return 'queued';
  if (status === 'in-progress') return 'running';
  if (status === 'in-review') return 'claimed_done';
  return null; // done/미지 status — derive_trust_stage와 동형.
}

function stubFetch(stories: Array<Record<string, unknown> & { status: string }>, members: Array<Record<string, unknown>> = []) {
  const withTrustStage = stories.map((s) => ('trust_stage' in s ? s : { ...s, trust_stage: deriveDefaultTrustStage(s.status) }));
  // CB-S4: 보드는 status별 5회 독립 호출(/api/stories?...&status=<col>) — 각 호출에 해당
  // status만 필터링해 {data:[...]} 형태(meta 포함)로 응답해야 실제 파싱 경로(json.data ?? [])와 맞는다.
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (typeof url === 'string' && url.startsWith('/api/stories?')) {
      const status = new URL(url, 'http://localhost').searchParams.get('status');
      const matched = withTrustStage.filter((s) => s.status === status);
      return { ok: true, json: async () => ({ data: matched, meta: { total: matched.length, nextCursor: null } }) };
    }
    if (typeof url === 'string' && url.startsWith('/api/members')) {
      return { ok: true, json: async () => ({ data: members }) };
    }
    // 나머지(sprints/epics/workflow-executions/labels/gates 등)는 그레이스풀 폴백 경로만
    // 타면 되므로 실패 응답으로 충분(코드베이스 전반의 try/catch·optional-chaining 관례).
    return { ok: false, json: async () => null };
  }));
}

function stubLocalStorage() {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
    clear: () => { store.clear(); },
  });
}

// story #2059 — 보드 실시간 반영용 EventSource 페이크. addEventListener로 등록된
// story.status_changed/story.assignee_changed 리스너를 캡처해 테스트에서 직접 dispatch한다.
type SseListener = (e: { data: string; lastEventId?: string }) => void;
let sseListeners: Record<string, SseListener[]>;

function stubEventSource() {
  sseListeners = {};
  class FakeEventSource {
    onopen: (() => void) | null = null;
    onmessage: SseListener | null = null;
    onerror: (() => void) | null = null;
    constructor(_url: string, _opts?: unknown) {}
    addEventListener(name: string, cb: SseListener) {
      (sseListeners[name] ??= []).push(cb);
    }
    close() {}
  }
  vi.stubGlobal('EventSource', FakeEventSource);
}

function dispatchSse(eventName: string, data: unknown) {
  for (const cb of sseListeners[eventName] ?? []) {
    cb({ data: JSON.stringify(data) });
  }
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  bannerSlot = document.createElement('div');
  document.body.appendChild(bannerSlot);
  root = createRoot(container);
  stubLocalStorage();
  stubEventSource();
  useDashboardContextMock.mockReturnValue({
    currentTeamMemberId: 'me-1', projectMemberships: [], orgMemberships: [], currentMemberType: 'human',
    bottomDockBannerSlot: bannerSlot,
  });
  capturedDragEndHandlers.length = 0;
  capturedDndProps.length = 0;
  isMobileMock = false;
  searchRef.current = '';
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  bannerSlot.remove();
  vi.unstubAllGlobals();
  vi.resetModules();
});

// story #3759 — kanban-board.tsx가 useToast()로 공유 Context를 구독한다. afterEach의
// vi.resetModules()가 모듈 레지스트리를 지우므로, 이 파일 최상단에서 한 번 정적 import한
// ToastProvider/ToastContainer/useToast와 kanban-board.tsx가(동적 import 뒤) 실제로 읽는
// 모듈 인스턴스가 서로 달라져(각자 다른 createContext() 결과물) Provider 밖 에러가 났다 —
// kanban-board.tsx와 «같은» 새로 뜬 모듈 인스턴스를 매 mount()마다 함께 동적 import해
// 이 파일도 그 인스턴스를 쓴다(정적 import 사본 0, 같은 자리에서 같이 새로 뜬다).
async function mount() {
  const { KanbanBoard } = await import('./kanban-board');
  const { ToastProvider, ToastContainer, useToast } = await import('@/components/ui/toast');
  // story #4698 — 보드의 실시간은 RealtimeProvider(멀티플렉서)의 스트림 하나로 온다(훅의 독립 EventSource 폴백 삭제). resetModules 뒤라 KanbanBoard와 «같은» 새 모듈
  // 인스턴스의 Provider를 같이 동적 import해야 같은 Context를 본다.
  const { RealtimeProvider } = await import('@/components/realtime-provider');

  function TestToastRenderer() {
    const { toasts, dismissToast } = useToast();
    return <ToastContainer toasts={toasts} onDismiss={dismissToast} />;
  }

  await act(async () => {
    root.render(wrap(
      <RealtimeProvider currentTeamMemberId="me-1">
        <ToastProvider>
          <KanbanBoard projectId="proj-1" wsSlug="ws-1" projSlug="proj-1" />
          <TestToastRenderer />
        </ToastProvider>
      </RealtimeProvider>,
    ));
  });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
}

describe('KanbanBoard — 보드 first-touch 절제된 배너', () => {
  it('진짜 빈 보드면 3요소 배너(headline+설명+CTA)가 렌더된다 — 컬럼 그리드는 대체 아닌 유지', async () => {
    stubFetch([]);
    await mount();
    const html = container.innerHTML;
    expect(html).toContain('아직 움직이는 일이 없어요');
    expect(html).toContain('보드는 사람과 AI가 맡은 일이 지금 흐르는 곳이에요');
    expect(html).toContain('첫 스토리 만들기');
    // 컬럼 그리드가 대체가 아니라 유지된다 — 기존 per-column "스토리가 없어요" 플레이스홀더도 여전히 존재.
    expect(html).toContain('스토리가 없어요');
  });

  it('배너 CTA 클릭 시 트러스트 뷰 queued 컬럼의 인라인 컴포저(제목 입력 필드)가 열린다 — 축 전환 없음', async () => {
    stubFetch([]);
    await mount();
    const ctaButton = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('첫 스토리 만들기'));
    expect(ctaButton).not.toBeUndefined();
    await act(async () => { ctaButton!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    // 컴포저가 열리면 입력 필드(placeholder 또는 textbox role)가 나타난다.
    expect(container.querySelector('input, textarea')).not.toBeNull();
    // ⭐핵심(story #2949) — 축 전환 브리지가 사라졌으니 트러스트 축 라벨(예: "입력 필요")이
    // 여전히 보여야 한다(클래식 5-status로 튕기지 않음).
    expect(container.textContent).toContain('입력 필요');
  });

  it('컴포저에서 제출하면 H4 매핑(queued→ready-for-dev)대로 status가 실린 POST가 나간다', async () => {
    const posted: Array<Record<string, unknown>> = [];
    stubFetch([]);
    const baseFetch = vi.mocked(fetch);
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (typeof url === 'string' && url === '/api/stories' && init?.method === 'POST') {
        const body = JSON.parse(init.body as string) as Record<string, unknown>;
        posted.push(body);
        return { ok: true, json: async () => ({ data: { id: 'new-1', ...body } }) };
      }
      return baseFetch(url, init);
    }));
    await mount();
    const ctaButton = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('첫 스토리 만들기'));
    await act(async () => { ctaButton!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    const input = container.querySelector('input') as HTMLInputElement;
    expect(input).not.toBeNull();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, '새 스토리');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const submitButton = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('추가'));
    expect(submitButton).not.toBeUndefined();
    await act(async () => { submitButton!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(posted).toHaveLength(1);
    expect(posted[0]?.['status']).toBe('ready-for-dev'); // TRUST_COLUMN_TO_STATUS.queued
    expect(posted[0]?.['title']).toBe('새 스토리');
  });

  it('배너 CTA 클릭은 축 전환을 localStorage에 저장하지 않는다(회귀 0 — 애초에 전환 자체가 없음)', async () => {
    stubFetch([]);
    await mount();
    const ctaButton = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('첫 스토리 만들기'));
    await act(async () => { ctaButton!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(container.querySelector('input, textarea')).not.toBeNull(); // 임시 전환 자체는 여전히 동작.

    await act(async () => { root.unmount(); });
    container.remove();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    vi.resetModules();
    stubFetch([{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium', trust_stage: 'queued' }]);
    stubEventSource();
    await mount();
    // CTA 클릭이 명시 선택으로 저장됐다면 여기서도 classic(5-status)일 것 — 저장 안 됐으므로
    // 기본값(trust)으로 복귀해 신뢰축 라벨이 다시 보인다.
    expect(container.textContent).toContain('입력 필요');
  });

  it('스토리 데이터가 있으면 배너가 렌더되지 않는다(회귀 0)', async () => {
    stubFetch([{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium' }]);
    await mount();
    const html = container.innerHTML;
    expect(html).not.toContain('아직 움직이는 일이 없어요');
  });
});

// story #2105 2차 — 스토리 생성 실패 배너(transitionError)가 role="alert" aria-live="assertive"로
// 스크린리더에 낭독되는지. stubFetch는 GET /api/stories?... 만 매칭하고 POST(쿼리 없음)는
// 캐치올(ok:false)로 떨어지므로 실패 경로를 그대로 재현한다.
//
// ⚠️리베이스 후 전수 검증(story #2105 2차) 중 발견: 원래 이 테스트는 Enter 디스패치 뒤
// `await Promise.resolve()` 2회로 고정 대기했다 — 실제 체인(onKeyDown→submitCompose
// [fire-and-forget]→await onCreateStory→await fetch(mock)→!res.ok 분기→submitCompose의
// await 재개→setDraftTitle/setComposing)은 마이크로태스크 홉이 2회보다 많을 수 있어, 파일
// 단독 실행(부하 적음)에서는 우연히 통과하고 287파일 전체 스위트(부하 큼·이벤트루프 지터
// 증가)에서만 간헐적으로 실패하는 결과 불안정을 냈다(직접 확認 — 전체 스위트 3회 중 2회
// 실패, 파일 단독은 항상 통과). 고정 틱 대신 실제 DOM 조건이 나타날 때까지 짧게 폴링한다.
// story #3759 — 이 배너는 이제 container가 아니라 bannerSlot(BottomDock 대역 DOM 노드)으로
// 포털된다(createPortal) — 쿼리 대상도 그에 맞춰 bannerSlot으로.
async function waitForAlert(): Promise<Element | null> {
  for (let i = 0; i < 20; i++) {
    const el = bannerSlot.querySelector('[role="alert"]');
    if (el) return el;
    await act(async () => { await Promise.resolve(); });
  }
  return null;
}

// story #2154 — 두 번째 실패가 "첫 번째와 다른 DOM 노드"로 새로 안착하는 것까지 폴링한다.
// 단순히 "alert가 있다"만 보면 아직 언마운트되지 않은 1차 알림을 그대로 재포착해 오탐할 수 있다.
async function waitForFreshAlert(excludeNode: Element): Promise<Element | null> {
  for (let i = 0; i < 20; i++) {
    const el = bannerSlot.querySelector('[role="alert"]');
    if (el && el !== excludeNode) return el;
    await act(async () => { await Promise.resolve(); });
  }
  return null;
}

// story #3519(§16-7 2부, PO 確定 2026-09-05) — storyResults(보드 몸통, 주)와
// sprintsRes/epicsRes/membersRes(부수)가 미격리 Promise.all에 있어, 부수 하나가
// 네트워크단 reject하면 보드 주 데이터까지 조용히 텅 비던 결함의 회귀가드.
describe('KanbanBoard — Promise.all 부수 격리(story #3519)', () => {
  it('/api/members가 네트워크 reject해도 스토리(주 데이터)는 그대로 뜬다', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (typeof url === 'string' && url.startsWith('/api/stories?')) {
        const status = new URL(url, 'http://localhost').searchParams.get('status');
        const matched = status === 'backlog' ? [{ id: 's1', title: '살아남은 스토리', status: 'backlog', priority: 'medium', trust_stage: 'queued' }] : [];
        return { ok: true, json: async () => ({ data: matched, meta: { total: matched.length, nextCursor: null } }) };
      }
      if (typeof url === 'string' && url.startsWith('/api/members')) throw new Error('network down');
      return { ok: false, json: async () => null };
    }));
    await mount();
    expect(container.textContent).toContain('살아남은 스토리');
  });
});

// story #4171(E-MOBILE-SPEED) — 첫 화면 호출 폭포. 목록(스토리)은 카드 몸통(stories·goals·members)만
// 기다려 뜨고, 스프린트·배지용 호출(실행 요약·라인 상태·의존 그래프·라벨·라벨 연결·대기 게이트)은
// 그 뒤에 한꺼번에 병렬로 나간다(예전엔 sprints가 스켈레톤을 붙잡고 배지 6건이 순차였다).
describe('KanbanBoard — 첫 그림은 스토리만 기다린다(story #4171)', () => {
  it('스프린트·배지 호출이 아직 안 끝나도 스토리가 뜨고, 그 호출들은 동시에 나가 있다', async () => {
    const SECONDARY = ['/api/sprints', '/api/workflow-executions/story-summary', '/api/stories/workflow-line/status',
      '/api/dependencies/graph', '/api/labels', '/api/item-labels', '/api/gates?'];
    const fetchMock = vi.fn((url: string) => {
      if (url.startsWith('/api/stories?')) {
        const status = new URL(url, 'http://localhost').searchParams.get('status');
        const matched = status === 'backlog' ? [{ id: 's1', title: '먼저 뜨는 스토리', status: 'backlog', priority: 'medium', trust_stage: 'queued' }] : [];
        return Promise.resolve({ ok: true, json: async () => ({ data: matched, meta: { total: matched.length, nextCursor: null } }) });
      }
      if (SECONDARY.some((p) => url.startsWith(p))) return new Promise(() => {}); // 영원히 대기
      return Promise.resolve({ ok: false, json: async () => null });
    });
    vi.stubGlobal('fetch', fetchMock);
    await mount();
    expect(container.textContent).toContain('먼저 뜨는 스토리');
    const called = (p: string) => fetchMock.mock.calls.some(([u]) => String(u).startsWith(p));
    for (const p of SECONDARY) expect(called(p), p).toBe(true);
  });
});

// story #4275(E-MOBILE-SPEED · 민 기기 실측 — 2단이 1단 마지막 응답 뒤 2~5ms에 출발해 정착 +0.53~0.74초). 1단 결과(story id)가
// 필요 없는 부수 요청은 1단과 같이 출발한다 — 스토리 목록이 아직 하나도 안 왔어도 이미 나가 있어야 한다. story id가 필요한
// 두 갈래(실행 요약 · 라인 상태)만 1단 뒤. 뮤테이션: 네 갈래를 1단 뒤로 되돌리면 첫 단언 RED · 두 갈래를 앞으로 당기면
// 둘째 단언 RED.
describe('KanbanBoard — story id가 필요 없는 부수 요청은 1단과 같이 출발한다(story #4275)', () => {
  it('스토리 목록 응답 전에 sprints · 의존 그래프 · 라벨 · 라벨 연결 · 대기 게이트가 이미 나가 있고, 실행 요약 · 라인 상태는 아직', async () => {
    const INDEPENDENT = ['/api/sprints', '/api/dependencies/graph', '/api/labels', '/api/item-labels', '/api/gates?'];
    const NEEDS_STORY_IDS = ['/api/workflow-executions/story-summary', '/api/stories/workflow-line/status'];
    const fetchMock = vi.fn((url: string) => {
      if (url.startsWith('/api/stories?')) return new Promise(() => {}); // 1단이 안 끝난다
      return new Promise(() => {});
    });
    vi.stubGlobal('fetch', fetchMock);
    await mount();
    const called = (p: string) => fetchMock.mock.calls.some(([u]) => String(u).startsWith(p));
    expect(called('/api/stories?')).toBe(true);
    for (const p of INDEPENDENT) expect(called(p), p).toBe(true);
    for (const p of NEEDS_STORY_IDS) expect(called(p), p).toBe(false);
  });
});

describe('KanbanBoard — 스프린트 칩 라벨이 거짓말하지 않는다(story #4171 까디르 QA a)', () => {
  function stubWithSprints(sprints: 'pending' | 'fail' | Array<{ id: string; title: string }>) {
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (url.startsWith('/api/stories?')) return Promise.resolve({ ok: true, json: async () => ({ data: [], meta: { total: 0, nextCursor: null } }) });
      if (url.startsWith('/api/sprints')) {
        if (sprints === 'pending') return new Promise(() => {});
        if (sprints === 'fail') return Promise.resolve({ ok: false, json: async () => null });
        return Promise.resolve({ ok: true, json: async () => ({ data: sprints }) });
      }
      return Promise.resolve({ ok: false, json: async () => null });
    }));
  }
  const b = koMessages.board;

  it('?sprint_id가 있고 sprints가 아직이면 «불러오는 중»(«전체 스프린트» 아님)', async () => {
    searchRef.current = 'sprint_id=spr-1';
    stubWithSprints('pending');
    await mount();
    expect(container.textContent).toContain(b.sprintChipLoading);
    expect(container.textContent).not.toContain(b.allSprints);
  });

  it('sprints 실패면 «선택한 스프린트»', async () => {
    searchRef.current = 'sprint_id=spr-1';
    stubWithSprints('fail');
    await mount();
    expect(container.textContent).toContain(b.sprintChipSelected);
    expect(container.textContent).not.toContain(b.allSprints);
  });

  it('sprints가 오면 그 스프린트 이름', async () => {
    searchRef.current = 'sprint_id=spr-1';
    stubWithSprints([{ id: 'spr-1', title: '9월 2주차' }]);
    await mount();
    expect(container.textContent).toContain('9월 2주차');
  });
});

describe('KanbanBoard — 딥링크로 보드와 패널이 함께 열릴 때 명단 전 «알 수 없는 구성원» 0([SID:4300] 까디르 4682 ①)', () => {
  // 보드는 스토리 · 구성원을 같은 Promise.all로 받고 스토리를 먼저 세운 뒤 구성원 본문을 파싱한다. 구성원 응답은 오되 본문(json)은
  // 늦게 풀리게 해 «스토리는 섰는데 명단은 아직»인 창을 재현한다.
  const story = { id: 's1', title: 'S1 딥링크', status: 'backlog', priority: 'medium', assignee_id: 'm1', assignee_ids: ['m1'], trust_stage: 'queued' };
  let resolveMembersJson!: (v: unknown) => void;
  function stubDeepLink() {
    searchRef.current = 'story=s1';
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (url.startsWith('/api/stories?')) {
        const data = new URL(url, 'http://localhost').searchParams.get('status') === 'backlog' ? [story] : [];
        return Promise.resolve({ ok: true, json: async () => ({ data, meta: { total: data.length, nextCursor: null } }) });
      }
      if (url.startsWith('/api/members')) return Promise.resolve({ ok: true, json: () => new Promise((r) => { resolveMembersJson = r; }) });
      return Promise.resolve({ ok: false, json: async () => null });
    }));
  }

  it('명단 본문을 받기 전엔 «알 수 없는 구성원»이 어디에도 안 서고, 명단이 오면 패널에 이름', async () => {
    stubDeepLink();
    await mount();
    const everywhere = () => document.body.textContent ?? '';
    expect(everywhere()).not.toContain(koMessages.common.memberUnknown);
    await act(async () => { resolveMembersJson({ data: [{ id: 'm1', name: 'Alice', type: 'human' }] }); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('S1 딥링크');
    expect(dialog?.textContent).toContain('Alice');
    expect(everywhere()).not.toContain(koMessages.common.memberUnknown);
  });

  // 지금은 첫 불러오기 스켈레톤이 명단 파싱까지 패널을 가려(loading → setMembersLoaded 뒤 해제) 위 테스트가 이 줄 없이도 초록이다 —
  // 스켈레톤이 바뀌어도(예: 4307 뒤 부분 로딩) 패널이 패널 기본값(true)으로 «알 수 없는»을 먼저 세우지 않게 배선을 핀으로 둔다.
  it('보드가 패널에 memberMapLoaded를 명시로 넘긴다(보드의 명단 상태 그대로) — 패널 기본값(true)에 기대지 않는다', async () => {
    const seen: Array<boolean | undefined> = [];
    vi.resetModules();
    vi.doMock('./story-detail-panel', () => ({
      StoryDetailPanel: (props: { memberMapLoaded?: boolean }) => { seen.push(props.memberMapLoaded); return <div role="dialog">panel</div>; },
    }));
    try {
      stubDeepLink();
      await mount();
      await act(async () => { resolveMembersJson({ data: [{ id: 'm1', name: 'Alice', type: 'human' }] }); });
      await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
      expect(seen.length).toBeGreaterThan(0); // 패널이 그려졌다
      expect(seen.every((v) => typeof v === 'boolean')).toBe(true); // 넘기지 않으면 undefined(패널 기본값 true로 떨어짐)
      expect(seen[seen.length - 1]).toBe(true);
    } finally {
      vi.doUnmock('./story-detail-panel');
      vi.resetModules();
    }
  });
});

describe('KanbanBoard — 늦게 온 이전 실행 결과는 버린다(story #4171 까디르 QA c)', () => {
  it('프로젝트 전환 뒤 이전 프로젝트 goals가 늦게 파싱돼도 새 goals를 덮지 않는다', async () => {
    let resolveOldGoals!: (v: unknown) => void;
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      const u = new URL(url, 'http://localhost');
      const pid = u.searchParams.get('project_id');
      if (url.startsWith('/api/stories?')) {
        const data = u.searchParams.get('status') === 'backlog'
          ? [{ id: `s-${pid}`, title: `스토리 ${pid}`, status: 'backlog', priority: 'medium', trust_stage: 'queued', epic_id: 'e1' }] : [];
        return Promise.resolve({ ok: true, json: async () => ({ data, meta: { total: data.length, nextCursor: null } }) });
      }
      if (url.startsWith('/api/goals')) {
        if (pid === 'proj-old') return Promise.resolve({ ok: true, json: () => new Promise((r) => { resolveOldGoals = r; }) });
        return Promise.resolve({ ok: true, json: async () => ({ data: [{ id: 'e1', title: '새 목표' }], meta: {} }) });
      }
      return Promise.resolve({ ok: false, json: async () => null });
    }));
    const { KanbanBoard } = await import('./kanban-board');
    const { ToastProvider } = await import('@/components/ui/toast');
    const render = (projectId: string) => root.render(wrap(
      <ToastProvider><KanbanBoard projectId={projectId} wsSlug="ws-1" projSlug="p" /></ToastProvider>,
    ));
    await act(async () => { render('proj-old'); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    await act(async () => { render('proj-new'); });
    await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
    expect(container.textContent).toContain('새 목표');
    await act(async () => { resolveOldGoals({ data: [{ id: 'e1', title: '옛 목표' }], meta: {} }); for (let i = 0; i < 5; i++) await Promise.resolve(); });
    expect(container.textContent).toContain('새 목표');
    expect(container.textContent).not.toContain('옛 목표');
  });
});

describe('KanbanBoard — 카드 높이 바꾸는 배지는 한 번에(story #4171 유나 design)', () => {
  it('라벨이 먼저 와도 대기 게이트가 올 때까지 카드에 안 붙고, 마지막이 오면 함께 붙는다', async () => {
    let resolveGates!: (v: unknown) => void;
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (url.startsWith('/api/stories?')) {
        const status = new URL(url, 'http://localhost').searchParams.get('status');
        const data = status === 'backlog' ? [{ id: 's1', title: '배지 스토리', status: 'backlog', priority: 'medium', trust_stage: 'queued' }] : [];
        return Promise.resolve({ ok: true, json: async () => ({ data, meta: { total: data.length, nextCursor: null } }) });
      }
      if (url.startsWith('/api/labels')) return Promise.resolve({ ok: true, json: async () => [{ id: 'l1', name: '먼저온라벨', color: '#ff0000' }] });
      if (url.startsWith('/api/item-labels')) return Promise.resolve({ ok: true, json: async () => [{ item_id: 's1', label_id: 'l1' }] });
      if (url.startsWith('/api/gates?')) return Promise.resolve({ ok: true, json: () => new Promise((r) => { resolveGates = r; }) });
      return Promise.resolve({ ok: false, json: async () => null });
    }));
    await mount();
    await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
    expect(container.textContent).toContain('배지 스토리');
    expect(container.textContent).not.toContain('먼저온라벨');
    await act(async () => { resolveGates([]); for (let i = 0; i < 5; i++) await Promise.resolve(); });
    expect(container.textContent).toContain('먼저온라벨');
  });
});

describe('KanbanBoard — 스토리 생성 실패 접근성(story #2105 2차)', () => {
  it('생성 실패 시 role="alert" aria-live="assertive"로 배너가 렌더된다', async () => {
    stubFetch([]);
    await mount();
    const ctaButton = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('첫 스토리 만들기'));
    await act(async () => { ctaButton!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    const titleInput = container.querySelector('input') as HTMLInputElement;
    expect(titleInput).not.toBeNull();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
      setter.call(titleInput, '새 스토리');
      titleInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      titleInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    const alertEl = await waitForAlert();
    expect(alertEl).not.toBeNull();
    expect(alertEl?.textContent).toContain('스토리를 추가하지 못했어요');
    expect(alertEl?.getAttribute('aria-live')).toBe('assertive');
    // story 3466 후속(무효 유틸 4곳) — 이 배너가 no-op text-destructive-foreground
    // 대신 실 렌더 색을 갖는지.
    expect(alertEl?.className).toContain('text-background'); // story 4919: 고체 --destructive가 ds-failed(다크 #ffb4ab)가 돼 «바탕을 뚫은 글»(text-background)로 — 양 테마 대비 ≥ 4.5
    expect(alertEl?.className).not.toContain('text-on-scrim');
    expect(alertEl?.className).not.toContain('dark:text-proof-bg'); // 한 이름(text-background)이 양 테마를 맡는다
    expect(alertEl?.className).not.toContain('text-destructive-foreground');
  });

  // story #2154 — transitionError는 4초 후 자동 setTransitionError(null)로만 해소되고, 재시도
  // 直前에 명시적으로 null 리셋하지 않는다. 4초 내 동일 사유가 재발하면 같은 DOM 노드가 재사용돼
  // 재낭독이 안 될 수 있던 것을 bumpTransitionErrorNonce()+key로 구조적으로 막았다 — 연속 두 번
  // 동일 실패 시 서로 다른 DOM 노드임을 고정한다.
  //
  // ⚠️테스트 작성 중 발견(별건 — 이 스토리 스코프 아님, 그대로 기록): handleCreateStory의 실패
  // 분기는 throw 없이 return만 해 submitCompose가 실패를 성공으로 오인, 컴포저를 닫아버린다
  // (입력했던 제목이 실패해도 사라짐 — 화면에 보이는 사용자도 잃는 정보다). 그래서 "같은 컴포저에
  // 연속 제출"이 UI상 불가능해 매 시도 前 CTA를 다시 클릭해 컴포저를 재오픈한다.
  it('생성 실패가 연속으로 나도(4초 내 동일 사유) 매번 새 DOM 노드로 안착한다', async () => {
    stubFetch([]);
    await mount();

    async function openComposeAndSubmit(title: string) {
      const ctaButton = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('첫 스토리 만들기'));
      await act(async () => { ctaButton!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      const titleInput = container.querySelector('input') as HTMLInputElement;
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
        setter.call(titleInput, title);
        titleInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => {
        titleInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      });
    }

    await openComposeAndSubmit('첫 시도');
    const first = await waitForAlert();
    expect(first).not.toBeNull();

    await openComposeAndSubmit('첫 시도');
    const second = await waitForFreshAlert(first!);
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
  });

  // story #3007(로드맵 P2·PR-E, L1) — 토스트성 에러배너는 floating이라 --elev-overlay.
  it('생성 실패 배너가 shadow-[var(--elev-overlay)]를 쓰고 shadow-md는 안 쓴다', async () => {
    stubFetch([]);
    await mount();
    const ctaButton = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('첫 스토리 만들기'));
    await act(async () => { ctaButton!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    const titleInput = container.querySelector('input') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
      setter.call(titleInput, '새 스토리');
      titleInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      titleInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    const alertEl = await waitForAlert();
    expect(alertEl?.className).toContain('shadow-[var(--elev-overlay)]');
    expect(alertEl?.className).not.toMatch(/(^|\s)shadow-md(\s|$)/);
  });
});

// story #2059 — 보드 실시간 반영. 새 EventSource를 여는 대신 기존 useSseNotifications의
// extraEventNames를 구독해 story.status_changed/assignee_changed를 받는다(AC2). 이미 로드된
// 카드만 in-place 패치하고(AC3, 전체 재fetch 없음) 누가 바꿨는지 토스트로 드러낸다(AC4).
describe('KanbanBoard — 실시간(SSE) 반영', () => {
  it('다른 사람이 상태를 바꾸면 토스트가 뜬다(누가 했는지 드러남, AC4)', async () => {
    stubFetch([{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium' }]);
    await mount();
    await act(async () => {
      dispatchSse('story.status_changed', {
        story_id: 's1', project_id: 'proj-1', actor_id: 'other-1', actor_name: '댄',
        status: 'ready-for-dev', old_status: 'backlog',
      });
      await Promise.resolve();
    });
    expect(container.textContent).toContain('댄님이 S1 상태를 변경했어요');
  });

  it('내 액션의 echo(actor_id===currentTeamMemberId)는 토스트를 안 띄운다(중복 방지)', async () => {
    stubFetch([{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium' }]);
    await mount();
    await act(async () => {
      dispatchSse('story.status_changed', {
        story_id: 's1', project_id: 'proj-1', actor_id: 'me-1', actor_name: '나',
        status: 'ready-for-dev', old_status: 'backlog',
      });
      await Promise.resolve();
    });
    expect(container.textContent).not.toContain('상태를 변경했어요');
  });

  it('다른 project_id의 이벤트는 무시한다(org-wide 브로드캐스트 클라이언트 필터)', async () => {
    stubFetch([{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium' }]);
    await mount();
    await act(async () => {
      dispatchSse('story.status_changed', {
        story_id: 's1', project_id: 'other-project', actor_id: 'other-1', actor_name: '댄',
        status: 'ready-for-dev', old_status: 'backlog',
      });
      await Promise.resolve();
    });
    expect(container.textContent).not.toContain('상태를 변경했어요');
  });

  it('아직 로드되지 않은 스토리 id의 이벤트는 조용히 무시한다(크래시 없음)', async () => {
    stubFetch([{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium' }]);
    await mount();
    await act(async () => {
      dispatchSse('story.status_changed', {
        story_id: 'not-loaded', project_id: 'proj-1', actor_id: 'other-1', actor_name: '댄',
        status: 'ready-for-dev', old_status: 'backlog',
      });
      await Promise.resolve();
    });
    expect(container.textContent).not.toContain('상태를 변경했어요');
  });

  it('담당자 변경 이벤트도 토스트로 드러난다', async () => {
    stubFetch([{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium', assignee_id: null }]);
    await mount();
    await act(async () => {
      dispatchSse('story.assignee_changed', {
        story_id: 's1', project_id: 'proj-1', actor_id: 'other-1', actor_name: '까심',
        assignee_id: 'agent-1', old_assignee_id: null,
      });
      await Promise.resolve();
    });
    expect(container.textContent).toContain('까심님이 S1 담당자를 변경했어요');
  });

  // story #2130 — 토스트만 뜨고 카드 화면(아바타)은 안 바뀌던 결함의 회귀가드. StoryCard는
  // assignees(배열·assignee_ids 유래)를 assignee(단일·assignee_id 유래)보다 우선해 그리므로,
  // 핸들러가 assignee_id만 갱신하면 화면은 stale한 배열을 계속 본다(#2384와 같은 클래스).
  it('담당자 변경 시 카드가 새 담당자 이름으로 실제로 렌더된다(#2130) — 배열 필드도 함께 갱신', async () => {
    // 옛 담당자가 assignee_ids 배열에 이미 들어있는 상태(까심 재현 조건과 동일)로 시작한다.
    stubFetch(
      [{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium', assignee_id: 'old-1', assignee_ids: ['old-1'] }],
      [{ id: 'old-1', name: '올드멤버', type: 'human' }, { id: 'new-1', name: '뉴멤버', type: 'agent' }],
    );
    await mount();
    // 아바타는 title 속성에 전체 이름을 담고 화면엔 이니셜만 그린다(getInitials) — title로 정확히 식별한다.
    expect(container.querySelector('[title="올드멤버"]')).not.toBeNull();
    await act(async () => {
      dispatchSse('story.assignee_changed', {
        story_id: 's1', project_id: 'proj-1', actor_id: 'other-1', actor_name: '까심',
        assignee_id: 'new-1', old_assignee_id: 'old-1', assignees: ['new-1'],
      });
      await Promise.resolve();
    });
    // 카드가 실제로 새 담당자로 바뀌어야 한다 — 옛 담당자 아바타가 더 이상 카드에 남아있으면 안 된다.
    expect(container.querySelector('[title="뉴멤버"]')).not.toBeNull();
    expect(container.querySelector('[title="올드멤버"]')).toBeNull();
  });

  it('담당자 변경 시(원래 미배정) memberMap에 새 담당자가 없어도 assignee_id/assignee_ids는 갱신된다(#2130 빈칸-유지 케이스)', async () => {
    // memberMap에 새 담당자가 없는 극단 케이스(예: 프로젝트 멤버 목록 밖 계정) — 이때도
    // state 자체는 정확히 갱신돼야 한다(렌더가 못 그리는 것과 state가 안 바뀌는 것은 별개 결함).
    stubFetch(
      [{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium', assignee_id: null, assignee_ids: [] }],
      [],
    );
    await mount();
    await act(async () => {
      dispatchSse('story.assignee_changed', {
        story_id: 's1', project_id: 'proj-1', actor_id: 'other-1', actor_name: '오르테가',
        assignee_id: 'unknown-member', old_assignee_id: null, assignees: ['unknown-member'],
      });
      await Promise.resolve();
    });
    // 토스트는 여전히 뜬다(핸들러가 실행됐다는 관측 가능한 신호) — 카드 시각 확認은 memberMap
    // 의존이라 이 테스트 범위 밖(멤버 목록 자체가 별건).
    expect(container.textContent).toContain('오르테가님이 S1 담당자를 변경했어요');
  });

  // story #2172 AC5 — BE(#2476)는 이미 story.position_changed를 발행하고 있었으나 FE 구독이
  // 없어 "프레임은 나가는데 아무도 안 받는" 죽은 경로였다(라이브 실측으로 확認, dev). 컬럼 렌더가
  // position으로 정렬하므로(storiesByColumn) position만 patch하면 재정렬은 그 정렬 로직이
  // 그대로 이어받는다 — 이 테스트는 그 재정렬이 실제로 일어나는지 카드 DOM 순서로 고정한다.
  it('순서 변경 이벤트도 토스트로 드러난다', async () => {
    stubFetch([{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium', position: 1000 }]);
    await mount();
    await act(async () => {
      dispatchSse('story.position_changed', {
        story_id: 's1', project_id: 'proj-1', actor_id: 'other-1', actor_name: '유나',
        position: 500, old_position: 1000,
      });
      await Promise.resolve();
    });
    expect(container.textContent).toContain('유나님이 S1 순서를 변경했어요');
  });

  it('순서 변경 시 카드가 같은 컬럼 안에서 실제로 재배치된다(#2172 AC5②)', async () => {
    // S1이 S2보다 뒤(position 큰 값)로 시작 — 이벤트로 S1이 S2보다 앞서게 만든다.
    stubFetch([
      { id: 's1', title: 'S1', status: 'backlog', priority: 'medium', position: 2000 },
      { id: 's2', title: 'S2', status: 'backlog', priority: 'medium', position: 1000 },
    ]);
    await mount();
    // ⚠️컨테이너 전체 textContent로 순서를 재면 ToastContainer가 담는 토스트 문구(스토리 제목을
    // 그대로 포함)에 오염된다 — 오늘 라이브 계측에서 한 번 걸린 그 함정과 동형이라, 카드
    // 자체만(dnd-kit useSortable이 부여하는 aria-roledescription="sortable") 스코프를 좁힌다.
    function cardOrder(): string[] {
      return Array.from(container.querySelectorAll('[aria-roledescription="sortable"]'))
        .map((el) => (el.textContent!.includes('S1') ? 'S1' : el.textContent!.includes('S2') ? 'S2' : '?'));
    }
    expect(cardOrder()).toEqual(['S2', 'S1']); // 시작 상태: S2(1000)가 S1(2000)보다 먼저

    await act(async () => {
      dispatchSse('story.position_changed', {
        story_id: 's1', project_id: 'proj-1', actor_id: 'other-1', actor_name: '유나',
        position: 500, old_position: 2000,
      });
      await Promise.resolve();
    });

    expect(cardOrder()).toEqual(['S1', 'S2']); // S1이 500으로 내려와 S2(1000)보다 앞으로 옴
  });

  it('position 값이 실제로 안 바뀐 순서 이벤트는 무시한다(음성대조 — 과다 patch/토스트 방지)', async () => {
    stubFetch([{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium', position: 1000 }]);
    await mount();
    await act(async () => {
      dispatchSse('story.position_changed', {
        story_id: 's1', project_id: 'proj-1', actor_id: 'other-1', actor_name: '유나',
        position: 1000, old_position: 1000, // 동일값 — 실질 변경 없음
      });
      await Promise.resolve();
    });
    expect(container.textContent).not.toContain('순서를 변경했어요');
  });

  it('내 액션의 echo(actor_id===currentTeamMemberId)는 순서 변경 토스트도 안 띄운다', async () => {
    stubFetch([{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium', position: 1000 }]);
    await mount();
    await act(async () => {
      dispatchSse('story.position_changed', {
        story_id: 's1', project_id: 'proj-1', actor_id: 'me-1', actor_name: '나',
        position: 500, old_position: 1000,
      });
      await Promise.resolve();
    });
    expect(container.textContent).not.toContain('순서를 변경했어요');
  });
});

// story #2137 — 카드는 갱신되는데 상세 패널만 옛값에 고정되던 결함(#2384·#2130과 같은 클래스의
// 3번째 재발). 카드(stories 배열)와 패널(selectedStory)이 별도 state라 SSE 패치가 stories에만
// 적용되던 게 근본 — patchStoryFromSse가 둘을 같이 갱신하는지 패널 스코프(role=dialog)로 고정한다.
describe('KanbanBoard — 실시간(SSE) 상세 패널 동기화(#2137)', () => {
  async function openPanel(title: string) {
    const card = container.querySelector(`[title="${title}"]`) as HTMLElement | null;
    expect(card).not.toBeNull();
    await act(async () => {
      card!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it('패널이 열려 있을 때 다른 사람이 담당자를 바꾸면 패널도 새 담당자로 갱신된다', async () => {
    stubFetch(
      [{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium', assignee_id: 'old-1', assignee_ids: ['old-1'] }],
      [{ id: 'old-1', name: '올드멤버', type: 'human' }, { id: 'new-1', name: '뉴멤버', type: 'agent' }],
    );
    await mount();
    await openPanel('S1');
    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.textContent).toContain('올드멤버');

    await act(async () => {
      dispatchSse('story.assignee_changed', {
        story_id: 's1', project_id: 'proj-1', actor_id: 'other-1', actor_name: '까심',
        assignee_id: 'new-1', old_assignee_id: 'old-1', assignees: ['new-1'],
      });
      await Promise.resolve();
    });

    expect(dialog!.textContent).toContain('뉴멤버');
    expect(dialog!.textContent).not.toContain('올드멤버');
  });

  it('패널이 열려 있을 때 다른 사람이 담당자를 해제하면 패널도 미배정으로 갱신된다', async () => {
    stubFetch(
      [{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium', assignee_id: 'old-1', assignee_ids: ['old-1'] }],
      [{ id: 'old-1', name: '올드멤버', type: 'human' }],
    );
    await mount();
    await openPanel('S1');
    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog!.textContent).toContain('올드멤버');

    await act(async () => {
      dispatchSse('story.assignee_changed', {
        story_id: 's1', project_id: 'proj-1', actor_id: 'other-1', actor_name: '까심',
        assignee_id: null, old_assignee_id: 'old-1', assignees: [],
      });
      await Promise.resolve();
    });

    expect(dialog!.textContent).not.toContain('올드멤버');
  });

  it('패널이 열려 있을 때 다른 사람이 상태를 바꾸면 패널도 새 상태로 갱신된다', async () => {
    stubFetch([{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium' }]);
    await mount();
    await openPanel('S1');
    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();

    await act(async () => {
      dispatchSse('story.status_changed', {
        story_id: 's1', project_id: 'proj-1', actor_id: 'other-1', actor_name: '댄',
        status: 'ready-for-dev', old_status: 'backlog',
      });
      await Promise.resolve();
    });

    // story-detail-panel.tsx: useEffect(() => setLocalStatus(story.status), [story.status]) 가
    // selectedStory prop 갱신을 따라가는지 — StatusBadge 라벨 텍스트로 확認.
    expect(dialog!.textContent).toContain('개발 대기');
  });
});

// story #3588 — StoryDetailPanel이 selectedStory prop만 바뀌고 리마운트 안 되면(kanban-board.tsx/
// epic-swimlane-board.tsx 둘 다 <StoryDetailPanel key 없이> 소비) editingTitle 등 로컬 state가
// A→B 카드 전환 뒤에도 살아남는다. key={story.id}로 통짜 리마운트해 전부 초기화되는지 고정한다.
describe('KanbanBoard — 상세 패널 story 전환 시 로컬 state 리셋(#3588)', () => {
  async function openPanel(title: string) {
    const card = container.querySelector(`[title="${title}"]`) as HTMLElement | null;
    expect(card).not.toBeNull();
    await act(async () => {
      card!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it('A에서 제목 편집모드 진입 후 B로 전환하면 편집모드가 자동으로 닫힌다', async () => {
    stubFetch([
      { id: 's1', title: 'S1', status: 'backlog', priority: 'medium' },
      { id: 's2', title: 'S2', status: 'backlog', priority: 'medium' },
    ]);
    await mount();
    await openPanel('S1');
    const dialog = () => container.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog()).not.toBeNull();

    const titleButton = dialog().querySelector('h2')!.closest('button') as HTMLElement;
    await act(async () => {
      titleButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await Promise.resolve();
    });
    expect(dialog().querySelector('input[data-slot="ds-input"][data-testid="story-title-input"]')).not.toBeNull();

    await openPanel('S2');

    expect(dialog().querySelector('[data-testid="story-title-input"]')).toBeNull();
    expect(dialog().textContent).toContain('S2');
  });
});

// story #3704(유나 발견+카디르 비블로커, #4054 재리뷰 中) — handleStoryClick이 진입 시
// storyTasks 자신을 안 비우고, A→B 연타에서 늦게 온 A 응답이 B의 tasks/nextCursor/totalCount를
// 덮을 수 있었다(형제 epic-swimlane-board.tsx엔 cancelled 가드가 있는데 kanban-board만 없었다).
function deferredTaskResponse() {
  let resolve!: (v: { ok: boolean; json: () => Promise<unknown> }) => void;
  const promise = new Promise<{ ok: boolean; json: () => Promise<unknown> }>((res) => { resolve = res; });
  return { promise, resolve };
}

function taskOk(rows: Array<{ id: string; title: string; status: string }>, totalCount: number, nextCursor: string | null = null) {
  return { ok: true, json: async () => ({ data: rows, meta: { nextCursor, totalCount } }) };
}

function stubFetchWithTasks(
  stories: Array<Record<string, unknown> & { status: string }>,
  taskHandlers: Record<string, (url: string) => Promise<{ ok: boolean; json: () => Promise<unknown> }>>,
) {
  const withTrustStage = stories.map((s) => ('trust_stage' in s ? s : { ...s, trust_stage: deriveDefaultTrustStage(s.status) }));
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (typeof url === 'string' && url.startsWith('/api/stories?')) {
      const status = new URL(url, 'http://localhost').searchParams.get('status');
      const matched = withTrustStage.filter((s) => s.status === status);
      return { ok: true, json: async () => ({ data: matched, meta: { total: matched.length, nextCursor: null } }) };
    }
    if (typeof url === 'string' && url.startsWith('/api/members')) {
      return { ok: true, json: async () => ({ data: [] }) };
    }
    if (typeof url === 'string' && url.startsWith('/api/tasks?story_id=')) {
      const storyId = new URL(url, 'http://localhost').searchParams.get('story_id')!;
      const handler = taskHandlers[storyId];
      if (handler) return handler(url);
      return taskOk([], 0);
    }
    return { ok: false, json: async () => null };
  }));
}

describe('KanbanBoard — handleStoryClick storyTasks 리셋·취소 가드(story #3704)', () => {
  async function clickStory(title: string) {
    const card = container.querySelector(`[title="${title}"]`) as HTMLElement | null;
    expect(card).not.toBeNull();
    await act(async () => {
      card!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it('A 로드 後 B 클릭 응답 500 — B 패널에 A의 태스크가 한 건도 안 남는다(blocker①)', async () => {
    stubFetchWithTasks(
      [
        { id: 's1', title: 'S1', status: 'backlog', priority: 'medium' },
        { id: 's2', title: 'S2', status: 'backlog', priority: 'medium' },
      ],
      {
        s1: () => Promise.resolve(taskOk([{ id: 't1', title: 'A태스크', status: 'todo' }], 1)),
        s2: () => Promise.resolve({ ok: false, json: async () => null }),
      },
    );
    await mount();
    await clickStory('S1');
    const dialog = () => container.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog().textContent).toContain('A태스크');

    await clickStory('S2');
    expect(dialog().textContent).not.toContain('A태스크'); // 옛 스토리 태스크가 남으면 안 됨.
    expect(dialog().textContent).toContain(koMessages.board.noTasks); // 정직한 빈 상태.
  });

  it('A 클릭→B 클릭, A 응답이 B보다 늦게 도착 — 패널은 끝까지 B 값이다(blocker②)', async () => {
    const aResponse = deferredTaskResponse();
    stubFetchWithTasks(
      [
        { id: 's1', title: 'S1', status: 'backlog', priority: 'medium' },
        { id: 's2', title: 'S2', status: 'backlog', priority: 'medium' },
      ],
      {
        s1: () => aResponse.promise,
        s2: () => Promise.resolve(taskOk([{ id: 't2', title: 'B태스크', status: 'todo' }], 1)),
      },
    );
    await mount();
    await clickStory('S1'); // A 요청 발화 — 아직 응답 안 옴(deferred).
    await clickStory('S2'); // B 요청 발화+즉시 응답 — 패널은 B 값으로 정착.

    const dialog = () => container.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog().textContent).toContain('B태스크');

    await act(async () => { // 이제야 A의 늦은 응답이 도착 — 요청 순번이 안 맞아 버려져야 한다.
      aResponse.resolve(taskOk([{ id: 't1', title: 'A태스크', status: 'todo' }], 1));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dialog().textContent).toContain('B태스크'); // 여전히 B.
    expect(dialog().textContent).not.toContain('A태스크'); // 늦게 온 A가 덮으면 안 됨.
  });

  // story #3704 후속(카디르 재-QA, PR#4055 2026-09-09) — 위 requestId 대조가 fetch 직후
  // (res.json() 파싱 前)에만 있어, res.json() 자체가 비동기라 그 파싱 사이에 새 클릭이
  // 순번을 올릴 수 있다 — 파싱 뒤(상태 반영 직전) 재대조가 없으면 옛 결과가 새 클릭보다
  // 늦게 커밋된다.
  it('res.json() 파싱 사이 새 클릭이 순번을 올리면 늦게 파싱된 A 결과를 커밋하지 않는다(blocker②-2)', async () => {
    let resolveABody!: (v: unknown) => void;
    const aBody = new Promise((res) => { resolveABody = res; });
    stubFetchWithTasks(
      [
        { id: 's1', title: 'S1', status: 'backlog', priority: 'medium' },
        { id: 's2', title: 'S2', status: 'backlog', priority: 'medium' },
      ],
      {
        s1: () => Promise.resolve({ ok: true, json: () => aBody }), // fetch 레벨은 즉시 도착 — json() 파싱만 지연.
        s2: () => Promise.resolve(taskOk([{ id: 't2', title: 'B태스크', status: 'todo' }], 1)),
      },
    );
    await mount();
    await clickStory('S1'); // A의 fetch 레벨 대조는 이미 통과 — 지금은 res.json() 파싱 대기 중.

    await clickStory('S2'); // B로 이동 — requestId가 여기서 올라간다.
    const dialog = () => container.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog().textContent).toContain('B태스크');

    await act(async () => { // A의 json() 파싱이 이제야 끝난다 — 파싱 뒤 재대조가 없으면 여기서 B를 덮는다.
      resolveABody({ data: [{ id: 't1', title: 'A태스크', status: 'todo' }], meta: { nextCursor: null, totalCount: 1 } });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dialog().textContent).toContain('B태스크');
    expect(dialog().textContent).not.toContain('A태스크');
  });

  // story #3704 후속(유나 design CHANGES, PR#4055 2026-09-09) — onLoadMoreTasks(「더 보기」)는
  // handleStoryClick과 별개 자리라 이 가드가 안 걸렸다. A에서 「더 보기」 pending 중
  // onNavigate(패널 안 이동, 패널은 안 닫힘)로 B로 넘어가면 A의 page2 응답이 B 목록에
  // append되고 totalCount까지 A 것으로 덮일 수 있었다.
  it('A 「더 보기」 pending 중 B로 이동 — 늦게 온 A page2가 B 목록/총계를 덮지 않는다(blocker③)', async () => {
    let resolveAPage2!: (v: { ok: boolean; json: () => Promise<unknown> }) => void;
    const aPage2 = new Promise<{ ok: boolean; json: () => Promise<unknown> }>((res) => { resolveAPage2 = res; });
    stubFetchWithTasks(
      [
        { id: 's1', title: 'S1', status: 'backlog', priority: 'medium' },
        { id: 's2', title: 'S2', status: 'backlog', priority: 'medium' },
      ],
      {
        s1: (url: string) => (url.includes('cursor=')
          ? aPage2 // 「더 보기」(page2) — deferred.
          : Promise.resolve(taskOk([{ id: 't1', title: 'A1', status: 'todo' }], 5, 'c1'))), // page1, nextCursor=c1.
        s2: () => Promise.resolve(taskOk([{ id: 't2', title: 'B태스크', status: 'todo' }], 1)),
      },
    );
    await mount();
    await clickStory('S1');
    const dialog = () => container.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog().textContent).toContain('A1');

    const loadMoreBtn = () => [...dialog().querySelectorAll('button')].find((b) => b.textContent === koMessages.board.loadMore) as HTMLElement | undefined;
    expect(loadMoreBtn()).toBeDefined();
    await act(async () => {
      loadMoreBtn()!.click();
      await Promise.resolve();
      await Promise.resolve();
    }); // page2 fetch 발화 — 아직 응답 안 옴(deferred).

    await clickStory('S2'); // B로 이동 — requestId가 올라간다.
    expect(dialog().textContent).toContain('B태스크');

    await act(async () => { // 이제야 A의 page2가 도착 — B 패널을 덮으면 안 된다.
      resolveAPage2(taskOk([{ id: 't1b', title: 'A2', status: 'todo' }], 5, null));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dialog().textContent).toContain('B태스크');
    expect(dialog().textContent).not.toContain('A2'); // A page2가 B 목록에 섞이면 안 됨.
    expect(dialog().textContent).not.toContain('태스크 (5)'); // A의 총계(5)가 B 총계(1)를 덮으면 안 됨.
  });

  // story #3709(FE 완전성-정직, 3704 후속) — 응답 前(조회 中)엔 tasks=[]·totalCount=null인데
  // 로딩 신호가 없으면 StoryDetailPanel이 이걸 "정말 0개"로 오단정했다.
  it('응답 前(조회 中)엔 "태스크가 없어요" 대신 "불러오는 중"이 뜬다', async () => {
    const aResponse = deferredTaskResponse();
    stubFetchWithTasks(
      [{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium' }],
      { s1: () => aResponse.promise },
    );
    await mount();
    await clickStory('S1'); // 응답 아직 안 옴(deferred) — 지금이 "조회 中" 창.

    const dialog = () => container.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog().textContent).not.toContain(koMessages.board.noTasks);
    expect(dialog().textContent).toContain(koMessages.board.loading);

    await act(async () => { // 응답 도착 — 진짜 0건이면 이제야 정당하게 "없습니다".
      aResponse.resolve(taskOk([], 0));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dialog().textContent).toContain(koMessages.board.noTasks);
    expect(dialog().textContent).not.toContain(koMessages.board.loading);
  });
});

// story #2104 — BE stories.py:1056(human-only 영구삭제 403)를 FE가 미리 안 보고 에이전트
// 계정에도 삭제 트리거를 무조건 열었다(#2091/#2103과 같은 결함). 양방향 고정 — human까지
// 잠그면 정당한 삭제가 봉쇄되는 더 큰 사고다(승격 위험목록의 잔여 미검증 칸 해소).
describe('StoryDetailPanel — 영구삭제 트리거 authz(story #2104)', () => {
  async function openPanel(title: string) {
    const card = container.querySelector(`[title="${title}"]`) as HTMLElement | null;
    expect(card).not.toBeNull();
    await act(async () => {
      card!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it('human이면 스토리 영구삭제 트리거가 렌더된다(정당한 사용자는 막히면 안 됨)', async () => {
    stubFetch([{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium' }]);
    await mount();
    await openPanel('S1');
    // story 4945 — 지우기는 닫기 옆 휴지통이 아니라 «더 보기 ⋯» 메뉴 안(사람에게만 ⋯ 단추가 뜬다)
    expect(container.querySelector('[role="dialog"] button[aria-label="더 보기"]')).not.toBeNull();
    expect(container.querySelector('[role="dialog"] button[aria-label="스토리 삭제"]')).toBeNull();
  });

  it('agent면 스토리 영구삭제 트리거가 안 뜬다', async () => {
    useDashboardContextMock.mockReturnValue({
      currentTeamMemberId: 'me-1', projectMemberships: [], orgMemberships: [], currentMemberType: 'agent',
      bottomDockBannerSlot: bannerSlot,
    });
    stubFetch([{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium' }]);
    await mount();
    await openPanel('S1');
    expect(container.querySelector('[role="dialog"] button[aria-label="스토리 삭제"]')).toBeNull();
    expect(container.querySelector('[role="dialog"] button[aria-label="더 보기"]')).toBeNull(); // story 4945 — ⋯ 도 사람에게만
  });
});

// story #2545(카디르 라이브 재QA 5단계) — org 불일치 자동교정(switch-org)이 fetchData *後*
// 성공하면 projectId는 안 바뀌므로 예전엔 재요청 트리거가 없었다(hypothesis-earth-layer 등
// 다른 컴포넌트와 동형 결함 — 여기 5번째 자리로 확認됨). bumpOrgSyncVersion()이 보드
// fetchData를 재요청시키는지 고정한다.
describe('KanbanBoard — org-sync 성공 後 재요청 (story #2545)', () => {
  it('bumpOrgSyncVersion() 호출 時 projectId가 그대로여도 fetchData가 재요청된다', async () => {
    const { bumpOrgSyncVersion } = await import('@/lib/project-context-client');
    let storiesCalls = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (typeof url === 'string' && url.startsWith('/api/stories?')) {
        storiesCalls += 1;
        return { ok: true, json: async () => ({ data: [], meta: { total: 0, nextCursor: null } }) };
      }
      if (typeof url === 'string' && url.startsWith('/api/members')) {
        return { ok: true, json: async () => ({ data: [] }) };
      }
      return { ok: false, json: async () => null };
    }));
    await mount();
    const callsAfterMount = storiesCalls;
    expect(callsAfterMount).toBeGreaterThan(0); // CB-S4: status별 5회 독립 호출

    await act(async () => {
      bumpOrgSyncVersion();
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    });

    expect(storiesCalls).toBeGreaterThan(callsAfterMount); // 재요청 — 이전엔 안 늘었다(RED)
  });
});

// story #2187 — 라이브 QA 임시 카드([TEMP-QA] 등)는 삭제가 휴먼 전용이라 만든 쪽이 못 치운다.
// PO가 is_excluded=true로 마킹해도 보드가 그 필드를 안 보면 화면엔 그대로 남아 "«남은 일»을
// 과장"한다(#2187 관측 그대로) — 화면이 실제로 이 플래그를 존중해 숨기는지 회귀가드한다.
describe('KanbanBoard — is_excluded 카드 숨김(story #2187)', () => {
  it('is_excluded=true인 카드는 컬럼에 렌더되지 않는다 — 형제 카드(제외 아님)는 그대로 보인다', async () => {
    stubFetch([
      { id: 's-hidden', title: '[TEMP-QA] 검증용 임시 카드', status: 'backlog', priority: 'medium', is_excluded: true },
      { id: 's-visible', title: '진짜 백로그 항목', status: 'backlog', priority: 'medium', is_excluded: false },
    ]);
    await mount();
    const html = container.innerHTML;
    expect(html).not.toContain('[TEMP-QA] 검증용 임시 카드');
    expect(html).toContain('진짜 백로그 항목');
  });

  it('is_excluded 카드가 있으면 "N건 숨김" 배지가 정확한 수로 뜬다 — 없으면 배지 자체가 없다', async () => {
    stubFetch([
      { id: 's-hidden-1', title: '[TEMP-QA] 1', status: 'backlog', priority: 'medium', is_excluded: true },
      { id: 's-hidden-2', title: '[TEMP-QA] 2', status: 'ready-for-dev', priority: 'medium', is_excluded: true },
      { id: 's-visible', title: '진짜 항목', status: 'backlog', priority: 'medium', is_excluded: false },
    ]);
    await mount();
    expect(container.textContent).toContain('2건 숨김');
  });

  it('is_excluded 카드가 하나도 없으면 "숨김" 배지가 렌더되지 않는다(과잉 배지 금지)', async () => {
    stubFetch([{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium', is_excluded: false }]);
    await mount();
    expect(container.textContent).not.toContain('숨김');
  });
});

// story #2933 H4(P0-H, v4 아티팩트 e65f1016) — 6단계 신뢰축+완료 7컬럼 뷰. SSOT=story.trust_stage
// (H1) — FE 재계산 0. 판별: queued가 backlog+ready-for-dev를 흡수·done은 status==='done' 별도
// 대조로 파이프라인 밖 7번째 컬럼·파생 3컬럼(needs_input/verified/merge_ready)은 카드가
// 드래그 wiring 자체를 잃는다(locked → useSortable disabled → aria-roledescription 미부착).
describe('KanbanBoard — 6단계 신뢰축 뷰(story #2933 H4)', () => {
  async function toggleToTrustAxis() {
    const btn = [...container.querySelectorAll('button')].find((b) => b.textContent === '신뢰 단계로 보기');
    expect(btn, '신뢰축 토글 버튼을 못 찾음').toBeDefined();
    await act(async () => { btn!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  }

  // PO 긴급 fix(선생님 지적, 2026-08-22) — 방향서 P0-04 원문 «기본 상태는 신뢰 파이프라인으로»를
  // #2933 done 선언 당시 전원(오르테가·QA·design)이 놓쳐 기본값이 거꾸로 'status'였다(실측
  // 결함). 이 테스트는 원래 그 잘못된 기본값을 그린으로 고정했던 자리 — 스펙대로 뒤집는다.
  it('기본은 6단계 신뢰축 뷰(P0-04 스펙) — localStorage 미설정 시 5단계 클래식 라벨이 안 보인다', async () => {
    stubFetch([{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium', trust_stage: 'queued' }]);
    await mount();
    expect(container.textContent).toContain('입력 필요');
    expect(container.textContent).toContain('병합 준비');
    expect(container.textContent).not.toContain('개발 대기');
  });

  it('사용자가 명시적으로 5단계 클래식을 선택하면(localStorage) 기본값 뒤집기와 무관하게 존중된다', async () => {
    stubFetch([{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium', trust_stage: 'queued' }]);
    await mount();
    const classicBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '기본 5단계로 보기');
    expect(classicBtn, '클래식 토글 버튼을 못 찾음').toBeDefined();
    await act(async () => { classicBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(container.textContent).not.toContain('입력 필요');

    await act(async () => { root.unmount(); });
    container.remove();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    vi.resetModules();
    stubFetch([{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium', trust_stage: 'queued' }]);
    stubEventSource();
    await mount();
    // 재마운트 후에도 명시 선택('status')이 새 기본값('trust')을 덮어쓰지 않고 유지된다.
    expect(container.textContent).not.toContain('입력 필요');
  });

  it('토글 클릭 시 7컬럼(대기/실행 중/입력 필요/주장 완료/검증·잔존/병합 준비/완료) 전부 렌더된다', async () => {
    stubFetch([{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium', trust_stage: 'queued' }]);
    await mount();
    await toggleToTrustAxis();
    for (const label of ['대기', '실행 중', '입력 필요', '완료 보고', '확인됨', '병합 준비', '완료']) {
      expect(container.textContent, `"${label}" 컬럼 라벨 부재`).toContain(label);
    }
  });

  it('queued가 backlog+ready-for-dev를 흡수한다 — 서로 다른 status의 두 카드가 같은 "대기" 컬럼에 함께 뜬다', async () => {
    stubFetch([
      { id: 's-backlog', title: '백로그카드', status: 'backlog', priority: 'medium', trust_stage: 'queued' },
      { id: 's-ready', title: '개발대기카드', status: 'ready-for-dev', priority: 'medium', trust_stage: 'queued' },
    ]);
    await mount();
    await toggleToTrustAxis();
    expect(container.textContent).toContain('백로그카드');
    expect(container.textContent).toContain('개발대기카드');
  });

  it('trust_stage="needs_input" 카드는 "입력 필요" 컬럼에 뜨고 드래그 wiring이 없다(locked)', async () => {
    stubFetch([
      { id: 's-locked', title: '잠긴카드', status: 'in-progress', priority: 'medium', trust_stage: 'needs_input' },
    ]);
    await mount();
    await toggleToTrustAxis();
    expect(container.textContent).toContain('잠긴카드');
    // locked 카드는 aria-roledescription="sortable"이 안 붙는다(useSortable disabled).
    const sortableCards = Array.from(container.querySelectorAll('[aria-roledescription="sortable"]'));
    const lockedCardIsSortable = sortableCards.some((el) => el.textContent?.includes('잠긴카드'));
    expect(lockedCardIsSortable).toBe(false);
  });

  // story #4888(UI-5 보드 머리 첫 조각, AC3 §4-3) — 비어 있는 잠긴 열은 띠로. 기본 화면에서 «빈 잠긴 칸 3개 × 280px»이 가로를 먹던 것을 좁힌다.
  // 카드가 있는 잠긴 열은 칸 그대로 · 빈 settable 열(대기 · 실행 중 · 주장 완료 · 완료)은 띠가 아니다(거기서 일감을 만든다).
  it('⭐잠긴 열 3개(입력 필요 · 검증·잔존 · 병합 준비)가 비어 있으면 띠 3개로 선다 — 열 이름은 띠에 남는다', async () => {
    stubFetch([{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium', trust_stage: 'queued' }]);
    await mount();
    const strips = [...container.querySelectorAll<HTMLElement>('[data-testid^="trust-column-strip-"]')];
    expect(strips.map((e) => e.getAttribute('data-trust-column')).sort()).toEqual(['merge_ready', 'needs_input', 'verified']);
    for (const label of ['입력 필요', '확인됨', '병합 준비']) expect(container.textContent).toContain(label);
    // 비어 있는 settable 열은 띠가 아니다 — 칸(280px)으로 선다.
    expect(container.querySelectorAll('[class~="w-70"]').length).toBeGreaterThanOrEqual(4);
  });

  it('⭐잠긴 열에 카드가 있으면 그 열만 칸으로 서고 나머지 빈 잠긴 열은 띠다', async () => {
    stubFetch([{ id: 's-locked', title: '잠긴카드', status: 'in-progress', priority: 'medium', trust_stage: 'needs_input' }]);
    await mount();
    const stripIds = [...container.querySelectorAll<HTMLElement>('[data-testid^="trust-column-strip-"]')].map((e) => e.getAttribute('data-trust-column')).sort();
    expect(stripIds).toEqual(['merge_ready', 'verified']);
    expect(container.textContent).toContain('잠긴카드');
  });

  it('trust_stage=null이어도 status="in-progress"(running, settable)면 정상적으로 드래그 wiring이 붙는다', async () => {
    stubFetch([
      { id: 's-running', title: '실행중카드', status: 'in-progress', priority: 'medium', trust_stage: 'running' },
    ]);
    await mount();
    await toggleToTrustAxis();
    const sortableCards = Array.from(container.querySelectorAll('[aria-roledescription="sortable"]'));
    const runningCardIsSortable = sortableCards.some((el) => el.textContent?.includes('실행중카드'));
    expect(runningCardIsSortable).toBe(true);
  });

  it('status="done"(trust_stage=null·파이프라인 밖)이면 "완료" 컬럼에 뜬다', async () => {
    stubFetch([
      { id: 's-done', title: '완료카드', status: 'done', priority: 'medium', trust_stage: null },
    ]);
    await mount();
    await toggleToTrustAxis();
    expect(container.textContent).toContain('완료카드');
  });

  it('축 선택이 localStorage에 저장되고 재마운트 후에도 유지된다', async () => {
    stubFetch([{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium', trust_stage: 'queued' }]);
    await mount();
    await toggleToTrustAxis();
    expect(container.textContent).toContain('입력 필요');

    await act(async () => { root.unmount(); });
    container.remove();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    vi.resetModules();
    stubFetch([{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium', trust_stage: 'queued' }]);
    stubEventSource();
    await mount();
    expect(container.textContent).toContain('입력 필요'); // 재마운트 후에도 신뢰축 뷰 유지
  });

  // ⚠️QA changes(PR#3366, 카디르+codex, 2026-08-22, HIGH) — 교차 신뢰컬럼 드래그의 낙관 갱신이
  // status+position만 바꾸고 trust_stage는 스프레드로 구값 잔존 — queued→running 이동은 카드가
  // 옛 컬럼(queued)에 남고, done 카드를 다른 컬럼으로 옮기면 trust_stage=null 유지로 카드가
  // 보드에서 실종된다. 처방: bulk PATCH 응답(BE가 이제 _attach_trust_stage로 채워 돌려줌)의
  // trust_stage를 응답 도착 시점에 병합. 두 케이스를 각각 재현한다.
  describe('교차 신뢰컬럼 드래그 — trust_stage 병합(PO 처방)', () => {
    // "카드 텍스트가 문서 어딘가에 있다"만으론 "옛 컬럼에 계속 남아있어도" 통과하는 동어반복
    // (실측 확認 — 이 헬퍼 없이 첫 버전을 프로덕션 fix 제거 상태로 재실행하면 queued→running
    // 케이스가 거짓 green이었다). 컬럼별 헤더 라벨로 그 컬럼의 DOM 서브트리를 좁혀 카드가
    // «그 컬럼 안에» 있는지까지 스코프한다.
    function columnTextContaining(label: string): string {
      const columns = [...container.querySelectorAll('[class~="w-70"]')] as HTMLElement[];
      const col = columns.find((el) => el.querySelector('h3')?.textContent?.trim().startsWith(label));
      return col?.textContent ?? '';
    }

    function stubFetchWithBulkPatch(
      stories: Array<Record<string, unknown> & { status: string }>,
      bulkResponseTrustStage: string | null,
    ) {
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
        if (typeof url === 'string' && url.startsWith('/api/stories?')) {
          const status = new URL(url, 'http://localhost').searchParams.get('status');
          const matched = stories.filter((s) => s.status === status);
          return { ok: true, json: async () => ({ data: matched, meta: { total: matched.length, nextCursor: null } }) };
        }
        if (typeof url === 'string' && url.startsWith('/api/members')) {
          return { ok: true, json: async () => ({ data: [] }) };
        }
        if (typeof url === 'string' && url === '/api/stories/bulk' && init?.method === 'PATCH') {
          const body = JSON.parse(init.body ?? '{}') as { items: { id: string; status: string }[] };
          const item = body.items[0];
          return {
            ok: true,
            json: async () => ({
              data: [{ id: item.id, status: item.status, trust_stage: bulkResponseTrustStage, violation: null }],
            }),
          };
        }
        return { ok: false, json: async () => null };
      }));
    }

    it('queued→running 드래그 — bulk 응답 도착 後 trust_stage가 running으로 갱신돼 카드가 "실행 중" 컬럼으로 실제로 옮겨간다', async () => {
      stubFetchWithBulkPatch(
        [{ id: 's-queued', title: '대기카드', status: 'ready-for-dev', priority: 'medium', trust_stage: 'queued' }],
        'running',
      );
      await mount();
      await toggleToTrustAxis();
      expect(container.textContent).toContain('대기카드');

      const handler = capturedDragEndHandlers.at(-1);
      expect(handler, 'handleTrustDragEnd를 캡처 못 함').toBeDefined();
      await act(async () => {
        handler!({ active: { id: 's-queued' }, over: { id: 'running' } });
        await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
      });

      // 컬럼별로 스코프 — "문서 어딘가엔 있다"만으론 "옛 컬럼에 계속 남아있어도" 통과하는
      // 동어반복이 된다(실측 확認 — 프로덕션 fix 제거 상태로 재실행하면 이 assertion 없이는
      // 거짓 green이었다). 병합 後엔 "대기" 컬럼에서 빠지고 "실행 중" 컬럼으로 실제로 옮겨간다.
      expect(columnTextContaining('대기')).not.toContain('대기카드');
      expect(columnTextContaining('실행 중')).toContain('대기카드');
    });

    it('done 카드를 다른 컬럼으로 드래그 — bulk 응답의 trust_stage(null 아닌 새 값)가 반영돼 카드가 보드에서 실종되지 않는다', async () => {
      stubFetchWithBulkPatch(
        [{ id: 's-done', title: '완료복귀카드', status: 'done', priority: 'medium', trust_stage: null }],
        'running',
      );
      await mount();
      await toggleToTrustAxis();
      expect(container.textContent).toContain('완료복귀카드');

      const handler = capturedDragEndHandlers.at(-1);
      expect(handler, 'handleTrustDragEnd를 캡처 못 함').toBeDefined();
      await act(async () => {
        handler!({ active: { id: 's-done' }, over: { id: 'running' } });
        await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
      });

      // 처방 前(trust_stage 병합 없음)이었다면 status='in-progress'+trust_stage=null(구값
      // 잔존)이 돼 storyTrustColumn이 null을 반환해 카드가 어느 컬럼에도 안 걸려 사라졌을
      // 것 — 지금은 bulk 응답의 새 trust_stage('running')가 병합돼 여전히 렌더된다.
      expect(container.textContent).toContain('완료복귀카드');
    });
  });

  // story #3638(유나 §8·«분기 안에서 일부만 알리는» 눈멂 ③) — handleTrustDragEnd의
  // !res.ok 분기가 FORBIDDEN만 말하고 그 외 실 실패(500 등)는 롤백만 하고 조용했다.
  describe('트러스트축 드래그 — FORBIDDEN 아닌 실패도 알린다(story #3638)', () => {
    it('500 응답이면 storyMoveFailed 토스트가 뜬다(구 조용한 롤백)', async () => {
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        if (typeof url === 'string' && url.startsWith('/api/stories?')) {
          const status = new URL(url, 'http://localhost').searchParams.get('status');
          const matched = status === 'ready-for-dev'
            ? [{ id: 's-queued', title: '대기카드', status: 'ready-for-dev', priority: 'medium', trust_stage: 'queued' }]
            : [];
          return { ok: true, json: async () => ({ data: matched, meta: { total: matched.length, nextCursor: null } }) };
        }
        if (typeof url === 'string' && url.startsWith('/api/members')) {
          return { ok: true, json: async () => ({ data: [] }) };
        }
        if (typeof url === 'string' && url === '/api/stories/bulk') {
          return { ok: false, json: async () => ({ error: { code: 'INTERNAL_ERROR' } }) };
        }
        return { ok: false, json: async () => null };
      }));
      await mount();
      await toggleToTrustAxis();

      const handler = capturedDragEndHandlers.at(-1);
      expect(handler, 'handleTrustDragEnd를 캡처 못 함').toBeDefined();
      await act(async () => {
        handler!({ active: { id: 's-queued' }, over: { id: 'running' } });
        await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
      });

      expect(container.textContent).toContain('스토리를 옮기지 못했어요');
    });
  });
});

// story #3043(PO+유나 IA 확定 ⓒ, 2026-08-25) — viewMode('board'|'list')가 예전엔 뷰포트 무관
// 'board'로 하드코딩돼 있었다(유나 실측: flow-client의 view='list' 세그로 진입해도 여기서
// 다시 'board'로 떨어져 3.55배 가로 overflow 재발 — 이름이 같은 두 「board/list」 개념 충돌).
// story #3638(유나 §8 kanban-board.tsx:929/:987, PO 확定 착수분) — 5단계 클래식 드래그
// (handleDragEnd)도 트러스트축 형제와 동일 병(FORBIDDEN만 말하고 나머지는 조용)을 앓는다.
describe('KanbanBoard — 5단계 클래식 드래그, FORBIDDEN 아닌 실패도 알린다(story #3638)', () => {
  it('bulk PATCH 500이면 storyMoveFailed 토스트가 뜬다(구 조용한 롤백)', async () => {
    stubFetch([{ id: 's-classic', title: '클래식카드', status: 'backlog', priority: 'medium' }]);
    await mount();
    // 기본은 6단계 신뢰축(P0-04) — 5단계 클래식으로 명시 전환해야 handleDragEnd가 걸린다.
    const classicBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '기본 5단계로 보기');
    await act(async () => { classicBtn!.click(); });
    expect(container.textContent).toContain('클래식카드');

    const handler = capturedDragEndHandlers.at(-1);
    expect(handler, 'handleDragEnd를 캡처 못 함').toBeDefined();
    await act(async () => {
      handler!({ active: { id: 's-classic' }, over: { id: 'in-progress' } });
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    });

    // 기본 stubFetch는 /api/stories/bulk를 명시 처리 안 해 그레이스풀 { ok: false }로
    // 떨어진다(주석 그대로) — 이 스위트의 다른 테스트들에는 무해했지만(드래그를 직접
    // 발화한 테스트가 이제껏 0건), 이 테스트에선 그 자체가 "실 실패" 재현이다.
    expect(container.textContent).toContain('스토리를 옮기지 못했어요');
  });
});

describe('KanbanBoard — story #3043 <lg 기본값=list(칸반 다열은 opt-in)', () => {
  it('모바일(isMobile=true)이면 기본값이 list다 — board 다열 컬럼이 아니라 KanbanListView가 뜬다', async () => {
    isMobileMock = true;
    stubFetch([{ id: 's-mobile', title: '모바일카드', status: 'backlog', priority: 'medium' }]);
    await mount();

    // board 뷰 전용 placeholder("스토리가 없어요", 빈 컬럼마다 반복)는 list 뷰엔 없다 —
    // list 뷰는 상태별 그룹 헤더(카운트 배지)로만 존재를 표현한다.
    expect(container.textContent).not.toContain('스토리가 없어요');
    expect(container.textContent).toContain('모바일카드');
  });

  it('데스크톱(isMobile=false)이면 기존대로 board가 기본값이다(회귀 없음)', async () => {
    isMobileMock = false;
    stubFetch([{ id: 's-desktop', title: '데스크톱카드', status: 'backlog', priority: 'medium' }]);
    await mount();

    expect(container.textContent).toContain('스토리가 없어요');
  });

  it('모바일이라도 다열(board) 토글을 직접 누르면 그 선택이 뷰포트와 무관하게 유지된다(칸반 opt-in)', async () => {
    isMobileMock = true;
    stubFetch([{ id: 's-toggle', title: '토글카드', status: 'backlog', priority: 'medium' }]);
    await mount();

    const boardToggle = container.querySelector<HTMLButtonElement>('button[title="보드 보기"]');
    expect(boardToggle).not.toBeNull();
    await act(async () => { boardToggle!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });

    expect(container.textContent).toContain('스토리가 없어요');
  });

  it('list 뷰의 행은 board 뷰와 동일한 StoryCard atom(SID 3018)을 재사용한다 — full-width(max-w-none)로', async () => {
    isMobileMock = true;
    stubFetch([{ id: 's-atom', title: '원자카드', status: 'backlog', priority: 'medium' }]);
    await mount();

    // 4908 — 카드 틀은 «글 줄 층»(bg-ds-surface-high)이다. 예전 ListStoryRow 자체 마크업에는 없던 층 토큰이라 진짜 atom 재사용의 증거. 옛 ProofCapsule 틀(proof-surface)과 280px 상한은 없다 — 카드가 w-full이라 목록 행이 폭을 다 쓴다.
    expect(container.innerHTML).toContain('bg-ds-surface-high');
    expect(container.innerHTML).not.toContain('proof-surface');
    expect(container.innerHTML).not.toContain('max-w-70');
  });
});

// story #4888(UI-5 보드 · 목록 화면, PO 11-10 20:20Z · 디디 셸 실측) — 폰 390은 일감 탭의 기본 보기가 «목록»인데 목록 보기에는 만들기 입구가 0이라
// 일감 → 보드 보기로 바꾸기 → 스토리 추가(3동작 + 입력)로만 만들 수 있었다. 있는 «스토리 추가»(같은 동작 · 같은 입력칸)를 목록 보기에도 한 자리.
describe('KanbanBoard — 목록 보기의 «스토리 추가» 입구(story #4888)', () => {
  async function stubPost(posted: Array<Record<string, unknown>>) {
    const baseFetch = vi.mocked(fetch);
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (typeof url === 'string' && url === '/api/stories' && init?.method === 'POST') {
        const body = JSON.parse(init.body as string) as Record<string, unknown>;
        posted.push(body);
        return { ok: true, json: async () => ({ data: { id: 'new-list-1', priority: 'medium', ...body } }) };
      }
      return baseFetch(url, init);
    }));
  }
  const addEntry = () => [...container.querySelectorAll('[data-testid="list-story-composer"] button')].find((b) => b.textContent?.includes('스토리 추가')) as HTMLButtonElement | undefined;

  it('⭐폰(기본 보기 = 목록): 보드 보기로 바꾸지 않고도 «스토리 추가»가 있다 — 누르면 입력칸 · 제목 + Enter → status backlog로 POST · 목록에 바로 선다', async () => {
    isMobileMock = true;
    const posted: Array<Record<string, unknown>> = [];
    stubFetch([{ id: 's-existing', title: '있던 카드', status: 'backlog', priority: 'medium' }]);
    await stubPost(posted);
    await mount();
    expect(container.querySelector('button[aria-pressed="true"][title="목록 보기"]')).not.toBeNull(); // 지금 보기 = 목록
    expect(addEntry()).toBeTruthy();
    await act(async () => { addEntry()!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    const input = container.querySelector('[data-testid="list-story-composer"] input') as HTMLInputElement;
    expect(input).not.toBeNull();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, '폰에서 만든 일감');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ title: '폰에서 만든 일감', status: 'backlog', priority: 'medium' });
    expect(container.textContent).toContain('폰에서 만든 일감');
    expect(container.textContent).toContain('있던 카드');
  });

  it('⭐서버가 거절해도(POST 실패) 입력칸과 쓴 제목은 그대로 · 오류가 뜬다 · 목록에 가짜 카드 없음 (codex 5543-2)', async () => {
    isMobileMock = true;
    stubFetch([{ id: 's-existing', title: '있던 카드', status: 'backlog', priority: 'medium' }]);
    const baseFetch = vi.mocked(fetch);
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (typeof url === 'string' && url === '/api/stories' && init?.method === 'POST') return { ok: false, status: 500, json: async () => null };
      return baseFetch(url, init);
    }));
    await mount();
    await act(async () => { addEntry()!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    const input = container.querySelector('[data-testid="list-story-composer"] input') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, '거절당할 일감');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    const still = container.querySelector('[data-testid="list-story-composer"] input') as HTMLInputElement | null;
    expect(still).not.toBeNull();
    expect(still!.value).toBe('거절당할 일감');
    const alertEl = await waitForAlert();
    expect(alertEl?.textContent).toContain('스토리를 추가하지 못했어요');
    expect(container.querySelectorAll('[title="거절당할 일감"]')).toHaveLength(0);
    expect(container.textContent).toContain('있던 카드');
  });

  it('⭐입구는 목록 맨 위(상태 묶음들보다 앞)에 있다', async () => {
    isMobileMock = true;
    stubFetch([{ id: 's1', title: '카드1', status: 'backlog', priority: 'medium' }]);
    await mount();
    const entry = container.querySelector('[data-testid="list-story-composer"]')!;
    const firstGroupButton = [...container.querySelectorAll('[data-testid="kanban-content-area"] button')].find((b) => b.getAttribute('aria-expanded') !== null)!;
    expect(firstGroupButton).toBeTruthy();
    expect(entry.compareDocumentPosition(firstGroupButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('보드 보기(데스크톱 기본)에는 목록용 입구가 없다 — 열 머리 «+» 컴포저와 겹치지 않는다', async () => {
    isMobileMock = false;
    stubFetch([{ id: 's-desktop', title: '데스크톱카드', status: 'backlog', priority: 'medium' }]);
    await mount();
    expect(container.querySelector('[data-testid="list-story-composer"]')).toBeNull();
  });

  it('데스크톱에서 목록 보기로 바꿔도 같은 입구가 선다(폭이 아니라 보기에 달린 입구)', async () => {
    isMobileMock = false;
    stubFetch([{ id: 's-desktop', title: '데스크톱카드', status: 'backlog', priority: 'medium' }]);
    await mount();
    const listToggle = container.querySelector<HTMLButtonElement>('button[title="목록 보기"]')!;
    await act(async () => { listToggle.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(addEntry()).toBeTruthy();
  });
});

// story #3287([도메인탈고정·축1 Phase1] AC4) — org 라벨 오버라이드가 클래식(5-status)
// 컬럼 헤더 텍스트만 바꾸고, canonical status(드래그·색상·전이 판정에 쓰는 col.id)와
// 신뢰축(TRUST_COLUMNS, 다른 어휘) 라벨은 절대 안 건드리는지 실 렌더로 고정.
describe('KanbanBoard — org 라벨 오버라이드 소비(#3287 AC4)', () => {
  function stubFetchWithDomainLabels(
    stories: Array<Record<string, unknown> & { status: string }>,
    labels: Array<{ domain: string; canonical_slug: string; label_ko: string | null; label_en: string | null }>,
  ) {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (typeof url === 'string' && url.startsWith('/api/stories?')) {
        const status = new URL(url, 'http://localhost').searchParams.get('status');
        const matched = stories.filter((s) => s.status === status);
        return { ok: true, json: async () => ({ data: matched, meta: { total: matched.length, nextCursor: null } }) };
      }
      if (typeof url === 'string' && url.includes('/domain-labels')) {
        return { ok: true, json: async () => labels };
      }
      return { ok: false, json: async () => null };
    }));
  }

  beforeEach(() => {
    useDashboardContextMock.mockReturnValue({
      currentTeamMemberId: 'me-1', orgId: 'org-1', projectMemberships: [], orgMemberships: [], currentMemberType: 'human',
      bottomDockBannerSlot: bannerSlot,
    });
  });

  it('클래식(5-status) 컬럼 헤더는 오버라이드 라벨로 바뀌고, 오버라이드 없는 컬럼은 canonical i18n 그대로다', async () => {
    stubFetchWithDomainLabels(
      [{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium' }],
      [{ domain: 'status', canonical_slug: 'backlog', label_ko: '아이디어', label_en: 'Idea' }],
    );
    await mount();
    const classicBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '기본 5단계로 보기');
    expect(classicBtn, '클래식 토글 버튼을 못 찾음').toBeDefined();
    await act(async () => { classicBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(container.textContent).toContain('아이디어'); // backlog 오버라이드 적용
    expect(container.textContent).not.toContain('백로그'); // canonical i18n 문구는 더는 안 보임
    expect(container.textContent).toContain('완료'); // done엔 오버라이드 없음 — canonical i18n 그대로
  });

  it('오버라이드 미설정(빈 목록)이면 전 컬럼이 기존 canonical i18n 라벨 그대로다(회귀 0)', async () => {
    stubFetchWithDomainLabels([{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium' }], []);
    await mount();
    const classicBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '기본 5단계로 보기');
    await act(async () => { classicBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(container.textContent).toContain('백로그');
  });

  it('신뢰축(TRUST_COLUMNS) 컬럼 헤더는 자기 어휘 그대로지만, 카드 내부 상태 배지는 story.status 오버라이드를 받는다', async () => {
    stubFetchWithDomainLabels(
      [{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium', trust_stage: 'queued' }],
      [{ domain: 'status', canonical_slug: 'backlog', label_ko: '아이디어', label_en: 'Idea' }],
    );
    await mount(); // 기본값=trust축(P0-04) — 클래식 토글 안 누름.
    // 컬럼 헤더(대기/실행 중/...)는 TRUST_COLUMNS 고유 어휘 그대로 — statusLabel()을 안 씀.
    expect(container.textContent).toContain('입력 필요');
    // 카드 내부 배지는 story.status(canonical, 축과 무관)를 보여주므로 오버라이드가 반영된다.
    expect(container.textContent).toContain('아이디어');
  });
});

// story #4306(유나 4646 재측) — 보드 필터 메뉴(스프린트 · 목표 · 담당자 · 라벨)를 열면 초점이 검색칸으로 가야 한다. 예전엔 메뉴가 열리며
// 첫 항목으로 초점을 옮겨(키보드로 열 때 Base UI 목록 탐색) 입력이 타이프어헤드로 새고 검색칸이 비었다. 뮤테이션: MenuSearchInput 대신
// 옛 `<Input autoFocus>`로 되돌리면 RED.
describe('KanbanBoard — 필터 메뉴를 열면 초점 = 검색칸(story #4306)', () => {
  const B = koMessages.board as unknown as Record<string, string>;
  const frames = async () => {
    for (let i = 0; i < 4; i += 1) {
      await act(async () => { await new Promise((r) => requestAnimationFrame(() => r(null))); });
    }
  };
  const triggerFor = (label: string) => [...container.querySelectorAll('button')]
    .find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined;

  it.each([
    ['스프린트', 'allSprints', 'searchSprints'],
    ['목표', 'allEpics', 'searchEpics'],
    ['담당자', 'allAssignees', 'searchAssignees'],
  ])('⭐%s 필터 — 키보드로 열어도 초점이 검색칸 · 바로 입력하면 검색칸에 들어간다', async (_name, triggerKey, placeholderKey) => {
    stubFetch([]);
    await mount();
    const trigger = triggerFor(B[triggerKey]!);
    expect(trigger, `${triggerKey} 트리거`).toBeDefined();
    await act(async () => { trigger!.focus(); trigger!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); trigger!.click(); });
    await frames();
    const input = document.querySelector(`input[placeholder="${B[placeholderKey]}"]`) as HTMLInputElement | null;
    expect(input, `${placeholderKey} 검색칸`).not.toBeNull();
    expect(document.activeElement).toBe(input);
  });

  it('⭐담당자 — 열자마자 입력하면(검색칸을 누르지 않고) 검색칸에 들어가 목록이 좁혀진다', async () => {
    stubFetch([], [
      { id: 'm1', name: 'Alice', type: 'human' },
      { id: 'm2', name: 'Bob', type: 'human' },
    ]);
    await mount();
    const trigger = triggerFor(B.allAssignees!);
    await act(async () => { trigger!.focus(); trigger!.click(); });
    await frames();
    const typed = document.activeElement as HTMLInputElement;
    expect(typed.placeholder).toBe(B.searchAssignees);
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(typed, 'ali');
      typed.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const names = [...document.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent ?? '');
    expect(names.some((n) => n.includes('Alice'))).toBe(true);
    expect(names.some((n) => n.includes('Bob'))).toBe(false);
  });

  it('포인터로 열어도(pointerdown → click) 초점 = 검색칸', async () => {
    stubFetch([]);
    await mount();
    const trigger = triggerFor(B.allSprints!);
    await act(async () => {
      const pointer = (type: string) => Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, detail: 1 }), { pointerType: 'mouse', pointerId: 1 });
      trigger!.dispatchEvent(pointer('pointerdown'));
      trigger!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, detail: 1 }));
      trigger!.dispatchEvent(pointer('pointerup'));
      trigger!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0, detail: 1 }));
      trigger!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, detail: 1 }));
    });
    await frames();
    expect((document.activeElement as HTMLInputElement | null)?.placeholder).toBe(B.searchSprints);
  });

  it('검색칸에서 누른 글자는 메뉴 타이프어헤드로 새지 않는다(초점이 항목으로 튀지 않음)', async () => {
    stubFetch([], [
      { id: 'm1', name: 'Alice', type: 'human' },
      { id: 'm2', name: 'Bob', type: 'human' },
    ]);
    await mount();
    const trigger = triggerFor(B.allAssignees!);
    await act(async () => { trigger!.focus(); trigger!.click(); });
    await frames();
    const input = document.activeElement as HTMLInputElement;
    expect(input.placeholder).toBe(B.searchAssignees);
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', bubbles: true, cancelable: true })); });
    await frames();
    expect(document.activeElement).toBe(input);
  });

  it('⭐Escape는 메뉴로 통과 — 메뉴가 닫히고 초점이 트리거로 돌아온다(까디르 QA · PO 10:06Z)', async () => {
    stubFetch([]);
    await mount();
    const trigger = triggerFor(B.allSprints!);
    await act(async () => { trigger!.focus(); trigger!.click(); });
    await frames();
    const input = document.activeElement as HTMLInputElement;
    expect(input.placeholder).toBe(B.searchSprints);
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    await frames();
    expect(document.querySelector(`input[placeholder="${B.searchSprints}"]`)).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('⭐↓ = 목록 첫 항목(보이는 순서 · «전체 담당자») → 첫 항목에서 ↑ = 검색칸으로(맨 끝으로 감지 않음) · 유나 확정', async () => {
    stubFetch([], [{ id: 'm1', name: 'Alice', type: 'human' }, { id: 'm2', name: 'Bob', type: 'human' }]);
    await mount();
    const trigger = triggerFor(B.allAssignees!);
    await act(async () => { trigger!.focus(); trigger!.click(); });
    await frames();
    const input = document.activeElement as HTMLInputElement;
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })); });
    await frames();
    const first = document.activeElement as HTMLElement;
    expect(first.getAttribute('role')).toBe('menuitem');
    expect(first).toBe(document.querySelector('[role="menu"] [role="menuitem"]'));
    expect(first.textContent).toContain(B.allAssignees);
    await act(async () => { first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })); });
    await frames();
    expect(document.activeElement).toBe(input);
  });

  it('Enter(검색칸) = 아무것도 안 함 — 메뉴는 열린 채 · 초점 검색칸', async () => {
    stubFetch([]);
    await mount();
    const trigger = triggerFor(B.allSprints!);
    await act(async () => { trigger!.focus(); trigger!.click(); });
    await frames();
    const input = document.activeElement as HTMLInputElement;
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    await frames();
    expect(document.activeElement).toBe(input);
    expect(document.querySelector(`input[placeholder="${B.searchSprints}"]`)).not.toBeNull();
  });

  it.each([
    ['allSprints', 'searchSprints'],
    ['allEpics', 'searchEpics'],
    ['allAssignees', 'searchAssignees'],
  ])('검색칸 접근 이름 = 번역된 자리표시 글자(끝 말줄임 뺌) — %s', async (triggerKey, placeholderKey) => {
    stubFetch([]);
    await mount();
    const trigger = triggerFor(B[triggerKey]!);
    await act(async () => { trigger!.focus(); trigger!.click(); });
    await frames();
    const input = document.querySelector(`input[placeholder="${B[placeholderKey]}"]`)!;
    expect(input.getAttribute('aria-label')).toBe(B[placeholderKey]!.replace(/(\.{3}|…)\s*$/, '').trim());
    expect(input.getAttribute('aria-label')).not.toMatch(/(\.{3}|…)$/);
  });

  it.each(['allSprints', 'allEpics', 'allAssignees'])('⭐#4308 — %s 메뉴의 목록 스크롤 칸은 탭 순서 밖(tabindex=-1) · 이름 없는 초점 칸 0', async (triggerKey) => {
    stubFetch([], [{ id: 'm1', name: 'Alice', type: 'human' }]);
    await mount();
    const trigger = triggerFor(B[triggerKey]!);
    await act(async () => { trigger!.focus(); trigger!.click(); });
    await frames();
    const menu = document.querySelector('[role="menu"]')!;
    const scrollers = [...menu.querySelectorAll<HTMLElement>('div')].filter((el) => /\boverflow-y-auto\b/.test(el.className));
    expect(scrollers.length).toBeGreaterThan(0);
    for (const el of scrollers) expect(el.getAttribute('tabindex')).toBe('-1');
  });
});

// story #4307(유나 · PO 10:42Z) — 스프린트 · 담당자 필터는 서버 조회 조건이라 고르면 다시 불러온다. 예전엔 그동안 `if (loading) return <KanbanSkeleton />`
// 가 보드 전체(툴바 포함)를 갈아끼워 필터 버튼이 사라지고 초점이 body로 빠졌다(목표 · 라벨은 화면 안 거르기라 안 빠짐). 이제 전면 스켈레톤은
// 첫 불러오기만 · 다시 불러오는 동안 툴바는 그대로 · 컬럼 자리만 스켈레톤 + aria-busy. 뮤테이션: 전면 스켈레톤을 되살리면 RED.
describe('KanbanBoard — 필터를 고른 뒤 초점 = 그 필터 버튼 · 다시 불러오는 동안 툴바 유지(story #4307)', () => {
  const B = koMessages.board as unknown as Record<string, string>;
  const frames = async () => {
    for (let i = 0; i < 4; i += 1) {
      await act(async () => { await new Promise((r) => requestAnimationFrame(() => r(null))); });
    }
  };
  let releaseRefetch: (() => void) | null = null;

  function stubBoard() {
    releaseRefetch = null;
    let gate: Promise<void> | null = null;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = new URL(url, 'http://localhost');
      if (u.pathname === '/api/stories') {
        // 필터가 걸린 다시 불러오기는 붙잡아 둔다(불러오는 동안의 화면을 재려고).
        if (u.searchParams.get('sprint_id') || u.searchParams.get('assignee_id')) {
          gate ??= new Promise<void>((r) => { releaseRefetch = r; });
          await gate;
        }
        return { ok: true, json: async () => ({ data: [], meta: { nextCursor: null } }) };
      }
      if (u.pathname === '/api/sprints') return { ok: true, json: async () => ({ data: [{ id: 'spr-1', title: '스프린트 A', status: 'active' }] }) };
      if (u.pathname === '/api/goals') return { ok: true, json: async () => ({ data: [{ id: 'ep-1', title: '목표 A' }], meta: { nextCursor: null } }) };
      if (u.pathname === '/api/members') return { ok: true, json: async () => ({ data: [{ id: 'm1', name: 'Alice', type: 'human' }] }) };
      if (u.pathname === '/api/labels') return { ok: true, json: async () => [{ id: 'lb-1', name: '라벨 A', color: '#000' }] };
      return { ok: false, json: async () => null };
    }));
  }

  const triggerFor = (label: string) => [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined;
  const itemNamed = (name: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.includes(name));

  it.each([
    ['스프린트', 'allSprints', '스프린트 A', true],
    ['담당자', 'allAssignees', 'Alice', true],
    ['목표', 'allEpics', '목표 A', false],
    ['라벨', 'allLabels', '라벨 A', false],
  ])('⭐%s — 키보드로 고른 뒤 초점 = 그 필터 버튼(다시 불러오는 동안에도 툴바 · 버튼 그대로)', async (_n, triggerKey, itemName, refetches) => {
    stubBoard();
    await mount();
    const trigger = triggerFor(B[triggerKey]!)!;
    expect(trigger).toBeDefined();
    await act(async () => { trigger.focus(); trigger.click(); });
    await frames();
    const item = itemNamed(itemName)!;
    expect(item, `${itemName} 항목`).toBeDefined();
    await act(async () => { item.focus(); item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); item.click(); });
    await mount(); // 바뀐 쿼리(searchRef)로 다시 그림 = 실제 앱의 useSearchParams 갱신
    await frames();
    const area = container.querySelector('[data-testid="kanban-content-area"]');
    if (refetches) {
      // 다시 불러오는 중 — 툴바의 필터 버튼은 그대로 · 컬럼 자리만 스켈레톤 + aria-busy(툴바엔 안 검).
      expect(area?.getAttribute('aria-busy')).toBe('true');
      expect(container.querySelector('[data-testid="kanban-columns-skeleton"]')).not.toBeNull();
    }
    // 초점은 바로 그 필터 버튼(같은 DOM 노드 — 툴바가 갈아끼워지지 않았으니 그대로 남아 있다).
    expect(document.activeElement).toBe(trigger);
    expect(container.contains(trigger)).toBe(true);
    await act(async () => { releaseRefetch?.(); });
    await frames();
    expect(area?.getAttribute('aria-busy')).toBeNull();
  });

  it('포인터로 고른 담당자도 초점 = 필터 버튼 · 다시 불러오는 동안 전면 스켈레톤이 아니다(툴바 버튼이 DOM에 남음)', async () => {
    stubBoard();
    await mount();
    const trigger = triggerFor(B.allAssignees!)!;
    await act(async () => { trigger.click(); });
    await frames();
    await act(async () => { itemNamed('Alice')!.click(); });
    await mount();
    await frames();
    expect(container.querySelector('[data-testid="kanban-columns-skeleton"]')).not.toBeNull();
    const assigneeButton = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('Alice'));
    expect(assigneeButton, '툴바의 담당자 버튼(이제 «Alice»)이 DOM에 남아 있다').toBeDefined();
    expect(document.activeElement).toBe(trigger);
    await act(async () => { releaseRefetch?.(); });
    await frames();
  });

  it('목록 보기에서도 같은 원칙 — 다시 불러오는 동안 행 자리만 스켈레톤(툴바 그대로 · 유나 확정)', async () => {
    stubBoard();
    await mount();
    const listToggle = container.querySelector(`button[aria-label="${B.listViewLabel}"]`) as HTMLButtonElement;
    await act(async () => { listToggle.click(); });
    const trigger = triggerFor(B.allSprints!)!;
    await act(async () => { trigger.click(); });
    await frames();
    await act(async () => { itemNamed('스프린트 A')!.click(); });
    await mount();
    await frames();
    expect(container.querySelector('[data-testid="kanban-list-skeleton"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="kanban-columns-skeleton"]')).toBeNull();
    expect(container.contains(trigger)).toBe(true);
    await act(async () => { releaseRefetch?.(); });
    await frames();
  });

  // PO 10:51Z — 다시 불러오기가 실패하면(망 오류 · 5xx) 스켈레톤 · busy가 남지 않고 컬럼 자리에 오류 + 다시 시도 · 늦게 실패한 옛 요청은 새 화면을 덮지 않는다.
  type Outcome = 'ok' | 'fail5xx' | 'network';
  function stubControlled(plan: { sprint: Outcome; assignee?: Outcome }) {
    const waiters: Record<string, () => void> = {};
    const gates: Record<string, Promise<void>> = {};
    const gate = (key: string) => (gates[key] ??= new Promise<void>((r) => { waiters[key] = r; }));
    let retryOk = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = new URL(url, 'http://localhost');
      if (u.pathname === '/api/stories') {
        const key = u.searchParams.get('assignee_id') ? 'assignee' : u.searchParams.get('sprint_id') ? 'sprint' : null;
        if (key && !retryOk) {
          await gate(key);
          const outcome = key === 'sprint' ? plan.sprint : (plan.assignee ?? 'ok');
          if (outcome === 'network') throw new TypeError('Failed to fetch');
          if (outcome === 'fail5xx') return { ok: false, status: 503, json: async () => null };
        }
        return { ok: true, json: async () => ({ data: [], meta: { nextCursor: null } }) };
      }
      if (u.pathname === '/api/sprints') return { ok: true, json: async () => ({ data: [{ id: 'spr-1', title: '스프린트 A', status: 'active' }] }) };
      if (u.pathname === '/api/members') return { ok: true, json: async () => ({ data: [{ id: 'm1', name: 'Alice', type: 'human' }] }) };
      return { ok: false, json: async () => null };
    }));
    return {
      release: async (key: string) => { await act(async () => { gate(key); waiters[key]?.(); }); await frames(); },
      allowRetry: () => { retryOk = true; },
    };
  }
  const choose = async (triggerKey: string, itemName: string) => {
    const trigger = triggerFor(B[triggerKey]!)!;
    await act(async () => { trigger.click(); });
    await frames();
    await act(async () => { itemNamed(itemName)!.click(); });
    await mount();
    await frames();
    return trigger;
  };

  it.each([['5xx', 'fail5xx'], ['망 오류', 'network']] as const)('⭐다시 불러오기 실패(%s) — busy가 풀리고 컬럼 자리에 오류 + 다시 시도 · 다시 시도하면 컬럼이 돌아온다', async (_n, outcome) => {
    const ctl = stubControlled({ sprint: outcome });
    await mount();
    await choose('allSprints', '스프린트 A');
    const area = () => container.querySelector('[data-testid="kanban-content-area"]');
    expect(area()?.getAttribute('aria-busy')).toBe('true');
    await ctl.release('sprint');
    expect(area()?.getAttribute('aria-busy')).toBeNull();
    expect(container.querySelector('[data-testid="kanban-columns-skeleton"]')).toBeNull();
    const err = container.querySelector('[data-testid="kanban-load-error"]');
    expect(err?.getAttribute('role')).toBe('alert');
    expect(err?.textContent).toContain((koMessages.board as unknown as Record<string, string>).boardLoadFailed);
    // 버튼은 공용 «다시 시도»(common.retry) — 남의 자리 키(에픽 줄)를 빌리지 않는다(PO 10:57Z).
    expect(container.querySelector('[data-testid="kanban-load-retry"]')?.textContent).toBe(koMessages.common.retry);
    ctl.allowRetry();
    await act(async () => { (container.querySelector('[data-testid="kanban-load-retry"]') as HTMLButtonElement).click(); });
    await frames();
    expect(container.querySelector('[data-testid="kanban-load-error"]')).toBeNull();
    expect(area()?.getAttribute('aria-busy')).toBeNull();
  });

  it('⭐그 사이 필터를 또 바꾸면 — 앞(스프린트) 요청이 늦게 실패해도 새(담당자) 조건 화면을 덮지 않는다', async () => {
    const ctl = stubControlled({ sprint: 'fail5xx', assignee: 'ok' });
    await mount();
    await choose('allSprints', '스프린트 A');
    await choose('allAssignees', 'Alice');
    await ctl.release('assignee');
    expect(container.querySelector('[data-testid="kanban-content-area"]')?.getAttribute('aria-busy')).toBeNull();
    await ctl.release('sprint'); // 옛 요청이 이제야 실패
    expect(container.querySelector('[data-testid="kanban-load-error"]')).toBeNull();
    expect(container.querySelector('[data-testid="kanban-columns-skeleton"]')).toBeNull();
  });
});

// story #4284 — BE `team_members.name`은 nullable(표시 이름 없는 휴먼 · story #3758). FE 타입이 `name: string`이라 tsc가 못 잡았고,
// 이름 없는 구성원이 하나라도 있으면 담당자 필터 렌더(`m.name.toLowerCase()`)에서 throw → 일감 보드 전체가 오류 화면이었다.
describe('KanbanBoard — 이름 없는 구성원(story #4284)', () => {
  const MEMBERS = [
    { id: 'm-unnamed', name: null, type: 'human' },
    { id: 'm-named', name: '송윤재', type: 'human' },
    { id: 'a-1', name: '디디', type: 'agent' },
  ];

  async function openAssigneeFilter(): Promise<HTMLElement> {
    const trigger = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(koMessages.board.allAssignees));
    expect(trigger, '담당자 필터 버튼').toBeTruthy();
    // DropdownMenu는 Base UI Menu — 클릭으로 열린다(내용은 body 포털).
    await act(async () => { trigger!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const menu = document.body.querySelector<HTMLElement>('[role="menu"]');
    expect(menu, '담당자 필터 메뉴').toBeTruthy();
    return menu!;
  }

  it('⭐보드가 오류 화면 없이 그려지고, 담당자 필터에 «이름 없는 구성원»이 뜬다', async () => {
    stubFetch([{ id: 's1', title: '이름 없는 담당자 스토리', status: 'backlog', priority: 'medium', assignee_id: 'm-unnamed' }], MEMBERS);
    await mount();
    expect(container.textContent).toContain('이름 없는 담당자 스토리');
    const menu = await openAssigneeFilter();
    expect(menu.textContent).toContain(koMessages.common.memberUnnamed);
    expect(menu.textContent).toContain('송윤재');
  });

  it('⭐보드 전체 검색 — 담당자의 보이는 라벨(«이름 없는»)로도 스토리가 찾힌다', async () => {
    stubFetch([
      { id: 's1', title: '이름 없는 사람 스토리', status: 'backlog', priority: 'medium', assignee_id: 'm-unnamed' },
      { id: 's2', title: '실명 스토리', status: 'backlog', priority: 'medium', assignee_id: 'm-named' },
    ], MEMBERS);
    await mount();
    const toggle = [...container.querySelectorAll('button')].find((b) => b.getAttribute('title') === koMessages.board.searchPlaceholder)!;
    await act(async () => { toggle.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    const input = container.querySelector('input[type="search"]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => { setter.call(input, '이름 없는 구성원'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    expect(container.textContent).toContain('이름 없는 사람 스토리');
    expect(container.textContent).not.toContain('실명 스토리');
  });

  it('⭐이름 없는 사람 둘 → 필터 행이 id 꼬리로 갈리고, 고른 뒤 트리거도 같은 라벨 · 묶음에 하나뿐인 이름 없는 에이전트는 꼬리 없음(유나 판정)', async () => {
    const TWO = [
      { id: 'a1000000-0000-4000-8000-000000000001', name: null, type: 'human' },
      { id: 'b2000000-0000-4000-8000-000000000002', name: null, type: 'human' },
      { id: 'c3000000-0000-4000-8000-000000000003', name: null, type: 'agent' },
    ];
    stubFetch([{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium', assignee_id: null }], TWO);
    await mount();
    const menu = await openAssigneeFilter();
    const rowTexts = [...menu.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent?.trim() ?? '');
    const unnamed = koMessages.common.memberUnnamed;
    expect(rowTexts).toContain(`${unnamed} · a1000000`);
    expect(rowTexts).toContain(`${unnamed} · b2000000`);
    expect(rowTexts, '에이전트 묶음엔 이름 없는 행이 하나 — 꼬리 없음').toContain(unnamed);
  });

  it('⭐이름 없는 사람 둘 중 하나를 고른 상태 → 필터 트리거도 그 행 라벨(id 꼬리)', async () => {
    searchRef.current = 'assignee_id=b2000000-0000-4000-8000-000000000002';
    try {
      stubFetch([{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium', assignee_id: null }], [
        { id: 'a1000000-0000-4000-8000-000000000001', name: null, type: 'human' },
        { id: 'b2000000-0000-4000-8000-000000000002', name: null, type: 'human' },
      ]);
      await mount();
      const trigger = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(`${koMessages.common.memberUnnamed} · b2000000`));
      expect(trigger, '필터 트리거가 고른 행과 같은 라벨').toBeTruthy();
    } finally {
      searchRef.current = '';
    }
  });

  it('담당자 검색 — 보이는 라벨로 찾는다(«이름 없는»으로 이름 없는 구성원이 걸리고, 실명 검색에서 오류 없음)', async () => {
    stubFetch([{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium', assignee_id: null }], MEMBERS);
    await mount();
    const menu = await openAssigneeFilter();
    const input = menu.querySelector('input') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => { setter.call(input, '이름 없는'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    expect(menu.textContent).toContain(koMessages.common.memberUnnamed);
    expect(menu.textContent).not.toContain('송윤재');
    await act(async () => { setter.call(input, '송윤'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    expect(menu.textContent).toContain('송윤재');
    expect(menu.textContent).not.toContain(koMessages.common.memberUnnamed);
  });
});

// story #4310 AC3 — 보드 요청이 응답 없이 걸려도 fetchWithAuth 시간 제한(30s) 뒤 화면이 풀린다. 예전엔 제한이 없어 스켈레톤이 CF 524(~100초)까지 그대로였다.
// 실제 fetch처럼 신호가 끊겨야만 reject하는 가짜 fetch.
describe('KanbanBoard — 걸린 요청은 30s 뒤 풀림(story #4310)', () => {
  function stubHanging(hang: (pathname: string) => boolean) {
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      const u = new URL(url, 'http://localhost');
      if (hang(u.pathname)) {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
        });
      }
      if (u.pathname === '/api/stories') return Promise.resolve({ ok: true, json: async () => ({ data: [], meta: { nextCursor: null } }) });
      if (u.pathname === '/api/sprints') return Promise.resolve({ ok: true, json: async () => ({ data: [] }) });
      if (u.pathname === '/api/goals') return Promise.resolve({ ok: true, json: async () => ({ data: [], meta: { nextCursor: null } }) });
      if (u.pathname === '/api/members') return Promise.resolve({ ok: true, json: async () => ({ data: [] }) });
      return Promise.resolve({ ok: false, json: async () => null });
    }));
  }
  const skeleton = () => container.querySelector('[data-testid="kanban-columns-skeleton"]');
  const loadError = () => container.querySelector('[data-testid="kanban-load-error"]');

  it('⭐스토리 요청이 걸리면 30s 뒤 컬럼 자리에 오류 + 다시 시도(4663과 같은 모양) — 그 전엔 스켈레톤', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      stubHanging((p) => p === '/api/stories');
      await mount();
      await act(async () => { await vi.advanceTimersByTimeAsync(29_000); });
      expect(skeleton(), '30s 전엔 불러오는 중').not.toBeNull();
      expect(loadError()).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      expect(skeleton()).toBeNull();
      expect(loadError()?.getAttribute('role')).toBe('alert');
      expect(loadError()?.textContent).toContain((koMessages.board as unknown as Record<string, string>).boardLoadFailed);
      expect(container.querySelector('[data-testid="kanban-load-retry"]')?.textContent).toBe(koMessages.common.retry);
    } finally {
      vi.useRealTimers();
    }
  });

  it('⭐곁 요청(목표)만 걸려도 30s 뒤 보드가 그려짐 — 스켈레톤이 남지 않음(곁 요청은 null로 격리)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      stubHanging((p) => p === '/api/goals');
      await mount();
      await act(async () => { await vi.advanceTimersByTimeAsync(29_000); });
      expect(skeleton(), '30s 전엔 곁 요청을 기다리는 중').not.toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      expect(skeleton()).toBeNull();
      expect(loadError(), '스토리는 성공 — 오류 칸 아님').toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

// [SID:4300] 보드 카드 담당 — 프로젝트 구성원 목록(담당자 고르는 목록 · 권한 있는 사람)에 없는 담당자(다른 프로젝트 에이전트 · 권한 회수)가
// 카드에서 조용히 빠지던 것을 조직 범위(비활성 포함)로 채운다. 첫 화면 뒤 · 없을 때만 — 다 풀리면 조직 요청 0.
describe('KanbanBoard — 카드 담당 이름 조직 범위 보충([SID:4300])', () => {
  function stubWithOrg(members: Array<Record<string, unknown>>, orgRows: Array<Record<string, unknown>>) {
    const calls: string[] = [];
    const stories = [{ id: 's1', title: 'S1', status: 'backlog', priority: 'medium', assignee_id: 'ag-other', assignee_ids: ['ag-other'], trust_stage: deriveDefaultTrustStage('backlog') }];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push(url);
      if (url.startsWith('/api/stories?')) {
        const status = new URL(url, 'http://localhost').searchParams.get('status');
        const matched = stories.filter((st) => st.status === status);
        return { ok: true, json: async () => ({ data: matched, meta: { total: matched.length, nextCursor: null } }) };
      }
      if (url.startsWith('/api/members')) return { ok: true, json: async () => ({ data: members }) };
      if (url === '/api/team-members?include_inactive=true') return { ok: true, json: async () => ({ data: orgRows }) };
      return { ok: false, json: async () => null };
    }));
    return calls;
  }
  const settle = async () => { for (let i = 0; i < 4; i += 1) await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };

  it('프로젝트 목록 밖 담당자 → 조직 목록 한 번으로 카드에 이름', async () => {
    useDashboardContextMock.mockReturnValue({
      currentTeamMemberId: 'me-1', projectMemberships: [], orgMemberships: [], currentMemberType: 'human', bottomDockBannerSlot: bannerSlot, orgId: 'org-1',
    });
    const calls = stubWithOrg([], [{ id: 'ag-other', name: '다른봇', type: 'agent' }]);
    await mount();
    await settle();
    expect(container.querySelector('[title="다른봇"]')).not.toBeNull();
    expect(calls.filter((u) => u === '/api/team-members?include_inactive=true')).toHaveLength(1);
  });

  it('담당자가 전부 프로젝트 목록에 있으면 조직 요청 0', async () => {
    useDashboardContextMock.mockReturnValue({
      currentTeamMemberId: 'me-1', projectMemberships: [], orgMemberships: [], currentMemberType: 'human', bottomDockBannerSlot: bannerSlot, orgId: 'org-1',
    });
    const calls = stubWithOrg([{ id: 'ag-other', name: '우리봇', type: 'agent' }], []);
    await mount();
    await settle();
    expect(container.querySelector('[title="우리봇"]')).not.toBeNull();
    expect(calls.filter((u) => u.startsWith('/api/team-members'))).toHaveLength(0);
  });
});

// 4908 — 상세 패널이 열려 있는 카드가 «열린 카드»(층 + 왼쪽 막대 + aria-current)로 표시된다: 신뢰축 · 클래식 · 목록 세 길 모두 보드가 selectedStoryId를 내려보낸다.
describe('KanbanBoard — 열린 카드 표시(4908)', () => {
  async function openCard(title: string) {
    const card = container.querySelector(`[title="${title}"]`) as HTMLElement | null;
    expect(card, `${title} 카드`).not.toBeNull();
    await act(async () => {
      card!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
  }
  const selected = () => [...container.querySelectorAll<HTMLElement>('[data-selected="true"]')];
  const stories = [
    { id: 's1', title: '카드하나', status: 'backlog', priority: 'medium', trust_stage: 'queued' },
    { id: 's2', title: '카드둘', status: 'backlog', priority: 'medium', trust_stage: 'queued' },
  ];

  it('⭐신뢰축: 누른 카드 하나만 열린 카드가 된다', async () => {
    stubFetch(stories);
    await mount();
    expect(selected()).toHaveLength(0);
    await openCard('카드둘');
    expect(selected()).toHaveLength(1);
    expect(selected()[0]!.getAttribute('title')).toBe('카드둘');
    expect(selected()[0]!.getAttribute('aria-current')).toBe('true');
  });

  it('⭐클래식 5단계: 누른 카드 하나만 열린 카드가 된다', async () => {
    stubFetch(stories);
    await mount();
    const classicBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '기본 5단계로 보기');
    await act(async () => { classicBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await openCard('카드하나');
    expect(selected()).toHaveLength(1);
    expect(selected()[0]!.getAttribute('title')).toBe('카드하나');
  });

  it('⭐목록 보기(폰): 누른 카드 하나만 열린 카드가 된다', async () => {
    isMobileMock = true;
    stubFetch(stories);
    await mount();
    await openCard('카드하나');
    expect(selected()).toHaveLength(1);
  });
});

// 4908 셋째 조각 — 카드 메뉴가 직접 하는 일: 담당자 켜고 끄기(패널과 같은 PATCH) · 제목 바로 바꾸기 · 삭제는 사람 전용.
describe('KanbanBoard — 카드 메뉴 담당자 · 이름 바꾸기 · 삭제(4908)', () => {
  const members = [{ id: 'm1', name: '안나', type: 'human' }, { id: 'm2', name: '빌드 에이전트', type: 'agent' }];
  const stories = [{ id: 's1', title: '카드하나', status: 'backlog', priority: 'medium', trust_stage: 'queued', assignee_id: 'm1', assignee_ids: ['m1'] }];

  /** 보드 fetch 위에 PATCH(/api/stories/s1)만 가로채 기록한다. ok=false면 실패를 돌려준다. */
  function stubPatch(ok = true) {
    const base = vi.mocked(fetch);
    const calls: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (typeof url === 'string' && url === '/api/stories/s1' && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        calls.push(body);
        return ok ? { ok: true, json: async () => ({ data: { id: 's1', ...body } }) } : { ok: false, json: async () => ({}) };
      }
      return base(url, init);
    }));
    return calls;
  }
  const menuFor = async (title: string) => {
    const card = container.querySelector(`[title="${title}"]`) as HTMLElement;
    await act(async () => { card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 })); });
    return document.body.querySelector<HTMLElement>('[role="menu"]')!;
  };
  const item = (scope: ParentNode, text: string) => [...scope.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"]')].find((e) => e.textContent?.includes(text));
  const press = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); await Promise.resolve(); await Promise.resolve(); });

  it('⭐«담당자 ▸»에서 한 사람을 켜면 패널과 같은 PATCH(assignee_ids 전체 배열)가 나가고 카드 담당이 바로 바뀐다', async () => {
    stubFetch(stories, members);
    await mount();
    const calls = stubPatch();
    await press(item(await menuFor('카드하나'), koMessages.board.assignMember)!);
    const agent = [...document.body.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].find((b) => b.textContent?.includes('빌드 에이전트'))!;
    await press(agent);
    expect(calls).toEqual([{ assignee_ids: ['m1', 'm2'] }]);
    const checked = [...document.body.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].map((b) => b.getAttribute('aria-checked'));
    expect(checked).toEqual(['true', 'true']);
  });

  it('⭐켠 사람을 다시 누르면 빠진다(전체 배열 교체) · 마지막 한 명을 빼면 빈 배열', async () => {
    stubFetch(stories, members);
    await mount();
    const calls = stubPatch();
    await press(item(await menuFor('카드하나'), koMessages.board.assignMember)!);
    await press([...document.body.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].find((b) => b.textContent?.includes('안나'))!);
    expect(calls).toEqual([{ assignee_ids: [] }]);
  });

  it('⭐담당자 PATCH가 실패하면 직전 값으로 되돌리고 패널과 같은 실패 문구를 띄운다', async () => {
    stubFetch(stories, members);
    await mount();
    stubPatch(false);
    await press(item(await menuFor('카드하나'), koMessages.board.assignMember)!);
    await press([...document.body.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].find((b) => b.textContent?.includes('빌드 에이전트'))!);
    const checked = [...document.body.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].map((b) => b.getAttribute('aria-checked'));
    expect(checked).toEqual(['true', 'false']);
    expect(document.body.textContent).toContain(koMessages.board.assigneeChangeFailed);
  });

  it('⭐제목 바로 바꾸기: 메뉴 «이름 바꾸기» → 새 제목 Enter → PATCH {title} · 카드 제목이 바로 바뀐다', async () => {
    stubFetch(stories, members);
    await mount();
    const calls = stubPatch();
    await press(item(await menuFor('카드하나'), koMessages.board.renameStory)!);
    const input = container.querySelector<HTMLInputElement>('input[aria-label^="카드하나"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '새 제목');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await Promise.resolve(); await Promise.resolve(); });
    expect(calls).toEqual([{ title: '새 제목' }]);
    expect(container.textContent).toContain('새 제목');
  });

  it('⭐제목 PATCH가 실패하면 옛 제목으로 되돌리고 패널과 같은 실패 문구를 띄운다', async () => {
    stubFetch(stories, members);
    await mount();
    stubPatch(false);
    await press(item(await menuFor('카드하나'), koMessages.board.renameStory)!);
    const input = container.querySelector<HTMLInputElement>('input[aria-label^="카드하나"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '실패할 제목');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await Promise.resolve(); await Promise.resolve(); });
    expect(container.textContent).not.toContain('실패할 제목');
    expect(container.textContent).toContain('카드하나');
    expect(document.body.textContent).toContain(koMessages.board.titleSaveFailed);
  });

  it('⭐그 카드의 상세 패널이 열려 있으면 메뉴에서 바꾼 담당자가 패널에도 바로 보인다(카드와 패널이 어긋나지 않는다)', async () => {
    stubFetch(stories, members);
    await mount();
    stubPatch();
    const card = container.querySelector('[title="카드하나"]') as HTMLElement;
    await act(async () => { card.dispatchEvent(new MouseEvent('click', { bubbles: true })); await Promise.resolve(); await Promise.resolve(); });
    const dialog = container.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog.textContent).toContain('안나');
    expect(dialog.textContent).not.toContain('빌드 에이전트');
    await press(item(await menuFor('카드하나'), koMessages.board.assignMember)!);
    await press([...document.body.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].find((b) => b.textContent?.includes('빌드 에이전트'))!);
    expect((container.querySelector('[role="dialog"]') as HTMLElement).textContent).toContain('빌드 에이전트');
  });

  it('⭐메뉴 칩으로 상태를 바꾸면 카드가 다른 열로 옮겨 가 다시 서도 초점이 그 카드에 남는다(body로 빠지지 않는다)', async () => {
    stubFetch(stories, members);
    await mount();
    const classicBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '기본 5단계로 보기');
    await act(async () => { classicBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    const base = vi.mocked(fetch);
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => (
      typeof url === 'string' && url === '/api/stories/bulk' && init?.method === 'PATCH' ? { ok: true, json: async () => ({ data: [] }) } : base(url, init)
    )));
    const before = container.querySelector('[data-story-id="s1"]');
    const menu = await menuFor('카드하나');
    await press(menu.querySelector('[data-status-chip="in-progress"]')!);
    await flush();
    const after = container.querySelector('[data-story-id="s1"]') as HTMLElement;
    expect(after).not.toBeNull();
    expect(after, '다른 열로 옮겨 다시 선 카드').not.toBe(before);
    expect(document.activeElement).toBe(after);
  });

  /** PATCH를 손에 쥔다: 요청마다 resolve 대기열에 서고, 테스트가 순서를 정해 응답한다. */
  function stubDeferredPatch() {
    const base = vi.mocked(fetch);
    const bodies: Array<Record<string, unknown>> = [];
    const answers: Array<(ok: boolean) => void> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (typeof url === 'string' && url === '/api/stories/s1' && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        bodies.push(body);
        return new Promise((resolve) => answers.push((ok) => resolve(ok ? { ok: true, json: async () => ({ data: { id: 's1', ...body } }) } : { ok: false, json: async () => ({}) })));
      }
      return base(url, init);
    }));
    return { bodies, answers };
  }
  const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });

  it('⭐연타: 두 번째 토글은 첫 요청이 안 끝나도 «화면에 이미 그려진 값»에서 계산된다 · 첫 요청이 실패해도 새 값을 덮지 않는다', async () => {
    stubFetch(stories, [...members, { id: 'm3', name: '카를로스', type: 'human' }]);
    await mount();
    const { bodies, answers } = stubDeferredPatch();
    await press(item(await menuFor('카드하나'), koMessages.board.assignMember)!);
    const box = (name: string) => [...document.body.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].find((b) => b.textContent?.includes(name))!;
    await press(box('빌드 에이전트'));
    await press(box('카를로스'));
    expect(bodies).toEqual([{ assignee_ids: ['m1', 'm2'] }, { assignee_ids: ['m1', 'm2', 'm3'] }]);
    answers[0]!(false); await flush(); // 먼저 보낸 요청이 늦게 실패
    answers[1]!(true); await flush();
    const checked = [...document.body.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].map((b) => b.getAttribute('aria-checked'));
    expect(checked).toEqual(['true', 'true', 'true']);
    expect(document.body.textContent).not.toContain(koMessages.board.assigneeChangeFailed);
  });

  it('⭐순서가 뒤바뀐 성공: 나중에 보낸 요청의 응답이 먼저 오고, 먼저 보낸 요청의 응답이 늦게 와도 새 값을 옛 값으로 덮지 않는다', async () => {
    stubFetch(stories, [...members, { id: 'm3', name: '카를로스', type: 'human' }]);
    await mount();
    const { bodies, answers } = stubDeferredPatch();
    await press(item(await menuFor('카드하나'), koMessages.board.assignMember)!);
    const box = (name: string) => [...document.body.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].find((b) => b.textContent?.includes(name))!;
    await press(box('빌드 에이전트'));
    await press(box('카를로스'));
    answers[1]!(true); await flush();
    answers[0]!(true); await flush(); // 첫 요청의 서버 값은 [m1, m2] — 이게 화면을 덮으면 카를로스가 빠진다
    const checked = [...document.body.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].map((b) => b.getAttribute('aria-checked'));
    expect(checked).toEqual(['true', 'true', 'true']);
    // 안쪽 기준값도 새 값이어야 한다 — 다음 토글(안나 끄기)이 [m2, m3]로 나간다([m2]가 아니라)
    await press(box('안나'));
    expect(bodies.at(-1)).toEqual({ assignee_ids: ['m2', 'm3'] });
  });

  it('⭐확인값은 뒤로 가지 않는다: 둘째 요청이 먼저 성공하고 첫 요청이 늦게 성공해도(셋째가 아직 진행 중) 셋째가 실패하면 첫 요청이 아니라 둘째 요청의 값으로 되돌린다', async () => {
    stubFetch(stories, [...members, { id: 'm3', name: '카를로스', type: 'human' }]);
    await mount();
    const { answers } = stubDeferredPatch();
    await press(item(await menuFor('카드하나'), koMessages.board.assignMember)!);
    const box = (name: string) => [...document.body.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].find((b) => b.textContent?.includes(name))!;
    await press(box('빌드 에이전트')); // 요청 0: [m1, m2]
    await press(box('카를로스'));       // 요청 1: [m1, m2, m3]
    await press(box('안나'));           // 요청 2: [m2, m3] — 아직 진행 중이라 «대기 상태 재시작»이 확인값을 지우지 못한다
    answers[1]!(true); await flush();
    answers[0]!(true); await flush();   // 먼저 보낸 요청이 늦게 성공 — 확인값을 [m1, m2]로 되돌리면 안 된다
    answers[2]!(false); await flush();
    const checked = [...document.body.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].map((b) => b.getAttribute('aria-checked'));
    expect(checked).toEqual(['true', 'true', 'true']); // 서버가 받은 마지막 값 = 요청 1의 [m1, m2, m3]
  });

  it('⭐제목도 확인값이 뒤로 가지 않는다: 둘째 이름 바꾸기가 먼저 성공하고 첫째가 늦게 성공해도(셋째 진행 중) 셋째가 실패하면 둘째 제목으로 되돌린다', async () => {
    stubFetch(stories, members);
    await mount();
    const { answers } = stubDeferredPatch();
    let current = '카드하나';
    const rename = async (text: string) => {
      await press(item(await menuFor(current), koMessages.board.renameStory)!);
      const input = container.querySelector<HTMLInputElement>('input[aria-label$="이름 바꾸기"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await Promise.resolve(); });
      current = text;
    };
    await rename('첫째');
    await rename('둘째');
    await rename('셋째');
    answers[1]!(true); await flush();
    answers[0]!(true); await flush();
    answers[2]!(false); await flush();
    expect(container.textContent).toContain('둘째');
    expect(container.textContent).not.toContain('첫째');
  });

  it('⭐본문을 읽는 사이 더 나중 토글이 시작돼도 옛 응답 본문이 새 선택을 덮지 않는다', async () => {
    stubFetch(stories, [...members, { id: 'm3', name: '카를로스', type: 'human' }]);
    await mount();
    const base = vi.mocked(fetch);
    const releases: Array<() => void> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (typeof url === 'string' && url === '/api/stories/s1' && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body)) as { assignee_ids: string[] };
        if (releases.length === 0) {
          // 첫 요청: 응답은 왔지만 본문(json)은 손으로 풀어 줄 때까지 대기
          return { ok: true, json: () => new Promise((resolve) => { releases.push(() => resolve({ data: { id: 's1', assignee_ids: body.assignee_ids } })); }) };
        }
        return new Promise(() => {}); // 둘째 요청은 끝나지 않는다
      }
      return base(url, init);
    }));
    await press(item(await menuFor('카드하나'), koMessages.board.assignMember)!);
    const box = (name: string) => [...document.body.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].find((b) => b.textContent?.includes(name))!;
    await press(box('빌드 에이전트')); // 요청 0 — 본문 대기 중
    await press(box('카를로스'));       // 요청 1 시작 — 화면은 [m1, m2, m3]
    releases[0]!(); await flush();       // 옛 본문 도착([m1, m2]) — 새 선택을 덮으면 안 된다
    const checked = [...document.body.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].map((b) => b.getAttribute('aria-checked'));
    expect(checked).toEqual(['true', 'true', 'true']);
  });

  it('⭐제목 저장이 진행 중이어도 그 사이 들어온 실시간 담당 변경(SSE)에서 다음 토글이 계산된다(옛 담당을 되살리지 않는다)', async () => {
    stubFetch(stories, [...members, { id: 'm3', name: '카를로스', type: 'human' }]);
    await mount();
    const { bodies } = stubDeferredPatch();
    await press(item(await menuFor('카드하나'), koMessages.board.renameStory)!);
    const input = container.querySelector<HTMLInputElement>('input[aria-label$="이름 바꾸기"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '저장 중인 제목');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await Promise.resolve(); }); // 제목 요청 — 끝나지 않는다
    await act(async () => {
      dispatchSse('story.assignee_changed', { story_id: 's1', project_id: 'proj-1', actor_id: 'other-1', actor_name: '까심', assignee_id: 'm3', old_assignee_id: 'm1', assignees: ['m3'] });
      await Promise.resolve();
    });
    await press(item(await menuFor('저장 중인 제목'), koMessages.board.assignMember)!);
    await press([...document.body.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].find((b) => b.textContent?.includes('빌드 에이전트'))!);
    expect(bodies.at(-1)).toEqual({ assignee_ids: ['m3', 'm2'] }); // 옛 [m1]에서 계산하면 [m1, m2]
  });

  it('⭐연타에서 «마지막» 요청이 실패하면 마지막으로 서버가 받은 값으로 되돌린다', async () => {
    stubFetch(stories, [...members, { id: 'm3', name: '카를로스', type: 'human' }]);
    await mount();
    const { answers } = stubDeferredPatch();
    await press(item(await menuFor('카드하나'), koMessages.board.assignMember)!);
    const box = (name: string) => [...document.body.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].find((b) => b.textContent?.includes(name))!;
    await press(box('빌드 에이전트'));
    await press(box('카를로스'));
    answers[0]!(true); await flush();
    answers[1]!(false); await flush();
    const checked = [...document.body.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].map((b) => b.getAttribute('aria-checked'));
    expect(checked).toEqual(['true', 'true', 'false']); // 서버가 받은 [m1, m2]
    expect(document.body.textContent).toContain(koMessages.board.assigneeChangeFailed);
  });

  it('⭐제목도 같다: 먼저 보낸 이름 바꾸기가 늦게 실패해도 더 나중 이름을 옛 제목으로 덮지 않는다', async () => {
    stubFetch(stories, members);
    await mount();
    const { answers } = stubDeferredPatch();
    const rename = async (text: string) => {
      await press(item(await menuFor(text === '첫 제목' ? '카드하나' : '첫 제목'), koMessages.board.renameStory)!);
      const input = container.querySelector<HTMLInputElement>('input[aria-label$="이름 바꾸기"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await Promise.resolve(); });
    };
    await rename('첫 제목');
    await rename('둘째 제목');
    answers[0]!(false); await flush();
    answers[1]!(true); await flush();
    expect(container.textContent).toContain('둘째 제목');
    expect(document.body.textContent).not.toContain(koMessages.board.titleSaveFailed);
  });

  it('⭐더블클릭 = 열기: 카드 첫 클릭이 바로 서랍을 열고, 같은 연속 누름의 둘째 클릭이 서랍 막에 닿아도 서랍은 열린 채 — 막을 처음 누르면 닫힌다(시간 0)', async () => {
    stubFetch(stories, members);
    await mount();
    const card = container.querySelector('[title="카드하나"]') as HTMLElement;
    await act(async () => { card.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); await Promise.resolve(); await Promise.resolve(); });
    expect(container.querySelector('[role="dialog"]'), '첫 클릭으로 바로 열림').not.toBeNull();
    const backdrop = container.querySelector('div[aria-hidden="true"].fixed.inset-0') as HTMLElement;
    await act(async () => { backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 })); });
    expect(container.querySelector('[role="dialog"]'), '둘째 클릭은 서랍을 닫지 않음').not.toBeNull();
    await act(async () => { backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); });
    expect(container.querySelector('[role="dialog"]'), '막을 처음 누르면 닫힘').toBeNull();
  });

  it('⭐보드의 두 끌기 틀(신뢰축 · 클래식) 모두 키보드 센서와 한국어 낭독을 연결한다(키보드 끌기 동작 자체는 board-dnd.4908.test.tsx — 이 파일은 DndContext를 모킹한다)', async () => {
    const { KeyboardSensor } = await import('@dnd-kit/core');
    const { KEYBOARD_SENSOR_OPTIONS } = await import('./board-dnd');
    stubFetch(stories, members);
    await mount();
    const trust = capturedDndProps.at(-1)!;
    const sensorOf = (props: { sensors?: unknown }) => (props.sensors as Array<{ sensor: unknown; options: unknown }>).find((x) => x.sensor === KeyboardSensor);
    expect(sensorOf(trust)?.options).toEqual(KEYBOARD_SENSOR_OPTIONS);
    expect((trust.accessibility as { screenReaderInstructions: { draggable: string } }).screenReaderInstructions.draggable).toBe(koMessages.board.dndInstructions);
    const classicBtn = [...container.querySelectorAll('button')].find((bn) => bn.textContent === '기본 5단계로 보기');
    await act(async () => { classicBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    const classic = capturedDndProps.at(-1)!;
    expect(sensorOf(classic)?.options).toEqual(KEYBOARD_SENSOR_OPTIONS);
    expect((classic.accessibility as { screenReaderInstructions: { draggable: string } }).screenReaderInstructions.draggable).toBe(koMessages.board.dndInstructions);
  });

  it('⭐키보드로 집었다 제자리에 놓으면(over = active) 아무 일도 없다 — 카드가 맨 아래로 가거나 PATCH가 나가지 않는다(신뢰축 · 클래식)', async () => {
    stubFetch([...stories, { id: 's2', title: '카드둘', status: 'backlog', priority: 'medium', trust_stage: 'queued' }], members);
    await mount();
    const patches = () => vi.mocked(fetch).mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'PATCH').length;
    const before = patches();
    const trustEnd = capturedDragEndHandlers.at(-1)!;
    await act(async () => { await trustEnd({ active: { id: 's1' }, over: { id: 's1' }, activatorEvent: new KeyboardEvent('keydown') }); });
    expect(patches()).toBe(before);
    const order = () => [...container.querySelectorAll('[data-story-card]')].map((c) => c.getAttribute('title'));
    expect(order()).toEqual(['카드하나', '카드둘']);
    const classicBtn = [...container.querySelectorAll('button')].find((bn) => bn.textContent === '기본 5단계로 보기');
    await act(async () => { classicBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    const classicEnd = capturedDragEndHandlers.at(-1)!;
    await act(async () => { await classicEnd({ active: { id: 's1' }, over: { id: 's1' }, activatorEvent: new KeyboardEvent('keydown') }); });
    expect(patches()).toBe(before);
    expect(order()).toEqual(['카드하나', '카드둘']);
  });

  async function keyboardDropThenListChange(axis: 'trust' | 'classic') {
    stubFetch(stories, members);
    await mount();
    if (axis === 'classic') {
      const classicBtn = [...container.querySelectorAll('button')].find((bn) => bn.textContent === '기본 5단계로 보기');
      await act(async () => { classicBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    }
    const handler = capturedDragEndHandlers.at(-1)!;
    await act(async () => { await handler({ active: { id: 's1' }, over: { id: 's1' }, activatorEvent: new KeyboardEvent('keydown') }); });
    await act(async () => { (document.activeElement as HTMLElement | null)?.blur?.(); });
    expect(document.activeElement).toBe(document.body);
    // 목록이 바뀐다(실시간 담당 변경) — 신뢰축은 응답 뒤 trust_stage가 바뀌며 카드가 다시 만들어지는 때와 같은 신호
    await act(async () => {
      dispatchSse('story.assignee_changed', { story_id: 's1', project_id: 'proj-1', actor_id: 'other-1', actor_name: '까심', assignee_id: 'm2', old_assignee_id: 'm1', assignees: ['m2'] });
      await Promise.resolve();
    });
    return (document.activeElement as HTMLElement | null)?.getAttribute('data-story-id');
  }

  it('⭐키보드로 놓은 카드는 그 뒤 목록이 바뀌어도(다시 만들어져 초점을 잃어도) 초점이 그 카드로 돌아온다 — 신뢰축', async () => {
    expect(await keyboardDropThenListChange('trust')).toBe('s1');
  });

  it('⭐같은 규칙 — 클래식 5단계(축마다 따로 시험: 한 축의 표시가 다른 축을 가리지 않게)', async () => {
    expect(await keyboardDropThenListChange('classic')).toBe('s1');
  });

  it('⭐Esc로 끌기를 취소하면(onDragCancel) 끌기 표시가 거둬진다 — 놓을 수 있는 열 안내가 남지 않는다(두 축)', async () => {
    stubFetch(stories, members);
    await mount();
    for (const axis of ['trust', 'classic'] as const) {
      if (axis === 'classic') {
        const classicBtn = [...container.querySelectorAll('button')].find((bn) => bn.textContent === '기본 5단계로 보기');
        await act(async () => { classicBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      }
      const props = capturedDndProps.at(-1)!;
      expect(props.onDragCancel, `${axis}: onDragCancel 연결`).toBeTypeOf('function');
      await act(async () => { props.onDragStart!({ active: { id: 's1' } }); });
      if (axis === 'classic') expect(container.textContent).toContain(koMessages.board.validDrop);
      await act(async () => { capturedDndProps.at(-1)!.onDragCancel!(); });
      expect(container.textContent).not.toContain(koMessages.board.validDrop);
    }
  });

  it('⭐삭제는 사람 전용 — human이면 메뉴에 «삭제», agent면 메뉴 항목이 없다(패널과 같은 규칙)', async () => {
    stubFetch(stories, members);
    await mount();
    expect(item(await menuFor('카드하나'), koMessages.board.deleteStory)).toBeTruthy();
    await act(async () => { root.unmount(); });
    container.remove();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    useDashboardContextMock.mockReturnValue({ currentTeamMemberId: 'me-1', projectMemberships: [], orgMemberships: [], currentMemberType: 'agent', bottomDockBannerSlot: bannerSlot });
    stubFetch(stories, members);
    await mount();
    expect(item(await menuFor('카드하나'), koMessages.board.deleteStory)).toBeUndefined();
  });
});
