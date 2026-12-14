"""aggregate_records: Group rows by fields and compute totals (count, sum, avg, min, max, distinct). Any size: runs in parallel slices."""

from __future__ import annotations
import json
from flowsdk import Operator, param
from idfp.records import EXT, TableWriter, get_path, iter_rows


def _rows(group, ctx, source_field: str = ""):
    """Every row of every member of a group (or slice), streamed."""
    for it in group.items():
        if not it.uri:
            continue
        for r in iter_rows(it, ctx):
            yield {**r, source_field: it.key} if source_field else r


def _write_table(ctx, key: str, fmt: str, rows, **fields):
    """Stream rows into a table file and store it as the step's output."""
    w = TableWriter(fmt)
    try:
        w.write_all(rows)
    except BaseException:
        w.discard()
        raise
    return w.store(ctx, ctx.output_uri(key, EXT[fmt]), **fields)


_METRICS = ("count", "sum", "avg", "min", "max", "distinct", "first", "last", "list")


def _num(v):
    if isinstance(v, bool) or v in (None, ""):
        return None
    try:
        return float(v) if not isinstance(v, (int, float)) else v
    except (TypeError, ValueError):
        return None


_ALL = object()


def _lo(a, b):
    try:
        return min(a, b)
    except TypeError:  # mixed numbers and text: compare as text
        return min(str(a), str(b))


def _hi(a, b):
    try:
        return max(a, b)
    except TypeError:
        return max(str(a), str(b))


class _Acc:
    """One running total. Its state is JSON, so slices computed on different workers can be merged."""

    def __init__(self, metric: str):
        self.metric, self.n, self.total, self.lo, self.hi, self.seen, self.first, self.last = metric, 0, 0, None, None, set(), None, None
        self.values: list = []

    def add(self, v):
        m = self.metric
        if m == "count":
            if v is _ALL or v not in (None, ""):
                self.n += 1
            return
        if v in (None, ""):
            return
        if m in ("sum", "avg"):
            x = _num(v)
            if x is not None:
                self.total += x
                self.n += 1
        elif m in ("min", "max"):
            x = _num(v)
            x = v if x is None else x
            self.lo = x if self.lo is None else _lo(self.lo, x)
            self.hi = x if self.hi is None else _hi(self.hi, x)
        elif m == "distinct":
            self.seen.add(json.dumps(v, sort_keys=True, default=str))
        elif m in ("first", "last"):
            self.first = v if self.first is None else self.first
            self.last = v
        elif m == "list":
            self.values.append(v)

    def state(self) -> list:
        return [self.n, self.total, self.lo, self.hi, sorted(self.seen), self.first, self.last, self.values]

    def merge(self, s: list) -> None:
        """Add a later slice's state (slices arrive in member order: first stays, last moves on)."""
        n, total, lo, hi, seen, first, last, values = s
        self.n += n
        self.total += total
        if lo is not None:
            self.lo = lo if self.lo is None else _lo(self.lo, lo)
        if hi is not None:
            self.hi = hi if self.hi is None else _hi(self.hi, hi)
        self.seen.update(seen)
        if self.first is None:
            self.first = first
        if last is not None:
            self.last = last
        self.values.extend(values)

    def result(self):
        m = self.metric
        return {"count": self.n, "sum": self.total, "avg": (self.total / self.n) if self.n else None, "min": self.lo, "max": self.hi,
                "distinct": len(self.seen), "first": self.first, "last": self.last, "list": self.values}[m]


def parse_metric(spec: str) -> tuple[str, str | None]:
    """'sum:amount' -> ('sum', 'amount'); 'count' -> ('count', None)."""
    metric, _, field = str(spec).partition(":")
    metric = metric.strip().lower()
    if metric not in _METRICS:
        raise ValueError(f"unknown metric {metric!r} (one of {', '.join(_METRICS)}; e.g. sum:amount)")
    if metric != "count" and not field.strip():
        raise ValueError(f"{metric} needs a field, e.g. {metric}:amount")
    return metric, field.strip() or None


class AggregateRecords(Operator):
    name = "aggregate_records"
    version = "1.0.0"
    category = "aggregate"
    description = "Group rows by fields and compute totals (count, sum, avg, min, max, distinct). Any size: runs in parallel slices."
    shape = "aggregate"
    input_kind = "file"
    output_ext = ".jsonl"
    params = {
        "by": param([], description="Fields to group rows by (empty: one row of totals)"),
        "metrics": param({"rows": "count"}, description="{output: 'count' | 'sum:f' | 'avg:f' | 'min:f' | 'max:f' | 'distinct:f' | 'first:f' | 'last:f' | 'list:f'}"),
        "format": param("jsonl", description="Output format", enum=["jsonl", "json", "csv", "parquet"]),
    }

    def _metrics(self) -> dict:
        return {out: parse_metric(spec) for out, spec in (self.p["metrics"] or {"rows": "count"}).items()}

    def _gk(self, keys: dict) -> tuple:
        return tuple(json.dumps(keys.get(f), sort_keys=True, default=str) for f in self.p["by"] or [])

    def partial(self, group, ctx):
        metrics, by = self._metrics(), list(self.p["by"] or [])
        groups: dict = {}
        for r in _rows(group, ctx):
            keys = {f: get_path(r, f) for f in by}
            gk = self._gk(keys)
            if gk not in groups:
                groups[gk] = (keys, {o: _Acc(m) for o, (m, _) in metrics.items()})
            accs = groups[gk][1]
            for o, (m, f) in metrics.items():
                accs[o].add(_ALL if f is None else get_path(r, f))
        return {"groups": [[keys, {o: a.state() for o, a in accs.items()}] for keys, accs in groups.values()]}

    def combine(self, parts, ctx):
        metrics = self._metrics()
        groups: dict = {}
        for st in parts.states():
            for keys, states in st["groups"]:
                gk = self._gk(keys)
                if gk not in groups:
                    groups[gk] = (keys, {o: _Acc(m) for o, (m, _) in metrics.items()})
                for o, s in states.items():
                    if o in groups[gk][1]:
                        groups[gk][1][o].merge(s)
        out = [{**keys, **{o: a.result() for o, a in accs.items()}} for keys, accs in groups.values()]
        if not self.p["by"] and not out:
            out = [{o: _Acc(m).result() for o, (m, _) in metrics.items()}]
        return _write_table(ctx, parts.key, self.p["format"], out, groups=len(out))
