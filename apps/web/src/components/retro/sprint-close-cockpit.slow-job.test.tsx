// @vitest-environment jsdom
//
// story #4336 PR2 ②(PO 05:22Z · 유나) — 회고 종합은 이제 작업이라 오래 걸릴 수 있다. 10초 넘게 기다리면 로딩 아래 «창을 닫아도 계속 처리돼요» ·
// 10초 전엔 없음 · 끝나면(성공 · 실패) 줄째 사라짐.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import { SprintCloseCockpit } from './sprint-close-cockpit';
import { SLOW_JOB_NOTICE_MS } from '@/lib/background-job';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => ({ currentMemberType: 'human' }) }));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { act(() => { root.unmount(); }); container.remove(); vi.useRealTimers(); });

function mount(onGenerateSynthesis: () => Promise<boolean | 'AI_NOT_CONNECTED'>) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(
      <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
        <SprintCloseCockpit hypotheses={[]} synthesis={null} nextHypotheses={[]} onGenerateSynthesis={onGenerateSynthesis} onAdoptRecommendation={async () => false} />
      </NextIntlClientProvider>,
    );
  });
}

describe('SprintCloseCockpit — 종합 작업 대기 줄(#4336 PR2 ②)', () => {
  it('⭐10초 전엔 없음 · 넘으면 «창을 닫아도 계속 처리돼요» · 끝나면 사라짐(실패면 실패 문장)', async () => {
    let finish: (ok: boolean) => void = () => {};
    mount(() => new Promise<boolean>((resolve) => { finish = resolve; }));
    const cta = [...container.querySelectorAll('button')].find((b) => b.textContent === '종합 생성');
    await act(async () => { cta!.click(); });

    await act(async () => { vi.advanceTimersByTime(SLOW_JOB_NOTICE_MS - 1); });
    expect(container.textContent).not.toContain('창을 닫아도 계속 처리돼요');
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(container.textContent).toContain('창을 닫아도 계속 처리돼요');
    expect([...container.querySelectorAll('p')].find((p) => p.textContent?.includes('창을 닫아도'))?.classList.contains('break-keep')).toBe(true);

    await act(async () => { finish(false); });
    expect(container.textContent).not.toContain('창을 닫아도 계속 처리돼요');
    expect(container.textContent).toContain('종합 생성에 실패했어요');
  });

  it('⭐story 5164 — 이 서버에 AI가 없으면 «이 서버에는 AI가 연결되어 있지 않아요» 한 문장 · 실패 문장(다시 시도해 주세요)은 안 뜸', async () => {
    mount(async () => 'AI_NOT_CONNECTED');
    const cta = [...container.querySelectorAll('button')].find((b) => b.textContent === '종합 생성');
    await act(async () => { cta!.click(); });
    expect(container.querySelector('[data-testid="synthesis-ai-not-connected"]')?.textContent).toBe('이 서버에는 AI가 연결되어 있지 않아요');
    expect(container.textContent).not.toContain('종합 생성에 실패했어요');
    expect(container.textContent).not.toContain('다시 시도');
  });

  it('story 5164 — AI는 있는데 실패(false)면 예전 그대로 실패 문장 · «AI 없음» 문장은 안 뜸', async () => {
    mount(async () => false);
    const cta = [...container.querySelectorAll('button')].find((b) => b.textContent === '종합 생성');
    await act(async () => { cta!.click(); });
    expect(container.textContent).toContain('종합 생성에 실패했어요');
    expect(container.querySelector('[data-testid="synthesis-ai-not-connected"]')).toBeNull();
  });

  it('story 5164 — 이미 종합이 있는 채로 다시 만들기를 눌러 «AI 없음»이면 그 한 문장이 종합 위에 뜬다(가려지지 않음)', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(
        <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
          <SprintCloseCockpit
            hypotheses={[]} nextHypotheses={[]} onAdoptRecommendation={async () => false}
            synthesis={{ learned: [{ text: '배운 것 하나', source: '가설 1' }], generated_at: '2026-12-08T00:00:00Z', source: 'ai_draft' }}
            onGenerateSynthesis={async () => 'AI_NOT_CONNECTED'}
          />
        </NextIntlClientProvider>,
      );
    });
    expect(container.textContent).toContain('배운 것 하나');
    const again = [...container.querySelectorAll('button')].find((b) => b.textContent === '다시 생성');
    expect(again).toBeTruthy();
    await act(async () => { again!.click(); });
    expect(container.querySelector('[data-testid="synthesis-ai-not-connected"]')?.textContent).toBe('이 서버에는 AI가 연결되어 있지 않아요');
    expect(container.textContent).toContain('배운 것 하나');
  });
});
