"""story 5215 — a second computer sends and sees PICTURES of its rooms (real PG · real files in a throwaway folder).

  POST /conversations/{id}/attachments   a picture is drawn again and stored under the room's `paired/` mark; anything else is stored nowhere
  POST /conversations/{id}/messages      carries such pictures of the SAME room, at most four; any other file, address, room is refused
  GET  …/attachments/{index}/content     the picture, made small; a file that is not a picture gives only its name and size
Rooms as in test_5216_gateway_conversation_lines_realdb: R1 (the bound project) · R2 (another project) · R3 (no project) · R4 (the bound project, the person is not in it)."""
from __future__ import annotations

import base64
import io
import uuid

import pytest
from PIL import Image

from tests.test_5216_gateway_conversation_lines_realdb import _binding, _call, _close, _line, _room, _scene, _token, _word
from tests.test_5216_gateway_session_realdb import _dispose_global_engine_after_test, _no_rate_limit, _origin, anyio_backend, pytestmark  # noqa: F401

pytestmark = pytestmark


@pytest.fixture(autouse=True)
def _files(monkeypatch, tmp_path):
    monkeypatch.setenv("STORAGE_PROVIDER", "local")
    monkeypatch.setenv("STORAGE_LOCAL_ROOT", str(tmp_path))
    from app.core.rate_limit import reset_strict_person_limits

    reset_strict_person_limits()
    return tmp_path


def _picture(size=(60, 40), color=(10, 120, 200), fmt="JPEG", **kw) -> bytes:
    b = io.BytesIO()
    Image.new("RGB", size, color).save(b, format=fmt, **kw)
    return b.getvalue()


def _body(raw: bytes, name="IMG_1.HEIC", content_type="image/heic") -> dict:
    return {"content_base64": base64.b64encode(raw).decode(), "name": name, "content_type": content_type}


def _stored(root) -> list[str]:
    return sorted(str(p.relative_to(root)) for p in root.rglob("*") if p.is_file())


async def _upload(s, room, raw=None, **kw):
    return await _call(s["w"], s["tok"], "POST", f"/api/v2/conversations/{room}/attachments", json=_body(raw if raw is not None else _picture(), **kw))


async def _send(s, room, attachments, content="look"):
    return await _call(s["w"], s["tok"], "POST", f"/api/v2/conversations/{room}/messages", json={"content": content, "mentioned_ids": [], "client_nonce": uuid.uuid4().hex, "attachments": attachments})


async def test_01_a_picture_is_drawn_again_stored_sent_and_seen(_files):
    s = await _scene(); w = s["w"]
    try:
        r = await _upload(s, s["r1"], _picture(comment=b"SECRET-PLACE") + b"SECRET-TAIL")
        assert r.status_code == 201, r.text[:300]
        up = r.json()
        assert up["name"] == "IMG_1.jpg" and up["content_type"] == "image/jpeg" and (up["width"], up["height"]) == (60, 40)
        assert up["url"].startswith(f"org/{s['org']}/project/{s['p']}/chat/{s['r1']}/paired/")
        files = _stored(_files)
        assert len(files) == 1 and files[0].endswith(up["url"])
        kept = (_files / files[0]).read_bytes()
        assert b"SECRET" not in kept and len(kept) == up["size"]
        # what the message SAYS of the picture is the server's word: the caller's kind, size and ending are not kept
        r = await _send(s, s["r1"], [{**up, "name": "run.exe", "content_type": "text/html", "size": 1, "asset_id": str(uuid.uuid4())}])
        assert r.status_code == 201, r.text[:300]
        msg = r.json()["data"]
        a = msg["attachments"][0]
        assert (a["name"], a["content_type"], a["size"], a["width"], a["height"]) == ("run.jpg", "image/jpeg", up["size"], 60, 40)
        r = await _call(w, s["tok"], "GET", f"/api/v2/conversations/{s['r1']}/messages/{msg['id']}/attachments/0/content")
        assert r.status_code == 200, r.text[:300]
        seen = r.json()
        assert seen["kind"] == "image" and Image.open(io.BytesIO(base64.b64decode(seen["data_base64"]))).size == (60, 40)
    finally:
        await _close(s["engine"], w)


async def test_02_what_is_not_a_picture_or_too_large_is_stored_nowhere(_files):
    s = await _scene(); w = s["w"]
    try:
        for raw in (b"#!/bin/sh\necho hi", b"\xff\xd8\xff" + b"\x00" * 100, _picture(fmt="BMP")):
            r = await _upload(s, s["r1"], raw, name="cat.jpg", content_type="image/jpeg")
            assert (r.status_code, _word(r)) == (422, "not_a_picture"), r.text[:200]
        edge = _picture()
        r = await _upload(s, s["r1"], edge + b"\x00" * (750 * 1024 - len(edge)))
        assert r.status_code == 201, r.text[:200]
        assert len(_stored(_files)) == 1
        r = await _upload(s, s["r1"], edge + b"\x00" * (750 * 1024 + 1 - len(edge)))
        assert r.status_code == 413, r.text[:200]
        assert len(_stored(_files)) == 1
    finally:
        await _close(s["engine"], w)


async def test_07_a_person_cannot_fill_the_storage_and_a_large_body_is_refused_before_it_is_opened(_files, monkeypatch):
    s = await _scene(); w = s["w"]
    try:
        from app.services import mcp_attachment_upload, paired_picture

        opened = []
        real = mcp_attachment_upload.decode_json_attachment
        monkeypatch.setattr(mcp_attachment_upload, "decode_json_attachment", lambda *a, **k: opened.append(1) or real(*a, **k))
        r = await _call(w, s["tok"], "POST", f"/api/v2/conversations/{s['r1']}/attachments", json={"content_base64": "A" * (4 * 1024 * 1024), "name": "a.jpg", "content_type": "image/jpeg"})
        assert r.status_code == 413 and opened == [], r.text[:200]
        monkeypatch.setattr(paired_picture, "UPLOADS_PER_PERSON", ("2/minute",))
        assert [(await _upload(s, s["r1"])).status_code for _ in range(3)] == [201, 201, 429]
        r = await _upload(s, s["r1"])
        assert r.status_code == 429 and 0 < r.json()["error"]["retry_after_seconds"] <= 61
        assert r.json()["error"] == {"code": "too_many_pictures", "message": "too many pictures", "retry_after_seconds": int(r.headers["Retry-After"])}
        assert len(_stored(_files)) == 2
        assert paired_picture.PICTURES_PER_MESSAGE * 7 <= 30
        # the count is the one all the servers share, and an upload that cannot be counted is not stored (503)
        from limits.errors import StorageError

        from app.core import rate_limit

        def _down(*_a, **_k):
            raise StorageError(RuntimeError("down"))

        with monkeypatch.context() as m:
            m.setattr(rate_limit._strict_person_limiter, "hit", _down)
            assert (await _upload(s, s["r1"])).status_code == 503 and len(_stored(_files)) == 2
        # the day's count is told apart from the minute's by its seconds only: a minute is never more than 61
        rate_limit.reset_strict_person_limits()
        monkeypatch.setattr(paired_picture, "UPLOADS_PER_PERSON", ("1/minute", "500/day"))
        assert (await _upload(s, s["r1"])).status_code == 201
        assert 0 < (await _upload(s, s["r1"])).json()["error"]["retry_after_seconds"] <= 61
        rate_limit.reset_strict_person_limits()
        monkeypatch.setattr(paired_picture, "UPLOADS_PER_PERSON", ("30/minute", "1/day"))
        assert (await _upload(s, s["r1"])).status_code == 201
        assert (await _upload(s, s["r1"])).json()["error"]["retry_after_seconds"] > 61
        # the person's own upload is not counted
        email = (await w.sql("SELECT email FROM users WHERE id = :u", u=s["me"])).scalar_one()
        me = {"Authorization": f"Bearer {(await w.tokens(email))['access_token']}"}
        assert (await w.client.post(f"/api/v2/conversations/{s['r1']}/attachments", headers=me, json=_body(b"x", name="a.txt", content_type="text/plain"))).status_code == 201
    finally:
        await _close(s["engine"], w)


async def test_03_a_picture_goes_only_to_a_room_of_the_binding_the_person_is_in(_files):
    s = await _scene(); w = s["w"]
    try:
        for room, want in ((s["r2"], (404,)), (s["r3"], (404,)), (uuid.uuid4(), (404,)), (s["r4"], (403, 404))):
            r = await _upload(s, room)
            assert r.status_code in want, (room, r.status_code)
        assert _stored(_files) == []
        # a binding of the whole organization: the room without a project keeps its own shape of path
        b = await _binding(w, org_id=s["org"], user_id=s["me"])
        wide = {**s, "tok": _token(s["me"], b)}
        r = await _upload(wide, s["r3"])
        assert r.status_code == 201, r.text[:200]
        assert r.json()["url"].startswith(f"org/{s['org']}/chat/{s['r3']}/paired/")
        assert (await _send(wide, s["r3"], [r.json()])).status_code == 201
    finally:
        await _close(s["engine"], w)


async def test_04_a_message_carries_only_pictures_uploaded_to_the_same_room_and_at_most_four(_files):
    s = await _scene(); w = s["w"]
    try:
        other = await _room(w, s["org"], s["p"], [s["my_seat"], s["mate_seat"]], title="R5")     # a second room of the same project the person is in
        mine = [(await _upload(s, s["r1"])).json() for _ in range(5)]
        theirs = (await _upload(s, other)).json()
        prefix = f"org/{s['org']}/project/{s['p']}/chat/{s['r1']}/"
        (_files / _stored(_files)[0]).parent.parent.joinpath("plain.jpg").write_bytes(_picture())   # a file of the room that did not come this way
        bad = {
            "another room's picture": [theirs],
            "a file of this room that did not come this way": [{**mine[0], "url": prefix + "plain.jpg"}],
            "an agent's upload": [{**mine[0], "url": prefix + f"mcp/{uuid.uuid4()}-a.jpg"}],
            "a picture that is not in the storage": [{**mine[0], "url": prefix + f"paired/{uuid.uuid4()}.jpg"}],
            "a web address": [{**mine[0], "url": "https://storage.googleapis.com/sprintable-memo-attachments/" + mine[0]["url"]}],
            "one good and one bad": [mine[0], theirs],
            "the same picture twice": [mine[0], mine[0]],
            "five": mine,
        }
        before = (await w.sql("SELECT count(*) FROM conversation_messages")).scalar_one()
        for what, attachments in bad.items():
            r = await _send(s, s["r1"], attachments)
            assert (r.status_code, _word(r)) == (403, "scope_forbidden"), (what, r.text[:200])
        assert (await w.sql("SELECT count(*) FROM conversation_messages")).scalar_one() == before
        r = await _send(s, s["r1"], mine[:4], content="")
        assert r.status_code == 201, r.text[:300]
        assert [a["url"] for a in r.json()["data"]["attachments"]] == [m["url"] for m in mine[:4]]
    finally:
        await _close(s["engine"], w)


async def test_05_a_person_and_an_agent_upload_and_read_as_before(_files):
    s = await _scene(); w = s["w"]
    try:
        email = (await w.sql("SELECT email FROM users WHERE id = :u", u=s["me"])).scalar_one()
        me = {"Authorization": f"Bearer {(await w.tokens(email))['access_token']}"}
        raw = b"plain words, not a picture"
        r = await w.client.post(f"/api/v2/conversations/{s['r2']}/attachments", headers=me, json=_body(raw, name="a.txt", content_type="text/plain"))
        assert r.status_code == 201, r.text[:200]
        up = r.json()
        assert "/mcp/" in up["url"] and up["name"] == "a.txt" and up["size"] == len(raw)
        r = await w.client.post(f"/api/v2/conversations/{s['r2']}/messages", headers=me, json={"content": "file", "mentioned_ids": [], "attachments": [up]})
        assert r.status_code == 201, r.text[:200]
        r = await w.client.get(f"/api/v2/conversations/{s['r2']}/messages/{r.json()['data']['id']}/attachments/0/content", headers=me)
        assert r.status_code == 200 and r.json()["kind"] == "text" and r.json()["text"] == raw.decode()
    finally:
        await _close(s["engine"], w)


async def _with_file(s, room, name, content_type, raw, root):
    """a message of the mate's in `room` with one file of theirs, stored the way the main computer stores it; returns the message id"""
    import json

    project = {str(s["r1"]): s["p"], str(s["r2"]): s["q"], str(s["r4"]): s["p"]}[str(room)]
    url = f"org/{s['org']}/project/{project}/chat/{room}/{uuid.uuid4()}-{name}"
    from app.services.asset_registry import DEFAULT_CONTAINER
    from app.services.storage import get_storage_provider

    assert await get_storage_provider().put_object(DEFAULT_CONTAINER, url, raw, content_type=content_type)
    mid = await _line(s["w"], room, s["mate_seat"], "a file")
    await s["w"].sql("UPDATE conversation_messages SET attachments = CAST(:a AS jsonb) WHERE id = :m", m=mid, a=json.dumps([{"url": url, "name": name, "content_type": content_type, "size": len(raw)}]))
    return mid


async def test_06_a_second_computer_sees_a_small_picture_and_only_the_name_of_any_other_file(_files):
    s = await _scene(); w = s["w"]
    try:
        noisy = io.BytesIO()
        Image.effect_noise((2600, 1800), 110).convert("RGB").save(noisy, format="JPEG", quality=95)
        big = await _with_file(s, s["r1"], "big.jpg", "image/jpeg", noisy.getvalue(), _files)
        words = await _with_file(s, s["r1"], "plan.txt", "text/plain", b"the words of a file", _files)
        base = f"/api/v2/conversations/{s['r1']}/messages"
        r = await _call(w, s["tok"], "GET", f"{base}/{big}/attachments/0/content")
        assert r.status_code == 200 and r.json()["kind"] == "image", r.text[:200]
        assert max(r.json()["width"], r.json()["height"]) <= 2048 and len(base64.b64decode(r.json()["data_base64"])) <= 300 * 1024
        assert len(r.content) < 512 * 1024                                   # (well inside the one-megabyte answer the way to a second computer carries)
        r = await _call(w, s["tok"], "GET", f"{base}/{words}/attachments/0/content")
        assert r.status_code == 200 and (r.json()["kind"], r.json()["text"], r.json()["data_base64"]) == ("meta", None, None)
        # a name of any length on an old message: the answer stays small
        await w.sql("UPDATE conversation_messages SET attachments = jsonb_set(jsonb_set(attachments, '{0,name}', to_jsonb(repeat('가', 700000))), '{0,content_type}', to_jsonb('image/' || repeat('x', 700000))) WHERE id = :m", m=words)
        r = await _call(w, s["tok"], "GET", f"{base}/{words}/attachments/0/content")
        assert r.status_code == 200 and len(r.content) < 2000 and r.json()["name"] == "가" * 200
        for path in (f"{base}/{big}/attachments/1/content", f"{base}/{uuid.uuid4()}/attachments/0/content"):
            assert (await _call(w, s["tok"], "GET", path)).status_code == 404
        # a picture of a room outside the binding, or one the person is not in
        far = await _with_file(s, s["r2"], "far.jpg", "image/jpeg", _picture(), _files)
        assert (await _call(w, s["tok"], "GET", f"/api/v2/conversations/{s['r2']}/messages/{far}/attachments/0/content")).status_code == 404
        assert (await _call(w, s["tok"], "GET", f"{base}/{far}/attachments/0/content")).status_code == 404      # (asked through a room that IS theirs)
        shut = await _with_file(s, s["r4"], "shut.jpg", "image/jpeg", _picture(), _files)
        assert (await _call(w, s["tok"], "GET", f"/api/v2/conversations/{s['r4']}/messages/{shut}/attachments/0/content")).status_code in (403, 404)
        # a deleted message gives nothing
        await w.sql("UPDATE conversation_messages SET deleted_at = now() WHERE id = :m", m=big)
        assert (await _call(w, s["tok"], "GET", f"{base}/{big}/attachments/0/content")).status_code == 404
    finally:
        await _close(s["engine"], w)
