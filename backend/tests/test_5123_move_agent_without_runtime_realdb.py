"""story 5123 — an agent made the MCP / API way has NO runtime, so the «이미 있는 에이전트 옮기기» list used to leave it out without a word (real HTTP · migrated PG).

Before: `list_attachable_agents` keeps only agents on a desktop runtime and `_attachable_runtime` says «agent_not_found» for any other — a person's own, active, key-holding agent simply was not there.
Now (PO 12-03): the list also carries `blank_runtime_agents` (active agents of the organization with no runtime · each with the runtimes the server runs on a desktop to pick from) and
`unsupported_agents` (active agents on a runtime no desktop app runs · listed with the reason · the server's own publisher never); a move row may carry a `runtime` for an agent that has none,
and the move writes it on the agent. A runtime row on an agent that already has one, or a runtime the server does not run, is refused and writes nothing. `agents` (the old list) is as it was."""
from __future__ import annotations

import uuid

import pytest

from tests.test_4424_desktop_setup_realdb import (  # noqa: F401 — fixtures used by name
    ORG,
    OWNER,
    PLAIN,
    PROJ,
    _addresses,
    _client,
    _confirm,
    _dispose_global_engine_after_test,
    _exchange,
    _person,
    _quiet_stream_side_effects,
    _sql,
    anyio_backend,
    world,
)
from tests.test_4565_attach_existing_agent_realdb import EXISTING, NOT_IN_PROJECT, _live_keys, _plain_key, attachable  # noqa: F401
from tests.test_4576_move_setup_realdb import _move, _move_code

BLANK = uuid.UUID("d5123000-0000-0000-0000-000000000001")          # no runtime · in the project · holds a key (the pasted MCP one)
BLANK_OUT = uuid.UUID("d5123000-0000-0000-0000-000000000002")      # no runtime · not on the project's team
HERMES = uuid.UUID("d5123000-0000-0000-0000-000000000003")         # a runtime no desktop app runs
PUBLISHER = uuid.UUID("d5123000-0000-0000-0000-000000000004")      # the server's own voice
EMPTY_STRING = uuid.UUID("d5123000-0000-0000-0000-000000000005")   # runtime '' (written by an old path) reads as «none»
SWITCHED_OFF = uuid.UUID("d5123000-0000-0000-0000-000000000006")   # no runtime, switched off — not offered
RETIRED = uuid.UUID("d5123000-0000-0000-0000-000000000007")        # no runtime, retired (deleted_at filled) — not offered


@pytest.fixture
async def blank_world(attachable):
    await _sql(
        f"INSERT INTO members (id,org_id,user_id,type,name,is_active,runtime_type) VALUES "
        f"('{BLANK}','{ORG}',NULL,'agent','Blank Mcp',true,NULL),"
        f"('{BLANK_OUT}','{ORG}',NULL,'agent','Blank Out',true,NULL),"
        f"('{HERMES}','{ORG}',NULL,'agent','Hermes One',true,'hermes'),"
        f"('{PUBLISHER}','{ORG}',NULL,'agent','Publisher',true,'system-publisher'),"
        f"('{EMPTY_STRING}','{ORG}',NULL,'agent','Empty Runtime',true,''),"
        f"('{SWITCHED_OFF}','{ORG}',NULL,'agent','Switched Off',false,NULL),"
        f"('{RETIRED}','{ORG}',NULL,'agent','Retired',true,NULL)",
        f"UPDATE members SET deleted_at = now() WHERE id='{RETIRED}'",
        f"INSERT INTO project_access (id,project_id,member_id,permission) VALUES "
        f"(gen_random_uuid(),'{PROJ}','{BLANK}','granted'),(gen_random_uuid(),'{PROJ}','{HERMES}','granted'),(gen_random_uuid(),'{PROJ}','{EMPTY_STRING}','granted')",
    )
    await _plain_key(BLANK)
    yield


async def _runtime_of(member: uuid.UUID) -> str | None:
    return (await _sql(fetch=f"SELECT runtime_type FROM members WHERE id='{member}'"))[0][0]


def _row(agent: uuid.UUID, runtime: str | None = None, **extra) -> dict:
    return {"project_id": str(PROJ), "roles": [{"role": "Agent", "agent_id": str(agent), **({"runtime": runtime} if runtime is not None else {}), **extra}]}


@pytest.mark.anyio
async def test_the_list_says_what_it_used_to_leave_out(blank_world):
    from app.services.agent_runtime import DESKTOP_RUNTIME_TYPES

    async with _client() as c:
        r = await c.get(f"/api/v2/desktop/setup/agents?project_id={PROJ}", headers=_person(OWNER))
        assert r.status_code == 200, r.text
        body = r.json()
        assert {a["id"] for a in body["agents"]} == {str(EXISTING), str(NOT_IN_PROJECT)}, "the old list is as it was"
        blank = {a["id"]: a for a in body["blank_runtime_agents"]}
        assert {BLANK, BLANK_OUT, EMPTY_STRING} <= {uuid.UUID(i) for i in blank}
        assert (blank[str(BLANK)]["in_project"], blank[str(BLANK_OUT)]["in_project"]) == (True, False)
        assert blank[str(BLANK)]["live_keys"] == 1 and blank[str(BLANK_OUT)]["live_keys"] == 0
        choices = {x["id"]: x["needs_capability"] for x in blank[str(BLANK)]["runtime_choices"]}
        assert list(choices) == list(DESKTOP_RUNTIME_TYPES), "the choices come from the one desktop-runtime registry"
        assert choices["claude"] is None and choices["opencode"] == "rt-opencode", "each choice says the app word it needs"
        assert "key" not in str({k: v for k, v in blank[str(BLANK)].items() if k != "live_keys"})
        other = {a["id"]: a for a in body["unsupported_agents"]}
        assert other[str(HERMES)]["runtime_type"] == "hermes"
        assert str(PUBLISHER) not in other and str(PUBLISHER) not in blank, "the server's own publisher is never offered"
        assert str(SWITCHED_OFF) not in blank and str(RETIRED) not in blank, "a switched-off or retired agent is not offered"
        assert all(str(x) not in other for x in (BLANK, EXISTING))
        r = await c.get(f"/api/v2/desktop/setup/agents?project_id={PROJ}", headers=_person(PLAIN))
        assert (r.status_code, r.json()["error"]["code"]) == (403, "not_org_admin")


@pytest.mark.anyio
async def test_a_move_gives_an_agent_without_a_runtime_the_one_the_person_chose(blank_world):
    old_key = await _plain_key(BLANK)
    async with _client() as c:
        code, verifier, setup_id = await _move_code(c, "d5123 move blank")
        r = await _confirm(c, code, body=_row(BLANK, "claude"))
        assert r.status_code == 200, r.text
        assert await _runtime_of(BLANK) == "claude-code", "the choice is written on the agent"
        members = (await _sql(fetch=f"SELECT members FROM desktop_setups WHERE id='{setup_id}'"))[0][0]
        assert members[0]["member_id"] == str(BLANK) and members[0]["runtime"] == "claude" and members[0]["existing"] is True
        ex = await _exchange(c, code, verifier)
        assert ex.status_code == 200, ex.text
    assert await _live_keys(BLANK) == 1, "the exchange cut the pasted keys and gave the app its own (the same rule as any moved agent)"
    from app.core.security import hash_token
    assert (await _sql(fetch=f"SELECT revoked_at IS NOT NULL FROM agent_api_keys WHERE key_hash='{hash_token(old_key)}'"))[0][0] is True


@pytest.mark.anyio
async def test_a_blank_agent_off_the_team_is_put_on_it_with_the_choice(blank_world):
    async with _client() as c:
        code, _, _ = await _move_code(c, "d5123 move out")
        refused = await _confirm(c, code, body=_row(BLANK_OUT, "codex"))
        assert (refused.status_code, refused.json()["error"]["code"]) == (422, "agent_not_in_project")
        assert await _runtime_of(BLANK_OUT) is None, "a refusal writes nothing"
        ok = await _confirm(c, code, body=_row(BLANK_OUT, "codex", add_to_team=True))
        assert ok.status_code == 200, ok.text
        assert await _runtime_of(BLANK_OUT) == "codex"


@pytest.mark.anyio
async def test_the_refusals_write_nothing(blank_world):
    async with _client() as c:
        code, _, _ = await _move_code(c, "d5123 refusals")
        cases = [
            (_row(BLANK), (404, "agent_not_found")),                           # no choice for a blank agent: as before
            (_row(BLANK, "hermes"), (422, "roles_invalid")),                   # a runtime the server does not run on a desktop
            (_row(BLANK, "not-a-runtime"), (422, "roles_invalid")),
            (_row(EXISTING, "codex"), (422, "roles_invalid")),                 # an agent that already has a runtime never takes another from the row
            (_row(EXISTING, "claude"), (422, "roles_invalid")),                # not even its own: the row carries a choice only for an agent that has none
            (_row(HERMES, "claude"), (422, "roles_invalid")),                  # an agent on a runtime no app runs is not «blank»
            (_row(PUBLISHER, "claude"), (422, "roles_invalid")),
        ]
        for body, want in cases:
            r = await _confirm(c, code, body=body)
            assert (r.status_code, r.json()["error"]["code"]) == want, (body, r.text)
    assert [await _runtime_of(x) for x in (BLANK, HERMES, PUBLISHER, EXISTING)] == [None, "hermes", "system-publisher", "claude-code"]
    assert (await _sql(fetch="SELECT confirmed_at FROM desktop_setups WHERE device_name='d5123 refusals'"))[0][0] is None


@pytest.mark.anyio
async def test_an_agent_with_an_empty_string_runtime_reads_as_none(blank_world):
    async with _client() as c:
        code, _, _ = await _move_code(c, "d5123 empty")
        r = await _confirm(c, code, body=_row(EMPTY_STRING, "codex"))
        assert r.status_code == 200, r.text
        assert await _runtime_of(EMPTY_STRING) == "codex"


@pytest.mark.anyio
async def test_a_runtime_that_needs_an_app_word_is_chosen_only_by_an_app_that_said_it(blank_world):
    async with _client() as c:
        code, _, _ = await _move_code(c, "d5123 no word")  # an app that said «move» only
        r = await _confirm(c, code, body=_row(BLANK, "opencode"))
        assert (r.status_code, r.json()["error"]["code"]) == (422, "roles_invalid")
        assert await _runtime_of(BLANK) is None
        code2, _, _ = await _move_code(c, "d5123 with word", capabilities=["move", "rt-opencode"])
        r = await _confirm(c, code2, body=_row(BLANK, "opencode"))
        assert r.status_code == 200, r.text
        assert await _runtime_of(BLANK) == "opencode"


@pytest.mark.anyio
async def test_a_person_who_is_not_an_admin_chooses_nothing(blank_world):
    async with _client() as c:
        code, _, _ = await _move_code(c, "d5123 plain")
        r = await _confirm(c, code, who=PLAIN, body=_row(BLANK, "claude"))
        assert (r.status_code, r.json()["error"]["code"]) == (403, "not_org_admin")
    assert await _runtime_of(BLANK) is None


async def _write_runtime(agent: uuid.UUID, runtime: str) -> None:
    """the service's own write, called the way two confirmations of one agent would call it — each in its own transaction"""
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
    from sqlalchemy.pool import NullPool

    from app.services.desktop_setup import _write_chosen_runtime
    from tests.test_4424_desktop_setup_realdb import _ASYNC

    eng = create_async_engine(_ASYNC, poolclass=NullPool)
    try:
        async with async_sessionmaker(eng)() as s:
            await _write_chosen_runtime(s, org_id=ORG, agent_id=agent, runtime=runtime)
            await s.commit()
    finally:
        await eng.dispose()


@pytest.mark.anyio
async def test_the_write_never_goes_over_a_runtime_another_confirmation_just_wrote(blank_world):
    from app.services.desktop_setup import DesktopSetupError

    await _write_runtime(BLANK, "claude")                       # the first confirmation
    assert await _runtime_of(BLANK) == "claude-code"
    await _write_runtime(BLANK, "claude")                       # the same choice again: «already» — no error
    with pytest.raises(DesktopSetupError) as refused:           # another choice after the first: refused, nothing written over it
        await _write_runtime(BLANK, "codex")
    assert refused.value.code == "roles_invalid"
    assert await _runtime_of(BLANK) == "claude-code"
    await _sql(f"UPDATE members SET is_active=false WHERE id='{BLANK_OUT}'")  # switched off between the check and the write
    with pytest.raises(DesktopSetupError) as gone:
        await _write_runtime(BLANK_OUT, "codex")
    assert gone.value.code == "agent_not_found"
    assert await _runtime_of(BLANK_OUT) is None


@pytest.mark.anyio
async def test_the_extra_lists_have_no_silent_cap(blank_world):
    """the old list has none either (the plan's agent limit bounds it) — a cap would hide agents without a word"""
    await _sql(
        f"INSERT INTO members (id,org_id,user_id,type,name,is_active,runtime_type) "
        f"SELECT gen_random_uuid(),'{ORG}',NULL,'agent','Bulk ' || g,true,NULL FROM generate_series(1,230) g"
    )
    async with _client() as c:
        r = await c.get(f"/api/v2/desktop/setup/agents?project_id={PROJ}", headers=_person(OWNER))
        assert r.status_code == 200, r.text
        assert len(r.json()["blank_runtime_agents"]) >= 230
