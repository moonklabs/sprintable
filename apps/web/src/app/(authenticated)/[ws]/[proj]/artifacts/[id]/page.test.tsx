// story #4343(유나 · PO 11:22Z) — 산출물 상세가 작성자 이름표(프로젝트 범위)를 받게, 서버 경계에서 읽은 프로젝트 id를 상세 뷰에 넘긴다.
// (넘기지 않으면 상세 뷰가 구성원 GET을 안 해 판 줄 작성자가 전부 «알 수 없는 구성원» — 뷰 쪽은 artifact-detail-view.test.tsx가 본다.)
import { describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';

const headerValues = new Map<string, string>([['x-resolved-project-id', 'p-1']]);
vi.mock('next/headers', () => ({ headers: async () => ({ get: (k: string) => headerValues.get(k) ?? null }) }));
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('NEXT_NOT_FOUND'); } }));
vi.mock('@/components/canvas/artifact-detail-view', () => ({ ArtifactDetailView: () => null }));

import ArtifactDetailPage from './page';

describe('산출물 상세 페이지(story #4343)', () => {
  it('프로젝트 id(x-resolved-project-id)를 상세 뷰에 넘긴다', async () => {
    const el = (await ArtifactDetailPage({ params: Promise.resolve({ id: 'a-1' }) })) as ReactElement<{ artifactId: string; projectId?: string }>;
    expect(el.props).toEqual({ artifactId: 'a-1', projectId: 'p-1', backTo: null });
  });

  // story 5065 — `?from=` is the chat room (and line) the screen was opened from: trusted only as the exact token of ids (no open redirect)
  const ROOM = '32b8cff9-de06-49eb-a4e1-4f328f502bea';
  const MSG = 'a7a651c5-bb41-40d8-bd35-12e58bae0a3d';
  const open = async (from: string | string[] | undefined) => (await ArtifactDetailPage({ params: Promise.resolve({ id: 'a-1' }), searchParams: Promise.resolve(from === undefined ? {} : { from }) })) as ReactElement<{ backTo: { roomId: string; messageId: string | null } | null }>;

  it('⭐the token of ids in ?from= reaches the screen as backTo (reverted → the way back is lost)', async () => {
    expect((await open(`${ROOM}.${MSG}`)).props.backTo).toEqual({ roomId: ROOM, messageId: MSG });
    expect((await open([ROOM, 'https://evil.example'])).props.backTo).toEqual({ roomId: ROOM, messageId: null });
  });

  it('⭐anything else in ?from= is dropped — another host · path · scheme never becomes a link', async () => {
    for (const bad of ['https://evil.example', '//evil.example/chats/x', '/organization/trust', `/chats/${ROOM}`, `${ROOM}.${MSG}.x`, 'javascript:alert(1)', '']) {
      expect((await open(bad)).props.backTo, bad).toBeNull();
    }
    expect((await open(undefined)).props.backTo).toBeNull();
  });
});
