from __future__ import annotations

import asyncio
import logging
import time
import os
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from typing import Annotated
from urllib.parse import urlencode

import httpx
from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import JSONResponse
from jose import jwt as jose_jwt
import re

from pydantic import BaseModel, Field, field_validator

_EMAIL_RE = re.compile(r"^[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}$")


def _normalize_email(v: str) -> str:
    v = v.strip().lower()
    if not _EMAIL_RE.match(v):
        raise ValueError("Invalid email format")
    return v
from sqlalchemy.exc import IntegrityError
from sqlalchemy import and_, case, delete, exists, func, literal, or_, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.core.config import settings

from app.core.security import (
    apple_client_secret_jwt,
    create_tokens,
    create_password_reset_token,
    create_email_verification_token,
    create_oauth_state_token,
    create_set_password_confirm_token,
    decode_jwt,
    decode_password_reset_token,
    decode_email_verification_token,
    decode_oauth_state_token,
    decode_set_password_confirm_token,
    generate_totp_secret,
    get_totp_provisioning_uri,
    hash_password,
    hash_token,
    verify_password,
    verify_totp,
    verify_totp_with_timestep,
    JWTError,
    REFRESH_TOKEN_EXPIRE_DAYS,
    create_refresh_token,
)
from app.core.client_ip import audit_client_ip
from app.core.rate_limit import hit_refresh_person_limit, limiter, note_failed_login, resend_verification_limiter
from app.dependencies.auth import AuthContext, _reject_if_before_cutover, get_current_user, resolve_request_org_id
from app.services.project_auth import (
    accessible_project_ids_in_org, first_accessible_project_id, has_project_access,
)
from app.dependencies.database import get_db
from app.models.member import Member
from app.models.org_invite import OrgInvite
from app.models.project import OrgMember, Project
from app.models.team import TeamMember
from app.models.login_audit_log import LoginAuditLog
from app.models.user import RefreshToken, User
from app.services.moved_org import moved_org, stays_here

router = APIRouter(prefix="/api/v2/auth", tags=["auth", "Organization"])
logger = logging.getLogger(__name__)


async def _write_audit(
    session: AsyncSession,
    event_type: str,
    *,
    user_id: uuid.UUID | None = None,
    email: str | None = None,
    ip_address: str | None = None,
    user_agent: str | None = None,
    detail: str | None = None,
) -> None:
    session.add(LoginAuditLog(
        event_type=event_type,
        user_id=user_id,
        email=email,
        ip_address=ip_address,
        user_agent=user_agent,
        detail=detail,
    ))


def _ok(data: object, status_code: int = 200) -> JSONResponse:
    return JSONResponse({"data": data, "error": None, "meta": None}, status_code=status_code)


# story 5125 — the refused sign-in / OAuth answers that leave ONE log line. Cloud Run's request log was the only place a refused sign-in could be counted; on the VM there is none (Caddy's access log keeps no
# address and no URI, uvicorn's access lines are not shipped on purpose), and a wrong password is written to the audit TABLE only. The prod login-error probe (infra/probe_prod_auth_errors.py) reads this line.
# CLOSED: only these code constants are ever logged — never a value of the request (no e-mail, no user id, no address, no token, no user agent, no message text). A test pins that every code is one the source really answers with.
AUTH_OUTCOME_CODES = frozenset({
    "INVALID_CREDENTIALS", "ACCOUNT_LOCKED",  # password sign-in (and a provider sign-in whose account is no longer valid)
    "INVALID_TOTP", "TOTP_LOCKED", "TOTP_REPLAYED",  # the second step of a password sign-in (`TOTP_REQUIRED` is NOT here: it is the step being asked for, not a failure)
    "SETUP_CODE_REQUIRED", "SIGNUP_CLOSED",  # a sign-up refused by this server's owner rules (`server_owner_setup.signup_refusal`: the code comes back dynamically — `_err(refusal[0], …)`)
    "OAUTH_EMAIL_NOT_VERIFIED",  # a provider identity whose e-mail the provider did not verify, matching an existing account
    "INVALID_STATE", "INVALID_PROVIDER", "OAUTH_MISSING_INFO", "TOS_NOT_ACCEPTED", "EMAIL_CONFLICT",  # the OAuth callback's own answers
    "OAUTH_TOKEN_EXCHANGE_FAILED", "OAUTH_NO_TOKEN", "OAUTH_USERINFO_FAILED",  # the code→token→userinfo exchange (`OAuthExchangeError`)
    "LINK_SESSION_MISMATCH", "PROVIDER_ALREADY_LINKED",  # linking a provider to a signed-in account
})


# A flood of refused answers must not become a flood of log lines (and of Cloud Logging bytes): the OAuth callback has no per-address limit, so an anonymous caller can make it answer INVALID_STATE as often as it likes.
# Per code and per process, at most this many lines a minute. The FIRST answer past the limit writes one `auth_outcome_suppressed` line at once (count=1: the flood is visible even if it stops dead), the rest of that
# minute is COUNTED and written as one more `auth_outcome_suppressed` line when the next minute's first answer of that code arrives. A flood that stops dead leaves the tail of its last minute unwritten — an under-count
# of the suppressed part only; the lines kept stay exact, and the first line says the limit was hit.
_OUTCOME_LINES_PER_MINUTE = 60
_outcome_window: dict[str, list[int]] = {}  # code -> [minute, lines written this minute, suppressed and not yet written, 1 once the first suppression of this minute was written]


def _write_suppressed(code: str, count: int) -> None:
    logger.warning(
        "auth.outcome suppressed code=%s count=%s", code, count,
        extra={"structured": {"event": "auth_outcome_suppressed", "code": code, "count": count}},
    )


def _note_auth_outcome(code: str, status_code: int) -> None:
    minute = int(time.monotonic() // 60)
    window = _outcome_window.setdefault(code, [minute, 0, 0, 0])
    if window[0] != minute:
        carried = window[2]
        window[:] = [minute, 0, 0, 0]
        if carried:
            _write_suppressed(code, carried)
    if window[1] >= _OUTCOME_LINES_PER_MINUTE:
        if not window[3]:
            window[3] = 1
            _write_suppressed(code, 1)  # the limit was hit: say so at once
        else:
            window[2] += 1
        return
    window[1] += 1
    logger.warning(
        "auth.outcome code=%s status=%s", code, status_code,
        extra={"structured": {"event": "auth_outcome", "code": code, "status": status_code}},  # no user id · no e-mail · no address · no token
    )


def _err(code: str, message: str, status_code: int = 400, *, headers: dict[str, str] | None = None) -> JSONResponse:
    if code in AUTH_OUTCOME_CODES:
        try:
            _note_auth_outcome(code, status_code)
        except Exception:  # the log line is best effort: a failing handler / filter must never turn a 400 / 401 answer into a 500
            pass
    return JSONResponse(
        {"data": None, "error": {"code": code, "message": message}, "meta": None},
        status_code=status_code,
        headers=headers,
    )


# ─── Schemas ──────────────────────────────────────────────────────────────────

# story #3204(카디르 QA, PR#3612) — UTM/referrer는 유저(브라우저)가 URL 쿼리로 완전히
# 통제하는 값이라 무제한 저장 금지. 422 거부가 아니라 **클램프**(잘라서 저장) — 이상한
# UTM 값 하나로 가입 자체가 막히면(422) 신규 유저 유입 경로를 스스로 차단하는 꼴이라
# 서비스 목적에 반한다. 값 상한은 PO 확定(2026-08-29): utm 3종 각 256자, referrer는
# URL이라 더 길 수 있어 1024자.
_ATTRIBUTION_UTM_MAX_LEN = 256
_ATTRIBUTION_REFERRER_MAX_LEN = 1024


def _clamp_attribution_utm(v: str | None) -> str | None:
    return v[:_ATTRIBUTION_UTM_MAX_LEN] if v else v


def _clamp_attribution_referrer(v: str | None) -> str | None:
    return v[:_ATTRIBUTION_REFERRER_MAX_LEN] if v else v


class LoginRequest(BaseModel):
    email: str
    password: str
    totp_code: str | None = None

    @field_validator("email")
    @classmethod
    def normalize_email(cls, v: str) -> str:
        return _normalize_email(v)


class RegisterRequest(BaseModel):
    email: str
    password: str
    display_name: str  # AC3: 필수
    tos_accepted: bool = False
    invite_token: str | None = None  # AC2: 초대 토큰 (가입 후 자동 수락)
    setup_code: str | None = None  # story 5023: a workspace server with no owner yet asks for its setup code (see services/server_owner_setup.py)
    # story #3204(acquisition 계측) — proxy.ts의 first-touch 쿠키를 FE route.ts가 그대로
    # 실어 보낸다(신뢰 경계 밖 값, 자유 텍스트로만 취급 — 인가/조회 키로 안 씀).
    signup_utm_source: str | None = None
    signup_utm_medium: str | None = None
    signup_utm_campaign: str | None = None
    signup_referrer: str | None = None

    @field_validator("signup_utm_source", "signup_utm_medium", "signup_utm_campaign")
    @classmethod
    def clamp_utm(cls, v: str | None) -> str | None:
        return _clamp_attribution_utm(v)

    @field_validator("signup_referrer")
    @classmethod
    def clamp_referrer(cls, v: str | None) -> str | None:
        return _clamp_attribution_referrer(v)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, v: str) -> str:
        return _normalize_email(v)

    @field_validator("display_name")
    @classmethod
    def reject_blank_display_name(cls, v: str) -> str:
        # story #3758 — `display_name: str`(Optional 아님)이라 필드 자체 부재는 422로
        # 이미 막히지만, 빈 문자열/공백뿐인 값은 그 갭을 통과했다 — 그 통로로 이 라우터가
        # (예전엔) email 로컬파트 절반을 이름 자리에 지어냈다(member_resolver.py 5자리·
        # #3755와 같은 클래스). 원천에서 422로 거부해 그 폴백 자체를 필요 없게 만든다.
        stripped = v.strip()
        if not stripped:
            raise ValueError("display_name must not be blank")
        return stripped

    @field_validator("password")
    @classmethod
    def validate_password(cls, v: str) -> str:
        if len(v) < 8:
            raise ValueError("Password must be at least 8 characters long")
        categories = [
            bool(re.search(r"[A-Z]", v)),
            bool(re.search(r"[a-z]", v)),
            bool(re.search(r"\d", v)),
            bool(re.search(r"[^A-Za-z0-9]", v)),
        ]
        if sum(categories) < 3:
            raise ValueError(
                "Password must include at least 3 of: uppercase letters, lowercase letters, digits, special characters"
            )
        return v


class RefreshRequest(BaseModel):
    refresh_token: str


class LogoutRequest(BaseModel):
    refresh_token: str


class TotpVerifyRequest(BaseModel):
    code: str


class TotpDisableRequest(BaseModel):
    # story #3247 — 해제는 재검증 필수(AC1). 인증기 분실 시에도 끌 수 있어야 하니 두 경로
    # 중 하나(현행 TOTP 코드 또는 비밀번호)만 요구 — 상호배타 아님(둘 다 와도 code 우선
    # 검증), 둘 다 없으면 400.
    code: str | None = None
    password: str | None = None


class ForgotPasswordRequest(BaseModel):
    email: str

    @field_validator("email")
    @classmethod
    def normalize_email(cls, v: str) -> str:
        return _normalize_email(v)


class ResetPasswordRequest(BaseModel):
    token: str
    new_password: str

    @field_validator("new_password")
    @classmethod
    def validate_password(cls, v: str) -> str:
        if len(v) < 8:
            raise ValueError("Password must be at least 8 characters long")
        categories = [
            bool(re.search(r"[A-Z]", v)),
            bool(re.search(r"[a-z]", v)),
            bool(re.search(r"\d", v)),
            bool(re.search(r"[^A-Za-z0-9]", v)),
        ]
        if sum(categories) < 3:
            raise ValueError(
                "Password must include at least 3 of: uppercase letters, lowercase letters, digits, special characters"
            )
        return v


class ChangePasswordRequest(BaseModel):
    current_password: str
    new_password: str

    @field_validator("new_password")
    @classmethod
    def validate_password(cls, v: str) -> str:
        if len(v) < 8:
            raise ValueError("Password must be at least 8 characters long")
        categories = [
            bool(re.search(r"[A-Z]", v)),
            bool(re.search(r"[a-z]", v)),
            bool(re.search(r"\d", v)),
            bool(re.search(r"[^A-Za-z0-9]", v)),
        ]
        if sum(categories) < 3:
            raise ValueError(
                "Password must include at least 3 of: uppercase letters, lowercase letters, digits, special characters"
            )
        return v


class SetPasswordRequest(BaseModel):
    new_password: str

    @field_validator("new_password")
    @classmethod
    def validate_password(cls, v: str) -> str:
        if len(v) < 8:
            raise ValueError("Password must be at least 8 characters long")
        categories = [
            bool(re.search(r"[A-Z]", v)),
            bool(re.search(r"[a-z]", v)),
            bool(re.search(r"\d", v)),
            bool(re.search(r"[^A-Za-z0-9]", v)),
        ]
        if sum(categories) < 3:
            raise ValueError(
                "Password must include at least 3 of: uppercase letters, lowercase letters, digits, special characters"
            )
        return v


# ─── Helpers ──────────────────────────────────────────────────────────────────

async def _auto_accept_invitation(session: AsyncSession, user: User, invite_token: str) -> dict:
    """가입 시 invite_token이 있으면 해당 초대 자동 수락 + org_member 생성.

    canonical=OrgInvite(org_invites) 단일 경로. accept로 위임 → org_member 생성 +
    선택 프로젝트 project_access(granted) 부여 + status=accepted를 한 경로로 처리한다.
    (구 Invitation 테이블은 d3619e80 cutover로 제거 — #1307에서 pending 토큰 org_invites 이전 完.)

    story #3217(Referral 계측) — 반환값({"ok": bool, "org_id": str, ...})을 호출부에
    그대로 넘긴다. 기존 두 호출부(register/oauth_callback)는 이 반환값을 버렸었는데,
    이번에 "수락 성공 시에만" referral 귀속을 적용하려면 성공 여부를 알아야 한다.
    """
    from app.repositories.org_invite import OrgInviteRepository
    return await OrgInviteRepository(session).accept(invite_token, user.id, user.email)


def _apply_referral_attribution(user: User, accept_result: dict) -> None:
    """story #3217(AARRR·Referral 계측 A축·결정론 주신호) — invite_token 수락이
    **성공**했을 때만 결정론적 귀속을 쿠키 유래 signup_utm_*보다 **우선 적용**(override)
    한다. 초대 링크 자체가 유입 채널의 확정적 증거라 첫 방문 UTM/referrer 추론(story
    #3204 first-touch 쿠키)보다 신뢰도가 높다 — 그래서 "덮어쓴다"가 맞는 방향(먼저
    세팅된 쿠키 값이 있어도 이게 이긴다).

    수락 실패/토큰 무효(ok=False)면 호출 자체를 안 한다(무개입 — 기존 쿠키 경로 그대로,
    호출부에서 조건부로 호출)."""
    user.signup_utm_source = "referral"
    user.signup_utm_medium = "org_invite"
    user.signup_utm_campaign = accept_result.get("org_id")


# story 5216 (S2): a device-only account (`users.device_only` — made by an invitation for a person with no account here) is never found by the lookups below, so no sign-in, refresh, account switch,
# password reset or verification mail starts from it: the COLUMN says so, not the look of its address. It signs in only through the gateway's device session.
async def _get_user_by_email(session: AsyncSession, email: str) -> User | None:
    result = await session.execute(select(User).where(User.email == email, User.is_active.is_(True), User.device_only.is_(False)))
    return result.scalar_one_or_none()


async def _get_user_by_id(session: AsyncSession, user_id: uuid.UUID) -> User | None:
    result = await session.execute(select(User).where(User.id == user_id, User.is_active.is_(True), User.device_only.is_(False)))
    return result.scalar_one_or_none()


def _is_session_stale_after_password_change(user: User, session_started_at: object) -> bool:
    """story #3649(BE·보안·prod, 페드루 PO 確定 2026-09-07) — totp/disable의 password
    재검증 분기(PR#3634, 위 §3247 주석)가 이미 쓰던 "이 비밀번호가 이 세션이 시작된
    뒤에 심어졌나" 비교식을 공용 함수로 뺐다(refresh·switch-account·switch-project·
    switch-org 재발급 경로 4곳이 재사용 — 새 판정 로직 0). set-password confirm·
    change-password·reset-password 셋 다 password_set_at을 갱신하므로(그라운딩②
    확認 완료) 이 하나의 컬럼으로 세 경로 전부를 잡는다.

    password_set_at IS NULL(migration 0295 이전부터 비밀번호를 가진 기존 유저)은
    판정 대상 밖 — 과거 시점을 알 방법이 없어 백필은 거짓 신호(0290 locale과 동형
    논지, 무제약=무회귀). session_started_at이 없거나 int가 아니면(레거시 토큰·
    #3247 seam 이전 발급) totp/disable과 동일하게 fail-closed(세션 무효로 본다) —
    "판별 불가"를 "안전하다"로 해석하지 않는다(보안 결함 규율).

    story #3750(BE·보안·bug, 미르코 그라운딩 2026-09-09) — 좌변(`password_set_at.
    timestamp()`, 소수부 있는 float)과 우변(`session_started_at`, 토큰 클레임에
    실린 `int(datetime.now(...).timestamp())`, 초 단위 절삭)을 서로 다른 단위로
    비교했었다. 가입 핸들러가 `password_set_at`을 찍은 뒤(:671) flush·메타데이터
    조회 await를 거쳐 토큰을 발급하는데(:702), 그 처리가 같은 정수 초 안에
    끝나면 `1757437200.87 > 1757437200`이 True가 되어 방금 만든 세션이 "비밀번호
    변경 뒤 stale"로 오판됐다(로컬·CI처럼 처리가 빠른 환경에서 흔함) — refresh·
    switch-account·switch-project·switch-org 4곳이 이 함수를 공유해 강제
    재로그인으로 번졌다. 좌변도 같은 단위(초 절삭)로 맞춘다 — 클레임을 float로
    넓히는 대안은 토큰 계약 변경이라 안 한다. "같은 초에 세션이 시작됐다"는
    stale이 아니다(다음 초부터가 stale — 기존 보안 판정은 그대로 유지)."""
    if user.password_set_at is None:
        return False
    if not isinstance(session_started_at, int):
        return True
    return int(user.password_set_at.timestamp()) > session_started_at


# story 4778 — how many tokens of a chain `refresh_token()` follows (switch's token → rotated hops → the session's live token) before it gives up. Generous on purpose (one hop is a single indexed read, about 0.3 ms);
# a walk that uses it all without seeing an end answers «superseded» (unknown counts as alive: the cost of being wrong is one more ask of the client, which then gets the real answer — never a forced logout).
# Limit, on purpose: past this many hops (a switch followed by more than 63 refreshes inside the superseded window) a session whose newest token was logged out is answered «superseded» too; the cookies stay for that one answer
# and the next request, made with the cookies the browser then holds, gets the real REVOKED and clears them, so nothing is held alive. The cap is pinned to exactly 64 by `test_the_walk_reaches_exactly_sixty_four_hops_realdb`.
_SUPERSEDED_CHAIN_MAX_HOPS = 64


def _explicit_revoke_values(now: datetime) -> dict:
    """story #3649(BE·보안·prod 결함) — logout·set-password confirm·switch-project·
    switch-org·org_members 관리자 강제폐기(5곳) 전부 이 딕셔너리를 그대로 `.values()`
    에 넘긴다(단일 seam — 다섯 곳 흩어 두지 않는다). `expires_at`도 함께 내려 refresh()
    의 §2449 유예창(`expires_at > now()` 조건)이 명시 폐기 RT를 구조적으로 걸러낸다
    (원자 rotation UPDATE는 이 함수를 안 써 무접촉 — §2449 구제 그대로)."""
    return {"revoked_at": now, "expires_at": now}


# story 4782 (second PR) — «ending every session of a person» and «a token being issued from one of that person's sessions» must not run side by side. Both sides queue on ONE advisory
# transaction lock per person: an issuer (refresh · switch-account · switch-org · switch-project) takes it SHARED before it touches its source token, an all-device revoke
# (`_revoke_other_sessions` · the set-password confirmation) takes it EXCLUSIVE before it touches anything of the person. Whoever comes second waits for the other's transaction to end, so:
# the revoke first → the issuer finds its source token ended and is refused; the issuer first → its successor is committed before the revoke's statements run (every statement takes a fresh
# snapshot), so the revoke sees it and ends it. Before, a revoke that met the issuer's row lock waited, skipped the row and never saw the successor the issuer committed right after.
# Two-key form `(namespace, hash(user id))`: the other advisory locks of this code base use the one-key form, so they cannot meet this one. The lock is taken FIRST in every transaction that
# takes it (before the person's row is written · before any token row is touched) — a revoke holding the person's row while waiting for an issuer that waits for that row would be a deadlock.
_SESSION_LOCK_NAMESPACE = 47820001


async def _lock_person_sessions(session: AsyncSession, user_id: uuid.UUID, *, exclusive: bool) -> None:
    lock = func.pg_advisory_xact_lock if exclusive else func.pg_advisory_xact_lock_shared
    await session.execute(select(lock(_SESSION_LOCK_NAMESPACE, func.hashtext(str(user_id)))))


def _refresh_payload_user_id(payload: dict) -> uuid.UUID | None:
    """the person a (signature-checked) refresh token names; None when `sub` is not an id (such a token has no row, so there is nothing to queue behind)"""
    try:
        return uuid.UUID(str(payload.get("sub")))
    except (ValueError, TypeError):
        return None


async def _revoke_other_sessions(
    session: AsyncSession, user_id: uuid.UUID, keep_token_hash: str | None,
) -> tuple[int, uuid.UUID | None]:
    """story #4630 — end every session of this person except this one (password change · reset · «sign out everywhere else»).

    Returns (sessions ended, this session's live token id or None). «This session» is the live refresh token of THIS person
    whose hash is `keep_token_hash` — a token of someone else, a dead one or none at all keeps nothing (every session ends):
    the token can only narrow what stays, never reach another person's rows.

    Two passes, both through `_explicit_revoke_values`:
    ① live tokens → revoked (each one a signed-in device);
    ② tokens already revoked by a rotation but still inside the refresh grace window (§2449 — `expires_at` untouched by the
       rotation) → their window is closed too. Without it a device's previous token, rotated a moment ago, could fork a new
       session from that window after its live token was revoked. The kept token's own predecessor (`replaced_by` = it) keeps
       its window: that is this browser's own rotation race.

    Takes the person's session lock EXCLUSIVELY first (see `_lock_person_sessions`): an issuer in flight finishes before this runs, one that comes after finds its token ended."""
    await _lock_person_sessions(session, user_id, exclusive=True)
    now = datetime.now(timezone.utc)
    keep_id: uuid.UUID | None = None
    if keep_token_hash:
        keep_id = (await session.execute(
            select(RefreshToken.id).where(
                RefreshToken.user_id == user_id,
                RefreshToken.token_hash == keep_token_hash,
                RefreshToken.revoked_at.is_(None),
                RefreshToken.expires_at > now,
            )
        )).scalar_one_or_none()
    # a live sign-in = not revoked and not expired (an expired row never revoked is a sign-in already over — counting it
    # made «다른 로그인 {n}개» larger than what the person knows · Didi · Yuna 09:2xZ)
    live = [RefreshToken.user_id == user_id, RefreshToken.revoked_at.is_(None), RefreshToken.expires_at > now]
    if keep_id is not None:
        live.append(RefreshToken.id != keep_id)
    ended = await session.execute(update(RefreshToken).where(*live).values(**_explicit_revoke_values(now)))
    window = [RefreshToken.user_id == user_id, RefreshToken.revoked_at.is_not(None), RefreshToken.expires_at > now]
    if keep_id is not None:
        window.append(or_(RefreshToken.replaced_by.is_(None), RefreshToken.replaced_by != keep_id))
    await session.execute(update(RefreshToken).where(*window).values(expires_at=now))
    return ended.rowcount or 0, keep_id


# `revoked_at` is stamped by the app pod that ended the token, and pods' clocks differ by a little: along a chain it is monotonic only up to that skew. The time bound of
# `_close_grace_windows_leading_to` carries this much slack on top of the rotation window, so a hop stamped «too early» by a slow clock cannot end the walk while an older, still exploitable
# predecessor lies inside the window (codex 4782 round 5). The slack only widens the walk by the few rotations of one more minute. The premise of the 60 s: the app pods' clocks stay within
# that of each other (Cloud Run keeps them on NTP) — a skew beyond it can still leave one open window behind (a named limit in the PR, not a silent one).
_CHAIN_CLOCK_SLACK_SECONDS = 60


async def _close_grace_windows_leading_to(session: AsyncSession, user_id: uuid.UUID, token_id: uuid.UUID, now: datetime) -> int:
    """story 4782 — close the refresh grace window (§2449) of every token a rotation spent on the way TO `token_id`: its predecessor, the predecessor's predecessor…

    A logout ends the token it is given and nothing else. The tokens a refresh spent a moment before (`revoked_at` set · `expires_at` left, `replaced_by` pointing forward) stay
    exchangeable for `auth_refresh_chain_resolve_window_seconds`, so the logged-out session could fork a new pair from them (`_revoke_other_sessions` closes such windows for its roads;
    plain logout did not). Walks `replaced_by` backwards through rows in any state, as far back as a window can still be open (see the bound below) — an intermediate already closed must not hide an older one still open — and lowers `expires_at` of the
    ones still open through the same seam as every explicit end. Returns how many windows it closed.

    Residuals (named in the PR): (1) only the chain that leads TO the presented token is walked here — the lineage AFTER it (a logout sent with a cookie a refresh had already rotated out) is
    `_end_sessions_following`; the child of a rotation race LOSER (`won_atomic_rotation` false, §2449) has no predecessor pointing at it, so logging it out closes nothing behind it;
    (2) the winner's `replaced_by` is written in the rotation's own transaction (`_store_refresh_token`), so it is committed with the successor — a logout with the new token cannot cross it."""
    # one recursive statement, no hop cap — and bounded by TIME instead: a window can only be open for a token a rotation ended inside `auth_refresh_chain_resolve_window_seconds`
    # (`revoked_at` newer than that; the refresh straggler test is the same), and a chain's `revoked_at` only grows toward the tip, so the first row older than the window ends the walk —
    # nothing behind it is exploitable. A row whose own window is already CLOSED (an explicit end by a switch · by a logout-others) is still walked through: an older one behind it can be
    # open. So the bound is `revoked_at`, never `expires_at > now`. Measured on real PG (one person, 13 000 token rows, a chain of 3 000 of which 100 are inside the window): unbounded 1 902 ms,
    # bounded 38 ms; a chain made long on purpose (rotations are free) cannot make a logout slow, and so cannot make it fail on a statement timeout. `UNION` (not `UNION ALL`) drops repeated rows,
    # so a corrupted `replaced_by` loop ends by itself. Every hop is read through the `user_id` index (there is none on `replaced_by`; a chain never crosses persons).
    cutoff = now - timedelta(seconds=settings.auth_refresh_chain_resolve_window_seconds + _CHAIN_CLOCK_SLACK_SECONDS)
    leading = select(RefreshToken.id).where(
        RefreshToken.user_id == user_id, RefreshToken.replaced_by == token_id, RefreshToken.revoked_at > cutoff,
    ).cte("grace_chain", recursive=True)
    chain = leading.union(select(RefreshToken.id).where(
        RefreshToken.user_id == user_id, RefreshToken.replaced_by == leading.c.id, RefreshToken.revoked_at > cutoff,
    ))
    result = await session.execute(
        update(RefreshToken)
        .where(RefreshToken.id.in_(select(chain.c.id)), RefreshToken.expires_at > now)
        .values(expires_at=now)  # only the window closes (as `_revoke_other_sessions` does); the time the rotation ended it stays
    )
    return result.rowcount or 0


_FORWARD_WALK_MAX_HOPS = 256  # a lineage seen from a stale cookie is a few rotations; the cap only keeps the cost of a logout bounded however long a chain somebody made


def _forward_lineage(user_id: uuid.UUID, token_id: uuid.UUID):
    """the recursive statement both forward walks share: `token_id` and what a rotation made from it, hop by hop along `replaced_by` (a person's rows only, depth-capped, `UNION` drops a repeated row)."""
    start = select(RefreshToken.id, RefreshToken.replaced_by, literal(0).label("depth")).where(
        RefreshToken.user_id == user_id, RefreshToken.id == token_id,
    ).cte("session_forward", recursive=True)
    return start.union(select(RefreshToken.id, RefreshToken.replaced_by, (start.c.depth + 1).label("depth")).where(
        RefreshToken.user_id == user_id, RefreshToken.id == start.c.replaced_by, start.c.depth < _FORWARD_WALK_MAX_HOPS,
    ))


async def _families_of_lineage(session: AsyncSession, user_id: uuid.UUID, token_id: uuid.UUID) -> list[uuid.UUID]:
    """story 4782 (third PR) — the families that the token and what a rotation made from it belong to. Read AFTER the person's session lock was taken: a rotation that was in flight has committed — its
    family included (a token from before migration 0468 gets its family at that rotation) — so the value is never the stale one from before the wait. Usually one; more than one when old pods (no family
    written) and new pods rotated the same session in turn: the rows each family holds are the session's too."""
    forward = _forward_lineage(user_id, token_id)
    rows = await session.execute(
        select(RefreshToken.family_id).where(RefreshToken.id.in_(select(forward.c.id)), RefreshToken.family_id.is_not(None)).distinct()
    )
    return list(rows.scalars().all())


async def _end_sessions_following(session: AsyncSession, user_id: uuid.UUID, token_id: uuid.UUID, now: datetime) -> int:
    """story 4782 (second PR) — end what a rotation made FROM `token_id` (its successor, the successor's successor…): the same session, further along; and close the grace windows of the rotated ones.

    A logout presents the cookie it has; a refresh that won the race a moment earlier has already rotated that token out and stored the next one, so ending only the presented token ends nothing and
    leaves the session alive. Follows `replaced_by` forward (the link is committed with the successor — see `_store_refresh_token`) and (a) ends the live rows of the chain through the one revoke seam,
    (b) closes the refresh grace window of every row of it that a rotation had ended BEFORE this logout (`revoked_at` set and not THIS logout's own stamp `now` — a pod with a fast clock may have stamped it later than `now`: the presented token itself and the hops between it and the live end — a rotated
    row keeps its expiry for the window of §2449, and a refresh with it would fork a new pair of the session that was just logged out). Bounded by hops, not by a clock: a rotation paused for minutes
    commits a successor whose `created_at` is the start of its transaction. `UNION` + the depth cap end a corrupted loop. Read through the `user_id` index. Returns how many it ended in (a).

    Residual (named in the PR): the cap is a SECURITY limit too, not only a cost one — a logout whose cookie is more than `_FORWARD_WALK_MAX_HOPS` rotations behind the session's live end does not end or
    window-close the part of the lineage beyond the cap (a cookie that stale does not come from a browser that is still refreshing it)."""
    forward = _forward_lineage(user_id, token_id)
    ended = await session.execute(
        update(RefreshToken)
        .where(RefreshToken.id.in_(select(forward.c.id)), RefreshToken.id != token_id, RefreshToken.revoked_at.is_(None), RefreshToken.expires_at > now)
        .values(**_explicit_revoke_values(now))
    )
    await session.execute(
        update(RefreshToken)
        .where(RefreshToken.id.in_(select(forward.c.id)), RefreshToken.revoked_at.is_not(None), RefreshToken.revoked_at != now, RefreshToken.expires_at > now)
        .values(expires_at=now)  # only the window closes (as `_revoke_other_sessions` does); the time the rotation ended it stays
    )
    return ended.rowcount or 0


async def _end_session_family(session: AsyncSession, user_id: uuid.UUID, family_id: uuid.UUID, now: datetime) -> int:
    """story 4782 (third PR) — end the whole FAMILY of a sign-in's tokens: every row of this person that carries `family_id` (a rotation inherits it from the token it continues — winner, race-loser fork,
    switch). Live rows end through the one revoke seam (`_explicit_revoke_values`); rows a rotation ended earlier lose the rest of their refresh grace window (§2449: `expires_at` goes down, the time
    the rotation ended them stays; this statement's own stamp `now` is excluded as in `_end_sessions_following`). One statement each over `(user_id, family_id)` — no walk, no hop cap, no clock — so a
    logout sent with ANY token of the session ends a fork nothing points at, and a stolen fork does not outlive the owner's logout. `user_id` is part of the key: a family never crosses persons
    (and another sign-in of the same person is another family). Rows from before migration 0468 have no family: the callers still walk for those. Returns how many LIVE rows it ended."""
    ended = await session.execute(
        update(RefreshToken)
        .where(RefreshToken.user_id == user_id, RefreshToken.family_id == family_id, RefreshToken.revoked_at.is_(None), RefreshToken.expires_at > now)
        .values(**_explicit_revoke_values(now))
    )
    await session.execute(
        update(RefreshToken)
        .where(RefreshToken.user_id == user_id, RefreshToken.family_id == family_id, RefreshToken.revoked_at.is_not(None), RefreshToken.revoked_at != now, RefreshToken.expires_at > now)
        .values(expires_at=now)
    )
    # the family id is the id of its FIRST token (a sign-in's own token · the legacy token a rotation started the family at): the tokens a rotation spent on the way TO it are not in the family when they were
    # made by pods that wrote none (a mixed fleet) — their grace windows close here, bounded by the same rotation window as every backward walk (codex 4782 third PR round 2).
    await _close_grace_windows_leading_to(session, user_id, family_id, now)
    return ended.rowcount or 0


async def _retire_orphan_branches(session: AsyncSession, user_id: uuid.UUID, family_id: uuid.UUID | None, keep_id: uuid.UUID, now: datetime) -> int:
    """story 4915 — end the orphan branches of a sign-in: the LIVE tokens of this family that were never rotated (`replaced_by` NULL) and were made more than `auth_orphan_branch_min_age_seconds` ago, `keep_id`
    (the token this very rotation just made) excepted. They are what a rotation race LOSER's fork (§2449) and a lost answer leave behind: no cookie holds them any more, yet each lives 30 days (dev: 1,565
    such branches · one family with 879 live tokens). Called only by a refresh WINNER, in the same transaction as the rotation, so a family cleans itself on its own next refresh.
    What it does NOT touch: a token younger than the age (a second hand may rest for hours — two hands that both go on using the cookie they were given exist in the data, one rested 125 minutes — so the age is 24 h) · another
    family · another person (`user_id` is part of the key) · rows already ended · `keep_id`. The end is the EXPLICIT one (`_explicit_revoke_values`): a rotation-style end would leave the §2449 grace window
    open and the orphan could fork one more branch. Rows another transaction holds are skipped (`SKIP LOCKED`), never waited for: two rotations of one family that meet each other's rows would deadlock.
    Returns how many it ended."""
    min_age = settings.auth_orphan_branch_min_age_seconds
    if min_age <= 0 or family_id is None:  # a row without a family (before migration 0468) belongs to no family: `family_id IS NULL` would be every such row of the person
        return 0
    orphans = (
        select(RefreshToken.id)
        .where(
            RefreshToken.user_id == user_id,
            RefreshToken.family_id == family_id,
            RefreshToken.id != keep_id,
            RefreshToken.revoked_at.is_(None),
            RefreshToken.replaced_by.is_(None),
            RefreshToken.expires_at > now,
            RefreshToken.created_at < now - timedelta(seconds=min_age),
        )
        .with_for_update(skip_locked=True)
    )
    ended = await session.execute(
        update(RefreshToken).where(RefreshToken.id.in_(orphans)).values(**_explicit_revoke_values(now))
    )
    return ended.rowcount or 0


async def _was_superseded_by_a_switch(session: AsyncSession, row: object | None, now: datetime) -> bool:
    """story 4778 (AC2b) · 4782 — was this token ended by a SWITCH a moment ago, with a session that lives on at the end of its chain?

    A switch ends the token it is given explicitly (`expires_at` lowered to `revoked_at` with it) and points `replaced_by` at the token it issued. The session did not die: it moved on, and a
    request that left with the old token before the new one was saved is only late. `row` carries `user_id · revoked_at · expires_at · replaced_by` of the token as presented (None = unknown token).
    The ONE walk both roads use: `refresh_token` answers `TOKEN_SUPERSEDED` on True (the BFF keeps the cookies), and the switches (`_claim_switching_session`) refuse with the same word — a
    late switch must not be told «dead» when the late refresh is told «moved on».

    True only inside `auth_refresh_superseded_window_seconds`, and only while the session is still alive at the END of the chain: follow `replaced_by` from the switch's token through tokens a refresh
    has rotated since (revoked but still inside their grace window: `expires_at` in the future) to the live one. An end that moved NOWHERE (a logout · password change · admin revoke: `expires_at` closed,
    no `replaced_by`) stops the walk — the session is over; an end WITH a successor is followed to it: a switch closes `expires_at` of the token it ended too (the explicit end) and links the token it
    issued (so a second switch inside the window does not hide the session behind the first one's token), and `_revoke_other_sessions` · the logout (`_close_grace_windows_leading_to`) close the grace
    window of a rotated token while its link stays. «revoked earlier, expires later than that» is not the test either way. The walk is capped (`_SUPERSEDED_CHAIN_MAX_HOPS`); a walk that uses the whole
    cap without seeing an end answers «alive» (unknown → alive: one more ask of the client, never a forced logout)."""
    if (
        row is None or row.revoked_at is None or row.replaced_by is None
        or row.expires_at > row.revoked_at  # not an explicit end (a rotation leaves `expires_at` alone)
        or row.revoked_at <= now - timedelta(seconds=settings.auth_refresh_superseded_window_seconds)
    ):
        return False
    session_alive = False
    hop_id = row.replaced_by
    for _ in range(_SUPERSEDED_CHAIN_MAX_HOPS):
        hop = (await session.execute(
            select(RefreshToken.user_id, RefreshToken.revoked_at, RefreshToken.expires_at, RefreshToken.replaced_by).where(RefreshToken.id == hop_id)
        )).first()
        if (
            hop is None or hop.user_id != row.user_id
            or (hop.expires_at <= now and hop.replaced_by is None)  # an end that moved nowhere
            or (hop.revoked_at is None and hop.expires_at <= now)  # a live token that simply expired (the line above already catches it, since a live token links nothing; this one only guards a damaged row)
        ):
            break  # gone · another person's · over
        if hop.revoked_at is None:
            session_alive = True
            break
        if hop.replaced_by is None:
            # revoked, no successor linked: a rotation whose successor is not (yet) named — a rotation race LOSER's fork leaves no link, and a token ended before the link moved into the rotation's own
            # transaction (story 4782, second PR) has none — while it is recent: the session is moving on, not over; an old dead end is nothing to move on to. Wrongly «alive» costs one more ask of the client (the window ends in seconds); wrongly «dead» logs a live person out.
            session_alive = hop.revoked_at > now - timedelta(seconds=settings.auth_refresh_superseded_window_seconds)
            break
        hop_id = hop.replaced_by
    else:
        session_alive = True  # the cap ran out before an end was seen: unknown → alive
    return session_alive


async def _claim_switching_session(
    session: AsyncSession, user: User, refresh_token: str | None, *, route: str, successor_id: uuid.UUID,
) -> JSONResponse | None:
    """story 4782 (was `_revoke_switching_session`, story #4400) — a switch (switch-org · switch-project) starts from ONE live session: the refresh token it is given. None = go on
    (that token is now ended and points at `successor_id`, the token this switch issues in the same transaction); a response = refused (401, nothing written).

    Why: the old function ended whatever matched and went on whatever the row count was. A token that was already ended (a logout · «sign out everywhere else» · an administrator's removal)
    matched 0 rows, and with no token sent it ended every live token (there were none) and went on — so the access token left over after a revoke (up to 60 minutes) bought a new
    30-day refresh token. A switch is not a way around a renewal: it needs the same standing a renewal needs.

    The token must be this person's and (a) live — not ended, not past `expires_at` — or (b) the one rotation straggler `refresh_token` also honours (a rotation ended it, `expires_at` was
    left, inside `auth_refresh_chain_resolve_window_seconds`: a tab whose refresh and switch crossed — the switch goes on, ends nothing). `rowcount == 0` alone is not the test: (b) is also 0 rows.
    Anything else is an END of the session — a logout · logout-others · a password change · an administrator · a switch that already moved on · expiry — and is refused: `TOKEN_SUPERSEDED`
    when a switch moved it on a moment ago and the successor lives (the client renews; it is not a sign-out), otherwise `TOKEN_REVOKED`. No token sent = nothing to switch from = `TOKEN_REVOKED`
    (the web BFF always sends its cookie's token; the all-device fallback for web pods older than the backend is gone — 0 callers left, story 4782).

    Call it BEFORE the handler writes anything of the person's (`last_org_id` · `last_project_id`): `get_db` commits when the handler returns, a refusal included.

    The person's session lock is taken SHARED first (`_lock_person_sessions`): an all-device revoke either ran before (this token is then ended and refused) or waits until the successor is committed."""
    await _lock_person_sessions(session, user.id, exclusive=False)
    now = datetime.now(timezone.utc)

    def _refuse(code: str, message: str, reason: str) -> JSONResponse:
        logger.info(
            "auth switch refused", extra={"structured": {"event": "switch_refused", "route": route, "reason": reason}},  # no user id · no token
        )
        return _err(code, message, 401)

    if not refresh_token:
        return _refuse("TOKEN_REVOKED", "Refresh token revoked or expired", "no_token")
    token_hash = hash_token(refresh_token)
    values = _explicit_revoke_values(now)
    values["replaced_by"] = successor_id  # story 4778 (AC2b): the pointer that lets a late refresh with the old token be told `TOKEN_SUPERSEDED`
    claimed = await session.execute(
        update(RefreshToken)
        .where(
            RefreshToken.user_id == user.id, RefreshToken.token_hash == token_hash,
            RefreshToken.revoked_at.is_(None), RefreshToken.expires_at > now,
        )
        .values(**values)
    )
    if claimed.rowcount:
        return None
    row = (await session.execute(
        select(RefreshToken.user_id, RefreshToken.revoked_at, RefreshToken.expires_at, RefreshToken.replaced_by)
        .where(RefreshToken.user_id == user.id, RefreshToken.token_hash == token_hash)
    )).first()
    # a fresh clock, not the one above: a request that ended this token while we waited took its `now` at ITS start — which can be later than ours — and an explicit end sets `expires_at` to
    # that moment. With our older `now` the row looked «still ahead» and the second of two crossing switches went on with a token the first had just ended (codex 4782 round 1).
    now = datetime.now(timezone.utc)
    if (
        row is not None and row.revoked_at is not None
        and row.expires_at > row.revoked_at  # a rotation leaves `expires_at` alone; every explicit end (a switch · a logout · the others) sets it equal to `revoked_at`
        and row.expires_at > now
        and row.revoked_at > now - timedelta(seconds=settings.auth_refresh_chain_resolve_window_seconds)
    ):
        return None  # the rotation straggler
    if await _was_superseded_by_a_switch(session, row, now):
        return _refuse("TOKEN_SUPERSEDED", "Refresh token superseded by a newer session token", "superseded")
    return _refuse("TOKEN_REVOKED", "Refresh token revoked or expired", "unknown" if row is None else "ended")


_PROVIDER_ID_COLUMNS = ("google_id", "github_id", "apple_id")


async def _reclaim_unproved_account(
    session: AsyncSession, user: User, *, keep_provider: tuple[str, str] | None = None, new_password_hash: str | None = None,
    ip_address: str | None = None, why: str,
) -> datetime | None:
    """story 4725 — the moment a mailbox is PROVED for an account that had not been proved before, everything that account held or made from before the proof
    is dropped, because nothing says who made it (PO 2026-10-17, decisions 1 + 2). One transaction with the caller's commit:
    - the account: verified; the password cleared (a mailed reset sets the new one in the same statement); every provider identity untied except `keep_provider`
      (the one that has just proved the address); the two-factor secret and the failed-login counters cleared;
    - every sign-in: live refresh tokens AND their grace windows, and EVERY ACCESS TOKEN already issued — through the per-user cut-off epoch
      (`auth_migrations.auth_valid_after`, checked on every request by `_reject_if_before_cutover`), so one guard covers every route (two-factor setup, key
      issuing, setup codes, phone registration…) instead of a check on each. The epoch is the last instant of the CURRENT second: a token carries whole seconds
      (`iat`), so a token minted in the same second as the reclaim is refused too; a session made after the next second begins passes (the caller waits for
      that second — `_wait_for_second_after`);
    - what the account made before the proof: its personal API keys, the agents it created and their keys, the project keys it created, the phones it registered,
      the desktop setups it confirmed (with their device tokens), its pending sign-in hand-over codes.
    The account itself and what it owns stay (organizations, memberships). Returns the epoch, or None when the account was already proved (another proof got there
    first — the UPDATE is conditional, so two overlapping proofs do not erase each other).
    Named residuals: (1) a request of the old session that is IN FLIGHT while this transaction is still open can pass the cut-off check (the row is not visible yet) and
    commit a lasting credential between this transaction's statements and its commit — a window of milliseconds; (2) an event stream a person's session already
    opened ends by its own 90-second lifespan (a person's stream has no per-request recheck), after which it cannot reconnect; (3) a delegated support-gateway
    token minted from the old session lives out its own 300-second TTL (the route that mints one is behind the cut-off, so none can be minted after the reclaim);
    (4) an account in the Firebase-migration state `reset_required` stays rejected on every token by that state, as before — the reclaim does not change migration state."""
    from datetime import timedelta

    from app.models.api_key import ApiKey
    from app.models.auth_identity import AuthIdentity, AuthMigration
    from app.models.desktop_relay import DesktopDeviceToken
    from app.models.desktop_setup import DesktopSetup
    from app.models.human_api_key import HumanApiKey
    from app.models.oauth_handoff_code import OAuthHandoffCode
    from app.models.project_api_key import ProjectApiKey
    from app.models.agent_permission import RemoteDevice
    from sqlalchemy.dialects.postgresql import insert as _pg_insert

    # what the account held BEFORE this runs (the ORM-enabled UPDATE below would also refresh the loaded object): the notice says only what was really cut
    # (locked FOR UPDATE: the row is read and then overwritten in this one transaction, so a concurrent two-factor / provider / password change cannot slip in between
    # and leave the notice naming a state that was not the one cut)
    await _lock_person_sessions(session, user.id, exclusive=True)  # story 4782 (second PR): BEFORE the person's row is locked below — the revoke further down takes the same lock, and an issuer holds it while it writes that row
    pre = (await session.execute(
        select(User.hashed_password, User.google_id, User.github_id, User.apple_id, User.totp_enabled, User.totp_secret).where(User.id == user.id).with_for_update()
    )).one()
    pre_providers = dict(zip(_PROVIDER_ID_COLUMNS, (pre.google_id, pre.github_id, pre.apple_id)))
    now = datetime.now(timezone.utc)
    values: dict = {
        "email_verified": True,
        "hashed_password": new_password_hash or "",
        "password_set_at": now,
        "totp_enabled": False, "totp_secret": None, "totp_last_timestep": None, "totp_fail_count": 0, "totp_locked_until": None,
        "login_fail_count": 0, "login_locked_until": None,
    }
    for col in _PROVIDER_ID_COLUMNS:
        values[col] = None
    if keep_provider is not None:
        values[f"{keep_provider[0]}_id"] = keep_provider[1]
    claimed = await session.execute(
        update(User).where(User.id == user.id, User.email_verified.is_(False)).values(**values).returning(User.id)
    )
    if claimed.scalar_one_or_none() is None:
        return None
    ended, _ = await _revoke_other_sessions(session, user.id, None)

    human_members = select(Member.id).where(Member.user_id == user.id)
    agents = select(Member.id).where(Member.owner_member_id.in_(human_members))
    keys_cut = (await session.execute(update(HumanApiKey).where(HumanApiKey.member_id.in_(human_members), HumanApiKey.revoked_at.is_(None)).values(revoked_at=now))).rowcount or 0
    keys_cut += (await session.execute(update(ApiKey).where(or_(ApiKey.member_id.in_(agents), ApiKey.team_member_id.in_(agents)), ApiKey.revoked_at.is_(None)).values(revoked_at=now))).rowcount or 0
    keys_cut += (await session.execute(update(ProjectApiKey).where(ProjectApiKey.created_by == user.id, ProjectApiKey.revoked_at.is_(None)).values(revoked_at=now))).rowcount or 0
    phones_cut = (await session.execute(update(RemoteDevice).where(RemoteDevice.member_id.in_(human_members), RemoteDevice.revoked_at.is_(None)).values(revoked_at=now))).rowcount or 0
    from app.services import desktop_record_handoff

    await desktop_record_handoff.forget_phones(session, select(RemoteDevice.id).where(RemoteDevice.member_id.in_(human_members)))  # story 4978: a revoked key takes what was addressed to it or put by it, on whatever computer
    # story #4733 — the computers to cut are row-locked in id order FIRST (a report in flight on one finishes before we go on; the order is the one `forget` and the
    # other lock takers use, so two cut-offs cannot deadlock), then exactly those rows are revoked and exactly those lose their clock view: a computer confirmed
    # after the lock is neither cut nor forgotten
    cut_ids = list((await session.execute(
        select(DesktopSetup.id).where(DesktopSetup.confirmed_by == user.id, DesktopSetup.revoked_at.is_(None)).order_by(DesktopSetup.id).with_for_update(key_share=True)  # NO KEY UPDATE (5157 H): only non-key columns are written, so no clash with child-row FK KEY SHARE
    )).scalars().all())
    # story 5157 (H): the token rows are revoked only AFTER the computers' rows are held — the one lock order of a computer's rows (setup row first, token rows after; `desktop_relay.lock_device_row`).
    # Before, the tokens were revoked first and the lock came after: a report in flight (setup row, then token row) and this cut-off (token row, then setup row) could deadlock.
    if cut_ids:
        await session.execute(update(DesktopDeviceToken).where(DesktopDeviceToken.setup_id.in_(cut_ids), DesktopDeviceToken.revoked_at.is_(None)).values(revoked_at=now))
    computers_cut = (await session.execute(update(DesktopSetup).where(DesktopSetup.id.in_(cut_ids)).values(revoked_at=now, revoked_reason="account_reclaimed"))).rowcount or 0 if cut_ids else 0
    from app.services import desktop_clock

    await desktop_clock.forget(session, cut_ids)
    from app.services import desktop_changes, desktop_direct, desktop_files

    from app.services.desktop_relay import forget_prompts

    await forget_prompts(session, cut_ids)  # story 4976 — nor the words of an instruction a cut-off computer still holds
    await desktop_changes.forget(session, cut_ids)  # story #4951 — no changed-file list stays for a computer cut off (the default lock: asked again on rows this transaction already holds — nothing waits)
    await desktop_files.forget(session, cut_ids)  # story 4983 — nor a sealed files answer
    await desktop_direct.forget(session, cut_ids)  # story 4993 — nor a sealed answer to an ask for a direct door
    from app.services import desktop_record_handoff

    await desktop_record_handoff.forget(session, cut_ids)  # story 4978 — nor a sealed record-key handoff for a computer cut off
    await session.execute(update(OAuthHandoffCode).where(OAuthHandoffCode.user_id == user.id, OAuthHandoffCode.consumed_at.is_(None)).values(consumed_at=now))
    # the cut-off: the last microsecond before the NEXT whole second (tokens carry whole seconds)
    # written LAST (after every revocation above): a slow reclaim that crosses a second must not leave the cut-off earlier than the end of its own work
    epoch = datetime.now(timezone.utc).replace(microsecond=0) + timedelta(seconds=1) - timedelta(microseconds=1)
    upsert = _pg_insert(AuthMigration).values(user_id=user.id, state="legacy", auth_valid_after=epoch)
    stored_epoch = (await session.execute(upsert.on_conflict_do_update(
        index_elements=[AuthMigration.user_id],
        set_={"auth_valid_after": func.greatest(AuthMigration.auth_valid_after, upsert.excluded.auth_valid_after)},
    ).returning(AuthMigration.auth_valid_after))).scalar_one()
    # Firebase identities linked to the account are provider identities too (codex 01a1478d): untied with the others
    # only ACTIVE links count as «cut» (an already-unlinked historical row is deleted too but was not a way in)
    identities_cut = sum(1 for (unlinked_at,) in (await session.execute(delete(AuthIdentity).where(AuthIdentity.user_id == user.id).returning(AuthIdentity.unlinked_at))).all() if unlinked_at is None)
    # story 4725 decision 2: the «show it once» mark — what was REALLY cut (a notice that says «cut» for what never existed would be false); nothing when nothing was
    cut: list[str] = []
    if ended:
        cut.append("sessions")
    if identities_cut or any(pre_providers.values()):
        cut.append("providers")
    if pre.totp_enabled or pre.totp_secret:
        cut.append("two_step")
    if keys_cut:
        cut.append("keys")
    if phones_cut:
        cut.append("phones")
    if computers_cut:
        cut.append("computers")
    password_cleared = bool(pre.hashed_password) and new_password_hash is None
    if cut or password_cleared:
        await session.execute(update(User).where(User.id == user.id).values(reclaim_notice={"cut": cut, "password_cleared": password_cleared}))
    await _write_audit(session, "unverified_account_reclaimed", user_id=user.id, ip_address=ip_address, detail=f"{why}; sessions_ended={ended}")
    return stored_epoch


async def _wait_for_second_after(epoch: datetime) -> None:
    """A session made right after a reclaim must carry an `iat` later than the cut-off. `iat` is whole seconds and the check rejects `iat <= cut-off`, so the
    first safe instant is the first whole second STRICTLY after the cut-off (whatever its fraction — an older, larger epoch may carry arbitrary microseconds): wait
    until the clock is past it, at most 2 s (a cut-off far in the future is an operational state this wait cannot fix and must not turn into a long sleep)."""
    import asyncio
    from datetime import timedelta

    target = epoch.replace(microsecond=0) + timedelta(seconds=1)
    wait = (target - datetime.now(timezone.utc)).total_seconds() + 0.02
    if wait > 0:
        await asyncio.sleep(min(wait, 2.0))


_ROLE_RANK: dict[str, int] = {"owner": 4, "admin": 3, "manager": 2, "member": 1}


async def _user_projects_claim(user: User, session: AsyncSession) -> list[dict]:
    """JWT projects 클레임(전환 UI/알림용) — 사용자의 active team_member project 전량(org 무관).
    org owner/admin은 project role을 org role로 상속(effective)."""
    from app.models.team import TeamMember

    org_roles = await session.execute(
        select(OrgMember.org_id, OrgMember.role).where(
            OrgMember.user_id == user.id, OrgMember.deleted_at.is_(None),
        )
    )
    org_role_map = {str(r[0]): r[1] for r in org_roles.all()}

    def _eff(project_role: str, org_id_str: str) -> str:
        org_r = org_role_map.get(org_id_str, "")
        return org_r if _ROLE_RANK.get(org_r, 0) > _ROLE_RANK.get(project_role, 0) else project_role

    rows = await session.execute(
        select(TeamMember).where(
            or_(TeamMember.user_id == user.id, TeamMember.id == user.id),
            TeamMember.is_active.is_(True),
        )
    )
    return [
        {"id": str(m.project_id), "org_id": str(m.org_id), "role": _eff(m.role, str(m.org_id))}
        for m in rows.scalars().all()
    ]


async def _resolve_explicit_app_metadata(
    user: User, session: AsyncSession, project_id: uuid.UUID, org_id: uuid.UUID | None
) -> dict:
    """908075db 단계1: 명시 의도(접근 가능 확인된 project)로 app_metadata 해소 — 추측 없음.

    role = team_member(휴먼, 있으면 owner/admin org role 상속) > org_member role > 'member'.
    org_id는 project.org_id를 진실로(미지정/불일치 보정). side-effect(last_project_id 갱신) 없음 —
    호출부 책임(단계2 정합). has_project_access(35a0691e grant-aware)로 접근 확인된 뒤에만 호출."""
    from app.models.team import TeamMember

    proj_org = (
        await session.execute(select(Project.org_id).where(Project.id == project_id).limit(1))
    ).scalar_one_or_none()
    resolved_org = proj_org or org_id

    tm = (
        await session.execute(
            select(TeamMember).where(
                TeamMember.project_id == project_id,
                or_(TeamMember.user_id == user.id, TeamMember.id == user.id),
                TeamMember.is_active.is_(True),
            ).limit(1)
        )
    ).scalar_one_or_none()
    om_role = (
        (
            await session.execute(
                select(OrgMember.role).where(
                    OrgMember.user_id == user.id,
                    OrgMember.org_id == resolved_org,
                    OrgMember.deleted_at.is_(None),
                ).limit(1)
            )
        ).scalar_one_or_none()
        if resolved_org is not None
        else None
    )
    if tm is not None:
        # owner/admin org role 상속(effective) — _user_projects_claim _eff와 동일 기준.
        role = om_role if _ROLE_RANK.get(om_role or "", 0) > _ROLE_RANK.get(tm.role, 0) else tm.role
    else:
        role = om_role or "member"  # grant-only — org role(없으면 member)

    return {
        "org_id": str(resolved_org) if resolved_org else "",
        "project_id": str(project_id),
        "role": role,
        "projects": await _user_projects_claim(user, session),
    }


def _persist_resolved_context(user: User, md: dict) -> None:
    """908075db 단계2: flag-on 시 _build_app_metadata가 user를 mutate하지 않고 순수 해소만 하므로,
    login/refresh 호출부가 해소 결과(md)를 user.last_project_id/last_org_id에 명시 영속한다(책임 이관).

    project_id 비면(접근 가능 project 없음) last_project_id=None으로 stale 제거. org_id는 있으면만
    갱신(빈 dict {} 해소 시 last_org_id 유지). 추측 없이 deterministic 해소 결과만 영속."""
    pid = md.get("project_id") or None
    user.last_project_id = uuid.UUID(pid) if pid else None
    oid = md.get("org_id") or None
    if oid:
        user.last_org_id = uuid.UUID(oid)


def pending_invite_auto_accept_allowed(user: User) -> bool:
    """story 4722 — the ONE place that decides whether signing in / up may turn a pending invite for this e-mail into a membership.

    The fallback in `_build_app_metadata` finds an invite by the user's e-mail ADDRESS. An address typed into the sign-up form proves nothing about
    who reads that mailbox, so the fallback runs only for an account whose mailbox was proved: `email_verified` (the verify-mail link, or an OAuth
    provider that said the address is verified — `oauth_callback`). The other proof is the invite LINK itself: a token the invitee holds goes through
    `_auto_accept_invitation` / `POST /api/v2/invites/accept`, never through this fallback. An unproved account leaves the invite pending and gets no
    context of that organization in its token. All four roads (sign-up, sign-in, OAuth callback, refresh of a person with no organization) call
    `_build_app_metadata`, so this is the single gate for them."""
    return bool(getattr(user, "email_verified", False))


async def _build_app_metadata(
    user: User, session: AsyncSession, org_id: uuid.UUID | None = None,
    project_id: uuid.UUID | None = None,
) -> dict:
    """JWT app_metadata 구성. org_id 지정 시(switch-org 등) 프로젝트 해소를 **그 org로 스코프**해
    cross-org 옛 프로젝트 주입을 차단한다(0746 leak fix).

    org_id 미지정(refresh/login)이면 **user.last_org_id**(현재 org source-of-truth)로 스코프 —
    refresh가 org 컨텍스트가 없어 0-project org 전환 후 cross-org 옛 프로젝트를 재주입하던 leak 차단.
    last_org_id도 없으면(최초 로그인) 기존 cross-org fallback으로 home org 결정.

    project_id(switch target 등 명시 의도)는 908075db 단계1 명시존중 분기 입력 — flag on일 때만 사용."""
    from app.models.team import TeamMember

    # org_id 미지정 시 현재 org(last_org_id)로 스코프 — refresh/login이 현재 org 유지(0746 후속)
    if org_id is None:
        org_id = getattr(user, "last_org_id", None)

    # 908075db 단계1(flag-gated): 명시 의도 존중. project_id(switch target) 또는 저장된 last_project_id에
    # has_project_access(35a0691e grant-aware: team_member 휴먼 ∪ grant ∪ owner/admin) 있으면 추측 fallback
    # 타지 않고 그 project로 해소. flag off(기본)면 통째 skip → 기존 거동 100% 유지(회귀 0). grant-only
    # 명시 전환이 가장-오래된-team_member로 무효화되던 근본(2026-06-01 switch 인시던트)을 명시존중으로 해소.
    if settings.build_app_metadata_defallback:
        explicit_pid = project_id or getattr(user, "last_project_id", None)
        if explicit_pid is not None and await has_project_access(
            session, user.id, explicit_pid, org_id
        ):
            return await _resolve_explicit_app_metadata(user, session, explicit_pid, org_id)

    # 1. last_project_id 우선 → 해당 project의 active team_member (org_id 지정 시 그 org일 때만)
    # story #3553(페드루 PO 確定, 2026-09-06) — 아래 두 조회 다 `projects` JOIN·deleted_at
    # 필터가 없어 삭제된 project를 가리키는 옛 team_member 행이 «접근 가능」으로 잡혔다
    # (first_accessible_project_id branch1·has_project_access는 이미 Project.deleted_at IS NULL을
    # 본다 — 이 두 곳만 비대칭이었다). 삭제 프로젝트로 착지시키지 않는다.
    member = None
    if getattr(user, "last_project_id", None):
        q = select(TeamMember).join(Project, TeamMember.project_id == Project.id).where(
            TeamMember.project_id == user.last_project_id,
            or_(TeamMember.user_id == user.id, TeamMember.id == user.id),
            TeamMember.is_active.is_(True),
            Project.deleted_at.is_(None),
        )
        if org_id is not None:
            q = q.where(TeamMember.org_id == org_id)
        member = (await session.execute(q.order_by(TeamMember.id).limit(1))).scalar_one_or_none()

    if not member and not settings.build_app_metadata_defallback:
        # fallback: 가장 오래된 team_member (ASC) — 최초 가입 project 우선.
        # ⚠️0746: org_id 지정 시 그 org로 스코프(미지정이면 org 무관 → cross-org 옛 프로젝트 누수).
        # 908075db 단계2(flag-on): 이 **추측** 제거 — flag on이면 member None 유지 → 아래 deterministic
        # 경로(first_accessible/invite/Path4)로 해소. flag off면 기존 추측 그대로(거동 무변경).
        q = select(TeamMember).join(Project, TeamMember.project_id == Project.id).where(
            or_(TeamMember.user_id == user.id, TeamMember.id == user.id),
            TeamMember.is_active.is_(True),
            Project.deleted_at.is_(None),
        )
        if org_id is not None:
            q = q.where(TeamMember.org_id == org_id)
        member = (await session.execute(q.order_by(TeamMember.created_at.asc(), TeamMember.id).limit(1))).scalar_one_or_none()

    # 0746: org_id 지정 + 그 org에 team_member 없음(grant-only/0-project/owner-admin) →
    # cross-org invite/Path4 폴백 금지. 그 org의 first_accessible(없으면 null)로 스코프 해소.
    if org_id is not None and member is None:
        pid = await first_accessible_project_id(session, user.id, org_id)
        # 908075db 단계2(flag-on): in-function last_project_id/org_id mutation 제거 → 호출부 책임
        # (_persist_resolved_context). flag off면 기존대로 영속(거동 무변경).
        if not settings.build_app_metadata_defallback:
            if getattr(user, "last_project_id", None) != pid:
                user.last_project_id = pid  # in-org project or None — cross-org 절대 금지
            if getattr(user, "last_org_id", None) != org_id:
                user.last_org_id = org_id  # 현재 org 추적 — 다음 refresh가 이 org 유지
        om_role = (
            await session.execute(
                select(OrgMember.role).where(
                    OrgMember.org_id == org_id,
                    OrgMember.user_id == user.id,
                    OrgMember.deleted_at.is_(None),
                ).limit(1)
            )
        ).scalar_one_or_none()
        return {
            "org_id": str(org_id),
            "project_id": str(pid) if pid else "",
            "role": om_role or "member",
            "projects": await _user_projects_claim(user, session),
        }

    # story 5225: an organization that was moved is read-only here, and a person of it still signs in (to read, and to be told where it went) — its two writes below are not begun at all (asked first: a
    # refused statement would end the whole sign-in)
    if member and member.user_id is None and await moved_org(session, member.org_id) is None:
        # AC3-5 ②: team_members가 뷰(0088) — ORM mutation+flush(UPDATE view 실패) 대신 members 앵커 UPDATE.
        # member.user_id is None은 사실상 미발현(뷰 휴먼 브랜치 user_id 채워짐); 레거시 미링크분만 보정.
        await session.execute(update(Member).where(Member.id == member.id).values(user_id=user.id))

    if not member and pending_invite_auto_accept_allowed(user):
        # story 4722: only an account whose mailbox is proved (see pending_invite_auto_accept_allowed) — the invite stays pending otherwise
        # 2. 이메일로 pending 초대 조회 → 자동 수락 + org_member 생성
        # OrgInvite (org_invites 테이블 — canonical /api/v2/invites 경로).
        # 구 Invitation(invitations) 경로는 d3619e80 cutover로 제거 — org_invites가 단일 SSOT.
        # invite link 가입 후 explicit accept 없이 로그인 시 자동 수락 fallback.
        from app.repositories.org_invite import invite_email_key, invite_email_key_sql

        now = datetime.now(timezone.utc)
        org_inv_result = await session.execute(
            select(OrgInvite).where(
                invite_email_key_sql(OrgInvite.email) == invite_email_key(user.email),
                OrgInvite.status == "pending",
                OrgInvite.expires_at > now,
                stays_here(OrgInvite.organization_id),
            ).order_by(OrgInvite.created_at.asc(), OrgInvite.id).limit(1)
        )
        org_inv = org_inv_result.scalar_one_or_none()
        if org_inv:
            # 05fa365f SSOT: 자동수락(login fallback)도 **canonical accept**로 위임 — org_member 생성 +
            # 선택 프로젝트 project_access(granted) 부여 + status=accepted를 한 경로로(명시 accept·signup과
            # 동일). 인라인 복제 제거 → 3경로(명시·signup·login-fallback) divergence 방지. (이전엔 org_member
            # +status만 하고 grant 스킵 → invitee grant 0행 → /api/projects=[].)
            from app.repositories.org_invite import OrgInviteRepository
            accepted = await OrgInviteRepository(session).accept(org_inv.token, user.id, user.email)
            # story 4722 (codex 01a146b6): the org context is returned only when the accept really made the membership — an invite revoked /
            # expired between the lookup above and the accept used to leave a token that names an organization the person is not a member of
            if accepted.get("ok"):
                return {
                    "org_id": str(org_inv.organization_id),
                    "project_id": "",
                    "role": org_inv.role,
                }

    if not member:
        # Path 4: org_members fallback — team_member 없지만 org에는 등록된 사용자.
        # AC2-2b(3dfcada4): team_member auto-INSERT 제거 — org-member 휴먼 로그인마다 곱연산
        #   team_member를 재생산하던 드리프트 소스(AC2-2 무효화). org-member 휴먼은 AC2-2의
        #   has_project_access/grant 경로로 인가되므로 team_member 행 없이 로그인·진입 정상.
        # 착지 project는 first_accessible_project_id(team_member ∪ grant ∪ owner/admin)로 결정.
        org_member_result = await session.execute(
            select(OrgMember)
            .where(OrgMember.user_id == user.id, OrgMember.deleted_at.is_(None))
            .order_by(OrgMember.created_at.asc(), OrgMember.id)
            .limit(1)
        )
        org_member = org_member_result.scalar_one_or_none()
        if org_member:
            project_id = await first_accessible_project_id(session, user.id, org_member.org_id)
            return {
                "org_id": str(org_member.org_id),
                "project_id": str(project_id) if project_id else "",
                "role": org_member.role,
            }
        return {}

    # login 시 last_project_id 자동 갱신 — 다음 로그인부터 last_project_id 우선 경로 사용.
    # 908075db 단계2(flag-on): 이 side-effect 제거 → 호출부 책임(_persist_resolved_context). flag off
    # 면 기존대로 영속(거동 무변경). flag on에선 member가 명시 last_project_id 룩업(360-370)서만 와
    # member.project_id == last_project_id라 영속 결과는 동일(호출부가 md.project_id로 재확정).
    if not settings.build_app_metadata_defallback:
        if getattr(user, "last_project_id", None) != member.project_id:
            user.last_project_id = member.project_id
        # 현재 org 추적(0746 후속) — 다음 refresh가 org_id 없이도 이 org로 스코프
        if getattr(user, "last_org_id", None) != member.org_id:
            user.last_org_id = member.org_id

    # S-MBR-03: org owner/admin → project role 상속 (AC1/AC2)
    # org_members.role이 team_members.role보다 높으면 org role을 effective role로 사용.
    _ROLE_RANK: dict[str, int] = {"owner": 4, "admin": 3, "manager": 2, "member": 1}
    org_roles_result = await session.execute(
        select(OrgMember.org_id, OrgMember.role).where(
            OrgMember.user_id == user.id,
            OrgMember.deleted_at.is_(None),
        )
    )
    org_role_map: dict = {str(row[0]): row[1] for row in org_roles_result.all()}

    def _effective_role(project_role: str, org_id_str: str) -> str:
        org_r = org_role_map.get(org_id_str, "")
        if _ROLE_RANK.get(org_r, 0) > _ROLE_RANK.get(project_role, 0):
            return org_r
        return project_role

    # 소속 전체 project 목록 (알림/전환 UI용)
    all_members_result = await session.execute(
        select(TeamMember)
        .where(
            or_(TeamMember.user_id == user.id, TeamMember.id == user.id),
            TeamMember.is_active.is_(True),
        )
    )
    all_members = all_members_result.scalars().all()
    projects = [
        {
            "id": str(m.project_id),
            "org_id": str(m.org_id),
            "role": _effective_role(m.role, str(m.org_id)),
        }
        for m in all_members
    ]

    return {
        "org_id": str(member.org_id),
        "project_id": str(member.project_id),
        "role": _effective_role(member.role, str(member.org_id)),
        "projects": projects,
    }


def _context_uuid(md: dict, key: str) -> uuid.UUID | None:
    value = md.get(key) or None
    return uuid.UUID(str(value)) if value else None


async def _adopt_legacy_family(session: AsyncSession, user_id: uuid.UUID, token_id: uuid.UUID) -> uuid.UUID:
    """story 4782 (third PR) — the family a token from before migration 0468 (family NULL) joins when something is made from it, and the rows that join it with it.

    Reads the forward chain from the token (`replaced_by`, the person's rows only, ONE recursive statement with no hop cap — `UNION` ends a corrupted loop) up to the first row that already has a family. That
    family is the answer; with none on the way, the id of the END of the chain. Then EVERY family-less row of that stretch is given it, the token itself and the live tip included: a lineage of old rows is
    one family from the first rotation of any of its rows, however the rotations are ordered — a stale token rotated after the tip's family exists joins it, one rotated before the tip is the end of its own
    chain and names that END, and the tip (still live, still NULL) is given the same value now so that the family's logout reaches it. (Codex 4782 third PR rounds 3 · 4: «name the token itself» and «stop
    at a hop cap» both left one session in two families.) The value is a real row's id, so the backward close from it (`_end_session_family`) starts at a token of the session. Two rotations of one legacy
    token (a winner and a loser), or of two rows of one chain, compute the same value: a rotation in flight changes only the row it spent, and that row is then the end — or points at a row that already has it."""
    walk = select(RefreshToken.id, RefreshToken.family_id, RefreshToken.replaced_by).where(
        RefreshToken.user_id == user_id, RefreshToken.id == token_id,
    ).cte("legacy_family_walk", recursive=True)
    walk = walk.union(select(RefreshToken.id, RefreshToken.family_id, RefreshToken.replaced_by).where(
        RefreshToken.user_id == user_id, RefreshToken.id == walk.c.replaced_by, walk.c.family_id.is_(None),
    ))
    # three candidates, all read by the database (no row of the chain is carried into the application — a chain somebody made long on purpose costs time, not memory or bind parameters), in this order:
    # the family a row ahead already carries · the END of the chain (no successor, or one outside the stretch) · the smallest id of the stretch (a corrupted loop has no end: still one canonical value, so
    # two adopters that meet at different rows of the loop name the same family)
    ahead = select(walk.c.family_id).where(walk.c.family_id.is_not(None)).limit(1).scalar_subquery()
    end = select(walk.c.id).where(or_(walk.c.replaced_by.is_(None), walk.c.replaced_by.not_in(select(walk.c.id)))).order_by(walk.c.id).limit(1).scalar_subquery()
    lowest = select(walk.c.id).order_by(walk.c.id).limit(1).scalar_subquery()
    family_id = (await session.execute(select(func.coalesce(ahead, end, lowest)))).scalar_one()
    await session.execute(update(RefreshToken).where(RefreshToken.id.in_(select(walk.c.id)), RefreshToken.family_id.is_(None)).values(family_id=family_id))
    return family_id


async def _store_refresh_token(
    session: AsyncSession,
    user: User,
    raw_token: str,
    expires_at: datetime,
    *,
    app_metadata: dict,
    token_id: uuid.UUID | None = None,
    replaces_token_hash: str | list[str] | None = None,
    parent_token_hash: str | None = None,
    retire_orphan_branches: bool = False,
) -> uuid.UUID:
    """story #4400 — the refresh token carries its session's org and project (the app_metadata the tokens were issued
    with). A refresh re-issues that session's context (`_refresh_session_context`), so each session keeps its own org:
    switching org on one device no longer moves the others (they used to follow the person-wide last_org_id).

    story 4782 (third PR): `parent_token_hash` = the token this one continues (a refresh — the winner AND the race loser's fork —, switch-account, switch-org / project): the new row inherits its
    `family_id`, so the whole session stays one family however it forks. A sign-in (no parent) starts a family of its own: the new token's id. A parent that is not this person's, or not there, starts a new family (a
    family never crosses persons). A parent from before migration 0468 has no family yet: it takes the family its lineage already has, else the id of the end of its chain, and so does every family-less row of that stretch (`_adopt_legacy_family`) — the same value for every row of one
    legacy lineage, so two rotations of the same legacy token (a winner and a loser) and a stale token rotated after a later one all land in ONE family."""
    new_id = token_id if token_id is not None else uuid.uuid4()
    family_id = new_id
    if parent_token_hash is not None:
        parent = (await session.execute(
            select(RefreshToken.id, RefreshToken.family_id).where(RefreshToken.token_hash == parent_token_hash, RefreshToken.user_id == user.id)
        )).first()
        if parent is not None:
            family_id = parent.family_id
            if family_id is None:
                family_id = await _adopt_legacy_family(session, user.id, parent.id)
    row = RefreshToken(
        id=new_id,  # story 4778: a switch names the new token before it exists (the revoked one points at it in the same transaction)
        family_id=family_id,
        user_id=user.id,
        token_hash=hash_token(raw_token),
        org_id=_context_uuid(app_metadata, "org_id"),
        project_id=_context_uuid(app_metadata, "project_id"),
        expires_at=expires_at,
    )
    session.add(row)
    if replaces_token_hash is not None:
        # story 4782 (second PR): a rotation names its successor IN THE SAME TRANSACTION that ends the old token and inserts the new one — not in a statement after the commit. The person's session lock
        # is released at that commit, and whoever takes it next (a phone removal, a logout) follows `replaced_by` from the old token to the live end: a link that is written a moment later would be
        # missing exactly when they look. (`replaced_by` is a deferred foreign key; the row is flushed first, so it exists when the link is written.)
        await session.flush()
        # story 5162: a lost-answer continuation names the new token as the successor of TWO rows (the token that was presented and the unused successor it spent) — the same statement, the same transaction
        _linked = [replaces_token_hash] if isinstance(replaces_token_hash, str) else list(replaces_token_hash)
        await session.execute(update(RefreshToken).where(RefreshToken.token_hash.in_(_linked)).values(replaced_by=row.id))
    if retire_orphan_branches and family_id is not None:
        # story 4915: a refresh WINNER ends its family's orphan branches in the SAME transaction (after its own row is flushed, so `row.id` is excepted by id)
        await session.flush()
        # best effort, inside a SAVEPOINT: the cleanup is housekeeping, the rotation is the request. If it fails (a statement timeout on a huge family · a lock error) only the cleanup is rolled back — the revoke, the
        # new row and the `replaced_by` link above still commit and the person gets their new token; a later refresh tries again. Without the savepoint a failed cleanup would roll back the WHOLE refresh (500, the old
        # token left unspent) on every try.
        try:
            async with session.begin_nested():
                retired = await _retire_orphan_branches(session, user.id, family_id, row.id, datetime.now(timezone.utc))
            if retired:
                logger.info("auth.refresh orphan_branches_retired count=%s user_id=%s", retired, user.id)
        except Exception:
            logger.warning("auth.refresh orphan_branches_cleanup_failed user_id=%s", user.id, exc_info=True)
    await session.commit()
    return row.id


async def _live_org_ids(session: AsyncSession, user_id: uuid.UUID) -> list[uuid.UUID]:
    """story #4400 — the person's live orgs, oldest membership first: org_members.deleted_at IS NULL and the organization
    still exists (a membership orphaned by a hard-deleted org does not count)."""
    from app.models.organization import Organization

    return list((await session.execute(
        select(OrgMember.org_id)
        .join(Organization, Organization.id == OrgMember.org_id)
        .where(OrgMember.user_id == user_id, OrgMember.deleted_at.is_(None))
        .order_by(OrgMember.created_at.asc(), OrgMember.id)
    )).scalars().all())


async def _refresh_session_context(
    user: User, session: AsyncSession, rt_org_id: uuid.UUID | None, rt_project_id: uuid.UUID | None,
) -> dict:
    """story #4400 — app_metadata for a refresh (and switch-account, the same rotation): the session's own org, the one on
    its refresh token, while the person is still a live member of it.

    Otherwise (they left that org, or a token issued before #4400 carries no org) the person-wide default as before:
    user.last_org_id — unless they have left that org too, then their first live org (a departed org is never
    re-issued). Transition: a pre-#4400 token follows last_org_id on its first refresh only; the token issued then
    carries the org.

    No live org at all (every membership left, or the account deleted): a claim without an org, the state of a new sign-up —
    not 401, and never a departed org (Qadir 01a0e9fc: the request auth trusts the JWT org when no X-Org-Id is sent). The
    stale last_org_id is cleared so the resolution below cannot land on it.

    «Live» = org_members.deleted_at IS NULL **and** the organization still exists (an orphan membership after an org was
    hard-deleted does not count).

    The session's project is re-applied the way switch-project sets it (last_project_id, and the explicit target under
    the de-fallback flag); _build_app_metadata only lands on it when it is still accessible in that org."""
    live_orgs = await _live_org_ids(session, user.id)
    if not live_orgs:
        if getattr(user, "last_org_id", None) is not None:
            user.last_org_id = None
        md = await _build_app_metadata(user, session)
        # No org claim without a live membership, whatever the resolution found (a still-active legacy member row). A
        # pending invite it accepted just now is a live membership, so it stays.
        if md.get("org_id") and uuid.UUID(str(md["org_id"])) not in await _live_org_ids(session, user.id):
            user.last_org_id = None  # `_build_app_metadata` may have written the departed org back (flag off): no live org means no org pointer
            return {}
        return md
    if rt_org_id is not None and rt_org_id in live_orgs:
        # story 5041 (④ lap): the session's project is re-applied ONLY while it is still a project the person can reach in this org. One that was deleted since the token was made (the person deleted the project they stand
        # in — or an agent's card for it was pressed) is no longer a row `users.last_project_id` may point at (a foreign-key violation: the refresh was a 500); the resolution below then lands on a live project, or on none.
        # The project row is locked FOR KEY SHARE first (the lock the foreign-key write would take anyway): the delete road takes the row FOR UPDATE before it removes it, so a delete in flight finishes first (and the access check below then
        # says no) or waits for this transaction — it can no longer slip in between «reachable» and the write.
        if rt_project_id is not None:
            await session.execute(select(Project.id).where(Project.id == rt_project_id).with_for_update(key_share=True))
            if not await has_project_access(session, user.id, rt_project_id, rt_org_id):
                rt_project_id = None
        if rt_project_id is not None:
            user.last_project_id = rt_project_id
        return await _build_app_metadata(user, session, org_id=rt_org_id, project_id=rt_project_id)
    # Always an explicit live org from here: the default resolution without one falls back to the oldest membership row,
    # which may be orphaned (users.last_org_id is SET NULL when an org is deleted, the membership row is not).
    last_org_id = getattr(user, "last_org_id", None)
    return await _build_app_metadata(
        user, session, org_id=last_org_id if last_org_id in live_orgs else live_orgs[0],
    )


async def _sign_in_session_context(user: User, session: AsyncSession) -> dict:
    """story 4762 — app_metadata for a SIGN-IN of an existing person (password and OAuth): the same live-org rule as a refresh, with no session org yet.

    `_build_app_metadata` without an org scopes to `user.last_org_id` and never asks whether the person is still in it. A person removed from org A (still a
    member of B) therefore signed in with an A claim: `/api/v2/me` answered 404 `membership_elsewhere`, and signing in again gave the same claim. Here the
    default is `user.last_org_id` only while it is a live membership, else the oldest live org, else a claim without an org (the state of a new sign-up);
    one rule for refresh and sign-in (`_refresh_session_context`)."""
    return await _refresh_session_context(user, session, None, None)


# ─── POST /api/v2/auth/register ───────────────────────────────────────────────

@router.post("/register", status_code=201)
@limiter.limit("5/minute")
async def register(
    request: Request,
    body: RegisterRequest,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    if not body.tos_accepted:
        return _err("TOS_NOT_ACCEPTED", "You must accept the Terms of Service to register", 400)

    # story 5023: a workspace server's first-owner rule is judged BEFORE anything about the e-mail is said (a closed server does not tell a stranger which addresses exist)
    from app.services import server_owner_setup
    refusal = await server_owner_setup.signup_refusal(session, email=body.email, setup_code_given=body.setup_code, invite_token=body.invite_token)
    if refusal is not None:
        return _err(refusal[0], refusal[1], 403)

    existing = await _get_user_by_email(session, body.email)
    if existing:
        return _err("EMAIL_TAKEN", "Email already registered", 409)
    # (story 5216 S2: the address of a device-only account is taken like any other — the e-mail column is unique, the insert below answers EMAIL_TAKEN)
    from app.routers.local_auth import is_reserved_owner_address
    if is_reserved_owner_address(body.email):  # story 4825: embedded installs only (False on a hosted deployment) — the owner's address is made by local-bootstrap alone
        return _err("EMAIL_TAKEN", "Email already registered", 409)

    from app.services.agent_onboarding_config import resolve_locale_from_request
    user = User(
        email=body.email,
        hashed_password=hash_password(body.password),
        password_set_at=datetime.now(timezone.utc),
        # story #3758 — display_name은 이제 reject_blank_display_name validator가 이미
        # strip·비공백 보장(422로 거부 안 된 값은 그대로 실명) — email.split 폴백 제거.
        display_name=body.display_name,
        is_active=True,
        email_verified=False,
        tos_accepted_at=datetime.now(timezone.utc),
        # story #3205 — 가입 시 Accept-Language 1회 포착(agents.py 등 기존 엔드포인트와
        # 동일 헬퍼 재사용, 새 파서 발명 없음). FE 명시 전달값은 없음(가입 폼에 locale
        # 필드가 없다) — 브라우저가 항상 보내는 헤더뿐이라 FE 변경 불요.
        locale=resolve_locale_from_request(None, request.headers.get("accept-language")),
        # story #3204 — 1회 포착(locale과 동형), 소급 없음.
        signup_utm_source=body.signup_utm_source,
        signup_utm_medium=body.signup_utm_medium,
        signup_utm_campaign=body.signup_utm_campaign,
        signup_referrer=body.signup_referrer,
    )
    session.add(user)
    try:
        await session.flush()
    except IntegrityError:
        await session.rollback()
        return _err("EMAIL_TAKEN", "Email already registered", 409)

    # AC2: invite_token 있으면 가입 후 자동 수락
    if body.invite_token:
        accept_result = await _auto_accept_invitation(session, user, body.invite_token)
        if accept_result.get("ok"):
            _apply_referral_attribution(user, accept_result)

    _md = await _build_app_metadata(user, session)
    if settings.build_app_metadata_defallback:
        _persist_resolved_context(user, _md)  # 908075db 단계2: side-effect 호출부 이관
    tokens = create_tokens(str(user.id), email=user.email, app_metadata=_md, session_started_at=int(datetime.now(timezone.utc).timestamp()))
    _, refresh_exp = create_refresh_token(str(user.id), expires_delta=timedelta(days=REFRESH_TOKEN_EXPIRE_DAYS))
    await _store_refresh_token(session, user, tokens["refresh_token"], refresh_exp, app_metadata=_md)

    # 이메일 인증 발송 — 실패해도 가입은 완료하되 **반드시 가시화**(silent swallow 금지).
    # send_email은 bool 반환(True=Resend/SMTP 실발송, False=콘솔 폴백=미발송). delivered를 응답
    # email_delivered로 노출(silent swallow 금지) — FE가 "201인데 인증메일 안 옴"을 감지·안내 가능
    # (bacefe2c: console-fallback 환경서 verify메일 안 와 stuck 되는 데모 signup 치명 경로 방어).
    delivered = False
    try:
        verification_token = create_email_verification_token(str(user.id))
        app_url = os.getenv("NEXT_PUBLIC_APP_URL", "https://app.sprintable.ai")
        verify_link = f"{app_url}/verify-email?token={verification_token}"
        from app.services.agent_onboarding_config import resolve_locale
        from app.services.email import render_action_email, send_email
        from app.services.email_copy import TRANSACTIONAL_COPY
        # story #3205 — locale=ko 유저 → ko 메일·locale=en 유저 → en 메일(AC1).
        locale = resolve_locale(user.locale)
        copy = TRANSACTIONAL_COPY["verify_email"][locale]
        delivered = await asyncio.to_thread(  # story #4403 — 동기 send_email(SMTP 10s · Resend 30s)이 이벤트 루프를 막지 않게
            send_email,
            to=user.email,
            subject=copy["subject"],
            html_body=render_action_email(
                intro_lines=copy["intro_lines"],
                cta_label=copy["cta_label"],
                cta_url=verify_link,
                expiry_note=copy["expiry_note"],
                security_note=copy["security_note"],
                locale=locale,
                fallback_label=copy["fallback_label"],
            ),
        )
        if not delivered:
            # SPR-13: provider 미설정 설치에서 운영자가 로그로 인증을 완료할 수 있게 링크를 남긴다
            # (자기 인스턴스 로그 = 운영자 신뢰 경계 안. 실발송 성공 시에는 안 찍힘).
            if settings.is_embedded:  # story 4825 (AC6): the link is a token — the desktop app's server log never carries one
                logger.warning("register: verification e-mail not sent (no provider in this install) user_id=%s", user.id)
            else:
                logger.warning(
                    "register: 인증 이메일 미발송(콘솔 폴백) user_id=%s email=%s — "
                    "RESEND_API_KEY/EMAIL_FROM 미설정 또는 발송 실패 추정. 인증 링크: %s",
                    user.id, user.email, verify_link,
                )
    except Exception:
        logger.exception(
            "register: 인증 이메일 발송 예외 user_id=%s email=%s (가입 자체는 완료)",
            user.id, user.email,
        )

    return _ok({**tokens, "email_delivered": delivered}, 201)


# ─── POST /api/v2/auth/token ──────────────────────────────────────────────────

@router.post("/token")
@limiter.limit("20/minute")  # story 4915 AC6: counted per address now (was one count for every user together); room for a NAT'd office's morning
async def login(
    request: Request,
    body: LoginRequest,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    user = await _get_user_by_email(session, body.email)

    # brute force lockout 체크
    if user and user.login_locked_until:
        if user.login_locked_until > datetime.now(timezone.utc):
            remaining = int((user.login_locked_until - datetime.now(timezone.utc)).total_seconds())
            return _err("ACCOUNT_LOCKED", f"Account locked. Try again in {remaining} seconds", 429)
        # 잠금 해제 시간 경과 — story 4839: nothing is written here any more (the person's row was held through the password hashing below). A lock-out that has run out is cleared where the count is
        # next written: the failure statement below, or the success reset.

    if not user or not verify_password(body.password, user.hashed_password):
        # 실패 카운터 증가 — story 4839: ONE statement adds one and returns the new count; the answer is decided from that returned value, not from the row read at the start of the request
        # (requests in flight together all read the same old count, so counting from the read let them overwrite each other and walk past the 5-failure lock-out).
        # The 5th failure answers 401 and sets the lock; an attempt whose failure is counted after that (count > 5) finds the account already locked: 429.
        _already_locked_remaining: int | None = None
        if user:
            # a lock-out that has run out is cleared first, judged on the CURRENT row (requests that read the same expired lock-out must not each clear the count the others have just added)
            await session.execute(
                update(User).where(
                    User.id == user.id, User.login_locked_until.is_not(None), User.login_locked_until <= func.clock_timestamp(),
                ).values(login_fail_count=0, login_locked_until=None)
            )
            _counted = (await session.execute(
                update(User).where(User.id == user.id).values(
                    login_fail_count=func.coalesce(User.login_fail_count, 0) + 1,
                    login_locked_until=case(
                        (func.coalesce(User.login_fail_count, 0) + 1 >= 5, func.clock_timestamp() + timedelta(minutes=5)),
                        else_=User.login_locked_until,
                    ),
                ).returning(User.login_fail_count, User.login_locked_until)
            )).one()
            if _counted.login_fail_count > 5 and _counted.login_locked_until is not None:
                _already_locked_remaining = max(0, int((_counted.login_locked_until - datetime.now(timezone.utc)).total_seconds()))
        note_failed_login(request, body.email)  # story 4915 AC6: a warning line when one address fails as many different accounts (a spray under every per-account lock-out)
        _ip = audit_client_ip(request)
        _ua = request.headers.get("user-agent")
        await _write_audit(
            session, "login_failure",
            user_id=user.id if user else None,
            email=body.email,
            ip_address=_ip,
            user_agent=_ua,
            detail="ACCOUNT_LOCKED" if _already_locked_remaining is not None else "INVALID_CREDENTIALS",
        )
        await session.commit()
        if _already_locked_remaining is not None:
            return _err("ACCOUNT_LOCKED", f"Account locked. Try again in {_already_locked_remaining} seconds", 429)
        return _err("INVALID_CREDENTIALS", "Invalid email or password", 401)

    # story 4838: the session stored below queues on the person's session lock like every other issuer (refresh · switch) — an all-device revoke (a password change · a reset…) either ran before
    # (then the hash read again here is no longer the one just checked, or the account is closed: refused, nothing stored) or waits until this sign-in's session is committed and ends it. The (slow) hash check stays outside the lock.
    await _lock_person_sessions(session, user.id, exclusive=False)
    # story 4839: the row is taken here — a failure being counted (it holds the row until it commits) is waited for, so what is read here is the lock-out as it stands once that failure is in; the session lock is taken first, the row second (the order every revoke keeps)
    # FOR NO KEY UPDATE (not FOR UPDATE): the same row lock a plain UPDATE of the row takes — it queues with the failure/reset statements but does not block a foreign-key check on the person's id (a member row being inserted for them)
    _now = (await session.execute(
        select(User.hashed_password, User.is_active, User.login_locked_until, User.totp_enabled, User.totp_secret).where(User.id == user.id).with_for_update(key_share=True)
    )).one_or_none()
    if _now is not None and _now.is_active and _now.hashed_password == user.hashed_password and _now.login_locked_until is not None and _now.login_locked_until > datetime.now(timezone.utc):
        # story 4839: the account was locked by failures counted while this request was checking the password — a right password does not get past a lock-out that is already in force
        await session.commit()
        return _err("ACCOUNT_LOCKED", f"Account locked. Try again in {int((_now.login_locked_until - datetime.now(timezone.utc)).total_seconds())} seconds", 429)
    if _now is None or not _now.is_active or _now.hashed_password != user.hashed_password:
        await _write_audit(
            session, "login_failure",
            user_id=user.id, email=body.email,
            ip_address=audit_client_ip(request),
            user_agent=request.headers.get("user-agent"),
            detail="INVALID_CREDENTIALS",
        )
        await session.commit()
        return _err("INVALID_CREDENTIALS", "Invalid email or password", 401)

    if _now.totp_enabled:  # story 4839: the second step is judged on what the row says now (it may have been switched on while this request was running)
        if not body.totp_code:
            return _err("TOTP_REQUIRED", "TOTP code required", 403)

        now = datetime.now(timezone.utc)

        # lockout 체크
        if getattr(user, "totp_locked_until", None) and user.totp_locked_until > now:
            remaining = int((user.totp_locked_until - now).total_seconds())
            return _err("TOTP_LOCKED", f"Too many failures. Retry after {remaining}s", 429)

        timestep = verify_totp_with_timestep(_now.totp_secret or "", body.totp_code)

        if timestep is None:
            # 실패: 카운터 증가, 5회 도달 시 5분 lockout — story 4839: one statement reads the row's lock-out state under the row lock, counts and answers from what it returns
            # (a failure counted after the lock-out is already in force changes nothing and is answered 429, like the password lock-out). The read under the person's session lock above already holds this row until the end of the request;
            # the statement takes it again (FOR NO KEY UPDATE) so that it is correct on its own, whatever is above it.
            _failed = (await session.execute(text(
                "WITH old AS (SELECT id, totp_locked_until AS was_locked_until FROM users WHERE id = :uid FOR NO KEY UPDATE) "
                "UPDATE users u SET "
                "totp_fail_count = CASE WHEN old.was_locked_until > clock_timestamp() THEN u.totp_fail_count "
                "WHEN COALESCE(u.totp_fail_count, 0) + 1 >= 5 THEN 0 ELSE COALESCE(u.totp_fail_count, 0) + 1 END, "
                "totp_locked_until = CASE WHEN old.was_locked_until > clock_timestamp() THEN u.totp_locked_until "
                "WHEN COALESCE(u.totp_fail_count, 0) + 1 >= 5 THEN clock_timestamp() + interval '5 minutes' ELSE u.totp_locked_until END "
                "FROM old WHERE u.id = old.id RETURNING (old.was_locked_until > clock_timestamp()) AS already_locked, u.totp_locked_until AS locked_until"
            ), {"uid": user.id})).one()
            await session.commit()
            if _failed.already_locked:
                _wait = max(0, int((_failed.locked_until - datetime.now(timezone.utc)).total_seconds()))
                return _err("TOTP_LOCKED", f"Too many failures. Retry after {_wait}s", 429)
            return _err("INVALID_TOTP", "Invalid TOTP code", 403)

        # 성공 + replay 체크를 한 문장으로 — story 4839: the step is recorded only if it is later than the one already used, in the same statement that checks it
        # (checking the row read at the start of the request let several requests with the same code all pass; the row lock makes the second one find the step recorded)
        _recorded = (await session.execute(
            update(User).where(
                User.id == user.id,
                or_(User.totp_last_timestep.is_(None), User.totp_last_timestep < timestep),
                or_(User.totp_locked_until.is_(None), User.totp_locked_until <= func.clock_timestamp()),
            ).values(
                totp_last_timestep=timestep,
                totp_fail_count=0,
                totp_locked_until=None,
            ).returning(User.id)
        )).first()
        if _recorded is None:
            # nothing recorded: the step was already used — or a lock-out went on after the check at the top (failures counted while this request was running)
            _locked_until = (await session.execute(select(User.totp_locked_until).where(User.id == user.id))).scalar_one_or_none()
            if _locked_until is not None and _locked_until > datetime.now(timezone.utc):
                return _err("TOTP_LOCKED", f"Too many failures. Retry after {max(0, int((_locked_until - datetime.now(timezone.utc)).total_seconds()))}s", 429)
            return _err("TOTP_REPLAYED", "TOTP code already used", 403)

    # 로그인 성공 — 실패 카운터 리셋 (story 4839: asks the current row, not the one read at the start — failures counted meanwhile are cleared too; a no-op statement when there is nothing to clear)
    await session.execute(
        update(User).where(
            User.id == user.id,
            or_(User.login_fail_count != 0, User.login_locked_until.is_not(None)),
        ).values(login_fail_count=0, login_locked_until=None)
    )

    _md = await _sign_in_session_context(user, session)  # story 4762 — a live org, as a refresh
    if settings.build_app_metadata_defallback:
        _persist_resolved_context(user, _md)  # 908075db 단계2: side-effect 호출부 이관
    tokens = create_tokens(str(user.id), email=user.email, app_metadata=_md, session_started_at=int(datetime.now(timezone.utc).timestamp()))
    _, refresh_exp = create_refresh_token(str(user.id), expires_delta=timedelta(days=REFRESH_TOKEN_EXPIRE_DAYS))
    await _store_refresh_token(session, user, tokens["refresh_token"], refresh_exp, app_metadata=_md)

    _ip = audit_client_ip(request)
    _ua = request.headers.get("user-agent")
    await _write_audit(
        session, "login_success",
        user_id=user.id,
        email=user.email,
        ip_address=_ip,
        user_agent=_ua,
    )
    await session.commit()

    return _ok(tokens)


# ─── POST /api/v2/auth/refresh ────────────────────────────────────────────────

async def _successor_was_spent_by_a_rotation(session: AsyncSession, token_id: uuid.UUID) -> bool:
    """story 5162 — the token was ended by a ROTATION (`revoked_at` set, `expires_at` still above it: every explicit end lowers `expires_at` to the end time). The one definition the reuse test and the
    lost-answer race fallback share."""
    return (await session.execute(
        select(RefreshToken.id).where(
            RefreshToken.id == token_id, RefreshToken.revoked_at.is_not(None), RefreshToken.expires_at > RefreshToken.revoked_at,
        )
    )).first() is not None


def _lost_answer_open(now: datetime):
    """story 5162 — the SQL test «this token was ended and the token its rotation made was never used»: the successor row exists, is not ended and has not expired (its own lifetime is the only bound).
    (A rotation race LOSER's fork has no `replaced_by` pointing at it and an explicit revoke lowers `expires_at` — callers add `expires_at > now`, so neither reaches here.)
    One definition for the rotation and for the per-person count, so a token the rotation continues is counted like one inside the straggler window."""
    successor = aliased(RefreshToken)
    return and_(
        RefreshToken.revoked_at.is_not(None),
        exists().where(successor.id == RefreshToken.replaced_by, successor.revoked_at.is_(None), successor.expires_at > now),
    )


async def _refresh_person_limit_answer(session: AsyncSession, person: uuid.UUID | None, token_hash: str) -> JSONResponse | None:
    """story 4915 AC6 — counts this refresh against the PERSON the (signature-checked) token names; None = go on, otherwise the 429 to answer.

    A page load with an expired access token makes several requests at once and each asks for a refresh (the winner rotates, the rest are forked — see `refresh_token`), so the count that stops a loop is one person's,
    not a shared address's. Only a token that is STILL ALIVE is counted — unexpired, and either not ended or ended by a rotation inside the same window the rotation itself resolves a straggler in: a signed token that is
    long dead (an old copy somebody kept) is not counted, so holding one cannot burn the person's count; it is answered 401 by the rotation as before. (A token inside the straggler window can still be counted — the
    holder of such a token is the person's own live session.) The answer is a 429 `RATE_LIMITED` with `Retry-After`; the front end reads it as «could not confirm» and keeps the cookies."""
    if person is None:
        return None
    now = datetime.now(timezone.utc)
    alive = (await session.execute(
        select(RefreshToken.id).where(
            RefreshToken.token_hash == token_hash,
            RefreshToken.user_id == person,   # a token whose signed `sub` and whose row's owner disagree must not burn a third person's count
            RefreshToken.expires_at > now,
            or_(
                RefreshToken.revoked_at.is_(None),
                RefreshToken.revoked_at > now - timedelta(seconds=settings.auth_refresh_chain_resolve_window_seconds),
                and_(settings.auth_refresh_lost_answer_continuation, _lost_answer_open(now)),   # story 5162: a token the rotation continues is counted like one inside the straggler window
            ),
        ).limit(1)
    )).first()
    if alive is None:
        return None
    retry_after = hit_refresh_person_limit(str(person))
    if retry_after is None:
        return None
    logger.warning("auth.refresh 실패 reason=person_rate_limited user_id=%s retry_after_s=%s", person, retry_after)
    return _err("RATE_LIMITED", "Too many refresh requests", 429, headers={"Retry-After": str(retry_after)})


@router.post("/refresh")
@limiter.limit("120/minute")  # story 4915 AC6: the ADDRESS floor (was 20/min for every user together); the per-person count is below, after the token's signature is checked
async def refresh_token(
    request: Request,
    body: RefreshRequest,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    try:
        payload = decode_jwt(body.refresh_token)
    except JWTError:
        logger.warning("auth.refresh 실패 reason=invalid_jwt")
        return _err("INVALID_TOKEN", "Invalid refresh token", 401)

    if payload.get("type") != "refresh":
        logger.warning("auth.refresh 실패 reason=not_refresh_type sub=%s", payload.get("sub"))
        return _err("INVALID_TOKEN", "Not a refresh token", 401)

    token_hash = hash_token(body.refresh_token)
    correlation_key = token_hash[:12]  # story e5225c0a: 산티아고 관측성 요구 — 로그 상관키(PII 아님)
    _lock_user = _refresh_payload_user_id(payload)
    # story 4915 AC6 — the per-PERSON count: signature and type are checked above; one indexed read says whether this token is still alive; nothing is written before the count.
    _limited = await _refresh_person_limit_answer(session, _lock_user, token_hash)
    if _limited is not None:
        return _limited
    # story 4782 (second PR): an all-device revoke and this rotation queue on the person's session lock (`_lock_person_sessions`) — the revoke first → the rotation below finds its token ended;
    # this rotation first → its successor is committed before the revoke's statements run, and they end it
    if _lock_user is not None:
        await _lock_person_sessions(session, _lock_user, exclusive=False)

    # ⚠️story e5225c0a(P0): switch_account(위)와 동형의 원자 rotation. 기존 SELECT→별도 UPDATE는
    # 비원자라 Cloud Run 멀티 인스턴스 간 동시 refresh가 둘 다 "아직 안 revoke"로 통과하는 race의
    # 근본 원인이었다(산티아고 prod 로그 실측: /auth/refresh 239건 중 230건 401). 검증+revoke를
    # 단일 UPDATE...WHERE revoked_at IS NULL...RETURNING으로 묶어 동시 요청 중 정확히 1건만 매치.
    #
    # ⛔story #2449 회귀(카디르 QA REQUEST_CHANGES, 2026-08-04): 이 원자 UPDATE에 replaced_by=
    # <미리 생성한 새 id>를 «같은» 문장으로 얹었던 1차 구현은, revoke 직후 user 조회가 실패
    # (예: 그새 계정 비활성화)해 새 row INSERT 前에 401로 조기 반환하면 — deferred FK가 커밋
    # 시점에 "그 id를 가진 row가 없다"로 위반돼 «트랜잭션 전체»(이 revoke 포함)가 롤백됐다.
    # 즉 진짜 승자의 원자 revoke 자체가 무효화되어 같은 RT가 재사용 가능한 상태로 되돌아가는
    # — e5225c0a P0가 막으려던 바로 그 single-use 불변식 파손을 재도입하는 회귀였다. 감사기록
    # (replaced_by)의 성패가 anti-replay 불변식의 성패에 영향을 줘선 안 된다 — 그래서 이 revoke
    # UPDATE는 replaced_by 없이 쓰이고(이 문장에는 링크가 없다), 링크는 새 row가 flush된 «뒤» 같은 트랜잭션 안에서 기록된다 — story 4782(둘째 PR): `_store_refresh_token(replaces_token_hash=…)`가
    # flush → 링크 UPDATE → commit 한 번. (이 주석의 옛 판은 «commit 後 별개 문장»이었다 — 그 사이 틈을 폰 제거 · 로그아웃이 읽었다.)
    rotated = (await session.execute(
        update(RefreshToken)
        .where(
            RefreshToken.token_hash == token_hash,
            RefreshToken.revoked_at.is_(None),
            RefreshToken.expires_at > datetime.now(timezone.utc),
        )
        .values(revoked_at=datetime.now(timezone.utc))
        .returning(RefreshToken.user_id, RefreshToken.org_id, RefreshToken.project_id)
    )).first()
    revoked_user_id = rotated.user_id if rotated else None
    rt_org_id, rt_project_id = (rotated.org_id, rotated.project_id) if rotated else (None, None)
    won_atomic_rotation = revoked_user_id is not None
    if revoked_user_id is None:
        # ⛔P0 신 클래스(#1887 쿠키-Domain no-op과 별개) — proxy.ts 의 FE 인스턴스-로컬
        # single-flight dedupe 는 Cloud Run 멀티인스턴스 간 공유가 안 돼, 하드리프레시의 병렬
        # 인증요청이 인스턴스 분산되면 같은 RT 로 동시 rotate 경합이 남는다 — 진 쪽은 방금(창
        # 내) 이미 소비된 RT 를 만난 것뿐, 진짜 stale/탈취 replay 가 아니다.
        #
        # story #2449 설계 확定(2026-08-04, 디디 분석·PO 승인): 처음엔 replaced_by 체인을
        # 끝까지 walk 해 "아직 아무도 안 쓴 살아있는 successor"까지 수렴시키는 안을 검토했으나,
        # (a) 그 walk 깊이는 판정 결과에 영향이 없다 — 제시된 old RT «자신»의 revoked_at 하나만
        # 이 창과 비교해도 몇 세대 뒤든 결론이 같다. (b) 오히려 그 살아있는 successor 는 아직
        # 자기 소유자(그 rotation 을 실제로 받은 탭)가 한 번도 안 쓴 토큰이라, straggler 가
        # 먼저 소비(walk-and-fork)해버리면 정당한 소유자가 나중에(다음 access-token 만료 시,
        # 최대 60분 뒤) 그 토큰을 처음 쓸 때 되레 하드 401 — 문제를 근절이 아니라 한 세대
        # 뒤로 떠넘기는 꼴이었다. (c) raw RT 는 hash-only 보관이라 애초에 "현재 살아있는 tip
        # 의 실제 값"을 straggler 에게 돌려줄 방법도 없다. 그래서 설계는 「창 넓히기(grace_
        # seconds→chain_resolve_window_seconds) + 통과 시 오늘과 동일한 독립 fork(다른 row
        # 무접촉)」로 수렴했다 — replaced_by 는 «승자 경로에서만» 기록해 감사열(정상 회전 死
        # vs logout 같은 명시적 dead-end 구분)·향후 family-revoke 훅 기반으로만 쓴다.
        # story #3649(BE·보안·prod 결함, 페드루 PO 確定 2026-09-07, 카디르 재현 확定) —
        # 이 select는 애초에 "회전 경합으로 죽은 RT"(진짜 race straggler)만 구제할 셈
        # 이었지만, logout·set-password confirm·switch-* «대량 무효화»(명시 폐기)로
        # 죽은 RT도 이 창(기본 180s) 안이면 그냥 통과해 새 토큰을 fork했다(카디르 직접
        # 재현: confirm 직후/60s/170s 옛 RT refresh 200). replaced_by는 이 구분에 못
        # 쓴다 — 승자의 링크는 새 row와 «같은 커밋»에서야(story 4782 둘째 PR 이후; 그 전엔 commit 後 별개 문장) 다른 연결에 보이므로,
        # 진짜 동시 경합(asyncio.gather)에서 replaced_by IS NOT
        # NULL 조건을 걸면 그 커밋 전에 도착한 패자의 select가 오탐 401난다(실측:
        # test_concurrent_refresh_same_token_exactly_one_succeeds_realdb 회귀 — 새
        # 컬럼/조건 시도 뒤 되돌림). 대신 명시 폐기 UPDATE(아래 §3649 표시 3곳)가
        # `expires_at=now()`도 같이 내려 — 이 select가 이미 요구하는
        # `expires_at > now()` 조건 하나로 명시 폐기 RT가 **구조적으로** 창 밖이 된다
        # (원자 rotation UPDATE는 expires_at을 안 건드려 §2449 구제 그대로, 새
        # 컬럼·타이밍 레이스 0 — 마이그 0, PO 확定 2026-09-07 12:40Z).
        resolve_cutoff = datetime.now(timezone.utc) - timedelta(
            seconds=settings.auth_refresh_chain_resolve_window_seconds
        )
        straggler = (await session.execute(
            select(RefreshToken.user_id, RefreshToken.org_id, RefreshToken.project_id).where(
                RefreshToken.token_hash == token_hash,
                RefreshToken.revoked_at.is_not(None),
                RefreshToken.revoked_at > resolve_cutoff,
                RefreshToken.expires_at > datetime.now(timezone.utc),
            )
        )).first()
        revoked_user_id = straggler.user_id if straggler else None
        if straggler:
            rt_org_id, rt_project_id = straggler.org_id, straggler.project_id
        # story 5162 — the ANSWER of the rotation that ended this token may have been lost (the page moved on, the request was cancelled): then the browser still holds this token, its successor was
        # never used, and past the 180 s window above the session used to end (401 TOKEN_REVOKED → both cookies cleared). «Rotated token presented again = theft» holds only once the successor has been
        # USED. So: the successor exists, was never rotated or ended, has not expired; this token was ended by a ROTATION (an explicit revoke lowers `expires_at` to `revoked_at` — it fails the
        # `expires_at > now()` line, the same structural test as the window above) and its successor is still alive. The session goes on with a new pair (the successor is spent, below).
        _lost_answer = False
        _lost_links: list[str] = []
        if revoked_user_id is None and settings.auth_refresh_lost_answer_continuation:
            _now_lost = datetime.now(timezone.utc)
            _lost = (await session.execute(
                select(RefreshToken.user_id, RefreshToken.org_id, RefreshToken.project_id, RefreshToken.replaced_by).where(
                    RefreshToken.token_hash == token_hash,
                    RefreshToken.expires_at > _now_lost,
                    _lost_answer_open(_now_lost),
                )
            )).first()
            if _lost:
                revoked_user_id = _lost.user_id
                rt_org_id, rt_project_id = _lost.org_id, _lost.project_id
                _lost_answer = True
                # ONE live token: the unused successor is spent here (a rotation's end — atomic, single use, like the winner's UPDATE above) and the new pair is named as the successor of it AND of the
                # presented token, in the new row's transaction. Without this the person and a holder of the old key would each get a live pair that does not know of the other. If another request spent
                # it a moment ago (0 rows) this one is the straggler of that race: a fork like the 180 s window makes, nothing linked.
                _spent = (await session.execute(
                    update(RefreshToken)
                    .where(RefreshToken.id == _lost.replaced_by, RefreshToken.revoked_at.is_(None), RefreshToken.expires_at > _now_lost)
                    .values(revoked_at=_now_lost)
                    .returning(RefreshToken.token_hash)
                )).first()
                if _spent is not None:
                    _lost_links = [token_hash, _spent.token_hash]
                elif not await _successor_was_spent_by_a_rotation(session, _lost.replaced_by):
                    # 0 rows and the successor was NOT spent by a rotation: an explicit end (a switch · the orphan clean-up · a revoke) took it between the read above and this statement — a pair made from the
                    # old token now would bring back what that end ended. Refused like any other dead token.
                    revoked_user_id, _lost_answer = None, False
        if revoked_user_id is None:
            # #2124(관측성 보강 — 오르테가군 요청 2026-07-27): 하드 401은 지금까지 계정 상관이
            # 0이라 "누가 이 루프에 빠졌는지" 못 쫓았다(prod 실측: 같은 key가 ~20초 간격으로
            # 수십 회 반복 — "가끔 풀린다"가 아니라 "빠지면 못 나온다"). row 자체(만료/폐기든)가
            # 있으면 user_id를 읽기만(best-effort, 인가 판정에 영향 0 — 이미 위에서 거부 확定
            # 後의 순수 로깅 조회) 해 로그에 싣는다. 새 규칙 발명 0 — window_reuse가 이미
            # 로깅하는 user_id 축을 실패 로그에도 동일하게 확장하는 것뿐.
            #
            # story #2449 AC1(계측 전환, 페드루 PO 지시 2026-09-16 — AC0 실측이 N=1이라
            # 처방 A(탭 락, 동시요청 경합 전제)를 그 표본이 지지 못함 확認. 다음 사건이
            # «동시경합 straggler» vs «같은 브라우저가 이미 회전된 RT를 오래 들고 있었다»
            # (Set-Cookie 미반영류) 어느 클래스인지 자동으로 가르도록 3필드 추가):
            # delta_since_revoke_s(제시된 RT가 이미 폐기/회전됐다면 그 시각부터 지금까지
            # 경과초 — #2449 AC0가 실측한 「직전 성공 회전과의 Δ」를 매 사건마다 로그
            # 하나로 즉시 구한다) · successor_used(그 회전의 후속 RT, replaced_by가
            # 이후 실제로 또 회전됐는지 — True면 «정상 소유 탭이 이미 새 토큰을 정상
            # 사용 중」이라 이 실패는 순수 straggler, False/None이면 후속 토큰 자체가
            # 아직 한 번도 안 쓰였다는 뜻이라 다른 클래스를 시사) · ua(User-Agent, 같은
            # UA 반복이면 다중기기 아닌 단일 브라우저 장시간 유휴 가설 지지). PII 0 —
            # 셋 다 이미 관측 가능한 시스템 사실(시각차·불리언·UA 문자열)이지 개인식별
            # 정보가 아니다.
            _diag_row = (await session.execute(
                select(RefreshToken.user_id, RefreshToken.revoked_at, RefreshToken.expires_at, RefreshToken.replaced_by, RefreshToken.family_id)
                .where(RefreshToken.token_hash == token_hash)
            )).first()
            _diag_user_id = _diag_row.user_id if _diag_row else None
            _diag_delta_since_revoke_s: float | None = None
            _diag_successor_used: bool | None = None
            if _diag_row is not None and _diag_row.revoked_at is not None:
                _diag_delta_since_revoke_s = (
                    datetime.now(timezone.utc) - _diag_row.revoked_at
                ).total_seconds()
                if _diag_row.replaced_by is not None:
                    _successor_revoked_at = (await session.execute(
                        select(RefreshToken.revoked_at).where(RefreshToken.id == _diag_row.replaced_by)
                    )).scalar_one_or_none()
                    _diag_successor_used = _successor_revoked_at is not None
            # story 4778 (AC2b) — SUPERSEDED, not REVOKED: this token was ended by a switch (explicit revoke: `expires_at` was lowered to `revoked_at` with it · `replaced_by` points at the
            # token that switch issued) a moment ago, and the session that successor carries on is not itself ended by a logout or a password change. The session did not die: it moved on, and the browser's refresh
            # that left with the old token before it saved the switch's cookie is just late. The answer is the same 401 — NO new token (a superseded token is never exchanged) — with a
            # different word, so the BFF and the proxy do not clear the cookie the browser is about to replace. Only inside `auth_refresh_superseded_window_seconds`: past it, or for any
            # other end (logout · password change · rotation older than the resolve window · admin revoke), the word is TOKEN_REVOKED as before.
            _now = datetime.now(timezone.utc)
            if await _was_superseded_by_a_switch(session, _diag_row, _now):  # story 4782: the same test the switches use (`_claim_switching_session`)
                logger.info(
                    "auth.refresh superseded key=%s user_id=%s delta_since_revoke_s=%s",
                    correlation_key, _diag_user_id, round((_now - _diag_row.revoked_at).total_seconds(), 3),
                )
                return _err(
                    "TOKEN_SUPERSEDED", "Refresh token superseded by a newer session token", 401,
                    headers={"X-Auth-Correlation": correlation_key},
                )
            # story 5162 — reuse: a token a ROTATION ended (`expires_at` still above `revoked_at`: an explicit end — logout · switch · password change · orphan clean-up — lowers it to the end time) whose successor
            # was itself spent by a rotation (the person is on the newer token): the old key is in the hands of somebody the real holder is not. Past the window (this branch is only reached past it) the whole
            # family of that sign-in ends — not only this request. The answer to this request is the same 401 as before.
            if (
                settings.auth_refresh_reuse_ends_family
                and _diag_row is not None and _diag_row.family_id is not None and _diag_row.replaced_by is not None
                and _diag_row.revoked_at is not None and _diag_row.expires_at > _diag_row.revoked_at and _diag_row.expires_at > _now
            ):
                if await _successor_was_spent_by_a_rotation(session, _diag_row.replaced_by):
                    # the family ends under the EXCLUSIVE person lock, like a logout: this request holds the shared one (an issuer), and a refresh of the person's live token in flight would otherwise commit
                    # its new row after this statement's snapshot and survive it. Commit first (the shared lock goes with it), then queue behind every issuer in flight.
                    await session.commit()
                    await _lock_person_sessions(session, _diag_row.user_id, exclusive=True)
                    _ended = await _end_session_family(session, _diag_row.user_id, _diag_row.family_id, datetime.now(timezone.utc))
                    await session.commit()
                    logger.warning(
                        "auth.refresh reuse_ends_family key=%s user_id=%s live_tokens_ended=%s", correlation_key, _diag_user_id, _ended,
                    )
            _diag_ua = request.headers.get("user-agent", "")[:200]
            logger.warning(
                "auth.refresh 실패 reason=token_not_found_or_revoked_or_expired key=%s user_id=%s "
                "delta_since_revoke_s=%s successor_used=%s ua=%r",
                correlation_key, _diag_user_id, _diag_delta_since_revoke_s, _diag_successor_used, _diag_ua,
            )
            # story #2449 CHANGES(카디르 codex 읽기 검수, 페드루 PO 채택 2026-09-16
            # 13:28Z) — 이 로그의 correlation_key(위 #2449 계측 3필드와 같은 값)가
            # BFF(route.ts) warn 로그엔 안 실려 두 로그 줄을 자동으로 못 짝지었다.
            # 비밀값 아님(token_hash[:12], 원본 토큰 복원 불가) — 응답 헤더로 얹어
            # BFF가 그대로 읽어 자기 로그에 반영하게 한다.
            return _err(
                "TOKEN_REVOKED", "Refresh token revoked or expired", 401,
                headers={"X-Auth-Correlation": correlation_key},
            )
        logger.info(
            "auth.refresh chain_resolve_window_reuse key=%s user_id=%s "
            "reason=%s",
            correlation_key, revoked_user_id,
            "lost_answer_successor_never_used" if _lost_answer else "multi_instance_race_loser_fork_rotation",
        )

    user = await _get_user_by_id(session, revoked_user_id)
    if not user:
        logger.warning(
            "auth.refresh 실패 reason=user_not_found key=%s user_id=%s", correlation_key, revoked_user_id,
        )
        return _err("USER_NOT_FOUND", "User not found", 401)

    _md = await _refresh_session_context(user, session, rt_org_id, rt_project_id)  # story #4400 — this session's org
    if settings.build_app_metadata_defallback:
        _persist_resolved_context(user, _md)  # 908075db 단계2: side-effect 호출부 이관
    # story #3247 — session_started_at은 원 refresh 토큰(위에서 이미 decode한 payload)의
    # 값을 그대로 이월한다(refresh가 이 세션의 "시작"을 다시 찍으면 재검증 우회체인이
    # 뚫린다 — 카디르+codex 2라운드 QA 실증). 그 토큰에 그 값이 없으면(마이그 이전 구
    # 토큰) 새 토큰에도 없다 — totp/disable이 그걸 fail-closed(password 경로 불허)로 해석.
    _session_started_at = payload.get("session_started_at")
    # story #3649(보안 결함, 카디르 재현 확定) — 비밀번호 변경/설정 확認 뒤에도 옛
    # refresh token(만료까지 최장 REFRESH_TOKEN_EXPIRE_DAYS)이 이 경로로 계속 새
    # 토큰을 낳아 옛 세션이 무기한 이어졌다. 재발급 «직전» 여기서 막는다 —
    # _store_refresh_token 前이라 새 RT 자체가 안 생긴다(부분 커밋 없음).
    if _is_session_stale_after_password_change(user, _session_started_at):
        logger.warning(
            "auth.refresh 실패 reason=session_invalidated_by_password_change key=%s user_id=%s",
            correlation_key, user.id,
        )
        return _err("SESSION_INVALIDATED", "Password was changed — please log in again", 401)
    tokens = create_tokens(
        str(user.id), email=user.email, app_metadata=_md, session_started_at=_session_started_at,
    )
    _, refresh_exp = create_refresh_token(
        str(user.id), expires_delta=timedelta(days=REFRESH_TOKEN_EXPIRE_DAYS),
        session_started_at=_session_started_at,
    )
    # story 4782 (second PR): the winner's `replaced_by` link is written by `_store_refresh_token` in the SAME transaction as the revoke above and the new row (it used to be a separate statement
    # after the commit; the revoke and the new row were already one transaction — the link was the only part that came later, and a phone removal / logout that follows the chain missed it)
    await _store_refresh_token(
        session, user, tokens["refresh_token"], refresh_exp, app_metadata=_md,
        replaces_token_hash=token_hash if won_atomic_rotation else (_lost_links or None),
        retire_orphan_branches=won_atomic_rotation,  # story 4915: only the WINNER cleans; a fork (the loser) makes no more orphans than it is
        parent_token_hash=token_hash,  # story 4782 (third PR): the winner AND the race loser's fork belong to the session of the token they were made from
    )
    # #2124(관측성 보강): 성공 회전도 old_key→new_key로 로깅 — 지금까지 성공 경로엔 로그가
    # 아예 없어(까심발견류 '침묵이 결함을 오래 살린다'와 동형) "회전은 성공했는데 클라가 새
    # 토큰을 저장 못 했는가(㉮)"를 훗날 old_key의 하드 401과 new_key의 미사용 여부로 대조
    # 가능하게 한다. ⛔이 로그만으론 ㉮/㉯/㉰을 이 순간 즉시 못 가른다 — 다음 요청과의 대조가
    # 필요(추가 조사 축이지 이 changeset의 판정은 아님).
    new_correlation_key = hash_token(tokens["refresh_token"])[:12]
    logger.info(
        "auth.refresh rotated old_key=%s new_key=%s user_id=%s", correlation_key, new_correlation_key, user.id,
    )

    return _ok(tokens)


# ─── POST /api/v2/auth/switch-account ─────────────────────────────────────────

@router.post("/switch-account")
@limiter.limit("20/minute")
async def switch_account(
    request: Request,
    body: RefreshRequest,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    """멀티계정 switcher — vault 의 target refresh token 으로 active 세션 전환(rotation).

    refresh 와 동형(타겟 RT 검증→rotate→신규 tokens)이되, FE 가 활성화할 project_id 를 동봉한다
    (라이브 회귀: BE 미구현 404 → switch 무동작). single-use RT rotation 으로 이중소비 방지.
    """
    try:
        payload = decode_jwt(body.refresh_token)
    except JWTError:
        return _err("INVALID_TOKEN", "Invalid refresh token", 401)

    if payload.get("type") != "refresh":
        return _err("INVALID_TOKEN", "Not a refresh token", 401)

    token_hash = hash_token(body.refresh_token)
    _lock_user = _refresh_payload_user_id(payload)  # story 4782 (second PR): queue with an all-device revoke on the person's session lock (`_lock_person_sessions`)
    if _lock_user is not None:
        await _lock_person_sessions(session, _lock_user, exclusive=False)
    # ⚠️ 원자 single-use rotation(까심 TOCTOU): SELECT-then-UPDATE 비원자면 동시 2요청이 둘 다
    # 통과해 double-spend. 검증+revoke 를 단일 UPDATE...WHERE revoked_at IS NULL...RETURNING 으로
    # 원자화 — 동시 요청 중 정확히 1건만 row 매치(나머지 0행→401).
    rotated = (await session.execute(
        update(RefreshToken)
        .where(
            RefreshToken.token_hash == token_hash,
            RefreshToken.revoked_at.is_(None),
            RefreshToken.expires_at > datetime.now(timezone.utc),
        )
        .values(revoked_at=datetime.now(timezone.utc))
        .returning(RefreshToken.user_id, RefreshToken.org_id, RefreshToken.project_id)
    )).first()
    revoked_user_id = rotated.user_id if rotated else None
    rt_org_id, rt_project_id = (rotated.org_id, rotated.project_id) if rotated else (None, None)
    if revoked_user_id is None:
        return _err("TOKEN_REVOKED", "Refresh token revoked or expired", 401)

    user = await _get_user_by_id(session, revoked_user_id)
    if not user:
        return _err("USER_NOT_FOUND", "User not found", 401)

    _md = await _refresh_session_context(user, session, rt_org_id, rt_project_id)  # story #4400 — this session's org
    if settings.build_app_metadata_defallback:
        _persist_resolved_context(user, _md)  # last_project_id/last_org_id 영속
    # story #3247 — refresh_token()과 동형(위 §3247 주석 참고) — 타겟 계정의 원 세션 시작
    # 시각을 그대로 이월.
    _session_started_at = payload.get("session_started_at")
    # story #3649 — refresh_token()과 동형(위 §3649 주석 참고).
    if _is_session_stale_after_password_change(user, _session_started_at):
        return _err("SESSION_INVALIDATED", "Password was changed — please log in again", 401)
    tokens = create_tokens(
        str(user.id), email=user.email, app_metadata=_md, session_started_at=_session_started_at,
    )
    _, refresh_exp = create_refresh_token(
        str(user.id), expires_delta=timedelta(days=REFRESH_TOKEN_EXPIRE_DAYS),
        session_started_at=_session_started_at,
    )
    # story 4778 — the rotation names its successor, as `refresh_token()` does (audit only for the grace window: no rule of it reads the link; the refresh route's «superseded» answer follows it). A rotated
    # token that points at nothing looks exactly like a rotation still in flight. Story 4782 (second PR): written in the SAME transaction as the revoke and the new row (`replaces_token_hash`).
    await _store_refresh_token(session, user, tokens["refresh_token"], refresh_exp, app_metadata=_md, replaces_token_hash=token_hash, parent_token_hash=token_hash)

    return _ok({
        **tokens,
        "project_id": str(user.last_project_id) if user.last_project_id else None,
    })


# ─── POST /api/v2/auth/logout ────────────────────────────────────────────────

@router.post("/logout")
async def logout(
    body: LogoutRequest,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    token_hash = hash_token(body.refresh_token)
    # story #3649(보안 결함) — expires_at도 함께 내려 refresh()의 유예창 select
    # (`expires_at > now()` 조건)가 구조적으로 이 RT를 재사용 대상에서 뺀다(§3649
    # 주석, refresh_token() 참고) — 명시 logout은 회전 경합 straggler 구제 대상이
    # 아니다.
    presented = (await session.execute(select(RefreshToken.id, RefreshToken.user_id).where(RefreshToken.token_hash == token_hash))).first()
    if presented is not None:
        # story 4782 (second PR): the person's session lock FIRST (exclusive). The walk forward below follows `replaced_by` from the presented token; without the lock a rotation of a LATER token of the
        # same lineage in flight (S -> S2 while this logout waits on S's row) commits after the walk's snapshot was taken and S2 is missed. With it, every rotation in flight has committed — links
        # included — before the walk reads, and a rotation that comes after finds its token ended.
        await _lock_person_sessions(session, presented.user_id, exclusive=True)
    _now = datetime.now(timezone.utc)
    await session.execute(
        update(RefreshToken)
        .where(RefreshToken.token_hash == token_hash, RefreshToken.revoked_at.is_(None))
        .values(**_explicit_revoke_values(_now))
    )
    # story 4782 — the tokens a refresh spent on the way to this one keep their grace window (§2449) after this logout, and a refresh with one of
    # them forks a new pair for the session that just ended. They end with it (the same close `_revoke_other_sessions` makes for its roads).
    # Second PR: the cookie this logout was sent with may itself have been rotated out a moment ago (a refresh won the race): the tokens a rotation made FROM it are the same session — they end — and the
    # grace windows of the rotated ones (that cookie included) close.
    if presented is not None:
        await _end_sessions_following(session, presented.user_id, presented.id, _now)
        await _close_grace_windows_leading_to(session, presented.user_id, presented.id, _now)
        # story 4782 (third PR): the whole family of the sign-in, whichever token of it this cookie is — a rotation race LOSER's fork (nothing points at it) and a winner's far end alike. The family is read
        # NOW, after the exclusive lock: a token from before migration 0468 that was rotated while this logout waited has just been given its family (read before the wait it would still be NULL and the
        # fork of that rotation would survive).
        for family_id in await _families_of_lineage(session, presented.user_id, presented.id):
            await _end_session_family(session, presented.user_id, family_id, _now)
    await session.commit()
    return _ok({"ok": True})


# ─── POST /api/v2/auth/totp/setup ────────────────────────────────────────────

@router.post("/totp/setup")
async def totp_setup(
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
) -> JSONResponse:
    user = await _get_user_by_id(session, uuid.UUID(auth.user_id))
    if not user:
        return _err("USER_NOT_FOUND", "User not found", 404)
    if user.totp_enabled:
        return _err("TOTP_ALREADY_ENABLED", "TOTP already enabled", 409)

    secret = generate_totp_secret()
    await session.execute(
        update(User).where(User.id == user.id).values(totp_secret=secret)
    )
    await session.commit()

    uri = get_totp_provisioning_uri(secret, user.email)
    return _ok({"totp_secret": secret, "provisioning_uri": uri})


# ─── POST /api/v2/auth/totp/verify ───────────────────────────────────────────

@router.post("/totp/verify")
async def totp_verify(
    request: Request,
    body: TotpVerifyRequest,
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
) -> JSONResponse:
    user = await _get_user_by_id(session, uuid.UUID(auth.user_id))
    if not user:
        return _err("USER_NOT_FOUND", "User not found", 404)
    if not user.totp_secret:
        return _err("TOTP_NOT_SETUP", "TOTP not initialized", 400)

    if not verify_totp(user.totp_secret, body.code):
        return _err("INVALID_TOTP", "Invalid TOTP code", 403)

    await session.execute(
        update(User).where(User.id == user.id).values(totp_enabled=True)
    )
    _ip = audit_client_ip(request)
    _ua = request.headers.get("user-agent")
    await _write_audit(
        session, "2fa_enabled",
        user_id=user.id,
        email=user.email,
        ip_address=_ip,
        user_agent=_ua,
    )
    await session.commit()
    return _ok({"totp_enabled": True})


# ─── POST /api/v2/auth/totp/disable ──────────────────────────────────────────
# story #3247 — 인벤토리(#3246) 발견 A: FE `/api/v2/auth/2fa/disable`가 이 라우트 부재로
# 항상 404였다(2fa≠totp 네이밍도 불일치·별도 문제). 이 엔드포인트로 네이밍을 totp 축에
# 통일(setup/verify와 동형) — FE도 같이 정정한다(PR 본문에 명기).

@router.post("/totp/disable")
async def totp_disable(
    body: TotpDisableRequest,
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
) -> JSONResponse:
    user = await _get_user_by_id(session, uuid.UUID(auth.user_id))
    if not user:
        return _err("USER_NOT_FOUND", "User not found", 404)
    if not user.totp_enabled:
        return _err("TOTP_NOT_ENABLED", "TOTP is not enabled", 400)

    if body.code:
        if not verify_totp(user.totp_secret or "", body.code):
            return _err("INVALID_TOTP", "Invalid TOTP code", 403)
    elif body.password:
        # 카디르+codex QA 지적(PR#3634) — 우회체인 실증: OAuth 전용 계정(비밀번호 없음)의
        # 탈취 세션/API키로 ①set-password(재인증 0, 별건 ab2a503f)로 방금 비밀번호를 심고
        # → ②그 비밀번호를 여기 제출 → ③서버가 정상 재검증으로 인정해 2FA 해제. 독립
        # 자격증명 0으로 뚫린다. 처방(PO 방향 A) 최소방어선 2단:
        #
        # ① 카디르+codex QA 2라운드(PR#3634) — 1라운드 방어(iat 대조)가 refresh 왕복
        # 한 번에 뚫렸다: iat은 "토큰 발급 시각"이라 /auth/refresh가 매번 새로 찍는데,
        # ①set-password로 비밀번호를 심고 ②refresh해 iat을 password_set_at보다 뒤로
        # 밀고 ③그 새 토큰으로 여기 제출하면 통과했다. 필요한 건 refresh가 갱신하지
        # 않는 "이 세션이 실제로 언제 시작됐나" — session_started_at(security.py 신설
        # seam, register/login/oauth_callback만 지금 시각을 찍고 refresh/switch-account/
        # switch-project/switch-org는 원 값을 이월). API키(sk_live_/hu_live_) 경로와
        # 이 seam 도입 이전 구 토큰 둘 다 이 클레임이 없다 — 판별 수단이 없으니
        # password 분기 자체를 불허(fail-closed, TOTP 코드 경로는 그대로 열려 있다).
        if "session_started_at" not in auth.claims:
            return _err("PASSWORD_REVERIFICATION_REQUIRES_SESSION", "Password re-verification requires a browser session with an up-to-date login", 403)

        # PO QA 지적(PR#3634) — OAuth 가입 유저는 hashed_password=""(register()의 OAuth
        # 분기, set-password가 그 의미를 문서화)라 verify_password(pw, "")를 그대로
        # 타면 passlib이 빈 해시를 식별 못 해 UnknownHashError(→500, AC1의 "서버 명시
        # 거부"가 아님)로 샌다 — 비밀번호 자체가 없는 계정은 명시 403으로 먼저 거른다.
        if not user.hashed_password:
            return _err("PASSWORD_NOT_SET", "This account has no password set", 403)
        if not verify_password(body.password, user.hashed_password):
            return _err("WRONG_PASSWORD", "Incorrect password", 403)

        # ② 그 비밀번호가 "이 세션이 시작된 시각보다 먼저" 존재했을 때만 유효한
        # 재검증으로 인정 — story #3649로 공용 함수(_is_session_stale_after_password_
        # change, 위)로 뺐다(refresh/switch-* 재발급 경로 4곳과 같은 비교식 재사용).
        if _is_session_stale_after_password_change(user, auth.claims.get("session_started_at")):
            return _err("PASSWORD_TOO_RECENT", "Password was set after this session started — please log in again", 403)
    else:
        return _err("REVERIFICATION_REQUIRED", "TOTP code or password required", 400)

    await session.execute(
        update(User).where(User.id == user.id).values(
            totp_enabled=False, totp_secret=None,
        )
    )
    await _write_audit(
        session, "2fa_disabled",
        user_id=user.id,
        email=user.email,
    )
    await session.commit()
    return _ok({"totp_enabled": False})


# ─── OAuth ────────────────────────────────────────────────────────────────────

# story #2155(2026-07-23, 선생님 지시): GitHub 로그인 제거 — 첫 화면 로그인 버튼이
# "개발자 도구" 포지셔닝을 말하지 않게 하기 위함(GitHub App/봇 연동 `github_app.py`는
# 완전히 별개 물건이라 무관 — config.py:209 주석 참조). 제거 전 prod 실측(디디, 읽기전용
# 1회 잡): github_id는 있으나 다른 로그인 수단이 없는 사용자 0명 — 이관 경로 불요.
#
# story #3118(Sign in with Apple, App Store Guideline 4.8) — "google 하나뿐"이던 전제가
# 깨져 아래 provider 분기가 실제로 쓰인다. Apple은 Google과 프로토콜 모양이 다르다:
# userinfo GET 엔드포인트가 없고(id_token JWT 안에 sub/email이 실려온다, JWKS로 서명 검증),
# client_secret도 고정 문자열이 아니라 매 요청 서명하는 JWT다(_client_secret() 참고). 그래서
# "userinfo_url" 대신 "jwks_url"을 두고, oauth_callback()의 2번 단계(userinfo 조회)가
# provider별로 완전히 다른 코드 경로를 탄다(아래 참고).
_OAUTH_CONFIGS: dict[str, dict] = {
    "google": {
        "authorize_url": "https://accounts.google.com/o/oauth2/v2/auth",
        "token_url": "https://oauth2.googleapis.com/token",
        "userinfo_url": "https://www.googleapis.com/oauth2/v3/userinfo",
        "scope": "openid email profile",
        "id_field": "sub",
        "email_field": "email",
    },
    "apple": {
        "authorize_url": "https://appleid.apple.com/auth/authorize",
        "token_url": "https://appleid.apple.com/auth/token",
        "jwks_url": "https://appleid.apple.com/auth/keys",
        "scope": "name email",
        "id_field": "sub",
        "email_field": "email",
    },
}


def _redirect_uri(provider: str) -> str:
    return f"{settings.app_url}/api/auth/callback/{provider}"


def _client_id(provider: str) -> str:
    if provider == "apple":
        return settings.apple_services_id
    return settings.google_client_id


def _client_secret(provider: str) -> str:
    if provider == "apple":
        return apple_client_secret_jwt(
            team_id=settings.apple_team_id,
            services_id=settings.apple_services_id,
            key_id=settings.apple_key_id,
            private_key_pem=settings.apple_private_key,
        )
    return settings.google_client_secret


async def _verify_apple_id_token(client: httpx.AsyncClient, id_token: str, *, expected_audience: str) -> dict:
    """Apple id_token(JWT)을 JWKS로 서명 검증하고 클레임을 반환한다.

    story #3118 — Apple은 userinfo 엔드포인트가 없어 이 토큰의 sub/email 클레임이 유일한
    신원 출처다. 서명 검증 없이 디코드만 하면 위조 토큰을 그대로 신뢰하는 구멍이 생기므로,
    매 호출마다 Apple의 공개 JWKS(https://appleid.apple.com/auth/keys)를 받아 헤더의 kid에
    맞는 키만 골라 RS256으로 검증한다(캐싱 안 함 — 로그인은 고빈도 경로가 아니고, Apple이
    키를 순환해도 캐시 미스로 인한 로그인 실패를 만들지 않는 쪽이 더 안전하다).
    """
    unverified_header = jose_jwt.get_unverified_header(id_token)
    kid = unverified_header.get("kid")
    if not kid:
        raise JWTError("Apple id_token missing kid header")

    jwks_resp = await client.get(_OAUTH_CONFIGS["apple"]["jwks_url"])
    if jwks_resp.status_code != 200:
        raise JWTError("Failed to fetch Apple JWKS")
    matching_key = next((k for k in jwks_resp.json().get("keys", []) if k.get("kid") == kid), None)
    if not matching_key:
        raise JWTError("No matching Apple JWKS key for id_token kid")

    return jose_jwt.decode(
        id_token,
        matching_key,
        algorithms=["RS256"],
        audience=expected_audience,
        issuer="https://appleid.apple.com",
    )


class OAuthExchangeError(Exception):
    """code→token/userinfo 교환 실패. .code/.message가 그대로 _err() 응답에 매핑된다.

    story #3122 — 로그인 콜백(oauth_callback)과 계정연결 콜백(oauth_link_callback)이
    같은 프로토콜 단계(code→token→userinfo, Apple이면 JWKS 서명검증까지)를 공유한다.
    Apple id_token 검증 같은 보안 로직을 두 곳에 복붙해두면 한쪽만 고치고 잊는 사고가
    나기 쉬워 단일 헬퍼(_exchange_oauth_code_for_userinfo)로 추출했다."""

    def __init__(self, code: str, message: str) -> None:
        self.code = code
        self.message = message
        super().__init__(message)


async def _exchange_oauth_code_for_userinfo(
    client: httpx.AsyncClient, provider: str, cfg: dict, code: str,
) -> tuple[str, str, bool]:
    """code→access_token 교환 후 (oauth_id, email, email_verified) 반환. story 4722: `email_verified` = the PROVIDER said the address is verified
    (Google userinfo / Apple id_token `email_verified`: `true` or `"true"`) — a missing or false claim is NOT verified. email은 provider가 안 주면 ""(빈
    문자열) — Apple은 최초 인가 이후 재인가에서 email을 아예 안 돌려주는 게 공식 동작이라
    "필수 여부" 판단은 호출부 책임으로 남긴다(oauth_callback은 신규가입에 이메일이 필수라
    직접 검사하고, oauth_link_callback은 oauth_id만 있으면 충분 — 이메일로 아무것도 안 함)."""
    token_resp = await client.post(
        cfg["token_url"],
        data={
            "client_id": _client_id(provider),
            "client_secret": _client_secret(provider),
            "code": code,
            "redirect_uri": _redirect_uri(provider),
            "grant_type": "authorization_code",
        },
        headers={"Accept": "application/json"},
    )
    if token_resp.status_code != 200:
        raise OAuthExchangeError("OAUTH_TOKEN_EXCHANGE_FAILED", "Failed to exchange code for token")
    token_data = token_resp.json()
    access_token = token_data.get("access_token")
    if not access_token:
        raise OAuthExchangeError("OAUTH_NO_TOKEN", "No access_token in response")

    if provider == "apple":
        id_token = token_data.get("id_token")
        if not id_token:
            raise OAuthExchangeError("OAUTH_NO_TOKEN", "No id_token in response")
        try:
            userinfo = await _verify_apple_id_token(client, id_token, expected_audience=_client_id(provider))
        except JWTError:
            raise OAuthExchangeError("OAUTH_USERINFO_FAILED", "Failed to verify Apple id_token")
    else:
        userinfo_resp = await client.get(
            cfg["userinfo_url"],
            headers={"Authorization": f"Bearer {access_token}"},
        )
        if userinfo_resp.status_code != 200:
            raise OAuthExchangeError("OAUTH_USERINFO_FAILED", "Failed to fetch user info")
        userinfo = userinfo_resp.json()

    oauth_id = str(userinfo.get(cfg["id_field"], ""))
    email = (userinfo.get(cfg["email_field"]) or "").lower().strip()
    return oauth_id, email, _provider_says_verified(userinfo)


def _provider_says_verified(userinfo: dict) -> bool:
    """story 4722 AC2: only an explicit true counts (Google sends a boolean, Apple a boolean or the exact string "true"); absent / false / anything else → not verified.
    Story 4725 (Didi's codex 01a1472e): no trimming and no case folding — `" TRUE "` is not what either provider sends."""
    v = userinfo.get("email_verified")
    return v is True or v == "true"


class OAuthCallbackRequest(BaseModel):
    provider: str
    code: str
    state: str
    tos_accepted: bool = False
    invite_token: str | None = None  # AC4: OAuth 가입 시 초대 자동 수락
    # story #3204 — register()와 동일 계약(신뢰 경계 밖 자유 텍스트, 신규 유저 생성
    # 분기에서만 사용 — 기존 유저 매칭/링크 분기는 무시한다, 재가입이 아니므로).
    signup_utm_source: str | None = None
    signup_utm_medium: str | None = None
    signup_utm_campaign: str | None = None
    signup_referrer: str | None = None

    @field_validator("signup_utm_source", "signup_utm_medium", "signup_utm_campaign")
    @classmethod
    def clamp_utm(cls, v: str | None) -> str | None:
        return _clamp_attribution_utm(v)

    @field_validator("signup_referrer")
    @classmethod
    def clamp_referrer(cls, v: str | None) -> str | None:
        return _clamp_attribution_referrer(v)


def _provider_configured(provider: str) -> bool:
    """story 5182 AC3: a sign-in provider WORKS on this server only when the server has what its code exchange needs — Google: a client id AND its secret; Apple: the Services ID · team · key id · the private key.
    The answer is read from this server's own settings (never from the web build), so a server with no Google settings shows no Google button and one with them does."""
    if provider == "google":
        return bool(settings.google_client_id.strip() and settings.google_client_secret.strip())
    if provider == "apple":
        return bool(
            settings.apple_services_id.strip() and settings.apple_team_id.strip()
            and settings.apple_key_id.strip() and settings.apple_private_key.strip()
        )
    return False


@router.get("/providers")
async def auth_providers() -> JSONResponse:
    """story 5182 AC3: which social sign-ins work on THIS server — the sign-in and sign-up pages draw a provider's button only when it says true. Public (the pages ask before anyone is signed in);
    it answers two booleans and nothing of the settings (no id · no secret · no URL)."""
    return _ok({"google": _provider_configured("google"), "apple": _provider_configured("apple")})


@router.get("/oauth/{provider}/authorize")
async def oauth_authorize(provider: str) -> JSONResponse:
    if provider not in _OAUTH_CONFIGS:
        return _err("INVALID_PROVIDER", f"Unsupported provider: {provider}", 400)
    # story 5205: a server that does not have what this provider's sign-in needs (the SAME judgement GET /providers answers — `_provider_configured`, no second list) sends nobody to the provider:
    # the start address used to build a provider address with an empty client id, and a person who came by it directly (a typed address · an old bookmark) met the provider's error page
    if not _provider_configured(provider):
        return _err("PROVIDER_NOT_CONFIGURED", f"This server does not use {provider} sign-in", 404)
    cfg = _OAUTH_CONFIGS[provider]
    state = create_oauth_state_token(provider)
    params = {
        "client_id": _client_id(provider),
        "redirect_uri": _redirect_uri(provider),
        "response_type": "code",
        "scope": cfg["scope"],
        "state": state,
    }
    if provider == "google":
        params["access_type"] = "offline"
        params["prompt"] = "select_account"
    if provider == "apple":
        # Apple 공식 요건 — scope에 name/email이 있으면 GET 리다이렉트가 아니라 콜백 URL로
        # POST(form_post)해야 한다(Apple 스펙, GET이면 invalid_request). FE 콜백 라우트
        # (apps/web/src/app/api/auth/callback/[provider]/route.ts)가 이 provider에 한해
        # POST 바디도 받아야 한다 — story #3118 FE 변경분 참고.
        params["response_mode"] = "form_post"
    url = f"{cfg['authorize_url']}?{urlencode(params)}"
    return _ok({"url": url, "state": state})


@router.post("/oauth/callback")
async def oauth_callback(
    request: Request,
    body: OAuthCallbackRequest,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    provider = body.provider
    if provider not in _OAUTH_CONFIGS:
        return _err("INVALID_PROVIDER", f"Unsupported provider: {provider}", 400)
    cfg = _OAUTH_CONFIGS[provider]

    # state JWT 검증 (CSRF 방지)
    try:
        decode_oauth_state_token(body.state, provider)
    except JWTError:
        return _err("INVALID_STATE", "OAuth state is invalid or expired", 400)

    async with httpx.AsyncClient(timeout=15) as client:
        try:
            oauth_id, email, provider_email_verified = await _exchange_oauth_code_for_userinfo(client, provider, cfg, body.code)
        except OAuthExchangeError as exc:
            return _err(exc.code, exc.message, 400)

    if not oauth_id or not email:
        return _err("OAUTH_MISSING_INFO", "Missing id or email from provider", 400)

    # 3. 기존 유저 조회 (oauth_id 기준 → email 기준 순)
    # story #3118 — "google 하나뿐"이던 시절의 하드코딩(User.google_id 고정)을 provider-
    # generic으로 연다. User 모델에 {provider}_id 컬럼이 없으면(등록 안 된 provider) 여기
    # AttributeError로 바로 터지는 게 맞다 — _OAUTH_CONFIGS에 provider가 있는데 컬럼이
    # 없는 상태는 배포 순서 실수(마이그레이션 누락)지 조용히 넘길 상황이 아니다.
    id_col = getattr(User, f"{provider}_id")
    result = await session.execute(select(User).where(id_col == oauth_id, User.is_active.is_(True), User.device_only.is_(False)))
    user = result.scalar_one_or_none()
    # story #3204 — sign_up 전환 이벤트 발화 신호. "신규 유저 생성" 분기(아래)에서만
    # true — 기존 유저를 provider_id/email로 찾아 링크만 한 경우는 로그인이지 가입이
    # 아니다(재가입 아님).
    is_new_user = False

    if not user:
        # story #3118(PO 확定 2026-08-26, private relay 이메일 특성) — Apple은 이메일 자동
        # 매칭 병합을 안 탄다. Apple의 "이메일 가리기" 기능 때문에 같은 사람이 Google=실
        # 이메일·Apple=매 앱마다 다른 relay 이메일을 쓸 수 있어, 이메일 매칭이 오히려
        # 엉뚱한 계정에 잘못 연결될 위험이 더 크다(A의 relay 이메일이 우연히 B의 실이메일과
        # 같을 순 없지만, 반대로 "당연히 매칭돼야 할 계정"이 매칭 안 되는 게 기본이 되므로
        # 자동 병합에 기대지 않는다 — Apple의 sub만이 신뢰 가능한 1차 키). 수동 "계정 연결"
        # UI는 별도 후속 스토리(PO 등재 예정) — 여기서는 항상 신규 생성한다.
        user = None if provider == "apple" else (
            await session.execute(select(User).where(User.email == email, User.is_active.is_(True), User.device_only.is_(False)))
        ).scalar_one_or_none()
        if user:
            # story 4724 (found by the 4722 codex read): linking this provider identity to an EXISTING account because the e-mail text matches
            # equates two identities on an address the provider itself did not vouch for. An attacker who controls a provider account that carries
            # someone else's address unverified would get that person's account (and its token). Only a provider-VERIFIED address may be matched
            # to an existing account. Decision for the other branch (below, a NEW account): it stays allowed with the provider's claim stored in
            # `email_verified` — creating a fresh identity equates nothing, and the account is held back from everything a proved mailbox unlocks
            # (4722: no invite auto-accept; creating an organization needs a verified mailbox).
            if not provider_email_verified:
                return _err(
                    "OAUTH_EMAIL_NOT_VERIFIED",
                    "The provider did not verify this e-mail address, so it cannot be linked to the existing account",
                    403,
                )
            reclaimed_epoch = None
            if not user.email_verified:
                # story 4725: the provider has just proved the mailbox of an account NOBODY had proved — what it held before (a password, sessions,
                # other provider ids, a two-factor secret, keys it made…) may be an earlier squatter's: dropped here, in this transaction
                # (see `_reclaim_unproved_account`). None = another proof got there first → the plain tie below.
                reclaimed_epoch = await _reclaim_unproved_account(
                    session, user, keep_provider=(provider, oauth_id), why=f"provider={provider}",
                    ip_address=audit_client_ip(request),
                )
            if reclaimed_epoch is None:
                # story 4838: the link writes the person's row — under the session lock, on an account still open (a deletion that got the lock first closed it)
                await _lock_person_sessions(session, user.id, exclusive=False)
                if not (await session.execute(select(User.is_active).where(User.id == user.id))).scalar_one_or_none():
                    await session.commit()
                    return _err("INVALID_CREDENTIALS", "Sign-in is no longer valid for this account", 401)
                await session.execute(
                    update(User).where(User.id == user.id).values(**{f"{provider}_id": oauth_id})
                )
            await session.commit()
            await session.refresh(user)
            if reclaimed_epoch is not None:
                await _wait_for_second_after(reclaimed_epoch)  # the session made below must be later than the cut-off
        else:
            # 신규 유저 생성 (비밀번호 없음 — OAuth 전용). story 4722 AC2: 이메일 인증 완료 = **공급자가 그렇게 말했을 때만**(Google/Apple
            # `email_verified` 참) — 예전엔 무조건 True여서 공급자가 «미확인»이라 한 주소도 초대 자동 수락 문을 열었다.
            if not body.tos_accepted:
                return _err("TOS_NOT_ACCEPTED", "You must accept the Terms of Service to register", 400)
            # story 5023: a workspace server's first-owner rule holds for a sign-up by a provider too. BY DESIGN a provider can never make the FIRST owner of a server: the setup code is typed with a password sign-up (the server host has no provider
            # configured anyway), so here there is no code — with no owner this is refused (SETUP_CODE_REQUIRED) and with an owner only an invitation opens it.
            from app.services import server_owner_setup
            refusal = await server_owner_setup.signup_refusal(session, email=email, setup_code_given=None, invite_token=body.invite_token)
            if refusal is not None:
                return _err(refusal[0], refusal[1], 403)
            from app.services.agent_onboarding_config import resolve_locale_from_request
            user = User(
                email=email,
                hashed_password="",
                is_active=True,
                email_verified=provider_email_verified,
                tos_accepted_at=datetime.now(timezone.utc),
                # story #3205 — register()와 동일 포착(발명 0).
                locale=resolve_locale_from_request(None, request.headers.get("accept-language")),
                # story #3204 — register()와 동일 포착(발명 0).
                signup_utm_source=body.signup_utm_source,
                signup_utm_medium=body.signup_utm_medium,
                signup_utm_campaign=body.signup_utm_campaign,
                signup_referrer=body.signup_referrer,
                **{f"{provider}_id": oauth_id},
            )
            session.add(user)
            try:
                await session.flush()
            except IntegrityError:
                await session.rollback()
                return _err("EMAIL_CONFLICT", "Email already registered", 409)
            is_new_user = True

            # AC4: invite_token 있으면 신규 OAuth 유저도 자동 수락
            if body.invite_token:
                accept_result = await _auto_accept_invitation(session, user, body.invite_token)
                if accept_result.get("ok"):
                    _apply_referral_attribution(user, accept_result)

            await session.commit()
            await session.refresh(user)

    # 4. JWT 발급
    from datetime import timedelta
    from app.core.security import ACCESS_TOKEN_EXPIRE_MINUTES, REFRESH_TOKEN_EXPIRE_DAYS

    # story 4838: as the password sign-in — the session below queues on the person's session lock, and what the provider's proof was matched to is read again under it (the account still open, the
    # provider id still the one that matched): an all-device revoke (the account's deletion · a reclaim…) either ran before → refused, nothing stored, or waits until this session is committed and ends it.
    await _lock_person_sessions(session, user.id, exclusive=False)
    _live = (await session.execute(select(User.is_active, id_col).where(User.id == user.id))).one_or_none()
    if _live is None or not _live[0] or _live[1] != oauth_id:
        await session.commit()
        return _err("INVALID_CREDENTIALS", "Sign-in is no longer valid for this account", 401)

    _md = await _sign_in_session_context(user, session)  # story 4762 — a live org, as a refresh
    if settings.build_app_metadata_defallback:
        _persist_resolved_context(user, _md)  # 908075db 단계2: side-effect 호출부 이관
    tokens = create_tokens(str(user.id), user.email, _md, session_started_at=int(datetime.now(timezone.utc).timestamp()))
    raw_refresh = tokens["refresh_token"]
    expires_at = datetime.now(timezone.utc) + timedelta(days=REFRESH_TOKEN_EXPIRE_DAYS)
    await _store_refresh_token(session, user, raw_refresh, expires_at, app_metadata=_md)

    return _ok({
        "access_token": tokens["access_token"],
        "refresh_token": raw_refresh,
        "token_type": "bearer",
        "expires_in": ACCESS_TOKEN_EXPIRE_MINUTES * 60,
        # story #3204 — FE route.ts가 이 값으로 목적지 URL에 sign_up 이벤트 발화 신호를
        # 붙인다(?signup=1). 본인 인증 응답 안이라 계정 존재 여부를 타인에게 누출하지
        # 않는다(PO 확認 2026-08-29).
        "is_new_user": is_new_user,
    })


# ─── OAuth Account Linking (story #3122) ──────────────────────────────────────
# #3118(Sign in with Apple) 그라운딩: Apple private relay 이메일이면 자동 이메일 병합이
# 원천 불가해(oauth_callback 위 주석 참고) 항상 신규 계정이 생긴다 — PO 확定 정책은
# "자동 병합에 안 기댄다, 병합은 사용자 주도 수동 연결로"였다. 이 3개 엔드포인트가 그
# link rail: authorize(로그인 rail과 별개 — 이미 로그인된 유저 전용)·callback(신규 JWT를
# 안 민팅한다 — 기존 세션에 provider_id만 붙인다)·unlink(최소 1개 로그인 수단 보장).

@router.get("/oauth/{provider}/link/authorize")
async def oauth_link_authorize(
    provider: str,
    auth: AuthContext = Depends(get_current_user),
) -> JSONResponse:
    if provider not in _OAUTH_CONFIGS:
        return _err("INVALID_PROVIDER", f"Unsupported provider: {provider}", 400)
    # story 5205: the link start asks the SAME judgement as the sign-in start and the pages' question (`_provider_configured`) — a server that does not use this provider builds no provider address (an empty client id used to reach the provider's error page)
    if not _provider_configured(provider):
        return _err("PROVIDER_NOT_CONFIGURED", f"This server does not use {provider} sign-in", 404)
    cfg = _OAUTH_CONFIGS[provider]
    # redirect_uri는 로그인 rail과 완전히 동일한 물리 경로(_redirect_uri) — Google/Apple
    # 콘솔에 등록된 콜백 도메인을 이 스토리 때문에 새로 추가할 필요가 없다. link 여부는
    # state의 link_user_id 클레임과 FE의 별도 oauth_link_{provider} 쿠키(BFF route)로만
    # 갈린다 — provider 쪽에서 보면 로그인 요청과 구분되지 않는다(의도된 설계).
    state = create_oauth_state_token(provider, link_user_id=auth.user_id)
    params = {
        "client_id": _client_id(provider),
        "redirect_uri": _redirect_uri(provider),
        "response_type": "code",
        "scope": cfg["scope"],
        "state": state,
    }
    if provider == "google":
        params["access_type"] = "offline"
        params["prompt"] = "select_account"
    if provider == "apple":
        params["response_mode"] = "form_post"
    url = f"{cfg['authorize_url']}?{urlencode(params)}"
    return _ok({"url": url, "state": state})


class OAuthLinkCallbackRequest(BaseModel):
    provider: str
    code: str
    state: str


@router.post("/oauth/{provider}/link/callback")
async def oauth_link_callback(
    provider: str,
    body: OAuthLinkCallbackRequest,
    request: Request,
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
) -> JSONResponse:
    if provider not in _OAUTH_CONFIGS or provider != body.provider:
        return _err("INVALID_PROVIDER", f"Unsupported provider: {provider}", 400)
    cfg = _OAUTH_CONFIGS[provider]

    try:
        state_payload = decode_oauth_state_token(body.state, provider)
    except JWTError:
        return _err("INVALID_STATE", "OAuth state is invalid or expired", 400)

    # 방어: state 발급 시점 유저 ≠ 콜백 시점 유저(10분 창 안에 로그아웃/계정전환) — 엉뚱한
    # 계정에 연결되는 걸 막는다. authorize 자체가 auth 필수라 link_user_id는 항상 있다.
    if state_payload.get("link_user_id") != auth.user_id:
        return _err("LINK_SESSION_MISMATCH", "Your session changed during linking — please try again", 409)

    async with httpx.AsyncClient(timeout=15) as client:
        try:
            oauth_id, _email, _verified = await _exchange_oauth_code_for_userinfo(client, provider, cfg, body.code)
        except OAuthExchangeError as exc:
            return _err(exc.code, exc.message, 400)

    if not oauth_id:
        return _err("OAUTH_MISSING_INFO", "Missing id from provider", 400)

    id_col = getattr(User, f"{provider}_id")
    existing = (await session.execute(
        select(User).where(id_col == oauth_id, User.is_active.is_(True), User.device_only.is_(False))
    )).scalar_one_or_none()

    current_user_id = uuid.UUID(auth.user_id)
    if existing and existing.id != current_user_id:
        # AC2 — 이미 다른 계정에 묶인 provider_id. 병합이 아니라 명시 거부(계정 탈취 방지).
        await _write_audit(
            session, "oauth_link_rejected_conflict", user_id=current_user_id,
            detail=f"provider={provider} already_linked_to={existing.id}",
            ip_address=audit_client_ip(request),
        )
        await session.commit()
        return _err("PROVIDER_ALREADY_LINKED", f"This {provider} account is already linked to a different account", 409)

    if existing and existing.id == current_user_id:
        return _ok({"provider": provider, "linked": True})  # 멱등 — 이미 본인 계정에 연결됨

    await session.execute(
        update(User).where(User.id == current_user_id).values(**{f"{provider}_id": oauth_id})
    )
    await _write_audit(
        session, "oauth_link", user_id=current_user_id, detail=f"provider={provider}",
        ip_address=audit_client_ip(request),
    )
    await session.commit()
    return _ok({"provider": provider, "linked": True})


@router.post("/oauth/{provider}/unlink")
async def oauth_unlink(
    provider: str,
    request: Request,
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
) -> JSONResponse:
    if provider not in _OAUTH_CONFIGS:
        return _err("INVALID_PROVIDER", f"Unsupported provider: {provider}", 400)

    user = await _get_user_by_id(session, uuid.UUID(auth.user_id))
    if user is None:
        return _err("USER_NOT_FOUND", "User not found", 404)

    id_col_name = f"{provider}_id"
    if getattr(user, id_col_name) is None:
        return _err("PROVIDER_NOT_LINKED", f"No {provider} account linked", 400)

    # AC3 — 로그인 수단이 이거 하나뿐이면 해제 거부(계정 잠금 방지). 비밀번호 + 등록된
    # provider 전부를 센다(구글/애플뿐 아니라 향후 provider 추가돼도 자동 정합).
    login_method_count = (1 if user.hashed_password else 0) + sum(
        1 for p in _OAUTH_CONFIGS if getattr(user, f"{p}_id") is not None
    )
    if login_method_count <= 1:
        return _err("LAST_LOGIN_METHOD", "Cannot unlink your only sign-in method", 400)

    await session.execute(update(User).where(User.id == user.id).values(**{id_col_name: None}))
    await _write_audit(
        session, "oauth_unlink", user_id=user.id, detail=f"provider={provider}",
        ip_address=audit_client_ip(request),
    )
    await session.commit()
    return _ok({"provider": provider, "linked": False})


# ─── Password Reset ───────────────────────────────────────────────────────────

@router.post("/forgot-password")
async def forgot_password(
    body: ForgotPasswordRequest,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    user = await _get_user_by_email(session, body.email)
    # 이메일 존재 여부와 무관하게 동일 응답 (사용자 열거 방지)
    if user is not None:
        token = create_password_reset_token(str(user.id), user.hashed_password)
        app_url = os.getenv("NEXT_PUBLIC_APP_URL", "https://app.sprintable.ai")
        reset_link = f"{app_url}/reset-password?token={token}"
        from app.services.agent_onboarding_config import resolve_locale
        from app.services.email import render_action_email, send_email
        from app.services.email_copy import TRANSACTIONAL_COPY
        locale = resolve_locale(user.locale)
        copy = TRANSACTIONAL_COPY["reset_password"][locale]
        await asyncio.to_thread(  # story #4403 — 동기 send_email(SMTP 10s · Resend 30s)이 이벤트 루프를 막지 않게
            send_email,
            to=user.email,
            subject=copy["subject"],
            html_body=render_action_email(
                intro_lines=copy["intro_lines"],
                cta_label=copy["cta_label"],
                cta_url=reset_link,
                locale=locale,
                expiry_note=copy["expiry_note"],
                security_note=copy["security_note"],
                fallback_label=copy["fallback_label"],
            ),
        )
    return _ok({"message": "If the email exists, a reset link has been sent"})


@router.post("/reset-password")
async def reset_password(
    body: ResetPasswordRequest,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    try:
        payload = decode_password_reset_token(body.token)
    except JWTError:
        return _err("INVALID_TOKEN", "Reset token is invalid or expired", 400)

    user_id = payload.get("sub")
    pw_sig = payload.get("pw_sig", "")

    user = await _get_user_by_id(session, uuid.UUID(user_id))
    if user is None:
        return _err("USER_NOT_FOUND", "User not found", 404)

    # pw_sig 불일치 시 이미 비밀번호 변경됨 → 토큰 무효
    import hashlib as _hashlib
    if _hashlib.sha256(user.hashed_password.encode()).hexdigest()[:16] != pw_sig:
        return _err("INVALID_TOKEN", "Reset token has already been used", 400)

    from app.services import server_owner_setup

    # story 5023 (f): on a workspace SERVER (no mail) a reset link is never mailed — the owner HANDS it over (5023 d), and whoever opens it (the owner himself, too) has proved no mailbox. So there it does not take the
    # «unproved account» road below: it would make the account `email_verified` (which opens `/invites/mine` — every other organization's pending invitation for that address, no token) and drop the person's two-factor
    # secret and provider links (the owner stepping round them). It takes the road of a verified account: the password changes, every refresh session ends (an access token already issued lives out its hour, as for any verified account's reset), nothing else is touched.
    if not user.email_verified and not server_owner_setup.enabled():
        # story 4725 (Didi): the mailed reset link proves the mailbox of an account nobody had proved — the owner takes it over: verified, the new password,
        # and what an earlier squatter may have left (provider identities, a two-factor secret, every sign-in) dropped. A VERIFIED account keeps its
        # provider links and its two-factor secret through a reset (only sessions end, below).
        if await _reclaim_unproved_account(session, user, new_password_hash=hash_password(body.new_password), why="password-reset") is not None:
            return _ok({"message": "Password reset successfully", "sessions_ended": None})
    new_hash = hash_password(body.new_password)  # the (slow) hash before the lock: the lock is held only for the writes
    await _lock_person_sessions(session, user.id, exclusive=True)  # story 4782 (second PR): before the person's row is written (an issuer holds the lock while it writes that row)
    await session.execute(
        update(User).where(User.id == user.id).values(
            hashed_password=new_hash,
            password_set_at=datetime.now(timezone.utc),
        )
    )
    # story #4630 — the reset comes from a mailed link, signed out: every session of the person ends (password_set_at
    # alone only stopped them at their next refresh; their tokens and the refresh grace window stayed open)
    ended, _ = await _revoke_other_sessions(session, user.id, None)
    return _ok({"message": "Password reset successfully", "sessions_ended": ended})


@router.patch("/change-password")
async def change_password(
    body: ChangePasswordRequest,
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
) -> JSONResponse:
    user = await _get_user_by_id(session, uuid.UUID(auth.user_id))
    if user is None:
        return _err("USER_NOT_FOUND", "User not found", 404)

    # story #4630 (Kadir qa:changes · codex 01a11afd) — #3649 as at logout-others: a session already ended by an earlier password
    # change does not get to change it again
    if _is_session_stale_after_password_change(user, auth.claims.get("session_started_at")):
        return _err("SESSION_INVALIDATED", "Password was changed — please log in again", 401)
    if not verify_password(body.current_password, user.hashed_password):
        return _err("WRONG_PASSWORD", "Current password is incorrect", 400)

    new_hash = hash_password(body.new_password)  # the (slow) hash before the lock: the lock is held only for the writes
    await _lock_person_sessions(session, user.id, exclusive=True)  # story 4782 (second PR): before the person's row is written
    now = datetime.now(timezone.utc)
    await session.execute(
        update(User).where(User.id == user.id).values(hashed_password=new_hash, password_set_at=now)
    )
    # story #4630 (PO 10:18Z · option (b) after Kadir qa:changes · codex 01a11afd) — every session ends now, this one too (as
    # a reset). A new pair for this session would need a session start of now, and #3649 (refresh) and #3247 (disabling TOTP
    # with the password) read that same start: a stolen session holding the current password could then change it and turn
    # 2FA off. Before, password_set_at alone stopped the sessions at their next refresh and no token row was revoked.
    ended, _ = await _revoke_other_sessions(session, user.id, None)
    await session.commit()
    return _ok({"message": "Password changed successfully", "sessions_ended": ended})


class LogoutOthersRequest(BaseModel):
    # story #4630 — this session's refresh token (the web BFF sends its sp_rt)
    refresh_token: str | None = None


@router.post("/logout-others")
async def logout_others(
    body: LogoutOthersRequest,
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
) -> JSONResponse:
    """story #4630 — «sign out everywhere else»: every refresh token of this person ends except this session's.

    Only refresh tokens (people's signed-in browsers and the phone app's web sign-in) — API keys, a desktop setup's device
    token and paired phone keys are other tables and stay. A token sent that is not this person's live one keeps nothing:
    every session ends, this one too (`kept_this: false`)."""
    user = await _get_user_by_id(session, uuid.UUID(auth.user_id))
    if user is None:
        return _err("USER_NOT_FOUND", "User not found", 404)
    # #3649 — an old access token of a session ended by a password change does not get to act as «this session»
    if _is_session_stale_after_password_change(user, auth.claims.get("session_started_at")):
        return _err("SESSION_INVALIDATED", "Password was changed — please log in again", 401)
    ended, keep_id = await _revoke_other_sessions(
        session, user.id, hash_token(body.refresh_token) if body.refresh_token else None,
    )
    await session.commit()
    return _ok({"sessions_ended": ended, "kept_this": keep_id is not None})


# ─── POST /api/v2/auth/set-password/request, GET /api/v2/auth/set-password/confirm ──
# story #ab2a503f([버그·보안·HIGH] set-password가 재인증 0으로 탈취 세션/API키에 비밀번호를
# 심는다 — 2FA 해제 우회 체인의 STEP1·계정탈취 발판) — 구 POST /set-password는
# get_current_user만 요구해 재인증 0이었다. hashed_password == ""(OAuth 전용 계정)만
# 대상이라 "현재 비밀번호 재확인"(change_password류)이 원천 불가능하므로, 별도 재인증
# 축이 필요하다 — 이메일 확인 링크 2단계로 "지금 이 순간의 사람"을 증명하게 쪼갠다
# (verify-email 인프라 재사용, 신규 발명 0). 설계 doc(deecc92c) §① 그대로 구현.


def _requires_interactive_session(auth: AuthContext) -> bool:
    """이 작업은 "이메일 링크를 클릭할 사람이 실시간으로 있는가"만 보므로, AU 과금 판별자
    (is_au_billable_agent, app/dependencies/auth.py)와 다른 축이다 — 그건 human_api_key_id를
    "사람"으로 예외처리하지만(사람 UI 작업=0 AU 스펙), 여기선 hu_live_*(휴먼 개인키)도
    sk_live_*(에이전트키)와 동일하게 막아야 한다: 이메일 링크는 API키 세션과 무관하게
    브라우저에서 별도로 완결되므로 API키가 "인증 강도"에 아무 기여를 안 하고, 스토리 원문이
    "탈취 세션 또는 API키"를 대칭 위협으로 서술한다 — 한쪽만 막으면 공격자가 그쪽으로 우회."""
    app_metadata = auth.claims.get("app_metadata", {})
    return bool(app_metadata.get("api_key_id")) or bool(app_metadata.get("human_api_key_id"))


@router.post("/set-password/request")
@resend_verification_limiter.limit("3/hour")
async def request_set_password(
    request: Request,
    body: SetPasswordRequest,
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
) -> JSONResponse:
    """OAuth 전용 사용자 최초 비밀번호 설정 — 1단계(확인 이메일 발송). 새 비밀번호는 여기서
    즉시 해시해 토큰에만 싣는다(평문 어디에도 안 남김) — 실제 DB write는 confirm이 한다."""
    if _requires_interactive_session(auth):
        return _err("REQUIRES_INTERACTIVE_SESSION", "이 작업은 브라우저 세션에서만 가능합니다", 403)
    if settings.is_embedded:
        # story 4825 (AC6) — the desktop app's own server has no e-mail: nothing is made or sent here (no token, no link); a signed-in owner sets the first
        # password through POST /auth/local-set-password instead
        return _err("EMAIL_NOT_CONFIGURED", "E-mail is not available in this install", 409)

    user = await _get_user_by_id(session, uuid.UUID(auth.user_id))
    if user is None:
        return _err("USER_NOT_FOUND", "User not found", 404)
    if user.hashed_password:
        return _err("ALREADY_HAS_PASSWORD", "User already has a password set", 400)

    new_password_hash = hash_password(body.new_password)
    confirm_token = create_set_password_confirm_token(str(user.id), new_password_hash)
    app_url = os.getenv("NEXT_PUBLIC_APP_URL", "https://app.sprintable.ai")
    confirm_link = f"{app_url}/set-password/confirm?token={confirm_token}"

    from app.services.agent_onboarding_config import resolve_locale
    from app.services.email import render_action_email, send_email
    from app.services.email_copy import TRANSACTIONAL_COPY
    locale = resolve_locale(user.locale)
    copy = TRANSACTIONAL_COPY["set_password_confirm"][locale]
    delivered = await asyncio.to_thread(  # story #4403 — 동기 send_email(SMTP 10s · Resend 30s)이 이벤트 루프를 막지 않게
        send_email,
        to=user.email,
        subject=copy["subject"],
        html_body=render_action_email(
            intro_lines=copy["intro_lines"],
            cta_label=copy["cta_label"],
            cta_url=confirm_link,
            expiry_note=copy["expiry_note"],
            security_note=copy["security_note"],
            fallback_label=copy["fallback_label"],
            locale=locale,
        ),
    )
    if not delivered:
        # 콘솔 폴백(미발송)을 "sent"로 거짓 보고하지 않는다(verify-email과 동일 관례).
        logger.warning(
            "set-password/request: 확인 이메일 미발송(콘솔 폴백) user_id=%s email=%s 확인 링크: %s",
            user.id, user.email, confirm_link,
        )  # (an embedded install never gets here: it is closed above with EMAIL_NOT_CONFIGURED before any token exists)
        return _ok({"message": "Confirmation email could not be delivered — check email configuration", "delivered": False})
    return _ok({"message": "Confirmation email sent", "delivered": True})


@router.get("/set-password/confirm")
async def confirm_set_password(
    token: str,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    """2단계 — 이메일 링크 클릭이 실제 write를 완결한다(verify_email()과 동형: 토큰 자체가
    증명이라 인증 불요)."""
    try:
        payload = decode_set_password_confirm_token(token)
    except JWTError:
        return _err("INVALID_TOKEN", "Confirmation link is invalid or expired", 400)

    user_id = payload.get("sub")
    new_password_hash = payload.get("new_password_hash")
    user = await _get_user_by_id(session, uuid.UUID(user_id))
    if user is None:
        return _err("USER_NOT_FOUND", "User not found", 404)
    if user.hashed_password:
        # TOCTOU fail-closed — 토큰 발급 후 15분 사이 다른 경로로 비밀번호가 이미 생겼으면 거부.
        return _err("ALREADY_HAS_PASSWORD", "User already has a password set", 400)

    await _lock_person_sessions(session, user.id, exclusive=True)  # story 4782 (second PR): before the person's row is written
    await session.execute(
        update(User).where(User.id == user.id).values(
            hashed_password=new_password_hash,
            password_set_at=datetime.now(timezone.utc),
        )
    )
    # story #ab2a503f — 탈취 refresh token으로 이후 /auth/refresh가 즉시 401(우회체인 봉합).
    # story 4782 (second PR): the one shared revoke of every session (`_revoke_other_sessions`, as the reset / change do) instead of an inline UPDATE of the live rows only — the inline one left the
    # refresh grace window of a token a rotation had just ended OPEN (a late refresh · switch with it then minted a new pair after the password was set), and it did not queue on the person's
    # session lock with the issuers in flight. Live rows end (#3649: `expires_at` goes down with `revoked_at`) and the grace windows of the rotated ones close, in one place.
    await _revoke_other_sessions(session, user.id, None)
    await session.commit()
    return _ok({"message": "Password set successfully — please log in with your new password"})


# ─── Email Verification ───────────────────────────────────────────────────────

@router.get("/verify-email")
async def verify_email(
    token: str,
    session: AsyncSession = Depends(get_db),
) -> JSONResponse:
    try:
        payload = decode_email_verification_token(token)
    except JWTError:
        return _err("INVALID_TOKEN", "Verification link is invalid or expired", 400)

    user_id = payload.get("sub")
    user = await _get_user_by_id(session, uuid.UUID(user_id))
    if user is None:
        return _err("USER_NOT_FOUND", "User not found", 404)

    if user.email_verified:
        return _ok({"message": "Email already verified"})

    if not user.hashed_password:
        # story 4725 (b): an account made by a provider that did NOT vouch for the address has no password — its holder is whoever signed in with that
        # provider identity, which may be a squatter. The mailbox owner clicking this link proves the address now: the same reclaim as at the provider
        # link (sessions and provider ids dropped; the owner comes back through a provider that vouches, or a mailed reset). An account WITH a password
        # keeps it: the person who registered it clicks this link in the normal flow (a registration-time squatter is a separate design question).
        if await _reclaim_unproved_account(session, user, why="mail-verification") is None:
            await session.execute(update(User).where(User.id == user.id).values(email_verified=True))
    else:
        await session.execute(
            update(User).where(User.id == user.id).values(email_verified=True)
        )
    return _ok({"message": "Email verified successfully"})


@router.post("/resend-verification")
# story #2444: 어뷰징 방지 목적(선생님 명시) — 공유 in-memory limiter(다른 8개 auth 라우트,
# login/refresh 가용성 우선으로 무접촉) 대신 격리된 Redis-backed limiter로 인스턴스 수와
# 무관한 전역 3/hour 강제(AC1) + Redis 장애 시 fail-closed(AC3, main.py StorageError 핸들러).
@resend_verification_limiter.limit("3/hour")
async def resend_verification(
    request: Request,
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
) -> JSONResponse:
    user = await _get_user_by_id(session, uuid.UUID(auth.user_id))
    if user is None:
        return _err("USER_NOT_FOUND", "User not found", 404)

    if user.email_verified:
        return _ok({"message": "Email already verified"})

    verification_token = create_email_verification_token(str(user.id))
    app_url = os.getenv("NEXT_PUBLIC_APP_URL", "https://app.sprintable.ai")
    verify_link = f"{app_url}/verify-email?token={verification_token}"
    # story #3196-⑤ — register()의 인증메일과 동일 카피/렌더러(발명 0, 같은 내용의 재발송이라
    # 두 벌 카피를 유지할 이유가 없다 — 여태 문자 그대로 중복이었던 자리 그대로 정합).
    # story #3205 — locale 분기도 register()와 동일 사전(TRANSACTIONAL_COPY) 재사용.
    from app.services.agent_onboarding_config import resolve_locale
    from app.services.email import render_action_email, send_email
    from app.services.email_copy import TRANSACTIONAL_COPY
    locale = resolve_locale(user.locale)
    copy = TRANSACTIONAL_COPY["verify_email"][locale]
    delivered = await asyncio.to_thread(  # story #4403 — 동기 send_email(SMTP 10s · Resend 30s)이 이벤트 루프를 막지 않게
        send_email,
        to=user.email,
        subject=copy["subject"],
        html_body=render_action_email(
            intro_lines=copy["intro_lines"],
            cta_label=copy["cta_label"],
            cta_url=verify_link,
            expiry_note=copy["expiry_note"],
            security_note=copy["security_note"],
            fallback_label=copy["fallback_label"],
            locale=locale,
        ),
    )
    if not delivered:
        # 콘솔 폴백(미발송)을 "sent"로 거짓 보고하지 않는다(데모 디버깅 가시화).
        # SPR-13: 운영자가 로그로 인증을 완료할 수 있게 링크 포함(register 폴백과 동일).
        if settings.is_embedded:  # story 4825 (AC6): the link is a token — the desktop app's server log never carries one
            logger.warning("resend-verification: verification e-mail not sent (no provider in this install) user_id=%s", user.id)
        else:
            logger.warning(
                "resend-verification: 인증 이메일 미발송(콘솔 폴백) user_id=%s email=%s 인증 링크: %s",
                user.id, user.email, verify_link,
            )
        return _ok({"message": "Verification email could not be delivered — check email configuration", "delivered": False})
    return _ok({"message": "Verification email sent", "delivered": True})


# ─── POST /api/v2/auth/switch-project ────────────────────────────────────────

class SwitchProjectRequest(BaseModel):
    project_id: uuid.UUID
    # story #4400 — this session's refresh token (the web BFF sends its sp_rt): only that token is revoked.
    refresh_token: str | None = None


@router.post("/switch-project")
async def switch_project(
    body: SwitchProjectRequest,
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
) -> JSONResponse:
    """프로젝트 전환 — user.last_project_id 갱신 + 새 토큰 발급."""
    user = await _get_user_by_id(session, uuid.UUID(auth.user_id))
    if user is None:
        return _err("USER_NOT_FOUND", "User not found", 404)

    # story #3649(보안 결함, 카디르 재현 확定) — 옛 access token(비밀번호 변경/설정
    # 뒤에도 만료까지 최대 60분 유효)으로 이 경로를 부르면 새 refresh token이
    # 나와 옛 세션이 처음부터 다시 열렸다. mutation 前(어떤 행도 아직 안 건드림)에
    # 막는다.
    if _is_session_stale_after_password_change(user, auth.claims.get("session_started_at")):
        return _err("SESSION_INVALIDATED", "Password was changed — please log in again", 401)

    # E-SECURITY SEC-S8(story 83ea3d6a) K — org_id 미전달이면 has_project_access가 org 필터
    # 없이 판정해, J(cross-org project_access grant)로 생긴 행 하나만 있어도 target org의
    # 정식 access+refresh 토큰이 발급되는 증폭 경로였다(SEC-S5~S8 가드를 우회하는 크리덴셜
    # 발급 자체이므로 단순 열람보다 파급이 큼). 현재 세션의 org 컨텍스트로 명시 스코핑.
    caller_org_id_str = auth.claims.get("app_metadata", {}).get("org_id")
    try:
        caller_org_id = uuid.UUID(str(caller_org_id_str)) if caller_org_id_str else None
    except ValueError:  # a signed token whose org claim is not an org id: fail closed, not a 500
        return _err("NOT_MEMBER", "Not an active member of this organization", 403)

    # story 4762 (codex · Kadir lens, PR 5217) — the session's own org must still be one the person is a LIVE member of: `has_project_access` also lets an active team-member anchor
    # through after the seat (org_members) was closed, and the new token would name the org the person left. A claim-less token has no org to switch a project in (a person with a
    # live seat gets a claim from refresh / sign-in): it is refused too, so a leftover legacy team-member row cannot mint an org claim here.
    if caller_org_id is None or caller_org_id not in await _live_org_ids(session, user.id):
        return _err("NOT_MEMBER", "Not an active member of this organization", 403)

    # 인가 체크 — team_member ∪ project_access(granted) ∪ owner/admin (me/memberships 3-branch 정합)
    if not await has_project_access(session, user.id, body.project_id, caller_org_id):
        return _err("NOT_MEMBER", "Not an active member of this project", 403)

    # 이 세션 refresh token 무효화 — story #3649(보안 결함): expires_at도 함께 내려
    # refresh()의 유예창(§3649 주석)이 이 RT를 재사용 대상에서 뺀다(명시 폐기,
    # 회전 경합 straggler 아님). story #4400: 전 기기 → 이 세션만.
    # story 4782: the switch starts from ONE live session or it is refused — and the check comes BEFORE the next lines write anything of the person's (`last_project_id`): `get_db` commits when the
    # handler returns, a refusal included, so a refused switch must not have moved the person's last project.
    new_refresh_id = uuid.uuid4()  # story 4778: the token this switch will issue — the revoked one points at it (same transaction)
    refused = await _claim_switching_session(session, user, body.refresh_token, route="switch-project", successor_id=new_refresh_id)
    if refused is not None:
        return refused

    # target 캡처 — _build_app_metadata가 내부 fallback으로 last_project_id를 덮어쓰므로 먼저 고정
    # (switch_org auth.py:1158-1165 동일 패턴)
    target_project_id = body.project_id
    user.last_project_id = target_project_id

    # 908075db 단계1: target을 명시 의도로 전달 — flag on이면 _build_app_metadata가 추측 없이 그대로 존중.
    # story 4762 (Kadir lens, PR 5217) — the claim's ORG is the caller's session org (the one `has_project_access` just checked), never `users.last_org_id`: that column can name
    # an organization the person was removed from (another session used it last), and the new token would then name the org they left.
    app_metadata = await _build_app_metadata(user, session, org_id=caller_org_id, project_id=target_project_id)
    # 908075db 단계3: flag-on이면 de-fallback이 명시 target 을 존중(_resolve_explicit→project_id=target)·
    # last_project_id 는 위 1229 kept + 단계2 무mutation 으로 target 유지 → 아래 override 밴드에이드가
    # redundant. flag-off(prod)만 보정(전면 삭제는 prod flag-on 後 단계4·dev 한정).
    if not settings.build_app_metadata_defallback:
        app_metadata["project_id"] = str(target_project_id)
        user.last_project_id = target_project_id  # _build_app_metadata가 덮어쓴 경우 재설정

    # story #3247 — switch-project/org는 이미 인증된 세션 안의 컨텍스트 전환이지 새
    # 로그인이 아니다(refresh_token()/switch_account()와 동형 논지) — 현재 claims의
    # session_started_at을 그대로 이월.
    _session_started_at = auth.claims.get("session_started_at")
    tokens = create_tokens(
        str(user.id), email=user.email, app_metadata=app_metadata, session_started_at=_session_started_at,
    )
    _, refresh_exp = create_refresh_token(
        str(user.id), expires_delta=timedelta(days=REFRESH_TOKEN_EXPIRE_DAYS),
        session_started_at=_session_started_at,
    )
    await _store_refresh_token(session, user, tokens["refresh_token"], refresh_exp, app_metadata=app_metadata, token_id=new_refresh_id,
                              parent_token_hash=hash_token(body.refresh_token) if body.refresh_token else None)  # story 4782 (third PR): the switch continues the session of the token it was given

    await session.commit()
    return _ok(tokens)


# ─── POST /api/v2/auth/switch-org ────────────────────────────────────────────

class SwitchOrganizationRequest(BaseModel):
    org_id: uuid.UUID
    refresh_token: str | None = None  # story #4400 — see SwitchProjectRequest


@router.post("/switch-org")
async def switch_organization(
    body: SwitchOrganizationRequest,
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
) -> JSONResponse:
    """Organization 전환 — org_members 검증 + last_project_id 갱신 + 새 토큰 발급."""
    user = await _get_user_by_id(session, uuid.UUID(auth.user_id))
    if user is None:
        return _err("USER_NOT_FOUND", "User not found", 404)

    # story #3649 — switch_project()와 동형(위 §3649 주석 참고).
    if _is_session_stale_after_password_change(user, auth.claims.get("session_started_at")):
        return _err("SESSION_INVALIDATED", "Password was changed — please log in again", 401)

    # org_members 소속 여부 확인
    from app.models.organization import Organization  # story 4762 — the same «live» predicate as `_live_org_ids`: a seat in an organization that no longer exists is not a membership

    membership = await session.execute(
        select(OrgMember)
        .join(Organization, Organization.id == OrgMember.org_id)
        .where(
            OrgMember.org_id == body.org_id,
            OrgMember.user_id == user.id,
            OrgMember.deleted_at.is_(None),
        )
        .limit(1)
    )
    if membership.scalar_one_or_none() is None:
        return _err("NOT_ORG_MEMBER", "Not a member of this organization", 403)

    # 이 세션 refresh token 무효화 — story #3649(보안 결함): switch_project()와 동형
    # (§3649 주석 참고). story #4400: 전 기기 → 이 세션만.
    # story 4782: as in switch_project() — one live session or a refusal, BEFORE `last_project_id` · `last_org_id` are written.
    new_refresh_id = uuid.uuid4()  # story 4778: the token this switch will issue — the revoked one points at it (same transaction)
    refused = await _claim_switching_session(session, user, body.refresh_token, route="switch-org", successor_id=new_refresh_id)
    if refused is not None:
        return refused

    # 대상 org의 접근 가능한 첫 project 해소 — team_member > grant > org 첫 project (grant 유저 포함)
    user.last_project_id = await first_accessible_project_id(session, user.id, body.org_id)
    # 0746 후속: 현재 org 영속 → 이후 refresh(org 컨텍스트 없음)가 이 org로 스코프해 0-project org서도
    # cross-org 옛 프로젝트 재주입 0 (last_project_id=None이어도 org는 유지).
    user.last_org_id = body.org_id

    # _build_app_metadata 호출 전에 target project_id 고정
    # (내부에서 user.last_project_id를 이전 org TM으로 덮어쓰므로 먼저 캡처)
    target_project_id = user.last_project_id

    # 새 토큰 발급 — org_id 스코프로 _build_app_metadata 호출 → cross-org 옛 프로젝트 주입 차단(0746).
    # (내부가 target org로 스코프해 project_id/last_project_id를 그 org의 것 또는 null로 해소.)
    app_metadata = await _build_app_metadata(user, session, org_id=body.org_id)
    app_metadata["org_id"] = str(body.org_id)
    # 908075db 단계3: flag-on이면 org-scope de-fallback이 explicit_pid(=1283서 set한 last_project_id=
    # first_accessible)를 has_project_access로 검증해 in-org project 또는 null 로 해소(1297 capture==
    # last_project_id) → 아래 belt-and-suspenders 가 redundant. flag-off(prod)만 캡처값으로 재확정
    # (전면 삭제는 prod flag-on 後 단계4·dev 한정).
    if not settings.build_app_metadata_defallback:
        if target_project_id:
            app_metadata["project_id"] = str(target_project_id)
        else:
            app_metadata.pop("project_id", None)
        # ⚠️0746: 캡처값과 동기 보장(refresh가 cross-org로 재누수하지 않도록).
        user.last_project_id = target_project_id

    # story #3247 — switch-project/org는 이미 인증된 세션 안의 컨텍스트 전환이지 새
    # 로그인이 아니다(refresh_token()/switch_account()와 동형 논지) — 현재 claims의
    # session_started_at을 그대로 이월.
    _session_started_at = auth.claims.get("session_started_at")
    tokens = create_tokens(
        str(user.id), email=user.email, app_metadata=app_metadata, session_started_at=_session_started_at,
    )
    _, refresh_exp = create_refresh_token(
        str(user.id), expires_delta=timedelta(days=REFRESH_TOKEN_EXPIRE_DAYS),
        session_started_at=_session_started_at,
    )
    await _store_refresh_token(session, user, tokens["refresh_token"], refresh_exp, app_metadata=app_metadata, token_id=new_refresh_id,
                              parent_token_hash=hash_token(body.refresh_token) if body.refresh_token else None)  # story 4782 (third PR): the switch continues the session of the token it was given

    await session.commit()

    # E-MEMBER-SSOT AC2-2: undefined team_member 참조 제거 (8a5f260c switch500 해소).
    # project_id는 위에서 target_project_id(effective access 기반)로 이미 확정/제거됨.
    project_id = app_metadata.get("project_id")
    return _ok({**tokens, "project_id": project_id})


# ─── GET /api/v2/auth/me ─────────────────────────────────────────────────────

class AuthMeResponse(BaseModel):
    member_id: str
    org_id: str | None
    project_id: str | None
    # E-MCP-OPT(story ff6cb90d·doc mcp-multiproject-scoping-design §0/§1): 위 project_id(레거시,
    # _resolve_api_key의 ORDER BY 임의 기본값)는 무변경 유지(기존 48개 mutation 라우트가 항상 값이
    # 있다고 가정하는 blast radius 회피) — 아래 3필드가 근본 정의한 신규 계약. 무인자 기본값을
    # "정확히" 판정: 단일 접근가능 프로젝트 or 명시 default_project_id만 신뢰, 그 외엔 추측 0(null).
    resolved_default_project_id: str | None = None
    is_project_ambiguous: bool = False
    accessible_project_ids: list[str] = []
    # story 5095 (B): this server takes an AGENT's send with a `client_nonce` and answers a send that comes again with the same token with the message it already made (never a second copy). The MCP reads it at connection and
    # sends again after a lost answer ONLY when it is true — an older server has no such field (false for the reader), and a second send there would be a second message. Always true on a server that has this field.
    agent_send_nonce: bool = True
    # story #3195(온보딩·FE) — 온보딩 1/4가 "이메일 인증 필요"를 제출(400) 前에 선제 고지하려면
    # 이 신호가 필요했다. api_key 컨텍스트(에이전트)는 User 행이 없어 None(무의미 — 온보딩 게이트
    # 자체가 인간 전용이라 agent 소비처는 이 필드를 참조하지 않는다).
    email_verified: bool | None = None
    # story 4453 — whether this server makes a person verify their e-mail before creating an organization
    # (`require_verified_email_for_org_create`): the web's two org-creating screens open with a «verify your e-mail» gate
    # only when this is true and email_verified is false (a self-hosted server with the setting off shows no gate).
    # Human sessions only; None for an API-key context.
    email_verification_required: bool | None = None
    # story 4453 — the address the verification mail went to, shown on that gate (the session's own e-mail). Human sessions
    # only; None for an API-key context.
    email: str | None = None
    # story 4427 — the desktop sign-up screen defaults the organization name to «{display_name}의 조직» (never the
    # e-mail's local part). Human sessions only; None when unset or for an API-key context.
    display_name: str | None = None
    # story 4725 decision 2 — while the server has a «what was cut when your mailbox was proved» notice to show this person once: {"cut": ["sessions" | "providers" |
    # "two_step" | "keys" | "phones" | "computers"], "password_cleared": bool} (set by the reclaim of an unproved account with what it really cut, cleared by
    # POST /auth/reclaim-notice/dismiss). Nothing else is in it. Human sessions only; None when there is nothing to show or for an API-key context.
    reclaim_notice: dict | None = None
    # story #4178(산티아고 prod 에스컬레이션 1d522e6d) — 사람(JWT) 세션의 `member_id`는
    # `auth.user_id`(=users.id) 그대로라 `/api/v2/events/stream`의 `resolve_member_identity`
    # (TeamMember.id/OrgMember.id만 허용)로 검증하면 404가 난다. `member_id` 자체의 의미는
    # 바꾸지 않는다 — onboarding-form.tsx/verify-email 두 FE 소비처가 "org 유무와 무관하게
    # 항상 200"이라는 그 필드의 기존 계약(`test_3195_me_email_verified.py`가 핀)에 기대고
    # 있어, 그 값을 org_member.id로 바꾸면 org 미가입 사용자의 온보딩이 깨진다(그라운딩
    # 실측). 대신 additive 신규 필드 — 사람 세션 + org 해소 가능일 때만 org_member.id,
    # 그 외(에이전트 세션·org 미해소)는 email_verified와 같은 안전판으로 None(예외 없음).
    org_member_id: str | None = Field(
        default=None,
        description=(
            "Current-org member id for human (JWT) sessions. Pass this as `member_id` to "
            "GET /api/v2/events/stream — the `member_id` field here is users.id and returns 404 "
            "there. The org is resolved with the same rule as the stream: the X-Org-Id header if "
            "sent (you must be a member, else 403), otherwise the session's org; `org_id` in this "
            "response is that same org. Send the same X-Org-Id to both endpoints. Null for agent "
            "(API key) sessions or when no org is resolved."
        ),
    )


async def _resolve_project_default(
    session: AsyncSession, member_id: uuid.UUID, org_id: uuid.UUID,
) -> tuple[str | None, bool, list[str]]:
    """doc mcp-multiproject-scoping-design §1 — 신규 근본 판정(추측 금지).

    단일 접근가능 프로젝트면 그대로(무회귀·에러 불필요) · 2개 이상이면 명시 default_project_id가
    여전히 접근가능할 때만 사용 · 그 외(2개 이상 + 미설정/무효)엔 resolved=None + ambiguous=True로
    호출자가 명시하게 한다(암묵 first-project 선택 금지)."""
    accessible = await accessible_project_ids_in_org(session, member_id, org_id)
    accessible_ids = [str(p) for p in accessible]
    if len(accessible_ids) == 1:
        return accessible_ids[0], False, accessible_ids
    if not accessible_ids:
        return None, False, accessible_ids  # 접근 가능 프로젝트 자체가 0 — 별개 문제(ambiguous 아님).
    member_row = (await session.execute(
        select(Member.default_project_id).where(Member.id == member_id)
    )).scalar_one_or_none()
    if member_row is not None and str(member_row) in accessible_ids:
        return str(member_row), False, accessible_ids
    return None, True, accessible_ids


@router.get("/me", response_model=AuthMeResponse)
async def get_auth_me(
    auth: AuthContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
    x_org_id: Annotated[str | None, Header(alias="X-Org-Id")] = None,
    request: Request = None,
) -> AuthMeResponse:
    """API Key Bearer 인증으로 바인딩된 member_id, org_id, project_id 반환.

    E-MCP-OPT: agent API 키(멀티프로젝트 가능)에 한해 resolved_default_project_id/
    is_project_ambiguous/accessible_project_ids를 근본 판정(§1)해 추가. story #4178: human
    세션은 org를 resolve_request_org_id(스트림과 같은 규칙)로 정하고 org_member_id를 싣는다."""
    meta = auth.claims.get("app_metadata", {})
    resolved: str | None = None
    ambiguous = False
    accessible_ids: list[str] = []
    email_verified: bool | None = None
    email_verification_required: bool | None = None
    email: str | None = None
    display_name: str | None = None
    reclaim_notice: dict | None = None
    org_member_id: str | None = None
    org_id_raw = auth.org_id or meta.get("org_id")
    if meta.get("api_key_id"):
        try:
            member_id = uuid.UUID(auth.user_id)
            org_id = uuid.UUID(str(org_id_raw))
            resolved, ambiguous, accessible_ids = await _resolve_project_default(db, member_id, org_id)
        except Exception:
            logger.warning("get_auth_me: 신규 project default 판정 실패 — 레거시 필드만 반환", exc_info=True)
    else:
        # story #4178(PO CHANGES) — 사람 세션의 org는 /events/stream과 같은 규칙(공유 함수):
        # X-Org-Id(가입 확인·아니면 403) → JWT org → 없으면 None(무 org여도 200 계약 유지).
        # 응답 org_id도 이 org로 — 한 응답 안에서 org가 섞이지 않게. 에이전트 분기는 무변(AC3).
        resolved_org = await resolve_request_org_id(auth, x_org_id, request)
        org_id_raw = str(resolved_org) if resolved_org is not None else None
        email_verification_required = bool(settings.require_verified_email_for_org_create)
        email = auth.email or None
        # story #3195 — human JWT 세션(auth.user_id == User.id)에 한해서만 조회. api_key
        # 컨텍스트는 위 분기라 여기 안 온다(불필요 쿼리 회피).
        try:
            user_row = (
                await db.execute(select(User.email_verified, User.display_name, User.reclaim_notice).where(User.id == uuid.UUID(auth.user_id)))
            ).one_or_none()
            if user_row is not None:
                email_verified, display_name, reclaim_notice = user_row
                if _requires_interactive_session(auth):
                    reclaim_notice = None   # only a person at a screen is told (a personal API key is not)
        except Exception:
            logger.warning("get_auth_me: email_verified 조회 실패 — None으로 반환", exc_info=True)
        # story #4178 — org 미해소(org 없음·OrgMember 행 없음)는 예외가 아니라 None.
        # story 4668 — «살아 있는 조직»의 멤버십일 때만: org_members.org_id에는 FK가 없고 조직 삭제는 조직 행만 지운다
        # (organization.py delete_by_user) → 지운 조직의 OrgMember는 고아로 남는다. 조직 존재를 조인하지 않으면 JWT에 옛 org_id가
        # 남은 사람이 지운 조직의 «가입자»로 읽혀, 온보딩이 «이미 조직이 있다»며 지운 조직으로 보낸다.
        if resolved_org is not None:
            from app.models.organization import Organization
            try:
                row = (await db.execute(
                    select(OrgMember.id).join(Organization, Organization.id == OrgMember.org_id).where(
                        OrgMember.org_id == resolved_org,
                        OrgMember.user_id == uuid.UUID(auth.user_id),
                        OrgMember.deleted_at.is_(None),
                    )
                )).scalar_one_or_none()
                org_member_id = str(row) if row is not None else None
            except Exception:
                logger.warning("get_auth_me: org_member_id 조회 실패 — None으로 반환", exc_info=True)
    return AuthMeResponse(
        member_id=auth.user_id,
        org_id=org_id_raw,
        project_id=meta.get("project_id"),
        resolved_default_project_id=resolved,
        is_project_ambiguous=ambiguous,
        accessible_project_ids=accessible_ids,
        email_verified=email_verified,
        email_verification_required=email_verification_required,
        email=email,
        display_name=display_name,
        reclaim_notice=reclaim_notice,
        org_member_id=org_member_id,
    )


@router.post("/reclaim-notice/dismiss")
async def dismiss_reclaim_notice(
    session: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_current_user),
) -> JSONResponse:
    """story 4725 decision 2 — the person closes the «what was cut when your mailbox was proved» notice: the server's mark is cleared and it does not come
    back. A person's own session only (an API key or an agent key is 403), and only the caller's own row — there is no id in the request."""
    if _requires_interactive_session(auth):
        return _err("REQUIRES_INTERACTIVE_SESSION", "이 작업은 브라우저 세션에서만 가능합니다", 403)
    # a request that was admitted just before a reclaim waits here for the row the reclaim holds: after it commits, the session is checked against the cut-off AGAIN
    # (under the lock), so an old session cannot erase the notice the reclaim just wrote
    await session.execute(select(User.id).where(User.id == uuid.UUID(auth.user_id)).with_for_update())
    # (a legacy session carries `iat`, a Firebase one `auth_time` — the same per-user cut-off applies to either)
    await _reject_if_before_cutover(auth.user_id, auth.claims.get("iat") or auth.claims.get("auth_time"), session)
    await session.execute(update(User).where(User.id == uuid.UUID(auth.user_id)).values(reclaim_notice=None))
    await session.commit()
    return _ok({"dismissed": True})


class SetDefaultProjectRequest(BaseModel):
    project_id: uuid.UUID


@router.patch("/me/default-project", response_model=AuthMeResponse)
async def set_default_project(
    body: SetDefaultProjectRequest,
    auth: AuthContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> AuthMeResponse:
    """E-MCP-OPT(story ff6cb90d §3) — 멀티프로젝트 키의 기본 프로젝트 서버 저장(감사 가능).

    write-time 강제: 지정 project_id가 caller의 accessible 집합 안에 있어야 함(cross-org/무권한
    프로젝트 지정 차단·body-claimed 금지)."""
    meta = auth.claims.get("app_metadata", {})
    member_id = uuid.UUID(auth.user_id)
    org_id = uuid.UUID(str(auth.org_id or meta.get("org_id")))
    if not await has_project_access(db, member_id, body.project_id, org_id):
        raise HTTPException(status_code=403, detail="No access to the specified project")

    member = (await db.execute(select(Member).where(Member.id == member_id))).scalar_one_or_none()
    if member is None:
        raise HTTPException(status_code=404, detail="Member not found")

    member.default_project_id = body.project_id
    await db.flush()
    # story #2132(2026-07-23): member.default_project_changed의 publish_event() 호출 제거 —
    # FE 소비처 0(설계 doc `story-2139-2132-publish-event-unification-design` §1) + 그
    # 죽은 org-level fanout(`_subscribers`) 자체가 삭제됨. 복구 대상 아님(신기능 스코프 밖).
    await db.commit()

    resolved, ambiguous, accessible_ids = await _resolve_project_default(db, member_id, org_id)
    return AuthMeResponse(
        member_id=str(member_id),
        org_id=str(org_id),
        project_id=meta.get("project_id"),
        resolved_default_project_id=resolved,
        is_project_ambiguous=ambiguous,
        accessible_project_ids=accessible_ids,
    )
