"""Open edX's calculator grammar (openedx-calc), read into a small tree; nothing here evaluates."""
from __future__ import annotations

from collections.abc import Collection
from dataclasses import dataclass, field

FUNCTIONS = frozenset({
    "sin", "cos", "tan", "sec", "csc", "cot", "sqrt", "log10", "log2", "ln", "exp",
    "arccos", "arcsin", "arctan", "arcsec", "arccsc", "arccot", "abs", "fact", "factorial",
    "sinh", "cosh", "tanh", "sech", "csch", "coth", "arcsinh", "arccosh", "arctanh", "arcsech", "arccsch", "arccoth",
})
CONSTANTS = frozenset({"pi", "e", "i", "j"})
MAX_LENGTH = 500
MAX_DEPTH = 100
_SIGNS = "+-"
_SPACE = " \t\r\n"
_ALLOWED = set("+-*/^().%'_|") | set(_SPACE)


def shown(name: str) -> str:
    """A name as messages echo it, cut to 40 characters."""
    return name if len(name) <= 40 else name[:39] + "…"


class FormulaError(Exception):
    def __init__(self, kind: str, message: str):
        super().__init__(message)
        self.kind = kind
        self.message = message


@dataclass
class Num:
    text: str                  # as typed, spaces removed


@dataclass
class Name:
    name: str                  # folded when case is off
    const: bool = False


@dataclass
class Call:
    fn: str
    arg: Node


@dataclass
class Sign:
    op: str                    # "+" or "-"
    arg: Node


@dataclass
class Chain:
    level: str                 # "sum", "product" or "parallel"
    first: Node
    rest: list[tuple[str, Node]] = field(default_factory=list)


@dataclass
class Power:
    operands: list[Node]       # right to left


Node = Num | Name | Call | Sign | Chain | Power

_SYNTAX = "This formula cannot be read: check its signs and brackets."


def _syntax() -> FormulaError:
    return FormulaError("syntax", _SYNTAX)


class _Reader:
    def __init__(self, text: str):
        self.s = text
        self.i = 0
        self.depth = 0

    def ws(self) -> None:
        while self.i < len(self.s) and self.s[self.i] in _SPACE:
            self.i += 1

    def peek(self) -> str:
        self.ws()
        return self.s[self.i] if self.i < len(self.s) else ""

    def enter(self) -> None:
        self.depth += 1
        if self.depth > MAX_DEPTH:
            raise FormulaError("too_deep", "This formula is nested too deeply.")

    def digits(self) -> str:
        start = self.i
        while self.i < len(self.s) and self.s[self.i].isascii() and self.s[self.i].isdigit():
            self.i += 1
        return self.s[start:self.i]

    def number(self) -> str | None:
        """A number with an optional sign, exponent and %; spaces may sit between its parts."""
        save = self.i
        self.ws()
        sign = ""
        if self.i < len(self.s) and self.s[self.i] in _SIGNS:
            sign = self.s[self.i]
            self.i += 1
            self.ws()
        body = self.digits()
        if body:
            if self.i < len(self.s) and self.s[self.i] == ".":
                self.i += 1
                body += "." + self.digits()
        elif self.i < len(self.s) and self.s[self.i] == "." and self.s[self.i + 1:self.i + 2].isdigit():
            self.i += 1
            body = "." + self.digits()
        else:
            self.i = save
            return None
        after = self.i
        self.ws()
        if self.i < len(self.s) and self.s[self.i] in "eE":
            mark = self.s[self.i]
            self.i += 1
            self.ws()
            esign = ""
            if self.i < len(self.s) and self.s[self.i] in _SIGNS:
                esign = self.s[self.i]
                self.i += 1
                self.ws()
            exp = self.digits()
            if exp:
                body += mark + esign + exp
                after = self.i
            else:
                self.i = after
        else:
            self.i = after
        self.ws()
        if self.i < len(self.s) and self.s[self.i] == "%":
            self.i += 1
            body += "%"
        else:
            self.i = after
        return sign + body

    def name(self) -> str | None:
        self.ws()
        start = self.i
        if not (self.i < len(self.s) and self.s[self.i].isascii() and self.s[self.i].isalpha()):
            return None
        while self.i < len(self.s) and (self.s[self.i].isascii() and self.s[self.i].isalnum() or self.s[self.i] == "_"):
            self.i += 1
        while self.i < len(self.s) and self.s[self.i] == "'":
            self.i += 1
        return self.s[start:self.i]

    def sum(self) -> Node:
        sign = None
        if self.peek() in _SIGNS and self.peek():
            sign = self.s[self.i]
            self.i += 1
            self.enter()
        first = self.product()
        if sign is not None:
            self.depth -= 1
            first = Sign("-" if sign == "-" else "+", first)
        rest = []
        while self.peek() in _SIGNS and self.peek():
            op = self.s[self.i]
            self.i += 1
            rest.append((op, self.product()))
        return Chain("sum", first, rest) if rest else first

    def product(self) -> Node:
        first = self.parallel()
        rest = []
        while self.peek() in ("*", "/"):
            op = self.s[self.i]
            self.i += 1
            rest.append((op, self.parallel()))
        return Chain("product", first, rest) if rest else first

    def parallel(self) -> Node:
        first = self.power()
        rest = []
        while self.peek() == "|":
            if self.s[self.i:self.i + 2] != "||":
                raise _syntax()
            self.i += 2
            rest.append(("||", self.power()))
        return Chain("parallel", first, rest) if rest else first

    def power(self) -> Node:
        operands = [self.atom()]
        entered = 0
        while self.peek() == "^":
            self.i += 1
            self.enter()
            entered += 1
            operands.append(self.atom())
        self.depth -= entered
        return Power(operands) if len(operands) > 1 else operands[0]

    def atom(self) -> Node:
        c = self.peek()
        if c == "(":
            self.i += 1
            self.enter()
            inner = self.sum()
            if self.peek() != ")":
                raise _syntax()
            self.i += 1
            self.depth -= 1
            self.after_atom(None)
            return inner
        text = self.number()
        if text is not None:
            self.after_atom("number")
            return Num(text)
        nm = self.name()
        if nm is None:
            raise _syntax()
        if self.peek() == "(":
            self.i += 1
            self.enter()
            arg = self.sum()
            if self.peek() != ")":
                raise _syntax()
            self.i += 1
            self.depth -= 1
            self.after_atom(None)
            return Call(nm, arg)
        self.after_atom("name")
        return Name(nm)

    def after_atom(self, kind: str | None) -> None:
        """Two parts side by side need a * between them."""
        c = self.peek()
        if not c:
            return
        letter = c.isascii() and c.isalpha()
        if letter or c == "(" or (kind != "number" and (c.isdigit() or c == ".")):
            raise FormulaError("implicit_product", "Put * between the two parts, for example 2*x.")


def _check_text(text: str) -> None:
    if len(text) > MAX_LENGTH:
        raise FormulaError("too_long", f"A formula can be at most {MAX_LENGTH} characters long.")
    for ch in text:
        if not ch.isascii() or not (ch.isalnum() or ch in _ALLOWED):
            if ch in "=<>":
                raise FormulaError("relation", f"A formula cannot use “{ch}”. Write only the expression, for example x^2+1.")
            if ch.isascii():
                raise _syntax()
            shown = "A character" if 0xD800 <= ord(ch) <= 0xDFFF else f"“{ch}”"
            raise FormulaError("not_ascii", f"{shown} cannot be used in a formula.")
    depth = 0
    for ch in text:
        depth += {"(": 1, ")": -1}.get(ch, 0)
        if depth < 0:
            raise FormulaError("bracket", "A closing bracket has no opening one.")
    if depth > 0:
        raise FormulaError("bracket", "A bracket is not closed.")


def _read(text: str) -> Node:
    _check_text(text)
    r = _Reader(text)
    if not r.peek():
        raise _syntax()
    tree = r.sum()
    if r.peek():
        raise _syntax()
    return tree


def _resolve(node: Node, names: Collection[str] | None, case_sensitive: bool, used: list[str]) -> Node:
    """Names become variables or constants; calls must name functions."""
    fold = (lambda s: s) if case_sensitive else str.lower
    if isinstance(node, Name):
        n = fold(node.name)
        if names is not None and n in {fold(x) for x in names}:
            return Name(n)
        if n in CONSTANTS:
            return Name(n, const=True)
        if names is not None:
            raise FormulaError("unknown_name", f"{shown(node.name)} is not a variable of this question.")
        if n not in used:
            used.append(n)
        return Name(n)
    if isinstance(node, Call):
        fn = fold(node.fn)
        if fn not in FUNCTIONS:
            raise FormulaError("not_function", f"{shown(node.fn)} is not a function.")
        return Call(fn, _resolve(node.arg, names, case_sensitive, used))
    if isinstance(node, Sign):
        return Sign(node.op, _resolve(node.arg, names, case_sensitive, used))
    if isinstance(node, Chain):
        return Chain(node.level, _resolve(node.first, names, case_sensitive, used),
                     [(op, _resolve(n, names, case_sensitive, used)) for op, n in node.rest])
    if isinstance(node, Power):
        return Power([_resolve(n, names, case_sensitive, used) for n in node.operands])
    return node


def parse(text: str, names: Collection[str], case_sensitive: bool) -> Node:
    return _resolve(_read(text), names, case_sensitive, [])


def names_in(text: str, case_sensitive: bool) -> list[str]:
    used: list[str] = []
    _resolve(_read(text), None, case_sensitive, used)
    return used


def prefix(node: Node) -> str:
    if isinstance(node, Num):
        return node.text
    if isinstance(node, Name):
        return node.name
    if isinstance(node, Call):
        return f"({node.fn} {prefix(node.arg)})"
    if isinstance(node, Sign):
        return f"({'neg' if node.op == '-' else 'pos'} {prefix(node.arg)})"
    if isinstance(node, Chain):
        out = prefix(node.first)
        for op, n in node.rest:
            out = f"({op} {out} {prefix(n)})"
        return out
    out = prefix(node.operands[-1])
    for n in reversed(node.operands[:-1]):
        out = f"(^ {prefix(n)} {out})"
    return out
