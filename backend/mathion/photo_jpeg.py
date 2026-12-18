"""Cleans a profile photo: a baseline JPEG with one scan, hidden blocks dropped, without decoding it."""
import struct

MIN_SIDE, MAX_SIDE = 64, 512
NOT_A_PHOTO = "This file isn't a photo the app can use. Choose a JPEG or PNG photo."
WRONG_SIZE = f"The photo must be square, {MIN_SIDE} to {MAX_SIDE} pixels a side."

_SOI = b"\xff\xd8"
# A plain JFIF header with no thumbnail.
_JFIF = b"\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00"
_DQT, _DHT, _DRI, _SOF0, _SOS, _COM = 0xDB, 0xC4, 0xDD, 0xC0, 0xDA, 0xFE


class PhotoRefused(ValueError):
    """The upload is not a photo the app keeps; the message is shown as is."""


def _refuse(failed: bool) -> None:
    if failed:
        raise PhotoRefused(NOT_A_PHOTO)


def _segment(marker: int, payload: bytes) -> bytes:
    return bytes([0xFF, marker]) + struct.pack(">H", len(payload) + 2) + payload


def _marker(data: bytes, i: int) -> tuple[int, int]:
    """The marker at i (fill bytes skipped) and the index after it."""
    _refuse(i >= len(data) or data[i] != 0xFF)
    while i < len(data) and data[i] == 0xFF:
        i += 1
    _refuse(i >= len(data))
    return data[i], i + 1


class _Photo:
    """What the segments before the scan define."""

    def __init__(self) -> None:
        self.side: int | None = None
        self.components: list[tuple[int, int, int, int]] = []      # id, h, v, quant table
        self.tables: set[tuple[int, int]] = set()                  # (marker, table byte), each defined once

    def define(self, marker: int, key: int) -> None:
        _refuse((marker, key) in self.tables)
        self.tables.add((marker, key))

    def frame(self, p: bytes) -> bytes:
        """Checks the frame; returns it with the component ids numbered 1, 2, 3."""
        _refuse(self.side is not None or len(p) < 6)
        precision, height, width, count = p[0], *struct.unpack(">HH", p[1:5]), p[5]
        _refuse(precision != 8 or count not in (1, 3) or len(p) != 6 + 3 * count)
        if height != width or not MIN_SIDE <= width <= MAX_SIDE:
            raise PhotoRefused(WRONG_SIZE)
        for k in range(count):
            cid, hv, tq = p[6 + 3 * k:9 + 3 * k]
            h, v = hv >> 4, hv & 0x0F
            _refuse(not (1 <= h <= 4 and 1 <= v <= 4) or tq > 3)
            self.components.append((cid, h, v, tq))
        _refuse(len({c[0] for c in self.components}) != count)
        _refuse(count > 1 and sum(h * v for _, h, v, _ in self.components) > 10)
        self.side = width
        ids = b"".join(bytes([k + 1, (h << 4) | v, tq]) for k, (_, h, v, tq) in enumerate(self.components))
        return _segment(_SOF0, p[:6] + ids)

    def tables_segment(self, marker: int, p: bytes) -> None:
        """A DQT, DHT or DRI segment must hold exactly its tables, nothing more."""
        _refuse(not p)
        i = 0
        if marker == _DRI:
            self.define(marker, 0)
            i = 2
        elif marker == _DQT:
            while i < len(p):
                _refuse(p[i] >> 4 != 0 or p[i] & 0x0F > 3)          # 8-bit tables 0-3 only
                self.define(marker, p[i])
                i += 65
        else:
            while i < len(p):
                _refuse(p[i] >> 4 > 1 or p[i] & 0x0F > 1 or i + 17 > len(p))   # baseline: tables 0-1
                counts = p[i + 1:i + 17]
                _refuse(not _huffman_fits(counts))
                self.define(marker, p[i])
                i += 17 + sum(counts)
        _refuse(i != len(p))

    def scan_header(self, p: bytes) -> tuple[bytes, int]:
        """Checks the one scan's header against the frame and tables; returns it with ids 1, 2, 3, and the side."""
        if self.side is None or not p:
            raise PhotoRefused(NOT_A_PHOTO)
        count = p[0]
        _refuse(count != len(self.components) or len(p) != 4 + 2 * count or p[-3:] != b"\x00\x3f\x00")
        huffman = set()
        for k, cid in enumerate(c[0] for c in self.components):
            sid, tables = p[1 + 2 * k:3 + 2 * k]
            _refuse(sid != cid)                            # tables 0-1: limited where they are defined
            huffman |= {(_DHT, tables >> 4), (_DHT, 0x10 | tables & 0x0F)}
        quant = {(_DQT, c[3]) for c in self.components}
        _refuse({t for t in self.tables if t[0] != _DRI} != quant | huffman)     # none missing, none unused
        return _segment(_SOS, bytes([count]) + b"".join(
            bytes([k + 1, p[2 + 2 * k]]) for k in range(count)) + b"\x00\x3f\x00"), self.side


def _huffman_fits(counts: bytes) -> bool:
    """One to 256 codes, and the code lengths fit without the all-ones code (as libjpeg checks)."""
    code = 0
    for length, n in enumerate(counts, start=1):
        code += n
        if code >= 1 << length:
            return False
        code <<= 1
    return 0 < sum(counts) <= 256


def _scan_end(data: bytes, i: int) -> int:
    """Index just after the end marker; only stuffed bytes and restart markers may appear before it."""
    while i < len(data):
        if data[i] != 0xFF:
            i += 1
        elif i + 1 < len(data) and data[i + 1] == 0x00:
            i += 2                                         # a stuffed byte
        else:
            marker, i = _marker(data, i)
            if marker == 0xD9:
                return i
            _refuse(not 0xD0 <= marker <= 0xD7)
    raise PhotoRefused(NOT_A_PHOTO)


def _walk(data: bytes) -> tuple[bytes, int]:
    _refuse(not data.startswith(_SOI))
    out, photo, i = [_SOI, _JFIF], _Photo(), 2
    while True:
        marker, i = _marker(data, i)
        _refuse(i + 2 > len(data))
        length = struct.unpack(">H", data[i:i + 2])[0]
        _refuse(length < 2 or i + length > len(data))
        payload, i = data[i + 2:i + length], i + length
        if marker == _SOS:
            header, side = photo.scan_header(payload)
            end = _scan_end(data, i)
            _refuse(end != len(data))
            out += [header, data[i:end]]
            return b"".join(out), side
        if marker == _SOF0:
            out.append(photo.frame(payload))
        elif marker in (_DQT, _DHT, _DRI):
            photo.tables_segment(marker, payload)
            out.append(_segment(marker, payload))
        else:
            _refuse(not (0xE0 <= marker <= 0xEF or marker == _COM))   # progressive, reserved markers


def clean_jpeg(data: bytes) -> tuple[bytes, int]:
    """The photo with only its frame, tables and scan kept, and its side; PhotoRefused otherwise."""
    cleaned, side = _walk(data)
    _refuse(_walk(cleaned) != (cleaned, side))
    return cleaned, side
