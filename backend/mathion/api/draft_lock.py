from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from mathion.api import advisory

# Below the 30 s statement_timeout, so a long publish gives a clear answer, not a 500.
DRAFT_LOCK_WAIT = "20s"
DRAFT_BUSY = "This version is being published or copied — try again in a moment."
LOCK_NOT_AVAILABLE = "55P03"


def lock_draft(db: Session, version_id: int) -> None:
    """The per-version write lock publish also takes first; rows read before it are re-read after."""
    prev = db.execute(text("SELECT current_setting('lock_timeout')")).scalar_one()
    db.execute(text("SELECT set_config('lock_timeout', :w, true)"), {"w": DRAFT_LOCK_WAIT})
    try:
        advisory.advisory_xact_lock(db, advisory.LOCK_NS_VERSION_INFO, version_id)
    except OperationalError as exc:
        if getattr(exc.orig, "sqlstate", None) != LOCK_NOT_AVAILABLE:
            raise
        db.rollback()
        raise HTTPException(status_code=409, detail=DRAFT_BUSY) from exc
    db.execute(text("SELECT set_config('lock_timeout', :p, true)"), {"p": prev})
    db.expire_all()
