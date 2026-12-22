"""story 4646 — 채팅 첨부를 에이전트가 읽을 수 있는 형태로 줄이는 순수 함수(모델로 가기 전 단계).

서버가 원본을 읽고(storage.download_object) 여기서 줄인 뒤, MCP 도구가 image content로 돌려준다.
- 원본 상한은 올리기 상수와 같은 값을 쓴다(mcp_attachment_upload.MAX_JSON_ATTACHMENT_UPLOAD_SIZE).
- 이미지: EXIF 방향을 먼저 세우고(폰 사진이 옆으로 눕지 않게) 긴 변 ≤ 1568px · ≤ 1.5MB로 줄인다.
  저장할 때 EXIF는 버린다(GPS 위치가 모델로 가지 않게). 압축 폭탄 가드(MAX_IMAGE_PIXELS).
- 텍스트: 확장자 허용 + 200KB 이하일 때만 본문. 그 밖은 메타만.
열기 · 디코드가 실패하면 None — 호출부는 메타만 돌려준다(도구가 죽지 않게).
"""
from __future__ import annotations

import asyncio
import io
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass

from typing import TypeVar

from PIL import Image, ImageOps

from app.services.attachment_limits import HUMAN_ATTACHMENT_MAX_BYTES  # noqa: F401 — 전체 상한(한 곳 정의)

_T = TypeVar("_T")

# 이미지를 **읽는** 상한(서버 메모리 기준). 폰 사진(3~8MB)은 읽고, 이보다 크면 정보만. 상수에 이유가 있다.
MAX_IMAGE_READ_BYTES = 25 * 1024 * 1024
MAX_EDGE_PX = 1568
MAX_OUT_BYTES = int(1.5 * 1024 * 1024)
MAX_TEXT_BYTES = 200 * 1024
# 압축 폭탄 가드 — 약 8천만 화소를 넘으면 열지 않는다(폰 48MP 사진은 통과).
Image.MAX_IMAGE_PIXELS = 80_000_000

IMAGE_FORMATS = frozenset({"JPEG", "PNG", "GIF", "WEBP"})
IMAGE_EXTS = frozenset({"jpg", "jpeg", "png", "gif", "webp"})
TEXT_EXTS = frozenset({"txt", "md", "csv", "json", "log"})


@dataclass(frozen=True)
class PreparedImage:
    data: bytes
    mime_type: str
    width: int
    height: int
    original_bytes: int


def should_download(stored_size: int | None) -> bool:
    """내려받기 **前** 게이트: 저장소 객체 크기(head) — 모르면(None) 또는 읽기 상한을 넘으면 내려받지 않는다."""
    return stored_size is not None and 0 < stored_size <= MAX_IMAGE_READ_BYTES


# Pictures are drawn in threads of their own, TWO at a time in one server process: a large one takes a hundred MB and more while it is open, and everything else goes on meanwhile. One that comes third waits.
_DRAWING = ThreadPoolExecutor(max_workers=2, thread_name_prefix="picture")


async def draw(how: Callable[[bytes], _T], raw: bytes) -> _T:
    return await asyncio.get_running_loop().run_in_executor(_DRAWING, how, raw)


ALL_QUALITIES = (85, 75, 65, 50)


def prepare_image(raw: bytes, *, steps: tuple[tuple[int, tuple[int, ...]], ...] = ((MAX_EDGE_PX, ALL_QUALITIES),), max_bytes: int = MAX_OUT_BYTES) -> PreparedImage | None:
    """원본 이미지 바이트 → 축소본. `steps`(긴 변, 화질들)을 차례로 그려 처음 들어맞는 것(기본값 = 모델용 · 둘째 컴퓨터는 paired_picture.VIEW_STEPS). 여는 것은 한 번. 못 열면 None."""
    if len(raw) > MAX_IMAGE_READ_BYTES:  # 읽기 상한을 넘으면 열지 않고 정보만
        return None
    try:
        # 허용 목록을 명시 — PIL은 BMP·TIFF·ICO·PSD·EPS(Ghostscript 경유)까지 여므로 그 밖은 열지도 않는다(까디르 렌즈 ④)
        with Image.open(io.BytesIO(raw), formats=list(IMAGE_FORMATS)) as im:
            im.load()
            im = ImageOps.exif_transpose(im)  # 방향을 픽셀에 반영한 뒤 EXIF는 버린다
            im = im.convert("RGB") if im.mode not in ("RGB", "L") else im
            for max_edge, qualities in steps:
                shown = im.copy() if len(steps) > 1 else im
                shown.thumbnail((max_edge, max_edge))
                for quality in qualities:
                    buf = io.BytesIO()
                    shown.save(buf, format="JPEG", quality=quality, optimize=True)  # save는 info(EXIF 포함)를 넘기지 않음
                    if buf.tell() <= max_bytes:
                        return PreparedImage(buf.getvalue(), "image/jpeg", shown.width, shown.height, len(raw))
            return None  # 줄여도 1.5MB를 못 넘기는 그림은 메타만
    except (Image.DecompressionBombError, OSError, ValueError):
        return None


def text_body(raw: bytes, ext: str) -> str | None:
    """텍스트 파일이고 200KB 이하일 때만 본문(UTF-8). 아니면 None."""
    if ext.lower() not in TEXT_EXTS or len(raw) > MAX_TEXT_BYTES:
        return None
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        return None
