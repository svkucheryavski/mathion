"""A picture's width, height and JPEG rotation from its PNG, GIF or JPEG header, without decoding."""
import io
import struct
import zlib
from typing import BinaryIO, NamedTuple

_PNG = b"\x89PNG\r\n\x1a\n"
# Start-of-frame markers; C4 (DHT), C8 (JPG) and CC (DAC) are not frames.
_SOF = {0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF}
# Markers without a length field.
_BARE = {0x01, *range(0xD0, 0xD8)}
_PNG_MAX_SIDE = 2**31 - 1
# A real header reaches its frame within a few dozen markers; a crafted one is given up.
_MAX_STEPS = 1000
_EXIF = b"Exif\x00\x00"
_ORIENTATION = 0x0112
_EXIF_READ = 1024                                      # IFD0 sits near the start; a thumbnail is never read


class Picture(NamedTuple):
    width: int
    height: int
    rotated: bool                                      # a JPEG Exif orientation of 2-8


def _rotated(tiff: bytes) -> bool:
    """Whether Exif data (after its 6-byte header) holds an orientation of 2-8; broken data means no."""
    order = {b"MM": ">", b"II": "<"}.get(tiff[:2])
    if order is None or len(tiff) < 8 or struct.unpack(order + "H", tiff[2:4])[0] != 42:
        return False
    ifd = struct.unpack(order + "I", tiff[4:8])[0]
    if ifd + 2 > len(tiff):
        return False
    count = struct.unpack(order + "H", tiff[ifd:ifd + 2])[0]
    for n in range(count):
        at = ifd + 2 + 12 * n
        if at + 12 > len(tiff):
            return False
        tag, kind, values = struct.unpack(order + "HHI", tiff[at:at + 8])
        if tag == _ORIENTATION and kind == 3 and values == 1:
            return 2 <= struct.unpack(order + "H", tiff[at + 8:at + 10])[0] <= 8
    return False


def _jpeg(f: BinaryIO) -> Picture | None:
    steps = 0
    rotated = False
    exif_seen = False                                  # only the first Exif segment counts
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
        start = f.tell()
        if kind in _SOF:
            if length < 8:                              # too short to hold a size
                return None
            body = f.read(length - 2)
            if len(body) < length - 2:                  # the segment is cut off
                return None
            height, width = struct.unpack(">HH", body[1:5])
            return Picture(width, height, rotated)
        if kind == 0xE1 and not exif_seen:
            room = length - 2 - len(_EXIF)
            if room >= 0 and f.read(len(_EXIF)) == _EXIF:
                exif_seen = True
                rotated = _rotated(f.read(min(room, _EXIF_READ)))
            f.seek(start + length - 2)
            continue
        f.seek(length - 2, io.SEEK_CUR)


def _read_picture(f: BinaryIO) -> Picture | None:
    head = f.read(33)                                  # PNG signature + whole IHDR chunk
    size: Picture | None = None
    if head.startswith(_PNG) and len(head) == 33 and head[8:16] == b"\x00\x00\x00\x0dIHDR" \
            and zlib.crc32(head[12:29]) == struct.unpack(">I", head[29:33])[0]:
        size = Picture(*struct.unpack(">II", head[16:24]), False)
        if max(size.width, size.height) > _PNG_MAX_SIDE:
            return None
    elif head[:6] in (b"GIF87a", b"GIF89a") and len(head) >= 13:   # the whole screen block
        size = Picture(*struct.unpack("<HH", head[6:10]), False)
    elif head[:2] == b"\xff\xd8":
        f.seek(2)
        size = _jpeg(f)
    if size is None or size.width <= 0 or size.height <= 0:
        return None
    return size


def _read(f: BinaryIO) -> tuple[int, int] | None:
    pic = _read_picture(f)
    return None if pic is None else (pic.width, pic.height)


def picture_info(data: bytes) -> Picture | None:
    """Width, height and JPEG rotation, or None when the header is not a readable PNG, GIF or JPEG."""
    return _read_picture(io.BytesIO(data))


def file_picture_info(path: str) -> Picture | None:
    """picture_info for a file on disk, reading only its header; None when it cannot be read."""
    try:
        with open(path, "rb") as f:
            return _read_picture(f)
    except (OSError, ValueError):                   # ValueError: a NUL in the path
        return None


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
