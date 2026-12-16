"""story 5154 piece 1 — the bundle's table list is complete, consistent and cannot carry a secret (no database needed)."""
from __future__ import annotations

import datetime as dt
import functools
import json
import pathlib
import subprocess
import sys
import decimal
import re
import uuid

import pytest

import app.models  # noqa: F401  (registers every table on Base.metadata)
from app.core.database import Base
from app.services.org_transfer import registry as R
from app.services.org_transfer.registry import exportable_columns
from app.services.org_transfer.encode import UnencodableValueError, encode_value



@functools.lru_cache(maxsize=1)
def tables_the_server_loads() -> frozenset[str]:
    """the tables `import app.models` puts on the metadata, read in a clean child process. Other tests in the same pytest process add throw-away tables of their own to the shared `Base.metadata` (test_2255 declares `test_2662_ac2_positive_control`), so reading the live metadata made this guard red or green by which tests ran before it."""
    out = subprocess.run(
        [sys.executable, "-c", "import json, app.models; from app.core.database import Base; print(json.dumps(sorted(Base.metadata.tables)))"],
        cwd=pathlib.Path(__file__).resolve().parents[1], capture_output=True, text=True, check=True,
    ).stdout
    return frozenset(json.loads(out.strip().splitlines()[-1]))


class _ServerTables(dict):
    """`T[name]` / `T.items()` over the server's tables only"""

    def __init__(self) -> None:
        live = Base.metadata.tables
        super().__init__({n: live[n] for n in tables_the_server_loads()})


T = _ServerTables()


def table_list_gaps() -> tuple[list[str], list[str]]:
    return R.table_list_gaps(tables_the_server_loads())
CARRIED = {n for n, s in R.TABLES.items() if s.kind != R.EXCLUDE}


def test_every_table_the_models_declare_has_exactly_one_line():
    missing, unknown = table_list_gaps()
    assert not missing, f"tables with no line in org_transfer/registry.py (carry them or exclude them with a reason): {missing}"
    assert not unknown, f"registry CARRIES tables that no model declares (an exclusion line may name a table only the other tree has): {unknown}"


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


def test_every_json_column_of_a_carried_table_has_a_policy():
    # a configuration column takes any JSON (a deployment's `config` took an `api_key`): each one says how it is carried — as written, with secrets blanked, or not at all
    json_cols = {(n, c.name) for n in CARRIED for c in T[n].c if type(c.type).__name__ in ("JSON", "JSONB")}
    assert json_cols == set(R.JSON_POLICY), (sorted(json_cols - set(R.JSON_POLICY)), sorted(set(R.JSON_POLICY) - json_cols))
    assert set(R.JSON_POLICY.values()) <= {R.SCRUB, R.CONTENT, R.DROP}
    for k in (("agent_deployments", "config"), ("agent_personas", "config"), ("agent_project_profiles", "agent_config"), ("workflow_versions", "snapshot")):
        assert R.JSON_POLICY[k] == R.SCRUB, k
    # the connector registry holds settings the server already refuses to name like a secret: content
    assert R.JSON_POLICY[("org_connector_registry", "org_config")] == R.CONTENT
    # every SCRUB column has an allow list (possibly empty = no string carried), and the agent-settings columns have one the code fills
    assert set(R.JSON_ALLOWED_KEYS) == {k for k, p in R.JSON_POLICY.items() if p == R.SCRUB}
    for k in (("agent_deployments", "config"), ("agent_personas", "config"), ("agent_project_profiles", "agent_config"), ("agent_routing_rules", "action")):
        assert R.JSON_ALLOWED_KEYS[k], k


def test_every_reference_column_has_a_rule_or_is_acknowledged_with_a_reason():
    from app.services.org_transfer.ref_rules import UNCHECKED_ACKNOWLEDGED, ref_rules, unchecked_soft_columns

    covered = {(r.table, r.column) for r in ref_rules()}
    # every declared foreign key into a carried table is covered
    for n in CARRIED:
        if n == "users":
            continue
        for fk in T[n].foreign_keys:
            if fk.column.table.name in CARRIED:
                assert (n, fk.parent.name) in covered, f"{n}.{fk.parent.name} points at {fk.column.table.name} and no rule checks it"
    # every other uuid column is covered by a soft rule, or stands in the acknowledged list with its reason
    assert sorted(set(unchecked_soft_columns()) - set(UNCHECKED_ACKNOWLEDGED)) == [], "a new uuid column: read it and give it a rule or an acknowledged reason"
    assert sorted(set(UNCHECKED_ACKNOWLEDGED) - set(unchecked_soft_columns())) == [], "stale acknowledgement"
    assert all(UNCHECKED_ACKNOWLEDGED.values())


def test_every_reference_class_is_pinned_by_what_it_points_at():
    from app.services.org_transfer import ref_rules as RR

    # a typed column names its type column in the same table, and every type word lands on a carried table
    for (t, c), tcol in RR.TYPED_REFS.items():
        assert t in CARRIED and c in T[t].c and tcol in T[t].c, (t, c, tcol)
    assert set(RR.ENTITY_TABLE.values()) <= CARRIED
    # a column that points into a table the bundle does not carry: that table is excluded on purpose and has an organization column to check the id by
    for (t, c), target in RR.EXCLUDED_TARGETS.items():
        assert c in T[t].c and R.TABLES[target].kind == R.EXCLUDE and "org_id" in T[target].c, (t, c, target)
    # the acknowledged list holds only what cannot name another organization's row: ids the application mints, and ids inside tables with no organization column — never a
    # column with a declared foreign key, and never a column of a person or a project
    for key, reason in RR.UNCHECKED_ACKNOWLEDGED.items():
        t, c = key.split(".")
        assert not T[t].c[c].foreign_keys, key
        assert reason in (RR.MINTED, RR.CLIENT_MINTED), key
        assert not c.endswith(("member_id", "user_id", "project_id")) and c not in RR.PERSON_COLUMNS and c not in ("created_by", "allowed_id", "entity_id", "target_id", "source_id"), key


def test_the_scrubber_blanks_secret_keys_and_credential_shapes_and_keeps_settings():
    from app.services.org_transfer.scrub import scrub_json

    v, n = scrub_json({"api_key": "x", "model": "m", "max_tokens": 4096, "nested": {"Authorization": "Bearer abc", "ok": [1, {"client_secret": "s"}]}, "note": "see sk-" + "a" * 30, "token_limit": 5})
    assert v == {"api_key": None, "model": "m", "max_tokens": 4096, "nested": {"Authorization": None, "ok": [1, {"client_secret": None}]}, "note": None, "token_limit": 5}
    assert n == 4
    assert scrub_json({"a": [1, "plain"]}) == ({"a": [1, "plain"]}, 0)
    # the same key in another spelling, and the name/value pair form
    assert scrub_json({"apiKey": "x", "API-KEY": "y", "Client Secret": "z"}) == ({"apiKey": None, "API-KEY": None, "Client Secret": None}, 3)
    v, n = scrub_json([{"key": "api_key", "value": "opaque"}, {"name": "REGION", "value": "kr"}])
    assert v == [{"key": "api_key", "value": None}, {"name": "REGION", "value": "kr"}] and n == 1
    # the short names, command-line flags, links with a password in them, and signed links
    v, n = scrub_json({"pwd": "p", "auth": "x", "args": ["--token=abc", "--verbose"], "url": "https://u:pass@example.test/x", "ok": "https://example.test/a?page=2"})
    assert v == {"pwd": None, "auth": None, "args": [None, "--verbose"], "url": None, "ok": "https://example.test/a?page=2"} and n == 4
    signed = "https://storage.googleapis.com/b/o.png?X-Goog-Algorithm=G&X-Goog-Signature=abc&v=1#f"
    assert scrub_json({"url": signed}, names=False) == ({"url": "https://storage.googleapis.com/b/o.png?v=1#f"}, 1)
    assert scrub_json("https://example.test/a?X-Amz-Signature=z", names=False) == ("https://example.test/a", 1)
    # content columns keep their key names (names=False); ordinary words are not credentials
    assert scrub_json({"token": "kept", "text": "Basic knowledge of tokens"}, names=False) == ({"token": "kept", "text": "Basic knowledge of tokens"}, 0)
    # a value that stays under an allowed key is still checked: an alphabetic Bearer value, and a link signed with an hmac
    assert scrub_json({"status": "Bearer abcdefghijklmnopq"}, allowed=frozenset({"status"})) == ({"status": None}, 1)
    assert scrub_json("https://s.example/f?expires=1&hmac=abcdef123456", names=False) == ("https://s.example/f?expires=1", 1)
    # an id under an allowed key must be one of this organization's: another organization's stays home
    mine, theirs = "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"
    b2: dict[str, int] = {}
    v, n = scrub_json({"project_id": mine, "forward": theirs, "note": "x"}, allowed=frozenset({"project_id", "forward"}), valid_ids=frozenset({mine}), blanked=b2)
    assert v == {"project_id": mine, "forward": None, "note": None} and b2 == {"forward (an id outside this organization)": 1, "note": 1}
    # a signed link inside a sentence loses its signature too
    assert scrub_json({"c": "get https://s.example/f?X-Goog-Signature=SECRET&v=1."}, names=False) == ({"c": "get https://s.example/f?v=1."}, 1)
    # a content column carries its words as written — even one that looks like a key; only the signature of a signed link is taken out
    assert scrub_json({"text": "sk-" + "a" * 30}, names=False) == ({"text": "sk-" + "a" * 30}, 0)
    # a configuration column is an allow list: a string stays only under a key the code reads (a list takes its key); numbers / true / false / null stay; names are counted, never values
    b: dict[str, int] = {}
    v, n = scrub_json({"status": "ok", "model": "gpt", "n": 3, "on": True, "deep": {"status": ["a", "b"], "x": "y"}}, allowed=frozenset({"status"}), blanked=b)
    assert v == {"status": "ok", "model": None, "n": 3, "on": True, "deep": {"status": ["a", "b"], "x": None}} and n == 2 and b == {"model": 1, "x": 1}
    assert scrub_json({"status": "sk-" + "a" * 30}, allowed=frozenset({"status"})) == ({"status": None}, 1)  # the shape rules still run on what stays
    assert scrub_json("top level text", allowed=frozenset({"status"}))[0] is None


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


def test_a_table_another_test_puts_on_the_shared_metadata_does_not_move_the_table_list_guard():
    import sqlalchemy as sa

    t = sa.Table("test_5154_throwaway_polluter", Base.metadata, sa.Column("id", sa.Integer, primary_key=True))
    try:
        assert t.name in Base.metadata.tables
        assert table_list_gaps() == ([], []), "a throw-away table on the shared metadata must not count as a table the models declare"
        assert t.name not in _ServerTables()
    finally:
        Base.metadata.remove(t)


# ---- one registry file serves two trees (story 5154 piece 2): main lacks tables develop has --------------------------------------------------------------------------------
# Measured 12-16 by running these tests on main's models with develop's org_transfer on top: the tests failed on «registry lines for tables that no model declares» for
# billing_payment_attempts · wp_exchange_ids · wp_sessions — all three «not carried» lines. The functions below take the table set as an argument, so the cases run in one tree.

def _excluded_name() -> str:
    return next(n for n, s in R.TABLES.items() if s.kind == R.EXCLUDE)


def _carried_name() -> str:
    return next(n for n, s in sorted(R.TABLES.items()) if s.kind == R.ORG)


def test_a_tree_without_a_table_the_registry_excludes_is_fine():
    server = set(tables_the_server_loads()) - {_excluded_name()}
    assert R.table_list_gaps(server) == ([], [])


def test_a_tree_without_a_table_the_registry_carries_is_a_fault():
    gone = _carried_name()
    server = set(tables_the_server_loads()) - {gone}
    assert R.table_list_gaps(server) == ([], [gone])


def test_a_table_the_registry_does_not_name_is_still_a_leak():
    server = set(tables_the_server_loads()) | {"a_new_table_nobody_classified"}
    assert R.table_list_gaps(server) == (["a_new_table_nobody_classified"], [])


def _tree_without(monkeypatch, name: str) -> None:
    """the exporter reads `Base.metadata.tables`, which is read-only: give it a stand-in metadata that lacks one table"""
    import types

    from app.services.org_transfer import exporter

    rest = {n: t for n, t in Base.metadata.tables.items() if n != name}
    monkeypatch.setattr(exporter, "Base", types.SimpleNamespace(metadata=types.SimpleNamespace(tables=rest)))


def test_the_exporter_names_only_excluded_tables_this_tree_has(monkeypatch):
    from app.services.org_transfer import exporter

    name = _excluded_name()
    assert name in exporter.excluded_in_this_tree()
    _tree_without(monkeypatch, name)  # this tree has no model for it
    assert name not in exporter.excluded_in_this_tree()


def test_the_exporter_refuses_a_carried_table_the_tree_has_no_model_for(monkeypatch):
    from app.services.org_transfer import exporter

    _tree_without(monkeypatch, _carried_name())
    with pytest.raises(RuntimeError, match="models do not declare"):
        exporter.carried_tables()


def test_every_difference_between_main_and_develop_sits_in_a_table_the_bundle_does_not_carry():
    """no database needed: develop's models against main's (tests/fixtures/main_model_shape.json). A table or column only one tree has must be in a table the registry does not carry, or
    a bundle made on develop would not fit the app's own server (which runs main)."""
    from tests.org_transfer_tree_shape import develop_vs_main, shapes

    tables, columns = develop_vs_main()
    for t in list(columns) + tables:
        assert R.TABLES[t].kind == R.EXCLUDE, f"{t} differs between main and develop and is carried: a bundle from develop would not fit the app's own server"
    # not vacuous: the tables this tree has and main lacks are exactly the registry lines that name a table main has no model for (a second way to the same list) — on main both are empty
    here, main = shapes()
    assert tables == sorted(n for n in R.TABLES if n in here and n not in main)
    # the same for columns, by a different road: every carried table has exactly the same columns in both trees, and the columns that differ are the ones of excluded tables both trees have
    for n, spec in R.TABLES.items():
        if spec.kind != R.EXCLUDE and n in here:
            assert here[n] == main.get(n), f"carried table {n} has different columns in main and develop"
    assert columns == {n: sorted(set(here[n]) - set(main[n])) for n, spec in sorted(R.TABLES.items()) if spec.kind == R.EXCLUDE and n in here and n in main and set(here[n]) - set(main[n])}
