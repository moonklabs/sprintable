"""story 5135 — the phone's half of the new pairing procedure (`/remote-devices/pairing-sessions/*`, the phone's key registration, the target lookup) is a PERSON's own session only.

The question (found while reading the terminal pairing `host pair-phone`, 12-04): can an agent that runs as the same user on the computer — holding nothing but its OWN agent key — play the phone, finish a pairing, and so
get a «phone» whose key signs sessions and approvals without a person? The terminal's own doors (the QR is printed where the agent can read it, the number can be matched by a program, the «y» can be typed on a pty) are the
agent's to open; the one door it cannot open is the server's: every phone-side route asks `_person(..., interactive=True)` — a login session of a HUMAN member, not an API key of any kind. The old offer route already has a test
for that (test_4531); the new procedure's routes had none. This one closes the gap for every phone-side call: an agent's key, and a person's own API key, are refused with 403 `person_session_required` and the offer is left
untouched (nothing burned, nothing recorded) — and the same calls by the person's own session still work (a control, so the refusals are not a broken route).
"""
from __future__ import annotations

import uuid

import pytest

from tests.test_4424_desktop_setup_realdb import (  # noqa: F401 — fixtures (autouse ones apply here too)
    ORG,
    OWNER,
    OWNER_TM,
    _addresses,
    _client,
    _dispose_global_engine_after_test,
    _person,
    _sql,
    anyio_backend,
    world,
)
from tests.test_4531_pairing_offers_realdb import _phone_key
from tests.test_4533_agent_permissions_realdb import _plain_member, _register, _remote_control_on, _with_session  # noqa: F401
from tests.test_4972_pairing_sessions_realdb import (  # noqa: F401 — the autouse stream fixture and the body helpers
    PHONE,
    _commit_body,
    _ready,
    _register_offer,
    _reveal_body,
    _row,
    _short_stream,
)

pytestmark = pytest.mark.anyio

CODE = lambda r: (r.status_code, r.json()["error"]["code"])  # noqa: E731


def _calls(offer_id: str, device: dict, phone_id: str, spki: str):
    """every phone-side call of the new procedure (and the key registration + target lookup the phone makes first): (name, method, url, body-or-params)"""
    url = f"{PHONE}/pairing-sessions/{offer_id}"
    setup = device["setup_id"]
    return [
        ("challenge", "post", f"{PHONE}/challenge", None),
        ("register-key", "post", PHONE, {"label": "iPhone", "public_key": spki}),
        ("target", "get", f"{PHONE}/pairing-target?setup_id={setup}", None),
        ("commit", "post", f"{url}/commit", _commit_body(device, phone_id)),
        ("state", "get", f"{url}?setup_id={setup}", None),
        ("reveal", "post", f"{url}/reveal", _reveal_body(device, spki)),
        ("close", "post", f"{url}/close", {"setup_id": setup}),
    ]


async def _send(c, method, url, body, headers):
    return await (c.get(url, headers=headers) if method == "get" else c.post(url, json=body, headers=headers))


async def test_01_an_agent_key_and_a_persons_api_key_cannot_play_the_phone_and_leave_the_offer_untouched(world):
    from app.core.database import async_session_factory
    from app.repositories.human_api_key import HumanApiKeyRepository

    async with _client() as c:
        device, phone_id, spki = await _ready(c)
        offer_id, r = await _register_offer(c, device)
        assert r.status_code in (200, 201, 202), r.text
        agent_key = device["agents"][0]["api_key"]
        async with async_session_factory() as s:
            _k, person_key = await HumanApiKeyRepository(s).create(member_id=OWNER_TM, name="d5135 script", expires_at=None)
            await s.commit()
        try:
            for who, headers in (("the computer's agent key", {"Authorization": f"Bearer {agent_key}", "X-Org-Id": str(ORG)}),
                                 ("a person's own API key", {"Authorization": f"Bearer {person_key}", "X-Org-Id": str(ORG)})):
                for name, method, url, body in _calls(offer_id, device, phone_id, spki):
                    r = await _send(c, method, url, body, headers)
                    assert CODE(r) == (403, "person_session_required"), (who, name, r.status_code, r.text)
        finally:
            await _sql(f"DELETE FROM human_api_keys WHERE member_id = '{OWNER_TM}'")
        # the refusals left the offer exactly as the computer registered it: no commitment taken, nothing burned
        row = await _row(offer_id)
        assert row["commit"] is None and row["burned"] is False and row["revealed"] is False, row
        # control: the person's own session (the phone app) is not refused — the route works, the refusals above are about WHO asks
        ok = await c.post(f"{PHONE}/pairing-sessions/{offer_id}/commit", json=_commit_body(device, phone_id), headers=_person(OWNER))
        assert ok.status_code == 202, ok.text
        assert (await _row(offer_id))["commit"] is not None


async def test_02_the_door_is_the_servers_even_for_an_unknown_offer(world):
    """the refusal comes before anything is looked up: an agent key learns nothing about which offers exist (the same 403 for an offer that was never registered)"""
    async with _client() as c:
        device, phone_id, spki = await _ready(c)
        agent_key = device["agents"][0]["api_key"]
        headers = {"Authorization": f"Bearer {agent_key}", "X-Org-Id": str(ORG)}
        for name, method, url, body in _calls(str(uuid.uuid4()), device, phone_id, spki):
            r = await _send(c, method, url, body, headers)
            assert CODE(r) == (403, "person_session_required"), (name, r.status_code, r.text)
