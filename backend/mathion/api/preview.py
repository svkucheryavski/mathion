"""Live preview: a version's student content for its course admins, any state, nothing saved."""
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from mathion.api.formula_refusal import refuse_unreadable
from mathion.api.content import build_version_content
from mathion.api.lookups import get_or_404
from mathion.database import get_db
from mathion.dependencies import get_current_user
from mathion.models import AnswerOption, Block, CourseAdmin, CourseVersion, Item, Question, Sequence
from mathion.models_auth import User
from mathion.dnd.score import answer_key
from mathion.quiz import evaluate_question
from mathion.schemas import PreviewCheckResponse, PreviewRevealResponse, QuestionReveal, QuizSubmitRequest

router = APIRouter(tags=["preview"])


def preview_version(db: Session, user: User, version_id: int) -> CourseVersion:
    """The version if this user may preview it; access is checked before the disabled state."""
    version = db.execute(
        select(CourseVersion).options(joinedload(CourseVersion.course)).where(CourseVersion.id == version_id)
    ).scalar_one_or_none()
    if not version:
        raise HTTPException(status_code=404, detail="Version not found")
    if not user.is_superuser and db.execute(
        select(CourseAdmin).where(CourseAdmin.course_id == version.course_id, CourseAdmin.user_id == user.id)
    ).scalar_one_or_none() is None:
        raise HTTPException(status_code=403, detail="Access denied")
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="This version is disabled")
    return version


@router.get("/api/preview/versions/{version_id}/content")
def get_preview_content(version_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    version = preview_version(db, user, version_id)
    return {**build_version_content(db, version, published_only=False), "preview_label": version.label or f"v. {version.id}"}


def _preview_quiz(db: Session, user: User, item_id: int) -> tuple[Item, list[Question]]:
    """The item and its questions, after the preview access checks."""
    item = get_or_404(db, Item, item_id)
    seq = get_or_404(db, Sequence, item.sequence_id, detail="Item not found")
    block = get_or_404(db, Block, seq.block_id, detail="Item not found")
    preview_version(db, user, block.version_id)
    questions = db.execute(
        select(Question).where(Question.item_id == item_id).order_by(Question.order, Question.id)
    ).scalars().all()
    return item, list(questions)


def _options(db: Session, q: Question) -> tuple[set[int], set[int]]:
    """All option ids and the correct ones of a choice question."""
    if q.type not in ("single_choice", "multiple_choice"):
        return set(), set()
    rows = db.execute(select(AnswerOption.id, AnswerOption.is_correct).where(AnswerOption.question_id == q.id)).all()
    return {r.id for r in rows}, {r.id for r in rows if r.is_correct}


@router.post("/api/preview/items/{item_id}/check", response_model=PreviewCheckResponse)
def check_preview_quiz(item_id: int, data: QuizSubmitRequest, db: Session = Depends(get_db),
                       user: User = Depends(get_current_user)):
    item, questions = _preview_quiz(db, user, item_id)
    # Same refusals, in the same order, as submit_quiz.
    if item.type != "quiz":
        raise HTTPException(status_code=409, detail="Can only submit answers to quiz items")
    if not questions:
        raise HTTPException(status_code=409, detail="Quiz has no questions")
    q_ids = {str(q.id) for q in questions}
    if set(data.answers.keys()) != q_ids:
        missing = q_ids - set(data.answers.keys())
        raise HTTPException(status_code=422, detail=f"Missing answers for questions: {missing}")
    refuse_unreadable(questions, data.answers)
    score_correct = score_total = 0
    for q in questions:
        all_ids, correct_ids = _options(db, q)
        picks, total = evaluate_question(
            q_type=q.type,
            student_answer=data.answers[str(q.id)],
            correct_option_ids=correct_ids,
            all_option_ids=all_ids,
            correct_numeric=q.correct_numeric,
            precision=q.precision,
            correct_text=q.correct_text,
            board=q.board,
            text_kind=q.text_kind,
            formula=q.formula,
        )
        score_correct += picks
        score_total += total
    return PreviewCheckResponse(item_id=item_id, score_correct=score_correct, score_total=score_total)


@router.get("/api/preview/items/{item_id}/reveal", response_model=PreviewRevealResponse)
def reveal_preview_quiz(item_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    item, questions = _preview_quiz(db, user, item_id)
    if item.type != "quiz":
        raise HTTPException(status_code=409, detail="Not a quiz item")
    reveals = []
    for q in questions:
        _, correct_ids = _options(db, q)
        reveals.append(QuestionReveal(
            id=q.id,
            type=q.type,
            text_html=q.text_html,
            explanation_html=q.explanation_html,
            correct_option_ids=sorted(correct_ids),
            correct_numeric=q.correct_numeric,
            correct_text=q.correct_text,
            board_key=answer_key(q.board) if q.type == "drag_and_drop" else None,
            student_answer=None,
        ))
    return PreviewRevealResponse(item_id=item_id, questions=reveals)
