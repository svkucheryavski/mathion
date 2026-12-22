import os
import shutil
from datetime import date, datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import exists, func, select
from sqlalchemy.orm import Session

from mathion.api.block_state import ARCHIVED, last_published_order
from mathion.api.change_marks import (
    TREE, check_base, mark_json, names_for, raise_numbers, read_base, read_settings_base, record_creation,
)
from mathion.api.current_run import lock_enrolments
from mathion.api.draft_lock import lock_draft
from mathion.api import advisory
from mathion.api.text_utils import bump_content_updated_at
from mathion.api.lookups import get_or_404
from mathion.api.authz import has_run_teacher_on_course, require_course_admin, require_main_admin
from mathion.api.asset_render import render_with_assets, sync_asset_references
from mathion.api.dnd_files import file_exists, refresh_frame, sync_question_references
from mathion.api.version_clone import clone_version_content, collect_referenced_filenames, copy_version_assets
from mathion.archive.format import ARCHIVE_DRAFT_COPY, ARCHIVE_UNFINISHED
from mathion.config import settings
from mathion.database import get_db
from mathion.dnd.board import render_board, without_html
from mathion.dnd.score import publish_problem
from mathion.dependencies import get_current_user, snapshot_user
from mathion.markdown import move_own_addresses, render_markdown
from mathion.formula.check import settings_problem
from mathion.models import (
    AnswerOption, Asset, Block, Course, CourseAdmin, CourseVersion, Item, MiniProject, Question, Run, RunTeacher, Sequence,
)
from mathion.models_auth import StudentEnrollment, User, UserItemState
from mathion.schemas import ChangeMark, DisableImpactResponse, VersionCreate, VersionDuplicateRequest, VersionRenderRequest, VersionRenderResponse, VersionResponse, VersionUpdate
from mathion.site_settings import copy_over_limit, load as load_site

router = APIRouter(tags=["versions"])


def _record_new(version: CourseVersion, user_id: int) -> None:
    """A new version starts at 0 in both units, its creator the writer."""
    now = datetime.now(timezone.utc)
    record_creation(version, user_id, now)
    record_creation(version, user_id, now, TREE)


@router.post("/api/courses/{course_id}/versions", status_code=201, response_model=VersionResponse)
def create_version(course_id: int, data: VersionCreate, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    if data.copy_assets_from is not None:
        lock_draft(db, data.copy_assets_from)          # a settled source: asset deletes wait for the copy
    get_or_404(db, Course, course_id)
    require_course_admin(db, user, course_id)

    if data.copy_assets_from is not None:
        if data.label.startswith(ARCHIVE_UNFINISHED):
            raise HTTPException(status_code=400, detail=ARCHIVE_DRAFT_COPY)
        source_version = get_or_404(db, CourseVersion, data.copy_assets_from)
        if source_version.course_id != course_id:
            raise HTTPException(status_code=400, detail="Source version belongs to a different course")
        total_size = db.scalar(
            select(func.coalesce(func.sum(Asset.file_size), 0)).where(
                Asset.version_id == data.copy_assets_from
            )
        )
        site = load_site(db)
        if total_size > site.max_total_bytes:
            raise HTTPException(status_code=400, detail=copy_over_limit(site))

    version = CourseVersion(
        course_id=course_id,
        info_md=data.info_md,
        info_html="",
        max_quiz_attempts=data.max_quiz_attempts,
        label=data.label,
    )
    _record_new(version, user.id)
    db.add(version)
    db.flush()

    new_id = version.id
    try:
        if data.copy_assets_from is not None:
            copy_version_assets(db, data.copy_assets_from, new_id, user.id)
        # Render info_md after assets are in place so asset references resolve
        version.info_html = render_with_assets(db, new_id, data.info_md)
        sync_asset_references(db, new_id, [data.info_md], {"info_version_id": new_id})
        db.commit()
    except Exception:
        db.rollback()
        shutil.rmtree(os.path.join(settings.asset_path, "courses", str(new_id)), ignore_errors=True)
        raise
    db.refresh(version)
    return _with_counts(db, version)


@router.post("/api/versions/{version_id}/duplicate", status_code=201, response_model=VersionResponse)
def duplicate_version(
    version_id: int,
    data: VersionDuplicateRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    lock_draft(db, version_id)                         # a settled source: edits wait for the copy
    source = get_or_404(db, CourseVersion, version_id)
    require_course_admin(db, user, source.course_id)
    if source.is_disabled:
        raise HTTPException(status_code=403, detail="Cannot duplicate a disabled version")

    # 1. Quota (parity with create_version; coalesce so an empty source is 0, not None)
    total_size = db.scalar(
        select(func.coalesce(func.sum(Asset.file_size), 0)).where(Asset.version_id == source.id)
    )
    site = load_site(db)
    if total_size > site.max_total_bytes:
        raise HTTPException(status_code=400, detail=copy_over_limit(site))

    # 2. Asset preflight — every referenced filename must have a backing Asset,
    #    BEFORE any disk write, so render_with_assets can't 422 mid-clone.
    referenced = collect_referenced_filenames(db, source)
    if referenced:
        existing = set(db.execute(
            select(Asset.filename).where(
                Asset.version_id == source.id,
                Asset.filename.in_(referenced),
            )
        ).scalars().all())
        missing = referenced - existing
        if missing:
            raise HTTPException(
                status_code=409,
                detail=f"Source references assets with no backing file: {', '.join(sorted(missing))}",
            )

    # 3. Insert the fresh draft; capture its id as a plain int for cleanup.
    new = CourseVersion(
        course_id=source.course_id,
        state="created",
        is_disabled=False,
        label=data.label,
        info_md=source.info_md,
        info_html="",
        max_quiz_attempts=source.max_quiz_attempts,
    )
    _record_new(new, user.id)
    db.add(new)
    db.flush()
    new_id = new.id

    # 4. Copy assets, render info, clone tree, commit — all under cleanup.
    try:
        copy_version_assets(db, source.id, new.id, user.id)
        new.info_md = move_own_addresses(new.info_md, source.id, new.id, settings.base_url, settings.base_url)
        new.info_html = render_with_assets(db, new.id, new.info_md)
        sync_asset_references(db, new.id, [new.info_md], {"info_version_id": new.id})
        clone_version_content(db, source, new, user.id)
        db.commit()
    except Exception:
        db.rollback()
        shutil.rmtree(
            os.path.join(settings.asset_path, "courses", str(new_id)),
            ignore_errors=True,
        )
        raise

    # 5. refresh + return OUTSIDE the try — a post-commit refresh failure must
    #    NOT trigger the abort rmtree on an already-committed version's files.
    db.refresh(new)
    return _with_counts(db, new)


@router.patch("/api/versions/{version_id}", response_model=VersionResponse)
def update_version(
    version_id: int,
    data: VersionUpdate,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
    base: int | None = Depends(read_base),
):
    lock_draft(db, version_id)                         # before the version is read
    version = get_or_404(db, CourseVersion, version_id)
    require_course_admin(db, user, version.course_id)
    check_base(db, version, base, user.id, "settings")
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="Version is disabled")
    if version.state != "created":
        raise HTTPException(status_code=409, detail="Can only edit version meta in 'created' state")

    updates = {k: v for k, v in data.model_dump(exclude_unset=True).items() if v is not None}
    if not updates:
        return _with_counts(db, version)
    if "info_md" in updates:
        # references first, the version row last (lock order)
        info_html = render_with_assets(db, version.id, updates["info_md"])
        sync_asset_references(db, version.id, [updates["info_md"]], {"info_version_id": version.id})
        advisory.interleave_hook("version_info")
        version.info_md = updates["info_md"]
        version.info_html = info_html
    if "max_quiz_attempts" in updates:
        version.max_quiz_attempts = updates["max_quiz_attempts"]
    if "label" in updates:
        version.label = updates["label"]

    bump_content_updated_at(version)
    raise_numbers(version, version, user.id, datetime.now(timezone.utc))
    db.commit()
    db.refresh(version)
    return _with_counts(db, version)


@router.post("/api/versions/{version_id}/render", response_model=VersionRenderResponse)
def render_version_md(
    version_id: int,
    data: VersionRenderRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    version = get_or_404(db, CourseVersion, version_id)
    require_course_admin(db, user, version.course_id)
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="Version is disabled")
    return VersionRenderResponse(html=render_with_assets(db, version.id, data.content_md))


def _course_of(db: Session, version_id: int) -> int:
    """The version's course for an admin check before a lock; loads no row."""
    course_id = db.scalar(select(CourseVersion.course_id).where(CourseVersion.id == version_id))
    if course_id is None:
        raise HTTPException(status_code=404, detail="CourseVersion not found")
    return course_id


def block_counts(db: Session, version_ids: list[int]) -> dict[int, tuple[int, int]]:
    """version id -> (blocks, published blocks), in one grouped query."""
    if not version_ids:
        return {}
    rows = db.execute(
        select(Block.version_id, func.count(), func.count(Block.published_at))
        .where(Block.version_id.in_(version_ids)).group_by(Block.version_id)
    )
    return {vid: (total, published) for vid, total, published in rows}


def counted_version(version: CourseVersion, counts: dict[int, tuple[int, int]], **extra) -> VersionResponse:
    total, published = counts.get(version.id, (0, 0))
    return VersionResponse.model_validate(version).model_copy(
        update={"block_count": total, "published_block_count": published, **extra})


def _with_counts(db: Session, version: CourseVersion) -> VersionResponse:
    return counted_version(version, block_counts(db, [version.id]))


@router.get("/api/courses/{course_id}/versions", response_model=list[VersionResponse])
def list_versions(course_id: int, limit: int = 100, offset: int = 0, db: Session = Depends(get_db),
                  user: User = Depends(snapshot_user)):
    get_or_404(db, Course, course_id)
    is_admin = user.is_superuser or bool(db.scalar(select(exists().where(
        CourseAdmin.user_id == user.id,
        CourseAdmin.course_id == course_id,
    ))))
    if is_admin:
        versions = db.execute(
            select(CourseVersion)
            .where(CourseVersion.course_id == course_id)
            .order_by(CourseVersion.created_at.desc(), CourseVersion.id.desc())
            .offset(offset)
            .limit(limit)
        ).scalars().all()
        names = names_for(db, versions, [TREE])
        counts = block_counts(db, [v.id for v in versions])
        return [counted_version(v, counts, tree_change=ChangeMark(**mark_json(v, names, TREE))) for v in versions]

    # Teacher path: only versions pinned by a RunTeacher row of this user on
    # any run of this course. Returned id ASC (oldest first) — distinct
    # ordering from the admin DESC view so the UI can branch cleanly.
    if not has_run_teacher_on_course(db, user, course_id):
        raise HTTPException(status_code=403, detail="Access denied")
    versions = db.scalars(
        select(CourseVersion)
        .where(
            CourseVersion.course_id == course_id,
            CourseVersion.id.in_(
                select(Run.version_id)
                .select_from(Run)
                .join(RunTeacher, RunTeacher.run_id == Run.id)
                .where(RunTeacher.user_id == user.id)
            ),
        )
        .order_by(CourseVersion.id.asc())
    ).all()
    counts = block_counts(db, [v.id for v in versions])
    # Teachers never learn of unpublished blocks.
    return [counted_version(v, counts, block_count=counts.get(v.id, (0, 0))[1]) for v in versions]


def _check_block(db: Session, block: Block) -> None:
    """Today's publish checks, for one block; its question rows are locked first, ascending (D12)."""
    db.execute(
        select(Question.id)
        .join(Item, Item.id == Question.item_id)
        .join(Sequence, Sequence.id == Item.sequence_id)
        .where(Sequence.block_id == block.id)
        .order_by(Question.id)
        .with_for_update(of=Question)
    ).all()

    # C4: the block must have at least one sequence
    if db.scalar(select(Sequence.id).where(Sequence.block_id == block.id).limit(1)) is None:
        raise HTTPException(
            status_code=409,
            detail=f"Block '{block.title}' has no sequences. Every block must have at least one sequence to publish.",
        )

    # Every sequence must have at least one item
    sequences = db.execute(
        select(Sequence).where(Sequence.block_id == block.id).order_by(Sequence.order, Sequence.id)
    ).scalars().all()
    for seq in sequences:
        if db.scalar(select(Item.id).where(Item.sequence_id == seq.id).limit(1)) is None:
            raise HTTPException(
                status_code=409,
                detail=f"Sequence '{seq.title}' has no items. Every sequence must have at least one item to publish.",
            )

    # Validate quiz completeness
    quiz_items = db.execute(
        select(Item)
        .join(Sequence, Sequence.id == Item.sequence_id)
        .where(Sequence.block_id == block.id, Item.type == "quiz")
    ).scalars().all()
    for item in quiz_items:
        questions = db.execute(select(Question).where(Question.item_id == item.id)).scalars().all()
        if not questions:
            raise HTTPException(
                status_code=409,
                detail=f"Quiz '{item.title}' has no questions. Every quiz must have at least one question to publish.",
            )
        for q in questions:
            if q.type in ("single_choice", "multiple_choice"):
                options = db.execute(
                    select(AnswerOption).where(AnswerOption.question_id == q.id)
                ).scalars().all()
                if len(options) < 2:
                    raise HTTPException(
                        status_code=409,
                        detail=f"Question '{q.text_md[:50]}' needs at least 2 options to publish.",
                    )
                correct_count = sum(1 for o in options if o.is_correct)
                if correct_count == 0:
                    raise HTTPException(
                        status_code=409,
                        detail=f"Question '{q.text_md[:50]}' needs at least one correct option to publish.",
                    )
                if q.type == "single_choice" and correct_count != 1:
                    raise HTTPException(
                        status_code=409,
                        detail=f"Single-choice question '{q.text_md[:50]}' must have exactly one correct option.",
                    )
            elif q.type == "numeric_answer":
                if q.correct_numeric is None:
                    raise HTTPException(
                        status_code=409,
                        detail=f"Question '{q.text_md[:50]}' is missing correct_numeric to publish.",
                    )
                if q.precision is None:
                    raise HTTPException(
                        status_code=409,
                        detail=f"Question '{q.text_md[:50]}' is missing precision to publish.",
                    )
            elif q.type == "text_answer":
                if not (q.correct_text or "").strip():
                    raise HTTPException(
                        status_code=409,
                        detail=f"Question '{q.text_md[:50]}' is missing correct_text to publish.",
                    )
                if q.text_kind == "math" and (problem := settings_problem(q.correct_text, q.formula)):
                    raise HTTPException(status_code=409, detail=f"Question '{q.text_md[:50]}': {problem}")
            elif q.type == "drag_and_drop":
                picture = q.board["background"]
                phrase = publish_problem(
                    q.board, picture is not None and file_exists(db, block.version_id, picture["file"]))
                if phrase:
                    raise HTTPException(status_code=409, detail=f"Question '{q.text_md[:50]}' {phrase}.")


def _render_block(db: Session, version: CourseVersion, block: Block) -> None:
    """Re-render the block's markdown against the current files; a missing file answers 422."""
    items = db.execute(
        select(Item)
        .join(Sequence, Sequence.id == Item.sequence_id)
        .where(Sequence.block_id == block.id)
        .order_by(Item.id)
    ).scalars().all()
    for item in items:
        if item.type == "interactive_app":
            # Its script reference belongs to the item route; the markdown sync would wipe it.
            continue
        item.content_html = render_with_assets(db, version.id, item.content_md)
        sync_asset_references(db, version.id, [item.content_md], {"item_id": item.id})

    questions = db.execute(
        select(Question)
        .join(Item, Item.id == Question.item_id)
        .join(Sequence, Sequence.id == Item.sequence_id)
        .where(Sequence.block_id == block.id)
        .order_by(Question.id)
        .execution_options(populate_existing=True)
    ).scalars().all()
    for q in questions:
        q.text_html = render_with_assets(db, version.id, q.text_md)
        q.explanation_html = render_with_assets(db, version.id, q.explanation_md)
        if q.board is not None:
            q.board = render_board(without_html(q.board))   # a new dict: the JSON column tracks assignment only
            refresh_frame(db, version.id, q)
        sync_question_references(db, version.id, q)

    block.info_html = render_markdown(block.info or "")
    sync_asset_references(db, version.id, [block.info], {"block_id": block.id})
    options = db.execute(
        select(AnswerOption)
        .join(Question, Question.id == AnswerOption.question_id)
        .join(Item, Item.id == Question.item_id)
        .join(Sequence, Sequence.id == Item.sequence_id)
        .where(Sequence.block_id == block.id)
    ).scalars()
    for option in options:
        option.text = option.text                      # the setter re-renders text_html


@router.post("/api/blocks/{block_id}/publish", response_model=VersionResponse)
def publish_block(block_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user),
                  base: int | None = Depends(read_base), settings_base: int | None = Depends(read_settings_base)):
    block = get_or_404(db, Block, block_id)
    require_course_admin(db, user, _course_of(db, block.version_id))   # before the lock
    lock_draft(db, block.version_id)                   # the version's lock, then fresh reads
    block = get_or_404(db, Block, block_id)
    version = get_or_404(db, CourseVersion, block.version_id)
    require_course_admin(db, user, version.course_id)
    check_base(db, block, base, user.id, "block", TREE)
    start = last_published_order(db, version.id)
    first = db.scalar(select(Block.id).where(
        Block.version_id == version.id, Block.published_at.is_not(None)).limit(1)) is None
    if first:                                          # its publish freezes the settings
        check_base(db, version, settings_base, user.id, "settings")
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="Version is disabled")
    if version.state == "archived":
        raise HTTPException(status_code=409, detail=ARCHIVED)
    if block.published_at is not None:
        raise HTTPException(status_code=409, detail="This block is already published.")
    blocks = db.execute(
        select(Block).where(Block.version_id == version.id).order_by(Block.order, Block.id)
    ).scalars().all()
    position, nxt = next((n, b) for n, b in enumerate(blocks, start=1) if b.published_at is None)
    if nxt.id != block.id:
        raise HTTPException(status_code=409, detail=f'Publish block {position} "{nxt.title}" first.')

    _check_block(db, block)
    _render_block(db, version, block)
    now = datetime.now(timezone.utc)
    block.order = start + 1
    block.published_at = now
    db.flush()                                         # the block before the version row

    if first:
        info_html = render_with_assets(db, version.id, version.info_md)
        sync_asset_references(db, version.id, [version.info_md], {"info_version_id": version.id})
        version.info_html = info_html
        version.state = "published"
        version.published_at = version.published_at or now   # an old version published empty keeps its date
    bump_content_updated_at(version)                   # what students see changed
    db.commit()
    db.refresh(version)
    return _with_counts(db, version)


@router.post("/api/versions/{version_id}/archive", response_model=VersionResponse)
def archive_version(version_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    require_main_admin(db, user, _course_of(db, version_id))   # before the lock
    lock_draft(db, version_id)                         # no publish, unpublish or save lands meanwhile
    version = get_or_404(db, CourseVersion, version_id)
    require_main_admin(db, user, version.course_id)
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="Version is disabled")
    if version.state != "published":
        raise HTTPException(status_code=409, detail=f"Cannot archive version in '{version.state}' state")
    version.state = "archived"
    version.archived_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(version)
    return _with_counts(db, version)


RUNS_USE_IT = "Runs use this version, so it cannot be deleted."
NOT_PUBLISHED = "This block is not published."
NOT_LAST = "Only the last published block can be unpublished."
MINI_PROJECT_STAYS = "A run has a mini-project for this block, so it stays published."
ONLY_BLOCK_STAYS = "Runs or students use this version, so its only published block stays published."


def _students_opened(db: Session, version: CourseVersion, block_id: int) -> int:
    """Users enrolled in the version with a state row in the block; admins and superusers never count."""
    items = select(Item.id).join(Sequence, Item.sequence_id == Sequence.id).where(Sequence.block_id == block_id)
    enrolled = select(StudentEnrollment.user_id).where(StudentEnrollment.version_id == version.id)
    admins = select(CourseAdmin.user_id).where(CourseAdmin.course_id == version.course_id)
    supers = select(User.id).where(User.is_superuser.is_(True))
    return db.scalar(select(func.count(func.distinct(UserItemState.user_id))).where(
        UserItemState.item_id.in_(items), UserItemState.user_id.in_(enrolled),
        UserItemState.user_id.not_in(admins), UserItemState.user_id.not_in(supers),
    ))


def _version_in_use(db: Session, version_id: int) -> bool:
    return bool(db.scalar(select(
        exists().where(Run.version_id == version_id) | exists().where(StudentEnrollment.version_id == version_id)
    )))


@router.post("/api/blocks/{block_id}/unpublish", response_model=VersionResponse)
def unpublish_block(block_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    block = get_or_404(db, Block, block_id)
    version = get_or_404(db, CourseVersion, block.version_id)
    require_main_admin(db, user, version.course_id)   # before any lock; checked again after them
    advisory.advisory_xact_lock(db, advisory.LOCK_NS_ENROLLMENT, version.course_id)   # runs and enrolments wait
    lock_draft(db, version.id)
    advisory.advisory_xact_lock(db, advisory.LOCK_NS_BLOCK, block_id)                 # first student rows wait
    block = get_or_404(db, Block, block_id)
    version = get_or_404(db, CourseVersion, block.version_id)
    require_main_admin(db, user, version.course_id)
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="Version is disabled")
    if version.state == "archived":
        raise HTTPException(status_code=409, detail=ARCHIVED)
    if block.published_at is None:
        raise HTTPException(status_code=409, detail=NOT_PUBLISHED)
    if block.order != last_published_order(db, version.id):
        raise HTTPException(status_code=409, detail=NOT_LAST)
    opened = _students_opened(db, version, block.id)
    if opened:
        who = "1 student has" if opened == 1 else f"{opened} students have"
        raise HTTPException(status_code=409, detail=f"{who} opened this block, so it stays published.")
    if db.scalar(select(exists().where(MiniProject.block_id == block.id))):
        raise HTTPException(status_code=409, detail=MINI_PROJECT_STAYS)
    others = db.scalar(select(exists().where(
        Block.version_id == version.id, Block.published_at.is_not(None), Block.id != block.id)))
    if not others and _version_in_use(db, version.id):
        raise HTTPException(status_code=409, detail=ONLY_BLOCK_STAYS)
    advisory.interleave_hook("unpublish_checked")
    block.published_at = None
    db.flush()                                         # the block before the version row
    if not others:
        version.state = "created"
        version.published_at = None
    bump_content_updated_at(version)
    db.commit()
    db.refresh(version)
    return _with_counts(db, version)


@router.delete("/api/versions/{version_id}", status_code=204)
def delete_version(version_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user),
                   base: int | None = Depends(read_base)):
    require_main_admin(db, user, _course_of(db, version_id))   # before the lock
    lock_draft(db, version_id)                         # as authoring writes, before any row
    version = get_or_404(db, CourseVersion, version_id)
    require_main_admin(db, user, version.course_id)
    check_base(db, version, base, user.id, "version", TREE)
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="Version is disabled")
    if version.state != "created":
        raise HTTPException(status_code=409, detail="Can only delete versions in 'created' state")
    if db.scalar(select(exists().where(Run.version_id == version.id))):
        raise HTTPException(status_code=409, detail=RUNS_USE_IT)
    db.delete(version)
    db.commit()
    shutil.rmtree(os.path.join(settings.asset_path, "courses", str(version_id)), ignore_errors=True)


@router.get("/api/versions/{version_id}/disable-impact", response_model=DisableImpactResponse)
def disable_impact(version_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    """The students who lose access if this version is disabled, for the confirm."""
    version = get_or_404(db, CourseVersion, version_id)
    require_main_admin(db, user, version.course_id)
    return DisableImpactResponse(
        students=db.scalar(select(func.count(func.distinct(StudentEnrollment.user_id)))
                           .join(User, User.id == StudentEnrollment.user_id)
                           .where(StudentEnrollment.version_id == version_id, User.is_disabled.is_(False))),
        runs=db.scalar(select(func.count()).where(Run.version_id == version_id)),
        ended_runs=db.scalar(select(func.count()).where(Run.version_id == version_id, Run.end_date < date.today())),
    )


@router.post("/api/versions/{version_id}/disable", response_model=VersionResponse)
def disable_version(version_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    course_id = _course_of(db, version_id)
    require_main_admin(db, user, course_id)            # before the locks
    lock_enrolments(db, course_id)                     # runs and enrolments wait
    lock_draft(db, version_id)                         # no publish, unpublish or save lands meanwhile
    version = get_or_404(db, CourseVersion, version_id)
    require_main_admin(db, user, version.course_id)
    today = date.today()
    active_run = db.execute(
        select(Run).where(
            Run.version_id == version_id,
            Run.is_published == True,  # noqa: E712
            Run.end_date >= today,
        ).limit(1)
    ).scalar_one_or_none()
    if active_run is not None:
        raise HTTPException(
            status_code=409,
            detail="Cannot disable version with active runs (published and not ended)",
        )
    version.is_disabled = True
    db.commit()
    db.refresh(version)
    return _with_counts(db, version)


@router.post("/api/versions/{version_id}/enable", response_model=VersionResponse)
def enable_version(version_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    course_id = _course_of(db, version_id)
    require_main_admin(db, user, course_id)
    lock_enrolments(db, course_id)
    version = get_or_404(db, CourseVersion, version_id)
    version.is_disabled = False
    db.commit()
    db.refresh(version)
    return _with_counts(db, version)
