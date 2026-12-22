"""story 5215 — a second computer's picture is DRAWN AGAIN before it is stored (services/paired_picture.py): what goes in, what comes out, and which paths are such a picture's."""
import io
import uuid

import pytest
from PIL import Image

from app.services import paired_picture as pp

ORG, PROJ, ROOM = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
MARK = b"SECRET-PLACE-37.5665"


def _bytes(im: Image.Image, fmt: str, **kw) -> bytes:
    b = io.BytesIO()
    im.save(b, format=fmt, **kw)
    return b.getvalue()


def _open(data: bytes) -> Image.Image:
    im = Image.open(io.BytesIO(data))
    im.load()
    return im


def test_01_nothing_but_the_pixels_of_the_old_file_is_kept():
    exif = Image.Exif()
    exif[0x010E] = MARK.decode()                       # ImageDescription
    exif.get_ifd(0x8825)[1] = "N"                      # the GPS block
    exif.get_ifd(0x8825)[2] = (37.0, 33.0, 59.0)
    raw = _bytes(Image.new("RGB", (40, 30), (200, 30, 30)), "JPEG", exif=exif, comment=MARK) + b"PK\x03\x04" + MARK   # and another file behind the picture
    assert raw.count(MARK) == 3 and _open(raw).getexif().get_ifd(0x8825)      # (the picture this test sends does carry them)
    out = pp.redraw(raw)
    assert out is not None and (out.width, out.height) == (40, 30)
    assert MARK not in out.data and b"Exif" not in out.data
    back = _open(out.data)
    assert back.format == "JPEG" and not back.getexif() and "comment" not in back.info
    r, g, b = back.getpixel((20, 15))
    assert abs(r - 200) < 12 and abs(g - 30) < 12 and abs(b - 30) < 12


def test_02_a_picture_turned_by_its_note_is_turned_in_its_pixels():
    exif = Image.Exif()
    exif[0x0112] = 6                                   # «turn it a quarter» — the way a phone stores an upright photo
    out = pp.redraw(_bytes(Image.new("RGB", (40, 20), "white"), "JPEG", exif=exif))
    assert out is not None and (out.width, out.height) == (20, 40) and _open(out.data).size == (20, 40)


def test_03_png_and_webp_are_taken_and_what_is_see_through_becomes_white():
    im = Image.new("RGBA", (20, 20), (0, 0, 0, 0))
    for fmt, kw in (("PNG", {}), ("WEBP", {"lossless": True})):
        out = pp.redraw(_bytes(im, fmt, **kw))
        assert out is not None, fmt
        assert min(_open(out.data).getpixel((10, 10))) > 245, fmt
    palette = Image.new("P", (20, 20), 0)
    assert pp.redraw(_bytes(palette, "PNG")) is not None


@pytest.mark.parametrize("raw", [
    b"", b"hello", b"\xff\xd8\xff" + b"\x00" * 200, b"\x89PNG\r\n\x1a\n" + b"\x00" * 200, b"<svg xmlns='http://www.w3.org/2000/svg'/>",
    _bytes(Image.new("RGB", (400, 400), "red"), "JPEG")[:900],                 # cut short
    _bytes(Image.new("P", (8, 8), 1), "GIF"), _bytes(Image.new("RGB", (8, 8)), "BMP"), _bytes(Image.new("RGB", (8, 8)), "TIFF"),
], ids=["empty", "words", "jpeg-head-only", "png-head-only", "svg", "cut-short", "gif", "bmp", "tiff"])
def test_04_what_is_not_a_jpeg_png_or_webp_that_opens_is_nothing(raw):
    assert pp.redraw(raw) is None


def test_05_a_small_file_with_a_very_large_picture_is_refused_before_its_pixels_are_read(monkeypatch):
    big = _bytes(Image.new("1", (4096, 4097)), "PNG")
    assert len(big) < pp.PICTURE_MAX_BYTES
    from PIL import PngImagePlugin

    def _no(*_a, **_k):
        raise AssertionError("the pixels were read")

    monkeypatch.setattr(PngImagePlugin.PngImageFile, "load", _no)
    reached = []
    monkeypatch.setattr(pp.ImageOps, "exif_transpose", lambda im: reached.append(1) or im)
    assert pp.redraw(big) is None and reached == []
    monkeypatch.undo()
    assert pp.redraw(_bytes(Image.new("1", (4096, 4096)), "PNG")) is not None      # exactly the limit


def test_06_the_paths_are_this_rooms_own_and_exactly_the_ones_made_here():
    for project in (PROJ, None):
        good = pp.new_object_path(ORG, project, ROOM)
        assert pp.is_paired_path(good, ORG, project, ROOM)
        assert good != pp.new_object_path(ORG, project, ROOM)
        for o, p, r in ((uuid.uuid4(), project, ROOM), (ORG, uuid.uuid4(), ROOM), (ORG, project, uuid.uuid4())):
            assert not pp.is_paired_path(good, o, p, r)
        for bad in (good + "x", good + "\n", good.replace("paired/", "mcp/"), good.replace("paired/", ""), good.replace("paired/", "paired/../"), good.replace(".jpg", ".png"), "/" + good,
                    "https://storage.googleapis.com/sprintable-memo-attachments/" + good, good.upper(), good + "?x=1"):
            assert not pp.is_paired_path(bad, ORG, project, ROOM), bad


def test_07_the_name_is_the_persons_with_the_ending_of_what_is_stored():
    assert pp.shown_name("IMG_1.HEIC") == "IMG_1.jpg"
    assert pp.shown_name("휴가 사진.png") == "휴가 사진.jpg"
    assert pp.shown_name("run.exe") == "run.jpg"
    assert pp.shown_name(".png") == "picture.jpg" and pp.shown_name("\n") == "picture.jpg"
    assert pp.shown_name("a/b\\c\x00.jpg") == "a b c.jpg"
    assert len(pp.shown_name("가" * 500 + ".jpg")) == 124


def test_08_the_picture_to_look_at_is_small_whatever_the_picture_is():
    noisy = Image.effect_noise((3000, 2000), 120).convert("RGB")
    out = pp.for_view(_bytes(noisy, "JPEG", quality=95))
    assert out is not None and len(out.data) <= pp.VIEW_MAX_BYTES and max(out.width, out.height) <= 1280
    plain = pp.for_view(_bytes(Image.new("RGB", (3000, 2000), "navy"), "PNG"))
    assert plain is not None and (plain.width, plain.height) == (1280, 853)
    assert pp.for_view(b"words") is None
