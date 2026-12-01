// @vitest-environment jsdom
//
// story 5091 (PO 12-01) — an agent's words that are only story links and the progress card the server put under them showed the SAME stories twice (the link group and the card). Now: when the card is drawn and every object of
// the group is among its pointers, the card stays and the group is not drawn; a partial overlap draws both; a message without a card keeps its group; the words that are not links stay. Real ChatBubble, real DOM.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { ChatBubble } from './chat-bubble';
import { forgetWorkSummariesForTests } from './blocks/under-refs-cache';
import type { ChatMessage } from '@/hooks/use-chat-sse';
import koMessages from '../../../messages/ko.json';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => ({ projectId: 'p1', currentTeamMemberId: 'me', currentMemberType: 'human', role: 'member', projectMemberships: [], orgId: 'org-1' }) }));
vi.mock('next/image', () => ({ default: ({ src, alt }: { src?: string; alt?: string }) => <img src={src} alt={alt} /> }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock('@/components/realtime-provider', () => ({ useSseMultiplexerContext: () => ({ subscribe: () => () => {} }) }));

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const links = (ns: number[]) => ns.map((n) => `[링크 ${n}](entity:story:${U(n)})`).join('\n\n');
const pointers = (ns: number[]) => ns.map((n) => ({ kind: 'story', ref: U(n) }));
const refsOf = (ns: number[]) => ns.map((n) => ({ target_type: 'story', target_id: U(n), form: 'mention', proof_payload: null, referenced_at: '2026-12-01T00:00:00Z' }));
const base: ChatMessage = { id: 'm1', memo_id: 'c1', created_by: 'ag', sender_name: '미르코', sender_type: 'agent', sender_avatar_url: null, sender_runtime_type: null, content: '', attachments: [], created_at: '2026-12-01T00:00:00.000Z' };
const wrap = (n: React.ReactNode) => <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">{n}</NextIntlClientProvider>;

let container: HTMLDivElement; let root: Root;
beforeEach(() => {
  forgetWorkSummariesForTests();
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  // the card reads each story for the viewer: «카드 <n>» is the title it draws (the link group draws «링크 <n>» — the two are told apart by those words)
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const m = /\/api\/stories\/00000000-0000-4000-8000-0*(\d+)/.exec(String(url));
    return { ok: !!m, status: m ? 200 : 404, json: async () => ({ data: { title: `카드 ${m?.[1] ?? '?'}`, status: 'in-progress', project_id: 'p1' } }) };
  }));
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.unstubAllGlobals(); });

async function show(message: Partial<ChatMessage>) {
  await act(async () => { root.render(wrap(<ChatBubble message={{ ...base, ...message } as ChatMessage} isMine={false} />)); });
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); }); // (the card reads its rows)
  const text = container.textContent ?? '';
  return { text, card: container.querySelector('[data-testid="chat-under-refs"]'), cardRows: (text.match(/카드 \d/g) ?? []).length, groupRows: (text.match(/링크 \d/g) ?? []).length };
}

describe('story 5091 — the link group the card already shows is drawn once', () => {
  it('a full cover: the card is drawn (its four rows) and the group of the same four stories is not', async () => {
    const r = await show({ content: links([11, 12, 13, 14]), references: refsOf([11, 12, 13, 14]) as never, under_refs: pointers([11, 12, 13, 14]) as never });
    expect(r.card, 'the card').not.toBeNull();
    expect(r.cardRows).toBe(4);
    expect(r.groupRows, 'the group of the words').toBe(0);
  });
  it('a group that is a SUBSET of the card is dropped too (the card has more)', async () => {
    const r = await show({ content: links([11, 12]), references: refsOf([11, 12]) as never, under_refs: pointers([11, 12, 13, 14]) as never });
    expect(r.cardRows).toBe(4);
    expect(r.groupRows).toBe(0);
  });
  it('a partial overlap draws BOTH — the group names a story the card does not hold', async () => {
    const r = await show({ content: links([11, 12, 13, 14]), references: refsOf([11, 12, 13, 14]) as never, under_refs: pointers([11, 12]) as never });
    expect(r.card).not.toBeNull();
    expect(r.cardRows).toBe(2);
    expect(r.groupRows, 'the group stays').toBeGreaterThanOrEqual(3);
  });
  it('a message WITHOUT a card keeps its group exactly as before', async () => {
    const r = await show({ content: links([11, 12, 13, 14]), references: refsOf([11, 12, 13, 14]) as never });
    expect(r.card).toBeNull();
    expect(r.cardRows).toBe(0);
    expect(r.groupRows).toBeGreaterThanOrEqual(3);
  });
  it('the words that are not links stay when the group goes (prose + links + card)', async () => {
    const r = await show({ content: `진행 정리해 드려요.\n\n${links([11, 12, 13, 14])}`, references: refsOf([11, 12, 13, 14]) as never, under_refs: pointers([11, 12, 13, 14]) as never });
    expect(r.text).toContain('진행 정리해 드려요.');
    expect(r.cardRows).toBe(4);
    expect(r.groupRows).toBe(0);
  });
  it('words that were ONLY the covered group leave no empty bubble of their own', async () => {
    await show({ content: links([11, 12, 13, 14]), references: refsOf([11, 12, 13, 14]) as never, under_refs: pointers([11, 12, 13, 14]) as never });
    expect(container.querySelector('[data-testid="chat-bubble-text"]'), 'a text block with nothing in it').toBeNull();
    expect(container.querySelector('[data-testid="chat-bubble-empty-placeholder"]'), 'the empty-message placeholder').toBeNull();
  });
  it('under_refs the web does not accept (a single pointer — the card is not drawn) never costs the words their group', async () => {
    const r = await show({ content: links([11, 12, 13, 14]), references: refsOf([11, 12, 13, 14]) as never, under_refs: pointers([11]) as never });
    expect(r.card, 'no card for one pointer').toBeNull();
    expect(r.groupRows, 'the group stays').toBeGreaterThanOrEqual(3);
  });
  it('a person\'s message never loses its group (only an agent carries the card)', async () => {
    const r = await show({ sender_type: 'human', content: links([11, 12, 13, 14]), references: refsOf([11, 12, 13, 14]) as never, under_refs: pointers([11, 12, 13, 14]) as never });
    expect(r.card).toBeNull();
    expect(r.groupRows).toBeGreaterThanOrEqual(3);
  });
});
