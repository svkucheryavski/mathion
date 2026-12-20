"""Informative emails, Task 2: who acted is recorded with the queued email, and
names are read when it is sent (spec 2026-12-18-informative-emails-design)."""
import io
from datetime import datetime, timezone

import pytest
from sqlalchemy import update

from mathion.config import settings
from mathion.models import Run, RunTeacher
from mathion.models_auth import NotificationLogEntry, User
from mathion.notifications.dispatcher import _build_render_context, tick
from mathion.notifications.mailer import MemoryMailer
from mathion.notifications.templates import render
from tests.test_mini_project_notifications import _setup
from tests.test_run_teachers import _make_run


def _rows(db, kind):
    db.expire_all()
    return db.query(NotificationLogEntry).filter_by(kind=kind).order_by(NotificationLogEntry.id).all()


# --- each queue site records the actor ------------------------------------

def test_single_enrol_records_the_actor(admin_client, superuser, db, seed_run_with_groups):
    run, _ga, _gb = seed_run_with_groups()
    rows = _rows(db, "run_enrolled")
    assert rows and all(r.payload["actor_id"] == superuser.id for r in rows)


def test_batch_enrol_records_the_actor(admin_client, superuser, db, seed_run_with_groups):
    run, _ga, _gb = seed_run_with_groups()
    r = admin_client.post(f"/api/runs/{run['id']}/students/batch", json={"rows": [{"email": "cy@example.com"}]})
    assert r.status_code in (200, 207)
    cy = db.query(User).filter_by(email="cy@example.com").one()
    [row] = [x for x in _rows(db, "run_enrolled") if x.user_id == cy.id]
    assert row.payload["actor_id"] == superuser.id


def test_teacher_add_records_the_actor(admin_client, superuser, db, seed_publishable_version):
    run = _make_run(admin_client, seed_publishable_version)
    assert admin_client.post(f"/api/runs/{run['id']}/teachers", json={"email": "t@example.com"}).status_code == 201
    [row] = _rows(db, "run_teacher_assigned")
    assert row.payload["actor_id"] == superuser.id


def test_manual_evaluation_records_the_evaluator(admin_client, superuser, student_client_for, db,
                                                 seed_run_with_groups):
    _, _, _, sub = _setup(admin_client, student_client_for, db, seed_run_with_groups)
    assert admin_client.post(f"/api/submissions/{sub['id']}/evaluation", data={"result": "accepted"}).status_code == 201
    [row] = _rows(db, "evaluation_received")
    assert row.payload["actor_id"] == superuser.id


def test_auto_accept_records_no_actor(admin_client, student_client_for, db, seed_run_with_groups):
    _, _, mp, sub = _setup(admin_client, student_client_for, db, seed_run_with_groups)
    admin_client.post(f"/api/submissions/{sub['id']}/evaluation",
                      data={"result": "minor_revision", "feedback_text": "fix"},
                      files={"file": ("fb.pdf", io.BytesIO(b"%PDF-1.4"), "application/pdf")})
    student_client_for("alice@example.com").post(
        f"/api/mini-projects/{mp['id']}/submissions",
        data={"group_id": sub["group_id"]}, files={"file": ("r2.pdf", io.BytesIO(b"%PDF-1.4"), "application/pdf")})
    manual, auto = _rows(db, "evaluation_received")
    assert "actor_id" in manual.payload and "actor_id" not in auto.payload


def test_mini_project_publish_records_no_actor(admin_client, student_client_for, db, seed_run_with_groups):
    _setup(admin_client, student_client_for, db, seed_run_with_groups)
    rows = _rows(db, "mini_project_published")
    assert rows and all("actor_id" not in r.payload for r in rows)


def test_co_admin_add_records_the_main_admin(co_admin_course, db, monkeypatch):
    monkeypatch.setattr(settings, "email_mode", "memory")
    c = co_admin_course
    assert c.main_client.post(f"/api/courses/{c.course.id}/co-admins", json={"email": "new@uni.dk"}).status_code == 201
    [row] = _rows(db, "course_co_admin_added")
    assert row.payload == {"course_id": c.course.id, "actor_id": c.main.id}


def test_superuser_assign_and_create_record_the_superuser(admin_client, superuser, db, monkeypatch):
    from mathion.superuser import service as panel_service
    monkeypatch.setattr(settings, "email_mode", "memory")
    base = f"/api/superuser/{panel_service.mint(db)}"
    r = admin_client.post(f"{base}/courses", json={"name": "Stats", "slug": "stats", "admin_email": "anna@x.dk"})
    assert r.status_code == 201
    course_id = r.json()["course"]["id"]
    assert admin_client.put(f"{base}/courses/{course_id}/admin", json={"email": "bo@x.dk"}).status_code == 200
    rows = _rows(db, "course_admin_assigned")
    assert len(rows) == 2 and all(row.payload["actor_id"] == superuser.id for row in rows)


# --- names are read when the email is sent --------------------------------

@pytest.fixture
def named_run(admin_client, superuser, db, seed_run_with_groups):
    """The seeded run, with names on the superuser, the teacher and alice; seed rows marked sent."""
    run, _ga, _gb = seed_run_with_groups()
    db.execute(update(NotificationLogEntry).values(sent_at=datetime.now(timezone.utc)))
    superuser.full_name = "Anna Berg"
    db.query(User).filter_by(email="teach@example.com").one().full_name = "Ole Hansen"
    db.commit()
    return db.get(Run, run["id"])


def _render(db, row):
    db.add(row); db.flush()
    return render(row.kind, _build_render_context(db, row, now=datetime.now(timezone.utc)))


def test_enrolled_reads_actor_and_teachers(named_run, superuser, db):
    alice = db.query(User).filter_by(email="alice@example.com").one()
    _s, body = _render(db, NotificationLogEntry(user_id=alice.id, kind="run_enrolled",
                                                payload={"run_id": named_run.id, "actor_id": superuser.id}))
    assert "Anna Berg enrolled you in" in body
    assert "Your teacher: Ole Hansen." in body


def test_a_row_from_before_has_no_by(named_run, db):
    alice = db.query(User).filter_by(email="alice@example.com").one()
    _s, body = _render(db, NotificationLogEntry(user_id=alice.id, kind="run_enrolled",
                                                payload={"run_id": named_run.id}))
    assert "You've been enrolled in" in body


def test_acting_on_oneself_gives_no_name(named_run, superuser, db):
    db.add(RunTeacher(run_id=named_run.id, user_id=superuser.id)); db.flush()
    _s, body = _render(db, NotificationLogEntry(user_id=superuser.id, kind="run_teacher_assigned",
                                                payload={"run_id": named_run.id, "actor_id": superuser.id}))
    assert "You've been added as a teacher on" in body
    assert "Anna Berg added" not in body
    assert "Other teacher: Ole Hansen." in body


def test_other_teachers_leave_out_the_recipient(named_run, superuser, db):
    teacher = db.query(User).filter_by(email="teach@example.com").one()
    _s, body = _render(db, NotificationLogEntry(user_id=teacher.id, kind="run_teacher_assigned",
                                                payload={"run_id": named_run.id, "actor_id": superuser.id}))
    assert "Anna Berg added you as a teacher on" in body
    assert "Other teacher" not in body


def test_a_deleted_actor_still_sends(named_run, db):
    alice = db.query(User).filter_by(email="alice@example.com").one()
    row = NotificationLogEntry(user_id=alice.id, kind="run_enrolled",
                               payload={"run_id": named_run.id, "actor_id": 999999})
    db.add(row); db.commit()
    mailer = MemoryMailer()
    assert tick(db, mailer, now=datetime.now(timezone.utc)) == 1
    db.refresh(row)
    assert row.sent_at is not None and row.error is None
    assert "You've been enrolled in" in mailer.sent[0].get_content()


def test_evaluation_reads_the_current_result(admin_client, superuser, student_client_for, db,
                                             seed_run_with_groups):
    _, _, _, sub = _setup(admin_client, student_client_for, db, seed_run_with_groups)
    ev = admin_client.post(f"/api/submissions/{sub['id']}/evaluation",
                           data={"result": "minor_revision", "feedback_text": "fix"},
                           files={"file": ("fb.pdf", io.BytesIO(b"%PDF-1.4"), "application/pdf")}).json()
    assert admin_client.patch(f"/api/evaluations/{ev['id']}", json={"result": "rejected"}).status_code == 200
    superuser.full_name = "Anna Berg"
    db.commit()
    [row] = _rows(db, "evaluation_received")
    _s, body = render(row.kind, _build_render_context(db, row, now=datetime.now(timezone.utc)))
    assert "Anna Berg evaluated your submission to the mini-project" in body
    assert "Result: Rejected." in body


def _teacher(db, run, email, name, disabled=False):
    u = User(email=email, full_name=name, is_disabled=disabled)
    db.add(u); db.flush()
    db.add(RunTeacher(run_id=run.id, user_id=u.id)); db.flush()
    return u


def test_teachers_in_the_order_added_and_without_disabled_accounts(named_run, db):
    _teacher(db, named_run, "zed@example.com", "Zed Ahl")
    _teacher(db, named_run, "gone@example.com", "Gone Person", disabled=True)
    _teacher(db, named_run, "noname@example.com", None)
    _teacher(db, named_run, "amy@example.com", "Amy Berg")
    alice = db.query(User).filter_by(email="alice@example.com").one()
    _s, body = _render(db, NotificationLogEntry(user_id=alice.id, kind="run_enrolled",
                                                payload={"run_id": named_run.id}))
    assert "Your teachers: Ole Hansen, Zed Ahl, Amy Berg." in body


def test_course_emails_name_the_actor_unless_it_is_the_recipient(co_admin_course, db):
    c = co_admin_course
    co = User(email="new-co@example.com", full_name="Co Person")
    db.add(co); db.flush()
    _s, body = _render(db, NotificationLogEntry(user_id=co.id, kind="course_co_admin_added",
                                                payload={"course_id": c.course.id, "actor_id": c.main.id}))
    assert 'Main Admin added you as a co-admin of the course' in body
    _s, body = _render(db, NotificationLogEntry(user_id=c.main.id, kind="course_admin_assigned",
                                                payload={"course_id": c.course.id, "actor_id": c.main.id}))
    assert "You are now the admin of the course" in body


def test_a_missing_evaluation_falls_back_to_the_queued_result(admin_client, student_client_for, db,
                                                             seed_run_with_groups):
    run, _, mp, sub = _setup(admin_client, student_client_for, db, seed_run_with_groups)
    alice = db.query(User).filter_by(email="alice@example.com").one()
    row = NotificationLogEntry(user_id=alice.id, kind="evaluation_received", payload={
        "run_id": run["id"], "mini_project_id": mp["id"], "submission_id": sub["id"],
        "evaluation_id": 999999, "result": "rejected"})
    _s, body = _render(db, row)
    assert "Result: Rejected." in body


def test_the_teacher_list_is_read_only_for_emails_that_show_it(named_run, db, monkeypatch):
    from mathion.models import Block, MiniProject
    from mathion.notifications import dispatcher
    alice = db.query(User).filter_by(email="alice@example.com").one()
    block = db.query(Block).filter_by(version_id=named_run.version_id).first()
    mp = MiniProject(run_id=named_run.id, block_id=block.id, assignment_md="x", assignment_html="x")
    db.add(mp); db.flush()
    calls = []
    monkeypatch.setattr(dispatcher, "_teacher_names", lambda *a: calls.append(a) or [])
    _build_render_context(db, NotificationLogEntry(user_id=alice.id, kind="mini_project_published",
                                                   payload={"run_id": named_run.id, "mini_project_id": mp.id}),
                          now=datetime.now(timezone.utc))
    assert calls == []
    _build_render_context(db, NotificationLogEntry(user_id=alice.id, kind="run_enrolled",
                                                   payload={"run_id": named_run.id}),
                          now=datetime.now(timezone.utc))
    assert len(calls) == 1


def test_a_removed_or_disabled_teacher_is_still_named_as_actor(named_run, db):
    zed = _teacher(db, named_run, "zed@example.com", "Zed Ahl")
    amy = _teacher(db, named_run, "amy@example.com", "Amy Berg")
    db.query(RunTeacher).filter_by(run_id=named_run.id, user_id=zed.id).delete()
    amy.is_disabled = True
    db.flush()
    alice = db.query(User).filter_by(email="alice@example.com").one()
    for actor in (zed, amy):
        _s, body = _render(db, NotificationLogEntry(user_id=alice.id, kind="run_enrolled",
                                                    payload={"run_id": named_run.id, "actor_id": actor.id}))
        assert f"{actor.full_name} enrolled you in" in body
        assert "Your teacher: Ole Hansen." in body


def test_a_waiting_course_email_keeps_its_first_actor(db, make_user, monkeypatch):
    from mathion.course_admin_email import queue
    from mathion.models import Course
    monkeypatch.setattr(settings, "email_mode", "memory")
    course = Course(slug="dedupe", name="Dedupe", description="")
    db.add(course); db.flush()
    target, first, second = make_user(), make_user(), make_user()
    assert queue(db, target, course.id, "course_co_admin_added", True, actor_id=first.id) == "queued"
    assert queue(db, target, course.id, "course_co_admin_added", True, actor_id=second.id) == "queued"
    db.flush()  # keep any change before _rows expires the session
    [row] = _rows(db, "course_co_admin_added")
    assert row.payload["actor_id"] == first.id
