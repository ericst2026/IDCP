"""Expression check rules (the data catalog's Check rules page): read here, never run as Python.

Two kinds:

- a **row** rule: a condition every row must meet, in the language of a step's `filter_records` `where`
  (records.parse_condition): ``amount >= 0 and status in ['paid', 'refunded']``. The check counts the rows that do
  not meet it; its limits (a share of rows, a warning share) apply like for the built-in rules.
- a **dataset** rule: one condition over aggregates of the whole data:
  ``count() >= 1000 and share(status == 'paid') between 0.5 and 1`` or ``count_distinct(id) == count()``.

Aggregates: count(), count_distinct(f), null_count(f) (empty values: missing, null, blank text, [] or {}),
sum(f), avg(f), min(f), max(f) (numbers only, numbers written as text count) and share(<row condition>) (the share of
rows meeting it, 0 to 1). Between them: numbers, + - * /, comparisons (< <= > >= == !=), `x between a and b`,
and / or / not, brackets. An aggregate without a value (the avg of no numbers, the share of no rows) makes every
comparison with it false.

`parse` builds a small tree of tuples from tokens; nothing in the text is ever evaluated by Python. `Aggregator` feeds
rows to it (profile.py), `sql_*` turn it into SQL for a whole table inside the database.
"""

from __future__ import annotations

import hashlib
import json
import re
from typing import Any

from .records import ConditionError, get_path, parse_condition, test_condition

MAX_LEN = 2000      # characters of one expression
MAX_DEPTH = 30      # nesting (brackets, not, operators)
DISTINCT_CAP = 5_000_000
FUNCS = {"count": 0, "count_distinct": 1, "null_count": 1, "sum": 1, "avg": 1, "min": 1, "max": 1, "share": 1}
CMP = ("<=", ">=", "==", "!=", "<", ">")


class ExprError(ValueError):
    """An expression that cannot be read: the message names the position (1-based); `pos` is 0-based."""

    def __init__(self, message: str, pos: int = 0):
        super().__init__(message)
        self.pos = pos


def _empty(v: Any) -> bool:
    return v is None or (isinstance(v, str) and not v.strip()) or (isinstance(v, (list, dict)) and not v)


def _num(v: Any):
    if isinstance(v, bool) or v is None:
        return None
    if isinstance(v, (int, float)):
        return v
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


# ---------------------------------------------------------------- row rules

def parse_row(text: str) -> list[list[tuple]]:
    """A row condition -> its clauses (records.parse_condition); ExprError with the position when it cannot be read."""
    src = str(text or "")
    if not src.strip():
        raise ExprError("the condition is empty", 0)
    if len(src) > MAX_LEN:
        raise ExprError(f"the condition is too long (at most {MAX_LEN} characters)", MAX_LEN)
    try:
        return parse_condition(src, allow_params=False)
    except ConditionError as exc:
        raise ExprError(str(exc), exc.pos) from None


# ---------------------------------------------------------------- dataset (aggregate) rules: tokens

_TOKEN = re.compile(r"""
    (?P<ws>\s+)
  | (?P<num>(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)
  | (?P<str>'[^']*'|"[^"]*")
  | (?P<name>[^\W\d][\w.]*)
  | (?P<op><=|>=|==|!=|<|>|\+|-|\*|/|\(|\)|,)
""", re.X)


def _tokens(src: str) -> list[tuple]:
    """[(kind, value, pos)]; the condition inside share(...) is kept whole as one 'cond' token."""
    out = []
    i = 0
    while i < len(src):
        m = _TOKEN.match(src, i)
        if not m:
            raise ExprError(f"unexpected {src[i]!r} at position {i + 1}", i)
        kind = m.lastgroup
        if kind == "ws":
            i = m.end()
            continue
        val = m.group(kind)
        if kind == "name" and val.lower() == "share":
            j = m.end()
            while j < len(src) and src[j].isspace():
                j += 1
            if j < len(src) and src[j] == "(":
                end = _closing(src, j)
                out += [("name", val, i), ("op", "(", j), ("cond", src[j + 1:end], j + 1), ("op", ")", end)]
                i = end + 1
                continue
        out.append((kind, val, i))
        i = m.end()
    out.append(("end", "", len(src)))
    return out


def _closing(src: str, start: int) -> int:
    """The position of the bracket closing the one at `start` (quotes and lists inside skipped)."""
    depth = 0
    quote = ""
    for k in range(start, len(src)):
        ch = src[k]
        if quote:
            if ch == quote:
                quote = ""
        elif ch in "'\"":
            quote = ch
        elif ch in "([":
            depth += 1
        elif ch in ")]":
            depth -= 1
            if depth == 0:
                return k
    raise ExprError(f"the bracket at position {start + 1} is not closed", start)


# ---------------------------------------------------------------- dataset rules: parser

class _Parser:
    """Recursive descent: or < and < not < comparison/between < + - < * / < unary minus < atom.
    Nodes: ('num', x), ('agg', fn, arg, label), ('neg', a), ('arith', op, a, b), ('cmp', op, a, b),
    ('between', x, lo, hi), ('and', a, b), ('or', a, b), ('not', a). Booleans and numbers are told apart here."""

    def __init__(self, src: str):
        self.src = src
        self.toks = _tokens(src)
        self.i = 0
        self.depth = 0

    def peek(self):
        return self.toks[self.i]

    def take(self):
        t = self.toks[self.i]
        self.i += 1
        return t

    def word(self, w: str) -> bool:
        k, v, _ = self.peek()
        return k == "name" and v.lower() == w

    def expect_op(self, op: str):
        k, v, pos = self.take()
        if k != "op" or v != op:
            raise ExprError(f"expected {op!r} at position {pos + 1}" + (f", found {v!r}" if v else " (end of the expression)"), pos)

    def deeper(self, pos: int):
        self.depth += 1
        if self.depth > MAX_DEPTH:
            raise ExprError(f"the expression is nested too deeply (at most {MAX_DEPTH} levels) at position {pos + 1}", pos)

    def parse(self):
        node, typ = self.or_()
        k, v, pos = self.peek()
        if k != "end":
            raise ExprError(f"unexpected {v!r} at position {pos + 1}", pos)
        if typ != "bool":
            raise ExprError("the expression must be a condition (a comparison such as count() >= 1), not a number", 0)
        return node

    def need_bool(self, typ, pos):
        if typ != "bool":
            raise ExprError(f"a condition is expected at position {pos + 1} (and / or / not combine comparisons)", pos)

    def or_(self):
        pos = self.peek()[2]
        a, ta = self.and_()
        while self.word("or"):
            self.need_bool(ta, pos)
            p = self.take()[2]
            b, tb = self.and_()
            self.need_bool(tb, p + 3)
            a, ta = ("or", a, b), "bool"
        return a, ta

    def and_(self):
        pos = self.peek()[2]
        a, ta = self.not_()
        while self.word("and"):
            self.need_bool(ta, pos)
            p = self.take()[2]
            b, tb = self.not_()
            self.need_bool(tb, p + 4)
            a, ta = ("and", a, b), "bool"
        return a, ta

    def not_(self):
        if self.word("not"):
            pos = self.take()[2]
            self.deeper(pos)
            a, ta = self.not_()
            self.depth -= 1
            self.need_bool(ta, pos + 4)
            return ("not", a), "bool"
        return self.cmp()

    def cmp(self):
        pos = self.peek()[2]
        a, ta = self.add()
        k, v, p = self.peek()
        if k == "op" and v in CMP:
            self.take()
            b, tb = self.add()
            if ta != "num" or tb != "num":
                raise ExprError(f"{v} compares numbers (aggregates such as count()) at position {p + 1}", p)
            return ("cmp", v, a, b), "bool"
        if self.word("between"):
            self.take()
            lo, tl = self.add()
            if not self.word("and"):
                k2, v2, p2 = self.peek()
                raise ExprError(f"expected 'and' at position {p2 + 1} (x between low and high)", p2)
            self.take()
            hi, th = self.add()
            if "bool" in (ta, tl, th):
                raise ExprError(f"between compares numbers at position {p + 1}", p)
            return ("between", a, lo, hi), "bool"
        return a, ta

    def add(self):
        a, ta = self.mul()
        while True:
            k, v, p = self.peek()
            if k != "op" or v not in ("+", "-"):
                return a, ta
            self.take()
            b, tb = self.mul()
            if ta != "num" or tb != "num":
                raise ExprError(f"{v} works on numbers at position {p + 1}", p)
            a = ("arith", v, a, b)

    def mul(self):
        a, ta = self.unary()
        while True:
            k, v, p = self.peek()
            if k != "op" or v not in ("*", "/"):
                return a, ta
            self.take()
            b, tb = self.unary()
            if ta != "num" or tb != "num":
                raise ExprError(f"{v} works on numbers at position {p + 1}", p)
            a = ("arith", v, a, b)

    def unary(self):
        k, v, p = self.peek()
        if k == "op" and v == "-":
            self.take()
            self.deeper(p)
            a, ta = self.unary()
            self.depth -= 1
            if ta != "num":
                raise ExprError(f"- works on numbers at position {p + 1}", p)
            return ("neg", a), "num"
        return self.atom()

    def atom(self):
        k, v, p = self.take()
        if k == "num":
            return ("num", float(v) if any(c in v for c in ".eE") else int(v)), "num"
        if k == "op" and v == "(":
            self.deeper(p)
            node = self.or_()
            self.depth -= 1
            self.expect_op(")")
            return node
        if k == "name":
            fn = v.lower()
            if fn in ("and", "or", "not", "between"):
                raise ExprError(f"unexpected {v!r} at position {p + 1}", p)
            if fn not in FUNCS:
                if self.peek()[1] == "(":
                    raise ExprError(f"unknown function {v!r} at position {p + 1} (use {', '.join(f + '()' for f in FUNCS)})", p)
                raise ExprError(f"{v!r} at position {p + 1}: a field can only be used inside an aggregate, e.g. sum({v})", p)
            self.expect_op("(")
            if fn == "count":
                self.expect_op(")")
                return ("agg", "count", None, "count()"), "num"
            if fn == "share":
                ck, cv, cp = self.take()
                if not cv.strip():
                    raise ExprError(f"share() needs a row condition at position {cp + 1}, e.g. share(status == 'paid')", cp)
                try:
                    cond = parse_condition(cv, allow_params=False)
                except ConditionError as exc:
                    raise ExprError(str(exc).replace(f"at position {exc.pos + 1}", f"at position {cp + exc.pos + 1}"), cp + exc.pos) from None
                self.expect_op(")")
                return ("agg", "share", cond, f"share({cv.strip()})"), "num"
            fk, fv, fp = self.take()
            if fk == "str":
                field = fv[1:-1]
            elif fk == "name":
                field = fv
            else:
                raise ExprError(f"{fn}() needs a field name at position {fp + 1}", fp)
            if not field.strip():
                raise ExprError(f"{fn}() needs a field name at position {fp + 1}", fp)
            self.expect_op(")")
            return ("agg", fn, field, f"{fn}({field})"), "num"
        if k == "str":
            raise ExprError(f"text {v} at position {p + 1}: comparisons are between numbers (quote a field name only inside an aggregate)", p)
        if k == "end":
            raise ExprError(f"the expression ends too early (position {p + 1})", p)
        raise ExprError(f"unexpected {v!r} at position {p + 1}", p)


def parse_dataset(text: str):
    """A dataset rule -> its tree; ExprError (with the position) when it cannot be read."""
    src = str(text or "")
    if not src.strip():
        raise ExprError("the expression is empty", 0)
    if len(src) > MAX_LEN:
        raise ExprError(f"the expression is too long (at most {MAX_LEN} characters)", MAX_LEN)
    return _Parser(src).parse()


def validate(kind: str, text: str) -> dict:
    """The helper's answer when a rule is saved: {ok: true} or {error, pos} (pos 0-based)."""
    try:
        if kind == "row":
            parse_row(text)
        elif kind == "dataset":
            parse_dataset(text)
        else:
            return {"error": f"unknown expression kind {kind!r}", "pos": 0}
    except ExprError as exc:
        return {"error": str(exc), "pos": exc.pos}
    return {"ok": True}


def aggregates(node) -> list[tuple]:
    """The aggregate nodes of a tree, each once (by label)."""
    out: dict[str, tuple] = {}

    def walk(n):
        if n[0] == "agg":
            out.setdefault(n[3], n)
        else:
            for x in n[1:]:
                if isinstance(x, tuple):
                    walk(x)
    walk(node)
    return list(out.values())


def evaluate(node, values: dict):
    """The tree's value given each aggregate's value (by label); None for a number without a value."""
    t = node[0]
    if t == "num":
        return node[1]
    if t == "agg":
        return values.get(node[3])
    if t == "neg":
        a = evaluate(node[1], values)
        return None if a is None else -a
    if t == "arith":
        a, b = evaluate(node[2], values), evaluate(node[3], values)
        if a is None or b is None:
            return None
        op = node[1]
        if op == "/":
            return None if b == 0 else a / b
        return a + b if op == "+" else a - b if op == "-" else a * b
    if t == "cmp":
        a, b = evaluate(node[2], values), evaluate(node[3], values)
        if a is None or b is None:
            return False
        return {"<": a < b, "<=": a <= b, ">": a > b, ">=": a >= b, "==": a == b, "!=": a != b}[node[1]]
    if t == "between":
        x, lo, hi = (evaluate(n, values) for n in node[1:])
        return None not in (x, lo, hi) and lo <= x <= hi
    if t == "and":
        return bool(evaluate(node[1], values)) and bool(evaluate(node[2], values))
    if t == "or":
        return bool(evaluate(node[1], values)) or bool(evaluate(node[2], values))
    if t == "not":
        return not evaluate(node[1], values)
    raise ValueError(f"unknown node {t!r}")


def _show(v) -> str:
    if v is None:
        return "no value"
    if isinstance(v, float):
        return f"{v:.6g}"
    return str(v)


def describe(values: dict) -> str:
    return ", ".join(f"{k} = {_show(v)}" for k, v in values.items())


class Aggregator:
    """Feeds rows to every aggregate of a dataset rule, in one pass."""

    def __init__(self, node):
        self.node = node
        self.aggs = aggregates(node)
        self.rows = 0
        self.state = {a[3]: {"n": 0, "sum": 0.0, "min": None, "max": None, "hit": 0, "seen": set(), "over": False} for a in self.aggs}

    def row(self, r: dict) -> None:
        self.rows += 1
        for _, fn, arg, label in self.aggs:
            s = self.state[label]
            if fn == "count":
                continue
            if fn == "share":
                s["hit"] += test_condition(arg, r)
                continue
            v = get_path(r, arg)
            if fn == "null_count":
                s["hit"] += _empty(v)
            elif fn == "count_distinct":
                if _empty(v) or s["over"]:
                    continue
                s["seen"].add(hashlib.blake2b(json.dumps(v, sort_keys=True, default=str).encode(), digest_size=12).digest())
                if len(s["seen"]) > DISTINCT_CAP:
                    s["over"], s["seen"] = True, set()
            else:
                x = _num(v)
                if x is None:
                    continue
                s["n"] += 1
                s["sum"] += x
                s["min"] = x if s["min"] is None or x < s["min"] else s["min"]
                s["max"] = x if s["max"] is None or x > s["max"] else s["max"]

    def values(self) -> dict:
        out = {}
        for _, fn, _, label in self.aggs:
            s = self.state[label]
            if fn == "count":
                out[label] = self.rows
            elif fn == "share":
                out[label] = round(s["hit"] / self.rows, 6) if self.rows else None
            elif fn == "null_count":
                out[label] = s["hit"]
            elif fn == "count_distinct":
                if s["over"]:
                    raise ValueError(f"{label}: more than {DISTINCT_CAP} distinct values")
                out[label] = len(s["seen"])
            elif fn == "sum":
                out[label] = s["sum"] if s["n"] else 0
            elif fn == "avg":
                out[label] = s["sum"] / s["n"] if s["n"] else None
            else:
                out[label] = s[fn]
        return out


# ---------------------------------------------------------------- SQL (a whole table, inside the database)

def sql_empty(sa, col):
    """Empty as the checks mean it, in SQL: NULL or blank text."""
    return sa.or_(col.is_(None), sa.func.trim(sa.cast(col, sa.String)) == "")


def sql_condition(sa, alternatives, column):
    """A parsed row condition as an SQL boolean (NULLs as Python reads them: a missing value fails all but == and !=)."""
    ors = []
    for clauses in alternatives:
        ands = []
        for path, op, want in clauses:
            c = column(path)
            if op == "==":
                ands.append(c.is_(None) if want is None else c == want)
            elif op == "!=":
                ands.append(c.is_not(None) if want is None else sa.or_(c != want, c.is_(None)))
            elif op in ("<", "<=", ">", ">="):
                ands.append({"<": c < want, "<=": c <= want, ">": c > want, ">=": c >= want}[op])
            elif op in ("in", "not in"):
                vals = list(want) if isinstance(want, (list, tuple)) else [want]
                ands.append(c.in_(vals) if op == "in" else sa.and_(c.is_not(None), c.not_in(vals)))
            elif op == "contains":
                ands.append(sa.cast(c, sa.String).contains(str(want), autoescape=True))
            else:
                raise ValueError(f"operator {op!r} cannot be checked inside the database")
        ors.append(sa.and_(*ands))
    return sa.or_(*ors)


def sql_count_if(sa, cond):
    """SUM(CASE WHEN cond THEN 1 ELSE 0 END): a NULL condition counts as not met."""
    return sa.func.coalesce(sa.func.sum(sa.case((cond, 1), else_=0)), 0)


def sql_aggregate(sa, agg, column):
    _, fn, arg, _ = agg
    if fn == "count":
        return sa.func.count()
    if fn == "share":
        return sql_count_if(sa, sql_condition(sa, arg, column))  # divided by the row count afterwards
    c = column(arg)
    if fn == "null_count":
        return sql_count_if(sa, sql_empty(sa, c))
    if fn == "count_distinct":
        return sa.func.count(sa.distinct(sa.case((sa.not_(sql_empty(sa, c)), c), else_=None)))
    return {"sum": sa.func.sum, "avg": sa.func.avg, "min": sa.func.min, "max": sa.func.max}[fn](c)
