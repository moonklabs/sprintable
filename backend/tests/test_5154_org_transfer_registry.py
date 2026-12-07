"""story 5154 piece 1 — the bundle's table list is complete, consistent and cannot carry a secret (no database needed)."""
from __future__ import annotations

import datetime as dt
import decimal
import re
import uuid

import pytest

import app.models  # noqa: F401  (registers every table on Base.metadata)
from app.core.database import Base
from app.services.org_transfer import registry as R
from app.services.org_transfer.registry import exportable_columns
from app.services.org_transfer.encode import UnencodableValueError, encode_value

T = Base.metadata.tables
CARRIED = {n for n, s in R.TABLES.items() if s.kind != R.EXCLUDE}


def test_every_table_the_models_declare_has_exactly_one_line():
    missing = sorted(set(T) - set(R.TABLES))
    unknown = sorted(set(R.TABLES) - set(T))
    assert not missing, f"tables with no line in org_transfer/registry.py (carry them or exclude them with a reason): {missing}"
    assert not unknown, f"registry lines for tables that no model declares: {unknown}"


def test_every_exclusion_says_why():
    for name, spec in R.TABLES.items():
        if spec.kind == R.EXCLUDE:
            assert spec.category in {R.SECRET, R.BILLING, R.EPHEMERAL, R.TELEMETRY, R.DERIVED, R.EXTERNAL, R.GLOBAL}, name
            assert spec.reason and len(spec.reason) > 10, name


def test_org_tables_have_org_id_and_child_tables_reach_a_carried_parent():
    for name, spec in R.TABLES.items():
        if spec.kind == R.ORG:
            assert "org_id" in T[name].c, f"{name} is ORG but has no org_id column"
        if spec.kind == R.CHILD:
            assert spec.via is not None, name
            col, parent = spec.via
            assert col in T[name].c, f"{name}.{col}"
            assert parent in CARRIED, f"{name} hangs on {parent}, which is not carried"
            assert [c.name for c in T[parent].primary_key] == ["id"], f"{parent} must have the single primary key «id»"
            assert "org_id" not in T[name].c, f"{name} has its own org_id — make it ORG, a CHILD cut can miss rows"


def test_every_table_with_an_org_id_is_carried_or_excluded_on_purpose():
    # an org_id table that is silently treated as a child (or nothing) would leave the organization's rows behind
    for name, t in T.items():
        if "org_id" in t.c:
            assert R.TABLES[name].kind in (R.ORG, R.EXCLUDE, R.ROOT), f"{name} has org_id; it must be ORG or EXCLUDE, is {R.TABLES[name].kind}"


def test_a_carried_table_never_points_into_a_table_that_is_not_in_the_bundle():
    nulled = R.NULLED_COLUMNS
    bad = [
        f"{n}.{fk.parent.name} -> {fk.column.table.name}"
        for n in sorted(CARRIED)
        for fk in T[n].foreign_keys
        if fk.column.table.name not in CARRIED and fk.parent.name not in nulled.get(n, ())
    ]
    assert not bad, f"foreign keys that would dangle on the new server (carry the target, or null the column in NULLED_COLUMNS): {bad}"


def test_nulled_and_redacted_columns_exist_and_the_users_secrets_are_all_covered():
    for table, cols in R.NULLED_COLUMNS.items():
        for c in cols:
            assert c in T[table].c and T[table].c[c].nullable, f"{table}.{c} must exist and be nullable to be nulled"
    for c in R.USER_REDACTIONS:
        assert c in T["users"].c, c
    for must in ("hashed_password", "totp_secret", "password_set_at"):
        assert must in R.USER_REDACTIONS


_SECRETISH = re.compile(r"(secret|token|password|hash|api_key|credential|salt|private|signature|nonce|cipher|encrypt|access_key)", re.I)


def test_no_secret_named_column_is_carried_unredacted():
    # a name that looks like a secret in a carried table must be redacted (users) or named here as not-a-secret, with the reason
    fine = {
        ("workflow_line_definitions", "config_hash"): "a hash of the line's public config, used to see a change",
        ("workflow_line_definition_versions", "config_hash"): "same",
    }
    offenders = []
    for n in sorted(CARRIED):
        for c in T[n].c:
            if _SECRETISH.search(c.name) and (n, c.name) not in fine and not (n == "users" and c.name in R.USER_REDACTIONS):
                offenders.append(f"{n}.{c.name}")
    assert not offenders, f"secret-looking columns in carried tables (exclude the table, redact the column, or list it as fine with a reason): {offenders}"


def test_the_secret_bearing_tables_are_excluded():
    # pinned by name: these hold keys / tokens / credentials, so they must never be carried however the rest of the list changes
    for n in (
        "agent_api_keys", "human_api_keys", "project_api_keys", "org_invites", "doc_share_tokens", "channel_connections", "channel_app_credentials",
        "ga4_connections", "org_generation_connectors", "webhook_configs", "push_devices", "refresh_tokens", "auth_identities", "org_billing_keys",
    ):
        assert R.TABLES[n].kind == R.EXCLUDE, n


def test_a_generated_column_is_never_carried():
    # the database computes it (docs.search_vector) and refuses a written value, so a bundle that held it could not be taken in
    assert "search_vector" not in exportable_columns("docs")
    for n in CARRIED:
        computed = {c.name for c in T[n].c if c.computed is not None}
        assert not computed & set(exportable_columns(n)), n


def test_the_key_usage_ledger_is_named_here_only_as_not_carried():
    assert R.TABLES["agent_api_key_usage_logs"].kind == R.EXCLUDE


def test_encode_value_shapes_and_refuses_unknown_types():
    u = uuid.UUID("12345678-1234-5678-1234-567812345678")
    assert encode_value(u) == str(u)
    assert encode_value(dt.datetime(2026, 12, 7, 1, 2, 3, tzinfo=dt.timezone.utc)) == "2026-12-07T01:02:03+00:00"
    assert encode_value(dt.date(2026, 12, 7)) == "2026-12-07"
    assert encode_value(decimal.Decimal("1.50")) == "1.50"
    assert encode_value(b"\x00\xff") == "AP8="
    assert encode_value({"a": [u, None, 3]}) == {"a": [str(u), None, 3]}
    with pytest.raises(UnencodableValueError):
        encode_value(object())
    with pytest.raises(UnencodableValueError):
        encode_value(float("nan"))
