"""local disk storage provider. OSS zero-config 기본(BYO 디스크/공유 볼륨).

download = STORAGE_LOCAL_ROOT 하위 직접 read. signed_read_url = FE serve 라우트
(`/api/storage/local/...`)를 가리키는 단기 HMAC capability URL(FE `local-sign.ts`와 동일 규칙·
공유 secret). signed_write_url = 같은 길의 PUT(create_only는 `PUT-NEW` 서명 — «이미 있으면 거절»).
public_url = 서명 없는 공개 컨테이너(avatar)용 주소. env 는 호출 시점 read(테스트 setenv 정합).
"""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import logging
import os
import time
from datetime import timedelta
from pathlib import Path
from urllib.parse import urlencode

from .base import StorageProvider

logger = logging.getLogger(__name__)

# FE `config.ts` 의 dev 기본과 동일(공유 secret 미설정 시 서명 불일치 방지). prod 에서는 사용 안 함(fail-closed).
_DEFAULT_SECRET = "sprintable-local-dev-unsafe"
_DEFAULT_SERVE_BASE = "http://localhost:3000"


def _root() -> Path:
    return Path(os.environ.get("STORAGE_LOCAL_ROOT", ".storage"))


def _signing_secret() -> str:
    """local HMAC 서명 비밀 resolve — fail-closed.

    미설정 + production(APP_ENV) 이면 raise(공개 소스 기본값으로 HMAC 위조→authorize 우회 차단).
    dev/test 에서는 미설정 시 dev 기본값으로 zero-config 유지. FE `resolveLocalSigningSecret()` 와 동형.
    """
    secret = (os.environ.get("STORAGE_LOCAL_SIGNING_SECRET") or "").strip()
    if secret:
        return secret
    # APP_ENV 또는 NODE_ENV 중 하나라도 production 이면 fail-closed(운영 BE 가 NODE_ENV 만 세팅하는
    # 경우 우회 방지 — 까심 적출). FE `resolveLocalSigningSecret()` 와 동형.
    is_prod = (
        os.environ.get("APP_ENV", "development").strip().lower() == "production"
        or os.environ.get("NODE_ENV", "").strip().lower() == "production"
    )
    if is_prod:
        raise RuntimeError(
            "STORAGE_LOCAL_SIGNING_SECRET is required when STORAGE_PROVIDER=local in production"
        )
    return _DEFAULT_SECRET


def _resolve_safe(container: str, object_path: str) -> Path:
    """container/object_path 를 root 아래로 정규화하고 이탈 시 거부(path traversal 차단)."""
    base = (_root() / container).resolve()
    target = (base / object_path).resolve()
    if target != base and base not in target.parents:
        raise ValueError("local storage: path traversal blocked")
    return target


class LocalStorageProvider(StorageProvider):
    async def download_object(self, container: str, object_path: str) -> bytes:
        def _blocking() -> bytes:
            return _resolve_safe(container, object_path).read_bytes()

        return await asyncio.to_thread(_blocking)

    async def download_range(self, container: str, object_path: str, start: int, length: int) -> bytes:
        if start < 0 or length < 0:
            raise ValueError("range must not be negative")

        def _blocking() -> bytes:
            with _resolve_safe(container, object_path).open("rb") as f:
                f.seek(start)
                return f.read(length)

        return await asyncio.to_thread(_blocking)

    async def signed_read_url(
        self, container: str, object_path: str, *, ttl: timedelta
    ) -> str | None:
        # fail-closed: prod 에서 secret 미설정이면 raise(swallow 금지·보안). try 밖에서 resolve.
        secret = _signing_secret()
        try:
            base = os.environ.get("STORAGE_LOCAL_SERVE_BASE_URL", _DEFAULT_SERVE_BASE).rstrip("/")
            exp = int((time.time() + ttl.total_seconds()) * 1000)  # ms(FE Date.now() 정합)
            payload = f"{container}/{object_path}:{exp}".encode()
            sig = hmac.new(secret.encode(), payload, hashlib.sha256).hexdigest()
            qs = urlencode({"exp": exp, "sig": sig})
            return f"{base}/api/storage/local/{container}/{object_path}?{qs}"
        except Exception:
            logger.warning("local storage: signed url 생성 실패 path=%s", object_path, exc_info=True)
            return None

    async def signed_write_url(
        self, container: str, object_path: str, *, ttl: timedelta, content_type: str | None = None,
        create_only: bool = False,
    ) -> str | None:
        """signed_read_url과 동형이나 payload에 method를 묶는다(read 서명 재사용 방지).
        웹 `/api/storage/local/...`의 PUT 길이 받는다(apps/web/.../storage/local/[...path]/route.ts).

        create_only: «이미 있으면 거절». 서명 공간을 따로 둔다(payload 접두어 `PUT-NEW:` + 쿼리
        `create_only=1`) — 그래서 create_only를 쿼리에서 떼어도(→ 일반 PUT 서명으로 검증돼 불일치)
        일반 PUT URL에 붙여도(→ PUT-NEW 서명으로 검증돼 불일치) 403이다. 웹 PUT 길이 파일을
        «없을 때만» 쓰고(있으면 412) — GCS의 x-goog-if-generation-match와 같은 뜻."""
        secret = _signing_secret()
        try:
            base = os.environ.get("STORAGE_LOCAL_SERVE_BASE_URL", _DEFAULT_SERVE_BASE).rstrip("/")
            exp = int((time.time() + ttl.total_seconds()) * 1000)
            prefix = "PUT-NEW" if create_only else "PUT"
            payload = f"{prefix}:{container}/{object_path}:{exp}".encode()
            sig = hmac.new(secret.encode(), payload, hashlib.sha256).hexdigest()
            query = {"exp": exp, "sig": sig, "method": "PUT"}
            if create_only:
                query["create_only"] = 1
            return f"{base}/api/storage/local/{container}/{object_path}?{urlencode(query)}"
        except Exception:
            logger.warning("local storage: signed write url 생성 실패 path=%s", object_path, exc_info=True)
            return None

    def required_write_headers(self, *, create_only: bool = False) -> dict[str, str]:
        return {}  # local은 조건을 서명(PUT-NEW)이 들고 있어 클라이언트가 실을 헤더가 없다.

    def public_url(self, container: str, object_path: str) -> str:
        """웹 서빙 길의 서명 없는 주소 — 웹 GET 길이 «공개 컨테이너»(avatar)만 서명 없이 내준다.

        **상대 주소**(출처 없음). 이 값은 avatar_url처럼 DB에 «영구로» 남는데, 절대 주소를 박으면
        ① 다음 시작에 서빙 포트가 바뀔 때 사진이 깨지고 ② 폰·다른 컴퓨터에서 127.0.0.1이 자기 자신을
        가리켜 안 보이고 ③ canonical 비교가 옛 주소를 못 알아봐 교체 때 옛 객체가 안 지워진다.
        읽는 화면은 같은 출처(웹)라 상대 주소가 그대로 열린다. 서명 주소(짧게 사는 것)는 절대 주소 그대로."""
        return f"/api/storage/local/{container}/{object_path}"

    async def delete_object(self, container: str, object_path: str) -> bool:
        def _blocking() -> bool:
            _resolve_safe(container, object_path).unlink(missing_ok=True)  # 없어도 OK = 멱등
            return True

        try:
            return await asyncio.to_thread(_blocking)
        except Exception:
            logger.warning("local storage: delete 실패 path=%s", object_path, exc_info=True)
            return False

    async def head_object(self, container: str, object_path: str) -> int | None:
        def _blocking() -> int | None:
            p = _resolve_safe(container, object_path)
            return p.stat().st_size if p.exists() else None

        try:
            return await asyncio.to_thread(_blocking)
        except Exception:
            logger.warning("local storage: head 실패 path=%s", object_path, exc_info=True)
            return None

    async def put_object(
        self, container: str, object_path: str, data: bytes, *, content_type: str | None = None
    ) -> bool:
        def _blocking() -> bool:
            p = _resolve_safe(container, object_path)
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(data)
            return True

        try:
            return await asyncio.to_thread(_blocking)
        except Exception:
            logger.warning("local storage: put 실패 path=%s", object_path, exc_info=True)
            return False
