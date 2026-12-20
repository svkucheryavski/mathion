from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from mathion.api.lookups import get_or_404
from mathion.api.authz import require_main_admin
from mathion.database import get_db
from mathion.dependencies import get_current_user
from mathion.models import Course, CourseVersion
from mathion.models_auth import StudentEnrollment, User
from mathion.schemas import EnrollmentResponse

router = APIRouter(tags=["enrollment"])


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
