"""Profile photos: one's own upload and removal, and the access-checked photo address."""
from datetime import datetime, timezone

from fastapi import APIRouter, Cookie, Depends, HTTPException, Query, Request, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from mathion.api.auth import _user_response_with_flags
from mathion.auth import hash_token, validate_session
from mathion.database import get_db
from mathion.dependencies import get_current_user
from mathion.http_body import capped_body
from mathion.http_cache import matches
from mathion.models_auth import Session as DBSession, User, UserPhoto
from mathion.photo_access import begin_snapshot, may_see_photo
from mathion.photo_jpeg import PhotoRefused, clean_jpeg
from mathion.profile_photos import SAFE, check_for, drop_photo, jpeg_response, store_photo
from mathion.schemas import UserResponse

MAX_PHOTO = 200_000
TOO_LARGE = "The photo is too large."
UPLOAD_SECONDS = 30
NOT_FOUND = {"Cache-Control": "no-store"}

router = APIRouter(tags=["photos"])


def _signed_in(user_id: int, token: str | None):
    """The sign-in row for this cookie and account, if it has not ended."""
    return select(DBSession.id).where(
        DBSession.token_hash == hash_token(token or ""), DBSession.user_id == user_id,
        DBSession.expires_at > datetime.now(timezone.utc))


def _locked(db: Session, user_id: int, token: str | None) -> User:
    """The account row, locked and read again; 401 if it is gone or disabled, or the sign-in ended meanwhile."""
    user = db.execute(select(User).where(User.id == user_id).with_for_update()
                      .execution_options(populate_existing=True)).scalar_one_or_none()
    # Panel writes end sessions under this same row lock; a sign-out waits on the share lock until the commit.
    signed_in = token is not None and db.scalar(_signed_in(user_id, token).with_for_update(read=True))
    if user is None or user.is_disabled or not signed_in:
        raise HTTPException(status_code=401, detail="Invalid or expired session")
    return user


def _answer(db: Session, user: User) -> UserResponse:
    """Built before the commit releases the lock, so a deletion right after cannot fail it."""
    db.flush()
    answer = _user_response_with_flags(db, user)
    db.commit()
    return answer


def photo_owner(for_: int = Query(alias="for"), user: User = Depends(get_current_user),
                db: Session = Depends(get_db)) -> int:
    try:
        check_for(user, for_)
        return for_
    finally:
        db.rollback()                                    # no connection held while the body streams


async def photo_body(request: Request, owner: int = Depends(photo_owner)) -> tuple[int, bytes]:
    return owner, await capped_body(request, MAX_PHOTO, TOO_LARGE, deadline=UPLOAD_SECONDS)


@router.post("/api/auth/me/photo", response_model=UserResponse)
def upload_photo(body: tuple[int, bytes] = Depends(photo_body),
                 session_token: str | None = Cookie(default=None, alias="session_token"),
                 db: Session = Depends(get_db)):
    owner, data = body
    # The sign-in may have ended while the body streamed.
    user = validate_session(db, session_token) if session_token else None
    if user is None:
        raise HTTPException(status_code=401, detail="Invalid or expired session")
    check_for(user, owner)
    try:
        cleaned, _ = clean_jpeg(data)
    except PhotoRefused as e:
        raise HTTPException(status_code=422, detail=str(e)) from None
    user = _locked(db, user.id, session_token)
    store_photo(db, user, cleaned)
    return _answer(db, user)


@router.delete("/api/auth/me/photo", response_model=UserResponse)
def remove_own_photo(for_: int = Query(alias="for"), user: User = Depends(get_current_user),
                     session_token: str | None = Cookie(default=None, alias="session_token"),
                     db: Session = Depends(get_db)):
    check_for(user, for_)
    user = _locked(db, user.id, session_token)
    drop_photo(db, user)
    return _answer(db, user)


@router.get("/api/users/{person_id}/photo", include_in_schema=False)
def send_photo(person_id: int, request: Request, viewer: User = Depends(get_current_user),
               session_token: str | None = Cookie(default=None, alias="session_token"),
               db: Session = Depends(get_db)) -> Response:
    viewer_id = viewer.id
    begin_snapshot(db)
    # Account and sign-in read again inside the snapshot, so the right and the sign-in hold at one moment.
    viewer = db.get(User, viewer_id)
    if viewer is None or viewer.is_disabled or db.scalar(_signed_in(viewer_id, session_token)) is None:
        raise HTTPException(status_code=401, detail="Invalid or expired session")
    photo_hash = db.scalar(select(User.photo_hash).where(User.id == person_id)) if may_see_photo(db, viewer, person_id) else None
    if not photo_hash:
        raise HTTPException(status_code=404, detail="Not Found", headers=NOT_FOUND)
    # A browser keeps a copy but asks each time, so a lost right refuses the next request.
    if matches(request, _etag(photo_hash)):
        return Response(status_code=304, headers={**SAFE, **_cache(photo_hash), "Content-Type": "image/jpeg"})
    # Hash and bytes in one read, so an upload in between cannot mix them.
    row = db.execute(select(User.photo_hash, UserPhoto.data).join(UserPhoto, UserPhoto.user_id == User.id)
                     .where(User.id == person_id)).first()
    if row is None:
        raise HTTPException(status_code=404, detail="Not Found", headers=NOT_FOUND)
    return jpeg_response(row.data, _cache(row.photo_hash))


def _etag(photo_hash: str) -> str:
    return f'W/"{photo_hash}"'


def _cache(photo_hash: str) -> dict[str, str]:
    return {"Cache-Control": "private, no-cache", "Vary": "Accept-Encoding", "ETag": _etag(photo_hash)}
