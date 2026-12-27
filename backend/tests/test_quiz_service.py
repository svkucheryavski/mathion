from decimal import Decimal

import pytest

from mathion.quiz import evaluate_question


def test_single_choice_correct():
    assert evaluate_question(
        q_type="single_choice",
        student_answer=[3],
        correct_option_ids={3},
        all_option_ids={1, 2, 3},
        correct_numeric=None,
        precision=None,
        correct_text=None,
    ) == (1, 1)


def test_single_choice_wrong():
    assert evaluate_question(
        q_type="single_choice",
        student_answer=[2],
        correct_option_ids={3},
        all_option_ids={1, 2, 3},
        correct_numeric=None,
        precision=None,
        correct_text=None,
    ) == (0, 1)


def test_single_choice_no_answer():
    assert evaluate_question(
        q_type="single_choice",
        student_answer=[],
        correct_option_ids={3},
        all_option_ids={1, 2, 3},
        correct_numeric=None,
        precision=None,
        correct_text=None,
    ) == (0, 1)


def test_multiple_choice_exact_match():
    assert evaluate_question(
        q_type="multiple_choice",
        student_answer=[1, 3],
        correct_option_ids={1, 3},
        all_option_ids={1, 2, 3, 4},
        correct_numeric=None,
        precision=None,
        correct_text=None,
    ) == (2, 2)


def test_multiple_choice_one_of_two_correct():
    assert evaluate_question(
        q_type="multiple_choice",
        student_answer=[1],
        correct_option_ids={1, 3},
        all_option_ids={1, 2, 3, 4},
        correct_numeric=None,
        precision=None,
        correct_text=None,
    ) == (1, 2)


def test_multiple_choice_one_right_one_wrong():
    assert evaluate_question(
        q_type="multiple_choice",
        student_answer=[1, 2],
        correct_option_ids={1, 3},
        all_option_ids={1, 2, 3, 4},
        correct_numeric=None,
        precision=None,
        correct_text=None,
    ) == (0, 2)


def test_multiple_choice_select_all_exploit_blocked():
    assert evaluate_question(
        q_type="multiple_choice",
        student_answer=[1, 2, 3, 4],
        correct_option_ids={1, 3},
        all_option_ids={1, 2, 3, 4},
        correct_numeric=None,
        precision=None,
        correct_text=None,
    ) == (0, 2)


def test_multiple_choice_no_answer():
    assert evaluate_question(
        q_type="multiple_choice",
        student_answer=[],
        correct_option_ids={1, 3},
        all_option_ids={1, 2, 3, 4},
        correct_numeric=None,
        precision=None,
        correct_text=None,
    ) == (0, 2)


def test_numeric_within_tolerance():
    assert evaluate_question(
        q_type="numeric_answer",
        student_answer="3.14",
        correct_option_ids=set(),
        all_option_ids=set(),
        correct_numeric=Decimal("3.14"),
        precision=2,
        correct_text=None,
    ) == (1, 1)


def test_numeric_outside_tolerance():
    assert evaluate_question(
        q_type="numeric_answer",
        student_answer="3.20",
        correct_option_ids=set(),
        all_option_ids=set(),
        correct_numeric=Decimal("3.14"),
        precision=2,
        correct_text=None,
    ) == (0, 1)


def test_text_match_case_insensitive():
    assert evaluate_question(
        q_type="text_answer",
        student_answer="Hello",
        correct_option_ids=set(),
        all_option_ids=set(),
        correct_numeric=None,
        precision=None,
        correct_text="hello",
    ) == (1, 1)


def test_text_mismatch():
    assert evaluate_question(
        q_type="text_answer",
        student_answer="world",
        correct_option_ids=set(),
        all_option_ids=set(),
        correct_numeric=None,
        precision=None,
        correct_text="hello",
    ) == (0, 1)


def test_question_with_zero_correct_options():
    # Defensive: malformed multi-choice with no correct options. Contributes nothing.
    assert evaluate_question(
        q_type="multiple_choice",
        student_answer=[1],
        correct_option_ids=set(),
        all_option_ids={1, 2},
        correct_numeric=None,
        precision=None,
        correct_text=None,
    ) == (0, 0)


@pytest.mark.parametrize("answer", ["nan", "NaN", "-nan", "sNaN", "inf", "-Infinity", "1e999999999", "-1e999999999"])
def test_numeric_non_number_is_wrong_not_an_error(answer):
    assert evaluate_question(
        q_type="numeric_answer",
        student_answer=answer,
        correct_option_ids=set(),
        all_option_ids=set(),
        correct_numeric=Decimal("3"),
        precision=0,
        correct_text=None,
    ) == (0, 1)


def test_numeric_tiny_exponent_still_marked():
    assert evaluate_question(
        q_type="numeric_answer",
        student_answer="3e-999999999",
        correct_option_ids=set(),
        all_option_ids=set(),
        correct_numeric=Decimal("0"),
        precision=0,
        correct_text=None,
    ) == (1, 1)


# --- marks per question --------------------------------------------------------

def test_mark_of():
    from mathion.quiz import mark_of
    assert [mark_of(2, 2), mark_of(0, 2), mark_of(1, 2), mark_of(0, 0)] == ["correct", "incorrect", "partial", None]


def _q(id, type, options=(), **kw):
    from types import SimpleNamespace
    opts = [SimpleNamespace(id=o, is_correct=ok) for o, ok in options]
    base = dict(correct_numeric=None, precision=None, correct_text=None, board=None, text_kind="plain", formula=None)
    return SimpleNamespace(id=id, type=type, options=opts, **{**base, **kw})


def test_grade_quiz_omits_zero_point_question():
    from mathion.quiz import grade_quiz
    qs = [_q(1, "single_choice", [(10, False), (11, True)]),
          _q(2, "multiple_choice", [(20, False), (21, False)]),           # no correct option: worth 0
          _q(3, "multiple_choice", [(30, True), (31, True), (32, False)]),
          _q(4, "numeric_answer", correct_numeric=Decimal("3"), precision=0)]
    grade = grade_quiz(qs, {"1": [11], "2": [20], "3": [30], "4": "5"})
    assert grade == (2, 4, {"1": "correct", "3": "partial", "4": "incorrect"})
    assert (grade.score_correct, grade.score_total) == (2, 4)


def test_same_answers():
    from mathion.quiz import same_answers
    assert same_answers({"q": [3, 1]}, {"q": [1, 3]})
    assert not same_answers({"q": [1, 1]}, {"q": [1]})
    assert not same_answers({"q": "3.0"}, {"q": "3"})
    assert same_answers({"q": {"a": "z1", "b": "z2"}}, {"q": {"b": "z2", "a": "z1"}})
    assert not same_answers(None, {})
    assert not same_answers([1], {})
    assert not same_answers({"q": [1]}, {"q": [1], "r": "x"})
    assert not same_answers({"q": "1"}, {"q": [1]})
    assert same_answers({"q": [1, "a"]}, {"q": [1, "a"]})          # an odd old row: compared as sent
    assert not same_answers({"q": [1, "a"]}, {"q": ["a", 1]})


def test_grade_changed():
    from types import SimpleNamespace
    from mathion.quiz import grade_changed
    qs = [_q(1, "single_choice", [(10, False), (11, True)])]
    saved = lambda answers, correct, marks: SimpleNamespace(   # noqa: E731
        last_answers=answers, last_score_correct=correct, last_score_total=1, last_marks=marks)
    assert not grade_changed(saved({"1": [11]}, 1, {"1": "correct"}), qs)
    assert grade_changed(saved({"1": [11]}, 0, {"1": "incorrect"}), qs)            # the key was fixed
    assert grade_changed(saved({"1": [11]}, 1, {"1": "incorrect"}), qs)            # the marks alone differ
    assert not grade_changed(saved({"1": [11]}, 1, None), qs)                      # a row from before marks
    assert not grade_changed(saved([{"q": 1}], 0, None), qs)                       # legacy list answers
    assert not grade_changed(saved({"1": [11], "2": "x"}, 0, None), qs)            # the questions changed


def test_grade_changed_skips_answers_the_formula_cannot_read():
    from types import SimpleNamespace
    from mathion.quiz import grade_changed
    f = {"variables": [{"name": "y", "low": 1, "high": 10}], "samples": 20, "tolerance": "0.001%", "case_sensitive": False}
    qs = [_q(1, "text_answer", correct_text="y", text_kind="math", formula=f)]
    saved = SimpleNamespace(last_answers={"1": "x"}, last_score_correct=1, last_score_total=1, last_marks={"1": "correct"})
    assert not grade_changed(saved, qs)                 # submit would refuse "x" as unreadable
