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

# the approved shape of the table: changing the allowed groups or the set of rows is a reviewed change to THIS file as well as to the JSON
APPROVED_ALLOWED_GROUPS = ['conversations', 'stories', 'docs', 'event-stream', 'me', 'projects', 'team-members', 'agents']
APPROVED_ROWS = {
    ('GET', '/api/conversations'),
    ('GET', '/api/conversations/unread-count'),   # story 5228 AC1
    ('GET', '/api/conversations/{conversation_id}'),
    ('GET', '/api/conversations/{conversation_id}/messages'),
    ('GET', '/api/conversations/{conversation_id}/messages/search'),
    ('GET', '/api/conversations/{conversation_id}/messages/{message_id}'),
    ('GET', '/api/conversations/{conversation_id}/messages/{message_id}/attachments/{index}/content'),
    ('GET', '/api/conversations/{conversation_id}/working'),
    ('GET', '/api/docs'),
    ('GET', '/api/docs/preview'),
    ('GET', '/api/docs/{id}'),
    ('GET', '/api/docs/{id}/backlinks'),
    ('GET', '/api/docs/{id}/comments'),
    ('GET', '/api/docs/{id}/revisions'),
    ('GET', '/api/docs/{id}/summary'),
    ('GET', '/api/docs/{id}/updated-at'),
    ('GET', '/api/event-stream'),
    ('GET', '/api/me'),
    ('GET', '/api/projects'),
    ('GET', '/api/team-members'),  # story 5228 AC2: the two agent READS (see AGENT_READ_ROWS)

    ('GET', '/api/team-members/{id}'),
    ('GET', '/api/agents/{id}/api-key'),          # story 5236 P2: the three KEY rows (see AGENT_KEY_ROWS)
    ('POST', '/api/agents/{id}/api-key'),
    ('DELETE', '/api/agents/{id}/api-key/{keyId}'),
    ('GET', '/api/stories'),
    ('GET', '/api/stories/backlog'),
    ('GET', '/api/stories/{id}'),
    ('GET', '/api/stories/{id}/activities'),
    ('GET', '/api/stories/{id}/backlinks'),
    ('GET', '/api/stories/{id}/comments'),
    ('GET', '/api/stories/{id}/references'),
    ('PATCH', '/api/docs/{id}'),
    ('PATCH', '/api/stories/{id}'),
    ('PATCH', '/api/stories/{id}/status'),
    ('POST', '/api/conversations/{conversation_id}/messages'),
    ('POST', '/api/conversations/{conversation_id}/messages/{message_id}/blocks/{block_index}/answer'),
    ('POST', '/api/conversations/{conversation_id}/read'),
    ('POST', '/api/docs'),
    ('POST', '/api/docs/{id}/comments'),
    ('POST', '/api/stories'),
    ('POST', '/api/stories/{id}/comments'),
}


def _load() -> dict:
    return json.loads(CONTRACT.read_text(encoding="utf-8"))


def _brace(path: str) -> str:
    return re.sub(r"\[([A-Za-z_]+)\]", r"{\1}", path)


def _refuse_a_hidden_export(text: str, start: int, end: int) -> None:
    """fail closed: a comment that follows CODE on its line and contains an `export` is what a regex literal like `/\\/\\//` looks like to this lexer (the rest of the line, a real export included, would be eaten)."""
    line_start = text.rfind("\n", 0, start) + 1
    if text[line_start:start].strip() and re.search(r"\bexport\b", text[start:end]):
        raise AssertionError(f"a comment after code on one line contains `export` — the lexer cannot tell it from a regex literal: {text[line_start:end][:80]!r}")


def _code_only(text: str) -> str:
    """comments removed and the INSIDE of every string / template literal blanked — a lexer pass, so `"export const GET"` in a string and a `//` inside `"https://x"` neither add nor hide an export.
    Fails closed: a string, template or block comment that does not end before the end of the file raises (a regex literal holding a quote can do that — add a form here, do not skip the file)."""
    out: list[str] = []
    i, n = 0, len(text)
    while i < n:
        ch = text[i]
        nxt = text[i + 1] if i + 1 < n else ""
        if ch == "/" and nxt == "/":
            j = text.find("\n", i)
            j = n if j == -1 else j
            _refuse_a_hidden_export(text, i, j)
            i = j
        elif ch == "/" and nxt == "*":
            j = text.find("*/", i + 2)
            assert j != -1, "unterminated block comment"
            _refuse_a_hidden_export(text, i, j + 2)
            i = j + 2
        elif ch in "\"'`":
            q = ch
            i += 1
            while i < n and text[i] != q:
                i += 2 if text[i] == "\\" else 1
            assert i < n, "unterminated string or template literal"
            i += 1
            out.append(q + q)
        else:
            out.append(ch)
            i += 1
    return "".join(out)


_strip_comments = _code_only


UNMODELLED_EXPORT = re.compile(r"export\s*\{|export\s+const\s*\{|export\s*\*|export\s+default\b")


def _inventory() -> set[tuple[str, str]]:
    """every (method, path) the web port's file tree can answer — the same words the contract uses (`{id}` for `[id]`).
    A route file that exports a method in a form the two regexes below do not model (`export { GET }`, `export const { GET } =`, re-exports, default) FAILS here instead of being missed:
    the test is a drift guard — the gateway's own manifest (piece B) is built from the real handlers, not from this reader."""
    inv: set[tuple[str, str]] = set()
    for dirpath, _dirs, files in os.walk(API_ROOT):
        for name in files:
            if name not in ("route.ts", "route.tsx", "route.js"):
                continue
            text = _strip_comments(Path(dirpath, name).read_text(encoding="utf-8"))
            assert not UNMODELLED_EXPORT.search(text), f"{Path(dirpath, name)}: an export form this reader does not model — add it to the reader before the route can be classified"
            found = set(re.findall(r"export\s+(?:async\s+)?function\s+(" + "|".join(METHODS) + r")\b", text))
            found |= set(re.findall(r"export\s+const\s+(" + "|".join(METHODS) + r")\b", text))
            assert found, f"{Path(dirpath, name)}: a route file with no method export the reader can see"
            rel = "/api/" + os.path.relpath(dirpath, API_ROOT).replace(os.sep, "/")
            if Path(dirpath) == API_ROOT:
                rel = "/api"
            assert not any(seg.startswith(("(", "@", "_")) for seg in rel.split("/")), f"{rel}: a route group / parallel slot / private folder changes the URL Next serves — model it before classifying"
            for m in found:
                inv.add((m, _brace(rel)))
    return inv


def _group(path: str) -> str:
    parts = path.split("/")
    return parts[2] if len(parts) > 2 else ""


# ---- the reference matcher the words of the file are meant to give: (method, canonical path) -> row | None --------------------------------------------------------------
_SEG = re.compile(r"[A-Za-z0-9_\-.]+")
MAX_PATH, MAX_SEGMENT = 1024, 200


def _canonical_segments(path: str) -> list[str] | None:
    """ASCII only · no decoding (a `%` is refused) · no query · no trailing slash · exact case · every segment non-empty, not `.` / `..`, no braces or controls · bounded length."""
    if not path.startswith("/") or len(path) > MAX_PATH or path == "/" or path.endswith("/"):
        return None
    segs = path.split("/")[1:]
    for s in segs:
        if not s or s in (".", "..") or len(s) > MAX_SEGMENT or not _SEG.fullmatch(s):
            return None
    return segs


def _shape_matches(template: str, segs: list[str]) -> tuple[int, ...] | None:
    tsegs = template.split("/")[1:]
    if len(tsegs) != len(segs):
        return None
    spec: list[int] = []
    for r, s in zip(tsegs, segs):
        if r.startswith("{") and r.endswith("}"):
            spec.append(0)
        elif r == s:
            spec.append(1)
        else:
            return None
    return tuple(spec)


def match_row(contract: dict, method: str, path: str) -> dict | None:
    """the path is matched against EVERY template of the tree (rows + named exclusions, every method) the way Next picks a route: at the first segment where two templates differ a static word beats `{id}`;
    an unresolved tie refuses; the winning template must hold a row of THIS method — a row of another method or a named exclusion never lets a lower-ranked `{id}` row take the path."""
    segs = _canonical_segments(path)
    if segs is None:
        return None
    best: tuple[tuple[int, ...], set[str]] | None = None
    templates: dict[str, tuple[int, ...]] = {}
    for row in contract["allow"] + contract["excluded_routes"]:
        spec = _shape_matches(row["path"], segs)
        if spec is not None:
            templates[row["path"]] = spec
    if not templates:
        return None
    top = max(templates.values())
    winners = [t for t, s in templates.items() if s == top]
    if len(winners) != 1:
        return None
    for row in contract["allow"]:
        if row["path"] == winners[0] and row["method"] == method:
            return row
    return None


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
    # policy, not only consistency: moving a group or a row out of the table needs this file to change too
    assert c["allowed_groups"] == APPROVED_ALLOWED_GROUPS, "allowed_groups changed — a reviewed change"
    assert rows == APPROVED_ROWS, f"the set of rows changed — a reviewed change: +{sorted(rows - APPROVED_ROWS)} -{sorted(APPROVED_ROWS - rows)}"
    for _m, p in inv:
        if _group(p) in c["allowed_groups"]:
            assert "[..." not in p and "(" not in p, f"{p}: a catch-all or route-group path inside an allowed group is not modelled by the matcher"


def _required_cells(c: dict, r: dict) -> tuple[str, ...]:
    """the cells a row needs: the base cells plus `resource_scope_check` — EVERY row, no «n/a». A list row without a path id is not narrowed to the bound project by that fact."""
    return (CELLS_WRITE if r["kind"] == "write" else CELLS_READ) + ("resource_scope_check",)


def test_every_row_names_a_real_exported_handler():
    """read rows too: the file of the row has an exported handler for exactly its method (comments stripped)."""
    c = _load()
    for r in c["allow"]:
        web_file = API_ROOT / (r["path"][len("/api/"):].replace("{", "[").replace("}", "]")) / "route.ts"
        text = _strip_comments(web_file.read_text(encoding="utf-8"))
        assert re.search(r"export\s+(?:async\s+function|const)\s+" + r["method"] + r"\b", text), f'{web_file}: no exported {r["method"]} handler'


def test_a_row_with_a_blank_cell_is_never_active():
    c = _load()
    for r in c["allow"]:
        cells = _required_cells(c, r)
        blank = sorted(k for k in cells if r.get(k) is None)
        assert sorted(r["blank_cells"]) == blank, f'{r["method"]} {r["path"]}: blank_cells {r["blank_cells"]} != the cells that are null {blank}'
        assert r["active"] == (not blank), f'{r["method"]} {r["path"]}: active must be exactly «no blank cell»'
        v = r.get("resource_scope_check")
        assert v is None or (isinstance(v, str) and len(v) >= 20 and v.strip().lower() != "n/a"), (
            f'{r["method"]} {r["path"]}: resource_scope_check must be blank or say HOW the response is limited to the bound project — never «n/a»')
    assert c["active_rows"] == sum(1 for r in c["allow"] if r["active"])
    for key in ("GET /api/stories/{id}", "PATCH /api/stories/{id}"):
        assert key in c["resource_scope_notes"], f"the read fact for {key} must stay recorded"
    assert "n/a" not in json.dumps([r.get("resource_scope_check") for r in c["allow"]]), "no row may say n/a for the scope check"
    # a list / stream row with no path id has a recorded read (or an honest «not read yet») — filling its cell is a change to the notes too
    for r in c["allow"]:
        if r["kind"] == "read" and "{" not in r["path"]:
            assert f'GET {r["path"]}' in c["resource_scope_notes"], f'{r["path"]}: a read row without a path id needs a resource_scope_notes entry'


def test_no_gate_organization_share_transition_or_bulk_route_is_a_row():
    """T23a (the part the file can say): every word of `forbidden_path_words` is outside the table; a group that carries gate writes is an excluded group."""
    c = _load()
    words = set(c["forbidden_path_words"])
    for r in c["allow"]:
        segs = set(r["path"].split("/"))
        key_row = (r["method"], r["path"]) in AGENT_KEY_ROWS  # story 5236 P2: the ONE exception — a key row of the agents group (the word `agents` and the one delete)
        assert not (segs & words) or (key_row and segs & words == {"agents"}), f'{r["method"]} {r["path"]} carries a forbidden word {sorted(segs & words)}'
        assert r["method"] != "DELETE" or (r["method"], r["path"]) == ("DELETE", "/api/agents/{id}/api-key/{keyId}"), f'{r["path"]}: v1 carries no delete (but the one key row of story 5236)'
    inv = _inventory()
    for g in ("gates", "organizations", "invites", "remote-devices", "push", "webhooks", "integrations", "v1", "auth", "desktop"):
        if any(_group(p) == g for _m, p in inv):
            assert g in c["excluded_groups"], f"{g} routes exist and must be an excluded group"
    # inside the allowed groups: the routes that open a gate or a share or reorder stay named exclusions
    must_be_excluded = {
        ("POST", "/api/stories/{id}/request-verification"), ("POST", "/api/docs/{id}/transition"), ("GET", "/api/docs/{id}/share"), ("POST", "/api/docs/{id}/share"),
        ("PATCH", "/api/stories/bulk"), ("POST", "/api/docs/reorder"), ("DELETE", "/api/stories/{id}"), ("DELETE", "/api/docs/{id}"), ("POST", "/api/conversations"),
        ("PATCH", "/api/conversations/{conversation_id}"), ("POST", "/api/conversations/{conversation_id}/participants"), ("POST", "/api/stories/{id}/workflow-line/withdraw"),
        ("GET", "/api/conversations/recent-outside-project"),  # its purpose is to show conversations OUTSIDE the bound project
    }
    excl = {(r["method"], r["path"]) for r in c["excluded_routes"]}
    assert must_be_excluded <= excl, f"must stay excluded: {sorted(must_be_excluded - excl)}"


# story 5228 AC2 (PO 12-25): the ONLY rows of the `team-members` group — the server answers them, for a second computer, with AGENTS only (what an agent is called, what it does and whether it is connected). Every other route of
# the group (a key · a write · a person's row) is a named exclusion with its reason, and the whole `agents` group (keys · settings · the connection steps · the commands of its computer) stays an excluded group; story 5236 decides
# if and how keys and settings are ever opened to a connected computer.
AGENT_READ_ROWS = {("GET", "/api/team-members"), ("GET", "/api/team-members/{id}")}
# story 5236 P2 (PO 12-25): the ONLY rows of the `agents` group — an agent's KEYS, from a connected computer, as a two-round request the owner's PHONE must say yes to (services/gateway_secret_op.py); everything else of the group
# (settings · the connection steps · the commands of the agent's computer) is a named exclusion with its reason.
AGENT_KEY_ROWS = {("GET", "/api/agents/{id}/api-key"), ("POST", "/api/agents/{id}/api-key"), ("DELETE", "/api/agents/{id}/api-key/{keyId}")}
AGENT_GROUPS = ("team-members",)


def test_the_team_members_group_carries_exactly_the_two_agent_reads_and_names_every_other_route_with_its_reason():
    """PO checks 1 and 3 (12-25): a third row in this group — or a write, or a key — is RED here; every other route is an exclusion that says why; the normative sentence names the exception and nothing more."""
    c = _load()
    in_groups = {(r["method"], r["path"]) for r in c["allow"] if _group(r["path"]) in AGENT_GROUPS}
    assert in_groups == AGENT_READ_ROWS, f"a row in the team-members group outside the two reads: +{sorted(in_groups - AGENT_READ_ROWS)} -{sorted(AGENT_READ_ROWS - in_groups)}"
    assert all(m == "GET" for m, _p in in_groups), "an agent row is a read"
    for g in AGENT_GROUPS:
        assert g in c["allowed_groups"] and g not in c["excluded_groups"], g
    assert "agents" not in c["excluded_groups"] and "agents" in c["allowed_groups"], "the agents group is allowed ONLY for its three key rows (see the test below)"
    inv = _inventory()
    excl = {(r["method"], r["path"]): r for r in c["excluded_routes"]}
    for m, p in sorted(inv):
        if _group(p) in AGENT_GROUPS and (m, p) not in AGENT_READ_ROWS:
            assert (m, p) in excl, f"{m} {p}: a route of the team-members group must be a named exclusion"
            assert isinstance(excl[(m, p)].get("reason"), str) and len(excl[(m, p)]["reason"]) >= 40, f"{m} {p}: the exclusion needs its reason"
            if m != "GET":
                assert "change" in excl[(m, p)]["reason"] or "creates" in excl[(m, p)]["reason"] or "setting" in excl[(m, p)]["reason"] or "key" in excl[(m, p)]["reason"] or "command" in excl[(m, p)]["reason"], f"{m} {p}: a write's reason says what it changes"
    # every key route (the value of an agent's key is a secret) is out, whatever its method
    for (m, p) in inv:
        if "api-key" in p and _group(p) in AGENT_GROUPS:
            assert (m, p) in excl, f"{m} {p}: a key route is never a row"
    norm = " ".join(c["normative"])
    assert "ONE narrow exception" in norm and "story 5236" in norm, "the normative text names the exception and where keys and settings are decided"


def test_the_secret_bearing_rows_are_exactly_the_agent_key_rows_and_every_other_agents_route_is_a_named_exclusion():
    """story 5236 P2 (T23a): the `agents` group carries three rows — the key list, the make, the end of ONE key — and nothing else; a fourth row (a setting, a plural key route, a command of the agent's computer) is RED here.
    The group's other routes are exclusions that say why; the two key writes are only the two-round request (a body that may carry `request_handle` and nothing a caller could widen with); the one DELETE carries ONLY `request_handle`."""
    c = _load()
    in_group = {(r["method"], r["path"]) for r in c["allow"] if _group(r["path"]) == "agents"}
    assert in_group == AGENT_KEY_ROWS, f"a row in the agents group outside the three key rows: +{sorted(in_group - AGENT_KEY_ROWS)} -{sorted(AGENT_KEY_ROWS - in_group)}"
    by = {(r["method"], r["path"]): r for r in c["allow"]}
    assert all(by[k]["active"] for k in AGENT_KEY_ROWS)
    make = by[("POST", "/api/agents/{id}/api-key")]
    assert make["body"]["model"] == "app.schemas.api_key:CreateApiKeyRequest" and sorted(make["body"]["allowed"]) == ["expires_at", "request_handle", "scope"] and make["body"]["scope_bound"] == [], "the make carries the shown scope and expiry and the handle, no more"
    end = by[("DELETE", "/api/agents/{id}/api-key/{keyId}")]
    assert end["query"] == ["request_handle"] and end["query_bound"] == [] and end["body"]["allowed"] == [] and end["body_cap_bytes"] == 0, "the end of a key carries the handle in the query and no body"
    assert by[("GET", "/api/agents/{id}/api-key")]["kind"] == "read"
    inv = _inventory()
    excl = {(r["method"], r["path"]): r for r in c["excluded_routes"]}
    for m, p in sorted(inv):
        if _group(p) == "agents" and (m, p) not in AGENT_KEY_ROWS:
            assert (m, p) in excl, f"{m} {p}: a route of the agents group must be a named exclusion"
            assert isinstance(excl[(m, p)].get("reason"), str) and len(excl[(m, p)]["reason"]) >= 40, f"{m} {p}: the exclusion needs its reason"
    norm = " ".join(c["normative"])
    assert "SECOND narrow exception" in norm and "TWO-ROUND" in norm and "PHONE" in norm, "the normative text names the exception and the phone's yes"


def test_the_ten_agent_cells_of_the_contract_are_the_ten_the_server_builds():
    """PO check 2 (12-25): the note and the server's list are one list — a cell added on either side is RED here; the server test (test_5228_gateway_agents_read_realdb.py test_03) holds the answer to the same list."""
    c = _load()
    from app.routers.team_members import GATEWAY_AGENT_FIELDS

    assert c["agent_cells"] == list(GATEWAY_AGENT_FIELDS)
    assert all(cell in c["response_notes"]["GET /api/team-members"] for cell in GATEWAY_AGENT_FIELDS), "the note of the list row names the same ten cells"
    assert len(GATEWAY_AGENT_FIELDS) == 10
    banned = {"agent_config", "user_id", "created_by", "org_id", "project_id", "email", "device_name", "desktop_setup_id", "active_story", "webhook_url", "api_key"}
    assert not banned & set(GATEWAY_AGENT_FIELDS)


def _shape(path: str) -> str:
    """a path template with its parameter NAMES taken out (`{id}` · `{agent_id}` · `{keyId}` are the same place): the web port and the server name the same segment differently (story 5236: web `{id}` · server `{agent_id}`)"""
    return re.sub(r"\{[^}]+\}", "{}", path)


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
        web_text = _code_only(web_text)
        handler = re.search(r"export\s+(?:async\s+)?function\s+" + r["method"] + r"\b(.*?)(?=\nexport\s|\Z)", web_text, re.S)
        assert handler, f"{web_file}: no {r['method']} handler"
        htext = _code_only(handler.group(1))  # comments and strings name functions too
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
    assert seen_models >= 6 and seen_zod == 3


def test_the_fields_that_would_widen_the_baseline_stay_rejected():
    c = _load()
    by = {(r["method"], r["path"]): r["body"] for r in c["allow"] if r["kind"] == "write"}
    msg = by[("POST", "/api/conversations/{conversation_id}/messages")]
    for f in ("event_context", "card", "delivery_member_ids", "blocks", "preset", "values", "corrects"):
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
    # a card answer carries the press `value` (a button block) or the sent `values` (a form block, story 5242) and nothing else (the server model forbids extras too)
    assert by[("POST", "/api/conversations/{conversation_id}/messages/{message_id}/blocks/{block_index}/answer")]["allowed"] == ["value", "values"]
    # no write row carries more than the design's upload cap
    # (a message is the one that is longer: four data frames of the relay instead of one — story 5215; the server's own limit of a message is 128 KiB)
    # (story 5228 AC7: the two doc writes carry the same four records — 11.5% of the organization's documents are over one record, 1.1% over four, measured 12-23; the editor refuses the rest before it sends)
    assert {k: v for k, v in ((f'{r["method"]} {r["path"]}', r["body_cap_bytes"]) for r in c["allow"] if r["kind"] == "write") if v != 16358} == {
        "POST /api/conversations/{conversation_id}/messages": 4 * 16358, "POST /api/docs": 4 * 16358, "PATCH /api/docs/{id}": 4 * 16358,
        "DELETE /api/agents/{id}/api-key/{keyId}": 0}  # story 5236: the one write with no body at all
    from app.models.conversation import MESSAGE_CONTENT_MAX_BYTES
    assert 4 * 16358 < MESSAGE_CONTENT_MAX_BYTES


def test_the_one_row_the_app_answers_itself_is_no_route_of_the_web_and_names_the_upload_it_makes():
    c = _load()
    assert [(r["method"], r["path"]) for r in c["app_rows"]] == [("POST", "/api/conversations/{conversation_id}/picture-pieces")], "a new row the app answers itself is a reviewed change"
    r = c["app_rows"][0]
    assert not {p for _m, p in _inventory()} & {r["path"]}, "the web port must not have the route: it would be asked for in a browser too"
    assert r["path"] not in {x["path"] for x in c["allow"] + c["excluded_routes"]}
    assert (r["active"], r["blank_cells"], r["kind"], r["content_kind"], r["body"], r["body_cap_bytes"]) == (True, [], "write", "application/octet-stream", None, 4 * 16358)
    assert r["query"] == ["upload", "n", "of", "bytes", "sum", "name"] and r["query_bound"] == [] and r["query_rejected"] == {}
    assert all(isinstance(r[k], str) and len(r[k]) >= 20 for k in ("idempotency", "resource_scope_check"))
    onto = r["hands_on_to"]
    # the upload itself is never a row: a second computer cannot ask for it, only the app makes it
    assert (onto["method"], onto["path"]) in {(x["method"], x["path"]) for x in c["excluded_routes"]} and match_row(c, onto["method"], "/api/conversations/c1/attachments") is None
    from app.services.paired_file import FILE_MAX_BYTES
    assert onto["file_cap_bytes"] == FILE_MAX_BYTES == 100 * 1024 * 1024      # story 5232: the main computer's own size, not the 750 KB of the pictures
    assert match_row(c, "POST", "/api/conversations/c1/picture-pieces") is None, "a reader that knows only `allow` refuses it"
    assert any(n.startswith("APP ROWS") for n in c["normative"])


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
        ("GET", "/api/stories/.", None),
        ("GET", "/api/stories/..", None),
        ("GET", "/api/conversations/a{b/messages", None),
        ("GET", "/api/conversations/id}/messages", None),
        ("GET", "/api/stories/abc\n", None),
        ("GET", "/api/stories/a;b", None),
        ("GET", "/api/stories/" + "a" * 201, None),
        ("GET", "/api/stories/\u00e9", None),
        ("POST", "/api/stories/backlog", None),  # a static route of another method took the path: the {id} row of this method must not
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


# story 5216 S4b: the rows whose cells are all filled — the nine conversation lines (the server judges each: test_5216_gateway_conversation_lines_realdb.py). A row joins this set only
# with the review that filled its cells AND the server-side check + test behind its `resource_scope_check`; the set of routes that take the gateway dependencies is held equal to it
# (test_5216_gateway_conversation_lines_realdb.py::test_07).
ACTIVE_ROWS = {
    ("GET", "/api/conversations"), ("GET", "/api/conversations/{conversation_id}"), ("GET", "/api/conversations/{conversation_id}/messages"),
    ("GET", "/api/conversations/{conversation_id}/messages/{message_id}"), ("GET", "/api/conversations/{conversation_id}/messages/search"), ("GET", "/api/conversations/{conversation_id}/working"),
    ("GET", "/api/conversations/{conversation_id}/messages/{message_id}/attachments/{index}/content"),  # story 5215: a picture of a message, made small
    ("POST", "/api/conversations/{conversation_id}/messages"), ("POST", "/api/conversations/{conversation_id}/read"),
    ("POST", "/api/conversations/{conversation_id}/messages/{message_id}/blocks/{block_index}/answer"),
    # story 5153 ① (piece 1): the seven story reads, each with its query cell and its scope cell filled from the server tests of 5216 A · B1 · B1b
    ("GET", "/api/stories"), ("GET", "/api/stories/backlog"), ("GET", "/api/stories/{id}"), ("GET", "/api/stories/{id}/activities"),
    ("GET", "/api/stories/{id}/comments"), ("GET", "/api/stories/{id}/backlinks"), ("GET", "/api/stories/{id}/references"),
    # story 5153 ① (piece 2): the four story writes — create · edit (with `position`) · status · comment — each with its idempotency and scope cell filled from the server tests of 5216 B2 (and test_17)
    ("POST", "/api/stories"), ("PATCH", "/api/stories/{id}"), ("PATCH", "/api/stories/{id}/status"), ("POST", "/api/stories/{id}/comments"),
    # story 5153 ① (piece 3): six doc reads (the comments, backlinks and write lines of docs stay off), from the server tests of 5216 C1
    ("GET", "/api/docs"), ("GET", "/api/docs/{id}"), ("GET", "/api/docs/{id}/summary"), ("GET", "/api/docs/{id}/updated-at"), ("GET", "/api/docs/{id}/revisions"), ("GET", "/api/docs/preview"),
    # story 5153 ① (B4): the event stream — its query cell and its scope cell are filled from the server tests of 5216 S5 (test_5216_gateway_recheck_realdb.py test_08 · 09 · 10 · 16)
    ("GET", "/api/event-stream"),
    # story 5215: who the paired person is (the chat screens of a second computer ask it first), from the server tests of 5216 A
    ("GET", "/api/me"),
    # story 5228: which projects are the person's (a whole-organization binding needs one to open the docs of a project), from the server tests of 5228
    ("GET", "/api/projects"),
    # story 5228 (AC7): the two doc writes the documents screen's editor sends — create · edit (its idempotency and scope cells filled from the server tests of 5216 C2 and 5228); the doc comment write stays off
    ("POST", "/api/docs"), ("PATCH", "/api/docs/{id}"),
    # story 5228 (AC2): the two agent reads — the agent list and one agent, each with whether it is connected (ten cells; the server builds them · test_5228_gateway_agents_read_realdb.py)
    ("GET", "/api/team-members"), ("GET", "/api/team-members/{id}"),
    # story 5228 (AC1): the chats' unread total — the server counts only the rooms of the binding (test_5228_gateway_unread_count_realdb.py)
    ("GET", "/api/conversations/unread-count"),
    # story 5236 (P2): an agent's keys from a connected computer — the list, the make, the end of one key; the two writes only as a two-round request the owner's phone says yes to (test_5236_gateway_agent_keys_realdb.py)
    ("GET", "/api/agents/{id}/api-key"), ("POST", "/api/agents/{id}/api-key"), ("DELETE", "/api/agents/{id}/api-key/{keyId}"),
}
# story 5215: the one row whose bound key may be absent, and only for a binding of the whole organization (which has no project to name)
OMITTABLE_WHOLE_ORG = {("GET", "/api/conversations"): ["project_id"]}
# a route that declares a key naming the person's seat: it is never carried, and it is named as rejected so that the classification stays complete
REJECTED_SEAT_KEYS = {("GET", "/api/me"): {"member_id"}, ("GET", "/api/team-members"): {"user_id"}}


def test_the_table_carries_nothing_until_a_row_is_complete():
    """the file is a first read: every row still has a blank cell, so nothing is carried (default deny) — filling a cell is a reviewed change."""
    c = _load()
    for r in c["allow"]:
        assert not carries(c, r["method"], r["path"].replace("{", "x").replace("}", "")) or r["active"]
    assert {(r["method"], r["path"]) for r in c["allow"] if r["active"]} == ACTIVE_ROWS, "a row became active (or went off): its cells were filled — update this test with the review that filled them"
    assert c["active_rows"] == len(ACTIVE_ROWS)

@pytest.mark.parametrize(
    "source,expect_export_get,expect_unmodelled",
    [
        ('const note = "export const GET";\nexport async function POST() {}\n', False, False),  # a string is not an export
        ("const note = `export const GET`;\nexport async function POST() {}\n", False, False),
        ('const u = "https://x"; export { POST };\nexport async function GET() {}\n', True, True),  # `//` inside a string must not eat the real export
        ("// export const GET = 1\nexport async function POST() {}\n", False, False),
        ("/* export const GET = 1 */\nexport async function POST() {}\n", False, False),
        ("export const GET = async () => {};\n", True, False),
    ],
)
def test_the_code_only_lexer_sees_exports_not_strings_or_comments(source, expect_export_get, expect_unmodelled):
    code = _code_only(source)
    assert bool(re.search(r"export\s+(?:async\s+function|const)\s+GET\b", code)) == expect_export_get
    assert bool(UNMODELLED_EXPORT.search(code)) == expect_unmodelled


def test_the_lexer_fails_closed_on_an_unterminated_string():
    with pytest.raises(AssertionError):
        _code_only('const a = "never ends;\nexport const GET = 1;')


def test_the_lexer_refuses_a_trailing_comment_that_holds_an_export():
    # a regex literal `/\\/\\//` reads as a comment start to this lexer; refusing beats silently hiding the real export that follows on the same line
    with pytest.raises(AssertionError):
        _code_only("const r = /\\/\\//; export async function GET() {}\n")
    assert "export const GET" in _code_only("// a note\nexport const GET = 1; // trailing note without the keyword\n")


# ---- query cells (story 5153 · piece A.2): the closed list of query keys per row, classified against the real route's declared parameters ----
QUERY_KEY = re.compile(r"^[a-z_]{1,40}$")
# a key that names WHO or WHICH ORGANIZATION asks is never a query key of a row — the gateway binds the person and the project itself
FORBIDDEN_QUERY_KEYS = {"org_id", "organization_id", "member_id", "user_id", "api_key", "token", "access_token", "authorization", "as_member", "x_org_id", "x_project_id"}
# ONE exception, decided with the PO (story 5153 ① B4, 12-20): the event stream is addressed by SEAT — the server requires `member_id` and the screen sends it — and the door's binding holds the project and the organization,
# not a seat, so the door cannot bind it. It is carried ONLY on this row, never bound, and only because the server refuses any seat but the person's own (403, no stream; none named: 400) — held by the real-DB test named here,
# which must exist, and by the row's scope cell naming it. Any other row naming who asks stays a failure.
SEAT_KEY_EXCEPTIONS = {("GET", "/api/event-stream"): ("member_id", "test_16_a_gateway_stream_is_the_persons_own_seat_only")}


def _proxy_target(r: dict) -> str:
    """the backend path the web handler of this row proxies to, read from the route file: the handler is a plain `proxyToFastapi(request, <literal>)`; `${name}` and `${encodeURIComponent(name)}` -> `{name}`."""
    web_file = API_ROOT / (r["path"][len("/api/"):].replace("{", "[").replace("}", "]")) / "route.ts"
    raw = web_file.read_text(encoding="utf-8")
    code = _code_only(raw)
    pat = r"export\s+(?:async\s+)?function\s+" + r["method"] + r"\b(.*?)(?=\nexport\s|\Z)"
    h_raw, h_code = re.search(pat, raw, re.S), re.search(pat, code, re.S)
    assert h_raw and h_code, f"{web_file}: no {r['method']} handler"
    call_code = re.findall(r"proxyToFastapi\(\s*request\s*,\s*(?:''|``)", h_code.group(1))
    call_raw = re.findall(r"proxyToFastapi\(\s*request\s*,\s*([`'\"])(.*?)\1", h_raw.group(1), re.S)
    assert len(call_code) == 1 and len(call_raw) == 1, f"{web_file}: the {r['method']} handler must hold exactly one proxyToFastapi(request, <literal>) (a comment must not hold a second)"
    return re.sub(r"\$\{(?:(\w+)|encodeURIComponent\((\w+)\))\}", lambda m: "{" + (m.group(1) or m.group(2)) + "}", call_raw[0][1])


# the host judges the query keys the SCREEN sends to the web route, so a row's `query` is the web route's names. A web handler that renames a key on the way to the server is listed here (web name -> server name);
# a row whose web handler is a plain pass-through (`url.search` forwarded) has no entry.
# A handler that reads its own `searchParams.get('<key>')` names (the story list, the doc list, the doc preview) is held to the key check below; a handler that only forwards the query (the by-id reads) is not.
WEB_QUERY_RENAMES = {("GET", "/api/stories"): {"unassigned": "no_assignee", "epic_unassigned": "include_unassigned"}, ("GET", "/api/docs"): {}, ("GET", "/api/docs/preview"): {}}
# a key the SERVER declares but the web route never reads (no screen can send it) is refused in `query_rejected` all the same; a row lists such keys here, by name, so that every OTHER rejected key must still be one the web handler reads.
SERVER_ONLY_REJECTED = {("GET", "/api/docs"): {"doc_type", "parent_id"}, ("GET", "/api/docs/preview"): {"project_id"}}


def test_a_rows_query_names_are_the_ones_the_web_route_reads():
    """story 5153 ① (piece 1): the list handler is not a pass-through — it reads its own `searchParams.get('<key>')` names and silently drops any other key. The row's carried + rejected keys must be EXACTLY those names
    (a server-only name such as `include_unassigned` would be carried yet ignored, and the web name a screen really sends would be refused)."""
    c = _load()
    for (method, path), ren in WEB_QUERY_RENAMES.items():
        r = next(x for x in c["allow"] if (x["method"], x["path"]) == (method, path))
        raw, _code = _handler_texts(r)
        nc = re.sub(r"/\*.*?\*/|//[^\n]*", "", raw, flags=re.S)  # comments are set aside first (a note that names a key or a mapping is not a read or a mapping)
        read = set(re.findall(r"searchParams\.get\('([a-z_]+)'\)", nc))
        # the handler's keys are exactly the row's carried + rejected keys, apart from the rejected keys the row lists as server-only (declared by the server, never read by the web route)
        server_only = SERVER_ONLY_REJECTED.get((method, path), set())
        assert server_only <= set(r["query_rejected"]) and not server_only & read and not server_only & set(r["query"]), f"{method} {path}: a server-only key is rejected and not read"
        assert read == (set(r["query"]) | set(r["query_rejected"])) - server_only, f"{method} {path}: the web handler reads {sorted(read)}, the row names {sorted(set(r['query']) | set(r['query_rejected']))} (server-only: {sorted(server_only)})"
        assert set(ren) <= set(r["query"]) and not set(ren.values()) & set(r["query"]), f"{method} {path}: a renamed key is carried under the web name only"
        # every use of `searchParams` in the handler is the ONE destructure of the request's own url or a single-quoted `.get('<key>')`: a `getAll`, a double-quoted key, a helper or another source would be a key the check cannot see
        assert re.findall(r"searchParams(?!\.get\('[a-z_]+'\))", nc) == ["searchParams"], f"{method} {path}: the handler reads searchParams in a way the key check cannot see"
        assert len(re.findall(r"const \{ searchParams \} = new URL\(request\.url\);", nc)) == 1, f"{method} {path}: searchParams must come from `new URL(request.url)`"
        # the pairing, not only the sets: the repository sends the web name's value under the server name (swapping the two would pass a set comparison); read without comments
        for web, server in ren.items():
            repo = (ROOT / "packages" / "storage-api" / "src" / "ApiStoryRepository.ts").read_text(encoding="utf-8")
            repo_nc = re.sub(r"/\*.*?\*/|//[^\n]*", "", repo, flags=re.S)
            assert len(re.findall(rf"^\s*{server}: filters\.{web},\s*$", repo_nc, re.M)) == 1, f"{method} {path}: ApiStoryRepository no longer sends `{web}` as `{server}` (one live line)"


STORY_ID_READS = ("/api/stories/{id}", "/api/stories/{id}/activities", "/api/stories/{id}/comments", "/api/stories/{id}/backlinks", "/api/stories/{id}/references")


def test_the_story_reads_are_narrowed_to_the_bound_project_by_their_cells():
    """story 5153 ① (piece 1): the list and the backlog REQUIRE the bound `project_id` and never carry an `ids` batch (it reaches every project); the five by-id reads carry no project key (the story named by the path is
    judged against the binding by the server) and refuse one — so a screen cannot name another project on any of the seven."""
    rows = {r["path"]: r for r in _load()["allow"] if r["method"] == "GET"}
    for path in ("/api/stories", "/api/stories/backlog"):
        r = rows[path]
        assert r["query_bound"] == ["project_id"] and "project_id" in r["query"], path
        assert "ids" in r["query_rejected"] and "ids" not in r["query"], path
    for path in STORY_ID_READS:
        r = rows[path]
        assert r["query_bound"] == [] and "project_id" in r["query_rejected"] and "project_id" not in r["query"], path
    assert rows["/api/stories/{id}"]["query"] == [] and rows["/api/stories/{id}/references"]["query"] == ["direction"]


DOC_ID_READS = ("/api/docs/{id}", "/api/docs/{id}/summary", "/api/docs/{id}/updated-at", "/api/docs/{id}/revisions")


def test_the_doc_reads_are_narrowed_to_the_bound_project_by_their_cells():
    """story 5153 ① (piece 3): the doc list REQUIRES the bound `project_id` and never carries an `ids` batch (the web route answers it without a project); the four by-id reads carry no project key (the doc named by the path
    is judged against the binding by the server) and refuse one; the preview is asked by `q` alone — so a screen cannot name another project on any of the six."""
    rows = {r["path"]: r for r in _load()["allow"] if r["method"] == "GET" and r["path"].startswith("/api/docs")}
    lst = rows["/api/docs"]
    assert lst["query_bound"] == ["project_id"] and "project_id" in lst["query"], "the doc list requires the bound project"
    assert "ids" in lst["query_rejected"] and "ids" not in lst["query"], "the doc list never carries an ids batch"
    for path in DOC_ID_READS:
        r = rows[path]
        assert r["query_bound"] == [] and "project_id" in r["query_rejected"] and "project_id" not in r["query"], path
    assert rows["/api/docs/{id}"]["query"] == [] and rows["/api/docs/{id}/summary"]["query"] == [] and rows["/api/docs/{id}/updated-at"]["query"] == [] and rows["/api/docs/{id}/revisions"]["query"] == ["limit"]
    assert rows["/api/docs/preview"]["query"] == ["q"] and "project_id" in rows["/api/docs/preview"]["query_rejected"]
    for path in ("/api/docs/{id}/comments", "/api/docs/{id}/backlinks"):
        assert rows[path]["active"] is False, f"{path}: the PO keeps it off (no second-computer screen calls it)"


def test_every_active_rows_scope_cell_names_server_tests_that_exist():
    """the scope cell of an active read row holds one or more `Tested: <file>[.py] test_NN · test_MM …` citations: there is at least one, EACH marker parses completely (a malformed or oddly written one fails instead of being skipped),
    and each file is in backend/tests and holds each named test — a cell cannot cite a test that is not there (or was renamed away)."""
    tests_dir = Path(__file__).resolve().parent
    # the citation runs to the end of its sentence: nothing but the closing full stop (or the end of the cell) may follow the last number, so no part of it is skipped
    citation = re.compile(r"\s*(test_5\d{3}_[a-z0-9_]+?)(?:\.py)?((?:\s+test_\d\d[a-z]?(?![\da-z]))(?:\s*·\s*test_\d\d[a-z]?(?![\da-z]))*)(?=\.(?:\s|$)|$)")
    def check(cell: str, where: str) -> int:
        parts = cell.split("Tested:")[1:]
        for part in parts:
            m = citation.match(part)
            assert m, f"{where}: a `Tested:` marker is not followed by `<file> test_NN · …`: {part[:60]!r}"
            src = (tests_dir / (m.group(1) + ".py")).read_text(encoding="utf-8")
            for n in re.findall(r"test_(\d\d[a-z]?)", m.group(2)):
                assert re.search(rf"^(?:async )?def test_{n}_", src, re.M), f"{where}: {m.group(1)}.py holds no test_{n}_…"
        return len(parts)

    for r in _load()["allow"]:
        if not r["active"]:
            continue
        where = f'{r["method"]} {r["path"]}'
        if r["kind"] == "read":
            assert check(r["resource_scope_check"], where) >= 1, f"{where}: the scope cell names no `Tested:` citation"
        elif r["path"].startswith("/api/stories"):  # story 5153 ① piece 2: a story write cites its server tests in the scope cell, and in the idempotency cell where the guard is tested
            assert check(r["resource_scope_check"], where) >= 1, f"{where}: the scope cell names no `Tested:` citation"
            check(r["idempotency"], where + " (idempotency)")


HOPS = json.loads((ROOT / "contracts" / "wp-gateway-web-hops-v1.json").read_text(encoding="utf-8"))["lines"]


def _expected_backend_path(r: dict) -> str:
    """a row the web serves through several server calls (story 5216: the hops contract names them) has as its `backend_path` the FIRST data hop — the first call that is not `/api/v2/me` (which only says who and which project); every other read row is a plain proxy and keeps the rule above."""
    hops = HOPS.get(f'{r["method"]} {r["path"]}')
    if hops is None:
        return _proxy_target(r)
    data = [h for h in hops if h["path"] != "/api/v2/me"]
    assert data and data[0]["method"] == r["method"], f'{r["method"]} {r["path"]}: the hops contract names no data call of this method'
    return data[0]["path"]


def test_every_query_cell_is_classified_against_the_real_route_parameters(backend_app):
    from fastapi.dependencies.utils import get_flat_dependant

    c = _load()
    filled = 0
    for r in c["allow"]:
        q = r.get("query")
        where = f'{r["method"]} {r["path"]}'
        if q is None:
            assert "query" in r["blank_cells"] and r["active"] is False, f"{where}: a blank query cell keeps the row off"
            assert "query_bound" not in r and "query_rejected" not in r, f"{where}: query_bound / query_rejected are only meaningful beside a filled query cell"
            continue
        filled += 1
        bound, rejected = r["query_bound"], r["query_rejected"]
        assert isinstance(q, list) and all(isinstance(k, str) for k in q), f"{where}: query is a list of keys"
        assert len(set(q)) == len(q), f"{where}: a key is listed twice"
        assert all(QUERY_KEY.match(k) for k in q + list(rejected)), f"{where}: a key outside [a-z_]{{1,40}} can never be carried as written"
        seat_key, seat_test = SEAT_KEY_EXCEPTIONS.get((r["method"], r["path"]), (None, None))
        assert not (set(q) - {seat_key}) & FORBIDDEN_QUERY_KEYS and (set(rejected) & FORBIDDEN_QUERY_KEYS) == REJECTED_SEAT_KEYS.get((r["method"], r["path"]), set()), f"{where}: a key that names who or which organization asks is never a row key"
        if seat_key:
            assert seat_key in q and seat_key not in bound, f"{where}: the seat key is carried and never bound (the door has no seat to bind)"
            assert seat_test in (ROOT / "backend" / "tests" / "test_5216_gateway_recheck_realdb.py").read_text(encoding="utf-8"), f"{where}: the test that holds the seat rule must exist"
            assert seat_test.split("_a_gateway")[0] in r["resource_scope_check"].split("Tested:")[-1], f"{where}: the scope cell's «Tested:» sentence names the test that holds the seat rule"
        assert set(bound) <= set(q) and len(set(bound)) == len(bound), f"{where}: every bound key is one of the row's keys"
        assert r.get("query_bound_omittable_whole_org") == OMITTABLE_WHOLE_ORG.get((r["method"], r["path"])), f"{where}: only the list of conversations may leave its bound project out (a whole-organization binding) — another row is a reviewed change"
        assert set(r.get("query_bound_omittable_whole_org", [])) <= set(bound), f"{where}: only a bound key can be omittable"
        assert not (set(q) & set(rejected)), f"{where}: a key is both carried and rejected"
        assert all(isinstance(v, str) and len(v) >= 20 for v in rejected.values()), f"{where}: a rejected key needs its reason"
        if r["kind"] == "read":  # a write row's backend_path is the one the body test already holds to the real model (its handlers also use zod and proxyToFastapiWithParams)
            assert _shape(r["backend_path"]) == _shape(_expected_backend_path(r)), f"{where}: backend_path is not what the web handler proxies to (or the first data hop of the hops contract)"  # the server's own parameter names stand in `backend_path` (story 5236: web `{id}` · server `{agent_id}`)
        route = _backend_route(backend_app, r["method"], r["backend_path"])
        assert route is not None, f'{where}: {r["backend_path"]} is not a server route'
        declared = {p.alias for p in get_flat_dependant(route.dependant).query_params}  # the route's own and its dependencies' parameters
        ren = WEB_QUERY_RENAMES.get((r["method"], r["path"]), {})  # the web route's own names for keys it renames on the way to the server
        sent = {ren.get(k, k) for k in q}
        assert sent <= declared, f"{where}: {sorted(sent - declared)} is not a parameter of the route — the server would ignore it, so the cell promises nothing"
        assert declared == sent | set(rejected), f"{where}: a parameter the route declares is neither carried nor rejected (a new parameter needs a decision): {sorted(declared ^ (sent | set(rejected)))}"
    assert filled == 7 + 10 + 7 + 6 + 1 + 1 + 1 + 2 + 1 + 3, "the seven conversation reads, the ten write rows, the seven story reads, the six doc reads, the event stream, `me`, the project list, the two agent reads and the unread total have a filled query cell; the doc comments and backlinks reads stay blank"
    # the list of conversations is narrowed by the bound project: the key is required and `include_agent_conversations` stays out
    lst = next(r for r in c["allow"] if (r["method"], r["path"]) == ("GET", "/api/conversations"))
    assert lst["query_bound"] == ["project_id"] and "include_agent_conversations" in lst["query_rejected"]
    assert sorted(lst["query"]) == ["limit", "offset", "project_id"]
    assert all(r["query"] == [] and r["query_bound"] == [] for r in c["allow"] if r["kind"] == "write" and r["method"] != "DELETE"), "a write row carries no query key in v1 (a caller-chosen project is not carried)"
    assert [(r["method"], r["path"], r["query"]) for r in c["allow"] if r["kind"] == "write" and r["method"] == "DELETE"] == [("DELETE", "/api/agents/{id}/api-key/{keyId}", ["request_handle"])], "the one delete carries the handle of the owner's yes and nothing else"
    assert all(r["active"] is ((r["method"], r["path"]) in ACTIVE_ROWS) for r in c["allow"]), "only the rows with every cell are on"


# files that read the raw query WITHOUT declaring a parameter, each with what it does with it. A file that reads the raw query is a query key the `query` cells cannot see:
# a new one fails this test and needs a decision here, not a silent pass. Found by walking the syntax tree of every backend/app file (so a read inside an f-string counts and a
# docstring that merely names `query_params` does not).
RAW_QUERY_READERS = {
    "app/services/agent_action.py": "stores `request.url.query` in the snapshot of an agent action held for a person's approval, hashes it with the rest, and replays the stored request unchanged — the value never selects an object",
    "app/services/tool_call_recording.py": "records `request.query_params` (and the matched route) into the server's tool-call log; masking and attribution read the recorded copy — no access decision depends on it",
}
_RAW_ATTRS = {"query_params", "_query_params", "query_string"}  # on anything
_REQUEST_ONLY_ATTRS = {"url", "scope"}  # only on a name that is the request (a model's `.scope` or an attachment's `.url` is not)
_REQUEST_NAMES = {"request", "req", "websocket", "ws"}


def _raw_query_reads(source: str) -> list[int]:
    """lines of a python file that read the raw query: `.query_params` / `._query_params` / `.query_string` on anything, `request.url` / `request.scope` (any alias is made from them), a `getattr`
    with one of those names, or the string key `"query_string"` (an ASGI scope key). Fails closed: a file that does not parse raises."""
    import ast

    hits: list[int] = []
    tree = ast.parse(source)
    # `request.url.path` (and scheme / host) is not the query: those inner `request.url` nodes are set aside; any other use of `request.url` (`.query`, an alias, `str(...)`) is a read
    path_only = {
        id(n.value)
        for n in ast.walk(tree)
        if isinstance(n, ast.Attribute) and n.attr in {"path", "scheme", "hostname", "port", "netloc"} and isinstance(n.value, ast.Attribute) and n.value.attr == "url"
    }
    for node in ast.walk(tree):
        if id(node) in path_only:
            continue
        if isinstance(node, ast.Attribute) and (node.attr in _RAW_ATTRS or (node.attr in _REQUEST_ONLY_ATTRS and isinstance(node.value, ast.Name) and node.value.id in _REQUEST_NAMES)):
            hits.append(node.lineno)
        elif isinstance(node, ast.Constant) and isinstance(node.value, str) and node.value in _RAW_ATTRS:
            hits.append(node.lineno)  # getattr(request, "query_params") · scope["query_string"]
    return hits


def test_no_route_or_dependency_reads_the_raw_query_without_declaring_it():
    app_root = ROOT / "backend" / "app"
    found = {
        str(path.relative_to(ROOT / "backend"))
        for path in app_root.rglob("*.py")
        if _raw_query_reads(path.read_text(encoding="utf-8"))
    }
    assert found == set(RAW_QUERY_READERS), f"the files that read the raw query changed — a key read this way is invisible to every `query` cell: +{sorted(found - set(RAW_QUERY_READERS))} -{sorted(set(RAW_QUERY_READERS) - found)}"
    for name, why in RAW_QUERY_READERS.items():
        assert not name.startswith(("app/routers/", "app/dependencies/")), f"{name}: a router or dependency may not read the raw query"
        assert len(why) >= 40, f"{name}: say what it does with the query"


@pytest.mark.parametrize(
    "source, reads",
    [
        ("def f(request):\n    return request.query_params.get('a')\n", True),
        ("def f(request):\n    url = request.url\n    return url.query\n", True),
        ("def f(request):\n    return f\"{request.url.query}\"\n", True),
        ("def f(request):\n    return getattr(request, 'query_params')\n", True),
        ("def f(scope):\n    return scope['query_string']\n", True),
        ("def f(request):\n    return request._query_params\n", True),
        ("def f(request):\n    \"\"\"a note that names query_params and request.url\"\"\"\n    return 1  # query_params\n", False),
        ("def f(query_params):\n    return query_params.get('x')\n", False),
        ("def f(item):\n    return item.url.query\n", False),  # not a request: an attachment's url is not the request's
        ("def f(request):\n    return request.url.path\n", False),  # the path is not the query
        ("def f(request):\n    return request.url.path + request.url.query\n", True),
        ("def f(request):\n    return str(request.url)\n", True),
    ],
)
def test_the_raw_query_reader_sees_reads_not_notes(source, reads):
    assert bool(_raw_query_reads(source)) is reads


# ---- answer cells (story 5153 · B3c, web side): `response_kind` of every row, read from the route HANDLER and held to it ---------------------------------------------------------------
RESPONSE_KINDS = {"envelope", "proxy_json", "event_stream"}
RESPONSE_KEYS = ["kind", "success_statuses", "extra_top_level_keys"]
_PASS_THROUGH = re.compile(r"return\s+proxyToFastapi(?:WithParams)?\(")
# anything that makes the web route author its own answer: a pass-through handler holds none of these
_OWN_ANSWER = re.compile(r"\bapiSuccess\w*\b|\bapiError\b|\bNextResponse\b|\bnew\s+Response\b|\bResponse\.json\b|\.json\s*\(")
_STATUS_201 = re.compile(r"apiSuccess\w*\([^;]*?,\s*201\s*,?\s*\)", re.S)  # (the whole apiSuccess family: `apiSuccessNoStore(…, undefined, 201)` of the one-time key answer is a 201 too — story 5236, PR 6468)
_REDIRECT_OR_COOKIE = re.compile(r"\bredirect\b|\.cookies\b|\bcookies\s*\(", re.I)


def test_the_201_reader_reads_the_whole_apisuccess_family() -> None:
    """[story 5236] the answer cell's status is read off the handler text: a handler that answers `apiSuccessNoStore(data, undefined, 201)` (the new key's plaintext must not be cached) gives 201 exactly as `apiSuccess(data, undefined, 201)` does,
    and an `apiSuccess…` call that gives no 201 does not read as one. Narrowing the pattern back to the bare `apiSuccess(` name turns the first line red (it was the CI of develop after PR 6468)."""
    assert _STATUS_201.search("return apiSuccessNoStore({ key }, undefined, 201);")
    assert _STATUS_201.search("return apiSuccess({ key }, undefined, 201);")
    assert _STATUS_201.search("return apiSuccessNoStore(\n  { key },\n  undefined,\n  201,\n);")
    assert not _STATUS_201.search("return apiSuccessNoStore({ key });")
    assert not _STATUS_201.search("return apiSuccess({ n: 201 }); const x = f(1, 201);")


def _handler_texts(r: dict) -> tuple[str, str]:
    """(raw, code-only) text of the row's exported handler: from its `export` to the next `export` (or the end of the file)."""
    web_file = API_ROOT / (r["path"][len("/api/"):].replace("{", "[").replace("}", "]")) / "route.ts"
    raw = web_file.read_text(encoding="utf-8")
    code = _code_only(raw)
    pat = r"export\s+(?:(?:async\s+)?function|const)\s+" + r["method"] + r"\b(.*?)(?=\nexport\s|\Z)"  # `export async function GET` and `export const GET = wrapper(...)`
    h_raw, h_code = re.search(pat, raw, re.S), re.search(pat, code, re.S)
    assert h_raw and h_code, f"{web_file}: no {r['method']} handler"
    return h_raw.group(1), h_code.group(1)


def _top_level_keys(body: str) -> set[str]:
    """the keys of an object literal's body (the text between its braces): split at commas that are not inside (), [] or {}; a part is `key: value` or the shorthand `key`. Fails closed on a spread or a computed key."""
    parts, depth, cur = [], 0, ""
    for ch in body:
        depth += ch in "([{"
        depth -= ch in ")]}"
        if ch == "," and depth == 0:
            parts.append(cur)
            cur = ""
        else:
            cur += ch
    parts.append(cur)
    keys = set()
    for part in (p.strip() for p in parts):
        if not part:
            continue
        m = re.match(r"([A-Za-z_][A-Za-z0-9_]*)\s*(?::|$)", part)
        assert m and not part.startswith(("...", "[")), f"an object key this reader does not model: {part[:40]!r}"
        keys.add(m.group(1))
    return keys


def test_every_response_kind_cell_is_filled_closed_and_not_a_guess_about_the_api():
    c = _load()
    assert "The web-port reply is `{data, meta}`" not in json.dumps(c["normative"]), "the old line was wrong for every proxy_json row (a conversation is a bare object)"
    assert "response_kind" in json.dumps(c["normative"]) and "extra_top_level_keys" in json.dumps(c["normative"]), "the normative text must say what the cell means"
    for r in c["allow"]:
        where = f'{r["method"]} {r["path"]}'
        cell = r["response_kind"]
        assert isinstance(cell, dict) and list(cell) == RESPONSE_KEYS, f"{where}: response_kind is exactly {RESPONSE_KEYS}"
        assert cell["kind"] in RESPONSE_KINDS, f"{where}: kind is one of {sorted(RESPONSE_KINDS)}"
        st = cell["success_statuses"]
        assert isinstance(st, list) and st and len(set(st)) == len(st) and all(type(s) is int and s in (200, 201) for s in st), f"{where}: success_statuses are 200 / 201, listed once"
        ex = cell["extra_top_level_keys"]
        assert isinstance(ex, list) and len(set(ex)) == len(ex) and all(isinstance(k, str) and re.fullmatch(r"[a-z_]{1,40}", k) for k in ex), f"{where}: extra_top_level_keys"
        assert not ex or cell["kind"] == "envelope", f"{where}: only an envelope has a top-level key beside data / error / meta"
        assert "response_kind" not in r["blank_cells"], f"{where}: a filled cell is not blank"
        assert r["active"] is ((r["method"], r["path"]) in ACTIVE_ROWS), f"{where}: a row is on only when every cell (the scope cell too) is filled"
    notes = c["response_notes"]
    assert "errors" in notes and all(isinstance(v, str) and len(v) >= 40 for v in notes.values())
    assert set(notes) - {"errors"} <= {f'{r["method"]} {r["path"]}' for r in c["allow"]}, "a note names a row that does not exist"
    for r in c["allow"]:
        key = f'{r["method"]} {r["path"]}'
        cell = r["response_kind"]
        if cell["extra_top_level_keys"] or len(cell["success_statuses"]) > 1 or cell["kind"] == "event_stream":
            assert key in notes, f"{key}: an answer that is not the plain case needs its note"


def test_every_response_kind_cell_matches_the_real_handler_and_the_real_server_route(backend_app):
    c = _load()
    seen = {"envelope": 0, "proxy_json": 0, "event_stream": 0}
    for r in c["allow"]:
        where = f'{r["method"]} {r["path"]}'
        cell = r["response_kind"]
        raw, code = _handler_texts(r)
        seen[cell["kind"]] += 1
        assert not _REDIRECT_OR_COOKIE.search(code) and "set-cookie" not in raw.lower(), f"{where}: a handler that redirects or sets a cookie itself is a different row"
        if cell["kind"] == "proxy_json":
            assert _PASS_THROUGH.search(code), f"{where}: proxy_json = the handler returns the proxy's answer"
            assert not _OWN_ANSWER.search(code), f"{where}: proxy_json = the handler builds NO answer of its own (an envelope or a parse makes it another kind)"
            assert cell["extra_top_level_keys"] == []
            route = _backend_route(backend_app, r["method"], r["backend_path"])
            assert route is not None, f'{where}: {r["backend_path"]} is not a server route'
            declared = route.status_code or 200
            if where == "POST /api/conversations/{conversation_id}/messages":
                src = (ROOT / "backend/app/routers/conversations.py").read_text(encoding="utf-8")
                assert declared == 201 and "isinstance(out, SendReplay)" in src and "response.status_code = 200" in src, f"{where}: 201 new · 200 replay is what the server route does"
                assert cell["success_statuses"] == [201, 200]
            else:
                assert cell["success_statuses"] == [declared], f"{where}: the server route declares {declared}"
        elif cell["kind"] == "envelope":
            assert re.search(r"\bapiSuccess\w*\(", code), f"{where}: envelope = the handler answers through apiSuccess"
            assert cell["success_statuses"] == ([201] if _STATUS_201.search(code) else [200]), f"{where}: the status apiSuccess is given"
            own = re.findall(r"\b(?:NextResponse|Response)\.json\(", code)
            if cell["extra_top_level_keys"]:
                assert len(own) == 1, f"{where}: exactly one hand-built answer carries the extra key"
                call = re.search(r"NextResponse\.json\(\s*\{(.*?)\}\s*\)", raw, re.S)
                assert call, f"{where}: the hand-built answer"
                names = _top_level_keys(call.group(1))
                assert {"data", "error", "meta"} <= names and set(cell["extra_top_level_keys"]) == names - {"data", "error", "meta"}, f"{where}: the keys of the hand-built answer are {sorted(names)}"
            else:
                assert not own, f"{where}: a hand-built answer in an envelope row with no extra key"
        else:
            assert "text/event-stream" in raw and re.search(r"status:\s*200", raw) and "upstream.body" in raw, f"{where}: a 200 stream of the upstream body"
            assert cell["success_statuses"] == [200]
    assert seen == {"envelope": 28, "proxy_json": 12, "event_stream": 1}, seen  # 12 = eight conversation reads (story 5228 AC1: + the unread total) + three conversation writes + the doc PATCH · was 11 = seven conversation reads + three conversation writes + the doc PATCH · 25 = the 23 before + the two agent reads (story 5228 AC2)


def test_the_working_row_note_stands_beside_the_docs_note_and_adds_no_row():
    """story 5245: the `/working` row got a response-cell note (the word of what the agent does now) — as a NEW key; the note of `GET /api/docs/{id}` (the handler is a timestamp check, not the document —
    the document lines of the gateway rely on it) stays word for word, and no row or exclusion was added by the change."""
    c = _load()
    notes = c["response_notes"]
    assert "GET /api/conversations/{conversation_id}/working" in notes and "GET /api/docs/{id}" in notes
    assert "timestamp check" in notes["GET /api/docs/{id}"] and "NOT the document" in notes["GET /api/docs/{id}"]
    assert "doing" in notes["GET /api/conversations/{conversation_id}/working"] and "closed list" in notes["GET /api/conversations/{conversation_id}/working"]
    assert sum(1 for r in c["allow"] if r["path"] == "/api/conversations/{conversation_id}/working") == 1
