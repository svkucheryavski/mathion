"""Deadline reminders to students and the summary to teachers: who is due one, and what it says.

Once an hour the email sender asks `queue_if_due` to add the emails that are due to the notification log;
`still_due` asks again just before each is sent. Each row names its mini-project and the deadline it is about.
"""
from __future__ import annotations

import logging
from datetime import datetime, timedelta
from typing import NamedTuple

from sqlalchemy import Integer, and_, any_, bindparam, func, or_, select
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import aliased

from mathion.config import settings
from mathion.database import SessionLocal
from mathion.models import (
    Block, CourseVersion, Evaluation, Group, MiniProject, Run, RunStudent, RunTeacher, Submission,
)
from mathion.models_auth import NotificationLogEntry, StudentEnrollment, User
from mathion.site_settings import load as load_site
from mathion.student_runs import open_block

logger = logging.getLogger("mathion.notifications")

MINI_PROJECT_DUE = "mini_project_due"
MINI_PROJECT_REVISION_DUE = "mini_project_revision_due"
MINI_PROJECT_SUMMARY = "mini_project_summary"
KINDS = (MINI_PROJECT_DUE, MINI_PROJECT_REVISION_DUE, MINI_PROJECT_SUMMARY)

EVERY = timedelta(hours=1)
# Each email goes from the first to the second, counted from its deadline.
SEND = {
    MINI_PROJECT_DUE: (timedelta(days=-3), timedelta(hours=-6)),
    MINI_PROJECT_REVISION_DUE: (timedelta(days=-2), timedelta(hours=-6)),
    MINI_PROJECT_SUMMARY: (timedelta(minutes=10), timedelta(days=1)),
}
# The emails that also name the date, each with the reminder about the same report.
NEW_MINI_PROJECT = "mini_project_published"
NEW_EVALUATION = "evaluation_received"
_ALSO_NAMES_IT = {MINI_PROJECT_DUE: NEW_MINI_PROJECT, MINI_PROJECT_REVISION_DUE: NEW_EVALUATION}

# What a student sees: the soft deadline, or the hard one when no soft one is set.
_FIRST = func.coalesce(MiniProject.soft_deadline, MiniProject.hard_deadline)
_DEADLINE = {
    MINI_PROJECT_DUE: _FIRST,
    MINI_PROJECT_REVISION_DUE: MiniProject.resubmission_deadline,
    MINI_PROJECT_SUMMARY: _FIRST,
}
_NO_REPORT = Submission.id.is_(None)
_TO_HAND_IN = or_(_NO_REPORT, Evaluation.result == "rejected")
_TO_REVISE = Evaluation.result.in_(("minor_revision", "major_revision"))


class Due(NamedTuple):
    user_id: int
    run_id: int
    mini_project_id: int
    deadline: datetime


class Summary(NamedTuple):
    missing: list[str]       # groups without a report by the deadline
    rejected: list[str]      # groups whose last report was rejected
    handed_in: int
    waiting: int             # reports nobody has evaluated yet
    ungrouped: int           # students who could hand in if they had a group


def _open(query):
    """Only mini-projects students can open: the run, the block and it published, the version not disabled."""
    return (
        query.join(Run, Run.id == MiniProject.run_id)
        .join(CourseVersion, CourseVersion.id == Run.version_id)
        .join(Block, Block.id == MiniProject.block_id)
        .where(MiniProject.is_published.is_(True), Run.is_published.is_(True),
               CourseVersion.is_disabled.is_(False), open_block(Run.version_id))
    )


def _with_last_report(query):
    """Add the group's last report for the mini-project and its evaluation, when there are any."""
    s = aliased(Submission)
    last = (
        select(s.id).where(s.mini_project_id == MiniProject.id, s.group_id == Group.id)
        .order_by(s.submission_number.desc()).limit(1)
        .correlate(MiniProject, Group).scalar_subquery()
    )
    return (query.outerjoin(Submission, Submission.id == last)
            .outerjoin(Evaluation, Evaluation.submission_id == Submission.id))


def _able(query):
    """Only roster rows of working accounts with this run as their current one."""
    return (
        query.join(User, User.id == RunStudent.user_id)
        .join(StudentEnrollment, and_(StudentEnrollment.run_id == RunStudent.run_id,
                                      StudentEnrollment.user_id == RunStudent.user_id))
        .where(User.is_disabled.is_(False), StudentEnrollment.is_active.is_(True))
    )


def _students(*columns):
    """Students who can hand in, with their group, if any, and its last report."""
    return _with_last_report(
        _able(_open(select(*columns).select_from(MiniProject))
              .join(RunStudent, RunStudent.run_id == MiniProject.run_id))
        .outerjoin(Group, Group.id == RunStudent.group_id)
        .where(or_(Group.id.is_(None), Group.is_disabled.is_(False)))
    )


def _of(query, row: NotificationLogEntry):
    return query.where(MiniProject.id == row.payload["mini_project_id"], RunStudent.user_id == row.user_id)


class Told(NamedTuple):
    sent_at: datetime | None
    error: str | None
    deadline: datetime | None       # none for an email that names no date

    @property
    def waiting(self) -> bool:
        return self.sent_at is None and self.error is None


def _read(text: str | None) -> datetime | None:
    return datetime.fromisoformat(text) if text else None


def _ids(ids):
    """One array value, so any number of ids fits in the statement."""
    return bindparam(None, sorted(ids), type_=ARRAY(Integer))


def _told(db, kinds, user_ids, mini_project_ids) -> dict[tuple[int, int], list[Told]]:
    """What the log says about these people and mini-projects, by both."""
    log = NotificationLogEntry
    about = log.payload["mini_project_id"].as_integer()
    found: dict[tuple[int, int], list[Told]] = {}
    for user_id, mini_project_id, sent_at, error, deadline in db.execute(
            select(log.user_id, about, log.sent_at, log.error, log.payload["deadline"].as_string())
            .where(log.kind.in_(kinds), log.user_id == any_(_ids(user_ids)), about == any_(_ids(mini_project_ids)))):
        found.setdefault((user_id, mini_project_id), []).append(Told(sent_at, error, _read(deadline)))
    return found


def _people_and_projects(found: list[Due]) -> tuple[set[int], set[int]]:
    return {d.user_id for d in found}, {d.mini_project_id for d in found}


def due(db, kind: str, now: datetime, *, user_id: int | None = None, mini_project_id: int | None = None) -> list[Due]:
    """Who should get this email now; whether it was already prepared is `queue`'s question."""
    start, end = SEND[kind]
    deadline = _DEADLINE[kind]
    columns = (User.id, MiniProject.run_id, MiniProject.id, deadline)
    if kind == MINI_PROJECT_SUMMARY:
        query = (_open(select(*columns).select_from(MiniProject))
                 .join(RunTeacher, RunTeacher.run_id == MiniProject.run_id)
                 .join(User, User.id == RunTeacher.user_id).where(User.is_disabled.is_(False)))
    else:
        query = _students(*columns).where(
            RunStudent.group_id.is_not(None), _TO_HAND_IN if kind == MINI_PROJECT_DUE else _TO_REVISE)
    query = query.where(deadline <= now - start, deadline > now - end).order_by(MiniProject.id, User.id)
    if user_id is not None:
        query = query.where(User.id == user_id)
    if mini_project_id is not None:
        query = query.where(MiniProject.id == mini_project_id)
    found = [Due(*row) for row in db.execute(query)]
    if not found or kind == MINI_PROJECT_SUMMARY:
        return found

    told = _told(db, [_ALSO_NAMES_IT[kind]], *_people_and_projects(found))

    def already(d: Due) -> bool:
        return any(t.waiting or (t.sent_at is not None and t.sent_at >= d.deadline + start and t.deadline == d.deadline)
                   for t in told.get((d.user_id, d.mini_project_id), ()))
    return [d for d in found if not already(d)]


def still_due(db, row: NotificationLogEntry, now: datetime) -> bool:
    """Asked just before sending: the same rules, and the deadline has not moved."""
    return any(d.deadline == _read(row.payload["deadline"]) for d in due(
        db, row.kind, now, user_id=row.user_id, mini_project_id=row.payload["mini_project_id"]))


def deadline_to_name(db, row: NotificationLogEntry, now: datetime) -> datetime | None:
    """The date "New mini-project" and "New evaluation" name, as the student pages show it; none once it passed."""
    if row.kind == NEW_MINI_PROJECT:
        deadline = db.scalar(_of(_students(_FIRST), row).where(_TO_HAND_IN))
    elif row.kind == NEW_EVALUATION:
        deadline = db.scalar(_of(_students(MiniProject.resubmission_deadline), row).where(
            _TO_REVISE, Evaluation.id == row.payload.get("evaluation_id")))
    else:
        return None
    return deadline if deadline is not None and deadline > now else None


def told_another_date(db, row: NotificationLogEntry) -> bool:
    """This person was sent a different date for the same report."""
    if row.kind not in _ALSO_NAMES_IT:
        return False
    person, mini_project = row.user_id, row.payload["mini_project_id"]
    told = _told(db, [row.kind, _ALSO_NAMES_IT[row.kind]], [person], [mini_project]).get((person, mini_project), ())
    return any(t.sent_at is not None and t.deadline not in (None, _read(row.payload["deadline"])) for t in told)


def last_rejected(db, row: NotificationLogEntry) -> bool:
    return db.scalar(_of(_students(Evaluation.result), row)) == "rejected"


def summary(db, mini_project_id: int, deadline: datetime) -> Summary:
    """The groups and reports of one mini-project, counted against its deadline."""
    run_id = db.scalar(select(MiniProject.run_id).where(MiniProject.id == mini_project_id))
    # None stands for the students without a group.
    can_hand_in = {group_id: count for group_id, count in db.execute(
        _able(select(RunStudent.group_id, func.count()).select_from(RunStudent))
        .where(RunStudent.run_id == run_id).group_by(RunStudent.group_id))}

    reports: dict[int, list[tuple[Submission, str | None]]] = {}
    for sub, result in db.execute(
            select(Submission, Evaluation.result).outerjoin(Evaluation, Evaluation.submission_id == Submission.id)
            .where(Submission.mini_project_id == mini_project_id).order_by(Submission.submission_number)):
        reports.setdefault(sub.group_id, []).append((sub, result))

    missing, rejected, handed_in, waiting = [], [], 0, 0
    for group in db.scalars(select(Group).where(Group.run_id == run_id, Group.is_disabled.is_(False))
                            .order_by(Group.name, Group.id)):
        handed = reports.get(group.id, [])
        if not handed and group.id not in can_hand_in:
            continue
        last_result = handed[-1][1] if handed else None
        waiting += bool(handed) and last_result is None
        # A revised report came after one on time, or after a late one; the one before it counts.
        first_reports = [sub for sub, _ in handed if not sub.is_resubmission]
        if last_result == "rejected":
            rejected.append(group.name)
        elif first_reports and first_reports[-1].submitted_at <= deadline:
            handed_in += 1
        else:
            missing.append(group.name)
    return Summary(missing, rejected, handed_in, waiting, can_hand_in.get(None, 0))


def queue(db, kind: str, now: datetime) -> int:
    """Add the emails that are due and not yet prepared for this deadline; returns how many."""
    found = due(db, kind, now)
    prepared = _told(db, [kind], *_people_and_projects(found)) if found else {}
    # A dropped email does not count: it goes after all when the reason is gone.
    done = {(*who, t.deadline) for who, told in prepared.items() for t in told
            if not (t.error or "").startswith("skipped:")}
    new = [d for d in found if (d.user_id, d.mini_project_id, d.deadline) not in done]
    db.add_all(NotificationLogEntry(user_id=d.user_id, kind=kind, payload={
        "run_id": d.run_id, "mini_project_id": d.mini_project_id, "deadline": d.deadline.isoformat()}) for d in new)
    db.commit()
    return len(new)


def queue_if_due(state, now: datetime) -> None:
    """Prepare the emails at the first call and then once an hour; while email is off, nothing."""
    from mathion.notifications.mailer import DEV_MODES      # here, because the sender imports this module

    look_at = getattr(state, "deadline_look_due_at", None)
    if look_at is not None and now < look_at:
        return
    try:
        with SessionLocal() as db:
            if settings.email_mode not in DEV_MODES and not load_site(db).email_on:
                return
        state.deadline_look_due_at = now + EVERY
    except Exception:
        logger.exception("the look for deadline emails failed; next try soon")
        return
    for kind in KINDS:
        try:
            with SessionLocal() as db:
                added = queue(db, kind, now)
            if added:
                logger.info("prepared %d emails: %s", added, kind)
        except Exception:
            logger.exception("preparing the %s emails failed; next try in an hour", kind)
