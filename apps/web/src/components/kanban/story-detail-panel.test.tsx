// @vitest-environment jsdom
//
// story #2354 회귀 가드 — StoryDetailPanel의 새 `overlayPosition` prop이 (a) 기존 칸반
// 전체화면 드로어를 무변화로 유지하고(회귀 0, AC9) (b) 값을 주면 지도 위에 겹치는 소형
// 팝오버로 바뀌는지(배경 딤 없음·top/height 인라인 스타일 적용) 왕복 검증한다. 내부
// 콘텐츠(작업목록·댓글 등)의 정확성은 kanban-board.test.tsx가 이미 통합 경로로 커버하므로,
// 여기서는 이 PR이 건드린 «바깥 래퍼»만 값으로 잰다.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { StoryDetailPanel, type Task } from './story-detail-panel';
import type { KanbanStory } from './types';
import koMessages from '../../../messages/ko.json';
import { ToastProvider, ToastContainer, useToast } from '@/components/ui/toast';
import { bumpOrgSyncVersion } from '@/lib/project-context-client';
import { ORG_NAMES_URL, resetOrgMembersCacheForTests } from '@/hooks/use-member-name-fallback';
import { HOVER_REVEAL } from '@/lib/hover-reveal';

const { useDashboardContextMock } = vi.hoisted(() => ({ useDashboardContextMock: vi.fn() }));
vi.mock('@/app/dashboard/dashboard-shell', () => ({
  useDashboardContext: () => useDashboardContextMock(),
}));

// story #2933 H2 — SSE push가 재조회를 "트리거"하는지 직접 잰다(verify-rail.test.tsx #2467
// respec과 동형 관례) — useSseNotifications를 모킹해 onExtraEvent 콜백을 손으로 쥐고 실행.
vi.mock('@/hooks/use-sse-notifications', () => ({
  useSseNotifications: vi.fn(),
}));

// 4908 — 작업 칸은 서랍에서 한 줄로 접혀 서고(WorkcellFold), 펼침·접힘 자체는 workcell-fold.test.tsx와 story-detail-panel.4908.test.tsx가 진짜 컴포넌트로 잰다.
// 이 파일의 Workcell 배선 시험(단계 · 책임자 · 근거 · 대화 요약 · 작성자 이름)은 «펼친 작업 칸»의 내용을 보므로, 여기서만 접힘 줄을 펼친 채로 대신 세운다(같은 Workcell · 같은 props · headerOwns 포함).
vi.mock('@/components/workcell/workcell-fold', async () => {
  const { Workcell } = await vi.importActual<typeof import('@/components/workcell/workcell')>('@/components/workcell/workcell');
  const { createElement } = await import('react');
  return {
    WorkcellFold: ({ evidenceCount: _e, conversationCount: _c, ...p }: Record<string, unknown>) =>
      createElement(Workcell, { ...(p as unknown as import('@/components/workcell/workcell').WorkcellProps), headerOwns: true }),
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

// story #3759 — 이 컴포넌트가 useToast()로 공유 Context를 구독한다. 정적 import된
// 컴포넌트라(파일 상단) vi.resetModules()의 영향을 안 받는 이 파일 자체의 정적
// ToastProvider로 감싸면 된다(동적 재-import 처방 불요, content/page.test.tsx와 동형).
function TestToastRenderer() {
  const { toasts, dismissToast } = useToast();
  return <ToastContainer toasts={toasts} onDismiss={dismissToast} />;
}

function wrap(node: React.ReactNode) {
  return (
    <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
      <ToastProvider>
        {node}
        <TestToastRenderer />
      </ToastProvider>
    </NextIntlClientProvider>
  );
}

function makeStory(overrides: Partial<KanbanStory> = {}): KanbanStory {
  return {
    id: 's1', story_number: 1, title: 'Story', status: 'backlog', priority: 'medium',
    story_points: null, assignee_id: null, epic_id: null, sprint_id: null,
    description: null, acceptance_criteria: null, attachments: null, position: null,
    success_hypothesis: null, metric_definition: null, measure_after: null,
    outcome_status: 'n_a', outcome_result: null,
    ...overrides,
  };
}

// kanban-board.test.tsx와 같은 관례 — 이 컴포넌트가 내부에서 부르는 나머지 fetch들
// (comments/activities/dependencies/hypotheses/gates 등)는 그레이스풀 폴백 경로만 타면
// 되므로 실패 응답으로 충분하다.
function stubFetch() {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => null })));
}

beforeEach(() => {
  stubFetch();
  useDashboardContextMock.mockReturnValue({ currentTeamMemberId: 'me-1', projectMemberships: [], orgMemberships: [], currentMemberType: 'human' });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  vi.unstubAllGlobals();
});

describe('StoryDetailPanel — overlayPosition (story #2354, 지도 위에 겹치는 팝오버)', () => {
  it('without overlayPosition: renders the existing full-screen drawer with a dimmed backdrop (칸반 회귀 0, AC9)', async () => {
    await act(async () => {
      root.render(wrap(<StoryDetailPanel story={makeStory()} tasks={[]} onClose={() => {}} />));
    });
    const [backdrop, panel] = Array.from(container.querySelectorAll('[aria-hidden="true"], [role="dialog"]'));
    expect(backdrop?.className).toContain('bg-overlay-backdrop');
    expect(panel?.className).toContain('inset-0');
    expect(panel?.className).toContain('lg:right-0');
    expect((panel as HTMLElement)?.style.top).toBe('');
  });

  it('with overlayPosition: no dimmed backdrop, and the panel uses the given top/height instead of the full drawer classes (지도를 가리지 않는다)', async () => {
    await act(async () => {
      root.render(wrap(
        <StoryDetailPanel story={makeStory()} tasks={[]} onClose={() => {}} overlayPosition={{ top: 120, heightPx: 300 }} />,
      ));
    });
    const backdrop = container.querySelector('[aria-hidden="true"]');
    const panel = container.querySelector('[role="dialog"]') as HTMLElement;
    expect(backdrop?.className).not.toContain('bg-overlay-backdrop');
    expect(backdrop?.className).not.toContain('backdrop-blur-sm');
    expect(panel.className).not.toContain('inset-0');
    expect(panel.className).not.toContain('lg:right-0');
    expect(panel.style.top).toBe('120px');
    expect(panel.style.height).toBe('300px');
  });

  // story #3007(로드맵 P2·PR-E, L1) — 모바일 시트/오버레이 패널 둘 다 floating이라 --elev-overlay.
  it('두 분기(전체화면 드로어·overlayPosition 팝오버) 모두 panel이 shadow-[var(--elev-overlay)]를 쓰고 shadow-xl은 안 쓴다(story #3007)', async () => {
    await act(async () => {
      root.render(wrap(<StoryDetailPanel story={makeStory()} tasks={[]} onClose={() => {}} />));
    });
    const drawerPanel = container.querySelector('[role="dialog"]');
    expect(drawerPanel?.className).toContain('shadow-[var(--elev-overlay)]');
    expect(drawerPanel?.className).not.toMatch(/(^|\s)shadow-xl(\s|$)/);

    await act(async () => { root.unmount(); });
    root = createRoot(container);
    await act(async () => {
      root.render(wrap(
        <StoryDetailPanel story={makeStory()} tasks={[]} onClose={() => {}} overlayPosition={{ top: 120, heightPx: 300 }} />,
      ));
    });
    const overlayPanel = container.querySelector('[role="dialog"]');
    expect(overlayPanel?.className).toContain('shadow-[var(--elev-overlay)]');
    expect(overlayPanel?.className).not.toMatch(/(^|\s)shadow-xl(\s|$)/);
  });

  it('overlay panel content is the SAME component internals — story title still renders (재사용 확認, AC7)', async () => {
    await act(async () => {
      root.render(wrap(
        <StoryDetailPanel story={makeStory({ title: '겹침 패널 시험용 스토리' })} tasks={[]} onClose={() => {}} overlayPosition={{ top: 0, heightPx: 300 }} />,
      ));
    });
    expect(container.textContent).toContain('겹침 패널 시험용 스토리');
  });
});

// story #3289(도메인탈고정·축1 Phase1 FE잔여, AC1) — getStatusLabel 없으면(undefined) 기존
// canonical t(...) 그대로(회귀 0, 3687과 동형 폴백), 있으면 그 오버라이드가 배지 텍스트를
// 대체한다(localStatus 자체·색상 판정은 story-card.tsx와 동일하게 무변경).
describe('StoryDetailPanel — org 상태 라벨 오버라이드(story #3289 AC1)', () => {
  it('getStatusLabel 없으면 canonical t(...) 문구 그대로(회귀 0)', async () => {
    await act(async () => {
      root.render(wrap(<StoryDetailPanel story={makeStory({ status: 'backlog' })} tasks={[]} onClose={() => {}} />));
    });
    const badgeButton = container.querySelector('[aria-label="상태"]');
    expect(badgeButton?.textContent).toContain('백로그');
  });

  it('getStatusLabel이 undefined를 돌려주면(org 미설정) canonical 그대로 폴백', async () => {
    await act(async () => {
      root.render(wrap(
        <StoryDetailPanel story={makeStory({ status: 'backlog' })} tasks={[]} onClose={() => {}} getStatusLabel={() => undefined} />,
      ));
    });
    const badgeButton = container.querySelector('[aria-label="상태"]');
    expect(badgeButton?.textContent).toContain('백로그');
  });

  it('getStatusLabel이 값을 돌려주면 배지 텍스트가 그 오버라이드로 바뀐다', async () => {
    await act(async () => {
      root.render(wrap(
        <StoryDetailPanel
          story={makeStory({ status: 'backlog' })}
          tasks={[]}
          onClose={() => {}}
          getStatusLabel={(slug) => (slug === 'backlog' ? '대기열' : undefined)}
        />,
      ));
    });
    const badgeButton = container.querySelector('[aria-label="상태"]');
    expect(badgeButton?.textContent).toContain('대기열');
    expect(badgeButton?.textContent).not.toContain('백로그');
  });
});

// story #2528 — 전역 스크롤바 숨김(#2165) 하에 상세패널 본문 스크롤 컨테이너가 예외 목록에
// 없어 스크롤바가 안 보이던 결함. globals.css 범용 옵트인 `.scrollbar-visible` 클래스 적용
// 계약을 고정한다. jsdom은 실 스크롤바 렌더를 계산하지 않으므로 실제 가시성은 라이브 QA 몫
// (스토리 AC의 "라이브 픽셀 양성대조"가 결정적 게이트).
describe('StoryDetailPanel — #2528 본문 스크롤바 가시성', () => {
  it('본문 overflow-y-auto 컨테이너에 scrollbar-visible 클래스가 적용된다', async () => {
    await act(async () => {
      root.render(wrap(<StoryDetailPanel story={makeStory()} tasks={[]} onClose={() => {}} />));
    });
    const body = Array.from(container.querySelectorAll('div')).find((d) => d.className.includes('overflow-y-auto'));
    expect(body).toBeTruthy();
    expect(body?.className).toContain('scrollbar-visible');
  });

  it('겹침 팝오버 모드에서도 본문 스크롤 컨테이너의 클래스는 회귀 없이 유지된다', async () => {
    await act(async () => {
      root.render(wrap(
        <StoryDetailPanel story={makeStory()} tasks={[]} onClose={() => {}} overlayPosition={{ top: 0, heightPx: 300 }} />,
      ));
    });
    const body = Array.from(container.querySelectorAll('div')).find((d) => d.className.includes('overflow-y-auto'));
    expect(body?.className).toContain('scrollbar-visible');
  });
});

// story #2593(#2545 후속) — kanban `?story=` 딥링크로 이 패널이 콜드 하드네비 직후 열리면
// comments/activities/labels/references/dependencies/gates 6개 auto-mount fetch effect가
// switch-org 완료 前에 구 org_id로 먼저 발사될 수 있다. #2946과 동형 stale-guard(orgSyncVersion
// deps + cancelled 플래그)를 얹었는지를, "org-switch 신호 → 재요청 → 늦게 도착한 구 응답이
// 새 응답을 덮지 않는다"는 실제 레이스로 검증한다(대표로 comments effect 사용).
describe('StoryDetailPanel — org-switch 잔여 레이스 stale-guard (story #2593, #2545 후속)', () => {
  it('org-switch 재요청 이후 늦게 도착한 구 org 응답이 새 org 응답을 덮지 않는다', async () => {
    let resolveFirst: ((v: unknown) => void) | undefined;
    let resolveSecond: ((v: unknown) => void) | undefined;
    let commentsCallCount = 0;
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (typeof url === 'string' && url.includes('/comments?limit=20')) {
        commentsCallCount += 1;
        if (commentsCallCount === 1) return new Promise((resolve) => { resolveFirst = resolve; });
        return new Promise((resolve) => { resolveSecond = resolve; });
      }
      return Promise.resolve({ ok: false, json: async () => null });
    }));

    await act(async () => {
      root.render(wrap(<StoryDetailPanel story={makeStory()} tasks={[]} onClose={() => {}} />));
    });
    expect(commentsCallCount).toBe(1); // 최초 마운트 — 구 org 요청(1st) 발사

    // DashboardShell의 switch-org 성공 신호 — orgSyncVersion 구독 effect가 재요청되어야 한다.
    await act(async () => { bumpOrgSyncVersion(); });
    expect(commentsCallCount).toBe(2); // 신 org 요청(2nd) 발사 확인 — 재요청 자체가 안 되면 여기서 실패(구코드 회귀)

    // 신 org 응답(2nd)이 먼저 도착
    await act(async () => {
      resolveSecond?.({ ok: true, json: async () => ({ data: [{ id: 'fresh', content: 'FRESH_ORG_COMMENT', created_by: 'u', created_at: '2026-01-01' }] }) });
    });
    const trigger = () => Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.startsWith('댓글'));
    expect(trigger()?.textContent).toBe('댓글 (1)');

    // 구 org 응답(1st)이 뒤늦게 도착 — cancelled라 무시돼야 fresh 상태가 안 덮인다.
    await act(async () => {
      resolveFirst?.({ ok: true, json: async () => ({ data: [{ id: 'stale', content: 'STALE_ORG_COMMENT', created_by: 'u', created_at: '2026-01-01' }] }) });
    });
    expect(trigger()?.textContent).toBe('댓글 (1)'); // 여전히 1 — stale 응답이 2번째로 덮어쓰지 않았다
  });
});

// story #3712(FE 완전성-정직, #3709/#4060 Tasks 탭과 같은 얼굴) — 조회 中(응답 前)엔
// comments=[]인데 탭 라벨이 loadingComments를 안 봐서 "Comments (0)"을 그렸다 — 본문은
// 이미 loadingComments를 먼저 검사해 「불러오는 중」을 보이는데 라벨만 뒤처져 같은 화면
// 두 세계였다.
describe('StoryDetailPanel — Comments 탭 라벨 loadingComments(story #3712, 완전성-정직)', () => {
  it('조회 中엔 탭 라벨이 개수를 안 보인다 — 응답 뒤엔 다시 보인다', async () => {
    let resolveComments: ((v: unknown) => void) | undefined;
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (typeof url === 'string' && url.includes('/comments?limit=20')) {
        return new Promise((resolve) => { resolveComments = resolve; });
      }
      return Promise.resolve({ ok: false, json: async () => null });
    }));

    await act(async () => {
      root.render(wrap(<StoryDetailPanel story={makeStory()} tasks={[]} onClose={() => {}} />));
    });
    const trigger = () => Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.startsWith('댓글'));
    expect(trigger()?.textContent).toBe('댓글'); // "(0)" 없음 — 아직 조회 中이라 모른다.

    await act(async () => {
      resolveComments?.({ ok: true, json: async () => ({ data: [{ id: 'c1', content: 'hi', created_by: 'u', created_at: '2026-01-01' }] }) });
    });
    expect(trigger()?.textContent).toBe('댓글 (1)'); // 응답 뒤엔 지금처럼 수 표시.
  });
});

// story #2933 H1(P0-H) — 구 FE 재파생(gate 목록+localStatus 조합, #3336 MEDIUM 드리프트
// 실사례로 이미 1회 버그난 그 로직)을 폐기하고 story.trust_stage(BE derive_trust_stage()
// 판정값)를 그대로 소비한다는 회귀가드. gate fetch를 몰라도(PO 조건① — 판정은 BE 한 곳)
// pipelineStage가 정확히 그 prop 값으로 뜨는지만 잰다.
describe('StoryDetailPanel — Workcell pipelineStage = story.trust_stage 직결(story #2933 H1)', () => {
  const HUMAN_ID = 'human-1';
  const memberMap = { [HUMAN_ID]: { id: HUMAN_ID, name: '책임자', type: 'human' } };

  async function mountWithTrustStage(trustStage: KanbanStory['trust_stage']) {
    stubFetch();
    await act(async () => {
      root.render(wrap(
        <StoryDetailPanel
          story={makeStory({ status: 'in-progress', assignee_id: HUMAN_ID, assignee_ids: [HUMAN_ID], trust_stage: trustStage })}
          tasks={[]} onClose={() => {}} memberMap={memberMap}
        />,
      ));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  }

  // 스테퍼가 6라벨을 항상 전부 렌더하므로(현재단계=스타일만 다름) textContent.toContain으로는
  // "어느 단계가 current인지" 못 잰다 — aria-current="step"이 붙은 그 원소의 텍스트로만 확인.
  // story #2984 §3/§6 — bentoLayout 기본값 true는 색 스테퍼(aria-current="step" 리스트)
  // 대신 물리량 게이지를 렌더한다(현재 단계 라벨은 data-testid="workcell-current-stage"
  // 한 곳). aria-current를 먼저 시도해 bentoLayout={false} 폴백 경로도 계속 커버한다 —
  // 이 SSE 라이브 갱신 테스트들의 관심사는 "어느 단계가 뜨는가"이지 스테퍼 시각 표현이
  // 아니므로 어느 레이아웃이든 같은 헬퍼로 잡는다.
  function currentStageLabel(): string | null {
    const legacy = container.querySelector('[aria-current="step"]')?.textContent?.trim();
    if (legacy) return legacy;
    return container.querySelector('[data-testid="workcell-current-stage"]')?.textContent?.trim() ?? null;
  }

  it('trust_stage="verified" → Verified(gate fetch 응답과 무관 — BE 판정값 그대로)', async () => {
    await mountWithTrustStage('verified');
    expect(currentStageLabel()).toBe('확인됨');
  });

  it('trust_stage="needs_input" → Needs input', async () => {
    await mountWithTrustStage('needs_input');
    expect(currentStageLabel()).toBe('입력 필요');
  });

  it('trust_stage=null(done/미지 status 또는 필드 미채움) → 스테퍼 자체가 안 뜬다(no-fiction, 지어낸 단계 0)', async () => {
    await mountWithTrustStage(null);
    expect(container.querySelector('[aria-current="step"]')).toBeNull();
  });

  it('trust_stage=undefined(구 응답 경로) → null과 동일하게 스테퍼 미표시(재파생 폴백 없음)', async () => {
    await mountWithTrustStage(undefined);
    expect(container.querySelector('[aria-current="step"]')).toBeNull();
  });

  // story 4906 ⑩ (PO 11-12 [A]) — one story is not called «개발 대기» on the status chip and «대기 중» under the gauge: the steps that come straight from the status say the STATUS word
  async function mountWithStatusAndStage(status: KanbanStory['status'], trustStage: KanbanStory['trust_stage']) {
    stubFetch();
    await act(async () => {
      root.render(wrap(
        <StoryDetailPanel
          story={makeStory({ status, assignee_id: HUMAN_ID, assignee_ids: [HUMAN_ID], trust_stage: trustStage })}
          tasks={[]} onClose={() => {}} memberMap={memberMap}
        />,
      ));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  }

  // 4908 (PO 11-13): 4906 ⑩의 뜻(한 장이 «개발 대기»와 «대기 중»으로 두 이름을 갖지 않는다)을 «한 자리»로 닫는다 — 상태에서 바로 오는 단계는 게이지 밑에 글자를 다시 쓰지 않고 머리의 상태 칩이 맡는다.
  const countOf = (needle: string) => (container.textContent ?? '').split(needle).length - 1;
  it('⭐story 4906 ⑩ + 4908: status ready-for-dev (stage queued) → the STATUS word «개발 대기» is said once (the header chip), the stage word «대기 중» never, no caption under the gauge', async () => {
    await mountWithStatusAndStage('ready-for-dev', 'queued');
    expect(currentStageLabel()).toBeNull();
    expect(countOf(koMessages.board.readyForDev)).toBe(1);
    expect(countOf(koMessages.workcell.pipelineQueued)).toBe(0);
  });

  it('⭐story 4906 ⑩ + 4908: status in-review (stage claimed_done) → «리뷰 중» once, «완료 보고됨» never', async () => {
    await mountWithStatusAndStage('in-review', 'claimed_done');
    expect(currentStageLabel()).toBeNull();
    expect(countOf(koMessages.board.inReview)).toBe(1);
    expect(countOf(koMessages.workcell.pipelineClaimedDone)).toBe(0);
  });

  it('⭐story 4906 ⑩ (codex): status and stage that DISAGREE (the live stage refresh ran ahead of the status) → the stage word, never a stale status word (ready-for-dev + running → «진행 중», not «개발 대기»)', async () => {
    await mountWithStatusAndStage('ready-for-dev', 'running');
    expect(currentStageLabel()).toBe(koMessages.workcell.pipelineRunning);
    expect(currentStageLabel()).not.toBe(koMessages.board.readyForDev);
  });

  it('⭐story 4906 ⑩: a DERIVED stage has no status word and keeps the stage word (in-progress + needs_input → «입력 필요»)', async () => {
    await mountWithStatusAndStage('in-progress', 'needs_input');
    expect(currentStageLabel()).toBe(koMessages.workcell.pipelineNeedsInput);
  });
});

// story #2993(PO 확定①②, 2026-08-24, 선생님 실사고 「주전장이 안 보인다」) — 이전엔
// pipelineStage(=trust_stage null)와 proofHuman(human assignee 없음) 둘 중 하나만 없어도
// Workcell 전체가 사라졌다. 합성값(status 매핑 폴백·허구 human)을 만들지 않으면서 각자
// 정직한 빈 상태로 대체해 Workcell 자체는 항상 뜨는지 고정한다.
describe('StoryDetailPanel — Workcell 항상 렌더(story #2993)', () => {
  const HUMAN_ID = 'human-1';
  const AGENT_ID = 'agent-1';
  const memberMap = {
    [HUMAN_ID]: { id: HUMAN_ID, name: '책임자', type: 'human' },
    [AGENT_ID]: { id: AGENT_ID, name: '에이전트군', type: 'agent' },
  };

  async function mount(storyOverrides: Partial<KanbanStory>) {
    stubFetch();
    await act(async () => {
      root.render(wrap(
        <StoryDetailPanel
          story={makeStory({ status: 'in-progress', ...storyOverrides })}
          tasks={[]} onClose={() => {}} memberMap={memberMap}
        />,
      ));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  }

  it('에이전트만 배정(human 0)이어도 Workcell이 렌더되고 "담당자 없음"이 정직하게 뜬다', async () => {
    await mount({ trust_stage: 'running', assignee_id: AGENT_ID, assignee_ids: [AGENT_ID] });
    expect(container.textContent).toContain('담당자 없음');
    expect(container.textContent).toContain('에이전트군');
  });

  it('status=done(trust_stage=null)이어도 Workcell이 렌더되고 "파이프라인 범위 밖"이 정직하게 뜬다(합성 stage 없음)', async () => {
    await mount({ status: 'done', trust_stage: null, assignee_id: HUMAN_ID, assignee_ids: [HUMAN_ID] });
    expect(container.textContent).toContain('완료 — 단계 표시 대상이 아니에요');
  });

  it('human_owner_member_id가 있으면 assigneeIds 스캔보다 우선한다(PO 확定③, 실데이터 우선)', async () => {
    const OWNER_ID = 'owner-1';
    const map = { ...memberMap, [OWNER_ID]: { id: OWNER_ID, name: '진짜책임자', type: 'human' } };
    stubFetch();
    await act(async () => {
      root.render(wrap(
        <StoryDetailPanel
          story={makeStory({
            status: 'in-progress', trust_stage: 'running',
            assignee_id: AGENT_ID, assignee_ids: [AGENT_ID],
            human_owner_member_id: OWNER_ID,
          })}
          tasks={[]} onClose={() => {}} memberMap={map}
        />,
      ));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(container.textContent).toContain('진짜책임자');
    expect(container.textContent).not.toContain('담당자 없음');
  });

  it('human_owner_member_id가 memberMap에 없으면(미해결 참조) 지어내지 않고 다음 우선순위(assigneeIds)로 폴백한다', async () => {
    await mount({
      trust_stage: 'running', assignee_id: HUMAN_ID, assignee_ids: [HUMAN_ID],
      human_owner_member_id: 'unresolvable-ghost-id',
    });
    expect(container.textContent).toContain('담당자 책임자');
  });
});

// story #2933 H3(P0-H 정직성 감사, PO 부수기록ⓐ) — P0-04 in-flight 칩(trustChip, 제목 옆
// "입력 필요"/"병합 대기" 배지)도 구 gate-목록 재파생(deriveInFlightTrustChip, 폐기됨)이 아니라
// pipelineStage(=story.trust_stage, H1) 하나로 수렴했는지 고정. gate fetch 응답과 무관해야
// 한다(H1의 스테퍼 테스트와 동일 취지) — chipGates는 fetch 실패(stubFetch)로 항상 빈 배열.
describe('StoryDetailPanel — trustChip도 story.trust_stage로 수렴(story #2933 H3)', () => {
  const HUMAN_ID = 'human-1';
  const memberMap = { [HUMAN_ID]: { id: HUMAN_ID, name: '책임자', type: 'human' } };

  async function mountWithTrustStage(trustStage: KanbanStory['trust_stage']) {
    stubFetch();
    await act(async () => {
      root.render(wrap(
        <StoryDetailPanel
          story={makeStory({ status: 'in-progress', assignee_id: HUMAN_ID, assignee_ids: [HUMAN_ID], trust_stage: trustStage })}
          tasks={[]} onClose={() => {}} memberMap={memberMap}
        />,
      ));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  }

  it('trust_stage="needs_input" → "입력 필요" 칩(gate fetch는 항상 실패 응답 — 무관하게 뜬다)', async () => {
    await mountWithTrustStage('needs_input');
    expect(container.textContent).toContain('입력 필요');
  });

  it('trust_stage="merge_ready" → "병합 대기" 칩', async () => {
    await mountWithTrustStage('merge_ready');
    expect(container.textContent).toContain('병합 대기');
  });

  it('trust_stage="running"(needs_input/merge_ready 둘 다 아님) → 칩 자체가 안 뜬다', async () => {
    await mountWithTrustStage('running');
    expect(container.textContent).not.toContain('입력 필요');
    expect(container.textContent).not.toContain('병합 대기');
  });

  it('trust_stage=null(done 등) → 칩 미표시(TrustSeal과 동어반복 금지, 구 deriveInFlightTrustChip의 done 강제와 결과 동일)', async () => {
    await mountWithTrustStage(null);
    expect(container.textContent).not.toContain('입력 필요');
    expect(container.textContent).not.toContain('병합 대기');
  });

  // ⚠️QA changes(PR#3364, codex 교차모델, 2026-08-22) — 구 deriveInFlightTrustChip이 갖고
  // 있던 "status==='done'이면 무조건 null" 하드가드가 trustChip을 story.trust_stage 하나로
  // 수렴시키는 과정에서 소실됐다. handleChangeStatus의 낙관적 done 전이는 localStatus를 즉시
  // 'done'으로 바꾸지만(L915), story.trust_stage는 PATCH /status 응답이 돌아와 onStoryUpdate가
  // 호출될 때까지(그마저도 spread로 옛 값을 보존 — PO 조건②) 그대로 남는다 — 그 창에서
  // "done인데 in-flight 칩 표시"라는 부당 상태가 뜬다(codex 실물 재현). 이 테스트는 PATCH
  // 응답을 deferred로 붙잡아 그 창을 직접 관측한다.
  it('낙관적 done 전이 직후(trust_stage는 아직 옛값) — trustChip이 즉시 사라진다(localStatus 우선)', async () => {
    let resolveStatusPatch: ((v: unknown) => void) | undefined;
    const statusPatchPromise = new Promise((resolve) => { resolveStatusPatch = resolve; });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (typeof url === 'string' && /\/api\/stories\/s1\/status(\?|$)/.test(url)) {
        return statusPatchPromise as Promise<{ ok: boolean; json: () => Promise<unknown> }>;
      }
      return { ok: false, json: async () => null };
    }));

    await act(async () => {
      root.render(wrap(
        <StoryDetailPanel
          story={makeStory({ status: 'in-review', assignee_id: HUMAN_ID, assignee_ids: [HUMAN_ID], trust_stage: 'needs_input' })}
          tasks={[]} onClose={() => {}} memberMap={memberMap}
        />,
      ));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    // story #3880(§⑤ 낱말 드리프트) — workcell pipeline 스테퍼도 같은 낱말("입력 필요")을
    // 쓰게 돼(board.trustChipNeedsInput과 동형 재사용) 순수 텍스트 서치로는 칩과 스테퍼를
    // 못 가른다 — data-testid로 칩 자체를 특정해서 본다.
    expect(container.querySelector('[data-testid="story-detail-trust-chip"]')).toBeTruthy(); // 전이 前 — 기존 칩 정상 표시.

    const statusTrigger = document.body.querySelector('button[aria-label="Status"], button[aria-label="상태"]') as HTMLButtonElement | null;
    expect(statusTrigger).toBeTruthy();
    await act(async () => { statusTrigger!.click(); });
    const doneItem = [...document.body.querySelectorAll('[role="menuitem"], button')]
      .find((el) => el.textContent?.trim() === '완료') as HTMLButtonElement | undefined;
    expect(doneItem).toBeTruthy();
    await act(async () => { doneItem!.click(); }); // handleChangeStatus('done') → localStatus 즉시 'done', PATCH는 deferred.

    // 낙관 전이 직후 — story.trust_stage(=pipelineStage)는 여전히 'needs_input'이지만
    // localStatus는 이미 'done'. 칩이 남아있으면 회귀.
    expect(container.querySelector('[data-testid="story-detail-trust-chip"]')).toBeFalsy();

    await act(async () => {
      resolveStatusPatch!({ ok: true, json: async () => ({ data: { violation: null } }) });
      await Promise.resolve(); await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="story-detail-trust-chip"]')).toBeFalsy(); // PATCH 완료 後에도 계속 미표시.
  });
});

// story #2933 H2(P0-H) — Workcell 스테퍼가 `story.trust_stage_changed` SSE를 라이브 갱신
// 트리거로 쓰는지(AttentionQueueView, story #2923와 동형 패턴). SSE payload 자체는 신뢰의
// 소스가 아니다(트리거일 뿐) — REST 재조회(GET /api/stories/{id})의 값만 반영한다(PO 조건②
// 재파생 폴백 없음과 정합, verify-rail.test.tsx #2467 respec 관례 재사용).
describe('StoryDetailPanel — Workcell pipelineStage SSE 라이브 갱신(story #2933 H2)', () => {
  const HUMAN_ID = 'human-1';
  const memberMap = { [HUMAN_ID]: { id: HUMAN_ID, name: '책임자', type: 'human' } };

  // story #2984 §3/§6 — bentoLayout 기본값 true는 색 스테퍼(aria-current="step" 리스트)
  // 대신 물리량 게이지를 렌더한다(현재 단계 라벨은 data-testid="workcell-current-stage"
  // 한 곳). aria-current를 먼저 시도해 bentoLayout={false} 폴백 경로도 계속 커버한다 —
  // 이 SSE 라이브 갱신 테스트들의 관심사는 "어느 단계가 뜨는가"이지 스테퍼 시각 표현이
  // 아니므로 어느 레이아웃이든 같은 헬퍼로 잡는다.
  // 4908 — 상태에서 바로 오는 단계는 게이지 밑 글자를 다시 쓰지 않는다(머리의 상태 칩이 맡음). 그래서 «어느 단계가 뜨는가»는 게이지의 읽는 글(aria-valuetext «n/6 · 단계 글자»)로 잰다 — 이 글은 항상 있다.
  function currentStageLabel(): string | null {
    const legacy = container.querySelector('[aria-current="step"]')?.textContent?.trim();
    if (legacy) return legacy;
    const caption = container.querySelector('[data-testid="workcell-current-stage"]')?.textContent?.trim();
    if (caption) return caption;
    const valueText = container.querySelector('[role="progressbar"]')?.getAttribute('aria-valuetext');
    return valueText ? valueText.split(' · ').slice(1).join(' · ') : null;
  }

  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('story.trust_stage_changed(이 story_id) 수신 → 디바운스 後 GET /api/stories/{id} 재조회로 스테퍼가 갱신된다', async () => {
    const { useSseNotifications } = await import('@/hooks/use-sse-notifications');
    let capturedOnExtraEvent: ((eventName: string, data: unknown) => void) | undefined;
    (useSseNotifications as unknown as ReturnType<typeof vi.fn>).mockImplementation(
      (o: { onExtraEvent?: typeof capturedOnExtraEvent }) => { capturedOnExtraEvent = o.onExtraEvent; },
    );
    const story = makeStory({ id: 's-live', status: 'in-progress', assignee_id: HUMAN_ID, assignee_ids: [HUMAN_ID], trust_stage: 'running' });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      // 정확 일치만 — '/api/stories/s-live/comments' 등 하위 경로가 substring으로 오매칭돼
      // story payload를 comments state에 흘려보내면 안 된다(comments.map 크래시로 실제로 걸림).
      if (typeof url === 'string' && /\/api\/stories\/s-live(\?|$)/.test(url)) {
        return { ok: true, json: async () => ({ data: { ...story, trust_stage: 'needs_input' } }) };
      }
      return { ok: false, json: async () => null };
    }));

    await act(async () => {
      root.render(wrap(<StoryDetailPanel story={story} tasks={[]} onClose={() => {}} memberMap={memberMap} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(currentStageLabel()).toBe('진행 중');

    expect(capturedOnExtraEvent).toBeDefined();
    await act(async () => { capturedOnExtraEvent!('story.trust_stage_changed', { story_id: 's-live', new_stage: 'needs_input' }); });
    await act(async () => { vi.advanceTimersByTime(500); await Promise.resolve(); await Promise.resolve(); });

    expect(currentStageLabel()).toBe('입력 필요');
  });

  it('다른 story_id의 이벤트는 무시한다(이 패널이 보는 story 밖 전이)', async () => {
    const { useSseNotifications } = await import('@/hooks/use-sse-notifications');
    let capturedOnExtraEvent: ((eventName: string, data: unknown) => void) | undefined;
    (useSseNotifications as unknown as ReturnType<typeof vi.fn>).mockImplementation(
      (o: { onExtraEvent?: typeof capturedOnExtraEvent }) => { capturedOnExtraEvent = o.onExtraEvent; },
    );
    const fetchMock = vi.fn(async () => ({ ok: false, json: async () => null }));
    vi.stubGlobal('fetch', fetchMock);
    const story = makeStory({ id: 's-live', status: 'in-progress', assignee_id: HUMAN_ID, assignee_ids: [HUMAN_ID], trust_stage: 'running' });

    await act(async () => {
      root.render(wrap(<StoryDetailPanel story={story} tasks={[]} onClose={() => {}} memberMap={memberMap} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    fetchMock.mockClear();

    await act(async () => { capturedOnExtraEvent!('story.trust_stage_changed', { story_id: 'other-story', new_stage: 'merge_ready' }); });
    await act(async () => { vi.advanceTimersByTime(500); await Promise.resolve(); });

    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining('/api/stories/s-live'), expect.anything());
    expect(currentStageLabel()).toBe('진행 중');
  });

  // PO 리뷰 MEDIUM(PR#3363, 2026-08-22) — story.id 변경 시 「대기 중 타이머」는 지워져도
  // 「이미 발화해 in-flight인 fetch」는 못 막는다. 늦게 도착한 응답이 새 story 패널에 옛
  // story의 stage를 override로 붙이는 레이스를 직접 재현한다: story A에서 SSE 발화→디바운스
  // 만료(fetch 발사)까지 간 다음, fetch가 아직 안 끝난 상태에서 story B로 전환(re-render)하고,
  // 그 뒤에야 story A의 응답이 도착하게 만든다 — story B 값이 안 덮이는지 확認.
  it('SSE로 쏜 fetch가 in-flight인 채 다른 story로 전환되면, 늦게 도착한 응답이 새 story를 덮지 않는다', async () => {
    const { useSseNotifications } = await import('@/hooks/use-sse-notifications');
    let capturedOnExtraEvent: ((eventName: string, data: unknown) => void) | undefined;
    (useSseNotifications as unknown as ReturnType<typeof vi.fn>).mockImplementation(
      (o: { onExtraEvent?: typeof capturedOnExtraEvent }) => { capturedOnExtraEvent = o.onExtraEvent; },
    );
    const storyA = makeStory({ id: 'story-a', status: 'in-progress', assignee_id: HUMAN_ID, assignee_ids: [HUMAN_ID], trust_stage: 'running' });
    const storyB = makeStory({ id: 'story-b', status: 'in-review', assignee_id: HUMAN_ID, assignee_ids: [HUMAN_ID], trust_stage: 'claimed_done' });

    // story-a의 fetch만 손으로 붙잡아 둔다(deferred) — story-b로 전환된 뒤에야 해소한다.
    let resolveStoryAFetch: ((v: unknown) => void) | undefined;
    const storyAFetchPromise = new Promise((resolve) => { resolveStoryAFetch = resolve; });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (typeof url === 'string' && /\/api\/stories\/story-a(\?|$)/.test(url)) {
        return storyAFetchPromise as Promise<{ ok: boolean; json: () => Promise<unknown> }>;
      }
      return { ok: false, json: async () => null };
    }));

    await act(async () => {
      root.render(wrap(<StoryDetailPanel story={storyA} tasks={[]} onClose={() => {}} memberMap={memberMap} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(currentStageLabel()).toBe('진행 중');

    // story-a SSE 발화 → 디바운스 500ms 소진 → fetch 발사(아직 안 끝남, deferred).
    await act(async () => { capturedOnExtraEvent!('story.trust_stage_changed', { story_id: 'story-a', new_stage: 'merge_ready' }); });
    await act(async () => { vi.advanceTimersByTime(500); await Promise.resolve(); });

    // story-a의 fetch가 in-flight인 채로 story-b로 전환(부모가 다른 카드를 클릭한 상황).
    await act(async () => {
      root.render(wrap(<StoryDetailPanel story={storyB} tasks={[]} onClose={() => {}} memberMap={memberMap} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(currentStageLabel()).toBe('리뷰 중'); // story 4906 ⑩ (PO [A]): story-b is in-review/claimed_done — the caption says its STATUS word, the one on its chip (the stage word was «완료 보고됨»)

    // 이제야 story-a의 응답이 늦게 도착 — story-b 패널에 새면 안 된다.
    await act(async () => {
      resolveStoryAFetch!({ ok: true, json: async () => ({ data: { ...storyA, trust_stage: 'merge_ready' } }) });
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    });

    expect(currentStageLabel()).toBe('리뷰 중'); // story 4906 ⑩ (PO [A]): story-b is in-review/claimed_done — the caption says its STATUS word, the one on its chip (the stage word was «완료 보고됨»)
  });

  // PO 리뷰 확장(PR#3363 codex 교차모델, 2026-08-22) — 위 두 테스트가 덮는 "다른 story로
  // 전환" 레이스와 달리, 이건 **같은 story**에 연속 발화한 두 SSE 이벤트의 응답이 네트워크에서
  // 역순 도착하는 경우(E1→fetchA 보류→E2→fetchB→B 먼저 도착→A가 늦게 도착)다. story.id가
  // 안 바뀌므로 currentStoryIdRef 가드는 둘 다 통과시킨다 — AbortController가 fetchA 자체를
  // 죽여야(늦게 온 응답이 절대 반영되지 않아야) 막힌다.
  // ⚠️QA 2R(PR#3363, 카디르 뮤테이션+codex 교차모델 완전독립재현 일치, 2026-08-22) — 이전
  // 버전은 fetchB를 resolve한 뒤 fetchA를 **수동으로 rejectFirstCall!()**해 통과시켰는데,
  // 이 수동 거부가 abort 메커니즘의 실제 작동 여부와 무관하게 항상 같은 결과를 만들어
  // 동어반복이었다(프로덕션의 `fetchAbortRef.current?.abort()` 호출을 제거해도 21/21 그대로
  // 통과 — 회귀보호 0). 처방(codex 구체안): ①첫 fetch의 signal을 저장해 E2 후
  // `signal.aborted===true`를 수동 개입 없이 직접 assert ②수동 reject 완전 삭제 ③fetchA를
  // **성공 응답**으로 resolve해 진짜 역순 도착을 재현 — signal의 abort 리스너(실 fetch의
  // 네이티브 동작 시뮬레이션, 수동 개입 아님)가 실제로 먼저 그 promise를 죽였다면 이 resolve는
  // 이미-settled promise에 대한 무해한 no-op이고, 그게 아니라면(뮤테이션으로 abort()가
  // 빠지면) 이 resolve가 실제로 적용돼 UI가 부당하게 되돌아간다 — 뮤테이션 시 ①②(아래) 두
  // 경로 모두에서 확실히 실패한다.
  it('같은 story에 연속 발화한 두 SSE의 fetch가 역순 도착해도, 먼저 쏜(옛) fetch는 abort돼 나중 값(fetchB)이 유지된다', async () => {
    const { useSseNotifications } = await import('@/hooks/use-sse-notifications');
    let capturedOnExtraEvent: ((eventName: string, data: unknown) => void) | undefined;
    (useSseNotifications as unknown as ReturnType<typeof vi.fn>).mockImplementation(
      (o: { onExtraEvent?: typeof capturedOnExtraEvent }) => { capturedOnExtraEvent = o.onExtraEvent; },
    );
    const story = makeStory({ id: 'story-x', status: 'in-progress', assignee_id: HUMAN_ID, assignee_ids: [HUMAN_ID], trust_stage: 'running' });

    let callCount = 0;
    let firstSignal: AbortSignal | undefined;
    let resolveFirstCall: ((v: unknown) => void) | undefined;
    let resolveSecondCall: ((v: unknown) => void) | undefined;
    vi.stubGlobal('fetch', vi.fn((url: string, init?: { signal?: AbortSignal }) => {
      if (typeof url === 'string' && /\/api\/stories\/story-x(\?|$)/.test(url)) {
        callCount += 1;
        const thisCall = callCount;
        return new Promise((resolve, reject) => {
          if (thisCall === 1) { firstSignal = init?.signal; resolveFirstCall = resolve; }
          if (thisCall === 2) resolveSecondCall = resolve;
          // 실 fetch의 네이티브 동작 시뮬레이션(수동 개입 아님) — signal이 abort되면 그 즉시
          // pending promise가 죽는다. 프로덕션이 실제로 .abort()를 호출했을 때만 발동.
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        });
      }
      return Promise.resolve({ ok: false, json: async () => null });
    }));

    await act(async () => {
      root.render(wrap(<StoryDetailPanel story={story} tasks={[]} onClose={() => {}} memberMap={memberMap} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(currentStageLabel()).toBe('진행 중');

    // E1 — 디바운스 소진 → fetchA 발사(deferred, 아직 안 끝남).
    await act(async () => { capturedOnExtraEvent!('story.trust_stage_changed', { story_id: 'story-x', new_stage: 'needs_input' }); });
    await act(async () => { vi.advanceTimersByTime(500); await Promise.resolve(); });
    expect(callCount).toBe(1);
    expect(firstSignal?.aborted).toBe(false); // 아직 E2 前 — abort 안 됨.

    // E2 — fetchA가 아직 in-flight인 채로 새 이벤트 발화 → 디바운스 재소진 시점에 fetchA를
    // abort하고 fetchB를 발사한다.
    await act(async () => { capturedOnExtraEvent!('story.trust_stage_changed', { story_id: 'story-x', new_stage: 'verified' }); });
    await act(async () => { vi.advanceTimersByTime(500); await Promise.resolve(); });
    expect(callCount).toBe(2);
    // ①수동 개입 없는 직접 assert — 프로덕션이 실제로 이전 컨트롤러를 abort했는지.
    expect(firstSignal?.aborted).toBe(true);

    // fetchB(나중 이벤트) 먼저 도착 — 최신값(Verified) 반영.
    await act(async () => {
      resolveSecondCall!({ ok: true, json: async () => ({ data: { ...story, trust_stage: 'verified' } }) });
      await Promise.resolve(); await Promise.resolve();
    });
    expect(currentStageLabel()).toBe('확인됨');

    // ③fetchA(먼저 쏜 옛 fetch)를 성공 응답으로 resolve — 진짜 역순 «성공» 도착 재현(수동
    // reject 없음). 진짜 abort됐다면(firstSignal.aborted===true, 위에서 이미 확認) 이
    // promise는 abort 리스너가 이미 reject해 settled 상태라 이 resolve 시도는 무해한 no-op.
    await act(async () => {
      resolveFirstCall!({ ok: true, json: async () => ({ data: { ...story, trust_stage: 'needs_input' } }) });
      await Promise.resolve(); await Promise.resolve();
    });
    // ②늦은 «성공» 응답이 부당 반영되지 않았는지 — Verified 유지.
    expect(currentStageLabel()).toBe('확인됨');
  });
});

// story #2922 W2 — Evidence 구획 = ProofCapsule density="full" 실배선. glance-hero.tsx의
// buildEvidence/buildTrustSeal와 동일 no-fiction 규율(신호 없는 필드는 렌더 안 함)을 판다.
describe('StoryDetailPanel — Workcell Evidence 구획 실배선(story #2922 W2)', () => {
  const HUMAN_ID = 'human-1';
  const memberMap = { [HUMAN_ID]: { id: HUMAN_ID, name: '책임자', type: 'human' } };

  async function mountEvidence(storyOverrides: Record<string, unknown>, gates: Array<Record<string, unknown>>) {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (typeof url === 'string' && url.includes('/api/gates?work_item_id=')) {
        return { ok: true, json: async () => gates };
      }
      return { ok: false, json: async () => null };
    }));
    await act(async () => {
      root.render(wrap(
        // story #2933 H1 — Workcell 자체가 pipelineStage(=story.trust_stage) 없으면 렌더 안
        // 되므로(no-fiction 게이트), 이 스위트의 실제 대상(Evidence 구획)과 무관하게 값을
        // 채워 Workcell을 띄운다. storyOverrides가 trust_stage를 명시하면 그게 우선.
        <StoryDetailPanel
          story={makeStory({ status: 'in-review', assignee_id: HUMAN_ID, assignee_ids: [HUMAN_ID], trust_stage: 'claimed_done', ...storyOverrides })}
          tasks={[]} onClose={() => {}} memberMap={memberMap}
        />,
      ));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  }

  it('pending merge 게이트(risk_grade=high) → 게이트 액션 버튼이 그 게이트로 링크된다', async () => {
    await mountEvidence({}, [{ id: 'gate-1', gate_type: 'merge', status: 'pending', risk_grade: 'high', neutral_facts: {} }]);
    const link = Array.from(container.querySelectorAll('a')).find((a) => a.getAttribute('href') === '/gates/gate-1');
    expect(link).toBeTruthy();
    expect(link?.textContent).toContain('병합 결재');
  });

  it('merge 게이트가 이미 resolved면 게이트 버튼을 다시 안 띄운다(no-fiction — 끝난 결정을 대기 중처럼 보이면 안 됨)', async () => {
    await mountEvidence({ human_verified: true, human_verified_by: HUMAN_ID, human_verified_at: '2026-08-20T00:00:00Z' }, [
      { id: 'gate-1', gate_type: 'merge', status: 'approved', risk_grade: 'high', neutral_facts: {} },
    ]);
    const link = Array.from(container.querySelectorAll('a')).find((a) => a.getAttribute('href') === '/gates/gate-1');
    expect(link).toBeFalsy();
  });

  it('human_verified → TrustSeal이 검증자 실명으로 렌더된다(주장이 아니라 검증)', async () => {
    await mountEvidence({ human_verified: true, human_verified_by: HUMAN_ID, human_verified_at: '2026-08-20T00:00:00Z' }, [
      { id: 'gate-1', gate_type: 'merge', status: 'approved', neutral_facts: {} },
    ]);
    expect(container.textContent).toContain('책임자');
  });

  it('merge 게이트 neutral_facts.ci_result=pass → Evidence autoVerify passed 신호가 렌더된다', async () => {
    await mountEvidence({ self_reported: true }, [{ id: 'gate-1', gate_type: 'merge', status: 'pending', neutral_facts: { ci_result: 'pass' } }]);
    // ProofCapsule FullVariant의 evidence.autoVerify==='passed' 렌더 텍스트(proofCapsule.evidence.autoPassed).
    expect(container.textContent).toMatch(/자동|검증|passed/i);
  });

  it('신호가 하나도 없으면(게이트 0·self_reported/human_verified 둘 다 false) 정직한 빈 상태 그대로다', async () => {
    await mountEvidence({}, []);
    expect(container.textContent).toContain('아직 근거 없음');
  });
});

// story #2922 W5 — GET /{id}/references?direction=outgoing 응답을 ChatProofSection과 동일
// parseStoryProofReferences로 재해석해 Workcell Conversation 구획 요약(건수+링크)을 채운다.
// 전용 fetch 신설 없이 기존 outgoingRefs 왕복에 편승하는 배선이 실제로 도는지 mount로 검증.
describe('StoryDetailPanel — Workcell Conversation 구획 대화근거 요약 배선(story #2922 W5)', () => {
  const HUMAN_ID = 'human-1';
  const memberMap = { [HUMAN_ID]: { id: HUMAN_ID, name: '책임자', type: 'human' } };

  async function mountWithReferences(referencesJson: unknown) {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (typeof url === 'string' && url.includes('/references?direction=outgoing')) {
        return { ok: true, json: async () => referencesJson };
      }
      return { ok: false, json: async () => null };
    }));
    await act(async () => {
      root.render(wrap(
        // story #2933 H1 — Workcell 자체가 pipelineStage(=story.trust_stage) 없으면 렌더 안
        // 되므로(no-fiction 게이트), 이 스위트의 실제 대상(Conversation 구획)과 무관하게
        // 값을 채워 Workcell을 띄운다.
        <StoryDetailPanel
          story={makeStory({ status: 'in-review', assignee_id: HUMAN_ID, assignee_ids: [HUMAN_ID], trust_stage: 'claimed_done' })}
          tasks={[]} onClose={() => {}} memberMap={memberMap}
        />,
      ));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
  }

  it('proof 참조가 있으면 Workcell Conversation 구획에 건수+링크가 렌더된다', async () => {
    await mountWithReferences({
      data: [{
        id: 'ref-1', created_at: '2026-08-20T00:00:00Z', form: 'proof', target_type: 'chat_message', still_exists: true,
        proof_payload: {
          conversation_id: 'conv-1', start_message_id: 'msg-1',
          snapshot: [{ message_id: 'msg-1', author_id: 'a1', content: 'hi', created_at: '2026-08-20T00:00:00Z' }],
        },
      }],
    });
    // href만으로는 아래 독립 ChatProofSection(같은 엔드포인트 소비)도 동일 href를 만들어
    // 확실한 구분자가 못 된다 — Workcell 전용 문구("대화 근거 N건 보기", ChatProofSection의
    // "대화 근거 · 날짜"와 다른 문구)를 가진 링크로 좁힌다.
    const link = Array.from(container.querySelectorAll('a')).find(
      (a) => a.getAttribute('href') === '/chats/conv-1?messageId=msg-1' && a.textContent?.includes('대화 근거 1건 보기'),
    );
    expect(link).toBeTruthy();
  });

  it('proof 참조가 0건이면 "연결된 대화 없음"이 정직하게 뜬다(침묵 아님)', async () => {
    await mountWithReferences({ data: [] });
    expect(container.textContent).toContain('연결된 대화 없음');
  });
  // story #4231 3차(b) — 4595 보강: 대화 근거 링크는 목적지만 state에 담고 href는 useMemo로 만든다(프로젝트가 바뀌어도 references를
  // 다시 받지 않는다). 4595 병합 코드에 빠져 있던 «재fetch 0» 테스트.
  it('⭐프로젝트 전환(전환 대기 목표 변경)에 references를 다시 받지 않고, 링크만 새 목표 프로젝트를 싣는다', async () => {
    await mountWithReferences({
      data: [{
        id: 'ref-1', created_at: '2026-08-20T00:00:00Z', form: 'proof', target_type: 'chat_message', still_exists: true,
        proof_payload: {
          conversation_id: 'conv-1', start_message_id: 'msg-1',
          snapshot: [{ message_id: 'msg-1', author_id: 'a1', content: 'hi', created_at: '2026-08-20T00:00:00Z' }],
        },
      }],
    });
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const refCalls = () => fetchMock.mock.calls.filter(([u]) => typeof u === 'string' && u.includes('/references?direction=outgoing')).length;
    const before = refCalls();
    expect(before).toBeGreaterThan(0);
    const { setPendingProjectTarget } = await import('@/lib/pending-project-switch');
    try {
      await act(async () => { setPendingProjectTarget('proj-B'); });
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      expect(refCalls()).toBe(before);
      const link = Array.from(container.querySelectorAll('a')).find((a) => a.textContent?.includes('대화 근거 1건 보기'));
      expect(link?.getAttribute('href')).toBe('/chats/conv-1?messageId=msg-1&p=proj-B');
    } finally {
      await act(async () => { setPendingProjectTarget(null); });
    }
  });
});

// story #3169(P2·prod 실사용·선생님 제보) — prod 실사고 재현: DELETE 200(성공) 4초 뒤 같은
// id에 재시도 DELETE→404가 handleDelete의 `!res.ok` 무조건 실패 분기(#2485)에 걸려 "이미
// 지워졌다(=사실상 성공)"인데도 실패 토스트로 표시됐다. 이 스위트는 ①404를 성공 경로와
// 합류시키는지 ②진짜 실패(5xx)는 여전히 실패로 남는지 ③동기 더블클릭이 fetch를 한 번만
// 내보내는지(in-flight ref 가드) 값으로 고정한다.
describe('StoryDetailPanel — 삭제 404/이중발사 처방(story #3169)', () => {
  async function clickDeleteThenConfirm() {
    // story 4945 — 지우기는 «더 보기 ⋯» 메뉴 안(닫기 옆 늘 떠 있던 휴지통을 옮김): ⋯ → «스토리 삭제» 항목
    const moreButton = container.querySelector<HTMLButtonElement>('button[aria-label="더 보기"]');
    await act(async () => { moreButton?.click(); });
    const deleteItem = Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((i) => i.textContent?.trim() === '스토리 삭제');
    await act(async () => { deleteItem?.click(); });
    // 확認 다이얼로그는 Dialog(Radix 계열, document.body에 포탈)라 container 안에는 없다.
    const confirmButton = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent === '영구 삭제');
    return confirmButton;
  }

  it('DELETE 404(이미 삭제됨) — 실패 토스트 없이 onDeleteSuccess+onClose가 성공과 동일하게 불린다', async () => {
    const fetchMock = vi.fn(async (url: string, init?: { method?: string }) => {
      if (url === '/api/stories/s1' && init?.method === 'DELETE') {
        return { ok: false, status: 404, json: async () => ({ error: 'Story not found' }) };
      }
      return { ok: false, json: async () => null };
    });
    vi.stubGlobal('fetch', fetchMock);
    const onDeleteSuccess = vi.fn();
    const onClose = vi.fn();
    await act(async () => {
      root.render(wrap(<StoryDetailPanel story={makeStory()} tasks={[]} onClose={onClose} onDeleteSuccess={onDeleteSuccess} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    const confirmButton = await clickDeleteThenConfirm();
    await act(async () => { confirmButton?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(container.textContent).not.toContain('스토리 삭제에 실패했습니다.');
    expect(onDeleteSuccess).toHaveBeenCalledWith('s1');
    expect(onClose).toHaveBeenCalled();
  });

  it('DELETE 500(진짜 실패) — 여전히 실패 토스트가 뜨고 onDeleteSuccess/onClose는 안 불린다(회귀 0)', async () => {
    const fetchMock = vi.fn(async (url: string, init?: { method?: string }) => {
      if (url === '/api/stories/s1' && init?.method === 'DELETE') {
        return { ok: false, status: 500, json: async () => ({ error: 'boom' }) };
      }
      return { ok: false, json: async () => null };
    });
    vi.stubGlobal('fetch', fetchMock);
    const onDeleteSuccess = vi.fn();
    const onClose = vi.fn();
    await act(async () => {
      root.render(wrap(<StoryDetailPanel story={makeStory()} tasks={[]} onClose={onClose} onDeleteSuccess={onDeleteSuccess} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    const confirmButton = await clickDeleteThenConfirm();
    await act(async () => { confirmButton?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(container.textContent).toContain('스토리를 삭제하지 못했어요.');
    expect(onDeleteSuccess).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('확認 버튼이 같은 tick에 두 번(동기 더블클릭) 눌려도 DELETE fetch는 한 번만 나간다(in-flight ref 가드)', async () => {
    let resolveDelete: (() => void) | null = null;
    const fetchMock = vi.fn(async (url: string, init?: { method?: string }) => {
      if (url === '/api/stories/s1' && init?.method === 'DELETE') {
        await new Promise<void>((resolve) => { resolveDelete = resolve; });
        return { ok: true, status: 200, json: async () => null };
      }
      return { ok: false, json: async () => null };
    });
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => {
      root.render(wrap(<StoryDetailPanel story={makeStory()} tasks={[]} onClose={() => {}} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    const confirmButton = await clickDeleteThenConfirm();
    // 두 번째 dispatch까지 await 없이 같은 act 안에서 동기로 — deletingRef가 없으면 둘 다
    // 첫 fetch(아직 in-flight, resolveDelete 미호출)를 지나쳐 두 번째 fetch까지 나간다.
    await act(async () => {
      confirmButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      confirmButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    const deleteCalls = fetchMock.mock.calls.filter(
      ([url, init]) => url === '/api/stories/s1' && (init as { method?: string } | undefined)?.method === 'DELETE',
    );
    expect(deleteCalls.length).toBe(1);

    resolveDelete!();
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  });
});

// story #3557(유나 §17-20류 낱말, 페드루 PO 確定 2026-09-06) — 라벨 제거 버튼 접근성
// 이름이 하드코딩 영문(`Remove ${label.name}`)이라 한국어 화면에서도 스크린리더가
// 영어로 읽었다 — board.removeItemAction(contentRules.removeItemAction과 같은 문구,
// 네임스페이스가 안 닿아 형제 키)으로 교체.
describe('StoryDetailPanel — 라벨 제거 버튼 접근성 이름 i18n(story #3557)', () => {
  it('라벨 제거 버튼 aria-label이 한국어 화면에서 한국어로 뜬다("{item} 제거")', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (typeof url === 'string' && url.startsWith('/api/item-labels')) {
        return { ok: true, json: async () => [{ id: 'il1', label_id: 'l1' }] };
      }
      if (url === '/api/labels') {
        return { ok: true, json: async () => [{ id: 'l1', name: 'bug', color: null }] };
      }
      return { ok: false, json: async () => null };
    }));
    await act(async () => {
      root.render(wrap(<StoryDetailPanel story={makeStory()} tasks={[]} onClose={() => {}} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    const removeBtn = container.querySelector('button[aria-label="bug 제거"]');
    expect(removeBtn).toBeTruthy();
  });
});

// story #3638(유나 §8 별건, patchStory 층에서 발견) — handleAssigneeToggle 형제는 이미
// 실패 토스트를 냈는데(else 분기), 제목/설명/완료기준 저장은 편집창만 닫히고 조용히
// 원래 값으로 남아 실패 신호가 없었다. 기본 stubFetch(모든 fetch → ok:false)가 이미
// PATCH 실패를 재현하므로 별도 스텁 없이 그대로 실패 경로를 탄다.
describe('StoryDetailPanel — 제목/설명/완료기준 저장 실패 시 문장(story #3638)', () => {
  function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
    const proto = el instanceof HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }

  it('제목 저장 실패 시 titleSaveFailed 토스트가 뜬다(구 조용히 닫히는 편집창)', async () => {
    await act(async () => {
      root.render(wrap(<StoryDetailPanel story={makeStory({ title: '원래 제목' })} tasks={[]} onClose={() => {}} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    const titleBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('원래 제목'));
    await act(async () => { titleBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    const input = container.querySelector('input[data-slot="ds-input"][data-testid="story-title-input"]') as HTMLInputElement;
    await act(async () => { setNativeValue(input, '새 제목'); });
    const saveBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '저장');
    await act(async () => { saveBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true })); await Promise.resolve(); await Promise.resolve(); });

    expect(container.textContent).toContain('제목을 저장하지 못했어요.');
  });
});

// story #3703(FE 완전성-정직, 유나 § 2026-09-08) — Tasks 탭 라벨이 로드된 tasks.length가
// 아니라 진짜 총계(tasksTotalCount)를 말해야 「Tasks (20)」이 "총 20개"로 오독되지 않는다.
// 로드분<총계면 목록 아래에 그 사실을 한 줄로 드러낸다(더 보기 버튼 유무와 무관한 축).
describe('StoryDetailPanel — tasksTotalCount(story #3703, 완전성-정직)', () => {
  function makeTask(id: string): Task {
    return { id, title: `task-${id}`, status: 'todo' };
  }

  it('tasksTotalCount 미제공(하위호환) — tasks.length를 그대로 라벨에 쓴다(회귀 0)', async () => {
    await act(async () => {
      root.render(wrap(<StoryDetailPanel story={makeStory()} tasks={[makeTask('1'), makeTask('2')]} onClose={() => {}} />));
    });
    const tasksTab = [...container.querySelectorAll('button')].find((b) => b.textContent?.startsWith('태스크'));
    expect(tasksTab?.textContent).toBe('태스크 (2)');
  });

  it('tasksTotalCount가 로드분보다 크면 라벨=총계이고, 목록 아래에 "로드분/총계" 정직 문구가 뜬다', async () => {
    await act(async () => {
      root.render(wrap(
        <StoryDetailPanel story={makeStory()} tasks={[makeTask('1'), makeTask('2')]} tasksTotalCount={25} onClose={() => {}} />,
      ));
    });
    const tasksTab = [...container.querySelectorAll('button')].find((b) => b.textContent?.startsWith('태스크'));
    expect(tasksTab?.textContent).toBe('태스크 (25)'); // 20개만 로드됐어도 탭은 총계를 말한다.
    expect(container.textContent).toContain(koMessages.board.tasksPartialCount.replace('{total}', '25').replace('{loaded}', '2'));
  });

  it('tasksTotalCount === tasks.length(완결)면 정직 문구가 안 뜬다(과잉 경고 방지)', async () => {
    await act(async () => {
      root.render(wrap(
        <StoryDetailPanel story={makeStory()} tasks={[makeTask('1'), makeTask('2')]} tasksTotalCount={2} onClose={() => {}} />,
      ));
    });
    const tasksTab = [...container.querySelectorAll('button')].find((b) => b.textContent?.startsWith('태스크'));
    expect(tasksTab?.textContent).toBe('태스크 (2)');
    expect(container.textContent).not.toContain('표시 중');
  });

  it('nextTasksCursor가 없는 호출부(flow-node-story-panel류, 더 보기 버튼 자체가 없음)여도 정직 문구는 뜬다', async () => {
    await act(async () => {
      root.render(wrap(
        <StoryDetailPanel story={makeStory()} tasks={[makeTask('1')]} tasksTotalCount={5} nextTasksCursor={null} onClose={() => {}} />,
      ));
    });
    expect(container.textContent).toContain('5개 중 1개 표시 중');
    // 더 보기 버튼은 nextTasksCursor 축이라 안 뜬다(별개 — 이 테스트가 둘을 명시적으로 가른다).
    const loadMoreBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '더 보기');
    expect(loadMoreBtn).toBeUndefined();
  });

  // story #3703 CHANGES(카디르 QA blocker①, 2026-09-08) — tasks.length===0인데
  // tasksTotalCount>0(첫 페이지가 마침 빈 배열인 대표 시나리오)이면 「태스크가 없어요」로
  // 단정하지 않고 정직 문구가 떠야 한다 — 이 PR이 막으려던 바로 그 오단정이 재발했었다.
  it('로드분 0건이어도 tasksTotalCount>0이면 "태스크가 없어요"가 아니라 정직 문구가 뜬다', async () => {
    await act(async () => {
      root.render(wrap(
        <StoryDetailPanel story={makeStory()} tasks={[]} tasksTotalCount={57} onClose={() => {}} />,
      ));
    });
    expect(container.textContent).not.toContain('태스크가 없어요');
    expect(container.textContent).toContain('57개 중 0개 표시 중');
  });

  it('로드분 0건이고 tasksTotalCount도 0(또는 미제공)이면 "태스크가 없어요"가 정당하게 뜬다(무회귀)', async () => {
    await act(async () => {
      root.render(wrap(<StoryDetailPanel story={makeStory()} tasks={[]} tasksTotalCount={0} onClose={() => {}} />));
    });
    expect(container.textContent).toContain('태스크가 없어요');

    await act(async () => { root.unmount(); });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(wrap(<StoryDetailPanel story={makeStory()} tasks={[]} onClose={() => {}} />)); // tasksTotalCount 미제공
    });
    expect(container.textContent).toContain('태스크가 없어요');
  });
});

// story #3709(FE 완전성-정직, 3704 후속) — 조회 中(응답 前)엔 tasks=[]·tasksTotalCount=null
// 상태가 tasksLoading 없이는 "정말 0개"와 구별이 안 갔다. flow-node-story-panel.tsx와
// 같은 낱말(t('loading')="불러오는 중...")로 조회 중임을 그대로 드러낸다.
describe('StoryDetailPanel — tasksLoading(story #3709, 완전성-정직)', () => {
  function makeTask(id: string): Task {
    return { id, title: `task-${id}`, status: 'todo' };
  }

  it('tasksLoading=true면 tasks=[]·tasksTotalCount=null이어도 "태스크가 없어요" 대신 "불러오는 중"이 뜬다', async () => {
    await act(async () => {
      root.render(wrap(
        <StoryDetailPanel story={makeStory()} tasks={[]} tasksTotalCount={null} tasksLoading onClose={() => {}} />,
      ));
    });
    expect(container.textContent).not.toContain(koMessages.board.noTasks);
    expect(container.textContent).toContain(koMessages.board.loading);
  });

  it('tasksLoading=false(기본값, 미제공)면 기존 동작 그대로 — 회귀 0', async () => {
    await act(async () => {
      root.render(wrap(<StoryDetailPanel story={makeStory()} tasks={[]} tasksTotalCount={0} onClose={() => {}} />)); // tasksLoading 미제공
    });
    expect(container.textContent).toContain(koMessages.board.noTasks);
    expect(container.textContent).not.toContain(koMessages.board.loading);
  });

  it('tasksLoading=true는 실제 태스크가 이미 있어도(예: 낙관적 이전 값 잔존) 우선한다 — 조회 中 신호가 최우선', async () => {
    await act(async () => {
      root.render(wrap(
        <StoryDetailPanel story={makeStory()} tasks={[makeTask('1')]} tasksTotalCount={1} tasksLoading onClose={() => {}} />,
      ));
    });
    expect(container.textContent).toContain(koMessages.board.loading);
    expect(container.textContent).not.toContain('task-1');
  });

  // story #3709 후속(페드루 PO 지적, 유나 PASS 뒤 한 줄 더, 2026-09-09) — 탭 라벨
  // 「Tasks (0)」이 조회 中에도 개수를 말해, 40px 아래 본문의 「불러오는 중...」과
  // 같은 화면 두 세계였다(탭=아는 척, 본문=정직).
  it('조회 中엔 탭 라벨이 개수를 안 보인다 — 응답 뒤엔 다시 보인다', async () => {
    await act(async () => {
      root.render(wrap(
        <StoryDetailPanel story={makeStory()} tasks={[]} tasksTotalCount={null} tasksLoading onClose={() => {}} />,
      ));
    });
    const tasksTab = () => [...container.querySelectorAll('button')].find((b) => b.textContent?.startsWith('태스크'));
    expect(tasksTab()?.textContent).toBe('태스크'); // "(0)" 없음 — 조회 中이라 아직 모른다.

    await act(async () => { root.unmount(); });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(wrap(
        <StoryDetailPanel story={makeStory()} tasks={[makeTask('1')]} tasksTotalCount={1} onClose={() => {}} />,
      ));
    });
    expect(tasksTab()?.textContent).toBe('태스크 (1)'); // 응답 뒤엔 지금처럼 수 표시.
  });
});

// story #3786(유나 定 §2·확인 축2) — 의존성 추가 422 응답에서 cycle/self-reference를
// error.code로 가른다(예전엔 message 문자열에서 한글 "사이클"을 찾는 반창고였다 — en
// 로케일 착지 순간 항상 거짓이 됐을 자리). 아래 두 테스트는 message에 "사이클"이 **없는**
// 상태(en을 흉내)에서도 code만으로 정확히 갈리는지 고정한다.
describe('StoryDetailPanel — 의존성 추가 422 cycle/self-reference 판정(story #3786)', () => {
  function stubDepFlow(errorPayload: { code: string; message: string }) {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/stories?')) {
        return { ok: true, json: async () => ({ data: [{ id: 'cand-1', title: 'Candidate Story', story_number: 9, is_reference_candidate: true }] }) };
      }
      if (url === '/api/dependencies' && init?.method === 'POST') {
        return { ok: false, status: 422, json: async () => ({ error: errorPayload }) };
      }
      return { ok: false, json: async () => null };
    }));
  }

  async function openAddDepAndClickCandidate() {
    await act(async () => {
      root.render(wrap(
        <StoryDetailPanel story={makeStory()} tasks={[]} onClose={() => {}} projectId="proj-1" />,
      ));
    });
    const addBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === koMessages.board.dep.add);
    expect(addBtn).not.toBeUndefined();
    await act(async () => { addBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });

    const candidateBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('Candidate Story'));
    expect(candidateBtn).not.toBeUndefined();
    await act(async () => { candidateBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
  }

  it('⭐code=DEPENDENCY_CYCLE(en message, "사이클" 없음) → cycleDetected 토스트(message 문자열과 무관)', async () => {
    stubDepFlow({ code: 'DEPENDENCY_CYCLE', message: 'This dependency would create a cycle' });
    await openAddDepAndClickCandidate();
    expect(container.textContent).toContain(koMessages.board.dep.cycleDetected);
    expect(container.textContent).not.toContain(koMessages.board.dep.invalidSelf);
  });

  it('code=DEPENDENCY_SELF_REFERENCE(en message) → invalidSelf 토스트', async () => {
    stubDepFlow({ code: 'DEPENDENCY_SELF_REFERENCE', message: 'An item cannot depend on itself' });
    await openAddDepAndClickCandidate();
    expect(container.textContent).toContain(koMessages.board.dep.invalidSelf);
    expect(container.textContent).not.toContain(koMessages.board.dep.cycleDetected);
  });
});

// story #3997 CHANGES(자체 그라운딩 확장 + 카디르 「고르는 자리」 전수, 페드루 확定
// 2026-09-17) — 담당자 배정 토글 피커(members prop, kanban-board.tsx의 /api/members
// fetch로 채워짐)가 「시스템 발행」을 못 걸렀다.
describe('StoryDetailPanel — 담당자 배정 토글 시스템 발행 제외(story #3997 CHANGES)', () => {
  it('⭐담당자 편집 후보에 「시스템 발행」이 안 뜨고 실 멤버는 그대로 뜬다', async () => {
    stubFetch();
    const members = [
      { id: 'm1', name: '유나', type: 'human' },
      { id: 'sp1', name: '시스템 발행', type: 'agent', runtime_type: 'system-publisher' },
      { id: 'a1', name: '점검봇', type: 'agent', runtime_type: 'claude-code' },
    ];
    await act(async () => {
      root.render(wrap(
        <StoryDetailPanel story={makeStory()} tasks={[]} onClose={() => {}} projectId="proj-1" members={members} />,
      ));
    });
    const editBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(koMessages.board.edit));
    expect(editBtn).not.toBeUndefined();
    await act(async () => { editBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });

    const candidateBtns = [...container.querySelectorAll('button')].map((b) => b.textContent ?? '');
    expect(candidateBtns.some((t) => t.includes('시스템 발행'))).toBe(false);
    expect(candidateBtns.some((t) => t.includes('유나'))).toBe(true);
    expect(candidateBtns.some((t) => t.includes('점검봇'))).toBe(true);
  });
});

// story #4284(유나 판정) — 담당자 고르기 목록에는 사람 · 에이전트가 섞인다. 이름 없는 구성원의 머리글자 자리는 타입대로(에이전트 Bot · 사람 User).
describe('StoryDetailPanel — 담당자 고르기 목록의 이름 없는 구성원 아이콘(story #4284)', () => {
  it('⭐이름 없는 에이전트는 Bot · 이름 없는 사람은 User', async () => {
    stubFetch();
    const members = [
      { id: 'a-unnamed', name: null, type: 'agent' },
      { id: 'h-unnamed', name: null, type: 'human' },
    ];
    await act(async () => {
      root.render(wrap(
        <StoryDetailPanel story={makeStory({})} tasks={[]} onClose={() => {}} memberMap={{}} members={members} />,
      ));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const edit = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith("✎"));
    expect(edit, '담당자 편집 버튼').toBeTruthy();
    await act(async () => { edit!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    const rows = [...container.querySelectorAll('button')].filter((b) => b.textContent?.includes(koMessages.common.memberUnnamed));
    expect(rows).toHaveLength(2);
    const iconOf = (i: number) => rows[i]!.querySelector('svg')?.getAttribute('class') ?? '';
    expect(iconOf(0)).toContain('lucide-bot');
    expect(iconOf(1)).toMatch(/lucide-user(?![-\w])/);
  });
});

describe('StoryDetailPanel — 담당자 고르기 목록의 이름 없는 행 가르기(story #4284 유나 판정)', () => {
  async function openPicker(members: Array<{ id: string; name: string | null; type: string }>) {
    stubFetch();
    await act(async () => {
      root.render(wrap(<StoryDetailPanel story={makeStory({})} tasks={[]} onClose={() => {}} memberMap={{}} members={members} />));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const edit = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith('✎'));
    await act(async () => { edit!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    return [...container.querySelectorAll('button')].filter((b) => b.textContent?.includes(koMessages.common.memberUnnamed)).map((b) => b.textContent?.trim() ?? '');
  }

  it('⭐이름 없는 구성원 둘 → 행 라벨이 id 꼬리로 서로 다르다', async () => {
    const rows = await openPicker([
      { id: 'a1000000-0000-4000-8000-000000000001', name: null, type: 'human' },
      { id: 'b2000000-0000-4000-8000-000000000002', name: null, type: 'agent' },
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('a1000000');
    expect(rows[1]).toContain('b2000000');
  });

  it('이름 없는 구성원이 하나면 꼬리 없음', async () => {
    const rows = await openPicker([
      { id: 'a1000000-0000-4000-8000-000000000001', name: null, type: 'human' },
      { id: 'm-named', name: 'Pedro', type: 'human' },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).not.toContain('a1000000');
  });
});

// story #4284(까디르 CHANGES) — 워크셀 메시지 작성자: 목록에 없는 작성자는 id 통째가 아니라 «알 수 없는 구성원».
describe('StoryDetailPanel — 워크셀 메시지의 모르는 작성자(story #4284)', () => {
  it('⭐목록에 없는 작성자 → «알 수 없는 구성원» · 작성자 id는 화면에 없음', async () => {
    const UNKNOWN = 'f00dcafe-0000-4000-8000-00000000abcd';
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (typeof url === 'string' && url.includes('/comments?limit=20')) {
        return { ok: true, json: async () => ({ data: [{ id: 'c1', story_id: 's1', content: '모르는 작성자 댓글', created_by: UNKNOWN, created_at: '2026-09-25T00:00:00Z' }], meta: {} }) };
      }
      return { ok: false, json: async () => null };
    }));
    await act(async () => {
      root.render(wrap(<StoryDetailPanel story={makeStory({ status: 'in-progress' })} tasks={[]} onClose={() => {}} memberMap={{}} />));
    });
    await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
    expect(container.textContent).toContain('모르는 작성자 댓글');
    expect(container.textContent).toContain(koMessages.common.memberUnknown);
    expect(container.textContent).not.toContain(UNKNOWN);
  });
});

// story #4302(유나 판정) — 댓글 탭 수는 불러온 쪽(20건씩)의 수다: 다음 커서가 있으면 «댓글 (20+)» · 없으면 맨 수.
describe('StoryDetailPanel — 댓글 탭 수 한계 표기(story #4302)', () => {
  const comment = (i: number) => ({ id: `c${i}`, story_id: 's1', content: `댓글 ${i}`, created_by: 'm1', created_at: '2026-09-25T00:00:00Z' });
  async function mountWith(nextCursor: string | null) {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (typeof url === 'string' && url.includes('/comments?limit=20')) {
        return { ok: true, json: async () => ({ data: Array.from({ length: 20 }, (_, i) => comment(i)), meta: { next_cursor: nextCursor, has_more: nextCursor !== null } }) };
      }
      return { ok: false, json: async () => null };
    }));
    await act(async () => {
      root.render(wrap(<StoryDetailPanel story={makeStory({})} tasks={[]} onClose={() => {}} memberMap={{}} />));
    });
    await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
    return [...container.querySelectorAll('[role="tab"]')].map((el) => el.textContent ?? '');
  }

  it('⭐다음 커서가 있으면 «댓글 (20+)»', async () => {
    expect(await mountWith('2026-09-24T00:00:00Z')).toContain('댓글 (20+)');
  });

  it('⭐«댓글 (20+)» → 댓글 탭 «더 보기»로 마지막 쪽(5건 · 커서 없음) → «댓글 (25)»(까디르 델타 · 전환)', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (typeof url === 'string' && url.includes('/comments?limit=20&cursor=')) {
        return { ok: true, json: async () => ({ data: Array.from({ length: 5 }, (_, i) => comment(100 + i)), meta: { next_cursor: null, has_more: false } }) };
      }
      if (typeof url === 'string' && url.includes('/comments?limit=20')) {
        return { ok: true, json: async () => ({ data: Array.from({ length: 20 }, (_, i) => comment(i)), meta: { next_cursor: 'cur-1', has_more: true } }) };
      }
      return { ok: false, json: async () => null };
    }));
    await act(async () => {
      root.render(wrap(<StoryDetailPanel story={makeStory({})} tasks={[]} onClose={() => {}} memberMap={{}} />));
    });
    await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
    const commentsTab = [...container.querySelectorAll('[role="tab"]')].find((el) => el.textContent?.includes('댓글'))! as HTMLElement;
    expect(commentsTab.textContent).toBe('댓글 (20+)');
    await act(async () => { commentsTab.dispatchEvent(new MouseEvent('click', { bubbles: true })); commentsTab.click(); });
    await act(async () => { for (let i = 0; i < 4; i++) await Promise.resolve(); });
    const more = [...container.querySelectorAll('button')].find((b) => b.textContent === koMessages.board.loadMore)!;
    expect(more, '댓글 더 보기').toBeTruthy();
    await act(async () => { more.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
    const after = [...container.querySelectorAll('[role="tab"]')].find((el) => el.textContent?.includes('댓글'))!;
    expect(after.textContent).toBe('댓글 (25)');
  });

  it('다 불러왔으면 «댓글 (20)»', async () => {
    const tabs = await mountWith(null);
    expect(tabs).toContain('댓글 (20)');
    expect(tabs.some((t) => t.includes('20+'))).toBe(false);
  });
});

// [SID:4286 · 유나 06:48Z] 스토리 패널 작업 셀 — 이름 없는 에이전트의 읽는 글자는 «이름 없는 구성원»(4646 모양 · 타입은 Bot 아이콘이 가른다).
// «이름 없는 에이전트»는 대화 미연결 배너 한 자리 전용.
describe('StoryDetailPanel — 이름 없는 에이전트 라벨([SID:4286])', () => {
  it('실행 칸에 «실행 이름 없는 구성원» · «이름 없는 에이전트» 0', async () => {
    const AGENT_ID = 'agent-noname';
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (typeof url === 'string' && url.includes('/api/gates?work_item_id=')) {
        return { ok: true, json: async () => [{ id: 'gate-1', gate_type: 'merge', status: 'pending', neutral_facts: { ci_result: 'pass' } }] };
      }
      return { ok: false, json: async () => null };
    }));
    await act(async () => {
      root.render(wrap(
        <StoryDetailPanel
          story={makeStory({ status: 'in-review', assignee_id: AGENT_ID, assignee_ids: [AGENT_ID], trust_stage: 'claimed_done', self_reported: true })}
          tasks={[]} onClose={() => {}} memberMap={{ [AGENT_ID]: { id: AGENT_ID, name: null as unknown as string, type: 'agent' } }}
        />,
      ));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(container.textContent).toContain('실행 이름 없는 구성원');
    expect(container.textContent).not.toContain('이름 없는 에이전트');
  });
});

// [SID:4300] 이름표 = 넘겨받은 프로젝트 범위 + 패널에 보이는 id가 거기 없을 때만 조직 범위(ORG_NAMES_URL · 비활성 포함).
// 보드로 열든 흐름 그래프로 열든 같은 표(프로젝트 범위)를 넘기므로, 권한이 회수된 검증자도 두 진입 모두 이름으로 선다.
describe('StoryDetailPanel — 이름표 조직 범위 보충([SID:4300])', () => {
  const VERIFIER = 'om-revoked';
  const OWNER = 'om-a';
  const projectMap = { [OWNER]: { id: OWNER, name: '안나', type: 'human' } };
  const verifiedStory = { human_verified: true, human_verified_by: VERIFIER, human_verified_at: '2026-08-20T00:00:00Z', status: 'in-review', trust_stage: 'claimed_done', assignee_id: OWNER, assignee_ids: [OWNER] } as const;

  let membersCalls = 0;
  let orgResponse: () => Promise<unknown>;
  beforeEach(() => {
    resetOrgMembersCacheForTests();
    membersCalls = 0;
    orgResponse = async () => ({ ok: true, json: async () => ({ data: [{ id: VERIFIER, name: '권회수', type: 'human' }] }) });
    useDashboardContextMock.mockReturnValue({ currentTeamMemberId: 'me-1', projectMemberships: [], orgMemberships: [], currentMemberType: 'human', orgId: 'org-1' });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === ORG_NAMES_URL) { membersCalls += 1; return orgResponse(); }
      if (typeof url === 'string' && url.includes('/api/gates?work_item_id=')) {
        return { ok: true, json: async () => [{ id: 'gate-1', gate_type: 'merge', status: 'approved', neutral_facts: {} }] };
      }
      return { ok: false, json: async () => null };
    }));
  });

  async function mount(story: Record<string, unknown>, extra: { memberMap?: Record<string, { id: string; name: string; type: string }>; memberMapLoaded?: boolean } = {}) {
    await act(async () => {
      root.render(wrap(
        <StoryDetailPanel story={makeStory(story as Partial<KanbanStory>)} tasks={[]} onClose={() => {}} memberMap={extra.memberMap ?? projectMap} memberMapLoaded={extra.memberMapLoaded} />,
      ));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
  }

  it('프로젝트 표에 없는 검증자(권한 회수) → 조직 표로 이름 «권회수 검증» · 조직 목록 요청 1', async () => {
    await mount(verifiedStory);
    expect(container.textContent).toContain('권회수 검증');
    expect(container.textContent).not.toContain('알 수 없는 구성원');
    expect(membersCalls).toBe(1);
  });

  it('보이는 id가 전부 프로젝트 표에 있으면 조직 목록 요청 0', async () => {
    await mount({ ...verifiedStory, human_verified_by: OWNER });
    expect(container.textContent).toContain('안나 검증');
    expect(membersCalls).toBe(0);
  });

  it('조직 표를 받는 동안엔 검증 봉인을 미룬다 — «알 수 없는 구성원 검증»이 먼저 서지 않는다', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    orgResponse = async () => { await gate; return { ok: true, json: async () => ({ data: [{ id: VERIFIER, name: '권회수', type: 'human' }] }) }; };
    await mount(verifiedStory);
    expect(container.textContent).not.toContain('알 수 없는 구성원');
    expect(container.textContent).not.toContain('검증 대기');
    expect(container.textContent).not.toContain('권회수');
    await act(async () => { release(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    expect(container.textContent).toContain('권회수 검증');
  });

  it('주장(self_reported)도 있는 스토리 — 조직 표를 받는 동안 «주장만» 봉인(검증 대기)이 먼저 서지 않는다', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    orgResponse = async () => { await gate; return { ok: true, json: async () => ({ data: [{ id: VERIFIER, name: '권회수', type: 'human' }] }) }; };
    await mount({ ...verifiedStory, self_reported: true });
    expect(container.textContent).not.toContain(koMessages.verify.trustSealAwaitingVerification);
    expect(container.textContent).not.toContain('알 수 없는 구성원');
    await act(async () => { release(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    expect(container.textContent).toContain('권회수 검증');
  });

  it('조직 표에도 없으면(떠난 사람 · 비활성 에이전트 — BE 원천 대기) «알 수 없는 구성원 검증»', async () => {
    orgResponse = async () => ({ ok: true, json: async () => ({ data: [] }) });
    await mount(verifiedStory);
    expect(container.textContent).toContain('알 수 없는 구성원 검증');
  });

  it('프로젝트 표를 아직 받는 중이면(memberMapLoaded=false) 조직 목록을 안 부른다', async () => {
    await mount(verifiedStory, { memberMap: {}, memberMapLoaded: false });
    expect(membersCalls).toBe(0);
    expect(container.textContent).not.toContain('알 수 없는 구성원');
    // [PO 14:30Z] 담당 칸은 이름이 줄의 유일한 내용 — 빈 동안에도 한 줄 높이(min-h-5).
    expect([...container.querySelectorAll('p.min-h-5')].some((p) => p.textContent === ''), '빈 담당 칸(한 줄 높이)').toBe(true);
  });

  // [SID:4300 · 4651 위 재기반 손질] 4651이 memberLookup(…)!.label로 바꾼 자리(댓글 작성자 · 활동 행위자 · 활동의 담당 전/후)도
  // 조직 표를 받는 동안엔 빈 글자, 받은 뒤엔 이름 — 활동의 담당 전/후 id도 조직 보충 대상.
  it('댓글 작성자 · 활동 행위자 · 활동 담당 — 조직 표 받는 동안 «알 수 없는 구성원» 0 → 받은 뒤 조직 이름', async () => {
    const ORG_ONLY = 'om-org-only';
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === ORG_NAMES_URL) { membersCalls += 1; await gate; return { ok: true, json: async () => ({ data: [{ id: ORG_ONLY, name: '조직사람', type: 'human' }] }) }; }
      if (typeof url === 'string' && url.includes('/comments?limit=20')) {
        return { ok: true, json: async () => ({ data: [{ id: 'c1', story_id: 's1', content: '조직 사람 댓글', created_by: ORG_ONLY, created_at: '2026-09-25T00:00:00Z' }], meta: { next_cursor: null, has_more: false } }) };
      }
      if (typeof url === 'string' && url.includes('/activities?limit=20')) {
        return { ok: true, json: async () => ({ data: [{ id: 'a1', activity_type: 'assignee_changed', old_value: OWNER, new_value: ORG_ONLY, created_by: ORG_ONLY, created_at: '2026-09-25T00:00:00Z' }] }) };
      }
      return { ok: false, json: async () => null };
    }));
    await mount({ status: 'in-progress', assignee_id: OWNER, assignee_ids: [OWNER] });
    const tab = (label: string) => [...container.querySelectorAll('[role="tab"]')].find((el) => el.textContent?.includes(label)) as HTMLElement;
    for (const label of ['댓글', koMessages.board.activityTab]) {
      await act(async () => { tab(label).dispatchEvent(new MouseEvent('click', { bubbles: true })); tab(label).click(); });
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      expect(container.textContent, `${label} 탭 — 받는 동안`).not.toContain('알 수 없는 구성원');
      expect(container.textContent).not.toContain(ORG_ONLY);
    }
    // [PO 14:30Z] 활동의 담당 알약 — 빈 동안에도 채워진 알약과 같은 높이(min-h-5), 폭만 이름만큼 자란다.
    expect([...container.querySelectorAll('span.min-h-5.rounded')].some((s) => s.textContent === ''), '빈 담당 알약(한 줄 높이)').toBe(true);
    await act(async () => { release(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    expect(container.textContent).toContain('조직사람');
    expect(container.textContent).toContain('안나');
    expect(container.textContent).not.toContain('알 수 없는 구성원');
    expect(membersCalls).toBe(1);
  });

  // [SID:5220] 백엔드가 이제 남기는 다섯 필드의 고침 기록 — 설명 · 완료 조건은 글자 수만(전문 없음), 우선순위는 보드의 말로, 원시 이름(`description_changed` · `high`) 노출 0.
  it('활동 탭 — 설명 · 완료 조건 · 우선순위 · 포인트 · 제목 고침 기록을 흔한 말로 그린다(원시 종류 이름 0)', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (typeof url === 'string' && url.includes('/activities?limit=20')) {
        const row = (id: string, activity_type: string, old_value: string | null, new_value: string | null) => ({ id, activity_type, old_value, new_value, created_by: OWNER, created_at: '2026-09-25T00:00:00Z' });
        return { ok: true, json: async () => ({ data: [
          row('a1', 'description_changed', '120', '340'),
          row('a2', 'acceptance_criteria_changed', '0', '55'),
          row('a3', 'priority_changed', 'high', 'low'),
          row('a4', 'story_points_changed', '3', '5'),
          row('a5', 'title_changed', '옛 제목', '새 제목'),
        ] }) };
      }
      return { ok: false, json: async () => null };
    }));
    await mount({ status: 'in-progress', assignee_id: OWNER, assignee_ids: [OWNER] });
    const tab = [...container.querySelectorAll('[role="tab"]')].find((el) => el.textContent?.includes(koMessages.board.activityTab)) as HTMLElement;
    await act(async () => { tab.dispatchEvent(new MouseEvent('click', { bubbles: true })); tab.click(); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const text = container.textContent ?? '';
    expect(text).toContain('설명을 고쳤어요 (120자 → 340자)');
    expect(text).toContain('완료 조건을 고쳤어요 (0자 → 55자)');
    expect(text).toContain(`${koMessages.board.activityPriorityLabel}`);
    expect(text).toContain(koMessages.board.activityPriorityHigh);
    expect(text).toContain(koMessages.board.activityPriorityLow);
    expect(text).toContain(koMessages.board.storyPoints);
    expect(text).toContain('새 제목');
    for (const raw of ['description_changed', 'acceptance_criteria_changed', 'priority_changed', 'story_points_changed']) expect(text, raw).not.toContain(raw);
    expect(text).not.toContain(koMessages.board.activityOtherChangeLabel);                       // none of the five falls to «그 밖의 변경»
  });

  it('다른 id가 전부 프로젝트 표에 있어도 활동의 담당 전/후 id가 없으면 조직 표를 받아 이름(«알 수 없는 구성원» 0)', async () => {
    const ORG_ONLY = 'om-org-only';
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === ORG_NAMES_URL) { membersCalls += 1; return { ok: true, json: async () => ({ data: [{ id: ORG_ONLY, name: '조직사람', type: 'human' }] }) }; }
      if (typeof url === 'string' && url.includes('/activities?limit=20')) {
        return { ok: true, json: async () => ({ data: [{ id: 'a1', activity_type: 'assignee_changed', old_value: OWNER, new_value: ORG_ONLY, created_by: OWNER, created_at: '2026-09-25T00:00:00Z' }] }) };
      }
      return { ok: false, json: async () => null };
    }));
    await mount({ status: 'in-progress', assignee_id: OWNER, assignee_ids: [OWNER] });
    const tab = [...container.querySelectorAll('[role="tab"]')].find((el) => el.textContent?.includes(koMessages.board.activityTab)) as HTMLElement;
    await act(async () => { tab.dispatchEvent(new MouseEvent('click', { bubbles: true })); tab.click(); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    expect(membersCalls).toBe(1);
    expect(container.textContent).toContain('조직사람');
    expect(container.textContent).not.toContain('알 수 없는 구성원');
  });
});

// [SID:4311 PR 2] 댓글 · 활동 줄의 작성자 — 같은 이름 서로 다른 구성원 둘이면 «· ID 앞 8자»(목록마다 작성자 id 한 번 셈 · 같은 사람 여러 줄은 겹침 아님).
describe('StoryDetailPanel — 댓글 · 활동 작성자 동명이인([SID:4311 PR 2])', () => {
  const SONG1 = 'e75ca548-1';
  const SONG2 = '2fd14616-2';
  const ANNA = 'm-anna';
  const memberMap = {
    [SONG1]: { id: SONG1, name: '송윤재', type: 'human' },
    [SONG2]: { id: SONG2, name: '송윤재', type: 'human' },
    [ANNA]: { id: ANNA, name: '안나', type: 'human' },
  };
  const comment = (id: string, by: string) => ({ id, story_id: 's1', content: `댓글 ${id}`, created_by: by, created_at: '2026-09-25T00:00:00Z' });
  const activity = (id: string, by: string) => ({ id, activity_type: 'status_changed', old_value: 'todo', new_value: 'in-progress', created_by: by, created_at: '2026-09-25T00:00:00Z' });

  beforeEach(() => {
    resetOrgMembersCacheForTests();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (typeof url === 'string' && url.includes('/comments?limit=20')) {
        return { ok: true, json: async () => ({ data: [comment('c1', SONG1), comment('c2', SONG2), comment('c3', ANNA), comment('c4', ANNA)], meta: {} }) };
      }
      if (typeof url === 'string' && url.includes('/activities?limit=20')) {
        return { ok: true, json: async () => ({ data: [activity('a1', SONG1), activity('a2', SONG2), activity('a3', ANNA), activity('a4', SONG1)], meta: {} }) };
      }
      return { ok: false, json: async () => null };
    }));
  });

  async function openTab(match: (text: string) => boolean) {
    await act(async () => {
      root.render(wrap(<StoryDetailPanel story={makeStory({})} tasks={[]} onClose={() => {}} memberMap={memberMap} memberMapLoaded />));
    });
    await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
    const tab = [...container.querySelectorAll('[role="tab"]')].find((el) => match(el.textContent ?? '')) as HTMLElement;
    await act(async () => { tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); tab.click(); });
    await act(async () => { for (let i = 0; i < 4; i++) await Promise.resolve(); });
  }

  it('댓글 줄: «송윤재» 둘 = 두 줄에 id 앞 8자 · 안나 두 줄 = 꼬리 없음', async () => {
    await openTab((text) => text.startsWith('댓글'));
    const authors = [...container.querySelectorAll('li div.mt-2 > span:first-child')].map((el) => el.textContent);
    expect(authors).toEqual(['송윤재 · e75ca548', '송윤재 · 2fd14616', '안나', '안나']);
    // 워크셀 대화(같은 댓글 목록)도 같은 표.
    const workcell = [...container.querySelectorAll('span.whitespace-nowrap.font-semibold.text-ds-ink')].map((el) => el.textContent);
    expect(workcell).toEqual(['송윤재 · e75ca548', '송윤재 · 2fd14616', '안나', '안나']);
  });

  it('활동 줄: «송윤재» 둘 = id 앞 8자(같은 사람 두 줄은 같은 꼬리) · 안나 = 꼬리 없음', async () => {
    await openTab((text) => text === koMessages.board.activityTab);
    const actors = [...container.querySelectorAll('li div.mt-1 > span:first-child')].map((el) => el.textContent);
    expect(actors).toEqual(['송윤재 · e75ca548', '송윤재 · 2fd14616', '안나', '송윤재 · e75ca548']);
  });
});

// [SID:4345] 의존 행의 «차단/의존 전환» · «의존 관계 제거»는 `hidden group-hover:block`이었다 — display:none이라 터치에서 늘 없고,
// 키보드 탭 순서에서도 빠졌다. 이제 HOVER_REVEAL(호버 없는 기기에선 늘 · 마우스는 행 호버 · 초점에서) 모양이고 늘 DOM · 탭 순서에 있다.
// jsdom은 CSS를 안 입혀서 보임 여부는 클래스 모양으로 핀한다(실제 계산 값은 PR 본문 실브라우저 판 · 유나 실측).
describe('StoryDetailPanel — 의존 행 조작 버튼이 호버 전용이 아님([SID:4345])', () => {
  it('네 갈래 의존 행(막힘 · 막음 · 의존 · 의존받음)의 전환 · 제거 8개 = HOVER_REVEAL · 숨김 토큰 0 · 탭 순서 안', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (typeof url === 'string' && url.startsWith('/api/dependencies?')) {
        return { ok: true, json: async () => [
          { id: 'e1', from_id: 'x1', to_id: 's1', dep_type: 'blocks' },
          { id: 'e2', from_id: 's1', to_id: 'x2', dep_type: 'blocks' },
          { id: 'e3', from_id: 's1', to_id: 'x3', dep_type: 'depends_on' },
          { id: 'e4', from_id: 'x4', to_id: 's1', dep_type: 'depends_on' },
        ] };
      }
      return { ok: false, json: async () => null };
    }));
    await act(async () => {
      root.render(wrap(<StoryDetailPanel story={makeStory()} tasks={[]} onClose={() => {}} projectId="proj-1" />));
    });
    await act(async () => { for (let i = 0; i < 4; i++) await Promise.resolve(); });
    const byLabel = (label: string) => [...container.querySelectorAll('button')].filter((b) => b.getAttribute('aria-label') === label);
    const removes = byLabel(koMessages.board.dep.remove);
    const toggles = byLabel(koMessages.board.dep.toggleType);
    expect(removes).toHaveLength(4);
    expect(toggles).toHaveLength(4);
    for (const el of [...removes, ...toggles]) {
      const tokens = el.className.split(/\s+/);
      for (const t of HOVER_REVEAL.split(' ')) expect(tokens, `${el.getAttribute('aria-label')} · ${t}`).toContain(t);
      expect(tokens).not.toContain('hidden');
      expect(tokens.filter((t) => /(^|:)group-hover:(block|flex)$/.test(t))).toEqual([]);
      expect(tokens).not.toContain('opacity-0');
      // 누르는 자리 24×24(PO · 유나 10:01Z) — 디자인 Button의 min-h-0 줄임을 걷고 상수로 · 행 높이는 -my-1로 무변
      expect(tokens).toEqual(expect.arrayContaining(['min-h-6', 'min-w-6', '-my-1', 'p-1.5']));
      expect(tokens).not.toContain('min-h-0');
      expect(el.tabIndex).toBe(0);
    }
  });
});
