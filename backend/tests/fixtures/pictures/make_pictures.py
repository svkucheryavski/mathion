"""The made-up pictures both header readers are tested on; run from backend/ with PYTHONPATH=."""
import json
import struct
import zlib
from pathlib import Path

from tests.test_image_size import _chunk, _gif, _jpeg, _png

HERE = Path(__file__).resolve().parent
OLX_STATIC = HERE.parent / "olx" / "course" / "static"


def _entry(e: str, tag: int, kind: int, value: int) -> bytes:
    return struct.pack(e + "HHI", tag, kind, 1) + (struct.pack(e + "HH", value, 0) if kind == 3 else struct.pack(e + "I", value))


def _app1(tiff: bytes) -> bytes:
    body = b"Exif\x00\x00" + tiff
    return b"\xff\xe1" + struct.pack(">H", len(body) + 2) + body


def _exif(orientation: int, big_endian: bool = True, before: int = 0, pad: int = 0, kind: int = 3) -> bytes:
    """An APP1 Exif segment: IFD0 after pad bytes, with `before` Make-like entries ahead of Orientation."""
    e = ">" if big_endian else "<"
    entries = [_entry(e, 0x010F + n, 2, 0) for n in range(before)] + [_entry(e, 0x0112, kind, orientation)]
    tiff = (b"MM" if big_endian else b"II") + struct.pack(e + "HI", 42, 8 + pad) + b"\x00" * pad
    tiff += struct.pack(e + "H", len(entries)) + b"".join(entries) + struct.pack(e + "I", 0)
    return _app1(tiff)


def _with(segment: bytes, jpeg: bytes) -> bytes:
    """The JPEG with a segment put right after its start marker."""
    return jpeg[:2] + segment + jpeg[2:]


def _small(width: int, height: int, sof: int = 0xC0) -> bytes:
    return _jpeg(width, height, sof=sof, app_len=16)


def _seg(marker: int, body: bytes) -> bytes:
    return bytes([0xFF, marker]) + struct.pack(">H", len(body) + 2) + body


def pictures() -> dict[str, tuple[bytes, list | None]]:
    cut_exif = b"\xff\xe1" + struct.pack(">H", 2 + 10) + b"Exif\x00\x00MM\x00*"
    app2 = b"\xff\xe2" + struct.pack(">H", 60_000) + b"\x00" * 59_998
    small = _small(300, 200)
    sof = small.index(b"\xff\xc0")
    bad_crc = bytearray(_png(424, 445))
    bad_crc[30] ^= 0xFF
    long_then_short = _app1(b"MM" + struct.pack(">HI", 42, 8) + struct.pack(">H", 2)
                            + _entry(">", 0x0112, 4, 6) + _entry(">", 0x0112, 3, 6) + struct.pack(">I", 0))
    no_ihdr = b"\x89PNG\r\n\x1a\n" + _chunk(b"tEXt", b"x" * 13) + _chunk(b"IHDR", struct.pack(">IIBBBBB", 5, 5, 8, 2, 0, 0, 0))
    short_frame = b"\xff\xd8" + _seg(0xC0, struct.pack(">BHH", 8, 200, 300)) + b"\xff\xd9"
    xmp = _seg(0xE1, b"http://ns.adobe.com/xap/1.0/\x00<x:xmpmeta/>")
    bad_order = bytearray(_exif(6, False))
    bad_order[10:12] = b"XX"
    count_2_then_1 = _app1(b"MM" + struct.pack(">HI", 42, 8) + struct.pack(">H", 2)
                           + struct.pack(">HHIHH", 0x0112, 3, 2, 1, 0) + _entry(">", 0x0112, 3, 6) + struct.pack(">I", 0))
    bad_magic = bytearray(_exif(6))
    bad_magic[12:14] = b"\x00\x00"
    count_0 = bytearray(_exif(6))
    count_0[24:28] = b"\x00\x00\x00\x00"
    return {
        "plain.png": (_png(424, 445), [424, 445, False]),
        "plain.gif": (_gif(640, 278), [640, 278, False]),
        "baseline.jpg": (_small(1656, 451), [1656, 451, False]),
        "progressive.jpg": (_small(300, 200, sof=0xC2), [300, 200, False]),
        "exif-1.jpg": (_with(_exif(1, True), small), [300, 200, False]),
        "exif-6-mm.jpg": (_with(_exif(6, True), _small(1656, 451)), [1656, 451, True]),
        "exif-3-ii.jpg": (_with(_exif(3, False), small), [300, 200, True]),
        "exif-cut.jpg": (_with(cut_exif, small), [300, 200, False]),
        "big-app.jpg": (_with(app2 + _exif(6, False), small), [300, 200, True]),
        "fill-bytes.jpg": (small[:2] + b"\xff\xff" + small[2:], [300, 200, False]),
        "bad-crc.png": (bytes(bad_crc), None),
        "huge-side.png": (b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", struct.pack(">IIBBBBB", 2**31, 5, 8, 2, 0, 0, 0)), None),
        "cut.jpg": (small[:sof + 10], None),
        "no-frame.jpg": (b"\xff\xd8\xff\xc4" + struct.pack(">H", 4) + b"\x00\x00\xff\xd9", None),
        "dht-then-frame.jpg": (_with(_seg(0xC4, b"\x00" * 6), small), [300, 200, False]),
        "exif-third.jpg": (_with(_exif(6, before=2), small), [300, 200, True]),
        "exif-padded-ifd.jpg": (_with(_exif(8, False, pad=12), small), [300, 200, True]),
        "exif-2.jpg": (_with(_exif(2), small), [300, 200, True]),
        "exif-0.jpg": (_with(_exif(0), small), [300, 200, False]),
        "exif-9.jpg": (_with(_exif(9), small), [300, 200, False]),
        "exif-long-type.jpg": (_with(_exif(6, kind=4), small), [300, 200, False]),
        "exif-long-then-short.jpg": (_with(long_then_short, small), [300, 200, True]),
        "exif-no-ifd.jpg": (_with(_app1(b"MM\x00*\x00\x00\x00\x08"), small), [300, 200, False]),
        "exif-cut-entry.jpg": (_with(_app1(b"MM\x00*\x00\x00\x00\x08\x00\x01"), small), [300, 200, False]),
        "exif-ifd-past-end.jpg": (_with(_app1(b"MM\x00*\x00\x01\x00\x00"), small), [300, 200, False]),
        "exif-bad-order.jpg": (_with(bytes(bad_order), small), [300, 200, False]),
        "exif-bad-magic.jpg": (_with(bytes(bad_magic), small), [300, 200, False]),
        "exif-count-0.jpg": (_with(bytes(count_0), small), [300, 200, False]),
        "exif-count-2-then-1.jpg": (_with(count_2_then_1, small), [300, 200, True]),
        "exif-past-window.jpg": (_with(_exif(6, pad=1100), small), [300, 200, False]),
        "two-exif.jpg": (_with(_exif(1) + _exif(6), small), [300, 200, False]),
        "bare-markers.jpg": (small[:2] + b"\xff\xd0\xff\xd7\xff\x01" + small[2:], [300, 200, False]),
        "xmp-then-exif.jpg": (_with(xmp + _exif(6), small), [300, 200, True]),
        "short-app1-then-exif.jpg": (_with(_seg(0xE1, b"Exi") + _exif(6), small), [300, 200, True]),
        "exif-window-edge-in.jpg": (_with(_exif(6, pad=1002), small), [300, 200, True]),
        "exif-window-edge-out.jpg": (_with(_exif(6, pad=1003), small), [300, 200, False]),
        "sof-c1.jpg": (_small(300, 200, sof=0xC1), [300, 200, False]),
        "sof-cf.jpg": (_small(300, 200, sof=0xCF), [300, 200, False]),
        "c8-then-frame.jpg": (_with(_seg(0xC8, b"\x00" * 6), small), [300, 200, False]),
        "cc-then-frame.jpg": (_with(_seg(0xCC, b"\x00" * 6), small), [300, 200, False]),
        "length-0.jpg": (small[:2] + b"\xff\xe2\x00\x00" + small[2:], None),
        "length-1.jpg": (small[:2] + b"\xff\xe2\x00\x01" + small[2:], None),
        "gif-13.gif": (_gif(12, 34)[:13], [12, 34, False]),
        "gif-12.gif": (_gif(12, 34)[:12], None),
        "gif-loose.gif": (b"GIF8xa" + _gif(12, 34)[6:], None),
        "png-33.png": (_png(424, 445)[:33], [424, 445, False]),
        "fill-998.jpg": (small[:2] + b"\xff" * 998 + small[2:], [300, 200, False]),
        "fill-999.jpg": (small[:2] + b"\xff" * 999 + small[2:], None),
        "ff00-first.jpg": (small[:2] + b"\xff\x00\x00\x02" + small[2:], None),
        "eoi-first.jpg": (small[:2] + b"\xff\xd9\x00\x02" + small[2:], None),
        "sos-first.jpg": (small[:2] + _seg(0xDA, b"\x00" * 4) + small[2:], None),
        "short-frame.jpg": (short_frame, None),
        "zero-height.jpg": (_small(300, 0), None),
        "plain87.gif": (b"GIF87a" + _gif(12, 34)[6:], [12, 34, False]),
        "zero-height.gif": (_gif(640, 0), None),
        "no-ihdr.png": (no_ihdr, None),
        "max-side.png": (_png(2**31 - 1, 3), [2**31 - 1, 3, False]),
        "zero-width.gif": (_gif(0, 278), None),
        "text.png": (b"hello", None),
    }


def viewable_png(width: int, height: int) -> bytes:
    """A PNG a browser shows: three solid colour bands, top to bottom."""
    bands = [(186, 220, 240), (120, 190, 120), (230, 210, 160)]
    rows = b"".join(b"\x00" + bytes(bands[min(y * 3 // height, 2)]) * width for y in range(height))
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", zlib.compress(rows, 9)) + _chunk(b"IEND", b"")


def main() -> None:
    (OLX_STATIC / "dnd-map.png").write_bytes(viewable_png(400, 300))   # the golden course's drag-and-drop picture
    expected = {}
    for name, (data, want) in pictures().items():
        (HERE / name).write_bytes(data)
        expected[name] = want
    (HERE / "expected.json").write_text(json.dumps(expected, indent=2) + "\n", "utf-8")


if __name__ == "__main__":
    main()
