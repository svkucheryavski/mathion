"""Hand-ins, evaluations and their files: who reads them, and when a hand-in is accepted (design, section 7)."""
import io
import os
import threading
from datetime import timedelta
from tempfile import SpooledTemporaryFile

import pytest
from sqlalchemy import delete, select, update
from starlette.datastructures import UploadFile

from mathion.api import advisory, submissions
from mathion.api.current_run import after_added, after_left, lock_enrolments
from mathion.api.submission_files import submission_storage_dir
from mathion.api.submissions import create_submission
from mathion.models import Block, CourseVersion, Evaluation, Group, MiniProject, Run, RunStudent, Submission
from mathion.models_auth import User
from tests.test_current_run import GOING, LAST_YEAR

PDF = ("r.pdf", b"%PDF-1.4 x", "application/pdf")
MOVED_GROUP = {"detail": "You have been moved to another group. Check the page and hand in again.",
               "error_code": "group_changed"}


def _work(a):
    """Every address of the group's work in run `a`."""
    return {
        "list": f"/api/mini-projects/{a.mp_id}/submissions",
        "submission": f"/api/submissions/{a.submission_id}",
        "file": f"/api/submissions/{a.submission_id}/file",
        "evaluation": f"/api/submissions/{a.submission_id}/evaluation",
        "feedback": f"/api/evaluations/{a.evaluation_id}/feedback-file",
        "run file": f"/api/runs/{a.run_id}/assets/{a.asset_filename}",
    }


def _new_run(db, version_id, user_id, when=GOING):
    """The student moves on to a new run of the version."""
    run = Run(version_id=version_id, title="New", start_date=when[0], end_date=when[1], is_published=True)
    db.add(run)
    db.flush()
    db.add(RunStudent(run_id=run.id, user_id=user_id))
    db.flush()
    after_added(db, user_id, run)
    db.commit()
    return run


@pytest.fixture
def world(run_world, db):
    """Run A as `who`: the client to ask with and the parameters that name the run."""
    a = run_world.a
    old = db.get(Run, a.run_id)
    old.start_date, old.end_date = LAST_YEAR
    db.commit()

    def become(who):
        if who == "current":
            return a.student_client, {}
        if who == "past":
            _new_run(db, a.version_id, a.student_id)
            return a.student_client, {"past_run": a.run_id}
        if who == "left":
            db.execute(delete(RunStudent).where(RunStudent.run_id == a.run_id, RunStudent.user_id == a.student_id))
            after_left(db, a.student_id, old)
            db.commit()
            return a.student_client, {}
        return run_world.b.student_client, {}

    run_world.become = become
    return run_world


HIDDEN = {
    "disabled version": lambda db, a: db.execute(
        update(CourseVersion).where(CourseVersion.id == a.version_id).values(is_disabled=True)),
    "unpublished run": lambda db, a: db.execute(update(Run).where(Run.id == a.run_id).values(is_published=False)),
    "unpublished block": lambda db, a: db.execute(update(Block).where(Block.id == a.block_id).values(published_at=None)),
    "unpublished mini-project": lambda db, a: db.execute(
        update(MiniProject).where(MiniProject.id == a.mp_id).values(is_published=False)),
}


@pytest.mark.parametrize("state", ["open", *HIDDEN])
@pytest.mark.parametrize("who", ["current", "past", "left", "stranger"])
def test_who_reads_the_groups_work(world, db, who, state):
    client, named = world.become(who)
    if state != "open":
        HIDDEN[state](db, world.a)
        db.commit()
    got = {name: client.get(url).status_code for name, url in _work(world.a).items()}
    if state == "open" and who in ("current", "past"):
        assert got == dict.fromkeys(got, 200)
    else:
        assert {name: code in (403, 404) for name, code in got.items()} == dict.fromkeys(got, True), got
    detail = client.get(f"/api/courses/{world.course.slug}/blocks/{world.a.block_slug}/mini-project", params=named)
    if who in ("current", "past"):
        assert detail.status_code in ((200,) if state == "open" else (403, 404)), detail.text
    elif who == "left":
        assert detail.status_code == 404
    staff = {name: world.a.teacher_client.get(url).status_code for name, url in _work(world.a).items()}
    assert staff == dict.fromkeys(staff, 200)          # the teacher keeps everything


@pytest.mark.parametrize("who", ["current", "past"])
def test_another_groups_work_stays_hidden(world, db, who):
    client, _ = world.become(who)
    other = Group(run_id=world.a.run_id, name="Other")
    db.add(other)
    db.flush()
    sub = Submission(mini_project_id=world.a.mp_id, group_id=other.id, submission_number=1,
                     submitted_by=world.a.teacher_id, file_path="o.pdf", file_size=1)
    db.add(sub)
    db.flush()
    ev = Evaluation(submission_id=sub.id, evaluated_by=world.a.teacher_id, result="rejected", feedback_file="f.pdf")
    db.add(ev)
    db.commit()
    folder = submission_storage_dir(world.a.run_id, other.id)
    os.makedirs(folder, exist_ok=True)
    for name in ("o.pdf", "f.pdf"):
        with open(os.path.join(folder, name), "wb") as f:
            f.write(PDF[1])
    for url in (f"/api/submissions/{sub.id}", f"/api/submissions/{sub.id}/file",
                f"/api/submissions/{sub.id}/evaluation", f"/api/evaluations/{ev.id}/feedback-file"):
        assert client.get(url).status_code == 404
        assert world.a.teacher_client.get(url).status_code == 200
    listed = client.get(f"/api/mini-projects/{world.a.mp_id}/submissions").json()
    assert [row["id"] for row in listed] == [world.a.submission_id]


# --- photos ------------------------------------------------------------------------

@pytest.mark.parametrize("who", ["current", "past", "left"])
def test_photos_of_the_people_of_the_run(world, db, make_user, who):
    from mathion.photo_access import may_see_photo
    a = world.a
    other = Group(run_id=a.run_id, name="Other")
    db.add(other)
    db.flush()
    mate, stranger, former = (make_user(full_name=n) for n in ("Mate", "Stranger", "Former"))
    db.add_all([
        RunStudent(run_id=a.run_id, user_id=mate.id, group_id=a.group_id),
        RunStudent(run_id=a.run_id, user_id=stranger.id, group_id=other.id),
        Submission(mini_project_id=a.mp_id, group_id=a.group_id, submission_number=2, submitted_by=former.id,
                   file_path="2.pdf", file_size=1),
    ])
    db.commit()
    world.become(who)
    me = db.get(User, a.student_id)
    seen = [may_see_photo(db, me, person) for person in (a.teacher_id, mate.id, former.id, stranger.id)]
    assert seen == ([False] * 4 if who == "left" else [True, True, True, False])
    assert may_see_photo(db, db.get(User, a.teacher_id), a.student_id)   # still named on the group's work
    HIDDEN["disabled version"](db, a)
    db.commit()
    assert [may_see_photo(db, me, p) for p in (a.teacher_id, mate.id, former.id)] == [False] * 3


# --- handing in --------------------------------------------------------------------

@pytest.fixture
def mine(world, db):
    """Run A with nothing handed in yet."""
    a = world.a
    db.execute(delete(Evaluation).where(Evaluation.id == a.evaluation_id))
    db.execute(delete(Submission).where(Submission.id == a.submission_id))
    run = db.get(Run, a.run_id)
    run.start_date, run.end_date = GOING
    db.commit()
    return world


def _hand_in(a, client=None, **data):
    return (client or a.student_client).post(
        f"/api/mini-projects/{a.mp_id}/submissions", files={"file": (PDF[0], io.BytesIO(PDF[1]), PDF[2])}, data=data)


def _stored(db, a):
    db.expire_all()
    return db.scalars(select(Submission.group_id).where(Submission.mini_project_id == a.mp_id)).all()


def _no_stray_files(a, *groups):
    for group_id in groups or (a.group_id,):
        folder = submission_storage_dir(a.run_id, group_id)
        assert not [f for f in (os.listdir(folder) if os.path.isdir(folder) else []) if f.startswith(".upload-")]


def test_hand_in(mine, db):
    a = mine.a
    assert _hand_in(a, group_id=a.group_id).status_code == 201
    assert _stored(db, a) == [a.group_id]
    _no_stray_files(a)


def test_hand_in_from_an_older_page(mine, db):
    r = _hand_in(mine.a)
    assert (r.status_code, r.json()) == (400, {"detail": "Reload the page and hand in again."})
    assert _stored(db, mine.a) == []


def test_hand_in_for_another_group(mine, db):
    a = mine.a
    other = Group(run_id=a.run_id, name="Other")
    db.add(other)
    db.commit()
    for group_id in (other.id, 999999):
        r = _hand_in(a, group_id=group_id)
        assert (r.status_code, r.json()) == (409, MOVED_GROUP)
    assert _stored(db, a) == []


@pytest.mark.parametrize("when", [GOING, LAST_YEAR], ids=["going", "ended"])
def test_hand_in_for_a_past_run(mine, db, when):
    a = mine.a
    _new_run(db, a.version_id, a.student_id)
    run = db.get(Run, a.run_id)
    run.start_date, run.end_date = when
    db.commit()
    r = _hand_in(a, group_id=a.group_id)
    assert (r.status_code, r.json()) == (403, {"detail": "You can hand in only for the run you are in now."})
    assert _stored(db, a) == []


@pytest.mark.parametrize("state", list(HIDDEN))
def test_hand_in_for_something_hidden(mine, db, state):
    HIDDEN[state](db, mine.a)
    db.commit()
    r = _hand_in(mine.a, group_id=mine.a.group_id)
    assert (r.status_code, r.json()) == (403, {"detail": "Mini-project not visible"})
    assert _stored(db, mine.a) == []


def test_hand_in_for_an_ended_run_that_is_still_current(mine, db):
    run = db.get(Run, mine.a.run_id)
    run.start_date, run.end_date = LAST_YEAR
    db.commit()
    assert _hand_in(mine.a, group_id=mine.a.group_id).status_code == 201


# What happens between the first checks and the lock, and the answer then.
def _move_group(db, a):
    other = Group(run_id=a.run_id, name="Other")
    db.add(other)
    db.flush()
    db.execute(update(RunStudent).where(RunStudent.run_id == a.run_id, RunStudent.user_id == a.student_id)
               .values(group_id=other.id))


def _take_off(db, a):
    db.execute(delete(RunStudent).where(RunStudent.run_id == a.run_id, RunStudent.user_id == a.student_id))
    after_left(db, a.student_id, db.get(Run, a.run_id))


MEANWHILE = {
    "another group": (_move_group, 409),
    "no group": (lambda db, a: db.execute(update(RunStudent).where(
        RunStudent.run_id == a.run_id, RunStudent.user_id == a.student_id).values(group_id=None)), 403),
    "group disabled": (lambda db, a: db.execute(update(Group).where(Group.id == a.group_id).values(is_disabled=True)), 409),
    "taken off": (_take_off, 403),
    "another run": (lambda db, a: _new_run(db, a.version_id, a.student_id), 403),
    "mini-project deleted": (lambda db, a: db.execute(delete(MiniProject).where(MiniProject.id == a.mp_id)), 404),
    "deadline passed": (lambda db, a: db.execute(update(MiniProject).where(MiniProject.id == a.mp_id).values(
        hard_deadline=MiniProject.hard_deadline - timedelta(days=90))), 409),
    **{state: (hide, 403) for state, hide in HIDDEN.items()},
}


@pytest.mark.parametrize("what", list(MEANWHILE))
def test_everything_is_checked_again_under_the_lock(mine, db, concurrency, monkeypatch, what):
    a = mine.a
    change, code = MEANWHILE[what]
    (other,) = concurrency.make_sessions(1)
    real = advisory.advisory_xact_lock_shared
    waiting = []

    def meanwhile(session, ns, *ids):
        if ns == advisory.LOCK_NS_ENROLLMENT:
            folder = submission_storage_dir(a.run_id, a.group_id)
            waiting.extend(f for f in os.listdir(folder) if f.startswith(".upload-"))
            change(other, a)
            other.commit()
        return real(session, ns, *ids)

    monkeypatch.setattr(advisory, "advisory_xact_lock_shared", meanwhile)
    r = _hand_in(a, group_id=a.group_id)
    assert len(waiting) == 1                           # the file was written before the lock
    assert r.status_code == code, r.text
    if what == "another group":
        assert r.json() == MOVED_GROUP
    assert _stored(db, a) == []
    _no_stray_files(a)


def test_the_order_of_the_locks(mine, db, monkeypatch):
    a, taken = mine.a, []
    for name in ("advisory_xact_lock", "advisory_xact_lock_shared"):
        def spy(session, ns, *ids, _real=getattr(advisory, name), _name=name):
            taken.append((_name, ns, ids))
            return _real(session, ns, *ids)
        monkeypatch.setattr(advisory, name, spy)
    assert _hand_in(a, group_id=a.group_id).status_code == 201
    assert taken == [
        ("advisory_xact_lock_shared", advisory.LOCK_NS_ENROLLMENT, (mine.course.id,)),
        ("advisory_xact_lock", advisory.LOCK_NS_MINIPROJECT, (a.mp_id,)),
        ("advisory_xact_lock", advisory.LOCK_NS_SUBMISSION, (a.mp_id, a.group_id)),
    ]


def test_a_move_waits_for_a_hand_in(mine, db, concurrency, monkeypatch):
    """A teacher moving the student while the file is being stored comes after it."""
    a = mine.a
    course_id = mine.course.id
    sa, sb = concurrency.make_sessions(2)
    parked, release, moved = threading.Event(), threading.Event(), threading.Event()
    errors = []

    def hook(label):
        if label == "submission_pending":
            parked.set()
            assert release.wait(timeout=10)

    monkeypatch.setattr(advisory, "interleave_hook", hook)

    def hand_in():
        try:
            spool = SpooledTemporaryFile()
            spool.write(PDF[1])
            spool.seek(0)
            create_submission(a.mp_id, UploadFile(file=spool, filename="r.pdf"), group_id=a.group_id,
                              db=sa, user=sa.get(User, a.student_id))
        except Exception as exc:                       # noqa: BLE001 - reported, then asserted
            errors.append(repr(exc))

    def move():
        lock_enrolments(sb, course_id)
        _move_group(sb, a)
        sb.commit()
        moved.set()

    t = concurrency.spawn(hand_in)
    assert parked.wait(timeout=10)
    t2 = concurrency.spawn(move)
    assert not moved.wait(timeout=0.5)
    release.set()
    t.join(timeout=10)
    t2.join(timeout=10)
    assert (errors, moved.is_set(), _stored(db, a)) == ([], True, [a.group_id])


def test_hand_ins_of_one_course_do_not_wait_for_each_other(mine, db, concurrency):
    (other,) = concurrency.make_sessions(1)
    advisory.advisory_xact_lock_shared(other, advisory.LOCK_NS_ENROLLMENT, mine.course.id)
    assert _hand_in(mine.a, group_id=mine.a.group_id).status_code == 201
    other.rollback()


def test_a_hand_in_from_a_page_of_another_account_is_refused(run_world, db):
    a = run_world.a
    url = f"/api/mini-projects/{a.mp_id}/submissions"
    count = lambda: len(db.scalars(select(Submission.id).where(Submission.mini_project_id == a.mp_id)).all())  # noqa: E731
    db.execute(update(Evaluation).where(Evaluation.id == a.evaluation_id).values(result="rejected"))      # open again
    db.commit()
    before = count()
    page = {"group_id": a.group_id, "user_id": a.student_id}
    r = a.student_client.post(url, files={"file": PDF}, data=page | {"user_id": a.student_id + 1000})
    assert (r.status_code, r.json()["error_code"], count()) == (409, "other_account", before)
    r = a.student_client.post(url, files={"file": PDF}, data=page)
    assert (r.status_code, count()) == (201, before + 1), r.text
