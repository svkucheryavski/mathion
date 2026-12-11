import copy

import pytest

from mathion.dnd.board import (
    BoardError, IMAGE_EXTENSIONS, MAX_ITEMS, MAX_ZONES, check_board, frame_of, new_board, normalise_zone,
    real_items, render_board, without_html,
)


def _zone(n: int, **over) -> dict:
    return {"key": f"z{n:08d}", "label": "", "description": "", "x": 0, "y": 0, "w": 1000, "h": 1000, **over}


def _item(n: int, zones: list[str], **over) -> dict:
    return {"key": f"i{n:08d}", "text": f"item {n}", "zones": zones, "right": "", "wrong": "", **over}


def _board(zones=None, items=None, **over) -> dict:
    board = new_board()
    board["zones"] = zones if zones is not None else [_zone(1), _zone(2)]
    board["items"] = items if items is not None else [_item(1, ["z00000001"]), _item(2, [])]
    board.update(over)
    return board


def test_new_board():
    assert new_board() == {
        "frame": {"width": 800, "height": 600}, "background": None, "zones": [], "items": [],
        "one_per_zone": False, "show_labels": True, "show_borders": True,
    }
    assert MAX_ZONES == 30 and MAX_ITEMS == 40
    assert IMAGE_EXTENSIONS == {"png", "jpg", "jpeg", "gif"}


def test_new_board_is_a_fresh_copy():
    board = new_board()
    board["frame"]["width"] = 1
    assert new_board()["frame"]["width"] == 800


def test_normalise_zone_rounds_and_clamps():
    z = normalise_zone(_zone(1, x=9950.6, y=-3, w=400, h=50))
    assert (z["x"], z["y"], z["w"], z["h"]) == (9900, 0, 100, 100)
    z = normalise_zone(_zone(1, x=236.4, y=0, w=3420.5, h=2247))
    assert (z["x"], z["w"]) == (236, 3420)
    z = normalise_zone(_zone(1, x=5000, y=9000, w=9000, h=9000))
    assert (z["w"], z["h"]) == (5000, 1000)
    z = normalise_zone(_zone(1, x=1e308, y=-1e308, w=1e308, h=-5))
    assert (z["x"], z["y"], z["w"], z["h"]) == (9900, 0, 100, 100)
    assert all(type(z[k]) is int for k in "xywh")


def test_normalise_zone_keeps_other_fields_and_input():
    zone = _zone(1, label="A", x=1.4)
    z = normalise_zone(zone)
    assert z["label"] == "A" and z["key"] == "z00000001"
    assert zone["x"] == 1.4


def test_normalise_zone_refuses_nan_and_infinity():
    for bad in (float("nan"), float("inf"), float("-inf"), "12", True, None):
        with pytest.raises(BoardError):
            normalise_zone(_zone(1, x=bad))


def test_check_board_returns_normalised_copy():
    board = _board(zones=[_zone(1, x=236.4)], items=[_item(1, ["z00000001"])])
    out = check_board(board)
    assert out["zones"][0]["x"] == 236
    assert board["zones"][0]["x"] == 236.4
    assert out["items"][0]["text"] == "item 1"


def test_check_board_fills_optional_texts():
    zone = {"key": "z00000001", "x": 0, "y": 0, "w": 100, "h": 100}
    item = {"key": "i00000001", "text": "a", "zones": ["z00000001"]}
    out = check_board(_board(zones=[zone], items=[item]))
    assert out["zones"][0]["label"] == "" and out["zones"][0]["description"] == ""
    assert out["items"][0]["right"] == "" and out["items"][0]["wrong"] == ""


def test_check_board_limits():
    with pytest.raises(BoardError):
        check_board(_board(zones=[_zone(n) for n in range(31)], items=[]))
    check_board(_board(zones=[_zone(n) for n in range(30)], items=[]))
    with pytest.raises(BoardError):
        check_board(_board(items=[_item(n, []) for n in range(41)]))
    check_board(_board(items=[_item(n, []) for n in range(40)]))
    for text in ("   ", "", "x" * 501):
        with pytest.raises(BoardError):
            check_board(_board(items=[_item(1, [], text=text)]))
    check_board(_board(items=[_item(1, [], text="x" * 500)]))
    with pytest.raises(BoardError):
        check_board(_board(items=[_item(1, [], right="x" * 1001)]))
    with pytest.raises(BoardError):
        check_board(_board(items=[_item(1, [], wrong="x" * 1001)]))
    check_board(_board(items=[_item(1, [], right="x" * 1000, wrong="x" * 1000)]))
    with pytest.raises(BoardError):
        check_board(_board(zones=[_zone(1, label="x" * 201)], items=[]))
    with pytest.raises(BoardError):
        check_board(_board(zones=[_zone(1, description="x" * 501)], items=[]))
    check_board(_board(zones=[_zone(1, label="x" * 200, description="x" * 500)], items=[]))
    with pytest.raises(BoardError):
        check_board(_board(background={"file": "a.png", "description": "x" * 1001}))
    check_board(_board(background={"file": "a.png", "description": "x" * 1000}))


def test_check_board_keys():
    with pytest.raises(BoardError):
        check_board(_board(zones=[_zone(1, key="zABCDEFGH")], items=[]))
    with pytest.raises(BoardError):
        check_board(_board(items=[_item(1, [], key="z00000009")]))
    with pytest.raises(BoardError):
        check_board(_board(zones=[_zone(1), _zone(1)], items=[]))
    with pytest.raises(BoardError):
        check_board(_board(items=[_item(1, []), _item(1, [])]))
    with pytest.raises(BoardError, match="^zone no longer exists$"):
        check_board(_board(items=[_item(1, ["z00000009"])]))
    with pytest.raises(BoardError):
        check_board(_board(items=[_item(1, ["z00000001", "z00000001"])]))
    with pytest.raises(BoardError):
        check_board(_board(zones=[{k: v for k, v in _zone(1).items() if k != "key"}], items=[]))


def test_check_board_shape():
    for bad in (
        {"frame": {"width": 0, "height": 5}},
        {"frame": {"width": 5.5, "height": 5}},
        {"frame": {"width": True, "height": 5}},
        {"one_per_zone": 1},
        {"show_labels": "yes"},
        {"background": {"file": "", "description": ""}},
        {"background": {"description": "x"}},
        {"extra": 1},
    ):
        with pytest.raises(BoardError):
            check_board(_board(**bad))
    out = check_board(_board(background={"file": "a.png"}))
    assert out["background"] == {"file": "a.png", "description": ""}
    with pytest.raises(BoardError):
        check_board(_board(items=[_item(1, [], colour="red")]))
    with pytest.raises(BoardError):
        check_board([])


def test_render_board_sets_html():
    board = _board(items=[_item(1, ["z00000001"], text="CH$_3$OH", right="Yes `x`")])
    out = render_board(board)
    item = out["items"][0]
    assert "<math" in item["text_html"]
    assert "<code>" in item["right_html"]
    assert item["wrong_html"] == ""
    assert "text_html" not in board["items"][0]


def test_without_html_drops_html_only():
    rendered = render_board(_board())
    out = without_html(rendered)
    assert out == _board()
    assert "text_html" in rendered["items"][0]


def test_real_items_skips_decoys():
    board = _board()
    assert [i["key"] for i in real_items(board)] == ["i00000001"]


def test_frame_of():
    fallback = {"width": 800, "height": 600}
    assert frame_of((424, 445), fallback) == {"width": 424, "height": 445}
    out = frame_of(None, fallback)
    assert out == fallback and out is not fallback


def test_check_board_does_not_share_nested_objects():
    board = _board()
    out = check_board(board)
    out["items"][0]["zones"].append("z00000002")
    assert board["items"][0]["zones"] == ["z00000001"]
    assert copy.deepcopy(board) == board


def test_huge_and_nested_geometry_is_board_error():
    out = check_board(_board(zones=[_zone(1, x=10**400, w=-10**400)], items=[]))
    assert (out["zones"][0]["x"], out["zones"][0]["w"]) == (9900, 100)
    deep: object = 1
    for _ in range(900):
        deep = [deep]
    for bad in (deep, [1], {"a": 1}):
        with pytest.raises(BoardError):
            check_board(_board(zones=[_zone(1, x=bad)], items=[]))
    with pytest.raises(BoardError):
        normalise_zone(_zone(1, x=deep))


def test_rounds_not_truncates():
    assert normalise_zone(_zone(1, x=236.6))["x"] == 237


def test_other_clamp_sides():
    z = normalise_zone(_zone(1, x=-3, y=9950, w=5, h=100))
    assert (z["x"], z["y"], z["w"]) == (0, 9900, 100)


def test_nul_refused_in_every_text():
    for over in (
        {"items": [_item(1, [], text="a\x00b")]},
        {"items": [_item(1, [], right="a\x00")]},
        {"items": [_item(1, [], wrong="a\x00")]},
        {"zones": [_zone(1, label="a\x00")], "items": []},
        {"zones": [_zone(1, description="a\x00")], "items": []},
        {"background": {"file": "a\x00.png", "description": ""}},
        {"background": {"file": "a.png", "description": "\x00"}},
    ):
        with pytest.raises(BoardError):
            check_board(_board(**over))


def test_background_file_must_stay_in_its_folder():
    for name in ("../a.png", "a/b.png", "a\\b.png", ".", "..", "x" * 256):
        with pytest.raises(BoardError):
            check_board(_board(background={"file": name, "description": ""}))
    check_board(_board(background={"file": "x" * 251 + ".png", "description": ""}))
    check_board(_board(background={"file": "My Picture.PNG", "description": ""}))


def test_frame_upper_bound():
    with pytest.raises(BoardError):
        check_board(_board(frame={"width": 2**31, "height": 1}))
    with pytest.raises(BoardError):
        check_board(_board(frame={"width": 1, "height": 0}))
    check_board(_board(frame={"width": 2**31 - 1, "height": 1}))


def test_invisible_text_is_blank():
    for text in ("\u200b", "\u200b \u2060", "\ufeff", "\x01", "\x7f", "\x1b "):
        with pytest.raises(BoardError):
            check_board(_board(items=[_item(1, [], text=text)]))
    check_board(_board(items=[_item(1, [], text="a\u200b")]))


def test_key_shapes():
    for key in ("z0000001", "z000000001", "z00000001\n"):
        with pytest.raises(BoardError):
            check_board(_board(zones=[_zone(1, key=key)], items=[]))
    with pytest.raises(BoardError):
        check_board(_board(items=[_item(1, [], key="i000000001")]))
    from mathion.dnd.board import ITEM_KEY, ZONE_KEY
    assert not ZONE_KEY.fullmatch("z00000001\n") and ZONE_KEY.fullmatch("z00000001")
    assert not ITEM_KEY.fullmatch("i00000001\n") and ITEM_KEY.fullmatch("i00000001")


def test_item_zones_must_be_zone_keys():
    with pytest.raises(BoardError, match="^zone no longer exists$"):
        check_board(_board(items=[_item(1, ["i00000002"]), _item(2, [])]))
    for bad in ([5], [{}], "z00000001"):
        with pytest.raises(BoardError):
            check_board(_board(items=[_item(1, bad)]))


def test_stored_board_with_html_checks_back_to_plain():
    board = _board()
    assert check_board(render_board(board)) == check_board(board)
    assert "text_html" not in check_board(render_board(board))["items"][0]


def test_required_top_level_fields():
    for key in ("background", "frame", "zones", "items", "one_per_zone", "show_labels", "show_borders"):
        board = _board()
        del board[key]
        with pytest.raises(BoardError):
            check_board(board)
    with pytest.raises(BoardError):
        check_board(_board(show_borders=1))


def test_more_edges():
    for bad in ("12", True):
        with pytest.raises(BoardError):
            check_board(_board(zones=[_zone(1, x=bad)], items=[]))
    for frame in ({"width": 1, "height": 2**31}, {"width": 1, "height": 5.5}):
        with pytest.raises(BoardError):
            check_board(_board(frame=frame))
    with pytest.raises(BoardError):
        check_board(_board(zones=[_zone(1, key="az00000001")], items=[]))
    for key in ("ai00000001", "i0000001"):
        with pytest.raises(BoardError):
            check_board(_board(items=[_item(1, [], key=key)]))
    check_board(_board(background={"file": ".hidden.png", "description": ""}))
