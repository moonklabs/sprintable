"""story 5216 (S4a) — what a request of a GATEWAY session is allowed to be, read from the database every time it comes.

A gateway session (token type `gateway`, `core/security.create_gateway_session_token`) says only «this account · this binding · made at this generation». Everything else is read here, by every request, and
nothing of it is kept (no cache, not even for the request's own second read of it):
  · the binding is still `confirmed`, its generation is the token's, host · pin · key are the token's, it names the token's account;
  · the person still has a LIVE seat in the binding's organization, and the account is active;
  · the project (when the binding has one) still lets the person in (`get_project_role`: a grant, or the organization's owner/admin floor);
  · the role is `min(organization role · project role · the binding's max_role)` — a demotion anywhere reaches the very next request, with the generation untouched (PO 12-18: the generation is the binding's own life).
    (With the project's own resolver the project term never lowers the result below the organization's: `get_project_role` is the grant or the organization's owner/admin floor, and a plain member's grant is at most
    the member's own rank — so what the project line changes is whether the person is in at all, `scope_forbidden`; the term is kept in the `min()` so a project role that CAN be lower is read the day it exists.)
The request must also come the way the gateway's upstream sends it (`check_upstream_headers`): the one `Origin`, `Sec-Fetch-Site: same-origin`, and a mode and a destination from the short lists of design §4.3 —
nothing else is let in; a missing header is a refusal.

Two refusals only, both words and no detail of why: `gateway_session_ended` (401 — the session is over: the binding, the seat, the account or the token's own facts) and `scope_forbidden` (403 — the binding lives,
the person lost the project). `bad_upstream_headers` (403) for the headers.
"""
from __future__ import annotations

import uuid
from dataclasses import dataclass

from sqlalchemy import and_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.gateway_binding import GatewayBinding
from app.models.project import OrgMember
from app.models.user import User

RANK = {"member": 1, "admin": 2, "owner": 3}      # the roles of `org_members` (its CHECK) and of the binding: a role this does not know is not a role — the session ends
ALLOWED_SEC_FETCH_MODES = ("cors", "same-origin")
NAVIGATE_METHODS = ("GET", "HEAD")                                          # a document navigation is a screen read: never a change
ALLOWED_SEC_FETCH_DESTS = ("empty", "document", "script", "style", "image", "font")

ENDED = "gateway_session_ended"
SCOPE = "scope_forbidden"
HEADERS = "bad_upstream_headers"


class GatewaySessionRefused(Exception):
    def __init__(self, word: str, status_code: int) -> None:
        super().__init__(word)
        self.word, self.status_code = word, status_code


@dataclass(frozen=True)
class GatewayLine:
    """what this request may be, as of the moment it was read"""
    binding_id: uuid.UUID
    generation: int
    host_id: str
    pin_id: str
    org_id: uuid.UUID
    account_user_id: uuid.UUID
    project_id: uuid.UUID | None
    role: str


def check_upstream_headers(headers, method: str, origin: str) -> None:
    """design §4.3: the CSRF defence this server does not have is an EXACT value, for a gateway session only. `origin` empty (not configured) = nothing is let in."""
    if not origin:
        raise GatewaySessionRefused(HEADERS, 403)
    # each header exactly once: a second `Origin` (or any of them) is a refusal, not «the first one wins»
    one = {name: (headers.getlist(name) if hasattr(headers, "getlist") else [headers[name]] if name in headers else []) for name in ("origin", "sec-fetch-site", "sec-fetch-mode", "sec-fetch-dest")}
    if any(len(v) != 1 for v in one.values()):
        raise GatewaySessionRefused(HEADERS, 403)
    if one["origin"][0] != origin or one["sec-fetch-site"][0] != "same-origin":
        raise GatewaySessionRefused(HEADERS, 403)
    mode, dest = one["sec-fetch-mode"][0], one["sec-fetch-dest"][0]
    if mode == "navigate":
        if method.upper() not in NAVIGATE_METHODS:
            raise GatewaySessionRefused(HEADERS, 403)
    elif mode not in ALLOWED_SEC_FETCH_MODES:
        raise GatewaySessionRefused(HEADERS, 403)
    if dest not in ALLOWED_SEC_FETCH_DESTS:
        raise GatewaySessionRefused(HEADERS, 403)


async def read_line(db: AsyncSession, claims: dict, *, lock_binding: bool = False) -> GatewayLine:
    """the current line for the token's claims — or `GatewaySessionRefused`. Every call asks the database. `lock_binding`: the binding's row is read `FOR SHARE` (the commit-time check, S5) — a revoke
    (`UPDATE` of that row) then waits for this transaction's end, so it is either seen here or happens after this commit, never in between."""
    gw = claims["gw"]
    try:
        binding_id, account = uuid.UUID(str(gw["binding_id"])), uuid.UUID(str(claims["sub"]))
    except ValueError:
        raise GatewaySessionRefused(ENDED, 401) from None
    q = (
        select(
            GatewayBinding.state, GatewayBinding.generation, GatewayBinding.host_id, GatewayBinding.pin_id, GatewayBinding.app_key_hash, GatewayBinding.account_user_id,
            GatewayBinding.org_id, GatewayBinding.project_id, GatewayBinding.max_role, OrgMember.role, User.is_active,
        )
        .select_from(GatewayBinding)
        .outerjoin(OrgMember, and_(OrgMember.org_id == GatewayBinding.org_id, OrgMember.user_id == GatewayBinding.account_user_id, OrgMember.deleted_at.is_(None)))
        .outerjoin(User, User.id == GatewayBinding.account_user_id)
        .where(GatewayBinding.id == binding_id)
    )
    if lock_binding:
        q = q.with_for_update(read=True, of=GatewayBinding)
    row = (await db.execute(q)).first()
    if row is None:
        raise GatewaySessionRefused(ENDED, 401)
    state, generation, host_id, pin_id, key, bound_account, org_id, project_id, max_role, org_role, active = row
    if (state != "confirmed" or generation != gw["generation"] or (host_id, pin_id, key) != (gw["host_id"], gw["pin_id"], gw["app_key_hash"])
            or bound_account != account or org_role is None or not active or org_role not in RANK or max_role not in RANK):
        raise GatewaySessionRefused(ENDED, 401)
    roles = [org_role, max_role]
    if project_id is not None:
        from app.models.project import Project
        from app.services.project_auth import get_project_role

        # the project must be a LIVE project of the binding's organization (`get_project_role` reads grants, not the project: a soft-deleted project keeps its grant rows)
        live = (await db.execute(select(Project.id).where(Project.id == project_id, Project.org_id == org_id, Project.deleted_at.is_(None)))).scalar_one_or_none()
        if live is None:
            raise GatewaySessionRefused(SCOPE, 403)
        project_role = await get_project_role(db, account, project_id)
        if project_role is None:
            raise GatewaySessionRefused(SCOPE, 403)
        roles.append(project_role)
    return GatewayLine(binding_id, generation, host_id, pin_id, org_id, account, project_id, min(roles, key=lambda r: RANK[r]))


async def lock_line_rows(db: AsyncSession, *, org_id: uuid.UUID, account_user_id: uuid.UUID, project_id: uuid.UUID | None) -> None:
    """the rows `read_line` reads the rest of the line from — the account (`is_active`), its organization seat, the project, the account's grants on it — taken `FOR SHARE`: a person who removes the seat,
    lowers its role, deletes a grant or the project, deactivates the account (an `UPDATE` / `DELETE` of one of these rows) waits for this transaction's end, so that change is either seen by the read that
    follows or happens after this commit, never in between.
    LOCK ORDER: these rows FIRST, the binding's row LAST — the order every writer keeps (a member removal, an account deletion, a project deletion lock the seat / account / project and only then the binding
    rows of `revoke_bindings_of_*`; story 5216 S1). The other way round (binding first) is a deadlock pair with each of them."""
    await db.execute(text("SELECT id FROM users WHERE id = :u FOR SHARE"), {"u": account_user_id})      # `read_line` reads `users.is_active` too
    await db.execute(
        text("SELECT id FROM org_members WHERE org_id = :o AND user_id = :u AND deleted_at IS NULL ORDER BY id FOR SHARE"),
        {"o": org_id, "u": account_user_id},
    )
    if project_id is not None:
        await db.execute(text("SELECT id FROM projects WHERE id = :p FOR SHARE"), {"p": project_id})
        await db.execute(
            text(
                "SELECT id FROM project_access WHERE project_id = :p AND permission = 'granted' AND (member_id = :u OR org_member_id IN "
                "(SELECT id FROM org_members WHERE org_id = :o AND user_id = :u AND deleted_at IS NULL)) ORDER BY id FOR SHARE"
            ),
            {"p": project_id, "u": account_user_id, "o": org_id},
        )


async def recheck(db: AsyncSession, auth, *, at_commit: bool = False) -> GatewayLine:
    """story 5216 (S5) — the line of a request or a stream that is ALREADY running, read again: the same current-row reads as at its start (`read_line`), and the answer must still be the line it started with
    (the binding, its generation, the organization and the project it was bound to). A refusal is the one of any request (`gateway_session_ended` · `scope_forbidden`).
    `at_commit` (a write, just before its commit): the rows the line is read from are locked `FOR SHARE` (`lock_line_rows` — those first, the binding's row last: the writers' lock order) and the line is read under those locks, and the role must not be LOWER than the request started with — a write that began as an admin's and meets a member's line is
    not committed (`scope_forbidden`). A stream (`at_commit` false) lives on a lowered role: what it reads is no more than a member's."""
    claims = getattr(auth, "token_claims", None)
    if not claims:
        raise GatewaySessionRefused(ENDED, 401)      # a session that cannot say what it is has nothing to be read against
    if at_commit:
        try:
            account = uuid.UUID(str(claims["sub"]))
            org_id = uuid.UUID(str(auth.org_id))
        except (ValueError, KeyError):
            raise GatewaySessionRefused(ENDED, 401) from None
        # the rows the line is read from FIRST (what the request began with names them), the binding's row last: the read below then sees what cannot change before this transaction ends
        await lock_line_rows(db, org_id=org_id, account_user_id=account, project_id=auth.project_id)
    line = await read_line(db, claims, lock_binding=at_commit)
    if (line.binding_id, line.generation, str(line.org_id), line.project_id) != (auth.binding_id, auth.generation, str(auth.org_id), auth.project_id):
        raise GatewaySessionRefused(ENDED, 401)
    if at_commit and RANK[line.role] < RANK[auth.role]:
        raise GatewaySessionRefused(SCOPE, 403)
    return line
