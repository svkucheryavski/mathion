"""Co-admins R3: the email a new co-admin gets, and when it is skipped."""
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import OperationalError

from mathion.database import SessionLocal
from mathion.models import ROLE_CO, ROLE_MAIN, Course, CourseAdmin
from mathion.models_auth import NotificationLogEntry, User
from mathion.notifications.dispatcher import skip_reason, tick
from mathion.notifications.mailer import MemoryMailer
from mathion.notifications.templates import RenderContext, render

KIND = "course_co_admin_added"


@pytest.fixture
def co_row(db):
    """A course with a main admin, a co-admin, and the co-admin's queued email."""
    course = Course(slug="stats", name="Stats", description="")
    main, co = User(email="main@x", full_name="Main"), User(email="bo@x", full_name=None)
    db.add_all([course, main, co])
    db.flush()
    db.add_all([CourseAdmin(course_id=course.id, user_id=main.id, role=ROLE_MAIN),
                CourseAdmin(course_id=course.id, user_id=co.id, role=ROLE_CO)])
    row = NotificationLogEntry(user_id=co.id, kind=KIND, payload={"course_id": course.id})
    db.add(row)
    db.commit()
    return SimpleNamespace(course=course, main=main, co=co, row=row)


def _remove(db, course_id: int, user_id: int) -> None:
    db.query(CourseAdmin).filter_by(course_id=course_id, user_id=user_id).delete()
    db.commit()


def _promote(db, w) -> None:
    """The co-admin becomes the main admin; the previous one has no row."""
    _remove(db, w.course.id, w.main.id)
    db.query(CourseAdmin).filter_by(course_id=w.course.id, user_id=w.co.id).one().role = ROLE_MAIN
    db.commit()


def test_the_kind_has_a_name():
    from mathion.notifications import templates
    assert templates.COURSE_CO_ADMIN_ADDED == KIND


def test_template_text():
    ctx = RenderContext(user=SimpleNamespace(full_name=None, email="bo@x"), base_url="https://m.x",
                        course=SimpleNamespace(name="Stats", slug="stats"), site_name="Mathion")
    subject, body = render(KIND, ctx)
    assert subject == 'You are now a co-admin of "Stats"'
    assert body == ('Hi,\n\nYou are now a co-admin of the course "Stats" on Mathion. '
                    "You can work on it in the course editor.\n\n"
                    "Open it: https://m.x/courses/stats/edit\n\n"
                    "— Mathion\n")


def test_sent_while_still_co_admin(db, co_row):
    assert skip_reason(db, co_row.row, datetime.now(timezone.utc)) is None
    mailer = MemoryMailer()
    assert tick(db, mailer, now=datetime.now(timezone.utc)) == 1
    db.refresh(co_row.row)
    assert co_row.row.sent_at is not None and co_row.row.error is None
    assert [(m["To"], m["Subject"]) for m in mailer.sent] == [("bo@x", 'You are now a co-admin of "Stats"')]


def test_skipped_after_removal(db, co_row):
    _remove(db, co_row.course.id, co_row.co.id)
    assert skip_reason(db, co_row.row, datetime.now(timezone.utc)) == "no longer co-admin"


def test_a_skip_is_written_and_nothing_is_sent(db, co_row):
    _remove(db, co_row.course.id, co_row.co.id)
    mailer = MemoryMailer()
    tick(db, mailer, now=datetime.now(timezone.utc))
    db.refresh(co_row.row)
    assert mailer.sent == []
    assert (co_row.row.error, co_row.row.sent_at, co_row.row.retry_count) == ("skipped: no longer co-admin", None, 0)
    assert tick(db, mailer, now=datetime.now(timezone.utc)) == 0


def test_skipped_after_promotion(db, co_row):
    _promote(db, co_row)
    assert skip_reason(db, co_row.row, datetime.now(timezone.utc)) == "no longer co-admin"


def test_skipped_for_disabled_account(db, co_row):
    co_row.co.is_disabled = True
    db.commit()
    assert skip_reason(db, co_row.row, datetime.now(timezone.utc)) == "recipient disabled"


def test_skipped_when_course_is_gone(db, co_row):
    db.delete(co_row.course)
    db.commit()
    assert skip_reason(db, co_row.row, datetime.now(timezone.utc)) == "course gone"


def test_co_admin_of_another_course_only_is_skipped(db, co_row):
    other = Course(slug="other", name="Other", description="")
    db.add(other)
    db.flush()
    db.add(CourseAdmin(course_id=other.id, user_id=co_row.co.id, role=ROLE_CO))
    db.commit()
    _remove(db, co_row.course.id, co_row.co.id)
    assert skip_reason(db, co_row.row, datetime.now(timezone.utc)) == "no longer co-admin"


def test_admin_email_skipped_for_a_co_admin(db, co_row):
    # The admin email is for the main admin: a person who is a co-admin now does not get it.
    row = NotificationLogEntry(user_id=co_row.co.id, kind="course_admin_assigned",
                               payload={"course_id": co_row.course.id})
    db.add(row)
    db.commit()
    assert skip_reason(db, row, datetime.now(timezone.utc)) == "no longer admin"


def test_admin_email_still_goes_to_the_main_admin(db, co_row):
    row = NotificationLogEntry(user_id=co_row.main.id, kind="course_admin_assigned",
                               payload={"course_id": co_row.course.id})
    db.add(row)
    db.commit()
    assert skip_reason(db, row, datetime.now(timezone.utc)) is None


def test_a_skip_waits_for_the_course_lock(db, co_row):
    # The skip is decided under the course's row lock, which an add holds while it looks for a waiting email.
    _remove(db, co_row.course.id, co_row.co.id)
    with SessionLocal() as adding:
        adding.execute(select(Course).where(Course.id == co_row.course.id).with_for_update())
        try:
            db.execute(text("SET LOCAL lock_timeout = '300ms'"))
            with pytest.raises(OperationalError):
                skip_reason(db, co_row.row, datetime.now(timezone.utc))
        finally:
            db.rollback()
            adding.rollback()


def test_a_row_still_to_send_takes_no_course_lock(db, co_row):
    with SessionLocal() as adding:
        adding.execute(select(Course).where(Course.id == co_row.course.id).with_for_update())
        try:
            db.execute(text("SET LOCAL lock_timeout = '300ms'"))
            assert skip_reason(db, co_row.row, datetime.now(timezone.utc)) is None
        finally:
            db.rollback()
            adding.rollback()
