"""Open edX drag-and-drop-v2 components converted to drag-and-drop questions."""
import json
import xml.etree.ElementTree as ET

import pytest

from mathion.dnd.board import ITEM_KEY, BoardError, MAX_ITEMS, MAX_ZONES, ZONE_KEY, check_board, new_key
from mathion.image_size import Picture
from mathion.olx.dnd import DEFAULT_FINISH, NO_TEXT, convert_board
from mathion.olx.links import LinkTargets
from mathion.olx.report import Report

PICS = {"map.png": Picture(400, 200, False), "my_map.png": Picture(400, 200, False), "notes.pdf": None,
        "bad.png": None}
SKIP = "The drag-and-drop exercise “Map” was not imported: {}; add it by hand"
MISSING = ("The drag-and-drop exercise “Map” was imported without its background picture ({}); add a PNG, JPEG "
           "or GIF picture in the editor and check the zone positions. Publishing asks for a picture")


def _targets():
    return LinkTargets({"map.png": "map.png", "my map.png": "my_map.png", "notes.pdf": "notes.pdf", "bad.png": "bad.png"},
                       {"big.png": "size"})


def _node(data, **attrs):
    attrs.setdefault("display_name", "Map")
    node = ET.Element("drag-and-drop-v2", {k: str(v) for k, v in attrs.items()})
    if data is not None:
        node.set("data", data if isinstance(data, str) else json.dumps(data))
    return node


def _zone(uid, x, y, w, h, title=None):
    return {"uid": uid, "title": uid.upper() if title is None else title, "description": "",
            "x": x, "y": y, "width": w, "height": h}


def _item(name, zones, n=0):
    return {"displayName": name, "zones": zones, "id": n}


def _run(zones=None, items=None, img="/static/map.png", pictures=PICS, attrs=None, **extra):
    data = {"zones": zones, "items": items, "targetImg": img, "targetImgDescription": "", **extra}
    report = Report()
    q = convert_board(_node(data, **(attrs or {})), _targets(), pictures, report, "Unit 1")
    return q, [(ln.level, ln.text) for ln in report.lines() if ln.where]   # once-lines have no place


def _convert(**kw):
    return _run(**kw)[0]


def _skipped(reason, **kw):
    q, lines = _run(**kw)
    assert q is None
    assert lines == [("skipped", SKIP.format(reason))]


def test_zone_pixels_become_hundredths_of_the_picture():
    q = _convert(zones=[_zone("a", 40, 20, 100, 50)], items=[_item("A", ["a"])])
    assert q.type == "drag_and_drop"
    assert q.board["frame"] == {"width": 400, "height": 200}
    assert q.board["background"] == {"file": "map.png", "description": ""}
    z = q.board["zones"][0]
    assert (z["x"], z["y"], z["w"], z["h"]) == (1000, 1000, 2500, 2500)
    assert ZONE_KEY.fullmatch(z["key"]) and q.board["items"][0]["zones"] == [z["key"]]
    assert check_board(q.board) == q.board


def test_zone_label_is_read_as_html_and_its_description_as_written():
    zone = {**_zone("a", 40, 20, 100, 50, title="<b>Lake</b> one"), "description": "depth a<b and c>d &amp; \n more"}
    z = _convert(zones=[zone], items=[_item("A", ["a"])]).board["zones"][0]
    assert (z["label"], z["description"]) == ("Lake one", "depth a<b and c>d &amp; more")   # Open edX showed it as text


def test_numbers_may_be_strings():
    q, lines = _run(zones=[_zone("a", "40", 20, " 100.4 ", 50)], items=[_item("A", ["a"])])
    z = q.board["zones"][0]
    assert (z["x"], z["w"]) == (1000, 2510)
    assert lines == []


def test_zone_past_the_edge_is_clamped_and_reported():
    q, lines = _run(zones=[_zone("a", 40, 20, 100, 50), _zone("b", 380, 20, 100, 50)], items=[_item("A", ["a"])])
    z = q.board["zones"][1]
    assert (z["x"], z["w"]) == (9500, 500)
    assert lines == [("changed", "Zone 2 reached past the picture's edge and was moved inside it; check its position")]
    q, lines = _run(zones=[_zone("a", -10, 20, 100, 50)], items=[_item("A", ["a"])])
    assert q.board["zones"][0]["x"] == 0
    assert lines == [("changed", "Zone 1 reached past the picture's edge and was moved inside it; check its position")]


def test_several_zones_past_the_edge_one_line():
    zones = [_zone("a", 40, 20, 100, 50), _zone("b", 380, 20, 100, 50), _zone("c", 40, 190, 100, 50)]
    _, lines = _run(zones=zones, items=[_item("A", ["a"])])
    assert lines == [("changed", "Zones 2, 3 reached past the picture's edge and were moved inside it; check their positions")]


@pytest.mark.parametrize("bad", ["abc", "inf", "nan", "1e3", True, None, [1], "", "9" * 400])
def test_unreadable_numbers_skip(bad):
    _skipped("a zone's position or size could not be read", zones=[_zone("a", bad, 20, 100, 50)], items=[_item("A", ["a"])])


def test_missing_number_skips():
    zone = _zone("a", 40, 20, 100, 50)
    del zone["height"]
    _skipped("a zone's position or size could not be read", zones=[zone], items=[_item("A", ["a"])])


def test_huge_numbers_are_clamped_not_crashing():
    q, lines = _run(zones=[_zone("a", 10**400, 1e308, 1e308, 10**30)], items=[_item("A", ["a"])])
    z = q.board["zones"][0]
    assert (z["x"], z["y"], z["w"], z["h"]) == (9900, 9900, 100, 100)
    assert lines[0][0] == "changed"


def test_huge_numbers_without_a_picture_import_with_the_largest_frame():
    q, lines = _run(zones=[_zone("a", 1e308, 1e308, 1e308, 1e308)], items=[_item("A", ["a"])], img="")
    assert q.board["frame"] == {"width": 2**31 - 1, "height": 2**31 - 1}
    assert [level for level, _ in lines] == ["changed", "changed"]


def test_duplicate_uid_skips():
    _skipped("two zones have the same id", zones=[_zone("a", 0, 0, 10, 10), _zone("a", 50, 50, 10, 10, title="B")],
             items=[_item("A", ["a"])])


def test_older_duplicate_titles_skip():
    zones = [{**_zone("", 0, 0, 10, 10, title="Lake")}, {**_zone("", 50, 50, 10, 10, title="Lake")}]
    for z in zones:
        del z["uid"]
    _skipped("two zones have the same id", zones=zones, items=[{"displayName": "A", "zone": "Lake"}])


def test_unresolvable_reference_skips():
    zones = [_zone("a", 0, 0, 10, 10), _zone("b", 50, 50, 10, 10)]
    _skipped("an item names a zone that does not exist", zones=zones, items=[_item("A", ["nope"])])
    twins = [_zone("a", 0, 0, 10, 10, title="Lake"), _zone("b", 50, 50, 10, 10, title="Lake")]
    _skipped("an item names a zone that does not exist", zones=twins, items=[{"displayName": "A", "zone": "Lake"}])
    _skipped("an item names a zone that does not exist", zones=zones, items=[{"displayName": "A", "zone": "Sea"}])


def test_older_zone_title_resolves():
    zones = [{"title": "Lake", "x": 0, "y": 0, "width": 10, "height": 10},
             {"title": "Sea", "x": 50, "y": 50, "width": 10, "height": 10}]
    q = _convert(zones=zones, items=[{"displayName": "A", "zone": "Sea"}])
    assert q.board["items"][0]["zones"] == [q.board["zones"][1]["key"]]


def test_older_none_and_empty_zones_are_decoys():
    zones = [_zone("a", 0, 0, 10, 10)]
    items = [{"displayName": "A", "zone": "none"}, _item("B", []), {"displayName": "C"}]
    q = _convert(zones=zones, items=items)
    assert [i["zones"] for i in q.board["items"]] == [[], [], []]


def test_older_null_zone_skips():
    _skipped("its data could not be read", zones=[_zone("a", 0, 0, 10, 10)], items=[{"displayName": "D", "zone": None}])


def test_zones_wins_over_zone():
    zones = [_zone("a", 0, 0, 10, 10), _zone("b", 50, 50, 10, 10)]
    q = _convert(zones=zones, items=[{"displayName": "A", "zones": ["a"], "zone": "B"}])
    assert q.board["items"][0]["zones"] == [q.board["zones"][0]["key"]]


def test_null_zones_falls_back_to_zone():
    zones = [_zone("a", 0, 0, 10, 10), _zone("b", 50, 50, 10, 10)]
    q = _convert(zones=zones, items=[{"displayName": "A", "zones": None, "zone": "B"}])
    assert q.board["items"][0]["zones"] == [q.board["zones"][1]["key"]]


def test_duplicate_item_zone_kept_once():
    zones = [_zone("a", 0, 0, 10, 10), _zone("b", 50, 50, 10, 10)]
    q = _convert(zones=zones, items=[_item("A", ["b", "a", "b"])])
    keys = [z["key"] for z in q.board["zones"]]
    assert q.board["items"][0]["zones"] == [keys[1], keys[0]]


def _many(n_zones, n_items):
    zones = [_zone(f"u{n}", n, n, 10, 10) for n in range(n_zones)]
    items = [_item(f"I{n}", [f"u{n % n_zones}"], n) for n in range(n_items)]
    return zones, items


def test_limits():
    zones, items = _many(MAX_ZONES, MAX_ITEMS)
    q = _convert(zones=zones, items=items)
    assert (len(q.board["zones"]), len(q.board["items"])) == (30, 40)
    zones, items = _many(MAX_ZONES + 1, 1)
    _skipped("it has more than 30 zones", zones=zones, items=items)
    zones, items = _many(1, MAX_ITEMS + 1)
    _skipped("it has more than 40 items", zones=zones, items=items)


@pytest.mark.parametrize("value, one", [("1", True), (" 1 ", True), ("null", False), ("0", False), (None, False),
                                        ("x", False), ("-1", False), ("1.5", False)])
def test_max_items_per_zone(value, one):
    attrs = {} if value is None else {"max_items_per_zone": value}
    q, lines = _run(zones=[_zone("a", 0, 0, 10, 10)], items=[_item("A", ["a"])], attrs=attrs)
    assert q.board["one_per_zone"] is one
    assert lines == []


@pytest.mark.parametrize("value, shown", [("3", "3"), ("007", "7"), ("9" * 5000, "999999999…")])
def test_more_than_one_per_zone_is_any_number(value, shown):
    q, lines = _run(zones=[_zone("a", 0, 0, 10, 10)], items=[_item("A", ["a"])], attrs={"max_items_per_zone": value})
    assert q.board["one_per_zone"] is False
    text = f"It allowed {shown} items per zone; Mathion allows one or any number, so it now allows any number"
    assert len(lines) == 1 and lines[0][0] == "changed" and lines[0][1].startswith(text[:40])


def test_display_flags():
    q = _convert(zones=[_zone("a", 0, 0, 10, 10)], items=[_item("A", ["a"])])
    assert (q.board["show_labels"], q.board["show_borders"]) == (False, False)
    q = _convert(zones=[_zone("a", 0, 0, 10, 10)], items=[_item("A", ["a"])], displayLabels=True, displayBorders=True)
    assert (q.board["show_labels"], q.board["show_borders"]) == (True, True)


@pytest.mark.parametrize("img, file", [
    ("/static/map.png", "map.png"),
    ("/asset-v1:org+c+r+type@asset+block@map.png", "map.png"),
    ("/static/map.png?v=2", "map.png"),
    ("/static/my map.png", "my_map.png"),
    ("/static/my%20map.png", "my_map.png"),
    ("/asset-v1:org+c+r+type@asset+block@my_map.png", "my_map.png"),
])
def test_background_address_forms(img, file):
    q, lines = _run(zones=[_zone("a", 40, 20, 100, 50)], items=[_item("A", ["a"])], img=img)
    assert q.board["background"]["file"] == file
    assert q.board["frame"] == {"width": 400, "height": 200}
    assert lines == []


@pytest.mark.parametrize("img, why", [
    ("", "it has none"),
    ("https://example.org/map.png", "it is on another website: https://example.org/map.png"),
    ("/static/gone.png", "“/static/gone.png” is not in the export"),
    ("/static/big.png", "“big.png” was not uploaded"),
    ("/static/notes.pdf", "“notes.pdf” is not a PNG, JPEG or GIF picture"),
    ("/static/bad.png", "“bad.png” could not be read as a picture"),
])
def test_missing_picture(img, why):
    q, lines = _run(zones=[_zone("a", 40, 20, 100, 50)], items=[_item("A", ["a"])], img=img)
    assert q.board["background"] is None
    assert lines == [("changed", MISSING.format(why))]


def test_missing_picture_long_address_is_shortened():
    img = "data:image/png;base64," + "A" * 5000
    q, lines = _run(zones=[_zone("a", 40, 20, 100, 50)], items=[_item("A", ["a"])], img=img)
    assert q.board["background"] is None
    assert len(lines) == 1 and len(lines[0][1]) < 400


def test_missing_picture_frame_is_zone_extent():
    zones = [_zone("a", 10, 10, 100, 50), _zone("b", 200, 40, 90, 60)]
    q = _convert(zones=zones, items=[_item("A", ["a"])], img="")
    assert q.board["frame"] == {"width": 290, "height": 100}
    assert q.board["zones"][1]["x"] == round(200 * 10000 / 290)


def test_missing_picture_without_zones():
    q = _convert(zones=[], items=[], img="")
    assert q.board["frame"] == {"width": 800, "height": 600}


def test_missing_picture_tiny_extent_is_at_least_one_pixel():
    q = _convert(zones=[_zone("a", 0, 0, 0.2, 0.2)], items=[_item("A", ["a"])], img="")
    assert q.board["frame"] == {"width": 1, "height": 1}


def test_target_not_in_draft_keeps_background():
    zones = [_zone("a", 10, 10, 100, 50), _zone("b", 200, 40, 90, 60)]
    q, lines = _run(zones=zones, items=[_item("A", ["a"])], pictures={})
    assert q.board["background"] == {"file": "map.png", "description": ""}
    assert q.board["frame"] == {"width": 290, "height": 100}
    assert lines == []


def test_uppercase_picture_extension_is_a_picture():
    targets = LinkTargets({"MAP.PNG": "MAP.PNG"}, {})
    data = {"zones": [_zone("a", 40, 20, 100, 50)], "items": [_item("A", ["a"])], "targetImg": "/static/MAP.PNG"}
    q = convert_board(_node(data), targets, {"MAP.PNG": Picture(400, 200, False)}, Report(), "Unit 1")
    assert q.board["background"]["file"] == "MAP.PNG"


@pytest.mark.parametrize("written", ["f(x) for 0<x<5", "<p>A <b>map</b></p>", "fish &amp; chips"])
def test_picture_description_is_kept_as_written(written):
    q = _convert(zones=[], items=[], targetImgDescription=written)      # Open edX used it as alt text
    assert q.board["background"]["description"] == written


def test_absent_data_skips():
    report = Report()
    assert convert_board(_node(None), _targets(), PICS, report, "Unit 1") is None
    assert [ln.text for ln in report.lines()] == [SKIP.format("it has no data, so Open edX showed its built-in demo")]


def test_unnamed_exercise():
    report = Report()
    assert convert_board(_node(None, display_name=""), _targets(), PICS, report, "Unit 1") is None
    assert [ln.text for ln in report.lines()] == [
        "This drag-and-drop exercise was not imported: it has no data, so Open edX showed its built-in demo; add it by hand"]


@pytest.mark.parametrize("data", ["{", "[1]", "null", "5", "[" * 100000 + "]" * 100000, "1" + "0" * 5000])
def test_bad_json_skips(data):
    report = Report()
    assert convert_board(_node(data), _targets(), PICS, report, "Unit 1") is None
    assert [ln.text for ln in report.lines()] == [SKIP.format("its data could not be read")]


@pytest.mark.parametrize("change", [
    {"zones": {}}, {"items": ["x"]}, {"zones": [1]}, {"items": [_item("A", [1])]}, {"items": [_item("A", "a")]},
    {"zones": [_zone("a", 0, 0, 10, 10, title=5)]}, {"items": [{"displayName": 5, "zones": ["a"]}]},
    {"items": [{"displayName": "A", "zone": 5}]}, {"targetImg": 5}, {"targetImgDescription": 5},
    {"zones": [{**_zone("a", 0, 0, 10, 10), "description": 5}]},
])
def test_wrong_shapes_skip(change):
    kw = {"zones": [_zone("a", 0, 0, 10, 10)], "items": [_item("A", ["a"])], **change}
    _skipped("its data could not be read", **kw)


def test_board_refusal_skips_with_its_reason(monkeypatch):
    def refuse(board):
        raise BoardError("items.0.text: too long")
    monkeypatch.setattr("mathion.olx.dnd.check_board", refuse)   # the checks before it catch every known case
    q, lines = _run(zones=[_zone("a", 0, 0, 10, 10)], items=[_item("A", ["a"])])
    assert q is None
    assert lines == [("skipped", SKIP.format("it could not be converted (items.0.text: too long)"))]


def test_new_keys_are_unique():
    zones, items = _many(MAX_ZONES, MAX_ITEMS)
    q = _convert(zones=zones, items=items)
    zone_keys = [z["key"] for z in q.board["zones"]]
    item_keys = [i["key"] for i in q.board["items"]]
    assert len(set(zone_keys + item_keys)) == 70
    assert all(ZONE_KEY.fullmatch(k) for k in zone_keys) and all(ITEM_KEY.fullmatch(k) for k in item_keys)


def test_new_key_adds_to_taken():
    taken = {"zaaaaaaaa"}
    key = new_key("z", taken)
    assert ZONE_KEY.fullmatch(key) and key != "zaaaaaaaa" and taken == {"zaaaaaaaa", key}
    assert ITEM_KEY.fullmatch(new_key("i", taken))


# --- review round 1


@pytest.mark.parametrize("bad", ["\x1c1", "1\x1f", "١", "+", ".", "1.2.3"])
def test_odd_number_strings_skip(bad):
    _skipped("a zone's position or size could not be read", zones=[_zone("a", bad, 20, 100, 50)], items=[_item("A", ["a"])])


@pytest.mark.parametrize("literal", ["NaN", "Infinity", "-Infinity", "1e400"])
def test_non_finite_json_numbers_skip(literal):
    data = json.dumps({"zones": [_zone("a", 12345, 20, 100, 50)], "items": [_item("A", ["a"])]}).replace("12345", literal)
    report = Report()
    assert convert_board(_node(data), _targets(), PICS, report, "Unit 1") is None
    assert [ln.text for ln in report.lines()] == [SKIP.format("a zone's position or size could not be read")]


def test_signed_number_strings():
    q, lines = _run(zones=[_zone("a", "+40", 20, 100, 50), _zone("b", "-20", 20, 100, 50)], items=[_item("A", ["a"])])
    assert (q.board["zones"][0]["x"], q.board["zones"][1]["x"]) == (1000, 0)
    assert lines == [("changed", "Zone 2 reached past the picture's edge and was moved inside it; check its position")]


def test_tiny_zone_inside_is_widened_without_a_line():
    q, lines = _run(zones=[_zone("a", 10, 10, 2, 2)], items=[_item("A", ["a"])])
    z = q.board["zones"][0]
    assert (z["w"], z["h"]) == (100, 100)
    assert lines == []


def test_missing_picture_extent_rounds_up():
    q, lines = _run(zones=[_zone("a", 40, 20, 100.4, 50)], items=[_item("A", ["a"])], img="")
    assert q.board["frame"] == {"width": 141, "height": 70}
    assert lines == [("changed", MISSING.format("it has none"))]


def test_display_flags_each_on_its_own():
    base = {"zones": [_zone("a", 0, 0, 10, 10)], "items": [_item("A", ["a"])]}
    q = _convert(**base, displayLabels=True)
    assert (q.board["show_labels"], q.board["show_borders"]) == (True, False)
    q = _convert(**base, displayBorders=True)
    assert (q.board["show_labels"], q.board["show_borders"]) == (False, True)
    q = _convert(**base, displayLabels="true", displayBorders=1)
    assert (q.board["show_labels"], q.board["show_borders"]) == (False, False)


def test_empty_zones_list_with_old_zone_is_a_decoy():
    q = _convert(zones=[_zone("a", 0, 0, 10, 10)], items=[{"displayName": "A", "zones": [], "zone": "A"}])
    assert q.board["items"][0]["zones"] == []


def test_item_text_is_plain_with_math():
    q = _convert(zones=[_zone("a", 0, 0, 10, 10)], items=[_item("<b>Fe</b> &amp; \\(x^2\\)", ["a"])])
    assert q.board["items"][0]["text"] == "Fe & $x^2$"


def test_formula_line_kept_only_when_imported():
    bad = "a \\(\\frac{1}\\)"
    q, lines = _run(zones=[_zone("a", 0, 0, 10, 10)], items=[_item(bad, ["a"])])
    assert q is not None and [lv for lv, _ in lines] == ["changed"] and "could not be typeset" in lines[0][1]
    _skipped("an item names a zone that does not exist", zones=[_zone("a", 0, 0, 10, 10)], items=[_item(bad, ["nope"])])


@pytest.mark.parametrize("path, reason", [("doc.exe", "type"), ("blank.png", "empty"), ("big.png", "size")])
def test_picture_skipped_for_any_reason_was_not_uploaded(path, reason):
    targets = LinkTargets({}, {path: reason})
    data = {"zones": [_zone("a", 40, 20, 100, 50)], "items": [_item("A", ["a"])], "targetImg": f"/static/{path}"}
    report = Report()
    q = convert_board(_node(data), targets, PICS, report, "Unit 1")
    assert q.board["background"] is None
    assert [ln.text for ln in report.lines() if ln.where] == [MISSING.format(f"“{path}” was not uploaded")]


@pytest.mark.parametrize("img", ["\u0001", chr(0x200B), " " + chr(0x202E) + " ", "\x00"])
def test_invisible_address_has_none(img):
    _, lines = _run(zones=[_zone("a", 40, 20, 100, 50)], items=[_item("A", ["a"])], img=img)
    assert lines == [("changed", MISSING.format("it has none"))]


@pytest.mark.parametrize("img", ["\ud800", "/static/ma\ud800p.png", "https://example.org/a\ud800.png", "data:image/png;base64,\ud800"])
def test_surrogate_address_gives_a_sendable_line(img):
    _, lines = _run(zones=[_zone("a", 40, 20, 100, 50)], items=[_item("A", ["a"])], img=img)
    assert len(lines) == 1
    lines[0][1].encode("utf-8")


def test_controls_and_surrogates_in_texts_are_dropped():
    zone = {**_zone("a", 0, 0, 10, 10, title="La\x00ke\ud800"), "description": "dee\x01p"}
    q = _convert(zones=[zone], items=[_item("A\x00b\udfff", ["a"])], targetImgDescription="m\x07ap\ud801")
    z, item = q.board["zones"][0], q.board["items"][0]
    for text in (z["label"], z["description"], item["text"], q.board["background"]["description"]):
        text.encode("utf-8")
        assert not any(ord(c) < 32 for c in text)
    assert z["label"].replace(" ", "") == "Lake"


def test_unreadable_picture_size_is_unreadable():
    data = {"zones": [_zone("a", 40, 20, 100, 50)], "items": [_item("A", ["a"])], "targetImg": "/static/map.png"}
    report = Report()
    q = convert_board(_node(data), _targets(), {"map.png": Picture(0, 5, False)}, report, "Unit 1")
    assert q.board["background"] is None
    assert [ln.text for ln in report.lines() if ln.where] == [MISSING.format("“map.png” could not be read as a picture")]


@pytest.mark.parametrize("uid", ["", 5, None])
def test_uid_falls_back_to_title(uid):
    zones = [{**_zone("x", 0, 0, 10, 10, title="Lake"), "uid": uid}, _zone("b", 50, 50, 10, 10)]
    q = _convert(zones=zones, items=[_item("A", ["Lake"])])
    assert q.board["items"][0]["zones"] == [q.board["zones"][0]["key"]]


@pytest.mark.parametrize("data", ["", "  "])
def test_blank_data_is_the_demo(data):
    report = Report()
    assert convert_board(_node(data), _targets(), PICS, report, "Unit 1") is None
    assert [ln.text for ln in report.lines()] == [SKIP.format("it has no data, so Open edX showed its built-in demo")]


@pytest.mark.parametrize("name, the", [("  Map  ", "The drag-and-drop exercise “Map”"),
                                       (chr(0x200B), "This drag-and-drop exercise"),
                                       ("M\x01ap", "The drag-and-drop exercise “Map”"),
                                       ("x" * 3000, "The drag-and-drop exercise “" + "x" * 200 + "”")])
def test_skip_line_names_the_exercise_and_its_place(name, the):
    report = Report()
    assert convert_board(_node(None, display_name=name), _targets(), PICS, report, "Unit 1") is None
    assert [(ln.level, ln.where, ln.text) for ln in report.lines()] == [
        ("skipped", "Unit 1", f"{the} was not imported: it has no data, so Open edX showed its built-in demo; add it by hand")]


def test_new_key_retries_a_taken_key(monkeypatch):
    import mathion.dnd.board as board
    draws = iter("a" * 8 + "b" * 8)
    monkeypatch.setattr(board.secrets, "choice", lambda chars: next(draws))
    taken = {"zaaaaaaaa"}
    assert new_key("z", taken) == "zbbbbbbbb"
    assert taken == {"zaaaaaaaa", "zbbbbbbbb"}


def test_link_missing_is_not_compared():
    from mathion.olx.links import Link
    assert Link("text", None, missing=("export", "x")) == Link("text", None)


# --- review round 2


def test_edge_line_follows_pixels_not_rounding():
    zones = [_zone("a", 212, 88, 708, 18), _zone("b", 738.07, 52, 181.93, 51), _zone("c", 6.89, 96, 913.11, 9),
             _zone("d", 441.3, 43, 478.7, 47)]
    q, lines = _run(zones=zones, items=[_item("A", ["a"])], img="")
    assert q.board["frame"]["width"] in (920, 921)
    assert lines == [("changed", MISSING.format("it has none"))]


def test_zone_ending_on_the_edge_with_float_noise_is_not_reported():
    q, lines = _run(zones=[_zone("a", 218.07, 20, 181.93, 50)], items=[_item("A", ["a"])])
    assert lines == []


@pytest.mark.parametrize("zone", [(40, -5, 100, 50), (40, 180, 100, 50)])
def test_y_alone_past_the_edge_is_reported(zone):
    _, lines = _run(zones=[_zone("a", *zone)], items=[_item("A", ["a"])])
    assert lines == [("changed", "Zone 1 reached past the picture's edge and was moved inside it; check its position")]


@pytest.mark.parametrize("zone", [(10, 10, 2, 2), (10, 10, 100, 1), (10, 10, 1, 100), (40, 20, -50, 10), (40, 20, 0, 0)])
def test_small_zero_or_negative_size_grows_without_a_line(zone):
    q, lines = _run(zones=[_zone("a", *zone)], items=[_item("A", ["a"])])
    z = q.board["zones"][0]
    assert z["w"] >= 100 and z["h"] >= 100
    assert lines == []


@pytest.mark.parametrize("zone", [(0, 0, 0, 0), (-500, -500, 100, 100)])
def test_missing_picture_extent_at_or_below_zero_is_one_pixel(zone):
    q = _convert(zones=[_zone("a", *zone)], items=[_item("A", ["a"])], img="")
    assert q.board["frame"] == {"width": 1, "height": 1}


@pytest.mark.parametrize("size", [Picture(0, 5, False), Picture(5, 0, False)])
def test_picture_with_a_zero_side_is_unreadable(size):
    data = {"zones": [_zone("a", 40, 20, 100, 50)], "items": [_item("A", ["a"])], "targetImg": "/static/map.png"}
    report = Report()
    q = convert_board(_node(data), _targets(), {"map.png": size}, report, "Unit 1")
    assert q.board["background"] is None


def test_low_surrogate_address_gives_a_sendable_line():
    _, lines = _run(zones=[_zone("a", 40, 20, 100, 50)], items=[_item("A", ["a"])], img="/static/a\udfff.png")
    lines[0][1].encode("utf-8")


@pytest.mark.parametrize("text, x", [(".8", 20), ("5.", 125), (" \t40\n", 1000)])
def test_dot_and_padded_number_forms(text, x):
    q = _convert(zones=[_zone("a", text, 20, 100, 50)], items=[_item("A", ["a"])])
    assert q.board["zones"][0]["x"] == x


@pytest.mark.parametrize("text", ["\u00a040", "4\u00a00", "\f40", "40\v"])
def test_other_spaces_in_numbers_skip(text):
    _skipped("a zone's position or size could not be read", zones=[_zone("a", text, 20, 100, 50)], items=[_item("A", ["a"])])


def test_padded_missing_address_is_quoted_trimmed():
    _, lines = _run(zones=[_zone("a", 40, 20, 100, 50)], items=[_item("A", ["a"])], img="  /static/gone.png  ")
    assert lines == [("changed", MISSING.format("“/static/gone.png” is not in the export"))]


def test_direction_overrides_are_dropped_from_texts():
    rlo = chr(0x202E)
    q = _convert(zones=[_zone("a", 0, 0, 10, 10, title=f"L{rlo}X")], items=[_item(f"A{chr(0x2066)}B", ["a"])])
    assert q.board["zones"][0]["label"].replace(" ", "") == "LX"
    assert rlo not in q.board["items"][0]["text"] and chr(0x2066) not in q.board["items"][0]["text"]


def test_zone_starting_past_the_edge_is_reported_whatever_its_size():
    _, lines = _run(zones=[_zone("a", 500, 20, -200, 50)], items=[_item("A", ["a"])])
    assert lines == [("changed", "Zone 1 reached past the picture's edge and was moved inside it; check its position")]


# --- review round 3

EDGE = "Zone 1 reached past the picture's edge and was moved inside it; check its position"


@pytest.mark.parametrize("zone, side, line", [
    ((40, -0.0077, 100, 50), (400, 200), False),       # rounds to 0: nothing moves
    ((0, 20, 656.02, 50), (656, 200), False),          # rounds to the edge: nothing moves
    ((40, 2281, 100, 1), (400, 2284), True),           # tiny zone at the edge grows and must move up
    ((0.5, 20, 0.5, 50), (10000, 200), False),         # edges round apart: no gap, no line
])
def test_edge_line_matches_the_visible_change(zone, side, line):
    data = {"zones": [_zone("a", *zone)], "items": [_item("A", ["a"])], "targetImg": "/static/map.png"}
    report = Report()
    q = convert_board(_node(data), _targets(), {"map.png": Picture(*side, False)}, report, "Unit 1")
    assert q is not None
    assert [ln.text for ln in report.lines() if ln.where] == ([EDGE] if line else [])


def test_zone_size_comes_from_its_rounded_edges():
    q = _convert(zones=[_zone("a", 0.02, 20, 0.02, 50)], items=[_item("A", ["a"])],
                 pictures={"map.png": Picture(400, 200, False)})
    z = q.board["zones"][0]
    assert z["x"] == 0 and z["w"] == 100


def test_each_edge_rounds_on_its_own():
    q = _convert(zones=[_zone("a", 1, 1, 1, 1)], items=[_item("A", ["a"])], pictures={"map.png": Picture(3, 3, False)})
    z = q.board["zones"][0]
    assert (z["x"], z["y"], z["w"], z["h"]) == (3333, 3333, 3334, 3334)


def test_delete_character_is_dropped():
    q = _convert(zones=[_zone("a", 0, 0, 10, 10, title="La\x7fke")], items=[_item("A\x7f", ["a"])])
    assert (q.board["zones"][0]["label"], q.board["items"][0]["text"]) == ("Lake", "A")


@pytest.mark.parametrize("raw, plain", [("La\x00ke", "Lake"), ("L\u202eake", "Lake"), ("a\ud800b", "ab"),
                                        ("one\ttwo\nthree\rfour", "one two three four"),
                                        ("La&#x202e;ke", "Lake"), ("&#x2066;x&#x2069;", "x"), ("La&#8238;ke", "Lake"),
                                        ("a \x01 b", "a b"), ("a&#x7f;b", "ab")])
def test_hidden_characters_are_removed_and_breaks_become_spaces(raw, plain):
    q = _convert(zones=[_zone("a", 0, 0, 10, 10, title=raw)], items=[_item("A", ["a"])])
    assert q.board["zones"][0]["label"] == plain


# --- Codex round 1


@pytest.mark.parametrize("img", ["https://lms.example.org/static/map.png",
                                 "https://lms.example.org/asset-v1:org+c+r+type@asset+block@map.png"])
def test_full_address_on_the_old_course_site_uses_the_uploaded_file(img):
    q, lines = _run(zones=[_zone("a", 40, 20, 100, 50)], items=[_item("A", ["a"])], img=img)
    assert q.board["background"]["file"] == "map.png"
    assert lines == []


def test_negative_overflow_extent_is_one_pixel():
    q = _convert(zones=[_zone("a", -1e308, 0, -1e308, 10)], items=[_item("A", ["a"])], img="")
    assert q.board["frame"] == {"width": 1, "height": 10}


@pytest.mark.parametrize("raw, plain", [("A\u0081B", "AB"), ("A\u0085B", "AB"), ("A\u009fB", "AB"),
                                        ("A&#x81;B", "AB"), ("A&#x85;B", "A…B"), ("A&#x9f;B", "AŸB")])
def test_c1_controls_are_removed(raw, plain):
    q = _convert(zones=[_zone("a", 0, 0, 10, 10, title=raw)], items=[_item(raw, ["a"])])
    assert (q.board["zones"][0]["label"], q.board["items"][0]["text"]) == (plain, plain)


def test_huge_items_per_zone_keeps_its_explanation():
    _, lines = _run(zones=[_zone("a", 0, 0, 10, 10)], items=[_item("A", ["a"])], attrs={"max_items_per_zone": "9" * 5000})
    assert lines == [("changed", "It allowed 999999999… items per zone; Mathion allows one or any number, "
                                 "so it now allows any number")]


# --- Task 4: texts, messages, item pictures and once-lines


def _texts(**kw):
    q, lines = _run(zones=[_zone("a", 0, 0, 10, 10)], items=kw.pop("items", [_item("A", ["a"])]), **kw)
    return q, [t for lv, t in lines]


def test_question_text_from_html():
    q, _ = _texts(attrs={"question_text": "<p>Put <b>each</b> city</p>"})
    assert q.text_md == "Put **each** city"


def test_empty_question_text_gets_default():
    q, _ = _texts(attrs={"question_text": "  <p> </p> "})
    assert q.text_md == NO_TEXT
    q, _ = _texts()
    assert q.text_md == NO_TEXT


def test_explanation_then_finish():
    q, lines = _texts(explanation="<p>Why</p>", feedback={"start": "", "finish": "<p>Well done</p>"})
    assert q.explanation_md == "Why\n\nWell done"
    assert "Its finish message was added to the explanation" in lines


def test_default_finish_dropped():
    q, lines = _texts(feedback={"finish": f"<p>{DEFAULT_FINISH}</p>"})
    assert q.explanation_md is None
    assert not any("finish message" in t for t in lines)


def test_explanation_alone():
    q, lines = _texts(explanation="<p>Why</p>", feedback={"finish": DEFAULT_FINISH})
    assert q.explanation_md == "Why"


def test_item_text_scripts():
    q, _ = _texts(items=[_item("H<sub>2</sub>O", ["a"]), _item("x<sup>n+1</sup>", ["a"])])
    assert [i["text"] for i in q.board["items"]] == ["H$_{2}$O", "x$^{\\text{n+1}}$"]


def test_item_text_math_and_dollar():
    q, _ = _texts(items=[_item("a*b \\(x^2\\)", ["a"]), _item("cost $5", ["a"])])
    assert [i["text"] for i in q.board["items"]] == ["a*b $x^2$", "cost \\$5"]


def test_item_script_kept_as_text_when_it_cannot_be_a_formula():
    q, lines = _texts(items=[_item("x<sup>a\\b</sup>", ["a"])])
    assert q.board["items"][0]["text"].startswith("x")
    assert any("kept as plain text" in t for t in lines)


def test_messages():
    item = {**_item("A", ["a"]), "feedback": {"correct": "<p>Yes</p>", "incorrect": "<p>No</p>"}}
    q, _ = _texts(items=[item])
    assert (q.board["items"][0]["right"], q.board["items"][0]["wrong"]) == ("Yes", "No")


@pytest.mark.parametrize("item, reason", [
    (_item("x" * 501, ["a"]), "an item text is longer than 500 characters"),
    ({**_item("A", ["a"]), "feedback": {"correct": "y" * 1001}}, "an item message is longer than 1000 characters"),
    ({**_item("A", ["a"]), "feedback": {"incorrect": "n" * 1001}}, "an item message is longer than 1000 characters"),
])
def test_long_texts_skip(item, reason):
    _skipped(reason, zones=[_zone("a", 0, 0, 10, 10)], items=[item])


def test_limits_are_inclusive():
    item = {**_item("x" * 500, ["a"]), "feedback": {"correct": "y" * 1000, "incorrect": "n" * 1000}}
    q, _ = _texts(items=[item])
    assert len(q.board["items"][0]["text"]) == 500


def test_labels_cut_once():
    zone = {**_zone("a", 0, 0, 10, 10, title="L" * 250), "description": "D" * 600}
    q, lines = _run(zones=[zone], items=[_item("A", ["a"])], targetImgDescription="P" * 1200)
    z = q.board["zones"][0]
    assert (len(z["label"]), len(z["description"]), len(q.board["background"]["description"])) == (200, 500, 1000)
    assert [t for _, t in lines].count("Some labels or descriptions were longer than Mathion allows and were cut") == 1


def test_item_picture():
    item = {**_item("", ["a"]), "imageURL": "/static/fox.png", "imageDescription": "A fox"}
    q, lines = _texts(items=[item])
    assert q.board["items"][0]["text"] == "A fox"
    item = {**_item("Fox", ["a"]), "imageURL": "/static/fox.png", "imageDescription": "A fox"}
    q, _ = _texts(items=[item])
    assert q.board["items"][0]["text"] == "A fox"                # what Open edX showed: the picture's description
    for blank in ("", "\u200b", " \n "):
        item = {**_item("Fox", ["a"]), "imageURL": "/static/fox.png", "imageDescription": blank}
        assert _texts(items=[item])[0].board["items"][0]["text"] == "Fox"
    _skipped("an item has neither text nor a picture description", zones=[_zone("a", 0, 0, 10, 10)],
             items=[{**_item("", ["a"]), "imageURL": "/static/fox.png", "imageDescription": ""}])
    _skipped("an item has neither text nor a picture description", zones=[_zone("a", 0, 0, 10, 10)],
             items=[_item(" ", ["a"])])


def _once(report):
    return {ln.text.rsplit(": ", 1)[0]: ln.text.rsplit(": ", 1)[1] for ln in report.lines() if ln.where == ""}


SUBMIT = "Drag-and-drop exercises now check on Submit, with the course's attempts; in Open edX each drop was checked"
SCORE = ("Drag-and-drop scoring follows Mathion's rule: a placed decoy costs a point, and the maximum counts only "
         "items that belong in a zone")


def test_once_lines_count_exercises():
    report = Report()
    data = {"zones": [_zone("a", 0, 0, 10, 10)], "items": [_item("A", ["a"])], "targetImg": "/static/map.png",
            "displayLabels": True}
    for _ in range(2):
        convert_board(_node(data), _targets(), PICS, report, "Unit 1")
    assert _once(report) == {SUBMIT: "2 exercises", SCORE: "2 exercises"}


def test_once_lines_not_counted_for_a_skipped_exercise():
    report = Report()
    convert_board(_node(None), _targets(), PICS, report, "Unit 1")
    assert _once(report) == {}


LOOKS = "Start messages, item colours and item widths of drag-and-drop exercises were not imported"
LABELS = "Hidden zone labels are still read aloud to screen reader users"
ONE = "With one item per zone, not every item can get its own zone; publishing will ask for a fix"
TWINS = "Some items have the same text but belong in different zones"
ROTATED = ("A JPEG background carries a rotation and shows unrotated; Open edX showed it rotated, so check the "
           "zone positions")
ITEM_PICTURE = "Item pictures were dropped; their description became the item text, or their name when there was no description"
ASSESSMENT = "Drag-and-drop exercises in assessment mode now use the course's attempts instead of their own"
WEIGHT = "Exercise weights were not used"


@pytest.mark.parametrize("change, attrs, pictures, key", [
    ({"feedback": {"start": "<p>Go!</p>"}}, {}, PICS, LOOKS),
    ({}, {"item_background_color": "#fff"}, PICS, LOOKS),
    ({}, {"item_text_color": "red"}, PICS, LOOKS),
    ({"items": [{**_item("A", ["a"]), "widthPercent": "30"}]}, {}, PICS, LOOKS),
    ({"displayLabels": False}, {}, PICS, LABELS),
    ({"items": [_item("A", ["a"]), _item("B", ["a"])]}, {"max_items_per_zone": "1"}, PICS, ONE),
    ({"items": [_item("A", ["a"]), _item("A", ["b"])]}, {}, PICS, TWINS),
    ({}, {}, {**PICS, "map.png": Picture(400, 200, True)}, ROTATED),
    ({"items": [{**_item("A", ["a"]), "imageURL": "/static/fox.png"}]}, {}, PICS, ITEM_PICTURE),
    ({}, {"weight": "2.0"}, PICS, WEIGHT),
    ({}, {"weight": "x"}, PICS, WEIGHT),
])
def test_each_once_line_appears_only_when_it_applies(change, attrs, pictures, key):
    base = {"zones": [_zone("a", 0, 0, 10, 10), _zone("b", 50, 50, 10, 10)], "items": [_item("A", ["a"])],
            "targetImg": "/static/map.png", "displayLabels": True, "feedback": {"start": "Drag the items onto the image above."}}
    report = Report()
    assert convert_board(_node(base), _targets(), PICS, report, "Unit 1") is not None
    assert set(_once(report)) == {SUBMIT, SCORE}
    report = Report()
    assert convert_board(_node({**base, **change}, **attrs), _targets(), pictures, report, "Unit 1") is not None
    assert set(_once(report)) == {SUBMIT, SCORE, key}


@pytest.mark.parametrize("weight", ["1", "1.0", " 1.00 ", "", "+1"])
def test_weight_of_one_is_silent(weight):
    data = {"zones": [_zone("a", 0, 0, 10, 10)], "items": [_item("A", ["a"])], "targetImg": "/static/map.png",
            "displayLabels": True}
    report = Report()
    assert convert_board(_node(data, weight=weight), _targets(), PICS, report, "Unit 1") is not None
    assert set(_once(report)) == {SUBMIT, SCORE}


def test_once_lines_with_inner_page_once_lines_stay_once():
    report = Report()
    data = {"zones": [_zone("a", 0, 0, 10, 10)], "items": [_item("A", ["a"])], "displayLabels": True,
            "targetImg": "/static/map.png"}
    for _ in range(2):
        convert_board(_node(data, question_text="<p>H<sub>2</sub>O</p>"), _targets(), PICS, report, "Unit 1")
    texts = [ln.text for ln in report.lines()]
    assert sum(t.startswith("Superscripts and subscripts were turned into formula scripts") for t in texts) == 1


# --- Task 4 review round 1


@pytest.mark.parametrize("field", ["question_text", "explanation", "finish"])
def test_blocked_link_in_exercise_texts_blocks(field):
    html = '<p>See <a href="/static/big.png">it</a></p>'
    data = {"zones": [_zone("a", 0, 0, 10, 10)], "items": [_item("A", ["a"])], "targetImg": "/static/map.png"}
    attrs = {}
    if field == "question_text":
        attrs["question_text"] = html
    elif field == "explanation":
        data["explanation"] = html
    else:
        data["feedback"] = {"finish": html}
    report = Report()
    assert convert_board(_node(data, **attrs), _targets(), PICS, report, "Unit 1") is not None
    assert len(report.blockers) == 1 and "big.png" in report.blockers[0].text


def test_skipped_exercise_adds_no_blocker():
    # the link makes a blocker before the unreadable start message skips the exercise
    data = {"zones": [_zone("a", 0, 0, 10, 10)], "items": [_item("A", ["a"])], "targetImg": "/static/map.png",
            "feedback": {"start": 5}}
    report = Report()
    assert convert_board(_node(data, question_text='<a href="/static/big.png">x</a>'), _targets(), PICS, report,
                         "Unit 1") is None
    assert report.blockers == []
    assert [(ln.level, ln.text) for ln in report.lines()] == [("skipped", SKIP.format("its data could not be read"))]


@pytest.mark.parametrize("bad", ["\x00", "\ud800", "\x01", "\ufffe"])
def test_json_texts_lose_characters_a_page_cannot_hold(bad):
    q = _convert(zones=[_zone("a", 0, 0, 10, 10)], items=[_item("A", ["a"])],
                 explanation=f"<p>A{bad}B</p>", feedback={"finish": f"<p>C{bad}D</p>"})
    assert q.explanation_md == "AB\n\nCD"


def test_dropped_picture_description_is_not_reported_as_cut():
    q, lines = _run(zones=[_zone("a", 0, 0, 10, 10)], items=[_item("A", ["a"])], img="", targetImgDescription="P" * 1200)
    assert q.board["background"] is None
    assert not any("were cut" in t for _, t in lines)


@pytest.mark.parametrize("name", ["&#8203;", "\ufeff", "&shy;", "\u200e", "&nbsp;", "<br>", ""])
def test_invisible_item_name_uses_the_picture_description(name):
    item = {**_item(name, ["a"]), "imageURL": "/static/fox.png", "imageDescription": "A fox"}
    assert _texts(items=[item])[0].board["items"][0]["text"] == "A fox"


def test_invisible_item_name_without_picture_skips():
    _skipped("an item has neither text nor a picture description", zones=[_zone("a", 0, 0, 10, 10)],
             items=[_item("&#8203;", ["a"])])


@pytest.mark.parametrize("html, text", [
    ("a\\<sub>2</sub>", "a\\\\$_{2}$"),
    ("\\(x<sup>2</sup>\\)", "$x2$"),
    ("<b>H<sub>2</sub>O</b>", "H$_{2}$O"),
    ("<sub></sub>A", "A"),
    ("x<sup>a\\b</sup>", "xa\\b"),
    ("x<sup>a$b</sup>", "xa\\$b"),
    ("A\ufffc0\ufffcB", "A0B"),
    ("<sub>a\u202eb</sub>A", "$_{\\text{ab}}$A"),
])
def test_item_text_scripts_like_pages(html, text):
    assert _texts(items=[_item(html, ["a"])])[0].board["items"][0]["text"] == text


def test_hidden_script_is_not_reported():
    q, lines = _texts(items=[_item("<template><sub>a_b</sub></template>z", ["a"])])
    assert q.board["items"][0]["text"] == "z"
    assert not any("kept as plain text" in t for t in lines)


def test_kept_script_is_reported_once_with_its_text():
    q, lines = _texts(items=[_item("x<sup>a_b</sup>", ["a"])])
    assert lines == ["A superscript was kept as plain text: “a_b”"]


def test_messages_and_description_use_item_text():
    item = {**_item("", ["a"]), "imageURL": "/static/fox.png", "imageDescription": "CO<sub>2</sub> $",
            "feedback": {"correct": "H<sub>2</sub>", "incorrect": "cost $5"}}
    i = _texts(items=[item])[0].board["items"][0]
    # the description was alt text: tags kept as text; messages were HTML
    assert (i["text"], i["right"], i["wrong"]) == ("CO<sub>2</sub> \\$", "H$_{2}$", "cost \\$5")


def test_texts_match_open_edx_defaults():
    assert DEFAULT_FINISH == "Good work! You have completed this drag and drop problem."
    assert NO_TEXT == "Place the items on the picture."


@pytest.mark.parametrize("finish", [f"<p>{DEFAULT_FINISH}</p>", f" {DEFAULT_FINISH} "])
def test_default_finish_in_html_is_dropped(finish):
    q, lines = _texts(feedback={"finish": finish})
    assert q.explanation_md is None


def test_finish_differing_by_case_is_kept():
    q, lines = _texts(feedback={"finish": DEFAULT_FINISH.lower()})
    assert q.explanation_md == DEFAULT_FINISH.lower()
    assert "Its finish message was added to the explanation" in lines


def test_line_levels():
    zone = {**_zone("a", 0, 0, 10, 10, title="L" * 201)}
    q, lines = _run(zones=[zone], items=[_item("A", ["a"])], feedback={"finish": "Bye"})
    assert ("changed", "Its finish message was added to the explanation") in lines
    assert ("changed", "Some labels or descriptions were longer than Mathion allows and were cut") in lines


def test_once_line_levels_and_singular_unit():
    report = Report()
    data = {"zones": [_zone("a", 0, 0, 10, 10)], "items": [_item("A", ["a"])], "targetImg": "/static/map.png",
            "displayLabels": False}
    convert_board(_node(data, weight="2"), _targets(), PICS, report, "Unit 1")
    once = {ln.text: ln.level for ln in report.lines() if not ln.where}
    assert once == {f"{SUBMIT}: 1 exercise": "changed", f"{SCORE}: 1 exercise": "changed",
                    f"{LABELS}: 1 exercise": "note", f"{WEIGHT}: 1 exercise": "note"}


def test_limits_exactly_are_not_cut():
    zone = {**_zone("a", 0, 0, 10, 10, title="L" * 200), "description": "D" * 500}
    q, lines = _run(zones=[zone], items=[_item("A", ["a"])], targetImgDescription="P" * 1000)
    assert not any("were cut" in t for _, t in lines)


def test_cut_drops_trailing_space_and_counts_plain_text():
    zone = {**_zone("a", 0, 0, 10, 10, title="<b>" + "L" * 199 + " M</b>")}
    q, lines = _run(zones=[zone], items=[_item("A", ["a"])])
    assert q.board["zones"][0]["label"] == "L" * 199
    zone = {**_zone("a", 0, 0, 10, 10, title="<b>" + "L" * 200 + "</b>")}
    q, lines = _run(zones=[zone], items=[_item("A", ["a"])])
    assert not any("were cut" in t for _, t in lines)


@pytest.mark.parametrize("item, change", [
    ({"imageURL": 5}, {}),
    ({"feedback": "x"}, {}),
    ({}, {"feedback": []}),
    ({}, {"feedback": {"start": 5}}),
    ({}, {"explanation": 5}),
])
def test_wrong_text_types_skip(item, change):
    _skipped("its data could not be read", zones=[_zone("a", 0, 0, 10, 10)], items=[{**_item("A", ["a"]), **item}],
             **change)


@pytest.mark.parametrize("value", ["", "  ", 0, 0.0, None, False])
def test_unset_item_width_is_silent(value):
    report = Report()
    data = {"zones": [_zone("a", 0, 0, 10, 10)], "items": [{**_item("A", ["a"]), "widthPercent": value}],
            "targetImg": "/static/map.png", "displayLabels": True}
    convert_board(_node(data), _targets(), PICS, report, "Unit 1")
    assert set(_once(report)) == {SUBMIT, SCORE}


@pytest.mark.parametrize("items, twins", [
    ([_item("A", ["a"]), _item("A", ["a"])], False),
    ([_item("A", ["a", "b"]), _item("A", ["b", "a"])], False),
    ([_item("A", ["a"]), _item("B", ["b"])], False),
    ([_item("A", ["a"]), _item("a", ["b"])], False),
    ([_item("A", ["a"]), _item("A", ["b"])], True),
])
def test_twins_need_equal_text_and_different_zones(items, twins):
    report = Report()
    data = {"zones": [_zone("a", 0, 0, 10, 10), _zone("b", 50, 50, 10, 10)], "items": items,
            "targetImg": "/static/map.png", "displayLabels": True}
    convert_board(_node(data), _targets(), PICS, report, "Unit 1")
    assert (TWINS in _once(report)) is twins


@pytest.mark.parametrize("one, items, line", [
    ("1", [_item("A", ["a"]), _item("B", ["b"])], False),
    ("", [_item("A", ["a"]), _item("B", ["a"])], False),
    ("1", [_item("A", ["a"]), _item("B", ["a"])], True),
])
def test_one_per_zone_line_only_when_unsolvable(one, items, line):
    report = Report()
    data = {"zones": [_zone("a", 0, 0, 10, 10), _zone("b", 50, 50, 10, 10)], "items": items,
            "targetImg": "/static/map.png", "displayLabels": True}
    convert_board(_node(data, max_items_per_zone=one), _targets(), PICS, report, "Unit 1")
    assert (ONE in _once(report)) is line


def test_default_start_in_html_is_silent():
    report = Report()
    data = {"zones": [_zone("a", 0, 0, 10, 10)], "items": [_item("A", ["a"])], "targetImg": "/static/map.png",
            "displayLabels": True, "feedback": {"start": "<p>Drag the items onto the image above.</p>"}}
    convert_board(_node(data), _targets(), PICS, report, "Unit 1")
    assert set(_once(report)) == {SUBMIT, SCORE}


def test_merge_sums_counts_and_dropped():
    inner, outer = Report(), Report()
    inner.once("k", "note", "Thing", "page|pages")
    inner.once("k", "note", "Thing", "page|pages")
    outer.once("k", "note", "Thing", "page|pages")
    inner._dropped = 2
    outer.merge(inner)
    texts = [ln.text for ln in outer.lines()]
    assert "Thing: 3 pages" in texts
    assert sum("2 more report lines" in t for t in texts) == 1


@pytest.mark.parametrize("mode, once", [
    ("assessment", {ASSESSMENT, SCORE}),
    ("standard", {SUBMIT, SCORE}),
    ("", {SUBMIT, SCORE}),
    ("Assessment", {SUBMIT, SCORE}),
])
def test_assessment_mode_has_its_own_line(mode, once):
    report = Report()
    data = {"zones": [_zone("a", 0, 0, 10, 10)], "items": [_item("A", ["a"])], "targetImg": "/static/map.png",
            "displayLabels": True}
    assert convert_board(_node(data, mode=mode), _targets(), PICS, report, "Unit 1") is not None
    assert set(_once(report)) == once
    assert all(ln.level == "changed" for ln in report.lines() if not ln.where)


# --- Task 4 review round 2


@pytest.mark.parametrize("html, text", [
    ("T<sub>\\(\\alpha\\)</sub>", "T$\\alpha$"),
    ("<sub>a_\ufffc0\ufffc</sub>", "a_0"),
    ("<sub>\ufffc1\ufffc</sub>B", "$_{1}$B"),
    ("a<sub>1</sub>b<sup>2</sup>", "a$_{1}$b$^{2}$"),
    ("\\(a<sub>1</sub>b<sup>2</sup>\\)", "$a1b2$"),
])
def test_item_script_shapes(html, text):
    assert _texts(items=[_item(html, ["a"])])[0].board["items"][0]["text"] == text


@pytest.mark.parametrize("img", ["", "https://other.site/map.png", "/static/map.png"])
def test_picture_description_type_is_checked_always(img):
    _skipped("its data could not be read", zones=[_zone("a", 0, 0, 10, 10)], items=[_item("A", ["a"])], img=img,
             targetImgDescription=5)


def test_explanation_whitespace_stays_a_space():
    q, _ = _texts(explanation="<p>A\tB\nC</p>")
    assert q.explanation_md == "A B C"


def test_finish_starting_with_the_default_is_kept():
    q, _ = _texts(feedback={"finish": DEFAULT_FINISH + " See you."})
    assert q.explanation_md == DEFAULT_FINISH + " See you."


def test_picture_description_wrong_type_skips():
    _skipped("its data could not be read", zones=[_zone("a", 0, 0, 10, 10)],
             items=[{**_item("A", ["a"]), "imageURL": "/static/fox.png", "imageDescription": 5}])


def test_description_without_picture_is_not_used():
    _skipped("an item has neither text nor a picture description", zones=[_zone("a", 0, 0, 10, 10)],
             items=[{**_item("", ["a"]), "imageDescription": "A fox"}])


@pytest.mark.parametrize("html, text", [("<sup>￼ 2</sup>", "$^{2}$"), ("x<sub>￼ ￼</sub>", "x")])
def test_placeholder_character_in_a_script_leaves_no_space(html, text):
    assert _texts(items=[_item(html, ["a"])])[0].board["items"][0]["text"] == text


@pytest.mark.parametrize("bad", ["\x00", "\ud800", "\x01"])
def test_default_finish_is_compared_after_cleaning(bad):
    q, lines = _texts(feedback={"finish": DEFAULT_FINISH + bad})
    assert q.explanation_md is None
    assert "Its finish message was added to the explanation" not in lines


@pytest.mark.parametrize("written, text", [("p<q and r", "p<q and r"), ("<b>Fox</b>", "<b>Fox</b>"),
                                           ("Fish &amp; chips", "Fish & chips"), ("A &copycat", "A &copycat"),
                                           ("A &copy cat", "A © cat"), ("&copy=1", "&copy=1"), ("&notit;", "&notit;"),
                                           ("&notin; x", "∉ x"), ("&lt;b&gt;", "<b>"), ("&#60;b", "<b"),
                                           ("a &amp;lt; b", "a &lt; b"), ("x &unknown; y", "x &unknown; y"),
                                           ("a &#" + "9" * 5000 + "; b", "a \ufffd b"), ("&#" + "0" * 5000 + "65;", "A"),
                                           ("&#x" + "f" * 5000 + ";", "\ufffd"),
                                           ("&#065; &copy=1", "A &copy=1"),
                                           ("&#" + "9" * 5000 + "; &copy=1", "\ufffd &copy=1")])
def test_item_picture_description_reads_as_open_edx_showed_it(written, text):
    # Open edX put it in an alt attribute through innerHTML: references decoded, tags kept as text
    item = {**_item("Fox", ["a"]), "imageURL": "/static/fox.png", "imageDescription": written}
    q = _convert(zones=[_zone("a", 0, 0, 10, 10)], items=[item])
    assert q.board["items"][0]["text"] == text


def test_older_background_image_field_is_an_item_picture():
    report = Report()
    item = {**_item("", ["a"]), "backgroundImage": "/static/fox.png", "imageDescription": "A fox"}
    data = {"zones": [_zone("a", 0, 0, 10, 10)], "items": [item], "targetImg": "/static/map.png", "displayLabels": True}
    q = convert_board(_node(data), _targets(), PICS, report, "Unit 1")
    assert q.board["items"][0]["text"] == "A fox"
    assert any(t.startswith("Item pictures were dropped") for t in _once(report))


LOOKS = "Start messages, item colours and item widths of drag-and-drop exercises were not imported"


@pytest.mark.parametrize("item, looks", [
    ({"size": {"width": "50%", "height": "auto"}}, True), ({"size": {"width": "auto", "height": "auto"}}, False),
    ({"widthPercent": 30}, True), ({"widthPercent": "30"}, True), ({"size": {"height": "50px"}}, False),
    ({"widthPercent": None, "size": {"width": "50px"}}, False), ({"widthPercent": "", "size": {"width": "50px"}}, False)]
    + [({"size": {"width": w}}, looks) for w, looks in [
        ("50%", True), ("120px", True), (" 7", True), ("+7", True), ("010", True), ("0x10", True), ("9" * 5000, True),
        ("0px", False), ("00", False), ("AUTO", False), ("x", False), ("w50", False), ("\u0665\u0660", False),
        (30, True), (1e21, True), (0, False), (0.5, False), (True, False), (float("inf"), False), (float("nan"), False),
        (10 ** 400, False), (2 ** 1024 - 1, False), (2 ** 1024 - 2 ** 970 - 1, True), (-(10 ** 400), False), (1e-7, True), (-1e-7, False), ("\ufeff50px", True),
        ("\u00a0\u3000 5", True), ("\x1c5", False), ("\x855", False), (1, True), (1.0, True), (1e-6, False),
        (5e-6, False), ("-5px", False), ("0x0f", True), ("0xf", True), ("\v5", True), ("\f5", True), ("\u2028 5", True),
        ([50], True), (["50px"], True), ([[50]], True), ([50, 60], True), (["5", "x"], True), ([], False), ([0.5], False),
        ([None, 5], False), (["", 5], False), ([True], False), ([{}], False)]])
def test_item_widths_count_as_open_edx_reads_them(item, looks):
    report = Report()
    data = {"zones": [_zone("a", 0, 0, 10, 10)], "items": [{**_item("A", ["a"]), **item}], "targetImg": "/static/map.png",
            "displayLabels": True}
    convert_board(_node(data), _targets(), PICS, report, "Unit 1")
    assert (LOOKS in _once(report)) is looks


FORMATTING = "Formatting, links and pictures in drag-and-drop zone labels, item texts and messages were dropped"


@pytest.mark.parametrize("item, dropped", [
    ({"displayName": "Cat <img src='/static/cat.png' alt='tabby'>"}, True), ({"displayName": "<i>Cat</i>"}, True),
    ({"feedback": {"correct": "Read <a href='/static/n.pdf'>the notes</a>"}}, True),
    ({"displayName": "H<sub>2</sub>O <p>water</p><br>"}, False), ({"feedback": {"incorrect": "<span>No</span>"}}, False),
    ({"displayName": '<span style="font-weight:bold">Cat</span>'}, True), ({"feedback": {"correct": '<p style="color:red">Yes</p>'}}, True),
    ({"displayName": '<span class="x" style="">Cat</span>'}, False), ({"displayName": '<span style=" ">Cat</span>'}, False),
    ({"displayName": 'H<sub style="color:red">2</sub>O'}, True), ({"displayName": "x<sup>2<sup>3</sup></sup>"}, True),
    ({"feedback": {"correct": "a<sub>i<sup>2</sup></sub>"}}, True), ({"displayName": "x<sup>2</sup><sub>3</sub>"}, False)])
def test_dropped_formatting_in_item_texts_is_reported(item, dropped):
    report = Report()
    data = {"zones": [_zone("a", 0, 0, 10, 10)], "items": [{**_item("Cat", ["a"]), **item}], "targetImg": "/static/map.png",
            "displayLabels": True}
    assert convert_board(_node(data), _targets(), PICS, report, "Unit 1") is not None
    assert (_once(report).get(FORMATTING) == "1 exercise") is dropped


def test_legacy_empty_zone_name_skips_the_exercise():
    _skipped("an item names a zone that does not exist", zones=[_zone("a", 0, 0, 10, 10)],
             items=[{"displayName": "A", "zone": ""}])


@pytest.mark.parametrize("img, why", [
    ("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%3E%3C%2Fsvg%3E",
     "Open edX drew it from the zones; Mathion needs a picture file"),
    ("DATA:image/png;base64,iVBORw0KGgo=", "it was stored inside the exercise, not as a course file"),
    ("https://old.example.org/asset-v1:o+c+r+type@asset+block@big.png", "“big.png” was not uploaded")])
def test_background_reasons_for_odd_addresses(img, why):
    q, lines = _run(zones=[_zone("a", 0, 0, 10, 10)], items=[_item("A", ["a"])], img=img)
    assert q.board["background"] is None
    assert ("changed", MISSING.format(why)) in lines


@pytest.mark.parametrize("written, kept", [("a\nb", "a b"), ("a\tb", "a b"), ("a\r\nb", "a b"), (" a \x01b ", "a b"),
                                           ("a \x01 b", "a b")])
def test_descriptions_turn_line_breaks_into_spaces(written, kept):
    zone = {**_zone("a", 0, 0, 10, 10), "description": written}
    item = {**_item("Fox", ["a"]), "imageURL": "/static/fox.png", "imageDescription": written}
    q = _convert(zones=[zone], items=[item], targetImgDescription=written)
    assert (q.board["zones"][0]["description"], q.board["items"][0]["text"], q.board["background"]["description"]) == (kept, kept, kept)


@pytest.mark.parametrize("item", [{"size": "auto"}, {"size": ""}, {"size": []}, {"size": 5},
                                  {"backgroundImage": False}, {"backgroundImage": 5}, {"backgroundImage": {}}])
def test_odd_older_fields_are_ignored(item):
    report = Report()
    data = {"zones": [_zone("a", 0, 0, 10, 10)], "items": [{**_item("A", ["a"]), **item}], "targetImg": "/static/map.png",
            "displayLabels": True}
    q = convert_board(_node(data), _targets(), PICS, report, "Unit 1")
    assert q is not None and q.board["items"][0]["text"] == "A"
    assert not any(t.startswith("Item pictures were dropped") for t in _once(report))


def test_picture_field_with_a_blank_older_field_stays_a_picture():
    report = Report()
    item = {**_item("A", ["a"]), "imageURL": "/static/a.png", "backgroundImage": "", "imageDescription": "An apple"}
    data = {"zones": [_zone("a", 0, 0, 10, 10)], "items": [item], "targetImg": "/static/map.png", "displayLabels": True}
    q = convert_board(_node(data), _targets(), PICS, report, "Unit 1")
    assert q.board["items"][0]["text"] == "An apple"
    assert any(t.startswith("Item pictures were dropped") for t in _once(report))


@pytest.mark.parametrize("zone_title, item, dropped", [
    ("Lake", {"feedback": {"incorrect": "No, <b>see</b> the map"}}, True),
    ("Lake", {"displayName": "<p><b>Cat</b></p>"}, True),
    ("Lake", {"displayName": "<div>x<sup>2</sup></div>"}, False),
    ("Lake", {"displayName": "<b>Cat</b>", "imageURL": "/static/c.png", "imageDescription": "A cat"}, False),
    ("Lake", {"displayName": "<b>Cat</b>", "imageURL": "/static/c.png", "imageDescription": ""}, True),
    ("x<sup>2</sup>", {}, True), ("CO<sub>2</sub>", {}, True), ("<span>Lake</span><br>", {}, False),
    ("<b>Lake</b>", {}, True), ('<span style="color:red">Lake</span>', {}, True)])
def test_dropped_formatting_names_zone_labels_too(zone_title, item, dropped):
    report = Report()
    zones = [_zone("b", 0, 0, 10, 10, title="Sea"), _zone("a", 20, 0, 10, 10, title=zone_title)]   # second label counts
    data = {"zones": zones, "items": [{**_item("Cat", ["a"]), **item}],
            "targetImg": "/static/map.png", "displayLabels": True}
    assert convert_board(_node(data), _targets(), PICS, report, "Unit 1") is not None
    lines = [(ln.level, ln.text) for ln in report.lines() if ln.where == "" and ln.text.startswith(FORMATTING)]
    assert lines == ([("changed", FORMATTING + ": 1 exercise")] if dropped else [])


@pytest.mark.parametrize("img", ["  DATA:image/SVG+xml,x", "da\tta:image/svg+xml,x", "\x01data:image/svg+xml,x",
                                 'data:image/svg+xml;producer="dndv2";utf8,x'])
def test_generated_picture_recognised_in_any_spelling(img):
    q, lines = _run(zones=[_zone("a", 0, 0, 10, 10)], items=[_item("A", ["a"])], img=img)
    assert q.board["background"] is None
    assert ("changed", MISSING.format("Open edX drew it from the zones; Mathion needs a picture file")) in lines


def test_zone_label_and_item_message_with_a_huge_numeric_reference_keep_their_rest():
    item = {**_item("A", ["a"]), "feedback": {"correct": "<p>Yes " + "&#" + "9" * 5000 + ";" + " right</p>", "incorrect": ""}}
    q = _convert(zones=[_zone("a", 0, 0, 10, 10, title="Lake " + "&#" + "9" * 5000 + ";" + " Ness")], items=[item])
    assert q.board["zones"][0]["label"] == "Lake \ufffd Ness"
    assert q.board["items"][0]["right"] == "Yes \ufffd right"


def test_finish_message_with_a_huge_numeric_reference_keeps_its_rest():
    q, _ = _texts(feedback={"finish": "<p>Done " + "&#" + "9" * 5000 + ";" + " now</p><p>Well done.</p>"})
    assert q.explanation_md == "Done \ufffd now\n\nWell done."


def _old_description(text: str) -> tuple[str, bool]:
    from mathion.olx.dnd import _alt, _cut
    cut: list[bool] = []
    return _cut(_alt(text), 1000, cut), bool(cut)


def _new_description(text: str) -> tuple[str, bool]:
    from mathion.olx.dnd import _described
    cut: list[bool] = []
    return _described(text, cut), bool(cut)


def test_background_description_word_by_word_equals_the_whole_text_cleaned():
    import random
    rng = random.Random(7)
    pieces = ["a", "bc", "word", " ", "  ", "\n", "\t", "\x1c", "\x1f", "\x85", "\xa0", "\x00", "‮", "\ud800",
              "​", "　", "\x7f", "é"]
    cases = ["", " ", "x" * 1000 + " \x7f\x01", "x" * 999 + " y", "x" * 1001, " " * 65_536 + "Map of Denmark"]
    for _ in range(3000):
        size = rng.choice([5, 50, 400, 1200])
        cases.append("".join(rng.choice(pieces) for _ in range(size)))
    for text in cases:
        assert _new_description(text) == _old_description(text)


def test_background_description_after_many_spaces_is_kept():
    assert _new_description(" " * 65_536 + "Map of Denmark") == ("Map of Denmark", False)


def test_background_description_of_one_huge_word_stays_cheap():
    import time
    import tracemalloc
    text = "ab\x7f" * 6_000_000
    tracemalloc.start()
    start = time.perf_counter()
    try:
        kept, cut = _new_description(text)
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert time.perf_counter() - start < 2
    assert peak < 1_000_000
    assert (len(kept), cut) == (1000, True)


def test_background_description_long_text_is_cut_with_its_line():
    q, lines = _run(zones=[_zone("a", 0, 0, 10, 10)], items=[_item("A", ["a"])],
                    targetImgDescription=("word " * 4_000_000))
    assert len(q.board["background"]["description"]) == 999            # cut at 1000, then the trailing space
    assert ("changed", "Some labels or descriptions were longer than Mathion allows and were cut") in lines


GRID_SVG = ('<svg xmlns="http://www.w3.org/2000/svg" width="260" height="120" data-producer="dndv2" data-cols="2" '
            'data-rows="1" data-zone_width="100" data-zone_height="80"><rect/></svg>')
DRAWN = ("The drag-and-drop exercise “Map”: Open edX drew its picture from the zones; Mathion drew it again from "
         "the zone grid as “{}”; check that it matches")
DRAWN_ONCE = "Drag-and-drop pictures were drawn again from Open edX's zone grid; check that they match"


def _grid_uri(svg=GRID_SVG):
    from urllib.parse import quote
    return "data:image/svg+xml," + quote(svg, safe="")


def _drawn(grids, attrs=None, **extra):
    data = {"zones": [_zone("a", 20, 20, 100, 80), _zone("b", 140, 20, 100, 80)],
            "items": [_item("A", ["a"]), _item("B", ["b"], 1)], "targetImg": _grid_uri(),
            "targetImgDescription": "Two boxes", "displayLabels": True, **extra}
    report = Report()
    q = convert_board(_node(data, **(attrs or {})), _targets(), PICS, report, "Unit 1", grids=grids)
    return q, report


def test_generated_picture_is_drawn_again_when_asked():
    from mathion.olx.dnd_picture import GridPictures
    grids = GridPictures(set())
    q, report = _drawn(grids)
    assert q.board["background"] == {"file": "dnd-grid-2x1-100x80.png", "description": "Two boxes"}
    assert q.board["frame"] == {"width": 260, "height": 120}
    z = q.board["zones"][1]
    assert (z["x"], z["y"]) == (round(140 * 10000 / 260), round(20 * 10000 / 120))
    assert [name for name, _ in grids.drawn] == ["dnd-grid-2x1-100x80.png"]
    lines = [(ln.level, ln.text) for ln in report.lines()]
    assert ("changed", DRAWN.format("dnd-grid-2x1-100x80.png")) in lines
    assert ("changed", DRAWN_ONCE + ": 1 exercise") in lines
    assert not any("without its background picture" in t for _, t in lines)


def test_generated_picture_without_the_planner_keeps_todays_line():
    q, report = _drawn(None)
    assert q.board["background"] is None
    assert ("changed", MISSING.format("Open edX drew it from the zones; Mathion needs a picture file")) in \
        [(ln.level, ln.text) for ln in report.lines()]


def test_unreadable_generated_picture_keeps_todays_line():
    from mathion.olx.dnd_picture import GridPictures
    grids = GridPictures(set())
    q, report = _drawn(grids, targetImg=_grid_uri(GRID_SVG.replace('data-cols="2"', 'data-cols="x"')))
    assert q.board["background"] is None and grids.drawn == []
    assert ("changed", MISSING.format("Open edX drew it from the zones; Mathion needs a picture file")) in \
        [(ln.level, ln.text) for ln in report.lines()]


def test_generated_picture_over_the_budget_falls_back_to_the_zones():
    from mathion.olx.dnd_picture import MAX_PICTURES, Grid, GridPictures
    grids = GridPictures(set())
    for n in range(1, MAX_PICTURES + 1):
        grids.decide(Grid(n, 9, 10, 10))
        grids.commit(Grid(n, 9, 10, 10))
    q, report = _drawn(grids)
    assert q.board["background"] is None
    assert q.board["frame"] == {"width": 240, "height": 100}            # the zones' extent, as today
    assert len(grids.drawn) == MAX_PICTURES
    assert ("changed", MISSING.format("too many pictures to draw; Mathion needs a picture file")) in \
        [(ln.level, ln.text) for ln in report.lines()]


def test_skipped_exercise_draws_nothing(monkeypatch):
    import mathion.olx.dnd as dnd_mod
    from mathion.dnd.board import BoardError
    from mathion.olx.dnd_picture import GridPictures

    def fail(board):
        raise BoardError("no")
    grids = GridPictures(set())
    monkeypatch.setattr(dnd_mod, "check_board", fail)
    q, _ = _drawn(grids)
    assert q is None and grids.drawn == [] and grids.committed == {}
    monkeypatch.undo()
    q, _ = _drawn(grids)
    assert q.board["background"]["file"] == "dnd-grid-2x1-100x80.png"     # the next kept one gets the base name


def test_same_grid_twice_shares_one_file():
    from mathion.olx.dnd_picture import GridPictures
    grids = GridPictures(set())
    first, _ = _drawn(grids)
    second, report = _drawn(grids, attrs={"display_name": "Map 2"})
    assert first.board["background"]["file"] == second.board["background"]["file"] == "dnd-grid-2x1-100x80.png"
    assert len(grids.drawn) == 1
    assert ("changed", DRAWN.format("dnd-grid-2x1-100x80.png").replace("“Map”", "“Map 2”")) in \
        [(ln.level, ln.text) for ln in report.lines()]
