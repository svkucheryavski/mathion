"""The email a course's new main admin or co-admin gets: whether it goes, and
its row in the queue. Shared by the superuser panel and the co-admin routes."""
from sqlalchemy import select
from sqlalchemy.orm import Session

from mathion.models_auth import NotificationLogEntry, User
from mathion.panel_people import email_is_set_up


def outcome(db: Session, target: User, changed: bool) -> str:
    # D5a: the first that applies wins.
    if not changed:
        return "unchanged"
    if target.is_disabled:
        return "disabled"
    if not email_is_set_up(db):
        return "email_off"
    return "queued"


def pending(db: Session, user_id: int, course_id: int, kind: str) -> bool:
    """Rev 11: this person's email of this kind about this course is still to
    go (A -> B -> A before the queue drains), so no second one is added.
    Pending is a row not sent and not closed with an error. The row is never
    touched, since the dispatcher may be sending it right now; one that failed
    for good or was skipped keeps its record and a new one is queued. The
    course lock this runs under is the one a skip is checked again under
    (`skip_reason`)."""
    rows = db.execute(select(NotificationLogEntry.payload).where(
        NotificationLogEntry.user_id == user_id,
        NotificationLogEntry.kind == kind,
        NotificationLogEntry.sent_at.is_(None),
        NotificationLogEntry.error.is_(None))).scalars()
    return any((p or {}).get("course_id") == course_id for p in rows)


def queue(db: Session, target: User, course_id: int, kind: str, changed: bool, *, actor_id: int) -> str:
    """Add the queue row when the email should go and none is waiting; say what happened."""
    result = outcome(db, target, changed)
    if result == "queued" and not pending(db, target.id, course_id, kind):
        db.add(NotificationLogEntry(user_id=target.id, kind=kind, payload={"course_id": course_id, "actor_id": actor_id}))
    return result
