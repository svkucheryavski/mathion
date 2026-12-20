"""Shared pieces of profile photos: addresses, headers, and the own-account check."""
from fastapi import Response
from sqlalchemy import delete
from sqlalchemy.orm import Session

from mathion.branding import short_hash
from mathion.models_auth import User, UserPhoto

OTHER_ACCOUNT = "You are signed in as someone else now."
# Never sniffed as another type, and nothing in it runs if opened on its own.
SAFE = {"X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox"}


class OtherAccount(Exception):
    """A request named another account: the browser switched sign-ins."""


def check_for(user: User, for_id: int | None) -> None:
    """None: the page is older and does not say."""
    if for_id is not None and user.id != for_id:
        raise OtherAccount()


def photo_path(user_id: int, photo_hash: str | None) -> str | None:
    return f"/api/users/{user_id}/photo?v={photo_hash}" if photo_hash else None


def photo_address(user: User) -> str | None:
    return photo_path(user.id, user.photo_hash)


def panel_photo_address(token: str, user: User) -> str | None:
    return f"/api/superuser/{token}/users/{user.id}/photo?v={user.photo_hash}" if user.photo_hash else None


def jpeg_response(data: bytes, headers: dict[str, str] | None = None) -> Response:
    return Response(data, media_type="image/jpeg", headers={**SAFE, **(headers or {})})


def drop_photo(db: Session, user: User) -> None:
    """Removes the photo in the caller's transaction; the caller holds the account row lock."""
    db.execute(delete(UserPhoto).where(UserPhoto.user_id == user.id))
    user.photo_hash = None


def store_photo(db: Session, user: User, cleaned: bytes) -> None:
    """Saves a cleaned photo in the caller's transaction; the caller holds the account row lock."""
    row = db.get(UserPhoto, user.id)
    if row is None:
        db.add(UserPhoto(user_id=user.id, data=cleaned))
    else:
        row.data = cleaned
    user.photo_hash = short_hash(cleaned)
