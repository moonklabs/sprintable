"""story 4966 — a helper for tests that say «this phone was paired again through a new QR»: since 4966 a pair a PERSON removed comes back on the computer's report only when the server has a row that only a person's session
makes (the phone's half of a pairing). The tests that used to say «paired again» by reporting the phone again now also leave that row — the same thing a real re-pairing leaves."""
from __future__ import annotations

import uuid

from tests.test_4424_desktop_setup_realdb import _sql

_MAC = "m" * 43  # the server checks no MAC (its shape only)


async def paired_again_by_qr(setup_id, phone_id, *, person=None) -> None:
    """an old-procedure offer made NOW for this phone key on this setup (after any earlier removal): the evidence of a new QR pairing"""
    person = person or uuid.uuid4()
    await _sql(
        "INSERT INTO remote_device_pairing_offers (id, setup_id, offer_id, remote_device_id, offered_by, label, mac, expires_at) "
        f"VALUES (gen_random_uuid(), '{setup_id}', '{uuid.uuid4()}', '{phone_id}', '{person}', 'iPhone', '{_MAC}', now() + interval '5 minutes')"
    )
