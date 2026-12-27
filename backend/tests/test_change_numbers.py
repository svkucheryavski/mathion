"""Overwrite protection, Task 2: every authoring write raises the numbers (spec P2)."""
import io
import json
import tarfile

import pytest

from mathion.main import app
from mathion.models import Block, CourseAdmin, CourseVersion, Item, Sequence
from tests.test_archive_import_build import _course, _import
from tests.test_co_admin_run_access import all_routes
from tests.test_concurrency_draft_lock import WRITES, _tree
from tests.test_write_order import _statements
from tests.test_olx_routes import _admin_course, _build as _olx_build, _upload_all

NEW_COLUMNS = ("change_no", "changed_by_id", "changed_at")

SETTINGS = lambda t: ("patch", f"/api/versions/{t['v']}", {"label": "N"})   # noqa: E731
ALL_WRITES = {**WRITES, "version_settings": SETTINGS}


def _call(client, method, url, body):
    r = getattr(client, method)(url, **({"json": body} if body is not None else {}))
    assert r.status_code in (200, 201, 204), r.text
    return r


def _row(db, model, row_id):
    db.expire_all()
    return db.get(model, row_id)


def _tree_mark(db, vid):
    v = _row(db, CourseVersion, vid)
    return v.tree_change_no, v.tree_changed_by_id


@pytest.mark.parametrize("name", list(ALL_WRITES))
def test_every_write_raises_the_tree(admin_client, db, superuser, name):
    t = _tree(admin_client)
    before, _ = _tree_mark(db, t["v"])
    _call(admin_client, *ALL_WRITES[name](t))
    after, by = _tree_mark(db, t["v"])
    assert (after, by) == (before + 1, superuser.id)


# A write and the unit it raises: (model, key in the tree).
UNIT_OF = {
    "update_item": (Item, "page"),
    "update_block": (Block, "b2"),
    "update_sequence": (Sequence, "s2"),
    "create_question": (Item, "quiz"),
    "update_question": (Item, "quiz"),
    "delete_question": (Item, "quiz"),
    "reorder_questions": (Item, "quiz"),
    "create_option": (Item, "quiz"),
    "update_option": (Item, "quiz"),
    "delete_option": (Item, "quiz"),
    "reorder_options": (Item, "quiz"),
    "version_settings": (CourseVersion, "v"),
}


_CONTENT = ("blocks", "sequences", "items", "questions", "answer_options")


@pytest.mark.parametrize("name", list(ALL_WRITES))
def test_the_version_row_is_written_after_the_content(admin_client, name):
    t = _tree(admin_client)
    with _statements() as seen:
        _call(admin_client, *ALL_WRITES[name](t))
    writes = [s for s, _ in seen if s.startswith(("INSERT", "UPDATE", "DELETE"))]
    first_version = next(i for i, s in enumerate(writes) if s.startswith("UPDATE course_versions "))
    content = [i for i, s in enumerate(writes)
               if s.startswith(tuple(f"{verb} {t} " for verb in ("INSERT INTO", "UPDATE", "DELETE FROM") for t in _CONTENT))]
    assert all(i < first_version for i in content), writes


@pytest.mark.parametrize("name", list(UNIT_OF))
def test_unit_writes_raise_their_unit(admin_client, db, superuser, name):
    t = _tree(admin_client)
    model, key = UNIT_OF[name]
    before = _row(db, model, t[key]).change_no
    _call(admin_client, *ALL_WRITES[name](t))
    row = _row(db, model, t[key])
    assert (row.change_no, row.changed_by_id) == (before + 1, superuser.id)


def test_other_writes_leave_the_units_alone(admin_client, db):
    t = _tree(admin_client)
    units = [(Item, t["page"]), (Item, t["quiz"]), (Block, t["b"]), (Sequence, t["s"]), (CourseVersion, t["v"])]
    before = [_row(db, m, i).change_no for m, i in units]
    for name in ("reorder_blocks", "reorder_sequences", "reorder_items", "create_block", "create_sequence",
                 "create_item"):
        _call(admin_client, *WRITES[name](t))
    assert [_row(db, m, i).change_no for m, i in units] == before


def test_a_settings_save_without_a_field_raises_nothing(admin_client, db):
    t = _tree(admin_client)
    v = _row(db, CourseVersion, t["v"])
    before = (v.change_no, v.tree_change_no)
    _call(admin_client, "patch", f"/api/versions/{t['v']}", {})
    v = _row(db, CourseVersion, t["v"])
    assert (v.change_no, v.tree_change_no) == before


@pytest.mark.parametrize("name,model", [("create_block", Block), ("create_sequence", Sequence), ("create_item", Item)])
def test_created_rows_name_their_creator_at_zero(admin_client, db, superuser, name, model):
    t = _tree(admin_client)
    r = _call(admin_client, *WRITES[name](t))
    row = _row(db, model, r.json()["id"])
    assert (row.change_no, row.changed_by_id) == (0, superuser.id)
    assert row.changed_at is not None
    assert row.other_change_no is None


def _marks(db, vid):
    """Every unit's six facts in a version, by kind and order."""
    db.expire_all()
    v = db.get(CourseVersion, vid)
    six = lambda r, p="": tuple(getattr(r, f"{p}{c}") for c in (  # noqa: E731
        "change_no", "changed_by_id", "changed_at", "other_change_no", "other_changed_by_id", "other_changed_at"))
    out: dict[tuple, tuple] = {("version",): six(v), ("tree",): six(v, "tree_")}
    for b in db.query(Block).filter(Block.version_id == vid):
        out[("block", b.order)] = six(b)
        for s in db.query(Sequence).filter(Sequence.block_id == b.id):
            out[("sequence", b.order, s.order)] = six(s)
            for i in db.query(Item).filter(Item.sequence_id == s.id):
                out[("item", b.order, s.order, i.order)] = six(i)
    return out


def test_a_copy_starts_at_zero_with_the_copier(co_admin_course, db):
    w = co_admin_course
    item = db.query(Item).join(Sequence).join(Block).filter(Block.version_id == w.version.id).first()
    r = w.main_client.patch(f"/api/items/{item.id}", json={"title": "Edited"})
    assert r.status_code == 200, r.text
    source_before = _marks(db, w.version.id)
    assert source_before[("tree",)][0] == 1

    dup = w.co_client.post(f"/api/versions/{w.version.id}/duplicate", json={"label": "Dup"})
    assert dup.status_code == 201, dup.text
    copied = _marks(db, dup.json()["id"])
    assert len(copied) == len(source_before)
    for key, facts in copied.items():
        no, by, at, other_no, other_by, other_at = facts
        assert (no, by, other_no, other_by, other_at) == (0, w.co.id, None, None, None), key
        assert at is not None, key
    assert _marks(db, w.version.id) == source_before

    fresh = w.co_client.post(f"/api/courses/{w.course.id}/versions",
                             json={"label": "C2", "info_md": "", "copy_assets_from": w.version.id})
    assert fresh.status_code == 201, fresh.text
    marks = _marks(db, fresh.json()["id"])
    assert set(marks) == {("version",), ("tree",)}
    assert all(m[:2] == (0, w.co.id) for m in marks.values())


def test_state_changes_and_files_raise_nothing(admin_client, db):
    t = _tree(admin_client)
    v = t["v"]
    # Publishable first: no empty block, sequence or question.
    for name in ("delete_block", "delete_sequence", "delete_question"):
        _call(admin_client, *WRITES[name](t))
    before = _marks(db, v)
    up = admin_client.post(f"/api/versions/{v}/assets", files={"file": ("a.png", io.BytesIO(b"png"), "image/png")})
    assert up.status_code == 201, up.text
    steps = [
        ("post", f"/api/versions/{v}/render", {"content_md": "x"}),
        ("delete", f"/api/assets/{up.json()['id']}", None),
        ("post", f"/api/blocks/{t['b']}/publish", None),
        ("post", f"/api/blocks/{t['b']}/unpublish", None),
        ("post", f"/api/blocks/{t['b']}/publish", None),
        ("post", f"/api/versions/{v}/disable", None),
        ("post", f"/api/versions/{v}/enable", None),
        ("post", f"/api/versions/{v}/archive", None),
    ]
    for step in steps:
        _call(admin_client, *step)
        assert _marks(db, v) == before, step


def test_builds_raise_the_draft(admin_client, auth_client, db, superuser, test_user):
    # The Open edX build, by test_user.
    _, version = _admin_course(db, test_user)
    _upload_all(auth_client, version.id)
    r = _olx_build(auth_client, version.id)
    assert r.status_code == 200, r.text
    _assert_built(db, version.id, test_user.id)

    # The archive build, by the superuser, of a course that two people changed.
    t = _tree(admin_client)
    _call(admin_client, *WRITES["update_item"](t))
    doc, blobs = _download(admin_client, t["v"])
    vid, r = _import(admin_client, _course(admin_client), doc, blobs)
    assert r.status_code == 200, r.text
    _assert_built(db, vid, superuser.id)


def _assert_built(db, vid, user_id):
    marks = _marks(db, vid)
    tree, settings = marks.pop(("tree",)), marks.pop(("version",))
    assert tree[:2] == (1, user_id)
    assert settings[:2] == (1, user_id)
    assert marks, "the build wrote no rows"
    assert all(m[:2] == (0, user_id) and m[2] is not None for m in marks.values())


def _download(client, vid):
    r = client.get(f"/api/versions/{vid}/archive")
    assert r.status_code == 200, r.text
    tar = tarfile.open(fileobj=io.BytesIO(r.content), mode="r:gz")
    doc = json.loads(tar.extractfile("mathion-course.json").read())
    blobs = {m.name.removeprefix("assets/"): tar.extractfile(m).read()
             for m in tar.getmembers() if m.name.startswith("assets/")}
    return doc, blobs


def test_the_archive_carries_no_numbers(admin_client, db, superuser, make_user, student_client_for):
    t = _tree(admin_client)
    other = make_user(email="other@example.com", full_name="Other Person")
    course_id = _row(db, CourseVersion, t["v"]).course_id
    db.add(CourseAdmin(course_id=course_id, user_id=other.id, role="co"))
    db.commit()
    other_client = student_client_for(other.email)
    _call(admin_client, *WRITES["update_item"](t))
    _call(other_client, "patch", f"/api/items/{t['page']}", {"title": "By other"})
    _call(other_client, *SETTINGS(t))
    assert _row(db, CourseVersion, t["v"]).tree_change_no > 1

    r = admin_client.get(f"/api/versions/{t['v']}/archive")
    assert r.status_code == 200, r.text
    with tarfile.open(fileobj=io.BytesIO(r.content), mode="r:gz") as tar:
        raw = tar.extractfile("mathion-course.json").read().decode()
    assert not any(c in raw for c in NEW_COLUMNS), "the archive names a change-number column"

    doc, blobs = _download(admin_client, t["v"])
    vid, r = _import(admin_client, _course(admin_client), doc, blobs)
    assert r.status_code == 200, r.text
    _assert_built(db, vid, superuser.id)


# Authoring write routes: raising, not raising by design, and the student's own.
RAISES = {
    ("POST", "/api/versions/{version_id}/blocks"), ("PATCH", "/api/blocks/{block_id}"),
    ("DELETE", "/api/blocks/{block_id}"), ("POST", "/api/versions/{version_id}/blocks/reorder"),
    ("POST", "/api/blocks/{block_id}/sequences"), ("PATCH", "/api/sequences/{sequence_id}"),
    ("DELETE", "/api/sequences/{sequence_id}"), ("POST", "/api/blocks/{block_id}/sequences/reorder"),
    ("POST", "/api/sequences/{sequence_id}/items"), ("PATCH", "/api/items/{item_id}"),
    ("DELETE", "/api/items/{item_id}"), ("POST", "/api/sequences/{sequence_id}/items/reorder"),
    ("POST", "/api/items/{item_id}/questions"), ("PATCH", "/api/questions/{question_id}"),
    ("DELETE", "/api/questions/{question_id}"), ("POST", "/api/items/{item_id}/questions/reorder"),
    ("PATCH", "/api/questions/{question_id}/board"),     # its numbers: tests/test_dnd_api.py
    ("POST", "/api/questions/{question_id}/options"), ("PATCH", "/api/options/{option_id}"),
    ("DELETE", "/api/options/{option_id}"), ("POST", "/api/questions/{question_id}/options/reorder"),
    ("PATCH", "/api/versions/{version_id}"),
    ("POST", "/api/courses/{course_id}/versions"), ("POST", "/api/versions/{version_id}/duplicate"),
    ("POST", "/api/versions/{version_id}/archive-import/build"), ("POST", "/api/versions/{version_id}/olx-import/build"),
}
RAISES_NOTHING = {
    ("POST", "/api/blocks/{block_id}/publish"), ("POST", "/api/versions/{version_id}/archive"),
    ("POST", "/api/blocks/{block_id}/unpublish"), ("POST", "/api/versions/{version_id}/disable"),
    ("POST", "/api/versions/{version_id}/enable"), ("POST", "/api/versions/{version_id}/render"),
    ("DELETE", "/api/versions/{version_id}"), ("POST", "/api/versions/{version_id}/assets"),
    ("DELETE", "/api/assets/{asset_id}"), ("POST", "/api/versions/{version_id}/archive-import/files"),
    ("POST", "/api/versions/{version_id}/olx-import/discard"),
}
STUDENT = {("POST", "/api/items/{item_id}/submit"), ("POST", "/api/items/{item_id}/track"),
           ("POST", "/api/items/{item_id}/finish")}
PREFIXES = ("/api/versions/", "/api/blocks/", "/api/sequences/", "/api/items/", "/api/questions/",
            "/api/options/", "/api/assets/")


def test_every_authoring_write_route_is_covered():
    found = {(m, p) for m, p in all_routes(app)
             if m not in ("GET", "HEAD") and p.startswith(PREFIXES)}
    found.add(("POST", "/api/courses/{course_id}/versions"))
    assert found == RAISES | RAISES_NOTHING | STUDENT
    assert not RAISES & RAISES_NOTHING


# Block publishing, Task 2: a write inside a block raises that block's subtree number.
INSIDE_BLOCK = {name: "b" for name in WRITES if name.split("_")[1] in (
    "sequence", "sequences", "item", "items", "question", "questions", "option", "options")}
INSIDE_BLOCK["update_block"] = "b2"


def _subtree_no(db, block_id):
    return _row(db, Block, block_id).tree_change_no


@pytest.mark.parametrize("name", list(INSIDE_BLOCK))
def test_every_write_inside_a_block_raises_its_subtree_number(admin_client, db, superuser, name):
    t = _tree(admin_client)
    mine = t[INSIDE_BLOCK[name]]
    other = t["b2"] if mine == t["b"] else t["b"]
    before = (_subtree_no(db, mine), _subtree_no(db, other))
    _call(admin_client, *WRITES[name](t))
    assert (_subtree_no(db, mine), _subtree_no(db, other)) == (before[0] + 1, before[1])
    assert _row(db, Block, mine).tree_changed_by_id == superuser.id


def test_an_app_upload_raises_its_block(admin_client, db):
    t = _tree(admin_client)
    up = admin_client.post(f"/api/versions/{t['v']}/assets",
                           files={"file": ("a.js", io.BytesIO(b"x"), "text/javascript")})
    assert up.status_code == 201, up.text
    app_item = _call(admin_client, "post", f"/api/sequences/{t['s']}/items",
                     {"title": "App", "type": "interactive_app"}).json()["id"]
    before = (_subtree_no(db, t["b"]), _subtree_no(db, t["b2"]))
    _call(admin_client, "patch", f"/api/items/{app_item}", {"script_url": "a.js"})
    assert (_subtree_no(db, t["b"]), _subtree_no(db, t["b2"])) == (before[0] + 1, before[1])


@pytest.mark.parametrize("name", ["version_settings", "create_block", "reorder_blocks"])
def test_version_level_writes_leave_the_blocks_alone(admin_client, db, name):
    t = _tree(admin_client)
    before = (_subtree_no(db, t["b"]), _subtree_no(db, t["b2"]))
    _call(admin_client, *ALL_WRITES[name](t))
    assert (_subtree_no(db, t["b"]), _subtree_no(db, t["b2"])) == before


def test_a_new_block_starts_its_subtree_at_zero(admin_client, db, superuser):
    t = _tree(admin_client)
    r = _call(admin_client, *WRITES["create_block"](t))
    block = _row(db, Block, r.json()["id"])
    assert (block.tree_change_no, block.tree_changed_by_id) == (0, superuser.id)
