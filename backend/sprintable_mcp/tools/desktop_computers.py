"""story 5141 — which app version each computer of the organization runs (one read tool).

An agent that is a member of the organization may read it, like a person (the product sets no separate right for agents). Only what the computer itself said and is not a secret: its name, the app
version it said, when the server saw that, and when it last heard from the computer. A computer that never said a version (an app from before this line) is told as «모름 (오래된 앱)» — never 0, never blank.
"""
from __future__ import annotations

from mcp.types import TextContent

from ..api_client import client
from ..response import err, ok
from ..schemas import SprintableInput

UNKNOWN_OLD_APP = "모름 (오래된 앱)"


class ListComputerVersionsInput(SprintableInput):
    pass


async def list_computer_versions(args: ListComputerVersionsInput) -> list[TextContent]:
    """조직의 컴퓨터마다 맥 앱 버전 — 이름 · 버전 · 본 시각 · 마지막으로 소식 들은 시각. 버전을 한 번도 안 알려 준 옛 앱은 «모름 (오래된 앱)»."""
    try:
        result = await client.get("/api/v2/desktop/computers/versions")
    except Exception as exc:
        return err(exc)
    items = []
    for c in (result or {}).get("computers", []) if isinstance(result, dict) else []:
        items.append({
            "computer_id": c.get("computer_id"),
            "device_name": c.get("device_name"),
            "app_version": c.get("app_version") or UNKNOWN_OLD_APP,
            "app_version_seen_at": c.get("app_version_seen_at"),
            "last_heard_at": c.get("last_heard_at"),
        })
    out: dict = {"computers": items}
    if isinstance(result, dict) and result.get("truncated"):
        out["truncated"] = True  # more computers than the list holds (the newest are here)
    return ok(out)
