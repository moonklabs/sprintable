"""Load-test seeder: ONE org (plan='pro') + one project + N org-level agents, each with its own api_key, and H people (admins of the org) each with a signed-in session.

`seed_loadtest_identities.py` makes one org per identity, which hides org-level contention (the AU metering
org advisory lock, per-member pg_notify fan-out, one org's streams all woken by one org event). This seeder
puts every agent in the same org so a swarm test sees that contention.

Uses the same service paths as seed_loadtest_identities.py (no raw INSERT into the team_members view).

Prints one-line JSON between markers:
    LOADTEST_CREDS_JSON_START
    {"org_id": "...", "project_id": "...", "agents": [{"api_key": "sk_live_...", "agent_id": "..."}, ...],
     "owner_member_id": "<org_members.id of the agents' creator — a room with people in it must include them>",
     "humans": [{"email": "...", "member_id": "<org_members.id>", "access_token": "<JWT, the web app's sp_at cookie>"}, ...]}
    LOADTEST_CREDS_JSON_END

A person's access token is minted the way a password sign-in mints it (`_sign_in_session_context` + `create_tokens`, valid 60 min): signing in 100 people
through POST /api/v2/auth/token would hit its per-address limit (20/minute). The web app reads it from the `sp_at` cookie.

Run (inside the backend image, /app):
    python -m scripts.jobs.seed_loadtest_org_agents 120 [humans]
"""
from __future__ import annotations

import asyncio
import json
import secrets
import sys
import time

from scripts.jobs._db_env import resolve_database_url

_db_url_summary = resolve_database_url()  # must run before app.core.database import (engine is built at import)

from app.core.database import async_session_factory  # noqa: E402
from app.core.security import create_tokens, hash_password  # noqa: E402
from app.models.organization import Organization  # noqa: E402
from app.models.project import OrgMember  # noqa: E402
from app.models.user import User  # noqa: E402
from app.repositories.project import ProjectRepository  # noqa: E402
from app.services.agent_anchor_sync import ensure_human_member  # noqa: E402
from app.services.org_agent import create_org_level_agent  # noqa: E402


async def main() -> int:
    if _db_url_summary is None:
        print("[FAIL] DATABASE_URL and ALEMBIC_URL are both unset", file=sys.stderr)
        return 2
    n = int(sys.argv[1]) if len(sys.argv) > 1 else 20
    h = int(sys.argv[2]) if len(sys.argv) > 2 else 0
    run_id = secrets.token_hex(4)
    print(f"[seed] run_id={run_id} n={n} humans={h}", file=sys.stderr)

    async with async_session_factory() as session:
        async with session.begin():
            org = Organization(name=f"Swarm {run_id}", slug=f"swarm-{run_id}", plan="pro")
            session.add(org)
            await session.flush()
            user = User(
                email=f"swarm+{run_id}@loadtest.local",
                hashed_password=hash_password(secrets.token_urlsafe(16)),
                is_active=True,
                email_verified=True,
            )
            session.add(user)
            await session.flush()
            om = OrgMember(org_id=org.id, user_id=user.id, role="owner")
            session.add(om)
            await session.flush()
            await ensure_human_member(session, om.id)
            project = await ProjectRepository(session, org.id).create(
                name=f"Swarm {run_id}", description=None, slug=f"swarm-proj-{run_id}"
            )
            org_id, project_id, user_id, owner_member_id = org.id, project.id, user.id, om.id

    agents: list[dict[str, str]] = []
    for i in range(n):
        async with async_session_factory() as session:
            async with session.begin():
                member, key = await create_org_level_agent(
                    session,
                    org_id=org_id,
                    created_by=user_id,
                    name=f"swarm-{run_id}-{i}",
                    project_ids=[project_id],
                )
                agents.append({"api_key": key or "", "agent_id": str(member.id)})

    from app.routers.auth import _sign_in_session_context

    humans: list[dict[str, str]] = []
    for i in range(h):
        async with async_session_factory() as session:
            async with session.begin():
                person = User(
                    email=f"swarm+{run_id}-h{i}@loadtest.local",
                    hashed_password=hash_password(secrets.token_urlsafe(16)),
                    is_active=True,
                    email_verified=True,
                    last_org_id=org_id,
                )
                session.add(person)
                await session.flush()
                pom = OrgMember(org_id=org_id, user_id=person.id, role="admin")
                session.add(pom)
                await session.flush()
                await ensure_human_member(session, pom.id)
                md = await _sign_in_session_context(person, session)
                token = create_tokens(str(person.id), email=person.email, app_metadata=md, session_started_at=int(time.time()))["access_token"]
                humans.append({"email": person.email, "member_id": str(pom.id), "access_token": token})

    print("LOADTEST_CREDS_JSON_START")
    print(json.dumps({"org_id": str(org_id), "project_id": str(project_id), "owner_member_id": str(owner_member_id), "agents": agents, "humans": humans}))
    print("LOADTEST_CREDS_JSON_END")
    print(f"[done] {len(agents)}/{n} agents, {len(humans)}/{h} people in org {org_id}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
