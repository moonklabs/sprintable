"""Load-test seeder for "every person brings their own agents": P people, each with K agents they created, in one of two layouts.

- `one-org`: one org (plan='pro') and one project; every person is a member and creates K org-level agents. What is org-wide (presence
  frames, the member list of P + P*K, org advisory locks) is shared by everyone.
- `org-each`: P orgs, each with its own project, one person (the owner) and that person's K agents. Only the process is shared.

The people's access tokens are minted the way a password sign-in mints them (`_sign_in_session_context`), but valid for --hours (default 4)
instead of 60 minutes, so a run longer than an hour does not turn into 401s halfway.

Prints one-line JSON between markers. `groups` is the new shape; `humans`, `agents`, `org_id`, `project_id`, `owner_member_id` repeat the
first group's org in the shape of seed_loadtest_org_agents.py so the older tools (browser_probe.py --token, human_tabs.py) read it as is:
    LOADTEST_CREDS_JSON_START
    {"layout": "one-org", "groups": [{"org_id", "project_id", "person": {"email", "member_id", "access_token"},
                                      "agents": [{"api_key", "agent_id"}, ...]}, ...],
     "probe": {"api_key", "agent_id", "org_id", "project_id"}, "humans": [...], "agents": [...], ...}
    LOADTEST_CREDS_JSON_END

Run (inside the backend image, /app):
    python -m scripts.jobs.seed_loadtest_people_agents 100 20 one-org [--hours 4]
"""
from __future__ import annotations

import argparse
import asyncio
import json
import secrets
import sys
import time
import uuid
from datetime import timedelta

from scripts.jobs._db_env import resolve_database_url

_db_url_summary = resolve_database_url()  # must run before app.core.database import (engine is built at import)

from app.core.database import async_session_factory  # noqa: E402
from app.core.security import create_access_token, hash_password  # noqa: E402
from app.models.organization import Organization  # noqa: E402
from app.models.project import OrgMember  # noqa: E402
from app.models.user import User  # noqa: E402
from app.repositories.project import ProjectRepository  # noqa: E402
from app.services.agent_anchor_sync import ensure_human_member  # noqa: E402
from app.services.org_agent import create_org_level_agent  # noqa: E402

_PASSWORD_HASH = hash_password(secrets.token_urlsafe(16))  # nobody signs in with it; hashing once keeps 100 people from costing 100 bcrypts


async def _org(run_id: str, tag: str) -> tuple[uuid.UUID, uuid.UUID]:
    async with async_session_factory() as session:
        async with session.begin():
            org = Organization(name=f"Fleet {run_id} {tag}", slug=f"fleet-{run_id}-{tag}", plan="pro")
            session.add(org)
            await session.flush()
            project = await ProjectRepository(session, org.id).create(name=f"Fleet {run_id} {tag}", description=None, slug=f"fleet-proj-{run_id}-{tag}")
            return org.id, project.id


async def _person(run_id: str, i: int, org_id: uuid.UUID, role: str, hours: float) -> tuple[dict, uuid.UUID]:
    from app.routers.auth import _sign_in_session_context

    async with async_session_factory() as session:
        async with session.begin():
            user = User(email=f"fleet+{run_id}-p{i}@loadtest.local", hashed_password=_PASSWORD_HASH, is_active=True, email_verified=True, last_org_id=org_id)
            session.add(user)
            await session.flush()
            om = OrgMember(org_id=org_id, user_id=user.id, role=role)
            session.add(om)
            await session.flush()
            await ensure_human_member(session, om.id)
            md = await _sign_in_session_context(user, session)
            token = create_access_token(str(user.id), user.email, md, expires_delta=timedelta(hours=hours), session_started_at=int(time.time()))
            return {"email": user.email, "member_id": str(om.id), "access_token": token}, user.id


async def _agent(run_id: str, name: str, org_id: uuid.UUID, project_id: uuid.UUID, created_by: uuid.UUID) -> dict:
    async with async_session_factory() as session:
        async with session.begin():
            member, key = await create_org_level_agent(session, org_id=org_id, created_by=created_by, name=f"fleet-{run_id}-{name}", project_ids=[project_id])
            return {"api_key": key or "", "agent_id": str(member.id)}


async def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("people", type=int)
    p.add_argument("per_person", type=int)
    p.add_argument("layout", choices=["one-org", "org-each"])
    p.add_argument("--hours", type=float, default=4, help="how long the people's access tokens stay valid")
    a = p.parse_args()
    if _db_url_summary is None:
        print("[FAIL] DATABASE_URL and ALEMBIC_URL are both unset", file=sys.stderr)
        return 2
    run_id = secrets.token_hex(4)
    t0 = time.perf_counter()
    print(f"[seed] run_id={run_id} people={a.people} per_person={a.per_person} layout={a.layout}", file=sys.stderr)

    shared = await _org(run_id, "shared") if a.layout == "one-org" else None
    groups: list[dict] = []
    for i in range(a.people):
        org_id, project_id = shared or await _org(run_id, f"p{i}")
        person, user_id = await _person(run_id, i, org_id, "admin" if shared else "owner", a.hours)
        if i == 0:
            first_user_id = user_id
        agents = [await _agent(run_id, f"p{i}-a{j}", org_id, project_id, user_id) for j in range(a.per_person)]
        groups.append({"org_id": str(org_id), "project_id": str(project_id), "person": person, "agents": agents})
        if (i + 1) % 10 == 0:
            print(f"[seed] {i + 1}/{a.people} people ({time.perf_counter() - t0:.0f}s)", file=sys.stderr)

    g0 = groups[0]
    # the probe agent: made by the first person, in the first org, in no room
    probe = await _agent(run_id, "probe", uuid.UUID(g0["org_id"]), uuid.UUID(g0["project_id"]), first_user_id)
    probe |= {"org_id": g0["org_id"], "project_id": g0["project_id"]}

    same_org = [g for g in groups if g["org_id"] == g0["org_id"]]
    out = {
        "layout": a.layout, "groups": groups, "probe": probe,
        "org_id": g0["org_id"], "project_id": g0["project_id"], "owner_member_id": g0["person"]["member_id"],
        "humans": [g["person"] for g in groups],
        "agents": [probe] + [ag for g in same_org for ag in g["agents"]],
    }
    print("LOADTEST_CREDS_JSON_START")
    print(json.dumps(out))
    print("LOADTEST_CREDS_JSON_END")
    print(f"[done] {sum(len(g['agents']) for g in groups)} agents, {len(groups)} people, layout {a.layout}, {time.perf_counter() - t0:.0f}s", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
