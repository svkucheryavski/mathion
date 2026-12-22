"""A correct formula of spaces the grammar does not know is still a formula, as the grader sees it."""
from types import SimpleNamespace

import pytest

from mathion.api.formula_refusal import FormulaUnreadable, refuse_unreadable

F = {"variables": [{"name": "x", "low": 1, "high": 10}], "samples": 20, "tolerance": "0.001%", "case_sensitive": False}


def test_refusal_blank_check_matches_the_grammar():
    q = SimpleNamespace(id=1, type="text_answer", text_kind="math", formula=F, correct_text="\u2003")
    # U+2003 is not grammar whitespace, so the grader reads this correct text; an unreadable answer is refused.
    with pytest.raises(FormulaUnreadable):
        refuse_unreadable([q], {"1": "x^"})
