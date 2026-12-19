"""The run each course's student pages show, shared by those pages and the photo rule."""
from __future__ import annotations

import logging

from sqlalchemy import ColumnElement, and_, exists, select
from sqlalchemy.orm import Session

from mathion.models import Block, CourseVersion, Run, RunStudent
from mathion.models_auth import StudentEnrollment

logger = logging.getLogger("mathion.api.student_mini_projects")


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


def current_run_ids(db: Session, user_id: int, course_id: int | None = None, *, warn: bool = False) -> dict[int, int]:
    """Course id -> the run its student pages show: published, version not disabled, latest start, then highest id."""
    query = (
        select(CourseVersion.course_id, Run.id)
        .join(Run, Run.version_id == CourseVersion.id)
        .join(RunStudent, RunStudent.run_id == Run.id)
        .where(
            CourseVersion.course_id.in_(_enrolled_courses(user_id)),
            CourseVersion.is_disabled == False,  # noqa: E712
            Run.is_published == True,  # noqa: E712
            RunStudent.user_id == user_id,
        )
        .order_by(Run.start_date.desc(), Run.id.desc())
    )
    if course_id is not None:
        query = query.where(CourseVersion.course_id == course_id)
    picked: dict[int, int] = {}
    doubled: set[int] = set()
    for course, run in db.execute(query):
        if course in picked:
            doubled.add(course)
        picked.setdefault(course, run)
    for course in sorted(doubled) if warn else ():
        logger.warning("Multiple active RunStudent rows for user=%s course=%s (legacy data); "
                       "picking most recent by start_date.", user_id, course)
    return picked


def has_name(full_name: str | None) -> bool:
    """A name the student pages show (they leave out a blank one)."""
    return bool((full_name or "").strip())


def open_block(version_id) -> ColumnElement[bool]:
    """A block students may open in a run of this version (a value or a column)."""
    return and_(Block.version_id == version_id, Block.published_at.is_not(None))
