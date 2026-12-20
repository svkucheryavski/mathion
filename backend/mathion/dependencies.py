from datetime import datetime, timezone

from fastapi import Cookie, Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from mathion.auth import hash_token, validate_session
from mathion.database import begin_snapshot, get_db
from mathion.models_auth import Session as DBSession, User


def get_current_user(
    request: Request,
    session_token: str | None = Cookie(default=None, alias="session_token"),
    db: Session = Depends(get_db),
) -> User:
    if request.method not in ("GET", "HEAD", "OPTIONS"):
        if request.headers.get("X-Requested-With") != "mathion":
            raise HTTPException(status_code=403, detail="Missing CSRF header")

    if not session_token:
        raise HTTPException(status_code=401, detail="Not authenticated")

    user = validate_session(db, session_token)
    if not user:
        raise HTTPException(status_code=401, detail="Invalid or expired session")

    return user


def signed_in(user_id: int, token: str | None):
    """The sign-in row for this cookie and account, if it has not ended."""
    return select(DBSession.id).where(
        DBSession.token_hash == hash_token(token or ""), DBSession.user_id == user_id,
        DBSession.expires_at > datetime.now(timezone.utc))


def snapshot_user(
    user: User = Depends(get_current_user),
    session_token: str | None = Cookie(default=None, alias="session_token"),
    db: Session = Depends(get_db),
) -> User:
    """The viewer read again inside one REPEATABLE READ snapshot: access and the people listed are one moment."""
    user_id = user.id
    begin_snapshot(db)
    user = db.execute(select(User).where(User.id == user_id)
                      .execution_options(populate_existing=True)).scalar_one_or_none()
    if user is None or user.is_disabled or db.scalar(signed_in(user_id, session_token)) is None:
        raise HTTPException(status_code=401, detail="Invalid or expired session")
    return user


def locked_account(db: Session, user_id: int, token: str | None) -> User:
    """The account row, locked and read again; 401 if it is gone or disabled, or the sign-in ended meanwhile."""
    user = db.execute(select(User).where(User.id == user_id).with_for_update()
                      .execution_options(populate_existing=True)).scalar_one_or_none()
    # Panel writes end sessions under this same row lock; a sign-out waits on the share lock until the commit.
    here = token is not None and db.scalar(signed_in(user_id, token).with_for_update(read=True))
    if user is None or user.is_disabled or not here:
        raise HTTPException(status_code=401, detail="Invalid or expired session")
    return user


def get_optional_user(
    request: Request,
    session_token: str | None = Cookie(default=None, alias="session_token"),
    db: Session = Depends(get_db),
) -> User | None:
    """Return the current user if a valid session cookie is present, else None.

    WARNING: This dependency does NOT check the X-Requested-With CSRF header.
    It should NOT be used for mutating endpoints (POST/PATCH/DELETE) without
    additional CSRF protection. Currently not used by any endpoint.
    """
    if not session_token:
        return None
    return validate_session(db, session_token)


def require_superuser(user: User = Depends(get_current_user)) -> User:
    if not user.is_superuser:
        raise HTTPException(status_code=403, detail="Superuser access required")
    return user
