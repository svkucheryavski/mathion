"""The one place that decides a student's current run. The caller holds ENROLLMENT(course) and commits."""
from __future__ import annotations

from datetime import date

from fastapi import HTTPException
from sqlalchemy import case, select
from sqlalchemy.orm import Session

from mathion.api import advisory
from mathion.api.authz import require_run_admin_or_teacher
from mathion.models import CourseVersion, Run, RunStudent
from mathion.models_auth import StudentEnrollment, User


def has_ended(run: Run) -> bool:
    return run.end_date < date.today()


def lock_enrolments(db: Session, course_id: int) -> None:
    advisory.advisory_xact_lock(db, advisory.LOCK_NS_ENROLLMENT, course_id)
    advisory.interleave_hook("enrolment_locked")


def locked_run(db: Session, run: Run) -> Run:
    """Takes the course's enrolment lock, then reads the run and its version again."""
    run_id, version_id = run.id, run.version_id
    lock_enrolments(db, run.version.course_id)
    again = {"populate_existing": True}
    db.scalar(select(CourseVersion).where(CourseVersion.id == version_id), execution_options=again)
    fresh = db.scalar(select(Run).where(Run.id == run_id), execution_options=again)
    if fresh is None:
        raise HTTPException(status_code=404, detail="Run not found")
    return fresh


def run_under_shared_lock(db: Session, run: Run) -> Run:
    """Shares the course's enrolment lock, then reads the run and its version again."""
    run_id, version_id = run.id, run.version_id
    advisory.advisory_xact_lock_shared(db, advisory.LOCK_NS_ENROLLMENT, run.version.course_id)
    again = {"populate_existing": True}
    db.scalar(select(CourseVersion).where(CourseVersion.id == version_id), execution_options=again)
    fresh = db.scalar(select(Run).where(Run.id == run_id), execution_options=again)
    if fresh is None:
        raise HTTPException(status_code=404, detail="Run not found")
    return fresh


def require_version_enabled(run: Run) -> None:
    """A run on a disabled version is read-only for everyone."""
    if run.version.is_disabled:
        raise HTTPException(status_code=403, detail="Run version is disabled")


def writable_run(db: Session, user: User, run: Run) -> Run:
    """The run read again under the shared course lock, still the user's and on an enabled version."""
    run = run_under_shared_lock(db, run)
    require_run_admin_or_teacher(db, user, run)
    require_version_enabled(run)
    return run


def enrol(db: Session, user_id: int, version: CourseVersion, run: Run | None) -> StudentEnrollment:
    """Makes this the student's one active enrolment in the course, with this run as the current one."""
    target = None
    for row in _enrolments(db, user_id, version.course_id):
        if row.version_id == version.id:
            target = row
        else:
            row.is_active = False
    if target is None:
        target = StudentEnrollment(user_id=user_id, version_id=version.id)
        db.add(target)
    target.is_active = True
    target.run_id = run.id if run else None
    db.flush()
    return target


def after_added(db: Session, user_id: int, run: Run, *, new_place: bool = True) -> None:
    """The student was added to this run; added again (no new place), only somebody without a current run moves."""
    rows = _enrolments(db, user_id, run.version.course_id)
    active = next((row for row in rows if row.is_active), None)
    current = db.get(Run, active.run_id) if active and active.run_id else None
    if current is not None and not new_place:
        return
    if current is None or not has_ended(run) or _place(run) > _place(current):
        enrol(db, user_id, run.version, run)
    elif all(row.version_id != run.version_id for row in rows):
        db.add(StudentEnrollment(user_id=user_id, version_id=run.version_id, is_active=False, run_id=run.id))
        db.flush()


def after_run_live(db: Session, run: Run) -> None:
    """This published run was published or got new dates."""
    if has_ended(run):
        return
    for user_id in db.scalars(select(RunStudent.user_id).where(RunStudent.run_id == run.id)).all():
        enrol(db, user_id, run.version, run)


def after_left(db: Session, user_id: int, run: Run) -> None:
    """The student was taken off this run."""
    row = db.scalar(_current_in(run).where(StudentEnrollment.user_id == user_id))
    if row is not None:
        _replace(db, row, run)


def before_run_deleted(db: Session, run: Run) -> None:
    """This run is about to be deleted; ended enrolments only lose it, by the foreign key."""
    for row in db.scalars(_current_in(run)).all():
        _replace(db, row, run)


def _enrolments(db: Session, user_id: int, course_id: int) -> list[StudentEnrollment]:
    return list(db.scalars(
        select(StudentEnrollment)
        .join(CourseVersion, CourseVersion.id == StudentEnrollment.version_id)
        .where(StudentEnrollment.user_id == user_id, CourseVersion.course_id == course_id)
        .order_by(StudentEnrollment.id),
        execution_options={"populate_existing": True},
    ))


def _current_in(run: Run):
    return select(StudentEnrollment).where(StudentEnrollment.run_id == run.id, StudentEnrollment.is_active.is_(True))


def _place(run: Run) -> tuple:
    """The run that ends last wins, then the latest start, then the highest id."""
    return run.end_date, run.start_date, run.id


def _replace(db: Session, row: StudentEnrollment, left: Run) -> None:
    """The next current run after this one, or the end of the enrolment."""
    kind = case((CourseVersion.is_disabled.is_(True), 2), (Run.is_published.is_(False), 1), else_=0)
    following = db.scalar(
        select(Run)
        .join(CourseVersion, CourseVersion.id == Run.version_id)
        .join(RunStudent, RunStudent.run_id == Run.id)
        .where(
            RunStudent.user_id == row.user_id,
            CourseVersion.course_id == left.version.course_id,
            Run.id != left.id,
        )
        .order_by(kind, Run.end_date.desc(), Run.start_date.desc(), Run.id.desc())
        .limit(1)
    )
    if following is None:
        row.is_active = False
        db.flush()
    else:
        enrol(db, row.user_id, following.version, following)
