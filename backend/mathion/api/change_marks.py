"""Change numbers and Rule 1: a person's own changes never count (co-admins P1-P3)."""
import re
from datetime import datetime
from typing import Literal, NamedTuple

from fastapi import HTTPException, Request
from sqlalchemy import inspect, select
from sqlalchemy.orm import Session, object_session

from mathion.models_auth import User

BASE_HEADER = "X-Mathion-Base"
SETTINGS_BASE_HEADER = "X-Mathion-Settings-Base"
# frontend/src/lib/dnd/boardSave.ts matches this text; change both together.
CHANGED_ELSEWHERE = "Someone else changed this meanwhile."
TREE = "tree_"
Unit = Literal["item", "block", "sequence", "settings", "version"]

_MAX_BASE = 2**31 - 1
_DIGITS = re.compile(r"[0-9]+")


class Changer(NamedTuple):
    by_id: int | None
    at: datetime | None
    no: int


class ChangedElsewhere(Exception):
    def __init__(self, unit: Unit, by: str | None, at: datetime | None, no: int):
        super().__init__(CHANGED_ELSEWHERE)
        self.unit = unit
        self.by = by
        self.at = at
        self.no = no


def _read_number(request: Request, header: str) -> int | None:
    raw = request.headers.get(header)
    if raw is None:
        return None
    if len(raw) > 10 or not _DIGITS.fullmatch(raw) or int(raw) > _MAX_BASE:
        raise HTTPException(status_code=400, detail=f"Bad {header} header")
    return int(raw)


def read_base(request: Request) -> int | None:
    """The number the browser showed; None when the request carries none."""
    return _read_number(request, BASE_HEADER)


def read_settings_base(request: Request) -> int | None:
    """The settings number the browser showed when publishing a version's first block."""
    return _read_number(request, SETTINGS_BASE_HEADER)


def record_creation(row, user_id: int, now: datetime, prefix: str = "") -> None:
    setattr(row, f"{prefix}change_no", 0)
    setattr(row, f"{prefix}changed_by_id", user_id)
    setattr(row, f"{prefix}changed_at", now)


def record_change(row, user_id: int, now: datetime, prefix: str = "") -> bool:
    """True when the old last facts moved to the "other" facts."""
    last_by = getattr(row, f"{prefix}changed_by_id")
    no = getattr(row, f"{prefix}change_no") or 0
    moved = last_by is None or last_by != user_id
    if moved:
        setattr(row, f"{prefix}other_change_no", no)
        setattr(row, f"{prefix}other_changed_by_id", last_by)
        setattr(row, f"{prefix}other_changed_at", getattr(row, f"{prefix}changed_at"))
        setattr(row, f"{prefix}changed_by_id", user_id)
    setattr(row, f"{prefix}changed_at", now)
    setattr(row, f"{prefix}change_no", no + 1)
    return moved


def _record_stored(row, user_id: int, now: datetime, prefix: str = "") -> None:
    """record_change, the moved writer copied from the stored row: an account deleted meanwhile is NULL."""
    if record_change(row, user_id, now, prefix) and inspect(row).persistent:
        setattr(row, f"{prefix}other_changed_by_id", getattr(type(row), f"{prefix}changed_by_id"))


def raise_numbers(version, unit_row, user_id: int, now: datetime, block=None) -> None:
    """A change: the unit, its block's subtree, then the version's tree, written last."""
    if unit_row is not None:
        _record_stored(unit_row, user_id, now)
    if block is not None:
        _record_stored(block, user_id, now, TREE)
    session = object_session(version)
    if session is not None:
        session.flush()
    _record_stored(version, user_id, now, TREE)


def changed_after(row, base: int, user_id: int, prefix: str = "") -> Changer | None:
    """Who else changed the unit after `base`, or None (Rule 1)."""
    no = getattr(row, f"{prefix}change_no") or 0
    if no <= base:
        return None
    last_by = getattr(row, f"{prefix}changed_by_id")
    if last_by is None or last_by != user_id:
        return Changer(last_by, getattr(row, f"{prefix}changed_at"), no)
    other_no = getattr(row, f"{prefix}other_change_no")
    if other_no is not None and other_no > base:
        return Changer(getattr(row, f"{prefix}other_changed_by_id"), getattr(row, f"{prefix}other_changed_at"), no)
    return None


def person_name(user: User | None) -> str | None:
    if user is None:
        return None
    return user.full_name or user.email


def check_base(db: Session, row, base: int | None, user_id: int, unit: Unit, prefix: str = "") -> None:
    """Refuse with 412 when someone else changed the unit after `base`."""
    if not isinstance(base, int):
        return
    changer = changed_after(row, base, user_id, prefix)
    if changer is None:
        return
    name = person_name(db.get(User, changer.by_id)) if changer.by_id is not None else None
    db.rollback()
    raise ChangedElsewhere(unit, by=name, at=changer.at, no=changer.no)


def names_for(db: Session, rows, prefixes) -> dict[int, str]:
    """Names of every writer the rows name, in one query; a prefix a row lacks names nobody."""
    ids = {getattr(r, f"{p}changed_by_id", None) for r in rows for p in prefixes}
    ids.discard(None)
    if not ids:
        return {}
    users = db.execute(select(User).where(User.id.in_(ids))).scalars()
    return {u.id: u.full_name or u.email for u in users}


def mark_json(row, names: dict[int, str], prefix: str = "") -> dict:
    by_id = getattr(row, f"{prefix}changed_by_id")
    at = getattr(row, f"{prefix}changed_at")
    return {
        "no": getattr(row, f"{prefix}change_no") or 0,
        "by_id": by_id,
        "by": names.get(by_id) if by_id is not None else None,
        "at": at.isoformat() if at else None,
    }
