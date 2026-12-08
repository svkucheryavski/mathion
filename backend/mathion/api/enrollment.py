from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from mathion.api import advisory
from mathion.api.block_state import RUN_NOTHING_PUBLISHED, require_published_block
from mathion.api.lookups import get_or_404
from mathion.api.authz import require_main_admin
from mathion.database import get_db
from mathion.dependencies import get_current_user
from mathion.models import Course, CourseVersion
from mathion.models_auth import StudentEnrollment, User
from mathion.schemas import EnrollmentResponse

router = APIRouter(tags=["enrollment"])


def _enroll_user(db: Session, user: User, course_id: int, version: CourseVersion) -> StudentEnrollment:
    """Deactivate any existing active enrollment for this user+course, then create new one.

    NOTE: The (user_id, version_id) unique constraint already blocks duplicate rows on a
    single version. The unguarded invariant is one ACTIVE enrollment per (user, course)
    across versions — under READ COMMITTED, two concurrent enrollments on different
    versions each read only committed rows, so neither sees the other's not-yet-committed
    active row before inserting its own, leaving two active. DB-level enforcement is
    deferred to the concurrency-hardening slice; for now the deactivate-then-insert below
    mitigates it in application code.
    """
    require_published_block(db, version.id, RUN_NOTHING_PUBLISHED)   # the caller holds the enrolment lock
    advisory.interleave_hook("enroll_checked")
    # Check for any existing row (active or inactive) on the target version.
    # The (user_id, version_id) unique constraint requires that we reactivate
    # an existing inactive row rather than inserting a duplicate.
    target_existing = db.execute(
        select(StudentEnrollment).where(
            StudentEnrollment.user_id == user.id,
            StudentEnrollment.version_id == version.id,
        )
    ).scalar_one_or_none()
    if target_existing and target_existing.is_active:
        return target_existing

    # Deactivate any other active enrollments for this user across this course's versions
    other_active = db.execute(
        select(StudentEnrollment)
        .join(CourseVersion, StudentEnrollment.version_id == CourseVersion.id)
        .where(
            StudentEnrollment.user_id == user.id,
            StudentEnrollment.is_active == True,  # noqa: E712
            CourseVersion.course_id == course_id,
            StudentEnrollment.version_id != version.id,
        )
    ).scalars().all()
    for enrollment in other_active:
        enrollment.is_active = False

    if target_existing:
        # Reactivate inactive row
        target_existing.is_active = True
        db.flush()
        return target_existing

    enrollment = StudentEnrollment(user_id=user.id, version_id=version.id, is_active=True)
    db.add(enrollment)
    db.flush()
    return enrollment


def _enrollment_to_response(enrollment: StudentEnrollment) -> EnrollmentResponse:
    return EnrollmentResponse(
        id=enrollment.id,
        user_id=enrollment.user_id,
        version_id=enrollment.version_id,
        is_active=enrollment.is_active,
        user_email=enrollment.user.email,
        user_full_name=enrollment.user.full_name,
    )


@router.get("/api/courses/{course_id}/students", response_model=list[EnrollmentResponse])
def list_students(
    course_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    get_or_404(db, Course, course_id)
    require_main_admin(db, current_user, course_id)
    enrollments = db.execute(
        select(StudentEnrollment)
        .join(CourseVersion, StudentEnrollment.version_id == CourseVersion.id)
        .where(
            CourseVersion.course_id == course_id,
            StudentEnrollment.is_active == True,  # noqa: E712
        )
        .order_by(StudentEnrollment.id)
    ).scalars().all()
    return [_enrollment_to_response(e) for e in enrollments]


@router.delete("/api/courses/{course_id}/students/{user_id}", status_code=204)
def remove_student(
    course_id: int,
    user_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    get_or_404(db, Course, course_id)
    require_main_admin(db, current_user, course_id)
    enrollments = db.execute(
        select(StudentEnrollment)
        .join(CourseVersion, StudentEnrollment.version_id == CourseVersion.id)
        .where(
            StudentEnrollment.user_id == user_id,
            StudentEnrollment.is_active == True,  # noqa: E712
            CourseVersion.course_id == course_id,
        )
    ).scalars().all()
    if not enrollments:
        raise HTTPException(status_code=404, detail="Enrollment not found")
    for enrollment in enrollments:
        enrollment.is_active = False
    db.commit()
