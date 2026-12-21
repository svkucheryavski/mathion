import os
import tempfile

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from mathion.api import advisory
from mathion.api.lookups import get_or_404
from mathion.api.authz import is_run_admin_or_teacher
from mathion.api.current_run import require_version_enabled, run_under_shared_lock
from mathion.api.submission_files import (
    build_feedback_filename, free_name, place_new, stored_names, student_work_group, submission_storage_dir,
)
from mathion.assets import looks_like_pdf, validate_extension
from mathion.database import get_db
from mathion.dependencies import get_current_user
from mathion.models import Block, Evaluation, Group, MiniProject, Run, RunStudent, Submission
from mathion.models_auth import NotificationLogEntry, User
from mathion.schemas import EvaluationResponse, EvaluationUpdate
from mathion.site_settings import file_over_limit, load as load_site

router = APIRouter(tags=["evaluations"])

ALLOWED_RESULTS = {"rejected", "major_revision", "minor_revision", "accepted"}


def _serialize_evaluation(ev: Evaluation) -> dict:
    """Return evaluation response dict with derived `has_feedback_file`."""
    return {
        "id": ev.id,
        "submission_id": ev.submission_id,
        "evaluated_by": ev.evaluated_by,
        "evaluated_at": ev.evaluated_at,
        "result": ev.result,
        "score": ev.score,
        "feedback_text": ev.feedback_text,
        "has_feedback_file": ev.feedback_file is not None,
    }


def _check_writable(db: Session, user: User, run: Run, hidden: str) -> None:
    """Under the shared course lock: still the user's run, on an enabled version."""
    run = run_under_shared_lock(db, run)
    if not is_run_admin_or_teacher(db, user, run):
        raise HTTPException(status_code=404, detail=hidden)
    require_version_enabled(run)


@router.post("/api/submissions/{sid}/evaluation", status_code=201, response_model=EvaluationResponse)
def create_evaluation(
    sid: int,
    result: str = Form(...),
    score: int | None = Form(None),
    feedback_text: str | None = Form(None),
    file: UploadFile | None = File(None),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    if result not in ALLOWED_RESULTS:
        raise HTTPException(status_code=422, detail=f"Invalid result: {result}")
    if score is not None and not (0 <= score <= 100):
        raise HTTPException(status_code=422, detail="score must be 0-100")
    has_file = file is not None and bool(file.filename)
    if result != "accepted" and not has_file:
        raise HTTPException(status_code=422, detail="feedback_file required for this result")

    sub = get_or_404(db, Submission, sid)
    mp = get_or_404(db, MiniProject, sub.mini_project_id, detail="Submission not found")
    run = get_or_404(db, Run, mp.run_id, detail="Submission not found")
    if not is_run_admin_or_teacher(db, user, run):
        raise HTTPException(status_code=404, detail="Submission not found")

    feedback_filename: str | None = None
    feedback_abs: str | None = None
    feedback_abs_dir: str | None = None
    content: bytes | None = None
    if has_file:
        ext = validate_extension(file.filename)
        if ext is None:
            raise HTTPException(status_code=400, detail="File extension not allowed")
        if ext != "pdf":
            raise HTTPException(status_code=400, detail="feedback_file must be a PDF")
        site = load_site(db)
        content = file.file.read(site.max_file_bytes + 1)
        if len(content) == 0:
            raise HTTPException(status_code=400, detail="Empty feedback file")
        if len(content) > site.max_file_bytes:
            raise HTTPException(status_code=400, detail=file_over_limit(site))
        if not looks_like_pdf(content):
            raise HTTPException(status_code=400, detail="feedback_file is not a valid PDF (missing %PDF- header)")

    _check_writable(db, user, run, "Submission not found")
    advisory.advisory_xact_lock(db, advisory.LOCK_NS_MINIPROJECT, mp.id)
    if db.get(Submission, sid, populate_existing=True) is None:  # a mini-project force delete took it
        raise HTTPException(status_code=404, detail="Submission not found")
    if sub.is_resubmission:
        raise HTTPException(status_code=409, detail="Submission was auto-accepted; cannot manually evaluate")

    if has_file:
        block = db.get(Block, mp.block_id)
        group = db.get(Group, sub.group_id)
        # TODO(phase 9): if PATCH ever supports replacing feedback_file, the previous
        # file at this path becomes orphaned. Either rename with a version suffix or
        # delete-and-rewrite atomically.
        feedback_abs_dir = submission_storage_dir(run.id, sub.group_id)
        # A name an older feedback file holds stays its own (old block numbers can repeat).
        feedback_base = build_feedback_filename(block.order, group.name, sub.submission_number)
        taken = stored_names(db, run.id, sub.group_id)
        feedback_filename = free_name(feedback_abs_dir, feedback_base, taken)
        feedback_abs = os.path.join(feedback_abs_dir, feedback_filename)

    ev = Evaluation(
        submission_id=sid,
        evaluated_by=user.id,
        result=result,
        score=score,
        feedback_text=feedback_text,
        feedback_file=feedback_filename,
    )
    db.add(ev)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Already evaluated")

    if feedback_abs is not None:
        tmp_path: str | None = None
        try:
            os.makedirs(feedback_abs_dir, exist_ok=True)
            fd, tmp_path = tempfile.mkstemp(dir=feedback_abs_dir, prefix=".upload-", suffix=".tmp")
            with os.fdopen(fd, "wb") as f:
                f.write(content)
            for _ in range(3):                         # a name taken meanwhile: the next free one
                try:
                    place_new(tmp_path, os.path.join(feedback_abs_dir, feedback_filename))
                    tmp_path = None
                    break
                except FileExistsError:
                    taken.add(feedback_filename)
                    feedback_filename = ev.feedback_file = free_name(feedback_abs_dir, feedback_base, taken)
            else:
                raise FileExistsError(feedback_filename)
        except Exception:
            if tmp_path and os.path.exists(tmp_path):
                try:
                    os.remove(tmp_path)
                except OSError:
                    pass
            db.rollback()
            raise HTTPException(status_code=500, detail="Failed to write feedback file")

    member_ids = db.execute(
        select(RunStudent.user_id).where(
            RunStudent.run_id == run.id,
            RunStudent.group_id == sub.group_id,
        )
    ).scalars().all()
    for uid in member_ids:
        db.add(NotificationLogEntry(
            user_id=uid,
            kind="evaluation_received",
            payload={
                "run_id": run.id,
                "mini_project_id": mp.id,
                "submission_id": sub.id,
                "evaluation_id": ev.id,
                "result": result,
                "actor_id": user.id,
            },
        ))

    # Read before the commit: a force delete right after it cannot turn this into a 500.
    db.flush()
    db.refresh(ev)
    out = _serialize_evaluation(ev)
    db.commit()
    return out


@router.get("/api/submissions/{sid}/evaluation", response_model=EvaluationResponse)
def get_evaluation(
    sid: int,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    sub = get_or_404(db, Submission, sid)
    mp = db.get(MiniProject, sub.mini_project_id)
    run = get_or_404(db, Run, mp.run_id)
    if not is_run_admin_or_teacher(db, user, run):
        group = student_work_group(db, run, mp, user.id)
        if group is None or group.id != sub.group_id:
            raise HTTPException(status_code=404, detail="Submission not found")
    ev = db.execute(select(Evaluation).where(Evaluation.submission_id == sid)).scalar_one_or_none()
    if ev is None:
        raise HTTPException(status_code=404, detail="Evaluation not found")
    return _serialize_evaluation(ev)


@router.patch("/api/evaluations/{eid}", response_model=EvaluationResponse)
def patch_evaluation(
    eid: int,
    data: EvaluationUpdate,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    ev = get_or_404(db, Evaluation, eid)
    sub = get_or_404(db, Submission, ev.submission_id, detail="Evaluation not found")
    mp = get_or_404(db, MiniProject, sub.mini_project_id, detail="Evaluation not found")
    run = get_or_404(db, Run, mp.run_id, detail="Evaluation not found")
    if not is_run_admin_or_teacher(db, user, run):
        raise HTTPException(status_code=404, detail="Evaluation not found")
    _check_writable(db, user, run, "Evaluation not found")
    advisory.advisory_xact_lock(db, advisory.LOCK_NS_MINIPROJECT, mp.id)
    ev = db.get(Evaluation, eid, populate_existing=True)
    if ev is None:  # a mini-project force delete took it
        raise HTTPException(status_code=404, detail="Evaluation not found")

    updates = data.model_dump(exclude_unset=True)
    new_result = updates.get("result", ev.result)
    new_feedback_file = ev.feedback_file  # PATCH cannot modify feedback_file
    if new_result != "accepted" and new_feedback_file is None:
        raise HTTPException(
            status_code=422,
            detail="Cannot transition to non-accepted result via PATCH; PATCH cannot attach feedback_file (create a new evaluation instead)",
        )
    for field, value in updates.items():
        setattr(ev, field, value)
    # Read before the commit: a force delete right after it cannot turn this into a 500.
    db.flush()
    db.refresh(ev)
    out = _serialize_evaluation(ev)
    db.commit()
    return out


@router.get("/api/evaluations/{eid}/feedback-file")
def get_feedback_file(
    eid: int,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    ev = get_or_404(db, Evaluation, eid)
    sub = db.get(Submission, ev.submission_id)
    mp = db.get(MiniProject, sub.mini_project_id)
    run = get_or_404(db, Run, mp.run_id)
    if not is_run_admin_or_teacher(db, user, run):
        group = student_work_group(db, run, mp, user.id)
        if group is None or group.id != sub.group_id:
            raise HTTPException(status_code=404, detail="Evaluation not found")
    if ev.feedback_file is None:
        raise HTTPException(status_code=404, detail="No feedback file")
    abs_dir = submission_storage_dir(run.id, sub.group_id)
    abs_path = os.path.join(abs_dir, os.path.basename(ev.feedback_file))
    real_dir = os.path.realpath(abs_dir)
    real_path = os.path.realpath(abs_path)
    if os.path.commonpath([real_dir, real_path]) != real_dir:
        raise HTTPException(status_code=404, detail="File not found")
    if not os.path.isfile(abs_path):
        raise HTTPException(status_code=404, detail="File missing")
    return FileResponse(abs_path, media_type="application/pdf",
                        filename=os.path.basename(ev.feedback_file))
