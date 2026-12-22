from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from mathion.api.block_state import block_mode, block_of_item, require_restructurable
from mathion.api.change_marks import CHANGED_ELSEWHERE, check_base, raise_numbers, read_base
from mathion.api.dnd_files import board_with_frame, file_exists, picture_size, sync_question_references
from mathion.api.draft_lock import lock_draft
from mathion.api import advisory
from mathion.api.text_utils import bump_content_updated_at
from mathion.api.lookups import INT4_MAX, get_or_404
from mathion.api.authz import require_course_admin
from mathion.api.asset_render import render_with_assets
from mathion.database import get_db
from mathion.dnd.board import IMAGE_EXTENSIONS, BoardError, new_board, render_board
from mathion.dnd.score import publish_problem
from mathion.dnd.write import (
    PUBLISHED_PICTURE, BackgroundWrite, BoardWrite, OutOfDate, Stale, apply_write, published_problem,
)
from mathion.dependencies import get_current_user
from mathion.formula.calc import _SPACE
from mathion.formula.check import clean_formula, default_formula, settings_problem, shape_problem
from mathion.models import AnswerOption, Block, CourseVersion, Item, Question, Sequence
from mathion.models_auth import User
from mathion.schemas import OptionCreate, OptionResponse, OptionUpdate, QuestionCreate, QuestionResponse, QuestionUpdate, ReorderRequest

router = APIRouter(tags=["questions"])

_QUESTION_EDITABLE_PUBLISHED = {"text_md", "explanation_md", "correct_numeric", "precision", "correct_text", "formula"}
_OPTION_EDITABLE_PUBLISHED = {"text", "is_correct"}


def _apply_kind(question: Question, sent_formula: bool) -> None:
    """The kind and formula rules after any write; a 422 names what is wrong."""
    if question.text_kind != "plain" and question.type != "text_answer":
        raise HTTPException(status_code=422, detail="Only a text answer can be a maths or chemical formula.")
    if question.text_kind != "math":
        if sent_formula and question.formula is not None:
            raise HTTPException(status_code=422, detail="Only a maths formula question has formula settings.")
        question.formula = None
        return
    if question.formula is None:
        question.formula = default_formula(question.correct_text or "")
    problem = shape_problem(question.formula)
    if problem is None and (question.correct_text or "").strip(_SPACE):
        problem = settings_problem(question.correct_text, question.formula)
    if problem is not None:
        raise HTTPException(status_code=422, detail=problem)
    question.formula = clean_formula(question.formula)


def _get_version_for_item(db: Session, item_id: int) -> tuple[Item, CourseVersion]:
    item = get_or_404(db, Item, item_id)
    seq = get_or_404(db, Sequence, item.sequence_id)
    block = get_or_404(db, Block, seq.block_id)
    version = get_or_404(db, CourseVersion, block.version_id)
    return item, version


def _get_version_for_question(db: Session, question_id: int) -> tuple[Question, CourseVersion]:
    question = get_or_404(db, Question, question_id)
    item = get_or_404(db, Item, question.item_id)
    seq = get_or_404(db, Sequence, item.sequence_id)
    block = get_or_404(db, Block, seq.block_id)
    version = get_or_404(db, CourseVersion, block.version_id)
    return question, version


def _get_version_for_option(db: Session, option_id: int) -> tuple[AnswerOption, CourseVersion]:
    option = get_or_404(db, AnswerOption, option_id)
    question = get_or_404(db, Question, option.question_id)
    item = get_or_404(db, Item, question.item_id)
    seq = get_or_404(db, Sequence, item.sequence_id)
    block = get_or_404(db, Block, seq.block_id)
    version = get_or_404(db, CourseVersion, block.version_id)
    return option, version


def _check_item(db: Session, item_id: int, base: int | None, user: User) -> None:
    """A quiz write is checked against its item."""
    check_base(db, db.get(Item, item_id), base, user.id, "item")


def _raise_item(db: Session, version: CourseVersion, item_id: int, user: User) -> None:
    """A quiz write changes its item and its block."""
    item = db.get(Item, item_id)
    raise_numbers(version, item, user.id, datetime.now(timezone.utc), block=block_of_item(db, item))


def _block_mode_of_item(db: Session, version: CourseVersion, item_id: int):
    return block_mode(version, block_of_item(db, db.get(Item, item_id)))


def _require_restructurable(db: Session, version: CourseVersion, item_id: int) -> None:
    require_restructurable(version, block_of_item(db, db.get(Item, item_id)))


def _lock_question(db: Session, question_id: int) -> Question:
    """5d D12: serialise every write to one question's answer rows (create,
    correctness change, delete, reorder, and deleting the question itself;
    ancestor deletes reach the answer rows only through the database cascade,
    after the question row — see Question.options passive_deletes).
    Taken BEFORE any answer row is written: a writer holding answer rows while
    waiting for the question row would deadlock against a correctness change,
    which holds the question and then clears the other marks.
    populate_existing refreshes a row this session already holds."""
    question = db.execute(
        select(Question)
        .where(Question.id == question_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if question is None:
        raise HTTPException(status_code=404, detail="Question not found")
    # Through the module attribute, so the concurrency tests' monkeypatch applies.
    advisory.interleave_hook("option_after_question_lock")
    return question


def _clear_other_correct(db: Session, question_id: int, keep_id: int) -> None:
    """A single-choice question has one correct answer: the one just marked."""
    db.execute(
        update(AnswerOption)
        .where(
            AnswerOption.question_id == question_id,
            AnswerOption.id != keep_id,
            AnswerOption.is_correct.is_(True),   # touch (and lock) only the marks that change
        )
        .values(is_correct=False)
    )


@router.post("/api/items/{item_id}/questions", status_code=201, response_model=QuestionResponse)
def create_question(item_id: int, data: QuestionCreate, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    item, version = _get_version_for_item(db, item_id)
    lock_draft(db, version.id)                         # the draft's write lock, then fresh reads
    item, version = _get_version_for_item(db, item_id)
    require_course_admin(db, user, version.course_id)
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="Version is disabled")
    _require_restructurable(db, version, item_id)
    if item.type != "quiz":
        raise HTTPException(status_code=409, detail="Can only add questions to quiz items")

    current_max_order = db.scalar(select(func.max(Question.order)).where(Question.item_id == item_id)) or 0
    if current_max_order >= INT4_MAX:
        raise HTTPException(
            status_code=409,
            detail="Cannot add another question: the order sequence is exhausted.",
        )
    next_order = current_max_order + 1
    text_html = render_with_assets(db, version.id, data.text_md)
    explanation_html = render_with_assets(db, version.id, data.explanation_md)
    question = Question(
        item_id=item_id,
        text_md=data.text_md,
        text_html=text_html,
        type=data.type,
        order=next_order,
        explanation_md=data.explanation_md,
        explanation_html=explanation_html,
        correct_numeric=data.correct_numeric,
        precision=data.precision,
        correct_text=data.correct_text,
        board=new_board() if data.type == "drag_and_drop" else None,
        text_kind=data.text_kind,
        formula=data.formula,
    )
    _apply_kind(question, data.formula is not None)
    db.add(question)
    db.flush()
    sync_question_references(db, version.id, question)
    _raise_item(db, version, item_id, user)
    bump_content_updated_at(version)                   # after the item: the version row is written last
    db.commit()
    db.refresh(question)
    return question


@router.get("/api/items/{item_id}/questions", response_model=list[QuestionResponse])
def list_questions(item_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    item, version = _get_version_for_item(db, item_id)
    require_course_admin(db, user, version.course_id)
    questions = db.execute(
        select(Question).where(Question.item_id == item_id).order_by(Question.order, Question.id)
    ).scalars().all()
    return questions


@router.patch("/api/questions/{question_id}", response_model=QuestionResponse)
def update_question(question_id: int, data: QuestionUpdate, db: Session = Depends(get_db), user: User = Depends(get_current_user),
                    base: int | None = Depends(read_base)):
    question, version = _get_version_for_question(db, question_id)
    lock_draft(db, version.id)                         # the draft's write lock, then fresh reads
    question, version = _get_version_for_question(db, question_id)
    require_course_admin(db, user, version.course_id)
    _check_item(db, question.item_id, base, user)
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="Version is disabled")
    mode = _block_mode_of_item(db, version, question.item_id)
    if mode == "archived":
        raise HTTPException(status_code=409, detail="Cannot edit questions in archived versions")

    updates = data.model_dump(exclude_unset=True)
    if mode == "published":
        disallowed = set(updates.keys()) - _QUESTION_EDITABLE_PUBLISHED
        if disallowed:
            raise HTTPException(status_code=409, detail=f"Cannot edit {disallowed} in published state")

    was_math = question.text_kind == "math"
    for field, value in updates.items():
        setattr(question, field, value)
    if "text_kind" in updates and "formula" not in updates and (question.text_kind == "math") != was_math:
        question.formula = None                        # leaving maths drops the settings, entering fills them
    if question.type == "text_answer" and not (question.correct_text or "").strip():
        raise HTTPException(status_code=422, detail="correct_text cannot be empty for text_answer questions")
    _apply_kind(question, "formula" in updates)        # before any query, so nothing unchecked is flushed

    if "text_md" in updates:
        question.text_html = render_with_assets(db, version.id, question.text_md)
    if "explanation_md" in updates:
        question.explanation_html = render_with_assets(db, version.id, question.explanation_md)
    if "text_md" in updates or "explanation_md" in updates:
        sync_question_references(db, version.id, question)

    # Validate invariants after update (prevent breaking published quiz)
    if question.type == "numeric_answer" and question.correct_numeric is None:
        raise HTTPException(status_code=422, detail="correct_numeric cannot be null for numeric_answer questions")

    _raise_item(db, version, question.item_id, user)
    if "text_md" in updates or "explanation_md" in updates:
        bump_content_updated_at(version)               # after the item: the version row is written last
    db.commit()
    db.refresh(question)
    return question


OUT_OF_DATE = "This page is out of date. Reload it to remove the picture."


def _new_picture(db: Session, version_id: int, board: dict) -> dict:
    """The board with the frame of a newly picked picture; 422 when it is not a readable picture file."""
    name = board["background"]["file"]
    if "." not in name or name.rsplit(".", 1)[1].lower() not in IMAGE_EXTENSIONS:
        raise HTTPException(status_code=422, detail="The picture must be a png, jpg, jpeg or gif course file.")
    if not file_exists(db, version_id, name):
        raise HTTPException(status_code=422, detail=f"There is no course file named '{name}' in this version.")
    size = picture_size(db, version_id, name)
    if size is None:
        raise HTTPException(status_code=422, detail="This picture cannot be read.")
    return {**board, "frame": {"width": size[0], "height": size[1]}}


@router.patch("/api/questions/{question_id}/board", response_model=QuestionResponse)
def write_board(question_id: int, w: BoardWrite, db: Session = Depends(get_db),
                user: User = Depends(get_current_user), base: int | None = Depends(read_base)):
    question, version = _get_version_for_question(db, question_id)
    lock_draft(db, version.id)                         # the draft's write lock, then fresh reads
    question, version = _get_version_for_question(db, question_id)
    require_course_admin(db, user, version.course_id)
    if base is None:
        raise HTTPException(status_code=400, detail="A board write needs the X-Mathion-Base header")
    _check_item(db, question.item_id, base, user)
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="Version is disabled")
    mode = _block_mode_of_item(db, version, question.item_id)
    if mode == "archived":
        raise HTTPException(status_code=409, detail="Cannot edit questions in archived versions")
    if question.type != "drag_and_drop":
        raise HTTPException(status_code=409, detail="Only drag-and-drop questions have a board")

    question = _lock_question(db, question_id)
    old = question.board
    # A published picture is never removed, whatever page asks.
    if mode == "published" and isinstance(w, BackgroundWrite) and w.value is None and old.get("background"):
        raise HTTPException(status_code=422, detail=PUBLISHED_PICTURE)
    try:
        new = apply_write(old, w)
    except Stale:
        raise HTTPException(status_code=409, detail=CHANGED_ELSEWHERE) from None
    except OutOfDate:
        raise HTTPException(status_code=409, detail=OUT_OF_DATE) from None
    except BoardError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    if new is None:
        return question                                # the same part is already saved

    old_file = (old.get("background") or {}).get("file")
    if new["background"] is not None and new["background"]["file"] != old_file:
        new = _new_picture(db, version.id, new)
    else:
        new = board_with_frame(db, version.id, new)    # keeps the frame when the file cannot be read
    if mode == "published":
        problem = published_problem(old, new)
        if problem is None:
            picture = new["background"]
            phrase = publish_problem(new, picture is not None and file_exists(db, version.id, picture["file"]))
            problem = f"This question {phrase}." if phrase else None
        if problem:
            raise HTTPException(status_code=422, detail=problem)

    question.board = render_board(new)                 # a new dict: the JSON column tracks assignment only
    sync_question_references(db, version.id, question)
    _raise_item(db, version, question.item_id, user)
    bump_content_updated_at(version)                   # after the item: the version row is written last
    db.commit()
    db.refresh(question)
    return question


@router.delete("/api/questions/{question_id}", status_code=204)
def delete_question(question_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user),
                    base: int | None = Depends(read_base)):
    question, version = _get_version_for_question(db, question_id)
    lock_draft(db, version.id)                         # the draft's write lock, then fresh reads
    question, version = _get_version_for_question(db, question_id)
    require_course_admin(db, user, version.course_id)
    _check_item(db, question.item_id, base, user)
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="Version is disabled")
    _require_restructurable(db, version, question.item_id)
    # Lock first, so the delete serialises with correctness changes (D12); the
    # database cascade then removes the answer rows after the question row.
    _lock_question(db, question_id)
    db.delete(question)
    _raise_item(db, version, question.item_id, user)
    db.commit()


@router.post("/api/items/{item_id}/questions/reorder")
def reorder_questions(item_id: int, data: ReorderRequest, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    item, version = _get_version_for_item(db, item_id)
    lock_draft(db, version.id)                         # the draft's write lock, then fresh reads
    item, version = _get_version_for_item(db, item_id)
    require_course_admin(db, user, version.course_id)
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="Version is disabled")
    _require_restructurable(db, version, item_id)

    # Validate: all children must be present, no duplicate orders
    incoming_ids = {e.id for e in data.order}
    incoming_orders = [e.order for e in data.order]
    if len(set(incoming_orders)) != len(incoming_orders):
        raise HTTPException(status_code=400, detail="Duplicate order values in request")
    real_ids = set(db.scalars(select(Question.id).where(Question.item_id == item_id)).all())
    if incoming_ids != real_ids:
        raise HTTPException(status_code=400, detail="Reorder list must include every question in this item")

    for entry in sorted(data.order, key=lambda e: e.id):   # id order, one lock order
        q = db.get(Question, entry.id)
        q.order = entry.order
    _raise_item(db, version, item_id, user)
    db.commit()
    return {"status": "ok"}


@router.post("/api/questions/{question_id}/options", status_code=201, response_model=OptionResponse)
def create_option(question_id: int, data: OptionCreate, db: Session = Depends(get_db), user: User = Depends(get_current_user),
                  base: int | None = Depends(read_base)):
    question, version = _get_version_for_question(db, question_id)
    lock_draft(db, version.id)                         # the draft's write lock, then fresh reads
    question, version = _get_version_for_question(db, question_id)
    require_course_admin(db, user, version.course_id)
    if data.is_correct and question.type == "single_choice":   # it would clear another correct answer
        _check_item(db, question.item_id, base, user)
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="Version is disabled")
    _require_restructurable(db, version, question.item_id)
    if question.type not in ("single_choice", "multiple_choice"):
        raise HTTPException(status_code=409, detail="Options are only for choice-type questions")

    question = _lock_question(db, question_id)
    current_max_order = db.scalar(select(func.max(AnswerOption.order)).where(AnswerOption.question_id == question_id)) or 0
    if current_max_order >= INT4_MAX:
        raise HTTPException(
            status_code=409,
            detail="Cannot add another option: the order sequence is exhausted.",
        )
    option = AnswerOption(
        question_id=question_id,
        text=data.text,
        is_correct=data.is_correct,
        order=current_max_order + 1,
    )
    db.add(option)
    db.flush()
    if option.is_correct and question.type == "single_choice":
        _clear_other_correct(db, question_id, option.id)
    _raise_item(db, version, question.item_id, user)
    db.commit()
    db.refresh(option)
    return option


@router.get("/api/questions/{question_id}/options", response_model=list[OptionResponse])
def list_options(question_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    question, version = _get_version_for_question(db, question_id)
    require_course_admin(db, user, version.course_id)
    options = db.execute(
        select(AnswerOption).where(AnswerOption.question_id == question_id).order_by(AnswerOption.order, AnswerOption.id)
    ).scalars().all()
    return options


@router.patch("/api/options/{option_id}", response_model=OptionResponse)
def update_option(option_id: int, data: OptionUpdate, db: Session = Depends(get_db), user: User = Depends(get_current_user),
                  base: int | None = Depends(read_base)):
    option, version = _get_version_for_option(db, option_id)
    lock_draft(db, version.id)                         # the draft's write lock, then fresh reads
    option, version = _get_version_for_option(db, option_id)
    require_course_admin(db, user, version.course_id)
    _check_item(db, db.get(Question, option.question_id).item_id, base, user)
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="Version is disabled")
    mode = _block_mode_of_item(db, version, db.get(Question, option.question_id).item_id)
    if mode == "archived":
        raise HTTPException(status_code=409, detail="Cannot edit options in archived versions")

    updates = data.model_dump(exclude_unset=True)
    if mode == "published":
        disallowed = set(updates.keys()) - _OPTION_EDITABLE_PUBLISHED
        if disallowed:
            raise HTTPException(status_code=409, detail=f"Cannot edit {disallowed} in published state")

    question = None
    if "is_correct" in updates:
        question = _lock_question(db, option.question_id)
        option = db.execute(
            select(AnswerOption)
            .where(AnswerOption.id == option_id)
            .execution_options(populate_existing=True)
        ).scalar_one_or_none()
        if option is None:
            raise HTTPException(status_code=404, detail="Option not found")

    for field, value in updates.items():
        setattr(option, field, value)

    if question is not None:
        if option.is_correct:
            if question.type == "single_choice":
                db.flush()
                _clear_other_correct(db, question.id, option.id)
        else:
            # Cannot remove the last correct option (autoflush sends ours first).
            correct_count = db.scalar(
                select(func.count()).select_from(AnswerOption).where(
                    AnswerOption.question_id == option.question_id,
                    AnswerOption.is_correct.is_(True),
                )
            )
            if correct_count == 0:
                raise HTTPException(status_code=422, detail="At least one option must be correct")

    _raise_item(db, version, db.get(Question, option.question_id).item_id, user)
    db.commit()
    db.refresh(option)
    return option


@router.delete("/api/options/{option_id}", status_code=204)
def delete_option(option_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user),
                  base: int | None = Depends(read_base)):
    option, version = _get_version_for_option(db, option_id)
    lock_draft(db, version.id)                         # the draft's write lock, then fresh reads
    option, version = _get_version_for_option(db, option_id)
    require_course_admin(db, user, version.course_id)
    _check_item(db, db.get(Question, option.question_id).item_id, base, user)
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="Version is disabled")
    _require_restructurable(db, version, db.get(Question, option.question_id).item_id)
    _lock_question(db, option.question_id)   # D12 lock order
    option = db.execute(
        select(AnswerOption).where(AnswerOption.id == option_id).execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if option is None:
        raise HTTPException(status_code=404, detail="Option not found")
    db.delete(option)
    _raise_item(db, version, db.get(Question, option.question_id).item_id, user)
    db.commit()


@router.post("/api/questions/{question_id}/options/reorder")
def reorder_options(question_id: int, data: ReorderRequest, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    question, version = _get_version_for_question(db, question_id)
    lock_draft(db, version.id)                         # the draft's write lock, then fresh reads
    question, version = _get_version_for_question(db, question_id)
    require_course_admin(db, user, version.course_id)
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="Version is disabled")
    _require_restructurable(db, version, question.item_id)
    _lock_question(db, question_id)   # D12 lock order; the id check below then sees a settled set

    incoming_ids = {e.id for e in data.order}
    incoming_orders = [e.order for e in data.order]
    if len(set(incoming_orders)) != len(incoming_orders):
        raise HTTPException(status_code=400, detail="Duplicate order values in request")
    real_ids = set(db.scalars(select(AnswerOption.id).where(AnswerOption.question_id == question_id)).all())
    if incoming_ids != real_ids:
        raise HTTPException(status_code=400, detail="Reorder list must include every option in this question")

    for entry in sorted(data.order, key=lambda e: e.id):   # id order, one lock order
        opt = db.get(AnswerOption, entry.id)
        opt.order = entry.order
    _raise_item(db, version, question.item_id, user)
    db.commit()
    return {"status": "ok"}
