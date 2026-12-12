"""Which texts use which course files, and which files a student may get (block publishing B5)."""
from sqlalchemy import delete, exists, or_, select
from sqlalchemy.orm import Session

from mathion.markdown import asset_names
from mathion.models import (
    Asset, AssetReference, Block, CourseVersion, Item, MiniProject, Question, Run, RunStudent, Sequence,
)


def referenced_names(texts: list[str | None], version_id: int, *, own_only: bool = False) -> set[str]:
    """File names the texts use: bare names (unless own_only) and the version's own addresses."""
    names: set[str] = set()
    for text in texts:
        names |= asset_names(text or "", version_id, own_only=own_only)
    return names


def background_names(board: dict | None) -> set[str]:
    """The board's picture file, if any."""
    background = (board or {}).get("background")
    return {background["file"]} if background else set()


def rebuild_version_references(db: Session, version_id: int) -> None:
    """Re-create every reference row of the version from its content; a name with no file is skipped."""
    files = dict(db.execute(select(Asset.filename, Asset.id).where(Asset.version_id == version_id)).all())
    db.execute(delete(AssetReference).where(
        AssetReference.asset_id.in_(select(Asset.id).where(Asset.version_id == version_id))))
    if not files:
        return                                         # no file, no reference to make

    def add(names: set[str], **owner) -> None:
        for name in sorted(names):
            if name in files:
                db.add(AssetReference(asset_id=files[name], **owner))

    info = db.scalar(select(CourseVersion.info_md).where(CourseVersion.id == version_id))
    add(referenced_names([info], version_id), info_version_id=version_id)
    for block_id, text in db.execute(select(Block.id, Block.info).where(Block.version_id == version_id)):
        add(referenced_names([text], version_id, own_only=True), block_id=block_id)
    items = db.execute(
        select(Item.id, Item.type, Item.content_md, Item.script_url)
        .join(Sequence, Sequence.id == Item.sequence_id).join(Block, Block.id == Sequence.block_id)
        .where(Block.version_id == version_id))
    for item_id, kind, content_md, script_url in items:
        if kind == "interactive_app":
            add({script_url} if script_url else set(), item_id=item_id)
        else:
            add(referenced_names([content_md], version_id), item_id=item_id)
    questions = db.execute(
        select(Question.id, Question.text_md, Question.explanation_md, Question.board)
        .join(Item, Item.id == Question.item_id).join(Sequence, Sequence.id == Item.sequence_id)
        .join(Block, Block.id == Sequence.block_id).where(Block.version_id == version_id))
    for question_id, text_md, explanation_md, board in questions:
        add(referenced_names([text_md, explanation_md], version_id) | background_names(board), question_id=question_id)
    db.flush()


def student_may_get(db: Session, version_id: int, asset_id: int) -> bool:
    """True when the version info or anything of a published block uses the file."""
    published = select(Block.id).where(Block.version_id == version_id, Block.published_at.is_not(None))
    items = select(Item.id).join(Sequence, Sequence.id == Item.sequence_id).where(Sequence.block_id.in_(published))
    questions = select(Question.id).where(Question.item_id.in_(items))
    return bool(db.scalar(select(exists().where(
        AssetReference.asset_id == asset_id,
        or_(
            AssetReference.info_version_id == version_id,
            AssetReference.block_id.in_(published),
            AssetReference.item_id.in_(items),
            AssetReference.question_id.in_(questions),
        ),
    ))))


def mini_project_links(db: Session, user_id: int, version_id: int, filename: str) -> bool:
    """True when a mini-project the student sees links the file by the version's own address."""
    texts = db.scalars(
        select(MiniProject.assignment_md)
        .join(Run, Run.id == MiniProject.run_id)
        .join(RunStudent, RunStudent.run_id == Run.id)
        .join(Block, Block.id == MiniProject.block_id)
        .where(
            Run.version_id == version_id,
            Run.is_published.is_(True),
            RunStudent.user_id == user_id,
            MiniProject.is_published.is_(True),
            Block.published_at.is_not(None),
            MiniProject.assignment_md.contains(f"/assets/{version_id}/", autoescape=True),  # parse only likely texts
        ))
    return any(filename in asset_names(text, version_id, own_only=True) for text in texts)
