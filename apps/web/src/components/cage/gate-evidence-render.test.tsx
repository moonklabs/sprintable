// @vitest-environment jsdom
//
// story #2814 — 까디르 QA(PR#3244, HIGH): 순수함수 테스트(gate-evidence.test.ts)만으로는
// `GithubCheckSignal`이 실제로 SHA를 화면에 그리는지 못 잡는다 — `github_check_run_sha`가
// GateResponse 응답 스키마에서 누락돼 있었던 실 버그(FE는 항상 undefined를 받아 배지가
// 영구 누락)를 순수함수 테스트는 아예 건드리지 않았다. 이 파일은 실제 API 응답 shape
// 그대로(github_check_run_id·github_check_run_sha·approved_head_sha 세 필드 전부 포함) 마운트해
// SHA 텍스트가 실제로 DOM에 나타나는지 확인한다. [[feedback-render-test-over-source-grep]] 동형.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { GateEvidence, GateActivityHistory, GateLinkedEvidenceSection } from './gate-evidence';
import { fetchWithAuth } from '@/lib/db/client';
import type { GateItem } from '@/components/kanban/types';
import koMessages from '../../../messages/ko.json';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// 까디르 QA(PR#3246, request_changes) — raw fetch는 no-new-raw-fetch 가드(#2687③/#… 401삼킴
// 정리) 위반. GithubRependingReason은 fetchWithAuth(@/lib/db/client)를 쓰므로 여기도 그걸 mock.
// 기본 응답은 빈 배열(원장 없음) — 상단 SHA 배지 describe 블록은 이 훅을 오버라이드하지 않고도
// (ghState==='in_progress'인 케이스에서) GithubRependingReason이 조용히 null을 그리게 한다.
vi.mock('@/lib/db/client', () => ({
  fetchWithAuth: vi.fn(async () => ({ ok: true, json: () => Promise.resolve([]) }) as Response),
}));

// backend/app/routers/gates.py GateResponse.model_validate(gate) — 실 API가 실제로 내려주는
// 필드 전부(from_attributes 경유, additive/nullable 필드도 값 채워서) 그대로 재현.
function realApiShapedGate(overrides: Partial<GateItem>): GateItem {
  return {
    id: 'gate-1',
    org_id: 'org-1',
    work_item_id: 'wi-1',
    work_item_type: 'story',
    gate_type: 'merge',
    status: 'pending',
    resolver_id: null,
    resolved_at: null,
    resolution_note: null,
    neutral_facts: null,
    created_at: '2026-08-19T00:00:00Z',
    updated_at: '2026-08-19T00:00:00Z',
    github_check_run_id: 987654321,
    github_check_run_sha: 'abc1234567890def1234567890abcdef1234567',
    approved_head_sha: null,
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;

function wrap(node: React.ReactNode) {
  return (
    <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
      {node}
    </NextIntlClientProvider>
  );
}

afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
});

describe('GateEvidence — GitHub check 배지 실 응답 shape 마운트(story #2814, 까디르 QA 회귀가드)', () => {
  it('github_check_run_sha가 실 API 응답처럼 채워져 있으면 짧은 SHA(7자)가 실제로 DOM에 나타난다', async () => {
    const gate = realApiShapedGate({ status: 'pending' });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    // status='pending'은 ghState==='in_progress'라 GithubRependingReason도 같이 마운트된다
    // (기본 mock=빈 배열) — 그 비동기 fetch까지 act로 감싸 flush(2단 도입 후 회귀 방지).
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).toContain('GitHub check');
    // 짧은 SHA(git 관례 7자) — 전체 40자 SHA가 아니라 잘린 값이 실제로 보여야 한다.
    expect(container.textContent).toContain('abc1234');
    expect(container.textContent).not.toContain('abc1234567890def1234567890abcdef1234567');
  });

  it('github_check_run_sha가 undefined(구버전 응답 재현)면 SHA 자리를 안 그린다 — 크래시 없이 정직 생략', async () => {
    const gate = realApiShapedGate({ status: 'pending', github_check_run_sha: undefined });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    // check 상태 자체는 github_check_run_id만으로도 뜬다(githubCheckState는 sha 불필요) —
    // SHA 텍스트만 없어야 한다.
    expect(container.textContent).toContain('GitHub check');
    expect(container.textContent).not.toMatch(/SHA [0-9a-f]{7}/);
  });
});

// story #2814 2단(§5-② 그라운딩) — GithubRependingReason은 useEffect+fetch로 원장을 지연
// 로드한다. 순수함수 테스트로는 이 비동기 배선(호출 URL·최신 이벤트 필터링·실패 침묵)을
// 전혀 못 잡는다는 게 정확히 까디르 QA(PR#3244)가 증명한 클래스라 처음부터 마운트+fetch mock로
// 검증한다.
describe('GateEvidence — 재-pending 사유(원장 지연 로드, story #2814 2단)', () => {
  afterEach(() => {
    vi.mocked(fetchWithAuth).mockReset();
  });

  it('최신 원장 이벤트가 re_pending이면 새 SHA를 포함한 사유 문구가 실제로 DOM에 나타난다', async () => {
    vi.mocked(fetchWithAuth).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve([
        { id: 'evt-2', repo_full_name: 'moonklabs/sprintable', pr_number: 3244, head_sha: 'def9876543210abc9876543210def9876543210', event_type: 're_pending', check_conclusion: null, created_at: '2026-08-19T02:00:00Z' },
        { id: 'evt-1', repo_full_name: 'moonklabs/sprintable', pr_number: 3244, head_sha: 'abc1234567890def1234567890abcdef1234567', event_type: 'published', check_conclusion: null, created_at: '2026-08-19T01:00:00Z' },
      ]),
    } as Response);

    const gate = realApiShapedGate({ status: 'pending', github_check_run_id: 987654321 });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(fetchWithAuth).toHaveBeenCalledWith('/api/gates/gate-1/github-check-events');
    expect(container.textContent).toContain('def9876');
  });

  // 2026-08-20 dev 라이브 AC2 재검 중 실측(gate bad5ad2c, PR#3249) — 새 커밋 감지 시 BE가
  // re_pending 기록 직후 그 SHA로 published까지 같은 처리 안에서 남겨, 원장 최신순 정렬 시
  // events[0]이 published·re_pending이 events[1]이 되는 순서가 실운영 기본값이었다. 이 케이스에서
  // events[0]만 보던 구버전은 사유 문구가 항상 죽어있었다(AC2 미충족) — 회귀 가드.
  it('원장 최신 이벤트가 published여도 그 직전이 re_pending이면 사유 문구가 나타난다(실측 순서)', async () => {
    vi.mocked(fetchWithAuth).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve([
        { id: 'evt-2', repo_full_name: 'moonklabs/sprintable', pr_number: 3249, head_sha: 'b01c8c3d7fdf291090e3c3e4b69a0c8d3ab03981', event_type: 'published', check_conclusion: null, created_at: '2026-08-20T02:56:36.175894Z' },
        { id: 'evt-1', repo_full_name: 'moonklabs/sprintable', pr_number: 3249, head_sha: 'b01c8c3d7fdf291090e3c3e4b69a0c8d3ab03981', event_type: 're_pending', check_conclusion: null, created_at: '2026-08-20T02:56:36.114101Z' },
      ]),
    } as Response);

    const gate = realApiShapedGate({ status: 'pending', github_check_run_id: 987654321 });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).toContain('b01c8c3');
  });

  it('최신 원장 이벤트가 re_pending이 아니면(published 등) 사유 문구를 그리지 않는다', async () => {
    vi.mocked(fetchWithAuth).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve([
        { id: 'evt-1', repo_full_name: 'moonklabs/sprintable', pr_number: 3244, head_sha: 'abc1234567890def1234567890abcdef1234567', event_type: 'published', check_conclusion: null, created_at: '2026-08-19T01:00:00Z' },
      ]),
    } as Response);

    const gate = realApiShapedGate({ status: 'pending', github_check_run_id: 987654321 });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).not.toContain('재-pending');
  });

  // story #2840(BE PR#3264 §2819 착지) — prior_sha가 채워진 re_pending 행은 "SHA A→B 무효화"
  // 완전 문구로 조립된다(AC1).
  it('re_pending 행에 prior_sha가 있으면 두 SHA 모두 담긴 완전 문구가 뜬다', async () => {
    vi.mocked(fetchWithAuth).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve([
        { id: 'evt-1', repo_full_name: 'moonklabs/sprintable', pr_number: 3264, head_sha: 'def9876543210abc9876543210def9876543210', prior_sha: 'aaa1111111111111111111111111111111111a', event_type: 're_pending', check_conclusion: null, created_at: '2026-08-20T02:00:00Z' },
      ]),
    } as Response);

    const gate = realApiShapedGate({ status: 'pending', github_check_run_id: 987654321 });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).toContain('aaa1111');
    expect(container.textContent).toContain('def9876');
  });

  // story #2840 AC2 — prior_sha가 null(마이그레이션 이전 행·published/resolved 행)이면 두 SHA를
  // 지어내지 않고 기존 단축 문구("새 SHA만")로 정직하게 폴백한다(no-fiction).
  it('re_pending 행에 prior_sha가 null이면 prior SHA를 지어내지 않고 단축 문구로 폴백한다', async () => {
    vi.mocked(fetchWithAuth).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve([
        { id: 'evt-1', repo_full_name: 'moonklabs/sprintable', pr_number: 3244, head_sha: 'def9876543210abc9876543210def9876543210', prior_sha: null, event_type: 're_pending', check_conclusion: null, created_at: '2026-08-19T02:00:00Z' },
      ]),
    } as Response);

    const gate = realApiShapedGate({ status: 'pending', github_check_run_id: 987654321 });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).toContain('def9876');
    expect(container.textContent).not.toContain('에서 SHA');
  });

  it('원장 조회가 실패해도(네트워크/404) 카드는 붕괴하지 않고 GithubCheckSignal은 그대로 보인다', async () => {
    vi.mocked(fetchWithAuth).mockResolvedValue({ ok: false, status: 500 } as Response);

    const gate = realApiShapedGate({ status: 'pending', github_check_run_id: 987654321 });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).toContain('GitHub check');
    expect(container.textContent).not.toContain('재-pending');
  });

  it('success/failure 등 재-pending 여지 없는 상태는 원장 조회 자체를 하지 않는다(불필요 왕복 방지)', async () => {
    const gate = realApiShapedGate({ status: 'approved', github_check_run_id: 987654321 });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(fetchWithAuth).not.toHaveBeenCalled();
  });
});

// story #2862(loop-closure P2-B FE, BE PR#3277) — hypothesis_outcome_confirm 게이트의
// neutral_facts.draft_target/draft_actual/draft_reason 렌더.
describe('GateEvidence — 측정 판정 초안 렌더(story #2862)', () => {
  function draftGate(overrides: Partial<GateItem> = {}, neutralFacts: Record<string, unknown> = {}): GateItem {
    return realApiShapedGate({
      gate_type: 'hypothesis_outcome_confirm',
      work_item_type: 'hypothesis',
      status: 'pending',
      github_check_run_id: null,
      neutral_facts: { draft_target: 'verified', draft_actual: 42, draft_reason: '목표치 초과 달성', ...neutralFacts },
      ...overrides,
    });
  }

  it('draft_target/draft_actual/draft_reason이 실제로 DOM에 나타난다(AC1)', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={draftGate()} />)); });

    expect(container.textContent).toContain(koMessages.cage.hypothesisDraftBadge);
    expect(container.textContent).toContain(koMessages.cage.hypothesisDraftTargetVerified);
    expect(container.textContent).toContain('42');
    expect(container.textContent).toContain('목표치 초과 달성');
  });

  // AC1/AC2 — 초안은 destructive/success가 아니라 info 톤 하나로만 표현한다(맞음이든 틀림이든
  // 확정처럼 보이면 안 된다).
  it('destructive/success 색을 쓰지 않고 info 톤만 쓴다(AC1/AC2 — verified/falsified 무관)', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(wrap(<GateEvidence gate={draftGate({}, { draft_target: 'falsified' })} />));
    });

    expect(container.innerHTML).not.toMatch(/bg-destructive|text-destructive/);
    expect(container.innerHTML).not.toMatch(/bg-success|text-success/);
    expect(container.querySelector('.bg-info-tint')).toBeTruthy();
  });

  it('draft_reason이 없으면 근거 없음을 정직하게 알린다(AC3 — 지어내지 않음)', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(wrap(<GateEvidence gate={draftGate({}, { draft_reason: null })} />));
    });

    expect(container.textContent).toContain(koMessages.cage.hypothesisDraftReasonMissing);
  });

  it('draft_target이 계약 밖 값이면(BE 위반 방어) 초안 블록을 그리지 않는다(no-fiction)', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(wrap(<GateEvidence gate={draftGate({}, { draft_target: 'unknown_target' })} />));
    });

    expect(container.textContent).not.toContain(koMessages.cage.hypothesisDraftBadge);
  });
});

// story #3328(3바퀴 라이브 결함 · db967a77) — 레시피 approve 게이트(external_publish)의 실
// neutral_facts(BE recipe_gate_hooks.py::_build_approval_neutral_facts 산출물 그대로) 마운트.
// 실사고: 게이트 09631e56은 이 필드들이 전부 채워져 있었는데도 dialog가 «근거 데이터 없음»을
// 그렸다 — 순수함수 테스트(gateHasEvidence)만으론 참조 토큰이 실제로 클릭 가능한 칩으로
// 그려지는지 못 잡으므로(entity-ref.ts 파싱+EntityChip 마운트 자체가 검증 대상) 여기서 실제
// DOM 마운트로 검증한다.
describe('GateEvidence — 레시피 approve 게이트 승인 대상 실물 렌더(story #3328)', () => {
  function recipeApprovalGate(neutralFacts: Record<string, unknown>, sealed?: Partial<GateItem>): GateItem {
    return realApiShapedGate({
      gate_type: 'external_publish', work_item_type: 'story', status: 'pending',
      github_check_run_id: null, neutral_facts: neutralFacts,
      ...sealed,
    });
  }

  it('⭐AC1 핵심 — work item·draft doc 참조 토큰이 클릭 가능한 칩으로, channel·stage가 텍스트로 실제 DOM에 나타난다(«근거 데이터 없음» 소멸)', async () => {
    const gate = recipeApprovalGate({
      work_item_title: '9월 캠페인', work_item_reference_token: '[9월 캠페인](entity:story:11111111-1111-1111-1111-111111111111)',
      channel: 'threads', draft_doc_reference_token: '[캠페인 초안 v1](entity:doc:22222222-2222-2222-2222-222222222222)',
      draft_doc_summary: '이번 캠페인은 신규 유저 확보에 초점을 맞춘다.', stage: 'approve',
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).not.toContain(koMessages.cage.evidenceNonePrompt);
    expect(container.textContent).toContain('9월 캠페인');
    expect(container.textContent).toContain('캠페인 초안 v1');
    expect(container.textContent).toContain('threads');
    expect(container.textContent).toContain('approve');
    // EntityChip이 실제로 클릭 가능한 요소(role=button, entity-ref.ts 파싱 성공의 증거)로 그려졌는지.
    expect(container.querySelectorAll('[role="button"], a, button').length).toBeGreaterThan(0);
  });

  // story #4090([E-RECIPE-1] Publisher 슬롯) AC2·AC3 — 레시피 자동발행 훅의 기계 소유
  // 결과(gate.publish_outcome, neutral_facts가 아니라 GateItem top-level 필드 — sealed
  // 인자로 넘긴다)가 승인 카드에 실제로 렌더되는지(승인자가 「자동으로 발행됐는지」를
  // 보는 유일한 자리, 페드루 PO 확定 2026-09-21).
  it('story #4090 — gate.publish_outcome이 자동발행 결과 문장으로 실 DOM에 나타난다', async () => {
    const gate = recipeApprovalGate(
      { stage: 'published' },
      { publish_outcome: 'published' },
    );
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).toContain(koMessages.cage.publishOutcomePublished);
  });

  it('story #4090 — publish_outcome이 null(레시피 무관 게이트)이면 그 줄 자체가 렌더되지 않는다', async () => {
    const gate = recipeApprovalGate({ stage: 'approve', channel: 'threads' }, { publish_outcome: null });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).not.toContain(koMessages.cage.recipeApprovalPublishOutcomeLabel);
  });

  // story #4264(유나 조건 · PO 23:40Z) — needs_check로 자동 발행이 서지 않았다: 글 화면(«확인했어요 · 다시 시도»)으로 가는 링크가
  // 있으면 짧은 형 + 링크, 없으면 «글 화면에서» 긴 형. «다시 승인» 류 generic 문장은 어느 쪽에도 안 나온다.
  it.each([
    ['링크 있음 → 짧은 형 + 글 화면 링크', true],
    ['링크 없음 → 긴 형', false],
  ])('story #4264 — publish_failed:needs_check %s', async (_label, withDraft) => {
    const gate = recipeApprovalGate(
      { stage: 'published' },
      {
        scope_key: '', status: 'approved', publish_outcome: 'publish_failed:needs_check',
        linked_channel_draft: withDraft ? {
          draft_id: 'draft-nc', version: 1, channel: 'sandbox', account_id: 'acct-1', account_label: null,
          text: '본문', image_urls: [], video_url: null, scoped_gate_status: 'approved', sealed_scheduled_at: null,
        } : null,
      },
    );
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    const link = container.querySelector('[data-testid="recipe-publish-outcome-needs-check-draft-link"]');
    if (withDraft) {
      expect(container.textContent).toContain(koMessages.cage.publishOutcomeFailedNeedsCheck);
      expect(link?.getAttribute('href')).toBe('/content/channel-posts/draft-nc');
    } else {
      expect(container.textContent).toContain(koMessages.cage.publishOutcomeFailedNeedsCheckNoLink);
      expect(link).toBeNull();
    }
    expect(container.textContent).not.toContain(koMessages.cage.publishOutcomeFailedGeneric);
  });

  // story #4098([E-RECIPE-1], 2026-09-21) — 「이 승인으로 발행될 채널 초안」 카드,
  // 3상태(콘텐츠 있음·초안 없음·scoped 게이트 pending) 렌더.
  // story #4190(PO 판정 2026-09-23 · 유나 site 초안 카드) — 채널 카드의 형제. BE linked_site_draft만 읽는다.
  describe('linked_site_draft 카드(story #4190)', () => {
    const site = (over: Partial<NonNullable<GateItem['linked_site_draft']>> = {}): NonNullable<GateItem['linked_site_draft']> => ({
      draft_id: 'site-1', version: 2, title: '아주 긴 블로그 제목입니다', body_preview: '마크다운 기호를 걷은 본문 앞부분',
      channel: null, account_id: null, account_label: null, scoped_gate_status: 'pending', sealed_scheduled_at: null,
      ...over,
    });

    it('⭐자사 블로그 — 버전·제목·본문 앞부분·«초안 열기»(/content/{id})가 나오고 목적지 줄은 없다 · 채널 카드·빈 문구 없음', async () => {
      const gate = recipeApprovalGate({ stage: 'pending_approval' }, { scope_key: '', linked_site_draft: site() });
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

      const card = container.querySelector('[data-testid="linked-site-draft"]');
      expect(card).toBeTruthy();
      expect(card?.querySelector('[data-testid="linked-draft-version"]')?.textContent).toBe(`${koMessages.cage.linkedDraftVersionLabel} · v2`);
      expect(card?.textContent).toContain('아주 긴 블로그 제목입니다');
      const body = [...(card?.querySelectorAll('p') ?? [])].find((p) => p.textContent === '마크다운 기호를 걷은 본문 앞부분');
      expect(body?.className).toContain('line-clamp-4');
      expect(body?.className).toContain('break-words');
      expect(card?.querySelector('a[href="/content/site-1"]')?.textContent).toBe(koMessages.cage.linkedChannelDraftOpenLink);
      expect(card?.textContent).not.toContain(koMessages.cage.linkedChannelDraftDestinationLabel);
      expect(container.textContent).not.toContain(koMessages.cage.linkedChannelDraftNone);
      expect(container.textContent).not.toContain(koMessages.cage.linkedDraftNone);
    });

    it('외부 블로그면 목적지 줄(계정 이름, 없으면 연결종류(계정 id))을 그린다', async () => {
      const gate = recipeApprovalGate(
        { stage: 'pending_approval' },
        { scope_key: '', linked_site_draft: site({ channel: 'wordpress', account_id: 'https://b.example.com', account_label: null }) },
      );
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

      expect(container.querySelector('[data-testid="linked-site-draft"]')?.textContent).toContain('wordpress(https://b.example.com)');
    });
  });

  describe('linked_channel_draft 카드(story #4098)', () => {
    it('콘텐츠가 있으면 본문·목적지·「초안 열기」 링크가 실제 DOM에 나타난다', async () => {
      const gate = recipeApprovalGate(
        { stage: 'pending_approval', channel: 'sandbox' },
        {
          scope_key: '',
          linked_channel_draft: {
            draft_id: 'draft-1', version: 1, channel: 'sandbox', account_id: 'acct-1', account_label: '공식 계정',
            text: '발행될 본문입니다', image_urls: [], video_url: null,
            scoped_gate_status: 'approved', sealed_scheduled_at: null,
          },
        },
      );
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

      expect(container.textContent).toContain('발행될 본문입니다');
      expect(container.textContent).toContain('공식 계정');
      expect(container.textContent).toContain(koMessages.cage.linkedChannelDraftOpenLink);
      const link = container.querySelector('a[href="/content/channel-posts/draft-1"]');
      expect(link).toBeTruthy();
    });

    it('영상이 있으면 <video controls>로 재생 가능하게 그린다', async () => {
      const gate = recipeApprovalGate(
        { stage: 'pending_approval', channel: 'sandbox' },
        {
          scope_key: '',
          linked_channel_draft: {
            draft_id: 'draft-2', version: 1, channel: 'sandbox', account_id: 'acct-1', account_label: null,
            text: null, image_urls: [], video_url: 'https://storage.example/video.mp4',
            scoped_gate_status: 'approved', sealed_scheduled_at: null,
          },
        },
      );
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

      const video = container.querySelector('video[data-testid="linked-channel-draft-video"]');
      expect(video).toBeTruthy();
      expect(video?.getAttribute('controls')).not.toBeNull();
      expect(video?.getAttribute('src')).toBe('https://storage.example/video.mp4');
      // 유나 design:CHANGES(PR #4475 리뷰) — object-cover가 9:16 릴스 훅·CTA를 잘랐다.
      // object-contain(크롭 0)으로 교정 — 클래스 자체를 단언해 회귀를 고정.
      expect(video?.className).toContain('object-contain');
      expect(video?.className).not.toContain('object-cover');
    });

    it('제출된 초안이 없으면(linked_channel_draft=null·pending=false) «제출된 초안 없음» 문구', async () => {
      // story #4190 — «없음» 문구는 BE linked_draft_kind로 고른다(채널 레시피 = channel_post).
      const gate = recipeApprovalGate(
        { stage: 'pending_approval', channel: 'sandbox' },
        { scope_key: '', linked_channel_draft: null, linked_channel_draft_pending: false, linked_draft_kind: 'channel_post' },
      );
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

      expect(container.textContent).toContain(koMessages.cage.linkedChannelDraftNone);
    });

    // story #4190(유나 빈 상태 절 · PO 12:17Z) — «없음» 세 갈래: channel_post → 채널 문구 · site_post → 블로그 문구 ·
    // null(모르는 레시피) → 중립 문구. 채널 문구를 블로그 레시피에 빌려 쓰지 않는다.
    it.each([
      ['site_post', 'linkedSiteDraftNone'],
      [null, 'linkedDraftNone'],
    ] as const)('linked_draft_kind=%s면 «없음» 문구가 %s', async (kind, key) => {
      const gate = recipeApprovalGate(
        { stage: 'pending_approval' },
        { scope_key: '', linked_channel_draft: null, linked_site_draft: null, linked_draft_kind: kind },
      );
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

      expect(container.textContent).toContain(koMessages.cage[key]);
      expect(container.textContent).not.toContain(koMessages.cage.linkedChannelDraftNone);
    });

    it('블로그 초안이 승계 대기면(linked_site_draft_pending=true) 공용 대기 문구', async () => {
      const gate = recipeApprovalGate(
        { stage: 'pending_approval' },
        { scope_key: '', linked_site_draft: null, linked_site_draft_pending: true, linked_draft_kind: 'site_post' },
      );
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

      expect(container.textContent).toContain(koMessages.cage.linkedChannelDraftPending);
      expect(container.textContent).not.toContain(koMessages.cage.linkedSiteDraftNone);
    });

    it('채널 카드에도 «버전 · v{n}» 줄이 있다', async () => {
      const gate = recipeApprovalGate(
        { stage: 'pending_approval', channel: 'sandbox' },
        {
          scope_key: '',
          linked_channel_draft: {
            draft_id: 'draft-1', version: 3, channel: 'sandbox', account_id: 'acct-1', account_label: '공식 계정',
            text: '본문', image_urls: [], video_url: null, scoped_gate_status: 'pending', sealed_scheduled_at: null,
          },
        },
      );
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

      expect(container.querySelector('[data-testid="linked-draft-version"]')?.textContent).toBe(
        `${koMessages.cage.linkedDraftVersionLabel} · v3`,
      );
    });

    it('scoped 게이트가 아직 pending이면(linked_channel_draft_pending=true) 승계 승인 문구', async () => {
      const gate = recipeApprovalGate(
        { stage: 'pending_approval', channel: 'sandbox' },
        { scope_key: '', linked_channel_draft: null, linked_channel_draft_pending: true },
      );
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

      expect(container.textContent).toContain(koMessages.cage.linkedChannelDraftPending);
      expect(container.textContent).not.toContain(koMessages.cage.linkedChannelDraftNone);
    });

    it('레시피 무관 unscoped external_publish 게이트(facts에 stage/triggered_by_event 없음)엔 카드 자체가 안 뜬다', async () => {
      // 페드루 PO REQUIRED(2026-09-21, PR #4475 리뷰) — BE가 이미 같은 전제(neutral_
      // facts.triggered_by_event·stage)로 가드를 좁혀 이런 게이트엔 linked_channel_
      // draft/_pending을 항상 기본값(null/false)으로 둔다. FE도 recipeFacts(레시피
      // 게이트 판별)를 AND로 걸지 않으면 그 기본값을 «제출된 초안 없음» 문구로
      // 오독해 렌더한다 — 다른 세계의 문장이 새는 자리(state B 진입은 sealed_
      // content_*로, stage/channel 없이).
      const gate = recipeApprovalGate(
        {},
        {
          scope_key: '', linked_channel_draft: null, linked_channel_draft_pending: false,
          sealed_content_body: '레시피 무관 본문', sealed_content_version: 1,
        },
      );
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

      expect(container.textContent).not.toContain(koMessages.cage.linkedChannelDraftNone);
      expect(container.textContent).not.toContain(koMessages.cage.linkedChannelDraftPending);
    });

    // story #4105(#4098 잔여, 페드루 PO 실측 2026-09-21) — find_ready_recipe_channel_
    // drafts는 「scoped 승인 済·미발행」 초안만 담아, 이미 승인·발행이 끝난 게이트에선
    // linked_channel_draft가 항상 null이다. status를 안 보면 "승인해도 발행되지
    // 않아요"(linkedChannelDraftNone)가 다른 세계의 문장으로 그대로 새는 결함.
    it('승인 済 게이트 + publish_outcome=published → «없어요» 안 뜨고, «발행됨» 라벨은 정확히 1회(facts 블록 몫 — LinkedChannelDraftCard가 중복 렌더 X)', async () => {
      // 페드루 PO CHANGES(PR #4481 리뷰) — 1차 처방은 LinkedChannelDraftCard 비-pending
      // 분기에서도 publishOutcomeLabel을 그려, 같은 화면의 RecipeApprovalFactsBlock
      // (facts.publishOutcome, 같은 gate.publish_outcome 원천)이 이미 그린 «발행 결과
      // · 발행됨»과 완전히 같은 라벨이 한 줄 더 떴다 — 정본은 facts 블록 하나뿐이어야
      // 한다(카드는 비-pending이면 null).
      const gate = recipeApprovalGate(
        { stage: 'pending_approval', channel: 'sandbox', triggered_by_event: 'recipe.stage.approved' },
        {
          scope_key: '', status: 'approved', publish_outcome: 'published',
          linked_channel_draft: null, linked_channel_draft_pending: false,
        },
      );
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

      expect(container.textContent).not.toContain(koMessages.cage.linkedChannelDraftNone);
      const label = koMessages.cage.publishOutcomePublished;
      const occurrences = container.textContent!.split(label).length - 1;
      expect(occurrences).toBe(1);
    });

    it('승인 済 게이트 + publish_outcome=null(0388 前 게이트) → 아무 문장도 안 낸다(지어내지 않음)', async () => {
      const gate = recipeApprovalGate(
        { stage: 'pending_approval', channel: 'sandbox', triggered_by_event: 'recipe.stage.approved' },
        {
          scope_key: '', status: 'approved', publish_outcome: null,
          linked_channel_draft: null, linked_channel_draft_pending: false,
        },
      );
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

      expect(container.textContent).not.toContain(koMessages.cage.linkedChannelDraftNone);
      expect(container.textContent).not.toContain(koMessages.cage.linkedChannelDraftPending);
    });

    it('scoped(초안 자체) 게이트(scope_key≠"")에는 카드 자체가 안 뜬다', async () => {
      // 까디르 QA 렌즈(b)(PR #4475 리뷰, 2026-09-21) — 이전 픽스처는 neutral_facts에 stage가
      // 없어 recipeFacts?.stage 자체가 falsy였다(scope_key 절과 무관하게 카드 미렌더) —
      // «scope_key 절 제거 → RED»가 실측과 달라 그 절 단독 검증이 안 됐다(까디르 뮤테이션
      // 재현: scope_key 절만 빼도 63/63 그대로 GREEN). stage(+triggered_by_event, BE 가드와
      // 같은 전제)를 실어 recipeFacts?.stage를 참으로 만들고 scope_key만으로 막히는지 pin.
      const gate = recipeApprovalGate(
        { stage: 'pending_approval', channel: 'sandbox', triggered_by_event: 'recipe.stage.approved' },
        {
          scope_key: 'some-connection-id', linked_channel_draft: null, linked_channel_draft_pending: false,
          sealed_content_body: '실 초안 본문', sealed_content_version: 1,
        },
      );
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

      expect(container.textContent).not.toContain(koMessages.cage.linkedChannelDraftNone);
      expect(container.textContent).not.toContain(koMessages.cage.linkedChannelDraftPending);
    });
  });

  // PO 변경요청①(2026-09-02, PR#3710 리뷰) — BE `_escape_title`(reference_token.py)이 라벨 안
  // `\ [ ] ( )`를 백슬래시-escape한다. 초기 구현이 escape 없는 픽스처로만 테스트해 못 잡았던
  // 자리 — 실 게이트 09631e56 제목(팀 스토리 제목 관례 "[3바퀴·draft] ... v2(276/500자·반려
  // 반영)")을 그대로 재현해, 칩 텍스트가 백슬래시 없이 원문 그대로 보이는지 검증한다.
  it('⭐PO 변경요청① — 라벨 안 대괄호/괄호가 BE escape(\\[ \\] \\()된 실 제목도 백슬래시 없이 원문 그대로 렌더된다', async () => {
    const gate = recipeApprovalGate({
      draft_doc_reference_token:
        '[\\[3바퀴·draft\\] 산출물 v2\\(276/500자·반려 반영\\)](entity:doc:33333333-3333-3333-3333-333333333333)',
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).toContain('[3바퀴·draft] 산출물 v2(276/500자·반려 반영)');
    expect(container.textContent).not.toContain('\\[3바퀴');
    expect(container.textContent).not.toContain('v2\\(');
  });

  // PO 변경요청②(2026-09-02, PR#3710 리뷰) — story #2420 규칙: bg-ds-background tint 위에서 값
  // (stage·channel)은 라벨과 같은 muted 톤에 묻히지 않고 text-foreground여야 한다.
  it('⭐PO 변경요청② — stage·channel 값은 text-foreground, 라벨만 text-muted-foreground(값이 묻히지 않음)', async () => {
    const gate = recipeApprovalGate({ stage: 'approve', channel: 'threads' });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    const stageValue = Array.from(container.querySelectorAll('.text-foreground'))
      .find((el) => el.textContent === 'approve');
    const channelValue = Array.from(container.querySelectorAll('.text-foreground'))
      .find((el) => el.textContent === 'threads');
    expect(stageValue).toBeTruthy();
    expect(channelValue).toBeTruthy();
  });

  it('AC1 — draft_doc_summary는 기본 접힘, 펼치기 클릭 후에만 본문이 DOM에 나타난다', async () => {
    const gate = recipeApprovalGate({
      channel: 'threads', draft_doc_summary: '펼쳐야 보이는 본문 텍스트',
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).not.toContain('펼쳐야 보이는 본문 텍스트');
    const toggle = container.querySelector('button');
    expect(toggle).toBeTruthy();
    await act(async () => { toggle!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(container.textContent).toContain('펼쳐야 보이는 본문 텍스트');
  });

  it('AC2 — neutral_facts가 전부 BE sentinel(«미확認»)이면 여전히 «근거 데이터 없음»(진짜 빈 카드는 지어내지 않는다)', async () => {
    const gate = recipeApprovalGate({
      work_item_title: '미확認', work_item_reference_token: '미확認', channel: '미확認',
      draft_doc_reference_token: '미확認', draft_doc_summary: '미확認',
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).toContain(koMessages.cage.evidenceNonePrompt);
  });

  // AC4 — 머지 게이트(neutral_facts에 ci_result/trust만 있는 기존 shape)는 이 신규 분기가
  // 안 걸려 회귀 0이어야 한다(레시피 전용 신규 키를 찾다가 기존 렌더를 흔들면 안 됨).
  it('AC4 회귀 0 — 머지 게이트(ci_result/trust)는 레시피 블록이 안 뜨고 기존 렌더 그대로', async () => {
    const gate = realApiShapedGate({
      gate_type: 'merge', status: 'pending', github_check_run_id: null,
      neutral_facts: { ci_result: 'pass', trust: 0.9 },
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).toContain(koMessages.cage.ciPass);
    expect(container.textContent).not.toContain(koMessages.cage.recipeApprovalDraftLabel);
  });

  // story #3368(Phase0·마케팅운영 S4, doc phase0-post-manager-screen-design §4-3③·§6-3) —
  // 글 관리 승인 요청이 채우는 봉인 필드. draft_doc_summary(300자 절단, 접힘 기본)와 달리
  // 이쪽은 "전문"이라 접힘 없이 항상 보인다. ⚠️BE 계약 정정(S2 실물, PR#3733) —
  // neutral_facts가 아니라 Gate 전용 컬럼(sealed_content_*, GateItem top-level)이다.
  it('⭐S4 §6-3 — content_body는 접힘 없이 항상 전문이 보이고, 버전·승인한 본문 확인값 앞 12자가 나란히 뜬다', async () => {
    const gate = recipeApprovalGate(
      { channel: 'hosted_site', stage: 'approve' },
      {
        sealed_content_body: '펼치지 않아도 항상 보이는 전문 본문입니다.',
        sealed_content_version: 2,
        sealed_content_sha256: 'abcdef0123456789fedcba9876543210',
      },
    );
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    // 접힘 버튼 클릭 없이 바로 텍스트가 보인다(draft_doc_summary와의 핵심 차이).
    expect(container.textContent).toContain('펼치지 않아도 항상 보이는 전문 본문입니다.');
    expect(container.textContent).toContain('v2');
    expect(container.textContent).toContain('abcdef012345'); // 앞 12자만(전체 해시를 카드에 그대로 늘어놓지 않음)
    expect(container.textContent).not.toContain('abcdef0123456789fedcba9876543210'); // 전체 해시는 아님
  });

  it('content_body가 없으면(S2 미착지 — 지금 실제 상태) 버전·해시 줄 자체가 안 뜬다(지어내지 않음)', async () => {
    const gate = recipeApprovalGate({ channel: 'hosted_site', stage: 'approve' });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).not.toContain(koMessages.cage.recipeApprovalVersionLabel);
    expect(container.textContent).not.toContain(koMessages.cage.recipeApprovalSealedHashLabel);
  });

  // story #3806(Phase3·3-2 PR5, 유나 §절 §1 「결재 카드 봉인 5필드」) — sealed_content_*
  // 렌더 검증과 동형(순수함수 테스트만으론 실 마운트 렌더 여부를 못 잡는다, #2814 동일 근거).
  it('⭐PR5 §1 — ads_boost 게이트의 봉인 총예산·기간·목표가 실제로 DOM에 나타난다', async () => {
    const gate = recipeApprovalGate(
      {},
      {
        gate_type: 'ads_boost',
        sealed_ads_budget_minor: 50_000,
        sealed_ads_currency: 'KRW',
        sealed_ads_starts_at: '2026-09-12T00:00:00Z',
        sealed_ads_ends_at: '2026-09-19T00:00:00Z',
        sealed_ads_objective: 'POST_ENGAGEMENT',
      },
    );
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).toContain(koMessages.cage.adsBoostBudgetLabel);
    // formatMinorCurrency(50_000, 'KRW', ...) — KRW exponent=0(minor=major) + ko
    // messages.generationBudgetAmountKrw="{amount}원".
    expect(container.textContent).toContain('50,000원');
    expect(container.textContent).toContain(koMessages.cage.adsBoostScheduleLabel);
    expect(container.textContent).toContain('7일'); // 2026-09-12~19 = 7일
    expect(container.textContent).toContain(koMessages.cage.adsBoostObjectiveLabel);
    // story #3806(정정1, 페드루 PO 리뷰 2026-09-11 13:00Z) — 원시 enum이 아니라 사람
    // 낱말(유나 §절 낱말표)로 떠야 한다.
    expect(container.textContent).toContain('참여');
    expect(container.textContent).not.toContain('POST_ENGAGEMENT');
  });

  it('ads_boost가 아닌 gate_type은 봉인 예산 라벨 자체를 그리지 않는다(지어내지 않음)', async () => {
    const gate = recipeApprovalGate({ channel: 'threads', stage: 'approve' });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).not.toContain(koMessages.cage.adsBoostBudgetLabel);
    expect(container.textContent).not.toContain(koMessages.cage.adsBoostScheduleLabel);
    expect(container.textContent).not.toContain(koMessages.cage.adsBoostObjectiveLabel);
  });

  // story #3813(Phase3·3-4 PR4, 페드루 PO 確定 2026-09-12) — newsletter_send 봉인값
  // (세그먼트·발송 예정)+어댑터 조회값(예상 수신) 렌더 — ads_boost 블록과 동형 검증.
  it('⭐newsletter_send 게이트의 제목·세그먼트·발송 예정·예상 수신이 실제로 DOM에 나타난다', async () => {
    const gate = recipeApprovalGate(
      {},
      {
        gate_type: 'newsletter_send',
        sealed_newsletter_segment_name: 'VIP 세그먼트',
        sealed_newsletter_scheduled_at: '2026-09-19T00:00:00Z',
        estimated_recipient_count: 4_200,
        newsletter_subject: '9월 소식지',
      },
    );
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    // 페드루 PO CHANGES(2026-09-12, 라이브 캡처 실측) — 제목이 세그먼트·시각·수신수보다
    // 먼저 서야 「무엇을」 보내는지부터 본다.
    expect(container.textContent).toContain(koMessages.cage.newsletterSubjectLabel);
    expect(container.textContent).toContain('9월 소식지');
    expect(container.textContent).toContain(koMessages.cage.newsletterSegmentLabel);
    expect(container.textContent).toContain('VIP 세그먼트');
    expect(container.textContent).toContain(koMessages.cage.newsletterSendScheduleLabel);
    expect(container.textContent).toContain(koMessages.cage.newsletterEstimatedRecipientLabel);
    // 페드루 PO 스티어(2026-09-12) — 원시 숫자가 아니라 천단위 구분+단위("4,200명").
    expect(container.textContent).toContain('4,200명');
    expect(container.textContent).not.toContain('4200');
  });

  it('newsletter_subject가 null이면(조회 실패 등) 「제목 미확인」으로 뜬다(지어내지 않음)', async () => {
    const gate = recipeApprovalGate(
      {},
      {
        gate_type: 'newsletter_send', sealed_newsletter_segment_name: '전체 구독자',
        sealed_newsletter_scheduled_at: '2026-09-19T00:00:00Z', estimated_recipient_count: 4_200,
        newsletter_subject: null,
      },
    );
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).toContain(koMessages.cage.newsletterSubjectLabel);
    expect(container.textContent).toContain(koMessages.cage.newsletterSubjectUnknown);
  });

  it('예상 수신 조회가 실패해 estimated_recipient_count가 null이면(실 stibee·조회실패) 「미확인」으로 뜬다(지어내지 않음)', async () => {
    const gate = recipeApprovalGate(
      {},
      {
        gate_type: 'newsletter_send',
        sealed_newsletter_segment_name: '전체 구독자',
        sealed_newsletter_scheduled_at: null,
        estimated_recipient_count: null,
      },
    );
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).toContain(koMessages.cage.newsletterEstimatedRecipientLabel);
    expect(container.textContent).toContain(koMessages.cage.newsletterRecipientUnknown);
    expect(container.textContent).not.toContain(koMessages.cage.newsletterSendScheduleLabel);
  });

  it('newsletter_send가 아닌 gate_type은 세그먼트·발송 예정 라벨 자체를 그리지 않는다(지어내지 않음)', async () => {
    const gate = recipeApprovalGate({ channel: 'threads', stage: 'approve' });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).not.toContain(koMessages.cage.newsletterSegmentLabel);
    expect(container.textContent).not.toContain(koMessages.cage.newsletterSendScheduleLabel);
  });

  // story #3367(3자기점검, 페드루 지적 2026-09-10) — AC7("마지막 수정 주체·목적지").
  describe('마지막 수정 주체·목적지(story #3367 AC7)', () => {
    it('⭐destination="hosted_site"(BE SSOT)·latest_author_kind=human — 「마지막 수정 주체 · 휴먼」·「목적지 · 호스팅 블로그」가 뜬다', async () => {
      // story #4143(2호 리허설 실측, 페드루 PO 確定 2026-09-22) — 이 픽스처가 예전엔
      // sealed_destination_connection_id===null을 "호스팅 블로그"의 근거로 썼다(그게
      // 실은 채널 초안 게이트가 이 컬럼을 안 채우던 시절의 «우연한 동값»이었다는 게
      // 이 카드의 발견). 이제는 neutral_facts.destination==="hosted_site"(site_posts.py/
      // channel_posts.py 둘 다 상신 시점에 채우는 원문 목적지 코드)를 직접 대조한다 —
      // sealed_destination_connection_id는 여전히 null로 둔다(hosted_site는 실제로도
      // 커넥션이 없다, requires_connection=False adapter — 값 자체는 안 바뀜, «근거»만
      // 정정).
      const gate = recipeApprovalGate(
        { channel: 'hosted_site', stage: 'approve', destination: 'hosted_site' },
        {
          sealed_content_version: 3, sealed_content_sha256: 'abcdef0123456789',
          sealed_destination_connection_id: null, latest_author_kind: 'human',
        },
      );
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

      expect(container.textContent).toContain(koMessages.content.columnLastModified);
      expect(container.textContent).toContain(koMessages.content.authorHuman);
      expect(container.textContent).toContain(koMessages.cage.recipeApprovalDestinationLabel);
      expect(container.textContent).toContain(koMessages.cage.recipeApprovalDestinationHostedSite);
    });

    it('⭐destination=커넥션(WordPress)·latest_author_kind=agent — 「에이전트」 배지가 뜨고 목적지는 channelLabel() 표시명(uuid 노출 0)', async () => {
      const gate = recipeApprovalGate(
        { channel: 'wordpress', stage: 'approve' },
        {
          sealed_content_version: 1, sealed_content_sha256: 'abc',
          sealed_destination_connection_id: '99999999-8888-7777-6666-555544443333',
          sealed_destination_channel: 'wordpress',
          latest_author_kind: 'agent',
        },
      );
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

      expect(container.textContent).toContain(koMessages.content.authorAgent);
      expect(container.textContent).toContain(koMessages.channelConnect.channelLabelWordpress);
      expect(container.textContent).not.toContain('99999999');
      expect(container.textContent).not.toContain('44443333');
      // 호스팅 블로그 문구가 잘못 새지 않는다(destination이 실제로 non-null인데).
      expect(container.textContent).not.toContain(koMessages.cage.recipeApprovalDestinationHostedSite);
    });

    it('destination=커넥션인데 sealed_destination_channel이 없으면(연결 삭제 등 예외) uuid를 보이지 않고 「—」로 떨어진다', async () => {
      const gate = recipeApprovalGate(
        { channel: 'wordpress', stage: 'approve' },
        {
          sealed_content_version: 1, sealed_content_sha256: 'abc',
          sealed_destination_connection_id: '99999999-8888-7777-6666-555544443333',
          latest_author_kind: 'agent',
        },
      );
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

      expect(container.textContent).not.toContain('99999999');
      expect(container.textContent).not.toContain('44443333');
      expect(container.textContent).toContain('—');
    });

    it('latest_author_kind가 없으면(구버전 게이트) AuthorKindBadge의 fail-safe(「—」류)로 떨어진다(지어내지 않는다)', async () => {
      const gate = recipeApprovalGate(
        { channel: 'hosted_site' },
        { sealed_content_version: 1, sealed_content_sha256: 'abc' },
      );
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

      expect(container.textContent).toContain(koMessages.content.originAuthorUnknown);
    });

    // story #3367(디디 뮤테이션 셀프체크) — sealed_destination_connection_id는 Gate
    // 실 컬럼이라 «모든» gate_type 응답에 항상 present(null 포함). 이 축의 렌더를
    // site_posts 식별 조건(contentVersion/contentSha256)에 안 묶으면 S2 봉인(sealed_
    // content_*)이 아직 안 착지한 recipe-approval 게이트(channel·stage만 있고 버전·
    // 해시가 없는 옛 행)에도 "호스팅 블로그"가 새 나간다 — 그 회귀를 직접 pin(recipeFacts
    // 자체는 not-null이라 RecipeApprovalFactsBlock까지는 도달하는, 더 정밀한 표본).
    it('⭐channel·stage만 있고 sealed_content_version/sha256이 없으면(S2 미착지) 목적지·마지막 수정 주체 줄이 안 뜬다', async () => {
      const gate = recipeApprovalGate({ channel: 'hosted_site', stage: 'approve' });
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

      expect(container.textContent).not.toContain(koMessages.cage.recipeApprovalDestinationLabel);
      expect(container.textContent).not.toContain(koMessages.content.columnLastModified);
    });

    // story #4143(2호 리허설 실측, 페드루 PO 確定 2026-09-22) — 라이브 실사고를 직접
    // pin(뮤테이션 킬): sealed_destination_connection_id===null이 "호스팅 블로그"의
    // 근거이던 시절, 채널 초안 게이트(#4098 前엔 이 컬럼을 아예 안 채움)가 이 조건에
    // 우연히 걸려 인스타 sandbox 초안이 «호스팅 블로그»로 잘못 표시됐다. destination
    // Connection Id===null "추정"을 되돌리면 이 테스트가 RED가 돼야 한다.
    it('⭐라이브 실사고 재현: connectionId===null인데 destination이 "hosted_site"가 아니면(채널 초안 게이트, #4098 前 미봉인 흉내) 호스팅 블로그로 오추정하지 않는다', async () => {
      const gate = recipeApprovalGate(
        { channel: 'instagram_sandbox', stage: 'approve', destination: 'instagram_sandbox' },
        {
          sealed_content_version: 1, sealed_content_sha256: 'abc123',
          // 라이브 실사고 그대로 — 채널 초안 게이트가 이 컬럼을 안 채워 null인 상태
          // (이 카드의 BE 수정 前 상태를 흉내— write-path 수정 前 옛 게이트도 이 read-
          // side fallback으로 정정돼야 하지만, 이 FE 테스트는 read-side 응답이 이미
          // sealed_destination_channel까지 채워 온 경우를 가정 — BE realdb 테스트가
          // write/read 양쪽 파생을 따로 검증한다).
          sealed_destination_connection_id: null,
          sealed_destination_channel: 'instagram_sandbox',
        },
      );
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

      expect(container.textContent).not.toContain(koMessages.cage.recipeApprovalDestinationHostedSite);
      expect(container.textContent).toContain(koMessages.channelConnect.channelLabelInstagramSandbox);
    });
  });

  // story #4143 AC2/AC3 — scoped 채널 초안 게이트(이 카드 자신이 그 초안을 쥔 게이트)의
  // 상세·인박스 카드도 이제 초안 실물(영상·이미지)을 보여준다(LinkedChannelDraftCard를
  // #4098과 공유 — isRecipeGate로 레시피 전용 빈-상태 문구만 가른다). 3상태: 영상 있음·
  // 이미지만·미디어 0(텍스트만, hosted_site 아님이어도 미디어가 아예 없을 수 있다).
  describe('scoped 채널 초안 게이트의 초안 실물 카드(story #4143 AC2)', () => {
    function scopedChannelGate(linkedChannelDraft: GateItem['linked_channel_draft']) {
      return recipeApprovalGate(
        { channel: 'instagram_sandbox', stage: 'approve', destination: 'instagram_sandbox' },
        {
          scope_key: 'conn-1', status: 'pending',
          sealed_content_version: 1, sealed_content_sha256: 'abc123',
          sealed_destination_connection_id: 'conn-1', sealed_destination_channel: 'instagram_sandbox',
          linked_channel_draft: linkedChannelDraft,
        },
      );
    }

    it('⭐영상 편입 — <video controls>가 실제 DOM에 나타난다(src=서명 URL)', async () => {
      const gate = scopedChannelGate({
        draft_id: 'draft-1', version: 1, channel: 'instagram_sandbox', account_id: 'acct-1', account_label: '인스타 샌드박스',
        text: '릴스 캡션', image_urls: [], video_url: 'https://storage.test/signed/video.mp4',
        scoped_gate_status: 'pending', sealed_scheduled_at: null,
      });
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

      const video = container.querySelector('[data-testid="linked-channel-draft-video"]');
      expect(video).not.toBeNull();
      expect(video?.getAttribute('src')).toBe('https://storage.test/signed/video.mp4');
      expect(container.querySelector('img')).toBeNull();
    });

    it('⭐이미지만 편입(영상 0) — 썸네일 <img>가 실제 DOM에 나타난다', async () => {
      const gate = scopedChannelGate({
        draft_id: 'draft-2', version: 1, channel: 'instagram_sandbox', account_id: 'acct-1', account_label: null,
        text: null, image_urls: ['https://storage.test/img1.png', 'https://storage.test/img2.png'], video_url: null,
        scoped_gate_status: 'pending', sealed_scheduled_at: null,
      });
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

      const images = container.querySelectorAll('img');
      expect(images.length).toBe(2);
      expect(container.querySelector('[data-testid="linked-channel-draft-video"]')).toBeNull();
    });

    it('linked_channel_draft가 null(초안 정보를 못 찾음, 구버전 데이터 등) — 레시피 전용 "제출된 초안 없음" 문구를 빌리지 않고 조용히 생략한다', async () => {
      const gate = scopedChannelGate(null);
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

      expect(container.textContent).not.toContain(koMessages.cage.linkedChannelDraftNone);
      expect(container.textContent).not.toContain(koMessages.cage.linkedChannelDraftPending);
    });
  });

  // story #3560(concept_approval 봉인 doc, 페드루 PO 確定 2026-09-06) — sealed_content_*와
  // 동형이나 대상이 doc. contentBody(전문 펼침)와 달리 doc 링크만(제목=글자·해시 앞 12자).
  it('⭐concept_approval 봉인 doc — 제목이 클릭 가능한 링크로, 해시 앞 12자가 나란히 뜬다(전체 해시는 아님)', async () => {
    const gate = recipeApprovalGate(
      {},
      {
        gate_type: 'concept_approval',
        sealed_doc_id: '44444444-4444-4444-4444-444444444444',
        sealed_doc_title: '9월 릴스 컨셉안',
        sealed_doc_body_sha256: 'abcdef0123456789fedcba9876543210',
      },
    );
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).toContain('9월 릴스 컨셉안');
    expect(container.textContent).toContain('abcdef012345');
    expect(container.textContent).not.toContain('abcdef0123456789fedcba9876543210');
    // EntityChip(draftDocRef와 같은 관례) — 클릭 가능한 요소로 그려졌는지(raw href는
    // 아니다, chat/embed-card.tsx::EntityChip이 모달/패널을 여는 인터랙션 칩이다).
    expect(container.querySelectorAll('[role="button"], a, button').length).toBeGreaterThan(0);
  });

  it('concept_approval 봉인 doc — sealed_doc_id가 없으면(BE additive 착지 前) 해시 배지 자체가 안 뜬다(지어내지 않음)', async () => {
    const gate = recipeApprovalGate({ channel: 'hosted_site' });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).not.toContain(koMessages.cage.recipeApprovalSealedHashLabel);
  });

  it('AC4 회귀 0 재확認 — content_version=0(falsy이지만 유효한 버전 번호)도 정확히 렌더된다', async () => {
    const gate = recipeApprovalGate(
      { channel: 'hosted_site' },
      { sealed_content_version: 0, sealed_content_sha256: 'h' },
    );
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).toContain('v0'); // !== null 체크라 0도 통과해야 함(falsy 트랩 회귀 방지)
  });
});

// story #3517(유나 §22-⑤, BE #3867 조각②, PO 確定 2026-09-05) — 댓글 답변 게이트
// (neutral_facts.kind='comment_reply') 승인 카드 봉인 축. 이 gate_type은
// _HIGH_RISK_GATE_TYPES(BE)라 항상 서명 플로우(GateSignatureApproval)를 타고, 그
// 컴포넌트가 GateEvidence를 그대로 쓴다 — 그래서 여기서 검증한다(approvals-queue.tsx
// 인라인 경로가 아니다).
describe('GateEvidence — 댓글 답변 게이트 봉인 축(story #3517)', () => {
  function commentReplyGate(neutralFacts: Record<string, unknown>, sealedContentBody?: string | null): GateItem {
    return realApiShapedGate({
      gate_type: 'external_publish', work_item_type: 'story', status: 'pending',
      github_check_run_id: null,
      neutral_facts: { kind: 'comment_reply', ...neutralFacts },
      sealed_content_body: sealedContentBody ?? '안녕하세요, 다음 주 월요일에 재입고됩니다.',
    });
  }

  it('⭐답변 본문(sealed_content_body)이 접힘 없이 항상 전문으로 보인다', async () => {
    const gate = commentReplyGate({ target_external_comment_id: 'ext-comment-1' });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).not.toContain(koMessages.cage.evidenceNonePrompt);
    expect(container.textContent).toContain('안녕하세요, 다음 주 월요일에 재입고됩니다.');
  });

  it('대상 댓글 식별(target_external_comment_id)이 라벨과 함께 보인다', async () => {
    const gate = commentReplyGate({ target_external_comment_id: 'ext-comment-42' });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).toContain(koMessages.cage.commentReplyTargetLabel);
    expect(container.textContent).toContain('ext-comment-42');
  });

  it('그라운딩 확認 갭 — target_text가 아직 없으면(BE 후속 착지 전) "봉인 시점 본문은 제공되지 않음"으로 정직하게 비운다(지어내지 않음)', async () => {
    const gate = commentReplyGate({ target_external_comment_id: 'ext-comment-1' });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).toContain(koMessages.cage.commentReplyTargetTextLabel);
    expect(container.textContent).toContain(koMessages.cage.commentReplyTargetTextNotSealed);
  });

  it('BE 후속 착지 뒤(neutral_facts.target_text 도착) — 자리가 자연히 원문으로 채워진다(호출부 변경 0)', async () => {
    const gate = commentReplyGate({
      target_external_comment_id: 'ext-comment-1', target_text: '이 부분 설명이 부족해요',
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).toContain('이 부분 설명이 부족해요');
    expect(container.textContent).not.toContain(koMessages.cage.commentReplyTargetTextNotSealed);
  });

  it('AC4 회귀 0 — comment_reply가 아닌 external_publish(레시피 approve)는 대상 댓글 블록이 안 뜬다', async () => {
    const gate = realApiShapedGate({
      gate_type: 'external_publish', work_item_type: 'story', status: 'pending', github_check_run_id: null,
      neutral_facts: { channel: 'threads', stage: 'approve' },
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).not.toContain(koMessages.cage.commentReplyTargetLabel);
  });

  // story #3599(유나 §22-17 ⑥-4, PO 決 2026-09-07) — sealed_content_version이
  // null인데 봉인 본문은 있는 행(옛 comment_reply 게이트, scope_key가 reply
  // 단위로 쪼개지기 전)은 「쌍」이 안 서 대조 불가하다. 「덮였습니다」로 단정
  // 하지 않고 「확인할 수 없습니다」만 말한다 — 자리는 버전·해시 줄이 서던
  // 그 자리(줄을 새로 만들지 않는다). 뮤테이션(이 분기 제거 → "v" 텍스트가
  // 다시 보여 RED).
  it('⑥-4 결정 난(rejected) 행에서 sealed_content_version이 null이면 「확인할 수 없습니다」만 서고 v숫자는 안 뜬다', async () => {
    const gate = realApiShapedGate({
      gate_type: 'external_publish', work_item_type: 'story', status: 'rejected', github_check_run_id: null,
      neutral_facts: { kind: 'comment_reply', target_external_comment_id: 'ext-comment-1' },
      sealed_content_body: '안녕하세요, 다음 주 월요일에 재입고됩니다.',
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).toContain(koMessages.cage.recipeApprovalSealedVersionMissing);
    expect(container.textContent).not.toMatch(/\bv\d/);
  });

  // story #3599(유나 §22-17 ⑥-4 조건 갱신, 페드루 PO 정정 2026-09-07) — pending
  // 옛 게이트(아직 아무도 승인/반려한 적 없음)는 "무엇을 승인했나" 물음 자체가
  // 안 서므로 캡션이 뜨면 안 된다(지어내지 않는다). 뮤테이션(isResolved 조건
  // 제거 → 이 pending 표본에도 캡션이 떠 RED).
  it('⑥-4 pending인데 sealed_content_version이 null이면 캡션이 안 뜬다(결정 前)', async () => {
    const gate = commentReplyGate({ target_external_comment_id: 'ext-comment-1' });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).not.toContain(koMessages.cage.recipeApprovalSealedVersionMissing);
  });

  // story #3599(페드루 PO 정정 2026-09-07, 그라운딩) — held(일시정지·가역)는
  // gate.status!=='pending'이지만 판단이 난 게 아니다. void_gate가 resolved_at
  // 도 채우는 것과 달리(그라운딩 확認, gate_service.py:1592) held는 resolver_id
  // 만 채우고 판단 자체는 없다 — 어느 조건으로 재도 캡션이 뜨면 안 된다.
  it('⑥-4 held(일시정지)인데 sealed_content_version이 null이면 캡션이 안 뜬다(판단 아님)', async () => {
    const gate = realApiShapedGate({
      gate_type: 'external_publish', work_item_type: 'story', status: 'held', github_check_run_id: null,
      neutral_facts: { kind: 'comment_reply', target_external_comment_id: 'ext-comment-1' },
      sealed_content_body: '안녕하세요, 다음 주 월요일에 재입고됩니다.',
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).not.toContain(koMessages.cage.recipeApprovalSealedVersionMissing);
  });

  // voided는 gate.resolved_at을 채우지만(그라운딩 확認) 승인 판단이 아니라
  // 행정 무효화다 — resolved_at 기준으로 재면 이 표본이 잘못 캡션을 띄운다
  // (뮤테이션: isResolved를 `resolved_at !== null`로 바꾸면 이 assert가 RED).
  it('⑥-4 voided(행정 무효화)인데 sealed_content_version이 null이면 캡션이 안 뜬다(승인 판단 아님)', async () => {
    const gate = realApiShapedGate({
      gate_type: 'external_publish', work_item_type: 'story', status: 'voided', github_check_run_id: null,
      resolved_at: '2026-09-07T01:00:00Z',
      neutral_facts: { kind: 'comment_reply', target_external_comment_id: 'ext-comment-1' },
      sealed_content_body: '안녕하세요, 다음 주 월요일에 재입고됩니다.',
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).not.toContain(koMessages.cage.recipeApprovalSealedVersionMissing);
  });

  it('⑥-4 sealed_content_version이 있으면(신규 3599 게이트) 기존 버전·해시 줄이 그대로 뜨고 확인불가 문구는 없다', async () => {
    const gate = realApiShapedGate({
      gate_type: 'external_publish', work_item_type: 'story', status: 'pending', github_check_run_id: null,
      neutral_facts: { kind: 'comment_reply', target_external_comment_id: 'ext-comment-1' },
      sealed_content_body: '답변 본문', sealed_content_version: 1, sealed_content_sha256: 'abcdef123456',
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).toContain('v1');
    expect(container.textContent).not.toContain(koMessages.cage.recipeApprovalSealedVersionMissing);
  });

  // story #3599(유나 §22-17 ⑥-1, 페드루 PO 追加 2026-09-07) — 답변 다이얼로그
  // (content.commentsReplyAlreadySentCount)와 짝인 승인자 쪽 줄. 게이트 생성
  // 시점 neutral_facts.sent_replies_count 스냅샷 — 0/없음이면 줄 자체가 없다.
  // 뮤테이션(alreadySentCount 배선 제거 → 항상 null 취급돼 RED).
  it('⑥-1 neutral_facts.sent_replies_count>0이면 「이미 보낸 답변 N건」 줄이 대상 댓글 블록에 선다', async () => {
    const gate = commentReplyGate({ target_external_comment_id: 'ext-comment-1', sent_replies_count: 2 });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).toContain('이 댓글에 이미 보낸 답변 2건');
  });

  it('⑥-1 sent_replies_count가 0이거나 없으면 그 줄이 없다', async () => {
    const gate = commentReplyGate({ target_external_comment_id: 'ext-comment-1', sent_replies_count: 0 });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).not.toContain('이미 보낸 답변');
  });
});

// story #2975 AC4(PO 확定 2026-08-24) — 결재 이력(GET /gates/{id}/activity) 실 응답 shape
// 마운트. gates.py GateActivityItem과 정합(id/action/actor_id/actor_name/context/created_at).
describe('GateActivityHistory — 결재 이력 실 응답 shape 마운트(story #2975 AC4)', () => {
  afterEach(() => {
    vi.mocked(fetchWithAuth).mockReset();
  });

  it('승인+취소 두 건이 actor_name·action 라벨·SHA와 함께 그려진다(미스터리①②의 UI판)', async () => {
    vi.mocked(fetchWithAuth).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve([
        {
          id: 'log-2', action: 'gate_resolution_undone', actor_id: 'm-1', actor_name: 'po@test.com',
          context: { previous_status: 'approved', previous_approved_head_sha: 'sha-a1b2c3d4e5' },
          created_at: '2026-08-23T19:05:00Z',
        },
        {
          id: 'log-1', action: 'gate_approved', actor_id: 'm-1', actor_name: 'po@test.com',
          context: { head_sha: 'sha-a1b2c3d4e5' }, created_at: '2026-08-23T18:57:00Z',
        },
      ]),
    } as Response);

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateActivityHistory gateId="gate-1" />)); });

    expect(fetchWithAuth).toHaveBeenCalledWith('/api/gates/gate-1/activity');
    expect(container.textContent).toContain('po@test.com');
    expect(container.textContent).toContain(koMessages.cage.gateActivityActionApproved);
    expect(container.textContent).toContain(koMessages.cage.gateActivityActionUndone);
    expect(container.textContent).toContain('sha-a1b'); // SHA 짧은형(7자) 표시.
  });

  it('actor_name이 없으면(orphan) 정직한 폴백 문구를 보여준다(actor_id로 지어내지 않음)', async () => {
    vi.mocked(fetchWithAuth).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve([
        { id: 'log-1', action: 'gate_voided', actor_id: 'm-gone', actor_name: null, context: { reason: 'x' }, created_at: '2026-08-23T00:00:00Z' },
      ]),
    } as Response);

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateActivityHistory gateId="gate-1" />)); });

    expect(container.textContent).toContain(koMessages.cage.gateActivityActorFallback);
    expect(container.textContent).toContain(koMessages.cage.gateActivityActionVoided);
  });

  it('빈 이력은 "이력 없음"을 정직하게 보여준다(로드 실패와 구분)', async () => {
    vi.mocked(fetchWithAuth).mockResolvedValue({ ok: true, json: () => Promise.resolve([]) } as Response);

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateActivityHistory gateId="gate-1" />)); });

    expect(container.textContent).toContain(koMessages.cage.gateActivityEmpty);
  });

  it('조회 실패는 조용히(카드 붕괴 없이) 아무것도 안 그린다', async () => {
    vi.mocked(fetchWithAuth).mockResolvedValue({ ok: false, status: 500 } as Response);

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateActivityHistory gateId="gate-1" />)); });

    expect(container.textContent).not.toContain(koMessages.cage.gateActivityHistoryTitle);
  });

  // story #3806(Phase3·3-2 PR 12, 페드루 PO 실측 캡처 2026-09-11 18:16Z) — raw 액션
  // 키가 그대로 노출되던 결함(문구사전 매핑 누락) 재발 방지.
  it('ads_spend_refresh_requested — raw 키 아니라 정식 문구로 뜬다', async () => {
    vi.mocked(fetchWithAuth).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve([
        {
          id: 'log-1', action: 'ads_spend_refresh_requested', actor_id: 'm-1', actor_name: '미르코',
          context: { spend_minor: 12345, cap_reached: false }, created_at: '2026-09-11T18:11:58Z',
        },
      ]),
    } as Response);

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateActivityHistory gateId="gate-1" />)); });

    expect(container.textContent).toContain(koMessages.cage.gateActivityActionAdsSpendRefreshRequested);
    expect(container.textContent).not.toContain('ads_spend_refresh_requested');
  });

  // story #3806(Phase3·3-2 PR 14, 페드루 PO 確定 2026-09-11 19:52Z) — boost start/
  // pause/resume 명령 실행 성공 지점 신설 액션 3개. 사람 pause(initiated_by="human")
  // 는 일반 문구, scheduler+cap_reached 조합만 별도 문구("왜 멈췄는지" 화면에서
  // 바로 읽혀야 한다는 이 PR의 존재 이유).
  it('ads_boost_started/paused/resumed — raw 키 아니라 정식 문구로 뜬다', async () => {
    vi.mocked(fetchWithAuth).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve([
        { id: 'log-3', action: 'ads_boost_resumed', actor_id: 'm-1', actor_name: '미르코', context: { initiated_by: 'human' }, created_at: '2026-09-11T20:00:00Z' },
        { id: 'log-2', action: 'ads_boost_paused', actor_id: 'm-1', actor_name: '미르코', context: { initiated_by: 'human' }, created_at: '2026-09-11T19:59:00Z' },
        { id: 'log-1', action: 'ads_boost_started', actor_id: 'm-1', actor_name: '미르코', context: { initiated_by: 'human' }, created_at: '2026-09-11T19:58:00Z' },
      ]),
    } as Response);

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateActivityHistory gateId="gate-1" />)); });

    expect(container.textContent).toContain(koMessages.cage.gateActivityActionAdsBoostStarted);
    expect(container.textContent).toContain(koMessages.cage.gateActivityActionAdsBoostPaused);
    expect(container.textContent).toContain(koMessages.cage.gateActivityActionAdsBoostResumed);
    expect(container.textContent).not.toContain('ads_boost_started');
    expect(container.textContent).not.toContain('ads_boost_paused');
    expect(container.textContent).not.toContain('ads_boost_resumed');
  });

  it('⭐scheduler+cap_reached pause는 「자동 중지(광고비 상한 도달)」 별도 문구(사람 pause와 다른 문구)', async () => {
    vi.mocked(fetchWithAuth).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve([
        {
          id: 'log-1', action: 'ads_boost_paused', actor_id: 'm-1', actor_name: '미르코',
          context: { initiated_by: 'scheduler', reason: 'cap_reached' }, created_at: '2026-09-11T19:41:17Z',
        },
      ]),
    } as Response);

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateActivityHistory gateId="gate-1" />)); });

    expect(container.textContent).toContain(koMessages.cage.gateActivityActionAdsBoostAutoPausedCapReached);
    // story #4484 (Yuna 02:20Z) — the scheduler's label now starts with the person's «홍보 중지» on purpose («홍보 중지(까닭)»);
    // the actor («시스템») tells them apart, so the old «does not contain the person's label» check no longer applies
  });

  // story #4466 (PO 17:07Z · Yuna 17:09Z) — a scheduler pause says why it fired: the approval withdrawn · the spend could not be
  // checked · the cap; a scheduler pause without a reason says «자동 중지» only — never «광고비 상한 도달» it did not reach.
  it.each([
    ['approval_gone', 'gateActivityActionAdsBoostAutoPausedApprovalGone'],
    ['spend_unreadable', 'gateActivityActionAdsBoostAutoPausedSpendUnreadable'],
    ['cancelled', 'gateActivityActionAdsBoostAutoPausedCancelled'], // story #4460 — a cancel the scheduler finished
    [undefined, 'gateActivityActionAdsBoostAutoPaused'],
  ] as const)('a scheduler pause with reason %s reads %s, not the cap', async (reason, key) => {
    vi.mocked(fetchWithAuth).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve([
        {
          id: 'log-1', action: 'ads_boost_paused', actor_id: 'm-1', actor_name: '미르코',
          context: reason ? { initiated_by: 'scheduler', reason } : { initiated_by: 'scheduler' }, created_at: '2026-10-01T17:06:09Z',
        },
      ]),
    } as Response);

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateActivityHistory gateId="gate-1" />)); });

    const labels = koMessages.cage as Record<string, string>;
    expect(container.textContent).toContain(labels[key]);
    expect(container.textContent).not.toContain(koMessages.cage.gateActivityActionAdsBoostAutoPausedCapReached);
    // story #4484 (Yuna 02:20Z) — the scheduler's label now starts with the person's «홍보 중지» on purpose («홍보 중지(까닭)»);
    // the actor («시스템») tells them apart, so the old «does not contain the person's label» check no longer applies
  });

  // story #4460 (Yuna 02:19Z · 02:20Z) — a cancel's row reads «홍보 취소», and an action the web does not know reads «기타 활동»: the
  // row stays (an audit record) but its raw key is shown nowhere — not in the text, not in a title — only a console warning.
  it('a cancel reads «홍보 취소»; an unknown action reads «기타 활동» with no raw key anywhere', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(fetchWithAuth).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve([
        { id: 'log-1', action: 'ads_boost_cancelled', actor_id: 'm-1', actor_name: '미르코', context: { reason: '다른 예산으로' }, created_at: '2026-10-02T02:10:00Z' },
        { id: 'log-2', action: 'some_future_action_4460', actor_id: 'm-1', actor_name: '미르코', context: {}, created_at: '2026-10-02T02:11:00Z' },
      ]),
    } as Response);

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateActivityHistory gateId="gate-1" />)); });

    const rows = [...container.querySelectorAll('li')].map((li) => li.textContent ?? '');
    expect(rows[0]).toContain(koMessages.cage.gateActivityActionAdsBoostCancelled);
    expect(rows[1]).toContain(koMessages.cage.gateActivityActionOther);
    expect(container.innerHTML).not.toContain('ads_boost_cancelled');
    expect(container.innerHTML).not.toContain('some_future_action_4460');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[gate-activity]'), ['some_future_action_4460']);
    warn.mockRestore();
  });

  // story #4484 (Yuna 02:20Z) — what the scheduler did reads as the system's: «시스템 · 홍보 시작(시작일 도달)» for the start on the
  // sealed start date and «시스템 · 홍보 중지(까닭)» for its pauses (the server records them actor_type platform, no actor)
  it('a scheduled start and a scheduler pause read «시스템» with their reason', async () => {
    vi.mocked(fetchWithAuth).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve([
        { id: 'log-1', action: 'ads_boost_started', actor_id: null, actor_name: null, actor_type: 'platform', context: { initiated_by: 'scheduler' }, created_at: '2026-10-02T03:00:00Z' },
        { id: 'log-2', action: 'ads_boost_paused', actor_id: null, actor_name: null, actor_type: 'platform', context: { initiated_by: 'scheduler', reason: 'cap_reached' }, created_at: '2026-10-02T04:00:00Z' },
        { id: 'log-3', action: 'ads_boost_started', actor_id: 'm-1', actor_name: '미르코', actor_type: 'human', context: { initiated_by: 'human' }, created_at: '2026-10-02T05:00:00Z' },
      ]),
    } as Response);

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateActivityHistory gateId="gate-1" />)); });

    const rows = [...container.querySelectorAll('li')].map((li) => li.textContent ?? '');
    expect(rows[0]).toContain(koMessages.cage.gateActivityActorSystem);
    expect(rows[0]).toContain(koMessages.cage.gateActivityActionAdsBoostAutoStarted);
    expect(rows[1]).toContain(koMessages.cage.gateActivityActorSystem);
    expect(rows[1]).toContain(koMessages.cage.gateActivityActionAdsBoostAutoPausedCapReached);
    expect(rows[2]).toContain('미르코');
    expect(rows[2]).toContain(koMessages.cage.gateActivityActionAdsBoostStarted);
    expect(rows[2]).not.toContain(koMessages.cage.gateActivityActionAdsBoostAutoStarted);
  });

  // story #3806(Phase3·3-2 PR 12) — 「눌렀는데 아무 일도 없었다」 결함 처방 — 형제
  // BoostExecutionControl의 뮤테이션이 이 컴포넌트에 반영되는 유일한 경로(refreshKey).
  it('refreshKey가 바뀌면 재조회한다(형제 컴포넌트 뮤테이션 반영 경로)', async () => {
    vi.mocked(fetchWithAuth)
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve([]) } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve([
          { id: 'log-1', action: 'ads_spend_refresh_requested', actor_id: 'm-1', actor_name: '미르코', context: {}, created_at: '2026-09-11T18:11:58Z' },
        ]),
      } as Response);

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateActivityHistory gateId="gate-1" refreshKey={0} />)); });
    expect(container.textContent).toContain(koMessages.cage.gateActivityEmpty);

    await act(async () => { root.render(wrap(<GateActivityHistory gateId="gate-1" refreshKey={1} />)); });
    expect(fetchWithAuth).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain(koMessages.cage.gateActivityActionAdsSpendRefreshRequested);
  });
});

// story #4136(FE)·#4135(BE, 미르코) — 게이트 상세 «제작 산출물» 칸. 라이브 실측(2호 게이트
// 1, PO 세션, 2026-09-22 00:40Z)에서 지정 결재자가 아니면 이 칸에 안내 문장 한 줄만
// 보이고 linked_evidence[]/draft_doc_reference_token이 있어도 카드 어디에도 링크가 안
// 보였다 — canAct/needsAction과 무관하게 항상 렌더되는지, 실 API 응답 shape(id·kind·
// reference_token)로 실제 DOM에 칩이 나타나는지를 마운트로 검증한다.
describe('GateLinkedEvidenceSection — 제작 산출물 칸(story #4136 AC1~3)', () => {
  it('⭐linked_evidence[] 항목이 클릭 가능한 칩으로 실제 DOM에 나타난다(있음 케이스)', async () => {
    const gate = realApiShapedGate({
      linked_evidence: [
        { id: 'ev-1', kind: 'concept_brief', ref: 'concept-brief-ref-1', reference_token: '[컨셉 브리프](entity:doc:33333333-3333-3333-3333-333333333333)' },
        { id: 'ev-2', kind: 'storyboard', ref: 'storyboard-ref-2', reference_token: '[컨셉 보드](entity:artifact:44444444-4444-4444-4444-444444444444)' },
      ],
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateLinkedEvidenceSection gate={gate} />)); });

    expect(container.textContent).toContain(koMessages.cage.gateLinkedEvidenceSectionTitle);
    expect(container.textContent).toContain('컨셉 브리프');
    expect(container.textContent).toContain('컨셉 보드');
    expect(container.textContent).not.toContain(koMessages.cage.gateLinkedEvidenceEmpty);
    expect(container.querySelectorAll('[role="button"], a, button').length).toBeGreaterThan(0);
  });

  it('draft_doc_reference_token만 있어도(linked_evidence[] 미착지, #4135 前 상태) 칩으로 나타난다', async () => {
    const gate = realApiShapedGate({
      neutral_facts: { draft_doc_reference_token: '[2호 시트](entity:doc:55555555-5555-5555-5555-555555555555)' },
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateLinkedEvidenceSection gate={gate} />)); });

    expect(container.textContent).toContain('2호 시트');
    expect(container.textContent).not.toContain(koMessages.cage.gateLinkedEvidenceEmpty);
  });

  it('linked_evidence[]와 draft_doc_reference_token이 같은 doc을 가리키면 중복 칩을 안 낸다', async () => {
    const gate = realApiShapedGate({
      linked_evidence: [
        { id: 'ev-1', kind: 'concept_brief', ref: 'concept-brief-ref-1', reference_token: '[2호 시트](entity:doc:55555555-5555-5555-5555-555555555555)' },
      ],
      neutral_facts: { draft_doc_reference_token: '[2호 시트](entity:doc:55555555-5555-5555-5555-555555555555)' },
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateLinkedEvidenceSection gate={gate} />)); });

    const chipCount = container.querySelectorAll('[role="button"], a, button').length;
    expect(chipCount).toBe(1);
  });

  // 미르코군 1:1 정정(2026-09-22 01:14Z) — reference_token은 nullable. evidence는 있는데
  // doc/artifact로 못 풀리면(payload 형식 불일치 등) null이지만 항목 자체는 남는다("확定
  // 대상은 맞는데 실물을 아직 못 찾음"이라는 정직한 신호 — 조용히 빼면 "그 산출물이 아예
  // 없다"로 오독). FE는 그 항목을 클릭 불가한 kind 배지로 보여준다(EntityChip 아님 — 진짜로
  // 갈 곳이 없다).
  // CHANGES-2(유나 design-pass, 2026-09-22 01:56Z) — raw snake_case enum이 고객 대면 배지에
  // 그대로 새던 결함(issuecomment-5770100618). kind→라벨 t() 맵으로 한글화하고, raw enum
  // 문자열이 DOM에 안 나타나는지까지 pin(양성대조).
  it('⭐reference_token이 null인 항목은 클릭 불가한 kind **라벨**(한글, raw enum 아님)로 나타나고, 없음 문구도 안 뜬다', async () => {
    const gate = realApiShapedGate({
      linked_evidence: [
        { id: 'ev-1', kind: 'verification_sheet', ref: 'vs-ref-1', reference_token: null },
      ],
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateLinkedEvidenceSection gate={gate} />)); });

    expect(container.textContent).toContain('검증 시트');
    expect(container.textContent).not.toContain('verification_sheet');
    expect(container.textContent).not.toContain(koMessages.cage.gateLinkedEvidenceEmpty);
    // 클릭 가능한 요소(EntityChip)가 아니라 순수 배지여야 한다 — 갈 곳이 없다.
    expect(container.querySelectorAll('[role="button"], a, button').length).toBe(0);
  });

  it('resolved 항목과 unresolved(null) 항목이 섞여 있으면 둘 다 같이 나타난다(unresolved도 한글 라벨)', async () => {
    const gate = realApiShapedGate({
      linked_evidence: [
        { id: 'ev-1', kind: 'concept_brief', ref: 'ref-1', reference_token: '[컨셉 브리프](entity:doc:33333333-3333-3333-3333-333333333333)' },
        { id: 'ev-2', kind: 'animatic', ref: 'ref-2', reference_token: null },
      ],
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateLinkedEvidenceSection gate={gate} />)); });

    expect(container.textContent).toContain('컨셉 브리프');
    expect(container.textContent).toContain('애니매틱');
    expect(container.textContent).not.toContain('animatic');
    expect(container.querySelectorAll('[role="button"], a, button').length).toBe(1);
  });

  it('미지의 kind(5종 밖)는 raw를 안 내고 중립 «산출물»로 폴백한다(enum이 UI에 안 닿는다)', async () => {
    const gate = realApiShapedGate({
      linked_evidence: [
        { id: 'ev-1', kind: 'some_future_kind_not_yet_known', ref: 'ref-1', reference_token: null },
      ],
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateLinkedEvidenceSection gate={gate} />)); });

    expect(container.textContent).toContain(koMessages.cage.gateLinkedEvidenceKindUnknown);
    expect(container.textContent).not.toContain('some_future_kind_not_yet_known');
  });

  // story #4136 CHANGES-1(페드루 PO 지적, 2026-09-22 01:41Z) — "없음"(BE가 [] 로 명시 답)과
  // "모름"(BE가 필드 자체를 아직 안 보냄, #4135 미배포)을 가른다. 라이브 2호 게이트 1처럼
  // evidence·doc·artifact가 실재하는데 "없어요"라고 말하면 거짓이 된다 — beAnswered=true일
  // 때만(BE가 [] 든 항목이든 답을 한 때만) 그 claim을 한다.
  it('⭐linked_evidence가 BE 응답에서 명시 []면(BE가 «답을 함») «이 게이트에 등록된 산출물이 없어요»가 나타난다(없음)', async () => {
    const gate = realApiShapedGate({ linked_evidence: [], neutral_facts: null });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateLinkedEvidenceSection gate={gate} />)); });

    expect(container.textContent).toContain(koMessages.cage.gateLinkedEvidenceEmpty);
    expect(container.querySelectorAll('[role="button"], a, button').length).toBe(0);
  });

  it('⭐linked_evidence 필드 자체가 undefined(구버전 응답, #4135 착지 前)면 «없어요» 문구 없이 섹션 자체가 안 그려진다(모름 ≠ 없음, 거짓 참조 금지)', async () => {
    const gate = realApiShapedGate({ linked_evidence: undefined, neutral_facts: null });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateLinkedEvidenceSection gate={gate} />)); });

    expect(container.textContent).not.toContain(koMessages.cage.gateLinkedEvidenceEmpty);
    expect(container.textContent).not.toContain(koMessages.cage.gateLinkedEvidenceSectionTitle);
    expect(container.textContent).toBe('');
  });

  it('linked_evidence가 undefined여도 draft_doc_reference_token이 있으면(우리가 아는 것만) 섹션이 그 칩으로 나타난다', async () => {
    const gate = realApiShapedGate({
      linked_evidence: undefined,
      neutral_facts: { draft_doc_reference_token: '[2호 시트](entity:doc:66666666-6666-6666-6666-666666666666)' },
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateLinkedEvidenceSection gate={gate} />)); });

    expect(container.textContent).toContain(koMessages.cage.gateLinkedEvidenceSectionTitle);
    expect(container.textContent).toContain('2호 시트');
    expect(container.textContent).not.toContain(koMessages.cage.gateLinkedEvidenceEmpty);
  });
});

// story #4138(페드루 PO, 2호 게이트 3(generation_budget) 실측 2026-09-22 01:14Z) — «예상
// 비용»이 통화·천 단위·소수(minor 단위) 표기 0으로 «4000» 그대로 찍혔다. KRW/USD는 기존
// formatMinorCurrency(§3500 SSOT) 그대로(발명 0) · currency 미기재(BE structure_passed
// 발행 페이로드 실측처럼)면 formatCount(§3808 자매 함수)로 천 단위 구분만 하고 «통화
// 미확인»으로 거짓 단위를 안 낸다.
describe('generation_budget «예상 비용» 통화·단위 표기(story #4138 AC1·AC3)', () => {
  it('⭐currency=KRW면 기존 금액 관례(4,000원)로 렌더되고 «통화 미확인»은 안 뜬다', async () => {
    const gate = realApiShapedGate({
      gate_type: 'generation_budget',
      sealed_estimated_cost_minor: 4000,
      neutral_facts: { currency: 'KRW' },
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).toContain('4,000원');
    expect(container.textContent).not.toContain(koMessages.cage.generationBudgetSealedCostCurrencyUnknown);
  });

  it('⭐currency=USD면 minor/100로 소수 2자리(40.00)로 렌더된다', async () => {
    const gate = realApiShapedGate({
      gate_type: 'generation_budget',
      sealed_estimated_cost_minor: 4000,
      neutral_facts: { currency: 'USD' },
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).toContain('$40.00');
    expect(container.textContent).not.toContain(koMessages.cage.generationBudgetSealedCostCurrencyUnknown);
  });

  it('⭐currency 키 자체가 없으면(2호 게이트 3 실측 재현) 천 단위 구분(4,000)만 하고 «통화 미확인»을 명시한다(거짓 단위 0)', async () => {
    const gate = realApiShapedGate({
      gate_type: 'generation_budget',
      sealed_estimated_cost_minor: 4000,
      neutral_facts: { stage: 'structure_passed' },
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).toContain('4,000');
    expect(container.textContent).not.toContain('4000');
    expect(container.textContent).toContain(koMessages.cage.generationBudgetSealedCostCurrencyUnknown);
  });

  it('sealed_estimated_cost_minor가 null(미봉인)이면 «예상 비용» 줄 자체가 안 뜬다(회귀 0 — 이 카드가 안 건드린 조건)', async () => {
    const gate = realApiShapedGate({
      gate_type: 'generation_budget',
      sealed_estimated_cost_minor: null,
      neutral_facts: { currency: 'KRW' },
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).not.toContain(koMessages.cage.generationBudgetSealedCostLabel);
  });
});

// story #4085 AC4-B(3호 라이브 실측 2026-09-22, 페드루 PO 처방) — «예상 비용»까지는
// 통화가 뜨는데(#4138) org 예산 한도·사용·남음이 카드 어디에도 안 그려짐(apps/web grep
// 0)이 실측됐다. neutral_facts의 budget_limit_minor/budget_spent_minor/budget_
// remaining_minor 셋이 다 있을 때만 한 줄 추가(BE recipe_gate_hooks.py가 같은
// if-블록에서 currency와 함께 싣는다 — 존재 보증 동일).
describe('generation_budget 한도·사용·남음 한 줄(story #4085 AC4-B)', () => {
  it('⭐budget_limit_minor·budget_spent_minor·budget_remaining_minor 셋이 다 있으면 한 줄로 렌더된다', async () => {
    const gate = realApiShapedGate({
      gate_type: 'generation_budget',
      sealed_estimated_cost_minor: 500,
      neutral_facts: {
        currency: 'KRW',
        budget_limit_minor: 50000,
        budget_spent_minor: 11121,
        budget_remaining_minor: 38879,
      },
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).toContain('한도 50,000원');
    expect(container.textContent).toContain('사용 11,121원');
    expect(container.textContent).toContain('남음 38,879원');
  });

  it('셋 중 하나라도 없으면(org 예산 규칙 미등록 등) 이 줄이 안 뜨고 기존 «예상 비용»/«통화 미확인» 표기는 무변이다', async () => {
    const gate = realApiShapedGate({
      gate_type: 'generation_budget',
      sealed_estimated_cost_minor: 4000,
      neutral_facts: { stage: 'structure_passed' },
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateEvidence gate={gate} />)); });

    expect(container.textContent).not.toContain('한도');
    expect(container.textContent).not.toContain('남음');
    expect(container.textContent).toContain(koMessages.cage.generationBudgetSealedCostCurrencyUnknown);
  });
});

// story #4485 — a row the server itself wrote (actor_type platform, no actor_id · approval_card_delivery_failed) is named
// «시스템» in the actor's place, not «알 수 없음»; the actions AC0 found unnamed show their words, not the raw key.
describe('[SID:4485] GateActivityHistory — the server as actor · the actions that showed raw', () => {
  afterEach(() => {
    vi.mocked(fetchWithAuth).mockReset();
  });

  it('platform row → «시스템» · delegated/tossed/discussion/delivery-failed/held/resumed → their words', async () => {
    const row = (id: string, action: string, actor: Partial<{ actor_id: string | null; actor_name: string | null; actor_type: string }>) => ({
      id, action, actor_id: null, actor_name: null, context: {}, created_at: '2026-10-02T02:30:00Z', ...actor,
    });
    vi.mocked(fetchWithAuth).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve([
        row('l1', 'approval_card_delivery_failed', { actor_type: 'platform' }),
        row('l2', 'gate_delegated', { actor_id: 'm-1', actor_name: 'PO', actor_type: 'human' }),
        row('l3', 'gate_tossed', { actor_id: 'm-1', actor_name: 'PO', actor_type: 'human' }),
        row('l4', 'gate_discussion_requested', { actor_id: 'm-1', actor_name: 'PO', actor_type: 'human' }),
        row('l5', 'gate_held', { actor_id: 'm-1', actor_name: 'PO', actor_type: 'human' }),
        row('l6', 'gate_pending', { actor_id: 'm-1', actor_name: 'PO', actor_type: 'human' }),
      ]),
    } as Response);

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateActivityHistory gateId="gate-1" />)); });

    const text = container.textContent ?? '';
    expect(text).toContain(`${koMessages.cage.gateActivityActorSystem} · ${koMessages.cage.gateActivityActionApprovalCardDeliveryFailed}`);
    expect(text).not.toContain(koMessages.cage.gateActivityActorFallback);
    for (const key of ['gateActivityActionDelegated', 'gateActivityActionTossed', 'gateActivityActionDiscussionRequested', 'gateActivityActionHeld', 'gateActivityActionResumed'] as const) {
      expect(text).toContain(koMessages.cage[key]);
    }
    for (const raw of ['approval_card_delivery_failed', 'gate_delegated', 'gate_tossed', 'gate_discussion_requested', 'gate_held', 'gate_pending']) {
      expect(text).not.toContain(raw);
    }
  });

  it('an older server without actor_type: no name → still «알 수 없음» (nothing invented)', async () => {
    vi.mocked(fetchWithAuth).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve([{ id: 'l1', action: 'gate_approved', actor_id: null, actor_name: null, context: {}, created_at: '2026-10-02T02:30:00Z' }]),
    } as Response);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(wrap(<GateActivityHistory gateId="gate-1" />)); });
    expect(container.textContent).toContain(koMessages.cage.gateActivityActorFallback);
  });
});
