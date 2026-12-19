"""Who may see whose photo (spec §5): each test asks GET /api/users/{id}/photo for 200 or 404."""
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pytest
from sqlalchemy import delete, select

from mathion.models import (
    Block, CourseVersion, Evaluation, Group, MiniProject, Run, RunStudent, RunTeacher,
    Submission,
)
from mathion.database import SessionLocal
from mathion.models_auth import StudentEnrollment, User
from mathion.photo_jpeg import clean_jpeg
from mathion.profile_photos import store_photo

PHOTO = clean_jpeg((Path(__file__).parent / "fixtures" / "photos" / "chrome-canvas.jpg").read_bytes())[0]


def _sees(db, client, person_id: int) -> bool:
    """Gives the person a photo if they have none, then asks for it."""
    person = db.get(User, person_id)
    if person.photo_hash is None:
        store_photo(db, person, PHOTO)
        db.commit()
    r = client.get(f"/api/users/{person_id}/photo")
    assert r.status_code in (200, 404), r.status_code
    return r.status_code == 200


@pytest.fixture
def w(run_world, db, make_user, student_client_for):
    """run_world plus helpers to add people to run A."""
    def student(group_id=None, run_id=None, version_id=None, name="Extra Student"):
        u = make_user(full_name=name)
        db.add_all([
            RunStudent(run_id=run_id or run_world.a.run_id, user_id=u.id, group_id=group_id),
            StudentEnrollment(user_id=u.id, version_id=version_id or run_world.version.id, is_active=True),
        ])
        db.commit()
        return u.id, student_client_for(u.email)

    def teacher(run_id=None, name="Second Teacher"):
        u = make_user(full_name=name)
        db.add(RunTeacher(run_id=run_id or run_world.a.run_id, user_id=u.id))
        db.commit()
        return u.id

    def submit(by, number=2, evaluator=None):
        sub = Submission(mini_project_id=run_world.a.mp_id, group_id=run_world.a.group_id, submission_number=number,
                         submitted_by=by, file_path=f"extra-{number}.pdf", file_size=8)
        db.add(sub)
        db.flush()
        if evaluator is not None:
            db.add(Evaluation(submission_id=sub.id, evaluated_by=evaluator, result="accepted"))
        db.commit()

    def hide_mp():
        db.get(MiniProject, run_world.a.mp_id).is_published = False
        db.commit()

    run_world.student, run_world.teacher, run_world.submit, run_world.hide_mp = student, teacher, submit, hide_mp
    return run_world


def _later_run(db, version_id, teacher_id=None, published=True):
    run = Run(version_id=version_id, title="Later", start_date=date(2026, 2, 1),
              end_date=date.today() + timedelta(days=365), groups_enabled=True, is_published=published)
    db.add(run)
    db.flush()
    group = Group(run_id=run.id, name="Later group")
    db.add(group)
    if teacher_id is not None:
        db.add(RunTeacher(run_id=run.id, user_id=teacher_id))
    db.commit()
    return run.id, group.id


# --- allowed -----------------------------------------------------------------

def test_self(w, db):
    assert _sees(db, w.a.student_client, w.a.student_id)


def test_run_teacher_and_main_admin_see_a_student(w, db):
    assert _sees(db, w.a.teacher_client, w.a.student_id)
    assert _sees(db, w.main_client, w.a.student_id)


def test_teacher_sees_a_fellow_teacher(w, db):
    assert _sees(db, w.a.teacher_client, w.teacher())


def test_co_admin_who_teaches_the_run(w, db):
    db.add(RunTeacher(run_id=w.a.run_id, user_id=w.co.id))
    db.commit()
    assert _sees(db, w.co_client, w.a.student_id)


def test_superuser_sees_a_student(w, db, admin_client):
    assert _sees(db, admin_client, w.a.student_id)


def test_student_sees_a_teacher_of_their_run(w, db):
    assert _sees(db, w.a.student_client, w.a.teacher_id)


def test_student_sees_a_group_member(w, db):
    mate, _ = w.student(group_id=w.a.group_id)
    assert _sees(db, w.a.student_client, mate)


def test_student_sees_a_submitter_who_left_the_group(w, db):
    gone, _ = w.student(group_id=None)
    w.submit(by=gone)
    assert _sees(db, w.a.student_client, gone)


def test_student_sees_the_superuser_as_evaluator(w, db, superuser):
    w.submit(by=w.a.student_id, evaluator=superuser.id)
    assert _sees(db, w.a.student_client, superuser.id)


def test_student_sees_an_evaluator_no_longer_teaching(w, db):
    db.execute(delete(RunTeacher).where(RunTeacher.user_id == w.a.teacher_id))
    db.commit()
    assert _sees(db, w.a.student_client, w.a.teacher_id)


def test_disabled_group_members(w, db):
    mate, _ = w.student(group_id=w.a.group_id)
    db.get(Group, w.a.group_id).is_disabled = True
    db.commit()
    assert _sees(db, w.a.student_client, mate)


def test_enrolled_in_one_version_rostered_on_the_picked_run_of_another(w, db, make_user):
    teacher = make_user(full_name="Draft Teacher").id
    run_id, group_id = _later_run(db, w.draft.id, teacher_id=teacher)
    _, client = w.student(group_id=group_id, run_id=run_id, version_id=w.version.id)
    assert _sees(db, client, teacher)


def _outside_work(w, db, make_user, superuser):
    """A submission by someone not in the run, evaluated by the superuser (in no role of the run)."""
    outsider = make_user(full_name="Outsider").id
    sub = Submission(mini_project_id=w.a.mp_id, group_id=w.a.group_id, submission_number=2,
                     submitted_by=outsider, file_path="outside-2.pdf", file_size=8)
    db.add(sub)
    db.flush()
    db.add(Evaluation(submission_id=sub.id, evaluated_by=superuser.id, result="accepted"))
    db.commit()
    return outsider


def test_teacher_sees_people_named_only_on_listed_work(w, db, make_user, superuser):
    outsider = _outside_work(w, db, make_user, superuser)
    assert _sees(db, w.a.teacher_client, outsider)
    assert _sees(db, w.a.teacher_client, superuser.id)


# --- refused -----------------------------------------------------------------

def test_co_admin_not_teaching_the_run(w, db):
    assert not _sees(db, w.co_client, w.a.student_id)


def test_superuser_and_an_account_no_run_shows(w, db, admin_client, make_user):
    assert not _sees(db, admin_client, make_user(full_name="Lonely").id)


def test_teacher_of_another_run_of_the_course(w, db):
    assert not _sees(db, w.b.teacher_client, w.a.student_id)


def test_main_admin_teaching_a_run_of_another_course(w, db, seed_publishable_version):
    _, version = seed_publishable_version(slug="other", name="Other")
    taught, _ = _later_run(db, version["id"], teacher_id=w.main.id)
    other, group_id = _later_run(db, version["id"])
    student, _ = w.student(group_id=group_id, run_id=other, version_id=version["id"])
    assert _sees(db, w.main_client, w.student(run_id=taught, version_id=version["id"])[0])
    assert not _sees(db, w.main_client, student)


def test_student_and_an_admin_who_did_not_evaluate(w, db, superuser):
    assert not _sees(db, w.a.student_client, w.main.id)
    assert not _sees(db, w.a.student_client, superuser.id)


def test_student_of_another_group(w, db):
    other = Group(run_id=w.a.run_id, name="Other group")
    db.add(other)
    db.commit()
    stranger, _ = w.student(group_id=other.id)
    assert not _sees(db, w.a.student_client, stranger)


def test_named_only_on_another_groups_work(w, db, make_user):
    other = Group(run_id=w.a.run_id, name="Other group")
    db.add(other)
    db.flush()
    stranger, evaluator = make_user(full_name="Stranger").id, make_user(full_name="Outside Evaluator").id
    sub = Submission(mini_project_id=w.a.mp_id, group_id=other.id, submission_number=1, submitted_by=stranger,
                     file_path="other-1.pdf", file_size=8)
    db.add(sub)
    db.flush()
    db.add(Evaluation(submission_id=sub.id, evaluated_by=evaluator, result="accepted"))
    db.commit()
    assert not _sees(db, w.a.student_client, stranger)
    assert not _sees(db, w.a.student_client, evaluator)


def test_student_without_a_group(w, db):
    _, client = w.student(group_id=None)
    assert not _sees(db, client, w.a.student_id)
    assert _sees(db, client, w.a.teacher_id)


def test_no_visible_mini_project_hides_classmates(w, db):
    mate, _ = w.student(group_id=w.a.group_id)
    w.hide_mp()
    assert not _sees(db, w.a.student_client, mate)
    assert _sees(db, w.a.student_client, w.a.teacher_id)


@pytest.mark.parametrize("how", ["mini-project", "block"])
def test_named_only_on_hidden_work(w, db, how):
    gone, _ = w.student(group_id=None)
    w.submit(by=gone)
    db.execute(delete(RunTeacher).where(RunTeacher.user_id == w.a.teacher_id))
    db.commit()
    if how == "mini-project":
        w.hide_mp()
    else:
        db.get(Block, w.a.block_id).published_at = None
        db.commit()
    assert not _sees(db, w.a.student_client, gone)
    assert not _sees(db, w.a.student_client, w.a.teacher_id)


def test_teacher_sees_people_on_an_unpublished_mini_project(w, db, make_user, superuser):
    outsider = _outside_work(w, db, make_user, superuser)
    w.hide_mp()
    assert _sees(db, w.a.teacher_client, outsider)
    assert _sees(db, w.a.teacher_client, superuser.id)


def test_teacher_sees_the_submitter_of_an_earlier_submission(w, db, make_user, superuser):
    first = make_user(full_name="First Submitter").id
    db.get(Submission, w.a.submission_id).submitted_by = first
    db.commit()
    _outside_work(w, db, make_user, superuser)                  # a later submission by someone else
    assert _sees(db, w.a.teacher_client, first)


def test_teacher_and_people_named_only_on_work_of_an_unpublished_block(w, db, make_user, superuser):
    outsider = _outside_work(w, db, make_user, superuser)
    db.get(Block, w.a.block_id).published_at = None
    db.commit()
    assert not _sees(db, w.a.teacher_client, outsider)
    assert not _sees(db, w.a.teacher_client, superuser.id)


def test_listed_work_ignores_a_group_of_another_run(w, db, make_user, superuser):
    stray = make_user(full_name="Stray").id
    sub = Submission(mini_project_id=w.a.mp_id, group_id=w.b.group_id, submission_number=1, submitted_by=stray,
                     file_path="stray-1.pdf", file_size=8)
    db.add(sub)
    db.commit()
    assert not _sees(db, w.a.teacher_client, stray)


def _second_block(db, version_id, slug="b2"):
    block = Block(version_id=version_id, title="B2", slug=slug, order=2, published_at=datetime.now(timezone.utc))
    db.add(block)
    db.flush()
    return block


def test_named_only_on_hidden_work_while_other_work_is_visible(w, db):
    block = _second_block(db, w.version.id)
    hidden = MiniProject(run_id=w.a.run_id, block_id=block.id, assignment_md="x", assignment_html="<p>x</p>",
                         is_published=False)
    db.add(hidden)
    db.flush()
    gone, _ = w.student(group_id=None)
    db.add(Submission(mini_project_id=hidden.id, group_id=w.a.group_id, submission_number=1, submitted_by=gone,
                      file_path="hidden-1.pdf", file_size=8))
    db.commit()
    assert not _sees(db, w.a.student_client, gone)


def test_a_mini_project_on_a_block_of_another_version_is_not_visible(w, db):
    mate, _ = w.student(group_id=w.a.group_id)
    db.get(MiniProject, w.a.mp_id).block_id = _second_block(db, w.draft.id).id
    db.commit()
    assert not _sees(db, w.a.student_client, mate)


def test_later_start_wins_over_a_higher_id(w, db):
    db.get(Run, w.a.run_id).start_date = date(2026, 3, 1)
    db.add(RunStudent(run_id=w.b.run_id, user_id=w.a.student_id))
    db.commit()
    assert _sees(db, w.a.student_client, w.a.teacher_id)
    assert not _sees(db, w.a.student_client, w.b.teacher_id)


def test_current_runs_of_two_courses(w, db, seed_publishable_version, make_user):
    _, version = seed_publishable_version(slug="other", name="Other")
    teacher = make_user(full_name="Other Teacher").id
    run_id, group_id = _later_run(db, version["id"], teacher_id=teacher)
    db.add_all([RunStudent(run_id=run_id, user_id=w.a.student_id, group_id=group_id),
                StudentEnrollment(user_id=w.a.student_id, version_id=version["id"], is_active=True)])
    db.commit()
    assert _sees(db, w.a.student_client, teacher)
    assert _sees(db, w.a.student_client, w.a.teacher_id)


@pytest.mark.parametrize("tag", ["etag", "*"])
def test_a_cached_copy_is_refused_after_access_ends(w, db, tag):
    assert _sees(db, w.a.teacher_client, w.a.student_id)
    etag = f'W/"{db.get(User, w.a.student_id).photo_hash}"'
    db.execute(delete(RunTeacher).where(RunTeacher.user_id == w.a.teacher_id))
    db.commit()
    r = w.a.teacher_client.get(f"/api/users/{w.a.student_id}/photo",
                               headers={"If-None-Match": etag if tag == "etag" else "*"})
    assert r.status_code == 404
    assert r.headers["cache-control"] == "no-store"


def test_a_group_swap_during_the_check_grants_nothing(w, db, monkeypatch):
    """Viewer in A, target in B; a roster import swaps both mid-check. They never shared a group."""
    from mathion import photo_access
    other = Group(run_id=w.a.run_id, name="Other group")
    db.add(other)
    db.commit()
    target, _ = w.student(group_id=other.id)
    real = photo_access._in_group_work

    def swap_first(session, run_id, group_id, person_id):
        with SessionLocal() as s:
            s.execute(RunStudent.__table__.update().where(RunStudent.user_id == w.a.student_id)
                      .values(group_id=other.id))
            s.execute(RunStudent.__table__.update().where(RunStudent.user_id == target)
                      .values(group_id=w.a.group_id))
            s.commit()
        return real(session, run_id, group_id, person_id)
    _sees(db, w.a.teacher_client, target)                      # give the target a photo first
    monkeypatch.setattr(photo_access, "_in_group_work", swap_first)
    assert not _sees(db, w.a.student_client, target)


def test_student_page_answers_403_when_the_picked_run_is_gone(w, db, monkeypatch):
    from mathion.api import student_mini_projects
    monkeypatch.setattr(student_mini_projects, "current_run_ids", lambda *a, **k: {w.course.id: 10**9})
    r = w.a.student_client.get(f"/api/courses/{w.course.slug}/my-teachers")
    assert r.status_code == 403


def test_a_session_ended_before_the_check_grants_nothing(w, db, monkeypatch):
    """Signed out, then made a teacher, both before the snapshot: no moment had both, so 401."""
    from mathion.api import photos
    from mathion.models_auth import Session as DBSession
    assert not _sees(db, w.b.teacher_client, w.a.student_id)
    real = photos.begin_snapshot

    def revoke_then_grant(session):
        with SessionLocal() as s:
            s.execute(delete(DBSession).where(DBSession.user_id == w.b.teacher_id))
            s.add(RunTeacher(run_id=w.a.run_id, user_id=w.b.teacher_id))
            s.commit()
        real(session)
    monkeypatch.setattr(photos, "begin_snapshot", revoke_then_grant)
    assert w.b.teacher_client.get(f"/api/users/{w.a.student_id}/photo").status_code == 401


@pytest.mark.parametrize("how", ["revoked", "expired"])
def test_only_the_requesting_session_counts(w, db, monkeypatch, how):
    """A second valid sign-in of the same account does not stand in for the one that ended."""
    from mathion.api import photos
    from mathion.auth import hash_token, request_pin, verify_pin
    from mathion.models_auth import Session as DBSession
    teacher = db.get(User, w.b.teacher_id)
    verify_pin(db, teacher.email, request_pin(db, teacher.email), duration_days=7)   # a second sign-in, kept
    mine = hash_token(w.b.teacher_client.cookies.get("session_token"))
    real = photos.begin_snapshot

    def end_mine_then_grant(session):
        with SessionLocal() as s:
            row = s.execute(select(DBSession).where(DBSession.token_hash == mine)).scalar_one()
            if how == "revoked":
                s.delete(row)
            else:
                row.expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
            s.add(RunTeacher(run_id=w.a.run_id, user_id=w.b.teacher_id))
            s.commit()
        real(session)
    _sees(db, w.a.teacher_client, w.a.student_id)               # give the student a photo first
    monkeypatch.setattr(photos, "begin_snapshot", end_mine_then_grant)
    assert w.b.teacher_client.get(f"/api/users/{w.a.student_id}/photo").status_code == 401


def test_rostered_in_a_course_without_an_enrolment(w, db, seed_publishable_version, make_user):
    """Run of course B on the roster, but enrolled only in course A: B's people stay hidden."""
    _, version = seed_publishable_version(slug="other", name="Other")
    teacher = make_user(full_name="Other Teacher").id
    run_id, group_id = _later_run(db, version["id"], teacher_id=teacher)
    mate, _ = w.student(group_id=group_id, run_id=run_id, version_id=version["id"])
    db.add(MiniProject(run_id=run_id, block_id=db.execute(select(Block.id).where(Block.version_id == version["id"]))
                       .scalar_one(), assignment_md="x", assignment_html="<p>x</p>", is_published=True))
    db.add(RunStudent(run_id=run_id, user_id=w.a.student_id, group_id=group_id))
    db.commit()
    assert not _sees(db, w.a.student_client, teacher)
    assert not _sees(db, w.a.student_client, mate)
    assert _sees(db, w.a.student_client, w.a.teacher_id)


def test_enrolment_only_on_a_disabled_version(w, db, make_user, student_client_for):
    """Enrolled only on the disabled draft, rostered on run A (enabled): the student pages show nothing."""
    u = make_user(full_name="Draft Only")
    db.add_all([RunStudent(run_id=w.a.run_id, user_id=u.id, group_id=w.a.group_id),
                StudentEnrollment(user_id=u.id, version_id=w.draft.id, is_active=True)])
    db.get(CourseVersion, w.draft.id).is_disabled = True
    db.commit()
    client = student_client_for(u.email)
    assert client.get(f"/api/courses/{w.course.slug}/my-teachers").status_code == 404
    assert not _sees(db, client, w.a.teacher_id)


def test_photo_requests_do_not_log_the_legacy_warning(w, db, caplog):
    import logging
    db.add(RunStudent(run_id=w.b.run_id, user_id=w.a.student_id))
    db.commit()
    with caplog.at_level(logging.WARNING, logger="mathion.api.student_mini_projects"):
        assert _sees(db, w.a.student_client, w.b.teacher_id)
    assert not [r for r in caplog.records if "multiple active" in r.message.lower()]


def test_teacher_of_the_run_not_picked_equal_start(w, db):
    db.add(RunStudent(run_id=w.b.run_id, user_id=w.a.student_id))
    db.commit()
    # equal start dates: the higher id (run B) is the one the student pages show
    assert _sees(db, w.a.student_client, w.b.teacher_id)
    assert not _sees(db, w.a.student_client, w.a.teacher_id)


def test_teacher_of_the_run_not_picked_disabled_version(w, db, make_user):
    teacher = make_user(full_name="Draft Teacher").id
    run_id, _ = _later_run(db, w.draft.id, teacher_id=teacher)
    db.add(RunStudent(run_id=run_id, user_id=w.a.student_id))
    db.get(CourseVersion, w.draft.id).is_disabled = True
    db.commit()
    assert not _sees(db, w.a.student_client, teacher)
    assert _sees(db, w.a.student_client, w.a.teacher_id)


def test_unpublished_run(w, db):
    db.get(Run, w.a.run_id).is_published = False
    db.commit()
    assert not _sees(db, w.a.student_client, w.a.teacher_id)


def test_inactive_enrolment(w, db):
    enrolment = db.execute(select(StudentEnrollment).where(StudentEnrollment.user_id == w.a.student_id)).scalar_one()
    enrolment.is_active = False
    db.commit()
    assert not _sees(db, w.a.student_client, w.a.teacher_id)


@pytest.mark.parametrize("name", [None, "", "   ", "\t", "\u00a0\u00a0", "\x1c", "\u2003\u3000"])
def test_nameless_teacher(w, db, name):
    teacher = w.teacher()
    db.get(User, teacher).full_name = name
    db.commit()
    assert not _sees(db, w.a.student_client, teacher)
    assert _sees(db, w.a.teacher_client, teacher)


def test_disabled_teacher(w, db):
    teacher = w.teacher()
    db.get(User, teacher).is_disabled = True
    db.commit()
    assert not _sees(db, w.a.student_client, teacher)
    assert _sees(db, w.a.teacher_client, teacher)
