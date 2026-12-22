"""Chemical formulas are checked as typed: spaces do not count, capital letters do."""


def chem_equal(answer: object, correct: str | None) -> bool:
    if not isinstance(answer, str) or not correct:
        return False
    a, c = "".join(answer.split()), "".join(correct.split())
    return bool(c) and a == c
