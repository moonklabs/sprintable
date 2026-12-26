"""story 5254 (AC1 floor) — a photo the phone sent, read by a SECOND computer (gateway session) next to the person's OWN session.

By default the second computer gets only a drawn small JPEG (or, for a photo that cannot be drawn — a HEIC, one over 25 MiB — a name-only `meta`). The ORIGINAL bytes come by the piece path
(`?piece=n`, 700 KiB each, the sha256 of the whole in piece 0): this file pins that every kind of photo — drawn or not — arrives byte for byte through it, under the relay's 1 MiB answer cap,
identical for both sessions. The screen's «받기» for a photo (apps/web `attachment-image.tsx` · `image-lightbox.tsx`) stands on this; if this path stops carrying a photo, that button receives nothing.
"""
from __future__ import annotations

import base64
import hashlib
import io
import os

import pytest
from PIL import Image

from tests.test_5215_paired_pictures_realdb import _with_file
from tests.test_5216_gateway_conversation_lines_realdb import _call, _close, _scene
from tests.test_5216_gateway_doc_reads_realdb import _person
from tests.test_5216_gateway_session_realdb import _dispose_global_engine_after_test, _no_rate_limit, _origin, anyio_backend, pytestmark  # noqa: F401

pytestmark = pytestmark


@pytest.fixture(autouse=True)
def _files(monkeypatch, tmp_path):
    monkeypatch.setenv("STORAGE_PROVIDER", "local")
    monkeypatch.setenv("STORAGE_LOCAL_ROOT", str(tmp_path))
    from app.core.rate_limit import reset_strict_person_limits

    reset_strict_person_limits()
    return tmp_path


def _noise_image(w, h) -> Image.Image:
    return Image.effect_noise((w, h), 120).convert("RGB")


def _jpeg(w, h, q) -> bytes:
    b = io.BytesIO(); _noise_image(w, h).save(b, format="JPEG", quality=q); return b.getvalue()


def _png(w, h, level=6) -> bytes:
    b = io.BytesIO(); _noise_image(w, h).save(b, format="PNG", compress_level=level); return b.getvalue()


def _png_raw(w, h) -> bytes:
    b = io.BytesIO(); Image.frombytes("RGB", (w, h), os.urandom(w * h * 3)).save(b, format="PNG", compress_level=0); return b.getvalue()


def sha(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


async def _get(w, who, tok, path):
    if who == "second":
        return await _call(w, tok, "GET", path)
    return await w.client.request("GET", path, headers={"Authorization": f"Bearer {tok}"})


RELAY_ANSWER_CAP = 1024 * 1024


async def _pieces(w, who, tok, base):
    """(pieces, joined bytes, sha in piece 0, largest answer in bytes, http code of piece 0)"""
    r0 = await _get(w, who, tok, base + "?piece=0")
    if r0.status_code != 200 or r0.json().get("kind") != "piece":
        return 0, b"", None, 0, r0.status_code
    j0 = r0.json(); joined = b""; biggest = 0
    for n in range(j0["of"]):
        rr = r0 if n == 0 else await _get(w, who, tok, base + f"?piece={n}")
        assert rr.status_code == 200 and rr.json()["n"] == n
        biggest = max(biggest, len(rr.content))
        joined += base64.b64decode(rr.json()["data_base64"])
    return j0["of"], joined, j0["sum"], biggest, 200


async def test_second_computer_gets_every_phone_photo_original_by_pieces_5254(_files):
    s = await _scene(); w = s["w"]
    try:
        me_tok = await _person(w, s)
        photos = [  # (name, content type, bytes, what the DEFAULT read says to the second computer)
            ("small.jpg", "image/jpeg", _jpeg(1200, 800, 90), "drawn"),
            ("mid.png", "image/png", _png(1500, 1000), "drawn"),
            ("over25.png", "image/png", _png_raw(3700, 2500), "too_large"),  # > 25 MiB: no drawn copy at all
            ("IMG_1.HEIC", "image/heic", os.urandom(3 * 1024 * 1024), "unreadable"),  # the main computer cannot draw it
        ]
        assert len(photos[2][2]) > 25 * 1024 * 1024
        for name, ct, raw, default in photos:
            mid = await _with_file(s, s["r1"], name, ct, raw, _files)
            base = f"/api/v2/conversations/{s['r1']}/messages/{mid}/attachments/0/content"
            for who, tok in (("second", s["tok"]), ("own", me_tok)):
                r = await _get(w, who, tok, base)
                assert r.status_code == 200, (name, who, r.status_code)
                j = r.json()
                if default == "drawn":
                    assert j["kind"] == "image" and base64.b64decode(j["data_base64"]) != raw, (name, who)  # a drawn copy, never the original
                else:
                    assert (j["kind"], j["reason"]) == ("meta", default) and not j.get("data_base64"), (name, who)  # nothing drawable here → the card, and the pieces below
                pieces, joined, total, biggest, code = await _pieces(w, who, tok, base)
                assert code == 200 and pieces == -(-len(raw) // (700 * 1024)), (name, who, code, pieces)
                assert joined == raw, (name, who)
                assert total == sha(raw), (name, who)
                assert biggest < RELAY_ANSWER_CAP, (name, who, biggest)
    finally:
        await _close(s["engine"], w)
