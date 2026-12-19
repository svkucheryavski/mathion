"""Who may see whose photo: exactly where the app shows that person's name (spec §5)."""
from __future__ import annotations

from sqlalchemy import exists, select
from sqlalchemy.orm import Session

from mathion.models import (
    ROLE_MAIN, Block, CourseAdmin, CourseVersion, Evaluation, Group, MiniProject, Run, RunStudent, RunTeacher,
    Submission,
)
from mathion.models_auth import User
from mathion.student_runs import current_run_ids, has_name, open_block


def may_see_photo(db: Session, viewer: User, person_id: int) -> bool:
    """Call inside one snapshot (begin_snapshot), so a roster change cannot mix two states."""
    if viewer.id == person_id:
        return True
    return _as_staff(db, viewer, person_id) or _as_student(db, viewer, person_id)


def begin_snapshot(db: Session) -> None:
    """Ends the auth reads and starts a REPEATABLE READ transaction for the check and the photo read."""
    db.commit()
    db.connection(execution_options={"isolation_level": "REPEATABLE READ"})


def _any(db: Session, *queries) -> bool:
    return any(db.scalar(select(exists(q))) for q in queries)


def _staff_runs(viewer: User):
    """Runs whose teacher views the viewer opens: superuser, main admin of the course, or a teacher of the run."""
    if viewer.is_superuser:
        return select(Run.id)
    main_versions = (select(CourseVersion.id)
                     .join(CourseAdmin, CourseAdmin.course_id == CourseVersion.course_id)
                     .where(CourseAdmin.user_id == viewer.id, CourseAdmin.role == ROLE_MAIN))
    taught = select(RunTeacher.run_id).where(RunTeacher.user_id == viewer.id)
    return select(Run.id).where(Run.version_id.in_(main_versions) | Run.id.in_(taught))


def _as_staff(db: Session, viewer: User, person_id: int) -> bool:
    """Clause 2: a student or teacher of a staff run, or named on its listed work."""
    runs = _staff_runs(viewer)
    listed = (select(Submission.id)
              .join(MiniProject, MiniProject.id == Submission.mini_project_id)
              .join(Block, Block.id == MiniProject.block_id)
              .join(Group, Group.id == Submission.group_id)
              .where(MiniProject.run_id.in_(runs), Group.run_id == MiniProject.run_id,
                     Block.published_at.is_not(None)))
    return _any(
        db,
        select(RunStudent.id).where(RunStudent.run_id.in_(runs), RunStudent.user_id == person_id),
        select(RunTeacher.id).where(RunTeacher.run_id.in_(runs), RunTeacher.user_id == person_id),
        listed.where(Submission.submitted_by == person_id),
        select(Evaluation.id).where(Evaluation.submission_id.in_(listed), Evaluation.evaluated_by == person_id),
    )


def _as_student(db: Session, viewer: User, person_id: int) -> bool:
    """Clauses 3 and 4, on each course's current run."""
    runs = list(current_run_ids(db, viewer.id).values())
    if not runs:
        return False
    # The Teachers card's own name test, in Python, so both agree on every name.
    teacher_names = db.scalars(select(User.full_name)
                               .join(RunTeacher, RunTeacher.user_id == User.id)
                               .where(RunTeacher.run_id.in_(runs), RunTeacher.user_id == person_id,
                                      User.is_disabled == False))  # noqa: E712 — SQL boolean comparison
    if any(has_name(name) for name in teacher_names):
        return True
    groups = db.execute(select(RunStudent.run_id, RunStudent.group_id).where(
        RunStudent.run_id.in_(runs), RunStudent.user_id == viewer.id, RunStudent.group_id.is_not(None))).all()
    return any(_in_group_work(db, run_id, group_id, person_id) for run_id, group_id in groups)


def _in_group_work(db: Session, run_id: int, group_id: int, person_id: int) -> bool:
    """Clause 4: a member of the group while one mini-project is open, or named on the group's visible work."""
    visible = (select(MiniProject.id)
               .join(Run, Run.id == MiniProject.run_id)
               .join(Block, Block.id == MiniProject.block_id)
               .where(MiniProject.run_id == run_id,
                      MiniProject.is_published == True,  # noqa: E712
                      Run.is_published == True,  # noqa: E712
                      open_block(Run.version_id)))
    work = select(Submission.id).where(Submission.group_id == group_id, Submission.mini_project_id.in_(visible))
    member = select(RunStudent.id).where(RunStudent.run_id == run_id, RunStudent.group_id == group_id,
                                         RunStudent.user_id == person_id)
    if _any(db, member) and _any(db, visible):
        return True
    return _any(
        db,
        work.where(Submission.submitted_by == person_id),
        select(Evaluation.id).where(Evaluation.submission_id.in_(work), Evaluation.evaluated_by == person_id),
    )
