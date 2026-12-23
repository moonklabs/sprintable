"""story 5232 — a second computer's files go by the main computer's rule (services/paired_file.py): the numbers are the main computer's own, the path is the room's own folder, the name is safe."""
import uuid

import pytest

from app.services import paired_file as pf
from app.services.attachment_limits import HUMAN_ATTACHMENT_MAX_BYTES

ORG, PROJ, ROOM = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
U = "0b6f3a52-1c3d-4e0a-9c1e-2f4a5b6c7d8e"


def _prefix(project=PROJ, room=ROOM):
    from app.services.mcp_attachment_upload import chat_attachment_path_prefix

    return chat_attachment_path_prefix(ORG, project, room)


def test_01_the_numbers_are_the_main_computers_own_and_defined_once():
    assert pf.FILE_MAX_BYTES is HUMAN_ATTACHMENT_MAX_BYTES and pf.FILE_MAX_BYTES == 100 * 1024 * 1024
    from app.routers import conversations

    assert pf.FILES_PER_MESSAGE == conversations._MAX_ATTACHMENTS == 10


@pytest.mark.parametrize("n", [0, 1, 2, 3, 4, 5, 1023, 1024, 1025, 100 * 1024 * 1024 - 1, 100 * 1024 * 1024, 100 * 1024 * 1024 + 1, 100 * 1024 * 1024 + 2])
def test_02a_the_size_told_from_the_letters_is_the_exact_size_of_what_they_hold(n):
    import base64

    assert pf.decoded_size(base64.b64encode(b"\x00" * n).decode()) == n


@pytest.mark.parametrize("name,kept", [
    ("report.pdf", "report.pdf"), ("IMG_0042.HEIC", "IMG_0042.HEIC"), ("화면 녹화 2026.mov", "_2026.mov"), ("a b/c\\d.txt", "a_b_c_d.txt"),
    ("", "file"), ("한글만", "_"), ("x" * 300 + ".zip", "x" * 124 + ".zip"),
])
def test_02_the_stored_name_is_what_the_browser_route_makes_of_a_name(name, kept):
    out = pf.stored_name(name)
    assert out == kept and len(out) <= 128


def test_03_a_path_is_the_rooms_own_folder_then_a_uuid_then_the_safe_name():
    path = pf.new_object_path(ORG, PROJ, ROOM, "화면 녹화.mov")
    assert path.startswith(_prefix()) and pf.is_room_file_path(path, ORG, PROJ, ROOM)
    assert pf.new_object_path(ORG, PROJ, ROOM, "a.pdf") != pf.new_object_path(ORG, PROJ, ROOM, "a.pdf")   # (never the same place twice)
    assert pf.is_room_file_path(f"{_prefix()}{U}-note.pdf", ORG, PROJ, ROOM)      # a file the browser route stored for this room is such a path too


@pytest.mark.parametrize("make", [
    lambda: f"https://evil.example/{U}-a.pdf",                                    # an address
    lambda: f"{_prefix(room=uuid.uuid4())}{U}-a.pdf",                              # another room
    lambda: f"{_prefix(project=uuid.uuid4())}{U}-a.pdf",                           # another project
    lambda: f"{_prefix()}paired/{U}.jpg",                                          # the 5215 mark is not a file of this kind
    lambda: f"{_prefix()}../{U}-a.pdf",                                            # a step up
    lambda: f"{_prefix()}{U}-../a.pdf",
    lambda: f"{_prefix()}{U}-a/b.pdf",                                             # a folder behind it
    lambda: f"{_prefix()}x/{U}-a.pdf",                                             # a folder before it
    lambda: f"{_prefix()}{U}-",                                                    # no name
    lambda: f"{_prefix()}{U}-" + "a" * 129,                                        # too long a name
    lambda: f"{_prefix()}not-a-uuid-a.pdf",
    lambda: f"{_prefix()}{U}-a.pdf\n",
    lambda: f"{_prefix()}{U}-a b.pdf",                                             # (the route makes `_` of a space: this is not one it made)
    lambda: _prefix().rstrip("/"),
    lambda: "",
])
def test_04_nothing_but_such_a_path_is_taken(make):
    assert pf.is_room_file_path(make(), ORG, PROJ, ROOM) is False


def test_05_a_room_with_no_project_has_its_own_shape():
    assert pf.is_room_file_path(f"{_prefix(project=None)}{U}-a.pdf", ORG, None, ROOM)
    assert not pf.is_room_file_path(f"{_prefix(project=None)}{U}-a.pdf", ORG, PROJ, ROOM)


@pytest.mark.parametrize("name,shown", [
    ("보고서 최종.pdf", "보고서 최종.pdf"), ("a\nb\x00c.txt", "a b c.txt"), ("../../etc/passwd", ".. .. etc passwd"), ("", "file"), ("   ", "file"),
])
def test_06_the_shown_name_is_the_persons_own_with_no_control_character_and_no_folder_step(name, shown):
    assert pf.shown_name(name) == shown
    assert len(pf.shown_name("가" * 1000)) == 255


@pytest.mark.parametrize("declared,shown", [
    ("application/pdf", "application/pdf"), ("image/heic", "image/heic"), ("video/quicktime", "video/quicktime"),
    ("text/html", "text/html"), ("", pf.GENERIC_TYPE), (None, pf.GENERIC_TYPE), ("a b", pf.GENERIC_TYPE), ("x/y; charset=x", pf.GENERIC_TYPE), ("image/png\r\nX: y", pf.GENERIC_TYPE),
])
def test_07_the_kind_is_the_declared_one_when_it_has_the_shape_of_a_media_type(declared, shown):
    assert pf.shown_type(declared) == shown
