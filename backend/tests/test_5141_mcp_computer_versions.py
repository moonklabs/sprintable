"""story 5141 — sprintable_list_computer_versions (MCP): a thin read of GET /api/v2/desktop/computers/versions.

A computer that never said its app version (null) is told as «모름 (오래된 앱)» — never 0, never blank, never null in the answer. Nothing but the five fields the server gives is passed on.
"""
from __future__ import annotations

import json
from unittest.mock import AsyncMock, MagicMock, patch

import pytest


@pytest.fixture
def anyio_backend():
    return "asyncio"


def _server(computers, truncated=False):
    c = MagicMock()
    c.get = AsyncMock(return_value={"computers": computers, "truncated": truncated})
    return c


@pytest.mark.anyio
async def test_a_known_version_is_shown_as_it_was_said_and_an_unknown_one_is_the_old_app_word():
    from sprintable_mcp.tools import desktop_computers as dc

    client = _server([
        {"computer_id": "c1", "device_name": "공용 맥", "app_version": "0.2.504 (4bac093)", "app_version_seen_at": "2026-12-04T09:00:00Z", "last_heard_at": "2026-12-04T09:01:00Z"},
        {"computer_id": "c2", "device_name": "옛 앱 맥", "app_version": None, "app_version_seen_at": None, "last_heard_at": "2026-12-04T08:00:00Z"},
    ])
    with patch.object(dc, "client", client):
        out = await dc.list_computer_versions(dc.ListComputerVersionsInput())
    client.get.assert_awaited_once_with("/api/v2/desktop/computers/versions")
    data = json.loads(out[0].text)
    assert [c["app_version"] for c in data["computers"]] == ["0.2.504 (4bac093)", dc.UNKNOWN_OLD_APP]
    assert dc.UNKNOWN_OLD_APP == "모름 (오래된 앱)"
    assert all(c["app_version"] not in (None, "", "0", 0) for c in data["computers"])      # never 0 · never blank · never null
    assert [c["device_name"] for c in data["computers"]] == ["공용 맥", "옛 앱 맥"]
    assert "truncated" not in data


@pytest.mark.anyio
async def test_only_the_five_fields_are_passed_on_and_truncation_is_said():
    from sprintable_mcp.tools import desktop_computers as dc

    client = _server([{"computer_id": "c1", "device_name": "맥", "app_version": "0.2.510", "app_version_seen_at": None, "last_heard_at": None, "secret_thing": "x"}], truncated=True)
    with patch.object(dc, "client", client):
        data = json.loads((await dc.list_computer_versions(dc.ListComputerVersionsInput()))[0].text)
    assert set(data["computers"][0]) == {"computer_id", "device_name", "app_version", "app_version_seen_at", "last_heard_at"}
    assert data["truncated"] is True


@pytest.mark.anyio
async def test_an_error_of_the_server_comes_back_as_an_error_not_an_empty_list():
    from sprintable_mcp.api_client import SprintableApiError
    from sprintable_mcp.tools import desktop_computers as dc

    client = MagicMock()
    client.get = AsyncMock(side_effect=SprintableApiError(403, "FORBIDDEN", "no", {}))
    with patch.object(dc, "client", client):
        out = await dc.list_computer_versions(dc.ListComputerVersionsInput())
    assert out[0].text.startswith("Error:")
