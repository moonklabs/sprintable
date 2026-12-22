"""story 5215 — a second computer's picture is DRAWN AGAIN before it is stored (services/paired_picture.py): what goes in, what comes out, and which paths are such a picture's."""
import io
import uuid

import pytest
from PIL import Image, PngImagePlugin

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
    read = []
    real = PngImagePlugin.PngImageFile.load
    monkeypatch.setattr(PngImagePlugin.PngImageFile, "load", lambda self: read.append(self.size) or real(self))   # (noted, not thrown: `redraw` takes every failure for «not a picture»)
    assert pp.redraw(big) is None and read == []
    assert pp.redraw(_bytes(Image.new("1", (4096, 4096)), "PNG")) is not None      # exactly the limit
    assert read != []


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


def _capture(size=(2880, 1800)) -> bytes:
    """a screen capture: rows of small sharp marks on white"""
    im = Image.new("RGB", size, "white")
    for y in range(20, size[1], 90):
        for x in range(20, size[0] - 20, 26):
            im.paste((30, 30, 36), (x, y, x + 3 + (x * y) % 14, y + 22))
    return _bytes(im, "PNG")


def test_08_the_picture_to_look_at_is_small_whatever_the_picture_is():
    noisy = Image.effect_noise((3000, 2000), 120).convert("RGB")
    out = pp.for_view(_bytes(noisy, "JPEG", quality=95))
    assert out is not None and len(out.data) <= pp.VIEW_MAX_BYTES and max(out.width, out.height) <= 1280      # (the worst there is: it goes down until it fits)
    small = pp.for_view(_bytes(Image.new("RGB", (300, 200), "navy"), "PNG"))
    assert small is not None and (small.width, small.height) == (300, 200)                                      # never made larger
    assert pp.for_view(b"words") is None


def test_09_a_screen_capture_keeps_2048_px_and_a_photo_loses_size_before_quality():
    out = pp.for_view(_capture())
    assert out is not None and (out.width, out.height) == (2048, 1280) and len(out.data) <= pp.VIEW_MAX_BYTES
    # a photo-like picture that fits at 2048 px only below quality 75: it is sent smaller instead
    grain = Image.effect_noise((2400, 1800), 14).convert("RGB")
    raw = _bytes(grain, "JPEG", quality=92)
    assert pp.prepare_image(raw, steps=((2048, (75,)),), max_bytes=pp.VIEW_MAX_BYTES) is None
    assert pp.prepare_image(raw, steps=((2048, (50,)),), max_bytes=pp.VIEW_MAX_BYTES) is not None
    out = pp.for_view(raw)
    assert out is not None and (out.width, out.height) == (1600, 1200)


def test_10_what_is_stored_never_weighs_more_than_what_may_arrive():
    tile = Image.effect_noise((16, 16), 110).convert("RGB")      # (the same grain over and over: a PNG of 500 KB, a JPEG of 8 MB)
    grain = Image.new("RGB", (4096, 4096))
    for x in range(0, 4096, 16):
        for y in range(0, 4096, 16):
            grain.paste(tile, (x, y))
    raw = _bytes(grain, "PNG")
    assert len(raw) <= pp.PICTURE_MAX_BYTES
    out = pp.redraw(raw)
    assert out is not None and len(out.data) <= pp.PICTURE_MAX_BYTES
    # at its own size it is heavier than that at the last quality: it was made smaller
    whole = io.BytesIO()
    _open(raw).convert("RGB").save(whole, format="JPEG", quality=60, optimize=True)
    assert whole.tell() > pp.PICTURE_MAX_BYTES and out.width in (2048, 1024) and out.width == out.height


def test_11_two_pictures_are_drawn_at_a_time_and_the_rest_goes_on():
    import asyncio
    import threading

    from app.services.chat_attachment_read import draw

    lock, go = threading.Lock(), threading.Event()
    live = most = 0

    def slow(raw: bytes) -> bytes:
        nonlocal live, most
        with lock:
            live += 1
            most = max(most, live)
        go.wait(5)
        with lock:
            live -= 1
        return raw

    async def scene():
        all_ = [asyncio.create_task(draw(slow, bytes([n]))) for n in range(6)]
        for _ in range(20):
            await asyncio.sleep(0.01)          # (this loop goes on while they are drawn)
        go.set()
        return await asyncio.gather(*all_)

    assert asyncio.run(scene()) == [bytes([n]) for n in range(6)]
    assert most == 2
