// @vitest-environment jsdom
//
// story 5062 (K2) AC4 — a decision request's OPTIONS are buttons for the person who may decide: one press approves the request WITH that option (the server checks it against the request's stored options and the
// agent then reads «○○님의 선택: …», not «승인»). Everyone else — and everyone after it is decided — sees the options as the list they always were, the chosen one marked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import { ApprovalRequestCard } from './approval-request-card';
import type { GateItem } from '@/components/kanban/types';

vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => ({ currentTeamMemberId: 'member-1' }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/components/realtime-provider', () => ({ useSseMultiplexerContext: () => ({ subscribe: () => () => {} }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.unstubAllGlobals(); });

const FACTS = { question: '어느 쪽으로 갈까요?', options: ['즉시 전환', '1주 더 관찰', '중단'], assumption: '즉시 전환', requested_by_member_id: 'member-7' };
function gate(o: Partial<GateItem> = {}): GateItem {
  return {
    id: 'g-1', org_id: 'org-1', work_item_id: 'w-1', work_item_type: 'agent_decision', gate_type: 'agent_decision_request', status: 'pending', resolver_id: null, resolved_at: null,
    resolution_note: null, neutral_facts: FACTS, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), can_approve: true, risk_grade: 'low', work_item_summary: null, ...o,
  };
}
const calls: Array<{ url: string; body: unknown }> = [];
async function mount(g: GateItem) {
  calls.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes('/transition')) { calls.push({ url, body: JSON.parse(String(init?.body)) }); return { ok: true, status: 200, json: async () => gate({ status: 'approved' }) }; }
    if (url.includes('/api/gates/')) return { ok: true, json: async () => g };
    if (url.includes('/api/team-members')) return { ok: true, json: async () => ({ data: [] }) };
    return { ok: true, json: async () => ({}) };
  }));
  await act(async () => {
    root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><ApprovalRequestCard target={{ work_item_type: 'agent_decision', work_item_id: 'w-1', gate_id: 'g-1', actions: ['approve', 'reject'] }} /></NextIntlClientProvider>);
  });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
}
const optionButtons = () => [...container.querySelectorAll<HTMLButtonElement>('[data-testid="decision-option-buttons"] button')];

describe('ApprovalRequestCard — a decision request\'s options as buttons (story 5062 K2)', () => {
  it('⭐ the person who may decide gets one button per option; pressing one approves WITH that option', async () => {
    await mount(gate());
    expect(optionButtons().map((b) => b.textContent)).toEqual(['즉시 전환', '1주 더 관찰', '중단']);
    await act(async () => { optionButtons()[1]!.click(); });
    await act(async () => { await Promise.resolve(); });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('/api/gates/g-1/transition');
    expect(calls[0]!.body).toMatchObject({ status: 'approved', chosen_option: '1주 더 관찰' });
  });

  it('a person who may NOT decide sees the options as the plain list (no buttons)', async () => {
    await mount(gate({ can_approve: false }));
    expect(optionButtons()).toHaveLength(0);
    expect(container.textContent).toContain('1주 더 관찰');
    expect(container.querySelectorAll('li').length).toBeGreaterThanOrEqual(3);
  });

  it('once decided the options are the list again and the chosen one is marked', async () => {
    await mount(gate({ status: 'approved', neutral_facts: { ...FACTS, chosen_option: '1주 더 관찰' } }));
    expect(optionButtons()).toHaveLength(0);
    const marked = [...container.querySelectorAll('li[aria-current="true"]')];
    expect(marked.map((m) => m.textContent)).toEqual(['1주 더 관찰']);
  });

  it('⭐ a request that needs the signature flow (high risk) draws NO option buttons — a one-tap approve would be refused (a note and the evidence check are required)', async () => {
    await mount(gate({ risk_grade: 'high' }));
    expect(optionButtons()).toHaveLength(0);
    expect(container.textContent).toContain('1주 더 관찰'); // (the options stay as the list)
  });

  it('a request without options draws no buttons', async () => {
    await mount(gate({ neutral_facts: { question: '이대로 진행해도 될까요?', assumption: null, requested_by_member_id: null } }));
    expect(optionButtons()).toHaveLength(0);
  });
});
