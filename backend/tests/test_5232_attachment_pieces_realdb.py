"""story 5232 C — the ORIGINAL bytes of any attachment, in pieces (real PG · real files in a throwaway folder).

  GET …/attachments/{index}/content?piece=n   the n-th piece (700 KiB) of the stored file, with the count of pieces; piece 0 also carries the sha256 of the WHOLE file
  GET …/attachments/{index}/content           (no `piece`) the answer of story 5215, unchanged
Rooms as in test_5216_gateway_conversation_lines_realdb: R1 (the bound project) · R2 (another project) · R4 (the bound project, the person is not in it)."""
from __future__ import annotations

import base64
import hashlib
import os
import uuid

import pytest

from tests.test_5215_paired_pictures_realdb import _with_file
from tests.test_5216_gateway_conversation_lines_realdb import _call, _close, _scene
from tests.test_5216_gateway_session_realdb import _dispose_global_engine_after_test, _no_rate_limit, _origin, anyio_backend, pytestmark  # noqa: F401

pytestmark = pytestmark

PIECE = 700 * 1024


@pytest.fixture(autouse=True)
def _files(monkeypatch, tmp_path):
    monkeypatch.setenv("STORAGE_PROVIDER", "local")
    monkeypatch.setenv("STORAGE_LOCAL_ROOT", str(tmp_path))
    from app.core.rate_limit import reset_strict_person_limits

    reset_strict_person_limits()
    return tmp_path


def _path(s, room, mid, i=0, piece=None):
    q = "" if piece is None else f"?piece={piece}"
    return f"/api/v2/conversations/{room}/messages/{mid}/attachments/{i}/content{q}"


async def test_01_the_pieces_joined_are_the_file_and_piece_zero_tells_the_sum(_files):
    s = await _scene(); w = s["w"]
    try:
        raw = os.urandom(PIECE * 2 + 12345)
        mid = await _with_file(s, s["r1"], "회의록 12월.pdf", "application/pdf", raw, _files)
        got, seen = b"", []
        for n in range(3):
            r = await _call(w, s["tok"], "GET", _path(s, s["r1"], mid, piece=n))
            assert r.status_code == 200, r.text[:200]
            j = r.json()
            assert len(r.content) < 1024 * 1024                                   # (inside the one megabyte the way to a second computer carries)
            assert (j["kind"], j["n"], j["of"], j["size"], j["name"], j["content_type"]) == ("piece", n, 3, len(raw), "회의록 12월.pdf", "application/pdf")
            seen.append(j["sum"])
            got += base64.b64decode(j["data_base64"])
        assert got == raw
        assert seen == [hashlib.sha256(raw).hexdigest(), None, None]            # (the sum comes once, with the first piece)
        # a piece past the end · a piece below zero
        assert (await _call(w, s["tok"], "GET", _path(s, s["r1"], mid, piece=3))).status_code == 404
        assert (await _call(w, s["tok"], "GET", _path(s, s["r1"], mid, piece=-1))).status_code == 422
    finally:
        await _close(s["engine"], w)


async def test_02_the_edges_of_a_piece(_files):
    s = await _scene(); w = s["w"]
    try:
        for size, of, last in ((1, 1, 1), (PIECE, 1, PIECE), (PIECE + 1, 2, 1)):
            raw = os.urandom(size)
            mid = await _with_file(s, s["r1"], f"e{size}.bin", "application/octet-stream", raw, _files)
            r = await _call(w, s["tok"], "GET", _path(s, s["r1"], mid, piece=of - 1))
            assert r.status_code == 200 and r.json()["of"] == of and len(base64.b64decode(r.json()["data_base64"])) == last, (size, r.text[:120])
            assert (await _call(w, s["tok"], "GET", _path(s, s["r1"], mid, piece=of))).status_code == 404
    finally:
        await _close(s["engine"], w)


async def test_03_without_piece_the_answer_is_the_old_one(_files):
    s = await _scene(); w = s["w"]
    try:
        mid = await _with_file(s, s["r1"], "plan.pdf", "application/pdf", b"%PDF-1.4 hello", _files)
        r = await _call(w, s["tok"], "GET", _path(s, s["r1"], mid))
        assert r.status_code == 200 and (r.json()["kind"], r.json()["reason"], r.json()["data_base64"]) == ("meta", "unsupported", None) and "n" not in r.json()
    finally:
        await _close(s["engine"], w)


async def test_04_a_piece_number_never_reaches_a_file_of_another_room_message_or_person(_files):
    s = await _scene(); w = s["w"]
    try:
        mine = await _with_file(s, s["r1"], "mine.bin", "application/octet-stream", os.urandom(2000), _files)
        far = await _with_file(s, s["r2"], "far.bin", "application/octet-stream", os.urandom(2000), _files)
        shut = await _with_file(s, s["r4"], "shut.bin", "application/octet-stream", os.urandom(2000), _files)
        assert (await _call(w, s["tok"], "GET", _path(s, s["r1"], mine, piece=0))).status_code == 200
        assert (await _call(w, s["tok"], "GET", _path(s, s["r2"], far, piece=0))).status_code == 404       # another project: the room is outside the binding
        assert (await _call(w, s["tok"], "GET", _path(s, s["r1"], far, piece=0))).status_code == 404        # its message asked through a room that IS theirs
        assert (await _call(w, s["tok"], "GET", _path(s, s["r4"], shut, piece=0))).status_code in (403, 404)  # a room the person is not in
        assert (await _call(w, s["tok"], "GET", _path(s, s["r1"], mine, i=1, piece=0))).status_code == 404   # no such item
        assert (await _call(w, s["tok"], "GET", _path(s, s["r1"], uuid.uuid4(), piece=0))).status_code == 404
        # the stored key of the item points into another room: refused although the message is theirs
        await w.sql("UPDATE conversation_messages SET attachments = jsonb_set(attachments, '{0,url}', to_jsonb(CAST(:u AS text))) WHERE id = :m", m=mine, u=f"org/{s['org']}/project/{s['q']}/chat/{s['r2']}/{uuid.uuid4()}-far.bin")
        assert (await _call(w, s["tok"], "GET", _path(s, s["r1"], mine, piece=0))).status_code == 404
        # a deleted message gives nothing
        gone = await _with_file(s, s["r1"], "gone.bin", "application/octet-stream", os.urandom(10), _files)
        await w.sql("UPDATE conversation_messages SET deleted_at = now() WHERE id = :m", m=gone)
        assert (await _call(w, s["tok"], "GET", _path(s, s["r1"], gone, piece=0))).status_code == 404
    finally:
        await _close(s["engine"], w)


async def test_05_a_file_over_the_cap_is_not_read_and_a_store_that_disagrees_with_its_size_is_not_trusted(_files, monkeypatch):
    s = await _scene(); w = s["w"]
    try:
        mid = await _with_file(s, s["r1"], "c.bin", "application/octet-stream", os.urandom(5000), _files)
        from app.services import chat_attachment_service as svc
        from app.services.storage.local import LocalStorageProvider

        monkeypatch.setattr(svc, "HUMAN_ATTACHMENT_MAX_BYTES", 4000)
        reads = []
        real = LocalStorageProvider.download_range

        async def spy(self, *a, **k):
            reads.append(a)
            return await real(self, *a, **k)

        monkeypatch.setattr(LocalStorageProvider, "download_range", spy)
        r = await _call(w, s["tok"], "GET", _path(s, s["r1"], mid, piece=0))
        assert r.status_code == 200 and (r.json()["kind"], r.json()["reason"], r.json()["data_base64"]) == ("meta", "too_large", None) and reads == []
        monkeypatch.setattr(svc, "HUMAN_ATTACHMENT_MAX_BYTES", 100 * 1024 * 1024)  # (not `monkeypatch.undo()`: that would also undo the autouse fixtures' own settings)
        monkeypatch.setattr(LocalStorageProvider, "download_range", real)
        # the store says the file is 10 bytes longer than what it holds: no piece and no sum of a part
        real_head = LocalStorageProvider.head_object

        async def longer(self, container, path):
            n = await real_head(self, container, path)
            return None if n is None else n + 10

        monkeypatch.setattr(LocalStorageProvider, "head_object", longer)
        assert (await _call(w, s["tok"], "GET", _path(s, s["r1"], mid, piece=0))).status_code == 502
        # …and the same in a later piece, where no sum is made: the length of the piece itself is what is checked
        two = await _with_file(s, s["r1"], "two.bin", "application/octet-stream", os.urandom(PIECE + 100), _files)
        assert (await _call(w, s["tok"], "GET", _path(s, s["r1"], two, piece=1))).status_code == 502
    finally:
        await _close(s["engine"], w)
