"""Block publishing, Task 3: a version is published block by block (spec B2)."""

from sqlalchemy import select, text

from mathion.api.block_state import ARCHIVED
from mathion.api.change_marks import BASE_HEADER, SETTINGS_BASE_HEADER
from mathion.models import AssetReference, Block, CourseVersion, Item
from mathion.models_auth import User

ALREADY = "This block is already published."


def _post(c, url, body):
    r = c.post(url, json=body)
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _version(c, slug="bp"):
    course = c.post("/api/courses", json={"slug": slug, "name": "C", "description": ""}).json()
    return c.post(f"/api/courses/{course['id']}/versions", json={"label": "L", "info_md": ""}).json()["id"]


def _block(c, v, title, content="hello"):
    """A block with one sequence and one page: publishable."""
    b = _post(c, f"/api/versions/{v}/blocks", {"title": title, "info": ""})
    s = _post(c, f"/api/blocks/{b}/sequences", {"title": f"S {title}"})
    page = _post(c, f"/api/sequences/{s}/items", {"title": f"P {title}", "type": "static_page", "content_md": content})
    return b, page


def _publish(c, block_id, headers=None):
    return c.post(f"/api/blocks/{block_id}/publish", headers=headers or {})


def _fresh(db, model, row_id):
    db.expire_all()
    return db.get(model, row_id)


def test_publish_first_block(admin_client, db):
    v = _version(admin_client)
    b1, _ = _block(admin_client, v, "B1")
    _block(admin_client, v, "B2")
    r = _publish(admin_client, b1)
    assert r.status_code == 200, r.text
    assert r.json()["state"] == "published" and r.json()["published_at"]
    block = _fresh(db, Block, b1)
    assert block.published_at is not None and block.order == 1
    assert _fresh(db, CourseVersion, v).published_at is not None


def test_publish_out_of_order_refused(admin_client, db):
    v = _version(admin_client)
    _block(admin_client, v, "Matrices")
    b2, _ = _block(admin_client, v, "B2")
    r = _publish(admin_client, b2)
    assert (r.status_code, r.json()["detail"]) == (409, 'Publish block 1 "Matrices" first.')
    assert _fresh(db, Block, b2).published_at is None
    assert _fresh(db, CourseVersion, v).state == "created"


def test_stale_editor_refused(admin_client, db):
    v = _version(admin_client)
    b1, _ = _block(admin_client, v, "B1")
    b2, _ = _block(admin_client, v, "Matrices")
    b3, _ = _block(admin_client, v, "B3")
    assert _publish(admin_client, b1).status_code == 200
    assert _publish(admin_client, b2).status_code == 200
    _fresh(db, Block, b2).published_at = None          # unpublished meanwhile (Task 4's route)
    db.commit()
    r = _publish(admin_client, b3)
    assert (r.status_code, r.json()["detail"]) == (409, 'Publish block 2 "Matrices" first.')


def test_checks_per_block(admin_client, db):
    v = _version(admin_client)
    b1, _ = _block(admin_client, v, "B1")
    bare = _post(admin_client, f"/api/versions/{v}/blocks", {"title": "Bare", "info": ""})
    # Incomplete content in a later block does not stop this one.
    assert _publish(admin_client, b1).status_code == 200
    r = _publish(admin_client, bare)
    assert (r.status_code, r.json()["detail"]) == (
        409, "Block 'Bare' has no sequences. Every block must have at least one sequence to publish.")
    s = _post(admin_client, f"/api/blocks/{bare}/sequences", {"title": "Empty"})
    r = _publish(admin_client, bare)
    assert (r.status_code, r.json()["detail"]) == (
        409, "Sequence 'Empty' has no items. Every sequence must have at least one item to publish.")
    _post(admin_client, f"/api/sequences/{s}/items", {"title": "Quiz", "type": "quiz"})
    r = _publish(admin_client, bare)
    assert (r.status_code, r.json()["detail"]) == (
        409, "Quiz 'Quiz' has no questions. Every quiz must have at least one question to publish.")
    assert _fresh(db, Block, bare).published_at is None


def test_order_after_gap(admin_client, db):
    v = _version(admin_client)
    b1, _ = _block(admin_client, v, "B1")
    b2, _ = _block(admin_client, v, "B2")
    assert _publish(admin_client, b1).status_code == 200
    assert _publish(admin_client, b2).status_code == 200
    _fresh(db, Block, b2).order = 3                    # an old gap
    db.commit()
    b3, _ = _block(admin_client, v, "B3")
    _fresh(db, Block, b3).order = 9
    db.commit()
    assert _publish(admin_client, b3).status_code == 200
    assert _fresh(db, Block, b3).order == 4


def test_the_named_block_is_numbered_by_position(admin_client, db):
    v = _version(admin_client)
    b1, _ = _block(admin_client, v, "B1")
    b2, _ = _block(admin_client, v, "B2")
    assert _publish(admin_client, b1).status_code == 200
    assert _publish(admin_client, b2).status_code == 200
    _fresh(db, Block, b2).order = 3                    # an old gap: stored orders 1 and 3
    db.commit()
    _block(admin_client, v, "Third")
    b4, _ = _block(admin_client, v, "B4")
    r = _publish(admin_client, b4)
    assert (r.status_code, r.json()["detail"]) == (409, 'Publish block 3 "Third" first.')


def test_every_publish_bumps_content_updated_at(admin_client, db):
    v = _version(admin_client)
    b1, _ = _block(admin_client, v, "B1")
    b2, _ = _block(admin_client, v, "B2")
    assert _publish(admin_client, b1).status_code == 200
    before = _fresh(db, CourseVersion, v).content_updated_at
    assert _publish(admin_client, b2).status_code == 200
    assert _fresh(db, CourseVersion, v).content_updated_at > before


def test_order_fixed_after_publish(admin_client, db):
    v = _version(admin_client)
    b1, _ = _block(admin_client, v, "B1")
    b2, _ = _block(admin_client, v, "B2")
    b3, _ = _block(admin_client, v, "B3")
    assert _publish(admin_client, b1).status_code == 200
    r = admin_client.post(f"/api/versions/{v}/blocks/reorder",
                          json={"order": [{"id": b3, "order": 1}, {"id": b2, "order": 2}]})
    assert r.status_code == 200, r.text
    assert _fresh(db, Block, b1).order == 1
    assert _publish(admin_client, b3).status_code == 200
    assert (_fresh(db, Block, b1).order, _fresh(db, Block, b3).order, _fresh(db, Block, b2).order) == (1, 2, 3)


def _advisory_waiters(probe) -> int:
    probe.rollback()
    return probe.execute(text(
        "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND NOT granted"
        " AND database = (SELECT oid FROM pg_database WHERE datname = current_database())")).scalar()


def test_two_publishes_at_once(concurrency, admin_client, db):
    import time
    from fastapi import HTTPException
    from mathion.api import advisory
    from mathion.api.versions import publish_block
    v = _version(admin_client)
    b1, _ = _block(admin_client, v, "B1")
    holder, sa, sb, probe = concurrency.make_sessions(4)
    advisory.advisory_xact_lock(holder, advisory.LOCK_NS_VERSION_INFO, v)   # both must queue behind it
    results: list = []

    def run(session):
        user = session.execute(select(User).where(User.email == "admin@example.com")).scalar_one()
        try:
            publish_block(b1, db=session, user=user)
            results.append("ok")
        except HTTPException as exc:
            session.rollback()
            results.append((exc.status_code, exc.detail))

    try:
        for s in (sa, sb):
            concurrency.spawn(run, s)
        deadline = time.monotonic() + 5
        while _advisory_waiters(probe) < 2 and time.monotonic() < deadline:
            time.sleep(0.02)
        assert _advisory_waiters(probe) == 2, "both publishes should wait on the version's lock"
    finally:
        holder.rollback()
    for t in concurrency.threads:
        t.join(timeout=15)
    assert sorted(results, key=str) == sorted(["ok", (409, ALREADY)], key=str)
    block = _fresh(db, Block, b1)
    assert block.published_at is not None and block.order == 1


def _two_admins(co_admin_course):
    w = co_admin_course
    return w, w.draft.id, w.main_client, w.co_client


def test_publish_asks_on_block_change(co_admin_course, db):
    w, v, main, co = _two_admins(co_admin_course)
    b1, page = _block(main, v, "B1")
    base = _fresh(db, Block, b1).tree_change_no
    assert co.patch(f"/api/items/{page}", json={"content_md": "edited"}).status_code == 200
    r = _publish(main, b1, {BASE_HEADER: str(base)})
    assert r.status_code == 412, r.text
    assert (r.json()["error_code"], r.json()["unit"], r.json()["by"]) == ("changed_elsewhere", "block", "Co Admin")
    assert _fresh(db, Block, b1).published_at is None


def test_no_ask_for_other_block(co_admin_course, db):
    w, v, main, co = _two_admins(co_admin_course)
    b1, _ = _block(main, v, "B1")
    _, other_page = _block(main, v, "B2")
    base = _fresh(db, Block, b1).tree_change_no
    assert co.patch(f"/api/items/{other_page}", json={"content_md": "edited"}).status_code == 200
    assert _publish(main, b1, {BASE_HEADER: str(base)}).status_code == 200


def test_first_block_checks_settings(co_admin_course, db):
    w, v, main, co = _two_admins(co_admin_course)
    b1, _ = _block(main, v, "B1")
    b2, _ = _block(main, v, "B2")
    settings = _fresh(db, CourseVersion, v).change_no
    assert co.patch(f"/api/versions/{v}", json={"label": "Renamed"}).status_code == 200
    r = _publish(main, b1, {SETTINGS_BASE_HEADER: str(settings)})
    assert (r.status_code, r.json()["unit"]) == (412, "settings")
    assert _publish(main, b1).status_code == 200
    # Later blocks: the settings are frozen already, so the header is ignored.
    assert _publish(main, b2, {SETTINGS_BASE_HEADER: "0"}).status_code == 200


def test_bad_settings_header_is_400(admin_client):
    v = _version(admin_client)
    b1, _ = _block(admin_client, v, "B1")
    r = _publish(admin_client, b1, {SETTINGS_BASE_HEADER: "x1"})
    assert (r.status_code, r.json()["detail"]) == (400, "Bad X-Mathion-Settings-Base header")


def test_publish_raises_nothing(admin_client, db):
    v = _version(admin_client)
    b1, _ = _block(admin_client, v, "B1")
    version, block = _fresh(db, CourseVersion, v), _fresh(db, Block, b1)
    before = (version.change_no, version.tree_change_no, block.change_no, block.tree_change_no)
    assert _publish(admin_client, b1).status_code == 200
    version, block = _fresh(db, CourseVersion, v), _fresh(db, Block, b1)
    assert (version.change_no, version.tree_change_no, block.change_no, block.tree_change_no) == before


def test_publish_renders_block_and_first_info(admin_client, db, asset_tmpdir):
    import io
    v = _version(admin_client)
    up = admin_client.post(f"/api/versions/{v}/assets", files={"file": ("a.png", io.BytesIO(b"png"), "image/png")})
    assert up.status_code == 201, up.text
    b1, p1 = _block(admin_client, v, "B1", "![x](a.png)")
    b2, p2 = _block(admin_client, v, "B2", "two")
    assert admin_client.patch(f"/api/versions/{v}", json={"info_md": "![i](a.png)"}).status_code == 200
    db.execute(Item.__table__.update().values(content_html="stale"))
    db.execute(CourseVersion.__table__.update().where(CourseVersion.id == v).values(info_html="stale"))
    db.execute(AssetReference.__table__.delete())
    db.commit()
    assert _publish(admin_client, b1).status_code == 200
    assert "stale" not in _fresh(db, Item, p1).content_html
    assert _fresh(db, Item, p2).content_html == "stale"          # the later block is not rendered yet
    assert "stale" not in _fresh(db, CourseVersion, v).info_html
    owners = {(r.item_id, r.info_version_id) for r in db.query(AssetReference)}
    assert owners == {(p1, None), (None, v)}
    db.execute(CourseVersion.__table__.update().where(CourseVersion.id == v).values(info_html="stale"))
    db.commit()
    assert _publish(admin_client, b2).status_code == 200
    assert _fresh(db, Item, p2).content_html != "stale"
    assert _fresh(db, CourseVersion, v).info_html == "stale"     # the info is rendered on the first block only


def test_archived_or_disabled_refused(admin_client, db):
    v = _version(admin_client)
    b1, _ = _block(admin_client, v, "B1")
    b2, _ = _block(admin_client, v, "B2")
    assert _publish(admin_client, b1).status_code == 200
    assert _publish(admin_client, b1).json()["detail"] == ALREADY
    assert admin_client.post(f"/api/versions/{v}/disable").status_code == 200
    assert _publish(admin_client, b2).status_code == 403
    assert admin_client.post(f"/api/versions/{v}/enable").status_code == 200
    assert admin_client.post(f"/api/versions/{v}/archive").status_code == 200
    r = _publish(admin_client, b2)
    assert (r.status_code, r.json()["detail"]) == (409, ARCHIVED)


def test_a_co_admin_may_publish(co_admin_course, db):
    w, v, main, co = _two_admins(co_admin_course)
    b1, _ = _block(main, v, "B1")
    assert _publish(co, b1).status_code == 200


def test_old_route_gone(admin_client):
    v = _version(admin_client)
    _block(admin_client, v, "B1")
    assert admin_client.post(f"/api/versions/{v}/publish").status_code in (404, 405)


def test_a_refused_caller_takes_no_lock(admin_client, auth_client, db, monkeypatch):
    from tests.conftest import record_lock_calls
    v = _version(admin_client)
    b1, _ = _block(admin_client, v, "B1")
    events = record_lock_calls(monkeypatch)
    assert _publish(auth_client, b1).status_code == 403
    assert events == []
    assert _fresh(db, Block, b1).published_at is None
