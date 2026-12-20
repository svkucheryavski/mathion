"""The run each course's student pages show, shared by those pages and the photo rule."""
from __future__ import annotations

from sqlalchemy import ColumnElement, and_, exists, select
from sqlalchemy.orm import Session

from mathion.models import Block, CourseVersion, Run, RunStudent
from mathion.models_auth import StudentEnrollment


def _enrolled_courses(user_id: int):
    """Courses with an active enrolment on a version that is not disabled."""
    return (
        select(CourseVersion.course_id)
        .join(StudentEnrollment, StudentEnrollment.version_id == CourseVersion.id)
        .where(
            CourseVersion.is_disabled == False,  # noqa: E712 — SQL boolean comparison
            StudentEnrollment.user_id == user_id,
            StudentEnrollment.is_active == True,  # noqa: E712
        )
    )


def is_enrolled(db: Session, user_id: int, course_id: int) -> bool:
    return db.scalar(select(exists(_enrolled_courses(user_id).where(CourseVersion.course_id == course_id))))


def current_run_ids(db: Session, user_id: int, course_id: int | None = None) -> dict[int, int]:
    """Course id -> the stored current run; only a published one on an enabled version, as the pages show it."""
    query = (
        select(CourseVersion.course_id, Run.id)
        .join(Run, Run.version_id == CourseVersion.id)
        .join(StudentEnrollment, StudentEnrollment.run_id == Run.id)
        .join(RunStudent, and_(RunStudent.run_id == Run.id, RunStudent.user_id == StudentEnrollment.user_id))
        .where(
            StudentEnrollment.user_id == user_id,
            StudentEnrollment.is_active == True,  # noqa: E712
            CourseVersion.is_disabled == False,  # noqa: E712
            Run.is_published == True,  # noqa: E712
        )
    )
    if course_id is not None:
        query = query.where(CourseVersion.course_id == course_id)
    return {course: run for course, run in db.execute(query)}


def has_name(full_name: str | None) -> bool:
    """A name the student pages show (they leave out a blank one)."""
    return bool((full_name or "").strip())


def open_block(version_id) -> ColumnElement[bool]:
    """A block students may open in a run of this version (a value or a column)."""
    return and_(Block.version_id == version_id, Block.published_at.is_not(None))
