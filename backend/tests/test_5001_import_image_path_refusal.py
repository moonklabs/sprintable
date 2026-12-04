"""story 5001 — an agent's own picture file (`image_path`) that the hosted server cannot see is refused in plain words that say what to DO.

A hosted MCP server looks for `image_path` on ITS disk, so an agent's file is never there; the Sprintable desktop app (a build that converts it, story 4893) reads the file on the agent's computer and sends the bytes.
The server cannot tell an old app from no app at all (the app's bridge names itself nowhere), so the refusal has to say both fixes — and it must not send anyone to retype a picture as base64 or to a raw endpoint
(the way customer zero was pushed on 11-24). A file this server CAN see still goes through as before (the control).
"""
from __future__ import annotations

import base64
from unittest.mock import AsyncMock

import pytest

from sprintable_mcp.tools import visual_artifacts as va
from sprintable_mcp.tools.visual_artifacts import ImportImageArtifactInput, import_image_artifact

# a 1x1 PNG
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")


def _text(result) -> str:
    return result[0].text


@pytest.mark.anyio
async def test_a_path_this_server_cannot_see_is_refused_with_what_to_do_in_plain_words(tmp_path):
    missing = str(tmp_path / "shot-1440.png")
    text = _text(await import_image_artifact(ImportImageArtifactInput(title="t", image_path=missing)))
    assert missing in text, "the path the agent gave is named"
    for must in ("최신 버전", "새로 시작", "데스크톱 앱", "이미 이 컴퓨터에서 돌고 있는 경우"):
        assert must in text, must  # the app update + restart · the direct-connection case · the «this server already runs on this computer, check the path» case (never read as «run it yourself»)


@pytest.mark.anyio
async def test_the_refusal_says_version_not_the_teams_word_for_a_build(tmp_path):
    text = _text(await import_image_artifact(ImportImageArtifactInput(title="t", image_path="/Users/someone/shot.png")))
    assert "최신 판" not in text and "최신 버전" in text  # a person who sees it for the first time says «버전»


@pytest.mark.anyio
async def test_the_refusal_does_not_send_anyone_to_base64_or_the_raw_endpoint():
    text = _text(await import_image_artifact(ImportImageArtifactInput(title="t", image_path="/Users/someone/shot.png")))
    body = text.replace("/Users/someone/shot.png", "<path>")  # (the echoed path is the agent's own — judged without it)
    for banned in ("image_base64", "base64", "import-image", "$SPRINTABLE_API_URL", "원시 엔드포인트", "curl", "직접 돌리"):  # «직접 돌리» = never tell a person to run the server themselves
        assert banned not in body, banned


@pytest.mark.anyio
async def test_a_directory_or_other_non_file_gets_the_same_honest_first_line(tmp_path):
    text = _text(await import_image_artifact(ImportImageArtifactInput(title="t", image_path=str(tmp_path))))  # an existing folder is not a picture file either
    assert "일반 파일이 아니에요" in text.splitlines()[0] or "일반 파일이 아니에요" in text, text


@pytest.mark.anyio
async def test_the_refusal_has_a_code_a_client_can_branch_on_and_the_echoed_path_stays_one_readable_block():
    nasty = "/x/a\nb\x1b[31m" + "y" * 500 + ".png"
    text = _text(await import_image_artifact(ImportImageArtifactInput(title="t", image_path=nasty)))
    first = text.splitlines()[0]
    assert first.startswith("Error: IMAGE_PATH_NOT_VISIBLE: "), first
    assert '"code": "IMAGE_PATH_NOT_VISIBLE"' in text
    assert "\x1b" not in text and "a\nb" not in text, "control characters in the echoed path are replaced"
    assert "y" * 300 not in text, "a very long path is cut"


@pytest.mark.anyio
async def test_a_file_this_server_can_see_still_goes_through(tmp_path, monkeypatch):
    f = tmp_path / "ok.png"
    f.write_bytes(PNG)
    post = AsyncMock(return_value={"id": "artifact-1"})
    monkeypatch.setattr(va.client, "post", post)
    text = _text(await import_image_artifact(ImportImageArtifactInput(title="t", image_path=str(f))))
    assert "artifact-1" in text
    body = post.await_args.kwargs["json"]
    assert body["content_type"] == "image/png" and base64.b64decode(body["image_base64"]) == PNG, "the bytes are exactly the file's"


def test_the_registered_tool_description_no_longer_promises_a_refusal_that_points_to_another_road():
    from sprintable_mcp import server

    desc = next(entry[1] for entry in server._TOOL_DEFS if entry[0] == "sprintable_import_image_artifact")
    assert "까닭과 다른 길을 알려 준다" not in desc
    assert "«무엇을 하면 되는지»" in desc
