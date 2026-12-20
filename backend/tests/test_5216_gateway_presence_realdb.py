"""story 5216 (S3a) — the proof a person was at the computer: nonces, keys, signatures, and the decision that says whether an approver is still needed. Real PG.

Each pin is RED when the thing it pins is taken away:
  · the nonce is the server's: valid once, for 60 seconds by the DATABASE's clock, for the host it was issued to; a refused evidence has spent it (the contract's scenarios);
  · `requires_approver` is the contract's table: password → true; `se` + attested key + good signature → false; `se` + unattested key → true; a bad signature, an unknown key, no evidence → the word;
  · the state of the key is the one AT THE DECISION (read FOR SHARE: the step that attests a key waits for a decision in flight);
  · a key is registered only by `se` with a signature of the very key; the id is the hash — the table says so; it moves forward only;
  · the three steps take only a `Presence` that `decide` made for THAT step and THAT host.
"""
from __future__ import annotations

import asyncio
import os
from pathlib import Path

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError

from app.services import gateway_presence as gp
from tests import gateway_presence_support as sup
from tests.test_4752_account_delete_realdb import _close, _world

_REAL_DB_URL = os.getenv("PARITY_TEST_DATABASE_URL") or os.getenv("ALEMBIC_DATABASE_URL")

pytestmark = [
    pytest.mark.skipif(not _REAL_DB_URL, reason="통합 테스트는 실 PG(PARITY/ALEMBIC_DATABASE_URL) 필요"),
    pytest.mark.anyio,
]


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture(autouse=True)
async def _dispose_global_engine_after_test():
    yield
    from app.core.database import engine as _global_engine
    await _global_engine.dispose()


def _host() -> str:
    return f"host-{os.urandom(4).hex()}"


async def _decide(w, op, host, ev, values=None, *, commit=True):
    async with w.Session() as s:
        try:
            return await gp.decide(s, op=op, host_id=host, values=values or sup.default_values(op, host), evidence=ev)
        finally:
            if commit:
                await s.commit()


async def _err(coro) -> str:
    with pytest.raises(gp.PresenceError) as e:
        await coro
    return e.value.word


def _fresh_key():
    from cryptography.hazmat.primitives.asymmetric import ec
    return ec.generate_private_key(ec.SECP256R1())


# ── the decision table ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_01_the_decision_is_the_contracts_table_for_every_operation():
    engine, w = await _world()
    try:
        await sup.put_key(w, sup.ATTESTED, "attested")
        await sup.put_key(w, sup.UNATTESTED, "unattested")
        for op in gp.DECIDED_OPS:
            h = _host()
            v = sup.default_values(op, h)
            assert (await _decide(w, op, h, await sup.evidence(w, op, h, v, kind="password"), v)).requires_approver is True, "R1: a password always needs the approver"
            assert (await _decide(w, op, h, await sup.evidence(w, op, h, v, priv=sup.ATTESTED), v)).requires_approver is False, "Touch ID of an attested key with a good signature: not needed"
            p = await _decide(w, op, h, await sup.evidence(w, op, h, v, priv=sup.UNATTESTED), v)
            assert p.requires_approver is True and p.key_id == sup.kid(sup.UNATTESTED), "R4: a key nobody attested counts as a password"
            # a good signature of an unknown key: the server has nothing to check it against
            assert await _err(_decide(w, op, h, await sup.evidence(w, op, h, v, priv=_fresh_key()), v)) == "presence_bad_signature"
            # a signature that is not for this message
            ev = await sup.evidence(w, op, h, v, priv=sup.ATTESTED)
            other = {**v, gp.MESSAGE_FIELDS[op][1]: "another-value"}
            assert await _err(_decide(w, op, h, ev, other)) == "presence_bad_signature"
            assert await _err(_decide(w, op, h, {"nonce": (await sup.challenge(w, h))["nonce"], "kind": "none"}, v)) == "presence_missing"
            assert await _err(_decide(w, op, h, None, v)) == "presence_missing"
    finally:
        await _close(engine, w)


async def test_02_the_vectors_signatures_verify_through_the_real_decision_and_each_change_breaks_them():
    import json
    vec = json.loads((Path(__file__).resolve().parents[2] / "contracts" / "session-door-v1-vectors.json").read_text())["presence"]
    engine, w = await _world()
    try:
        pub = bytes.fromhex(vec["public_key_x962_hex"])
        async with w.Session() as s:
            await s.execute(text("INSERT INTO gateway_presence_keys (key_id, public_key) VALUES (:k, :p) ON CONFLICT (key_id) DO NOTHING"), {"k": vec["key_id_hex"], "p": pub})
            await s.execute(text("UPDATE gateway_presence_keys SET state = 'attested', attested_at = now() WHERE key_id = :k AND state = 'unattested'"), {"k": vec["key_id_hex"]})
            await s.commit()

        async def with_nonce(op, values, mutate=lambda e: e, op_for_decide=None, decide_values=None):
            host = values["host_id"]
            async with w.Session() as s:
                await s.execute(text("INSERT INTO gateway_presence_nonces (nonce, host_id) VALUES (:n, :h) ON CONFLICT (nonce) DO UPDATE SET host_id = :h, issued_at = clock_timestamp(), used_at = NULL, used_for = NULL"),
                                {"n": bytes.fromhex(vec["nonce_hex"]), "h": host})
                await s.commit()
            ev = mutate({"nonce": vec["nonce_hex"], "kind": "se", "key_id": vec["key_id_hex"], "sig": vec[op]["signature_der_hex"]})
            return await _decide(w, op_for_decide or op, host, ev, decide_values or values)

        for op in gp.DECIDED_OPS:
            vals = vec[op]["values"]
            assert (await with_nonce(op, vals)).requires_approver is False, op
            first = gp.MESSAGE_FIELDS[op][1]
            assert await _err(with_nonce(op, {**vals, first: vals[first] + "x"})) == "presence_bad_signature", "one value changed"
            assert await _err(with_nonce(op, vals, lambda e: {**e, "key_id": "00" * 32})) == "presence_bad_signature", "another key id in the evidence"
        confirm_values = {**vec["confirm"]["values"], "host_id": vec["consume"]["values"]["host_id"]}
        assert await _err(with_nonce("consume", vec["consume"]["values"], op_for_decide="confirm", decide_values=confirm_values)) == "presence_bad_signature", "the consume's signature is not a confirmation's"
    finally:
        await _close(engine, w)


# ── the nonce ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_03_the_nonce_scenarios_of_the_contract():
    engine, w = await _world()
    try:
        async def issue(host, back=0.0):
            nonce = (await sup.challenge(w, host))["nonce"]
            if back:
                await w.sql("UPDATE gateway_presence_nonces SET issued_at = clock_timestamp() - make_interval(secs => :b) WHERE nonce = :n", b=float(back), n=bytes.fromhex(nonce))
            return nonce

        async def use(op, host, nonce):
            v = sup.default_values(op, host)
            m = gp.operation_message(op, v, sup.kid(sup.ATTESTED), bytes.fromhex(nonce))
            ev = {"nonce": nonce, "kind": "se", "key_id": sup.kid(sup.ATTESTED), "sig": sup.sign(sup.ATTESTED, m)}
            return await _decide(w, op, host, ev, v)

        await sup.put_key(w, sup.ATTESTED, "attested")
        h = _host()
        assert (await use("consume", h, await issue(h, 30))).requires_approver is False, "used once"
        n = await issue(h)
        await use("consume", h, n)
        assert await _err(use("consume", h, n)) == "presence_stale", "used twice"
        assert await _err(use("consume", h, await issue(h, 61))) == "presence_stale", "used after 60 seconds"
        assert (await use("consume", h, await issue(h, 59.0))).requires_approver is False, "used just inside 60 seconds"
        assert await _err(use("consume", _host(), await issue(h))) == "presence_stale", "used for another host"
        assert await _err(use("consume", h, os.urandom(16).hex())) == "presence_stale", "never issued"
    finally:
        await _close(engine, w)


async def test_04_a_refused_evidence_has_spent_its_nonce_and_it_is_spent_for_every_step():
    engine, w = await _world()
    try:
        await sup.put_key(w, sup.ATTESTED, "attested")
        h = _host()
        v = sup.default_values("consume", h)
        ev = await sup.evidence(w, "consume", h, v, priv=sup.ATTESTED)
        assert await _err(_decide(w, "consume", h, ev, {**v, "role": "owner"})) == "presence_bad_signature"
        assert await _err(_decide(w, "consume", h, ev, v)) == "presence_stale", "the signature was good for the right values — the nonce is gone all the same: ask again"
        # one nonce, one step: the same nonce is not a confirmation's either
        ev2 = await sup.evidence(w, "consume", h, v)
        await _decide(w, "consume", h, ev2, v)
        assert await _err(_decide(w, "confirm", h, ev2, sup.default_values("confirm", h))) == "presence_stale"
    finally:
        await _close(engine, w)


async def test_05_two_calls_with_one_nonce_one_wins():
    engine, w = await _world()
    try:
        await sup.put_key(w, sup.ATTESTED, "attested")
        h = _host()
        v = sup.default_values("consume", h)
        ev = await sup.evidence(w, "consume", h, v)

        async def go():
            try:
                return (await _decide(w, "consume", h, ev, v)).requires_approver
            except gp.PresenceError as e:
                return e.word

        got = await asyncio.gather(*[go() for _ in range(6)])
        assert sorted(map(str, got)).count("False") == 1 and sorted(got, key=str).count("presence_stale") == 5, got
    finally:
        await _close(engine, w)


async def test_06_the_challenge_gives_a_fresh_nonce_a_hint_and_forgets_old_rows():
    engine, w = await _world()
    try:
        await sup.put_key(w, sup.ATTESTED, "attested")
        await sup.put_key(w, sup.UNATTESTED, "unattested")
        h = _host()
        a, b = await sup.challenge(w, h), await sup.challenge(w, h)
        assert a["nonce"] != b["nonce"] and len(a["nonce"]) == 32 and a["expires_in_s"] == 60 and a["key_state"] == "none"
        assert (await sup.challenge(w, h, sup.kid(sup.ATTESTED)))["key_state"] == "attested"
        assert (await sup.challenge(w, h, sup.kid(sup.UNATTESTED)))["key_state"] == "unattested"
        assert (await sup.challenge(w, h, "ab" * 32))["key_state"] == "none"
        for bad in ("", "x" * 129, None, 5):
            assert await _err(sup.challenge(w, bad)) == "bad_request", bad
        for bad in ("zz", "AB" * 32, "ab" * 31):
            assert await _err(sup.challenge(w, h, bad)) == "bad_request", bad
        await w.sql("UPDATE gateway_presence_nonces SET issued_at = clock_timestamp() - interval '2 hours' WHERE host_id = :h", h=h)
        await sup.challenge(w, h)
        assert (await w.sql("SELECT count(*) FROM gateway_presence_nonces WHERE host_id = :h", h=h)).scalar_one() == 1, "the old rows went when a new nonce was issued"
    finally:
        await _close(engine, w)


# ── the key's state is read when the decision is made ──────────────────────────────────────────────────────────────────────────────────────────

async def test_07_the_state_that_counts_is_the_one_at_the_decision_not_the_challenges():
    engine, w = await _world()
    try:
        k = _fresh_key()
        kid = await sup.put_key(w, k, "unattested")
        h = _host()
        v = sup.default_values("consume", h)
        ch = await sup.challenge(w, h, kid)
        assert ch["key_state"] == "unattested"
        m = gp.operation_message("consume", v, kid, bytes.fromhex(ch["nonce"]))
        await sup.put_key(w, k, "attested")   # the owner's phone approved it between the challenge and the decision
        p = await _decide(w, "consume", h, {"nonce": ch["nonce"], "kind": "se", "key_id": kid, "sig": sup.sign(k, m)}, v)
        assert p.requires_approver is False, "decided on what the key is NOW"
    finally:
        await _close(engine, w)


async def test_08_a_decision_in_flight_holds_the_key_and_the_step_that_attests_it_waits():
    engine, w = await _world()
    try:
        k = _fresh_key()
        kid = await sup.put_key(w, k, "unattested")
        h = _host()
        v = sup.default_values("consume", h)
        ev = await sup.evidence(w, "consume", h, v, priv=k)
        holder = w.Session()
        try:
            p = await gp.decide(holder, op="consume", host_id=h, values=v, evidence=ev)   # not committed: the key row is held FOR SHARE
            assert p.requires_approver is True
            async with w.Session() as other:
                await other.execute(text("SET LOCAL lock_timeout = '300ms'"))
                with pytest.raises(DBAPIError):
                    await other.execute(text("UPDATE gateway_presence_keys SET state = 'attested', attested_at = now() WHERE key_id = :k"), {"k": kid})
                await other.rollback()
            await holder.commit()
        finally:
            await holder.close()
        await sup.put_key(w, k, "attested")
    finally:
        await _close(engine, w)


# ── the key table ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

async def _register(w, host, priv, *, kind="se", sig_priv=None, key_id_sent=False, evidence_over=None, args_pub=None, sign_host=None):
    pub = args_pub if args_pub is not None else sup.pub(priv).hex()
    ch = await sup.challenge(w, host)
    nonce = bytes.fromhex(ch["nonce"])
    sp = sig_priv or priv
    m = gp.operation_message("presence_key_register", {"host_id": sign_host or host, "public_key_x962_hex": pub}, sup.kid(priv), nonce)
    ev = {"nonce": ch["nonce"], "kind": kind, "key_id": sup.kid(priv), "sig": sup.sign(sp, m)}
    ev.update(evidence_over or {})
    async with w.Session() as s:
        try:
            return await gp.register_key(s, host_id=host, public_key_x962_hex=pub, key_id_sent=key_id_sent, evidence=ev)
        finally:
            await s.commit()


async def test_09_a_key_is_registered_by_touch_id_alone_as_unattested_and_registering_again_changes_nothing():
    engine, w = await _world()
    try:
        k = _fresh_key()
        h = _host()
        r = await _register(w, h, k)
        assert r == {"key_id": sup.kid(k), "state": "unattested"}
        assert sup.kid(k) == __import__("hashlib").sha256(sup.pub(k)).hexdigest()
        await sup.put_key(w, k, "attested")
        again = await _register(w, h, k)
        assert again == {"key_id": sup.kid(k), "state": "attested"}, "a second registration is a no-op: it never takes an attestation back"
        assert (await w.sql("SELECT count(*) FROM gateway_presence_keys WHERE key_id = :k", k=sup.kid(k))).scalar_one() == 1
    finally:
        await _close(engine, w)


async def test_10_every_way_a_registration_is_refused_has_its_word_and_registers_nothing():
    engine, w = await _world()
    try:
        k, other = _fresh_key(), _fresh_key()
        h = _host()
        cases = [
            ("a password", dict(kind="password"), "presence_missing"),
            ("a key id sent by the caller", dict(key_id_sent=True), "bad_request"),
            ("no signature", dict(evidence_over={"sig": None}), "presence_missing"),
            ("another key's signature", dict(sig_priv=other), "presence_bad_signature"),
            ("a key id that is not the hash", dict(evidence_over={"key_id": "00" * 32}), "presence_bad_signature"),
            ("a signature made for another host", dict(sign_host="another-host"), "presence_bad_signature"),
            ("a public key that is not hex of 65 bytes", dict(args_pub="04" + "ab" * 10), "bad_request"),
            ("a public key in capital letters", dict(args_pub=sup.pub(k).hex().upper()), "bad_request"),
            ("a point that is not on the curve", dict(args_pub="04" + "01" * 64), "bad_request"),
            ("a compressed point", dict(args_pub="02" + sup.pub(k).hex()[2:66]), "bad_request"),
        ]
        for name, kw, word in cases:
            assert await _err(_register(w, h, k, **kw)) == word, name
        assert (await w.sql("SELECT count(*) FROM gateway_presence_keys WHERE key_id = :k", k=sup.kid(k))).scalar_one() == 0
        for bad in (None, "x", {"kind": "se"}):
            async with w.Session() as s:
                assert await _err(gp.register_key(s, host_id=h, public_key_x962_hex=sup.pub(k).hex(), key_id_sent=False, evidence=bad)) in ("presence_missing",)
    finally:
        await _close(engine, w)


async def test_11_the_nonce_of_a_registration_is_the_servers_too():
    engine, w = await _world()
    try:
        k = _fresh_key()
        h = _host()
        ch = await sup.challenge(w, h)
        nonce = bytes.fromhex(ch["nonce"])
        pub = sup.pub(k).hex()
        m = gp.operation_message("presence_key_register", {"host_id": h, "public_key_x962_hex": pub}, sup.kid(k), nonce)
        ev = {"nonce": ch["nonce"], "kind": "se", "key_id": sup.kid(k), "sig": sup.sign(k, m)}

        async def reg(host, e):
            async with w.Session() as s:
                try:
                    return await gp.register_key(s, host_id=host, public_key_x962_hex=pub, key_id_sent=False, evidence=e)
                finally:
                    await s.commit()

        assert await _err(reg("another-host", ev)) == "presence_stale"
        assert (await reg(h, ev))["state"] == "unattested"
        assert await _err(reg(h, ev)) == "presence_stale", "a nonce registers once"
        assert await _err(reg(h, {**ev, "nonce": os.urandom(16).hex()})) == "presence_stale"
    finally:
        await _close(engine, w)


async def test_12_the_key_table_itself_keeps_the_rules_whoever_writes_it():
    engine, w = await _world()
    try:
        k = _fresh_key()
        kid = await sup.put_key(w, k, "unattested")

        async def sql(q, **p):
            async with w.Session() as s:
                try:
                    await s.execute(text(q), p)
                    await s.commit()
                    return None
                except (IntegrityError, DBAPIError) as e:
                    await s.rollback()
                    return str(e.orig)

        pub = sup.pub(k)
        assert "ck_gateway_presence_keys_id_is_hash" in (await sql("INSERT INTO gateway_presence_keys (key_id, public_key) VALUES (:k, :p)", k="ab" * 32, p=pub))
        assert "ck_gateway_presence_keys_point" in (await sql("INSERT INTO gateway_presence_keys (key_id, public_key) VALUES (:k, :p)", k=__import__("hashlib").sha256(b"\x04" + b"\x00" * 10).hexdigest(), p=b"\x04" + b"\x00" * 10))
        off = b"\x04" + b"\x01" * 64     # 65 bytes, the right shape, NOT a point of P-256 (codex round 1)
        assert "ck_gateway_presence_keys_point" in (await sql("INSERT INTO gateway_presence_keys (key_id, public_key) VALUES (:k, :p)", k=__import__("hashlib").sha256(off).hexdigest(), p=off))
        big = b"\x04" + b"\xff" * 64     # x and y not below the field prime
        assert "ck_gateway_presence_keys_point" in (await sql("INSERT INTO gateway_presence_keys (key_id, public_key) VALUES (:k, :p)", k=__import__("hashlib").sha256(big).hexdigest(), p=big))
        # the same point written with x + p (not reduced): the curve equation still holds mod p, so only the field bound refuses it
        P256 = 2**256 - 2**224 + 2**192 + 2**96 - 1
        B256 = 0x5AC635D8AA3A93E7B3EBBD55769886BC651D06B0CC53B0F63BCE3C3E27D2604B
        x0 = next(x for x in range(1, 5000) if pow((x**3 - 3 * x + B256) % P256, (P256 - 1) // 2, P256) == 1)
        y0 = pow((x0**3 - 3 * x0 + B256) % P256, (P256 + 1) // 4, P256)
        assert (y0 * y0 - (x0**3 - 3 * x0 + B256)) % P256 == 0
        unreduced = b"\x04" + (x0 + P256).to_bytes(32, "big") + y0.to_bytes(32, "big")
        assert "ck_gateway_presence_keys_point" in (await sql("INSERT INTO gateway_presence_keys (key_id, public_key) VALUES (:k, :p)", k=__import__("hashlib").sha256(unreduced).hexdigest(), p=unreduced))
        born = _fresh_key()
        assert "born unattested" in (await sql("INSERT INTO gateway_presence_keys (key_id, public_key, state, attested_at) VALUES (:k, :p, 'attested', now())", k=sup.kid(born), p=sup.pub(born))), "a key cannot be born attested (codex round 1)"
        fresh = _fresh_key()
        assert "ck_gateway_presence_keys_state" in (await sql("INSERT INTO gateway_presence_keys (key_id, public_key, state) VALUES (:k, :p, 'trusted')", k=sup.kid(fresh), p=sup.pub(fresh)))
        assert "ck_gateway_presence_keys_attested_time" in (await sql("UPDATE gateway_presence_keys SET state = 'attested' WHERE key_id = :k", k=kid)), "attested without a time"
        assert "never another key" in (await sql("UPDATE gateway_presence_keys SET public_key = :p WHERE key_id = :k", k=kid, p=sup.pub(_fresh_key())))
        assert "never another key" in (await sql("UPDATE gateway_presence_keys SET key_id = :n WHERE key_id = :k", k=kid, n="cd" * 32))
        assert "never another key" in (await sql("UPDATE gateway_presence_keys SET created_at = created_at - interval '1 day' WHERE key_id = :k", k=kid))
        assert await sql("UPDATE gateway_presence_keys SET state = 'attested', attested_at = now() WHERE key_id = :k", k=kid) is None, "forward is allowed"
        assert "only moves forward" in (await sql("UPDATE gateway_presence_keys SET state = 'unattested', attested_at = NULL WHERE key_id = :k", k=kid))
        assert "written once" in (await sql("UPDATE gateway_presence_keys SET attested_at = now() + interval '1 day' WHERE key_id = :k", k=kid))
        assert "ck_gateway_presence_nonces_size" in (await sql("INSERT INTO gateway_presence_nonces (nonce, host_id) VALUES (:n, 'h')", n=b"short"))
        assert "ck_gateway_presence_nonces_used" in (await sql("INSERT INTO gateway_presence_nonces (nonce, host_id, used_at) VALUES (:n, 'h', now())", n=os.urandom(16)))
    finally:
        await _close(engine, w)


# ── the steps take only what `decide` made ─────────────────────────────────────────────────────────────────────────────────────────────────────

async def test_13_a_presence_is_sealed_and_for_one_step_and_one_host():
    engine, w = await _world()
    try:
        h = _host()
        p = await sup.decide_for(w, "consume", h)
        assert gp.genuine(p, op="consume", host_id=h)
        assert not gp.genuine(p, op="confirm", host_id=h) and not gp.genuine(p, op="consume", host_id="other") and not gp.genuine(None, op="consume", host_id=h) and not gp.genuine(True, op="consume", host_id=h)
        assert not gp.genuine(gp.Presence("consume", h, p.nonce, False, None), op="consume", host_id=h), "made by hand: no seal"
        import dataclasses
        assert not gp.genuine(dataclasses.replace(p, _seal=object()), op="consume", host_id=h)
        # a copy that keeps the seal but changes ANY value it covers is not what `decide` made (codex round 1: `replace(p, requires_approver=False)` used to pass)
        assert not gp.genuine(dataclasses.replace(p, requires_approver=not p.requires_approver), op="consume", host_id=h)
        assert not gp.genuine(dataclasses.replace(p, nonce=b"x" * 16), op="consume", host_id=h)
        assert not gp.genuine(dataclasses.replace(p, key_id="ab" * 32), op="consume", host_id=h)
        assert not gp.genuine(dataclasses.replace(p, host_id="other"), op="consume", host_id="other")
        assert not gp.genuine(dataclasses.replace(p, op="confirm"), op="confirm", host_id=h)
        assert not gp.genuine(p, op="consume", host_id=h, signed={"a_field_that_was_never_signed": "x"}), "a value the step names that the evidence never carried"
        assert gp.genuine(p, op="consume", host_id=h, signed={"host_id": h}) and not gp.genuine(p, op="consume", host_id=h, signed={"host_id": "other"})
        # one spelling per value (codex round 3): no key is not the empty key, and False is the bool and nothing else
        pw = await sup.decide_for(w, "consume", h, kind="password")
        assert pw.key_id is None and pw.requires_approver is True and gp.genuine(pw, op="consume", host_id=h)
        assert not gp.genuine(dataclasses.replace(pw, key_id=""), op="consume", host_id=h), "None is not the empty string"
        assert not gp.genuine(dataclasses.replace(pw, requires_approver=1), op="consume", host_id=h), "1 is not True"
        assert not gp.genuine(dataclasses.replace(p, requires_approver=0), op="consume", host_id=h), "0 is not False"
        assert not gp.genuine(dataclasses.replace(p, requires_approver=None), op="consume", host_id=h), "None is not False"
        assert not gp.genuine(dataclasses.replace(p, values=()), op="consume", host_id=h), "the signed values are under the seal too"
        assert not gp.genuine(dataclasses.replace(p, values=p.values + (("pin_id", "pin-of-someone-else"),)), op="consume", host_id=h)
        assert gp.genuine(dataclasses.replace(p), op="consume", host_id=h), "an untouched copy is the same presence"
        with pytest.raises(dataclasses.FrozenInstanceError):
            p.requires_approver = False
    finally:
        await _close(engine, w)


async def test_14_what_decide_is_given_is_checked_before_anything_is_spent():
    engine, w = await _world()
    try:
        await sup.put_key(w, sup.ATTESTED, "attested")
        h = _host()
        v = sup.default_values("consume", h)
        ev = await sup.evidence(w, "consume", h, v)
        async with w.Session() as s:
            with pytest.raises(ValueError):
                await gp.decide(s, op="presence_key_register", host_id=h, values=v, evidence=ev)
            with pytest.raises(ValueError):
                await gp.decide(s, op="consume", host_id=h, values={**v, "host_id": "another"}, evidence=ev)
            with pytest.raises(ValueError):
                await gp.decide(s, op="consume", host_id=h, values={k: x for k, x in v.items() if k != "role"}, evidence=ev)
            assert await _err(gp.decide(s, op="consume", host_id="", values={**v, "host_id": ""}, evidence=ev)) == "bad_request"
        assert (await _decide(w, "consume", h, ev, v)).requires_approver is False, "none of those spent the nonce"
    finally:
        await _close(engine, w)


async def test_15_a_confirmation_that_proved_less_than_the_consume_needs_the_approver_and_keeps_nothing():
    import app.services.gateway_invitation as gi
    from tests.test_5216_gateway_invitation_realdb import _binding, _confirm, _consume, _invite, _pin

    engine, w = await _world()
    try:
        owner, _, org_id = await w.person(org=True)
        plain, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Kim")
        c = await _consume(w, plain)
        assert c.ok and c.requires_approver is False
        weak = await sup.decide_for(w, "confirm", c.pin["host_id"], kind="password", values=sup.confirm_values(c))
        r = await _confirm(w, c, presence=weak)
        assert (r.ok, r.reason) == (False, "approval_required"), "the password at the confirmation: the approver is needed"
        assert (await _binding(w, c.binding_id))["state"] == "pending"
        strong = await sup.decide_for(w, "confirm", c.pin["host_id"], values=sup.confirm_values(c))
        assert (await _confirm(w, c, presence=strong)).ok
        # and the other way: a weak consume is not made strong by a strong confirmation
        plain2, _ = await _invite(w, org_id, owner, kind="invited", new_person_name="Lee")
        pin2 = _pin(host_id=_host())
        c2 = await _consume(w, plain2, pin2, presence=await sup.decide_for(w, "consume", pin2["host_id"], kind="password", values=await sup.consume_values(w, plain2, pin2)))
        assert c2.ok and c2.requires_approver is True
        assert (await _confirm(w, c2)).reason == "approval_required"
    finally:
        await _close(engine, w)


async def test_16_no_route_and_no_module_but_the_steps_touch_the_presence_code():
    app_dir = Path(__file__).resolve().parents[1] / "app"
    importers = sorted(str(p.relative_to(app_dir)) for p in app_dir.rglob("*.py") if "gateway_presence" in p.read_text() and p.name != "gateway_presence.py")
    # (the model package and the org-transfer list of tables not carried NAME it; the invitation steps and the session door's handler — which is no web route — are the callers)
    assert importers == ["models/__init__.py", "models/gateway_approval.py", "services/gateway_approval.py", "services/gateway_door_handler.py", "services/gateway_invitation.py", "services/org_transfer/registry.py"], importers
    from app.main import app
    paths = [getattr(r, "path", "").lower() for r in app.routes]
    assert not [p for p in paths if "gateway" in p or "presence-challenge" in p or "presence_challenge" in p or "presence-key" in p or "presence_key" in p], "no route of the web port answers a presence challenge or takes a presence key"
