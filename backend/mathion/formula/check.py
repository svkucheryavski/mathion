"""Evaluating formulas as Open edX does, drawing sample points, comparing, and the save check."""
from __future__ import annotations

import cmath
import hashlib
import json
import math
import operator
import random
import re
import sys
from decimal import Decimal

from mathion.formula.calc import (
    _SPACE, FUNCTIONS, MAX_LENGTH, Call, shown, Chain, FormulaError, Name, Node, Num, Sign, names_in, parse,
)

MAX_POWER_BITS = sys.float_info.max_exp
MAX_PRODUCT_BITS = 65536
MAX_FACTORIAL = 1000
MAX_SAMPLES = 100
MAX_VARIABLES = 20
MAX_BOUND = 1e100
DEFAULT_TOLERANCE = "0.001%"
DEFAULT_SAMPLES = 20
MAX_TOLERANCE = 40
MAX_NAME = MAX_LENGTH                                  # a longer name never fits in a formula
RANGES = "the ranges do not suit the formula: too few points where it can be computed"
_TOLERANCE = re.compile(r"^(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?%?$")
_NAME = re.compile(r"^[A-Za-z][A-Za-z0-9_]*'*$")
_KEYS = {"variables", "samples", "tolerance", "case_sensitive"}

Value = int | float | complex


class EvalFailed(Exception):
    pass


class SettingsError(Exception):
    pass


def _finite(v: Value) -> Value:
    if isinstance(v, float) and not math.isfinite(v):
        raise EvalFailed
    if isinstance(v, complex) and not (math.isfinite(v.real) and math.isfinite(v.imag)):
        raise EvalFailed
    return v


def _number(text: str) -> Value:
    if text.endswith("%"):
        return float(text[:-1]) * 0.01
    if any(c in text for c in ".eE"):
        return float(text)
    return int(text)


def _power(base: Value, exp: Value) -> Value:
    """Open edX's bounded_power: a huge integer power is refused before it is computed."""
    if isinstance(base, int) and isinstance(exp, int) and exp > 0:
        if (abs(base).bit_length() - 1) * exp >= MAX_POWER_BITS:
            raise EvalFailed
    return base ** exp


def _product(left: Value, right: Value) -> Value:
    if isinstance(left, int) and isinstance(right, int) and left and right:
        if abs(left).bit_length() + abs(right).bit_length() - 2 >= MAX_PRODUCT_BITS:
            raise EvalFailed
    return left * right


def _fact(x: Value) -> Value:
    if isinstance(x, complex):
        raise EvalFailed
    n = operator.index(x)                                   # TypeError for anything but a whole int
    if n > MAX_FACTORIAL:
        raise EvalFailed
    return math.factorial(n)


def _real(x: Value) -> float | None:
    """A real value as a float, None for a complex one."""
    return None if isinstance(x, complex) else float(x)


def _scimath(real_fn, complex_fn, inside):
    """numpy.lib.scimath: the real result inside the real domain, the complex one outside it."""
    def fn(x: Value) -> Value:
        r = _real(x)
        if r is not None and inside(r):
            return real_fn(r)
        return complex_fn(complex(x))
    return fn


def _plain(real_fn, complex_fn):
    def fn(x: Value) -> Value:
        r = _real(x)
        return real_fn(r) if r is not None else complex_fn(x)
    return fn


_sqrt = _scimath(math.sqrt, cmath.sqrt, lambda r: r >= 0)
_ln = _scimath(math.log, cmath.log, lambda r: r > 0)
_arccos = _scimath(math.acos, cmath.acos, lambda r: -1 <= r <= 1)
_arcsin = _scimath(math.asin, cmath.asin, lambda r: -1 <= r <= 1)
_arctanh = _scimath(math.atanh, cmath.atanh, lambda r: -1 < r < 1)
_sin = _plain(math.sin, cmath.sin)
_cos = _plain(math.cos, cmath.cos)
_tan = _plain(math.tan, cmath.tan)
_sinh = _plain(math.sinh, cmath.sinh)
_cosh = _plain(math.cosh, cmath.cosh)
_tanh = _plain(math.tanh, cmath.tanh)
_arctan = _plain(math.atan, cmath.atan)
_arcsinh = _plain(math.asinh, cmath.asinh)
_arccosh = _plain(math.acosh, cmath.acosh)                 # numpy.arccosh: NaN below 1, which fails


def _inv(fn):
    return lambda x: fn(_finite(1 / x))


_FUNCS = {
    "sin": _sin, "cos": _cos, "tan": _tan,
    "sec": lambda x: 1 / _cos(x), "csc": lambda x: 1 / _sin(x), "cot": lambda x: 1 / _tan(x),
    "sqrt": _sqrt,
    "log10": _scimath(math.log10, cmath.log10, lambda r: r > 0),
    "log2": _scimath(math.log2, lambda z: cmath.log(z) / math.log(2), lambda r: r > 0),
    "ln": _ln, "exp": _plain(math.exp, cmath.exp),
    "arccos": _arccos, "arcsin": _arcsin, "arctan": _arctan,
    "arcsec": _inv(_arccos), "arccsc": _inv(_arcsin), "arccot": _inv(_arctan),
    "abs": abs, "fact": _fact, "factorial": _fact,
    "sinh": _sinh, "cosh": _cosh, "tanh": _tanh,
    "sech": lambda x: 1 / _cosh(x), "csch": lambda x: 1 / _sinh(x), "coth": lambda x: 1 / _tanh(x),
    "arcsinh": _arcsinh, "arccosh": _arccosh, "arctanh": _arctanh,
    "arcsech": _inv(_arccosh), "arccsch": _inv(_arcsinh), "arccoth": _inv(_arctanh),
}
assert set(_FUNCS) == FUNCTIONS
_CONSTANTS: dict[str, Value] = {"pi": math.pi, "e": math.e, "i": 1j, "j": 1j}


def _eval(node: Node, values: dict[str, float]) -> Value:
    if isinstance(node, Num):
        return _finite(_number(node.text))
    if isinstance(node, Name):
        return _CONSTANTS[node.name] if node.const else _finite(values[node.name])
    if isinstance(node, Sign):
        v = _eval(node.arg, values)
        zero = 0j if isinstance(v, complex) else 0
        return _finite(zero - v if node.op == "-" else zero + v)  # as Open edX's eval_sum, so -0j never appears
    if isinstance(node, Call):
        return _finite(_FUNCS[node.fn](_eval(node.arg, values)))
    if isinstance(node, Chain):
        if node.level == "parallel":
            parts = [_eval(node.first, values)] + [_eval(n, values) for _, n in node.rest]
            if any(p == 0 for p in parts):
                raise EvalFailed
            total = 0
            for p in parts:
                total = _finite(total + _finite(1 / p))
            return _finite(1 / total)
        out = _eval(node.first, values)
        for op, n in node.rest:
            v = _eval(n, values)
            if op == "+":
                out = out + v
            elif op == "-":
                out = out - v
            elif op == "*":
                out = _product(out, v)
            else:
                out = out / v
            out = _finite(out)
        return out
    vals = [_eval(n, values) for n in node.operands]
    out = vals[-1]
    for v in reversed(vals[:-1]):
        out = _finite(_power(v, out))
    return out


def evaluate(node: Node, values: dict[str, float], case_sensitive: bool) -> Value:
    """The formula's value at a point; EvalFailed when it cannot be computed there."""
    vals = values if case_sensitive else {k.lower(): v for k, v in values.items()}
    try:
        return _eval(node, vals)
    except (ArithmeticError, ValueError, TypeError, KeyError):
        raise EvalFailed from None


def _final(v: Value) -> complex:
    try:
        return _finite(complex(v))
    except OverflowError:
        raise EvalFailed from None


def close_enough(student: complex, correct: complex, tolerance: str) -> bool:
    """Open edX's compare_with_tolerance."""
    try:
        pct = tolerance.endswith("%")
        tol: Value = _number(tolerance[:-1]) * 0.01 if pct else _number(tolerance)
        if tolerance == DEFAULT_TOLERANCE:
            tol = tol * max(abs(student), abs(correct))
        elif pct:
            tol = tol * abs(correct)
        if isinstance(tol, float) and not math.isfinite(tol):
            return False
        if math.isinf(abs(student)) or math.isinf(abs(correct)):
            return student == correct
        if not (student.imag or correct.imag):
            if math.isnan(student.real) or math.isnan(correct.real):
                return False
            return abs(Decimal(str(student.real)) - Decimal(str(correct.real))) <= Decimal(str(tol))
        return abs(student - correct) <= tol
    except OverflowError:
        return False


def clean_formula(formula: dict) -> dict:
    """Bounds as floats, so 1 and 1.0 store and draw alike."""
    return {**formula, "variables": [{"name": v["name"], "low": float(v["low"]) + 0.0, "high": float(v["high"]) + 0.0}
                                     for v in formula["variables"]]}


def _names(formula: dict) -> list[str]:
    return [v["name"] for v in formula["variables"]]


def seed_for(correct: str, formula: dict) -> int:
    rows = sorted([v["name"], repr(float(v["low"]) + 0.0), repr(float(v["high"]) + 0.0)] for v in formula["variables"])
    text = json.dumps({"f": correct, "v": rows, "s": formula["samples"], "c": formula["case_sensitive"]},
                      separators=(",", ":"), sort_keys=True)
    return int.from_bytes(hashlib.sha256(text.encode()).digest()[:8], "big")


def sample_points(correct: str, formula: dict) -> list[dict[str, float]]:
    """The question's fixed points; a point where the correct formula fails is drawn again."""
    if (problem := shape_problem(formula)) is not None:
        raise SettingsError(problem)
    cs = formula["case_sensitive"]
    node = parse(correct, _names(formula), cs)
    rows = sorted(formula["variables"], key=lambda v: v["name"])
    rng = random.Random(seed_for(correct, formula))
    samples = formula["samples"]
    points: list[dict[str, float]] = []
    for _ in range(10 * samples):
        point = {v["name"]: rng.uniform(float(v["low"]), float(v["high"])) for v in rows}
        try:
            _final(evaluate(node, point, cs))
        except EvalFailed:
            continue
        points.append(point)
        if len(points) == samples:
            return points
    raise SettingsError(f"The correct formula cannot be checked: {RANGES}.")


def _is_number(x: object) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool)


def shape_problem(formula: object) -> str | None:
    """Everything in the settings that does not depend on the correct formula."""
    if not isinstance(formula, dict) or set(formula) != _KEYS:
        return "The formula settings are incomplete."
    cs = formula["case_sensitive"]
    if not isinstance(cs, bool):
        return "The capital-letters setting must be true or false."
    samples = formula["samples"]
    if not isinstance(samples, int) or isinstance(samples, bool) or not 1 <= samples <= MAX_SAMPLES:
        return f"Samples must be a whole number from 1 to {MAX_SAMPLES}."
    tol = formula["tolerance"]
    if (not isinstance(tol, str) or len(tol) > MAX_TOLERANCE or not _TOLERANCE.fullmatch(tol)
            or not math.isfinite(float(tol.rstrip("%")))):
        return "The tolerance must be a number, optionally followed by %, for example 0.001%."
    rows = formula["variables"]
    if not isinstance(rows, list) or len(rows) > MAX_VARIABLES:
        return f"A question can have at most {MAX_VARIABLES} variables."
    seen: set[str] = set()
    for v in rows:
        if not isinstance(v, dict) or set(v) != {"name", "low", "high"}:
            return "A variable needs a name, a low value and a high value."
        name = v["name"]
        if not isinstance(name, str) or not _NAME.fullmatch(name):
            return f"{shown(str(name))!r} cannot be a variable name: use a letter, then letters, digits or _."
        if len(name) > MAX_NAME:
            return f"A variable name can be at most {MAX_NAME} characters."
        name = shown(name)                             # every message below echoes it
        if v["name"].lower() in FUNCTIONS:
            return f"{name} is a function, so it cannot be a variable name."
        key = v["name"] if cs else v["name"].lower()
        if key in seen:
            return (f"Two variables are named {name}." if cs
                    else f"Two variables differ only in capital letters ({name}); make capital letters count or rename one.")
        seen.add(key)
        low, high = v["low"], v["high"]
        if not (_is_number(low) and _is_number(high)) or not all(abs(b) <= MAX_BOUND for b in (low, high)):
            return f"Variable {name}: the low and high values must be numbers within ±1e100."
        if not float(low) < float(high):
            return f"Variable {name}: the low value must be below the high value."
    return None


def settings_problem(correct: str, formula: object) -> str | None:
    """The save check for a maths question with a correct formula."""
    if (problem := shape_problem(formula)) is not None:
        return problem
    assert isinstance(formula, dict)
    try:
        sample_points(correct, formula)
    except FormulaError as e:
        return f"The correct formula: {e.message}"
    except SettingsError as e:
        return str(e)
    return None


def default_formula(correct: str) -> dict:
    try:
        names = names_in(correct, False)
    except FormulaError:
        names = []
    return {"variables": [{"name": n, "low": 1.0, "high": 10.0} for n in names[:MAX_VARIABLES]],
            "samples": DEFAULT_SAMPLES, "tolerance": DEFAULT_TOLERANCE, "case_sensitive": False}


def answer_problem(answer: object, formula: dict) -> str | None:
    """Why a student's maths answer cannot be read; None when it can (an empty answer is graded wrong)."""
    if not isinstance(answer, str):
        return "Write the answer as a formula."
    if len(answer) > MAX_LENGTH:
        return f"A formula can be at most {MAX_LENGTH} characters long."
    if not answer.strip(_SPACE):
        return None
    try:
        parse(answer, _names(formula), formula["case_sensitive"])
    except FormulaError as e:
        return e.message
    return None


def formula_correct(correct: str | None, answer: object, formula: dict | None) -> bool:
    if not correct or not correct.strip(_SPACE) or formula is None:
        return False
    if not isinstance(answer, str) or not answer.strip(_SPACE):
        return False
    cs = formula["case_sensitive"]
    try:
        points = sample_points(correct, formula)
        right = parse(correct, _names(formula), cs)
        given = parse(answer, _names(formula), cs)
    except (FormulaError, SettingsError):
        return False
    for point in points:
        want = _final(evaluate(right, point, cs))
        try:
            got = _final(evaluate(given, point, cs))
        except EvalFailed:
            return False
        if not close_enough(got, want, formula["tolerance"]):
            return False
    return True
