import { beforeEach, describe, expect, it, vi } from 'vitest';

// 837a36c4(Group B b9): 직접 repo 핸들러(NotificationRepository) — auth게이트 → repo.list/markRead/markAllRead.
const h = vi.hoisted(() => ({
  getAuthContext: vi.fn(), getOrgProjectAuthContext: vi.fn(), createNotificationRepository: vi.fn(),
  list: vi.fn(), markRead: vi.fn(), markAllRead: vi.fn(), countUnread: vi.fn(),
  attachHrefs: vi.fn(), parseBody: vi.fn(),
}));
vi.mock('@/lib/auth-helpers', () => ({ getAuthContext: h.getAuthContext, getOrgProjectAuthContext: h.getOrgProjectAuthContext }));
vi.mock('@/lib/storage/factory', () => ({ createNotificationRepository: h.createNotificationRepository }));
vi.mock('@/services/notification-navigation', () => ({ attachNotificationHrefs: h.attachHrefs }));
vi.mock('@sprintable/shared', async (importActual) => ({
  ...(await importActual<typeof import('@sprintable/shared')>()),
  parseBody: h.parseBody,
}));

import { GET, PATCH } from './route';

const agent = () => ({ id: 'mem-1', type: 'agent', rateLimitExceeded: false, rateLimitRemaining: 299, rateLimitResetAt: 0 });

describe('/api/notifications (직접 repo)', () => {
  beforeEach(() => {
    Object.values(h).forEach((m) => m.mockReset());
    h.getAuthContext.mockResolvedValue(agent());
    h.getOrgProjectAuthContext.mockResolvedValue(agent());
    h.createNotificationRepository.mockResolvedValue({ list: h.list, markRead: h.markRead, markAllRead: h.markAllRead, countUnread: h.countUnread });
    h.countUnread.mockResolvedValue(1);
    h.attachHrefs.mockImplementation((items: unknown[]) => items);
  });

  it('GET: 401 when unauthenticated', async () => {
    h.getAuthContext.mockResolvedValue(null);
    h.getOrgProjectAuthContext.mockResolvedValue(null);
    expect((await GET(new Request('http://localhost/api/notifications'))).status).toBe(401);
  });
  it('GET: lists via repo + attachHrefs + unreadCount meta', async () => {
    h.list.mockResolvedValue({
      items: [{ id: 'n1', is_read: false, type: 'x' }, { id: 'n2', is_read: true, type: 'x' }],
      hasMore: false,
      nextCursor: null,
    });
    const res = await GET(new Request('http://localhost/api/notifications'));
    expect(res.status).toBe(200);
    expect(h.list).toHaveBeenCalledWith(expect.objectContaining({ user_id: 'mem-1' }));
    const body = await res.json();
    expect(body.data).toHaveLength(2);
    expect(body.meta.unreadCount).toBe(1);
  });

  // story 5157 J2 — the home reads the items only: `count=false` keeps the backend count read (`/notifications/count`) out of the request
  it('⭐GET ?count=false: 안 읽은 수를 백엔드에 묻지 않고(countUnread 0번) meta에 unreadCount가 없다 — 옛 길(count 있음)은 그대로', async () => {
    h.list.mockResolvedValue({ items: [{ id: 'n1', is_read: false, type: 'x' }], hasMore: true, nextCursor: 'c1' });
    const res = await GET(new Request('http://localhost/api/notifications?unread=true&limit=200&count=false'));
    expect(res.status).toBe(200);
    expect(h.countUnread).not.toHaveBeenCalled();
    const body = await res.json();
    expect(body.meta).toEqual({ hasMore: true, nextCursor: 'c1' });
    expect(body.meta.unreadCount).toBeUndefined();
    h.countUnread.mockClear();
    const plain = await GET(new Request('http://localhost/api/notifications?unread=true'));
    expect(h.countUnread).toHaveBeenCalledTimes(1);
    expect((await plain.json()).meta.unreadCount).toBe(1);
  });

  // story 5157 — GET asks the claim-based gate (no backend `/me` per read); a person's session has no member id there, the backend takes the person from the token
  it('⭐GET: 알림 목록 읽기는 /me 왕복 없는 인증(getOrgProjectAuthContext)을 쓴다 — getAuthContext를 부르면 RED', async () => {
    h.list.mockResolvedValue({ items: [], hasMore: false, nextCursor: null });
    h.getOrgProjectAuthContext.mockResolvedValue({ org_id: 'o1', project_id: 'p1', type: 'human' }); // no id: the claim path
    const res = await GET(new Request('http://localhost/api/notifications?unread=true'));
    expect(res.status).toBe(200);
    expect(h.getAuthContext).not.toHaveBeenCalled();
    expect(h.getOrgProjectAuthContext).toHaveBeenCalledTimes(1);
  });
  it('⭐GET: limit 쪽 크기를 받는다(기본 50 · 1~200만) — 홈이 250건을 2번에 읽도록', async () => {
    h.list.mockResolvedValue({ items: [], hasMore: false, nextCursor: null });
    const limitOf = async (q: string) => { h.list.mockClear(); await GET(new Request(`http://localhost/api/notifications${q}`)); return (h.list.mock.calls[0][0] as { limit: number }).limit; };
    expect(await limitOf('')).toBe(50);
    expect(await limitOf('?limit=200')).toBe(200);
    expect(await limitOf('?limit=201')).toBe(50); // over the backend's cap: the default, not a 422
    expect(await limitOf('?limit=0')).toBe(50);
    expect(await limitOf('?limit=abc')).toBe(50);
  });

  // story #4281 — 머리 숫자는 한 페이지(50)가 아니라 진짜 안 읽은 수. 뮤테이션: 페이지 안 안읽음을 세게 되돌리면(1) RED.
  it('GET: unreadCount는 받은 페이지가 아니라 진짜 안 읽은 수(COUNT)', async () => {
    h.list.mockResolvedValue({
      items: Array.from({ length: 50 }, (_, i) => ({ id: `n${i}`, is_read: i > 0, type: 'x' })),
      hasMore: true, nextCursor: 'c',
    });
    h.countUnread.mockResolvedValue(120);
    const body = await (await GET(new Request('http://localhost/api/notifications'))).json();
    expect(body.meta.unreadCount).toBe(120);
    expect(h.countUnread).toHaveBeenCalledWith('mem-1');
  });

  // story #2195 — 규약 A: cursor를 받아 repo.list에 그대로 실어 보내고, hasMore/nextCursor를
  // meta로 그대로 전달한다(서버가 못 줄 때 "더 보기"가 서 있으면 안 된다 — 그 판단은 hasMore).
  it('GET: cursor 쿼리를 repo.list로 전달하고 hasMore/nextCursor를 meta로 반환한다', async () => {
    h.list.mockResolvedValue({
      items: [{ id: 'n3', is_read: false, type: 'x' }],
      hasMore: true,
      nextCursor: '2026-01-01T00:00:00+00:00',
    });
    const res = await GET(new Request('http://localhost/api/notifications?cursor=2025-12-31T00:00:00%2B00:00'));
    expect(res.status).toBe(200);
    expect(h.list).toHaveBeenCalledWith(expect.objectContaining({ cursor: '2025-12-31T00:00:00+00:00' }));
    const body = await res.json();
    expect(body.meta.hasMore).toBe(true);
    expect(body.meta.nextCursor).toBe('2026-01-01T00:00:00+00:00');
  });

  it('GET: hasMore=false면 nextCursor도 null로 전달된다("더 보기"가 서 있지 않게)', async () => {
    h.list.mockResolvedValue({ items: [], hasMore: false, nextCursor: null });
    const res = await GET(new Request('http://localhost/api/notifications'));
    const body = await res.json();
    expect(body.meta.hasMore).toBe(false);
    expect(body.meta.nextCursor).toBeNull();
  });

  it('PATCH: invalid body → parseBody 400', async () => {
    h.parseBody.mockResolvedValue({ success: false, response: new Response('bad', { status: 400 }) });
    expect((await PATCH(new Request('http://localhost/api/notifications', { method: 'PATCH', body: '{}' }))).status).toBe(400);
  });
  it('PATCH: markAllRead → {ok:true}', async () => {
    h.parseBody.mockResolvedValue({ success: true, data: { markAllRead: true } });
    h.markAllRead.mockResolvedValue(undefined);
    const res = await PATCH(new Request('http://localhost/api/notifications', { method: 'PATCH', body: '{}' }));
    expect(res.status).toBe(200);
    expect(h.markAllRead).toHaveBeenCalledWith('mem-1');
  });
  it('PATCH: markRead(id) → {ok:true}', async () => {
    h.parseBody.mockResolvedValue({ success: true, data: { id: 'n1' } });
    h.markRead.mockResolvedValue(undefined);
    const res = await PATCH(new Request('http://localhost/api/notifications', { method: 'PATCH', body: '{}' }));
    expect(res.status).toBe(200);
    expect(h.markRead).toHaveBeenCalledWith('n1', 'mem-1');
  });
  it('PATCH: neither id nor markAllRead → 400', async () => {
    h.parseBody.mockResolvedValue({ success: true, data: {} });
    expect((await PATCH(new Request('http://localhost/api/notifications', { method: 'PATCH', body: '{}' }))).status).toBe(400);
  });
});
