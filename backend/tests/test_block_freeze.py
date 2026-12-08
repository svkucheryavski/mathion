"""Block publishing, Task 2: the freeze belongs to each block (spec B4)."""
from datetime import datetime, timezone

import pytest

from mathion.api.block_state import FROZEN
from mathion.models import Block, CourseVersion

ARCHIVED = "Archived versions are read-only"
NOW = datetime(2026, 12, 1, 9, 0, tzinfo=timezone.utc)


def _post(c, url, body):
    r = c.post(url, json=body)
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _subtree(c, block_id: int) -> dict:
    s = _post(c, f"/api/blocks/{block_id}/sequences", {"title": "S"})
    s2 = _post(c, f"/api/blocks/{block_id}/sequences", {"title": "S2"})
    page = _post(c, f"/api/sequences/{s}/items", {"title": "P", "type": "static_page", "content_md": "old"})
    quiz = _post(c, f"/api/sequences/{s}/items", {"title": "Q", "type": "quiz"})
    q = _post(c, f"/api/items/{quiz}/questions", {"text_md": "Q1", "type": "single_choice"})
    q2 = _post(c, f"/api/items/{quiz}/questions", {"text_md": "Q2", "type": "single_choice"})
    o = _post(c, f"/api/questions/{q}/options", {"text": "A", "is_correct": True})
    o2 = _post(c, f"/api/questions/{q}/options", {"text": "B", "is_correct": False})
    _post(c, f"/api/questions/{q2}/options", {"text": "A", "is_correct": True})
    return dict(b=block_id, s=s, s2=s2, page=page, quiz=quiz, q=q, q2=q2, o=o, o2=o2)


def _version_with_block_1_published(c, db) -> dict:
    """Block 1 published, block 2 not; both hold the same subtree."""
    course = c.post("/api/courses", json={"slug": "fz", "name": "C", "description": ""}).json()
    v = c.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()["id"]
    b1 = _post(c, f"/api/versions/{v}/blocks", {"title": "B1", "info": ""})
    b2 = _post(c, f"/api/versions/{v}/blocks", {"title": "B2", "info": ""})
    trees = {1: _subtree(c, b1), 2: _subtree(c, b2)}
    version = db.get(CourseVersion, v)
    version.state, version.published_at = "published", NOW
    db.get(Block, b1).published_at = NOW
    db.commit()
    return dict(v=v, trees=trees)


def _archive(db, vid):
    version = db.get(CourseVersion, vid)
    version.state, version.archived_at = "archived", NOW
    db.commit()


def _order(*ids):
    return {"order": [{"id": i, "order": n + 1} for n, i in enumerate(ids)]}


STRUCTURE = {
    "create_sequence": lambda t: ("post", f"/api/blocks/{t['b']}/sequences", {"title": "N"}),
    "delete_sequence": lambda t: ("delete", f"/api/sequences/{t['s2']}", None),
    "reorder_sequences": lambda t: ("post", f"/api/blocks/{t['b']}/sequences/reorder", _order(t["s2"], t["s"])),
    "create_item": lambda t: ("post", f"/api/sequences/{t['s']}/items", {"title": "N", "type": "quiz"}),
    "delete_item": lambda t: ("delete", f"/api/items/{t['page']}", None),
    "reorder_items": lambda t: ("post", f"/api/sequences/{t['s']}/items/reorder", _order(t["quiz"], t["page"])),
    "create_question": lambda t: ("post", f"/api/items/{t['quiz']}/questions", {"text_md": "N", "type": "single_choice"}),
    "delete_question": lambda t: ("delete", f"/api/questions/{t['q2']}", None),
    "reorder_questions": lambda t: ("post", f"/api/items/{t['quiz']}/questions/reorder", _order(t["q2"], t["q"])),
    "create_option": lambda t: ("post", f"/api/questions/{t['q']}/options", {"text": "C", "is_correct": False}),
    "delete_option": lambda t: ("delete", f"/api/options/{t['o2']}", None),
    "reorder_options": lambda t: ("post", f"/api/questions/{t['q']}/options/reorder", _order(t["o2"], t["o"])),
}

# Corrections: every field the published allow-lists keep.
CORRECTIONS = {
    "update_block": lambda t: ("patch", f"/api/blocks/{t['b']}", {"title": "New title", "info": "New info"}),
    "update_sequence": lambda t: ("patch", f"/api/sequences/{t['s']}", {"title": "New"}),
    "update_item": lambda t: ("patch", f"/api/items/{t['page']}", {"title": "New", "content_md": "new"}),
    "update_question": lambda t: ("patch", f"/api/questions/{t['q']}", {"text_md": "New", "explanation_md": "Why"}),
    "update_option": lambda t: ("patch", f"/api/options/{t['o2']}", {"text": "New", "is_correct": True}),
}


def _send(c, method, url, body):
    return getattr(c, method)(url, **({"json": body} if body is not None else {}))


@pytest.mark.parametrize("name", list(STRUCTURE))
def test_structure_is_frozen_in_a_published_block(admin_client, db, name):
    w = _version_with_block_1_published(admin_client, db)
    r = _send(admin_client, *STRUCTURE[name](w["trees"][1]))
    assert (r.status_code, r.json()["detail"]) == (409, FROZEN)


@pytest.mark.parametrize("name", list(STRUCTURE))
def test_structure_is_free_in_an_unpublished_block(admin_client, db, name):
    w = _version_with_block_1_published(admin_client, db)
    r = _send(admin_client, *STRUCTURE[name](w["trees"][2]))
    assert r.status_code in (200, 201, 204), r.text


@pytest.mark.parametrize("name", list(STRUCTURE))
def test_an_archived_version_refuses_structure_in_every_block(admin_client, db, name):
    w = _version_with_block_1_published(admin_client, db)
    _archive(db, w["v"])
    for n in (1, 2):
        r = _send(admin_client, *STRUCTURE[name](w["trees"][n]))
        assert (r.status_code, r.json()["detail"]) == (409, ARCHIVED), n


@pytest.mark.parametrize("name", list(CORRECTIONS))
@pytest.mark.parametrize("block", [1, 2])
def test_corrections_pass_in_both_blocks(admin_client, db, name, block):
    w = _version_with_block_1_published(admin_client, db)
    r = _send(admin_client, *CORRECTIONS[name](w["trees"][block]))
    assert r.status_code == 200, r.text


@pytest.mark.parametrize("name", list(CORRECTIONS))
def test_an_archived_version_refuses_corrections(admin_client, db, name):
    w = _version_with_block_1_published(admin_client, db)
    _archive(db, w["v"])
    for n in (1, 2):
        r = _send(admin_client, *CORRECTIONS[name](w["trees"][n]))
        assert r.status_code == 409, (n, r.text)


def test_block_level_routes(admin_client, db):
    w = _version_with_block_1_published(admin_client, db)
    v, b1 = w["v"], w["trees"][1]["b"]
    r = admin_client.post(f"/api/versions/{v}/blocks", json={"title": "B3", "info": ""})
    assert r.status_code == 201, r.text
    db.expire_all()
    others = [b.order for b in db.query(Block).filter(Block.version_id == v, Block.id != r.json()["id"])]
    assert r.json()["order"] > max(others)
    r1 = admin_client.delete(f"/api/blocks/{b1}")
    assert (r1.status_code, r1.json()["detail"]) == (409, FROZEN)
    assert admin_client.delete(f"/api/blocks/{r.json()['id']}").status_code == 204


def test_an_archived_version_takes_no_new_block(admin_client, db):
    w = _version_with_block_1_published(admin_client, db)
    _archive(db, w["v"])
    r = admin_client.post(f"/api/versions/{w['v']}/blocks", json={"title": "B3", "info": ""})
    assert (r.status_code, r.json()["detail"]) == (409, ARCHIVED)


def test_reorder_unpublished_only(admin_client, db):
    w = _version_with_block_1_published(admin_client, db)
    v, b1, b2 = w["v"], w["trees"][1]["b"], w["trees"][2]["b"]
    b3 = _post(admin_client, f"/api/versions/{v}/blocks", {"title": "B3", "info": ""})
    r = admin_client.post(f"/api/versions/{v}/blocks/reorder", json=_order(b1, b2, b3))
    assert (r.status_code, r.json()["detail"]) == (
        400, "Reorder list must name every unpublished block, and only those")
    # The values sent give the sequence only: b3 then b2.
    r = admin_client.post(f"/api/versions/{v}/blocks/reorder",
                          json={"order": [{"id": b3, "order": 50}, {"id": b2, "order": 70}]})
    assert r.status_code == 200, r.text
    db.expire_all()
    assert {b.id: b.order for b in db.query(Block).filter(Block.version_id == v)} == {b1: 1, b3: 2, b2: 3}


def test_copy_starts_unpublished(admin_client, db):
    w = _version_with_block_1_published(admin_client, db)
    r = admin_client.post(f"/api/versions/{w['v']}/duplicate", json={"label": "Copy"})
    assert r.status_code == 201, r.text
    db.expire_all()
    copy = db.get(CourseVersion, r.json()["id"])
    assert copy.state == "created"
    assert [b.published_at for b in db.query(Block).filter(Block.version_id == copy.id)] == [None, None]


def test_a_draft_reorder_stores_positions_not_the_values_sent(admin_client, db):
    course = admin_client.post("/api/courses", json={"slug": "dr", "name": "C", "description": ""}).json()
    v = admin_client.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()["id"]
    b1 = _post(admin_client, f"/api/versions/{v}/blocks", {"title": "B1", "info": ""})
    b2 = _post(admin_client, f"/api/versions/{v}/blocks", {"title": "B2", "info": ""})
    r = admin_client.post(f"/api/versions/{v}/blocks/reorder",
                          json={"order": [{"id": b2, "order": 50}, {"id": b1, "order": 70}]})
    assert r.status_code == 200, r.text
    db.expire_all()
    assert {b.id: b.order for b in db.query(Block).filter(Block.version_id == v)} == {b2: 1, b1: 2}


def test_a_reorder_naming_a_block_twice_is_refused(admin_client, db):
    w = _version_with_block_1_published(admin_client, db)
    v, b2 = w["v"], w["trees"][2]["b"]
    b3 = _post(admin_client, f"/api/versions/{v}/blocks", {"title": "B3", "info": ""})
    r = admin_client.post(f"/api/versions/{v}/blocks/reorder", json={"order": [
        {"id": b2, "order": 1}, {"id": b2, "order": 2}, {"id": b3, "order": 3}]})
    assert (r.status_code, r.json()["detail"]) == (
        400, "Reorder list must name every unpublished block, and only those")


def test_an_archived_version_refuses_block_delete_and_reorder(admin_client, db):
    w = _version_with_block_1_published(admin_client, db)
    v = w["v"]
    b3 = _post(admin_client, f"/api/versions/{v}/blocks", {"title": "B3", "info": ""})
    _archive(db, v)
    r = admin_client.delete(f"/api/blocks/{b3}")
    assert (r.status_code, r.json()["detail"]) == (409, ARCHIVED)
    r = admin_client.post(f"/api/versions/{v}/blocks/reorder", json=_order(w["trees"][2]["b"], b3))
    assert (r.status_code, r.json()["detail"]) == (409, ARCHIVED)


def test_a_reorder_past_the_largest_order_is_refused(admin_client, db):
    from mathion.api.lookups import INT4_MAX
    w = _version_with_block_1_published(admin_client, db)
    v, b1 = w["v"], w["trees"][1]["b"]
    db.get(Block, b1).order = INT4_MAX
    db.commit()
    r = admin_client.post(f"/api/versions/{v}/blocks/reorder", json=_order(w["trees"][2]["b"]))
    assert (r.status_code, r.json()["detail"]) == (409, "Cannot reorder: the order sequence is exhausted.")
