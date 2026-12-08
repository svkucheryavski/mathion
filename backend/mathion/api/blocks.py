from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import exists, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from mathion.api.asset_render import render_without_assets, sync_asset_references
from mathion.api.block_state import ARCHIVED, block_mode, last_published_order, require_restructurable
from mathion.api.change_marks import TREE, check_base, raise_numbers, read_base, record_creation
from mathion.api.draft_lock import lock_draft
from mathion.api.text_utils import slugify
from mathion.api.lookups import INT4_MAX, get_or_404
from mathion.api.authz import has_run_pinned_to_version, require_course_admin
from mathion.database import get_db
from mathion.dependencies import get_current_user
from mathion.models import Block, CourseAdmin, CourseVersion, Sequence
from mathion.models_auth import User
from mathion.schemas import (
    BlockCreate,
    BlockResponse,
    BlockUpdate,
    ReorderRequest,
    SequenceCreate,
    SequenceResponse,
    SequenceUpdate,
)

router = APIRouter(tags=["blocks"])

MAX_BLOCKS = 8
MAX_SEQUENCES = 16

# ---------- Editable fields by state ----------
_BLOCK_EDITABLE_PUBLISHED = {"title", "info"}
_SEQUENCE_EDITABLE_PUBLISHED = {"title"}


# ==================== BLOCKS ====================


@router.post("/api/versions/{version_id}/blocks", status_code=201, response_model=BlockResponse)
def create_block(version_id: int, data: BlockCreate, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    lock_draft(db, version_id)                         # the draft's write lock, then fresh reads
    version = get_or_404(db, CourseVersion, version_id)
    require_course_admin(db, user, version.course_id)
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="Version is disabled")
    if version.state == "archived":
        raise HTTPException(status_code=409, detail=ARCHIVED)
    count = db.scalar(select(func.count()).where(Block.version_id == version_id))
    if count >= MAX_BLOCKS:
        raise HTTPException(status_code=409, detail=f"Maximum {MAX_BLOCKS} blocks per version")

    slug = slugify(data.title)
    if not slug:
        raise HTTPException(
            status_code=422,
            detail=[{
                "loc": ["body", "title"],
                "msg": "Title must contain at least one Latin letter or digit",
                "type": "value_error",
            }],
        )
    if len(slug) > 80:
        raise HTTPException(
            status_code=422,
            detail=[{
                "loc": ["body", "title"],
                "msg": "Title is too long — the auto-generated slug exceeds the 80-character limit. Please shorten the title.",
                "type": "value_error",
            }],
        )

    # Safe: the draft lock serializes creates in this version.
    current_max_order = db.scalar(select(func.max(Block.order)).where(Block.version_id == version_id)) or 0
    if current_max_order >= INT4_MAX:
        raise HTTPException(
            status_code=409,
            detail="Cannot add another block: the order sequence is exhausted.",
        )
    next_order = current_max_order + 1
    block = Block(
        version_id=version_id,
        title=data.title,
        slug=slug,
        order=next_order,
        info=data.info,
        info_html=render_without_assets(data.info),
    )
    now = datetime.now(timezone.utc)
    record_creation(block, user.id, now)
    record_creation(block, user.id, now, TREE)
    db.add(block)
    try:
        db.flush()
        sync_asset_references(db, version_id, [block.info], {"block_id": block.id})
        raise_numbers(version, None, user.id, now)
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="A block with the same auto-generated slug already exists in this version — choose a different title.",
        )
    db.refresh(block)
    return block


@router.get("/api/versions/{version_id}/blocks", response_model=list[BlockResponse])
def list_blocks(version_id: int, limit: int = 100, offset: int = 0, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    version = get_or_404(db, CourseVersion, version_id)
    # Read-side gate: admins/superusers OR teachers pinned to this exact
    # version. Write endpoints below continue to use `require_course_admin`.
    is_admin = user.is_superuser or bool(db.scalar(select(exists().where(
        CourseAdmin.user_id == user.id,
        CourseAdmin.course_id == version.course_id,
    ))))
    if not is_admin and not has_run_pinned_to_version(db, user, version_id):
        raise HTTPException(status_code=403, detail="Access denied")
    shown = [Block.version_id == version_id]
    if not is_admin:
        shown.append(Block.published_at.is_not(None))   # teachers see published blocks only
    blocks = db.execute(
        select(Block).where(*shown).order_by(Block.order, Block.id).offset(offset).limit(limit)
    ).scalars().all()
    return blocks


@router.patch("/api/blocks/{block_id}", response_model=BlockResponse)
def update_block(block_id: int, data: BlockUpdate, db: Session = Depends(get_db), user: User = Depends(get_current_user),
                 base: int | None = Depends(read_base)):
    block = get_or_404(db, Block, block_id)
    version = get_or_404(db, CourseVersion, block.version_id)
    lock_draft(db, version.id)                         # the draft's write lock, then fresh reads
    block = get_or_404(db, Block, block_id)
    version = get_or_404(db, CourseVersion, block.version_id)
    require_course_admin(db, user, version.course_id)
    check_base(db, block, base, user.id, "block")
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="Version is disabled")
    state = block_mode(version, block)

    if state == "archived":
        raise HTTPException(status_code=409, detail="Cannot edit blocks in archived versions")

    updates = data.model_dump(exclude_unset=True)
    if state == "published":
        disallowed = set(updates.keys()) - _BLOCK_EDITABLE_PUBLISHED
        if disallowed:
            raise HTTPException(
                status_code=409,
                detail=f"Cannot edit {disallowed} in published state",
            )

    # Snapshot stored title BEFORE mutating, so the title-diff rule has a
    # stable reference even if loops below run in any order.
    stored_title = block.title

    if "title" in updates:
        if updates["title"] is None:
            raise HTTPException(
                status_code=422,
                detail=[{
                    "loc": ["body", "title"],
                    "msg": "Title must be a non-null string",
                    "type": "value_error",
                }],
            )
        if updates["title"] != stored_title:
            new_slug = slugify(updates["title"])
            if not new_slug:
                raise HTTPException(
                    status_code=422,
                    detail=[{
                        "loc": ["body", "title"],
                        "msg": "Title must contain at least one Latin letter or digit",
                        "type": "value_error",
                    }],
                )
            if len(new_slug) > 80:
                raise HTTPException(
                    status_code=422,
                    detail=[{
                        "loc": ["body", "title"],
                        "msg": "Title is too long — the auto-generated slug exceeds the 80-character limit. Please shorten the title.",
                        "type": "value_error",
                    }],
                )
            updates["slug"] = new_slug

    if "info" in updates:
        updates["info_html"] = render_without_assets(updates["info"])  # refuse before any change
    for field, value in updates.items():
        setattr(block, field, value)
    try:
        if "info" in updates:
            sync_asset_references(db, version.id, [block.info], {"block_id": block.id})
        raise_numbers(version, block, user.id, datetime.now(timezone.utc), block=block)
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="A block with the same auto-generated slug already exists in this version — choose a different title.",
        )
    db.refresh(block)
    return block


@router.delete("/api/blocks/{block_id}", status_code=204)
def delete_block(block_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user),
                 base: int | None = Depends(read_base)):
    block = get_or_404(db, Block, block_id)
    version = get_or_404(db, CourseVersion, block.version_id)
    lock_draft(db, version.id)                         # the draft's write lock, then fresh reads
    block = get_or_404(db, Block, block_id)
    version = get_or_404(db, CourseVersion, block.version_id)
    require_course_admin(db, user, version.course_id)
    check_base(db, block, base, user.id, "block")
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="Version is disabled")
    require_restructurable(version, block)
    has_seq = db.scalar(select(Sequence.id).where(Sequence.block_id == block_id).limit(1))
    if has_seq is not None:
        raise HTTPException(status_code=409, detail="Cannot delete block: remove its sequences first")
    db.delete(block)
    raise_numbers(version, None, user.id, datetime.now(timezone.utc))
    db.commit()


@router.post("/api/versions/{version_id}/blocks/reorder")
def reorder_blocks(version_id: int, data: ReorderRequest, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    lock_draft(db, version_id)                         # the draft's write lock, then fresh reads
    version = get_or_404(db, CourseVersion, version_id)
    require_course_admin(db, user, version.course_id)
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="Version is disabled")
    if version.state == "archived":
        raise HTTPException(status_code=409, detail=ARCHIVED)

    incoming_ids = {e.id for e in data.order}
    incoming_orders = [e.order for e in data.order]
    if len(set(incoming_orders)) != len(incoming_orders):
        raise HTTPException(status_code=400, detail="Duplicate order values in request")
    unpublished = set(db.scalars(
        select(Block.id).where(Block.version_id == version_id, Block.published_at.is_(None))).all())
    if incoming_ids != unpublished or len(data.order) != len(incoming_ids):
        raise HTTPException(status_code=400, detail="Reorder list must name every unpublished block, and only those")
    start = last_published_order(db, version_id)
    if start + len(data.order) > INT4_MAX:
        raise HTTPException(status_code=409, detail="Cannot reorder: the order sequence is exhausted.")

    # The values sent give the sequence; unpublished blocks follow the last published one.
    stored = {e.id: start + n for n, e in enumerate(sorted(data.order, key=lambda e: e.order), start=1)}
    for entry in sorted(data.order, key=lambda e: e.id):   # id order, one lock order
        block = db.get(Block, entry.id)
        block.order = stored[entry.id]
    raise_numbers(version, None, user.id, datetime.now(timezone.utc))
    db.commit()
    return {"status": "ok"}


# ==================== SEQUENCES ====================


@router.post("/api/blocks/{block_id}/sequences", status_code=201, response_model=SequenceResponse)
def create_sequence(block_id: int, data: SequenceCreate, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    block = get_or_404(db, Block, block_id)
    version = get_or_404(db, CourseVersion, block.version_id)
    lock_draft(db, version.id)                         # the draft's write lock, then fresh reads
    block = get_or_404(db, Block, block_id)
    version = get_or_404(db, CourseVersion, block.version_id)
    require_course_admin(db, user, version.course_id)
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="Version is disabled")
    require_restructurable(version, block)
    count = db.scalar(select(func.count()).where(Sequence.block_id == block_id))
    if count >= MAX_SEQUENCES:
        raise HTTPException(status_code=409, detail=f"Maximum {MAX_SEQUENCES} sequences per block")

    slug = slugify(data.title)
    if not slug:
        raise HTTPException(
            status_code=422,
            detail=[{
                "loc": ["body", "title"],
                "msg": "Title must contain at least one Latin letter or digit",
                "type": "value_error",
            }],
        )
    if len(slug) > 80:
        raise HTTPException(
            status_code=422,
            detail=[{
                "loc": ["body", "title"],
                "msg": "Title is too long — the auto-generated slug exceeds the 80-character limit. Please shorten the title.",
                "type": "value_error",
            }],
        )

    # Safe: the draft lock serializes creates in this version.
    current_max_order = db.scalar(select(func.max(Sequence.order)).where(Sequence.block_id == block_id)) or 0
    if current_max_order >= INT4_MAX:
        raise HTTPException(
            status_code=409,
            detail="Cannot add another sequence: the order sequence is exhausted.",
        )
    next_order = current_max_order + 1
    seq = Sequence(block_id=block_id, title=data.title, slug=slug, order=next_order)
    now = datetime.now(timezone.utc)
    record_creation(seq, user.id, now)
    db.add(seq)
    try:
        raise_numbers(version, None, user.id, now, block=block)
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="A sequence with the same auto-generated slug already exists in this block — choose a different title.",
        )
    db.refresh(seq)
    return seq


@router.get("/api/blocks/{block_id}/sequences", response_model=list[SequenceResponse])
def list_sequences(block_id: int, limit: int = 100, offset: int = 0, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    block = get_or_404(db, Block, block_id)
    version = get_or_404(db, CourseVersion, block.version_id)
    require_course_admin(db, user, version.course_id)
    sequences = db.execute(
        select(Sequence).where(Sequence.block_id == block_id).order_by(Sequence.order, Sequence.id).offset(offset).limit(limit)
    ).scalars().all()
    return sequences


@router.patch("/api/sequences/{sequence_id}", response_model=SequenceResponse)
def update_sequence(sequence_id: int, data: SequenceUpdate, db: Session = Depends(get_db), user: User = Depends(get_current_user),
                    base: int | None = Depends(read_base)):
    seq = get_or_404(db, Sequence, sequence_id)
    block = get_or_404(db, Block, seq.block_id)
    version = get_or_404(db, CourseVersion, block.version_id)
    lock_draft(db, version.id)                         # the draft's write lock, then fresh reads
    seq = get_or_404(db, Sequence, sequence_id)
    block = get_or_404(db, Block, seq.block_id)
    version = get_or_404(db, CourseVersion, block.version_id)
    require_course_admin(db, user, version.course_id)
    check_base(db, seq, base, user.id, "sequence")
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="Version is disabled")
    state = block_mode(version, block)

    if state == "archived":
        raise HTTPException(status_code=409, detail="Cannot edit sequences in archived versions")

    updates = data.model_dump(exclude_unset=True)
    if state == "published":
        disallowed = set(updates.keys()) - _SEQUENCE_EDITABLE_PUBLISHED
        if disallowed:
            raise HTTPException(
                status_code=409,
                detail=f"Cannot edit {disallowed} in published state",
            )

    # Snapshot stored title BEFORE mutating, so the title-diff rule has a
    # stable reference even if loops below run in any order.
    stored_title = seq.title

    if "title" in updates:
        if updates["title"] is None:
            raise HTTPException(
                status_code=422,
                detail=[{
                    "loc": ["body", "title"],
                    "msg": "Title must be a non-null string",
                    "type": "value_error",
                }],
            )
        if updates["title"] != stored_title:
            new_slug = slugify(updates["title"])
            if not new_slug:
                raise HTTPException(
                    status_code=422,
                    detail=[{
                        "loc": ["body", "title"],
                        "msg": "Title must contain at least one Latin letter or digit",
                        "type": "value_error",
                    }],
                )
            if len(new_slug) > 80:
                raise HTTPException(
                    status_code=422,
                    detail=[{
                        "loc": ["body", "title"],
                        "msg": "Title is too long — the auto-generated slug exceeds the 80-character limit. Please shorten the title.",
                        "type": "value_error",
                    }],
                )
            updates["slug"] = new_slug

    for field, value in updates.items():
        setattr(seq, field, value)
    try:
        raise_numbers(version, seq, user.id, datetime.now(timezone.utc), block=block)
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="A sequence with the same auto-generated slug already exists in this block — choose a different title.",
        )
    db.refresh(seq)
    return seq


@router.delete("/api/sequences/{sequence_id}", status_code=204)
def delete_sequence(sequence_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user),
                    base: int | None = Depends(read_base)):
    seq = get_or_404(db, Sequence, sequence_id)
    block = get_or_404(db, Block, seq.block_id)
    version = get_or_404(db, CourseVersion, block.version_id)
    lock_draft(db, version.id)                         # the draft's write lock, then fresh reads
    seq = get_or_404(db, Sequence, sequence_id)
    block = get_or_404(db, Block, seq.block_id)
    version = get_or_404(db, CourseVersion, block.version_id)
    require_course_admin(db, user, version.course_id)
    check_base(db, seq, base, user.id, "sequence")
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="Version is disabled")
    require_restructurable(version, block)
    from mathion.models import Item
    has_item = db.scalar(select(Item.id).where(Item.sequence_id == sequence_id).limit(1))
    if has_item is not None:
        raise HTTPException(status_code=409, detail="Cannot delete sequence: remove its items first")
    db.delete(seq)
    raise_numbers(version, None, user.id, datetime.now(timezone.utc), block=block)
    db.commit()


@router.post("/api/blocks/{block_id}/sequences/reorder")
def reorder_sequences(block_id: int, data: ReorderRequest, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    block = get_or_404(db, Block, block_id)
    version = get_or_404(db, CourseVersion, block.version_id)
    lock_draft(db, version.id)                         # the draft's write lock, then fresh reads
    block = get_or_404(db, Block, block_id)
    version = get_or_404(db, CourseVersion, block.version_id)
    require_course_admin(db, user, version.course_id)
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="Version is disabled")
    require_restructurable(version, block)

    incoming_ids = {e.id for e in data.order}
    incoming_orders = [e.order for e in data.order]
    if len(set(incoming_orders)) != len(incoming_orders):
        raise HTTPException(status_code=400, detail="Duplicate order values in request")
    real_ids = set(db.scalars(select(Sequence.id).where(Sequence.block_id == block_id)).all())
    if incoming_ids != real_ids:
        raise HTTPException(status_code=400, detail="Reorder list must include every sequence in this block")

    for entry in sorted(data.order, key=lambda e: e.id):   # id order, one lock order
        seq = db.get(Sequence, entry.id)
        seq.order = entry.order
    raise_numbers(version, None, user.id, datetime.now(timezone.utc), block=block)
    db.commit()
    return {"status": "ok"}
