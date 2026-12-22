"""A maths answer that cannot be read is refused before anything is counted."""
from mathion.formula.calc import _SPACE
from mathion.formula.check import answer_problem
from mathion.models import Question


class FormulaUnreadable(Exception):
    def __init__(self, question_id: int, detail: str):
        self.question_id = question_id
        self.detail = detail


def refuse_unreadable(questions: list[Question], answers: dict) -> None:
    """Questions in shown order (order, id); numbered from 1 as the student sees them."""
    for n, q in enumerate(questions, start=1):
        if q.type != "text_answer" or q.text_kind != "math" or q.formula is None:
            continue
        if not (q.correct_text or "").strip(_SPACE):
            continue                                   # a draft without a correct formula scores 0
        problem = answer_problem(answers.get(str(q.id)), q.formula)
        if problem is not None:
            raise FormulaUnreadable(q.id, f"Question {n}: {problem}")
