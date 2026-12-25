"""Open edX formularesponse imports as a maths formula question, or is skipped alone with its reason."""
import pytest

from tests.test_olx_quiz import conv, texts


def fx(answer="x^2+y", samples="x,y@1,2:3,4#10", extra="", typ=""):
    s = "" if samples is None else f' samples="{samples}"'
    t = f' type="{typ}"' if typ else ""
    return (f'<problem><p>Q</p><formularesponse answer="{answer}"{s}{t}>{extra}'
            f'<formulaequationinput/></formularesponse><p>R</p><numericalresponse answer="1"><textline/>'
            f'</numericalresponse></problem>')


def test_imports_as_maths():
    qs, rep = conv(fx())
    q = qs[0]
    assert (q.type, q.text_kind, q.correct_text) == ("text_answer", "math", "x^2+y")
    assert q.formula == {"variables": [{"name": "x", "low": 1.0, "high": 3.0}, {"name": "y", "low": 2.0, "high": 4.0}],
                         "samples": 10, "tolerance": "0.001%", "case_sensitive": False}
    assert not [t for t in texts(rep) if "skipped" in t]


def test_tolerance_and_case_carry_over():
    qs, _ = conv(fx(extra='<responseparam type="tolerance" default="1%"/>', typ="cs"))
    assert (qs[0].formula["tolerance"], qs[0].formula["case_sensitive"]) == ("1%", True)
    qs, _ = conv(fx(typ="ci,cs"))
    assert qs[0].formula["case_sensitive"] is False                 # Open edX: ci wins


def test_many_samples_lowered():
    qs, rep = conv(fx(samples="x,y@1,2:3,4#200"))
    assert qs[0].formula["samples"] == 100
    assert any("100" in t and "Question 1" in t for t in texts(rep))


def test_numbers_listed_as_variables_are_dropped():
    qs, rep = conv(fx(answer="2*n*I+1", samples="2,n,I,1@1,2,3,4:4,5,6,7#10"))
    assert qs[0].formula["variables"] == [{"name": "n", "low": 2.0, "high": 5.0}, {"name": "I", "low": 3.0, "high": 6.0}]
    assert "Question 1: the numbers 2, 1 in its sample variables were dropped with their ranges, since they are not variables" in texts(rep)
    assert not [t for t in texts(rep) if "skipped" in t]
    qs, rep = conv(fx(answer="n+1", samples="n, 1.5 @1,2:2,3#200"))
    assert qs[0].formula["variables"] == [{"name": "n", "low": 1.0, "high": 2.0}]
    assert ("Question 1: the number 1.5 in its sample variables was dropped with its range, since it is not a variable; "
            "its 200 sample points were lowered to 100") in texts(rep)
    qs, rep = conv(fx(answer="n+2", samples="n,2,2," + ",".join(c * 30 for c in "789") + "@1,1,1,1,1,1:2,2,2,2,2,2#5"))
    assert qs[0].formula["variables"] == [{"name": "n", "low": 1.0, "high": 2.0}]
    note = next(t for t in texts(rep) if "sample variables" in t)
    assert note.startswith("Question 1: the numbers 2, " + "7" * 30) and "…" in note and len(note) < 200


def test_twenty_variables_plus_numbers_import():
    names = [f"v{k}" for k in range(20)] + ["2", "1"]
    samples = ",".join(names) + "@" + ",".join(["1"] * 22) + ":" + ",".join(["2"] * 22) + "#5"
    qs, rep = conv(fx(answer="v0+v19", samples=samples))
    assert [v["name"] for v in qs[0].formula["variables"]] == names[:20]
    assert not [t for t in texts(rep) if "skipped" in t]
    names = [f"v{k}" for k in range(21)] + ["2"]
    samples = ",".join(names) + "@" + ",".join(["1"] * 22) + ":" + ",".join(["2"] * 22) + "#5"
    qs, rep = conv(fx(answer="v0", samples=samples))
    assert any("Question 1 was skipped" in t for t in texts(rep))


def test_samples_hold_at_most_forty_entries():
    def samples(n):
        return "x," + ",".join(["2"] * (n - 1)) + "@" + ",".join(["1"] * n) + ":" + ",".join(["2"] * n) + "#5"
    qs, rep = conv(fx(answer="x", samples=samples(40)))
    assert [v["name"] for v in qs[0].formula["variables"]] == ["x"]
    qs, rep = conv(fx(answer="x", samples=samples(41)))
    assert any("Question 1 was skipped" in t and "longer than Mathion allows" in t for t in texts(rep))


def test_a_repeated_number_is_named_once_with_all_its_ranges():
    qs, rep = conv(fx(answer="x", samples="x,2,2@1,2,3:4,5,6#10"))
    assert [v["name"] for v in qs[0].formula["variables"]] == ["x"]
    assert ("Question 1: the number 2, listed 2 times in its sample variables, was dropped with its ranges, "
            "since it is not a variable") in texts(rep)


def test_capital_variable_kept():
    qs, _ = conv(fx(answer="I*R", samples="I,R@1,1:2,2#5"))
    assert [v["name"] for v in qs[0].formula["variables"]] == ["I", "R"]


@pytest.mark.parametrize("answer,samples,typ", [
    ("x^2+y", None, ""),                                # no samples
    ("x^2+y", "x,y@1,2:3#10", ""),                      # malformed
    ("x^2+y", "x,y@1,2:3,4", ""),                       # no count
    ("x^2+y", "x,y@1,2:3,4#ten", ""),
    ("x^2+y", "x,y@3,2:1,4#10", ""),                    # low >= high
    ("x^2+y+z", "x,y@1,2:3,4#10", ""),                  # z has no range
    ("sin+x", "sin,x@1,2:3,4#10", ""),                  # a function name
    ("x+X", "x,X@1,2:3,4#10", ""),                      # case-only twins with case off
    ("+".join(f"v{k}" for k in range(21)), ",".join(f"v{k}" for k in range(21)) + "@"
     + ",".join(["1"] * 21) + ":" + ",".join(["2"] * 21) + "#5", ""),
    ("2x", "x,y@1,2:3,4#10", ""),                       # unreadable
    ("U_{ij}", "U_{ij}@1:2#5", ""),                     # a tensor name
    ("$a", "x@1:2#5", ""),
])
def test_skips_only_that_question(answer, samples, typ):
    qs, rep = conv(fx(answer=answer, samples=samples, typ=typ))
    assert [q.text_md for q in qs] == ["R"]
    assert any("Question 1 was skipped" in t for t in texts(rep)), texts(rep)


def test_twins_kept_with_case():
    qs, _ = conv(fx(answer="x+X", samples="x,X@1,2:3,4#10", typ="cs"))
    assert [v["name"] for v in qs[0].formula["variables"]] == ["x", "X"]


def test_huge_samples_refused_before_splitting():
    big = "x" + ",x" * 200000 + "@1:2#5"
    qs, rep = conv(fx(answer="x", samples=big))
    assert [q.text_md for q in qs] == ["R"]
    assert any("Question 1 was skipped" in t and len(t) < 400 for t in texts(rep))


def test_huge_count_not_echoed():
    qs, rep = conv(fx(samples="x,y@1,2:3,4#" + "9" * 1900))
    assert qs[0].formula["samples"] == 100
    assert all(len(t) < 400 for t in texts(rep))


def test_other_answers_reported():
    qs, rep = conv(fx(extra='<additional_answer answer="y+x^2"/>'))
    assert qs[0].correct_text == "x^2+y"
    assert any("other accepted answers were dropped" in t for t in texts(rep))


def test_long_names_within_the_limits_import():
    long = [c * 500 for c in "abcd"]
    samples = "x," + ",".join(long) + "@" + ",".join(["1"] * 5) + ":" + ",".join(["2"] * 5) + "#10"
    qs, rep = conv(fx(answer="x", samples=samples))
    assert [v["name"] for v in qs[0].formula["variables"]] == ["x", *long]
    assert not [t for t in texts(rep) if "skipped" in t]


def test_samples_over_the_limit_skip():
    from mathion.olx.quiz import SAMPLES_MAX
    qs, rep = conv(fx(answer="x", samples="x@1:2#10" + " " * SAMPLES_MAX))
    assert [q.type for q in qs] == ["numeric_answer"]
    assert any("longer than Mathion allows" in t for t in texts(rep))


def test_largest_samples_import():
    names = [c * 500 for c in "abcdefghijklmnopqrst"]
    low, high = "1." + "0" * 62, "2." + "0" * 62
    samples = ",".join(names) + "@" + ",".join([low] * 20) + ":" + ",".join([high] * 20) + "#100"
    qs, rep = conv(fx(answer=names[0], samples=samples))
    assert len(qs[0].formula["variables"]) == 20
    assert not [t for t in texts(rep) if "skipped" in t]


def test_unknown_space_in_the_answer_skips():
    qs, rep = conv(fx(answer="\u2003x", samples="x@1:2#10"))
    assert [q.type for q in qs] == ["numeric_answer"]
    assert any("skipped" in t for t in texts(rep))
