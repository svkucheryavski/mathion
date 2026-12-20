"""The student's past courses: earlier runs, and versions they were taken off."""
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from mathion.database import get_db
from mathion.dependencies import get_current_user
from mathion.models import Course, CourseVersion, Run
from mathion.models_auth import StudentEnrollment, User
from mathion.schemas import CourseResponse, PastCourseResponse, PastRunInfo
from mathion.student_runs import current_run_ids, item_counts, left_versions, past_runs

router = APIRouter(tags=["past-courses"])


def _active_enrolment(db: Session, user_id: int, course_id: int) -> StudentEnrollment | None:
    """The student's enrolment now, on an enabled version."""
    return db.scalar(
        select(StudentEnrollment)
        .join(CourseVersion, CourseVersion.id == StudentEnrollment.version_id)
        .where(
            CourseVersion.course_id == course_id,
            CourseVersion.is_disabled == False,  # noqa: E712 — SQL boolean comparison
            StudentEnrollment.user_id == user_id,
            StudentEnrollment.is_active == True,  # noqa: E712
        )
        .order_by(StudentEnrollment.version_id.desc())
        .limit(1)
    )


def _card(db: Session, user_id: int, version_id: int, run: Run | None, progress_run_id: int | None,
          is_current: bool = False) -> PastCourseResponse:
    version = db.get(CourseVersion, version_id)
    now = _active_enrolment(db, user_id, version.course_id)
    if is_current:
        notice = None
    elif now is None:
        notice = "left"
    else:
        notice = "newer_version" if now.version_id > version_id else "earlier_run"
    total, covered = item_counts(db, user_id, version_id, progress_run_id)
    return PastCourseResponse(
        course=CourseResponse.model_validate(db.get(Course, version.course_id)), version_id=version_id,
        run=PastRunInfo.model_validate(run) if run else None, total_items=total, covered_items=covered,
        notice=notice, is_current=is_current,
    )


@router.get("/api/my-past-courses", response_model=list[PastCourseResponse])
def my_past_courses(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Past runs, the last ended first, then left versions, the last joined first."""
    return (
        [_card(db, user.id, run.version_id, run, run.id) for run in past_runs(db, user.id)]
        + [_card(db, user.id, row.version_id, None, row.run_id) for row in left_versions(db, user.id)]
    )


@router.get("/api/courses/{slug}/past/{kind}/{id}", response_model=PastCourseResponse)
def get_past_course(slug: str, kind: Literal["run", "version"], id: int,
                    user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    course_id = db.scalar(select(Course.id).where(Course.slug == slug))
    if course_id is not None and kind == "run":
        if current_run_ids(db, user.id, course_id).get(course_id) == id:
            run = db.get(Run, id)
            return _card(db, user.id, run.version_id, run, id, is_current=True)
        for run in past_runs(db, user.id, course_id):
            if run.id == id:
                return _card(db, user.id, run.version_id, run, id)
    elif course_id is not None:
        now = _active_enrolment(db, user.id, course_id)
        if now is not None and now.version_id == id:
            return _card(db, user.id, id, None, now.run_id, is_current=True)
        for row in left_versions(db, user.id, course_id):
            if row.version_id == id:
                return _card(db, user.id, id, None, row.run_id)
    raise HTTPException(status_code=404, detail="Not found")
