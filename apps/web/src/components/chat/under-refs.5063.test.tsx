// @vitest-environment jsdom
//
// story 5063 (K3) — the progress card the SERVER puts under an agent's words that report on work given to it: the message keeps POINTERS only; each row is read for the person looking — the title of a row they may not see is never shown,
// the state is the state now, and a person's own words · a deleted line · a message with blocks draw none. The real ChatBubble and the real card on a mocked read.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import { ChatBubble } from './chat-bubble';
import { parseUnderRefs, progressStatusOf } from './blocks/under-refs-card';
import { forgetWorkSummariesForTests, readWorkSummary, UNDER_REFS_TTL_MS } from './blocks/under-refs-cache';
import type { ChatMessage } from '@/hooks/use-chat-sse';

vi.mock('@/app/dashboard/dashboard-shell', () => ({
  useDashboardContext: () => ({ projectId: 'proj-1', currentTeamMemberId: 'member-1', currentMemberType: 'human', role: 'member', projectMemberships: [] }),
}));
vi.mock('next/image', () => ({ default: () => null }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }));
const reads = vi.hoisted(() => ({ byRef: new Map<string, { title: string; status: string } | 'hidden' | 'error'>(), calls: [] as string[] }));
vi.mock('@/components/chat/embed-card', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/chat/embed-card')>();
  return {
    ...actual,
    fetchEntityCardSummary: async (kind: string, ref: string) => {
      reads.calls.push(`${kind}:${ref}`);
      const v = reads.byRef.get(ref);
      if (v === 'hidden') throw new actual.EntitySummaryError(404);
      if (v === 'error' || v === undefined) throw new actual.EntitySummaryError(500);
      return { title: v.title, status: v.status, projectId: null };
    },
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement; let root: Root;
beforeEach(() => { forgetWorkSummariesForTests(); reads.byRef.clear(); reads.calls.length = 0; container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); });

const A = '0d6e953f-6d43-42c1-a87c-b023544497db';
const B = '1d6e953f-6d43-42c1-a87c-b023544497db';
const C = '2d6e953f-6d43-42c1-a87c-b023544497db';
const msg = (extra: Partial<ChatMessage> = {}, sender: 'agent' | 'human' = 'agent'): ChatMessage => ({
  id: 'm1', memo_id: 'conv-1', created_by: 's1', sender_name: '에이전트', sender_type: sender, sender_avatar_url: null, sender_runtime_type: null,
  content: '두 건 진행 중이에요', attachments: [], created_at: '2026-11-30T01:00:00.000Z', ...extra,
} as ChatMessage);
async function render(m: ChatMessage) {
  await act(async () => {
    root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><ChatBubble message={m} isMine={false} isGrouped={false} /></NextIntlClientProvider>);
  });
  for (let i = 0; i < 6; i += 1) await act(async () => { await Promise.resolve(); });
}
const card = () => container.querySelector('[data-testid="chat-under-refs"]') as HTMLElement | null;
const REFS = [{ kind: 'story', ref: A }, { kind: 'task', ref: B }, { kind: 'story', ref: C }];

describe('the pointers and the state words', () => {
  it('parseUnderRefs reads 2..8 distinct {story|task, uuid} and nothing else', () => {
    expect(parseUnderRefs(REFS)?.length).toBe(3);
    expect(parseUnderRefs([REFS[0]])).toBeNull();
    expect(parseUnderRefs([REFS[0], REFS[0]])).toBeNull();
    expect(parseUnderRefs([{ kind: 'doc', ref: A }, REFS[1]])).toBeNull();
    expect(parseUnderRefs([{ kind: 'story', ref: 'x' }, REFS[1]])).toBeNull();
    expect(parseUnderRefs(Array.from({ length: 9 }, (_, i) => ({ kind: 'story', ref: `${i}d6e953f-6d43-42c1-a87c-b023544497db` })))).toBeNull();
    expect(parseUnderRefs('x')).toBeNull();
  });
  it('a story\'s and a task\'s own words map onto the four of a progress card', () => {
    expect(['backlog', 'ready-for-dev', 'in-progress', 'in-review', 'done'].map((s) => progressStatusOf('story', s))).toEqual(['pending', 'pending', 'active', 'active', 'done']);
    expect(['todo', 'in_progress', 'doing', 'done', null].map((s) => progressStatusOf('task', s))).toEqual(['pending', 'active', 'active', 'done', 'pending']);
  });
});

describe('ChatBubble — the progress card under an agent\'s words', () => {
  it('⭐ each row is read for the VIEWER: a visible one shows its title and state, a hidden one only «볼 수 없는 …» (never a title)', async () => {
    reads.byRef.set(A, { title: '결제 화면 정리', status: 'in-progress' });
    reads.byRef.set(B, 'hidden');
    reads.byRef.set(C, { title: '알림 설정 고치기', status: 'done' });
    await render(msg({ under_refs: REFS }));
    expect(container.textContent).toContain('두 건 진행 중이에요'); // the agent's words stay
    const c = card()!;
    expect(c.getAttribute('data-state')).toBe('ready');
    expect(c.textContent).toContain('결제 화면 정리');
    expect(c.textContent).toContain('알림 설정 고치기');
    expect(c.textContent).toContain('볼 수 없는 태스크');
    expect(reads.calls.sort()).toEqual([`story:${A}`, `story:${C}`, `task:${B}`].sort()); // the viewer's own reads, one per pointer
    const rows = [...c.querySelectorAll('li')];
    expect(rows).toHaveLength(3);
    expect(rows[0]!.textContent).toContain('진행'); // the state NOW, in words
    expect(rows[2]!.textContent).toContain('완료');
  });

  it('a read that failed (not «not found») says it could not load — the row is not guessed', async () => {
    reads.byRef.set(A, { title: '하나', status: 'done' });
    reads.byRef.set(B, 'error');
    await render(msg({ under_refs: [REFS[0], REFS[1]] }));
    expect(card()!.textContent).toContain('불러오지 못했어요');
  });

  it('draws nothing for a person\'s own words · a deleted line · a message that is itself blocks · a pointer list that does not fit', async () => {
    reads.byRef.set(A, { title: 't', status: 'done' }); reads.byRef.set(B, { title: 't2', status: 'done' });
    await render(msg({ under_refs: [REFS[0], REFS[1]] }, 'human'));
    expect(card()).toBeNull();
    await render(msg({ under_refs: [REFS[0], REFS[1]], deleted_at: '2026-11-30T02:00:00.000Z', content: '' }));
    expect(card()).toBeNull();
    await render(msg({ under_refs: [REFS[0], REFS[1]], blocks: [{ type: 'text', text: 'hello' }] }));
    expect(card()).toBeNull();
    await render(msg({ under_refs: [REFS[0]] }));
    expect(card()).toBeNull();
    expect(reads.calls).toEqual([]); // nothing was even read
  });
});

describe('the shared read (one request per DISTINCT object)', () => {
  it('⭐ two cards that point at the same objects read each object ONCE', async () => {
    reads.byRef.set(A, { title: '하나', status: 'done' }); reads.byRef.set(B, { title: '둘', status: 'in-progress' });
    await render(msg({ under_refs: [REFS[0], REFS[1]] }));
    await act(async () => {
      root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><div>
        <ChatBubble message={msg({ id: 'm1', under_refs: [REFS[0], REFS[1]] })} isMine={false} isGrouped={false} />
        <ChatBubble message={msg({ id: 'm2', under_refs: [REFS[1], REFS[0]] })} isMine={false} isGrouped={false} />
      </div></NextIntlClientProvider>);
    });
    for (let i = 0; i < 6; i += 1) await act(async () => { await Promise.resolve(); });
    expect(container.querySelectorAll('[data-testid="chat-under-refs"][data-state="ready"]')).toHaveLength(2);
    expect(reads.calls.sort()).toEqual([`story:${A}`, `task:${B}`].sort()); // 2 objects → 2 reads, though four rows were drawn
  });

  it('a read that failed is not kept (asked again) and an answer expires after the TTL', async () => {
    reads.byRef.set(A, 'error');
    await expect(readWorkSummary('story', A, 'org|m1')).rejects.toBeTruthy();
    reads.byRef.set(A, { title: '다시', status: 'done' });
    await expect(readWorkSummary('story', A, 'org|m1')).resolves.toMatchObject({ title: '다시' });
    expect(reads.calls).toEqual([`story:${A}`, `story:${A}`]); // the failure was not served from the cache
    await readWorkSummary('story', A, 'org|m1');
    expect(reads.calls).toHaveLength(2); // a second ask within the TTL is shared
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + UNDER_REFS_TTL_MS + 1000);
    await readWorkSummary('story', A, 'org|m1');
    vi.useRealTimers();
    expect(reads.calls).toHaveLength(3); // expired: read again
  });
});

describe('the shared read is per VIEWER', () => {
  it('⭐ the same object read by ANOTHER viewer (an account / organization switch in the same tab) is read again — never served the first viewer\'s answer', async () => {
    reads.byRef.set(A, { title: '첫 사람이 본 제목', status: 'done' });
    await expect(readWorkSummary('story', A, 'org-1|member-1')).resolves.toMatchObject({ title: '첫 사람이 본 제목' });
    reads.byRef.set(A, 'hidden'); // the second viewer may not see it
    await expect(readWorkSummary('story', A, 'org-2|member-9')).rejects.toBeTruthy();
    expect(reads.calls).toEqual([`story:${A}`, `story:${A}`]);
    await expect(readWorkSummary('story', A, 'org-1|member-1')).resolves.toMatchObject({ title: '첫 사람이 본 제목' }); // the first viewer's own answer is still shared for them
    expect(reads.calls).toHaveLength(2);
  });
});
