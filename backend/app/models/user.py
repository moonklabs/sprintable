import uuid
from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Text, false, func
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class User(Base):
    __tablename__ = "users"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    email: Mapped[str] = mapped_column(Text, nullable=False, unique=True, index=True)
    hashed_password: Mapped[str] = mapped_column(Text, nullable=False)
    # story #3247 — migration 0295. totp/disable password 재검증 우회체인 차단용(그 비밀번호가
    # 현재 세션 토큰보다 먼저 존재했는지 판별). NULL=제약 신설 이전 기존 유저(무제약, 0290
    # locale과 동형 논지).
    password_set_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # story #3896 — DB has DEFAULT true, ORM lacked server_default (drift).
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")
    # story #4752 — alembic 0460: when the person deleted the account (NULL = live; `is_active` is false with it) and when the purge job removed the personal data (NULL = still there).
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    anonymized_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # story 5216 (S2) — alembic 0521: the account of a person invited to a second computer who has no account on this server. It is made by the owner's invitation, signs in only through the gateway's
    # device session (never a password, a reset mail, a sign-up or an OAuth link), and carries a placeholder e-mail nobody can receive. THIS COLUMN is the one mark: no code tells such an account by the
    # look of its address.
    device_only: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=false())   # (no Python-side default: an insert that does not name it leaves it to the database — a bundle taken into a database made from `main` still inserts)
    login_fail_count: Mapped[int] = mapped_column(nullable=False, default=0)
    login_locked_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    email_verified: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # alembic 0457 (story 4725 decision 2) — the server's «show this once» mark: {"cut": [...], "password_cleared": bool}, written by the reclaim of an unproved
    # account with what it REALLY cut, answered by GET /auth/me as `reclaim_notice`, set back to NULL by the person's own dismissal. NULL = nothing to show.
    reclaim_notice: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    tos_accepted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    totp_secret: Mapped[str | None] = mapped_column(Text, nullable=True)
    # story #3896 — DB has DEFAULT false, ORM lacked server_default (drift).
    totp_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    totp_last_timestep: Mapped[int | None] = mapped_column(nullable=True)
    totp_fail_count: Mapped[int] = mapped_column(nullable=False, default=0)
    totp_locked_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    display_name: Mapped[str | None] = mapped_column(Text, nullable=True)
    # story #3205 — 발송 메일 로케일 분기 판별원. FE 라이브 렌더링 locale은 여전히 쿠키
    # 전용(story 11f1087c 크루스 무회귀) — 이건 요청 밖(cron 등)에서도 읽을 수 있는
    # 발송 전용 신호. nullable, 가입 시 Accept-Language로 1회 포착. None이면
    # resolve_locale()이 DEFAULT_LOCALE("ko")로 폴백한다(추측 백필 없음).
    locale: Mapped[str | None] = mapped_column(Text, nullable=True)
    # story #3204(acquisition 계측) — 가입 시점 1회 포착(locale과 동형 패턴, 재작성 없음).
    # proxy.ts의 first-touch 쿠키(첫 랜딩의 utm_*/referrer, 재방문 덮어쓰기 안 함)를
    # register()/oauth_callback() 신규 유저 생성 시점에 그대로 옮겨 담는다. 코호트별
    # 채널 분석이 목적이라 반복 이벤트가 아닌 1회성 불변 속성 — event meta가 아니라
    # 이 테이블의 직접 컬럼으로 둔다(PO 확定, doc story #3204).
    signup_utm_source: Mapped[str | None] = mapped_column(Text, nullable=True)
    signup_utm_medium: Mapped[str | None] = mapped_column(Text, nullable=True)
    signup_utm_campaign: Mapped[str | None] = mapped_column(Text, nullable=True)
    signup_referrer: Mapped[str | None] = mapped_column(Text, nullable=True)
    google_id: Mapped[str | None] = mapped_column(Text, nullable=True, unique=True, index=True)
    # story #2155(2026-07-23): GitHub 로그인 자체를 제거했다(app/routers/auth.py — provider
    # dispatch에서 "github" 삭제). 이 컬럼은 로그인 외 용도가 0곳(PO grep 확認 — 커밋 귀속·
    # PR 매핑 어디에도 미사용)이라 지금 당장은 죽은 컬럼이지만, 컬럼 드롭은 되돌릴 수 없고
    # prod 실측상 이 값이 채워진 사용자가 이미 0명이라 급하지도 않다 — 드롭은 별도 정리로
    # 미룬다(의도적 보존, 누락 아님).
    github_id: Mapped[str | None] = mapped_column(Text, nullable=True, unique=True, index=True)
    # story #3118(Sign in with Apple, App Store Guideline 4.8) — google_id/github_id와 동형
    # 패턴(providerId=Apple의 sub 클레임, oauth_callback()의 getattr(User, f"{provider}_id")
    # 이 이 이름 규칙에 의존한다 — "apple_id" 외 다른 이름이면 그 조회가 AttributeError).
    apple_id: Mapped[str | None] = mapped_column(Text, nullable=True, unique=True, index=True)
    last_project_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("projects.id", ondelete="SET NULL"), nullable=True
    )
    # 0746 후속: 현재 org source-of-truth. refresh가 org 컨텍스트 없을 때 _build_app_metadata가
    # 이 값으로 스코프해 cross-org 옛 프로젝트 재주입(0-project org leak)을 차단한다.
    last_org_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("organizations.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    # story #3159(retention·최소층) — 미완주 리마인드 메일 중복방지(발송 이력) + 1-클릭 수신거부.
    onboarding_reminder_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # story #3896 — migration 0286이 `server_default=sa.false()`로 컬럼을 만들었는데 이
    # 모델은 Python-side `default=False`만 있고 server_default가 없었다(드리프트). 이
    # 모델 메타데이터로 테이블을 다시 만드는 테스트 경로(create_all 등)에서 그 드리프트가
    # 실제로 DB 컬럼 default를 벗겨낸다 — 0286과 동일 expression으로 정합.
    marketing_email_opt_out: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false(),
    )


class RefreshToken(Base):
    __tablename__ = "refresh_tokens"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, index=True)
    token_hash: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    org_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    project_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # story #2449: the old row of a rotation points at the new one — winner rotation lineage / audit / family-revoke hook. NULL = not rotated yet, or an explicit dead end (a logout …), or the child of a
    # rotation race LOSER (only the winner links).
    #
    # ⛔the v1 design (dropped, Kadir QA REQUEST_CHANGES 2026-08-04) put this id into the atomic revoke UPDATE itself, before the new row existed: an early 401 return between the two (e.g. the account
    # was deactivated meanwhile) then violated the deferred FK at commit and rolled back the WHOLE transaction, the revoke included (re-breaking the single-use invariant of e5225c0a P0).
    # story 4782 (second PR): the link is written by `_store_refresh_token` IN THE SAME transaction as the revoke and the new row, AFTER the new row was flushed (`replaces_token_hash`) — so no early
    # return can leave a link without its row, and whoever takes the person's session lock next (a phone removal, a logout) finds the link committed together with the successor, never missing.
    # `deferrable=True` / `initially="DEFERRED"` stay as a safety net.
    replaced_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("refresh_tokens.id", ondelete="SET NULL", deferrable=True, initially="DEFERRED"),
        nullable=True,
    )
    # story 4782 (third PR): the id of the sign-in's first token — every rotation (winner · loser fork · a switch of org / project / account) inherits its parent's value, so one statement
    # (`user_id` + `family_id`) reaches the whole session however its lineage forked (`replaced_by` names one successor only; a rotation race LOSER's fork is pointed at by nothing). NULL = a row
    # from before migration 0468 that has not rotated since — `_end_sessions_following` · `_close_grace_windows_leading_to` still walk for those.
    family_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
