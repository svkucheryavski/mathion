"""Studio's generated drag-and-drop picture: its grid read back and drawn again as a PNG."""
import base64
import struct
import time
import tracemalloc
import zlib
from urllib.parse import quote

import pytest

from mathion.image_size import picture_info
from mathion.olx.dnd_picture import MAX_PICTURES, Grid, GridPictures, draw, read_grid

WHITE, FILL, LINE = (255, 255, 255), (0xF7, 0xF7, 0xF7), (0xD6, 0xD6, 0xD6)


def _svg(cols=2, rows=1, zw=100, zh=80, extra="", **attrs):
    w, h = zw * cols + 20 * (cols + 1), zh * rows + 20 * (rows + 1)
    values = {"xmlns": "http://www.w3.org/2000/svg", "width": w, "height": h, "data-producer": "dndv2",
              "data-cols": cols, "data-rows": rows, "data-zone_width": zw, "data-zone_height": zh, **attrs}
    head = "".join(f'\n        {k}="{v}"' for k, v in values.items() if v is not None)
    return f"<svg{head}\n    >\n        <rect x=\"0\" y=\"0\" width=\"100%\" height=\"100%\" fill=\"#fff\" />{extra}\n    </svg>"


def _uri(svg: str) -> str:
    """As Studio writes it: encodeURIComponent of the trimmed SVG."""
    return "data:image/svg+xml," + quote(svg, safe="-_.!~*'()")


def _legacy_uri(svg_root='<svg xmlns="http://www.w3.org/2000/svg" width="260" height="120">', **params):
    values = {"producer": '"dndv2"', "cols": "2", "rows": "1", "zone_width": "100", "zone_height": "80",
              "padding": "20", **params}
    head = ";".join(f"{quote(k)}={quote(v)}" for k, v in values.items() if v is not None)
    return f"data:image/svg+xml;{head}," + quote(svg_root + "<rect/></svg>", safe="")


def _pixels(png: bytes) -> tuple[int, int, list[bytes]]:
    """Decode a filter-0 RGB PNG into rows, checking its chunks on the way."""
    assert png[:8] == b"\x89PNG\r\n\x1a\n"
    pos, chunks = 8, []
    while pos < len(png):
        (length,) = struct.unpack(">I", png[pos:pos + 4])
        kind, data = png[pos + 4:pos + 8], png[pos + 8:pos + 8 + length]
        (crc,) = struct.unpack(">I", png[pos + 8 + length:pos + 12 + length])
        assert crc == zlib.crc32(kind + data)
        chunks.append((kind, data))
        pos += 12 + length
    assert [k for k, _ in chunks] == [b"IHDR", b"IDAT", b"IEND"]
    w, h, depth, colour, comp, filt, inter = struct.unpack(">IIBBBBB", chunks[0][1])
    assert (depth, colour, comp, filt, inter) == (8, 2, 0, 0, 0)
    raw = zlib.decompress(chunks[1][1])
    rows = [raw[r * (w * 3 + 1):(r + 1) * (w * 3 + 1)] for r in range(h)]
    assert all(row[0] == 0 for row in rows)
    return w, h, [row[1:] for row in rows]


def _at(rows: list[bytes], x: int, y: int) -> tuple[int, int, int]:
    return tuple(rows[y][x * 3:x * 3 + 3])


# reading

def test_new_format_reads_the_grid():
    assert read_grid(_uri(_svg(cols=3, rows=2, zw=150, zh=100))) == Grid(3, 2, 150, 100)


def test_grid_layout_matches_studio():
    g = Grid(3, 2, 150, 100)
    assert (g.width, g.height) == (150 * 3 + 80, 100 * 2 + 60)
    assert list(g.zones())[:2] == [(20, 20, 150, 100), (190, 20, 150, 100)]
    assert list(g.zones())[3] == (20, 140, 150, 100)
    assert g.name == "dnd-grid-3x2-150x100.png"


def test_legacy_format_reads_the_header():
    assert read_grid(_legacy_uri()) == Grid(2, 1, 100, 80)


def test_legacy_header_skips_bare_parts_and_keeps_the_last_repeat():
    uri = _legacy_uri('<svg xmlns="http://www.w3.org/2000/svg">', cols="5").replace(";cols=5;", ";utf8;cols=5;").replace("data:image/svg+xml;", "data:image/svg+xml;cols=9;")
    assert read_grid(uri) == Grid(5, 1, 100, 80)


@pytest.mark.parametrize("params", [{"padding": "10"}, {"producer": '"other"'}, {"producer": None}, {"cols": "0"},
                                    {"cols": "1.5"}, {"cols": '"x"'}, {"cols": "1234567"},
                                    {"zone_width": '"' + "1" * 70 + '"'}])
def test_legacy_header_with_bad_values_is_not_read(params):
    assert read_grid(_legacy_uri(**params)) is None


def test_legacy_repeat_keeps_the_last_value_before_its_type_is_checked():
    uri = _legacy_uri(cols="2").replace("data:image/svg+xml;", "data:image/svg+xml;cols=1.5;")
    assert read_grid(uri) == Grid(2, 1, 100, 80)


def test_lone_surrogate_in_the_address_is_not_an_error():
    assert read_grid("data:image/svg+xml,\ud800") is None
    assert read_grid(_uri(_svg()) + "\udc80") == Grid(2, 1, 100, 80)


def test_base64_body_and_mixed_case_markers_read():
    svg = _svg()
    assert read_grid("DATA:Image/SVG+XML;BASE64," + base64.b64encode(svg.encode()).decode()) == Grid(2, 1, 100, 80)


def test_address_spelled_with_tabs_and_controls_still_reads():
    uri = _uri(_svg())
    assert read_grid("  \x01" + uri[:10] + "\t" + uri[10:] + "\n") == Grid(2, 1, 100, 80)


@pytest.mark.parametrize("svg", [
    _svg(**{"data-producer": "DNDV2"}),
    _svg(**{"data-producer": None}),
    _svg(**{"data-cols": "0"}),
    _svg(**{"data-cols": "-1"}),
    _svg(**{"data-cols": "1e2"}),
    _svg(**{"data-cols": "1234567"}),
    _svg(**{"data-rows": None}),
    _svg(cols=20, zw=100),                                  # 2420 px wide
    _svg(width="280"),                                      # declared size disagrees with the grid
    _svg(viewBox="0 0 280 120"),
    _svg(transform="scale(2)"),
    '<!-- x -->' + _svg(),
    '<?xml version="1.0"?>' + _svg(),
    _svg().replace('data-rows="1"', 'data-rows="1""'),
    _svg().replace('data-rows="1"', 'data-rows="1" data-rows="1"'),
    '<g data-producer="dndv2"></g>',
    _svg().replace("<svg", "<svgx"),
])
def test_odd_pictures_are_not_read(svg):
    assert read_grid(_uri(svg)) is None


def test_data_only_on_a_child_does_not_count():
    root = '<svg xmlns="http://www.w3.org/2000/svg" width="260" height="120">'
    child = '<g data-producer="dndv2" data-cols="2" data-rows="1" data-zone_width="100" data-zone_height="80"/>'
    assert read_grid(_uri(root + child + "</svg>")) is None


def test_width_and_height_may_be_left_out():
    assert read_grid(_uri(_svg(width=None, height=None))) == Grid(2, 1, 100, 80)


@pytest.mark.parametrize("uri", ["data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%3E%3C%2Fsvg%3E",
                                 "data:image/svg+xml;base64,!!!!", "data:image/svg+xml", "data:image/svg+xmlx," + quote(_svg()),
                                 "data:image/png;base64,iVBORw0KGgo=", "/static/map.png", ""])
def test_other_addresses_are_not_read(uri):
    assert read_grid(uri) is None


def test_long_header_is_not_read():
    uri = _uri(_svg()).replace("data:image/svg+xml,", "data:image/svg+xml;" + "a" * 5000 + ",")
    assert read_grid(uri) is None


def test_cut_escape_after_a_complete_root_still_reads():
    svg = _svg()
    filler = "<desc>" + "é" * 20000 + "</desc>"
    uri = _uri(svg[:svg.index(">") + 1] + filler + "</svg>")
    assert read_grid(uri) == Grid(2, 1, 100, 80)


def test_huge_body_is_read_only_at_its_start():
    uri = _uri(_svg(extra="<desc>" + "x" * 30_000_000 + "</desc>"))
    tracemalloc.start()
    start = time.perf_counter()
    try:
        assert read_grid(uri) == Grid(2, 1, 100, 80)
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert time.perf_counter() - start < 1
    assert peak < 2_000_000


# drawing

def test_drawn_png_is_a_valid_picture_of_the_grid_size():
    png = draw(Grid(2, 1, 100, 80))
    w, h, _ = _pixels(png)
    assert (w, h) == (260, 120)
    info = picture_info(png)
    assert (info.width, info.height, info.rotated) == (260, 120, False)


def test_drawn_png_is_the_same_every_time():
    assert draw(Grid(3, 2, 40, 30)) == draw(Grid(3, 2, 40, 30))


def test_drawn_pixels_follow_studios_template():
    _, _, rows = _pixels(draw(Grid(1, 1, 100, 80)))   # one zone at (20, 20), 100 x 80
    assert _at(rows, 5, 5) == WHITE                     # page
    assert _at(rows, 70, 60) == FILL                    # inside
    assert _at(rows, 20, 20) == WHITE                   # outside the rounded corner
    assert _at(rows, 30, 19) == LINE and _at(rows, 30, 20) == LINE   # top edge, 2 px across its line
    assert _at(rows, 33, 19) == WHITE and _at(rows, 33, 20) == FILL  # a dash gap
    assert _at(rows, 36, 19) == LINE                    # the next dash
    assert _at(rows, 119, 50) == LINE and _at(rows, 120, 50) == LINE  # right edge
    arc = [_at(rows, x, y) for x in range(20, 30) for y in range(20, 30)]
    assert LINE in arc and arc.count(LINE) < 60         # the arc is dashed too


def test_narrow_zone_clamps_each_radius_alone():
    g = Grid(1, 1, 10, 100)                             # rx 5, ry 10
    _, _, rows = _pixels(draw(g))
    assert _at(rows, 25, 70) == FILL                    # the middle of a narrow zone is filled
    assert _at(rows, 20, 20) == WHITE                   # its corner is still rounded
    assert _at(rows, 20, 30) in (FILL, LINE)            # the straight left side starts at ry = 10


def test_largest_picture_stays_small():
    png = draw(Grid(1, 1, 1960, 1960))
    assert len(png) < 200_000
    png = draw(Grid(94, 94, 1, 1))
    assert len(png) < 500_000


# the planner

def test_planner_previews_then_commits_one_file_per_grid():
    grids = GridPictures({"map.png"})
    g = Grid(2, 1, 100, 80)
    assert grids.decide(g) == "dnd-grid-2x1-100x80.png"
    assert grids.drawn == []
    assert grids.commit(g) is True
    assert grids.decide(g) == "dnd-grid-2x1-100x80.png"   # reused, no second file
    assert grids.commit(g) is False
    assert [name for name, _ in grids.drawn] == ["dnd-grid-2x1-100x80.png"]


def test_planner_numbers_a_name_already_taken():
    grids = GridPictures({"dnd-grid-2x1-100x80.png"})
    assert grids.decide(Grid(2, 1, 100, 80)) == "dnd-grid-2x1-100x80-2.png"


def test_planner_without_commit_leaves_nothing():
    grids = GridPictures(set())
    grids.decide(Grid(2, 1, 100, 80))
    assert grids.drawn == [] and grids.pixels == 0


def test_planner_stops_at_its_picture_budget():
    grids = GridPictures(set())
    for n in range(1, MAX_PICTURES + 1):
        assert grids.decide(Grid(n, 1, 10, 10)) is not None
        grids.commit(Grid(n, 1, 10, 10))
    assert grids.decide(Grid(99, 1, 10, 10)) is None
    assert grids.decide(Grid(1, 1, 10, 10)) == "dnd-grid-1x1-10x10.png"   # a committed grid is still free


def test_planner_stops_at_its_pixel_budget():
    grids = GridPictures(set())
    big = [Grid(1, 1, 1960 - n, 1960) for n in range(5)]    # about 3.9 million pixels each
    for g in big:
        grids.decide(g)
        grids.commit(g)
    assert grids.decide(Grid(1, 1, 1900, 1900)) is None
    assert grids.decide(Grid(1, 1, 10, 10)) is not None


def test_previews_stay_linear_with_crowded_names():
    taken = {f"dnd-grid-{n}x1-1x1.png" for n in range(1, 5001)} | \
            {f"dnd-grid-{n}x1-1x1-{k}.png" for n in range(1, 3) for k in range(2, 3000)}
    grids = GridPictures(taken)
    start = time.perf_counter()
    for _ in range(10_000):
        for n in (1, 2):
            grids.decide(Grid(n, 1, 1, 1))
    for n in range(3, 5001):
        grids.decide(Grid(n, 1, 1, 1))
    assert time.perf_counter() - start < 2
    assert grids.decide(Grid(1, 1, 1, 1)) == "dnd-grid-1x1-1x1-3000.png"
