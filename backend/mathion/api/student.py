from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from mathion.api import advisory
from mathion.api.authz import is_course_admin, main_admin_course_ids
from mathion.api.block_state import ITEM_NOT_FOUND, lock_block_for_students, published_item_or_404
from mathion.api.lookups import get_or_404
from mathion.database import get_db
from mathion.dependencies import get_current_user
from mathion.models import Block, Course, CourseAdmin, CourseVersion, Item, Question, Sequence
from mathion.models_auth import StudentEnrollment, User, UserItemState
from mathion.profile_photos import check_for
from mathion.quiz import grade_changed
from mathion.schemas import (
    CourseResponse,
    ItemStateResponse,
    MyCourseResponse,
    MyVersionResponse,
    PastCourseRef,
    StateJsonResponse,
    TrackItemRequest,
    TrackItemResponse,
)
from mathion.student_runs import (
    add_progress_row, enrolment_run_id, is_enrolled, item_counts, left_versions, past_runs, progress_row, save_run_id,
    shown_progress,
)

router = APIRouter(tags=["student"])


def _check_version_access(db: Session, user: User, version_id: int) -> CourseVersion:
    """Verify user has access to this version (enrolled or admin or superuser).

    Superusers and course admins can access disabled versions (needed for editing/debugging).
    Students are blocked from disabled versions.
    """
    version = get_or_404(db, CourseVersion, version_id)
    if is_course_admin(db, user, version.course_id):
        return version
    # Students are blocked from disabled versions
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="Version is disabled")
    # Check enrollment (active or inactive)
    is_enrolled = db.execute(
        select(StudentEnrollment).where(
            StudentEnrollment.version_id == version_id,
            StudentEnrollment.user_id == user.id,
        )
    ).scalar_one_or_none()
    if not is_enrolled:
        raise HTTPException(status_code=403, detail="Access denied")
    return version


@router.get("/api/versions/{version_id}/state", response_model=StateJsonResponse)
def get_state_json(version_id: int, response: Response, past_run: int | None = None,
                   left: bool = False, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    version = _check_version_access(db, user, version_id)
    response.headers["Cache-Control"] = "private, no-store"

    # Get all item IDs for this version
    item_ids = db.execute(
        select(Item.id)
        .join(Sequence, Sequence.id == Item.sequence_id)
        .join(Block, Block.id == Sequence.block_id)
        .where(Block.version_id == version_id, Block.published_at.is_not(None))
    ).scalars().all()

    # Get user states for these items
    shown = shown_progress(db, user, version, past_run, left)
    states = db.execute(
        select(UserItemState).where(
            UserItemState.user_id == user.id,
            UserItemState.run_id == shown.run_id,
            UserItemState.item_id.in_(item_ids),
        )
    ).scalars().all()

    # Quizzes with attempts left and answers shown: does a fixed answer key re-grade the saved answers?
    live = past_run is None and not left             # the only page a student submits from
    regradable = [s.item_id for s in states if live and not shown.hides_answers and isinstance(s.last_answers, dict)
                  and 0 < s.attempt_count < version.max_quiz_attempts]
    questions: dict[int, list[Question]] = {}
    if regradable:
        for q in db.scalars(select(Question).where(Question.item_id.in_(regradable))
                            .options(selectinload(Question.options)).order_by(Question.order, Question.id)):
            questions.setdefault(q.item_id, []).append(q)

    items_dict = {}
    for s in states:
        last_score = None
        if s.last_score_correct is not None and s.last_score_total is not None:
            last_score = {"correct": s.last_score_correct, "total": s.last_score_total}

        items_dict[str(s.item_id)] = ItemStateResponse(
            is_covered=s.is_covered,
            time_spent=s.time_spent,
            last_visited_at=s.last_visited_at,
            attempt_count=s.attempt_count,
            max_attempts=version.max_quiz_attempts,
            last_score=last_score,
            last_answers=None if shown.hides_answers else s.last_answers,
            last_marks=None if shown.hides_answers else s.last_marks,
            grade_changed=s.item_id in questions and grade_changed(s, questions[s.item_id]),
        )

    return StateJsonResponse(
        version_id=version_id,
        current_item_id=None,
        items=items_dict,
        run_id=shown.run_id,
    )


@router.post("/api/items/{item_id}/track", response_model=TrackItemResponse)
def track_item(item_id: int, data: TrackItemRequest, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    check_for(user, data.user_id)
    item, block = published_item_or_404(db, item_id)
    version = get_or_404(db, CourseVersion, block.version_id)
    run_id = save_run_id(db, user, version, data.run_id, "run_id" in data.model_fields_set)
    _check_version_access(db, user, version.id)

    state = progress_row(db, user.id, item_id, run_id)
    if not state:
        if not lock_block_for_students(db, block.id):
            raise HTTPException(status_code=404, detail=ITEM_NOT_FOUND)
        advisory.interleave_hook("track_first_row")
        state = add_progress_row(db, user.id, item_id, run_id)

    state.time_spent = UserItemState.time_spent + data.time_spent      # another page may save too
    state.last_visited_at = datetime.now(timezone.utc)
    if data.is_covered is True:
        state.is_covered = True

    db.flush()
    db.refresh(state)
    answer = TrackItemResponse(                       # before the commit: the record may go with its run
        item_id=state.item_id,
        is_covered=state.is_covered,
        time_spent=state.time_spent,
        last_visited_at=state.last_visited_at,
    )
    db.commit()
    return answer


@router.get("/api/my-courses", response_model=list[MyCourseResponse])
def my_courses(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if user.is_superuser:
        admin_course_ids: set[int] = set(db.scalars(select(Course.id)).all())
        main_course_ids = admin_course_ids
    else:
        admin_course_ids = set(db.scalars(
            select(CourseAdmin.course_id).where(CourseAdmin.user_id == user.id)
        ).all())
        main_course_ids = set(db.scalars(main_admin_course_ids(user.id)).all())

    enrollments = db.execute(
        select(StudentEnrollment)
        .where(StudentEnrollment.user_id == user.id, StudentEnrollment.is_active == True)  # noqa: E712
        .order_by(StudentEnrollment.created_at.desc(), StudentEnrollment.id.desc())
    ).scalars().all()

    rows_by_course: dict[int, MyCourseResponse] = {}

    for enrollment in enrollments:
        version = db.get(CourseVersion, enrollment.version_id)
        if not version or version.is_disabled:
            continue
        if version.course_id in rows_by_course:
            continue
        course = db.get(Course, version.course_id)
        if not course:
            continue
        total_items, covered_items = item_counts(
            db, user.id, version.id, enrolment_run_id(db, user, version, enrollment))
        is_admin = version.course_id in admin_course_ids
        is_main = version.course_id in main_course_ids
        rows_by_course[version.course_id] = MyCourseResponse(
            course=CourseResponse.model_validate(course).model_copy(
                update={"is_admin": is_admin, "is_main_admin": is_main}),
            version_id=version.id,
            version_state=version.state,
            total_items=total_items,
            covered_items=covered_items,
            is_active=enrollment.is_active,
            is_admin=is_admin,
            is_main_admin=is_main,
        )

    for cid in admin_course_ids:
        if cid in rows_by_course:
            continue
        course = db.get(Course, cid)
        if not course:
            continue
        is_main = cid in main_course_ids
        rows_by_course[cid] = MyCourseResponse(
            course=CourseResponse.model_validate(course).model_copy(
                update={"is_admin": True, "is_main_admin": is_main}),
            is_admin=True,
            is_main_admin=is_main,
        )

    return list(rows_by_course.values())


@router.get("/api/courses/{course_slug}/my-version", response_model=MyVersionResponse)
def resolve_my_version(course_slug: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Resolve a course slug to the user's enrolled version."""
    course = db.execute(select(Course).where(Course.slug == course_slug)).scalar_one_or_none()
    if not course:
        raise HTTPException(status_code=404, detail="Not found")

    # Find user's most recent enrollment on a non-disabled version of this course
    enrollment = db.execute(
        select(StudentEnrollment)
        .join(CourseVersion, CourseVersion.id == StudentEnrollment.version_id)
        .where(
            CourseVersion.course_id == course.id,
            CourseVersion.is_disabled == False,
            StudentEnrollment.user_id == user.id,
        )
        .order_by(StudentEnrollment.is_active.desc(), StudentEnrollment.created_at.desc(), StudentEnrollment.id.desc())
        .limit(1)
    ).scalar_one_or_none()

    if not enrollment:
        raise HTTPException(status_code=404, detail="Not found")

    past = None
    if not is_enrolled(db, user.id, course.id):
        past = _first_past(db, user.id, course.id)
    return MyVersionResponse(
        course_slug=course_slug,
        course_id=course.id,
        version_id=enrollment.version_id,
        is_active=enrollment.is_active,
        run_id=enrolment_run_id(db, user, db.get(CourseVersion, enrollment.version_id), enrollment),
        past=past,
    )


def _first_past(db: Session, user_id: int, course_id: int) -> PastCourseRef | None:
    """The first card of the Past courses list for this course."""
    for run in past_runs(db, user_id, course_id):
        return PastCourseRef(kind="run", id=run.id)
    for row in left_versions(db, user_id, course_id):
        return PastCourseRef(kind="version", id=row.version_id)
    return None
