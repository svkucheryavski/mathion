"""Open edX drag-and-drop-v2 components converted to drag-and-drop questions."""
import json
import xml.etree.ElementTree as ET

import pytest

from mathion.dnd.board import ITEM_KEY, MAX_ITEMS, MAX_ZONES, ZONE_KEY, check_board, new_key
from mathion.image_size import Picture
from mathion.olx.dnd import convert_board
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
    return q, [(ln.level, ln.text) for ln in report.lines()]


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


def test_zone_texts_are_plain():
    zone = {**_zone("a", 40, 20, 100, 50, title="<b>Lake</b> one"), "description": "<p>Deep &amp; cold</p>"}
    z = _convert(zones=[zone], items=[_item("<i>A</i>", ["a"])]).board["zones"][0]
    assert (z["label"], z["description"]) == ("Lake one", "Deep & cold")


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


def test_picture_description_is_plain():
    q = _convert(zones=[], items=[], targetImgDescription="<p>A <b>map</b></p>")
    assert q.board["background"]["description"] == "A map"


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


def test_board_refusal_skips_with_its_reason():
    q, lines = _run(zones=[_zone("a", 0, 0, 10, 10)], items=[_item("", ["a"])])
    assert q is None
    assert lines == [("skipped", SKIP.format("it could not be converted (items.0.text: String should have at least 1 character)"))]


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
    assert [ln.text for ln in report.lines()] == [MISSING.format(f"“{path}” was not uploaded")]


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
    assert [ln.text for ln in report.lines()] == [MISSING.format("“map.png” could not be read as a picture")]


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
    assert [ln.text for ln in report.lines()] == ([EDGE] if line else [])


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
