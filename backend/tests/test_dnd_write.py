from copy import deepcopy

import pytest
from pydantic import TypeAdapter, ValidationError

from mathion.dnd.board import ZONE_GONE, BoardError, new_board
from mathion.dnd.write import BoardWrite, OutOfDate, Stale, apply_write, published_problem

_WRITE = TypeAdapter(BoardWrite)


def _zone(n: int, **over) -> dict:
    return {"key": f"z{n:08d}", "label": "", "description": "", "x": 0, "y": 0, "w": 1000, "h": 1000, **over}


def _item(n: int, zones: list[str], **over) -> dict:
    return {"key": f"i{n:08d}", "text": f"item {n}", "zones": zones, "right": "", "wrong": "", **over}


Z1, Z2, Z3 = "z00000001", "z00000002", "z00000003"


def _board(**over) -> dict:
    board = new_board()
    board["background"] = {"file": "map.png", "description": ""}
    board["zones"] = [_zone(1), _zone(2)]
    board["items"] = [_item(1, [Z1]), _item(2, [Z1, Z2]), _item(3, [])]
    board.update(over)
    return board


def _apply(stored: dict, write: dict):
    return apply_write(stored, _WRITE.validate_python(write))


def _with_html(board: dict) -> dict:
    out = {**board, "items": [{**i, "text_html": "<b>x</b>", "right_html": "", "wrong_html": ""}
                              for i in board["items"]]}
    return out


# ---- same part, stale part ----

def test_same_part_is_noop():
    stored = _with_html(_board())
    item = _item(2, [Z1, Z2])
    assert _apply(stored, {"part": "item", "before": _item(2, [Z1]), "value": item}) is None
    zones = [_zone(1, x=236.4), _zone(2)]
    stored = _board(zones=[_zone(1, x=236), _zone(2)])
    assert _apply(stored, {"part": "zones", "before": [], "value": zones}) is None


def test_stale_part_refused():
    stored = _board(items=[_item(1, [Z1], text="newer")])
    with pytest.raises(Stale):
        _apply(stored, {"part": "item", "before": _item(1, [Z1], text="old"),
                        "value": _item(1, [Z1], text="mine")})


def test_item_update_kept_in_place():
    stored = _with_html(_board())
    out = _apply(stored, {"part": "item", "before": _item(2, [Z1, Z2]), "value": _item(2, [], text="now")})
    assert [i["key"] for i in out["items"]] == ["i00000001", "i00000002", "i00000003"]
    assert out["items"][1] == _item(2, [], text="now")
    assert all("text_html" not in i for i in out["items"])


def test_item_deleted_elsewhere_is_stale():
    with pytest.raises(Stale):
        _apply(_board(items=[_item(1, [Z1])]),
               {"part": "item", "before": _item(2, []), "value": _item(2, [], text="mine")})


def test_new_item_and_retry():
    stored = _board()
    write = {"part": "item", "before": None, "value": _item(9, [Z2])}
    out = _apply(stored, write)
    assert out["items"][-1] == _item(9, [Z2])
    assert len(out["items"]) == 4
    assert _apply(out, write) is None


def test_new_item_key_taken_is_stale():
    with pytest.raises(Stale):
        _apply(_board(), {"part": "item", "before": None, "value": _item(1, [Z2])})


def test_item_naming_deleted_zone():
    with pytest.raises(BoardError, match=ZONE_GONE):
        _apply(_board(), {"part": "item", "before": None, "value": _item(9, [Z3])})
    with pytest.raises(BoardError, match=ZONE_GONE):
        _apply(_board(), {"part": "item", "before": _item(3, []), "value": _item(3, [Z3])})


def test_item_before_must_be_same_key():
    with pytest.raises(ValidationError):
        _WRITE.validate_python({"part": "item", "before": _item(1, []), "value": _item(2, [])})


def test_item_write_refuses_html_fields():
    with pytest.raises(ValidationError):
        _WRITE.validate_python({"part": "item", "before": None, "value": {**_item(9, []), "text_html": "x"}})


# ---- zones ----

def test_zones_whole_list_compare():
    stored = _board(zones=[_zone(1), _zone(2), _zone(3)])
    with pytest.raises(Stale):
        _apply(stored, {"part": "zones", "before": [_zone(1), _zone(2)], "value": [_zone(1, x=50), _zone(2)]})
    out = _apply(stored, {"part": "zones", "before": [_zone(1), _zone(2), _zone(3)],
                          "value": [_zone(4), _zone(2, label="b"), _zone(1, x=50)]})
    assert [z["key"] for z in out["zones"]] == [Z1, Z2, Z3, "z00000004"]
    assert out["zones"][0]["x"] == 50 and out["zones"][1]["label"] == "b" and out["zones"][2] == _zone(3)


def test_zones_changed_elsewhere_is_stale():
    stored = _board(zones=[_zone(1), _zone(2, x=500)])
    with pytest.raises(Stale):
        _apply(stored, {"part": "zones", "before": [_zone(1), _zone(2)], "value": [_zone(1, x=50), _zone(2)]})
    stored = _board(zones=[_zone(2), _zone(1)])
    with pytest.raises(Stale):
        _apply(stored, {"part": "zones", "before": [_zone(1), _zone(2)], "value": [_zone(1, x=50)]})


def test_zones_unlisted_stay_and_items_keep_zones():
    stored = _board()
    out = _apply(stored, {"part": "zones", "before": [_zone(1), _zone(2)], "value": [_zone(2, y=700)]})
    assert out["zones"] == [_zone(1), _zone(2, y=700)]
    assert out["items"] == stored["items"]


def test_zones_retry_after_success_is_noop():
    stored = _board()
    write = {"part": "zones", "before": [_zone(1), _zone(2)], "value": [_zone(1, x=300), _zone(5)]}
    out = _apply(stored, write)
    assert _apply(out, write) is None


def test_zones_key_twice_refused():
    with pytest.raises(BoardError):
        _apply(_board(), {"part": "zones", "before": [_zone(1), _zone(2)], "value": [_zone(5), _zone(5, x=9)]})
    with pytest.raises(BoardError):
        _apply(_board(), {"part": "zones", "before": [_zone(1), _zone(2)], "value": [_zone(1, x=5), _zone(1, x=9)]})


def test_zones_too_many_refused():
    stored = _board(zones=[_zone(n) for n in range(1, 31)], items=[])
    with pytest.raises(BoardError):
        _apply(stored, {"part": "zones", "before": stored["zones"], "value": [_zone(31)]})


def test_geometry_nan_refused():
    with pytest.raises(BoardError):
        _apply(_board(), {"part": "zones", "before": [_zone(1), _zone(2)], "value": [_zone(1, x=float("nan"))]})
    for bad in (float("inf"), float("-inf")):
        with pytest.raises(BoardError):
            _apply(_board(), {"part": "zones", "before": [_zone(1), _zone(2)], "value": [_zone(1, x=bad)]})
    out = _apply(_board(), {"part": "zones", "before": [_zone(1), _zone(2)], "value": [_zone(1, w=1e308)]})
    assert out["zones"][0]["w"] == 10000
    out = _apply(_board(), {"part": "zones", "before": [_zone(1), _zone(2)],
                            "value": [_zone(1, x=-5, y=-1e308, w=-3)]})
    assert [out["zones"][0][k] for k in "xyw"] == [0, 0, 100]


def test_stale_before_compared_after_normalising():
    stored = _board(zones=[_zone(1, x=236), _zone(2)])
    out = _apply(stored, {"part": "zones", "before": [_zone(1, x=236.4), _zone(2)], "value": [_zone(2, x=1)]})
    assert out["zones"][1]["x"] == 1


# ---- deletes ----

def test_delete_zone_strips_key_and_checks_decoys():
    stored = _board()
    with pytest.raises(Stale):
        _apply(stored, {"part": "delete_zone", "key": Z1, "before": _zone(1), "decoys": []})
    out = _apply(stored, {"part": "delete_zone", "key": Z1, "before": _zone(1), "decoys": ["i00000001"]})
    assert [z["key"] for z in out["zones"]] == [Z2]
    assert [i["zones"] for i in out["items"]] == [[], [Z2], []]
    assert _apply(out, {"part": "delete_zone", "key": Z1, "before": _zone(1), "decoys": ["i00000001"]}) is None


def test_delete_zone_extra_decoy_is_stale():
    with pytest.raises(Stale):
        _apply(_board(), {"part": "delete_zone", "key": Z1, "before": _zone(1), "decoys": ["i00000001", "i00000003"]})


def test_delete_zone_before_normalised():
    stored = _board(zones=[_zone(1, x=236), _zone(2)])
    out = _apply(stored, {"part": "delete_zone", "key": Z1, "before": _zone(1, x=236.4), "decoys": ["i00000001"]})
    assert [z["key"] for z in out["zones"]] == [Z2]


def test_delete_zone_changed_zone_is_stale():
    with pytest.raises(Stale):
        _apply(_board(), {"part": "delete_zone", "key": Z2, "before": _zone(2, label="old"), "decoys": []})


def test_delete_zone_before_must_be_same_key():
    with pytest.raises(ValidationError):
        _WRITE.validate_python({"part": "delete_zone", "key": Z2, "before": _zone(1), "decoys": []})


def test_delete_item():
    stored = _with_html(_board())
    out = _apply(stored, {"part": "delete_item", "key": "i00000002", "before": _item(2, [Z1, Z2])})
    assert [i["key"] for i in out["items"]] == ["i00000001", "i00000003"]
    with pytest.raises(Stale):
        _apply(stored, {"part": "delete_item", "key": "i00000002", "before": _item(2, [Z1])})


def test_delete_item_before_must_be_same_key():
    with pytest.raises(ValidationError):
        _WRITE.validate_python({"part": "delete_item", "key": "i00000001", "before": _item(2, [])})


def test_delete_item_gone_is_noop():
    stored = _board()
    assert _apply(stored, {"part": "delete_item", "key": "i00000009", "before": _item(9, [])}) is None


# ---- background, settings ----

def test_background_set_and_stale():
    pic = {"file": "map.png", "description": "a map"}
    out = _apply(_board(background=None), {"part": "background", "before": None, "value": pic})
    assert out["background"] == pic
    assert _apply(out, {"part": "background", "before": None, "value": pic}) is None
    with pytest.raises(Stale):
        _apply(out, {"part": "background", "before": None, "value": {"file": "other.png"}})


def test_background_value_none_allowed_in_pure_layer():
    stored = _board(background={"file": "map.png", "description": ""})
    out = _apply(stored, REMOVE(stored))
    assert out["background"] is None


def test_background_bad_name_refused():
    with pytest.raises(ValidationError):
        _WRITE.validate_python({"part": "background", "before": None, "value": {"file": "../x.png"}})


def test_settings():
    before = {"one_per_zone": False, "show_labels": True, "show_borders": True}
    value = {"one_per_zone": True, "show_labels": False, "show_borders": True}
    out = _apply(_board(), {"part": "settings", "before": before, "value": value})
    assert {k: out[k] for k in value} == value
    assert _apply(out, {"part": "settings", "before": before, "value": value}) is None
    with pytest.raises(Stale):
        _apply(out, {"part": "settings", "before": before, "value": {**value, "show_borders": False}})


def test_frame_kept_and_never_compared():
    stored = _board(frame={"width": 424, "height": 445})
    out = _apply(stored, {"part": "item", "before": None, "value": _item(9, [])})
    assert out["frame"] == {"width": 424, "height": 445}


def test_unknown_part_refused():
    with pytest.raises(ValidationError):
        _WRITE.validate_python({"part": "frame", "value": {"width": 1, "height": 1}})


# ---- published blocks ----

def test_published_problem():
    old = _board(background={"file": "map.png", "description": ""})
    changes = [
        {**old, "zones": old["zones"] + [_zone(3)]},
        {**old, "items": old["items"][:2]},
        {**old, "items": [old["items"][1], old["items"][0], old["items"][2]]},
        {**old, "zones": [old["zones"][1], old["zones"][0]]},
        {**old, "one_per_zone": True},
        {**old, "background": None},
    ]
    for new in changes:
        assert isinstance(published_problem(old, new), str)
    assert published_problem(old, changes[0]) == "Zones can be added, deleted or reordered only in a draft block."
    assert published_problem(old, changes[1]) == "Items can be added, deleted or reordered only in a draft block."
    assert published_problem(old, changes[4]) == "Items per zone can be changed only in a draft block."
    assert published_problem(old, changes[5]) == (
        "The picture of a published question cannot be removed, only replaced.")
    allowed = [
        {**old, "zones": [_zone(1, label="a", x=500), _zone(2)]},
        {**old, "items": [_item(1, [Z2], text="t"), _item(2, []), _item(3, [Z1])]},
        {**old, "show_labels": False, "show_borders": False},
        {**old, "background": {"file": "new.png", "description": "d"}},
        old,
    ]
    for new in allowed:
        assert published_problem(old, new) is None


# ---- the picture comes first ----

def SEEN(b):
    return {"zones": b["zones"], "items": [{"key": i["key"], "zones": i["zones"]} for i in b["items"]]}


def REMOVE(b, **over):
    return deepcopy({"part": "background", "before": b["background"], "value": None, **SEEN(b), **over})


def _moved(b):
    return [{**b["zones"][0], "x": 50}, b["zones"][1]]


def test_removal_clears_zones_items_and_frame():
    b = _board(frame={"width": 1000, "height": 150})
    out = _apply(b, REMOVE(b))
    assert out["background"] is None and out["zones"] == []
    assert [i["zones"] for i in out["items"]] == [[], [], []]
    assert [i["text"] for i in out["items"]] == ["item 1", "item 2", "item 3"]
    assert out["frame"] == {"width": 800, "height": 600}


def test_removal_stale_when_a_zone_description_changed():
    b = _board()
    w = REMOVE(b)
    b["zones"][1] = {**b["zones"][1], "description": "new"}
    with pytest.raises(Stale):
        _apply(b, w)


def test_removal_stale_when_an_item_zone_changed():
    b = _board()
    w = REMOVE(b)
    b["items"][2] = {**b["items"][2], "zones": [Z2]}
    with pytest.raises(Stale):
        _apply(b, w)


def test_removal_from_an_old_page_with_zones_is_out_of_date():
    b = _board()
    with pytest.raises(OutOfDate):
        _apply(b, {"part": "background", "before": b["background"], "value": None})


def test_old_page_removal_of_a_replaced_picture_is_out_of_date():
    b = _board()
    with pytest.raises(OutOfDate):
        _apply(b, {"part": "background", "before": {"file": "old.png", "description": ""}, "value": None})


def test_new_zone_without_picture_is_stale():
    b = _board(background=None)
    with pytest.raises(Stale):
        _apply(b, {"part": "zones", "before": b["zones"], "value": [*b["zones"], _zone(3)]})


def test_new_item_without_picture_is_stale():
    b = _board(background=None)
    with pytest.raises(Stale):
        _apply(b, {"part": "item", "before": None, "value": _item(9, [])})


def test_zone_write_on_another_picture_is_stale():
    b = _board()
    with pytest.raises(Stale):
        _apply(b, {"part": "zones", "before": b["zones"], "value": _moved(b), "picture": {"file": "old.png"}})


def test_zone_write_naming_no_picture_on_a_new_picture_is_stale():
    b = _board()
    with pytest.raises(Stale):
        _apply(b, {"part": "zones", "before": b["zones"], "value": _moved(b), "picture": {"file": None}})


def test_zone_write_naming_its_picture_is_taken():
    b = _board()
    w = {"part": "zones", "before": b["zones"], "value": _moved(b), "picture": {"file": "map.png"}}
    assert _apply(b, w)["zones"][0]["x"] == 50


def test_zone_retry_after_success_is_noop_even_on_a_new_picture():
    b = _board()
    saved = _apply(b, {"part": "zones", "before": b["zones"], "value": _moved(b)})
    saved["background"] = {"file": "plan.png", "description": ""}
    w = {"part": "zones", "before": b["zones"], "value": _moved(b), "picture": {"file": "map.png"}}
    assert _apply(saved, w) is None


def test_published_removal_names_the_picture():
    old = _board()
    new = _apply(old, REMOVE(old))
    assert published_problem(old, new) == "The picture of a published question cannot be removed, only replaced."


def test_removal_lists_are_capped():
    b = _board()
    _WRITE.validate_python(REMOVE(b, zones=[_zone(n) for n in range(1, 31)]))
    with pytest.raises(ValidationError):
        _WRITE.validate_python(REMOVE(b, zones=[_zone(n) for n in range(1, 32)]))


# (guard) these pass today and must keep passing:

def test_removal_from_an_old_page_without_zones_works():
    b = _board(zones=[], items=[])
    assert _apply(b, {"part": "background", "before": b["background"], "value": None})["background"] is None


def test_removal_of_a_gone_picture_is_noop():
    b = _board(background=None)
    assert _apply(b, {"part": "background", "before": {"file": "map.png", "description": ""}, "value": None}) is None


def test_existing_zone_moves_without_picture():
    b = _board(background=None)
    assert _apply(b, {"part": "zones", "before": b["zones"], "value": _moved(b)})["zones"][0]["x"] == 50


def test_item_edit_without_picture_works():
    b = _board(background=None)
    it = {**b["items"][0], "text": "renamed"}
    assert _apply(b, {"part": "item", "before": b["items"][0], "value": it})["items"][0]["text"] == "renamed"


def test_zone_write_without_picture_field_is_taken():
    b = _board()
    assert _apply(b, {"part": "zones", "before": b["zones"], "value": _moved(b)})["zones"][0]["x"] == 50


def test_removal_item_list_is_capped_and_keys_checked():
    b = _board()
    with pytest.raises(ValidationError):
        _WRITE.validate_python(REMOVE(b, items=[{"key": f"i{n:08d}", "zones": []} for n in range(41)]))
    with pytest.raises(ValidationError):
        _WRITE.validate_python(REMOVE(b, items=[{"key": "x" * 500, "zones": []}]))
    with pytest.raises(ValidationError):
        _WRITE.validate_python({"part": "zones", "before": [], "value": [], "picture": {"file": "../x.png"}})


def test_removal_names_zones_and_items_together():
    b = _board()
    w = REMOVE(b)
    del w["items"]
    with pytest.raises(ValidationError):
        _WRITE.validate_python(w)
    with pytest.raises(ValidationError):
        _WRITE.validate_python({"part": "background", "before": b["background"], "value": None, "zones": None})


def test_removal_item_zones_are_checked():
    b = _board()
    with pytest.raises(ValidationError):
        _WRITE.validate_python(REMOVE(b, items=[{"key": "i00000001", "zones": ["bad"]}]))
    with pytest.raises(ValidationError):
        _WRITE.validate_python(REMOVE(b, items=[{"key": "i00000001", "zones": [f"z{n:08d}" for n in range(31)]}]))


def test_new_shape_removal_with_a_stale_before_is_stale():
    b = _board()
    with pytest.raises(Stale):
        _apply(b, REMOVE(b, before={"file": "old.png", "description": ""}))


def test_zone_write_with_a_null_picture_is_refused():
    with pytest.raises(ValidationError):
        _WRITE.validate_python({"part": "zones", "before": [], "value": [], "picture": None})
