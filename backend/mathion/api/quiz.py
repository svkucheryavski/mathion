from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from mathion.api.formula_refusal import refuse_unreadable
from mathion.api import advisory
from mathion.api.block_state import ITEM_NOT_FOUND, block_of_item, lock_block_for_students, published_item_or_404
from mathion.api.lookups import get_or_404
from mathion.database import get_db
from mathion.dependencies import get_current_user
from mathion.models import AnswerOption, CourseVersion, Item, Question
from mathion.models_auth import StudentEnrollment, User, UserItemState
from mathion.dnd.score import answer_key
from mathion.profile_photos import check_for
from mathion.quiz import evaluate_question
from mathion.schemas import QuestionReveal, QuizRevealResponse, QuizSubmitRequest, QuizSubmitResponse
from mathion.student_runs import add_progress_row, progress_row, save_run_id, shown_progress

router = APIRouter(tags=["quiz"])

# The student's QuizItem reads this exact text to tell the attempts 409 from
# the endpoint's other 409s; one constant for both raises (VR-B).
MAX_ATTEMPTS_DETAIL = "Max attempts reached"


def _quiz_item(db: Session, item_id: int) -> tuple[Item, CourseVersion]:
    """The item, if its block is published, and its version."""
    item, block = published_item_or_404(db, item_id)
    return item, get_or_404(db, CourseVersion, block.version_id)


def _check_quiz_access(db: Session, user: User, version: CourseVersion, active: bool = True) -> None:
    """Verify the version is open and the user is enrolled in it; an ended enrolment is enough with active=False."""
    if version.is_disabled:
        raise HTTPException(status_code=403, detail="Version is disabled")
    if version.state not in ("published", "archived"):
        raise HTTPException(status_code=403, detail="Version not published")

    if not user.is_superuser:
        enrolment = db.execute(
            select(StudentEnrollment).where(
                StudentEnrollment.version_id == version.id,
                StudentEnrollment.user_id == user.id,
            )
        ).scalar_one_or_none()
        if enrolment is None or (active and not enrolment.is_active):
            raise HTTPException(status_code=403, detail="Not enrolled")


@router.post("/api/items/{item_id}/submit", response_model=QuizSubmitResponse)
def submit_quiz(item_id: int, data: QuizSubmitRequest, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    check_for(user, data.user_id)
    item, version = _quiz_item(db, item_id)
    run_id = save_run_id(db, user, version, data.run_id, "run_id" in data.model_fields_set)
    _check_quiz_access(db, user, version)

    if item.type != "quiz":
        raise HTTPException(status_code=409, detail="Can only submit answers to quiz items")

    # Get or create user state
    state = progress_row(db, user.id, item_id, run_id)
    if not state and not lock_block_for_students(db, block_of_item(db, item).id):
        raise HTTPException(status_code=404, detail=ITEM_NOT_FOUND)   # questions are read after the lock

    # Load questions for this item
    questions = db.execute(
        select(Question).where(Question.item_id == item_id).order_by(Question.order, Question.id)
    ).scalars().all()

    if not questions:
        raise HTTPException(status_code=409, detail="Quiz has no questions")

    # Validate all questions are answered
    q_ids = {str(q.id) for q in questions}
    submitted_ids = set(data.answers.keys())
    if submitted_ids != q_ids:
        missing = q_ids - submitted_ids
        raise HTTPException(status_code=422, detail=f"Missing answers for questions: {missing}")
    refuse_unreadable(list(questions), data.answers)

    if not state:
        advisory.interleave_hook("quiz_first_row")
        state = add_progress_row(db, user.id, item_id, run_id)

    # Check max attempts — atomic increment to prevent race condition
    max_attempts = version.max_quiz_attempts
    if state.attempt_count >= max_attempts:
        raise HTTPException(status_code=409, detail=MAX_ATTEMPTS_DETAIL)

    # Evaluate each question — option-level scoring (Phase 7c)
    score_correct = 0
    score_total = 0
    for q in questions:
        student_answer = data.answers[str(q.id)]

        correct_ids: set[int] = set()
        all_ids: set[int] = set()
        if q.type in ("single_choice", "multiple_choice"):
            rows = db.execute(
                select(AnswerOption.id, AnswerOption.is_correct).where(
                    AnswerOption.question_id == q.id,
                )
            ).all()
            all_ids = {r.id for r in rows}
            correct_ids = {r.id for r in rows if r.is_correct}

        picks, total = evaluate_question(
            q_type=q.type,
            student_answer=student_answer,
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

    # Atomic increment: only succeeds if attempt_count < max_attempts
    rows_updated = db.execute(
        update(UserItemState)
        .where(
            UserItemState.id == state.id,
            UserItemState.attempt_count < max_attempts,
        )
        .values(
            attempt_count=UserItemState.attempt_count + 1,
            last_answers=dict(data.answers),
            last_score_correct=score_correct,
            last_score_total=score_total,
            last_visited_at=datetime.now(timezone.utc),
            is_covered=True,
        )
    ).rowcount

    if rows_updated == 0:
        db.rollback()
        raise HTTPException(status_code=409, detail=MAX_ATTEMPTS_DETAIL)

    db.refresh(state)
    answer = QuizSubmitResponse(                      # before the commit: the record may go with its run
        item_id=item_id,
        attempt_count=state.attempt_count,
        max_attempts=max_attempts,
        score_correct=score_correct,
        score_total=score_total,
        can_retry=state.attempt_count < max_attempts,
    )
    db.commit()
    return answer


@router.get("/api/items/{item_id}/reveal", response_model=QuizRevealResponse)
def reveal_quiz(item_id: int, user_id: int | None = None, past_run: int | None = None, left: bool = False,
                user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    check_for(user, user_id)
    item, version = _quiz_item(db, item_id)
    _check_quiz_access(db, user, version, active=False)

    if item.type != "quiz":
        raise HTTPException(status_code=409, detail="Not a quiz item")

    # Get user state
    shown = shown_progress(db, user, version, past_run, left)
    if shown.hides_answers:
        raise HTTPException(status_code=403, detail="The answers are shown after your current run has ended.")
    state = progress_row(db, user.id, item_id, shown.run_id)

    if not state or state.attempt_count < version.max_quiz_attempts:
        raise HTTPException(status_code=403, detail="Answers revealed only after all attempts are used")

    # Load questions
    questions = db.execute(
        select(Question).where(Question.item_id == item_id).order_by(Question.order, Question.id)
    ).scalars().all()

    last_answers = state.last_answers or {}

    reveals = []
    for q in questions:
        correct_ids = []
        if q.type in ("single_choice", "multiple_choice"):
            correct_ids = list(db.scalars(
                select(AnswerOption.id).where(
                    AnswerOption.question_id == q.id,
                    AnswerOption.is_correct == True,
                )
            ).all())

        reveals.append(QuestionReveal(
            id=q.id,
            type=q.type,
            text_html=q.text_html,
            explanation_html=q.explanation_html,
            correct_option_ids=correct_ids,
            correct_numeric=q.correct_numeric,
            correct_text=q.correct_text,
            board_key=answer_key(q.board) if q.type == "drag_and_drop" else None,
            student_answer=last_answers.get(str(q.id)),
        ))

    return QuizRevealResponse(
        item_id=item_id,
        run_id=shown.run_id,
        attempt_count=state.attempt_count,
        score_correct=state.last_score_correct or 0,
        score_total=state.last_score_total or 0,
        questions=reveals,
    )
