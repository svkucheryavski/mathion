from datetime import datetime, timezone

import pytest
from fastapi import HTTPException
from sqlalchemy import select

from mathion.models import Block, Course, CourseAdmin, CourseVersion
from mathion.models_auth import StudentEnrollment, User
from tests.publishing import enroll_direct

CSRF = {"X-Requested-With": "mathion"}


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _make_published_course(db, slug="test-course"):
    """Create a course with one published version and return (course, version)."""
    course = Course(slug=slug, name="Test Course", description="")
    db.add(course)
    db.commit()
    db.refresh(course)

    now = datetime.now(timezone.utc)
    version = CourseVersion(course_id=course.id, state="published", info_md="", info_html="", published_at=now)
    db.add(version)
    db.flush()
    db.add(Block(version_id=version.id, title="B", slug="b", order=1, published_at=now))
    db.commit()
    db.refresh(version)
    return course, version


def _add_course_admin(db, course_id, user_id):
    admin = CourseAdmin(course_id=course_id, user_id=user_id)
    db.add(admin)
    db.commit()


# ---------------------------------------------------------------------------
# Model tests
# ---------------------------------------------------------------------------

def test_model_create_enrollment(db):
    user = User(email="student@example.com")
    db.add(user)
    db.commit()

    course, version = _make_published_course(db)

    enrollment = StudentEnrollment(user_id=user.id, version_id=version.id)
    db.add(enrollment)
    db.commit()
    db.refresh(enrollment)

    assert enrollment.id is not None
    assert enrollment.user_id == user.id
    assert enrollment.version_id == version.id
    assert enrollment.is_active is True
    assert enrollment.created_at is not None
    assert enrollment.user.email == "student@example.com"


def test_model_one_active_enrollment_per_course(db):
    """Deactivating old enrollment and creating a new one works correctly."""
    user = User(email="student@example.com")
    db.add(user)
    db.commit()

    course, version1 = _make_published_course(db, slug="course-a")

    # Create a second published version
    version2 = CourseVersion(course_id=course.id, state="published", info_md="", info_html="",
                              published_at=datetime.now(timezone.utc))
    db.add(version2)
    db.commit()
    db.refresh(version2)

    # Enroll on v1
    e1 = StudentEnrollment(user_id=user.id, version_id=version1.id, is_active=True)
    db.add(e1)
    db.commit()

    # Deactivate e1 and create enrollment on v2
    e1.is_active = False
    e2 = StudentEnrollment(user_id=user.id, version_id=version2.id, is_active=True)
    db.add(e2)
    db.commit()
    db.refresh(e1)
    db.refresh(e2)

    assert e1.is_active is False
    assert e2.is_active is True


# ---------------------------------------------------------------------------
# Enrolling (students are added through runs; these call the shared step directly)
# ---------------------------------------------------------------------------

def test_enroll_creates_user_and_enrollment(db):
    _, version = _make_published_course(db)
    enrollment = enroll_direct(db, "newstudent@example.com", version.id)
    assert (enrollment.version_id, enrollment.is_active) == (version.id, True)
    user = db.scalar(select(User).where(User.email == "newstudent@example.com"))
    assert user is not None and user.full_name is None


def test_enroll_existing_user(db):
    _, version = _make_published_course(db)
    existing = User(email="existing@example.com", full_name="Existing Student")
    db.add(existing)
    db.commit()
    enroll_direct(db, "existing@example.com", version.id)
    rows = db.scalars(select(StudentEnrollment).where(StudentEnrollment.user_id == existing.id)).all()
    assert len(rows) == 1


def test_enroll_refused_when_nothing_published(db):
    course = Course(slug="unpublished-course", name="Unpublished", description="")
    db.add(course)
    db.flush()
    version = CourseVersion(course_id=course.id, state="created", info_md="", info_html="")
    db.add(version)
    db.commit()
    with pytest.raises(HTTPException) as exc:
        enroll_direct(db, "student@example.com", version.id)
    assert (exc.value.status_code, exc.value.detail) == (409, "No block of this run's version is published yet.")


def test_api_list_students(admin_client, db, superuser):
    course, version = _make_published_course(db)
    _add_course_admin(db, course.id, superuser.id)
    for email in ("s1@example.com", "s2@example.com"):
        enroll_direct(db, email, version.id)
    response = admin_client.get(f"/api/courses/{course.id}/students", headers=CSRF)
    assert response.status_code == 200
    assert {item["user_email"] for item in response.json()} == {"s1@example.com", "s2@example.com"}


def test_api_non_admin_cannot_list_students(auth_client, db):
    course, _ = _make_published_course(db)
    assert auth_client.get(f"/api/courses/{course.id}/students", headers=CSRF).status_code == 403


def test_api_remove_student(admin_client, db, superuser):
    course, version = _make_published_course(db)
    _add_course_admin(db, course.id, superuser.id)
    user_id = enroll_direct(db, "student@example.com", version.id).user_id
    assert admin_client.delete(f"/api/courses/{course.id}/students/{user_id}", headers=CSRF).status_code == 204
    list_resp = admin_client.get(f"/api/courses/{course.id}/students", headers=CSRF)
    assert list_resp.status_code == 200
    assert list_resp.json() == []


def test_enroll_after_deactivation_reactivates(admin_client, db, superuser):
    """Re-enrolling a removed student reactivates the inactive row; (user_id, version_id) is unique."""
    course, version = _make_published_course(db)
    _add_course_admin(db, course.id, superuser.id)
    user_id = enroll_direct(db, "rejoin@example.com", version.id).user_id
    assert admin_client.delete(f"/api/courses/{course.id}/students/{user_id}", headers=CSRF).status_code == 204
    db.expire_all()
    assert enroll_direct(db, "rejoin@example.com", version.id).is_active is True
    rows = db.scalars(select(StudentEnrollment).where(
        StudentEnrollment.user_id == user_id, StudentEnrollment.version_id == version.id)).all()
    assert [r.is_active for r in rows] == [True]


def test_enroll_same_version_returns_existing(db):
    _, version = _make_published_course(db)
    first = enroll_direct(db, "student@example.com", version.id).id
    assert enroll_direct(db, "student@example.com", version.id).id == first


def test_api_remove_nonexistent_student(admin_client, db, superuser):
    """Removing a student that doesn't exist returns 404."""
    course, _ = _make_published_course(db)
    _add_course_admin(db, course.id, superuser.id)
    response = admin_client.delete(f"/api/courses/{course.id}/students/9999")
    assert response.status_code == 404
