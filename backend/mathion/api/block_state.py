"""What a write may do inside a block: the freeze belongs to each block (block publishing B4)."""
from typing import Literal

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from mathion.api import advisory
from mathion.api.lookups import get_or_404
from mathion.models import Block, CourseVersion, Item, Sequence

BlockMode = Literal["created", "published", "archived"]

FROZEN = "This block is published: it can only be corrected, not restructured."
ARCHIVED = "Archived versions are read-only"
ITEM_NOT_FOUND = "Item not found"
NOTHING_PUBLISHED = "No block of this version is published yet."
RUN_NOTHING_PUBLISHED = "No block of this run's version is published yet."
ARCHIVED_RUN = "Cannot create run on an archived course version"


def block_mode(version: CourseVersion, block: Block) -> BlockMode:
    if version.state == "archived":
        return "archived"
    return "published" if block.published_at is not None else "created"


def require_restructurable(version: CourseVersion, block: Block) -> None:
    """Add, delete and move only inside an unpublished block of a live version."""
    mode = block_mode(version, block)
    if mode == "archived":
        raise HTTPException(status_code=409, detail=ARCHIVED)
    if mode == "published":
        raise HTTPException(status_code=409, detail=FROZEN)


def block_of_sequence(db: Session, sequence_id: int) -> Block:
    seq = get_or_404(db, Sequence, sequence_id)
    return get_or_404(db, Block, seq.block_id)


def block_of_item(db: Session, item: Item) -> Block:
    return block_of_sequence(db, item.sequence_id)


def last_published_order(db: Session, version_id: int) -> int:
    """The highest order among the version's published blocks; 0 when none."""
    return db.scalar(
        select(func.max(Block.order)).where(Block.version_id == version_id, Block.published_at.is_not(None))
    ) or 0


def lock_block_for_students(db: Session, block_id: int) -> bool:
    """Shared block lock before a first student row; True while the block is published."""
    advisory.advisory_xact_lock_shared(db, advisory.LOCK_NS_BLOCK, block_id)
    return db.scalar(select(Block.published_at).where(Block.id == block_id)) is not None


def published_item_or_404(db: Session, item_id: int) -> tuple[Item, Block]:
    """An item of a published block; an unpublished block's item answers as if it did not exist."""
    item = get_or_404(db, Item, item_id, detail=ITEM_NOT_FOUND)
    seq = get_or_404(db, Sequence, item.sequence_id, detail=ITEM_NOT_FOUND)
    block = get_or_404(db, Block, seq.block_id, detail=ITEM_NOT_FOUND)
    if block.published_at is None:
        raise HTTPException(status_code=404, detail=ITEM_NOT_FOUND)
    return item, block


def has_published_block(db: Session, version_id: int) -> bool:
    return db.scalar(select(func.count()).select_from(Block).where(
        Block.version_id == version_id, Block.published_at.is_not(None))) > 0


def require_published_block(db: Session, version_id: int, detail: str) -> None:
    """409 when no block of the version is published; callers hold the course's enrolment lock."""
    if not has_published_block(db, version_id):
        raise HTTPException(status_code=409, detail=detail)
