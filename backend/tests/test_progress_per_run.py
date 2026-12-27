"""Progress, answers, scores and attempts are kept per student, item and run (design, section 4a)."""
import threading
import time

import pytest
from fastapi import HTTPException
from sqlalchemy import delete, event, func, select, text, update

from mathion.api import advisory, current_run
from mathion.api.current_run import lock_enrolments
from mathion.api.quiz import submit_quiz
from mathion.api.roster_ops import remove_run_student
from mathion.api.student import my_courses, resolve_my_version, track_item
from mathion.models import Block, CourseAdmin, CourseVersion, Item, Question, Run, RunStudent, Sequence
from mathion.models_auth import StudentEnrollment, User, UserItemState
from mathion.schemas import QuizSubmitRequest, TrackItemRequest
from mathion.student_runs import add_progress_row, save_run_id
from tests.test_current_run import COMING, GOING, LAST_YEAR, World

MOVED = {"detail": "You have been moved to another run of this course.", "error_code": "run_changed"}


class Site(World):
    """Every version has a page and a one-question quiz; the student's calls go through the routes."""

    def __init__(self, db, clients):
        self.page, self.quiz, self.question = {}, {}, {}
        super().__init__(db)
        db.commit()
        self.client = clients("s@example.com")

    def version(self, disabled=False):
        v = super().version(disabled)
        block = self.db.scalar(select(Block).where(Block.version_id == v.id))
        seq = Sequence(block_id=block.id, title="S", slug="s", order=1)
        self.db.add(seq)
        self.db.flush()
        page = Item(sequence_id=seq.id, title="P", slug="p", order=1, type="static_page")
        quiz = Item(sequence_id=seq.id, title="Q", slug="q", order=2, type="quiz")
        self.db.add_all([page, quiz])
        self.db.flush()
        q = Question(item_id=quiz.id, type="numeric_answer", text_md="Q?", text_html="Q?", order=1, correct_numeric=1, precision=2)
        self.db.add(q)
        self.db.flush()
        self.page[v.id], self.quiz[v.id], self.question[v.id] = page.id, quiz.id, q.id
        return v

    def track(self, version=None, client=None, **body):
        body = {"time_spent": 5, "is_covered": True, **body}
        return (client or self.client).post(f"/api/items/{self.page[(version or self.v1).id]}/track", json=body)

    def submit(self, answer="1", version=None, client=None, **body):
        v = (version or self.v1).id
        return (client or self.client).post(
            f"/api/items/{self.quiz[v]}/submit", json={"answers": {str(self.question[v]): answer}, **body})

    def reveal(self, client=None):
        return (client or self.client).get(f"/api/items/{self.quiz[self.v1.id]}/reveal")

    def state(self, version=None, client=None):
        r = (client or self.client).get(f"/api/versions/{(version or self.v1).id}/state")
        assert r.status_code == 200, r.text
        return r.json()

    def my_version(self, client=None):
        return (client or self.client).get("/api/courses/c/my-version").json()

    def covered(self, client=None):
        (row,) = (client or self.client).get("/api/my-courses").json()
        return row["covered_items"]

    def saved(self, user_id=None):
        """(run id, item id) of every progress row of the student."""
        self.db.expire_all()
        return sorted(((r.run_id, r.item_id) for r in self.db.scalars(
            select(UserItemState).where(UserItemState.user_id == (user_id or self.uid)))),
            key=lambda pair: (pair[0] or 0, pair[1]))

    def values(self):
        self.db.expire_all()
        return [(r.run_id, r.item_id, r.is_covered, r.time_spent, r.attempt_count, r.last_answers,
                 r.last_score_correct, r.last_score_total, r.last_visited_at)
                for r in self.db.scalars(select(UserItemState).order_by(UserItemState.id))]

    def enrolment(self):
        return self.db.scalar(select(StudentEnrollment).where(
            StudentEnrollment.user_id == self.uid, StudentEnrollment.is_active.is_(True)))


@pytest.fixture
def s(db, client, student_client_for):
    return Site(db, student_client_for)


def _twice(s):
    """The student worked in last year's run and is now in a new run of the same version."""
    old = s.join(s.v1, LAST_YEAR)
    assert s.track(run_id=old.id).status_code == 200
    for answer in ("1", "2"):
        assert s.submit(answer, run_id=old.id).status_code == 200
    return old, s.join(s.v1, GOING)


# --- two runs of one version ---------------------------------------------

def test_a_new_run_of_the_same_version_starts_fresh(s):
    old, new = _twice(s)
    assert s.state() == {"version_id": s.v1.id, "current_item_id": None, "items": {}, "run_id": new.id}
    assert s.covered() == 0
    first = s.submit("1", run_id=new.id).json()
    assert (first["attempt_count"], first["score_correct"]) == (1, 1)
    assert s.track(run_id=new.id, time_spent=7, is_covered=None).json()["time_spent"] == 7
    page, quiz = s.page[s.v1.id], s.quiz[s.v1.id]
    assert s.saved() == sorted((r.id, i) for r in (old, new) for i in (page, quiz))
    rows = {r.run_id: r for r in s.db.scalars(select(UserItemState).where(UserItemState.item_id == quiz))}
    assert [(rows[r.id].attempt_count, rows[r.id].last_score_correct) for r in (old, new)] == [(2, 0), (1, 1)]
    pages = {r.run_id: r for r in s.db.scalars(select(UserItemState).where(UserItemState.item_id == page))}
    assert [(pages[r.id].time_spent, pages[r.id].is_covered) for r in (old, new)] == [(5, True), (7, False)]
    items = s.state()["items"]
    assert (items[str(quiz)]["attempt_count"], items[str(page)]["is_covered"]) == (1, False)
    assert s.covered() == 1


def test_the_teachers_table_and_details_show_their_own_run(s, admin_client):
    old, new = _twice(s)
    seq = s.db.scalar(select(Item.sequence_id).where(Item.id == s.page[s.v1.id]))
    s.db.execute(update(UserItemState).where(UserItemState.last_score_total == 1).values(last_score_correct=1))
    s.db.commit()

    def shown(run):
        (student,) = admin_client.get(f"/api/runs/{run.id}/dashboard/progress").json()["students"]
        items = admin_client.get(f"/api/runs/{run.id}/students/{s.uid}/sequences/{seq}/items").json()["items"]
        return (student["coverage"][0]["covered"], student["coverage"][0]["total"],
                student["quizzes"][0]["correct"], [i["is_covered"] for i in items], items[1]["last_score"])

    assert shown(old) == (2, 2, 1, [True, True], {"correct": 1, "total": 1})
    assert shown(new) == (0, 2, 0, [False, False], None)


def test_answers_are_revealed_per_run(s):
    old = s.join(s.v1, LAST_YEAR)
    s.v1.max_quiz_attempts = 1
    s.db.commit()
    s.submit("5", run_id=old.id)
    assert s.reveal().json()["questions"][0]["student_answer"] == "5"
    assert s.reveal().json()["run_id"] == old.id
    s.join(s.v1, GOING)
    assert s.reveal().status_code == 403
    assert s.submit("6").status_code == 409                    # no run named, and on another run before
    s.submit("6", run_id=s.enrolment().run_id)
    assert s.reveal().json()["questions"][0]["student_answer"] == "6"
    assert s.reveal().json()["run_id"] == s.enrolment().run_id


def test_taken_off_and_added_again_continues(s):
    r = s.join(s.v1, GOING)
    s.submit(run_id=r.id)
    s.leave(r)
    assert s.state()["run_id"] == r.id                         # the left version still shows its run
    assert s.my_version() == {"course_slug": "c", "course_id": s.course.id, "version_id": s.v1.id,
                              "is_active": False, "run_id": r.id,
                              "past": {"kind": "version", "id": s.v1.id}}
    s.add(r)
    assert s.submit("2", run_id=r.id).json()["attempt_count"] == 2


def test_an_unpublished_current_run_is_still_the_one_saved_to(s):
    r = s.join(s.v1, GOING)
    r.is_published = False
    s.db.commit()
    assert (s.state()["run_id"], s.my_version()["run_id"]) == (r.id, r.id)
    assert s.track(run_id=r.id).status_code == 200
    assert s.saved() == [(r.id, s.page[s.v1.id])]


def test_a_deleted_run_takes_its_progress_with_it(s):
    old, new = _twice(s)
    s.track(run_id=new.id)
    s.drop(old)
    assert s.saved() == [(new.id, s.page[s.v1.id])]


# --- the page names its run ----------------------------------------------

@pytest.mark.parametrize("to_other_version", [False, True])
def test_a_page_of_the_old_run_is_refused_and_writes_nothing(s, to_other_version):
    old = s.join(s.v1, LAST_YEAR)
    s.join(s.v2 if to_other_version else s.v1, GOING)
    for r in (s.track(run_id=old.id), s.submit(run_id=old.id), s.track(run_id=None), s.submit(run_id=None)):
        assert (r.status_code, r.json()) == (409, MOVED)
    assert s.saved() == []


def test_a_page_of_another_account_is_refused_first_and_writes_nothing(s):
    run = s.join(s.v1, LAST_YEAR)
    other = {"detail": "You are signed in as someone else now.", "error_code": "other_account"}
    for named in (run.id, None):                                # before the run check too
        for r in (s.track(run_id=named, user_id=s.uid + 1), s.submit(run_id=named, user_id=s.uid + 1)):
            assert (r.status_code, r.json()) == (409, other)
    assert s.saved() == []
    reveal = f"/api/items/{s.quiz[s.v1.id]}/reveal?user_id="
    r = s.client.get(f"{reveal}{s.uid + 1}")
    assert (r.status_code, r.json()) == (409, other)            # not "attempts are left", which is about them
    assert s.client.get(f"{reveal}{s.uid}").status_code == 403
    assert s.track(run_id=run.id, user_id=s.uid).status_code == 200
    assert s.submit(run_id=run.id, user_id=s.uid).status_code == 200
    assert s.submit("2", run_id=run.id, user_id=None).status_code == 200      # an older page does not say


def test_an_ended_enrolment_cannot_save(s):
    r = s.join(s.v1, GOING)
    s.leave(r)
    for named in (s.track(run_id=r.id), s.submit(run_id=r.id)):
        assert (named.status_code, named.json()) == (409, MOVED)
    for unnamed in (s.track(), s.submit()):
        assert (unnamed.status_code, unnamed.json()) == (403, {"detail": "Access denied"})
    assert s.saved() == []


def test_a_named_run_is_answered_before_a_disabled_version(s):
    old = s.join(s.v1, LAST_YEAR)
    now = s.join(s.v2, GOING)
    s.v1.is_disabled = s.v2.is_disabled = True
    s.db.commit()
    assert s.track(run_id=old.id).status_code == s.submit(run_id=old.id).status_code == 409
    assert s.track(version=s.v2, run_id=now.id).status_code == 403
    assert s.submit(version=s.v2, run_id=now.id).status_code == 403


def test_a_page_from_before_the_update_saves_to_the_only_run(s):
    r = s.join(s.v1, GOING)
    assert (s.track().status_code, s.submit().status_code) == (200, 200)
    assert {run for run, _ in s.saved()} == {r.id}


@pytest.mark.parametrize("trace", ["roster", "progress"])
def test_a_page_from_before_the_update_is_refused_after_a_move(s, trace):
    old = s.join(s.v1, LAST_YEAR)
    s.track(run_id=old.id)
    new = s.join(s.v1, GOING)
    if trace == "progress":
        s.leave(old)
    else:
        s.db.execute(delete(UserItemState))
        s.db.commit()
    before = s.saved()
    for r in (s.track(), s.submit()):
        assert (r.status_code, r.json()) == (409, MOVED)
    assert s.saved() == before
    assert s.track(run_id=new.id).status_code == 200


def test_runs_of_another_version_or_student_do_not_stop_an_older_page(s, make_user):
    old = s.join(s.v2, LAST_YEAR)
    s.track(version=s.v2, run_id=old.id)
    r = s.join(s.v1, GOING)
    other, theirs = make_user(), s.run(s.v1, COMING)
    s.db.add(RunStudent(run_id=theirs.id, user_id=other.id))
    s.db.add(UserItemState(user_id=other.id, item_id=s.page[s.v1.id], run_id=theirs.id))
    s.db.commit()
    assert s.track().status_code == 200
    assert (r.id, s.page[s.v1.id]) in s.saved()


# --- no run --------------------------------------------------------------

@pytest.fixture
def course_admin(s, make_user, student_client_for):
    user = make_user("a@example.com")
    s.db.add(CourseAdmin(course_id=s.course.id, user_id=user.id, role="main"))
    s.db.commit()
    return user.id, student_client_for(user.email)


def _enrol(s, user_id, run, active=True):
    s.db.add(RunStudent(run_id=run.id, user_id=user_id))
    s.db.add(StudentEnrollment(user_id=user_id, version_id=run.version_id, is_active=active, run_id=run.id))
    s.db.commit()


def test_the_superuser_saves_without_a_run(s, admin_client, superuser):
    assert s.state(client=admin_client)["run_id"] is None
    assert s.track(client=admin_client, run_id=None).status_code == 200
    assert s.track(client=admin_client).json()["time_spent"] == 10          # the same record
    assert s.submit(client=admin_client, run_id=None).status_code == 200
    assert {run for run, _ in s.saved(superuser.id)} == {None}
    assert len(s.state(client=admin_client)["items"]) == 2
    r = s.run(s.v1, GOING)
    assert s.track(client=admin_client, run_id=r.id).json() == MOVED


def test_an_admin_who_left_a_run_has_no_run(s, course_admin):
    uid, c = course_admin
    r = s.run(s.v1, GOING)
    _enrol(s, uid, r, active=False)
    s.db.add(UserItemState(user_id=uid, item_id=s.page[s.v1.id], run_id=r.id, is_covered=True))
    s.db.commit()
    assert (s.state(client=c)["run_id"], s.state(client=c)["items"]) == (None, {})
    assert (s.my_version(c)["run_id"], s.covered(c)) == (None, 0)
    for unnamed in (s.track(client=c), s.submit(client=c)):    # an older page may still show the run
        assert (unnamed.status_code, unnamed.json()) == (409, MOVED)
    assert s.track(client=c, run_id=None).status_code == 200
    assert (None, s.page[s.v1.id]) in s.saved(uid)
    refused = s.submit(client=c, run_id=None)                  # as before: only enrolled people submit
    assert (refused.status_code, refused.json()) == (403, {"detail": "Not enrolled"})


def test_an_admin_who_is_a_student_uses_the_run(s, course_admin, admin_client, superuser):
    uid, c = course_admin
    r = s.run(s.v1, GOING)
    for user_id, client in ((uid, c), (superuser.id, admin_client)):
        _enrol(s, user_id, r)
        assert s.state(client=client)["run_id"] == r.id
        assert s.track(client=client, run_id=r.id).status_code == 200
        assert s.submit(client=client, run_id=r.id).status_code == 200
        assert s.track(client=client, run_id=None).json() == MOVED
        assert {run for run, _ in s.saved(user_id)} == {r.id}


def test_an_enrolment_without_a_run_saves_without_one(s):
    s.db.add(StudentEnrollment(user_id=s.uid, version_id=s.v1.id, is_active=True))
    s.db.commit()
    assert s.state()["run_id"] is None
    assert s.track(run_id=None).status_code == 200
    r = s.join(s.v1, GOING)
    assert (s.state()["run_id"], s.state()["items"]) == (r.id, {})          # not carried into the run


def test_a_stranger_is_refused(s, make_user, student_client_for):
    make_user("x@example.com")
    c = student_client_for("x@example.com")
    assert (s.track(client=c, run_id=None).status_code, s.track(client=c).status_code) == (403, 403)
    assert s.submit(client=c, run_id=None).status_code == 403


# --- two people, or two pages, at once -----------------------------------

def _writes(s, run_id, uid):
    page, quiz, q = s.page[s.v1.id], s.quiz[s.v1.id], s.question[s.v1.id]
    return {
        "track_first_row": lambda db: track_item(
            page, TrackItemRequest(time_spent=5, run_id=run_id), user=db.get(User, uid), db=db),
        "quiz_first_row": lambda db: submit_quiz(
            quiz, QuizSubmitRequest(answers={str(q): "1"}, run_id=run_id), user=db.get(User, uid), db=db),
    }


def _pid(session):
    return session.scalar(text("SELECT pg_backend_pid()"))


def _wait_until_blocked(probe, waiting, holding):
    """Until the database says the `waiting` session waits for the `holding` one."""
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        probe.rollback()
        if holding in probe.scalar(text("SELECT pg_blocking_pids(:pid)"), {"pid": waiting}):
            return
        time.sleep(0.02)
    raise AssertionError("the second step should wait for the first")


def _step(answers, key, fn, session):
    try:
        fn(session)
        answers[key] = "ok"
    except HTTPException as exc:
        session.rollback()
        answers[key] = (exc.status_code, exc.detail)
    except Exception as exc:                                   # noqa: BLE001 - reported, then asserted
        session.rollback()
        answers[key] = repr(exc)


def _moves(s, run_id):
    """Each way to leave this run, as a step that does not commit."""
    uid, other = s.uid, s.run(s.v1, COMING).id

    def new_run(db):
        db.add(RunStudent(run_id=other, user_id=uid))
        db.flush()
        current_run.after_added(db, uid, db.get(Run, other))

    def delete_run(db):
        current_run.before_run_deleted(db, db.get(Run, run_id))
        db.delete(db.get(Run, run_id))
        db.flush()

    return other, {"taken_off": lambda db: remove_run_student(db, db.get(Run, run_id), uid),
                   "new_run": new_run, "run_deleted": delete_run}


@pytest.mark.parametrize("move", ["taken_off", "new_run", "run_deleted"])
@pytest.mark.parametrize("label", ["track_first_row", "quiz_first_row"])
def test_a_move_waits_for_a_save_which_stays_in_its_run(s, concurrency, monkeypatch, label, move):
    r, uid, answers = s.join(s.v1, GOING).id, s.uid, {}
    other, moves = _moves(s, r)
    parked, release = threading.Event(), threading.Event()

    def hook(name):
        if name == label:
            parked.set()
            assert release.wait(timeout=10)

    def leave(db):
        moves[move](db)
        db.commit()

    monkeypatch.setattr(advisory, "interleave_hook", hook)
    saver, mover, probe = concurrency.make_sessions(3)
    pids = _pid(mover), _pid(saver)
    concurrency.spawn(_step, answers, "save", _writes(s, r, uid)[label], saver)
    try:
        assert parked.wait(timeout=10)
        concurrency.spawn(_step, answers, "move", leave, mover)
        _wait_until_blocked(probe, *pids)
    finally:
        release.set()
    for t in concurrency.threads:
        t.join(timeout=10)
    assert answers == {"save": "ok", "move": "ok"}
    assert [run for run, _ in s.saved()] == ([] if move == "run_deleted" else [r])
    now = s.enrolment()
    assert (now.run_id if now else None) == (other if move == "new_run" else None)


@pytest.mark.parametrize("move", ["taken_off", "new_run", "run_deleted"])
@pytest.mark.parametrize("again", [True, False])
@pytest.mark.parametrize("label", ["track_first_row", "quiz_first_row"])
def test_a_save_waits_for_a_move_and_is_refused(s, concurrency, label, again, move):
    r, uid, answers = s.join(s.v1, GOING).id, s.uid, {}
    _, moves = _moves(s, r)
    save = _writes(s, r, uid)[label]
    if again:                                                  # the record is there already
        save(s.db)
    before = [] if move == "run_deleted" else s.values()
    s.db.commit()
    mover, saver, probe = concurrency.make_sessions(3)
    pids = _pid(saver), _pid(mover)
    read_before = saver.scalar(select(StudentEnrollment).where(StudentEnrollment.user_id == uid))
    moves[move](mover)
    try:
        concurrency.spawn(_step, answers, "save", save, saver)
        _wait_until_blocked(probe, *pids)
    finally:
        mover.commit()
    for t in concurrency.threads:
        t.join(timeout=10)
    assert answers == {"save": (409, MOVED["detail"])}
    assert s.values() == before
    assert read_before in saver                                # an object read earlier must not hide the move


def test_a_save_that_lost_the_first_record_still_holds_off_a_move(s, concurrency):
    r, uid, answers = s.join(s.v1, GOING).id, s.uid, {}
    page, version_id = s.page[s.v1.id], s.v1.id
    _, moves = _moves(s, r)
    save, other_page, mover, probe = concurrency.make_sessions(4)
    pids = _pid(mover), _pid(save)
    run_id = save_run_id(save, save.get(User, uid), save.get(CourseVersion, version_id), r, True)
    _writes(s, r, uid)["track_first_row"](other_page)
    assert add_progress_row(save, uid, page, run_id).time_spent == 5
    t = concurrency.spawn(_step, answers, "move", moves["taken_off"], mover)
    try:
        _wait_until_blocked(probe, *pids)
        assert answers == {}
    finally:
        save.commit()
    t.join(timeout=10)
    assert answers == {"move": "ok"}
    mover.rollback()


def test_a_long_roster_import_does_not_hold_up_a_save(s, concurrency):
    """Only a change to this student waits or makes them wait."""
    r, importer = s.join(s.v1, GOING), concurrency.make_sessions(1)[0]
    lock_enrolments(importer, s.course.id)
    t, answers = None, {}
    try:
        t = concurrency.spawn(_step, answers, "save", _writes(s, r.id, s.uid)["track_first_row"],
                              concurrency.make_sessions(1)[0])
        t.join(timeout=5)
        assert answers == {"save": "ok"}
    finally:
        importer.rollback()


@pytest.mark.parametrize("with_run", [True, False])
@pytest.mark.parametrize("label", ["track_first_row", "quiz_first_row"])
def test_two_first_saves_at_once_make_one_record(s, concurrency, monkeypatch, superuser, label, with_run):
    run_id, uid = (s.join(s.v1, GOING).id, s.uid) if with_run else (None, superuser.id)
    save = _writes(s, run_id, uid)[label]
    both, errors = threading.Barrier(2, timeout=10), []
    monkeypatch.setattr(advisory, "interleave_hook", lambda name: both.wait() if name == label else None)

    def go(session):
        try:
            save(session)
        except Exception as exc:                               # noqa: BLE001 - reported, then asserted
            session.rollback()
            errors.append(repr(exc))

    for t in [concurrency.spawn(go, session) for session in concurrency.make_sessions(2)]:
        t.join(timeout=15)
    # The second quiz save repeats the first one's answers, so it is refused.
    assert errors == ([] if label == "track_first_row" else ["HTTPException(status_code=409, detail='Change at least one answer first.')"])
    s.db.expire_all()
    assert s.db.scalar(select(func.count()).select_from(UserItemState)) == 1
    row = s.db.scalar(select(UserItemState))
    assert row.run_id == run_id
    assert (row.time_spent, row.attempt_count) == ((10, 0) if label == "track_first_row" else (0, 1))


def test_time_saved_by_another_page_meanwhile_is_kept(s, concurrency):
    r, uid = s.join(s.v1, GOING).id, s.uid
    track = _writes(s, r, uid)["track_first_row"]
    track(s.db)
    page, other_page = concurrency.make_sessions(2)
    read_before = page.scalar(select(UserItemState).where(UserItemState.user_id == uid))
    track(other_page)
    assert track(page).time_spent == 15
    assert read_before in page


@pytest.mark.parametrize("label", ["track_first_row", "quiz_first_row"])
def test_the_answer_is_right_when_the_record_goes_just_after_the_save(s, concurrency, label):
    r, uid = s.join(s.v1, GOING).id, s.uid
    saver, deleter = concurrency.make_sessions(2)

    @event.listens_for(saver, "after_commit")
    def delete_the_record(_session):
        deleter.execute(delete(UserItemState))
        deleter.commit()

    answer = _writes(s, r, uid)[label](saver)
    assert s.saved() == []
    if label == "track_first_row":
        assert (answer.time_spent, answer.is_covered) == (5, False)
    else:
        assert (answer.attempt_count, answer.score_correct, answer.can_retry) == (1, 1, True)


def _after_reading_enrolments(reader, step):
    """Runs `step` once, right after the reader's first look at the enrolments."""
    done = []

    @event.listens_for(reader.connection(), "after_cursor_execute")
    def once(_conn, _cursor, statement, *_):
        if "FROM student_enrollments" in statement and not done:
            done.append(True)
            step()
    return done


@pytest.mark.parametrize("move", ["taken_off", "other_version", "same_version"])
def test_a_move_while_the_course_list_is_read_mixes_nothing(s, concurrency, move):
    r, uid, v1 = s.join(s.v1, GOING).id, s.uid, s.v1.id
    s.track(run_id=r)
    later = s.run(s.v1 if move == "same_version" else s.v2, COMING).id
    mover, *readers = concurrency.make_sessions(3)

    def leave():
        if move == "taken_off":
            remove_run_student(mover, mover.get(Run, r), uid)
        else:
            mover.add(RunStudent(run_id=later, user_id=uid))
            mover.flush()
            current_run.after_added(mover, uid, mover.get(Run, later))
        mover.flush()

    def shown(reader, read):
        """What the page gets when the move lands after the enrolments were read; then the move is undone."""
        user = reader.get(User, uid)
        done = _after_reading_enrolments(reader, lambda: (leave(), mover.commit()))
        answer = read(user, reader)
        assert done
        return answer

    version = shown(readers[0], lambda user, db: resolve_my_version("c", user=user, db=db))
    assert (version.version_id, version.is_active, version.run_id) == (v1, True, r)
    s.db.execute(update(StudentEnrollment).values(is_active=StudentEnrollment.version_id == v1))
    if move == "taken_off":
        s.db.add(RunStudent(run_id=r, user_id=uid))
    else:
        s.db.execute(delete(RunStudent).where(RunStudent.run_id == later))
        s.db.execute(update(StudentEnrollment).where(StudentEnrollment.version_id == v1).values(run_id=r))
    s.db.commit()
    (course,) = shown(readers[1], lambda user, db: my_courses(user=user, db=db))
    assert (course.version_id, course.is_active, course.covered_items) == (v1, True, 1)
