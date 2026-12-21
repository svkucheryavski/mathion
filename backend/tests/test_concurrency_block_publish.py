"""Unpublish against a student's first row or a new mini-project (block publishing B3, races)."""
import threading
import time
from datetime import date

import pytest
from fastapi import HTTPException
from sqlalchemy import select

from mathion.api import advisory
from mathion.api.draft_lock import lock_draft
from mathion.api.mini_projects import create_mini_project
from mathion.api.quiz import submit_quiz
from mathion.api.student import track_item
from mathion.api.versions import unpublish_block
from mathion.models import Block, Item, MiniProject, Run, Sequence
from mathion.models_auth import StudentEnrollment, User, UserItemState
from mathion.schemas import MiniProjectCreate, QuizSubmitRequest, TrackItemRequest
from tests.conftest import lock_waiters as _waiters
from tests.publishing import add_block

STAYS = "1 student has opened this block, so it stays published."
MP_STAYS = "A run has a mini-project for this block, so it stays published."
MP_REFUSED = "Mini-projects can only be made for published blocks."


def _world(w, db, make_user):
    """Two published blocks; block 2 has a page and a quiz; an enrolled student; a run with groups."""
    c = w.main_client
    v = c.post(f"/api/courses/{w.course.id}/versions", json={"label": "R", "info_md": ""}).json()["id"]
    b1, b2 = add_block(c, v, "B1"), add_block(c, v, "B2")
    seq = db.scalar(select(Sequence.id).where(Sequence.block_id == b2))
    quiz = c.post(f"/api/sequences/{seq}/items", json={"title": "Q", "type": "quiz"}).json()["id"]
    q = c.post(f"/api/items/{quiz}/questions", json={"text_md": "Q?", "type": "numeric_answer",
                                                     "correct_numeric": "1", "precision": 2}).json()["id"]
    for b in (b1, b2):
        assert c.post(f"/api/blocks/{b}/publish").status_code == 200
    page = db.scalar(select(Item.id).where(Item.sequence_id == seq, Item.type == "static_page"))
    student = make_user()
    db.add(StudentEnrollment(user_id=student.id, version_id=v, is_active=True))
    run = Run(version_id=v, title="R", start_date=date(2026, 1, 1), end_date=date(2026, 12, 31), groups_enabled=True)
    db.add(run)
    db.commit()
    return dict(v=v, b1=b1, b2=b2, page=page, quiz=quiz, q=q, student=student.id, main=w.main.id, run=run.id)


def _race(concurrency, monkeypatch, first, label, second, key, ns=advisory.LOCK_NS_BLOCK):
    """`first` parks at `label`; `second` must queue behind it on lock (`ns`, key); then `first` goes on."""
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
        while _waiters(probe, ns, key) < 1 and time.monotonic() < deadline:
            time.sleep(0.02)
        assert _waiters(probe, ns, key) == 1, f"second should wait on lock namespace {ns}"
    finally:
        release.set()
    for t in concurrency.threads:
        t.join(timeout=10)
    return result["first"], result["second"]


def _unpublish(t):
    return lambda s: unpublish_block(t["b2"], db=s, user=s.get(User, t["main"]))


def _track(t):
    return lambda s: track_item(t["page"], TrackItemRequest(time_spent=5), user=s.get(User, t["student"]), db=s)


def _submit(t):
    return lambda s: submit_quiz(t["quiz"], QuizSubmitRequest(answers={str(t["q"]): "1"}),
                                 user=s.get(User, t["student"]), db=s)


def _make_mp(t):
    return lambda s: create_mini_project(t["run"], MiniProjectCreate(block_id=t["b2"], assignment_md="x"),
                                         db=s, user=s.get(User, t["main"]))


def _end(db, t):
    db.expire_all()
    published = db.get(Block, t["b2"]).published_at is not None
    rows = db.scalar(select(UserItemState.id).where(UserItemState.user_id == t["student"]).limit(1)) is not None
    mps = db.scalar(select(MiniProject.id).where(MiniProject.block_id == t["b2"]).limit(1)) is not None
    return published, rows, mps


STUDENT = {"track": (_track, "track_first_row"), "submit": (_submit, "quiz_first_row")}


@pytest.mark.parametrize("kind", list(STUDENT))
def test_unpublish_first_then_the_student_gets_404(concurrency, monkeypatch, co_admin_course, db, make_user, kind):
    t = _world(co_admin_course, db, make_user)
    write, _label = STUDENT[kind]
    first, second = _race(concurrency, monkeypatch, _unpublish(t), "unpublish_checked", write(t), t["b2"])
    assert (first, second) == ("ok", (404, "Item not found"))
    assert _end(db, t) == (False, False, False)


@pytest.mark.parametrize("kind", list(STUDENT))
def test_student_first_then_unpublish_is_refused(concurrency, monkeypatch, co_admin_course, db, make_user, kind):
    t = _world(co_admin_course, db, make_user)
    write, label = STUDENT[kind]
    first, second = _race(concurrency, monkeypatch, write(t), label, _unpublish(t), t["b2"])
    assert (first, second) == ("ok", (409, STAYS))
    assert _end(db, t) == (True, True, False)


def test_unpublish_first_then_the_mini_project_is_refused(concurrency, monkeypatch, co_admin_course, db, make_user):
    t = _world(co_admin_course, db, make_user)
    # A mini-project first shares the course lock, which the unpublish holds.
    first, second = _race(concurrency, monkeypatch, _unpublish(t), "unpublish_checked", _make_mp(t),
                          co_admin_course.course.id, ns=advisory.LOCK_NS_ENROLLMENT)
    assert (first, second) == ("ok", (409, MP_REFUSED))
    assert _end(db, t) == (False, False, False)


def test_mini_project_first_then_unpublish_is_refused(concurrency, monkeypatch, co_admin_course, db, make_user):
    t = _world(co_admin_course, db, make_user)
    first, second = _race(concurrency, monkeypatch, _make_mp(t), "mp_create_checked", _unpublish(t),
                          co_admin_course.course.id, ns=advisory.LOCK_NS_ENROLLMENT)
    assert (first, second) == ("ok", (409, MP_STAYS))
    assert _end(db, t) == (True, False, True)


def test_student_not_blocked_by_draft_lock(concurrency, co_admin_course, db, make_user):
    t = _world(co_admin_course, db, make_user)
    holder, worker = concurrency.make_sessions(2)
    lock_draft(holder, t["v"])
    result = {}

    def track():
        try:
            _track(t)(worker)
            result["track"] = "ok"
        except Exception as exc:                          # noqa: BLE001 - reported, then asserted
            worker.rollback()
            result["track"] = repr(exc)

    try:
        th = concurrency.spawn(track)
        th.join(timeout=5)
        assert result == {"track": "ok"}, "a first track must not wait for an author's draft lock"
    finally:
        holder.rollback()


def test_a_queued_unpublish_does_not_hold_up_a_student(concurrency, co_admin_course, db, make_user):
    t = _world(co_admin_course, db, make_user)
    holder, su, st, probe = concurrency.make_sessions(4)
    lock_draft(holder, t["v"])                         # an author's save or a copy in progress
    result = {}

    def run(key, fn, session):
        try:
            fn(session)
            result[key] = "ok"
        except HTTPException as exc:
            session.rollback()
            result[key] = (exc.status_code, exc.detail)

    try:
        concurrency.spawn(run, "unpublish", _unpublish(t), su)
        deadline = time.monotonic() + 5
        while _waiters(probe, advisory.LOCK_NS_VERSION_INFO, t["v"]) < 1 and time.monotonic() < deadline:
            time.sleep(0.02)
        assert _waiters(probe, advisory.LOCK_NS_VERSION_INFO, t["v"]) == 1, "unpublish should wait on the draft lock"
        concurrency.spawn(run, "track", _track(t), st).join(timeout=5)
        assert result == {"track": "ok"}, "a first track must not wait behind a queued unpublish"
    finally:
        holder.rollback()
    for th in concurrency.threads:
        th.join(timeout=10)
    assert result == {"track": "ok", "unpublish": (409, STAYS)}


def test_first_quiz_submit_checks_the_questions_after_the_lock(concurrency, monkeypatch, co_admin_course, db,
                                                               make_user):
    """A quiz changed (unpublish, edit, publish) before the first submit's lock is graded as it is now. (Codex)"""
    from decimal import Decimal

    from mathion.api import quiz as quiz_api
    from mathion.models import Question
    t = _world(co_admin_course, db, make_user)
    editor, s = concurrency.make_sessions(2)
    real = quiz_api.lock_block_for_students

    def lock(session, block_id):
        editor.add(Question(item_id=t["quiz"], text_md="Q2?", text_html="<p>Q2?</p>", type="numeric_answer",
                            order=2, correct_numeric=Decimal("2"), precision=2))
        editor.commit()                                # the quiz changed meanwhile
        return real(session, block_id)
    monkeypatch.setattr(quiz_api, "lock_block_for_students", lock)
    with pytest.raises(HTTPException) as e:
        _submit(t)(s)
    assert e.value.status_code == 422
    s.rollback()
    db.expire_all()
    assert db.scalar(select(UserItemState.id).where(UserItemState.user_id == t["student"])) is None
