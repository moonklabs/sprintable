import { handleApiError } from '@/lib/api-error';
import { apiSuccess, ApiErrors } from '@/lib/api-response';
import { getAuthContext, getOrgProjectAuthContext } from '@/lib/auth-helpers';
import { attachNotificationHrefs } from '@/services/notification-navigation';
import { parseBody, updateNotificationSchema } from '@sprintable/shared';
import { createNotificationRepository } from '@/lib/storage/factory';

/** the backend list route's own page cap (`limit: int = Query(default=200, le=200)`) */
const NOTIFICATION_PAGE_LIMIT_MAX = 200;

/** GET — 알림 목록 (안읽음 우선, 최신순) */
export async function GET(request: Request) {
  try {
    // story 5157 — this read needs no `/me`-only field: the backend takes the person from the token (`_resolve_notification_user_id`), the `user_id` below is not read there.
    // `getAuthContext` made a person's session ask the backend `/me` once per request (a home opening read this list 5 times → 5 extra `/me`); the claim-based gate asks it 0 times.
    const me = await getOrgProjectAuthContext(request);
    if (!me) return ApiErrors.unauthorized();
    if (me.rateLimitExceeded) return ApiErrors.tooManyRequests(me.rateLimitRemaining, me.rateLimitResetAt);

    const { searchParams } = new URL(request.url);
    const typeFilter = searchParams.get('type');
    const unreadOnly = searchParams.get('unread') === 'true';
    // story #2195(#2231 규약 A) — 하드코딩 limit=50 + 커서 없음으로 51번째부터 조용히
    // 잘리던 자리. BE(#2538)가 before 커서 + has_more/next_cursor를 지원한다.
    const cursor = searchParams.get('cursor');
    // story 5157 — a page of up to 200 (the backend's own cap; default 50 as before): the home reads the newest 250 unread in 2 calls instead of 5
    const limitParam = Number(searchParams.get('limit'));
    const limit = Number.isInteger(limitParam) && limitParam >= 1 && limitParam <= NOTIFICATION_PAGE_LIMIT_MAX ? limitParam : 50;

    // story 5157 J2 — `count=false`: the caller reads the items only (the home counts the rows it read), so the backend is not asked for the unread COUNT beside the list
    // (every list request was two backend reads; `/notifications/count` showed the same number of requests as the list). Without the param nothing changes.
    const withCount = searchParams.get('count') !== 'false';
    const repo = await createNotificationRepository();
    // story #4281 — `unreadCount`는 이 페이지(최대 50)가 아니라 진짜 안 읽은 수(BE SQL COUNT · `/api/notifications/count`와 같은
    // 원천). 예전엔 받은 한 페이지의 안 읽음만 세 51번째부터 «50»에 멈췄다(결재 화면 머리 숫자).
    const [{ items, hasMore, nextCursor }, unreadCount] = await Promise.all([
      repo.list({
        user_id: me.id ?? '',
        is_read: unreadOnly ? false : undefined,
        limit,
        cursor,
      }),
      withCount ? repo.countUnread(me.id ?? '') : Promise.resolve(undefined),
    ]);
    // ⛔type 필터는 서버 커서 페이지 이후 클라이언트 측 후처리다 — 이 필터를 쓰는 유일한
    // 호출자(now-face.tsx)는 페이지네이션 없이 단발 조회만 하므로 hasMore/nextCursor와
    // 어긋나지 않는다(#2195 스코프 확認). 페이지네이션 UI(inbox 기본 탭)는 typeFilter를
    // 안 쓴다.
    const filtered = typeFilter ? items.filter((n) => n.type === typeFilter) : items;
    const withHrefs = attachNotificationHrefs(filtered);
    return apiSuccess(withHrefs, withCount ? { unreadCount, hasMore, nextCursor } : { hasMore, nextCursor });
  } catch (err: unknown) {
    return handleApiError(err);
  }
}

/** PATCH — 읽음 처리 (단일 또는 전체) */
export async function PATCH(request: Request) {
  try {
    const me = await getAuthContext(request);
    if (!me) return ApiErrors.unauthorized();
    if (me.rateLimitExceeded) return ApiErrors.tooManyRequests(me.rateLimitRemaining, me.rateLimitResetAt);

    const parsed = await parseBody(request, updateNotificationSchema);
    if (!parsed.success) return parsed.response;
    const body = parsed.data;

    const repo = await createNotificationRepository();
    if (body.markAllRead) {
      await repo.markAllRead(me.id);
      return apiSuccess({ ok: true });
    }
    if (body.id) {
      await repo.markRead(body.id, me.id);
      return apiSuccess({ ok: true });
    }
    return ApiErrors.badRequest('id or markAllRead required');
  } catch (err: unknown) {
    return handleApiError(err);
  }
}
