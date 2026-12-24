"""The calculator grammar against the case list the browser's parser also reads."""
import json
from pathlib import Path

import pytest

from mathion.formula.calc import FormulaError, Name, Power, names_in, parse, prefix

CASES = json.loads((Path(__file__).parent / "fixtures/formula/cases.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", CASES, ids=lambda c: c["input"][:40])
def test_shared_cases(case):
    if "error" in case:
        with pytest.raises(FormulaError) as e:
            parse(case["input"], case["names"], case["case_sensitive"])
        assert e.value.kind == case["error"]
        assert e.value.message
    else:
        node = parse(case["input"], case["names"], case["case_sensitive"])
        assert prefix(node) == case["prefix"]


def test_names_in():
    assert names_in("x^2+y*pi", False) == ["x", "y"]
    assert names_in("X+x", False) == ["x"]
    assert names_in("X+x", True) == ["X", "x"]
    assert names_in("sin(t)+e", False) == ["t"]
    with pytest.raises(FormulaError):
        names_in("2x", False)


def test_depth_counts_signs_and_powers():
    for text in ("-(" * 51 + "x" + ")" * 51, "x" + "^x" * 101, "(" * 101 + "x" + ")" * 101):
        with pytest.raises(FormulaError) as e:
            parse(text, ["x"], False)
        assert e.value.kind == "too_deep"
    parse("sin(" * 95 + "x" + ")" * 95, ["x"], False)


def test_variable_hides_constant():
    declared, plain = parse("i^2", ["i"], False), parse("i^2", [], False)
    assert isinstance(declared, Power) and isinstance(plain, Power)
    assert declared.operands[0] == Name("i", const=False)
    assert plain.operands[0] == Name("i", const=True)


def test_surrogate_message_encodes():
    with pytest.raises(FormulaError) as e:
        parse("x\ud800", ["x"], False)
    e.value.message.encode("utf-8")


def test_relation_sign_message():
    with pytest.raises(FormulaError) as e:
        parse("x^2-1+2 = 10", ["x"], False)
    assert e.value.message == "A formula cannot use “=”. Write only the expression, for example x^2+1."
    with pytest.raises(FormulaError) as e:
        parse("x>1", ["x"], False)
    assert e.value.message == "A formula cannot use “>”. Write only the expression, for example x^2+1."
