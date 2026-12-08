"""Runs pick a version with a published block (block publishing B6)."""
import threading
import time
from datetime import date, datetime, timezone

import pytest
from fastapi import HTTPException
from sqlalchemy import func, select

from mathion.api import advisory
from mathion.api.run_roster import add_student
from mathion.api.runs import create_run
from mathion.api.versions import unpublish_block
from mathion.models import CourseVersion, Run, RunTeacher
from mathion.models_auth import StudentEnrollment, User
from mathion.schemas import RunCreate, RunStudentCreate
from tests.conftest import lock_waiters as _waiters
from tests.publishing import add_block

NOTHING = "No block of this version is published yet."
RUN_NOTHING = "No block of this run's version is published yet."
DATES = {"title": "R", "start_date": "2026-01-01", "end_date": "2026-06-01"}


def _published(c, course_id, label="V") -> int:
    """A version with one published block."""
    v = c.post(f"/api/courses/{course_id}/versions", json={"label": label, "info_md": ""}).json()["id"]
    assert c.post(f"/api/blocks/{add_block(c, v)}/publish").status_code == 200
    return v


def _run_on(db, version_id, *, published=True) -> int:
    """A run made directly, as old data can hold one."""
    run = Run(version_id=version_id, title="Old", start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
              is_published=published)
    db.add(run)
    db.commit()
    return run.id


def test_lists_eligible_newest_first(co_admin_course, db):
    w = co_admin_course
    c = w.main_client
    late = c.post(f"/api/courses/{w.course.id}/versions", json={"label": "Late", "info_md": ""}).json()["id"]
    late_block = add_block(c, late)
    newer = _published(c, w.course.id, "Newer")
    assert c.post(f"/api/blocks/{late_block}/publish").status_code == 200   # made first, published last
    disabled = _published(c, w.course.id, "Off")
    assert c.post(f"/api/versions/{disabled}/disable").status_code == 200
    archived = _published(c, w.course.id, "Old")
    assert c.post(f"/api/versions/{archived}/archive").status_code == 200
    empty = c.post(f"/api/courses/{w.course.id}/versions", json={"label": "Empty", "info_md": ""}).json()["id"]
    row = db.get(CourseVersion, empty)
    row.state, row.published_at = "published", datetime.now(timezone.utc)   # published before the upgrade
    db.commit()
    r = c.get(f"/api/courses/{w.course.id}/run-versions")
    assert r.status_code == 200
    assert [(v["id"], v["published_block_count"]) for v in r.json()] == [(late, 1), (newer, 1), (w.version.id, 1)]


def test_create_run_on_older_version(co_admin_course):
    w = co_admin_course
    _published(w.main_client, w.course.id, "Newer")
    r = w.main_client.post(f"/api/courses/{w.course.id}/runs", json={**DATES, "version_id": w.version.id})
    assert r.status_code == 201, r.text
    assert r.json()["version_id"] == w.version.id


def test_create_run_refusals(co_admin_course, admin_client):
    w = co_admin_course
    c = w.main_client
    other = admin_client.post("/api/courses", json={"slug": "other", "name": "O", "description": ""}).json()["id"]
    foreign = _published(admin_client, other, "Foreign")
    disabled = _published(c, w.course.id, "Off")
    assert c.post(f"/api/versions/{disabled}/disable").status_code == 200
    archived = _published(c, w.course.id, "Old")
    assert c.post(f"/api/versions/{archived}/archive").status_code == 200
    answers = [
        (r.status_code, r.json()["detail"])
        for r in (c.post(f"/api/courses/{w.course.id}/runs", json={**DATES, "version_id": vid})
                  for vid in (999999, foreign, disabled, archived, w.draft.id))
    ]
    assert answers == [
        (404, "Version not found"),
        (400, "Version belongs to a different course"),
        (409, "Cannot create run on a disabled course version"),
        (409, "Cannot create run on an archived course version"),
        (409, NOTHING),
    ]
    assert c.post(f"/api/courses/{w.course.id}/runs", json=DATES).status_code == 422


def test_run_versions_main_admin_only(co_admin_course, admin_client):
    w = co_admin_course
    assert w.co_client.get(f"/api/courses/{w.course.id}/run-versions").status_code == 403
    assert admin_client.get(f"/api/courses/{w.course.id}/run-versions").status_code == 200


def test_add_students_refused_when_nothing_published(co_admin_course, db):
    w = co_admin_course
    rid = _run_on(db, w.draft.id)
    one = w.main_client.post(f"/api/runs/{rid}/students", json={"email": "s1@example.com"})
    batch = w.main_client.post(f"/api/runs/{rid}/students/batch", json={"rows": [{"email": "s2@example.com"}]})
    assert [(r.status_code, r.json()["detail"]) for r in (one, batch)] == [(409, RUN_NOTHING)] * 2
    unpublished = _run_on(db, w.draft.id, published=False)
    db.add(RunTeacher(run_id=unpublished, user_id=w.main.id))
    db.commit()
    r = w.main_client.post(f"/api/runs/{unpublished}/publish")
    assert (r.status_code, r.json()["detail"]) == (409, RUN_NOTHING)
    assert db.scalar(select(func.count()).select_from(StudentEnrollment)
                     .where(StudentEnrollment.version_id == w.draft.id)) == 0


def _race(concurrency, monkeypatch, first, label, second, course_id):
    """`first` parks at `label` holding the course lock; `second` queues behind it; then `first` goes on."""
    parked, release = threading.Event(), threading.Event()
    real = advisory.interleave_hook

    def hook(name):
        if name == label and threading.current_thread().name == "first":
            parked.set()
            if not release.wait(timeout=10):
                raise RuntimeError(f"{label} seam release timed out")
        return real(name)

    monkeypatch.setattr(advisory, "interleave_hook", hook)
    sa, sb, probe = concurrency.make_sessions(3)
    result = {}

    def run(key, fn, session):
        try:
            fn(session)
            result[key] = "ok"
        except HTTPException as exc:
            session.rollback()
            result[key] = (exc.status_code, exc.detail)
        except Exception as exc:                          # noqa: BLE001 - reported, then asserted
            session.rollback()
            result[key] = repr(exc)

    ta = threading.Thread(target=run, args=("first", first, sa), name="first")
    ta.start()
    concurrency.threads.append(ta)
    try:
        assert parked.wait(timeout=10), f"first never reached {label}"
        concurrency.spawn(run, "second", second, sb)
        deadline = time.monotonic() + 5
        while _waiters(probe, advisory.LOCK_NS_ENROLLMENT, course_id) < 1 and time.monotonic() < deadline:
            time.sleep(0.02)
        assert _waiters(probe, advisory.LOCK_NS_ENROLLMENT, course_id) == 1, "second should wait on the course lock"
    finally:
        release.set()
    for t in concurrency.threads:
        t.join(timeout=10)
    return result["first"], result["second"]


def _only_block(db, version_id):
    from mathion.models import Block
    return db.scalar(select(Block.id).where(Block.version_id == version_id))


def _nothing_left_on_an_unpublished_version(db, version_id):
    from mathion.models import Block
    db.expire_all()
    published = db.scalar(select(func.count()).select_from(Block)
                          .where(Block.version_id == version_id, Block.published_at.is_not(None)))
    runs = db.scalar(select(func.count()).select_from(Run).where(Run.version_id == version_id))
    enrolled = db.scalar(select(func.count()).select_from(StudentEnrollment)
                         .where(StudentEnrollment.version_id == version_id))
    assert published or (runs == 0 and enrolled == 0)
    return published, runs, enrolled


@pytest.mark.parametrize("create_first", [True, False])
def test_create_run_races_unpublish(co_admin_course, db, concurrency, monkeypatch, create_first):
    w = co_admin_course
    v = _published(w.main_client, w.course.id)
    block = _only_block(db, v)
    main = w.main.id
    make = lambda s: create_run(w.course.id, RunCreate(**DATES, version_id=v), db=s, user=s.get(User, main))  # noqa: E731
    drop = lambda s: unpublish_block(block, db=s, user=s.get(User, main))  # noqa: E731
    if create_first:
        first, second = _race(concurrency, monkeypatch, make, "run_create_checked", drop, w.course.id)
        assert first == "ok"
        assert second == (409, "Runs or students use this version, so its only published block stays published.")
    else:
        first, second = _race(concurrency, monkeypatch, drop, "unpublish_checked", make, w.course.id)
        assert (first, second) == ("ok", (409, NOTHING))
    _nothing_left_on_an_unpublished_version(db, v)


def test_enrol_races_unpublish(co_admin_course, db, concurrency, monkeypatch):
    """A lock guard: the add holds the course lock and the unpublish queues behind it.
    One order only, as a run on the version stops the unpublish before its seam;
    the refusal itself is tested in test_add_students_refused_when_nothing_published."""
    w = co_admin_course
    v = _published(w.main_client, w.course.id)
    block = _only_block(db, v)
    rid = _run_on(db, v)
    main = w.main.id
    enrol = lambda s: add_student(rid, RunStudentCreate(email="s@example.com"), db=s, user=s.get(User, main))  # noqa: E731
    drop = lambda s: unpublish_block(block, db=s, user=s.get(User, main))  # noqa: E731
    used = (409, "Runs or students use this version, so its only published block stays published.")
    assert _race(concurrency, monkeypatch, enrol, "enroll_checked", drop, w.course.id) == ("ok", used)
    _nothing_left_on_an_unpublished_version(db, v)


def test_old_enroll_routes_gone(co_admin_course):
    w = co_admin_course
    one = w.main_client.post(f"/api/courses/{w.course.id}/enroll", json={"email": "a@example.com"})
    many = w.main_client.post(f"/api/courses/{w.course.id}/enroll-batch", json={"emails": ["a@example.com"]})
    assert (one.status_code, many.status_code) == (404, 404)
