import os
import shutil
from datetime import date

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from mathion.api import advisory
from mathion.api.block_state import ARCHIVED_RUN, NOTHING_PUBLISHED, RUN_NOTHING_PUBLISHED, require_published_block
from mathion.api.current_run import after_run_live, before_run_deleted, has_ended, locked_run
from mathion.api.lookups import get_or_404
from mathion.api.authz import require_course_admin_for_run, require_main_admin, require_run_admin_or_teacher
from mathion.api.roster_ops import find_student_active_conflicts, make_already_active_409_body
from mathion.api.submission_files import has_submissions
from mathion.config import settings
from mathion.database import get_db
from mathion.dependencies import get_current_user
from mathion.models import (
    Block,
    Course,
    CourseVersion,
    Evaluation,
    Group,
    MiniProject,
    Run,
    RunAsset,
    RunAssetReference,
    RunStudent,
    RunTeacher,
    Submission,
)
from mathion.models_auth import User
from mathion.api.versions import block_counts, counted_version
from mathion.schemas import RunCreate, RunResponse, RunUpdate, VersionResponse

router = APIRouter(tags=["runs"])

_MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")


def _short_date(d: date) -> str:
    """The app's short date, "01 Sep 2026", as the frontend's formatShortDate
    shows it. A fixed English month list: strftime('%b') follows the locale."""
    return f"{d.day:02d} {_MONTHS[d.month - 1]} {d.year}"


def _roster_conflicts(db: Session, run: Run, end_date: date | None = None) -> list[dict]:
    """Every clash of the run's students with their other runs, in roster order, so all are fixed in one pass."""
    places = db.execute(
        select(RunStudent.user_id, User.email)
        .join(User, User.id == RunStudent.user_id)
        .where(RunStudent.run_id == run.id)
        .order_by(RunStudent.id)
    ).all()
    return [
        {"user_id": user_id, "email": email, "run_id": other_id, "run_title": title}
        for user_id, email in places
        for other_id, title in find_student_active_conflicts(db, user_id, run=run, end_date=end_date)
    ]


@router.post("/api/courses/{course_id}/runs", status_code=201, response_model=RunResponse)
def create_run(course_id: int, data: RunCreate, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    get_or_404(db, Course, course_id)
    require_main_admin(db, user, course_id)
    version = get_or_404(db, CourseVersion, data.version_id, detail="Version not found")
    if version.course_id != course_id:
        raise HTTPException(status_code=400, detail="Version belongs to a different course")
    advisory.advisory_xact_lock(db, advisory.LOCK_NS_ENROLLMENT, course_id)   # an unpublish waits
    version = db.scalar(select(CourseVersion).where(CourseVersion.id == data.version_id)
                        .execution_options(populate_existing=True))
    if version is None:
        raise HTTPException(status_code=404, detail="Version not found")
    if version.is_disabled:
        raise HTTPException(status_code=409, detail="Cannot create run on a disabled course version")
    if version.state == "archived":
        raise HTTPException(status_code=409, detail=ARCHIVED_RUN)
    require_published_block(db, version.id, NOTHING_PUBLISHED)
    advisory.interleave_hook("run_create_checked")
    run = Run(
        version_id=version.id,
        title=data.title,
        start_date=data.start_date,
        end_date=data.end_date,
        groups_enabled=data.groups_enabled,
        created_by=user.id,
    )
    db.add(run)
    db.commit()
    db.refresh(run)
    return run


@router.get("/api/courses/{course_id}/run-versions", response_model=list[VersionResponse])
def list_run_versions(course_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    """The versions a new run can use: enabled, not archived, with a published block; newest first."""
    get_or_404(db, Course, course_id)
    require_main_admin(db, user, course_id)
    versions = db.execute(
        select(CourseVersion).where(
            CourseVersion.course_id == course_id,
            CourseVersion.is_disabled == False,  # noqa: E712
            CourseVersion.state != "archived",
            select(Block.id).where(Block.version_id == CourseVersion.id, Block.published_at.is_not(None)).exists(),
        ).order_by(CourseVersion.published_at.desc().nulls_last(), CourseVersion.id.desc())
    ).scalars().all()
    counts = block_counts(db, [v.id for v in versions])
    return [counted_version(v, counts) for v in versions]


@router.get("/api/courses/{course_id}/runs", response_model=list[RunResponse])
def list_runs(course_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    get_or_404(db, Course, course_id)
    require_main_admin(db, user, course_id)
    runs = db.execute(
        select(Run).join(CourseVersion, CourseVersion.id == Run.version_id)
        .where(CourseVersion.course_id == course_id)
        .order_by(Run.start_date, Run.id)
    ).scalars().all()
    return runs


@router.get("/api/runs/{run_id}", response_model=RunResponse)
def get_run(run_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    run = get_or_404(db, Run, run_id)
    require_run_admin_or_teacher(db, user, run)
    return run


@router.patch("/api/runs/{run_id}", response_model=RunResponse)
def patch_run(run_id: int, data: RunUpdate, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    run = get_or_404(db, Run, run_id)
    require_run_admin_or_teacher(db, user, run)
    run = locked_run(db, run)
    updates = data.model_dump(exclude_unset=True)

    if "groups_enabled" in updates and run.is_published:
        raise HTTPException(status_code=409, detail="Cannot change groups_enabled on published run")

    # Phase 7b: block disabling groups when mini-projects exist
    if "groups_enabled" in updates and updates["groups_enabled"] is False:
        mp_count = db.scalar(select(func.count(MiniProject.id)).where(MiniProject.run_id == run_id))
        if mp_count and mp_count > 0:
            raise HTTPException(status_code=409, detail="Cannot disable groups; mini-projects exist")

    # Polish 3 C10: each date is checked against the other one in force, so
    # neither alone can invert the range; when both are sent, the end date's
    # message wins. Only when a date is sent: a title or groups edit of a run
    # the old check left inverted is not about its dates (review r1).
    new_start = updates.get("start_date", run.start_date)
    new_end = updates.get("end_date", run.end_date)
    if ("start_date" in updates or "end_date" in updates) and new_end < new_start:
        if "end_date" in updates:
            raise HTTPException(
                status_code=422,
                detail=f"End date must be on or after the start date ({_short_date(new_start)}). "
                       "To move the run earlier, change the start date first.",
            )
        raise HTTPException(
            status_code=422,
            detail=f"Start date must be on or before the end date ({_short_date(new_end)}). "
                   "To move the run later, change the end date first.",
        )

    # Phase 7b: lowering end_date blocked when submissions exist
    if "end_date" in updates and updates["end_date"] < run.end_date:
        if has_submissions(db, run):
            raise HTTPException(status_code=409, detail="Cannot shorten run while submissions exist")

    # Phase 7b: extending end_date blocked when version is disabled (would re-activate
    # a run pinned to a disabled version, contradicting the disabled-version invariant)
    if "end_date" in updates and updates["end_date"] > run.end_date:
        version = db.get(CourseVersion, run.version_id)
        if version is not None and version.is_disabled:
            raise HTTPException(
                status_code=409,
                detail="Cannot extend end_date on a run pinned to a disabled course version",
            )

    # Only an ended run that goes on again can put a student in two running runs.
    if run.is_published and has_ended(run):
        conflicts = _roster_conflicts(db, run, new_end)
        if conflicts:
            n = len({c["user_id"] for c in conflicts})
            who = "1 student" if n == 1 else f"{n} students"
            return JSONResponse(status_code=409, content=make_already_active_409_body(
                conflicts, summary_override=f"These dates would put {who} in two runs at the same time."))

    new_dates = (new_start, new_end) != (run.start_date, run.end_date)
    for field, value in updates.items():
        setattr(run, field, value)
    if new_dates and run.is_published:
        db.flush()
        after_run_live(db, run)

    db.commit()
    db.refresh(run)
    return run


@router.delete("/api/runs/{run_id}", status_code=204)
def delete_run(
    run_id: int,
    force: bool = False,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    run = get_or_404(db, Run, run_id)
    require_course_admin_for_run(db, user, run)
    run = locked_run(db, run)

    # Invariant #5 (spec §5.5): lock every mini-project of the run (ascending id, ns 2)
    # so a concurrent create_submission cannot commit a first submission mid-delete.
    # The non-force has_submissions re-check is then atomic (clean 409 instead of a raw
    # FK 23503 500 from the group_id RESTRICT cascade), and the force cascade cannot
    # race a stale insert against a just-deleted mini-project.
    mp_ids_to_lock = db.execute(
        select(MiniProject.id).where(MiniProject.run_id == run_id).order_by(MiniProject.id)
    ).scalars().all()
    for locked_mp_id in mp_ids_to_lock:
        advisory.advisory_xact_lock(db, advisory.LOCK_NS_MINIPROJECT, locked_mp_id)
    advisory.interleave_hook("run_delete_locked")

    # D28 (Slice 6c): a published run is never deleted, forced or not, so a stale
    # page cannot wipe a live run. publish_run takes the same enrolment lock.
    if run.is_published:
        raise HTTPException(status_code=409, detail="Unpublish run before deleting")

    if not force:
        student_count = db.scalar(select(func.count(RunStudent.id)).where(RunStudent.run_id == run_id))
        if student_count and student_count > 0:
            raise HTTPException(status_code=409, detail="Run has students; clear roster or use ?force=true")
        if has_submissions(db, run):
            raise HTTPException(status_code=409, detail="Run has submissions; use ?force=true to override")
        # Simple delete (cascade via FKs handles teachers/groups/progress); nobody on the roster, so nobody moves
        db.delete(run)
        db.commit()
        _remove_run_tree(run_id)
        return

    # ?force=true on an unpublished run (course admins): override the student and submission blocks
    # Cascade order: evaluations -> submissions -> run_asset_refs -> mini_projects -> groups -> teachers/students -> run_assets -> run
    mp_ids = db.execute(
        select(MiniProject.id).where(MiniProject.run_id == run_id).order_by(MiniProject.id)
    ).scalars().all()
    for new_mp_id in sorted(set(mp_ids) - set(mp_ids_to_lock)):  # made since the first pass; before any row write
        advisory.advisory_xact_lock(db, advisory.LOCK_NS_MINIPROJECT, new_mp_id)
    sub_ids = db.execute(
        select(Submission.id).where(Submission.mini_project_id.in_(mp_ids))
    ).scalars().all() if mp_ids else []
    if sub_ids:
        db.execute(Evaluation.__table__.delete().where(Evaluation.submission_id.in_(sub_ids)))
        db.execute(Submission.__table__.delete().where(Submission.id.in_(sub_ids)))
    if mp_ids:
        db.execute(RunAssetReference.__table__.delete().where(RunAssetReference.mini_project_id.in_(mp_ids)))
        db.execute(MiniProject.__table__.delete().where(MiniProject.id.in_(mp_ids)))
    # Group and run_student/teacher cascade via FK on run delete; just delete RunAsset rows + files explicitly.
    # Storage layout puts everything under a single per-run tree, so one rmtree wipes both
    # run-asset files and submission/feedback PDFs.
    db.execute(RunAsset.__table__.delete().where(RunAsset.run_id == run_id))
    before_run_deleted(db, run)
    db.delete(run)
    db.commit()
    # Disk cleanup last (after DB commit so we don't end up with files but no rows)
    _remove_run_tree(run_id)


def _remove_run_tree(run_id: int) -> None:
    shutil.rmtree(os.path.join(settings.asset_path, "runs", str(run_id)), ignore_errors=True)


@router.post("/api/runs/{run_id}/publish", response_model=RunResponse)
def publish_run(run_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    run = get_or_404(db, Run, run_id)
    require_course_admin_for_run(db, user, run)
    run = locked_run(db, run)   # held across the checks and the flip, against an add in the same course
    version = run.version
    if version.is_disabled:
        raise HTTPException(status_code=409, detail="Cannot publish run on a disabled course version")
    if run.is_published:
        raise HTTPException(status_code=409, detail="Run is already published")

    require_published_block(db, run.version_id, RUN_NOTHING_PUBLISHED)

    violations: list[str] = []

    teacher_count = db.scalar(
        select(func.count(RunTeacher.id)).where(RunTeacher.run_id == run_id)
    )
    if teacher_count == 0:
        violations.append("at least one teacher required")

    if run.groups_enabled:
        unassigned = db.scalar(
            select(func.count(RunStudent.id)).where(
                RunStudent.run_id == run_id, RunStudent.group_id.is_(None)
            )
        )
        if unassigned > 0:
            violations.append(f"{unassigned} student(s) unassigned to a group")

        oversized = db.execute(
            select(Group.id, Group.name, func.count(RunStudent.id))
            .outerjoin(RunStudent, RunStudent.group_id == Group.id)
            .where(Group.run_id == run_id)
            .group_by(Group.id)
            .having(func.count(RunStudent.id) > advisory.MAX_GROUP_SIZE)
        ).all()
        for _, gname, cnt in oversized:
            violations.append(f"group '{gname}' has {cnt} students (max {advisory.MAX_GROUP_SIZE})")

    if violations:
        raise HTTPException(status_code=409, detail="; ".join(violations))

    conflicts = _roster_conflicts(db, run)
    if conflicts:
        n = len({c["user_id"] for c in conflicts})
        if n == 1:
            summary = (
                "1 student cannot be added — already active in another run of this course."
            )
        else:
            summary = (
                f"{n} students cannot be added — already active in other runs of this course."
            )
        return JSONResponse(
            status_code=409,
            content=make_already_active_409_body(conflicts, summary_override=summary),
        )

    run.is_published = True
    db.flush()
    after_run_live(db, run)

    db.commit()
    db.refresh(run)
    return run


@router.post("/api/runs/{run_id}/unpublish", response_model=RunResponse)
def unpublish_run(run_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    run = get_or_404(db, Run, run_id)
    require_course_admin_for_run(db, user, run)
    run = locked_run(db, run)
    if not run.is_published:
        raise HTTPException(status_code=409, detail="Run is not published")
    run.is_published = False
    db.commit()
    db.refresh(run)
    return run
