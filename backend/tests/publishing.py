"""Test helpers for publishing by block."""
from datetime import datetime, timezone

from sqlalchemy import update

from mathion.models import Block, CourseVersion


def mark_published(db, version: CourseVersion) -> None:
    """Stamp every block of a version set to published directly, as publishing them would."""
    at = version.published_at or datetime.now(timezone.utc)
    db.execute(update(Block).where(Block.version_id == version.id).values(published_at=at))
    db.commit()
