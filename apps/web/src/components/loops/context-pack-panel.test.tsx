// @vitest-environment jsdom
//
// story #4336 PR2 ②(PO 04:32Z) — 컨텍스트 팩 캐시 미스면 BE가 202 + 작업(loop_context_pack). 패널은 스켈레톤을 두고 작업을 기다리고
// (10초 넘으면 «창을 닫아도 계속 처리돼요»), 끝나면 작업 result.pack을 예전 200 응답과 똑같이 그린다. 캐시 적중(200)은 예전 그대로.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import { ContextPackPanel } from './context-pack-panel';
import { SLOW_JOB_NOTICE_MS } from '@/lib/background-job';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { fetchWithAuthMock, waitForBackgroundJobMock } = vi.hoisted(() => ({ fetchWithAuthMock: vi.fn(), waitForBackgroundJobMock: vi.fn() }));
vi.mock('@/lib/db/client', () => ({ fetchWithAuth: (...args: unknown[]) => fetchWithAuthMock(...args) }));
vi.mock('@/lib/background-job', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  waitForBackgroundJob: (...args: unknown[]) => waitForBackgroundJobMock(...args),
}));
vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => ({ orgId: 'org-1' }) }));

const PACK = {
  items: [{ entity_type: 'hypothesis', entity_id: 'h-1', similarity: 0.9, goal: '예전 가설', decision: null, outcome: null, href: null }],
  embed_available: true, synthesis: '배운 것 요약', synthesis_confidence: 'high', recommendation: null, recommendation_confidence: null, evidence_count: 1,
};
const QUEUED = { id: 'job-1', kind: 'loop_context_pack', status: 'pending', result: null, error: null };

let container: HTMLDivElement;
let root: Root;

function mount() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(
      <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
        <ContextPackPanel loopId="loop-1" />
      </NextIntlClientProvider>,
    );
  });
}

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
const respond = (body: unknown, status = 200) => fetchWithAuthMock.mockResolvedValue(new Response(JSON.stringify(body), { status }));

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); fetchWithAuthMock.mockReset(); waitForBackgroundJobMock.mockReset(); });
afterEach(() => { act(() => { root.unmount(); }); container.remove(); vi.useRealTimers(); });

describe('ContextPackPanel — 캐시 미스 작업(#4336 PR2 ②)', () => {
  it('캐시 적중(200)은 예전 그대로 곧바로 그린다 · 작업을 기다리지 않는다', async () => {
    respond(PACK);
    mount();
    await flush();
    expect(container.textContent).toContain('배운 것 요약');
    expect(waitForBackgroundJobMock).not.toHaveBeenCalled();
  });

  it('⭐202 + 작업 → 스켈레톤 · 10초 전엔 없고 넘으면 «창을 닫아도 계속 처리돼요» → 작업이 끝나면 result.pack을 그린다', async () => {
    let release: (job: unknown) => void = () => {};
    waitForBackgroundJobMock.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    respond(QUEUED, 202);
    mount();
    await flush();
    expect(waitForBackgroundJobMock.mock.calls[0].slice(0, 2)).toEqual(['org-1', 'job-1']);
    expect(container.textContent).not.toContain('창을 닫아도 계속 처리돼요');
    await act(async () => { vi.advanceTimersByTime(SLOW_JOB_NOTICE_MS); });
    expect(container.textContent).toContain('창을 닫아도 계속 처리돼요');
    // 유나 CHANGES(PR 4780) — 느림 줄 · 부제가 360에서 낱말 가운데서 끊기지 않게.
    const ps = [...container.querySelectorAll('p')];
    expect(ps.find((p) => p.textContent?.includes('창을 닫아도'))?.classList.contains('break-keep')).toBe(true);
    expect(ps.find((p) => p.textContent === koMessages.loops.contextPackSubtitle)?.classList.contains('break-keep')).toBe(true);

    await act(async () => { release({ ...QUEUED, status: 'completed', result: { pack: PACK } }); });
    await flush();
    expect(container.textContent).toContain('배운 것 요약');
    expect(container.textContent).not.toContain('창을 닫아도 계속 처리돼요');
  });

  it('⭐사용자가 접어 둔 뒤 다시 불러오면(다른 실행으로) 불러오는 동안은 열려 스켈레톤이 보이고, 끝나면 접어 둔 뜻이 돌아온다', async () => {
    respond(PACK);
    mount();
    await flush();
    const pack = () => container.querySelector('[data-slot="context-pack"]')!;
    expect(pack().getAttribute('data-collapsed')).toBe('false');
    await act(async () => { (pack().querySelector('button[aria-expanded]') as HTMLButtonElement).click(); });
    expect(pack().getAttribute('data-collapsed')).toBe('true');
    fetchWithAuthMock.mockReturnValue(new Promise(() => {})); // 다음 불러오기는 끝나지 않는다
    act(() => {
      root.render(
        <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
          <ContextPackPanel loopId="loop-2" />
        </NextIntlClientProvider>,
      );
    });
    await flush();
    expect(pack().getAttribute('data-collapsed')).toBe('false');
    expect(pack().querySelector('[data-slot="ds-skeleton"]')).not.toBeNull();
  });

  it('작업이 실패로 끝나면 «지금은 이력 조회를 건너뛰었어요»(예전 오류 응답과 같은 자리)', async () => {
    waitForBackgroundJobMock.mockResolvedValue({ ...QUEUED, status: 'failed', error: { status_code: 404, detail: 'Loop not found' } });
    respond(QUEUED, 202);
    mount();
    await flush();
    await flush();
    expect(container.textContent).toContain('지금은 이력 조회를 건너뛰었어요');
  });

  it('⭐story 5164 — 서버가 «AI 없음»(ai_connected=false)이면 «이 서버에는 AI가 연결되어 있지 않아요» · «지금은 이력 조회를 건너뛰었어요»는 안 뜸', async () => {
    respond({ items: [], embed_available: false, ai_connected: false, synthesis: null, recommendation: null });
    mount();
    await flush();
    expect(container.querySelector('[data-testid="context-pack-summary"]')?.textContent).toBe('이 서버에는 AI가 연결되어 있지 않아요');
    expect(container.textContent).not.toContain('지금은 이력 조회를 건너뛰었어요');
  });

  it('story 5164 — AI는 연결됐는데 임베딩이 안 나온 경우(ai_connected=true · embed_available=false)는 예전 «일시 생략» 문장', async () => {
    respond({ items: [], embed_available: false, ai_connected: true, synthesis: null, recommendation: null });
    mount();
    await flush();
    expect(container.textContent).toContain('지금은 이력 조회를 건너뛰었어요');
    expect(container.textContent).not.toContain('이 서버에는 AI가 연결되어 있지 않아요');
  });

  it('story 5164 — 처음엔 «AI 없음»이었다가 다른 이유로 이번 조회가 실패하면 옛 «AI 없음»이 아니라 «이력 조회 생략» 문장', async () => {
    respond({ items: [], embed_available: false, ai_connected: false, synthesis: null, recommendation: null });
    mount();
    await flush();
    expect(container.textContent).toContain('이 서버에는 AI가 연결되어 있지 않아요');
    // the same panel loads again for another loop and that load fails (a 500): the old answer must not speak for it
    fetchWithAuthMock.mockResolvedValue(new Response('{}', { status: 500 }));
    await act(async () => {
      root.render(
        <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
          <ContextPackPanel loopId="loop-2" />
        </NextIntlClientProvider>,
      );
    });
    await flush();
    expect(container.textContent).not.toContain('이 서버에는 AI가 연결되어 있지 않아요');
    expect(container.textContent).toContain('지금은 이력 조회를 건너뛰었어요');
  });
});
