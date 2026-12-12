"""Where a drag-and-drop board meets its picture file."""
import os
from urllib.parse import quote

from sqlalchemy import delete, exists, select
from sqlalchemy.orm import Session

from mathion.api.asset_refs import background_names, referenced_names
from mathion.api.assets import _asset_dir
from mathion.dnd.board import frame_of
from mathion.image_size import file_image_size
from mathion.models import Asset, AssetReference, Block, Item, Question, Sequence


def asset_path(version_id: int, filename: str) -> str:
    return os.path.join(_asset_dir(version_id), filename)


def picture_url(version_id: int, filename: str) -> str:
    """The address render_with_assets writes for a course file."""
    return f"/assets/{version_id}/{quote(filename)}"


def file_exists(db: Session, version_id: int, filename: str) -> bool:
    return bool(db.scalar(select(exists().where(Asset.version_id == version_id, Asset.filename == filename))))


def question_file_names(q: Question, version_id: int) -> set[str]:
    """Files the question's texts link, plus its board's picture."""
    return referenced_names([q.text_md, q.explanation_md], version_id) | background_names(q.board)


def sync_question_references(db: Session, version_id: int, q: Question) -> None:
    """The question's reference rows, made again from its texts and board."""
    db.execute(delete(AssetReference).where(AssetReference.question_id == q.id))
    names = question_file_names(q, version_id)
    if not names:
        return
    ids = db.scalars(select(Asset.id).where(Asset.version_id == version_id, Asset.filename.in_(names))).all()
    for asset_id in ids:
        db.add(AssetReference(asset_id=asset_id, question_id=q.id))


def picture_size(db: Session, version_id: int, filename: str) -> tuple[int, int] | None:
    """The size of a course file's picture; None when the file is gone or unreadable."""
    if not file_exists(db, version_id, filename):
        return None
    return file_image_size(asset_path(version_id, filename))


def board_with_frame(db: Session, version_id: int, board: dict) -> dict:
    """The board with its picture's current size as frame; unchanged when it cannot be read."""
    background = board.get("background")
    if not background:
        return board
    size = picture_size(db, version_id, background["file"])
    if size is None:
        return board
    frame = frame_of(size, board["frame"])
    return board if frame == board["frame"] else {**board, "frame": frame}


def refresh_frames_for_file(db: Session, version_id: int, filename: str) -> None:
    """Set the frame of every drag-and-drop question of the version whose picture is this file."""
    questions = db.execute(
        select(Question)
        .join(Item, Item.id == Question.item_id).join(Sequence, Sequence.id == Item.sequence_id)
        .join(Block, Block.id == Sequence.block_id)
        .where(Block.version_id == version_id, Question.board.is_not(None))
        .order_by(Question.id)
    ).scalars().all()
    for q in questions:
        if filename in background_names(q.board):
            refresh_frame(db, version_id, q)


def refresh_frame(db: Session, version_id: int, q: Question) -> None:
    """Set the question's frame from its picture, when readable."""
    if q.board is None:
        return
    board = board_with_frame(db, version_id, q.board)
    if board is not q.board:
        q.board = board                                # a new dict: the JSON column tracks assignment only
