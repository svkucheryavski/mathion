"""Student-facing mini-project discovery + detail endpoints.

Router is included in `mathion.main`. Exposes:
- GET /api/courses/{slug}/mini-projects (B2 list)
- GET /api/courses/{slug}/blocks/{block_slug}/mini-project (B3 detail)
- GET /api/courses/{slug}/my-teachers (D80: the run's teacher names)
"""

from __future__ import annotations

import os
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from mathion.api.text_utils import to_utc_aware
from mathion.api.submission_files import get_submitter_group, mini_project_visible_to_student
from mathion.database import begin_snapshot, get_db
from mathion.dependencies import get_current_user
from mathion.models import (
    Block,
    Course,
    Evaluation,
    Group,
    MiniProject,
    Run,
    RunStudent,
    RunTeacher,
    Submission,
)
from mathion.models_auth import User
from mathion.profile_photos import photo_address
from mathion.student_runs import current_run_ids, has_name, is_enrolled, open_block, past_runs
from mathion.schemas import (
    StudentGroupMember,
    StudentGroupSummary,
    StudentMiniProjectDetail,
    StudentMiniProjectListItem,
    StudentRunTeacher,
    StudentSubmissionHistoryEntry,
    StudentSubmissionHistoryEvaluation,
)

router = APIRouter(tags=["student-mini-projects"])


def _resolve_student_run(db: Session, user: User, course_slug: str, past_run: int | None = None) -> Run:
    """Resolve the student's active Run for this course slug, or the past run the page names (404 if it is none).

    - 404 if course slug doesn't exist OR user has no active
      StudentEnrollment on any non-disabled version of this course.
    - 403 if the run stored with the active StudentEnrollment is missing,
      unpublished or on a disabled version.

    D2: requires `StudentEnrollment.is_active == True` (intentional
    divergence from `/my-version`, which lacks this filter — inactive
    enrollments must NOT see mini-projects).

    The run is the current one stored with the enrolment.
    """
    course = db.execute(
        select(Course).where(Course.slug == course_slug)
    ).scalar_one_or_none()
    if course is None:
        raise HTTPException(status_code=404, detail="Course not found")
    if past_run is not None:
        for run in past_runs(db, user.id, course.id):
            if run.id == past_run:
                return run
        raise HTTPException(status_code=404, detail="Not found")
    if not is_enrolled(db, user.id, course.id):
        raise HTTPException(status_code=404, detail="Not enrolled in this course")
    run_id = current_run_ids(db, user.id, course.id).get(course.id)
    run = db.get(Run, run_id) if run_id is not None else None   # None also when deleted just now
    if run is None:
        raise HTTPException(
            status_code=403, detail="No active run for this course"
        )
    return run


def _derive_latest_status(db: Session, mp: MiniProject, group) -> str:
    """Per spec §3.1 derivation rules.

    - No group on the run → 'pending_group_assignment'.
    - No Submission rows for (mp, group) → 'not_submitted'.
    - Latest Submission has no Evaluation → 'awaiting_evaluation'.
    - Otherwise the Evaluation.result value verbatim:
      'rejected' | 'major_revision' | 'minor_revision' | 'accepted'.

    Used by the B2 list endpoint, which loads many MPs in a loop and does
    NOT precompute submissions/evaluations per MP. The B3 detail endpoint
    uses `_derive_latest_status_from_snapshot` instead so its
    `latest_status` cannot disagree with `submission_history` (a teacher
    evaluating mid-request would otherwise produce a self-contradictory
    response).
    """
    if group is None:
        return "pending_group_assignment"
    latest_sub = db.execute(
        select(Submission)
        .where(
            Submission.mini_project_id == mp.id,
            Submission.group_id == group.id,
        )
        .order_by(Submission.submission_number.desc())
        .limit(1)
    ).scalar_one_or_none()
    if latest_sub is None:
        return "not_submitted"
    eval_row = db.execute(
        select(Evaluation).where(Evaluation.submission_id == latest_sub.id)
    ).scalar_one_or_none()
    if eval_row is None:
        return "awaiting_evaluation"
    return eval_row.result


def _derive_latest_status_from_snapshot(
    group: Group | None,
    submissions: list[Submission],
    evaluations_by_sub_id: dict[int, Evaluation],
) -> str:
    """Snapshot-based variant of `_derive_latest_status` used by the B3
    detail endpoint.

    Derives `latest_status` from the ALREADY-LOADED `submissions` list and
    `evaluations_by_sub_id` map rather than re-querying. Pins
    `latest_status` and `submission_history` to a single read-consistency
    boundary — so a teacher evaluating between the history-batch query
    and the status derivation can no longer produce a self-contradictory
    response (e.g. `latest_status='accepted'` while
    `submission_history[0].evaluation` is null).

    `submissions` MUST be ordered DESC by submission_number (caller's
    contract); `submissions[0]` is treated as the latest.
    """
    if group is None:
        return "pending_group_assignment"
    if not submissions:
        return "not_submitted"
    latest = submissions[0]
    eval_row = evaluations_by_sub_id.get(latest.id)
    if eval_row is None:
        return "awaiting_evaluation"
    return eval_row.result


def _student_deadline(
    mp: MiniProject, latest_status: str, now: datetime | None = None,
) -> tuple[datetime | None, str | None, bool]:
    """D81 (user): the ONE deadline a student sees, as (deadline, kind, open).

    The hard deadline is a hidden grace window: "they should not know the
    submission will be accepted between soft and hard, otherwise nobody will
    respect soft deadlines". Mirrors the submit gate (api/submissions.py):
    - a revision is bound only by the resubmission deadline: it is the one
      shown, and submitting stays open until it; none set = no deadline;
    - otherwise the soft deadline is shown, or the hard one when no soft one is
      set; submitting stays open until the hard deadline, or always with none.
    A window closing at this very moment is still open (the gate refuses only
    strictly after). With no deadline the window has no end: open is True.
    Accepted work has no deadline: nothing is due (user, D81 review r1; a
    resubmission is accepted when it is sent).
    """
    if latest_status == "accepted":
        return None, None, True
    if now is None:
        now = datetime.now(timezone.utc)

    def not_past(dt: datetime) -> bool:
        return not now > to_utc_aware(dt)

    if latest_status in ("major_revision", "minor_revision"):
        resub = mp.resubmission_deadline
        if resub is None:
            return None, None, True
        return resub, "resubmit", not_past(resub)
    shown = mp.soft_deadline if mp.soft_deadline is not None else mp.hard_deadline
    if shown is None:
        return None, None, True
    return shown, "due", mp.hard_deadline is None or not_past(mp.hard_deadline)


NO_DEADLINE = (None, None, False)      # a past run: nothing is due and nothing can be handed in


def _serialize_list_item(
    db: Session, mp: MiniProject, group, is_past: bool
) -> StudentMiniProjectListItem:
    status = _derive_latest_status(db, mp, group)
    deadline, kind, is_open = NO_DEADLINE if is_past else _student_deadline(mp, status)
    return StudentMiniProjectListItem(
        mp_id=mp.id,
        block_id=mp.block.id,
        block_slug=mp.block.slug,
        block_order=mp.block.order,
        block_title=mp.block.title,
        deadline=deadline,
        deadline_kind=kind,
        deadline_open=is_open,
        latest_status=status,
    )


@router.get(
    "/api/courses/{slug}/mini-projects",
    response_model=list[StudentMiniProjectListItem],
)
def list_student_mini_projects(
    slug: str,
    past_run: int | None = None,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> list[StudentMiniProjectListItem]:
    """Per spec §3.1: list one row per published MP for the student's active
    run on this course, sorted by `Block.order` ASC, each with a derived
    `latest_status` from the 7-value enum.

    Errors mirror `_resolve_student_run`: 401 (no session, via dependency),
    404 (course slug missing or no active enrollment), 403 (the stored current
    run is missing, unpublished or on a disabled version).
    """
    run = _resolve_student_run(db, user, slug, past_run)
    group = get_submitter_group(db, run.id, user.id)

    mps = db.execute(
        select(MiniProject)
        .options(joinedload(MiniProject.block))
        .join(Block, Block.id == MiniProject.block_id)
        .where(
            MiniProject.run_id == run.id,
            MiniProject.is_published == True,  # noqa: E712 — SQL boolean comparison
            Block.published_at.is_not(None),
        )
        .order_by(Block.order.asc(), Block.id.asc())
    ).scalars().all()

    return [_serialize_list_item(db, mp, group, past_run is not None) for mp in mps]


@router.get(
    "/api/courses/{slug}/my-teachers",
    response_model=list[StudentRunTeacher],
)
def list_my_teachers(
    slug: str,
    past_run: int | None = None,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> list[StudentRunTeacher]:
    """D80: the teachers of the student's own run (id, name, photo address),
    sorted by name (case-insensitive), for the course page's Teachers card.

    Never the email -- a teacher's email is their PIN sign-in name, so it never
    leaves the server, not even as `_display_name`'s local-part fallback:
    a teacher without a name is skipped, as is a disabled one.

    Errors mirror `_resolve_student_run` (as the list endpoint above).
    """
    run = _resolve_student_run(db, user, slug, past_run)
    teachers = db.execute(
        select(User)
        .join(RunTeacher, RunTeacher.user_id == User.id)
        .where(
            RunTeacher.run_id == run.id,
            User.is_disabled == False,  # noqa: E712 — SQL boolean comparison
        )
    ).scalars().all()
    named = sorted((t for t in teachers if has_name(t.full_name)), key=lambda t: t.full_name.strip().casefold())
    return [StudentRunTeacher(user_id=t.id, full_name=t.full_name.strip(), photo=photo_address(t)) for t in named]


# ============================================================================
# Task B3: detail endpoint
# ============================================================================


def _display_name(user: User) -> str:
    """Return a user-facing display name.

    Falls back to the email LOCAL part (chars before '@') when full_name is
    None / blank. The detail endpoint pre-composes every `*_full_name`
    field via this helper so the response model never contains nulls in
    those slots (and `@computed_field` isn't an option — the source
    `User` row isn't on the response model).
    """
    name = (user.full_name or "").strip()
    if name:
        return name
    return user.email.split("@", 1)[0]


def _resolve_block(db: Session, run: Run, block_slug: str) -> Block:
    """Resolve `block_slug` against the run's version_id (IDOR-safe).

    Per spec §4.2: the lookup is scoped to `run.version_id` so a block
    slug that exists on a DIFFERENT version of the same course (or any
    other version) cannot be reached. Mismatch → 404.
    """
    block = db.execute(
        select(Block).where(
            open_block(run.version_id),                # an unpublished block answers as a made-up slug
            Block.slug == block_slug,
        )
    ).scalar_one_or_none()
    if block is None:
        raise HTTPException(status_code=404, detail="Block not found")
    return block


def _compute_can_submit(
    *,
    run: Run,
    mp: MiniProject,
    group: Group | None,
    latest_result: str | None,
    has_any_submission: bool,
    now: datetime | None = None,
) -> tuple[bool, str | None]:
    """7-step `can_submit` ladder per spec §3.2.

    Mirrors POST /submissions enforcement at
    `backend/mathion/api/submissions.py:53-104` exactly; ORDER MATTERS.
    Each step short-circuits with the matching reason code.

    `now` is injected for testability; defaults to UTC-aware `datetime.now`.
    """
    if now is None:
        now = datetime.now(timezone.utc)

    # 1. visibility (run.is_published AND mp.is_published)
    if not mini_project_visible_to_student(run, mp):
        return False, "mp_not_visible"
    # 2. group required
    if group is None:
        return False, "pending_group_assignment"
    # 3. group not disabled
    if group.is_disabled:
        return False, "group_disabled"
    # 4. already accepted is terminal
    if latest_result == "accepted":
        return False, "already_accepted"
    # 5. pending evaluation: a prior submission exists but no eval yet
    if latest_result is None and has_any_submission:
        return False, "awaiting_evaluation"
    # 6. initial-submission path (no prior eval OR last eval=rejected)
    if latest_result in (None, "rejected"):
        hard_aware = to_utc_aware(mp.hard_deadline)
        if hard_aware is not None and now > hard_aware:
            return False, "deadline_passed"  # D81: the reason names no hidden deadline
        return True, None
    # 7. resubmission path (last eval = major/minor revision)
    if latest_result in ("major_revision", "minor_revision"):
        resub_aware = to_utc_aware(mp.resubmission_deadline)
        if resub_aware is not None and now > resub_aware:
            return False, "resubmission_deadline_passed"
        return True, None
    # Defensive fallback: unexpected result string.
    return False, "mp_not_visible"


def _serialize_member(db: Session, rs: RunStudent, me_id: int) -> StudentGroupMember:
    user = db.get(User, rs.user_id)
    return StudentGroupMember(
        user_id=user.id,
        full_name=_display_name(user),
        is_me=(user.id == me_id),
        photo=photo_address(user),
    )


def _serialize_group(
    db: Session,
    group: Group,
    members: list[RunStudent],
    me_id: int,
) -> StudentGroupSummary:
    """Build the group summary from an already-loaded `members` list.

    Members are loaded at step 5 of the §3.2 8-step read ordering
    (alongside submissions + evaluations) so the whole grouped-state
    snapshot lands inside a single read-consistency window before
    can_submit / latest_status derivation.
    """
    return StudentGroupSummary(
        id=group.id,
        name=group.name,
        is_disabled=group.is_disabled,
        members=[_serialize_member(db, rs, me_id) for rs in members],
    )


def _serialize_history_entry(
    db: Session,
    sub: Submission,
    ev: Evaluation | None,
    me_id: int,
) -> StudentSubmissionHistoryEntry:
    submitter = db.get(User, sub.submitted_by)
    eval_payload: StudentSubmissionHistoryEvaluation | None = None
    if ev is not None:
        evaluator = db.get(User, ev.evaluated_by)
        eval_payload = StudentSubmissionHistoryEvaluation(
            eval_id=ev.id,
            result=ev.result,
            score=ev.score,
            feedback_text=ev.feedback_text,
            has_feedback_file=ev.feedback_file is not None,
            evaluated_by_full_name=_display_name(evaluator),
            evaluated_by_photo=photo_address(evaluator),
            evaluated_at=ev.evaluated_at,
        )
    return StudentSubmissionHistoryEntry(
        submission_id=sub.id,
        submission_number=sub.submission_number,
        filename=os.path.basename(sub.file_path),
        submitted_by_full_name=_display_name(submitter),
        submitted_by_photo=photo_address(submitter),
        submitter_is_me=(sub.submitted_by == me_id),
        submitted_at=sub.submitted_at,
        file_size=sub.file_size,
        is_late=sub.is_late,
        is_resubmission=sub.is_resubmission,
        evaluation=eval_payload,
    )


@router.get(
    "/api/courses/{slug}/blocks/{block_slug}/mini-project",
    response_model=StudentMiniProjectDetail,
)
def get_student_mini_project_detail(
    slug: str,
    block_slug: str,
    past_run: int | None = None,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> StudentMiniProjectDetail:
    """Per spec §3.2: detail endpoint synthesizes the MP assignment, group
    context (with `is_disabled` UI cue), submission history (DESC by
    submission_number), `latest_status`, and `can_submit` + reason code in
    one round-trip.

    Read ordering (spec §3.2 step list) avoids partial-update races:
    1. Resolve run (§4.1).
    2. Resolve block (§4.2, version-scoped to prevent IDOR).
    3. Load MP for (run, block); 404 if missing or not visible.
    4. Resolve student's group (may be None).
    5. If group: load members, submissions DESC, evaluations — together,
       so the grouped-state snapshot lands inside one read-consistency
       window before derivation.
    6. Compute can_submit per ladder.
    7. Derive `latest_status` from the SAME snapshot (via
       `_derive_latest_status_from_snapshot`) so it can't disagree with
       `submission_history` if a teacher evaluates mid-request.
    8. Return.

    Errors: 401 (no session, via dependency), 403 (no active run, via
    resolver), 404 (course/block/MP missing or unpublished).
    """
    # One snapshot: a roster change while the page loads cannot mix two groups.
    user_id = user.id
    begin_snapshot(db)
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=401, detail="Invalid or expired session")
    run = _resolve_student_run(db, user, slug, past_run)
    block = _resolve_block(db, run, block_slug)

    mp = db.execute(
        select(MiniProject).where(
            MiniProject.run_id == run.id,
            MiniProject.block_id == block.id,
        )
    ).scalar_one_or_none()
    if mp is None or not mini_project_visible_to_student(run, mp):
        raise HTTPException(status_code=404, detail="Mini-project not found")

    group = get_submitter_group(db, run.id, user.id)

    # Step 5: load members + submissions DESC + evaluations TOGETHER, before
    # any derivation, so the whole grouped-state snapshot is taken inside
    # one read-consistency window. Members go in the same step (even
    # though they don't affect the can_submit ladder) to match spec §3.2.
    members: list[RunStudent] = []
    submissions: list[Submission] = []
    eval_by_sub: dict[int, Evaluation] = {}
    if group is not None:
        members = db.execute(
            select(RunStudent).where(
                RunStudent.run_id == run.id,
                RunStudent.group_id == group.id,
            )
        ).scalars().all()
        submissions = db.execute(
            select(Submission)
            .where(
                Submission.mini_project_id == mp.id,
                Submission.group_id == group.id,
            )
            .order_by(Submission.submission_number.desc())
        ).scalars().all()
        if submissions:
            sub_ids = [s.id for s in submissions]
            evals = db.execute(
                select(Evaluation).where(Evaluation.submission_id.in_(sub_ids))
            ).scalars().all()
            eval_by_sub = {ev.submission_id: ev for ev in evals}

    # `latest_result` drives the can_submit ladder. `submissions` is DESC,
    # so submissions[0] is the newest. `has_any_submission` is needed to
    # distinguish "no prior submission" from "submission pending eval"
    # in ladder step 5.
    latest_result: str | None = None
    has_any_submission = bool(submissions)
    if has_any_submission:
        latest_ev = eval_by_sub.get(submissions[0].id)
        if latest_ev is not None:
            latest_result = latest_ev.result

    can_submit, reason = _compute_can_submit(
        run=run, mp=mp, group=group,
        latest_result=latest_result,
        has_any_submission=has_any_submission,
    ) if past_run is None else (False, None)
    # Snapshot-based status derivation: reuse the already-loaded
    # `submissions` + `eval_by_sub` so latest_status cannot disagree with
    # submission_history within the same response.
    latest_status = _derive_latest_status_from_snapshot(
        group, submissions, eval_by_sub,
    )

    deadline, kind, is_open = _student_deadline(mp, latest_status) if past_run is None else NO_DEADLINE

    group_summary: StudentGroupSummary | None = None
    if group is not None:
        group_summary = _serialize_group(db, group, members, user.id)

    history = [
        _serialize_history_entry(db, sub, eval_by_sub.get(sub.id), user.id)
        for sub in submissions
    ]

    return StudentMiniProjectDetail(
        mp_id=mp.id,
        run_id=run.id,
        block_id=block.id,
        block_slug=block.slug,
        block_title=block.title,
        assignment_html=mp.assignment_html,
        deadline=deadline,
        deadline_kind=kind,
        deadline_open=is_open,
        group=group_summary,
        submission_history=history,
        latest_status=latest_status,
        can_submit=can_submit,
        can_submit_reason_if_not=reason,
    )
