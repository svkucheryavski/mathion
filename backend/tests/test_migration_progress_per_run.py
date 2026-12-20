"""Progress per run: the update stores each student's current run and gives every run its own progress."""
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from mathion.database import engine
from mathion.models import Block, Course, CourseVersion, Item, Run, RunStudent, Sequence
from mathion.models_auth import StudentEnrollment, User, UserItemState

BEFORE = "a7c3e9f1b5d2"
TODAY = date.today()
T0 = datetime(2026, 10, 1, 12, 0, tzinfo=timezone.utc)
ENDED = (TODAY - timedelta(days=90), TODAY - timedelta(days=1))
GOING = (TODAY - timedelta(days=10), TODAY)               # the last day still counts
COMING = (TODAY + timedelta(days=10), TODAY + timedelta(days=90))


def _cfg() -> Config:
    return Config(str(Path(__file__).resolve().parent.parent / "alembic.ini"))


class World:
    """A course with two versions and one student; enrolments and progress are added in the old shape."""

    def __init__(self, db):
        self.db = db
        self.user = User(email="s@x")
        self.course = Course(slug="c", name="C", description="")
        db.add_all([self.user, self.course])
        db.flush()
        self.v1, self.i1 = self.version()
        self.v2, self.i2 = self.version()
        self.enrolments: list[dict] = []
        self.states: list[dict] = []

    def version(self, disabled=False):
        v = CourseVersion(course_id=self.course.id, state="published", is_disabled=disabled)
        self.db.add(v)
        self.db.flush()
        b = Block(version_id=v.id, title="B", slug="b", order=1)
        self.db.add(b)
        self.db.flush()
        s = Sequence(block_id=b.id, title="S", slug="s", order=1)
        self.db.add(s)
        self.db.flush()
        i = Item(sequence_id=s.id, title="P", slug="p", type="static_page", order=1)
        self.db.add(i)
        self.db.flush()
        return v.id, i.id

    def run(self, version_id, when=ENDED, published=True, roster=True) -> int:
        r = Run(version_id=version_id, title="R", start_date=when[0], end_date=when[1], is_published=published)
        self.db.add(r)
        self.db.flush()
        if roster:
            self.db.add(RunStudent(run_id=r.id, user_id=self.user.id))
            self.db.flush()
        return r.id

    def enrol(self, version_id, active=True, days=0):
        self.enrolments.append({"u": self.user.id, "v": version_id, "a": active, "t": T0 + timedelta(days=days)})

    def progress(self, item_id, **extra):
        self.states.append({"u": self.user.id, "i": item_id, "c": True, "s": 30, "t": T0, "n": 2,
                            "ans": '{"1": [2]}', "ok": 1, "of": 3, **extra})

    def update(self):
        self.db.commit()
        self.db.close()
        command.downgrade(_cfg(), BEFORE)
        with engine.begin() as conn:
            for e in self.enrolments:
                conn.execute(text("INSERT INTO student_enrollments (user_id, version_id, is_active, created_at) "
                                  "VALUES (:u, :v, :a, :t)"), e)
            for s in self.states:
                conn.execute(text("INSERT INTO user_item_states (user_id, item_id, is_covered, time_spent, "
                                  "last_visited_at, attempt_count, last_answers, last_score_correct, last_score_total) "
                                  "VALUES (:u, :i, :c, :s, :t, :n, :ans, :ok, :of)"), s)
        command.upgrade(_cfg(), "head")

    def enrolled(self) -> set:
        return {(e.version_id, e.is_active, e.run_id) for e in self.db.query(StudentEnrollment)}

    def progress_runs(self) -> list:
        return sorted((s.item_id, s.run_id or 0) for s in self.db.query(UserItemState))


def fields(s) -> tuple:
    return (s.is_covered, s.time_spent, s.last_visited_at, s.attempt_count,
            s.last_answers, s.last_score_correct, s.last_score_total)


@pytest.fixture
def w(db):
    return World(db)


def test_running_run_becomes_current(w):
    w.run(w.v1)
    now = w.run(w.v2, GOING)
    w.enrol(w.v1)
    w.update()
    assert (w.v2, True, now) in w.enrolled()
    assert [e for e in w.enrolled() if e[1]] == [(w.v2, True, now)]


def test_running_run_reuses_an_ended_enrolment(w):
    old = w.run(w.v1)
    now = w.run(w.v2, GOING)
    w.enrol(w.v1, days=1)                                 # newer, and still ended
    w.enrol(w.v2, active=False)
    w.update()
    assert w.enrolled() == {(w.v1, False, old), (w.v2, True, now)}


def test_coming_run_counts_as_running(w):
    w.run(w.v1)
    coming = w.run(w.v2, COMING)
    w.enrol(w.v1)
    w.update()
    assert (w.v2, True, coming) in w.enrolled()


def test_two_running_runs_keep_the_one_shown_today(w):
    shown = w.run(w.v2, (TODAY - timedelta(days=5), TODAY + timedelta(days=5)))
    w.run(w.v1, (TODAY - timedelta(days=20), TODAY + timedelta(days=80)))
    w.enrol(w.v1)
    w.update()
    assert [e for e in w.enrolled() if e[1]] == [(w.v2, True, shown)]


def test_two_running_runs_of_one_version(w):
    w.run(w.v1, (TODAY - timedelta(days=20), TODAY + timedelta(days=80)))
    shown = w.run(w.v1, (TODAY - timedelta(days=5), TODAY + timedelta(days=5)))
    w.enrol(w.v1)
    w.update()
    assert w.enrolled() == {(w.v1, True, shown)}


def test_unpublished_going_run_moves_nobody(w):
    old = w.run(w.v1)
    w.run(w.v2, GOING, published=False)
    w.enrol(w.v1)
    w.update()
    assert w.enrolled() == {(w.v1, True, old)}


def test_other_students_and_courses_keep_their_own(w):
    first = w.user
    mine = w.run(w.v2, GOING)
    w.enrol(w.v1)
    w.progress(w.i1)

    w.user = User(email="t@x")                            # on last year's run only
    w.db.add(w.user)
    w.db.flush()
    second = w.user
    theirs = w.run(w.v1)
    w.enrol(w.v1)
    w.progress(w.i1)

    w.user, w.course = first, Course(slug="d", name="D", description="")
    w.db.add(w.course)
    w.db.flush()
    v3, i3 = w.version()
    other = w.run(v3)
    w.enrol(v3)
    w.progress(i3)
    w.user = second                                       # on the roster there, never enrolled
    w.run(v3, GOING)
    ids = (first.id, second.id)
    w.update()

    rows = {(e.user_id, e.version_id, e.is_active, e.run_id) for e in w.db.query(StudentEnrollment)}
    assert rows == {(ids[0], w.v1, False, None), (ids[0], w.v2, True, mine), (ids[0], v3, True, other),
                    (ids[1], w.v1, True, theirs)}
    states = {(s.user_id, s.item_id, s.run_id) for s in w.db.query(UserItemState)}
    assert states == {(ids[0], w.i1, None), (ids[0], i3, other), (ids[1], w.i1, theirs)}


def test_same_start_takes_the_highest_id(w):
    w.run(w.v1, GOING)
    later = w.run(w.v1, GOING)
    w.enrol(w.v1)
    w.update()
    assert w.enrolled() == {(w.v1, True, later)}


def test_running_run_on_a_disabled_version_is_passed_over(w):
    v3, _ = w.version(disabled=True)
    w.run(v3, GOING)
    old = w.run(w.v1)
    w.enrol(w.v1)
    w.update()
    assert w.enrolled() == {(w.v1, True, old)}


def test_ended_runs_published_first_then_latest_end(w):
    last = w.run(w.v1, (TODAY - timedelta(days=99), TODAY - timedelta(days=20)))
    w.run(w.v1, (TODAY - timedelta(days=99), TODAY - timedelta(days=50)))
    w.run(w.v1, ENDED, published=False)
    w.run(w.v2)                                           # ended later, but on another version
    w.enrol(w.v1)
    w.update()
    assert w.enrolled() == {(w.v1, True, last)}


def test_only_an_unpublished_run(w):
    draft = w.run(w.v1, GOING, published=False)
    w.enrol(w.v1)
    w.update()
    assert w.enrolled() == {(w.v1, True, draft)}


def test_two_active_enrolments_keep_the_newest_enabled(w):
    v3, _ = w.version(disabled=True)
    w.enrol(w.v2, days=1)                                 # newer, with the lower id
    w.enrol(w.v1, days=0)
    w.enrol(v3, days=2)
    w.update()
    assert w.enrolled() == {(w.v1, False, None), (w.v2, True, None), (v3, False, None)}


def test_ended_enrolment_gets_its_run_and_stays_ended(w):
    old = w.run(w.v1, published=False)
    now = w.run(w.v2, GOING)
    w.enrol(w.v1, active=False)
    w.enrol(w.v2)
    w.update()
    assert w.enrolled() == {(w.v1, False, old), (w.v2, True, now)}


def test_enrolment_without_a_run_keeps_none(w):
    w.run(w.v1)
    w.enrol(w.v2)
    w.update()
    assert w.enrolled() == {(w.v2, True, None)}


def test_taken_off_by_the_old_address_stays_off(w):
    now = w.run(w.v1, GOING)
    w.enrol(w.v1, active=False)
    w.update()
    assert w.enrolled() == {(w.v1, False, now)}


def test_progress_copied_to_every_run_of_the_version(w):
    second = Item(sequence_id=w.db.get(Item, w.i1).sequence_id, title="Q", slug="q", type="static_page", order=2)
    w.db.add(second)
    w.db.flush()
    i2 = second.id
    runs = [w.run(w.v1), w.run(w.v1), w.run(w.v1, GOING, published=False)]
    w.enrol(w.v1)
    w.progress(w.i1)
    w.progress(i2, c=False, s=7, t=None, n=1, ans='{"4": [5]}', ok=0, of=1)
    w.update()
    expected = {w.i1: (True, 30, T0, 2, {"1": [2]}, 1, 3), i2: (False, 7, None, 1, {"4": [5]}, 0, 1)}
    assert w.progress_runs() == sorted((i, r) for i in expected for r in runs)
    for s in w.db.query(UserItemState):
        assert fields(s) == expected[s.item_id]


def test_run_of_another_version_gets_nothing(w):
    a = w.run(w.v1)
    w.run(w.v2)
    w.progress(w.i1)
    w.update()
    assert w.progress_runs() == [(w.i1, a)]


def test_progress_without_a_run_kept(w):
    w.run(w.v1, roster=False)                             # somebody else's run
    w.progress(w.i1)
    w.update()
    assert w.progress_runs() == [(w.i1, 0)]


@pytest.mark.parametrize("with_run", [True, False])
def test_one_row_per_run_and_one_without(w, with_run):
    run = w.run(w.v1) if with_run else None
    w.db.add(UserItemState(user_id=w.user.id, item_id=w.i1, run_id=run))
    w.db.commit()
    w.db.add(UserItemState(user_id=w.user.id, item_id=w.i1, run_id=run))
    with pytest.raises(IntegrityError):
        w.db.commit()


def test_run_deletion_takes_its_progress_and_frees_the_enrolment(w):
    run = w.run(w.v1, roster=False)
    w.db.add_all([UserItemState(user_id=w.user.id, item_id=w.i1, run_id=run),
                  UserItemState(user_id=w.user.id, item_id=w.i1),
                  StudentEnrollment(user_id=w.user.id, version_id=w.v1, run_id=run)])
    w.db.commit()
    w.db.execute(text("DELETE FROM runs WHERE id = :r"), {"r": run})
    w.db.commit()
    w.db.expire_all()
    assert w.progress_runs() == [(w.i1, 0)]
    assert w.enrolled() == {(w.v1, True, None)}


def test_downgrade_refuses_when_progress_was_split(w):
    a, b = w.run(w.v1), w.run(w.v1)
    w.db.add_all([UserItemState(user_id=w.user.id, item_id=w.i1, run_id=r) for r in (a, b)])
    w.db.commit()
    w.db.close()
    with pytest.raises(RuntimeError, match="Restore the backup taken before the update."):
        command.downgrade(_cfg(), BEFORE)
    assert len(w.progress_runs()) == 2                    # nothing changed


def test_downgrade_works_without_copies(w):
    w.run(w.v1)
    w.enrol(w.v1)
    w.progress(w.i1)
    w.update()
    w.db.close()
    command.downgrade(_cfg(), BEFORE)
    with engine.begin() as conn:
        rows = conn.execute(text("SELECT * FROM user_item_states")).all()
    command.upgrade(_cfg(), "head")
    assert [fields(r) for r in rows] == [(True, 30, T0, 2, {"1": [2]}, 1, 3)]


def test_printed_sql_holds_the_date(capsys):
    command.upgrade(_cfg(), f"{BEFORE}:b4d8f2a6c1e9", sql=True)
    assert f"r.end_date >= '{TODAY}'" in capsys.readouterr().out
