"""Evaluating formulas, drawing sample points, comparing, and the save check."""
import random
import time

import pytest

from mathion.formula.calc import parse
from mathion.formula.chem import chem_equal
from mathion.formula.check import (
    EvalFailed, SettingsError, answer_problem, clean_formula, close_enough, default_formula, evaluate,
    formula_correct, sample_points, seed_for, settings_problem, shape_problem,
)


def f(*names, low=1.0, high=10.0, samples=20, tolerance="0.001%", cs=False):
    return {"variables": [{"name": n, "low": low, "high": high} for n in names],
            "samples": samples, "tolerance": tolerance, "case_sensitive": cs}


def ev(text, values=None, names=()):
    return evaluate(parse(text, list(names), False), values or {}, False)


def test_equivalent_forms():
    assert formula_correct("x^2+x", "x*(x+1)", f("x"))
    assert not formula_correct("x^2", "x^3", f("x"))
    assert formula_correct("sin(x)^2+cos(x)^2", "1", f("x"))


def test_exact_integers():
    assert ev("fact(200)/(fact(3)*fact(197))") == 1313400
    assert isinstance(ev("7"), int)
    assert isinstance(ev("1E-3"), float) and isinstance(ev("16."), float)
    assert ev("50%") == 0.5


def test_variable_hides_constant():
    assert ev("i^2", {"i": 3.0}, ["i"]) == 9.0
    assert ev("i^2") == -1


def test_limits_refuse_before_computing():
    for text in ("2^2^100", "fact(1001)", "fact(2.5)", "fact(-1)", "*".join(["fact(1000)"] * 8)):
        start = time.monotonic()
        with pytest.raises(EvalFailed):
            ev(text)
        assert time.monotonic() - start < 1


def test_nonfinite_intermediate():
    with pytest.raises(EvalFailed):
        ev("1/(1e308*1e308)")
    assert ev("sqrt(-4)") == 2j
    assert isinstance(ev("ln(-1)"), complex)
    for text in ("arccosh(0.5)", "1/0", "1||0", "ln(0)"):
        with pytest.raises(EvalFailed):
            ev(text)


def test_tolerance_rules():
    assert close_enough(complex(100.0005), complex(100), "0.001%")
    assert not close_enough(complex(100.002), complex(100), "0.001%")
    assert close_enough(complex(0), complex(1e-9), "0.001%") is False
    assert close_enough(complex(10.9), complex(10), "10%")
    assert not close_enough(complex(11.1), complex(10), "10%")
    assert close_enough(complex(10.04), complex(10), "0.05")
    assert not close_enough(complex(10.06), complex(10), "0.05")
    assert close_enough(complex(1, 1), complex(1, 1), "0.001%")


def test_seed_stable():
    a = {"variables": [{"name": "x", "low": 1, "high": 2}, {"name": "y", "low": -0.0, "high": 3}],
         "samples": 5, "tolerance": "0.001%", "case_sensitive": False}
    b = {"variables": [{"name": "y", "low": 0.0, "high": 3.0}, {"name": "x", "low": 1.0, "high": 2.0}],
         "samples": 5, "tolerance": "0.001%", "case_sensitive": False}
    assert seed_for("x+y", a) == seed_for("x+y", b)
    assert sample_points("x+y", a) == sample_points("x+y", b)
    c = {**f("x", samples=1), "variables": [{"name": "x", "low": 1e20, "high": 1e21}]}
    d = {**f("x", samples=1), "variables": [{"name": "x", "low": 1.0000000000000002e20, "high": 1e21}]}
    assert seed_for("x^2", c) != seed_for("x^2", d)


def test_overflow_safe():
    pts = sample_points("x", f("x", low=-1e100, high=1e100))
    assert all(abs(p["x"]) <= 1e100 for p in pts)
    big = complex(1.7e308, 1.7e308)
    assert close_enough(big, big, "0.001%") in (True, False)
    assert close_enough(big, complex(0), "0.001%") is False


def test_redraw_and_budget(monkeypatch):
    seq = iter([5.0, 4.0] + [4.0] * 50)
    monkeypatch.setattr(random.Random, "uniform", lambda self, a, b: next(seq))
    assert sample_points("1/(x-5)", f("x", samples=1)) == [{"x": 4.0}]
    monkeypatch.undo()
    with pytest.raises(SettingsError) as e:
        sample_points("x/0", f("x"))
    assert "the ranges do not suit the formula" in str(e.value)
    assert len(sample_points("sqrt(x)", f("x", low=-10.0, high=-1.0))) == 20


def test_shape_problem():
    assert shape_problem(f("x")) is None
    assert shape_problem(f("x", "y")) is None
    bad = [
        None, [], {"variables": []},
        f("x", "X"),                                   # case-only twins with case off
        f("x", low=5.0, high=5.0),
        f("x", low=float("inf")),
        f("x", low=-1e101),
        f(*[f"v{k}" for k in range(21)]),
        f("x", samples=0), f("x", samples=101), f("x", samples=True),
        f("sin"), f("2x"), f("x", "x"),
        f("x", tolerance="inf"), f("x", tolerance="-1%"), f("x", tolerance="abc"), f("x", tolerance="1e999"),
        {**f("x"), "case_sensitive": "no"},
        {**f("x"), "extra": 1},
    ]
    for formula in bad:
        assert isinstance(shape_problem(formula), str), formula
    assert shape_problem(f("x", "X", cs=True)) is None
    # A name is at most 40 characters, as the editor allows.
    assert shape_problem(f("a" * 40)) is None
    assert shape_problem(f("a" * 41)) == "A variable name can be at most 40 characters."


def test_settings_problem():
    assert settings_problem("x^2", f("x")) is None
    assert settings_problem("x^2", f("x", "y")) is None            # an unused extra variable is allowed
    assert "y" in settings_problem("x+y", f("x"))
    assert settings_problem("2x", f("x"))
    assert "the ranges do not suit the formula" in settings_problem("1/(x-x)", f("x"))
    assert settings_problem("x", f("x", samples=0))


def test_default_and_clean():
    d = default_formula("x^2+Y*pi")
    assert d == {"variables": [{"name": "x", "low": 1.0, "high": 10.0}, {"name": "y", "low": 1.0, "high": 10.0}],
                 "samples": 20, "tolerance": "0.001%", "case_sensitive": False}
    assert default_formula("2x")["variables"] == []
    c = clean_formula({**f("x"), "variables": [{"name": "x", "low": 1, "high": 2}]})
    assert c["variables"][0] == {"name": "x", "low": 1.0, "high": 2.0}
    assert isinstance(c["variables"][0]["low"], float)


def test_answer_problem():
    form = f("x")
    for answer in (["x"], {"a": "b"}, 3, "x" * 501, "2x", "y", "(x"):
        assert isinstance(answer_problem(answer, form), str), answer
    assert answer_problem("x*(x+1)", form) is None
    assert answer_problem("", form) is None and answer_problem("  ", form) is None
    assert answer_problem("fact(x)", form) is None
    assert not formula_correct("fact(x)", "fact(x)", form)
    assert not formula_correct("x", "fact(x)", form)
    assert not formula_correct(None, "x", form)
    assert not formula_correct("", "x", form)
    assert not formula_correct("x", "", form)


def test_chem_equal():
    assert chem_equal("2H2 + O2 -> 2H2O", "2H2+O2->2H2O")
    assert chem_equal(" Na^+ ", "Na^+")
    assert not chem_equal("Co", "CO")
    assert not chem_equal(["x"], "x")
    assert not chem_equal("x", None)
    assert not chem_equal("", "")


def test_codex_edge_cases():
    for text in ("1e-320||1", "1e-308||1e-308", "arccot(1e-320)"):
        with pytest.raises(EvalFailed):
            ev(text)
    assert ev("sqrt(-i^4)") == 1j                      # the leading sign is 0 - v, as Open edX's eval_sum
    with pytest.raises(EvalFailed):
        ev("x", {}, ["x"])
    with pytest.raises(EvalFailed):
        ev("x", {"x": float("inf")}, ["x"])


def test_sampling_refuses_bad_settings():
    with pytest.raises(SettingsError):
        sample_points("x", f("x", samples=10**9))
    with pytest.raises(SettingsError):
        sample_points("x", {"variables": []})


def test_strict_text_rules():
    assert shape_problem(f("x", tolerance="1%\n"))
    assert shape_problem({**f("x"), "variables": [{"name": "x\n", "low": 1, "high": 2}]})
    assert shape_problem({**f("x"), "variables": [{"name": "x", "low": 10**310, "high": 10**311}]})
    assert shape_problem({**f("x"), "variables": [{"name": "x", "low": 2**53, "high": 2**53 + 1}]})


def test_tolerance_overflow_and_integers():
    assert not close_enough(complex(-1e308), complex(1e308), "180%")
    assert not close_enough(complex(9007199254740996), complex(0), "9007199254740995")
    assert close_enough(complex(9007199254740994), complex(0), "9007199254740995")
    huge = complex(10.0**300)
    assert close_enough(huge, huge, "0.001%")
    # default: relative to the larger value; 0.001% otherwise relative to the correct one
    assert close_enough(complex(100.001000005), complex(100), "0.001%")
    assert not close_enough(complex(100.001000005), complex(100), "0.0010%")


def test_spaces_do_not_hide_length():
    assert answer_problem(" " * 501, f("x"))


def test_long_tolerance_refused():
    assert shape_problem(f("x", tolerance="0" * 4301 + "1"))
    assert shape_problem(f("x", tolerance="1" * 41))


def test_sign_keeps_complex_branch():
    import mathion.formula.check as chk
    assert chk._eval(parse("-i^4", [], False), {}) == complex(-1, 0)
    assert str(chk._eval(parse("-i^4", [], False), {}).imag) == "0.0"


def test_messages_shorten_long_names():
    long = "a" * 400
    assert len(shape_problem({**f("x"), "variables": [{"name": "1" + long, "low": 1, "high": 2}]})) < 150
    assert len(shape_problem({**f("x"), "variables": [{"name": long, "low": 2, "high": 1}]})) < 150
    assert len(settings_problem(long, f("x"))) < 150
