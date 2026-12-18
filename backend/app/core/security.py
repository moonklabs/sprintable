from __future__ import annotations

import hashlib
import os
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

import pyotp
from jose import JWTError, jwt
from passlib.context import CryptContext
from passlib.exc import UnknownHashError

from app.core.config import settings

__all__ = [
    "decode_jwt", "JWTError",
    "create_access_token", "create_refresh_token", "create_tokens",
    "create_gateway_session_token", "decode_gateway_session_token", "looks_like_gateway_token",
    "create_password_reset_token", "decode_password_reset_token",
    "create_email_verification_token", "decode_email_verification_token",
    "hash_password", "verify_password",
    "generate_totp_secret", "verify_totp", "get_totp_provisioning_uri",
    "hash_token",
    "ACCESS_TOKEN_EXPIRE_MINUTES", "REFRESH_TOKEN_EXPIRE_DAYS",
]

# af8d3641 AC2: 15→60분 완화. 15분은 동시요청 refresh 빈도를 높여 rotation 레이스(→강제 로그아웃)를
# 잦게 함(체감 "세션 너무 짧음"). 60분은 보안 통상 범위(access 15~60분 표준)·refresh 30일이 longevity 담당
# (만료 시 silent refresh). 근본 동시성 fix는 FE single-flight(AC1·별 작업). dev/prod 공유 상수.
ACCESS_TOKEN_EXPIRE_MINUTES = 60
REFRESH_TOKEN_EXPIRE_DAYS = 30

_pwd_context = CryptContext(schemes=["argon2", "bcrypt"], deprecated="auto")


# ─── Password ─────────────────────────────────────────────────────────────────

def hash_password(plain: str) -> str:
    return _pwd_context.hash(plain)


def verify_password(plain: str, hashed: str) -> bool:
    """False — never an exception — when there is no usable hash to check against: an account made through a provider (or one whose password was cleared,
    story 4725) stores "" and passlib raises `UnknownHashError` on it, which a password sign-in turned into a 500 instead of the ordinary refusal."""
    if not hashed:
        return False
    try:
        return _pwd_context.verify(plain, hashed)
    except (UnknownHashError, ValueError):
        return False


# ─── JWT ──────────────────────────────────────────────────────────────────────

def _get_secret() -> str:
    # fc7bce47: Supabase 잔재 제거 — supabase_jwt_secret 폴백 삭제(jwt_secret 단일).
    # story 4798: the signing secret is one per environment (Secret Manager JWT_SECRET_DEV / JWT_SECRET_PROD, both bound to this process variable `JWT_SECRET`) — a token signed in one environment is not valid in the other.
    secret = getattr(settings, "jwt_secret", None) or os.environ.get("JWT_SECRET", "")
    if not secret:
        raise JWTError("JWT_SECRET not configured")
    return secret


def create_access_token(
    user_id: str,
    email: str | None = None,
    app_metadata: dict[str, Any] | None = None,
    expires_delta: timedelta | None = None,
    *,
    auth_source: str | None = None,
    device_attested: bool | None = None,
    session_started_at: int | None = None,
) -> str:
    """story 1931(산티아고 §10 재확認 2026-07-16 조건4): `auth_source`/`device_attested`는
    옵션 클레임 — None(기본, 기존 모든 호출부: password/oauth_callback/refresh 등)이면
    payload에 아예 안 실려 기존 토큰 shape byte-identical(무회귀). OAuth-handoff consume만
    명시적으로 채워 넣어 "이 세션이 attestation-gated 능력을 상속하지 않는다"는 assurance
    seam을 지금 확보한다(§10.5 — 소비하는 라우트는 아직 없음, 향후 attestation 확장 대비).

    story #3247(PO 방향 A, 카디르+codex QA 2라운드) — `session_started_at`도 동일 옵션
    클레임 seam. `iat`은 refresh가 매번 새로 찍어 "토큰 발급 시각"일 뿐 "이 세션(로그인)이
    언제 시작됐나"의 대리가 못 된다(refresh 왕복 한 번으로 password-재검증 우회체인이
    뚫린 실증 원인). 최초 로그인(register/login/oauth_callback)만 지금 시각을 채우고,
    refresh/switch-account/switch-project/switch-org는 «원 값을 그대로 이월»(호출부
    책임) — 세션이 실제로 새로 시작하는 지점에서만 갱신된다."""
    now = datetime.now(timezone.utc)
    exp = now + (expires_delta or timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES))
    payload: dict[str, Any] = {
        "sub": user_id,
        "email": email,
        "app_metadata": app_metadata or {},
        "iat": int(now.timestamp()),
        "exp": int(exp.timestamp()),
        "type": "access",
    }
    if auth_source is not None:
        payload["auth_source"] = auth_source
    if device_attested is not None:
        payload["device_attested"] = device_attested
    if session_started_at is not None:
        payload["session_started_at"] = session_started_at
    return jwt.encode(payload, _get_secret(), algorithm="HS256")


GATEWAY_SESSION_MINUTES = 30
GATEWAY_TOKEN_KID = "gateway"


def create_gateway_session_token(
    *, account_user_id: str, binding_id: str, generation: int, host_id: str, pin_id: str, app_key_hash: str, expires_delta: timedelta | None = None,
) -> str:
    """story 5216 (S4a) — the session token of a gateway: its OWN type (`gateway`, never `access`), so every route that reads a person's access token (`verify_access_token`, the websocket,
    the streaming variant) refuses it, and the one dependency that reads it (`get_current_user`'s gateway branch) refuses an access token. It names the account and the binding it came from and the
    generation it was made at — and NOTHING about a role, an organization or a project: those are read from the database by every request."""
    now = datetime.now(timezone.utc)
    exp = now + (expires_delta or timedelta(minutes=GATEWAY_SESSION_MINUTES))
    payload: dict[str, Any] = {
        "sub": account_user_id, "iat": int(now.timestamp()), "exp": int(exp.timestamp()), "type": "gateway",
        "gw": {"binding_id": binding_id, "generation": generation, "host_id": host_id, "pin_id": pin_id, "app_key_hash": app_key_hash},
    }
    return jwt.encode(payload, _get_secret(), algorithm="HS256", headers={"kid": GATEWAY_TOKEN_KID})


def looks_like_gateway_token(token: str) -> bool:
    """a cheap look at the (unverified) header: only a token whose header says `gateway` is decoded as one; the decode below then checks the signature and the type, so a forged header gains nothing"""
    try:
        return jwt.get_unverified_header(token).get("kid") == GATEWAY_TOKEN_KID
    except JWTError:
        return False


def decode_gateway_session_token(token: str) -> dict:
    """signature · expiry · type `gateway` · a subject and a complete `gw` claim, or `JWTError`"""
    payload = decode_jwt(token)
    gw = payload.get("gw")
    # the claims are EXACTLY these (a signed token with `exp` taken out would never expire; an `iat` that is `true` is read as 1): our own minting is the only way to have one, and still it is checked
    if set(payload) != {"sub", "iat", "exp", "type", "gw"} or payload["type"] != "gateway" or not isinstance(payload["sub"], str) or not payload["sub"] or not isinstance(gw, dict):
        raise JWTError("not a gateway session token")
    if any(isinstance(payload[k], bool) or not isinstance(payload[k], int) for k in ("iat", "exp")):
        raise JWTError("a gateway session token with a bad time claim")
    if set(gw) != {"binding_id", "generation", "host_id", "pin_id", "app_key_hash"} or isinstance(gw["generation"], bool) or not isinstance(gw["generation"], int):
        raise JWTError("a gateway session token with an incomplete claim")
    return payload


def create_refresh_token(
    user_id: str,
    app_metadata: dict[str, Any] | None = None,
    expires_delta: timedelta | None = None,
    *,
    session_started_at: int | None = None,
) -> tuple[str, datetime]:
    now = datetime.now(timezone.utc)
    exp = now + (expires_delta or timedelta(days=REFRESH_TOKEN_EXPIRE_DAYS))
    payload: dict[str, Any] = {
        "sub": user_id,
        "app_metadata": app_metadata or {},
        "jti": str(uuid.uuid4()),
        "iat": int(now.timestamp()),
        "exp": int(exp.timestamp()),
        "type": "refresh",
    }
    if session_started_at is not None:
        payload["session_started_at"] = session_started_at
    token = jwt.encode(payload, _get_secret(), algorithm="HS256")
    return token, exp


def create_tokens(
    user_id: str,
    email: str | None = None,
    app_metadata: dict[str, Any] | None = None,
    *,
    auth_source: str | None = None,
    device_attested: bool | None = None,
    session_started_at: int | None = None,
) -> dict[str, Any]:
    access = create_access_token(
        user_id, email, app_metadata, auth_source=auth_source, device_attested=device_attested,
        session_started_at=session_started_at,
    )
    refresh, expires_at = create_refresh_token(user_id, app_metadata, session_started_at=session_started_at)
    return {
        "access_token": access,
        "refresh_token": refresh,
        "token_type": "bearer",
        "expires_in": ACCESS_TOKEN_EXPIRE_MINUTES * 60,
        "refresh_expires_at": expires_at.isoformat(),
    }


def decode_jwt(token: str) -> dict:
    """Decode self-issued JWT (HS256). GoTrue 호환 동일 secret 사용."""
    return jwt.decode(
        token,
        _get_secret(),
        algorithms=["HS256"],
        options={"verify_aud": False},
    )


def decode_jwt_ignore_exp(token: str) -> dict:
    """서명 검증·exp 무시 decode — 만료 토큰서도 sub/claims 추출(계정 메타 resolve 전용).

    우리 서명(JWT_SECRET)만 통과하므로 임의 토큰 정보 leak 0. 부작용 없음(read-only).
    """
    return jwt.decode(
        token,
        _get_secret(),
        algorithms=["HS256"],
        options={"verify_aud": False, "verify_exp": False},
    )


def hash_token(raw: str) -> str:
    return hashlib.sha256(raw.encode()).hexdigest()


# ─── TOTP ─────────────────────────────────────────────────────────────────────

def generate_totp_secret() -> str:
    return pyotp.random_base32()


def verify_totp(secret: str, code: str) -> bool:
    return pyotp.TOTP(secret).verify(code, valid_window=1)


def verify_totp_with_timestep(secret: str, code: str) -> int | None:
    """TOTP 코드 검증 후 성공한 timestep 반환 (replay 방지용). 실패 시 None."""
    import time as _time
    totp = pyotp.TOTP(secret)
    now = int(_time.time())
    for delta in range(-1, 2):  # valid_window=1 (30초 전/후 허용)
        ts = now // 30 + delta
        if totp.at(ts * 30) == code:
            return ts
    return None


def get_totp_provisioning_uri(secret: str, email: str, issuer: str = "Sprintable") -> str:
    return pyotp.TOTP(secret).provisioning_uri(name=email, issuer_name=issuer)


# ─── Password Reset Token ──────────────────────────────────────────────────────

RESET_TOKEN_EXPIRE_MINUTES = 30


def create_password_reset_token(user_id: str, hashed_password: str) -> str:
    """30분 만료 reset token. pw_sig 포함으로 비밀번호 변경 후 자동 무효화."""
    now = datetime.now(timezone.utc)
    exp = now + timedelta(minutes=RESET_TOKEN_EXPIRE_MINUTES)
    pw_sig = hashlib.sha256(hashed_password.encode()).hexdigest()[:16]
    payload = {
        "sub": user_id,
        "type": "password_reset",
        "pw_sig": pw_sig,
        "iat": int(now.timestamp()),
        "exp": int(exp.timestamp()),
    }
    return jwt.encode(payload, _get_secret(), algorithm="HS256")


def decode_password_reset_token(token: str) -> dict:
    """Reset token 검증. 만료/타입 불일치 시 JWTError."""
    payload = decode_jwt(token)
    if payload.get("type") != "password_reset":
        raise JWTError("Invalid token type")
    return payload


# ─── Email Verification Token ─────────────────────────────────────────────────

EMAIL_VERIFICATION_EXPIRE_HOURS = 24


def create_email_verification_token(user_id: str) -> str:
    """24시간 만료 이메일 인증 토큰."""
    now = datetime.now(timezone.utc)
    exp = now + timedelta(hours=EMAIL_VERIFICATION_EXPIRE_HOURS)
    payload = {
        "sub": user_id,
        "type": "email_verification",
        "iat": int(now.timestamp()),
        "exp": int(exp.timestamp()),
    }
    return jwt.encode(payload, _get_secret(), algorithm="HS256")


def decode_email_verification_token(token: str) -> dict:
    """Email verification token 검증. 만료/타입 불일치 시 JWTError."""
    payload = decode_jwt(token)
    if payload.get("type") != "email_verification":
        raise JWTError("Invalid token type")
    return payload


# ─── Set-Password Confirm Token ───────────────────────────────────────────────
# story #ab2a503f([버그·보안·HIGH] set-password가 재인증 0으로 탈취 세션/API키에 비밀번호를
# 심는다) — POST /set-password가 get_current_user만 요구해 재인증 0이었다(탈취 세션·API키
# 단독으로 계정 완전장악 가능, #3247 2FA-disable 우회체인의 STEP1). 새 비밀번호를 즉시
# 해시해 이 토큰에 실어 "이메일 링크를 클릭하는 그 순간의 사람"만 실제 write(confirm
# 엔드포인트)를 완결할 수 있게 한다 — 15분(email_verification의 24h보다 훨씬 짧게: "지금
# 이 순간"을 확인하는 목적이라 하루씩 열어둘 이유가 없다).

SET_PASSWORD_CONFIRM_EXPIRE_MINUTES = 15


def create_set_password_confirm_token(user_id: str, new_password_hash: str) -> str:
    """15분 만료 set-password 확인 토큰. 평문 비밀번호는 절대 안 싣는다(해시만)."""
    now = datetime.now(timezone.utc)
    exp = now + timedelta(minutes=SET_PASSWORD_CONFIRM_EXPIRE_MINUTES)
    payload = {
        "sub": user_id,
        "type": "set_password_confirm",
        "new_password_hash": new_password_hash,
        "iat": int(now.timestamp()),
        "exp": int(exp.timestamp()),
    }
    return jwt.encode(payload, _get_secret(), algorithm="HS256")


def decode_set_password_confirm_token(token: str) -> dict:
    """Set-password confirm token 검증. 만료/타입 불일치 시 JWTError."""
    payload = decode_jwt(token)
    if payload.get("type") != "set_password_confirm":
        raise JWTError("Invalid token type")
    return payload


# ─── Email Unsubscribe Token ──────────────────────────────────────────────────
# story #3159(retention·최소층) — 리마인드 메일 1-클릭 해제 링크. 반복 발송이 아니라 1회성
# 안내라 만료를 짧게 둘 이유가 없다(수신자가 메일을 나중에 열어도 링크가 죽어있으면 안 됨) —
# email_verification(24h)과 달리 EMAIL_UNSUBSCRIBE_EXPIRE_DAYS=365로 사실상 영구.

EMAIL_UNSUBSCRIBE_EXPIRE_DAYS = 365


def create_email_unsubscribe_token(user_id: str) -> str:
    """1-클릭 수신거부 토큰(사실상 영구 — 위 근거)."""
    now = datetime.now(timezone.utc)
    exp = now + timedelta(days=EMAIL_UNSUBSCRIBE_EXPIRE_DAYS)
    payload = {
        "sub": user_id,
        "type": "email_unsubscribe",
        "iat": int(now.timestamp()),
        "exp": int(exp.timestamp()),
    }
    return jwt.encode(payload, _get_secret(), algorithm="HS256")


def decode_email_unsubscribe_token(token: str) -> dict:
    """Unsubscribe token 검증. 만료/타입 불일치 시 JWTError."""
    payload = decode_jwt(token)
    if payload.get("type") != "email_unsubscribe":
        raise JWTError("Invalid token type")
    return payload


# ─── OAuth State Token ────────────────────────────────────────────────────────

OAUTH_STATE_EXPIRE_MINUTES = 10


def create_oauth_state_token(provider: str, *, link_user_id: str | None = None) -> str:
    """10분 만료 OAuth state JWT. CSRF 방지용.

    story #3122(계정 연결) — link_user_id가 있으면 이 state는 "로그인"이 아니라 "이미
    로그인된 이 유저에게 provider를 연결"하는 요청이라는 신원을 자체 서명으로 실어 나른다.
    self-signed HS256이라 왕복 중 위조 불가 — 콜백에서 이 값과 그 시점의 실제 로그인
    유저를 대조하면(auth.py oauth_link_callback) 10분 창 안에 브라우저 탭에서 계정을
    전환해도 엉뚱한 계정에 연결되는 걸 막는다."""
    now = datetime.now(timezone.utc)
    exp = now + timedelta(minutes=OAUTH_STATE_EXPIRE_MINUTES)
    payload = {
        "type": "oauth_state",
        "provider": provider,
        "iat": int(now.timestamp()),
        "exp": int(exp.timestamp()),
    }
    if link_user_id is not None:
        payload["link_user_id"] = link_user_id
    return jwt.encode(payload, _get_secret(), algorithm="HS256")


def decode_oauth_state_token(token: str, expected_provider: str) -> dict:
    """OAuth state token 검증. 만료/타입/provider 불일치 시 JWTError.

    story #3122 — link_user_id를 호출부가 읽을 수 있도록 payload 전체를 반환하도록 확장
    (기존 반환값 None은 호출부가 어차피 안 쓰고 있었다 — 무회귀)."""
    payload = decode_jwt(token)
    if payload.get("type") != "oauth_state":
        raise JWTError("Invalid state token type")
    if payload.get("provider") != expected_provider:
        raise JWTError("Provider mismatch in state token")
    return payload


# story #3118(Sign in with Apple) — Google과 달리 Apple의 OAuth client_secret은 고정
# 문자열이 아니라 Team ID(iss)·Services ID(sub)·Key ID(kid)+개인키(SIWA Key .p8)로 매 요청
# 서명하는 ES256 JWT다(Apple 공식 요건). Apple은 최대 6개월 만료까지 허용하지만 이 값은
# 매 토큰교환 호출 시점에 그때그때 새로 만들어 쓰므로(caching 안 함 — 트래픽이 실시간 로그인
# 뿐이라 매회 생성 비용이 무시 가능) 짧게(5분) 잡아 노출창을 최소화한다.
APPLE_CLIENT_SECRET_EXPIRE_MINUTES = 5


def apple_client_secret_jwt(team_id: str, services_id: str, key_id: str, private_key_pem: str) -> str:
    """Sign in with Apple client_secret — ES256 서명 JWT(Apple 공식 스펙, 고정 시크릿 아님)."""
    now = datetime.now(timezone.utc)
    exp = now + timedelta(minutes=APPLE_CLIENT_SECRET_EXPIRE_MINUTES)
    payload = {
        "iss": team_id,
        "iat": int(now.timestamp()),
        "exp": int(exp.timestamp()),
        "aud": "https://appleid.apple.com",
        "sub": services_id,
    }
    return jwt.encode(payload, private_key_pem, algorithm="ES256", headers={"kid": key_id})
