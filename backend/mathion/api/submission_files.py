import os
from collections.abc import Collection

from sqlalchemy import select
from sqlalchemy.orm import Session

from mathion.assets import sanitize_filename
from mathion.config import settings


def has_submissions(db: Session, run) -> bool:
    """Return True if any Submission row exists for any mini-project on this run.

    Used by:
    - `runs.py:patch_run` — to block lowering `end_date` past `now()` while submissions exist
    - `runs.py:delete_run` — to block deletion when submissions exist (force bypasses this; a published run is never deleted)
    """
    from sqlalchemy import exists
    from mathion.models import MiniProject, Submission

    return db.scalar(
        select(exists().where(
            Submission.mini_project_id == MiniProject.id,
            MiniProject.run_id == run.id,
        ))
    ) or False


def build_submission_filename(block_order: int, group_name: str, submission_number: int) -> str:
    """Build sanitized filename for a submission PDF.

    Pattern: 'block {N} - group {G} - submission {S}.pdf' passed through
    Phase 6's sanitize_filename. Group names like '3-12a' pass through unchanged;
    'Group #1!' becomes 'group-1'.
    """
    raw = f"block {block_order} - group {group_name} - submission {submission_number}.pdf"
    return sanitize_filename(raw)


def build_feedback_filename(block_order: int, group_name: str, submission_number: int) -> str:
    """Build sanitized filename for a feedback PDF (parallel to submission)."""
    raw = f"block {block_order} - group {group_name} - submission {submission_number} - feedback.pdf"
    return sanitize_filename(raw)


def stored_names(db: Session, run_id: int, group_id: int) -> set[str]:
    """File names the group's submission and feedback rows on this run hold."""
    from mathion.models import Evaluation, MiniProject, Submission

    subs = (select(Submission.id).join(MiniProject, MiniProject.id == Submission.mini_project_id)
            .where(MiniProject.run_id == run_id, Submission.group_id == group_id))
    names = set(db.scalars(select(Submission.file_path).where(Submission.id.in_(subs))))
    names |= set(db.scalars(select(Evaluation.feedback_file).where(
        Evaluation.submission_id.in_(subs), Evaluation.feedback_file.is_not(None))))
    return {os.path.basename(n) for n in names}


def free_name(folder: str, filename: str, taken: Collection[str] = ()) -> str:
    """`filename`, or `name-2.pdf`, `name-3.pdf`, … when a file or a row (`taken`) already has that name."""
    stem, ext = os.path.splitext(filename)
    name, n = filename, 1
    while name in taken or os.path.lexists(os.path.join(folder, name)):
        n += 1
        name = f"{stem}-{n}{ext}"
    return name


def place_new(tmp_path: str, path: str) -> None:
    """Move a written temp file to `path`, never over an existing file (FileExistsError)."""
    try:
        os.link(tmp_path, path)                        # fails when the name is taken
    except FileExistsError:
        raise
    except OSError:                                    # no hard links here: reserve the name, then move
        os.close(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY))
        try:
            os.replace(tmp_path, path)
        except OSError:
            try:
                os.remove(path)
            except OSError:
                pass
            raise
        return
    try:
        os.remove(tmp_path)
    except OSError:
        pass                                           # the file is in place; a stray temp is harmless


def submission_storage_dir(run_id: int, group_id: int) -> str:
    """Filesystem directory for a group's submissions on a run.

    Layout: <asset_path>/runs/{run_id}/submissions/{group_id}/. Lives under
    the per-run tree so run force-delete (Task 11) wipes a single subtree.
    """
    return os.path.join(settings.asset_path, "runs", str(run_id), "submissions", str(group_id))


def run_asset_storage_dir(run_id: int) -> str:
    """Filesystem directory for run-scoped asset files.

    Layout: <asset_path>/runs/{run_id}/assets/. Lives under the per-run tree
    alongside submissions so run force-delete wipes a single subtree.
    """
    return os.path.join(settings.asset_path, "runs", str(run_id), "assets")


def mini_project_visible_to_student(run, mini_project) -> bool:
    """Return True iff a non-admin/non-teacher student should see this mini-project.

    Visibility = run.is_published AND mini_project.is_published.
    """
    return run.is_published and mini_project.is_published


def student_work_group(db: Session, run, mini_project, user_id: int):
    """The student's own group if they may see its work here, else None: the one check for hand-ins and evaluations."""
    from mathion.models import Block, CourseVersion

    if not mini_project_visible_to_student(run, mini_project):
        return None
    if db.get(CourseVersion, run.version_id).is_disabled or db.get(Block, mini_project.block_id).published_at is None:
        return None
    return get_submitter_group(db, run.id, user_id)


def get_submitter_group(db: Session, run_id: int, user_id: int):
    """Return the (single) group on this run for the user, or None."""
    from mathion.models import Group, RunStudent

    rs = db.execute(
        select(RunStudent).where(
            RunStudent.run_id == run_id,
            RunStudent.user_id == user_id,
        )
    ).scalar_one_or_none()
    if rs is None or rs.group_id is None:
        return None
    return db.get(Group, rs.group_id)
