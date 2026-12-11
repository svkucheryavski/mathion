"""A picture's width and height from its PNG, GIF or JPEG header, without decoding."""
import io
import struct
import zlib
from typing import BinaryIO

_PNG = b"\x89PNG\r\n\x1a\n"
# Start-of-frame markers; C4 (DHT), C8 (JPG) and CC (DAC) are not frames.
_SOF = {0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF}
# Markers without a length field.
_BARE = {0x01, *range(0xD0, 0xD8)}
_PNG_MAX_SIDE = 2**31 - 1
# A real header reaches its frame within a few dozen markers; a crafted one is given up.
_MAX_STEPS = 1000


def _jpeg(f: BinaryIO) -> tuple[int, int] | None:
    steps = 0
    while True:
        byte = f.read(1)
        if byte != b"\xff":
            return None
        marker = f.read(1)
        while marker == b"\xff":                        # fill bytes before a marker
            steps += 1
            if steps > _MAX_STEPS:
                return None
            marker = f.read(1)
        steps += 1
        if steps > _MAX_STEPS:
            return None
        if not marker:
            return None
        kind = marker[0]
        if kind in (0x00, 0xD9, 0xDA):                  # not a marker, end of image, or image data
            return None
        if kind in _BARE:
            continue
        raw = f.read(2)
        if len(raw) < 2:
            return None
        length = struct.unpack(">H", raw)[0]
        if length < 2:
            return None
        if kind in _SOF:
            if length < 8:                              # too short to hold a size
                return None
            body = f.read(length - 2)
            if len(body) < length - 2:                  # the segment is cut off
                return None
            height, width = struct.unpack(">HH", body[1:5])
            return width, height
        f.seek(length - 2, io.SEEK_CUR)


def _read(f: BinaryIO) -> tuple[int, int] | None:
    head = f.read(33)                                  # PNG signature + whole IHDR chunk
    size: tuple[int, int] | None = None
    if head.startswith(_PNG) and len(head) == 33 and head[8:16] == b"\x00\x00\x00\x0dIHDR" \
            and zlib.crc32(head[12:29]) == struct.unpack(">I", head[29:33])[0]:
        size = struct.unpack(">II", head[16:24])
        if max(size) > _PNG_MAX_SIDE:
            return None
    elif head[:6] in (b"GIF87a", b"GIF89a") and len(head) >= 13:   # the whole screen block
        size = struct.unpack("<HH", head[6:10])
    elif head[:2] == b"\xff\xd8":
        f.seek(2)
        size = _jpeg(f)
    if size is None or size[0] <= 0 or size[1] <= 0:
        return None
    return size


def image_size(data: bytes) -> tuple[int, int] | None:
    """(width, height), or None when the header is not a readable PNG, GIF or JPEG."""
    return _read(io.BytesIO(data))


def file_image_size(path: str) -> tuple[int, int] | None:
    """image_size for a file on disk, reading only its header; None when it cannot be read."""
    try:
        with open(path, "rb") as f:
            return _read(f)
    except (OSError, ValueError):                   # ValueError: a NUL in the path
        return None
