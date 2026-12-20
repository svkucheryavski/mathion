from datetime import date

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from mathion.models import CourseVersion, Run, RunStudent


STUDENT_ALREADY_ACTIVE_ERROR_CODE = "student_already_active_in_course"


def enroll_user_in_run(db: Session, user, run, group_id: int | None, *, actor_id: int | None):
    """Puts the student on the run's roster (or only changes their group) and settles their current run.

    The caller holds ENROLLMENT(course) and commits. CAPACITY(run) is held across
    the count and the insert. Raises HTTPException on a full group or a disabled version.
    """
    from sqlalchemy import func
    from mathion.api import advisory
    from mathion.api.block_state import RUN_NOTHING_PUBLISHED, require_published_block
    from mathion.api.current_run import after_added
    from mathion.models import CourseVersion, RunStudent
    from mathion.models_auth import NotificationLogEntry

    version = db.get(CourseVersion, run.version_id)
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="Run version is disabled")

    if group_id is not None:
        advisory.advisory_xact_lock(db, advisory.LOCK_NS_CAPACITY, run.id)
        count = db.scalar(select(func.count(RunStudent.id)).where(RunStudent.group_id == group_id))
        advisory.interleave_hook("capacity")
        if count >= advisory.MAX_GROUP_SIZE:
            raise HTTPException(status_code=409, detail="Group capacity reached")

    require_published_block(db, version.id, RUN_NOTHING_PUBLISHED)
    advisory.interleave_hook("enroll_checked")
    rs = db.execute(
        select(RunStudent).where(RunStudent.run_id == run.id, RunStudent.user_id == user.id)
    ).scalar_one_or_none()
    after_added(db, user.id, run, new_place=rs is None)
    if rs:
        rs.group_id = group_id
    else:
        rs = RunStudent(run_id=run.id, user_id=user.id, group_id=group_id)
        db.add(rs)
        db.flush()
        db.add(NotificationLogEntry(
            user_id=user.id,
            kind="run_enrolled",
            payload={
                "run_id": run.id,
                "course_slug": version.course.slug,
                "title": run.title,
                "actor_id": actor_id,
            },
        ))
    return rs


def remove_run_student(db: Session, run, user_id: int) -> bool:
    """Takes a student off a run and settles their current run; False if they are not on it.

    The caller holds ENROLLMENT(course) and commits.
    """
    from mathion.api.current_run import after_left

    rs = db.execute(
        select(RunStudent).where(RunStudent.run_id == run.id, RunStudent.user_id == user_id)
    ).scalar_one_or_none()
    if rs is None:
        return False
    db.delete(rs)
    db.flush()
    after_left(db, user_id, run)
    return True


def find_student_active_conflicts(
    db: Session, user_id: int, *, run: Run, end_date: date | None = None,
) -> list[tuple[int, str]]:
    """(id, title) of the student's other published runs in the course that have not ended, by id.

    Nothing when `run` itself has ended; `end_date` is the end date it is about to get.
    """
    today = date.today()
    if (end_date or run.end_date) < today:
        return []
    rows = db.execute(
        select(Run.id, Run.title)
        .join(RunStudent, RunStudent.run_id == Run.id)
        .join(CourseVersion, CourseVersion.id == Run.version_id)
        .where(
            RunStudent.user_id == user_id,
            CourseVersion.course_id == run.version.course_id,
            Run.is_published.is_(True),
            Run.end_date >= today,
            Run.id != run.id,
        )
        .order_by(Run.id)
    ).all()
    return [(row[0], row[1]) for row in rows]


def make_already_active_409_body(
    conflicts: list[dict], *, summary_override: str | None = None
) -> dict:
    """Build the JSONResponse content for the 409. Top-level `error_code` so
    ApiError in frontend/src/lib/api.ts:46 picks it up."""
    if summary_override is not None:
        detail = summary_override
    elif conflicts:
        c = conflicts[0]
        detail = (
            f"Student is already active in run \"{c['run_title']}\" of the same course."
        )
    else:
        detail = "Student is already active in another run of the same course."
    return {
        "detail": detail,
        "error_code": STUDENT_ALREADY_ACTIVE_ERROR_CODE,
        "conflicts": conflicts,
    }
