"""Studio's generated drag-and-drop picture: its grid read back from the address and drawn again as a PNG."""
import base64
import binascii
import json
import math
import re
import struct
import zlib
from collections.abc import Iterator
from dataclasses import dataclass
from urllib.parse import unquote, unquote_to_bytes

from mathion.olx.files import unique_name

PADDING = 20
MAX_SIDE = 2000
MAX_PICTURES = 20
MAX_PIXELS = 20_000_000
HEADER_MAX = 4096
PREFIX = 16384                                       # characters of the body ever decoded
_KEYS = ("producer", "cols", "rows", "zone_width", "zone_height")
_DATA = {f"data-{k}" for k in _KEYS}
_ALLOWED = _DATA | {"xmlns", "width", "height"}       # what Studio writes on the root
_MEDIA = re.compile(r"data:image/svg\+xml", re.IGNORECASE)
_ROOT = re.compile(r'<svg((?:\s+[^\s=<>"\'/]+\s*=\s*"[^"<]*")*)\s*/?>')
_ATTR = re.compile(r'([^\s=<>"\'/]+)\s*=\s*"([^"<]*)"')
_WHOLE = re.compile(r"[0-9]{1,6}")
_LEAD = re.compile(r"[\x00-\x20]*")
_BREAKS = re.compile(r"[\t\n\r]")
_WHITE, _FILL, _LINE = b"\xff\xff\xff", b"\xf7\xf7\xf7", b"\xd6\xd6\xd6"


@dataclass(frozen=True)
class Grid:
    cols: int
    rows: int
    zone_width: int
    zone_height: int

    @property
    def width(self) -> int:
        return self.zone_width * self.cols + PADDING * (self.cols + 1)

    @property
    def height(self) -> int:
        return self.zone_height * self.rows + PADDING * (self.rows + 1)

    @property
    def name(self) -> str:
        return f"dnd-grid-{self.cols}x{self.rows}-{self.zone_width}x{self.zone_height}.png"

    def zones(self) -> Iterator[tuple[int, int, int, int]]:
        for row in range(self.rows):
            for col in range(self.cols):
                yield (PADDING * (col + 1) + col * self.zone_width, PADDING * (row + 1) + row * self.zone_height,
                       self.zone_width, self.zone_height)


def _whole(value: object) -> int | None:
    if isinstance(value, int) and not isinstance(value, bool):
        value = str(value)
    if not isinstance(value, str) or not _WHOLE.fullmatch(value) or int(value) < 1:
        return None
    return int(value)


def _start(body: str, base64_body: bool) -> str | None:
    """The decoded start of the body; a character cut at the end becomes a replacement."""
    if base64_body:
        chunk = body[:PREFIX]
        try:
            data = base64.b64decode(chunk[: len(chunk) // 4 * 4], validate=True)
        except (binascii.Error, ValueError):
            return None
        return data.decode("utf-8", "replace")
    return unquote_to_bytes(body[:PREFIX].encode("utf-8", "replace")).decode("utf-8", "replace")


def _root(text: str) -> dict[str, str] | None:
    """The root tag's attributes, when the text starts with a plain <svg …> tag."""
    match = _ROOT.match(text.lstrip())
    if match is None:
        return None
    attrs: dict[str, str] = {}
    for name, value in _ATTR.findall(match.group(1)):
        if name in attrs or name not in _ALLOWED:
            return None
        attrs[name] = value
    return attrs


def _legacy(parts: list[str]) -> dict[str, object] | None:
    """Studio's older header pairs: key=JSON, bare parts skipped, the last repeat kept."""
    out: dict[str, object] = {}
    for part in parts:
        pair = part.split("=")
        if len(pair) != 2:
            continue
        key, raw = unquote(pair[0]), unquote(pair[1])
        if len(raw) > 64:
            return None
        try:
            out[key] = json.loads(raw)                 # types are checked after the last repeat wins
        except ValueError:
            return None
    if "padding" in out and _whole(out["padding"]) != PADDING:
        return None
    return out


def read_grid(address: str) -> Grid | None:
    """The grid of a picture Studio generated, or None for any other address."""
    lead = _LEAD.match(address).end()               # as clean_address, on a bounded start only
    cleaned = _BREAKS.sub("", address[lead:lead + HEADER_MAX + 64 + PREFIX]).rstrip("".join(map(chr, range(33))))
    media = _MEDIA.match(cleaned)
    if media is None:
        return None
    comma = cleaned.find(",", media.end(), media.end() + HEADER_MAX + 1)
    header = cleaned[media.end():comma]
    if comma < 0 or (header and not header.startswith(";")):
        return None
    parts = header.split(";")[1:]
    text = _start(cleaned[comma + 1:], bool(parts) and parts[-1].lower() == "base64")
    attrs = _root(text) if text is not None else None
    if attrs is None:
        return None
    if _DATA & attrs.keys():
        params: dict[str, object] | None = {k: attrs.get(f"data-{k}") for k in _KEYS}
    else:
        params = _legacy(parts)
    if params is None or params.get("producer") != "dndv2":
        return None
    numbers = [_whole(params.get(k)) for k in _KEYS[1:]]
    if None in numbers:
        return None
    grid = Grid(*numbers)  # type: ignore[arg-type]
    if grid.width > MAX_SIDE or grid.height > MAX_SIDE:
        return None
    for side, size in (("width", grid.width), ("height", grid.height)):
        if side in attrs and _whole(attrs[side]) != size:
            return None
    return grid


class _Canvas:
    def __init__(self, width: int, height: int) -> None:
        self.width, self.height = width, height
        self.rows = [bytearray(_WHITE * width) for _ in range(height)]

    def span(self, y: int, x0: int, x1: int, colour: bytes) -> None:
        """Pixels x0 to x1 inclusive of row y."""
        x0, x1 = max(x0, 0), min(x1, self.width - 1)
        if 0 <= y < self.height and x0 <= x1:
            self.rows[y][x0 * 3:(x1 + 1) * 3] = colour * (x1 - x0 + 1)

    def dot(self, x: int, y: int, colour: bytes) -> None:
        if 0 <= x < self.width and 0 <= y < self.height:
            self.rows[y][x * 3:x * 3 + 3] = colour

    def png(self) -> bytes:
        raw = bytearray()
        for row in self.rows:                          # filter byte 0, then the row, in one buffer
            raw += b"\x00"
            raw += row

        def chunk(kind: bytes, data: bytes) -> bytes:
            return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
        head = struct.pack(">IIBBBBB", self.width, self.height, 8, 2, 0, 0, 0)
        return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", head) + chunk(b"IDAT", zlib.compress(raw, 9))
                + chunk(b"IEND", b""))


def _quarter(rx: float, ry: float) -> float:
    """A quarter of an ellipse's outline (Ramanujan)."""
    h = ((rx - ry) / (rx + ry)) ** 2
    return math.pi * (rx + ry) * (1 + 3 * h / (10 + math.sqrt(4 - 3 * h))) / 4


def _dash(s: float) -> bool:
    return int(s // 3) % 2 == 0                     # stroke-dasharray 3,3 from the path's start


def _zone(c: _Canvas, x: int, y: int, w: int, h: int) -> None:
    rx, ry = min(10, w / 2), min(10, h / 2)
    # fill: each row's span inside the rounded rect, by pixel centres
    for j in range(y, y + h):
        cy = j + 0.5
        dy = max(y + ry - cy, cy - (y + h - ry), 0) / ry
        dx = rx * (1 - math.sqrt(max(0.0, 1 - dy * dy)))
        c.span(j, math.ceil(x + dx - 0.5), math.floor(x + w - dx - 0.5), _FILL)
    # the outline, clockwise from the top edge's start, 2 px wide across its line
    top, arc, side = w - 2 * rx, _quarter(rx, ry), h - 2 * ry
    starts = [0, top + arc, top + arc + side + arc, top + 2 * arc + side + top + arc]   # top, right, bottom, left
    for i in range(math.ceil(x + rx - 0.5), math.floor(x + w - rx - 0.5) + 1):
        cx = i + 0.5
        on_top, on_bottom = _dash(starts[0] + cx - (x + rx)), _dash(starts[2] + (x + w - rx) - cx)
        for j in (y - 1, y):
            if on_top:
                c.dot(i, j, _LINE)
        for j in (y + h - 1, y + h):
            if on_bottom:
                c.dot(i, j, _LINE)
    for j in range(math.ceil(y + ry - 0.5), math.floor(y + h - ry - 0.5) + 1):
        cy = j + 0.5
        on_right, on_left = _dash(starts[1] + cy - (y + ry)), _dash(starts[3] + (y + h - ry) - cy)
        for i in (x + w - 1, x + w):
            if on_right:
                c.dot(i, j, _LINE)
        for i in (x - 1, x):
            if on_left:
                c.dot(i, j, _LINE)
    # corners: centre, the quadrant's x and y sides, and where its arc starts along the path
    corners = [(x + w - rx, y + ry, 1, -1, top), (x + w - rx, y + h - ry, 1, 1, top + arc + side),
               (x + rx, y + h - ry, -1, 1, 2 * top + 2 * arc + side), (x + rx, y + ry, -1, -1, 2 * top + 3 * arc + 2 * side)]
    for n, (ox, oy, sx, sy, offset) in enumerate(corners):
        xs = range(math.floor(ox), math.ceil(ox + sx * (rx + 1.5)) + 1) if sx > 0 else \
            range(math.floor(ox - rx - 1.5), math.ceil(ox))
        ys = range(math.floor(oy), math.ceil(oy + sy * (ry + 1.5)) + 1) if sy > 0 else \
            range(math.floor(oy - ry - 1.5), math.ceil(oy))
        for i in xs:
            px = i + 0.5
            if (px - ox) * sx < 0:
                continue
            for j in ys:
                py = j + 0.5
                if (py - oy) * sy < 0:
                    continue
                u, v = (px - ox) / rx, (py - oy) / ry
                r = math.hypot(u, v)
                if r == 0:
                    continue
                dist = math.hypot(px - (ox + rx * u / r), py - (oy + ry * v / r))
                if dist > 1:
                    continue
                angle = math.atan2(abs(v), abs(u))     # 0 on the x side, pi/2 on the y side
                t = angle if n % 2 else math.pi / 2 - angle   # top-right and bottom-left start at their top or bottom
                if _dash(offset + arc * t / (math.pi / 2)):
                    c.dot(i, j, _LINE)


def draw(grid: Grid) -> bytes:
    """Studio's picture of the grid: a white page with a dashed, rounded box per zone."""
    canvas = _Canvas(grid.width, grid.height)
    for x, y, w, h in grid.zones():
        _zone(canvas, x, y, w, h)
    return canvas.png()


class GridPictures:
    """The pictures one conversion draws: a name per grid, drawn only when a kept board uses it."""

    def __init__(self, taken: set[str]) -> None:
        self.taken = set(taken)
        self.committed: dict[Grid, str] = {}
        self.previews: dict[Grid, str] = {}
        self.drawn: list[tuple[str, bytes]] = []
        self.pixels = 0

    def decide(self, grid: Grid) -> str | None:
        """The grid's file name, or None when the budgets have no room for it."""
        if grid in self.committed:
            return self.committed[grid]
        if len(self.committed) >= MAX_PICTURES or self.pixels + grid.width * grid.height > MAX_PIXELS:
            return None
        if grid not in self.previews:
            self.previews[grid] = unique_name(grid.name, self.taken)   # no counters: nothing written
        return self.previews[grid]

    def commit(self, grid: Grid) -> bool:
        """Draw the grid's file for a kept board; False when an earlier board already did."""
        if grid in self.committed:
            return False
        name = self.previews[grid]
        assert name not in self.taken                  # drawn names encode their grid, so previews stay free
        self.taken.add(name)
        self.committed[grid] = name
        self.pixels += grid.width * grid.height
        self.drawn.append((name, draw(grid)))
        return True
