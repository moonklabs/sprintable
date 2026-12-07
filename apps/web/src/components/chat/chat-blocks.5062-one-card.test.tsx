// @vitest-environment jsdom
//
// story 5062 (follow-up, codex 11-30) — the one card of a message: the head wherever the agent put it · a message that cannot be answered draws no empty card and keeps its foot · an open decision wears the needs-hand bar WITH its word ·
// the question is one heading level under the card's head.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import { ChatBlocks } from './blocks/chat-blocks';
import { parseBlocks } from './blocks/parse-blocks';

vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => ({ projectId: 'proj-1', currentTeamMemberId: 'm-1', currentMemberType: 'human', role: 'member', projectMemberships: [] }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement; let root: Root;
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); });

const CHOICES = { type: 'choices', question: '어느 길로 갈까요?', options: [{ value: 'a', label: 'A안' }, { value: 'b', label: 'B안' }] };
const ANSWERED = { '1': { value: 'a', label: 'A안', by: { id: 'u', name: '수민' }, at: '2026-11-30T10:00:00+00:00' } };
async function render(raw: unknown[], props: { address?: boolean; answers?: Record<string, unknown> | null } = {}) {
  const blocks = parseBlocks(raw)!;
  await act(async () => {
    root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><ChatBlocks blocks={blocks} conversationId={props.address === false ? undefined : 'c1'} messageId={props.address === false ? undefined : 'm1'} answers={(props.answers ?? null) as never} /></NextIntlClientProvider>);
  });
}
const cards = () => container.querySelectorAll('[data-block-card]');

describe('ChatBlocks — one card per message', () => {
  it('⭐ the first header is the card\'s head wherever the agent put it (a header after the question is not dropped)', async () => {
    await render([CHOICES, { type: 'header', text: '결정 필요' }, { type: 'text', text: '배경 설명' }]);
    expect(cards()).toHaveLength(1);
    expect(cards()[0]!.querySelector('header')?.textContent).toContain('결정 필요');
    expect(container.textContent).toContain('배경 설명');
    expect(container.querySelectorAll('[data-block="choices"]')).toHaveLength(1);
  });

  it('⭐ a message with nothing to answer to draws NO empty card, and a trailing context line is still the foot', async () => {
    await render([CHOICES], { address: false });
    expect(cards()).toHaveLength(0);
    await render([{ type: 'header', text: '머리' }, { type: 'context', text: '작은 줄' }, CHOICES], { address: false });
    expect(cards()).toHaveLength(1);
    expect(cards()[0]!.querySelector('footer')?.textContent).toContain('작은 줄');
    expect(container.querySelectorAll('[data-block="choices"]')).toHaveLength(0);
  });

  it('⭐ an OPEN decision says «결정이 필요해요» ONCE, as a chip in the head (no bar down the card\'s side); once answered the card is plain', async () => {
    await render([{ type: 'header', text: '머리' }, CHOICES]);
    const chips = cards()[0]!.querySelectorAll('[data-needs-hand="true"]');
    expect(chips).toHaveLength(1);
    expect(chips[0]!.textContent).toBe('결정이 필요해요');
    expect(chips[0]!.closest('header')).not.toBeNull();
    expect(cards()[0]!.className).not.toMatch(/border-l-/);
    expect(cards()[0]!.textContent!.split('결정이 필요해요').length - 1).toBe(1);
    await render([{ type: 'header', text: '머리' }, CHOICES], { answers: ANSWERED });
    expect(cards()[0]!.querySelector('[data-needs-hand="true"]')).toBeNull();
  });

  it('the question is one heading level under the card\'s head (h3 → h4)', async () => {
    await render([{ type: 'header', text: '머리' }, CHOICES]);
    expect(cards()[0]!.querySelector('header h3')).not.toBeNull();
    expect(cards()[0]!.querySelector('[data-block="choices"] h4')?.textContent).toBe('어느 길로 갈까요?');
    expect(cards()[0]!.querySelectorAll('h3')).toHaveLength(1);
  });
});
