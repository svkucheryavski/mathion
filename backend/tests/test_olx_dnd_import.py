"""Drag-and-drop exercises through the OLX import routes: check, build and apply."""
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from xml.sax.saxutils import quoteattr

import pytest
from sqlalchemy import select

from mathion.api.asset_refs import student_may_get
from mathion.dnd.board import ITEM_KEY, ZONE_KEY
from mathion.models import Asset, AssetReference, Block, Item, Question, Sequence
from tests.test_image_size import _png
from tests.test_olx_routes import _admin_course, _upload, real_client  # noqa: F401  (fixture)

MAP = _png(400, 300)
GARBAGE = b"\x00" * len(MAP)
STATIC = [{"path": "map.png", "size": len(MAP), "skipped": None, "picture": {"width": 400, "height": 300, "rotated": False}}]
SUBMIT = "Drag-and-drop exercises now check on Submit, with the course's attempts; in Open edX each drop was checked: 1 exercise"


def _exercise(data=None, **attrs):
    data = data if data is not None else {
        "zones": [{"uid": "a", "title": "Lake", "x": 40, "y": 30, "width": 100, "height": 60}],
        "items": [{"displayName": "Water", "zones": ["a"]}, {"displayName": "H<sub>2</sub>O", "zones": []}],
        "targetImg": "/static/map.png", "displayLabels": True}
    raw = data if isinstance(data, str) else json.dumps(data)
    extra = "".join(f" {k}={quoteattr(v)}" for k, v in attrs.items())
    return f"<drag-and-drop-v2 display_name='Map'{extra} data={quoteattr(raw)}/>"


def _bundle(unit, attempts="2", static=STATIC):
    course = (f"<course display_name='Maps' max_attempts='{attempts}'><chapter display_name='Ch'>"
              f"<sequential display_name='S'><vertical display_name='Unit'>{unit}</vertical></sequential></chapter></course>")
    return {"files": {"course.xml": '<course url_name="r" org="o" course="c"/>', "course/r.xml": course},
            "static": static, "apps": []}


def _check(client, course_id, body):
    r = client.post(f"/api/courses/{course_id}/olx-import/check", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def _build(client, version_id, body):
    return client.post(f"/api/versions/{version_id}/olx-import/build", json={**body, "report": [], "date": "2026-12-15"})


def _questions(db, version_id):
    db.expire_all()
    return db.scalars(select(Question).join(Item).join(Sequence).join(Block)
                      .where(Block.version_id == version_id).order_by(Item.order, Question.order)).all()


def _texts(lines):
    return [line["text"] for line in lines]


def test_check_counts_the_exercise_and_links_its_picture(auth_client, db, test_user):
    course, _ = _admin_course(db, test_user)
    out = _check(auth_client, course.id, _bundle(_exercise()))
    assert out["summary"]["quizzes"] == 1
    assert "map.png" in out["linked"]
    assert SUBMIT in _texts(out["report"])
    assert not out["blocking"]


def test_build_writes_board_with_frame_from_the_draft_picture(auth_client, db, test_user):
    _, version = _admin_course(db, test_user)
    _upload(auth_client, version.id, "map.png", MAP)
    r = _build(auth_client, version.id, _bundle(_exercise()))
    assert r.status_code == 200, r.text
    [q] = _questions(db, version.id)
    assert q.type == "drag_and_drop"
    assert q.board["frame"] == {"width": 400, "height": 300}
    assert q.board["background"]["file"] == "map.png"
    assert [i["text_html"] for i in q.board["items"]][0] == "Water"
    assert "<math" in q.board["items"][1]["text_html"]
    assert all(ZONE_KEY.fullmatch(z["key"]) for z in q.board["zones"])
    assert all(ITEM_KEY.fullmatch(i["key"]) for i in q.board["items"])


def test_build_frame_follows_the_draft_picture_not_the_browser(auth_client, db, test_user):
    _, version = _admin_course(db, test_user)
    bigger = _png(800, 600)
    _upload(auth_client, version.id, "map.png", bigger)
    static = [{**STATIC[0], "size": len(bigger)}]           # the browser said 400 × 300
    r = _build(auth_client, version.id, _bundle(_exercise(), static=static))
    assert r.status_code == 200, r.text
    [q] = _questions(db, version.id)
    assert q.board["frame"] == {"width": 800, "height": 600}
    z = q.board["zones"][0]
    assert (z["x"], z["y"], z["w"], z["h"]) == (500, 500, 1250, 1000)


def test_build_links_the_background(auth_client, db, test_user):
    _, version = _admin_course(db, test_user)
    _upload(auth_client, version.id, "map.png", MAP)
    assert _build(auth_client, version.id, _bundle(_exercise())).status_code == 200
    [q] = _questions(db, version.id)
    asset_id = db.scalar(select(Asset.id).where(Asset.version_id == version.id, Asset.filename == "map.png"))
    assert db.scalar(select(AssetReference.id).where(AssetReference.question_id == q.id,
                                                     AssetReference.asset_id == asset_id)) is not None
    for block in db.scalars(select(Block).where(Block.version_id == version.id)):
        block.published_at = datetime.now(timezone.utc)
    db.flush()
    assert student_may_get(db, version.id, asset_id)


def test_build_refused_when_background_not_in_draft(auth_client, db, test_user):
    _, version = _admin_course(db, test_user)
    r = _build(auth_client, version.id, _bundle(_exercise()))
    assert r.status_code == 409
    assert "map.png" in r.json()["detail"]
    assert _questions(db, version.id) == []


def test_unreadable_draft_picture_imports_without_background(auth_client, db, test_user):
    _, version = _admin_course(db, test_user)
    _upload(auth_client, version.id, "map.png", GARBAGE)
    r = _build(auth_client, version.id, _bundle(_exercise()))
    assert r.status_code == 200, r.text
    [q] = _questions(db, version.id)
    assert q.board["background"] is None
    assert any("could not be read as a picture" in t for t in _texts(r.json()["report"]))


def test_skipped_exercise_does_not_stop_the_unit(auth_client, db, test_user):
    course, version = _admin_course(db, test_user)
    problem = ("<problem display_name='Quiz'><p>Pick.</p><multiplechoiceresponse><choicegroup>"
               "<choice correct='true'>a</choice><choice correct='false'>b</choice></choicegroup>"
               "</multiplechoiceresponse></problem>")
    body = _bundle(_exercise("{") + problem, static=[])
    out = _check(auth_client, course.id, body)
    assert any("“Map” was not imported: its data could not be read" in t for t in _texts(out["report"]))
    r = _build(auth_client, version.id, body)
    assert r.status_code == 200, r.text
    assert [q.type for q in _questions(db, version.id)] == ["single_choice"]


def test_unit_order_titles_and_attempts(auth_client, db, test_user):
    course, version = _admin_course(db, test_user)
    problem = ("<problem display_name='Quiz'><p>Pick.</p><multiplechoiceresponse><choicegroup>"
               "<choice correct='true'>a</choice><choice correct='false'>b</choice></choicegroup>"
               "</multiplechoiceresponse></problem>")
    unit = "<html display_name='Intro'><p>Read this.</p></html>" + _exercise() + problem.replace("<problem ", "<problem max_attempts='3' ")
    body = _bundle(unit)
    out = _check(auth_client, course.id, body)
    assert ("This quiz's own attempts setting (3) differs from the course's; "
            "Mathion uses one value per course version (2)") in _texts(out["report"])
    _upload(auth_client, version.id, "map.png", MAP)
    assert _build(auth_client, version.id, body).status_code == 200
    db.expire_all()
    items = db.scalars(select(Item).join(Sequence).join(Block).where(Block.version_id == version.id)
                       .order_by(Item.order)).all()
    assert [(i.type, i.title) for i in items] == [("static_page", "Intro"), ("quiz", "Map"), ("quiz", "Quiz")]
    assert re.fullmatch(r"[a-z0-9-]+", items[1].slug)
    assert [q.type for q in _questions(db, version.id)] == ["drag_and_drop", "single_choice"]


def test_check_uses_the_browser_picture_size(auth_client, db, test_user):
    course, _ = _admin_course(db, test_user)
    static = [{**STATIC[0], "picture": None}]
    out = _check(auth_client, course.id, _bundle(_exercise(), static=static))
    assert any("“map.png” could not be read as a picture" in t for t in _texts(out["report"]))
    assert "map.png" not in out["linked"]


# --- review round 1

ROTATED = "A JPEG background carries a rotation and shows unrotated; Open edX showed it rotated, so check the zone positions"
PICTURES = __import__("pathlib").Path(__file__).parent / "fixtures" / "pictures"


def _with(data_changes=None, **exercise_attrs):
    data = {"zones": [{"uid": "a", "title": "Lake", "x": 40, "y": 30, "width": 100, "height": 60}],
            "items": [{"displayName": "Water", "zones": ["a"]}], "targetImg": "/static/map.png", "displayLabels": True}
    data.update(data_changes or {})
    return _exercise(data, **exercise_attrs)


def test_build_reads_rotation_from_the_draft_picture(auth_client, db, test_user):
    _, version = _admin_course(db, test_user)
    jpeg = (PICTURES / "exif-6-mm.jpg").read_bytes()
    _upload(auth_client, version.id, "map.jpg", jpeg)
    static = [{"path": "map.jpg", "size": len(jpeg), "skipped": None, "picture": None}]   # the browser could not read it
    r = _build(auth_client, version.id, _bundle(_with({"targetImg": "/static/map.jpg"}), static=static))
    assert r.status_code == 200, r.text
    assert any(t.startswith(ROTATED) for t in _texts(r.json()["report"]))
    [q] = _questions(db, version.id)
    assert q.board["frame"] == {"width": 1656, "height": 451}


def test_check_uses_browser_size_and_rotation_by_draft_name(auth_client, db, test_user):
    course, _ = _admin_course(db, test_user)
    static = [{"path": "img/my map.png", "size": len(MAP), "skipped": None,
               "picture": {"width": 400, "height": 300, "rotated": True}}]
    # fits 400 wide; would reach past a 300-wide picture
    zone = {"uid": "a", "title": "Lake", "x": 350, "y": 10, "width": 40, "height": 40}
    out = _check(auth_client, course.id, _bundle(_with({"targetImg": "/static/img/my map.png", "zones": [zone]}),
                                                 static=static))
    texts = _texts(out["report"])
    assert "my-map.png" in out["linked"]
    assert any(t.startswith(ROTATED) for t in texts)
    assert not any("reached past the picture's edge" in t for t in texts)


def test_build_reads_an_upper_case_picture_name(auth_client, db, test_user):
    _, version = _admin_course(db, test_user)
    _upload(auth_client, version.id, "MAP.PNG", MAP)
    static = [{**STATIC[0], "path": "MAP.PNG"}]
    r = _build(auth_client, version.id, _bundle(_with({"targetImg": "/static/MAP.PNG"}), static=static))
    assert r.status_code == 200, r.text
    [q] = _questions(db, version.id)
    assert q.board["background"]["file"] == "map.png"            # stored names are cleaned to lower case
    assert q.board["frame"] == {"width": 400, "height": 300}


def test_picture_in_another_version_does_not_count(auth_client, db, test_user):
    course, version = _admin_course(db, test_user)
    from tests.test_olx_routes import _new_version
    other = _new_version(db, course, label="Other")
    _upload(auth_client, other.id, "map.png", MAP)
    r = _build(auth_client, version.id, _bundle(_with()))
    assert r.status_code == 409 and r.json()["detail"] == NOT_IN_DRAFT + "map.png"


def test_picture_arriving_during_the_build_refuses_it(auth_client, db, test_user, monkeypatch):
    import mathion.api.olx_import as olx_import
    _, version = _admin_course(db, test_user)
    real = olx_import.draft_pictures

    def before_upload(db_, version_id):
        pictures = real(db_, version_id)
        _upload(auth_client, version.id, "map.png", MAP)  # lands after the draft was read
        return pictures
    monkeypatch.setattr(olx_import, "draft_pictures", before_upload)
    r = _build(auth_client, version.id, _bundle(_with()))
    assert r.status_code == 409 and "map.png" in r.json()["detail"]
    assert _questions(db, version.id) == []


def test_only_the_pictures_boards_ask_for_are_read(auth_client, db, test_user, monkeypatch):
    import mathion.api.dnd_files as dnd_files
    from tests.test_olx_routes import BUILD, _upload_all
    _, version = _admin_course(db, test_user)
    _upload_all(auth_client, version.id)
    reads = []
    real = dnd_files.file_picture_info
    monkeypatch.setattr(dnd_files, "file_picture_info", lambda path: reads.append(path) or real(path))
    r = auth_client.post(f"/api/versions/{version.id}/olx-import/build", json=BUILD)
    assert r.status_code == 200, r.text
    assert reads and {Path(path).name for path in reads} == {"dnd-map.png"}   # never the page's picture or the PDF


def test_exercise_lines_carry_the_unit_place(auth_client, db, test_user):
    course, _ = _admin_course(db, test_user)
    out = _check(auth_client, course.id, _bundle(_exercise("{")))
    [line] = [ln for ln in out["report"] if "“Map” was not imported" in ln["text"]]
    assert line["where"] == "Ch › S › Unit"


@pytest.mark.parametrize("attrs", [{"max_attempts": "3"}, {"max_attempts": "0", "mode": "assessment"},
                                   {"max_attempts": "5", "mode": "assessment"}])
def test_exercise_attempts_get_no_per_exercise_line(auth_client, db, test_user, attrs):
    course, _ = _admin_course(db, test_user)
    out = _check(auth_client, course.id, _bundle(_with(**attrs)))
    assert not any("own attempts setting" in t for t in _texts(out["report"]))


# --- Codex round 1: the draft changes between reading its pictures and apply's lock

CHANGED = "These pictures changed in the draft while the import was being built: "
NOT_IN_DRAFT = "These files are linked from the course but are not in the draft as checked: "


def _race(real_client, version_id, body, monkeypatch, where, change):
    """A real build parked at `where` ("lock": before apply's lock; "read": after reading the draft) while change() runs."""
    import threading
    import mathion.api.olx_import as olx_import
    import mathion.olx.apply as apply_mod
    reached, release = threading.Event(), threading.Event()

    def park():
        reached.set()
        release.wait(30)
    if where == "lock":
        monkeypatch.setattr(apply_mod, "_before_lock", park)
    else:
        real = olx_import.draft_pictures
        monkeypatch.setattr(olx_import, "draft_pictures", lambda db_, vid: (real(db_, vid), park())[0])
    result = []
    t = threading.Thread(target=lambda: result.append(_build(real_client, version_id, body)))
    t.start()
    try:
        assert reached.wait(30)
        change()
    finally:
        release.set()                                  # never leave the build waiting into teardown
        t.join(60)
    assert not t.is_alive() and result
    return result[0]


def _asset_id(client, version_id, name):
    r = client.get(f"/api/versions/{version_id}/assets")
    assert r.status_code == 200, r.text
    return next(a["id"] for a in r.json() if a["filename"] == name)


def _replace(client, version_id, name, data):
    assert client.delete(f"/api/assets/{_asset_id(client, version_id, name)}").status_code == 204
    _upload(client, version_id, name, data)


def _two_pictures():
    a = {"zones": [{"uid": "a", "title": "A", "x": 10, "y": 10, "width": 50, "height": 50}],
         "items": [{"displayName": "One", "zones": ["a"]}], "targetImg": "/static/a.png", "displayLabels": True}
    b = {**a, "targetImg": "/static/b.png"}
    static = [{"path": n, "size": len(MAP), "skipped": None, "picture": {"width": 400, "height": 300, "rotated": False}}
              for n in ("a.png", "b.png")]
    return _bundle(_exercise(a) + _exercise(b), static=static)


def test_picture_replaced_before_the_lock_refuses_the_build(real_client, db, test_user, monkeypatch):
    _, version = _admin_course(db, test_user)
    _upload(real_client, version.id, "map.png", MAP)
    bigger = _png(800, 600)
    assert len(bigger) == len(MAP)                    # the planned size still matches
    r = _race(real_client, version.id, _bundle(_with()), monkeypatch, "lock",
              lambda: _replace(real_client, version.id, "map.png", bigger))
    assert r.status_code == 409 and r.json()["detail"] == CHANGED + "map.png; delete the unfinished draft and import again"
    assert _questions(db, version.id) == []


@pytest.mark.parametrize("where", ["read", "lock"])
def test_picture_replaced_by_a_same_size_file_refuses_the_build(real_client, db, test_user, monkeypatch, where):
    import struct
    from tests.test_image_size import _chunk
    _, version = _admin_course(db, test_user)
    _upload(real_client, version.id, "map.png", MAP)
    twin = b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", struct.pack(">IIBBBBB", 400, 300, 8, 6, 0, 0, 0)) + _chunk(b"IEND", b"")
    assert len(twin) == len(MAP) and twin != MAP       # same length, size and rotation; another file
    r = _race(real_client, version.id, _bundle(_with()), monkeypatch, where,
              lambda: _replace(real_client, version.id, "map.png", twin))
    assert r.status_code == 409 and r.json()["detail"] == CHANGED + "map.png; delete the unfinished draft and import again"


def test_picture_deleted_before_it_is_read_refuses_the_build(real_client, db, test_user, monkeypatch):
    course, version = _admin_course(db, test_user)
    from tests.test_olx_routes import _new_version
    other = _new_version(db, course, label="Other")
    _upload(real_client, other.id, "map.png", MAP)    # another version's file must not count
    _upload(real_client, version.id, "map.png", MAP)
    r = _race(real_client, version.id, _bundle(_with()), monkeypatch, "read",
              lambda: real_client.delete(f"/api/assets/{_asset_id(real_client, version.id, 'map.png')}"))
    assert r.status_code == 409 and r.json()["detail"].startswith(CHANGED + "map.png")
    assert _questions(db, version.id) == []


def test_unchanged_picture_builds_after_a_pause(real_client, db, test_user, monkeypatch):
    _, version = _admin_course(db, test_user)
    _upload(real_client, version.id, "map.png", MAP)
    r = _race(real_client, version.id, _bundle(_with()), monkeypatch, "lock", lambda: None)
    assert r.status_code == 200, r.text
    assert [q.board["frame"] for q in _questions(db, version.id)] == [{"width": 400, "height": 300}]


def test_rotation_only_change_refuses_the_build(real_client, db, test_user, monkeypatch):
    _, version = _admin_course(db, test_user)
    plain, turned = (PICTURES / "exif-1.jpg").read_bytes(), (PICTURES / "exif-2.jpg").read_bytes()
    assert len(plain) == len(turned)
    _upload(real_client, version.id, "map.jpg", plain)
    static = [{"path": "map.jpg", "size": len(plain), "skipped": None, "picture": None}]
    body = _bundle(_with({"targetImg": "/static/map.jpg"}), static=static)
    r = _race(real_client, version.id, body, monkeypatch, "lock", lambda: _replace(real_client, version.id, "map.jpg", turned))
    assert r.status_code == 409 and r.json()["detail"].startswith(CHANGED + "map.jpg")


@pytest.mark.parametrize("before, after", [(MAP, GARBAGE), (GARBAGE, MAP)])
def test_readability_change_refuses_the_build(real_client, db, test_user, monkeypatch, before, after):
    _, version = _admin_course(db, test_user)
    _upload(real_client, version.id, "map.png", before)
    r = _race(real_client, version.id, _bundle(_with()), monkeypatch, "lock",
              lambda: _replace(real_client, version.id, "map.png", after))
    assert r.status_code == 409 and r.json()["detail"].startswith(CHANGED + "map.png")


@pytest.mark.parametrize("changed", [("b.png",), ("a.png", "b.png")])
def test_every_changed_picture_is_named(real_client, db, test_user, monkeypatch, changed):
    _, version = _admin_course(db, test_user)
    for name in ("a.png", "b.png"):
        _upload(real_client, version.id, name, MAP)

    def change():
        for name in changed:
            _replace(real_client, version.id, name, _png(800, 600))
    r = _race(real_client, version.id, _two_pictures(), monkeypatch, "lock", change)
    assert r.status_code == 409
    assert r.json()["detail"] == CHANGED + ", ".join(changed) + "; delete the unfinished draft and import again"


def test_draft_pictures_reads_each_file_once(db, monkeypatch):
    import mathion.api.dnd_files as dnd_files
    reads = []
    monkeypatch.setattr(dnd_files, "file_picture_info", lambda path: reads.append(path))
    pictures = dnd_files.DraftPictures(7, ["a.png", "b.pdf"])
    assert (pictures["a.png"], pictures["a.png"], pictures["b.pdf"]) == (None, None, None)
    assert len(reads) == 1 and reads[0].endswith("a.png")
    assert "a.png" in pictures and "c.png" not in pictures and pictures.get("c.png", 5) == 5


@pytest.mark.parametrize("skipped_first", [True, False])
def test_skipped_exercise_picture_is_not_rechecked(real_client, db, test_user, monkeypatch, skipped_first):
    _, version = _admin_course(db, test_user)
    for name in ("a.png", "b.png"):
        _upload(real_client, version.id, name, MAP)
    skipped = _with({"targetImg": "/static/a.png", "feedback": {"start": 5}})   # skipped after its picture is read
    kept = _with({"targetImg": "/static/b.png"})
    static = [{"path": n, "size": len(MAP), "skipped": None, "picture": {"width": 400, "height": 300, "rotated": False}}
              for n in ("a.png", "b.png")]
    body = _bundle(skipped + kept if skipped_first else kept + skipped, static=static)

    def delete_a():
        assert real_client.delete(f"/api/assets/{_asset_id(real_client, version.id, 'a.png')}").status_code == 204
    r = _race(real_client, version.id, body, monkeypatch, "lock", delete_a)
    assert r.status_code == 200, r.text
    assert [q.board["background"]["file"] for q in _questions(db, version.id)] == ["b.png"]


def test_kept_exercise_with_an_unreadable_picture_is_rechecked(real_client, db, test_user, monkeypatch):
    _, version = _admin_course(db, test_user)
    _upload(real_client, version.id, "map.png", GARBAGE)
    r = _race(real_client, version.id, _bundle(_with()), monkeypatch, "lock",
              lambda: real_client.delete(f"/api/assets/{_asset_id(real_client, version.id, 'map.png')}"))
    assert r.status_code == 409 and r.json()["detail"].startswith(CHANGED + "map.png")


# --- whole-branch review


def test_unreadable_picture_whose_upload_failed_still_builds(auth_client, db, test_user):
    course, version = _admin_course(db, test_user)
    static = [{"path": "map.png", "size": len(GARBAGE), "skipped": None, "picture": None}]
    body = _bundle(_with(), static=static)
    check = _check(auth_client, course.id, body)
    unread = [t for t in _texts(check["report"]) if "could not be read" in t]
    assert unread and "map.png" not in check["linked"]
    r = _build(auth_client, version.id, body)          # the upload was refused, so the draft lacks map.png
    assert r.status_code == 200, r.text
    assert [t for t in _texts(r.json()["report"]) if "could not be read" in t] == unread
    assert [q.board["background"] for q in _questions(db, version.id)] == [None]


def _unreadable(*names):
    return [{"path": n, "size": len(GARBAGE), "skipped": None, "picture": None} for n in names]


@pytest.mark.parametrize("where", ["read", "lock"])
@pytest.mark.parametrize("skipped_first", [True, False])
def test_skipped_exercise_absent_picture_arriving_is_not_refused(real_client, db, test_user, monkeypatch, where,
                                                                 skipped_first):
    _, version = _admin_course(db, test_user)
    _upload(real_client, version.id, "b.png", MAP)
    skipped = _with({"targetImg": "/static/a.png", "feedback": {"start": 5}})
    kept = _with({"targetImg": "/static/b.png"})
    static = _unreadable("a.png") + [{"path": "b.png", "size": len(MAP), "skipped": None,
                                       "picture": {"width": 400, "height": 300, "rotated": False}}]
    body = _bundle(skipped + kept if skipped_first else kept + skipped, static=static)
    r = _race(real_client, version.id, body, monkeypatch, where, lambda: _upload(real_client, version.id, "a.png", MAP))
    assert r.status_code == 200, r.text


@pytest.mark.parametrize("arriving", [["b.png"], ["a.png", "b.png"]])
def test_every_board_absent_picture_is_rechecked(real_client, db, test_user, monkeypatch, arriving):
    _, version = _admin_course(db, test_user)
    body = _bundle(_with({"targetImg": "/static/a.png"}) + _with({"targetImg": "/static/b.png"}),
                   static=_unreadable("a.png", "b.png"))

    def upload():
        for name in arriving:
            _upload(real_client, version.id, name, MAP)
    r = _race(real_client, version.id, body, monkeypatch, "lock", upload)
    assert r.status_code == 409 and r.json()["detail"] == (CHANGED + ", ".join(arriving)
                                                          + "; delete the unfinished draft and import again")


@pytest.mark.parametrize("where", ["read", "lock"])
def test_unreadable_picture_arriving_during_the_build_is_refused(real_client, db, test_user, monkeypatch, where):
    _, version = _admin_course(db, test_user)
    static = [{"path": "map.png", "size": len(GARBAGE), "skipped": None, "picture": None}]
    r = _race(real_client, version.id, _bundle(_with(), static=static), monkeypatch, where,
              lambda: _upload(real_client, version.id, "map.png", MAP))
    assert r.status_code == 409 and r.json()["detail"].startswith(CHANGED + "map.png")


def test_kept_file_named_like_a_skipped_one_keeps_its_size(auth_client, db, test_user):
    course, _ = _admin_course(db, test_user)
    static = [{"path": "x/map.png", "size": len(MAP), "skipped": None, "picture": {"width": 400, "height": 300, "rotated": False}},
              {"path": "map.png", "size": 0, "skipped": "empty", "picture": None}]
    out = _check(auth_client, course.id, _bundle(_with({"targetImg": "/static/x/map.png"}), static=static))
    target = next(u["target"] for u in out["uploads"] if u["source"] == "x/map.png")
    assert target in out["linked"]
    assert not [t for t in _texts(out["report"]) if "past the picture's edge" in t or "could not be read" in t]


def test_background_deleted_before_the_lock_names_the_missing_file(real_client, db, test_user, monkeypatch):
    _, version = _admin_course(db, test_user)
    _upload(real_client, version.id, "map.png", MAP)
    r = _race(real_client, version.id, _bundle(_with()), monkeypatch, "lock",
              lambda: real_client.delete(f"/api/assets/{_asset_id(real_client, version.id, 'map.png')}"))
    assert r.status_code == 409 and r.json()["detail"] == NOT_IN_DRAFT + "map.png"


GRID = ('<svg xmlns="http://www.w3.org/2000/svg" width="260" height="120" data-producer="dndv2" data-cols="2" '
        'data-rows="1" data-zone_width="100" data-zone_height="80"><rect/></svg>')
DRAWN_NAME = "dnd-grid-2x1-100x80.png"


def _grid_body(count=1, draws=True):
    from urllib.parse import quote
    data = {"zones": [{"uid": "a", "title": "A", "x": 20, "y": 20, "width": 100, "height": 80}],
            "items": [{"displayName": "One", "zones": ["a"]}],
            "targetImg": "data:image/svg+xml," + quote(GRID, safe=""), "displayLabels": True}
    return {**_bundle(_exercise(data) * count, static=[]), "draws_pictures": draws}


def _drawn_bytes(out):
    import base64
    [entry] = out["generated"]
    assert entry["target"] == DRAWN_NAME
    return base64.b64decode(entry["data"])


def test_check_sends_the_drawn_picture(auth_client, db, test_user):
    course, _ = _admin_course(db, test_user)
    out = _check(auth_client, course.id, _grid_body())
    png = _drawn_bytes(out)
    assert png[:8] == b"\x89PNG\r\n\x1a\n"
    assert {"source": DRAWN_NAME, "target": DRAWN_NAME, "kind": "generated", "size": len(png)} in out["uploads"]
    assert DRAWN_NAME in out["linked"] and not out["blocking"]


def test_check_from_an_older_tab_draws_nothing(auth_client, db, test_user):
    course, _ = _admin_course(db, test_user)
    body = _grid_body()
    del body["draws_pictures"]
    out = _check(auth_client, course.id, body)
    assert out["generated"] == [] and out["uploads"] == []


def test_blocked_check_sends_no_drawn_picture(auth_client, db, test_user):
    course, _ = _admin_course(db, test_user)
    big = [{"path": f"f{n}.pdf", "size": 19 * 2**20, "skipped": None, "picture": None} for n in range(30)]
    out = _check(auth_client, course.id, {**_grid_body(), "static": big})
    assert out["blocking"] and out["generated"] == []


def test_lone_surrogate_picture_address_checks_without_an_error(auth_client, db, test_user):
    course, _ = _admin_course(db, test_user)
    data = {"zones": [{"uid": "a", "title": "A", "x": 20, "y": 20, "width": 100, "height": 80}],
            "items": [{"displayName": "One", "zones": ["a"]}], "targetImg": "data:image/svg+xml,\ud800"}
    out = _check(auth_client, course.id, {**_bundle(_exercise(data), static=[]), "draws_pictures": True})
    assert out["generated"] == []


def test_build_uses_the_uploaded_drawn_picture(auth_client, db, test_user, monkeypatch):
    import mathion.olx.apply as apply_mod
    course, version = _admin_course(db, test_user)
    body = _grid_body(count=3)
    _upload(auth_client, version.id, DRAWN_NAME, _drawn_bytes(_check(auth_client, course.id, body)))
    refreshed = []
    real = apply_mod.refresh_frame
    monkeypatch.setattr(apply_mod, "refresh_frame", lambda db_, vid, q: (refreshed.append(q.id), real(db_, vid, q)))
    r = _build(auth_client, version.id, body)
    assert r.status_code == 200, r.text
    qs = _questions(db, version.id)
    assert [q.board["background"]["file"] for q in qs] == [DRAWN_NAME] * 3
    assert qs[0].board["frame"] == {"width": 260, "height": 120}
    assert refreshed == []                               # verified by content, never read again
    asset_id = db.scalar(select(Asset.id).where(Asset.version_id == version.id, Asset.filename == DRAWN_NAME))
    assert db.scalar(select(AssetReference.id).where(AssetReference.question_id == qs[0].id,
                                                     AssetReference.asset_id == asset_id)) is not None
    assert any("drew it again from the zone grid" in t for t in _texts(r.json()["report"]))


def test_build_refused_when_the_drawn_picture_is_missing(auth_client, db, test_user):
    _, version = _admin_course(db, test_user)
    r = _build(auth_client, version.id, _grid_body())
    assert r.status_code == 409
    assert r.json()["detail"] == CHANGED + DRAWN_NAME + "; delete the unfinished draft and import again"
    assert _questions(db, version.id) == []


def test_build_refused_when_a_same_size_file_replaced_the_drawn_picture(auth_client, db, test_user):
    course, version = _admin_course(db, test_user)
    body = _grid_body()
    png = _drawn_bytes(_check(auth_client, course.id, body))
    _upload(auth_client, version.id, DRAWN_NAME, _png(260, 120)[:8] + b"\x00" * (len(png) - 8))
    r = _build(auth_client, version.id, body)
    assert r.status_code == 409 and r.json()["detail"].startswith(CHANGED + DRAWN_NAME)


def test_build_does_not_read_a_drawn_name_of_another_size(auth_client, db, test_user, monkeypatch):
    import mathion.olx.apply as apply_mod
    _, version = _admin_course(db, test_user)
    _upload(auth_client, version.id, DRAWN_NAME, _png(800, 600))
    reads = []
    real = apply_mod._read_start
    monkeypatch.setattr(apply_mod, "_read_start", lambda path, n: (reads.append(path), real(path, n))[1])
    r = _build(auth_client, version.id, _grid_body())
    assert r.status_code == 409 and r.json()["detail"].startswith(CHANGED + DRAWN_NAME)
    assert reads == []


def test_drawn_picture_arriving_after_the_draft_was_read_builds(real_client, db, test_user, monkeypatch):
    course, version = _admin_course(db, test_user)
    body = _grid_body()
    png = _drawn_bytes(_check(real_client, course.id, body))
    r = _race(real_client, version.id, body, monkeypatch, "read",
              lambda: _upload(real_client, version.id, DRAWN_NAME, png))
    assert r.status_code == 200, r.text
