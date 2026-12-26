"""story 5241 — `sprintable_update_chat_message` answered 422 on EVERY call: the body of `PATCH …/messages/{id}` takes the three context words the MCP client puts on every POST / PUT / PATCH body.

Found 12-25 04:57Z (the PO, then reproduced the same day with a real card): «project_id / org_id / created_by: Extra inputs are not permitted» — `sprintable_mcp/api_client.py` adds its key's context to each body, and
`UpdateMessageRequest` refused all extras (the 5066 tests sent the bare body, never the client's, so none of them could see it). The same hole story 5034 closed on `ShowCardRequest`.

Red when: those words are refused again · the list of words the client adds grows and this body does not take them (the scan below reads the client's own lines) · any OTHER extra word is accepted (a client must still not be able
to change more than blocks · a form + values) · the context words are carried on (who the agent is, its org and room come from its key and the route, never from the body) · with the words on the body, a message of another
sender / another agent / a deleted one / one without blocks can be updated (the checks stay exactly as they were) · the sending agent's own update with the client's body does not answer 200 with the «updated» mark.
"""
from __future__ import annotations

import re
import uuid
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.routers.conversations import UpdateMessageRequest

CLIENT = Path(__file__).resolve().parents[1] / "sprintable_mcp" / "api_client.py"
BLOCKS = [{"type": "text", "text": "one"}]
FORM = {"title": "t", "state": "working", "items": [{"label": "a", "status": "done"}]}
WORDS = {"project_id": "f3e6ed64-447d-4b1c-ad78-a00cfba715a7", "org_id": "54bac162-5c0d-49fa-8e49-85977063a091", "created_by": "61a60fbc-1d3f-497c-9a57-40efc2076ef1"}


def _client_context_words() -> set[str]:
    text = CLIENT.read_text(encoding="utf-8")
    block = text.split('if method.upper() in ("POST", "PUT", "PATCH") and json is not None:', 1)[1].split("async with httpx", 1)[0]
    return set(re.findall(r'json\.get\("([a-z_]+)"\)', block))


def test_the_client_adds_the_three_words_this_body_knows_about():
    # the scan itself must see the lines (a rename of the block would make the next test vacuous)
    assert _client_context_words() == {"project_id", "org_id", "created_by"}


def test_every_word_the_client_adds_is_accepted_beside_blocks_and_beside_a_form():
    body = {w: WORDS[w] for w in _client_context_words()}
    assert UpdateMessageRequest(blocks=BLOCKS, **body).blocks == BLOCKS
    form = UpdateMessageRequest(preset="progress_report", values=FORM, **body)
    assert (form.preset, form.values) == ("progress_report", FORM)


def test_the_context_words_are_not_carried_on():
    req = UpdateMessageRequest(blocks=BLOCKS, **WORDS)
    assert req.model_dump() == {"blocks": BLOCKS, "preset": None, "values": None, "patch": None}  # (story 5245 AC3: `patch` is the one new field — still no context word in the dump)
    assert req.model_dump(exclude_unset=True) == {"blocks": BLOCKS}


@pytest.mark.parametrize("extra", [{"content": "other words"}, {"sender_id": WORDS["created_by"]}, {"conversation_id": WORDS["org_id"]}, {"msg_metadata": {}}, {"deleted_at": "2026-12-25T00:00:00Z"}])
def test_any_other_extra_word_is_still_refused(extra):
    with pytest.raises(ValidationError):
        UpdateMessageRequest(blocks=BLOCKS, **WORDS, **extra)


def test_the_one_way_rule_still_holds_with_the_words_on_the_body():
    for kw in ({}, {"blocks": []}, {"values": {"title": "t"}}, {"blocks": BLOCKS, "preset": "progress_report"}):
        with pytest.raises(ValidationError):
            UpdateMessageRequest(**WORDS, **kw)


# ── the real road (real Postgres · real HTTP routes — runs where `PARITY_TEST_DATABASE_URL` / `ALEMBIC_DATABASE_URL` is set, as the 5066 tests) ──
from tests.test_4846_ac14_room_reads_realdb import _as  # noqa: E402
from tests.test_4846_org_chat_rooms_realdb import (  # noqa: E402,F401 — fixtures used by name
    _REAL_DB_URL,
    _dispose_global_engine_after_test,
    _world,
)

@pytest.fixture
def anyio_backend():
    return "asyncio"


def _data(r):
    body = r.json()
    return body.get("data") or body


async def _patch(Session, w, caller, mid, body):
    return await _as(Session, w, caller, "PATCH", f"/api/v2/conversations/{w.r_human}/messages/{mid}", {**body, **WORDS})


@pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요")
@pytest.mark.anyio
async def test_the_sending_agent_updates_its_card_with_the_body_the_mcp_client_sends():
    engine, Session, w = await _world()
    try:
        sent = await _as(Session, w, "agent_participant", "POST", f"/api/v2/conversations/{w.r_human}/messages", {"content": "", "mentioned_ids": [], "blocks": BLOCKS})
        mid = _data(sent)["id"]
        r = await _patch(Session, w, "agent_participant", mid, {"blocks": [{"type": "text", "text": "two"}]})
        assert r.status_code == 200, (r.status_code, r.text)
        body = _data(r)
        assert body["blocks"] == [{"type": "text", "text": "two"}] and body["updated"]["n"] == 1  # (the room shows «updated»)
        listed = await _as(Session, w, "participant", "GET", f"/api/v2/conversations/{w.r_human}/messages")
        row = [m for m in (listed.json().get("data") or listed.json()) if m["id"] == mid][0]
        assert row["blocks"] == [{"type": "text", "text": "two"}] and row["updated"]["n"] == 1
    finally:
        await engine.dispose()


@pytest.mark.skipif(not _REAL_DB_URL, reason="real Postgres 필요")
@pytest.mark.anyio
async def test_with_the_words_on_the_body_another_sender_a_deleted_card_and_a_message_without_blocks_are_still_refused():
    engine, Session, w = await _world()
    try:
        mid = _data(await _as(Session, w, "agent_participant", "POST", f"/api/v2/conversations/{w.r_human}/messages", {"content": "", "mentioned_ids": [], "blocks": BLOCKS}))["id"]
        for caller in ("participant", "member_outside", "lost_project", "agent_plain", "agent_project_admin", "org_owner"):
            r = await _patch(Session, w, caller, mid, {"blocks": [{"type": "text", "text": "x"}]})
            assert r.status_code == 403, (caller, r.status_code, r.text)
        assert (await _patch(Session, w, "agent_participant", uuid.uuid4(), {"blocks": BLOCKS})).status_code == 404
        plain = _data(await _as(Session, w, "agent_participant", "POST", f"/api/v2/conversations/{w.r_human}/messages", {"content": "plain", "mentioned_ids": []}))["id"]
        r = await _patch(Session, w, "agent_participant", plain, {"blocks": BLOCKS})
        assert r.status_code == 422 and "no blocks" in r.text, r.text
        gone = _data(await _as(Session, w, "agent_participant", "POST", f"/api/v2/conversations/{w.r_human}/messages", {"content": "", "mentioned_ids": [], "blocks": BLOCKS}))["id"]
        assert (await _as(Session, w, "agent_participant", "DELETE", f"/api/v2/conversations/{w.r_human}/messages/{gone}")).status_code == 200
        assert (await _patch(Session, w, "agent_participant", gone, {"blocks": BLOCKS})).status_code == 404
        # the words never reach the stored message (nor an extra word of another kind)
        bad = await _patch(Session, w, "agent_participant", mid, {"blocks": BLOCKS, "content": "other words"})
        assert bad.status_code == 422, bad.text
    finally:
        await engine.dispose()


# ── the road, not the one tool: every write the MCP tools make takes the client's words (found live 12-25: `sprintable_watch` had the same 422) ──
def test_the_watch_body_takes_the_words_too_and_refuses_any_other_extra_word():
    from app.services.agent_watches import WatchCreate

    ok = WatchCreate(condition="github.pr_merged", target={"repo": "a/b", "number": 1}, **WORDS)
    assert ok.model_dump() == {"condition": "github.pr_merged", "target": {"repo": "a/b", "number": 1}, "expires_in_hours": None}
    with pytest.raises(ValidationError):
        WatchCreate(condition="github.pr_merged", target={}, sender_id=WORDS["created_by"])


def _mcp_write_paths() -> list[tuple[str, str, str]]:
    """(file, method, path) of every MCP write whose path is a literal: `client.post / post_full / put / patch("<path>", …)`, `client.request("POST|PUT|PATCH", "<path>", …)` (the retro tools) and `upload_attachments("<path>", …)` (a POST of every
    attachment). Not seen: a path held in a variable and a call built from several pieces — the first test above reads the client's own lines, so a new KIND of write has to be added here on purpose."""
    root = CLIENT.parent
    verbs = re.compile(r"client\.(post_full|post|put|patch)\(\s*f?[\"']([^\"']+)[\"']")
    generic = re.compile(r"client\.request\(\s*[\"'](POST|PUT|PATCH)[\"']\s*,\s*f?[\"']([^\"']+)[\"']")
    upload = re.compile(r"upload_attachments\(\s*f?[\"']([^\"']+)[\"']")
    out: list[tuple[str, str, str]] = []
    for f in sorted(root.rglob("*.py")):
        text, rel = f.read_text(encoding="utf-8"), f.relative_to(root).as_posix()
        out += [(rel, m.group(1).upper().replace("_FULL", ""), m.group(2)) for m in verbs.finditer(text)]
        out += [(rel, m.group(1), m.group(2)) for m in generic.finditer(text)]
        out += [(rel, "POST", m.group(1)) for m in upload.finditer(text)]
    return out


def _norm(path: str) -> str:
    return re.sub(r"\{[^}]+\}", "{}", path).split("?", 1)[0].rstrip("/")


def test_no_write_of_an_mcp_tool_lands_on_a_body_that_refuses_the_clients_context_words():
    """Red when a new MCP write tool (or a new body model) meets the client's injected words on a body with `extra="forbid"` that does not declare them — the 422 that took `update_chat_message` (5241), `show_in_chat` (5034) and `watch` (5241) down."""
    from fastapi.routing import APIRoute
    from pydantic import BaseModel

    from app.main import app

    bodies: dict[tuple[str, str], tuple[str, set[str], object]] = {}
    for r in app.routes:
        if not isinstance(r, APIRoute) or r.body_field is None:
            continue
        ann = r.body_field.field_info.annotation
        if isinstance(ann, type) and issubclass(ann, BaseModel):
            for m in r.methods & {"POST", "PUT", "PATCH"}:
                bodies[(m, _norm(r.path))] = (ann.__name__, set(ann.model_fields), ann.model_config.get("extra"))
    paths = _mcp_write_paths()
    # each KIND of write the scan reads must be seen on its own (a count alone passes while one regex is broken): `client.post / patch` · `client.request("…", …)` · `upload_attachments(…)`
    pins = (
        ("tools/chat.py", "PATCH", "/api/v2/conversations/{args.conversation_id}/messages/{args.message_id}"),
        ("tools/retro.py", "POST", "/api/v2/retros/{args.session_id}/actions"),
        ("tools/retro.py", "PATCH", "/api/v2/retros/{args.session_id}/phase"),
        ("tools/retro.py", "POST", "/api/v2/retros/{args.session_id}/items"),
        ("tools/stories.py", "POST", "/api/v2/stories/{args.story_id}/attachments"),
        ("tools/docs.py", "POST", "/api/v2/docs/{args.doc_id}/attachments"),
        ("tools/chat.py", "POST", "/api/v2/conversations/{args.conversation_id}/attachments"),
    )
    for kind in pins:
        assert kind in paths, kind
    assert len(paths) > 70
    seen = [(f, m, p) for f, m, p in paths if (m, _norm(p)) in bodies]
    assert len(seen) > 30  # (…and most of those paths are found among the routes)
    for kind in pins:
        assert kind in seen, kind  # (every pinned write resolves to a real route with a body model — a renamed route must not drop it from the check silently)
    refused = [(f, m, p, bodies[(m, _norm(p))][0]) for f, m, p in seen if bodies[(m, _norm(p))][2] == "forbid" and not _client_context_words() <= bodies[(m, _norm(p))][1]]
    assert refused == [], f"these MCP writes meet a body that refuses the client's project_id / org_id / created_by: {refused}"
