"""clean_jpeg: accepts the browsers' canvas JPEGs, drops hidden blocks, refuses anything else."""
import struct
from pathlib import Path

import pytest

from mathion.photo_jpeg import PhotoRefused, clean_jpeg

SOI, EOI = b"\xff\xd8", b"\xff\xd9"
JFIF = b"\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00"
FIXTURES = Path(__file__).parent / "fixtures" / "photos"


def seg(marker: int, payload: bytes = b"") -> bytes:
    return bytes([0xFF, marker]) + struct.pack(">H", len(payload) + 2) + payload


# The browsers' layout: Y 2x2 with table 0, Cb and Cr 1x1 with table 1.
COMPS = b"\x01\x22\x00\x02\x11\x01\x03\x11\x01"
SCAN_COMPS = b"\x01\x00\x02\x11\x03\x11"


def sof(side: int = 128, marker: int = 0xC0, height: int | None = None, comps: bytes = COMPS) -> bytes:
    return seg(marker, bytes([8]) + struct.pack(">HH", height or side, side) + bytes([len(comps) // 3]) + comps)


def sos(comps: bytes = SCAN_COMPS, tail: bytes = b"\x00\x3f\x00") -> bytes:
    return seg(0xDA, bytes([len(comps) // 2]) + comps + tail)


def dht(tc_th: int, counts: bytes = b"\x01" + bytes(15), symbols: bytes = b"\x01") -> bytes:
    return seg(0xC4, bytes([tc_th]) + counts + symbols)


DQT0 = seg(0xDB, b"\x00" + bytes(range(1, 65)))
DQT1 = seg(0xDB, b"\x01" + bytes(range(1, 65)))
DHTS = [dht(x) for x in (0x00, 0x10, 0x01, 0x11)]
TABLES = [DQT0, DQT1, *DHTS]
DRI = seg(0xDD, b"\x00\x10")
SCAN = b"\x12\x34\xff\x00\x56"


def jpeg(*head: bytes, frame: bytes | None = None, scan_header: bytes | None = None,
         scan: bytes = SCAN, tail: bytes = EOI, tables: list[bytes] = TABLES) -> bytes:
    """A valid baseline JPEG; each argument swaps one part for a refusal test."""
    return (SOI + b"".join(head) + b"".join(tables) + (sof() if frame is None else frame)
            + (scan_header or sos()) + scan + tail)


def markers(data: bytes) -> list[int]:
    """Markers up to the scan, in order."""
    out, i = [], 2
    while data[i + 1] != 0xDA:
        out.append(data[i + 1])
        i += 2 + struct.unpack(">H", data[i + 2:i + 4])[0]
    return out


def test_valid_base_accepted():
    out, side = clean_jpeg(jpeg())
    assert side == 128
    assert out.startswith(SOI + JFIF) and out.endswith(SCAN + EOI)


def test_chrome_layout_accepted():
    app0 = seg(0xE0, b"JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00")
    out, side = clean_jpeg(SOI + app0 + seg(0xE2, b"ICC_PROFILE\x00" + bytes(40)) + DQT0 + DQT1
                           + sof(256) + b"".join(DHTS) + sos() + SCAN + EOI)
    assert side == 256
    assert out.startswith(SOI + JFIF)
    assert markers(out) == [0xE0, 0xDB, 0xDB, 0xC0, 0xC4, 0xC4, 0xC4, 0xC4]


def test_webkit_layout_accepted():
    scan = b"\x01\xff\xd0\x02\xff\x00\xff\xd7\x03"
    app0 = seg(0xE0, b"JFIF\x00\x01\x01\x00\x00\x48\x00\x48\x00\x00")
    out, side = clean_jpeg(SOI + app0 + seg(0xE1, b"Exif\x00\x00" + bytes(30)) + seg(0xED, b"Photoshop 3.0\x00")
                           + sof(256) + b"".join(DHTS) + DQT0 + DQT1 + DRI + sos() + scan + EOI)
    assert side == 256
    assert markers(out) == [0xE0, 0xC0, 0xC4, 0xC4, 0xC4, 0xC4, 0xDB, 0xDB, 0xDD]
    assert out.endswith(scan + EOI)


def test_comment_dropped():
    out, _ = clean_jpeg(jpeg(seg(0xFE, b"my secret")))
    assert b"my secret" not in out


def test_app0_thumbnail_replaced():
    out, _ = clean_jpeg(jpeg(seg(0xE0, b"JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x02\x02" + b"\xaa" * 12)))
    assert out.startswith(SOI + JFIF)
    assert b"\xaa" * 12 not in out


def test_fill_bytes_before_marker_allowed():
    data = jpeg()
    at = data.index(b"\xff\xc0")
    out, side = clean_jpeg(data[:at] + b"\xff\xff" + data[at:])
    assert side == 128
    assert b"\xff\xff\xff" not in out


def test_fill_bytes_before_restart_and_end_allowed():
    clean_jpeg(jpeg(scan=b"\x01\xff\xff\xd0\x02", tail=b"\xff" + EOI))


def test_component_ids_rewritten():
    out, _ = clean_jpeg(jpeg(frame=sof(comps=b"G\x22\x00P\x11\x01S\x11\x01"),
                             scan_header=sos(b"G\x00P\x11S\x11")))
    assert out == clean_jpeg(jpeg())[0]


def test_distinct_tables_in_one_segment_accepted():
    dqt = seg(0xDB, b"\x00" + bytes(range(1, 65)) + b"\x01" + bytes(range(1, 65)))
    one_dht = seg(0xC4, b"".join(d[4:] for d in DHTS))
    assert clean_jpeg(jpeg(tables=[dqt, one_dht]))[1] == 128


def test_grayscale_accepted():
    clean_jpeg(jpeg(frame=sof(comps=b"\x01\x11\x00"), scan_header=sos(b"\x01\x00"),
                    tables=[DQT0, DHTS[0], DHTS[1]]))


def test_clean_is_idempotent():
    out, _ = clean_jpeg(jpeg(seg(0xE1, b"Exif\x00\x00")))
    assert clean_jpeg(out)[0] == out


def kept(data: bytes) -> bytes:
    """The expected clean of a real fixture (no fill bytes): plain JFIF, then non-APPn/comment segments and the scan."""
    out, i = [SOI, JFIF], 2
    while data[i + 1] != 0xDA:
        end = i + 2 + struct.unpack(">H", data[i + 2:i + 4])[0]
        if not (0xE0 <= data[i + 1] <= 0xEF or data[i + 1] == 0xFE):
            out.append(data[i:end])
        i = end
    return b"".join(out) + data[i:]


@pytest.mark.parametrize("name", ["chrome-canvas.jpg", "webkit-canvas.jpg"])
def test_real_browser_canvas_jpegs(name):
    data = (FIXTURES / name).read_bytes()
    out, side = clean_jpeg(data)
    assert side == 256
    assert b"Exif" not in out and b"ICC_PROFILE" not in out
    assert out == kept(data)


OVERFULL = bytes([2]) + bytes(15)                      # two 1-bit codes use the all-ones code
NINE_ONE_BIT = bytes([9]) + bytes(15)


@pytest.mark.parametrize("data", [
    pytest.param(b"\x89PNG\r\n\x1a\n" + jpeg()[8:], id="not-jpeg"),
    pytest.param(bytes(2) + jpeg()[2:], id="start-marker-zeroed"),
    pytest.param(jpeg(tail=b""), id="no-end-marker"),
    pytest.param(jpeg() + b"\x00", id="bytes-after-end"),
    pytest.param(jpeg(frame=sof(marker=0xC2)), id="progressive"),
    pytest.param(jpeg(frame=sof() + sof()), id="two-frames"),
    pytest.param(jpeg(scan=SCAN + sos() + SCAN), id="two-scans"),
    pytest.param(jpeg(seg(0xF0, b"hidden")), id="reserved-marker-f0"),
    pytest.param(jpeg(seg(0x02, b"hidden")), id="reserved-marker-02"),
    pytest.param(jpeg(b"\xff\xd0"), id="restart-before-scan"),
    pytest.param(jpeg(scan=b"\x01\xff\x45\x02"), id="stray-marker-in-scan"),
    pytest.param(jpeg(scan=b"\x01\xff\xff\x00\x02"), id="fill-before-stuffed-byte"),
    pytest.param(jpeg(frame=sof(height=100)), id="not-square"),
    pytest.param(jpeg(frame=sof(63)), id="too-small"),
    pytest.param(jpeg(frame=sof(513)), id="too-large"),
    pytest.param(jpeg(frame=b""), id="no-frame"),
    pytest.param(jpeg()[:20], id="cut-segment"),
    pytest.param(SOI + b"\xff\xdb\x00", id="cut-length"),
    pytest.param(jpeg(frame=seg(0xC0, b"\x08")), id="cut-frame"),
    pytest.param(jpeg(frame=seg(0xC0, b"\x0c" + sof()[5:])), id="12-bit-frame"),
    pytest.param(jpeg(frame=seg(0xC0, sof()[4:] + b"Exif")), id="padded-frame"),
    # frame components
    pytest.param(jpeg(frame=sof(comps=COMPS[:6]), scan_header=sos(SCAN_COMPS[:4])), id="two-components"),
    pytest.param(jpeg(frame=sof(comps=b"\x01\x22\x00\x01\x11\x01\x03\x11\x01"),
                      scan_header=sos(b"\x01\x00\x01\x11\x03\x11")), id="duplicate-component-id"),
    pytest.param(jpeg(frame=sof(comps=b"\x01\x02\x00" + COMPS[3:])), id="sampling-zero"),
    pytest.param(jpeg(frame=sof(comps=b"\x01\x52\x00" + COMPS[3:])), id="sampling-five"),
    pytest.param(jpeg(frame=sof(comps=b"\x01\x44\x00\x02\x11\x01\x03\x11\x01")), id="too-many-blocks"),
    pytest.param(jpeg(frame=sof(comps=b"\x01\x22\x04" + COMPS[3:])), id="quant-selector-four"),
    pytest.param(jpeg(frame=sof(comps=b"\x01\x22\x02" + COMPS[3:])), id="quant-table-missing"),
    # scan components
    pytest.param(jpeg(scan_header=sos(SCAN_COMPS[:2])), id="scan-misses-components"),
    pytest.param(jpeg(scan_header=sos(b"\x01\x00\x03\x11\x02\x11")), id="scan-out-of-order"),
    pytest.param(jpeg(scan_header=sos(b"\x01\x00\x02\x11\x09\x11")), id="scan-unknown-component"),
    pytest.param(jpeg(scan_header=sos(b"\x01\x22" + SCAN_COMPS[2:])), id="huffman-table-two"),
    pytest.param(jpeg(tables=[DQT0, DQT1, *DHTS[:3]]), id="huffman-table-missing"),
    pytest.param(jpeg(scan_header=sos(tail=b"\x00\x3f\x11")), id="successive-approximation"),
    pytest.param(jpeg(scan_header=sos(tail=b"\x00\x3f\x00Exif")), id="padded-sos"),
    pytest.param(jpeg(scan_header=sos(tail=b"Exif\x00\x3f\x00")), id="padded-sos-before-tail"),
    pytest.param(jpeg(tables=[DQT0, DQT1, *DHTS[:2], dht(0x02), dht(0x12)],
                      scan_header=sos(b"\x01\x00\x02\x22\x03\x22")), id="huffman-tables-two-used"),
    # tables
    pytest.param(jpeg(tables=[*TABLES, seg(0xDB, b"\x02" + bytes(range(1, 65)))]), id="unused-quant-table"),
    pytest.param(jpeg(tables=[*TABLES, dht(0x02)]), id="huffman-id-two"),
    pytest.param(jpeg(tables=[*TABLES[:5], dht(0x11, OVERFULL, b"\x01\x02")]), id="huffman-overfull"),
    pytest.param(jpeg(tables=[*TABLES[:5], dht(0x11, NINE_ONE_BIT, bytes(range(9)))]), id="huffman-nine-one-bit"),
    pytest.param(jpeg(tables=[*TABLES[:5], dht(0x11, bytes(16), b"")]), id="huffman-empty"),
    pytest.param(jpeg(tables=[*TABLES[:5], dht(0x11, symbols=b"\x01Exif")]), id="padded-dht"),
    pytest.param(jpeg(tables=[*TABLES[:5], dht(0x11, bytes(8) + bytes([255, 2]) + bytes(6), bytes(257))]),
                 id="huffman-over-256-symbols"),
    pytest.param(jpeg(tables=[*TABLES[:5], dht(0x11, symbols=b"")]), id="huffman-symbols-cut"),
    pytest.param(jpeg(tables=[seg(0xDB, DQT0[4:-1]), *TABLES[1:]]), id="dqt-cut"),
    pytest.param(jpeg(scan_header=sos(b"\x01\x00\x02\x10\x03\x10")), id="unused-huffman-table"),
    pytest.param(jpeg(tables=[*TABLES[:5], dht(0x31)]), id="dht-bad-class"),
    pytest.param(jpeg(tables=[*TABLES, DQT0]), id="same-dqt-twice"),
    pytest.param(jpeg(tables=[seg(0xDB, DQT0[4:] * 2), DQT1, *DHTS]), id="same-dqt-twice-in-one-segment"),
    pytest.param(jpeg(tables=[*TABLES, DHTS[0]]), id="same-dht-twice"),
    pytest.param(jpeg(tables=[seg(0xDB, DQT0[4:] + b"Exif"), DQT1, *DHTS]), id="padded-dqt"),
    pytest.param(jpeg(tables=[seg(0xDB, b"\x10" + bytes(128)), DQT1, *DHTS]), id="16-bit-dqt"),
    pytest.param(jpeg(DRI, DRI), id="dri-twice"),
    pytest.param(jpeg(seg(0xDD, b"\x00\x10Exif")), id="padded-dri"),
])
def test_refused(data):
    with pytest.raises(PhotoRefused):
        clean_jpeg(data)
