import io
import struct
import zlib

from mathion.image_size import _read, file_image_size, image_size


def _chunk(kind: bytes, body: bytes) -> bytes:
    return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))


def _png(width: int, height: int) -> bytes:
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) + _chunk(b"IEND", b"")


def _gif(width: int, height: int) -> bytes:
    return b"GIF89a" + width.to_bytes(2, "little") + height.to_bytes(2, "little") + b"\x00\x00\x00;"


def _jpeg(width: int, height: int, sof: int = 0xC0, app_len: int = 60_000) -> bytes:
    app1 = b"\xff\xe1" + struct.pack(">H", app_len) + b"\x00" * (app_len - 2)
    sof_body = struct.pack(">BHHB", 8, height, width, 3) + b"\x01\x22\x00" * 3
    sof_seg = bytes([0xFF, sof]) + struct.pack(">H", len(sof_body) + 2) + sof_body
    return b"\xff\xd8" + app1 + sof_seg + b"\xff\xd9"


def test_png_size():
    assert image_size(_png(424, 445)) == (424, 445)


def test_gif_size():
    assert image_size(_gif(640, 278)) == (640, 278)


def test_jpeg_size_after_large_app_segment():
    assert image_size(_jpeg(1656, 451)) == (1656, 451)
    assert image_size(_jpeg(1656, 451, sof=0xC2)) == (1656, 451)


def test_jpeg_skips_markers_that_are_not_sizes():
    # DHT (C4), JPG (C8) and DAC (CC) sit in the SOF range but carry no size.
    data = _jpeg(300, 200)
    for kind in (0xC4, 0xC8, 0xCC):
        seg = bytes([0xFF, kind]) + struct.pack(">H", 9) + struct.pack(">BHHB", 8, 7, 7, 3) + b"\x00"
        assert image_size(data[:2] + seg + data[2:]) == (300, 200)


def test_jpeg_fill_bytes_and_bare_markers():
    data = _jpeg(300, 200, app_len=4)
    assert image_size(b"\xff\xd8\xff\xff\xff" + data[3:]) == (300, 200)
    assert image_size(b"\xff\xd8\xff\xd0\xff\x01" + data[2:]) == (300, 200)


def test_jpeg_stops_at_scan_or_end():
    sos = b"\xff\xda" + struct.pack(">H", 2)
    data = _jpeg(300, 200, app_len=4)
    assert image_size(data[:2] + sos + data[2:]) is None
    assert image_size(b"\xff\xd8\xff\xd9\x00\x02" + data[2:]) is None


def test_broken_headers_are_none_never_errors():
    for data in (
        b"\xff\xd8\xff",                                # marker cut off
        b"\xff\xd8\xff\xe0",                            # length cut off
        b"\xff\xd8\xff\xe0\x00\x00",                    # length below 2
        b"\xff\xd8\xff\xe0\xff\xff" + b"\x00" * 10,     # segment runs past the end
        b"\xff\xd8\xff\xc0\x00\x11\x08\x00",            # frame body cut off
        b"\xff\xd8\xff\xc0\x00\x02\x08\x00\x10\x00\x20",  # frame shorter than a size
        b"\xff\xd8\xff\xe0\x00\x04ab\x00" + _jpeg(3, 3)[2:],  # junk between segments
        b"GIF89a\x01",                                  # GIF cut off
        bytes.fromhex("47494638396102000300"),                 # GIF cut inside its screen block
        bytes.fromhex("89504e470d0a1a0a0000000d494844520000000100000002"),  # PNG cut inside IHDR
        bytes.fromhex("ffd8ffc000110800020001"),               # frame shorter than it says
        bytes.fromhex("ffd8ff000002ffc0000b080002000101011100"),  # FF 00 is not a marker
    ):
        assert image_size(data) is None, data


def test_gif87a_size():
    assert image_size(b"GIF87a" + _gif(12, 34)[6:]) == (12, 34)


def test_png_needs_a_proper_ihdr_first():
    data = _png(10, 10)
    assert image_size(data[:8] + _chunk(b"tEXt", b"x" * 13) + data[8:]) is None
    short = data[:8] + struct.pack(">I", 0) + data[12:]  # IHDR claims length 0
    assert image_size(short) is None
    assert image_size(_png(2**31, 5)) is None           # past PNG's own limit
    assert image_size(_png(2**31 - 1, 5)) == (2**31 - 1, 5)
    bad_crc = bytearray(_png(10, 10))
    bad_crc[30] ^= 1
    assert image_size(bytes(bad_crc)) is None


def test_crafted_jpeg_gives_up_early():
    # Endless fill bytes or empty segments: the walk stops long before the end.
    for filler in (b"\xff" * 2_000_000, b"\xff\x01" * 1_000_000, b"\xff\xfe\x00\x02" * 500_000):
        stream = _Counting(b"\xff\xd8" + filler + _jpeg(3, 3)[2:])
        assert _read(stream) is None
        assert stream.read_bytes < 20_000


class _Counting(io.BytesIO):
    def __init__(self, data: bytes):
        super().__init__(data)
        self.read_bytes = 0

    def read(self, n: int = -1) -> bytes:
        out = super().read(n)
        self.read_bytes += len(out)
        return out


def test_only_the_first_exif_segment_is_read():
    exif = b"Exif\x00\x00MM\x00*\x00\x00\x00\x08" + b"\x00" * 1086
    app1 = b"\xff\xe1" + struct.pack(">H", len(exif) + 2) + exif
    stream = _Counting(b"\xff\xd8" + app1 * 500 + _jpeg(3, 3, app_len=16)[2:])
    assert _read(stream) == (3, 3)
    assert stream.read_bytes < 20_000


def test_many_small_segments_still_read():
    app2 = b"\xff\xe2" + struct.pack(">H", 4) + b"\x00\x00"
    assert image_size(b"\xff\xd8" + app2 * 300 + _jpeg(3, 3)[2:]) == (3, 3)


def test_large_segment_is_skipped_not_read():
    stream = _Counting(_jpeg(1656, 451))
    assert _read(stream) == (1656, 451)
    assert stream.read_bytes < 100


def test_unreadable_is_none():
    assert image_size(b"") is None
    assert image_size(b"not an image") is None
    assert image_size(_png(10, 10)[:20]) is None
    assert image_size(b"\xff\xd8\xff\xd9") is None
    assert image_size(_gif(0, 5)) is None
    assert image_size(_png(5, 0)) is None


def test_file_image_size_reads_file(tmp_path):
    path = tmp_path / "pic.png"
    path.write_bytes(_png(424, 445))
    assert file_image_size(str(path)) == (424, 445)
    jpeg = tmp_path / "photo.jpg"
    jpeg.write_bytes(_jpeg(1656, 451))
    assert file_image_size(str(jpeg)) == (1656, 451)
    assert file_image_size(str(tmp_path / "missing.png")) is None
    assert file_image_size(str(tmp_path / "a\x00b.png")) is None
