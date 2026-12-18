"""The disable confirm's counts: the students who lose access when a version is disabled."""
from datetime import date, timedelta

from mathion.api.authz import MAIN_ADMIN_ONLY
from mathion.models import Run, RunTeacher
from mathion.models_auth import StudentEnrollment

TODAY = date.today()


def _run(db, version_id, *, end, published=True):
    run = Run(version_id=version_id, title="R", start_date=end - timedelta(days=60), end_date=end,
              is_published=published)
    db.add(run)
    db.flush()
    return run


def test_counts_students_and_runs(co_admin_course, db, make_user):
    c = co_admin_course
    v, other = c.version.id, c.draft.id
    r1 = _run(db, v, end=TODAY - timedelta(days=1))
    _run(db, v, end=TODAY - timedelta(days=9))
    db.add(RunTeacher(run_id=r1.id, user_id=make_user().id))   # teachers keep their run pages
    s1, s2, s3, gone, elsewhere = make_user(), make_user(), make_user(), make_user(), make_user()
    gone.is_disabled = True                                    # no access left to lose
    db.add_all([StudentEnrollment(user_id=s1.id, version_id=v, is_active=True),
                StudentEnrollment(user_id=s2.id, version_id=v, is_active=True),
                StudentEnrollment(user_id=s3.id, version_id=v, is_active=False),  # former students lose it too
                StudentEnrollment(user_id=gone.id, version_id=v, is_active=True),
                StudentEnrollment(user_id=elsewhere.id, version_id=other, is_active=True)])
    _run(db, other, end=TODAY - timedelta(days=1))
    db.commit()
    r = c.main_client.get(f"/api/versions/{v}/disable-impact")
    assert r.status_code == 200
    assert r.json() == {"students": 3, "runs": 2, "ended_runs": 2}


def test_a_run_ending_today_or_later_is_not_ended(co_admin_course, db):
    # Matches the disable refusal: a published run with end_date >= today is still live.
    c = co_admin_course
    _run(db, c.version.id, end=TODAY, published=False)
    _run(db, c.version.id, end=TODAY + timedelta(days=30), published=False)
    db.commit()
    r = c.main_client.get(f"/api/versions/{c.version.id}/disable-impact")
    assert r.json() == {"students": 0, "runs": 2, "ended_runs": 0}


def test_nobody_affected(co_admin_course):
    c = co_admin_course
    r = c.main_client.get(f"/api/versions/{c.draft.id}/disable-impact")
    assert r.json() == {"students": 0, "runs": 0, "ended_runs": 0}


def test_only_the_main_admin_may_ask(co_admin_course, make_user, student_client_for):
    c = co_admin_course
    url = f"/api/versions/{c.version.id}/disable-impact"
    r = c.co_client.get(url)
    assert (r.status_code, r.json()["detail"]) == (403, MAIN_ADMIN_ONLY)
    assert student_client_for(make_user().email).get(url).status_code == 403
    assert c.main_client.get("/api/versions/999999/disable-impact").status_code == 404
