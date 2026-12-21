import os
from datetime import datetime, timezone
from typing import NoReturn

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.exc import NoResultFound
from sqlalchemy.orm import Session

from mathion.api import advisory
from mathion.api.text_utils import to_utc_aware
from mathion.api.lookups import get_or_404
from mathion.api.authz import is_run_admin_or_teacher, require_main_admin, require_run_admin_or_teacher
from mathion.api.asset_render import render_with_run_assets, sync_run_asset_references
from mathion.api.block_state import lock_block_for_students
from mathion.api.current_run import writable_run
from mathion.api.submission_files import stored_names, submission_storage_dir
from mathion.database import get_db
from mathion.dependencies import get_current_user
from mathion.models import (
    Block,
    CourseVersion,
    Evaluation,
    Group,
    MiniProject,
    Run,
    RunAssetReference,
    RunStudent,
    Submission,
)
from mathion.models_auth import NotificationLogEntry, User
from mathion.schemas import MiniProjectCreate, MiniProjectResponse, MiniProjectUpdate


MP_NEEDS_PUBLISHED = "Mini-projects can only be made for published blocks."

router = APIRouter(tags=["mini-projects"])


def mini_project_title(block: Block) -> str:
    """Centralized MP title format — `Mini project for Block <order>`.

    Used by:
      - The MP creation path (this module) — `block.order` driven title.
      - The dashboard endpoint (`dashboard.py`) — adds `title` to per-MP rows.
    """
    return f"Mini project for Block {block.order}"


def _serialize_mini_project(db: Session, mp: MiniProject) -> dict:
    """Return mini-project response dict with derived `title`."""
    block = db.get(Block, mp.block_id)
    return {
        "id": mp.id,
        "run_id": mp.run_id,
        "block_id": mp.block_id,
        "title": mini_project_title(block),
        "assignment_md": mp.assignment_md,
        "assignment_html": mp.assignment_html,
        "soft_deadline": mp.soft_deadline,
        "hard_deadline": mp.hard_deadline,
        "resubmission_deadline": mp.resubmission_deadline,
        "is_published": mp.is_published,
        "first_submitted_at": mp.first_submitted_at,
        "created_at": mp.created_at,
        "updated_at": mp.updated_at,
    }


@router.post("/api/runs/{run_id}/mini-projects", status_code=201, response_model=MiniProjectResponse)
def create_mini_project(
    run_id: int,
    data: MiniProjectCreate,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    run = get_or_404(db, Run, run_id)
    require_run_admin_or_teacher(db, user, run)
    run = writable_run(db, user, run)
    if not run.groups_enabled:
        raise HTTPException(status_code=409, detail="Run must have groups_enabled to host mini-projects")

    block = get_or_404(db, Block, data.block_id)
    if block.version_id != run.version_id:
        raise HTTPException(status_code=400, detail="Block does not belong to this run's course version")

    # UNIQUE(run_id, block_id) — pre-check for clean error
    exists = db.execute(
        select(MiniProject).where(
            MiniProject.run_id == run_id,
            MiniProject.block_id == data.block_id,
        )
    ).scalar_one_or_none()
    if exists:
        raise HTTPException(status_code=409, detail="Mini-project already exists for this block")

    order = _order_violations(to_utc_aware(data.soft_deadline), to_utc_aware(data.hard_deadline),
                              to_utc_aware(data.resubmission_deadline), set(_DEADLINES))
    if order:
        _refuse_dates(order)

    if not lock_block_for_students(db, block.id):
        raise HTTPException(status_code=409, detail=MP_NEEDS_PUBLISHED)
    advisory.interleave_hook("mp_create_checked")
    assignment_html = render_with_run_assets(db, run_id, data.assignment_md)
    mp = MiniProject(
        run_id=run_id,
        block_id=data.block_id,
        assignment_md=data.assignment_md,
        assignment_html=assignment_html,
        soft_deadline=data.soft_deadline,
        hard_deadline=data.hard_deadline,
        resubmission_deadline=data.resubmission_deadline,
        is_published=False,
    )
    db.add(mp)
    db.flush()
    sync_run_asset_references(db, run_id, data.assignment_md, mp.id)
    db.commit()
    db.refresh(mp)
    return _serialize_mini_project(db, mp)


@router.get("/api/runs/{run_id}/mini-projects", response_model=list[MiniProjectResponse])
def list_mini_projects(
    run_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    run = get_or_404(db, Run, run_id)
    # D81 (user): all three deadlines are for the run's admins and teachers;
    # students read theirs from /api/courses/{slug}/mini-projects (one date).
    if not is_run_admin_or_teacher(db, user, run):
        raise HTTPException(status_code=403, detail="Not a teacher of this run")

    mps = db.execute(
        select(MiniProject).join(Block, Block.id == MiniProject.block_id)
        .where(MiniProject.run_id == run_id, Block.published_at.is_not(None))   # old data: hidden blocks
        .order_by(MiniProject.block_id)
    ).scalars().all()
    return [_serialize_mini_project(db, mp) for mp in mps]


@router.get("/api/mini-projects/{mp_id}", response_model=MiniProjectResponse)
def get_mini_project(
    mp_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    mp = get_or_404(db, MiniProject, mp_id)
    run = db.get(Run, mp.run_id)
    # D81 (user): admins and teachers only (all three deadlines).
    if not is_run_admin_or_teacher(db, user, run):
        raise HTTPException(status_code=403, detail="Not a teacher of this run")
    return _serialize_mini_project(db, mp)


_DEADLINES = ("soft_deadline", "hard_deadline", "resubmission_deadline")


def _refuse_dates(refused: list[tuple[str, str]]) -> NoReturn:
    """422 in the shape of a field error, so the dialog marks each deadline it names; one entry per field."""
    by_field: dict[str, list[str]] = {}
    for field, msg in refused:
        by_field.setdefault(field, []).append(msg)
    raise HTTPException(status_code=422, detail=[
        {"loc": ["body", field], "msg": "; ".join(msgs), "type": "value_error"} for field, msgs in by_field.items()])


def _date_violations(run: Run, mp: MiniProject, updates: dict, now: datetime) -> list[tuple[str, str]]:
    """Date rules for a save, applied only to deadlines the save changes (beta pass F3)."""
    stored = {f: to_utc_aware(getattr(mp, f)) for f in _DEADLINES}
    new = {f: to_utc_aware(updates[f]) if f in updates else stored[f] for f in _DEADLINES}
    changed = {f for f in _DEADLINES if f in updates and new[f] != stored[f]}
    soft, hard, resub = new["soft_deadline"], new["hard_deadline"], new["resubmission_deadline"]
    out: list[tuple[str, str]] = []
    # Published only: what publishing checked must stay true.
    if mp.is_published:
        if "hard_deadline" in changed and hard is None:
            out.append(("hard_deadline", "Hard deadline must be set"))
        if "resubmission_deadline" in changed and resub is None:
            out.append(("resubmission_deadline", "Resubmission deadline must be set"))
        if "hard_deadline" in changed and hard is not None and hard <= now:
            out.append(("hard_deadline", "Hard deadline must be in the future"))
        if "hard_deadline" in changed and hard is not None and hard.date() > run.end_date:
            out.append(("hard_deadline", f"Hard deadline must be before run end ({run.end_date.isoformat()})"))
        if "resubmission_deadline" in changed and resub is not None and resub.date() > run.end_date:
            out.append(("resubmission_deadline",
                        f"Resubmission deadline must be before run end ({run.end_date.isoformat()})"))
    return out + _order_violations(soft, hard, resub, changed)


def _order_violations(soft: datetime | None, hard: datetime | None, resub: datetime | None,
                      changed: set[str]) -> list[tuple[str, str]]:
    """The order the database's CHECK constraints enforce, for changed deadlines; marks the one changed."""
    out: list[tuple[str, str]] = []
    if changed & {"soft_deadline", "hard_deadline"} and soft and hard and soft > hard:
        field = "soft_deadline" if "soft_deadline" in changed else "hard_deadline"
        out.append((field, "Soft deadline must be before hard deadline"))
    if changed & {"hard_deadline", "resubmission_deadline"} and hard and resub and hard > resub:
        field = "hard_deadline" if "hard_deadline" in changed else "resubmission_deadline"
        out.append((field, "Hard deadline must be before resubmission deadline"))
    return out


@router.patch("/api/mini-projects/{mp_id}", response_model=MiniProjectResponse)
def patch_mini_project(
    mp_id: int,
    data: MiniProjectUpdate,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    mp = get_or_404(db, MiniProject, mp_id)
    run = get_or_404(db, Run, mp.run_id)
    require_run_admin_or_teacher(db, user, run)
    writable_run(db, user, run)

    # Invariant #5 (spec §5.5): serialize on MINIPROJECT(mp_id) and re-fetch the
    # WHOLE entity under the lock so the lock flag AND the extension-guard old-deadline
    # reads come from the fresh row — otherwise two PATCHes can lost-update a deadline
    # the other extended (Finding 4). 404 if a concurrent delete removed it.
    advisory.advisory_xact_lock(db, advisory.LOCK_NS_MINIPROJECT, mp_id)
    mp = db.get(MiniProject, mp_id, populate_existing=True)
    if mp is None:
        raise HTTPException(status_code=404, detail="MiniProject not found")
    # The run-end rule reads the run as it is now, not as before the lock.
    run = db.get(Run, mp.run_id, populate_existing=True)
    advisory.interleave_hook("mp_patch")

    locked = mp.first_submitted_at is not None
    updates = data.model_dump(exclude_unset=True)
    violations = []
    if locked:
        if "assignment_md" in updates:
            violations.append("assignment_md is locked")
        for field in ("soft_deadline", "hard_deadline", "resubmission_deadline"):
            if field in updates:
                old = to_utc_aware(getattr(mp, field))
                new = to_utc_aware(updates[field])
                # Allow NULL → non-NULL transition (only meaningful for soft_deadline)
                if old is not None and new is not None and new <= old:
                    violations.append(f"{field} can only be extended (new must be > old)")
                if old is not None and new is None:
                    violations.append(f"{field} cannot be set to NULL once locked")
    if violations:
        raise HTTPException(status_code=409, detail="; ".join(violations))
    refused = _date_violations(run, mp, updates, datetime.now(timezone.utc))
    if refused:
        _refuse_dates(refused)

    soft_changed = "soft_deadline" in updates and updates["soft_deadline"] != mp.soft_deadline
    for field, value in updates.items():
        setattr(mp, field, value)

    if "assignment_md" in updates:
        mp.assignment_html = render_with_run_assets(db, mp.run_id, updates["assignment_md"])
        sync_run_asset_references(db, mp.run_id, updates["assignment_md"], mp.id)

    if soft_changed:
        # Recompute is_late on existing submissions
        new_soft = updates["soft_deadline"]
        if new_soft is None:
            db.execute(
                Submission.__table__.update()
                .where(Submission.mini_project_id == mp.id)
                .values(is_late=False)
            )
        else:
            # D81 (user): a resubmission is never late (bound only by the
            # resubmission deadline), so it keeps is_late=False.
            db.execute(
                Submission.__table__.update()
                .where(Submission.mini_project_id == mp.id, Submission.is_resubmission.is_(False))
                .values(is_late=(Submission.submitted_at > new_soft))
            )

    db.commit()
    db.refresh(mp)
    return _serialize_mini_project(db, mp)


@router.delete("/api/mini-projects/{mp_id}", status_code=204)
def delete_mini_project(
    mp_id: int,
    force: bool = False,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    mp = get_or_404(db, MiniProject, mp_id)
    run = get_or_404(db, Run, mp.run_id)
    require_run_admin_or_teacher(db, user, run)
    writable_run(db, user, run)

    # Invariant #5 (spec §5.5): serialize on MINIPROJECT(mp_id) and re-fetch the
    # WHOLE entity under the lock so the lock flag is fresh — otherwise a first
    # submission committing in the read-then-act window lets a run-teacher delete a
    # now-locked mini-project without the course-admin force escalation. 404 if a
    # concurrent delete removed it.
    advisory.advisory_xact_lock(db, advisory.LOCK_NS_MINIPROJECT, mp_id)
    mp = db.get(MiniProject, mp_id, populate_existing=True)
    if mp is None:
        raise HTTPException(status_code=404, detail="MiniProject not found")

    is_locked = mp.first_submitted_at is not None
    advisory.interleave_hook("mp_delete")
    if is_locked and not force:
        raise HTTPException(status_code=409, detail="Mini-project is locked (has submissions); use ?force=true")
    if is_locked and force:
        # Main admin only for force delete
        version = db.get(CourseVersion, run.version_id)
        require_main_admin(db, user, version.course_id)

    # Pre-flight #1: collect file paths BEFORE deleting (paths come from sub.file_path / ev.feedback_file)
    submissions = db.execute(
        select(Submission).where(Submission.mini_project_id == mp_id)
    ).scalars().all()

    sub_file_paths: list[str] = []
    fb_file_paths: list[str] = []
    fb_group_ids: list[int] = []
    sub_group_ids = [s.group_id for s in submissions]   # read before the rows go
    for sub in submissions:
        sub_file_paths.append(
            os.path.join(submission_storage_dir(run.id, sub.group_id), os.path.basename(sub.file_path))
        )
        ev = db.execute(
            select(Evaluation).where(Evaluation.submission_id == sub.id)
        ).scalar_one_or_none()
        if ev and ev.feedback_file:
            fb_group_ids.append(sub.group_id)
            fb_file_paths.append(
                os.path.join(submission_storage_dir(run.id, sub.group_id), os.path.basename(ev.feedback_file))
            )

    # Pre-flight #1: DB cascade delete + commit FIRST
    sub_ids = [s.id for s in submissions]
    if sub_ids:
        db.execute(Evaluation.__table__.delete().where(Evaluation.submission_id.in_(sub_ids)))
    db.execute(Submission.__table__.delete().where(Submission.mini_project_id == mp_id))
    db.execute(RunAssetReference.__table__.delete().where(RunAssetReference.mini_project_id == mp_id))
    db.delete(mp)
    db.commit()

    # Pre-flight #1: best-effort file cleanup post-commit; a name another row still holds stays.
    kept = {g: stored_names(db, run.id, g) for g in set(sub_group_ids)}
    groups = sub_group_ids + fb_group_ids
    for gid, path in zip(groups, sub_file_paths + fb_file_paths):
        if os.path.basename(path) in kept[gid]:
            continue
        if os.path.isfile(path):
            try:
                os.remove(path)
            except OSError:
                pass


@router.post("/api/mini-projects/{mp_id}/publish", response_model=MiniProjectResponse)
def publish_mini_project(
    mp_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    mp = get_or_404(db, MiniProject, mp_id)
    run = get_or_404(db, Run, mp.run_id)
    require_run_admin_or_teacher(db, user, run)
    writable_run(db, user, run)

    # Serialize with saves, then check the dates and the run as they are now.
    advisory.advisory_xact_lock(db, advisory.LOCK_NS_MINIPROJECT, mp_id)
    mp = db.get(MiniProject, mp_id, populate_existing=True)
    if mp is None:
        raise HTTPException(status_code=404, detail="MiniProject not found")
    run = db.get(Run, mp.run_id, populate_existing=True)

    violations = []
    if not run.is_published:
        violations.append("Cannot publish mini-project on unpublished run")
    if mp.hard_deadline is None:
        violations.append("hard_deadline required at publish")
    if mp.resubmission_deadline is None:
        violations.append("resubmission_deadline required at publish")
    now = datetime.now(timezone.utc)
    hard_aware = to_utc_aware(mp.hard_deadline)
    soft_aware = to_utc_aware(mp.soft_deadline)
    resub_aware = to_utc_aware(mp.resubmission_deadline)
    if hard_aware is not None and hard_aware <= now:
        violations.append("hard_deadline must be in the future")
    if hard_aware is not None and hard_aware.date() > run.end_date:
        violations.append("hard_deadline must fall within run end_date")
    if resub_aware is not None and resub_aware.date() > run.end_date:
        violations.append("resubmission_deadline must fall within run end_date")
    if soft_aware is not None and hard_aware is not None and soft_aware > hard_aware:
        violations.append("soft_deadline must be <= hard_deadline")
    if hard_aware is not None and resub_aware is not None and hard_aware > resub_aware:
        violations.append("hard_deadline must be <= resubmission_deadline")

    if violations:
        raise HTTPException(status_code=409, detail="; ".join(violations))
    if not lock_block_for_students(db, mp.block_id):   # old data: a block no longer published
        raise HTTPException(status_code=409, detail=MP_NEEDS_PUBLISHED)

    mp_id = mp.id  # capture before reassignment for refactor-safety
    try:
        mp = db.execute(
            select(MiniProject)
            .where(MiniProject.id == mp_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        ).scalar_one()
    except NoResultFound:
        raise HTTPException(status_code=404, detail="MiniProject not found")

    was_published = mp.is_published
    mp.is_published = True

    if not was_published:
        roster = db.execute(
            select(RunStudent)
            .where(RunStudent.run_id == mp.run_id)
            .where(
                (RunStudent.group_id.is_(None)) |
                (~RunStudent.group_id.in_(
                    select(Group.id).where(Group.run_id == mp.run_id, Group.is_disabled.is_(True))))
            )
        ).scalars().all()

        for rs in roster:
            db.add(NotificationLogEntry(
                user_id=rs.user_id, kind="mini_project_published",
                payload={"run_id": mp.run_id, "mini_project_id": mp.id},
            ))

    db.commit()  # SINGLE commit for the publish flip + all notification inserts
    db.refresh(mp)
    return _serialize_mini_project(db, mp)
