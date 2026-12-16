"""[SID:5153 · piece A] the allow-table CONTRACT of the work-space gateway: `contracts/wp-gateway-allow-v1.json`.

The file is the CLOSED list of what the second computer's screens may carry to the main computer's web port. This test is the other side of it: it reads the real route tree
(`apps/web/src/app/api/**/route.ts`) and the real server models, and fails when the two drift.

RED when: a route file appears (or loses a method) that the file does not classify · a row names a route that does not exist · a server model gets a field the file does not classify
(a new field needs a decision) · a field the file rejects (`created_by` · `allow_shrink` · `force_overwrite` · the server-only message fields) moves into `allowed` · a row has a blank cell
but is `active` · a gate · organization · share · transition · bulk … route becomes a row · the reference matcher mixes a static path with `{id}`, accepts a trailing slash · other case ·
an encoded path, or carries a method the row does not name.

Nothing here runs a request against a server: the file records what was READ.
"""
from __future__ import annotations

import json
import os
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
CONTRACT = ROOT / "contracts" / "wp-gateway-allow-v1.json"
API_ROOT = ROOT / "apps" / "web" / "src" / "app" / "api"
METHODS = ("GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS")
CELLS_READ = ("query", "response_kind")
CELLS_WRITE = ("response_kind", "idempotency")


def _load() -> dict:
    return json.loads(CONTRACT.read_text(encoding="utf-8"))


def _brace(path: str) -> str:
    return re.sub(r"\[([A-Za-z_]+)\]", r"{\1}", path)


def _inventory() -> set[tuple[str, str]]:
    """every (method, path) the web port's file tree can answer — the same words the contract uses (`{id}` for `[id]`)."""
    inv: set[tuple[str, str]] = set()
    for dirpath, _dirs, files in os.walk(API_ROOT):
        for name in files:
            if name not in ("route.ts", "route.tsx", "route.js"):
                continue
            text = Path(dirpath, name).read_text(encoding="utf-8")
            found = set(re.findall(r"export\s+(?:async\s+)?function\s+(" + "|".join(METHODS) + r")\b", text))
            found |= set(re.findall(r"export\s+const\s+(" + "|".join(METHODS) + r")\b", text))
            rel = "/api/" + os.path.relpath(dirpath, API_ROOT).replace(os.sep, "/")
            if Path(dirpath) == API_ROOT:
                rel = "/api"
            for m in found:
                inv.add((m, _brace(rel)))
    return inv


def _group(path: str) -> str:
    parts = path.split("/")
    return parts[2] if len(parts) > 2 else ""


# ---- the reference matcher the words of the file are meant to give: (method, canonical path) -> row | None --------------------------------------------------------------
_CANON = re.compile(r"^/[A-Za-z0-9_\-/.{}]*$")


def match_row(contract: dict, method: str, path: str) -> dict | None:
    """the path is NOT decoded (a `%` is refused) · no trailing slash · exact case · a static segment beats `{id}` ACROSS THE WHOLE TREE — rows, named exclusions and every method —
    so `PATCH /api/stories/bulk` never lands on the `{id}` row; the method must be the row's own."""
    if "%" in path or "?" in path or "#" in path or "\\" in path or not _CANON.match(path) or (len(path) > 1 and path.endswith("/")) or "//" in path or "/./" in path or "/../" in path:
        return None
    segs = path.split("/")
    best: tuple[int, dict, bool] | None = None
    candidates = [(r, True) for r in contract["allow"]] + [(r, False) for r in contract["excluded_routes"]]
    for row, is_row in candidates:
        rsegs = row["path"].split("/")
        if len(rsegs) != len(segs):
            continue
        score = 0
        ok = True
        for r, s in zip(rsegs, segs):
            if r.startswith("{") and r.endswith("}"):
                if s == "" or s.startswith("{"):
                    ok = False
                    break
            elif r == s:
                score += 1
            else:
                ok = False
                break
        if ok and (best is None or score > best[0]):
            best = (score, row, is_row)
    if best is None or not best[2] or best[1]["method"] != method:
        # the best template is an exclusion or belongs to another method: a lower-scoring `{id}` row of the right method is NOT used when a static route took the path
        if best is not None and not (best[2] and best[1]["method"] == method):
            same_score = [
                (row, is_row) for row, is_row in candidates
                if row["method"] == method and is_row and len(row["path"].split("/")) == len(segs) and _template_matches(row["path"], segs, best[0])
            ]
            return same_score[0][0] if same_score else None
        return None
    return best[1]


def _template_matches(template: str, segs: list[str], score: int) -> bool:
    """a row of the right method that matches with the same static score as the best template (so a tie is allowed, a lower score is not)."""
    rsegs = template.split("/")
    s2 = 0
    for r, s in zip(rsegs, segs):
        if r.startswith("{") and r.endswith("}"):
            if s == "" or s.startswith("{"):
                return False
        elif r == s:
            s2 += 1
        else:
            return False
    return s2 >= score


def carries(contract: dict, method: str, path: str) -> bool:
    row = match_row(contract, method, path)
    return bool(row and row["active"] and not row["blank_cells"])


# ---- the tests -------------------------------------------------------------------------------------------------------------------------------------------------------------
def test_every_row_is_a_real_route_and_every_route_is_classified():
    c = _load()
    inv = _inventory()
    rows = {(r["method"], r["path"]) for r in c["allow"]}
    excl = {(r["method"], r["path"]) for r in c["excluded_routes"]}
    assert len(rows) == len(c["allow"]), "a row is named twice"
    assert not (rows & excl), f"a route is both a row and excluded: {sorted(rows & excl)}"
    assert not (set(c["allowed_groups"]) & set(c["excluded_groups"])), "a group is both allowed and excluded"
    assert rows <= inv, f"a row names a route (or a method) the web port does not have: {sorted(rows - inv)}"
    assert excl <= inv, f"excluded_routes names a route that is gone — drop it: {sorted(excl - inv)}"
    for m, p in sorted(inv):
        g = _group(p)
        if g in c["allowed_groups"]:
            assert (m, p) in rows or (m, p) in excl, f"new route in an allowed group is not classified (a row or an exclusion): {m} {p}"
        else:
            assert g in c["excluded_groups"], f"new api group is not classified (allowed or excluded): {g}"
    for g in c["excluded_groups"]:
        assert any(_group(p) == g for _m, p in inv), f"excluded group {g} is gone from the tree — drop it"
    for g in c["allowed_groups"]:
        assert any(_group(p) == g for _m, p in inv), f"allowed group {g} is gone from the tree"


def _required_cells(c: dict, r: dict) -> tuple[str, ...]:
    """the cells a row needs: the base cells, plus `resource_scope_check` when the path names a resource id or the allowed body names a linked id."""
    base = CELLS_WRITE if r["kind"] == "write" else CELLS_READ
    links = set(c["link_fields"])
    needs_scope = "{" in r["path"] or bool(r["kind"] == "write" and links & set(r["body"]["allowed"]))
    return base + (("resource_scope_check",) if needs_scope else ())


def test_a_row_with_a_blank_cell_is_never_active():
    c = _load()
    for r in c["allow"]:
        cells = _required_cells(c, r)
        blank = sorted(k for k in cells if r.get(k) is None)
        assert sorted(r["blank_cells"]) == blank, f'{r["method"]} {r["path"]}: blank_cells {r["blank_cells"]} != the cells that are null {blank}'
        assert r["active"] == (not blank), f'{r["method"]} {r["path"]}: active must be exactly «no blank cell»'
        if "resource_scope_check" not in cells:
            assert r.get("resource_scope_check") == "n/a", f'{r["method"]} {r["path"]}: a row with no resource id says n/a'
    assert c["active_rows"] == sum(1 for r in c["allow"] if r["active"])
    for key in ("GET /api/stories/{id}", "PATCH /api/stories/{id}"):
        assert key in c["resource_scope_notes"], f"the read fact for {key} must stay recorded"


def test_no_gate_organization_share_transition_or_bulk_route_is_a_row():
    """T23a (the part the file can say): every word of `forbidden_path_words` is outside the table; a group that carries gate writes is an excluded group."""
    c = _load()
    words = set(c["forbidden_path_words"])
    for r in c["allow"]:
        segs = set(r["path"].split("/"))
        assert not (segs & words), f'{r["method"]} {r["path"]} carries a forbidden word {sorted(segs & words)}'
        assert r["method"] != "DELETE", f'{r["path"]}: v1 carries no delete'
    inv = _inventory()
    for g in ("gates", "organizations", "agents", "invites", "remote-devices", "push", "webhooks", "integrations", "v1", "auth", "desktop"):
        if any(_group(p) == g for _m, p in inv):
            assert g in c["excluded_groups"], f"{g} routes exist and must be an excluded group"
    # inside the allowed groups: the routes that open a gate or a share or reorder stay named exclusions
    must_be_excluded = {
        ("POST", "/api/stories/{id}/request-verification"), ("POST", "/api/docs/{id}/transition"), ("GET", "/api/docs/{id}/share"), ("POST", "/api/docs/{id}/share"),
        ("PATCH", "/api/stories/bulk"), ("POST", "/api/docs/reorder"), ("DELETE", "/api/stories/{id}"), ("DELETE", "/api/docs/{id}"), ("POST", "/api/conversations"),
        ("PATCH", "/api/conversations/{conversation_id}"), ("POST", "/api/conversations/{conversation_id}/participants"), ("POST", "/api/stories/{id}/workflow-line/withdraw"),
    }
    excl = {(r["method"], r["path"]) for r in c["excluded_routes"]}
    assert must_be_excluded <= excl, f"must stay excluded: {sorted(must_be_excluded - excl)}"


def _backend_route(app, method: str, path: str):
    for route in app.routes:
        if getattr(route, "path", None) == path and method in (getattr(route, "methods", None) or set()):
            return route
    return None


@pytest.fixture(scope="module")
def backend_app():
    os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://x:x@localhost/x")
    from app.main import app

    return app


def _zod_keys(path: str, name: str) -> list[str]:
    text = (ROOT / path).read_text(encoding="utf-8")
    m = re.search(r"export const " + name + r"\s*=\s*z\.object\(\{\n(.*?)\n\}\)", text, re.S)
    assert m, f"{name} not found in {path}"
    return re.findall(r"^  ([A-Za-z_]+):", m.group(1), re.M)


def test_every_body_field_of_a_write_row_is_classified_against_the_real_model(backend_app):
    c = _load()
    import importlib

    seen_models = seen_zod = 0
    for r in c["allow"]:
        if r["kind"] != "write":
            continue
        body, chain = r["body"], r["web_chain"]
        allowed, scope, rejected = set(body["allowed"]), set(body["scope_bound"]), set(body["rejected"])
        assert not (allowed & scope) and not (allowed & rejected) and not (scope & rejected), f'{r["path"]}: a field is in two classes'
        assert all(body["rejected"][k] for k in rejected), f'{r["path"]}: a rejected field has no reason'
        route = _backend_route(backend_app, r["method"], r["backend_path"])
        assert route is not None, f'{r["method"]} {r["backend_path"]} is not a server route'
        # the web route file really is the chain the row names
        web_file = API_ROOT / (r["path"][len("/api/"):].replace("{", "[").replace("}", "]")) / "route.ts"
        web_text = web_file.read_text(encoding="utf-8")
        handler = re.search(r"export\s+(?:async\s+)?function\s+" + r["method"] + r"\b(.*?)(?=\nexport\s|\Z)", web_text, re.S)
        assert handler, f"{web_file}: no {r['method']} handler"
        htext = re.sub(r"//[^\n]*", "", re.sub(r"/\*.*?\*/", "", handler.group(1), flags=re.S))  # comments name functions too
        if chain["kind"] == "proxy":
            assert "proxyToFastapi" in htext and chain.get("file") is None, f'{r["method"]} {r["path"]}: the file says proxy, the handler is not a plain proxy'
            assert "Service(" not in htext and ".safeParse(" not in htext and "parseBody(" not in htext, f'{r["method"]} {r["path"]}: the proxy handler also parses or calls a service'
        else:
            assert chain["schema"] in htext and ("Service(" in htext or "parseBody(" in htext), f'{r["method"]} {r["path"]}: the file says zod {chain["schema"]}, the handler does not use it'
            assert "proxyToFastapi" not in htext, f'{r["method"]} {r["path"]}: a zod row whose handler proxies the raw body'
        if chain["kind"] == "zod":
            keys = set(_zod_keys(chain["file"], chain["schema"]))
            assert body["model"] == "zod:" + chain["file"] + "#" + chain["schema"]
            assert keys <= allowed | scope | rejected, f'{r["method"]} {r["path"]}: zod keys the file does not classify {sorted(keys - (allowed | scope | rejected))}'
            assert allowed <= keys, f'{r["method"]} {r["path"]}: allowed fields the web zod schema drops (a false promise): {sorted(allowed - keys)}'
            assert rejected <= keys, f'{r["method"]} {r["path"]}: rejected names not in the zod schema: {sorted(rejected - keys)}'
            seen_zod += 1
        elif body["model"]:
            mod, name = body["model"].split(":")
            model = getattr(importlib.import_module(mod), name)
            fields = set(model.model_fields)
            assert fields == allowed | scope | rejected, (
                f'{r["method"]} {r["path"]}: the server model {name} has fields the file does not classify {sorted(fields - (allowed | scope | rejected))} '
                f'or the file names fields the model lacks {sorted((allowed | scope | rejected) - fields)}'
            )
            ann = [p for p in route.dependant.body_params]
            assert len(ann) == 1, f'{r["path"]}: expected one body model'
            got = getattr(ann[0], "type_", None) or ann[0].field_info.annotation
            assert got is model or issubclass(got, model) or issubclass(model, got), f'{r["path"]}: the server route takes {got}, the file says {model}'
            seen_models += 1
        else:
            names = {p.name for p in route.dependant.body_params}
            assert names == allowed, f'{r["method"]} {r["path"]}: the server takes body fields {sorted(names)}, the file allows {sorted(allowed)}'
    assert seen_models >= 5 and seen_zod == 3


def test_the_fields_that_would_widen_the_baseline_stay_rejected():
    c = _load()
    by = {(r["method"], r["path"]): r["body"] for r in c["allow"] if r["kind"] == "write"}
    msg = by[("POST", "/api/conversations/{conversation_id}/messages")]
    for f in ("event_context", "card", "delivery_member_ids", "attachments", "blocks", "preset", "values", "corrects"):
        assert f in msg["rejected"], f"message field {f} must stay rejected"
    for key in (("POST", "/api/stories"), ("POST", "/api/docs")):
        assert set(by[key]["scope_bound"]) == {"project_id", "org_id"}, f"{key}: the scope fields are bound to the binding scope, never free"
        assert not ({"project_id", "org_id"} & set(by[key]["allowed"]))
    assert "force_overwrite" in by[("PATCH", "/api/stories/{id}")]["rejected"]
    for f in ("allow_shrink", "force_overwrite"):
        assert f in by[("PATCH", "/api/docs/{id}")]["rejected"], f"{f} switches a server safety off"
    for key, body in by.items():
        # the gateway refuses every key outside `allowed` + `scope_bound`; these must never be in them
        for f in ("created_by", "allow_shrink", "force_overwrite", "is_excluded", "event_context", "card", "delivery_member_ids"):
            assert f not in body["allowed"] and f not in body["scope_bound"], f"{key}: {f} must never be allowed"
    assert "status" in by[("PATCH", "/api/stories/{id}")]["rejected"], "a status change goes only through the status row"
    assert "assignee_id" in by[("POST", "/api/stories")]["rejected"] and "assignee_id" in by[("PATCH", "/api/stories/{id}")]["rejected"]
    assert "is_folder" in by[("POST", "/api/docs")]["rejected"]
    # a card answer carries the press value and nothing else (the server model forbids extras too)
    assert by[("POST", "/api/conversations/{conversation_id}/messages/{message_id}/blocks/{block_index}/answer")]["allowed"] == ["value"]
    # no write row carries more than the design's upload cap
    assert all(r["body_cap_bytes"] == 16358 for r in c["allow"] if r["kind"] == "write")


@pytest.mark.parametrize(
    "method,path,expected",
    [
        ("GET", "/api/stories/backlog", ("GET", "/api/stories/backlog")),  # a static segment beats {id}
        ("GET", "/api/stories/abc", ("GET", "/api/stories/{id}")),
        ("GET", "/api/docs/preview", ("GET", "/api/docs/preview")),
        ("GET", "/api/docs/some-id/updated-at", ("GET", "/api/docs/{id}/updated-at")),
        ("POST", "/api/conversations/c1/messages/m1/blocks/0/answer", ("POST", "/api/conversations/{conversation_id}/messages/{message_id}/blocks/{block_index}/answer")),
        ("GET", "/api/stories/", None),  # trailing slash
        ("GET", "/API/stories", None),  # other case
        ("GET", "/api/stories/%62acklog", None),  # the path is not decoded
        ("GET", "/api/stories//abc", None),
        ("GET", "/api/stories/./abc", None),
        ("GET", "/api/stories?x=1", None),  # the query is not part of the path
        ("DELETE", "/api/stories/abc", None),  # the method must be the row's own
        ("PATCH", "/api/conversations/c1", None),
        ("POST", "/api/stories/s1/request-verification", None),
        ("POST", "/api/gates", None),
        ("POST", "/api/docs/d1/transition", None),
        ("GET", "/api/organizations", None),
        ("PATCH", "/api/stories/bulk", None),
    ],
)
def test_the_reference_matcher_vectors(method, path, expected):
    got = match_row(_load(), method, path)
    assert (got and (got["method"], got["path"])) == (expected or None) or (got is None and expected is None)


def test_the_table_carries_nothing_until_a_row_is_complete():
    """the file is a first read: every row still has a blank cell, so nothing is carried (default deny) — filling a cell is a reviewed change."""
    c = _load()
    for r in c["allow"]:
        assert not carries(c, r["method"], r["path"].replace("{", "x").replace("}", "")) or r["active"]
    assert c["active_rows"] == 0, "a row became active: its cells were filled — update this test with the review that filled them"
