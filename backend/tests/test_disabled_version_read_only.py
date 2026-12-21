"""A disabled version freezes its runs: reads work, writes answer 403."""
import io
import os
import time
from datetime import date, datetime, timezone

import pytest
from sqlalchemy import func, select

from fastapi import HTTPException

from mathion.api.evaluations import create_evaluation, patch_evaluation
from mathion.api.mini_projects import patch_mini_project
from mathion.api.run_teachers import remove_teacher
from mathion.api.runs import delete_run
from mathion.api.submission_files import run_asset_storage_dir
from mathion.api.versions import disable_version
from mathion.models import Block, CourseVersion, Evaluation, Group, MiniProject, Run, RunAsset, RunStudent, Submission, User
from mathion.schemas import EvaluationUpdate, MiniProjectUpdate
from tests.conftest import FAR_DEADLINE_ISO, NEAR_DEADLINE_ISO
from tests.publishing import new_run
from tests.test_run_versions import _race

DETAIL = "Run version is disabled"


def _extra_block(db, version_id, order):
    """A further published block of the version, free for a mini-project."""
    block = Block(version_id=version_id, title=f"B{order}", slug=f"b{order}", order=order,
                  published_at=datetime.now(timezone.utc))
    db.add(block)
    db.commit()
    return block.id


@pytest.fixture
def live(admin_client, student_client_for, db, seed_run_with_published_mp):
    """A run with groups, a file, a hand-in and a grade, plus an empty draft run, on an enabled version."""
    run, ga, gb, mp = seed_run_with_published_mp()
    empty_group = admin_client.post(f"/api/runs/{run['id']}/groups", json={"name": "Empty"})
    assert empty_group.status_code == 201, empty_group.text
    run_obj = db.get(Run, run["id"])
    draft = new_run(admin_client, run_obj.version.course_id, title="Draft", start_date="2026-01-01",
                    end_date="2026-02-01", version_id=run_obj.version_id)
    assert draft.status_code == 201, draft.text
    asset = admin_client.post(f"/api/runs/{run['id']}/assets",
                              files={"file": ("data.csv", io.BytesIO(b"a,b\n1,2"), "text/csv")})
    assert asset.status_code == 201, asset.text
    sub = student_client_for("alice@example.com").post(
        f"/api/mini-projects/{mp['id']}/submissions",
        data={"group_id": ga["id"]}, files={"file": ("r.pdf", io.BytesIO(b"%PDF-1.4"), "application/pdf")})
    assert sub.status_code == 201, sub.text
    sub = sub.json()
    ev = admin_client.post(f"/api/submissions/{sub['id']}/evaluation", data={"result": "accepted"})
    assert ev.status_code == 201, ev.text
    bob_sub = student_client_for("bob@example.com").post(
        f"/api/mini-projects/{mp['id']}/submissions",
        data={"group_id": gb["id"]}, files={"file": ("b.pdf", io.BytesIO(b"%PDF-1.4"), "application/pdf")})
    assert bob_sub.status_code == 201, bob_sub.text
    draft_mp = admin_client.post(f"/api/runs/{run['id']}/mini-projects", json={
        "block_id": _extra_block(db, run_obj.version_id, 2), "assignment_md": "Draft.",
        "hard_deadline": NEAR_DEADLINE_ISO, "resubmission_deadline": FAR_DEADLINE_ISO})
    assert draft_mp.status_code == 201, draft_mp.text
    free_block = _extra_block(db, run_obj.version_id, 3)
    alice = db.scalar(select(User).where(User.email == "alice@example.com"))
    bob = db.scalar(select(User).where(User.email == "bob@example.com"))
    return {"bob_sub": bob_sub.json(), "draft_mp": draft_mp.json(), "free_block": free_block,
            "course_id": run_obj.version.course_id,
            "run": run, "ga": ga, "gb": gb, "empty_group": empty_group.json(), "draft": draft.json(),
            "mp": mp, "asset": asset.json(), "sub": sub, "ev": ev.json(),
            "alice": alice.id, "bob": bob.id, "version_id": run_obj.version_id}


@pytest.fixture
def frozen(live, db):
    """The same world with its version disabled."""
    db.get(CourseVersion, live["version_id"]).is_disabled = True
    db.commit()
    return live


def _refused(response):
    assert response.status_code == 403, response.text
    assert response.json()["detail"] == DETAIL


def _roster(db, run_id):
    db.expire_all()
    return sorted((rs.user_id, rs.group_id) for rs in db.scalars(select(RunStudent).where(RunStudent.run_id == run_id)))


def _groups(db, run_id):
    db.expire_all()
    return sorted((g.id, g.name, g.is_disabled) for g in db.scalars(select(Group).where(Group.run_id == run_id)))


RUN_WRITES = {
    "patch run": lambda c, w: c.patch(f"/api/runs/{w['run']['id']}", json={"title": "Changed"}),
    "move student": lambda c, w: c.patch(f"/api/runs/{w['run']['id']}/students/{w['alice']}", json={"group_id": w["gb"]["id"]}),
    "remove student": lambda c, w: c.delete(f"/api/runs/{w['run']['id']}/students/{w['alice']}"),
    "bulk delete": lambda c, w: c.post(f"/api/runs/{w['run']['id']}/students/bulk-delete", json={"user_ids": [w["alice"]]}),
    "bulk move": lambda c, w: c.post(f"/api/runs/{w['run']['id']}/students/bulk-move", json={"user_ids": [w["alice"]], "group_id": w["gb"]["id"]}),
    "create group": lambda c, w: c.post(f"/api/runs/{w['run']['id']}/groups", json={"name": "New"}),
    "rename group": lambda c, w: c.patch(f"/api/groups/{w['ga']['id']}", json={"name": "Renamed"}),
    "disable group": lambda c, w: c.patch(f"/api/groups/{w['ga']['id']}", json={"is_disabled": True}),
    "delete group": lambda c, w: c.delete(f"/api/groups/{w['empty_group']['id']}"),
}


@pytest.mark.parametrize("name", list(RUN_WRITES))
def test_run_writes_refused_on_disabled_version(name, admin_client, db, frozen):
    run_id = frozen["run"]["id"]
    before = (_roster(db, run_id), _groups(db, run_id), db.get(Run, run_id).title)
    _refused(RUN_WRITES[name](admin_client, frozen))
    assert (_roster(db, run_id), _groups(db, run_id), db.get(Run, run_id).title) == before


def test_run_force_delete_refused_on_disabled_version(admin_client, db, frozen):
    run_id = frozen["run"]["id"]
    assert admin_client.post(f"/api/runs/{run_id}/unpublish").status_code == 200
    _refused(admin_client.delete(f"/api/runs/{run_id}?force=true"))
    db.expire_all()
    assert db.get(Run, run_id) is not None


def test_empty_run_delete_refused_on_disabled_version(admin_client, db, frozen):
    _refused(admin_client.delete(f"/api/runs/{frozen['draft']['id']}"))
    db.expire_all()
    assert db.get(Run, frozen["draft"]["id"]) is not None


def test_teacher_refused_on_disabled_version(student_client_for, db, frozen):
    teacher = student_client_for("teach@example.com")
    _refused(RUN_WRITES["patch run"](teacher, frozen))
    _refused(RUN_WRITES["move student"](teacher, frozen))
    db.expire_all()
    assert db.get(Run, frozen["run"]["id"]).title == "R"


def test_single_add_refused_before_unpublished_check(admin_client, db, frozen):
    users = db.scalar(select(func.count(User.id)))
    _refused(admin_client.post(f"/api/runs/{frozen['draft']['id']}/students", json={"email": "new3@example.com"}))
    db.expire_all()
    assert db.scalar(select(func.count(User.id))) == users


def test_batch_add_creates_no_account_on_disabled_version(admin_client, db, frozen):
    users = db.scalar(select(func.count(User.id)))
    _refused(admin_client.post(f"/api/runs/{frozen['run']['id']}/students/batch",
                               json={"rows": [{"email": "new1@example.com"}, {"email": "new2@example.com"}]}))
    db.expire_all()
    assert db.scalar(select(func.count(User.id))) == users


def test_allowed_on_disabled_version(admin_client, db, frozen):
    run_id = frozen["run"]["id"]
    assert admin_client.get(f"/api/runs/{run_id}/students").status_code == 200
    assert admin_client.post(f"/api/runs/{run_id}/render", json={"content_md": "Hello"}).status_code == 200
    assert admin_client.get(f"/api/runs/{run_id}/assets/data.csv").status_code == 200
    assert admin_client.get(f"/api/submissions/{frozen['sub']['id']}/file").status_code == 200
    assert admin_client.post(f"/api/runs/{run_id}/teachers", json={"email": "second@example.com"}).status_code == 201
    second = db.scalar(select(User).where(User.email == "second@example.com"))
    assert admin_client.delete(f"/api/runs/{run_id}/teachers/{second.id}").status_code == 204
    assert admin_client.post(f"/api/runs/{run_id}/unpublish").status_code == 200
    db.expire_all()
    assert db.get(CourseVersion, frozen["version_id"]).is_disabled is True


def _state(db, w):
    """What a refused write must leave alone."""
    db.expire_all()
    mps = sorted((m.id, m.assignment_md, m.is_published) for m in
                 db.scalars(select(MiniProject).where(MiniProject.run_id == w["run"]["id"])))
    assets = sorted((a.id, a.filename, a.file_size) for a in
                    db.scalars(select(RunAsset).where(RunAsset.run_id == w["run"]["id"])))
    evals = sorted((e.id, e.result, e.score) for e in db.scalars(select(Evaluation)))
    with open(os.path.join(run_asset_storage_dir(w["run"]["id"]), "data.csv"), "rb") as f:
        on_disk = f.read()
    run_dir = os.path.dirname(run_asset_storage_dir(w["run"]["id"]))
    files = sorted(os.path.relpath(os.path.join(d, f), run_dir) for d, _, fs in os.walk(run_dir) for f in fs)
    return mps, assets, evals, on_disk, files


def _csv(name, body=b"x,y\n3,4"):
    return {"file": (name, io.BytesIO(body), "text/csv")}


WORK_WRITES = {
    "create mini-project": lambda c, w: c.post(f"/api/runs/{w['run']['id']}/mini-projects", json={
        "block_id": w["free_block"], "assignment_md": "New.",
        "hard_deadline": NEAR_DEADLINE_ISO, "resubmission_deadline": FAR_DEADLINE_ISO}),
    "patch mini-project": lambda c, w: c.patch(f"/api/mini-projects/{w['draft_mp']['id']}", json={"assignment_md": "Changed."}),
    "delete mini-project": lambda c, w: c.delete(f"/api/mini-projects/{w['draft_mp']['id']}"),
    "publish mini-project": lambda c, w: c.post(f"/api/mini-projects/{w['draft_mp']['id']}/publish"),
    "upload run file": lambda c, w: c.post(f"/api/runs/{w['run']['id']}/assets", files=_csv("new.csv")),
    "replace run file": lambda c, w: c.put(f"/api/runs/{w['run']['id']}/assets/{w['asset']['id']}", files=_csv("data.csv")),
    "delete run file": lambda c, w: c.delete(f"/api/runs/{w['run']['id']}/assets/{w['asset']['id']}"),
    "grade": lambda c, w: c.post(f"/api/submissions/{w['bob_sub']['id']}/evaluation", data={"result": "accepted"}),
    "grade with feedback file": lambda c, w: c.post(
        f"/api/submissions/{w['bob_sub']['id']}/evaluation", data={"result": "minor_revision"},
        files={"file": ("fb.pdf", io.BytesIO(b"%PDF-1.4 feedback"), "application/pdf")}),
    "force delete mini-project": lambda c, w: c.delete(f"/api/mini-projects/{w['mp']['id']}?force=true"),
    "force delete run file": lambda c, w: c.delete(f"/api/runs/{w['run']['id']}/assets/{w['asset']['id']}?force=true"),
    "edit grade": lambda c, w: c.patch(f"/api/evaluations/{w['ev']['id']}", json={"score": 50}),
}


@pytest.mark.parametrize("name", list(WORK_WRITES))
def test_work_writes_refused_on_disabled_version(name, admin_client, db, frozen):
    before = _state(db, frozen)
    _refused(WORK_WRITES[name](admin_client, frozen))
    assert _state(db, frozen) == before


@pytest.mark.parametrize("name", list(WORK_WRITES))
def test_work_writes_succeed_on_enabled_version(name, admin_client, live):
    """The same calls succeed while the version is enabled, so the refusals above are the version's."""
    assert WORK_WRITES[name](admin_client, live).status_code in (200, 201, 204)


def _end_run(db, run_id):
    """Ends the run, so its version can be disabled."""
    run = db.get(Run, run_id)
    run.start_date, run.end_date = date(2026, 1, 1), date(2026, 1, 15)
    db.commit()


@pytest.mark.parametrize("write", ["grade", "patch mini-project"])
def test_write_waiting_on_disable_is_refused(write, live, db, superuser, concurrency, monkeypatch):
    _end_run(db, live["run"]["id"])
    me = superuser.id
    before = _state(db, live)
    drop = lambda s: disable_version(live["version_id"], db=s, user=s.get(User, me))  # noqa: E731
    calls = {
        "grade": lambda s: create_evaluation(live["bob_sub"]["id"], result="accepted", score=None, feedback_text=None,
                                             file=None, db=s, user=s.get(User, me)),
        "patch mini-project": lambda s: patch_mini_project(live["draft_mp"]["id"], MiniProjectUpdate(assignment_md="Late."),
                                                           db=s, user=s.get(User, me)),
    }
    first, second = _race(concurrency, monkeypatch, drop, "enrolment_locked", calls[write], live["course_id"])
    assert (first, second) == ("ok", (403, DETAIL))
    assert _state(db, live) == before


@pytest.mark.parametrize("write", ["grade", "patch mini-project"])
def test_removed_teacher_refused_under_lock(write, live, db, superuser, concurrency, monkeypatch):
    me = superuser.id
    teacher = db.scalar(select(User).where(User.email == "teach@example.com")).id
    before = _state(db, live)
    drop = lambda s: remove_teacher(live["run"]["id"], teacher, db=s, user=s.get(User, me))  # noqa: E731
    calls = {
        "grade": (lambda s: create_evaluation(live["bob_sub"]["id"], result="accepted", score=None, feedback_text=None,
                                              file=None, db=s, user=s.get(User, teacher)),
                  (404, "Submission not found")),
        "patch mini-project": (lambda s: patch_mini_project(live["draft_mp"]["id"], MiniProjectUpdate(assignment_md="Late."),
                                                            db=s, user=s.get(User, teacher)),
                               (403, "Run admin or teacher access required")),
    }
    call, refused = calls[write]
    first, second = _race(concurrency, monkeypatch, drop, "enrolment_locked", call, live["course_id"])
    assert first == "ok"
    assert second == refused
    assert _state(db, live) == before


def test_grade_locks_before_reading_block_and_group(live, admin_client, db, monkeypatch):
    """The course lock comes before the block and group reads, so a run delete cannot pull them away."""
    from sqlalchemy import event
    from mathion.api import advisory

    events = []
    real = advisory.advisory_xact_lock_shared

    def shared(session, ns, *ids):
        events.append(("lock", ns))
        return real(session, ns, *ids)

    def record(conn, cursor, statement, *args):
        if statement.lstrip().startswith("SELECT") and ("FROM groups" in statement or "FROM blocks" in statement):
            events.append(("read", statement.split("FROM ")[1].split()[0]))

    monkeypatch.setattr(advisory, "advisory_xact_lock_shared", shared)
    engine = db.get_bind()
    event.listen(engine, "before_cursor_execute", record)
    try:
        response = WORK_WRITES["grade with feedback file"](admin_client, live)
    finally:
        event.remove(engine, "before_cursor_execute", record)
    assert response.status_code == 201, response.text
    lock = events.index(("lock", advisory.LOCK_NS_ENROLLMENT))
    assert all(i > lock for i, e in enumerate(events) if e[0] == "read"), events
    assert {e[1] for e in events if e[0] == "read"} == {"blocks", "groups"}, events


@pytest.mark.parametrize("write", ["grade", "edit grade"])
def test_grading_waits_for_a_mini_project_delete(write, live, db, superuser, concurrency, monkeypatch):
    """Grading takes the mini-project lock, so a force delete's hand-ins gone meanwhile answer 404, not 409 or 500."""
    import threading
    from mathion.api import advisory
    from mathion.api.mini_projects import delete_mini_project
    from tests.conftest import lock_waiters

    me = superuser.id
    first, second, probe = concurrency.make_sessions(3)
    parked, release = threading.Event(), threading.Event()
    real = advisory.interleave_hook

    def hook(label):
        if label == "mp_delete" and threading.current_thread().name == "first":
            parked.set()
            if not release.wait(timeout=10):
                raise RuntimeError("release timed out")
        return real(label)

    monkeypatch.setattr(advisory, "interleave_hook", hook)
    calls = {
        "grade": (lambda s: create_evaluation(live["bob_sub"]["id"], result="accepted", score=None, feedback_text=None,
                                              file=None, db=s, user=s.get(User, me)),
                  (404, "Submission not found")),
        "edit grade": (lambda s: patch_evaluation(live["ev"]["id"], EvaluationUpdate(score=50), db=s, user=s.get(User, me)),
                       (404, "Evaluation not found")),
    }
    call, refused = calls[write]
    res = {}

    def run(key, fn, session):
        try:
            fn(session)
            res[key] = "ok"
        except HTTPException as exc:
            session.rollback()
            res[key] = (exc.status_code, exc.detail)
        except Exception as exc:                          # noqa: BLE001 - reported, then asserted
            session.rollback()
            res[key] = repr(exc)

    drop = lambda s: delete_mini_project(live["mp"]["id"], force=True, db=s, user=s.get(User, me))  # noqa: E731
    t = threading.Thread(target=run, args=("first", drop, first), name="first")
    t.start()
    concurrency.threads.append(t)
    try:
        assert parked.wait(timeout=10), "delete never reached mp_delete"
        concurrency.spawn(run, "second", call, second)
        deadline = time.monotonic() + 5
        while lock_waiters(probe, advisory.LOCK_NS_MINIPROJECT, live["mp"]["id"]) < 1 and time.monotonic() < deadline:
            time.sleep(0.02)
        waited = lock_waiters(probe, advisory.LOCK_NS_MINIPROJECT, live["mp"]["id"])
    finally:
        release.set()
    for th in concurrency.threads:
        th.join(timeout=10)
    assert waited == 1, "grading should wait on the mini-project lock"
    assert (res.get("first"), res.get("second")) == ("ok", refused)


class _ParentGone:
    """A session in which some rows vanish, as if a force delete committed just before."""

    def __init__(self, db, gone):
        self._db, self._gone = db, gone

    def get(self, model, *args, **kwargs):
        return None if model in self._gone else self._db.get(model, *args, **kwargs)

    def __getattr__(self, name):
        return getattr(self._db, name)


@pytest.mark.parametrize("write", ["grade", "edit grade"])
def test_grading_parent_gone_before_lock_is_hidden_404(write, live, db, superuser):
    me = db.get(User, superuser.id)
    with pytest.raises(HTTPException) as caught:
        if write == "grade":
            create_evaluation(live["bob_sub"]["id"], result="accepted", score=None, feedback_text=None, file=None,
                              db=_ParentGone(db, {MiniProject}), user=me)
        else:
            patch_evaluation(live["ev"]["id"], EvaluationUpdate(score=50), db=_ParentGone(db, {Submission}), user=me)
    hidden = "Submission not found" if write == "grade" else "Evaluation not found"
    assert (caught.value.status_code, caught.value.detail) == (404, hidden)


def test_grade_with_file_waiting_on_run_delete_is_404(live, admin_client, db, superuser, concurrency, monkeypatch):
    """A grade with a feedback PDF waits behind a force run delete, then finds the run gone."""
    from tempfile import SpooledTemporaryFile
    from starlette.datastructures import UploadFile

    assert admin_client.post(f"/api/runs/{live['run']['id']}/unpublish").status_code == 200
    me = superuser.id
    spool = SpooledTemporaryFile()
    spool.write(b"%PDF-1.4 feedback")
    spool.seek(0)
    drop = lambda s: delete_run(live["run"]["id"], force=True, db=s, user=s.get(User, me))  # noqa: E731
    grade = lambda s: create_evaluation(live["bob_sub"]["id"], result="minor_revision", score=None,  # noqa: E731
                                        feedback_text=None, file=UploadFile(file=spool, filename="fb.pdf"),
                                        db=s, user=s.get(User, me))
    try:
        first, second = _race(concurrency, monkeypatch, drop, "enrolment_locked", grade, live["course_id"])
    finally:
        spool.close()
    assert (first, second) == ("ok", (404, "Run not found"))
    db.expire_all()
    assert db.get(Run, live["run"]["id"]) is None


def test_grade_on_a_resubmission_is_refused_for_the_version_first(admin_client, db, frozen):
    """The version answers before the auto-accepted resubmission's 409."""
    db.get(Submission, frozen["bob_sub"]["id"]).is_resubmission = True
    db.commit()
    _refused(admin_client.post(f"/api/submissions/{frozen['bob_sub']['id']}/evaluation", data={"result": "accepted"}))


def test_grade_refused_for_the_version_reads_no_block_or_group(admin_client, db, frozen):
    """The version answers before the feedback file's block and group lookups."""
    from sqlalchemy import event

    reads = []

    def record(conn, cursor, statement, *args):
        if statement.lstrip().startswith("SELECT") and ("FROM groups" in statement or "FROM blocks" in statement):
            reads.append(statement.split("FROM ")[1].split()[0])

    engine = db.get_bind()
    event.listen(engine, "before_cursor_execute", record)
    try:
        response = WORK_WRITES["grade with feedback file"](admin_client, frozen)
    finally:
        event.remove(engine, "before_cursor_execute", record)
    _refused(response)
    assert reads == []


@pytest.mark.parametrize("write", ["grade", "edit grade"])
def test_grade_answers_even_when_a_force_delete_lands_right_after_its_commit(write, admin_client, db, live):
    """The answer is read before the commit, so a delete just after it cannot turn a saved grade into a 500."""
    from sqlalchemy import delete, event

    sub_id = live["bob_sub"]["id"] if write == "grade" else live["sub"]["id"]
    engine = db.get_bind()
    deleted = []

    def gone(session):
        if deleted:
            return
        with engine.begin() as conn:
            deleted.append(conn.execute(delete(Evaluation).where(Evaluation.submission_id == sub_id)).rowcount)

    # The request shares the test's session: its commit is the one heard.
    event.listen(db, "after_commit", gone)
    try:
        response = WORK_WRITES[write](admin_client, live)
    finally:
        event.remove(db, "after_commit", gone)
    assert deleted == [1]
    assert response.status_code == (201 if write == "grade" else 200), response.text
    body = response.json()
    assert body["submission_id"] == sub_id
    if write == "edit grade":
        assert body["score"] == 50
