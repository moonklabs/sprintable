"""story 5215 — a second computer sees PICTURES of its rooms (real PG · real files in a throwaway folder). The SENDING half of this file (a picture drawn again and stored under `paired/`) was replaced by story 5232: see test_5232_paired_files_realdb.py; the helpers below are shared with it.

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
