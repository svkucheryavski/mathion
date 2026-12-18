"""Deletes sign-ins, PINs and rate-limit rows that can never count again."""
import logging
from datetime import datetime, timedelta

from sqlalchemy import delete, select

from mathion.database import SessionLocal
from mathion.models_auth import LoginPIN, RateLimitEntry, Session

# uvicorn configures this one, so the lines show on a real boot (as in main.py).
logger = logging.getLogger("uvicorn.error")

EVERY = timedelta(hours=1)
# The panel's dashboard counts sign-ins active in the last 7 days.
SESSIONS_KEPT = timedelta(days=8)
# A request may still be checking a PIN that just expired.
PINS_KEPT = timedelta(minutes=5)
# The limits count the last hour; a day leaves a wide margin.
RATE_ROWS_KEPT = timedelta(days=1)


def _delete_unlocked(db, model, condition) -> int:
    # Rows another request holds are skipped, never waited for, so the cleanup can't deadlock.
    ids = select(model.id).where(condition).with_for_update(skip_locked=True)
    return db.execute(delete(model).where(model.id.in_(ids))).rowcount


def delete_expired(db, now: datetime) -> tuple[int, int, int]:
    """Delete long-expired sessions and PINs and old rate-limit rows; returns the three counts."""
    old = now - SESSIONS_KEPT
    sessions = _delete_unlocked(db, Session, (Session.expires_at <= old) & (Session.last_active_at <= old))
    pins = _delete_unlocked(db, LoginPIN, LoginPIN.expires_at <= now - PINS_KEPT)
    rates = _delete_unlocked(db, RateLimitEntry, RateLimitEntry.created_at < now - RATE_ROWS_KEPT)
    db.commit()
    return sessions, pins, rates


def _delete_in_new_session(now: datetime) -> None:
    with SessionLocal() as db:
        counts = delete_expired(db, now)
    if any(counts):
        logger.info("deleted %d expired sign-ins, %d PINs and %d rate-limit rows", *counts)


def cleanup_if_due(state, now: datetime) -> None:
    """Run the cleanup at the first call and then once an hour; a failure waits for the next hour."""
    due = getattr(state, "cleanup_due_at", None)
    if due is not None and now < due:
        return
    state.cleanup_due_at = now + EVERY
    try:
        _delete_in_new_session(now)
    except Exception:
        logger.exception("cleanup of expired sign-ins failed; next try in an hour")
