"""Drag-and-drop questions through the authoring API."""
import pytest
from sqlalchemy import text

from mathion.dnd.board import new_board


def _make_quiz_via_api(admin_client):
    course = admin_client.post("/api/courses", json={"slug": "dnd", "name": "DnD", "description": ""}).json()
    version = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    block = admin_client.post(f"/api/versions/{version['id']}/blocks", json={"title": "B1", "info": ""}).json()
    seq = admin_client.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S1"}).json()
    item = admin_client.post(f"/api/sequences/{seq['id']}/items", json={"title": "Quiz", "type": "quiz"}).json()
    return {"course": course, "version": version, "block": block, "seq": seq, "item": item}


def test_create_dnd_question_has_new_board(admin_client):
    ids = _make_quiz_via_api(admin_client)
    r = admin_client.post(f"/api/items/{ids['item']['id']}/questions",
                          json={"text_md": "Place the parts.", "type": "drag_and_drop"})
    assert r.status_code == 201, r.text
    assert r.json()["type"] == "drag_and_drop"
    assert r.json()["board"] == new_board()
    listed = admin_client.get(f"/api/items/{ids['item']['id']}/questions").json()
    assert listed[0]["board"] == new_board()


def test_other_types_have_no_board(admin_client, db):
    ids = _make_quiz_via_api(admin_client)
    r = admin_client.post(f"/api/items/{ids['item']['id']}/questions",
                          json={"text_md": "Pick one.", "type": "single_choice"})
    assert r.status_code == 201
    assert r.json()["board"] is None
    stored = db.execute(text("SELECT board IS NULL FROM questions WHERE id = :id"), {"id": r.json()["id"]}).scalar()
    assert stored is True                              # SQL NULL, not the JSON value null


def test_board_cannot_be_sent_to_create_or_patch(admin_client):
    ids = _make_quiz_via_api(admin_client)
    q = admin_client.post(f"/api/items/{ids['item']['id']}/questions",
                          json={"text_md": "Place.", "type": "drag_and_drop", "board": {"zones": 1}}).json()
    assert q["board"] == new_board()
    r = admin_client.patch(f"/api/questions/{q['id']}", json={"board": {"zones": 1}})
    assert r.status_code == 200                        # the field is ignored, not refused
    listed = admin_client.get(f"/api/items/{ids['item']['id']}/questions").json()
    assert listed[0]["board"] == new_board()


def test_type_too_long_still_refused(admin_client):
    ids = _make_quiz_via_api(admin_client)
    r = admin_client.post(f"/api/items/{ids['item']['id']}/questions",
                          json={"text_md": "x", "type": "drag_and_drop_v2"})
    assert r.status_code == 422


# ---- the board write route ----

import io  # noqa: E402

from mathion.api.change_marks import CHANGED_ELSEWHERE  # noqa: E402
from mathion.dnd.board import ZONE_GONE  # noqa: E402
from tests.publishing import publish_all  # noqa: E402
from tests.test_image_size import _png  # noqa: E402

H = {"X-Mathion-Base": "0"}
ZA, ZB, ZC = "zaaaaaaaa", "zbbbbbbbb", "zcccccccc"
IA, IB, IC = "iaaaaaaaa", "ibbbbbbbb", "icccccccc"
SETTINGS = {"one_per_zone": False, "show_labels": True, "show_borders": True}


def _zone(key, **over):
    return {"key": key, "label": "", "description": "", "x": 0, "y": 0, "w": 1000, "h": 1000, **over}


def _item(key, zones, **over):
    return {"key": key, "text": f"t {key}", "zones": zones, "right": "", "wrong": "", **over}


def _plain(item):
    return {k: v for k, v in item.items() if not k.endswith("_html")}


def _dnd(client):
    ids = _make_quiz_via_api(client)
    q = client.post(f"/api/items/{ids['item']['id']}/questions",
                    json={"text_md": "Place.", "type": "drag_and_drop"}).json()
    return ids, q


def _item_no(db, item_id):
    from mathion.models import Item
    db.expire_all()
    return db.get(Item, item_id).change_no


def _w(client, qid, body, headers=H):
    return client.patch(f"/api/questions/{qid}/board", json=body, headers=headers)


def _upload(client, vid, name, data):
    r = client.post(f"/api/versions/{vid}/assets", files={"file": (name, io.BytesIO(data), "image/png")})
    assert r.status_code == 201, r.text
    return r.json()


def _board_of(client, ids):
    return client.get(f"/api/items/{ids['item']['id']}/questions").json()[0]["board"]


def _pic(client, vid, qid, pic="map.png"):
    """Upload a picture and set it on the question."""
    _upload(client, vid, pic, _png(424, 445))
    assert _w(client, qid, {"part": "background", "before": None, "value": {"file": pic}}).status_code == 200


def _seen(board):
    return {"zones": [{k: z[k] for k in ("key", "label", "description", "x", "y", "w", "h")} for z in board["zones"]],
            "items": [{"key": i["key"], "zones": i["zones"]} for i in board["items"]]}


def _ready(client, ids, q, pic="map.png"):
    """A board with a picture, zones A and B, items A (on A) and B (on B)."""
    _upload(client, ids["version"]["id"], pic, _png(424, 445))
    assert _w(client, q["id"], {"part": "background", "before": None, "value": {"file": pic}}).status_code == 200
    assert _w(client, q["id"], {"part": "zones", "before": [], "value": [_zone(ZA), _zone(ZB)]}).status_code == 200
    for key, zone in ((IA, ZA), (IB, ZB)):
        assert _w(client, q["id"], {"part": "item", "before": None, "value": _item(key, [zone])}).status_code == 200


def test_board_write_needs_stamp(admin_client):
    ids, q = _dnd(admin_client)
    r = _w(admin_client, q["id"], {"part": "zones", "before": [], "value": [_zone(ZA)]}, headers={})
    assert r.status_code == 400
    assert r.json()["detail"] == "A board write needs the X-Mathion-Base header"
    assert _board_of(admin_client, ids) == new_board()


def test_board_write_only_for_drag_and_drop(admin_client):
    ids = _make_quiz_via_api(admin_client)
    q = admin_client.post(f"/api/items/{ids['item']['id']}/questions",
                          json={"text_md": "Pick.", "type": "single_choice"}).json()
    assert _w(admin_client, q["id"], {"part": "zones", "before": [], "value": [_zone(ZA)]}).status_code == 409


def test_add_zone_and_item(admin_client):
    ids, q = _dnd(admin_client)
    _pic(admin_client, ids["version"]["id"], q["id"])
    assert _w(admin_client, q["id"], {"part": "zones", "before": [], "value": [_zone(ZA)]}).status_code == 200
    write = {"part": "item", "before": None, "value": _item(IA, [ZA], text="`x`")}
    r = _w(admin_client, q["id"], write)
    assert r.status_code == 200, r.text
    board = r.json()["board"]
    assert board["zones"] == [_zone(ZA)]
    assert _plain(board["items"][0]) == _item(IA, [ZA], text="`x`")
    assert "<code>" in board["items"][0]["text_html"]
    again = _w(admin_client, q["id"], write)
    assert again.status_code == 200 and again.json()["board"] == board


def test_same_author_two_tabs_same_item_refused(admin_client):
    ids, q = _dnd(admin_client)
    _pic(admin_client, ids["version"]["id"], q["id"])
    _w(admin_client, q["id"], {"part": "item", "before": None, "value": _item(IA, [])})
    first = _w(admin_client, q["id"], {"part": "item", "before": _item(IA, []), "value": _item(IA, [], text="one")})
    assert first.status_code == 200
    second = _w(admin_client, q["id"], {"part": "item", "before": _item(IA, []), "value": _item(IA, [], text="two")})
    assert second.status_code == 409
    assert second.json()["detail"] == CHANGED_ELSEWHERE
    assert _board_of(admin_client, ids)["items"][0]["text"] == "one"


def test_background_must_be_image_asset(admin_client):
    ids, q = _dnd(admin_client)
    vid = ids["version"]["id"]
    r = admin_client.post(f"/api/versions/{vid}/assets",
                          files={"file": ("notes.pdf", io.BytesIO(b"%PDF-1.4"), "application/pdf")})
    assert r.status_code == 201
    assert _w(admin_client, q["id"], {"part": "background", "before": None,
                                      "value": {"file": "notes.pdf"}}).status_code == 422
    assert _w(admin_client, q["id"], {"part": "background", "before": None,
                                      "value": {"file": "nothere.png"}}).status_code == 422
    _upload(admin_client, vid, "broken.png", b"xx")
    r = _w(admin_client, q["id"], {"part": "background", "before": None, "value": {"file": "broken.png"}})
    assert r.status_code == 422 and r.json()["detail"] == "This picture cannot be read."
    _upload(admin_client, vid, "map.png", _png(424, 445))
    r = _w(admin_client, q["id"], {"part": "background", "before": None, "value": {"file": "map.png"}})
    assert r.status_code == 200
    assert r.json()["board"]["frame"] == {"width": 424, "height": 445}
    assert r.json()["board"]["background"] == {"file": "map.png", "description": ""}


def test_frame_from_client_is_never_taken(admin_client):
    ids, q = _dnd(admin_client)
    r = _w(admin_client, q["id"], {"part": "frame", "value": {"width": 1, "height": 1}})
    assert r.status_code == 422
    assert _board_of(admin_client, ids)["frame"] == {"width": 800, "height": 600}


def test_background_counts_as_in_use(admin_client):
    ids, q = _dnd(admin_client)
    vid = ids["version"]["id"]
    _upload(admin_client, vid, "map.png", _png(10, 10))
    _w(admin_client, q["id"], {"part": "background", "before": None, "value": {"file": "map.png"}})

    def in_use():
        return {a["filename"]: a["is_referenced"] for a in admin_client.get(f"/api/versions/{vid}/assets").json()}

    assert in_use() == {"map.png": True}
    assert admin_client.patch(f"/api/questions/{q['id']}", json={"text_md": "New text."}).status_code == 200
    assert in_use() == {"map.png": True}


def test_description_only_edit_with_missing_file(admin_client):
    ids, q = _dnd(admin_client)
    _ready(admin_client, ids, q)
    asset = admin_client.get(f"/api/versions/{ids['version']['id']}/assets").json()[0]
    assert admin_client.delete(f"/api/assets/{asset['id']}?force=true").status_code == 204
    r = _w(admin_client, q["id"], {"part": "background", "before": {"file": "map.png"},
                                   "value": {"file": "map.png", "description": "a map"}})
    assert r.status_code == 200, r.text
    assert r.json()["board"]["frame"] == {"width": 424, "height": 445}


def test_published_rules(admin_client):
    ids, q = _dnd(admin_client)
    _ready(admin_client, ids, q)
    publish_all(admin_client, ids["version"]["id"])
    r = _w(admin_client, q["id"], {"part": "zones", "before": [_zone(ZA), _zone(ZB)], "value": [_zone(ZC)]})
    assert r.status_code == 422
    assert r.json()["detail"] == "Zones can be added, deleted or reordered only in a draft block."
    r = _w(admin_client, q["id"], {"part": "zones", "before": [_zone(ZA), _zone(ZB)],
                                   "value": [_zone(ZA, label="Lungs")]})
    assert r.status_code == 200
    r = _w(admin_client, q["id"], {"part": "item", "before": _item(IA, [ZA]), "value": _item(IA, [])})
    assert r.status_code == 200
    r = _w(admin_client, q["id"], {"part": "item", "before": _item(IB, [ZB]), "value": _item(IB, [])})
    assert r.status_code == 422
    assert r.json()["detail"] == "This question needs at least one item that belongs in a zone."
    r = _w(admin_client, q["id"], {"part": "background", "before": {"file": "map.png"}, "value": None,
                                   **_seen(_board_of(admin_client, ids))})
    assert r.status_code == 422
    assert r.json()["detail"] == "The picture of a published question cannot be removed, only replaced."
    r = _w(admin_client, q["id"], {"part": "settings", "before": SETTINGS, "value": {**SETTINGS, "one_per_zone": True}})
    assert r.status_code == 422
    r = _w(admin_client, q["id"], {"part": "delete_item", "key": IA, "before": _item(IA, [])})
    assert r.status_code == 422
    board = _board_of(admin_client, ids)
    assert [i["key"] for i in board["items"]] == [IA, IB] and board["background"]["file"] == "map.png"


def test_published_missing_picture_blocks_other_saves(admin_client):
    ids, q = _dnd(admin_client)
    vid = ids["version"]["id"]
    _ready(admin_client, ids, q)
    publish_all(admin_client, vid)
    asset = admin_client.get(f"/api/versions/{vid}/assets").json()[0]
    assert admin_client.delete(f"/api/assets/{asset['id']}?force=true").status_code == 204
    r = _w(admin_client, q["id"], {"part": "zones", "before": [_zone(ZA), _zone(ZB)],
                                   "value": [_zone(ZA, label="x")]})
    assert r.status_code == 422 and "map.png" in r.json()["detail"]
    assert admin_client.get(f"/api/versions/{vid}/content").status_code == 200
    _upload(admin_client, vid, "new.png", _png(300, 200))
    r = _w(admin_client, q["id"], {"part": "background", "before": {"file": "map.png"}, "value": {"file": "new.png"}})
    assert r.status_code == 200, r.text
    assert r.json()["board"]["frame"] == {"width": 300, "height": 200}
    assert admin_client.get(f"/api/versions/{vid}/content").status_code == 200


def test_two_parts_from_stale_tabs_both_kept(admin_client, db):
    ids, q = _dnd(admin_client)
    _pic(admin_client, ids["version"]["id"], q["id"])
    _w(admin_client, q["id"], {"part": "zones", "before": [], "value": [_zone(ZA)]})
    stamp = {"X-Mathion-Base": str(_item_no(db, ids["item"]["id"]))}
    a = _w(admin_client, q["id"], {"part": "settings", "before": SETTINGS,
                                   "value": {**SETTINGS, "show_labels": False}}, headers=stamp)
    b = _w(admin_client, q["id"], {"part": "item", "before": None, "value": _item(IA, [ZA])}, headers=stamp)
    assert (a.status_code, b.status_code) == (200, 200)
    board = _board_of(admin_client, ids)
    assert board["show_labels"] is False and [i["key"] for i in board["items"]] == [IA]


def test_stale_arrange_keeps_zone_added_elsewhere(admin_client):
    ids, q = _dnd(admin_client)
    _pic(admin_client, ids["version"]["id"], q["id"])
    _w(admin_client, q["id"], {"part": "zones", "before": [], "value": [_zone(ZA)]})
    _w(admin_client, q["id"], {"part": "zones", "before": [_zone(ZA)], "value": [_zone(ZB)]})
    _w(admin_client, q["id"], {"part": "item", "before": None, "value": _item(IB, [ZB])})
    r = _w(admin_client, q["id"], {"part": "zones", "before": [_zone(ZA)], "value": [_zone(ZA, x=500)]})
    assert r.status_code == 409
    board = _board_of(admin_client, ids)
    assert board["zones"] == [_zone(ZA), _zone(ZB)]
    assert board["items"][0]["zones"] == [ZB]


def test_retried_new_item_exists_once(admin_client):
    ids, q = _dnd(admin_client)
    _pic(admin_client, ids["version"]["id"], q["id"])
    write = {"part": "item", "before": None, "value": _item(IA, [])}
    assert _w(admin_client, q["id"], write).status_code == 200
    assert _w(admin_client, q["id"], write).status_code == 200
    assert [i["key"] for i in _board_of(admin_client, ids)["items"]] == [IA]


def test_zone_delete_refused_when_decoys_changed(admin_client):
    ids, q = _dnd(admin_client)
    _pic(admin_client, ids["version"]["id"], q["id"])
    _w(admin_client, q["id"], {"part": "zones", "before": [], "value": [_zone(ZA), _zone(ZB)]})
    _w(admin_client, q["id"], {"part": "item", "before": None, "value": _item(IA, [ZA])})
    _w(admin_client, q["id"], {"part": "item", "before": None, "value": _item(IB, [ZA, ZB])})
    _w(admin_client, q["id"], {"part": "item", "before": _item(IB, [ZA, ZB]), "value": _item(IB, [ZA])})
    r = _w(admin_client, q["id"], {"part": "delete_zone", "key": ZA, "before": _zone(ZA), "decoys": [IA]})
    assert r.status_code == 409
    assert [z["key"] for z in _board_of(admin_client, ids)["zones"]] == [ZA, ZB]
    r = _w(admin_client, q["id"], {"part": "delete_zone", "key": ZA, "before": _zone(ZA), "decoys": [IA, IB]})
    assert r.status_code == 200
    assert [i["zones"] for i in r.json()["board"]["items"]] == [[], []]


def test_item_naming_deleted_zone(admin_client):
    ids, q = _dnd(admin_client)
    _pic(admin_client, ids["version"]["id"], q["id"])
    _w(admin_client, q["id"], {"part": "zones", "before": [], "value": [_zone(ZA), _zone(ZB)]})
    _w(admin_client, q["id"], {"part": "item", "before": None, "value": _item(IA, [ZB])})
    _w(admin_client, q["id"], {"part": "delete_zone", "key": ZA, "before": _zone(ZA), "decoys": []})
    r = _w(admin_client, q["id"], {"part": "item", "before": _item(IA, [ZB]), "value": _item(IA, [ZA, ZB])})
    assert r.status_code == 422 and r.json()["detail"] == ZONE_GONE


def test_draft_missing_picture_never_blocks_save(admin_client):
    ids, q = _dnd(admin_client)
    _ready(admin_client, ids, q)
    asset = admin_client.get(f"/api/versions/{ids['version']['id']}/assets").json()[0]
    assert admin_client.delete(f"/api/assets/{asset['id']}?force=true").status_code == 204
    r = _w(admin_client, q["id"], {"part": "zones", "before": [_zone(ZA), _zone(ZB)],
                                   "value": [_zone(ZA, label="x")]})
    assert r.status_code == 200, r.text
    assert r.json()["board"]["frame"] == {"width": 424, "height": 445}


def test_frame_follows_replaced_picture(admin_client):
    ids, q = _dnd(admin_client)
    vid = ids["version"]["id"]
    _ready(admin_client, ids, q)
    asset = admin_client.get(f"/api/versions/{vid}/assets").json()[0]
    assert admin_client.delete(f"/api/assets/{asset['id']}?force=true").status_code == 204
    _upload(admin_client, vid, "map.png", _png(640, 480))
    r = _w(admin_client, q["id"], {"part": "zones", "before": [_zone(ZA), _zone(ZB)],
                                   "value": [_zone(ZA, label="x")]})
    assert r.json()["board"]["frame"] == {"width": 640, "height": 480}


def _stored_frame(db, qid, frame):
    from mathion.models import Question
    db.expire_all()
    question = db.get(Question, qid)
    question.board = {**question.board, "frame": frame}
    db.commit()


def test_save_reads_frame_again_from_the_picture(admin_client, db):
    ids, q = _dnd(admin_client)
    _ready(admin_client, ids, q)
    _stored_frame(db, q["id"], {"width": 7, "height": 7})
    r = _w(admin_client, q["id"], {"part": "zones", "before": [_zone(ZA), _zone(ZB)],
                                   "value": [_zone(ZA, label="x"), _zone(ZB)]})
    assert r.status_code == 200, r.text
    assert r.json()["board"]["frame"] == {"width": 424, "height": 445}


def test_save_without_picture_keeps_the_frame(admin_client, db):
    from mathion.models import Question
    ids, q = _dnd(admin_client)
    db.expire_all()
    row = db.get(Question, q["id"])
    row.board = {**row.board, "zones": [_zone(ZA)], "frame": {"width": 640, "height": 278}}
    db.commit()
    r = _w(admin_client, q["id"], {"part": "zones", "before": [_zone(ZA)], "value": [_zone(ZA, x=500)]})
    assert r.status_code == 200, r.text
    assert r.json()["board"]["frame"] == {"width": 640, "height": 278}


def test_removal_resets_the_frame(admin_client):
    ids, q = _dnd(admin_client)
    _ready(admin_client, ids, q)
    board = _board_of(admin_client, ids)
    r = _w(admin_client, q["id"], {"part": "background", "before": {"file": "map.png"}, "value": None, **_seen(board)})
    assert r.status_code == 200, r.text
    out = r.json()["board"]
    assert out["background"] is None and out["zones"] == []
    assert [i["zones"] for i in out["items"]] == [[], []]
    assert out["frame"] == {"width": 800, "height": 600}


def test_stale_removal_is_changed_elsewhere(admin_client):
    ids, q = _dnd(admin_client)
    _ready(admin_client, ids, q)
    seen = _seen(_board_of(admin_client, ids))
    _w(admin_client, q["id"], {"part": "item", "before": _item(IB, [ZB]), "value": _item(IB, [ZA])})
    r = _w(admin_client, q["id"], {"part": "background", "before": {"file": "map.png"}, "value": None, **seen})
    assert r.status_code == 409 and r.json()["detail"] == CHANGED_ELSEWHERE
    assert _board_of(admin_client, ids)["background"]["file"] == "map.png"


def test_old_page_removal_with_zones_gets_reload_text(admin_client):
    ids, q = _dnd(admin_client)
    _pic(admin_client, ids["version"]["id"], q["id"])
    _w(admin_client, q["id"], {"part": "zones", "before": [], "value": [_zone(ZA)]})
    before = _board_of(admin_client, ids)
    r = _w(admin_client, q["id"], {"part": "background", "before": {"file": "map.png"}, "value": None})
    assert r.status_code == 409
    assert r.json()["detail"] == "This page is out of date. Reload it to remove the picture."
    assert _board_of(admin_client, ids) == before


def test_published_old_page_removal_gets_published_text(admin_client):
    ids, q = _dnd(admin_client)
    _ready(admin_client, ids, q)
    publish_all(admin_client, ids["version"]["id"])
    r = _w(admin_client, q["id"], {"part": "background", "before": {"file": "map.png"}, "value": None})
    assert r.status_code == 422
    assert r.json()["detail"] == "The picture of a published question cannot be removed, only replaced."


def test_archived_version_refused(admin_client):
    ids, q = _dnd(admin_client)
    _ready(admin_client, ids, q)
    publish_all(admin_client, ids["version"]["id"])
    assert admin_client.post(f"/api/versions/{ids['version']['id']}/archive").status_code == 200
    r = _w(admin_client, q["id"], {"part": "zones", "before": [_zone(ZA), _zone(ZB)],
                                   "value": [_zone(ZA, label="x")]})
    assert r.status_code == 409


def test_nan_with_missing_field_is_422(admin_client):
    ids, q = _dnd(admin_client)
    body = '{"part": "zones", "before": [], "value": [{"key": "zaaaaaaaa", "x": NaN, "y": 0, "w": 100}]}'
    r = admin_client.patch(f"/api/questions/{q['id']}/board", content=body,
                           headers={**H, "Content-Type": "application/json"})
    assert r.status_code == 422
    body = '{"part": "zones", "before": [], "value": [{"key": "zaaaaaaaa", "x": NaN, "y": 0, "w": 100, "h": 1}]}'
    r = admin_client.patch(f"/api/questions/{q['id']}/board", content=body,
                           headers={**H, "Content-Type": "application/json"})
    assert r.status_code == 422


def test_board_write_takes_lock_and_raises_numbers(admin_client, db, monkeypatch):
    from mathion.api import advisory
    from mathion.models import Block, CourseVersion, Item
    from tests.conftest import record_lock_calls
    from tests.test_concurrency_draft_lock import _CONTENT_WRITE, _statements

    ids, q = _dnd(admin_client)
    vid, item_id, block_id = ids["version"]["id"], ids["item"]["id"], ids["block"]["id"]
    _pic(admin_client, vid, q["id"])

    def numbers():
        db.expire_all()
        return (db.get(Item, item_id).change_no, db.get(Block, block_id).tree_change_no,
                db.get(CourseVersion, vid).tree_change_no)

    before = numbers()
    events = record_lock_calls(monkeypatch)
    write = {"part": "zones", "before": [], "value": [_zone(ZA)]}
    with _statements() as seen:
        assert _w(admin_client, q["id"], write).status_code == 200
    assert events == [("lock", advisory.LOCK_NS_VERSION_INFO, (vid,))]
    lock = next(i for i, st in enumerate(seen) if "pg_advisory_xact_lock" in st)
    row_lock = next(i for i, st in enumerate(seen) if "FROM questions" in st and "FOR UPDATE" in st)
    content = [i for i, st in enumerate(seen) if _CONTENT_WRITE.match(st)]
    version_row = [i for i, st in enumerate(seen) if st.startswith("UPDATE course_versions ")]
    assert lock < row_lock < content[0] and content[-1] < version_row[0]
    assert numbers() == tuple(n + 1 for n in before)
    assert _w(admin_client, q["id"], write).status_code == 200     # the no-op raises nothing
    assert numbers() == tuple(n + 1 for n in before)


def test_board_write_checks_the_stamp(co_admin_course, db):
    w = co_admin_course
    c = w.main_client
    block = c.post(f"/api/versions/{w.draft.id}/blocks", json={"title": "B", "info": ""}).json()
    seq = c.post(f"/api/blocks/{block['id']}/sequences", json={"title": "S"}).json()
    item = c.post(f"/api/sequences/{seq['id']}/items", json={"title": "Quiz", "type": "quiz"}).json()
    q = c.post(f"/api/items/{item['id']}/questions", json={"text_md": "Q", "type": "drag_and_drop"}).json()
    _pic(c, w.draft.id, q["id"])
    seen = _item_no(db, item["id"])
    assert _w(c, q["id"], {"part": "zones", "before": [], "value": [_zone(ZA)]}).status_code == 200
    write = {"part": "settings", "before": SETTINGS, "value": {**SETTINGS, "show_borders": False}}
    r = _w(w.co_client, q["id"], write, headers={"X-Mathion-Base": str(seen)})
    assert r.status_code == 412 and r.json()["error_code"] == "changed_elsewhere"
    r = _w(w.co_client, q["id"], write, headers={"X-Mathion-Base": str(seen + 1)})
    assert r.status_code == 200 and r.json()["board"]["show_borders"] is False


def test_board_write_needs_course_admin(admin_client, teacher_client):
    ids, q = _dnd(admin_client)
    for headers in (H, {}):
        r = _w(teacher_client, q["id"], {"part": "zones", "before": [], "value": [_zone(ZA)]}, headers=headers)
        assert r.status_code == 403
    assert _board_of(admin_client, ids) == new_board()


def test_disabled_version_refused(admin_client, db):
    from mathion.models import CourseVersion
    ids, q = _dnd(admin_client)
    db.get(CourseVersion, ids["version"]["id"]).is_disabled = True
    db.commit()
    assert _w(admin_client, q["id"], {"part": "zones", "before": [], "value": [_zone(ZA)]}).status_code == 403


def test_picture_type_goes_by_name_and_missing_name_said(admin_client):
    ids, q = _dnd(admin_client)
    r = admin_client.post(f"/api/versions/{ids['version']['id']}/assets",
                          files={"file": ("notes.pdf", io.BytesIO(_png(5, 5)), "application/pdf")})
    assert r.status_code == 201
    r = _w(admin_client, q["id"], {"part": "background", "before": None, "value": {"file": "notes.pdf"}})
    assert r.status_code == 422
    assert r.json()["detail"] == "The picture must be a png, jpg, jpeg or gif course file."
    r = _w(admin_client, q["id"], {"part": "background", "before": None, "value": {"file": "nothere.png"}})
    assert r.json()["detail"] == "There is no course file named 'nothere.png' in this version."


def test_board_write_bumps_content_time(admin_client, db):
    from mathion.models import CourseVersion
    ids, q = _dnd(admin_client)
    _pic(admin_client, ids["version"]["id"], q["id"])

    def stamp():
        db.expire_all()
        return db.get(CourseVersion, ids["version"]["id"]).content_updated_at

    first = stamp()
    write = {"part": "zones", "before": [], "value": [_zone(ZA)]}
    _w(admin_client, q["id"], write)
    after = stamp()
    assert after is not None and (first is None or after > first)
    _w(admin_client, q["id"], write)
    assert stamp() == after


def _in_use(client, vid):
    return {a["filename"]: a["is_referenced"] for a in client.get(f"/api/versions/{vid}/assets").json()}


def test_references_follow_the_picture_and_texts(admin_client):
    ids, q = _dnd(admin_client)
    vid = ids["version"]["id"]
    for name in ("a.png", "b.png", "c.png", "d.png"):
        _upload(admin_client, vid, name, _png(10, 10))
    other = admin_client.post(f"/api/items/{ids['item']['id']}/questions",
                              json={"text_md": "See ![](c.png)", "type": "drag_and_drop"}).json()
    _w(admin_client, q["id"], {"part": "background", "before": None, "value": {"file": "a.png"}})
    _w(admin_client, q["id"], {"part": "background", "before": {"file": "a.png"}, "value": {"file": "b.png"}})
    assert _in_use(admin_client, vid) == {"a.png": False, "b.png": True, "c.png": True, "d.png": False}
    assert admin_client.patch(f"/api/questions/{q['id']}", json={"text_md": "See ![](a.png)"}).status_code == 200
    assert _in_use(admin_client, vid) == {"a.png": True, "b.png": True, "c.png": True, "d.png": False}
    assert admin_client.patch(f"/api/questions/{q['id']}",
                              json={"text_md": "plain", "explanation_md": "![](d.png)"}).status_code == 200
    assert _w(admin_client, other["id"], {"part": "settings", "before": SETTINGS,
                                          "value": {**SETTINGS, "show_labels": False}}).status_code == 200
    assert _in_use(admin_client, vid) == {"a.png": False, "b.png": True, "c.png": True, "d.png": True}


def test_references_stay_in_their_version(admin_client):
    ids, q = _dnd(admin_client)
    vid = ids["version"]["id"]
    v2 = admin_client.post(f"/api/courses/{ids['course']['id']}/versions", json={"label": "L2", "info_md": ""}).json()
    _upload(admin_client, v2["id"], "map.png", _png(10, 10))
    _ready(admin_client, ids, q)
    assert _in_use(admin_client, v2["id"]) == {"map.png": False}
    publish_all(admin_client, vid)
    asset = admin_client.get(f"/api/versions/{vid}/assets").json()[0]
    assert admin_client.delete(f"/api/assets/{asset['id']}?force=true").status_code == 204
    r = _w(admin_client, q["id"], {"part": "zones", "before": [_zone(ZA), _zone(ZB)],
                                   "value": [_zone(ZA, label="x")]})
    assert r.status_code == 422 and "map.png" in r.json()["detail"]


def test_deeply_nested_value_is_422(admin_client):
    ids, q = _dnd(admin_client)
    deep = "[" * 3000 + "]" * 3000
    body = f'{{"part": "zones", "before": [], "value": [{{"key": "zaaaaaaaa", "x": {deep}, "y": 0, "w": 1, "h": 1}}]}}'
    r = admin_client.patch(f"/api/questions/{q['id']}/board", content=body,
                           headers={**H, "Content-Type": "application/json"})
    assert r.status_code == 422


# ---- the publish check ----

def _ok(client, qid, body):
    r = _w(client, qid, body)
    assert r.status_code == 200, r.text
    return r.json()["board"]


def _no_picture(c, ids, q):
    pass


def _picture_gone(c, ids, q):
    _ready(c, ids, q)
    asset = c.get(f"/api/versions/{ids['version']['id']}/assets").json()[0]
    assert c.delete(f"/api/assets/{asset['id']}?force=true").status_code == 204


def _no_zone(c, ids, q):
    _upload(c, ids["version"]["id"], "map.png", _png(10, 10))
    _ok(c, q["id"], {"part": "background", "before": None, "value": {"file": "map.png"}})


def _all_decoys(c, ids, q):
    _no_zone(c, ids, q)
    _ok(c, q["id"], {"part": "zones", "before": [], "value": [_zone(ZA)]})
    board = _ok(c, q["id"], {"part": "item", "before": None, "value": _item(IA, [])})
    assert [i["zones"] for i in board["items"]] == [[]]


def _one_per_zone_unsolvable(c, ids, q):
    _no_zone(c, ids, q)
    _ok(c, q["id"], {"part": "zones", "before": [], "value": [_zone(ZA), _zone(ZB)]})
    _ok(c, q["id"], {"part": "item", "before": None, "value": _item(IA, [ZA])})
    _ok(c, q["id"], {"part": "item", "before": None, "value": _item(IB, [ZA])})
    board = _ok(c, q["id"], {"part": "settings", "before": SETTINGS, "value": {**SETTINGS, "one_per_zone": True}})
    assert board["one_per_zone"] is True and [i["zones"] for i in board["items"]] == [[ZA], [ZA]]


@pytest.mark.parametrize("make,phrase", [
    (_no_picture, "needs a picture"),
    (_picture_gone, "needs its picture 'map.png', which is not among the course files"),
    (_no_zone, "needs at least one zone"),
    (_all_decoys, "needs at least one item that belongs in a zone"),
    (_one_per_zone_unsolvable,
     "needs a correct zone of its own for every item, because one item per zone is on"),
])
def test_publish_needs_picture_zone_real_item(admin_client, make, phrase):
    ids, q = _dnd(admin_client)
    make(admin_client, ids, q)
    r = publish_all(admin_client, ids["version"]["id"], expect_ok=False)
    assert r.status_code == 409
    assert r.json()["detail"] == f"Question 'Place.' {phrase}."


def test_publish_check_uses_first_50_characters(admin_client):
    ids = _make_quiz_via_api(admin_client)
    text = "x" * 60
    admin_client.post(f"/api/items/{ids['item']['id']}/questions", json={"text_md": text, "type": "drag_and_drop"})
    r = publish_all(admin_client, ids["version"]["id"], expect_ok=False)
    assert r.json()["detail"] == f"Question '{'x' * 50}' needs a picture."


def test_good_board_publishes(admin_client):
    ids, q = _dnd(admin_client)
    _ready(admin_client, ids, q)
    board = _ok(admin_client, q["id"], {"part": "settings", "before": SETTINGS,
                                        "value": {**SETTINGS, "one_per_zone": True}})
    assert board["one_per_zone"] is True and [i["zones"] for i in board["items"]] == [[ZA], [ZB]]
    r = publish_all(admin_client, ids["version"]["id"])
    assert r.status_code == 200


def test_publish_check_looks_in_its_own_version(admin_client):
    course = admin_client.post("/api/courses", json={"slug": "other", "name": "O", "description": ""}).json()
    other = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()
    _upload(admin_client, other["id"], "map.png", _png(10, 10))
    ids, q = _dnd(admin_client)
    assert ids["version"]["id"] != ids["block"]["id"] == other["id"]   # a block-id slip would find map.png
    _picture_gone(admin_client, ids, q)
    r = publish_all(admin_client, ids["version"]["id"], expect_ok=False)
    assert r.status_code == 409 and "map.png" in r.json()["detail"]
