"""The run each course's student pages show, and the run a student's progress belongs to."""
from __future__ import annotations

from datetime import date
from typing import NamedTuple

from fastapi import HTTPException
from sqlalchemy import ColumnElement, and_, exists, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from mathion.api.authz import is_course_admin
from mathion.models import Block, CourseVersion, Item, Run, RunStudent, Sequence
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


def visible_runs(user_id: int):
    """The published runs on enabled versions with the student on the roster: the current one and the past ones."""
    return (
        select(Run)
        .join(CourseVersion, CourseVersion.id == Run.version_id)
        .join(RunStudent, RunStudent.run_id == Run.id)
        .where(
            RunStudent.user_id == user_id,
            Run.is_published == True,  # noqa: E712 — SQL boolean comparison
            CourseVersion.is_disabled == False,  # noqa: E712
        )
    )


def past_runs(db: Session, user_id: int, course_id: int | None = None) -> list[Run]:
    """The visible runs that are not the current one, the last ended first."""
    query = visible_runs(user_id).order_by(Run.end_date.desc(), Run.start_date.desc(), Run.id.desc())
    if course_id is not None:
        query = query.where(CourseVersion.course_id == course_id)
    current = set(current_run_ids(db, user_id, course_id).values())
    return [run for run in db.scalars(query) if run.id not in current]


def past_run(db: Session, user_id: int, run_id: int) -> Run | None:
    return next((run for run in past_runs(db, user_id) if run.id == run_id), None)


def left_versions(db: Session, user_id: int, course_id: int | None = None) -> list[StudentEnrollment]:
    """Ended enrolments on enabled versions with no visible run of the student, the last joined first."""
    query = (
        select(StudentEnrollment)
        .join(CourseVersion, CourseVersion.id == StudentEnrollment.version_id)
        .where(
            StudentEnrollment.user_id == user_id,
            StudentEnrollment.is_active == False,  # noqa: E712
            CourseVersion.is_disabled == False,  # noqa: E712
            StudentEnrollment.version_id.not_in(visible_runs(user_id).with_only_columns(Run.version_id)),
        )
        .order_by(StudentEnrollment.created_at.desc(), StudentEnrollment.id.desc())
    )
    if course_id is not None:
        query = query.where(CourseVersion.course_id == course_id)
    return list(db.scalars(query))


def is_retaking(db: Session, user_id: int, course_id: int) -> bool:
    """The current run has not ended, also while it is unpublished; past quizzes then show only the score."""
    return db.scalar(select(exists(
        _enrolled_courses(user_id)
        .join(Run, Run.id == StudentEnrollment.run_id)
        .where(CourseVersion.course_id == course_id, Run.end_date >= date.today()))))


def enrolment_run_id(db: Session, user: User, version: CourseVersion, row: StudentEnrollment) -> int | None:
    """The run of an enrolment on the normal pages; an admin who has left has no run there."""
    if not row.is_active and is_course_admin(db, user, version.course_id):
        return None
    return row.run_id


class Shown(NamedTuple):
    run_id: int | None       # whose progress; None for "no run"
    hides_answers: bool      # a past quiz while the student takes the course again


def shown_progress(db: Session, user: User, version: CourseVersion, past_run_id: int | None = None,
                   left: bool = False) -> Shown:
    """The progress a page shows: the past run it names, else the enrolment's; `left` is a left version's past page."""
    if past_run_id is not None:
        run = past_run(db, user.id, past_run_id)
        if run is None or run.version_id != version.id:
            raise HTTPException(status_code=404, detail="Not found")
        return Shown(run.id, is_retaking(db, user.id, version.course_id))
    row = db.scalar(_enrolment(user.id, version.id))
    if left and row is not None and row.is_active:
        raise HTTPException(status_code=404, detail="Not found")          # the student is back on the course
    if row is None:
        return Shown(None, False)
    run_id = row.run_id if left else enrolment_run_id(db, user, version, row)
    return Shown(run_id, not row.is_active and is_retaking(db, user.id, version.course_id))


def item_counts(db: Session, user_id: int, version_id: int, run_id: int | None) -> tuple[int, int]:
    """(all items, covered items) of the version's published blocks."""
    items = (
        select(func.count())
        .select_from(Item)
        .join(Sequence, Sequence.id == Item.sequence_id)
        .join(Block, Block.id == Sequence.block_id)
        .where(open_block(version_id))
    )
    covered = items.join(UserItemState, UserItemState.item_id == Item.id).where(
        UserItemState.user_id == user_id, UserItemState.run_id == run_id,
        UserItemState.is_covered == True)  # noqa: E712
    return db.scalar(items) or 0, db.scalar(covered) or 0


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
