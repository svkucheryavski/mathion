"""Unpublishing the last block (block publishing B3)."""
from datetime import date

import pytest
from sqlalchemy import select

from mathion.api.authz import MAIN_ADMIN_ONLY
from mathion.api.block_state import ARCHIVED
from mathion.models import Block, CourseVersion, Item, MiniProject, Run, Sequence
from mathion.models_auth import StudentEnrollment, User, UserItemState
from tests.publishing import add_block, publish_all

NOT_PUBLISHED = "This block is not published."
NOT_LAST = "Only the last published block can be unpublished."
MINI_PROJECT = "A run has a mini-project for this block, so it stays published."
ONLY_BLOCK = "Runs or students use this version, so its only published block stays published."


def _version(w, blocks=2, published=None):
    """A version of the course with `blocks` blocks, the first `published` of them published."""
    c = w.main_client
    v = c.post(f"/api/courses/{w.course.id}/versions", json={"label": "U", "info_md": ""}).json()["id"]
    ids = [add_block(c, v, f"B{n}") for n in range(1, blocks + 1)]
    for b in ids[: blocks if published is None else published]:
        assert c.post(f"/api/blocks/{b}/publish").status_code == 200
    return v, ids


def _item(db, block_id):
    return db.scalar(select(Item.id).join(Sequence).where(Sequence.block_id == block_id))


def _opened(db, user_id, version_id, item_id, active=True):
    db.add(StudentEnrollment(user_id=user_id, version_id=version_id, is_active=active))
    db.add(UserItemState(user_id=user_id, item_id=item_id, is_covered=False, time_spent=5))
    db.commit()


def _run(db, version_id):
    run = Run(version_id=version_id, title="R", start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
              groups_enabled=True)
    db.add(run)
    db.commit()
    return run


def _unpublish(client, block_id):
    return client.post(f"/api/blocks/{block_id}/unpublish")


def _fresh(db, model, ident):
    db.expire_all()
    return db.get(model, ident)


def test_co_admin_refused(co_admin_course, db, make_user):
    w = co_admin_course
    v, (_b1, b2) = _version(w)
    _opened(db, make_user().id, v, _item(db, b2))
    r = _unpublish(w.co_client, b2)
    assert (r.status_code, r.json()["detail"]) == (403, MAIN_ADMIN_ONLY)
    assert _fresh(db, Block, b2).published_at is not None


def test_a_refused_caller_takes_no_lock(co_admin_course, db, monkeypatch, auth_client):
    from tests.conftest import record_lock_calls
    w = co_admin_course
    _v, (_b1, b2) = _version(w)
    events = record_lock_calls(monkeypatch)
    assert _unpublish(w.co_client, b2).status_code == 403
    assert _unpublish(auth_client, b2).status_code == 403
    assert events == []


def test_not_last_refused(co_admin_course, db):
    w = co_admin_course
    _v, (b1, _b2) = _version(w)
    r = _unpublish(w.main_client, b1)
    assert (r.status_code, r.json()["detail"]) == (409, NOT_LAST)
    assert _fresh(db, Block, b1).published_at is not None


@pytest.mark.parametrize("active", [True, False])
def test_student_row_refuses(co_admin_course, db, make_user, active):
    w = co_admin_course
    v, (_b1, b2) = _version(w)
    _opened(db, make_user().id, v, _item(db, b2), active=active)
    r = _unpublish(w.main_client, b2)
    assert (r.status_code, r.json()["detail"]) == (409, "1 student has opened this block, so it stays published.")
    assert _fresh(db, Block, b2).published_at is not None


def test_students_are_counted_once_each(co_admin_course, db, make_user):
    w = co_admin_course
    v, (_b1, b2) = _version(w)
    seq = db.scalar(select(Sequence.id).where(Sequence.block_id == b2))
    page2 = Item(sequence_id=seq, title="P2", slug="p2", order=2, type="static_page", content_md="y",
                 content_html="<p>y</p>")
    db.add(page2)
    db.commit()
    one, two = make_user(), make_user()
    _opened(db, one.id, v, _item(db, b2))
    db.add(UserItemState(user_id=one.id, item_id=page2.id, is_covered=False, time_spent=1))
    _opened(db, two.id, v, _item(db, b2))
    r = _unpublish(w.main_client, b2)
    assert (r.status_code, r.json()["detail"]) == (409, "2 students have opened this block, so it stays published.")


def test_a_row_without_enrolment_does_not_count(co_admin_course, db, make_user):
    w = co_admin_course
    _v, (_b1, b2) = _version(w)
    db.add(UserItemState(user_id=make_user().id, item_id=_item(db, b2), is_covered=False, time_spent=1))
    db.commit()
    assert _unpublish(w.main_client, b2).status_code == 200


def test_admin_rows_do_not_count(co_admin_course, db):
    w = co_admin_course
    v, (_b1, b2) = _version(w)
    superuser = db.scalar(select(User).where(User.email == "admin@example.com"))
    for user in (w.main, w.co, superuser):
        _opened(db, user.id, v, _item(db, b2))
    r = _unpublish(w.main_client, b2)
    assert r.status_code == 200, r.text
    assert _fresh(db, Block, b2).published_at is None


def test_unpublished_refused(co_admin_course, db):
    w = co_admin_course
    _v, (_b1, b2) = _version(w, published=1)
    r = _unpublish(w.main_client, b2)
    assert (r.status_code, r.json()["detail"]) == (409, NOT_PUBLISHED)


def test_mini_project_refuses(co_admin_course, db):
    w = co_admin_course
    v, (_b1, b2) = _version(w)
    run = _run(db, v)
    db.add(MiniProject(run_id=run.id, block_id=b2, assignment_md="x", assignment_html="<p>x</p>", is_published=False))
    db.commit()
    r = _unpublish(w.main_client, b2)
    assert (r.status_code, r.json()["detail"]) == (409, MINI_PROJECT)


def test_only_block_refused_with_run(co_admin_course, db):
    w = co_admin_course
    v, (b1,) = _version(w, blocks=1)
    _run(db, v)
    r = _unpublish(w.main_client, b1)
    assert (r.status_code, r.json()["detail"]) == (409, ONLY_BLOCK)


@pytest.mark.parametrize("active", [True, False])
def test_only_block_refused_with_enrollment(co_admin_course, db, make_user, active):
    w = co_admin_course
    v, (b1,) = _version(w, blocks=1)
    db.add(StudentEnrollment(user_id=make_user().id, version_id=v, is_active=active))
    db.commit()
    r = _unpublish(w.main_client, b1)
    assert (r.status_code, r.json()["detail"]) == (409, ONLY_BLOCK)


def test_a_run_does_not_hold_a_later_block(co_admin_course, db):
    w = co_admin_course
    v, (_b1, b2) = _version(w)
    _run(db, v)
    assert _unpublish(w.main_client, b2).status_code == 200


def test_unpublish_last_makes_draft(co_admin_course, db):
    w = co_admin_course
    v, (b1,) = _version(w, blocks=1)
    r = _unpublish(w.main_client, b1)
    assert r.status_code == 200, r.text
    assert (r.json()["state"], r.json()["published_at"]) == ("created", None)
    version = _fresh(db, CourseVersion, v)
    assert (version.state, version.published_at, db.get(Block, b1).published_at) == ("created", None, None)
    assert w.main_client.patch(f"/api/versions/{v}", json={"max_quiz_attempts": 7}).status_code == 200


def test_unpublish_keeps_the_version_published_while_a_block_is(co_admin_course, db):
    w = co_admin_course
    v, (_b1, b2) = _version(w)
    before = _fresh(db, CourseVersion, v).content_updated_at
    r = _unpublish(w.main_client, b2)
    assert r.status_code == 200 and r.json()["state"] == "published"
    assert _fresh(db, CourseVersion, v).content_updated_at > before


def test_order_kept(co_admin_course, db):
    w = co_admin_course
    _v, (_b1, b2) = _version(w)
    order = _fresh(db, Block, b2).order
    assert _unpublish(w.main_client, b2).status_code == 200
    assert _fresh(db, Block, b2).order == order
    assert w.main_client.post(f"/api/blocks/{b2}/publish").status_code == 200
    assert _fresh(db, Block, b2).order == order


def test_unpublish_twice_brings_back_a_full_draft(co_admin_course, db):
    w = co_admin_course
    v, (b1, b2) = _version(w)
    assert _unpublish(w.main_client, b2).status_code == 200
    assert _unpublish(w.main_client, b1).status_code == 200
    assert _fresh(db, CourseVersion, v).state == "created"
    assert publish_all(w.main_client, v).status_code == 200


def test_archived_refused(co_admin_course, db):
    w = co_admin_course
    v, (_b1, b2) = _version(w)
    assert w.main_client.post(f"/api/versions/{v}/archive").status_code == 200
    r = _unpublish(w.main_client, b2)
    assert (r.status_code, r.json()["detail"]) == (409, ARCHIVED)


def test_disabled_refused(co_admin_course, db):
    w = co_admin_course
    v, (_b1, b2) = _version(w)
    assert w.main_client.post(f"/api/versions/{v}/disable").status_code == 200
    r = _unpublish(w.main_client, b2)
    assert (r.status_code, r.json()["detail"]) == (403, "Version is disabled")


def test_old_revert_gone(co_admin_course):
    w = co_admin_course
    assert w.main_client.post(f"/api/versions/{w.version.id}/revert").status_code in (404, 405)
