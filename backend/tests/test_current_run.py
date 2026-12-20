"""A student's current run is stored on the enrolment and changes only as the design's section 4 says."""
import json
import random
from datetime import date, timedelta

import pytest
from fastapi import HTTPException
from sqlalchemy import delete, select

from mathion.api import advisory, current_run, run_roster, run_teachers, runs, versions
from mathion.models import Block, Course, CourseVersion, Run, RunStudent, RunTeacher
from mathion.models_auth import StudentEnrollment, User
from mathion.schemas import RunStudentCreate, RunUpdate
from mathion.student_runs import current_run_ids
from tests.conftest import record_lock_calls
from tests.publishing import mark_published
from tests.test_run_versions import _race as race

TODAY = date.today()
CSRF = {"X-Requested-With": "mathion"}


def days(start: int, end: int) -> tuple[date, date]:
    return TODAY + timedelta(days=start), TODAY + timedelta(days=end)


LONG_AGO, LAST_YEAR, GOING, COMING = days(-400, -300), days(-200, -100), days(-10, 10), days(5, 90)


class World:
    """One course with two versions and one student; each step is what the routes call."""

    def __init__(self, db):
        self.db = db
        self.course = Course(slug="c", name="C", description="")
        self.user = User(email="s@example.com")
        db.add_all([self.course, self.user])
        db.flush()
        self.uid = self.user.id
        self.v1, self.v2 = self.version(), self.version()

    def version(self, disabled=False) -> CourseVersion:
        v = CourseVersion(course_id=self.course.id, state="published", is_disabled=disabled)
        self.db.add(v)
        self.db.flush()
        self.db.add(Block(version_id=v.id, title="B", slug="b", order=1))
        self.db.flush()
        mark_published(self.db, v)
        return v

    def run(self, version, when, published=True) -> Run:
        r = Run(version_id=version.id, title="R", start_date=when[0], end_date=when[1], is_published=published)
        self.db.add(r)
        self.db.commit()
        return r

    def add(self, run) -> Run:
        new_place = not self.on(run)
        if new_place:
            self.db.add(RunStudent(run_id=run.id, user_id=self.uid))
            self.db.flush()
        current_run.after_added(self.db, self.uid, run, new_place=new_place)
        self.db.commit()
        return run

    def join(self, version, when) -> Run:
        return self.add(self.run(version, when))

    def on(self, run) -> bool:
        return self.db.scalar(select(RunStudent.id).where(
            RunStudent.run_id == run.id, RunStudent.user_id == self.uid)) is not None

    def leave(self, run) -> None:
        self.db.execute(delete(RunStudent).where(RunStudent.run_id == run.id, RunStudent.user_id == self.uid))
        current_run.after_left(self.db, self.uid, run)
        self.db.commit()

    def publish(self, run, when=None) -> None:
        run.is_published = True
        if when:
            run.start_date, run.end_date = when
        self.db.flush()
        current_run.after_run_live(self.db, run)
        self.db.commit()

    def drop(self, run) -> None:
        current_run.before_run_deleted(self.db, run)
        self.db.delete(run)
        self.db.commit()

    def rows(self) -> dict:
        """Version id -> (active, stored run id)."""
        self.db.expire_all()
        return {e.version_id: (e.is_active, e.run_id) for e in self.db.scalars(
            select(StudentEnrollment).where(StudentEnrollment.user_id == self.uid))}

    def current(self):
        """(version id, run id) of the one active enrolment, or None."""
        active = [(v, r) for v, (on, r) in self.rows().items() if on]
        assert len(active) <= 1, active
        return active[0] if active else None


@pytest.fixture
def w(db):
    return World(db)


# --- added ---------------------------------------------------------------

def test_add_to_first_run(w):
    r = w.join(w.v1, GOING)
    assert w.current() == (w.v1.id, r.id)


@pytest.mark.parametrize("when", [GOING, COMING, days(-30, 0)], ids=["going", "coming", "ends-today"])
def test_add_to_running_run(w, when):
    w.join(w.v1, LAST_YEAR)
    new = w.join(w.v2, when)
    assert w.current() == (w.v2.id, new.id)


def test_add_to_running_run_that_ends_before_the_current_one(w):
    long = w.join(w.v1, COMING)
    long.is_published = False
    short = w.join(w.v2, GOING)
    assert w.rows() == {w.v1.id: (False, long.id), w.v2.id: (True, short.id)}


def test_add_to_new_run_of_the_same_version(w):
    w.join(w.v1, LAST_YEAR)
    new = w.join(w.v1, GOING)
    assert w.rows() == {w.v1.id: (True, new.id)}


def test_add_to_ended_run_keeps_running_one(w):
    now = w.join(w.v2, GOING)
    old = w.join(w.v1, LAST_YEAR)
    assert w.rows() == {w.v2.id: (True, now.id), w.v1.id: (False, old.id)}
    assert current_run_ids(w.db, w.uid) == {w.course.id: now.id}


def test_add_to_later_ended_run(w):
    w.join(w.v1, LONG_AGO)
    later = w.join(w.v2, LAST_YEAR)
    assert w.current() == (w.v2.id, later.id)


def test_add_to_earlier_ended_run(w):
    later = w.join(w.v2, LAST_YEAR)
    old = w.join(w.v1, LONG_AGO)
    assert w.rows() == {w.v2.id: (True, later.id), w.v1.id: (False, old.id)}


def test_same_end_date_takes_the_latest_start_then_the_highest_id(w):
    late = w.join(w.v1, days(-150, -100))
    w.join(w.v2, days(-200, -100))
    assert w.current() == (w.v1.id, late.id)
    twin = w.join(w.v2, days(-150, -100))
    assert w.current() == (w.v2.id, twin.id)


def test_add_to_ended_run_without_a_current_run(w):
    w.db.add(StudentEnrollment(user_id=w.uid, version_id=w.v2.id, is_active=True))
    old = w.join(w.v1, LAST_YEAR)
    assert w.rows() == {w.v2.id: (False, None), w.v1.id: (True, old.id)}


def test_added_again_to_the_same_run_changes_nothing(w):
    r = w.join(w.v1, LAST_YEAR)
    w.add(r)
    assert w.rows() == {w.v1.id: (True, r.id)}


def test_add_ends_the_enrolment_on_a_disabled_version(w):
    old = w.join(w.v1, LAST_YEAR)
    w.v1.is_disabled = True
    new = w.join(w.v2, GOING)
    assert w.rows() == {w.v1.id: (False, old.id), w.v2.id: (True, new.id)}


# --- taken off -------------------------------------------------------------

def test_removed_by_mistake_returns_to_last_year(w):
    old = w.join(w.v1, LAST_YEAR)
    new = w.join(w.v2, GOING)
    w.leave(new)
    assert w.rows() == {w.v1.id: (True, old.id), w.v2.id: (False, new.id)}


def test_removed_from_another_run_changes_nothing(w):
    old = w.join(w.v1, LAST_YEAR)
    new = w.join(w.v2, GOING)
    w.leave(old)
    assert w.rows() == {w.v1.id: (False, old.id), w.v2.id: (True, new.id)}


def test_removed_falls_back_published_then_unpublished_then_disabled(w):
    v3 = w.version()
    off = w.join(v3, days(-60, -5))
    hidden = w.join(w.v1, days(-60, -20))
    early, late = w.join(w.v1, days(-180, -160)), w.join(w.v2, LAST_YEAR)   # early started later
    now = w.join(w.v2, GOING)
    v3.is_disabled, hidden.is_published = True, False
    w.db.commit()
    for leaving, expected in ((now, late), (late, early), (early, hidden), (hidden, off)):
        w.leave(leaving)
        assert w.current() == (expected.version_id, expected.id)


def test_removed_with_the_same_end_dates_takes_the_latest_start(w):
    late = w.join(w.v1, days(-150, -100))
    w.join(w.v2, days(-200, -100))
    now = w.join(w.v2, GOING)
    w.leave(now)
    assert w.current() == (w.v1.id, late.id)


def test_last_run_left_ends_enrolment_keeps_run(w):
    r = w.join(w.v1, GOING)
    w.leave(r)
    assert w.rows() == {w.v1.id: (False, r.id)}


def test_leaving_takes_no_run_of_another_course_or_student(w):
    mine, me, course = w.join(w.v1, GOING), w.uid, w.course
    other = User(email="t@example.com")
    w.db.add(other)
    w.db.flush()
    w.uid = other.id
    w.join(w.v2, GOING)
    w.uid, w.course = me, Course(slug="d", name="D", description="")
    w.db.add(w.course)
    w.db.flush()
    elsewhere = w.join(w.version(), GOING)
    w.leave(mine)
    assert w.rows() == {w.v1.id: (False, mine.id), elsewhere.version_id: (True, elsewhere.id)}
    assert current_run_ids(w.db, me) == {w.course.id: elsewhere.id}


# --- published, new dates ----------------------------------------------------

def test_publishing_again_after_new_dates_moves(w):
    old = w.join(w.v1, LAST_YEAR)
    w.join(w.v2, days(-50, -10))
    w.publish(old, when=GOING)
    assert w.current() == (w.v1.id, old.id)


def test_unpublish_and_publish_again_moves_nobody(w):
    w.join(w.v1, LAST_YEAR)
    now = w.join(w.v2, GOING)
    now.is_published = False
    w.db.commit()
    assert w.current() == (w.v2.id, now.id)
    w.publish(now)
    assert w.current() == (w.v2.id, now.id)


@pytest.mark.parametrize("when", [None, days(-200, -1)], ids=["published", "new-dates"])
def test_ended_run_edited_moves_nobody(w, when):
    old = w.join(w.v1, LAST_YEAR)
    now = w.join(w.v2, days(-50, -20))
    w.publish(old, when=when)
    assert w.current() == (w.v2.id, now.id)


def test_publish_enrols_somebody_taken_off_by_the_old_address(w):
    r = w.join(w.v1, GOING)
    w.db.execute(StudentEnrollment.__table__.update().values(is_active=False))
    w.publish(r)
    assert w.current() == (w.v1.id, r.id)


def test_day_passing_moves_nobody(w):
    w.join(w.v1, LAST_YEAR)
    now = w.join(w.v2, days(-10, 0))
    now.end_date = TODAY - timedelta(days=1)
    w.db.commit()
    assert w.current() == (w.v2.id, now.id)
    assert current_run_ids(w.db, w.uid) == {w.course.id: now.id}


def test_run_ending_today_is_going(w):
    assert not current_run.has_ended(w.run(w.v1, days(-10, 0)))
    assert current_run.has_ended(w.run(w.v1, days(-10, -1)))


# --- deleted -------------------------------------------------------------------

def test_delete_moves_students(w):
    old = w.join(w.v1, LAST_YEAR)
    new = w.join(w.v2, GOING)
    w.drop(new)
    assert w.rows() == {w.v1.id: (True, old.id), w.v2.id: (False, None)}


def test_delete_the_only_run_ends_the_enrolment(w):
    w.drop(w.join(w.v1, GOING))
    assert w.rows() == {w.v1.id: (False, None)}


def test_delete_leaves_ended_enrolments_ended(w):
    r = w.join(w.v1, GOING)
    w.leave(r)
    other = w.run(w.v1, LAST_YEAR)
    w.db.add(RunStudent(run_id=other.id, user_id=w.uid))        # a roster place from before the update
    w.drop(r)
    assert w.rows() == {w.v1.id: (False, None)}


# --- what the pages read ---------------------------------------------------------

def test_pages_show_the_stored_run_only_when_published_and_enabled(w):
    old = w.join(w.v1, LAST_YEAR)
    w.run(w.v1, GOING)
    assert current_run_ids(w.db, w.uid) == {w.course.id: old.id}
    assert current_run_ids(w.db, w.uid, w.course.id) == {w.course.id: old.id}
    assert current_run_ids(w.db, w.uid, w.course.id + 1) == {}
    old.is_published = False
    w.db.flush()
    assert current_run_ids(w.db, w.uid) == {}
    old.is_published, w.v1.is_disabled = True, True
    w.db.flush()
    assert current_run_ids(w.db, w.uid) == {}


def test_other_courses_and_students_stay(w):
    first, course = w.join(w.v1, GOING), w.course
    w.course = Course(slug="d", name="D", description="")
    w.db.add(w.course)
    w.db.flush()
    elsewhere = w.join(w.version(), GOING)
    me, w.uid = w.uid, None
    other = User(email="t@example.com")
    w.db.add(other)
    w.db.flush()
    w.uid = other.id
    w.add(first)
    w.leave(first)
    w.uid = me
    assert current_run_ids(w.db, me) == {course.id: first.id, w.course.id: elsewhere.id}


def test_never_two_active(w):
    """200 random steps: one active enrolment exactly while the student is on a roster, on its run's version."""
    rnd = random.Random(20261220)
    versions = [w.v1, w.v2, w.version()]
    runs: list[Run] = []
    for step in range(200):
        what = rnd.choice(["new", "add", "add", "leave", "publish", "unpublish", "dates", "drop", "switch"])
        when = days(*sorted((rnd.randint(-60, 30), rnd.randint(-60, 30))))
        run = rnd.choice(runs) if runs else None
        if what == "new" or run is None:
            runs.append(w.run(rnd.choice(versions), when))
        elif what == "add" and run.is_published and not run.version.is_disabled:
            w.add(run)
        elif what == "leave" and w.on(run):
            w.leave(run)
        elif what == "publish" and not run.version.is_disabled:
            w.publish(run)
        elif what == "unpublish":
            run.is_published = False
            w.db.commit()
        elif what == "dates" and run.is_published and not run.version.is_disabled:
            w.publish(run, when=when)
        elif what == "drop":
            runs.remove(run)
            w.drop(run)
        elif what == "switch":
            version = rnd.choice(versions)
            version.is_disabled = not version.is_disabled
            w.db.commit()
        current, places = w.current(), {r.id: r.version_id for r in runs if w.on(r)}
        if places:
            assert current is not None and places.get(current[1]) == current[0], (step, what)
        else:
            assert current is None, (step, what)


# --- the routes ------------------------------------------------------------------

@pytest.fixture
def site(w, admin_client, superuser):
    """The same world behind the routes; the superuser administers the course."""
    w.client = admin_client

    def call(method, path, expected, **json):
        r = admin_client.request(method, path, headers=CSRF, json=json or None)
        assert r.status_code == expected, r.text
        return r
    w.call = call

    def teacher(run):
        w.db.add(RunTeacher(run_id=run.id, user_id=superuser.id))
        w.db.commit()
        return run
    w.teacher = teacher
    return w


def test_routes_add_and_remove(site):
    w = site
    r = w.run(w.v1, GOING)
    w.call("POST", f"/api/runs/{r.id}/students", 201, email="s@example.com")
    assert w.current() == (w.v1.id, r.id)
    w.call("DELETE", f"/api/runs/{r.id}/students/{w.uid}", 204)
    assert w.rows() == {w.v1.id: (False, r.id)}
    done = w.call("POST", f"/api/runs/{r.id}/students/batch", 207, rows=[{"email": "s@example.com"}])
    assert done.json()["results"][0]["status"] == "added"
    assert w.current() == (w.v1.id, r.id)
    w.call("POST", f"/api/runs/{r.id}/students/bulk-delete", 207, user_ids=[w.uid])
    assert w.rows() == {w.v1.id: (False, r.id)}


def test_importing_a_roster_again_moves_nobody(site):
    """The older run was corrected and now ends later; importing its roster again is not a new place."""
    w = site
    old = w.join(w.v1, LAST_YEAR)
    now = w.join(w.v2, days(-50, -10))
    now.is_published = False                                   # one published run per student, for now
    old.end_date = TODAY - timedelta(days=5)
    w.db.commit()
    done = w.call("POST", f"/api/runs/{old.id}/students/batch", 207, rows=[{"email": "s@example.com"}])
    assert done.json()["results"][0]["status"] == "added"
    assert w.rows() == {w.v1.id: (False, old.id), w.v2.id: (True, now.id)}


def test_importing_again_enrols_somebody_taken_off_by_the_old_address(site):
    w = site
    r = w.join(w.v1, LAST_YEAR)
    w.db.execute(StudentEnrollment.__table__.update().values(is_active=False))
    w.db.commit()
    w.call("POST", f"/api/runs/{r.id}/students", 201, email="s@example.com")
    assert w.current() == (w.v1.id, r.id)


def test_routes_publish_dates_and_delete(site):
    w = site
    now = w.join(w.v2, days(-50, -10))
    old = w.teacher(w.join(w.v1, LAST_YEAR))
    old.is_published = False
    now.is_published = False                                   # one published run per student, for now
    old.start_date, old.end_date = GOING
    w.db.commit()
    assert w.current() == (w.v2.id, now.id)
    w.call("POST", f"/api/runs/{old.id}/publish", 200)
    assert w.current() == (w.v1.id, old.id)
    w.call("POST", f"/api/runs/{old.id}/unpublish", 200)
    assert w.current() == (w.v1.id, old.id)
    w.call("DELETE", f"/api/runs/{old.id}?force=true", 204)
    assert w.current() == (w.v2.id, now.id)


def test_route_new_dates_move_and_a_new_title_does_not(site):
    w = site
    old = w.join(w.v1, LAST_YEAR)
    now = w.join(w.v2, days(-50, -10))
    w.call("PATCH", f"/api/runs/{old.id}", 200, title="Autumn")
    w.call("PATCH", f"/api/runs/{old.id}", 200, end_date=str(TODAY - timedelta(days=5)))
    assert w.current() == (w.v2.id, now.id)
    w.call("PATCH", f"/api/runs/{old.id}", 200, end_date=str(TODAY))
    assert w.current() == (w.v1.id, old.id)


def test_route_dates_of_an_unpublished_run_move_nobody(site):
    w = site
    draft = w.join(w.v1, LAST_YEAR)
    draft.is_published = False
    now = w.join(w.v2, days(-50, -10))
    w.call("PATCH", f"/api/runs/{draft.id}", 200, end_date=str(TODAY))
    assert w.current() == (w.v2.id, now.id)


def test_route_resaving_a_run_moves_nobody(site):
    """The same dates, or a new title, are not new dates."""
    w = site
    other = w.join(w.v1, GOING)
    now = w.join(w.v2, GOING)
    w.call("PATCH", f"/api/runs/{other.id}", 200, title="Autumn",
           start_date=str(other.start_date), end_date=str(other.end_date))
    assert w.current() == (w.v2.id, now.id)


def test_routes_disable_and_enable_move_nobody(site):
    w = site
    old = w.join(w.v1, LAST_YEAR)
    w.call("POST", f"/api/versions/{w.v1.id}/disable", 200)
    assert w.current() == (w.v1.id, old.id)
    w.call("POST", f"/api/versions/{w.v1.id}/enable", 200)
    assert w.current() == (w.v1.id, old.id)


def test_course_level_removal_is_gone(site):
    w = site
    r = w.join(w.v1, GOING)
    w.call("DELETE", f"/api/courses/{w.course.id}/students/{w.uid}", 404)
    assert w.current() == (w.v1.id, r.id)


@pytest.mark.parametrize("method,path,body", [
    ("POST", "/api/runs/{run}/students", {"email": "n@example.com"}),
    ("POST", "/api/runs/{run}/students/batch", {"rows": [{"email": "n@example.com"}]}),
    ("DELETE", "/api/runs/{run}/students/{user}", None),
    ("POST", "/api/runs/{run}/students/bulk-delete", {"user_ids": [0]}),
    ("PATCH", "/api/runs/{run}/students/{user}", {"group_id": None}),
    ("POST", "/api/runs/{run}/students/bulk-move", {"user_ids": [0], "group_id": None}),
    ("PATCH", "/api/runs/{run}", {"title": "T"}),
    ("POST", "/api/runs/{run}/publish", None),
    ("POST", "/api/runs/{run}/unpublish", None),
    ("DELETE", "/api/runs/{run}", None),
    ("POST", "/api/runs/{run}/groups", {"name": "H"}),
    ("POST", "/api/runs/{run}/teachers", {"email": "n@example.com"}),
    ("DELETE", "/api/runs/{run}/teachers/{user}", None),
    ("PATCH", "/api/groups/{group}", {"is_disabled": True}),
    ("DELETE", "/api/groups/{group}", None),
    ("POST", "/api/versions/{version}/disable", None),
    ("POST", "/api/versions/{version}/enable", None),
])
def test_every_route_takes_the_enrolment_lock_first(site, monkeypatch, method, path, body):
    from mathion.models import Group
    w = site
    r = w.join(w.v1, GOING)
    g = Group(run_id=r.id, name="G")
    w.db.add(g)
    w.db.commit()
    calls = record_lock_calls(monkeypatch)
    w.client.request(method, path.format(run=r.id, user=w.uid, group=g.id, version=w.v1.id), headers=CSRF, json=body)
    assert calls and calls[0] == ("lock", advisory.LOCK_NS_ENROLLMENT, (w.course.id,))


def test_locked_run_reads_again(w):
    """A change committed by somebody else while waiting is seen, and a deleted run is a 404."""
    from sqlalchemy.orm import Session
    r = w.run(w.v1, GOING)
    assert r.version.is_disabled is False
    with Session(w.db.get_bind()) as other:
        other.execute(Run.__table__.update().values(is_published=False))
        other.execute(CourseVersion.__table__.update().values(is_disabled=True))
        other.commit()
    again = current_run.locked_run(w.db, r)
    assert (again.is_published, again.version.is_disabled) == (False, True)
    w.db.commit()
    r.title                                                    # loaded, so the next read is not the first
    with Session(w.db.get_bind()) as other:
        other.execute(Run.__table__.delete())
        other.commit()
    with pytest.raises(HTTPException) as gone:
        current_run.locked_run(w.db, r)
    assert gone.value.status_code == 404


# --- two people at once ------------------------------------------------------------

def _two(w, concurrency, monkeypatch, superuser, first, second):
    """Both requests, the second one waiting on the course lock while the first holds it."""
    admin = superuser.id

    def as_admin(step):
        def run(s):
            answer = step(s, s.get(User, admin))
            if getattr(answer, "status_code", 200) >= 400:
                raise HTTPException(answer.status_code, json.loads(answer.body)["detail"])
        return run
    return race(concurrency, monkeypatch, as_admin(first), "enrolment_locked", as_admin(second), w.course.id)


@pytest.mark.parametrize("remove_first", [True, False])
def test_removal_against_publish(w, concurrency, monkeypatch, superuser, remove_first):
    old = w.join(w.v1, LAST_YEAR)
    new = w.run(w.v2, GOING, published=False)
    w.db.add_all([RunStudent(run_id=new.id, user_id=w.uid), RunTeacher(run_id=new.id, user_id=superuser.id)])
    w.db.commit()
    old.is_published = False                                   # one published run per student, for now
    w.db.commit()
    ids = (old.id, new.id, w.uid)
    steps = [lambda s, u: run_roster.remove_student(ids[0], ids[2], db=s, user=u),
             lambda s, u: runs.publish_run(ids[1], db=s, user=u)]
    assert _two(w, concurrency, monkeypatch, superuser, *(steps if remove_first else steps[::-1])) == ("ok", "ok")
    assert w.rows() == {w.v1.id: (False, ids[0]), w.v2.id: (True, ids[1])}
    assert w.db.get(Run, ids[1]).is_published and not w.on(w.db.get(Run, ids[0]))


@pytest.mark.parametrize("remove_first", [True, False])
def test_removing_the_last_teacher_against_publish(w, concurrency, monkeypatch, superuser, remove_first):
    r, admin = w.run(w.v1, GOING, published=False).id, superuser.id
    w.db.add(RunTeacher(run_id=r, user_id=admin))
    w.db.commit()
    steps = [lambda s, u: run_teachers.remove_teacher(r, admin, db=s, user=u),
             lambda s, u: runs.publish_run(r, db=s, user=u)]
    answers = _two(w, concurrency, monkeypatch, superuser, *(steps if remove_first else steps[::-1]))
    assert answers == ("ok", (409, "at least one teacher required") if remove_first else "ok")


@pytest.mark.parametrize("unpublish_first", [True, False])
def test_unpublish_against_add(w, concurrency, monkeypatch, superuser, unpublish_first):
    r = w.run(w.v1, GOING).id
    steps = [lambda s, u: runs.unpublish_run(r, db=s, user=u),
             lambda s, u: run_roster.add_student(r, RunStudentCreate(email="s@example.com"), db=s, user=u)]
    answers = _two(w, concurrency, monkeypatch, superuser, *(steps if unpublish_first else steps[::-1]))
    if unpublish_first:
        assert answers == ("ok", (409, "Cannot add students to an unpublished run"))
        assert w.rows() == {}
    else:
        assert answers == ("ok", "ok")
        assert w.rows() == {w.v1.id: (True, r)}


@pytest.mark.parametrize("dates_first", [True, False])
def test_date_change_against_add(w, concurrency, monkeypatch, superuser, dates_first):
    """Added after the dates moved into the past, the run no longer becomes the current one."""
    now = w.join(w.v2, days(-50, -10))
    now.is_published = False
    w.db.commit()
    other, now = w.run(w.v1, GOING).id, now.id
    start, end = LAST_YEAR
    steps = [lambda s, u: runs.patch_run(other, RunUpdate(start_date=start, end_date=end), db=s, user=u),
             lambda s, u: run_roster.add_student(other, RunStudentCreate(email="s@example.com"), db=s, user=u)]
    assert _two(w, concurrency, monkeypatch, superuser, *(steps if dates_first else steps[::-1])) == ("ok", "ok")
    if dates_first:
        assert w.rows() == {w.v2.id: (True, now), w.v1.id: (False, other)}
    else:
        assert w.rows() == {w.v2.id: (False, now), w.v1.id: (True, other)}


@pytest.mark.parametrize("disable_first", [True, False])
def test_disable_against_publish(w, concurrency, monkeypatch, superuser, disable_first):
    r = w.run(w.v1, GOING, published=False)
    w.db.add(RunTeacher(run_id=r.id, user_id=superuser.id))
    w.db.commit()
    r, v = r.id, w.v1.id
    steps = [lambda s, u: versions.disable_version(v, db=s, user=u), lambda s, u: runs.publish_run(r, db=s, user=u)]
    first, second = _two(w, concurrency, monkeypatch, superuser, *(steps if disable_first else steps[::-1]))
    assert first == "ok"
    assert second == ((409, "Cannot publish run on a disabled course version") if disable_first else
                      (409, "Cannot disable version with active runs (published and not ended)"))


@pytest.mark.parametrize("delete_first", [True, False])
def test_delete_against_add_elsewhere(w, concurrency, monkeypatch, superuser, delete_first):
    old = w.join(w.v1, LAST_YEAR)
    old.is_published = False
    w.db.commit()
    old, new = old.id, w.run(w.v2, GOING).id
    steps = [lambda s, u: runs.delete_run(old, force=True, db=s, user=u),
             lambda s, u: run_roster.add_student(new, RunStudentCreate(email="s@example.com"), db=s, user=u)]
    assert _two(w, concurrency, monkeypatch, superuser, *(steps if delete_first else steps[::-1])) == ("ok", "ok")
    assert w.rows() == {w.v1.id: (False, None), w.v2.id: (True, new)}
