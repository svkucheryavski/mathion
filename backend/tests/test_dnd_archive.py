"""Drag-and-drop questions in the course archive (format 3)."""
import copy

import pytest
from sqlalchemy import select

from mathion.archive.format import FORMAT
from mathion.dnd.board import render_board, without_html
from mathion.models import Block, Item, Question, Sequence
from tests.test_archive_import_build import _course
from tests.test_archive_import_check import _reasons
from tests.test_archive_roundtrip import _read, _round_trip
from tests.test_dnd_api import ZA, ZB, ZC, _dnd, _ok, _upload, _zone
from tests.test_dnd_files import _force_delete
from tests.test_image_size import _png

I1, I2, I3, ID = "i00000001", "i00000002", "i00000003", "i0000000d"


def _item(key, zones, **over):
    return {"key": key, "text": f"t {key}", "zones": zones, "right": f"yes {key}", "wrong": "", **over}


def _new_q(client, ids, text):
    r = client.post(f"/api/items/{ids['item']['id']}/questions", json={"text_md": text, "type": "drag_and_drop"})
    assert r.status_code == 201, r.text
    return r.json()


def _fill(client, db, qid, zones, items, one_per_zone=False, picture=None):
    if picture:
        _ok(client, qid, {"part": "background", "before": None, "value": {"file": picture, "description": "d"}})
        _ok(client, qid, {"part": "zones", "before": [], "value": zones})
        for item in items:
            _ok(client, qid, {"part": "item", "before": None, "value": item})
    else:                                             # the editor no longer adds these without a picture
        db.expire_all()
        q = db.get(Question, qid)
        q.board = render_board({**q.board, "zones": zones, "items": items})
        db.commit()
    if one_per_zone:
        _ok(client, qid, {"part": "settings",
                          "before": {"one_per_zone": False, "show_labels": True, "show_borders": True},
                          "value": {"one_per_zone": True, "show_labels": False, "show_borders": True}})


def _set_frame(db, qid, frame):
    db.expire_all()
    q = db.get(Question, qid)
    q.board = {**q.board, "frame": frame}
    db.commit()


def _boards(db, vid):
    db.expire_all()
    rows = db.execute(
        select(Question).join(Item).join(Sequence).join(Block)
        .where(Block.version_id == vid).order_by(Block.order, Sequence.order, Item.order, Question.order)
    ).scalars().all()
    return [(q.text_md, None if q.board is None else without_html(q.board)) for q in rows]


@pytest.fixture
def source(admin_client, db):
    """A version whose boards cover decoys, two zones per item, overlap, one per zone, no picture and odd files."""
    ids, q1 = _dnd(admin_client)
    vid = ids["version"]["id"]
    _upload(admin_client, vid, "map.png", _png(424, 445))
    overlap = [_zone(ZA, label="A", x=0, y=0, w=6000, h=6000), _zone(ZB, x=4000, y=4000, w=6000, h=6000),
               _zone(ZC, description="c")]
    _fill(admin_client, db, q1["id"], overlap,
          [_item(I1, [ZA, ZB]), _item(ID, []), _item(I2, [ZC], wrong="no")], picture="map.png")
    q2 = _new_q(admin_client, ids, "One per zone, no picture.")
    _fill(admin_client, db, q2["id"], [_zone(ZA), _zone(ZB)], [_item(I1, [ZA]), _item(I2, [ZB])], one_per_zone=True)
    _set_frame(db, q2["id"], {"width": 640, "height": 278})
    q3 = _new_q(admin_client, ids, "Replaced picture.")
    _upload(admin_client, vid, "old.png", _png(200, 100))
    _fill(admin_client, db, q3["id"], [_zone(ZA)], [_item(I1, [ZA])], picture="old.png")
    _force_delete(admin_client, vid, "old.png")
    _upload(admin_client, vid, "old.png", _png(300, 150))
    q4 = _new_q(admin_client, ids, "Unreadable picture.")
    _upload(admin_client, vid, "bad.png", _png(50, 40))
    _fill(admin_client, db, q4["id"], [_zone(ZA)], [_item(I1, [ZA])], picture="bad.png")
    _force_delete(admin_client, vid, "bad.png")
    _upload(admin_client, vid, "bad.png", b"not a picture at all")
    _new_q(admin_client, ids, "Untouched.")
    num = admin_client.post(f"/api/items/{ids['item']['id']}/questions",
                            json={"text_md": "1+1?", "type": "numeric_answer", "correct_numeric": "2", "precision": 0})
    assert num.status_code == 201, num.text
    boards = _boards(db, vid)
    assert boards[0][1]["frame"] == {"width": 424, "height": 445} and boards[1][1]["frame"] == {"width": 640, "height": 278}
    assert boards[2][1]["frame"] == {"width": 300, "height": 150} and boards[3][1]["frame"] == {"width": 50, "height": 40}
    assert boards[1][1]["one_per_zone"] is True and boards[0][1]["one_per_zone"] is False
    return ids, vid, [q1["id"], q2["id"], q3["id"], q4["id"]]


def test_round_trip_equal_board(admin_client, db, source):
    ids, vid, _ = source
    got = _round_trip(admin_client, vid, _course(admin_client))
    assert _boards(db, got) == _boards(db, vid)
    assert _boards(db, got)[5] == ("1+1?", None)
    in_use = {a["filename"]: a["is_referenced"] for a in admin_client.get(f"/api/versions/{got}/assets").json()}
    assert in_use == {"map.png": True, "old.png": True, "bad.png": True}


def test_round_trip_renders_the_items(admin_client, db, source):
    _, vid, _ = source
    got = _round_trip(admin_client, vid, _course(admin_client))
    db.expire_all()
    first = next(q for q in db.scalars(select(Question).join(Item).join(Sequence).join(Block)
                                       .where(Block.version_id == got)) if q.text_md == "Place.")
    assert first.board["items"][0]["text_html"] and first.board["items"][0]["right_html"]


def test_download_carries_the_board_without_html(admin_client, source):
    _, vid, _ = source
    doc, files = _read(admin_client.get(f"/api/versions/{vid}/archive").content)
    assert doc["format"] == FORMAT == 4
    qs = doc["blocks"][0]["sequences"][0]["items"][0]["questions"]
    assert [q["board"] is None for q in qs] == [False] * 5 + [True]
    assert "html" not in str(qs[0]["board"]) and qs[0]["board"]["frame"] == {"width": 424, "height": 445}
    assert qs[0]["options"] == [] and set(files) == {"map.png", "old.png", "bad.png"}


def _upload_saved(client, doc, files):
    """Check, fill an archive draft and build it from a saved download; the new version's id."""
    import io
    from mathion.archive.format import ARCHIVE_UNFINISHED
    from tests.test_archive_import_build import _draft
    body = {"document": doc, "files": [{"name": n, "size": len(b)} for n, b in sorted(files.items())]}
    target = _course(client, slug=f"t{len(client.get('/api/courses').json())}")
    assert _reasons(client, target, body) == []
    vid = _draft(client, target, ARCHIVE_UNFINISHED + doc["version"]["label"], attempts=1)
    for name, data in sorted(files.items()):
        r = client.post(f"/api/versions/{vid}/archive-import/files",
                        files={"file": (name, io.BytesIO(data), "application/octet-stream")})
        assert r.status_code == 201, r.text
    r = client.post(f"/api/versions/{vid}/archive-import/build", json=body)
    assert r.status_code == 200, r.text
    return vid


def test_upload_reads_the_frame_from_the_archive_picture(admin_client, db, source):
    _, vid, qids = source
    _set_frame(db, qids[2], {"width": 7, "height": 7})     # the document disagrees with old.png
    doc, files = _read(admin_client.get(f"/api/versions/{vid}/archive").content)
    assert doc["blocks"][0]["sequences"][0]["items"][0]["questions"][2]["board"]["frame"] == {"width": 7, "height": 7}
    _force_delete(admin_client, vid, "old.png")             # the source's picture changes after the download
    _upload(admin_client, vid, "old.png", _png(77, 33))
    got = _upload_saved(admin_client, doc, files)
    assert _boards(db, got)[2][1]["frame"] == {"width": 300, "height": 150}   # the archive's own picture
    assert _boards(db, got)[3][1]["frame"] == {"width": 50, "height": 40}     # unreadable: the carried frame


def test_download_refuses_a_missing_picture(admin_client, source):
    _, vid, _ = source
    _force_delete(admin_client, vid, "map.png")
    r = admin_client.get(f"/api/versions/{vid}/archive")
    assert r.status_code == 409 and "map.png" in r.json()["detail"]


def test_download_of_untouched_new_question_passes(admin_client, db):
    ids, _ = _dnd(admin_client)
    got = _round_trip(admin_client, ids["version"]["id"], _course(admin_client))
    assert _boards(db, got) == _boards(db, ids["version"]["id"])


def _body(admin_client, vid):
    doc, files = _read(admin_client.get(f"/api/versions/{vid}/archive").content)
    return {"document": doc, "files": [{"name": n, "size": len(b)} for n, b in sorted(files.items())]}


def _q(body, n):
    return body["document"]["blocks"][0]["sequences"][0]["items"][0]["questions"][n]


WHERE = "Block 1 › Sequence 1 › Item 1 › Question {n}: "


def _bad_key(q):
    q["board"]["zones"][0]["key"] = "Z1"


def _twice(q):
    q["board"]["zones"][1]["key"] = q["board"]["zones"][0]["key"]


def _gone(q):
    q["board"]["items"][0]["zones"] = ["zqqqqqqqq"]


BAD = [
    ("board on a numeric question", 5, lambda q, b: q.update(board=copy.deepcopy(_q(b, 0)["board"])),
     WHERE.format(n=6) + "board — only a drag-and-drop question has a board"),
    ("no board", 0, lambda q, b: q.update(board=None),
     WHERE.format(n=1) + "board — a drag-and-drop question needs its board"),
    ("options", 0, lambda q, b: q.update(options=[{"text": "a", "is_correct": True}]),
     WHERE.format(n=1) + "options — only a choice question has options"),
    ("bad key", 0, lambda q, b: _bad_key(q), WHERE.format(n=1) + "board.zones.0.key — "),
    ("key twice", 0, lambda q, b: _twice(q), WHERE.format(n=1) + "board — a key appears twice in the board"),
    ("zone gone", 0, lambda q, b: _gone(q), WHERE.format(n=1) + "board — zone no longer exists"),
    ("pdf background", 0, lambda q, b: q["board"]["background"].update(file="map.pdf"),
     WHERE.format(n=1) + "board.background.file — “map.pdf” must be a png, jpg, jpeg or gif file"),
    ("zero frame", 0, lambda q, b: q["board"].update(frame={"width": 0, "height": 5}),
     WHERE.format(n=1) + "board.frame.width — "),
    ("long item text", 0, lambda q, b: q["board"]["items"][0].update(text="x" * 501),
     WHERE.format(n=1) + "board.items.0.text — "),
    ("blank item", 0, lambda q, b: q["board"]["items"][0].update(text="\u200B "),
     WHERE.format(n=1) + "board — an item's text must not be empty"),
]


@pytest.mark.parametrize("name,n,change,reason", BAD, ids=[b[0] for b in BAD])
def test_check_refuses_bad_board(admin_client, source, name, n, change, reason):
    _, vid, _ = source
    body = _body(admin_client, vid)
    change(_q(body, n), body)
    reasons = _reasons(admin_client, _course(admin_client), body)
    assert any(r.startswith(reason) for r in reasons), reasons


def test_check_refuses_a_background_not_in_the_archive(admin_client, source):
    _, vid, _ = source
    body = _body(admin_client, vid)
    body["files"] = [f for f in body["files"] if f["name"] != "map.png"]
    reasons = _reasons(admin_client, _course(admin_client), body)
    assert reasons == ["The course links to files the archive does not hold: “map.png”."]


@pytest.mark.parametrize("fmt", [1, 2, 3])
def test_older_formats_still_upload(admin_client, db, fmt):
    from tests.test_version_clone import _build_full_source
    _, v, _ = _build_full_source(admin_client, db)
    doc, files = _read(admin_client.get(f"/api/versions/{v['id']}/archive").content)
    doc["format"] = fmt
    for b in doc["blocks"]:
        for s in b["sequences"]:
            for i in s["items"]:
                for q in i["questions"]:
                    assert (q.pop("text_kind"), q.pop("formula")) == ("plain", None)
                    if fmt < 3:
                        assert q.pop("board") is None
    got = _upload_saved(admin_client, doc, files)
    boards = _boards(db, got)
    assert boards and boards == _boards(db, v["id"]) and all(b is None for _, b in boards)


def test_build_rounds_and_clamps_zones(admin_client, db, source):
    _, vid, _ = source
    doc, files = _read(admin_client.get(f"/api/versions/{vid}/archive").content)
    zone = doc["blocks"][0]["sequences"][0]["items"][0]["questions"][0]["board"]["zones"][0]
    zone.update(x=-5, y=12.6, w=20000, h=1)
    got = _upload_saved(admin_client, doc, files)
    stored = _boards(db, got)[0][1]["zones"][0]
    assert (stored["x"], stored["y"], stored["w"], stored["h"]) == (0, 13, 10000, 100)
