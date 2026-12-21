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
    assert set(R.JSON_POLICY.values()) <= {R.SCRUB, R.CONTENT, R.DROP, R.SEALED}
    # a person's sealed record is carried as written (the 0493 decision: it stays until the person deletes it); nothing else is sealed
    assert {k for k, p in R.JSON_POLICY.items() if p == R.SEALED} == {("session_records", "envelope")}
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
        # (a carried table may differ only by columns that `UNCARRIED_COLUMNS` leaves out of the bundle)
        assert R.TABLES[t].kind == R.EXCLUDE or (t in columns and t not in tables and set(columns[t]) <= set(R.UNCARRIED_COLUMNS.get(t, {}))), f"{t} differs between main and develop and is carried: a bundle from develop would not fit the app's own server"
    # not vacuous: the tables this tree has and main lacks are exactly the registry lines that name a table main has no model for (a second way to the same list) — on main both are empty
    here, main = shapes()
    assert tables == sorted(n for n in R.TABLES if n in here and n not in main)
    # the same for columns, by a different road: every carried table has exactly the same columns in both trees, and the columns that differ are the ones of excluded tables both trees have
    for n, spec in R.TABLES.items():
        if spec.kind != R.EXCLUDE and n in here:
            # (a column only develop has, in a carried table, is left out of the bundle by `UNCARRIED_COLUMNS` — the bundle's columns are the same in both trees)
            left_out = set(R.UNCARRIED_COLUMNS.get(n, {}))
            assert [c for c in here[n] if c not in left_out] == main.get(n), f"carried table {n} has different columns in main and develop"
    for n, cols_left_out in R.UNCARRIED_COLUMNS.items():
        assert R.TABLES[n].kind != R.EXCLUDE and all(len(why) > 20 for why in cols_left_out.values())
        assert set(cols_left_out) == set(here[n]) - set(main.get(n, ())), f"{n}: the left-out columns are exactly the ones only develop has (a stale line stays after main has the column)"
    assert columns == {n: sorted(set(here[n]) - set(main[n])) for n, spec in sorted(R.TABLES.items()) if (spec.kind == R.EXCLUDE or n in R.UNCARRIED_COLUMNS) and n in here and n in main and set(here[n]) - set(main[n])}


# ---- piece 3: every configuration column was read in the code: it either keeps the strings the code reads, or says why it needs none -----------------------------------------------

def test_every_scrub_column_keeps_strings_or_says_why_it_needs_none():
    scrub = {k for k, p in R.JSON_POLICY.items() if p == R.SCRUB}
    empty = {k for k in scrub if not R.JSON_ALLOWED_KEYS[k]}
    assert set(R.JSON_REVIEWED_EMPTY) == empty, (
        "a configuration column with an empty allow list was never read (or a reviewed one now has keys): "
        f"unreviewed {sorted(empty - set(R.JSON_REVIEWED_EMPTY))} · stale {sorted(set(R.JSON_REVIEWED_EMPTY) - empty)}"
    )
    for k, why in R.JSON_REVIEWED_EMPTY.items():
        assert len(why) > 20, k


def test_every_table_whose_ids_an_allowed_key_may_name_is_carried():
    for t in R.ID_NAMING_TABLES:
        assert t in CARRIED, t


def _scrub(column, doc, ids=frozenset()):
    from app.services.org_transfer.scrub import scrub_json

    out, _ = scrub_json(doc, names=True, allowed=R.JSON_ALLOWED_KEYS[column], blanked={}, valid_ids=frozenset(ids))
    return out


_DOC = "11111111-1111-1111-1111-111111111111"
_OTHER = "99999999-9999-9999-9999-999999999999"

# what the code reads back, per column (the writers and readers are named in the pull request): a string the code reads stays, a string it does not read is blanked
_KEEPS = [
    (("agent_routing_rules", "action"), {"auto_reply_mode": "reply", "side_effects": [{"type": "update_status", "target_status": "done"}, {"type": "auto_assign", "assign_to_role": "dev"}]}),
    (("agent_routing_rules", "conditions"), {"memo_type": "task", "event_params": {"reply_author_role": "po", "review_type": "final"}}),
    (("gate", "neutral_facts"), {"stage": "draft", "stage_role": "Creator", "reason": "ok"}),
    # list item 7: what a decision / merge / recipe gate card reads back (gate-risk.ts · gate-evidence.tsx · approval-request-card.tsx · events.py · gate_service.py:2746)
    (("gate", "neutral_facts"), {"question": "Ship it?", "assumption": "CI is green", "options": ["yes", "no"], "ci_result": "pass", "seed_prediction": "keep", "repo": "owner/name",
                                   "doc_summary": "s", "draft_doc_summary": "d", "channel": "threads", "triggered_by_event": "preset.recipe.x", "draft_author_member_id": _DOC,
                                   "target_external_comment_id": "17890", "currency": "USD"}),
    (("activity_logs", "context"), {"version_id": _DOC, "head_sha": "a" * 40, "initiated_by": "scheduler"}),
    (("agent_hitl_policies", "config"), {"approval_rules": [{"key": "manual_hitl_request", "request_type": "manual", "timeout_class": "fast", "approval_required": True}],
                                          "timeout_classes": [{"key": "fast", "escalation_mode": "notify", "duration_minutes": 5}]}),
    (("agent_watches", "target"), {"repo": "owner/name", "service": "backend", "commit": "b" * 40, "pr": 7}),
    (("channel_post_versions", "channel_payload"), {"title": "A title", "tags": ["x", "y"], "categoryId": "22", "privacyStatus": "public", "thread": ["one", "two"], "subject": "News"}),
    (("entity_references", "proof_payload"), {"conversation_id": _DOC}),
    # a story's chat proof is drawn only if every quoted message keeps its four strings (chat-proof-section.tsx parseSnapshot)
    (("entity_references", "proof_payload"), {"conversation_id": _DOC, "start_message_id": _DOC, "snapshot": [{"message_id": _DOC, "author_id": _DOC, "content": "what was said", "created_at": "2026-12-01T00:00:00+00:00"}]}),
    (("evidence", "payload"), {"kind": "generation_cost", "cost_minor": 120, "event": "reserved", "stage": "storyboard", "recorded_by": "platform", "publication_id": _DOC, "comment_id": _DOC, "sequence": 2}),
    # the production workbench sheets (services/verify.ts)
    (("evidence", "payload"), {"kind": "verification_sheet", "items": [{"name": "Colour", "verdict": "pass", "note": "checked"}]}),
    (("evidence", "payload"), {"kind": "storyboard", "shot_list": [{"shot_no": 1, "angle": "wide", "duration_sec": 3, "desc": "opening"}], "emotion_beats": [{"beat_no": 1, "shot_no": 1, "emotion": "calm"}]}),
    # list item 8 (12-21): the strings a column's code tests or follows, which a null would turn into a silently different behaviour
    (("agent_hitl_requests", "metadata"), {"work_item_id": _DOC, "work_type": "story_status_change", "actor_id": _DOC, "actor_type": "agent"}),
    (("publication_commands", "failure_detail"), {"code": "YOUTUBE_QUOTA_EXCEEDED", "limit_units": 10000, "reset_at": "2026-12-22T08:00:00+00:00", "reset_timezone": "America/Los_Angeles"}),
    (("publication_commands", "failure_detail"), {"code": "CHANNEL_TEXT_TOO_LONG", "max_length": 500, "current_length": 612}),
    (("publication_commands", "failure_detail"), {"code": "YOUTUBE_METADATA_INVALID", "field": "title", "reason": "missing"}),
    (("publication_commands", "failure_detail"), {"code": "CHANNEL_THREAD_UNSUPPORTED", "channel": "instagram"}),
    (("gate", "neutral_facts"), {"kind": "comment_reply", "comment_id": _DOC, "reply_id": _DOC, "target_text_sha256": "c" * 64}),
    (("activity_logs", "context"), {"old_status": "in-progress", "new_status": "done", "fields": ["title", "assignee_id"]}),
    (("evidence", "payload"), {"kind": "concept_brief", "doc": f"[Concept](entity:doc:{_DOC})"}),
    (("evidence", "payload"), {"kind": "animatic", "artifact_id": _DOC, "layout_artifact_id": _DOC}),
    (("evidence", "payload"), {"kind": "material_collection_sheet", "items": [{"tag": "hook", "label": "Opening", "ref": "asset-12"}]}),
    (("event_definitions", "payload_schema"), {"type": "object", "$id": "https://example.test/schema", "$comment": "c", "description": "d", "additionalProperties": False,
                                               "properties": {"a": {"type": "string", "description": "free help text", "contentMediaType": "text/plain"}, "b": {"$ref": "#/$defs/x"}},
                                               "$defs": {"x": {"type": "string", "$anchor": "x"}}}),
    (("workflow_execution_logs", "event_context"), {"event_type": "story.status_changed", "metadata": {"story_id": _DOC}}),
    (("recipe_repeat_schedules", "last_payload_snapshot"), {"channel": "threads", "source_doc_id": _DOC, "previous_output_doc_id": _DOC}),
    (("workflow_line_step_runs", "quorum_policy"), {"type": "count", "count": 2, "reject_policy": "any_reject_blocks"}),
    (("event_definitions", "payload_schema"), {"type": "object", "required": ["stage"], "properties": {"stage": {"type": "string", "enum": ["a", "b"]}}}),
    (("event_definitions", "routing"), {"escalation": {"kind": "payload_field", "member_id_field": "assignee_id"}, "broadcast": {"kind": "server_derived", "target": "agent"}}),
    (("event_definitions", "block_template"), {"blocks": [{"type": "header", "text": "Hello"}, {"type": "actions", "actions": [{"label": "Go", "action": "publish", "definition_key": "org.x.go"}]}]}),
    (("event_definitions", "action_auth"), {"human_only": True, "role": ["org_owner"]}),
    (("event_definitions", "stage_metadata"), {"draft": {"role": "Creator", "action": "write it", "gate": {"type": "approval", "approver": "org_owner"}, "capability": {"kind": "site_post_auto_publish", "channels": ["threads"]}}}),
    (("event_definitions", "role_actor_kinds"), {"Creator": "agent", "Reviewer": "human", "Boss": "either"}),
    (("workflow_line_definition_versions", "config"), {"name": "line", "rollout_mode": "shadow", "steps": [{"step_key": "s1", "from_status": "a", "to_status": "b", "step_type": "gate", "gate_type": "approval",
                                                                                                   "enforcement": "block", "sla_policy": {"timeout_hours": 4, "on_timeout": "escalate", "escalate_to": _DOC}}]}),
    (("workflow_versions", "snapshot"), [{"agent_id": _DOC, "persona_id": _DOC, "deployment_id": _DOC, "match_type": "event", "target_runtime": "claude", "name": "rule",
                                           "conditions": {"event_params": {"new_status": "done"}}, "action": {"side_effects": [{"type": "update_status", "target_status": "done"}]}}]),
]


@pytest.mark.parametrize("column,doc", _KEEPS, ids=[f"{c[0]}.{c[1]}" for c, _ in _KEEPS])
def test_a_column_keeps_what_its_code_reads(column, doc):
    assert _scrub(column, doc, ids={_DOC}) == doc


# list item 7: a string only the data has — read by no backend · web · MCP code — stays blank even in a column that now carries other keys of the same kind
_BLANKS = [
    (("entity_references", "proof_payload"), {"end_message_id": _DOC, "conversation_id": _DOC}, {"end_message_id": None, "conversation_id": _DOC}),
    (("gate", "neutral_facts"), {"pr_result": "merged", "target_text": "someone else's words", "customer_org_name": "Acme", "ci_result": "fail"},
     {"pr_result": None, "target_text": None, "customer_org_name": None, "ci_result": "fail"}),
    (("evidence", "payload"), {"ac": "an acceptance line", "beat": "x", "target": "t", "verdict": "fail"}, {"ac": None, "beat": None, "target": None, "verdict": "fail"}),
    # a free-text key that stays still loses a token-shaped string, whatever the provider's prefix (GitHub: ghp_ · gho_ · ghu_ · ghs_ · ghr_)
    (("gate", "neutral_facts"), {"question": "use " + "gho_" + "a" * 36, "assumption": "use " + "ghs_" + "b" * 36, "reason": "fine"}, {"question": None, "assumption": None, "reason": "fine"}),
    (("agent_project_profiles", "agent_config"), {"provider": "x", "default_runtime": "y", "plugin_version": "1.2.3"}, {"provider": None, "default_runtime": None, "plugin_version": "1.2.3"}),
    (("activity_logs", "context"), {"content_preview": "hello", "message_id": _DOC, "initiated_by": "scheduler"}, {"content_preview": None, "message_id": None, "initiated_by": "scheduler"}),
    # list item 8: next to the keys now carried, a person's own words and a connection that does not come along stay blank
    (("activity_logs", "context"), {"old_status": "todo", "new_status": "done", "reason": "a person wrote this", "note": "and this"}, {"old_status": "todo", "new_status": "done", "reason": None, "note": None}),
    (("gate", "neutral_facts"), {"comment_id": _DOC, "connection_id": _DOC, "target_text": "someone else's words"}, {"comment_id": _DOC, "connection_id": None, "target_text": None}),
    (("agent_hitl_requests", "metadata"), {"work_item_id": _DOC, "snapshot": {"method": "POST", "path": "/api/x", "body_b64": "c2VjcmV0", "sha256": "d" * 64}, "action_key": "story.create"},
     {"work_item_id": _DOC, "snapshot": {"method": None, "path": None, "body_b64": None, "sha256": None}, "action_key": None}),
    (("publication_commands", "failure_detail"), {"code": "X", "provider_error_text": "the provider's own words"}, {"code": "X", "provider_error_text": None}),
    (("publication_commands", "failure_detail"), {"code": "EXTERNAL_PUBLISH_PAUSED", "message": "EXTERNAL_PUBLISH_PAUSED: wait until the customer signs"}, {"code": "EXTERNAL_PUBLISH_PAUSED", "message": None}),
]


@pytest.mark.parametrize("column,doc,expected", _BLANKS, ids=[f"{c[0]}.{c[1]}" for c, _, _ in _BLANKS])
def test_a_string_no_code_reads_stays_blank_next_to_the_keys_that_are_read(column, doc, expected):
    assert _scrub(column, doc, ids={_DOC}) == expected


def test_a_string_the_code_does_not_read_is_blanked_and_an_id_outside_the_organization_is_too():
    # `description` is carried (a null one makes the definition an invalid schema); a `default` is a value nobody reads and a null one is still a schema: it is blanked
    out = _scrub(("event_definitions", "payload_schema"), {"type": "object", "description": "free text", "properties": {"a": {"type": "string", "default": "x"}}})
    assert out == {"type": "object", "description": "free text", "properties": {"a": {"type": "string", "default": None}}}
    out = _scrub(("recipe_repeat_schedules", "last_payload_snapshot"), {"channel": "threads", "source_doc_id": _OTHER}, ids={_DOC})
    assert out == {"channel": "threads", "source_doc_id": None}
    # «every string below this key» still blanks a secret-shaped one and an id outside the organization
    out = _scrub(("agent_routing_rules", "conditions"), {"event_params": {"role": "po", "token": "ghp_" + "a" * 36, "other": _OTHER}}, ids={_DOC})
    assert out["event_params"]["role"] == "po" and out["event_params"]["token"] is None and out["event_params"]["other"] is None
    # «every string» (role_actor_kinds) too
    out = _scrub(("event_definitions", "role_actor_kinds"), {"Creator": "agent", "x": "ghp_" + "a" * 36})
    assert out == {"Creator": "agent", "x": None}


def test_a_column_that_was_read_and_needs_no_string_loses_none_of_what_its_code_reads():
    # the code reads only numbers / booleans from these: the allow list is empty and every number and boolean stays
    for column, doc in (
        (("workflow_versions", "change_summary"), {"added_rules": 1, "removed_rules": 0, "changed_rules": 2}),
        (("workflow_line_step_runs", "risk_snapshot"), {"prod_touch": True, "high_risk": False}),
        (("workflow_line_step_runs", "trust_snapshot"), {"cold_start": True, "hit_rate": 0.5}),
        (("workflow_role_assignments", "delegation_policy"), {"deputy_allowed": True}),
        (("insight_snapshots", "normalized"), {"impressions": 10, "reach": None}),
    ):
        assert _scrub(column, doc) == doc, column


def test_the_buttons_auth_hint_of_a_block_template_is_dropped_because_its_key_is_named_like_a_secret():
    # `block_template.actions[].auth` repeats the restriction that the column `event_definitions.action_auth` holds (and that the server enforces from there — events.py:3059-3076); the
    # key name «auth» is secret-shaped, so the scrubber nulls the hint. Known, harmless loss — pinned so a change is seen.
    doc = {"blocks": [{"type": "actions", "actions": [{"label": "Go", "action": "publish", "definition_key": "org.x.go", "auth": {"human_only": True, "role": ["org_owner"]}}]}]}
    assert _scrub(("event_definitions", "block_template"), doc)["blocks"][0]["actions"][0]["auth"] is None


def test_a_rule_event_parameter_that_names_a_story_keeps_the_story_of_this_organization_only():
    cond = {"event_params": {"story_id": [_DOC, _OTHER], "new_status": ["done"]}}
    out = _scrub(("agent_routing_rules", "conditions"), cond, ids={_DOC})
    assert out == {"event_params": {"story_id": [_DOC, None], "new_status": ["done"]}}


def test_a_link_in_a_configuration_column_keeps_only_its_address_and_one_in_a_content_column_loses_only_the_signed_parameters():
    from app.services.org_transfer.scrub import scrub_json

    # configuration column (an allowed key's free text — title · subject · thread): nobody reviewed what a link in it carries, so the whole query string and fragment go, whatever the names are
    doc = {"title": "read https://c.invalid/p?session=abc&ticket=1&utm_source=x#access_token=zzz now", "subject": "https://c.invalid/cb?refresh_token=opaque&sid=9",
           "thread": ["no query https://c.invalid/p/x.", "https://c.invalid/p#frag", "plain words"], "tags": ["a", "b"]}
    out = _scrub(("channel_post_versions", "channel_payload"), doc)
    assert out == {"title": "read https://c.invalid/p now", "subject": "https://c.invalid/cb", "thread": ["no query https://c.invalid/p/x.", "https://c.invalid/p", "plain words"], "tags": ["a", "b"]}
    for name in ("oauth", "passcode", "session", "sid", "ticket", "otp_value", "pin_value", "x-key", "refreshTokens", "anything_at_all"):
        out = _scrub(("channel_post_versions", "channel_payload"), {"thread": [f"https://c.invalid/cb?{name}=v1&page=2"]})
        assert out == {"thread": ["https://c.invalid/cb"]}, name
    # known limit (fail closed, see scrub.clean_text_links): two markdown links glued with no space are one run of characters — the first keeps its address, the second goes with its query string
    from app.services.org_transfer.scrub import clean_text_links
    assert clean_text_links("[a](https://a.test/p?x=1)[b](https://b.test/q?y=2)", strict=True) == ("[a](https://a.test/p)", 1)
    # a URL inside another URL's query leaves nothing of that query behind; a very long run neither recurses nor slows down
    assert clean_text_links("https://a.test/p?next=(x)[y]https://z.test/a?token=1", strict=True) == ("https://a.test/p", 1)
    assert clean_text_links("https://?token=secret and https://#frag", strict=True) == ("https:// and https://", 2)
    long_tail = "https://a.test/p?x=1" + ")" * 300_000  # trailing punctuation is cut off in one step, not one character at a time
    assert clean_text_links(long_tail, strict=True) == ("https://a.test/p" + ")" * 300_000, 1)
    big = "[l](https://a.test/p?x=1)" * 20000
    assert clean_text_links(big, strict=True) == ("[l](https://a.test/p)", 1)
    # content column (what people wrote): carried as written — only a parameter on the fixed signed-link list goes (as before this piece), the rest of the query stays
    out, n = scrub_json("https://example.test/p?token=abc&tokens=2&sid=9&page=2", names=False)
    assert out == "https://example.test/p?tokens=2&sid=9&page=2" and n == 1
    out, n = scrub_json("see https://example.test/p?X-Amz-Signature=sig&q=1.", names=False)
    assert out == "see https://example.test/p?q=1." and n == 1


def test_a_workflow_line_config_lints_the_same_after_the_scrub_as_before():
    # the publish lint re-runs on an imported draft: a key it reads must survive, or a draft the source refused would pass on the new server (and the other way round)
    from app.services.workflow_line_config import lint_config

    bad = {"name": "line", "steps": [
        {"step_key": "s1", "step_type": "human-gate", "from_status": "a", "to_status": "b", "approval_policy": {"self_approval": "allow_only"}},
        {"step_key": "s2", "step_type": "human-gate", "from_status": "b", "to_status": "c", "approval_policy": {"approvers": ["self"]}, "assignee_policy": {"fallback": "x"},
         "sla_policy": {"on_timeout": "auto_approve"}, "routing_rules": [{"mode": "all", "decision": "auto_route", "catch_all": True, "conditions": [{"field": "risk_level", "op": "eq", "value": "x"}]}],
         "on_approve": {"emit_event": "not_a_known_event"}},
    ]}
    good = {"name": "line", "steps": [{"step_key": "s1", "step_type": "human-gate", "from_status": "a", "to_status": "b", "approval_policy": {"approver_role": "po"}, "assignee_policy": {"fallback_role": "po"}}]}
    for cfg in (bad, good):
        scrubbed = _scrub(("workflow_line_definition_versions", "config"), cfg)
        assert [e["rule"] for e in lint_config(scrubbed)] == [e["rule"] for e in lint_config(cfg)]
    assert {e["rule"] for e in lint_config(bad)} >= {"self_approval_only", "catch_all_auto_route", "high_risk_timeout_auto_approve", "event_not_in_allowlist"}


def test_the_tables_whose_ids_an_allowed_key_names_are_declared():
    # each is named by a key that stays: a post gate's draft_id / version_id (site_posts.py:585 · channel_posts), a repeat schedule's doc ids, a story proof's conversation_id, a routing
    # rule's event_params story / task / goal / sprint ids (rule_evaluator.py:86-94), an evidence row's publication_id / comment_id (x_publish_budget.py:98), a publish gate's version_id
    # (workflow_line_config.py:289), a routing-rule snapshot's deployment_id. A table missing here makes every such id come out blank — silently.
    assert {
        "site_post_drafts", "site_post_versions", "channel_post_drafts", "channel_post_versions", "docs", "conversations", "agent_deployments", "stories", "tasks", "goals", "sprints",
        "channel_publications", "channel_post_comments", "workflow_line_definition_versions", "site_posts", "conversation_messages",
        # list item 8: a reply gate's reply_id · an animatic's / layout's artifact
        "channel_post_comment_replies", "visual_artifacts",
    } <= set(R.ID_NAMING_TABLES)


EXPECTED_LEDGER = {
    "declared foreign key — the database keeps the row there, it names a row; only another organization's row leaves out": 72,
    "a person — an id that names nobody (an erased user) stays as written; another organization's row leaves out": 46,
    "a soft reference to a carried table — an id that names no row stays as written; another organization's row leaves out": 44,
    "typed (id + type) — an id that names no row stays as written, an unknown type word is cut; another organization's row leaves out": 18,
    "not carried (computer setup, connection …) — an id that names no row stays as written; another organization's row leaves out": 4,
}


def test_every_rule_that_can_leave_a_row_out_is_listed_by_what_it_does_with_a_missing_row():
    """story 5154 piece 3b/3c — the ledger of the rules that can leave a row OUT of an export (a required reference — an optional one is written as NULL). By the kind of reference, what
    each does when the id names no row at all and when it names a row of another organization. A new required rule changes these counts and has to be put in the right line here, on
    purpose."""
    from collections import Counter

    from app.services.org_transfer import ref_rules as RR

    kinds = Counter()
    for r in RR.ref_rules():
        if r.nullable:
            continue
        if not r.absent_ok:
            kinds["declared foreign key — the database keeps the row there, it names a row; only another organization's row leaves out"] += 1
        elif r.type_column is not None:
            kinds["typed (id + type) — an id that names no row stays as written, an unknown type word is cut; another organization's row leaves out"] += 1
        elif (r.table, r.column) in RR.EXCLUDED_TARGETS:
            kinds["not carried (computer setup, connection …) — an id that names no row stays as written; another organization's row leaves out"] += 1
        elif set(r.targets) == {"members", "users"}:
            kinds["a person — an id that names nobody (an erased user) stays as written; another organization's row leaves out"] += 1
        else:
            kinds["a soft reference to a carried table — an id that names no row stays as written; another organization's row leaves out"] += 1
    assert dict(kinds) == EXPECTED_LEDGER
    # only what the database enforces (a declared foreign key) cannot name nothing — every other reference may
    assert {(r.table, r.column) for r in RR.ref_rules() if not r.absent_ok} == {(r.table, r.column) for r in RR.ref_rules() if r.declared}


def test_a_proof_item_quoting_a_message_outside_the_organization_loses_its_words_whatever_the_case_of_the_id():
    from app.services.org_transfer.exporter import PROOF_FOREIGN_ITEM, withhold_foreign_proof_items

    item = lambda mid: {"message_id": mid, "author_id": _DOC, "content": "words", "created_at": "2026-12-01T00:00:00+00:00"}
    count: dict[str, int] = {}
    own = "abcdefab-cdef-abcd-efab-cdefabcdefab"  # letters, so that the capital form differs from the lower-case one the id set holds
    out = withhold_foreign_proof_items({"snapshot": [item("FEDCBAFE-DCBA-FEDC-BAFE-DCBAFEDCBAFE"), item(own.upper()), item(_OTHER), "stray", {"content": "no id"}, item("not-an-id")]}, frozenset({own}), count)
    gone = {"message_id": out["snapshot"][0]["message_id"], "author_id": None, "content": None, "created_at": None}
    assert out["snapshot"][0] == gone and out["snapshot"][2]["content"] is None and out["snapshot"][2]["author_id"] is None
    assert out["snapshot"][1]["content"] == "words"                      # an own message in capitals is still its
    assert out["snapshot"][3] == "stray"                                    # not an item at all: the scrubber blanks it
    assert out["snapshot"][4] == {"content": None, "author_id": None, "created_at": None}   # no id: not proven to be ours
    assert out["snapshot"][5] == {**item("not-an-id"), "content": None, "author_id": None, "created_at": None}
    assert count == {PROOF_FOREIGN_ITEM: 4}
    assert withhold_foreign_proof_items({"conversation_id": _DOC}, frozenset(), count) == {"conversation_id": _DOC} and withhold_foreign_proof_items(None, frozenset(), count) is None


# ---- list item 8: a null where JSON Schema wants a string is not a schema ----------------------------------------------------------------------------------------------------------

def _string_keywords_of_the_metaschema() -> set[str]:
    """every keyword of the JSON Schema 2020-12 metaschema that takes a plain string AND is refused when that string becomes null (the scrub's answer for a string it does not keep) — found by asking
    the validator, not by a list kept here. `default` · `examples` · `const` accept both, so a null there is still a schema and they are not in this set."""
    from jsonschema import Draft202012Validator as V
    from jsonschema_specifications import REGISTRY

    base = "https://json-schema.org/draft/2020-12/"
    keywords: set[str] = set()
    for part in V.META_SCHEMA["allOf"]:
        keywords.update(REGISTRY.get_or_retrieve(base + part["$ref"]).value.contents.get("properties", {}))
    def refused(value) -> bool:
        try:
            V.check_schema({"type": "object", k: value})
        except Exception:
            return True
        return False

    out = set()
    for k in keywords:
        if not refused("x") and refused(None):
            out.add(k)
    return out


def test_every_keyword_a_json_schema_takes_a_string_for_is_carried_so_a_moved_definition_is_still_a_schema():
    from jsonschema import Draft202012Validator as V

    allowed = R.JSON_ALLOWED_KEYS[("event_definitions", "payload_schema")]
    strings = _string_keywords_of_the_metaschema()
    assert {"description", "title", "$ref", "$id", "$comment"} <= strings  # the probe finds the ones we know of, so an empty probe cannot pass this vacuously
    # the keywords whose string is NOT a word of the schema's own: a value nobody can point at (`default` and `examples` take any JSON, so they are not in `strings`)
    missing = sorted(strings - allowed)
    assert not missing, f"a definition that uses {missing} would come out as an invalid schema (null), and an event could not be published with it"
    # and the proof by use: a schema that uses every one of them is still a schema after the scrub
    schema = {"type": "object", "additionalProperties": False, "properties": {"a": {"type": "string"}}}
    for k in sorted(strings):
        schema = {**schema, k: "#/properties/a" if k.endswith("Ref") or k == "$ref" else "x"}
    assert _scrub(("event_definitions", "payload_schema"), schema) == schema
    V.check_schema(_scrub(("event_definitions", "payload_schema"), schema))


def test_a_json_schema_whose_description_became_null_is_refused_by_the_validator_which_is_why_it_is_carried():
    from jsonschema import Draft202012Validator as V
    from jsonschema.exceptions import SchemaError

    with pytest.raises(SchemaError):
        V.check_schema({"type": "object", "description": None})
    with pytest.raises(SchemaError):
        V.check_schema({"type": "object", "properties": {"a": {"type": "string", "title": None}}})


def test_a_mention_token_naming_a_row_outside_the_organization_is_blanked_whole_and_one_naming_its_own_is_kept():
    col = ("evidence", "payload")
    own = f"[Concept](entity:doc:{_DOC})"
    assert _scrub(col, {"kind": "concept_approval", "doc": own}, ids={_DOC}) == {"kind": "concept_approval", "doc": own}
    foreign = f"[Concept](entity:doc:{_OTHER})"
    assert _scrub(col, {"kind": "concept_approval", "doc": foreign}, ids={_DOC}) == {"kind": "concept_approval", "doc": None}
    # a sentence that names one of its own and one foreign: the whole string goes (a half-blanked sentence would still carry the foreign id)
    assert _scrub(col, {"doc": f"{own} and {foreign}"}, ids={_DOC}) == {"doc": None}
    # words that only look like it are left alone
    assert _scrub(col, {"doc": "see entity:doc: for details"}, ids={_DOC}) == {"doc": "see entity:doc: for details"}

