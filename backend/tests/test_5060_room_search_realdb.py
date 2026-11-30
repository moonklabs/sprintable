"""story 5060 — find a word inside one chat room · and read the window AROUND an old message.

Real Postgres (the same fixtures as the other conversation road tests). What each block pins, and what turning the road back makes red:

  SEARCH  `GET /conversations/{id}/messages/search`
    · only THIS room's lines (a line with the same word in another room is never a hit)
    · a room the caller may not read answers 403 (a person outside the room) / 404 (no such room) — and no line comes back
    · a deleted line is never a hit (the filter is tested with the words STILL IN the row, so it is the filter that holds, not the scrub)
    · a line sent by someone the caller blocked is never a hit (the list masks it; the search must not be a way round)
    · `%` and `_` mean themselves (the asked word «%» does not match every line)
    · Korean partial match · one character · case-insensitive Latin · a reply is a hit (with its parent id)
    · a page cut does not drop or repeat a line (lines that share one second included) · newest first
    · an empty / too long word is refused (422)
  AROUND / AFTER  `GET /conversations/{id}/messages?around=` · `?after=`
    · a message further back than 500 lines is reached in ONE call, in the middle of its window
    · walking `after` from the window to the end reaches every newer line once (no gap, no repeat)
    · a message of another room → 404 · a reply is centred as its parent · `before` / `thread_id` do not mix with `around`
    · a person outside the room → 403
    · the plain list is unchanged (same meta keys)
"""
from __future__ import annotations

import os
import uuid
from datetime import datetime, timedelta, timezone

import pytest

from tests.test_1994_backlink_api_realdb import (
    _add_message,
    _client_for,
    _make_conversation,
    _make_human_member,
    _make_org,
    _make_project,
    _session_factory,
    _setup_app_human,
)

_REAL_DB_URL = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")

pytestmark = [
    pytest.mark.skipif(not _REAL_DB_URL, reason="통합 테스트는 실 PG(PARITY/ALEMBIC_DATABASE_URL) 필요"),
    pytest.mark.anyio,
]

BASE = datetime.now(timezone.utc).replace(microsecond=0) - timedelta(days=30)   # relative, never a wall-clock literal (it rots)


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture(autouse=True)
async def _dispose_global_engine_after_test():
    yield
    from app.core.database import engine as _global_engine
    await _global_engine.dispose()


async def _room(session):
    """org · project · a viewer + a talker in one room · an outsider (same org, not in the room) · a second room of the same pair."""
    org = await _make_org(session)
    project = await _make_project(session, org.id)
    viewer_id, viewer_user = await _make_human_member(session, org.id, project.id)
    talker_id, _ = await _make_human_member(session, org.id, project.id)
    outsider_id, outsider_user = await _make_human_member(session, org.id, project.id)
    conv_id = await _make_conversation(session, org.id, project.id, [viewer_id, talker_id], viewer_id)
    other_conv_id = await _make_conversation(session, org.id, project.id, [viewer_id, talker_id], viewer_id)
    return {
        "org": org, "project": project, "viewer_id": viewer_id, "viewer_user": viewer_user, "talker_id": talker_id,
        "outsider_id": outsider_id, "outsider_user": outsider_user, "conv": conv_id, "other_conv": other_conv_id,
    }


async def _get(Session, user, org_id, url: str):
    from app.main import app
    await _setup_app_human(app, Session, user, org_id)
    try:
        async with _client_for(app) as client:
            return await client.get(url)
    finally:
        app.dependency_overrides.clear()


def _search_url(conv, q, **kw):
    from urllib.parse import quote
    extra = "".join(f"&{k}={v}" for k, v in kw.items())
    return f"/api/v2/conversations/{conv}/messages/search?q={quote(q)}{extra}"


# ═══════════════════════════════════════════════════════════════════════════
# SEARCH
# ═══════════════════════════════════════════════════════════════════════════

async def test_search_finds_korean_partial_newest_first_only_this_room():
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            r = await _room(s)
            old = await _add_message(s, r["conv"], r["talker_id"], "배포 일정은 다음 주 화요일로 확인했습니다", BASE)
            new = await _add_message(s, r["conv"], r["viewer_id"], "화요일 배포 확인 부탁", BASE + timedelta(hours=1))
            await _add_message(s, r["conv"], r["viewer_id"], "점심 뭐 먹지", BASE + timedelta(hours=2))
            await _add_message(s, r["other_conv"], r["talker_id"], "다른 방의 배포 확인", BASE + timedelta(hours=3))

            resp = await _get(Session, r["viewer_user"], r["org"].id, _search_url(r["conv"], "배포 확"))
            assert resp.status_code == 200, resp.text
            body = resp.json()
            ids = [h["id"] for h in body["data"]]
            assert ids == [str(new.id)], "«배포 확» is in the newer line only («배포 일정은 … 확인»: the words are not next to each other)"

            resp = await _get(Session, r["viewer_user"], r["org"].id, _search_url(r["conv"], "화요일"))
            body = resp.json()
            assert [h["id"] for h in body["data"]] == [str(new.id), str(old.id)], "newest first · nothing from the other room"
            hit = body["data"][0]
            assert "화요일" in hit["snippet"] and hit["thread_id"] is None and hit["sender"]["id"] == str(r["viewer_id"])
            assert hit["created_at"].startswith((BASE + timedelta(hours=1)).strftime("%Y-%m-%dT%H:%M:%S"))
            assert body["meta"] == {"next_cursor": None, "has_more": False}
    finally:
        await engine.dispose()


async def test_search_one_character_and_case_insensitive_and_reply_hit():
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            r = await _room(s)
            parent = await _add_message(s, r["conv"], r["talker_id"], "Release Notes 초안", BASE)
            from app.models.conversation import ConversationMessage
            reply = ConversationMessage(
                id=uuid.uuid4(), conversation_id=r["conv"], sender_id=r["viewer_id"], content="notes 고쳤어요",
                created_at=BASE + timedelta(minutes=5), thread_id=parent.id,
            )
            s.add(reply)
            await s.commit()

            resp = await _get(Session, r["viewer_user"], r["org"].id, _search_url(r["conv"], "NOTES"))
            data = resp.json()["data"]
            assert [h["id"] for h in data] == [str(reply.id), str(parent.id)]
            assert data[0]["thread_id"] == str(parent.id) and data[1]["thread_id"] is None

            resp = await _get(Session, r["viewer_user"], r["org"].id, _search_url(r["conv"], "초"))
            assert [h["id"] for h in resp.json()["data"]] == [str(parent.id)]
    finally:
        await engine.dispose()


async def test_search_wildcards_mean_themselves():
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            r = await _room(s)
            pct = await _add_message(s, r["conv"], r["talker_id"], "달성률 100% 입니다", BASE)
            und = await _add_message(s, r["conv"], r["talker_id"], "file_name 확인", BASE + timedelta(minutes=1))
            plain = await _add_message(s, r["conv"], r["talker_id"], "그냥 평범한 줄", BASE + timedelta(minutes=2))
            bs = await _add_message(s, r["conv"], r["talker_id"], "경로 a\\b 입니다", BASE + timedelta(minutes=3))

            async def ids_for(q):
                resp = await _get(Session, r["viewer_user"], r["org"].id, _search_url(r["conv"], q))
                assert resp.status_code == 200, resp.text
                return [h["id"] for h in resp.json()["data"]]

            assert await ids_for("%") == [str(pct.id)], "«%» is a percent sign, not «anything»"
            assert await ids_for("_") == [str(und.id)], "«_» is an underscore, not «one letter»"
            assert await ids_for("\\") == [str(bs.id)], "a backslash is a backslash"
            assert str(plain.id) not in await ids_for("%") + await ids_for("_")
    finally:
        await engine.dispose()


async def test_search_never_returns_deleted_or_blocked_lines():
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            r = await _room(s)
            keep = await _add_message(s, r["conv"], r["viewer_id"], "비밀번호 규칙 정리", BASE)
            gone = await _add_message(s, r["conv"], r["talker_id"], "비밀번호는 abc123 입니다", BASE + timedelta(minutes=1))
            masked = await _add_message(s, r["conv"], r["talker_id"], "비밀번호 알려줄게", BASE + timedelta(minutes=2))
            # deleted: the row stays (tombstone) — here with its words STILL in it, so only the filter can keep it out
            from sqlalchemy import update
            from app.models.conversation import ConversationMessage
            await s.execute(update(ConversationMessage).where(ConversationMessage.id == gone.id).values(deleted_at=datetime.now(timezone.utc)))
            await s.commit()

            resp = await _get(Session, r["viewer_user"], r["org"].id, _search_url(r["conv"], "비밀번호"))
            assert {h["id"] for h in resp.json()["data"]} == {str(keep.id), str(masked.id)}, "deleted line is not a hit"

            from app.main import app
            await _setup_app_human(app, Session, r["viewer_user"], r["org"].id)
            try:
                async with _client_for(app) as client:
                    await client.post("/api/v2/user-blocks", json={"blocked_member_id": str(r["talker_id"])})
                    resp = await client.get(_search_url(r["conv"], "비밀번호"))
            finally:
                app.dependency_overrides.clear()
            assert [h["id"] for h in resp.json()["data"]] == [str(keep.id)], "a line of someone I blocked is not a hit"
    finally:
        await engine.dispose()


async def test_search_room_the_caller_cannot_read_gives_nothing():
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            r = await _room(s)
            await _add_message(s, r["conv"], r["talker_id"], "비공개 대화 내용", BASE)

            resp = await _get(Session, r["outsider_user"], r["org"].id, _search_url(r["conv"], "비공개"))
            assert resp.status_code == 403, resp.text
            assert "비공개" not in resp.text, "the refusal carries none of the room's words"
            # the same answer for a word that is NOT in the room (the word must not change what the refusal says)
            resp2 = await _get(Session, r["outsider_user"], r["org"].id, _search_url(r["conv"], "없는낱말"))
            assert resp2.status_code == 403 and resp2.json() == resp.json()

            resp = await _get(Session, r["viewer_user"], r["org"].id, _search_url(uuid.uuid4(), "비공개"))
            assert resp.status_code == 404
    finally:
        await engine.dispose()


async def test_search_pages_do_not_drop_or_repeat_lines_that_share_a_second():
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            r = await _room(s)
            made = []
            for i in range(7):
                # pairs share the very same created_at (a page cut between two of them must not lose one)
                made.append(await _add_message(s, r["conv"], r["talker_id"], f"공지 {i}", BASE + timedelta(minutes=i // 2)))

            seen: list[str] = []
            cursor = None
            for _ in range(10):
                extra = {"limit": 2}
                if cursor:
                    extra["cursor"] = cursor
                resp = await _get(Session, r["viewer_user"], r["org"].id, _search_url(r["conv"], "공지", **extra))
                assert resp.status_code == 200, resp.text
                body = resp.json()
                seen += [h["id"] for h in body["data"]]
                cursor = body["meta"]["next_cursor"]
                if not body["meta"]["has_more"]:
                    break
            assert len(seen) == 7 and set(seen) == {str(m.id) for m in made}, "every line once"
    finally:
        await engine.dispose()


async def test_search_refuses_empty_and_too_long_words():
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            r = await _room(s)
            for q in ("   ", "x" * 101):
                resp = await _get(Session, r["viewer_user"], r["org"].id, _search_url(r["conv"], q))
                assert resp.status_code == 422, (q[:5], resp.status_code)
            resp = await _get(Session, r["viewer_user"], r["org"].id, _search_url(r["conv"], "x" * 100))
            assert resp.status_code == 200
    finally:
        await engine.dispose()


async def test_search_long_line_comes_back_as_a_short_piece_around_the_match():
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            r = await _room(s)
            long_line = ("가" * 500) + "찾는낱말" + ("나" * 500)
            await _add_message(s, r["conv"], r["talker_id"], long_line, BASE)
            resp = await _get(Session, r["viewer_user"], r["org"].id, _search_url(r["conv"], "찾는낱말"))
            hit = resp.json()["data"][0]
            assert "찾는낱말" in hit["snippet"] and len(hit["snippet"]) < 200
            assert hit["cut_before"] is True and hit["cut_after"] is True
            assert "content" not in hit
    finally:
        await engine.dispose()


# ═══════════════════════════════════════════════════════════════════════════
# AROUND / AFTER
# ═══════════════════════════════════════════════════════════════════════════

async def _bulk(session, conv, sender, n):
    from app.models.conversation import ConversationMessage
    rows = [
        ConversationMessage(id=uuid.uuid4(), conversation_id=conv, sender_id=sender, content=f"line {i:04d}", created_at=BASE + timedelta(seconds=i))
        for i in range(n)
    ]
    session.add_all(rows)
    await session.commit()
    return rows


async def test_around_reaches_a_message_older_than_500_lines_in_one_call_and_after_walks_to_the_end():
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            r = await _room(s)
            rows = await _bulk(s, r["conv"], r["talker_id"], 700)
            target = rows[5]

            resp = await _get(Session, r["viewer_user"], r["org"].id, f"/api/v2/conversations/{r['conv']}/messages?around={target.id}&limit=50")
            assert resp.status_code == 200, resp.text
            body = resp.json()
            got = [m["id"] for m in body["data"]]
            assert str(target.id) in got and len(got) == 30, "5 older + the line + 24 newer (the room's start is near)"
            assert got == [str(m.id) for m in rows[0:30]], "oldest → newest, no gap"
            assert body["meta"]["anchor_id"] == str(target.id)
            assert body["meta"]["has_more"] is False and body["meta"]["next_cursor"] is None
            assert body["meta"]["has_newer"] is True and body["meta"]["newer_cursor"]

            # walk newer pages to the end: every later line once
            seen = list(got)
            cursor = body["meta"]["newer_cursor"]
            for _ in range(40):
                resp = await _get(Session, r["viewer_user"], r["org"].id, f"/api/v2/conversations/{r['conv']}/messages?after={cursor}&limit=50")
                assert resp.status_code == 200, resp.text
                page = resp.json()
                seen += [m["id"] for m in page["data"]]
                if not page["meta"]["has_newer"]:
                    assert page["meta"]["newer_cursor"] is None
                    break
                cursor = page["meta"]["newer_cursor"]
            assert seen == [str(m.id) for m in rows], "every one of the 700 lines once, in order"
    finally:
        await engine.dispose()


async def test_around_in_the_middle_has_both_sides_and_cursors_that_continue_each_way():
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            r = await _room(s)
            rows = await _bulk(s, r["conv"], r["talker_id"], 300)
            mid = rows[150]
            resp = await _get(Session, r["viewer_user"], r["org"].id, f"/api/v2/conversations/{r['conv']}/messages?around={mid.id}&limit=50")
            body = resp.json()
            assert [m["id"] for m in body["data"]] == [str(m.id) for m in rows[125:175]]
            meta = body["meta"]
            assert meta["has_more"] and meta["has_newer"]
            # the older side continues with `before` as always
            older = await _get(Session, r["viewer_user"], r["org"].id, f"/api/v2/conversations/{r['conv']}/messages?before={meta['next_cursor']}&limit=50")
            assert [m["id"] for m in older.json()["data"]] == [str(m.id) for m in rows[75:125]]
            newer = await _get(Session, r["viewer_user"], r["org"].id, f"/api/v2/conversations/{r['conv']}/messages?after={meta['newer_cursor']}&limit=50")
            assert [m["id"] for m in newer.json()["data"]] == [str(m.id) for m in rows[175:225]]
    finally:
        await engine.dispose()


async def test_around_a_reply_is_centred_as_its_parent_and_foreign_or_missing_is_404():
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            r = await _room(s)
            rows = await _bulk(s, r["conv"], r["talker_id"], 10)
            from app.models.conversation import ConversationMessage
            reply = ConversationMessage(
                id=uuid.uuid4(), conversation_id=r["conv"], sender_id=r["viewer_id"], content="답글", created_at=BASE + timedelta(seconds=3, milliseconds=500), thread_id=rows[3].id,
            )
            s.add(reply)
            foreign = await _add_message(s, r["other_conv"], r["talker_id"], "다른 방 글", BASE)
            await s.commit()

            resp = await _get(Session, r["viewer_user"], r["org"].id, f"/api/v2/conversations/{r['conv']}/messages?around={reply.id}&limit=50")
            body = resp.json()
            assert body["meta"]["anchor_id"] == str(rows[3].id)
            assert str(reply.id) not in [m["id"] for m in body["data"]], "the main list holds top-level lines only"

            for missing in (foreign.id, uuid.uuid4()):
                resp = await _get(Session, r["viewer_user"], r["org"].id, f"/api/v2/conversations/{r['conv']}/messages?around={missing}")
                assert resp.status_code == 404, resp.text
    finally:
        await engine.dispose()


async def test_around_and_after_follow_the_same_room_permission_and_refuse_mixed_inputs():
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            r = await _room(s)
            rows = await _bulk(s, r["conv"], r["talker_id"], 5)

            resp = await _get(Session, r["outsider_user"], r["org"].id, f"/api/v2/conversations/{r['conv']}/messages?around={rows[2].id}")
            assert resp.status_code == 403 and "line 0002" not in resp.text

            resp = await _get(Session, r["viewer_user"], r["org"].id, f"/api/v2/conversations/{r['conv']}/messages?around={rows[2].id}&before=x")
            assert resp.status_code == 400
            resp = await _get(Session, r["viewer_user"], r["org"].id, f"/api/v2/conversations/{r['conv']}/messages?around={rows[2].id}&thread_id={rows[1].id}")
            assert resp.status_code == 400
            resp = await _get(Session, r["viewer_user"], r["org"].id, f"/api/v2/conversations/{r['conv']}/messages?around={rows[2].id}&after=x")
            assert resp.status_code == 400
    finally:
        await engine.dispose()


async def test_plain_list_is_unchanged_same_meta_keys():
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            r = await _room(s)
            rows = await _bulk(s, r["conv"], r["talker_id"], 60)
            resp = await _get(Session, r["viewer_user"], r["org"].id, f"/api/v2/conversations/{r['conv']}/messages?limit=50")
            body = resp.json()
            assert set(body["meta"]) == {"next_cursor", "has_more"}
            assert [m["id"] for m in body["data"]] == [str(m.id) for m in rows[10:60]]
    finally:
        await engine.dispose()


# ═══════════════════════════════════════════════════════════════════════════
# AROUND / AFTER — what codex asked to be pinned (permission · tombstones · blocks · small limits · shape)
# ═══════════════════════════════════════════════════════════════════════════

async def test_after_alone_for_a_person_outside_the_room_is_refused_and_leaks_no_line():
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            r = await _room(s)
            rows = await _bulk(s, r["conv"], r["talker_id"], 6)
            from app.core.pagination import encode_cursor
            cursor = encode_cursor(rows[1].created_at, rows[1].id)
            resp = await _get(Session, r["outsider_user"], r["org"].id, f"/api/v2/conversations/{r['conv']}/messages?after={cursor}&limit=50")
            assert resp.status_code == 403 and "line 000" not in resp.text
    finally:
        await engine.dispose()


async def test_around_and_after_serve_a_deleted_line_as_the_tombstone_the_list_serves_never_its_words():
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            r = await _room(s)
            mine = await _add_message(s, r["conv"], r["viewer_id"], "지워질 비밀 낱말", BASE)
            after_it = await _add_message(s, r["conv"], r["talker_id"], "그 뒤의 글", BASE + timedelta(minutes=1))
            from app.main import app
            await _setup_app_human(app, Session, r["viewer_user"], r["org"].id)
            try:
                async with _client_for(app) as client:
                    gone = await client.delete(f"/api/v2/conversations/{r['conv']}/messages/{mine.id}")
                    assert gone.status_code == 200, gone.text
                    around = await client.get(f"/api/v2/conversations/{r['conv']}/messages?around={mine.id}&limit=50")
                    from app.core.pagination import encode_cursor
                    before_it = encode_cursor(mine.created_at - timedelta(seconds=1), uuid.uuid4())
                    newer = await client.get(f"/api/v2/conversations/{r['conv']}/messages?after={before_it}&limit=50")
                    plain = await client.get(f"/api/v2/conversations/{r['conv']}/messages?limit=50")
            finally:
                app.dependency_overrides.clear()
            for resp in (around, newer, plain):
                assert resp.status_code == 200, resp.text
                assert "비밀 낱말" not in resp.text, "a deleted line's words are in none of the reads"
                row = next(m for m in resp.json()["data"] if m["id"] == str(mine.id))
                assert row["deleted_at"] is not None and row["content"] == ""
            assert any(m["id"] == str(after_it.id) for m in around.json()["data"])
    finally:
        await engine.dispose()


async def test_around_and_after_carry_the_block_mask_flag_like_the_list_does():
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            r = await _room(s)
            theirs = await _add_message(s, r["conv"], r["talker_id"], "막은 사람의 글", BASE)
            from app.main import app
            await _setup_app_human(app, Session, r["viewer_user"], r["org"].id)
            try:
                async with _client_for(app) as client:
                    await client.post("/api/v2/user-blocks", json={"blocked_member_id": str(r["talker_id"])})
                    around = await client.get(f"/api/v2/conversations/{r['conv']}/messages?around={theirs.id}&limit=50")
                    plain = await client.get(f"/api/v2/conversations/{r['conv']}/messages?limit=50")
            finally:
                app.dependency_overrides.clear()
            # the list's contract (story 2349): the line is served and the screen masks it by this flag — the window must say the same, never a quieter «not blocked»
            assert around.json()["data"][0]["is_blocked_sender"] is True
            assert plain.json()["data"][0]["is_blocked_sender"] is True
    finally:
        await engine.dispose()


async def test_small_limits_never_say_more_without_a_cursor_to_go_on_with():
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            r = await _room(s)
            rows = await _bulk(s, r["conv"], r["talker_id"], 20)
            url = f"/api/v2/conversations/{r['conv']}/messages"
            for bad in ("around=%s&limit=1", "around=%s&limit=2"):
                resp = await _get(Session, r["viewer_user"], r["org"].id, f"{url}?{bad % rows[10].id}")
                assert resp.status_code == 400, bad
            resp = await _get(Session, r["viewer_user"], r["org"].id, f"{url}?around={rows[10].id}&limit=3")
            body = resp.json()
            assert [m["id"] for m in body["data"]] == [str(rows[9].id), str(rows[10].id), str(rows[11].id)]
            assert body["meta"]["has_more"] and body["meta"]["next_cursor"] and body["meta"]["has_newer"] and body["meta"]["newer_cursor"]
            from app.core.pagination import encode_cursor
            resp = await _get(Session, r["viewer_user"], r["org"].id, f"{url}?after={encode_cursor(rows[1].created_at, rows[1].id)}&limit=0")
            assert resp.status_code == 400
    finally:
        await engine.dispose()


async def test_around_serves_each_line_in_the_very_shape_the_plain_list_does():
    engine, Session = await _session_factory()
    try:
        async with Session() as s:
            r = await _room(s)
            rows = await _bulk(s, r["conv"], r["talker_id"], 8)
            url = f"/api/v2/conversations/{r['conv']}/messages"
            plain = await _get(Session, r["viewer_user"], r["org"].id, f"{url}?limit=50")
            around = await _get(Session, r["viewer_user"], r["org"].id, f"{url}?around={rows[3].id}&limit=50")
            assert plain.headers.get("X-Result-Count") == "8" and around.headers.get("X-Result-Count") == "8"
            p = {m["id"]: m for m in plain.json()["data"]}
            a = {m["id"]: m for m in around.json()["data"]}
            assert p == a, "the same line is the same JSON on either road (one payload builder)"
    finally:
        await engine.dispose()
