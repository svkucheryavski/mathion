"""A student can be on many published runs of a course, but on only one that has not ended."""
import pytest
from fastapi import HTTPException
from sqlalchemy import select

from mathion.api import run_roster, runs
from mathion.api.roster_ops import find_student_active_conflicts
from mathion.models import Block, Course, Item, Run, RunStudent, RunTeacher, Sequence
from mathion.models_auth import User, UserItemState
from mathion.schemas import RunStudentBatchRequest, RunStudentCreate, RunUpdate
from tests.test_current_run import COMING, GOING, LAST_YEAR, TODAY, _two, days, site, w  # noqa: F401 (fixtures)

ENDS_TODAY, ENDED_YESTERDAY = days(-30, 0), days(-30, -1)
CLASH = "student_already_active_in_course"
OTHERS = pytest.mark.parametrize("when,free", [
    (LAST_YEAR, True), (ENDED_YESTERDAY, True), (ENDS_TODAY, False), (GOING, False), (COMING, False),
], ids=["last-year", "ended-yesterday", "ends-today", "going", "coming"])


def place(w, run, user_id=None):
    """A roster place as the old app left it: no check, no move."""
    w.db.add(RunStudent(run_id=run.id, user_id=user_id or w.uid))
    w.db.commit()
    return run


def clash(w, run):
    return {"user_id": w.uid, "email": "s@example.com", "run_id": run.id, "run_title": run.title}


# --- the rule ------------------------------------------------------------------

@OTHERS
def test_the_rule(w, when, free):
    other, new = place(w, w.run(w.v1, when)), w.run(w.v2, GOING)
    assert find_student_active_conflicts(w.db, w.uid, run=new) == ([] if free else [(other.id, "R")])


def test_the_rule_for_a_run_that_has_ended(w):
    place(w, w.run(w.v1, GOING))
    old = w.run(w.v2, LAST_YEAR)
    assert find_student_active_conflicts(w.db, w.uid, run=old) == []
    assert find_student_active_conflicts(w.db, w.uid, run=old, end_date=ENDED_YESTERDAY[1]) == []
    assert len(find_student_active_conflicts(w.db, w.uid, run=old, end_date=TODAY)) == 1


def test_the_rule_for_a_run_that_would_end(w):
    place(w, w.run(w.v1, GOING))
    assert find_student_active_conflicts(w.db, w.uid, run=w.run(w.v2, GOING), end_date=ENDED_YESTERDAY[1]) == []


def test_the_rule_stays_inside_the_course(w):
    new, course = w.run(w.v1, GOING), w.course
    w.course = Course(slug="d", name="D", description="")
    w.db.add(w.course)
    w.db.flush()
    place(w, w.run(w.version(), GOING))
    w.course = course
    place(w, w.run(w.v2, GOING, published=False))
    assert find_student_active_conflicts(w.db, w.uid, run=new) == []


# --- the four ways in ------------------------------------------------------------

@OTHERS
def test_add(site, when, free):
    w = site
    other, new = w.join(w.v1, when), w.run(w.v2, GOING)
    r = w.call("POST", f"/api/runs/{new.id}/students", 201 if free else 409, email="s@example.com")
    assert w.current() == ((w.v2.id, new.id) if free else (w.v1.id, other.id))
    assert w.on(other) and w.on(new) is free
    if not free:
        assert r.json() == {
            "detail": 's@example.com is already active in run "R" of the same course.',
            "error_code": CLASH, "conflicts": [clash(w, other)]}


@OTHERS
def test_import(site, when, free):
    w = site
    other, new = w.join(w.v1, when), w.run(w.v2, GOING)
    r = w.call("POST", f"/api/runs/{new.id}/students/batch", 207, rows=[{"email": "s@example.com"}])
    row = r.json()["results"][0]
    assert (row["status"], row.get("error_code")) == (("added", None) if free else ("error", CLASH))
    assert w.on(other) and w.on(new) is free
    assert w.current() == ((w.v2.id, new.id) if free else (w.v1.id, other.id))


@OTHERS
def test_publish(site, when, free):
    w = site
    other = w.join(w.v1, when)
    new = place(w, w.teacher(w.run(w.v2, GOING, published=False)))
    r = w.call("POST", f"/api/runs/{new.id}/publish", 200 if free else 409)
    w.db.refresh(new)
    assert new.is_published is free
    assert w.current() == ((w.v2.id, new.id) if free else (w.v1.id, other.id))
    if not free:
        assert r.json()["conflicts"] == [clash(w, other)]


@OTHERS
def test_new_dates(site, when, free):
    w = site
    old = place(w, w.run(w.v2, LAST_YEAR))
    other = w.join(w.v1, when)
    r = w.call("PATCH", f"/api/runs/{old.id}", 200 if free else 409, title="Again", end_date=str(TODAY))
    w.db.refresh(old)
    assert (old.title, old.end_date) == (("Again", TODAY) if free else ("R", LAST_YEAR[1]))
    assert w.current() == ((w.v2.id, old.id) if free else (w.v1.id, other.id))
    if not free:
        assert r.json() == {
            "detail": "These dates would put 1 student in two runs at the same time.",
            "error_code": CLASH, "conflicts": [clash(w, other)]}


@pytest.mark.parametrize("way", ["add", "import", "publish", "dates"])
def test_an_ended_run_takes_anybody(site, way):
    """Last year's records can be corrected while its students are in this year's run."""
    w = site
    now = w.join(w.v2, GOING)
    old = w.teacher(w.run(w.v1, LAST_YEAR, published=way != "publish"))
    if way == "add":
        w.call("POST", f"/api/runs/{old.id}/students", 201, email="s@example.com")
    elif way == "import":
        done = w.call("POST", f"/api/runs/{old.id}/students/batch", 207, rows=[{"email": "s@example.com"}])
        assert done.json()["results"][0]["status"] == "added"
    else:
        place(w, old)
        if way == "publish":
            assert w.call("POST", f"/api/runs/{old.id}/publish", 200).json()["is_published"] is True
        else:
            end = str(ENDED_YESTERDAY[1])
            assert w.call("PATCH", f"/api/runs/{old.id}", 200, end_date=end).json()["end_date"] == end
    assert w.on(old) and w.current() == (w.v2.id, now.id)


# --- new dates: only a clash they create -------------------------------------------

@pytest.mark.parametrize("change", [
    {"title": "Autumn"}, {"start_date": str(GOING[0])}, {"end_date": str(COMING[1])}, {"end_date": str(TODAY)},
], ids=["title", "same-start", "longer", "shorter"])
def test_an_old_clash_refuses_no_edit(site, change):
    w = site
    w.join(w.v1, GOING)
    both = place(w, w.run(w.v2, GOING))
    saved = w.call("PATCH", f"/api/runs/{both.id}", 200, **change).json()
    assert {key: saved[key] for key in change} == change


def test_dates_of_an_unpublished_run_are_free(site):
    w = site
    w.join(w.v1, GOING)
    draft = place(w, w.teacher(w.run(w.v2, LAST_YEAR, published=False)))
    w.call("PATCH", f"/api/runs/{draft.id}", 200, end_date=str(TODAY))
    w.call("POST", f"/api/runs/{draft.id}/publish", 409)       # the clash is found here


def test_wrong_dates_are_told_first(site):
    w = site
    w.join(w.v1, GOING)
    old = place(w, w.run(w.v2, LAST_YEAR))
    r = w.call("PATCH", f"/api/runs/{old.id}", 422, start_date=str(GOING[1]), end_date=str(TODAY))
    assert "End date must be on or after the start date" in r.json()["detail"]


def test_new_dates_with_several_students(site):
    """Everybody in roster order; a student with two clashes counts once."""
    w = site
    going, coming = w.run(w.v1, GOING), w.run(w.v1, COMING)
    old = place(w, w.run(w.v2, LAST_YEAR))
    other, free = User(email="t@example.com"), User(email="u@example.com")
    w.db.add_all([other, free])
    w.db.flush()
    place(w, old, other.id)
    place(w, old, free.id)
    place(w, going), place(w, coming), place(w, going, other.id)
    body = w.call("PATCH", f"/api/runs/{old.id}", 409, end_date=str(TODAY)).json()
    assert body["detail"] == "These dates would put 2 students in two runs at the same time."
    assert [(c["email"], c["run_id"]) for c in body["conflicts"]] == [
        ("s@example.com", going.id), ("s@example.com", coming.id), ("t@example.com", going.id)]


# --- afterwards ------------------------------------------------------------------------

def test_last_years_run_keeps_its_roster_and_progress(site):
    w = site
    old = w.join(w.v1, LAST_YEAR)
    seq = Sequence(block_id=w.db.scalar(select(Block.id).where(Block.version_id == w.v1.id)), title="S", slug="s", order=1)
    w.db.add(seq)
    w.db.flush()
    page = Item(sequence_id=seq.id, title="P", slug="p", order=1, type="static_page")
    w.db.add(page)
    w.db.flush()
    w.db.add(UserItemState(user_id=w.uid, item_id=page.id, run_id=old.id, is_covered=True, time_spent=7))
    w.db.commit()
    before = w.call("GET", f"/api/runs/{old.id}/students", 200).json()
    new = w.run(w.v1, GOING)
    w.call("POST", f"/api/runs/{new.id}/students", 201, email="s@example.com")
    w.db.expire_all()
    assert w.call("GET", f"/api/runs/{old.id}/students", 200).json() == before and len(before) == 1
    assert w.on(new) and w.current() == (w.v1.id, new.id)
    saved = w.db.scalars(select(UserItemState)).all()
    assert [(p.run_id, p.is_covered, p.time_spent) for p in saved] == [(old.id, True, 7)]


# --- two people at once -------------------------------------------------------------------

DATES_CLASH = (409, "These dates would put 1 student in two runs at the same time.")


def _running(w):
    """The student's published runs that have not ended."""
    w.db.expire_all()
    return w.db.scalars(
        select(Run.id).join(RunStudent, RunStudent.run_id == Run.id)
        .where(RunStudent.user_id == w.uid, Run.is_published.is_(True), Run.end_date >= TODAY)).all()


@pytest.mark.parametrize("batch", [False, True], ids=["add", "import"])
@pytest.mark.parametrize("dates_first", [True, False])
def test_new_dates_against_add(w, concurrency, monkeypatch, superuser, dates_first, batch):
    old, new = w.join(w.v1, LAST_YEAR).id, w.run(w.v2, GOING).id

    def add(s, u):
        if batch:
            rows = RunStudentBatchRequest(rows=[{"email": "s@example.com"}])
            (row,) = run_roster.add_students_batch(new, rows, db=s, user=u)["results"]
            if row["status"] == "error":                      # answered per row, so told like the others
                raise HTTPException(409, row["detail"])
        else:
            return run_roster.add_student(new, RunStudentCreate(email="s@example.com"), db=s, user=u)

    steps = [lambda s, u: runs.patch_run(old, RunUpdate(end_date=TODAY), db=s, user=u), add]
    first, second = _two(w, concurrency, monkeypatch, superuser, *(steps if dates_first else steps[::-1]))
    assert first == "ok"
    if not dates_first:
        assert second == DATES_CLASH
    else:
        assert second == (409, "Already active in 'R'" if batch else
                          's@example.com is already active in run "R" of the same course.')
    assert _running(w) == [old if dates_first else new]
    assert w.current() == ((w.v1.id, old) if dates_first else (w.v2.id, new))


@pytest.mark.parametrize("dates_first", [True, False])
def test_new_dates_against_publish(w, concurrency, monkeypatch, superuser, dates_first):
    old = w.join(w.v1, LAST_YEAR).id
    new = place(w, w.run(w.v2, GOING, published=False)).id
    w.db.add(RunTeacher(run_id=new, user_id=superuser.id))
    w.db.commit()
    steps = [lambda s, u: runs.patch_run(old, RunUpdate(end_date=TODAY), db=s, user=u),
             lambda s, u: runs.publish_run(new, db=s, user=u)]
    first, second = _two(w, concurrency, monkeypatch, superuser, *(steps if dates_first else steps[::-1]))
    assert first == "ok"
    assert second == ((409, "1 student cannot be added — already active in another run of this course.")
                      if dates_first else DATES_CLASH)
    assert _running(w) == [old if dates_first else new]
    assert w.current() == ((w.v1.id, old) if dates_first else (w.v2.id, new))
