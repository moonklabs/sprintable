// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { AgentTag, Chip, Tag } from './chip';
import koMessages from '../../../messages/ko.json';

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
});
const chip = () => container.querySelector('[data-slot="ds-chip"]') as HTMLElement;

describe('ds Chip', () => {
  it('뜻마다 다른 색: 확인 필요 · 끝남 · 실패 · AI 표시 · 선택', async () => {
    const want: Record<string, string> = {
      'needs-hand': 'text-ds-needs-hand', done: 'text-ds-done', failed: 'text-ds-failed', info: 'text-ds-info', action: 'text-ds-action-text', neutral: 'text-ds-ink-2',
    };
    for (const [tone, cls] of Object.entries(want)) {
      await act(async () => { root.render(<Chip tone={tone as never}>상태</Chip>); });
      expect(chip().className, tone).toContain(cls);
    }
  });

  it('⭐경계는 항상 중립 line — 뜻 색은 글과 옅은 바탕에만(색만으로 뜻을 싣지 않는다)', async () => {
    await act(async () => { root.render(<Chip tone="failed">실패</Chip>); });
    expect(chip().className).toContain('border-ds-line');
    expect(chip().className).not.toContain('border-ds-failed');
    expect(chip().className).toContain('bg-ds-failed-soft');
  });

  it('⭐작은 크기 sm = 높이 20 · 좌우 8 — 기본은 여전히 md(28 · 12)이고, sm만 tag-sm을 읽는다 · 얼굴(경계 · 뜻 색)은 같다(story 5186)', async () => {
    await act(async () => { root.render(<Chip size="sm">원격</Chip>); });
    expect(chip().className).toContain('h-ds-tag-sm');
    expect(chip().className).toMatch(/(^|\s)px-2(\s|$)/);
    expect(chip().className).not.toMatch(/(^|\s)h-ds-tag(\s|$)/);
    expect(chip().className).not.toMatch(/(^|\s)px-3(\s|$)/);
    expect(chip().className).toContain('border-ds-line');
    await act(async () => { root.render(<Chip size="sm" tone="done" dot>끝남</Chip>); });
    expect(chip().className).toContain('text-ds-done');
    expect(chip().className).toContain('h-ds-tag-sm');
    await act(async () => { root.render(<Chip size="md">보통</Chip>); });
    expect(chip().className).toMatch(/(^|\s)h-ds-tag(\s|$)/);
    await act(async () => { root.render(<Chip>기본</Chip>); });
    expect(chip().className).toMatch(/(^|\s)h-ds-tag(\s|$)/);
    expect(chip().className).toMatch(/(^|\s)px-3(\s|$)/);
    expect(chip().className).not.toContain('h-ds-tag-sm'); // (the default is still the 28 one)
  });

  it('점은 장식(aria-hidden) · 뜻 색의 점', async () => {
    await act(async () => { root.render(<Chip tone="done" dot>끝남</Chip>); });
    const dot = chip().querySelector('[data-chip-dot]')!;
    expect(dot.getAttribute('aria-hidden')).toBe('true');
    expect(dot.className).toContain('bg-ds-done');
    expect(chip().textContent).toBe('끝남');
  });

  it('아이콘 칩(확인 필요 touch_app)', async () => {
    await act(async () => { root.render(<Chip tone="needs-hand" icon="touch_app">결재 대기</Chip>); });
    expect(chip().querySelector('[data-icon="touch_app"]')).not.toBeNull();
  });

  it('⭐4928 칩 글은 본문 글꼴이 기본 — 한국어 낱말 사이가 고정폭 칸으로 벌어지지 않는다 · 숫자 칸 맞춤은 tabular-nums', async () => {
    await act(async () => { root.render(<Chip tone="needs-hand">서명 대기</Chip>); });
    expect(chip().className).toContain('font-sans');
    expect(chip().className).not.toContain('font-mono');
    expect(chip().className).toContain('tabular-nums');
  });

  it('⭐4928 칩 전체가 데이터면 mono를 명시한다(영문 키 · 모델 이름) — 다른 모양은 그대로', async () => {
    await act(async () => { root.render(<Chip mono tone="info">claude-haiku-5-5</Chip>); });
    expect(chip().className).toContain('font-mono');
    expect(chip().className).not.toContain('font-sans');
    expect(chip().className).toContain('text-ds-info');
  });

  it('Tag는 중립 고정폭 · AgentTag는 현행 chats.agent 낱말(ko 에이전트)', async () => {
    await act(async () => { root.render(<Tag>AI</Tag>); });
    expect(container.querySelector('[data-slot="ds-tag"]')!.className).toContain('bg-ds-surface-high');
    await act(async () => {
      root.render(
        <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
          <AgentTag />
        </NextIntlClientProvider>,
      );
    });
    expect(container.querySelector('[data-slot="ds-agent-tag"]')!.textContent).toBe('에이전트');
  });

  it('⭐앞 표시는 점 또는 아이콘 하나 — dot이 있으면 아이콘은 그리지 않는다', async () => {
    await act(async () => { root.render(<Chip tone="needs-hand" icon="touch_app">확인 필요</Chip>); });
    expect(chip().querySelector('[data-icon="touch_app"]')).not.toBeNull();
    expect(chip().querySelector('[data-chip-dot]')).toBeNull();
    await act(async () => { root.render(<Chip tone="done" dot>끝남</Chip>); });
    expect(chip().querySelector('[data-icon]')).toBeNull();
    // 타입이 막는 조합 — 런타임에서도 점만 그린다.
    const both = { dot: true, icon: 'touch_app' } as Record<string, unknown>;
    await act(async () => { root.render(<Chip tone="done" {...both}>둘 다</Chip>); });
    expect(chip().querySelector('[data-icon]')).toBeNull();
  });
});
