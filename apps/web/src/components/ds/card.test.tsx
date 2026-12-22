// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Card, CardInset } from './card';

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
const card = () => container.querySelector('[data-slot="ds-card"]') as HTMLElement;

describe('ds Card', () => {
  it('기본: 올린 면 + 헤어라인 + 모서리 8(`rounded-ds-control`) · 그림자 없음', async () => {
    await act(async () => { root.render(<Card>내용</Card>); });
    expect(card().className).toContain('bg-ds-surface');
    expect(card().className).toContain('border-ds-line');
    expect(card().className).toContain('rounded-ds-control');
    expect(card().className).not.toContain('shadow');
  });

  it('⭐카드 옆줄(왼쪽 막대)이 없다 — 확인 필요는 머리의 칩이 말한다(5158)', async () => {
    await act(async () => { root.render(<Card>내용</Card>); });
    expect(card().className).not.toContain('border-l-4');
    expect(card().className).not.toMatch(/border-l-ds-/);
    expect(card().getAttribute('data-tone')).toBeNull();
  });

  it('선택: action 윤곽 + aria-current', async () => {
    await act(async () => { root.render(<Card selected>내용</Card>); });
    expect(card().className).toContain('ring-ds-action');
    expect(card().getAttribute('aria-current')).toBe('true');
  });

  it('CardInset은 한 단계 내린 면 + 고정폭', async () => {
    await act(async () => { root.render(<CardInset>파일 4</CardInset>); });
    const i = container.querySelector('[data-slot="ds-card-inset"]')!;
    expect(i.className).toContain('bg-ds-surface-sunk');
    expect(i.className).toContain('font-mono');
  });

  it('선택한 카드는 옆줄 없이 선택 윤곽만 가진다', async () => {
    await act(async () => { root.render(<Card selected>내용</Card>); });
    expect(card().className).not.toContain('border-l-4');
    expect(card().className).toContain('ring-ds-action');
    expect(card().getAttribute('aria-current')).toBe('true');
  });
});
