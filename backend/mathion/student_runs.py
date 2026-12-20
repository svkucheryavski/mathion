"""The run each course's student pages show, and the run a student's progress belongs to."""
from __future__ import annotations

from fastapi import HTTPException
from sqlalchemy import ColumnElement, and_, exists, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from mathion.api.authz import is_course_admin
from mathion.models import Block, CourseVersion, Run, RunStudent
from mathion.models_auth import StudentEnrollment, User, UserItemState

RUN_CHANGED = "You have been moved to another run of this course."


class RunChanged(HTTPException):
    """The page was loaded for another run; the app's handler adds the error code."""

    def __init__(self):
        super().__init__(status_code=409, detail=RUN_CHANGED)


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


def progress_run_id(db: Session, user: User, version: CourseVersion) -> int | None:
    """The run whose progress this user sees in the version; None for "no run"."""
    row = db.scalar(_enrolment(user.id, version.id))
    return enrolment_run_id(db, user, version, row) if row is not None else None


def enrolment_run_id(db: Session, user: User, version: CourseVersion, row: StudentEnrollment) -> int | None:
    """The same for an enrolment already read; an admin who has left has no run."""
    if not row.is_active and is_course_admin(db, user, version.course_id):
        return None
    return row.run_id


def save_run_id(db: Session, user: User, version: CourseVersion, named: int | None, was_named: bool) -> int | None:
    """The run to save under. A move of this student waits until commit; a page loaded for another run is refused."""
    row = db.scalar(_enrolment(user.id, version.id).with_for_update(read=True),
                    execution_options={"populate_existing": True})
    stored = row.run_id if row is not None and row.is_active else None
    if row is not None and not row.is_active and not is_course_admin(db, user, version.course_id):
        if was_named:
            raise RunChanged()
        raise HTTPException(status_code=403, detail="Access denied")
    if was_named:
        if named != stored:
            raise RunChanged()
    elif _in_another_run(db, user.id, version.id, stored):
        raise RunChanged()                             # a page from before the update may show that run
    return stored


def _enrolment(user_id: int, version_id: int):
    return select(StudentEnrollment).where(
        StudentEnrollment.user_id == user_id, StudentEnrollment.version_id == version_id)


def _in_another_run(db: Session, user_id: int, version_id: int, run_id: int | None) -> bool:
    """On the roster of another run of the version, or with progress in one."""
    return db.scalar(select(exists().where(
        Run.version_id == version_id,
        Run.id != run_id,
        or_(
            exists().where(RunStudent.run_id == Run.id, RunStudent.user_id == user_id),
            exists().where(UserItemState.run_id == Run.id, UserItemState.user_id == user_id),
        ),
    )))


def progress_row(db: Session, user_id: int, item_id: int, run_id: int | None) -> UserItemState | None:
    return db.scalar(select(UserItemState).where(
        UserItemState.user_id == user_id, UserItemState.item_id == item_id, UserItemState.run_id == run_id))


def add_progress_row(db: Session, user_id: int, item_id: int, run_id: int | None) -> UserItemState:
    """The first record; another page's, if that was faster. The savepoint keeps the locks."""
    try:
        with db.begin_nested():
            row = UserItemState(user_id=user_id, item_id=item_id, run_id=run_id, is_covered=False, time_spent=0)
            db.add(row)
        return row
    except IntegrityError:
        row = progress_row(db, user_id, item_id, run_id)
        if row is None:
            raise
        return row


def has_name(full_name: str | None) -> bool:
    """A name the student pages show (they leave out a blank one)."""
    return bool((full_name or "").strip())


def open_block(version_id) -> ColumnElement[bool]:
    """A block students may open in a run of this version (a value or a column)."""
    return and_(Block.version_id == version_id, Block.published_at.is_not(None))
