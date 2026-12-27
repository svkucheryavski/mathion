"""Submit and Finish name the attempt they follow; a repeated attempt is refused; Finish ends a quiz early."""
import threading

import pytest
from sqlalchemy import select

from mathion.api import advisory
from mathion.api.quiz import finish_quiz, submit_quiz
from mathion.models_auth import User, UserItemState
from mathion.schemas import QuizFinishRequest, QuizSubmitRequest
from tests.test_current_run import GOING
from tests.test_progress_per_run import MOVED, Site

CHANGED = {"detail": "This quiz has a newer result than this page showed. It is shown now.",
           "error_code": "quiz_changed"}
SAME = {"detail": "Change at least one answer first."}


@pytest.fixture
def s(db, client, student_client_for):
    return Site(db, student_client_for)


@pytest.fixture
def run(s):
    return s.join(s.v1, GOING)


def _finish(s, attempt, run_id, client=None):
    return (client or s.client).post(f"/api/items/{s.quiz[s.v1.id]}/finish", json={"attempt": attempt, "run_id": run_id})


def _row(s, uid=None):
    s.db.expire_all()
    return s.db.scalar(select(UserItemState).where(
        UserItemState.user_id == (uid or s.uid), UserItemState.item_id == s.quiz[s.v1.id]))


def _q(s):
    return str(s.question[s.v1.id])


# --- submit names its attempt ---------------------------------------------------

def test_stale_attempt_refused(s, run):
    assert s.submit("2", run_id=run.id, attempt=0).status_code == 200
    r = s.submit("3", run_id=run.id, attempt=0)
    assert (r.status_code, r.json()) == (409, CHANGED)
    assert _row(s).attempt_count == 1


def test_stale_first_attempt_leaves_no_row(s, run):
    r = s.submit("2", run_id=run.id, attempt=1)
    assert (r.status_code, r.json()) == (409, CHANGED)
    assert _row(s) is None


def test_stale_attempt_at_limit_is_quiz_changed(s, run):
    for n, answer in enumerate(("2", "3", "4")):
        assert s.submit(answer, run_id=run.id, attempt=n).status_code == 200
    r = s.submit("5", run_id=run.id, attempt=2)
    assert (r.status_code, r.json()) == (409, CHANGED)


def test_same_answers_refused(s, run):
    assert s.submit("2", run_id=run.id, attempt=0).status_code == 200
    r = s.submit("2", run_id=run.id, attempt=1)
    assert (r.status_code, r.json()) == (409, SAME)
    assert _row(s).attempt_count == 1


def _fix_key(s, value):
    from mathion.models import Question
    q = s.db.get(Question, s.question[s.v1.id])
    q.correct_numeric = value
    s.db.commit()


def test_same_answers_regraded_after_a_key_fix(s, run):
    assert s.submit("2", run_id=run.id, attempt=0).status_code == 200
    _fix_key(s, 2)
    r = s.submit("2", run_id=run.id, attempt=1)
    assert r.status_code == 200, r.text
    assert (r.json()["attempt_count"], r.json()["score_correct"]) == (2, 1)
    assert r.json()["marks"] == {_q(s): "correct"}


def test_same_answers_still_refused_when_the_grade_holds(s, run):
    assert s.submit("2", run_id=run.id, attempt=0).status_code == 200
    _fix_key(s, 5)
    r = s.submit("2", run_id=run.id, attempt=1)
    assert (r.status_code, r.json()) == (409, SAME)


def test_state_says_when_the_saved_answers_grade_differently(s, run):
    assert s.submit("2", run_id=run.id, attempt=0).status_code == 200
    assert s.state()["items"][str(s.quiz[s.v1.id])]["grade_changed"] is False
    _fix_key(s, 2)
    assert s.state()["items"][str(s.quiz[s.v1.id])]["grade_changed"] is True


def test_no_grade_changed_where_the_student_cannot_submit(s, run):
    assert s.submit("2", run_id=run.id, attempt=0).status_code == 200
    s.leave(run)
    _fix_key(s, 2)
    r = s.client.get(f"/api/versions/{s.v1.id}/state", params={"left": "true"})
    assert r.status_code == 200, r.text
    assert r.json()["items"][str(s.quiz[s.v1.id])]["grade_changed"] is False


def test_submit_without_attempt_keeps_working(s, run):
    assert s.submit("2", run_id=run.id).status_code == 200
    assert s.submit("3", run_id=run.id).status_code == 200
    r = s.submit("3", run_id=run.id)
    assert (r.status_code, r.json()) == (409, SAME)
    assert _row(s).attempt_count == 2


def test_counted_submit_needs_run_id(s, run):
    r = s.client.post(f"/api/items/{s.quiz[s.v1.id]}/submit", json={"answers": {_q(s): "2"}, "attempt": 0})
    assert r.status_code == 422
    assert (s.submit("2", run_id=None, attempt=0).status_code, _row(s)) == (409, None)   # not this student's run
    assert s.submit("2", run_id=run.id, attempt=0).status_code == 200


# --- finish -------------------------------------------------------------------------

def test_finish_keeps_the_score(s, run):
    assert s.submit("1", run_id=run.id, attempt=0).status_code == 200
    r = _finish(s, 1, run.id)
    assert r.status_code == 200, r.text
    assert r.json() == {"item_id": s.quiz[s.v1.id], "attempt_count": 3, "max_attempts": 3, "score_correct": 1,
                        "score_total": 1, "last_answers": {_q(s): "1"}, "marks": {_q(s): "correct"}}
    assert s.reveal().status_code == 200


def test_finish_is_saved(s, run, concurrency):
    assert s.submit("2", run_id=run.id, attempt=0).status_code == 200
    assert _finish(s, 1, run.id).status_code == 200
    (other,) = concurrency.make_sessions(1)
    row = other.scalar(select(UserItemState).where(UserItemState.item_id == s.quiz[s.v1.id]))
    assert row.attempt_count == 3


def test_stale_finish_refused(s, run):
    for n, answer in enumerate(("2", "3")):
        assert s.submit(answer, run_id=run.id, attempt=n).status_code == 200
    r = _finish(s, 1, run.id)
    assert (r.status_code, r.json()) == (409, CHANGED)
    assert _row(s).attempt_count == 2


def test_finish_replay_after_finish_is_stale(s, run):
    assert s.submit("2", run_id=run.id, attempt=0).status_code == 200
    assert _finish(s, 1, run.id).status_code == 200
    r = _finish(s, 1, run.id)
    assert (r.status_code, r.json()) == (409, CHANGED)


def test_finish_at_max_is_idempotent(s, run):
    assert s.submit("2", run_id=run.id, attempt=0).status_code == 200
    first = _finish(s, 1, run.id).json()
    again = _finish(s, 3, run.id)
    assert (again.status_code, again.json()) == (200, first)


def test_finish_needs_an_attempt(s, run):
    r = _finish(s, 1, run.id)
    assert (r.status_code, r.json()) == (409, {"detail": "Nothing to finish yet"})
    assert _row(s) is None


def test_finish_touches_only_own_row(s, run):
    other = User(email="o@example.com", full_name="O")
    s.db.add(other)
    s.db.flush()
    s.db.add(UserItemState(user_id=other.id, item_id=s.quiz[s.v1.id], run_id=run.id, attempt_count=1,
                           last_answers={_q(s): "5"}, last_score_correct=0, last_score_total=1))
    s.db.commit()
    assert s.submit("2", run_id=run.id, attempt=0).status_code == 200
    assert _finish(s, 1, run.id).status_code == 200
    assert (_row(s).attempt_count, _row(s, other.id).attempt_count) == (3, 1)


def test_finish_not_enrolled(s, run, student_client_for):
    s.db.add(User(email="x@example.com", full_name="X"))
    s.db.commit()
    assert _finish(s, 1, None, client=student_client_for("x@example.com")).status_code == 403


def test_finish_ended_enrolment_refused(s, run):
    assert s.submit("2", run_id=run.id, attempt=0).status_code == 200
    s.leave(run)
    s.db.commit()
    r = _finish(s, 1, run.id)
    assert (r.status_code, r.json()) == (409, MOVED)
    assert _row(s).attempt_count == 1


def test_finish_wrong_run_refused(s, run):
    assert s.submit("2", run_id=run.id, attempt=0).status_code == 200
    r = _finish(s, 1, None)
    assert (r.status_code, r.json()) == (409, MOVED)
    assert _row(s).attempt_count == 1


def test_finish_legacy_list_answers(s, run):
    s.db.add(UserItemState(user_id=s.uid, item_id=s.quiz[s.v1.id], run_id=run.id, attempt_count=1,
                           last_answers=[{"q": 1, "a": "x"}], last_marks={"1": "correct"},
                           last_score_correct=0, last_score_total=1))
    s.db.commit()
    r = _finish(s, 1, run.id)
    assert r.status_code == 200, r.text
    assert (r.json()["last_answers"], r.json()["marks"]) == ({}, None)
    assert s.reveal().status_code == 200


# --- two writes at once ---------------------------------------------------------

def _race(s, concurrency, monkeypatch, calls):
    """Runs both calls so that each reads the count before either updates it."""
    both, results = threading.Barrier(2, timeout=10), {}
    monkeypatch.setattr(advisory, "interleave_hook", lambda name: both.wait() if name == "quiz_counted_update" else None)

    def go(key, call, session):
        try:
            call(session)
            results[key] = "ok"
        except Exception as exc:                               # noqa: BLE001 - reported, then asserted
            session.rollback()
            results[key] = getattr(exc, "detail", repr(exc))

    for t in [concurrency.spawn(go, k, c, session) for (k, c), session in zip(calls.items(), concurrency.make_sessions(2))]:
        t.join(timeout=15)
    return results


def _submitter(quiz, q, uid, run_id, answer, attempt=None):
    body = {"answers": {q: answer}, "run_id": run_id} | ({} if attempt is None else {"attempt": attempt})
    return lambda db: submit_quiz(quiz, QuizSubmitRequest(**body), user=db.get(User, uid), db=db)


def test_submit_and_finish_race(s, run, concurrency, monkeypatch):
    assert s.submit("2", run_id=run.id, attempt=0).status_code == 200
    quiz, q, uid, run_id = s.quiz[s.v1.id], _q(s), s.uid, run.id      # plain values: no shared session in threads
    results = _race(s, concurrency, monkeypatch, {
        "submit": _submitter(quiz, q, uid, run_id, "1", attempt=1),
        "finish": lambda db: finish_quiz(quiz, QuizFinishRequest(attempt=1, run_id=run_id), user=db.get(User, uid), db=db),
    })
    assert sorted(results.values()) == sorted(["ok", CHANGED["detail"]])
    row = _row(s)
    if results["submit"] == "ok":
        assert (row.attempt_count, row.last_answers, row.last_score_correct, row.last_marks) == (2, {q: "1"}, 1, {q: "correct"})
    else:
        assert (row.attempt_count, row.last_answers, row.last_score_correct, row.last_marks) == (3, {q: "2"}, 0, {q: "incorrect"})


def test_two_tabs_submit_at_once(s, run, concurrency, monkeypatch):
    assert s.submit("2", run_id=run.id, attempt=0).status_code == 200
    quiz, q, uid, run_id = s.quiz[s.v1.id], _q(s), s.uid, run.id
    results = _race(s, concurrency, monkeypatch, {
        "a": _submitter(quiz, q, uid, run_id, "3", attempt=1), "b": _submitter(quiz, q, uid, run_id, "4", attempt=1)})
    assert sorted(results.values()) == sorted(["ok", CHANGED["detail"]])
    winner = "3" if results["a"] == "ok" else "4"
    assert (_row(s).attempt_count, _row(s).last_answers) == (2, {q: winner})


def test_older_pages_at_once_on_the_last_attempt(s, run, concurrency, monkeypatch):
    for answer in ("2", "3"):
        assert s.submit(answer, run_id=run.id).status_code == 200
    quiz, q, uid, run_id = s.quiz[s.v1.id], _q(s), s.uid, run.id
    results = _race(s, concurrency, monkeypatch, {
        "a": _submitter(quiz, q, uid, run_id, "4"), "b": _submitter(quiz, q, uid, run_id, "5")})
    assert sorted(results.values()) == sorted(["ok", "Max attempts reached"])
    assert _row(s).attempt_count == 3
