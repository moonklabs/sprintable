"""GCS storage provider. `google.cloud.storage` 직 import 는 이 모듈에만 격리(AC3).

로직은 기존 `attachment_context.py`(_download_object / _signed_read_url·IAM SignBlob V4)에서 이관.
"""
from __future__ import annotations

import asyncio
import logging
from datetime import timedelta

from .base import StorageProvider

logger = logging.getLogger(__name__)


class GcsStorageProvider(StorageProvider):
    async def download_object(self, container: str, object_path: str) -> bytes:
        def _blocking() -> bytes:
            from google.cloud import storage  # 지연 import(의존 없을 때 모듈 로드 무영향)

            client = storage.Client()
            return client.bucket(container).blob(object_path).download_as_bytes()

        return await asyncio.to_thread(_blocking)

    async def download_range(self, container: str, object_path: str, start: int, length: int) -> bytes:
        if start < 0 or length < 0:
            raise ValueError("range must not be negative")
        if length == 0:
            return b""

        def _blocking() -> bytes:
            from google.cloud import storage

            client = storage.Client()
            return client.bucket(container).blob(object_path).download_as_bytes(start=start, end=start + length - 1)  # (`end` is the last byte, inclusive)

        try:
            return await asyncio.to_thread(_blocking)
        except Exception as exc:  # a start past the end of the object is answered 416 by the store: that is «nothing there», not a failure
            if getattr(exc, "code", None) == 416:
                return b""
            raise

    async def signed_read_url(
        self, container: str, object_path: str, *, ttl: timedelta
    ) -> str | None:
        """Cloud Run ADC(키파일 없음)에서 runtime SA 가 자신에 대해 signBlob
        (roles/iam.serviceAccountTokenCreator)을 가지면 IAM SignBlob 으로 V4 서명 가능
        (creds.refresh→service_account_email+access_token 전달). blocking 은 thread 격리."""

        def _blocking() -> str:
            import google.auth
            from google.auth.transport.requests import Request as _AuthRequest
            from google.cloud import storage

            creds, _ = google.auth.default()
            creds.refresh(_AuthRequest())  # access_token 확보(IAM SignBlob 용)
            blob = storage.Client().bucket(container).blob(object_path)
            return blob.generate_signed_url(
                version="v4",
                expiration=ttl,
                method="GET",
                service_account_email=getattr(creds, "service_account_email", None),
                access_token=creds.token,
            )

        try:
            return await asyncio.to_thread(_blocking)
        except Exception:
            logger.warning("gcs storage: signed url 생성 실패 path=%s", object_path, exc_info=True)
            return None

    async def signed_write_url(
        self, container: str, object_path: str, *, ttl: timedelta, content_type: str | None = None,
        create_only: bool = False,
    ) -> str | None:
        """signed_read_url과 동형(IAM SignBlob V4) — method="PUT". content_type 지정 시 서명에
        바인딩돼 FE PUT 요청의 Content-Type 헤더가 반드시 일치해야 한다(임의 타입 업로드 방지).

        create_only=True 면 `x-goog-if-generation-match: 0`을 서명에 바인딩(story #3249) —
        GCS 는 이 조건을 "객체가 아직 없을 때만 생성"으로 해석해, 같은 signed URL로 재PUT하면
        412 Precondition Failed 로 거부한다(cap 우회 재PUT 체인 차단). 이 헤더도 서명에 굽힌
        값이라 클라이언트 PUT 요청이 정확히 이 헤더를 포함해야 함(안 보내면 403 SignatureDoesNotMatch)."""

        def _blocking() -> str:
            import google.auth
            from google.auth.transport.requests import Request as _AuthRequest
            from google.cloud import storage

            creds, _ = google.auth.default()
            creds.refresh(_AuthRequest())
            blob = storage.Client().bucket(container).blob(object_path)
            kwargs: dict = {
                "version": "v4",
                "expiration": ttl,
                "method": "PUT",
                "service_account_email": getattr(creds, "service_account_email", None),
                "access_token": creds.token,
            }
            if content_type:
                kwargs["content_type"] = content_type
            if create_only:
                kwargs["headers"] = {"x-goog-if-generation-match": "0"}
            return blob.generate_signed_url(**kwargs)

        try:
            return await asyncio.to_thread(_blocking)
        except Exception:
            logger.warning("gcs storage: signed write url 생성 실패 path=%s", object_path, exc_info=True)
            return None

    def required_write_headers(self, *, create_only: bool = False) -> dict[str, str]:
        return {"x-goog-if-generation-match": "0"} if create_only else {}

    async def delete_object(self, container: str, object_path: str) -> bool:
        def _blocking() -> bool:
            from google.cloud import storage
            from google.cloud.exceptions import NotFound

            try:
                storage.Client().bucket(container).blob(object_path).delete()
            except NotFound:
                return True  # 이미 없음 = 멱등
            return True

        try:
            return await asyncio.to_thread(_blocking)
        except Exception:
            logger.warning("gcs storage: delete 실패 path=%s", object_path, exc_info=True)
            return False

    async def head_object(self, container: str, object_path: str) -> int | None:
        def _blocking() -> int | None:
            from google.cloud import storage

            blob = storage.Client().bucket(container).get_blob(object_path)  # get_blob=None if absent
            return int(blob.size) if blob is not None and blob.size is not None else None

        try:
            return await asyncio.to_thread(_blocking)
        except Exception:
            logger.warning("gcs storage: head 실패 path=%s", object_path, exc_info=True)
            return None

    async def put_object(
        self, container: str, object_path: str, data: bytes, *, content_type: str | None = None
    ) -> bool:
        def _blocking() -> bool:
            from google.cloud import storage

            blob = storage.Client().bucket(container).blob(object_path)
            blob.upload_from_string(data, content_type=content_type or "application/octet-stream")
            return True

        try:
            return await asyncio.to_thread(_blocking)
        except Exception:
            logger.warning("gcs storage: put 실패 path=%s", object_path, exc_info=True)
            return False
