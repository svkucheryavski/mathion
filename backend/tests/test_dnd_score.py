import json

from mathion.dnd.board import check_board, new_board, render_board
from mathion.dnd.score import (
    answer_key, one_per_zone_solvable, publish_problem, score_board, student_board,
)

Z = [f"z{n:08d}" for n in range(1, 5)]
I = [f"i{n:08d}" for n in range(1, 6)]


def _board(one_per_zone: bool = False, items=None, zones=None, background=True) -> dict:
    board = new_board()
    board["background"] = {"file": "pic.png", "description": "A cell"} if background else None
    board["zones"] = zones if zones is not None else [
        {"key": k, "label": f"L{n}", "description": f"D{n}", "x": 0, "y": 0, "w": 1000, "h": 1000}
        for n, k in enumerate(Z, 1)
    ]
    board["items"] = items if items is not None else [
        {"key": I[n], "text": f"item {n}", "zones": [Z[n]], "right": f"yes {n}", "wrong": f"no {n}"}
        for n in range(4)
    ] + [{"key": I[4], "text": "decoy", "zones": [], "right": "", "wrong": "never"}]
    board["one_per_zone"] = one_per_zone
    return render_board(check_board(board))


def _right() -> dict:
    return {I[n]: Z[n] for n in range(4)}


def test_rule_a():
    b = _board()
    assert score_board(b, _right()) == (4, 4)
    assert score_board(b, {**_right(), I[3]: Z[0]}) == (3, 4)
    assert score_board(b, {**_right(), I[3]: Z[0], I[4]: Z[1]}) == (2, 4)
    assert score_board(b, {I[4]: Z[0]}) == (0, 4)
    assert score_board(b, {}) == (0, 4)
    assert score_board(b, {I[0]: Z[0]}) == (1, 4)


def test_floor_at_zero():
    b = _board(items=[
        {"key": I[0], "text": "a", "zones": [Z[0]]},
        {"key": I[1], "text": "d1", "zones": []},
        {"key": I[2], "text": "d2", "zones": []},
    ])
    assert score_board(b, {I[0]: Z[0], I[1]: Z[1], I[2]: Z[2]}) == (0, 1)


def test_several_correct_zones():
    b = _board(items=[{"key": I[0], "text": "a", "zones": [Z[0], Z[1]]}])
    assert score_board(b, {I[0]: Z[1]}) == (1, 1)
    assert score_board(b, {I[0]: Z[2]}) == (0, 1)


def test_malformed_answers_score_zero():
    b = _board()
    for answer in (
        [Z[0]], "x", None, 3,
        {**_right(), I[4]: Z[0], "i00000009": Z[0]},
        {I[0]: Z[0], "i00000009": Z[1]},
        {I[0]: "z00000009"},
        {I[0]: 5},
        {I[0]: None},
    ):
        assert score_board(b, answer) == (0, 4), answer
    one = _board(one_per_zone=True)
    assert score_board(one, {**_right(), I[4]: Z[0]}) == (0, 4)
    assert score_board(_board(), {I[0]: Z[0], I[4]: Z[0]}) == (0, 4)   # not malformed: 1 right minus 1 decoy
    assert score_board(_board(), {I[0]: Z[0], I[1]: Z[0]}) == (1, 4)


def test_student_board_allowed_fields_only():
    b = _board()
    out = student_board(b, "/assets/7/pic.png")
    assert set(out) == {"frame", "background", "zones", "items", "one_per_zone", "show_labels", "show_borders"}
    assert out["background"] == {"url": "/assets/7/pic.png", "description": "A cell"}
    assert [z["number"] for z in out["zones"]] == [1, 2, 3, 4]
    assert [z["key"] for z in out["zones"]] == Z
    assert set(out["zones"][0]) == {"key", "number", "label", "description", "x", "y", "w", "h"}
    assert out["zones"][0]["label"] == "L1"
    assert [i["key"] for i in out["items"]] == sorted(I)
    assert all(set(i) == {"key", "text_html"} for i in out["items"])
    text = json.dumps(out)
    for leak in ('"right', '"wrong', '"text"', "yes 0", "never", '"zones": ["'):
        assert leak not in text


def test_student_items_never_in_author_order():
    items = [{"key": k, "text": k, "zones": [Z[0]]} for k in ("izzzzzzzz", "iaaaaaaaa", "immmmmmmm")]
    out = student_board(_board(items=items), None)
    assert [i["key"] for i in out["items"]] == ["iaaaaaaaa", "immmmmmmm", "izzzzzzzz"]


def test_student_board_without_picture():
    out = student_board(_board(background=False), None)
    assert out["background"] is None
    assert out["frame"] == {"width": 800, "height": 600}


def test_answer_key():
    key = answer_key(_board())
    assert [k["key"] for k in key] == I
    assert key[0] == {"key": I[0], "zones": [Z[0]], "right_html": "yes 0", "wrong_html": "no 0"}
    assert key[4]["zones"] == [] and key[4]["wrong_html"] == "never"


def test_one_per_zone_solvable():
    two_on_one = [{"key": I[0], "text": "a", "zones": [Z[0]]}, {"key": I[1], "text": "b", "zones": [Z[0]]}]
    assert not one_per_zone_solvable(_board(items=two_on_one))
    shared = [{"key": I[0], "text": "a", "zones": [Z[0]]}, {"key": I[1], "text": "b", "zones": [Z[0], Z[1]]}]
    assert one_per_zone_solvable(_board(items=shared))
    swap = [{"key": I[0], "text": "a", "zones": [Z[0], Z[1]]}, {"key": I[1], "text": "b", "zones": [Z[0]]}]
    assert one_per_zone_solvable(_board(items=swap))
    with_decoys = two_on_one[:1] + [{"key": I[2], "text": "d", "zones": []}, {"key": I[3], "text": "e", "zones": []}]
    assert one_per_zone_solvable(_board(items=with_decoys))
    assert one_per_zone_solvable(_board())


def test_one_per_zone_solvable_at_full_size():
    zones = [{"key": f"z{n:08d}", "x": 0, "y": 0, "w": 100, "h": 100} for n in range(30)]
    items = [{"key": f"i{n:08d}", "text": "t", "zones": [z["key"] for z in zones]} for n in range(30)]
    items += [{"key": f"i{n:08d}", "text": "t", "zones": [zones[0]["key"]]} for n in range(30, 40)]
    assert not one_per_zone_solvable(_board(items=items, zones=zones))
    assert one_per_zone_solvable(_board(items=items[:30], zones=zones))


def test_publish_problem():
    assert publish_problem(_board(), True) is None
    assert "picture" in publish_problem(_board(background=False), True)
    missing = publish_problem(_board(), False)
    assert "pic.png" in missing
    assert "zone" in publish_problem(_board(zones=[], items=[]), True)
    decoys = [{"key": I[0], "text": "d", "zones": []}]
    assert "item" in publish_problem(_board(items=decoys), True)
    two_on_one = [{"key": I[0], "text": "a", "zones": [Z[0]]}, {"key": I[1], "text": "b", "zones": [Z[0]]}]
    assert publish_problem(_board(items=two_on_one), True) is None
    assert "one item per zone" in publish_problem(_board(one_per_zone=True, items=two_on_one), True)
    sentences = {
        publish_problem(_board(background=False), True), missing,
        publish_problem(_board(zones=[], items=[]), True), publish_problem(_board(items=decoys), True),
        publish_problem(_board(one_per_zone=True, items=two_on_one), True),
    }
    assert len(sentences) == 5


def test_unknown_zone_spoils_whole_answer():
    assert score_board(_board(), {**_right(), I[3]: "z00000009"}) == (0, 4)


def test_list_or_object_values_never_raise():
    for value in ([Z[0]], {"a": 1}, [[Z[0]]]):
        assert score_board(_board(), {**_right(), I[3]: value}) == (0, 4)


def test_student_board_values():
    zones = [
        {"key": "zbbbbbbbb", "label": "B", "description": "second", "x": 10, "y": 20, "w": 300, "h": 400},
        {"key": "zaaaaaaaa", "label": "", "description": "", "x": 0, "y": 0, "w": 100, "h": 100},
    ]
    items = [{"key": I[0], "text": "a", "zones": ["zaaaaaaaa"]}]
    b = _board(zones=zones, items=items, one_per_zone=True)
    b["show_labels"], b["show_borders"] = False, True
    out = student_board(b, None)
    assert out["zones"][0] == {"key": "zbbbbbbbb", "number": 1, "label": "B", "description": "second",
                               "x": 10, "y": 20, "w": 300, "h": 400}
    assert out["zones"][1]["key"] == "zaaaaaaaa"
    assert (out["one_per_zone"], out["show_labels"], out["show_borders"]) == (True, False, True)


def test_student_board_uses_stored_html_or_renders():
    b = _board(items=[{"key": I[0], "text": "CH$_3$", "zones": [Z[0]]}])
    stored = dict(b, items=[dict(b["items"][0], text_html="<b>kept</b>")])
    assert student_board(stored, None)["items"][0]["text_html"] == "<b>kept</b>"
    plain = check_board(b)
    assert "<math" in student_board(plain, None)["items"][0]["text_html"]
    assert answer_key(plain)[0]["right_html"] == ""


def test_publish_sentences_exact():
    two_on_one = [{"key": I[0], "text": "a", "zones": [Z[0]]}, {"key": I[1], "text": "b", "zones": [Z[0]]}]
    assert publish_problem(_board(background=False), True) == "needs a background picture"
    assert publish_problem(_board(), False) == "needs its picture 'pic.png', which is not among the course files"
    assert publish_problem(_board(zones=[], items=[]), True) == "needs at least one zone"
    assert publish_problem(_board(items=[{"key": I[0], "text": "d", "zones": []}]), True) == \
        "needs at least one item that belongs in a zone"
    assert publish_problem(_board(one_per_zone=True, items=two_on_one), True) == \
        "needs a correct zone of its own for every item, because one item per zone is on"
    assert "pic.png" in publish_problem(_board(zones=[], items=[]), False)   # the file comes first


def test_one_per_zone_right_answer_scores():
    assert score_board(_board(one_per_zone=True), _right()) == (4, 4)


def test_no_real_items_scores_zero_of_zero():
    assert score_board(_board(items=[]), {}) == (0, 0)
    only_decoy = [{"key": I[0], "text": "d", "zones": []}]
    assert score_board(_board(items=only_decoy), {I[0]: Z[0]}) == (0, 0)


def test_answer_key_keeps_author_order():
    b = _board()
    b["items"] = list(reversed(b["items"]))
    assert [k["key"] for k in answer_key(b)] == list(reversed(I))


def test_student_settings_not_crossed():
    # With test_student_board_values (True, False, True): each setting takes both values, each pair differs.
    for settings in ((False, True, True), (False, False, False)):
        b = _board(one_per_zone=settings[0])
        b["show_labels"], b["show_borders"] = settings[1], settings[2]
        out = student_board(b, None)
        assert (out["one_per_zone"], out["show_labels"], out["show_borders"]) == settings
