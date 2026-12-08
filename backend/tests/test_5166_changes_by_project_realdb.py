"""story 5166 (P3b) — the «바뀐 파일» read for a ROOM'S PROJECT: the ask may name the project (it must be one of THIS agent's and one the person can open), the command carries it as an id (no path), and the computer's
answer comes back as GROUPS — one per folder of the project: its kind, its last name, the project's agents working in it, its files — shaped by the same rules as a session's list (names cleaned and cut, a sensitive name hidden
again, counts only), at most eight groups. The old shape (a read of one session's folder) is untouched. Each test goes red without the line it names (mutants in the PR body).
"""
from __future__ import annotations

import uuid

import pytest

from tests.test_4424_desktop_setup_realdb import ORG, PROJ, _client, _sql, anyio_backend, world  # noqa: F401 — fixtures
from tests.test_4424_desktop_setup_realdb import OWNER, PLAIN, _addresses, _dispose_global_engine_after_test  # noqa: F401 — `_addresses` is autouse: the MCP and API addresses a device exchange needs
from tests.test_4529_desktop_relay_realdb import _device, _tok  # noqa: F401
from tests.test_4534_desktop_commands_realdb import _commands, _grant, _remote_control_on, _state  # noqa: F401
from tests.test_4951_desktop_changes_realdb import SESSION, _ask, _ask_ready, _file, _get, _put, _rows, _setup  # noqa: F401

pytestmark = pytest.mark.anyio

AGENT_A = str(uuid.UUID("d5166000-0000-0000-0000-00000000000a"))


async def _agent_is_on_project(agent: str, on: bool = True) -> None:
    """a computer's agent is made a member of PROJ by the setup already; `on=False` takes that profile away, `on=True` makes it sure"""
    await _sql(f"DELETE FROM agent_project_profiles WHERE member_id='{agent}' AND project_id='{PROJ}'")
    if on:
        await _sql(f"INSERT INTO agent_project_profiles (id,member_id,project_id) VALUES (gen_random_uuid(),'{agent}','{PROJ}')")


def _group(name, files, kind="worktree", agents=(), **extra):
    return {"kind": kind, "name": name, "agent_ids": list(agents), "files": list(files), **extra}


async def test_01_the_ask_may_name_the_project_it_is_the_agents_and_the_persons_and_the_command_carries_an_id_only(world):
    async with _client() as c:
        device, agent = await _setup(c, "d5166 mac a")
        sid = device["setup_id"]
        await _agent_is_on_project(agent)
        r = await _ask(c, agent, project_id=str(PROJ))
        assert r.status_code == 201, r.text
        assert [(k, p, st) for k, p, _by, _key, st in await _commands(sid)] == [("read_changes", {"session_key": SESSION, "project_id": str(PROJ)}, "queued")]  # an id — no folder, no path


async def test_02_a_project_nobody_knows_is_refused_and_an_id_that_is_no_uuid_is_a_422_and_nothing_is_queued(world):
    async with _client() as c:
        device, agent = await _setup(c, "d5166 mac b")
        sid = device["setup_id"]
        # (a) a project nobody knows
        r = await _ask(c, agent, project_id=str(uuid.uuid4()))
        assert (r.status_code, r.json()["error"]["code"]) == (403, "not_allowed_to_read_changes"), r.text
        # (b) not a UUID: the schema refuses
        assert (await _ask(c, agent, project_id="../x")).status_code == 422
        assert await _commands(sid) == []


async def test_02b_a_project_of_the_agent_that_the_person_cannot_open_is_refused_even_when_another_project_of_the_agent_lets_them_see_it(world, monkeypatch):
    """the person may open the agent through PROJ, the agent is also on PROJX — a project the person cannot open: asking for PROJX is refused (the owner role opens every project, so the access answer is made here)"""
    from app.services import project_auth

    projx = uuid.UUID("d5166000-0000-0000-0000-0000000000b1")
    async with _client() as c:
        device, agent = await _setup(c, "d5166 mac b2")
        sid = device["setup_id"]
        projy = uuid.UUID("d5166000-0000-0000-0000-0000000000b2")
        await _sql(
            f"INSERT INTO projects (id,org_id,name,slug,violation_level) VALUES ('{projx}','{ORG}','PX','d5166-px','warn'),('{projy}','{ORG}','PY','d5166-py','warn')",
            f"INSERT INTO agent_project_profiles (id,member_id,project_id) VALUES (gen_random_uuid(),'{agent}','{projx}')",
        )
        real = project_auth.has_project_access

        async def _not_projx(session, user_id, project_id, org_id=None):
            return False if project_id == projx else await real(session, user_id, project_id, org_id)

        try:
            monkeypatch.setattr(project_auth, "has_project_access", _not_projx)
            r = await _ask(c, agent, project_id=str(projx))
            assert (r.status_code, r.json()["error"]["code"]) == (403, "not_allowed_to_read_changes"), r.text
            assert await _commands(sid) == []
            # a project the person CAN open but the agent is not on: refused too (the agent's own projects only — the person's view of the agent through PROJ does not widen it)
            r = await _ask(c, agent, project_id=str(projy))
            assert (r.status_code, r.json()["error"]["code"]) == (403, "not_allowed_to_read_changes"), r.text
            assert await _commands(sid) == []
            assert (await _ask(c, agent, project_id=str(PROJ))).status_code == 201  # the project that is the agent's and the person's still goes
        finally:
            await _sql(f"DELETE FROM agent_project_profiles WHERE project_id='{projx}'", f"DELETE FROM projects WHERE id IN ('{projx}','{projy}')")


async def test_03_the_groups_are_shaped_like_a_list_names_cleaned_a_sensitive_name_hidden_again_a_sensitive_folder_name_hidden_and_the_total_is_every_groups(world):
    async with _client() as c:
        device, agent = await _setup(c, "d5166 mac c")
        sid = device["setup_id"]
        await _agent_is_on_project(agent)
        r = await _ask(c, agent, project_id=str(PROJ))
        cid = r.json()["command_id"]
        from tests.test_4951_desktop_changes_realdb import _delivered
        await _delivered(cid)
        body = {"files": [], "groups": [
            _group("mirko-5166", [_file("src/a.ts"), _file("cfg/.env.production", "added"), _file("notes.txt", "renamed", old_name=".env"), _file("docs/read‮me\u0007.txt", "added")], agents=[AGENT_A]),
            _group("sprintable", [_file("README.md")], kind="project"),
            _group(".env.d", [_file("x.ts")]),  # a folder whose last name is a secret's: its name is not shown
        ]}
        put = await _put(c, device, cid, body)
        assert (put.status_code, put.json()) == (200, {"files": 6}), put.text
        got = (await _get(c, agent, cid)).json()
        assert got["state"] == "done" and got["files"] == [] and got["more"] is False and got["total"] == 6
        g = got["groups"]
        assert [(x["kind"], x["name"], x["hidden"], x["agent_ids"], x["total"]) for x in g] == [
            ("worktree", "mirko-5166", False, [AGENT_A], 4), ("project", "sprintable", False, [], 1), ("worktree", None, True, [], 1),
        ]
        names = [(f["name"], f["hidden"]) for f in g[0]["files"]]
        assert names == [("src/a.ts", False), (None, True), (None, True), ("docs/readme.txt", False)]  # the secret is hidden whatever the computer sent, the renamed secret too, a control character is gone
        assert ".env" not in str(got)
        assert await _rows(sid) == []  # read once: the row is gone


async def test_04_a_group_list_is_cut_at_eight_groups_and_two_hundred_files_a_group_and_a_group_forbids_everything_it_does_not_name(world):
    async with _client() as c:
        device, agent = await _setup(c, "d5166 mac d")
        await _agent_is_on_project(agent)
        cid = (await _ask(c, agent, project_id=str(PROJ))).json()["command_id"]
        from tests.test_4951_desktop_changes_realdb import _delivered
        await _delivered(cid)
        nine = [_group(f"f{i}", [_file("a.ts")]) for i in range(9)]
        assert (await _put(c, device, cid, {"files": [], "groups": nine})).status_code == 422  # a ninth folder is refused, never silently kept
        for bad in ({"kind": "elsewhere"}, {"content": "x"}, {"path": "/Users/x"}):
            g = {**_group("f", [_file("a.ts")]), **bad}
            assert (await _put(c, device, cid, {"files": [], "groups": [g]})).status_code == 422, bad
        big = _group("big", [_file(f"f{i}.ts") for i in range(300)])
        assert (await _put(c, device, cid, {"files": [], "groups": [big]})).status_code == 200
        g = (await _get(c, agent, cid)).json()["groups"][0]
        assert len(g["files"]) == 200 and g["more"] is True and g["total"] == 300


async def test_05_a_read_that_asked_only_for_a_session_answers_in_the_old_shape_with_no_groups(world):
    async with _client() as c:
        device, agent = await _setup(c, "d5166 mac e")
        cid = await _ask_ready(c, device, agent)
        assert [(k, p) for k, p, _by, _key, _st in await _commands(device["setup_id"])] == [("read_changes", {"session_key": SESSION})]  # no `project_id: null` rides with a read of the session's folder
        assert (await _put(c, device, cid, {"files": [_file("a.ts")]})).status_code == 200
        got = (await _get(c, agent, cid)).json()
        assert got["groups"] is None and [f["name"] for f in got["files"]] == ["a.ts"] and got["total"] == 1


async def test_06_a_group_shows_its_last_folder_name_only_and_a_secret_directory_name_is_hidden_though_it_is_the_last_segment(world):
    async with _client() as c:
        device, agent = await _setup(c, "d5166 mac f")
        await _agent_is_on_project(agent)
        cid = (await _ask(c, agent, project_id=str(PROJ))).json()["command_id"]
        from tests.test_4951_desktop_changes_realdb import _delivered
        await _delivered(cid)
        body = {"files": [], "groups": [
            _group("/Users/alice/worktrees/feature-x", [_file("a.ts")]),
            _group("C:\\Users\\bob\\work\\repo", [_file("b.ts")]),
            _group("/home/me/.ssh", [_file("c.ts")]),
            _group(".aws", [_file("d.ts")]),
            _group("/home/me／.ssh", [_file("e.ts")]),  # a full-width slash is a slash: the last name is `.ssh`
        ]}
        assert (await _put(c, device, cid, body)).status_code == 200
        got = (await _get(c, agent, cid)).json()
        assert [(g["name"], g["hidden"]) for g in got["groups"]] == [("feature-x", False), ("repo", False), (None, True), (None, True), (None, True)]
        assert "alice" not in str(got) and "bob" not in str(got) and "/home" not in str(got) and ".ssh" not in str(got) and ".aws" not in str(got)


async def test_07_the_answer_follows_the_ask_a_project_read_answers_in_groups_alone_and_a_session_read_in_files_alone(world):
    async with _client() as c:
        device, agent = await _setup(c, "d5166 mac g")
        await _agent_is_on_project(agent)
        cid = (await _ask(c, agent, project_id=str(PROJ))).json()["command_id"]
        from tests.test_4951_desktop_changes_realdb import _delivered
        await _delivered(cid)
        for body in ({"files": [_file("a.ts")]}, {"files": [_file("a.ts")], "groups": [_group("g", [_file("b.ts")])]}):
            r = await _put(c, device, cid, body)  # a project ask answered with session files, or with both: refused, nothing stored
            assert (r.status_code, r.json()["error"]["code"]) == (422, "invalid_changes"), r.text
        assert (await _put(c, device, cid, {"files": [], "groups": [_group("g", [_file("b.ts")])]})).status_code == 200


async def test_07b_a_session_read_answered_with_groups_is_refused(world):
    async with _client() as c:
        device, agent = await _setup(c, "d5166 mac g2")
        cid = await _ask_ready(c, device, agent)
        r = await _put(c, device, cid, {"files": [], "groups": [_group("g", [_file("b.ts")])]})
        assert (r.status_code, r.json()["error"]["code"]) == (422, "invalid_changes"), r.text


async def test_08_the_agents_and_the_persons_way_into_the_project_is_asked_again_when_the_list_is_read(world):
    async with _client() as c:
        device, agent = await _setup(c, "d5166 mac h")
        await _agent_is_on_project(agent)
        cid = (await _ask(c, agent, project_id=str(PROJ))).json()["command_id"]
        from tests.test_4951_desktop_changes_realdb import _delivered
        await _delivered(cid)
        assert (await _put(c, device, cid, {"files": [], "groups": [_group("g", [_file("b.ts")])]})).status_code == 200

        await _agent_is_on_project(agent, False)  # the agent was taken off the project between the question and the reading (the person still sees the agent through the room's other ways)
        r = await _get(c, agent, cid)
        assert (r.status_code, r.json()["error"]["code"]) == (404, "changes_read_not_found"), r.text
        assert "b.ts" not in r.text


async def test_08b_the_persons_access_to_the_asked_project_is_taken_away_while_another_project_still_lets_them_see_the_agent(world, monkeypatch):
    from app.services import project_auth

    projx = uuid.UUID("d5166000-0000-0000-0000-0000000000c1")
    async with _client() as c:
        device, agent = await _setup(c, "d5166 mac i")
        await _agent_is_on_project(agent)
        await _sql(
            f"INSERT INTO projects (id,org_id,name,slug,violation_level) VALUES ('{projx}','{ORG}','PX','d5166-pxc','warn')",
            f"INSERT INTO agent_project_profiles (id,member_id,project_id) VALUES (gen_random_uuid(),'{agent}','{projx}')",
        )
        try:
            cid = (await _ask(c, agent, project_id=str(PROJ))).json()["command_id"]
            from tests.test_4951_desktop_changes_realdb import _delivered
            await _delivered(cid)
            assert (await _put(c, device, cid, {"files": [], "groups": [_group("g", [_file("b.ts")])]})).status_code == 200
            real = project_auth.has_project_access

            async def _not_proj(session, user_id, project_id, org_id=None):
                return False if project_id == PROJ else await real(session, user_id, project_id, org_id)

            monkeypatch.setattr(project_auth, "has_project_access", _not_proj)  # PROJ's door is closed to the person; the agent is still seen through PX
            r = await _get(c, agent, cid)
            assert (r.status_code, r.json()["error"]["code"]) == (404, "changes_read_not_found"), r.text
            assert "b.ts" not in r.text
        finally:
            await _sql(f"DELETE FROM agent_project_profiles WHERE project_id='{projx}'", f"DELETE FROM projects WHERE id='{projx}'")
