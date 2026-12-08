// story #4833 (4814 실측) — the bell's line for «an agent stood at its usage limit» / «works again»: «{에이전트} · 사용 한도로 일시 중지» /
// «{에이전트} · 작업 재개» from the shared label and `payload.agent_name` (the server's Korean title is never read), and the /inbox row label.
// Before: both fell to the generic «새 알림» — no line for them in the table.
import { describe, expect, it } from 'vitest';
import enMessages from '../../messages/en.json';
import koMessages from '../../messages/ko.json';
import { getDispatchedHeadline, getInboxNotificationLabel } from './notification-display';

const tOf = (messages: { inbox: Record<string, unknown> }) => (key: string) => String(messages.inbox[key] ?? key);
const ko = tOf(koMessages as unknown as { inbox: Record<string, unknown> });
const en = tOf(enMessages as unknown as { inbox: Record<string, unknown> });

describe('agent limit notice (story #4833)', () => {
  it('«사용 한도로 일시 중지» with the agent name from the payload only', () => {
    const payload = { event_type: 'agent.limit_paused', agent_name: 'Lead', title: '서버 제목' };
    expect(getDispatchedHeadline(ko, 'dispatched', payload)).toBe('Lead · 사용 한도로 일시 중지');
    expect(getDispatchedHeadline(en, 'dispatched', payload)).toBe('Lead · Paused at its usage limit');
    expect(getDispatchedHeadline(ko, 'dispatched', { event_type: 'agent.limit_paused' })).toBe('사용 한도로 일시 중지');
  });

  it('«작업 재개» when the limit lifted', () => {
    const payload = { event_type: 'agent.limit_lifted', agent_name: 'Lead' };
    expect(getDispatchedHeadline(ko, 'dispatched', payload)).toBe('Lead · 작업 재개');
    expect(getDispatchedHeadline(en, 'dispatched', payload)).toBe('Lead · Working again');
  });

  it('the /inbox row label is the same words, and neither reads as the generic fallback', () => {
    expect(getInboxNotificationLabel(ko, 'agent.limit_paused')).toBe('사용 한도로 일시 중지');
    expect(getInboxNotificationLabel(ko, 'agent.limit_lifted')).toBe('작업 재개');
    expect(getDispatchedHeadline(ko, 'dispatched', { event_type: 'agent.limit_paused', agent_name: 'Lead' })).not.toBe(ko('eventFallback'));
  });

  it('story 4863 — «종료 후 다시 시작하지 못함» with the agent name from the payload only; the /inbox row label is the same words', () => {
    const payload = { event_type: 'agent.restart_stopped', agent_name: 'Lead', title: '서버 제목' };
    expect(getDispatchedHeadline(ko, 'dispatched', payload)).toBe('Lead · 종료 후 다시 시작하지 못함');
    expect(getDispatchedHeadline(en, 'dispatched', payload)).toBe('Lead · Stopped and did not start again');
    expect(getDispatchedHeadline(ko, 'dispatched', { event_type: 'agent.restart_stopped' })).toBe('종료 후 다시 시작하지 못함');
    expect(getInboxNotificationLabel(ko, 'agent.restart_stopped')).toBe('종료 후 다시 시작하지 못함');
    expect(getDispatchedHeadline(ko, 'dispatched', payload)).not.toBe(ko('eventFallback'));
  });

  it('negative control — an unknown agent event still falls to the generic line (the table did not become a catch-all)', () => {
    expect(getDispatchedHeadline(ko, 'dispatched', { event_type: 'agent.something_new', agent_name: 'Lead' })).toBe(ko('eventFallback'));
  });
});
