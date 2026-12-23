"""story 5216 (S4b) — what a GATEWAY session may reach, judged by the SERVER (the allow table's `resource_scope_check` cells, line by line).

A gateway session is one person on a second computer, bound to ONE organization and (optionally) ONE project (`GatewayAuth.org_id` · `.project_id`, read fresh each request by
`gateway_session.read_line`). The gateway's own refusals are a first line, never the only one: a route a gateway session may call asks THIS module, so a request that slips past
the gateway (or a gateway with a bug) still meets the bound scope here. Nothing in this module trusts anything the request carries about its scope — the organization and the project
come from the session, a header or a query value can only AGREE with them.

  · `organization_for`   — the organization of the request is the session's; an `X-Org-Id` that names another one is refused (403 `scope_forbidden`), never followed.
  · `list_filter`        — the room list: the agents' view is refused. With a bound project the filter IS that project (an absent one is filled in, another one or `none` refused); a binding of the whole organization keeps
                           the filter it asked for (`none` included).
  · `room_in_scope`      — a room the path names: it must be a room of the bound organization AND of the bound project; anything else answers the one 404 of a room that is not there
                           (a room of another project is not told apart from no room).
  · `work_item_in_scope` — the story / doc a message is tagged with must be one of the bound project.
  · `refuse_server_command` — a gateway session's message is never a SERVER COMMAND (`/done` · `/priority` · `/assign`): those change a story as the sender, by an id the text names, so a command
                           naming another project's story would walk round the project bound here (the story writes of the allow table ask `gateway_scope` for each story; a command would not).
  · `links_in_scope`     — what the TEXT of a message points at is written as references (a backlink on the thing): an `entity:` token must name a story or doc of the bound project, and a GitHub PR
                           address must lead only to stories of it (a link would put this message on another project's thing).
  · `mentions_in_room`   — `mentioned_ids` of a gateway session's message are people / agents ALREADY in the room (a mention would seat an organization member of another project into this room).
  · `thread_in_room`     — a reply's `thread_id` is a live message of THIS room (a deleted root still carries the metadata that triggers deliveries).
  · `refuse_activation_fields` — `audience` · `message_kind` · `expects_response` (a declared answerer may be an agent of another project) are refused.
  · `files_in_room`      — (story 5232; 5215 as `pictures_in_room`) a gateway session's message carries only files THIS server stored in THIS room's own folder (`paired_file`): any other file, address or
                           room is refused. What the message says of a file's size is the server's word (what is stored), not the caller's.
  · `require_client_nonce` — a gateway session's message carries a `client_nonce` (a retry through a second computer must not make a second message).
  · `install_commit_guard` — (S5) every COMMIT of a gateway session's write asks the line again, in the same transaction: the same current-row reads as at the start, the binding's row locked `FOR SHARE`,
                           and a line that is no longer the one the write began with (ended · lost the project · a LOWER role) is rolled back (`gateway_session.recheck(at_commit=True)`).

A person's own session (and an agent key) passes every function here untouched: they are about gateway sessions only.
"""
from __future__ import annotations

import uuid

from fastapi import HTTPException, status

SCOPE_FORBIDDEN = "scope_forbidden"
CLIENT_NONCE_REQUIRED = "client_nonce_required"
_ROOM_GONE = "Conversation not found"


def gateway_of(auth):
    """the `GatewayAuth` of the request, or None for anything else (a person · a key)."""
    from app.dependencies.auth import GatewayAuth

    return auth if isinstance(auth, GatewayAuth) else None


def _forbid() -> HTTPException:
    return HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=SCOPE_FORBIDDEN)


def organization_for(auth, x_org_id: str | None) -> uuid.UUID | None:
    """the bound organization for a gateway session (None for anything else — the caller goes on with its own resolution). An `X-Org-Id` is accepted only when it IS the bound one."""
    gw = gateway_of(auth)
    if gw is None:
        return None
    bound = uuid.UUID(str(gw.org_id))
    if x_org_id:
        try:
            named = uuid.UUID(str(x_org_id))
        except ValueError:
            raise _forbid()
        if named != bound:
            raise _forbid()
    return bound


def list_filter(auth, project_id: str | None, include_agent_conversations: bool) -> tuple[str | None, bool]:
    """GET /conversations: `(project_id, include_agent_conversations)` the handler goes on with. A person's own session: unchanged. A gateway session: the agents' view is refused;
    with a bound project the filter IS that project (absent → filled in; any other value, `none` included, refused); an organization-wide binding keeps its own filter."""
    gw = gateway_of(auth)
    if gw is None:
        return project_id, include_agent_conversations
    if include_agent_conversations:
        raise _forbid()
    if gw.project_id is None:
        return project_id, False
    bound = str(gw.project_id)
    if project_id is None:
        return bound, False
    if project_id.strip().lower() != bound:
        raise _forbid()
    return bound, False


async def room_in_scope(db, auth, conversation_id: uuid.UUID, org_id: uuid.UUID) -> None:
    """a room named by the path: for a gateway session it must be a room of the bound organization and, when a project is bound, of that project — else the 404 of a room that is not there."""
    gw = gateway_of(auth)
    if gw is None:
        return
    from app.services.conversation_auth import conversation_project

    exists, room_project = await conversation_project(db, conversation_id, org_id)
    if not exists or (gw.project_id is not None and room_project != gw.project_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=_ROOM_GONE)


async def work_item_in_scope(db, auth, org_id: uuid.UUID, work_item) -> None:
    """the `work_item` tag of a message: for a gateway session with a bound project it must name a story or a doc OF that project (the tag is stored and shown to the room — it must not point at
    another project's thing); any other kind of thing is refused. Without a bound project only the organization is judged."""
    gw = gateway_of(auth)
    if gw is None or work_item is None:
        return
    from sqlalchemy import select

    from app.models.doc import Doc
    from app.models.pm import Story

    model = {"story": Story, "doc": Doc}.get(str(work_item.type))
    if model is None:
        raise _forbid()
    cond = [model.id == work_item.id, model.org_id == org_id, model.deleted_at.is_(None)]
    if gw.project_id is not None:
        cond.append(model.project_id == gw.project_id)
    if (await db.execute(select(model.id).where(*cond))).first() is None:
        raise _forbid()


def project_query_in_scope(auth, project_id) -> None:
    """a `project_id` a gateway session names in a query: the bound project only (an organization-wide binding judges the organization only; the caller's own project access check follows as for a person)."""
    gw = gateway_of(auth)
    if gw is None or project_id is None or gw.project_id is None:
        return
    if uuid.UUID(str(project_id)) != uuid.UUID(str(gw.project_id)):
        raise _forbid()


def story_in_scope(auth, project_id, *, detail: str = "Story not found", deleted_at=None) -> None:
    """a story (or any project-owned thing) read by id: for a gateway session bound to a project it must be of that project (and not deleted), else the 404 of no such thing (a thing of another project is not told apart from none)."""
    gw = gateway_of(auth)
    if gw is None:
        return
    if deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=detail)
    if gw.project_id is None:
        return
    if project_id is None or uuid.UUID(str(project_id)) != uuid.UUID(str(gw.project_id)):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=detail)


def refuse_unscoped_task_list(auth, *, story_id, ids) -> None:
    """a gateway session lists the tasks of one story: without `story_id`, or with an `ids` batch, the list would be organization-wide — refused (403 `scope_forbidden`)."""
    if gateway_of(auth) is None:
        return
    if story_id is None or ids is not None:
        raise _forbid()


async def story_id_in_scope(db, auth, org_id: uuid.UUID, story_id, *, detail: str = "Story not found") -> None:
    """a story named by id (the tasks of a story, …): for a gateway session it must be a live story of the binding's organization and, when a project is bound, of that project — else the 404 of no such story."""
    gw = gateway_of(auth)
    if gw is None:
        return
    from sqlalchemy import select

    from app.models.pm import Story

    cond = [Story.id == story_id, Story.org_id == org_id, Story.deleted_at.is_(None)]
    if gw.project_id is not None:
        cond.append(Story.project_id == gw.project_id)
    if (await db.execute(select(Story.id).where(*cond))).first() is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=detail)


def bound_project_of(auth):
    """the project a gateway session is bound to (None for a person, an API key, or a whole-organization binding): what a read of OTHER things (links · backlinks) is narrowed to."""
    gw = gateway_of(auth)
    if gw is None or gw.project_id is None:
        return None
    return uuid.UUID(str(gw.project_id))


# the body fields of the story write lines a gateway session may send — the allow table's `body.allowed` + `body.scope_bound` (contracts/wp-gateway-allow-v1.json), kept here so the SERVER refuses the rest (the daemon
# refuses them first; the server is the single verifier and does not rely on that)
STORY_CREATE_FIELDS = frozenset({"title", "description", "acceptance_criteria", "priority", "story_points", "epic_id", "project_id", "org_id"})
STORY_PATCH_FIELDS = frozenset({"title", "description", "acceptance_criteria", "priority", "story_points", "expected_updated_at", "position"})


# the body fields of the doc write lines a gateway session may send — the allow table's `body.allowed` + `body.scope_bound` (contracts/wp-gateway-allow-v1.json); a drift test pins them to the table
DOC_CREATE_FIELDS = frozenset({"title", "slug", "content", "content_format", "icon", "tags", "parent_id", "project_id", "org_id"})
DOC_PATCH_FIELDS = frozenset({"title", "content", "icon", "tags", "expected_updated_at", "parent_id", "sort_order", "content_format"})
DOC_COMMENT_FIELDS = frozenset({"content"})


async def refuse_body_fields(auth, request, allowed: frozenset[str]) -> None:
    """a gateway session's write body carries only the fields the allow table lists: any other KEY the caller SENT is refused with 403 `scope_forbidden` — never silently dropped (the schema ignores keys it does not
    know, so the check reads the raw body keys, not the parsed model). A body that is not a JSON object is refused too. (A key sent twice is the daemon's to refuse: it is gone once the body is parsed.)"""
    if gateway_of(auth) is None:
        return
    if request is None:
        raise _forbid()
    import json

    def _no_duplicates(pairs):
        keys = [k for k, _v in pairs]
        if len(set(keys)) != len(keys):
            raise ValueError("a key sent twice")   # the parsers keep the LAST of a repeated key — what was checked and what is applied could differ: refused
        return dict(pairs)

    try:
        raw = json.loads((await request.body()) or b"null", object_pairs_hook=_no_duplicates)
    except ValueError:
        raise _forbid() from None
    if not isinstance(raw, dict) or (set(raw) - allowed):
        raise _forbid()


async def mentions_in_project(db, auth, org_id: uuid.UUID, project_id: uuid.UUID, mentioned_ids) -> None:
    """a comment's mention notifies the person mentioned (with the story's title and the comment): for a gateway session only people who hold the story's project NOW may be mentioned — asked the way a project
    channel asks it (`members_holding_channel_project`: team seat · grant · organization owner/admin · an agent placed on the project), not by one table."""
    if gateway_of(auth) is None or not mentioned_ids:
        return
    from app.services.conversation_auth import members_holding_channel_project
    from app.services.member_resolver import org_mention_ids

    ids = set(await org_mention_ids(list(mentioned_ids), org_id, db))
    if not ids:
        return
    holders = await members_holding_channel_project(db, is_project_channel=True, project_id=project_id, org_id=org_id, member_ids=ids)
    if holders != ids:
        raise _forbid()


def refuse_story_ids_batch(auth, ids) -> None:
    """an `ids` batch lists stories by id across projects: a gateway session does not take it (403 `scope_forbidden`)."""
    if gateway_of(auth) is not None and ids is not None:
        raise _forbid()


def list_project_for(auth, project_id):
    """the project a gateway session's list is of: the bound one when the binding has a project (a different one was refused by the dependency), else what the caller named (a whole-organization binding)."""
    gw = gateway_of(auth)
    if gw is None or gw.project_id is None:
        return project_id
    return uuid.UUID(str(gw.project_id))


def require_client_nonce(auth, client_nonce: str | None) -> None:
    gw = gateway_of(auth)
    if gw is not None and not client_nonce:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=CLIENT_NONCE_REQUIRED)


def refuse_server_command(auth, content: str | None) -> None:
    """a gateway session's message is not a server command (the catalog of `chat_command_catalog`): the command would act on a story by an id the text names, as the sender, outside the bound
    project — and the story writes of the allow table are not rows. Any other text, a `/word` the catalog does not know included, is an ordinary message."""
    if gateway_of(auth) is None or not content:
        return
    from app.services.chat_command_catalog import CATALOG
    from app.services.command_classifier import classify_command

    candidate = classify_command(content)
    if candidate is not None and candidate.name in CATALOG:
        raise _forbid()


async def links_in_scope(db, auth, org_id: uuid.UUID, content: str | None) -> None:
    """the `entity:` tokens and the GitHub PR addresses in a gateway session's text: only stories / docs of the bound project (of the organization when no project is bound) — anything else is refused."""
    gw = gateway_of(auth)
    if gw is None or not content:
        return
    from sqlalchemy import select

    from app.models.doc import Doc
    from app.models.pm import Story
    from app.services.mention_parser import extract_chat_entity_mentions
    from app.services.story_ref_promoter import linked_pr_url_story_ids

    async def _inside(model, ids) -> bool:
        ids = set(ids)
        if not ids:
            return True
        cond = [model.id.in_(ids), model.org_id == org_id, model.deleted_at.is_(None)]
        if gw.project_id is not None:
            cond.append(model.project_id == gw.project_id)
        return len((await db.execute(select(model.id).where(*cond))).all()) == len(ids)

    stories: set[uuid.UUID] = set()
    docs: set[uuid.UUID] = set()
    for kind, ident in extract_chat_entity_mentions(content):
        if kind == "story":
            stories.add(ident)
        elif kind == "doc":
            docs.add(ident)
        else:
            raise _forbid()
    stories |= set(await linked_pr_url_story_ids(db, org_id=org_id, content=content))
    if not await _inside(Story, stories) or not await _inside(Doc, docs):
        raise _forbid()


async def doc_content_in_scope(db, auth, org_id: uuid.UUID, content: str | None) -> None:
    """a doc's content becomes references in EVERY form the store reads (`doc_content_extracted_refs`: the HTML wiki link / page embed, the HTML `entity:` link, the markdown token): for a gateway
    session each target must be a live story / doc of the binding's organization and, when a project is bound, of that project — a target of any other kind, or outside, is refused."""
    gw = gateway_of(auth)
    if gw is None or not content:
        return
    from sqlalchemy import select

    from app.models.doc import Doc
    from app.models.pm import Story
    from app.services.mention_parser import doc_content_extracted_refs

    stories: set[uuid.UUID] = set()
    docs: set[uuid.UUID] = set()
    for kind, ident, _form, _how in doc_content_extracted_refs(content):
        if kind == "story":
            stories.add(ident)
        elif kind == "doc":
            docs.add(ident)
        else:
            raise _forbid()

    async def _inside(model, ids) -> bool:
        if not ids:
            return True
        cond = [model.id.in_(ids), model.org_id == org_id, model.deleted_at.is_(None)]
        if gw.project_id is not None:
            cond.append(model.project_id == gw.project_id)
        return len((await db.execute(select(model.id).where(*cond))).all()) == len(ids)

    if not await _inside(Story, stories) or not await _inside(Doc, docs):
        raise _forbid()


async def files_in_room(db, auth, conversation_id: uuid.UUID, org_id: uuid.UUID, attachments) -> None:
    """story 5232 (was `pictures_in_room`, 5215): the attachments of a gateway session's message — files that are in THIS room's own folder and really in the storage (how many is the message's own limit, the main computer's ten).
    Judged by the path (the shape the upload makes); the size is written from what is stored, the name and the kind from what the message says, made safe — whatever else the body said."""
    if gateway_of(auth) is None or not attachments:
        return
    from app.services import paired_file
    from app.services.asset_registry import DEFAULT_CONTAINER
    from app.services.conversation_auth import conversation_project
    from app.services.storage import get_storage_provider

    if len({a.url for a in attachments}) != len(attachments):   # (the count — ten — is the message's own limit, `_limit_attachments`, the main computer's)
        raise _forbid()
    _exists, project_id = await conversation_project(db, conversation_id, org_id)
    if not all(paired_file.is_room_file_path(a.url, org_id, project_id, conversation_id) for a in attachments):
        raise _forbid()
    storage = get_storage_provider()
    for a in attachments:
        size = await storage.head_object(DEFAULT_CONTAINER, a.url)
        if not size or size > paired_file.FILE_MAX_BYTES:
            raise _forbid()
        a.size, a.content_type, a.name, a.asset_id = size, paired_file.shown_type(a.content_type), paired_file.shown_name(a.name), None


async def mentions_in_room(db, auth, conversation_id: uuid.UUID, org_id: uuid.UUID, mentioned_ids) -> None:
    """a mention of someone who is not in the room SEATS them there (the message route admits a mentioned organization member): for a gateway session only those already in the room may be mentioned. An old alias id is read as the living member it stands for (the route's own rule), and an id that is no member of the organization is dropped by the route, so only the members that remain are judged."""
    gw = gateway_of(auth)
    if gw is None or not mentioned_ids:
        return
    from sqlalchemy import select

    from app.models.conversation import ConversationParticipant
    from app.services.member_resolver import org_mention_ids

    ids = set(await org_mention_ids(list(mentioned_ids), org_id, db))
    if not ids:
        return

    inside = set((await db.execute(select(ConversationParticipant.member_id).where(
        ConversationParticipant.conversation_id == conversation_id, ConversationParticipant.member_id.in_(ids)))).scalars().all())
    if inside != ids:
        raise _forbid()


async def thread_in_room(db, auth, conversation_id: uuid.UUID, thread_id) -> None:
    """a reply's root must be a live message of this room (the room route's own check answers for a missing one; a deleted one is a tombstone that still carries its metadata)."""
    if gateway_of(auth) is None or thread_id is None:
        return
    from sqlalchemy import select

    from app.models.conversation import ConversationMessage

    # the root row is LOCKED (no key update: the delete of it waits, and so do other replies, which bump its counters anyway) until this send ends, so it cannot be deleted between this read and the route's own
    live = (await db.execute(select(ConversationMessage.id).where(
        ConversationMessage.id == thread_id, ConversationMessage.conversation_id == conversation_id, ConversationMessage.deleted_at.is_(None)).with_for_update(key_share=True))).first()
    if live is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Message not found")


def refuse_activation_fields(auth, *, audience, message_kind, expects_response) -> None:
    """`audience` / `message_kind` / `expects_response` declare who must answer (activation of agents, org-wide filtered only): a gateway session's message does not carry them."""
    if gateway_of(auth) is not None and (audience or message_kind is not None or expects_response is not None):
        raise _forbid()


GUARD_KEY = "gateway_commit_guard"


def install_commit_guard(db, auth) -> None:
    """story 5216 (S5, PO 12-18 decision 2): a write of a gateway session is committed only while the line it began with is still there. `db.commit` of THIS request's session is replaced by one that, when the session has
    written anything, reads the line again first (`gateway_session.recheck(at_commit=True)` — the binding's row locked `FOR SHARE`, so a revoke either shows here or comes after this commit) and rolls back with the word of
    the refusal when it is not the same line (a lowered role included). Every commit goes through it — a handler's own `await db.commit()`, the early commit before the response headers, the teardown's — because it is the
    session's own method. Once per session; a person's session and a key are not touched."""
    gw = gateway_of(auth)
    if gw is None or db.info.get(GUARD_KEY):
        return
    from app.core.commit_before_response import session_wrote
    from app.services import gateway_session as gs

    commit = db.commit

    async def guarded_commit() -> None:
        if session_wrote(db):
            try:
                await gs.recheck(db, gw, at_commit=True)
            except gs.GatewaySessionRefused as r:
                await db.rollback()
                raise HTTPException(status_code=r.status_code, detail=r.word) from None
        await commit()

    db.commit = guarded_commit   # type: ignore[method-assign]
    db.info[GUARD_KEY] = True
