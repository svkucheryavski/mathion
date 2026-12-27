import logging
from collections.abc import Sequence
from decimal import Decimal, DecimalException, InvalidOperation
from typing import Any, Literal, NamedTuple

from mathion.dnd.score import score_board
from mathion.formula.chem import chem_equal
from mathion.formula.check import formula_correct

logger = logging.getLogger(__name__)


def evaluate_question(
    q_type: str,
    student_answer: list[int] | str | dict[str, str],
    correct_option_ids: set[int],
    all_option_ids: set[int],
    correct_numeric: Decimal | None,
    precision: int | None,
    correct_text: str | None,
    board: dict | None = None,
    text_kind: str = "plain",
    formula: dict | None = None,
) -> tuple[int, int]:
    """Evaluate a single question answer.

    Returns (correct_picks_after_subtraction, total_correct_options).
    The denominator is the maximum possible score for the question:
      - 1 for single_choice / numeric_answer / text_answer
      - count(correct options) for multiple_choice
      - count(real items) for drag_and_drop (rule A, mathion/dnd/score.py)
    For multi-choice, picks_in_correct_set minus picks_in_incorrect_set,
    floored at zero (strict subtraction prevents the "select all" exploit).
    """
    if q_type == "single_choice":
        # 1 correct option by definition. Picking it = 1, anything else = 0.
        if not isinstance(student_answer, list) or len(student_answer) != 1:
            return (0, 1)
        return (1 if set(student_answer) == correct_option_ids else 0, 1)

    if q_type == "multiple_choice":
        total = len(correct_option_ids)
        if total == 0:
            logger.warning("Question has no correct options; contributes (0, 0)")
            return (0, 0)
        if not isinstance(student_answer, list):
            return (0, total)
        if len(student_answer) != len(set(student_answer)):
            return (0, total)  # duplicate picks: malformed input
        picks = set(student_answer)
        correct_picks = len(picks & correct_option_ids)
        incorrect_picks = len(picks & (all_option_ids - correct_option_ids))
        return (max(0, correct_picks - incorrect_picks), total)

    if q_type == "drag_and_drop":
        if board is None:
            return (0, 0)
        return score_board(board, student_answer)

    if q_type == "numeric_answer":
        if isinstance(student_answer, dict) or correct_numeric is None or precision is None:
            return (0, 1)
        try:
            student_val = Decimal(str(student_answer))
        except (InvalidOperation, ValueError):
            return (0, 1)
        # NaN or infinity is a wrong answer, not an error.
        if not student_val.is_finite():
            return (0, 1)
        tolerance = Decimal(5) * Decimal(10) ** (-(precision + 1))
        try:
            return (1 if abs(student_val - correct_numeric) <= tolerance else 0, 1)
        except DecimalException:  # an exponent too large to compare
            return (0, 1)

    if q_type == "text_answer" and text_kind == "math":
        return (1 if formula_correct(correct_text, student_answer, formula) else 0, 1)
    if q_type == "text_answer" and text_kind == "chem":
        return (1 if chem_equal(student_answer, correct_text) else 0, 1)
    if q_type == "text_answer":
        if isinstance(student_answer, dict) or correct_text is None:
            return (0, 1)
        match = str(student_answer).strip().lower() == correct_text.strip().lower()
        return (1 if match else 0, 1)

    return (0, 0)


Mark = Literal["correct", "partial", "incorrect"]


def mark_of(points: int, out_of: int) -> Mark | None:
    """The word for a question's points; none for a question worth nothing."""
    if out_of == 0:
        return None
    if points == out_of:
        return "correct"
    return "incorrect" if points == 0 else "partial"


class QuizGrade(NamedTuple):
    score_correct: int
    score_total: int
    marks: dict[str, Mark]                   # question id -> mark; a 0-point question has none


def grade_quiz(questions: Sequence[Any], answers: dict[str, Any]) -> QuizGrade:
    """Score and per-question marks of one attempt."""
    got = total = 0
    marks: dict[str, Mark] = {}
    for q in questions:
        options = q.options if q.type in ("single_choice", "multiple_choice") else []   # load only when used
        points, out_of = evaluate_question(
            q_type=q.type,
            student_answer=answers[str(q.id)],
            correct_option_ids={o.id for o in options if o.is_correct},
            all_option_ids={o.id for o in options},
            correct_numeric=q.correct_numeric,
            precision=q.precision,
            correct_text=q.correct_text,
            board=q.board,
            text_kind=q.text_kind,
            formula=q.formula,
        )
        got, total = got + points, total + out_of
        mark = mark_of(points, out_of)
        if mark is not None:
            marks[str(q.id)] = mark
    return QuizGrade(got, total, marks)


def differs_from_saved(state: Any, grade: QuizGrade) -> bool:
    """Whether a grade differs from the one saved with the attempt (an answer key was fixed since)."""
    if (grade.score_correct, grade.score_total) != (state.last_score_correct, state.last_score_total):
        return True
    return state.last_marks is not None and state.last_marks != grade.marks


def grade_changed(state: Any, questions: Sequence[Any]) -> bool:
    """Whether the saved answers would now earn another grade."""
    from mathion.api.formula_refusal import FormulaUnreadable, refuse_unreadable
    answers = state.last_answers
    if not isinstance(answers, dict) or set(answers) != {str(q.id) for q in questions}:
        return False
    try:
        refuse_unreadable(list(questions), answers)   # submit would refuse these answers
        grade = grade_quiz(questions, answers)
    except (FormulaUnreadable, KeyError, TypeError, ValueError):   # an old answer the questions cannot read
        return False
    return differs_from_saved(state, grade)


def _same_answer(a: Any, b: Any) -> bool:
    if isinstance(a, list) and isinstance(b, list):
        try:
            return sorted(a) == sorted(b)
        except TypeError:                    # mixed types: compare as sent
            return a == b
    return type(a) is type(b) and a == b


def same_answers(saved: Any, sent: dict) -> bool:
    """Whether an attempt repeats the saved one; old non-dict answers never match."""
    if not isinstance(saved, dict) or saved.keys() != sent.keys():
        return False
    return all(_same_answer(saved[k], sent[k]) for k in sent)
