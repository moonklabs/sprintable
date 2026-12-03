import uuid
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.pagination import assemble_page, decode_cursor
from app.dependencies.auth import AuthContext, get_current_user, get_verified_org_id
from app.dependencies.database import get_db, get_read_db
from app.dependencies.ownership import _is_org_admin
from app.models.team import TeamMember
from app.services.event_room_gate import room_notifications_to_withhold
from app.services.live_names import refresh_notification_names
from app.repositories.notification import NotificationRepository, NotificationSettingRepository
from app.schemas.notification import (
    NotificationListItem,
    NotificationResponse,
    NotificationSettingResponse,
    UpsertNotificationSetting,
)
from app.services.member_resolver import is_caller_member

router = APIRouter(prefix="/api/v2", tags=["notifications", "Organization"])


async def _assert_self_or_org_admin(
    member_id: uuid.UUID, auth: AuthContext, session: AsyncSession, org_id: uuid.UUID,
) -> None:
    """S19(#4-#6 MUST): notifications/inbox 리소스가 caller-ownership 확인 없이 임의 member_id를
    받아들이던 갭 — self(axis-safe) 또는 org-admin만 허용한다.

    S19(발견·회귀수정): resolve_member()/.id 직접비교(및 그 대체였던 resolve_auth_member 단독
    사용)는 휴먼 JWT caller에서 축이 어긋날 수 있다 — is_caller_member(agent=id 직접비교·
    human=team_members뷰의 user_id 컬럼과 비교)로 axis-safe하게 판정한다.
    """
    if await is_caller_member(member_id, auth, session, org_id):
        return
    if await _is_org_admin(session, org_id, uuid.UUID(auth.user_id)):
        return
    raise HTTPException(status_code=403, detail="Not authorized for this member")


async def _resolve_notification_user_id(auth: AuthContext, db: AsyncSession) -> uuid.UUID:
    """auth context → Notification.user_id 파생. (fc7bce47: misleading 'supabase' 명명 정리.)

    API key 경로: auth.user_id = team_member.id → TeamMember.user_id 조회.
                  agent는 user_id=NULL → team_member.id fallback
                  (알림 dispatch 시 user_id IS NOT NULL 조건으로 agent 제외됨 → 빈 배열 200 반환)
    JWT 경로: auth.user_id = user_id → 직접 사용
    """
    is_api_key = bool(auth.claims.get("app_metadata", {}).get("api_key_id"))
    if is_api_key:
        # team_members projection VIEW — multi-project member N 행. id/user_id 동형이라 .limit(1)(아무 행 OK).
        result = await db.execute(
            select(TeamMember.id, TeamMember.user_id).where(TeamMember.id == uuid.UUID(auth.user_id)).limit(1)
        )
        row = result.one_or_none()
        if row is None:
            raise HTTPException(status_code=400, detail="Team member not found")
        member_id, user_id = row
        return user_id or member_id  # agent: user_id=NULL → member.id fallback
    return uuid.UUID(auth.user_id)


def _notif_repo(
    session: AsyncSession = Depends(get_db),
    org_id: uuid.UUID = Depends(get_verified_org_id),
) -> NotificationRepository:
    return NotificationRepository(session, org_id)


# story #2451(§6 Phase3 A1): /notifications/count 전용 — 카운터 조회는 create→self-read
# 흐름이 없고(타인 이벤트로 갱신) 고빈도라 read replica 로 던진다. list_notifications 등
# 다른 라우트가 공유하는 위 _notif_repo(get_db)는 그대로 둔다(그 라우트들은 이번 스코프
# 밖 — 최소 diff).
def _notif_repo_read(
    session: AsyncSession = Depends(get_read_db),
    org_id: uuid.UUID = Depends(get_verified_org_id),
) -> NotificationRepository:
    return NotificationRepository(session, org_id)


async def _enrich_notification_targets(db: AsyncSession, org_id: uuid.UUID, data: list[NotificationListItem]) -> None:
    """story #4244 — 목록 항목에 대상의 프로젝트 · 문서 slug(app.services.notification_targets — 종 알림 목록과 같은 해소기)."""
    from app.services.notification_targets import resolve_reference_targets

    targets = await resolve_reference_targets(db, org_id, ((n.reference_type, n.reference_id) for n in data))
    for n in data:
        tgt = targets.get((n.reference_type, n.reference_id)) if n.reference_type and n.reference_id else None
        if tgt is not None:
            n.target_project_id = tgt.project_id
            n.target_doc_slug = tgt.doc_slug


@router.get("/notifications")
async def list_notifications(
    unread: bool | None = Query(default=None, description="True=읽지 않은 것만, False=읽은 것만"),
    is_read: bool | None = Query(default=None, description="직접 is_read 지정 (unread 우선)"),
    limit: int = Query(default=200, le=200),
    before: str | None = Query(default=None, description="ISO datetime cursor — 이 시각 이전 항목(내림차순 다음 페이지)"),
    type_filter: str | None = Query(
        default=None, alias="type",
        description="Only notifications of this type (exact match).",
    ),
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    repo: NotificationRepository = Depends(_notif_repo),
) -> dict:
    """GET /api/v2/notifications — auth context에서 user_id 자동 파생.

    story #2195: #2231 정본 규약 A(limit+1 오버페치 + has_more/next_cursor body meta) 적용.
    인박스 페이지 기본 탭이 FE 고정 limit=50·커서 없음이라 51번째부터 조용히 잘렸었다
    (참조 구현: conversations.py::list_messages — 동일 오버페치+cursor 패턴).
    MCP check_notifications 호환: unread=true → is_read=False 변환.

    story #2428: "정본"이 사실 `created_at` 단독 cursor였다 — 동률 시 페이지 경계 누락/중복
    (docs.py·backlinks.py가 각자 발견해 고친 것과 동형 결함, 이 "정본"엔 한 번도 안 돌아갔었다).
    (created_at, id) 복합 cursor로 이관 — 순수 리팩터 아님, 기존 cursor 무효화(decode_cursor가
    구형 포맷을 명시로 거부).
    """
    user_id = await _resolve_notification_user_id(auth, db)
    resolved_is_read = (not unread) if unread is not None else is_read
    before_dt: datetime | None = None
    before_id: uuid.UUID | None = None
    # #2540 CI 교훈(오르테가군, 2026-07-27): "값이 있는지"만 보면 안 되고 "그 값이
    # 문자열인지"까지 봐야 한다 — 이 함수를 FastAPI DI 없이 직접 호출하며 before= 를
    # 누락하면 파이썬 기본값인 Query(...) 센티넬 객체(truthy)가 그대로 들어온다.
    if isinstance(before, str) and before:
        before_dt, before_id = decode_cursor(before)
    # story #4329 — 같은 센티넬 함정(직접 호출 테스트는 type을 안 넘긴다).
    notif_type = type_filter if isinstance(type_filter, str) and type_filter else None
    rows = await repo.list(
        user_id=user_id, is_read=resolved_is_read, limit=limit + 1, before=before_dt, before_id=before_id,
        notif_type=notif_type,
    )
    page, has_more, next_cursor = assemble_page(rows, limit, lambda n: (n.created_at, n.id))
    data = [NotificationListItem(**NotificationResponse.model_validate(n).model_dump()) for n in page]
    # story #4875: a row about a room's words is handed back with the words only to who may read that room NOW (the stored row is not changed)
    withheld = await room_notifications_to_withhold(db, repo.org_id, auth, page)
    # story 5121 — a name is read from the member NOW, not from the copy made when the row was written (title · event.sender_name; every other row as stored). BEFORE the gate below: the name-only copy
    # it hands back keeps no id, so it is made from the name this has just refreshed
    await refresh_notification_names(db, repo.org_id, data)
    for item in data:
        if item.id in withheld:
            kept = withheld[item.id]
            fresh = item.event.get("sender_name") if isinstance(item.event, dict) else None
            item.body = None
            item.event = {"sender_name": fresh} if kept is not None and isinstance(fresh, str) and fresh else kept
    await _enrich_notification_targets(db, repo.org_id, data)
    return {
        "data": data,
        "meta": {"has_more": has_more, "next_cursor": next_cursor},
    }


@router.get("/notifications/count")
async def count_unread(
    db: AsyncSession = Depends(get_read_db),
    auth: AuthContext = Depends(get_current_user),
    repo: NotificationRepository = Depends(_notif_repo_read),
) -> dict:
    user_id = await _resolve_notification_user_id(auth, db)
    count = await repo.count_unread(user_id=user_id)
    return {"count": count}


@router.patch("/notifications/mark-all-read", status_code=200)
async def mark_all_read(
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    repo: NotificationRepository = Depends(_notif_repo),
) -> dict:
    user_id = await _resolve_notification_user_id(auth, db)
    await repo.mark_all_read(user_id=user_id)
    return {"ok": True}


@router.patch("/notifications/{id}/read", response_model=NotificationResponse, status_code=200)
async def mark_read(
    id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
    repo: NotificationRepository = Depends(_notif_repo),
) -> NotificationResponse:
    """PATCH /api/v2/notifications/{id}/read — 단일 알림 읽음 처리(본인 것만).

    48de882a: Inbox 클릭 시 FE(ApiNotificationRepository.markRead)가 이 경로를 호출하는데
    BE 에 단일 read 엔드포인트가 없어(mark-all-read 만 존재) 실패하던 것을 보강. mark-all-read
    와 동일 시스템(NotificationRepository)·user_id 소유자 스코프.
    """
    user_id = await _resolve_notification_user_id(auth, db)
    notif = await repo.mark_read(id, user_id)
    if notif is None:
        raise HTTPException(status_code=404, detail="Notification not found")
    response = NotificationResponse.model_validate(notif)
    # story #4875: the same gate as the list (the stored row keeps the words; only the copy handed back loses them)
    withheld = await room_notifications_to_withhold(db, repo.org_id, auth, [notif])
    await refresh_notification_names(db, repo.org_id, [response])  # story 5121 — same as the list: BEFORE the gate's name-only copy
    if notif.id in withheld:
        kept = withheld[notif.id]
        fresh = response.event.get("sender_name") if isinstance(response.event, dict) else None
        response.body = None
        response.event = {"sender_name": fresh} if kept is not None and isinstance(fresh, str) and fresh else kept
    return response


@router.get("/notification-settings", response_model=list[NotificationSettingResponse])
async def get_notification_settings(
    member_id: uuid.UUID = Query(...),
    session: AsyncSession = Depends(get_db),
    org_id: uuid.UUID = Depends(get_verified_org_id),
    auth: AuthContext = Depends(get_current_user),
) -> list[NotificationSettingResponse]:
    """까심 델타 재QA HIGH(S19): write(PUT)만 닫히고 이 GET은 무가드로 남아 타 member 알림설정을
    누구나 조회할 수 있었다(정보노출). PUT과 동일한 self-or-org-admin 게이트 적용."""
    await _assert_self_or_org_admin(member_id, auth, session, org_id)
    repo = NotificationSettingRepository(session)
    settings = await repo.get_by_member(member_id=member_id)
    return [NotificationSettingResponse.model_validate(s) for s in settings]


@router.put("/notification-settings", response_model=NotificationSettingResponse, status_code=200)
async def upsert_notification_setting(
    member_id: uuid.UUID = Query(...),
    body: UpsertNotificationSetting = ...,
    session: AsyncSession = Depends(get_db),
    org_id: uuid.UUID = Depends(get_verified_org_id),
    auth: AuthContext = Depends(get_current_user),
) -> NotificationSettingResponse:
    """S19(#4 MUST): member_id 쿼리파람에 caller-ownership 확인이 없어 누구나 타 member의 알림
    설정을 덮어쓸 수 있었다. self-or-org-admin 게이트 추가."""
    await _assert_self_or_org_admin(member_id, auth, session, org_id)
    repo = NotificationSettingRepository(session)
    setting = await repo.upsert(
        org_id=org_id,
        member_id=member_id,
        channel=body.channel,
        event_type=body.event_type,
        enabled=body.enabled,
    )
    return NotificationSettingResponse.model_validate(setting)
