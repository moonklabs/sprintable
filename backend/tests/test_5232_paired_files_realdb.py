"""story 5232 — a second computer sends FILES of its rooms by the main computer's rule (real PG · real files in a throwaway folder).

  POST /conversations/{id}/attachments   any kind, stored AS IT CAME under the room's own folder, the person's name kept; up to the main computer's size
  POST /conversations/{id}/messages      carries at most ten files that THIS server stored in THIS room's folder; any other file, address, room is refused
Rooms as in test_5216_gateway_conversation_lines_realdb: R1 (the bound project) · R2 (another project) · R3 (no project) · R4 (the bound project, the person is not in it)."""
from __future__ import annotations

import uuid

import pytest

from tests.test_5215_paired_pictures_realdb import _body, _files, _picture, _send, _stored, _upload  # noqa: F401  (`_files`: the fixture of the same throwaway folder)
from tests.test_5216_gateway_conversation_lines_realdb import _binding, _call, _close, _room, _scene, _token, _word
from tests.test_5216_gateway_session_realdb import _dispose_global_engine_after_test, _no_rate_limit, _origin, anyio_backend, pytestmark  # noqa: F401

pytestmark = pytestmark

PDF = b"%PDF-1.7\n" + bytes(range(256)) * 40 + b"\n%%EOF"


async def test_01_any_file_is_stored_as_it_came_and_sent_with_the_persons_name(_files):
    s = await _scene(); w = s["w"]
    try:
        r = await _upload(s, s["r1"], PDF, name="화면 녹화 최종.pdf", content_type="application/pdf")
        assert r.status_code == 201, r.text[:300]
        up = r.json()
        assert (up["name"], up["content_type"], up["size"]) == ("화면 녹화 최종.pdf", "application/pdf", len(PDF))
        prefix = f"org/{s['org']}/project/{s['p']}/chat/{s['r1']}/"
        assert up["url"].startswith(prefix) and "/paired/" not in up["url"] and up["url"].endswith("-_.pdf")   # (the room's own folder, a uuid, the safe name)
        files = _stored(_files)
        assert len(files) == 1 and files[0].endswith(up["url"]) and (_files / files[0]).read_bytes() == PDF           # (byte for byte)
        r = await _send(s, s["r1"], [up])
        assert r.status_code == 201, r.text[:300]
        a = r.json()["data"]["attachments"][0]
        assert (a["name"], a["content_type"], a["size"]) == ("화면 녹화 최종.pdf", "application/pdf", len(PDF))
        r = await _call(w, s["tok"], "GET", f"/api/v2/conversations/{s['r1']}/messages/{r.json()['data']['id']}/attachments/0/content")
        assert r.status_code == 200 and r.json()["kind"] == "meta" and r.json()["data_base64"] is None             # (read: the name and the size; the file itself is the next piece of the story)
    finally:
        await _close(s["engine"], w)


async def test_02_a_picture_goes_in_as_it_is_not_drawn_again_and_a_file_that_is_no_picture_is_not_refused(_files):
    s = await _scene(); w = s["w"]
    try:
        original = _picture(comment=b"SECRET-PLACE") + b"SECRET-TAIL"
        r = await _upload(s, s["r1"], original, name="IMG_1.JPG", content_type="image/jpeg")
        assert r.status_code == 201, r.text[:300]
        up = r.json()
        assert (up["name"], up["content_type"], up["size"], up["width"], up["height"]) == ("IMG_1.JPG", "image/jpeg", len(original), 60, 40)
        assert (_files / _stored(_files)[0]).read_bytes() == original                                                              # ⓐ the place a photo carries is NOT taken out: the main computer's rule (one rule for both is a later story)
        for raw, name in ((b"#!/bin/sh\necho hi", "run.sh"), (b"<svg xmlns='http://www.w3.org/2000/svg'/>", "a.svg"), (b"\xff\xd8\xff" + b"\x00" * 100, "not-a-picture.jpg"), (b"x", "a")):
            r = await _upload(s, s["r1"], raw, name=name, content_type="application/octet-stream")
            assert r.status_code == 201 and r.json()["size"] == len(raw), (name, r.text[:200])                                      # ⓑ nothing is refused for what it is — what keeps it harmless is the READING side
        # the kind is the one the person's device said, as the main computer keeps `file.type`: JPEG bytes under a generic kind stay a generic file, a HEIC photo stays «image/heic»
        r = await _upload(s, s["r1"], original, name="blob.bin", content_type="application/octet-stream")
        assert r.status_code == 201 and r.json()["content_type"] == "application/octet-stream" and r.json().get("width") is None, r.text[:200]
        r = await _upload(s, s["r1"], b"ftypheic" + bytes(64), name="IMG_2.HEIC", content_type="image/heic")
        assert r.status_code == 201 and r.json()["content_type"] == "image/heic", r.text[:200]
        assert len(_stored(_files)) == 7
    finally:
        await _close(s["engine"], w)


async def test_03_the_size_is_the_main_computers_and_a_large_body_is_refused_before_it_is_opened(_files, monkeypatch):
    s = await _scene(); w = s["w"]
    try:
        from app.services import mcp_attachment_upload, paired_file

        monkeypatch.setattr(paired_file, "FILE_MAX_BYTES", 1024)
        opened = []
        real = mcp_attachment_upload.decode_json_attachment
        monkeypatch.setattr(mcp_attachment_upload, "decode_json_attachment", lambda *a, **k: opened.append(1) or real(*a, **k))
        r = await _call(w, s["tok"], "POST", f"/api/v2/conversations/{s['r1']}/attachments", json={"content_base64": "A" * 4096, "name": "a.bin", "content_type": "application/octet-stream"})
        assert r.status_code == 413 and opened == [], r.text[:200]
        assert (await _upload(s, s["r1"], b"x" * 1024, name="edge.bin", content_type="application/octet-stream")).status_code == 201
        opened.clear()
        assert (await _upload(s, s["r1"], b"x" * 1025, name="over.bin", content_type="application/octet-stream")).status_code == 413
        assert opened == [] and len(_stored(_files)) == 1                                           # (one byte over: refused from the letters, to the byte, before it is opened)
        # (the real number, not the test's: the main computer's 100 MB — also pinned in test_5232_paired_file_unit)
        monkeypatch.undo()
        from app.services.attachment_limits import HUMAN_ATTACHMENT_MAX_BYTES

        assert paired_file.FILE_MAX_BYTES == HUMAN_ATTACHMENT_MAX_BYTES == 100 * 1024 * 1024
    finally:
        await _close(s["engine"], w)


async def test_04_a_person_cannot_fill_the_storage_by_a_second_computer(_files, monkeypatch):
    s = await _scene(); w = s["w"]
    try:
        from limits.errors import StorageError

        from app.core import rate_limit
        from app.services import paired_file

        monkeypatch.setattr(paired_file, "UPLOADS_PER_PERSON", ("2/minute",))
        assert [(await _upload(s, s["r1"])).status_code for _ in range(3)] == [201, 201, 429]
        r = await _upload(s, s["r1"])
        assert r.status_code == 429 and 0 < r.json()["error"]["retry_after_seconds"] <= 61
        assert r.json()["error"] == {"code": "too_many_pictures", "message": "too many files", "retry_after_seconds": int(r.headers["Retry-After"])}
        assert len(_stored(_files)) == 2

        def _down(*_a, **_k):
            raise StorageError(RuntimeError("down"))

        with monkeypatch.context() as m:
            m.setattr(rate_limit._strict_person_limiter, "hit", _down)
            assert (await _upload(s, s["r1"])).status_code == 503 and len(_stored(_files)) == 2
        rate_limit.reset_strict_person_limits()
        monkeypatch.setattr(paired_file, "UPLOADS_PER_PERSON", ("30/minute", "1/day"))
        assert (await _upload(s, s["r1"])).status_code == 201
        assert (await _upload(s, s["r1"])).json()["error"]["retry_after_seconds"] > 61
        # the person's own upload is not counted
        email = (await w.sql("SELECT email FROM users WHERE id = :u", u=s["me"])).scalar_one()
        me = {"Authorization": f"Bearer {(await w.tokens(email))['access_token']}"}
        assert (await w.client.post(f"/api/v2/conversations/{s['r1']}/attachments", headers=me, json=_body(b"x", name="a.txt", content_type="text/plain"))).status_code == 201
    finally:
        await _close(s["engine"], w)


async def test_05_a_file_goes_only_to_a_room_of_the_binding_the_person_is_in(_files):
    s = await _scene(); w = s["w"]
    try:
        for room, want in ((s["r2"], (404,)), (s["r3"], (404,)), (uuid.uuid4(), (404,)), (s["r4"], (403, 404))):
            r = await _upload(s, room, PDF, name="a.pdf", content_type="application/pdf")
            assert r.status_code in want, (room, r.status_code)
        assert _stored(_files) == []
        # a binding of the whole organization: the room without a project keeps its own shape of path
        b = await _binding(w, org_id=s["org"], user_id=s["me"])
        wide = {**s, "tok": _token(s["me"], b)}
        r = await _upload(wide, s["r3"], PDF, name="a.pdf", content_type="application/pdf")
        assert r.status_code == 201, r.text[:200]
        assert r.json()["url"].startswith(f"org/{s['org']}/chat/{s['r3']}/") and "/paired/" not in r.json()["url"]
        assert (await _send(wide, s["r3"], [r.json()])).status_code == 201
    finally:
        await _close(s["engine"], w)


async def test_06_a_message_carries_only_files_stored_for_the_same_room_and_at_most_ten(_files):
    s = await _scene(); w = s["w"]
    try:
        other = await _room(w, s["org"], s["p"], [s["my_seat"], s["mate_seat"]], title="R5")     # a second room of the same project the person is in
        mine = [(await _upload(s, s["r1"], PDF + bytes([i]), name=f"f{i}.pdf", content_type="application/pdf")).json() for i in range(11)]
        theirs = (await _upload(s, other, PDF, name="t.pdf", content_type="application/pdf")).json()
        prefix = f"org/{s['org']}/project/{s['p']}/chat/{s['r1']}/"
        (_files / _stored(_files)[0]).parent.parent.joinpath("plain.pdf").write_bytes(PDF)       # a file in the folder tree that did not come this way
        bad = {
            "another room's file": [theirs],
            "a file of this room that is not in the shape the upload makes": [{**mine[0], "url": prefix + "plain.pdf"}],
            "an agent's upload (the mcp mark)": [{**mine[0], "url": prefix + f"mcp/{uuid.uuid4()}-a.pdf"}],
            "the mark of the old pictures": [{**mine[0], "url": prefix + f"paired/{uuid.uuid4()}.jpg"}],
            "a file that is not in the storage": [{**mine[0], "url": prefix + f"{uuid.uuid4()}-gone.pdf"}],
            "a step up": [{**mine[0], "url": prefix + f"{uuid.uuid4()}-../x.pdf"}],
            "a web address": [{**mine[0], "url": "https://storage.googleapis.com/sprintable-memo-attachments/" + mine[0]["url"]}],
            "one good and one bad": [mine[0], theirs],
            "the same file twice": [mine[0], mine[0]],
        }
        before = (await w.sql("SELECT count(*) FROM conversation_messages")).scalar_one()
        for what, attachments in bad.items():
            r = await _send(s, s["r1"], attachments)
            assert (r.status_code, _word(r)) == (403, "scope_forbidden"), (what, r.text[:200])
        assert (await w.sql("SELECT count(*) FROM conversation_messages")).scalar_one() == before
        r = await _send(s, s["r1"], mine)                                                         # eleven: the message's own limit (the main computer's ten) answers first
        assert r.status_code == 422 and "too many attachments" in r.text, r.text[:200]
        # what the message says of a file's size is the server's word; its name and kind are made safe, whatever the body said
        r = await _send(s, s["r1"], [{**mine[0], "name": "x/../run\n.exe", "content_type": "text/html\r\nX: y", "size": 1, "asset_id": str(uuid.uuid4())}], content="")
        assert r.status_code == 201, r.text[:300]
        a = r.json()["data"]["attachments"][0]
        assert (a["name"], a["content_type"], a["size"]) == ("x .. run .exe", "application/octet-stream", len(PDF) + 1)
        r = await _send(s, s["r1"], mine[:10], content="")
        assert r.status_code == 201, r.text[:300]
        assert [x["url"] for x in r.json()["data"]["attachments"]] == [m["url"] for m in mine[:10]]
    finally:
        await _close(s["engine"], w)


async def test_07_a_second_computer_with_the_old_app_still_sends_a_small_picture_as_it_did(_files):
    """the main computer is updated first, the other devices later: the story 5215 app uploads a picture by the body it always built (name `picture.jpg`, kind `image/jpeg`, at most 750 KB, the picture's own bytes) and the page names it in the message"""
    s = await _scene(); w = s["w"]
    try:
        edge = _picture()
        raw = edge + b"\x00" * (750 * 1024 - len(edge))
        r = await _upload(s, s["r1"], raw, name="picture.jpg", content_type="image/jpeg")
        assert r.status_code == 201, r.text[:300]
        up = r.json()
        assert (up["name"], up["content_type"], up["size"], up["width"], up["height"]) == ("picture.jpg", "image/jpeg", len(raw), 60, 40)
        # (the page's message: the person's own name and kind, as the page writes them since 5232)
        r = await _send(s, s["r1"], [{**up, "name": "IMG_1.HEIC", "content_type": "image/heic"}])
        assert r.status_code == 201, r.text[:300]
        a = r.json()["data"]["attachments"][0]
        assert (a["name"], a["content_type"], a["size"]) == ("IMG_1.HEIC", "image/heic", len(raw))
        # …and a message written the old way (the upload's own answer, unchanged) goes as well
        up2 = (await _upload(s, s["r1"], edge, name="picture.jpg", content_type="image/jpeg")).json()
        assert (await _send(s, s["r1"], [up2])).status_code == 201
    finally:
        await _close(s["engine"], w)
