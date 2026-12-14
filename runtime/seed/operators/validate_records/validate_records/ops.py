"""validate_records: Check rows against rules (required, types, ranges, allowed values, patterns)."""

from __future__ import annotations
import re
from flowsdk import Operator, param
from idfp.records import EXT, TableWriter, cast, get_path, iter_rows


class _Table(Operator):
    category = "records"
    input_kind = "file"
    output_ext = ".jsonl"

    def rows(self, item, ctx):
        """The item's rows, streamed: files larger than memory are fine."""
        return iter_rows(item, ctx)

    def emit(self, item, ctx, rows, fields=None, fmt: str | None = None):
        """Stream rows into the output table (no list in memory); `fields` may be a callable run after the rows."""
        fmt = fmt or self.p["format"]
        w = TableWriter(fmt)
        try:
            w.write_all(rows)
        except BaseException:
            w.discard()
            raise
        return w.store(ctx, ctx.output_uri(item.key, EXT[fmt]), **((fields(w.rows) if callable(fields) else fields) or {}))


class ValidateRecords(_Table):
    output_ext = '.jsonl'
    name = "validate_records"
    version = "1.0.1"
    category = "records"
    description = "Check rows against rules (required, types, ranges, allowed values, patterns)."
    params = {
        "required": param([], description="Fields that must be present and not empty"),
        "types": param({}, description="{field: int | float | str | bool | date | datetime}"),
        "ranges": param({}, description="{field: [min, max]} (null for an open end)"),
        "allowed": param({}, description="{field: [allowed values]}"),
        "patterns": param({}, description="{field: regular expression}"),
        "on_invalid": param("fail", description="fail the item, drop bad rows, or mark them (_errors field)", enum=["fail", "drop", "mark"]),
        "format": param("jsonl", description="Output format", enum=["jsonl", "json", "csv", "parquet"]),
    }

    def _errors(self, r: dict) -> list[str]:
        errs = []
        for f in self.p["required"] or []:
            if get_path(r, f) in (None, ""):
                errs.append(f"{f}: required")
        for f, t in (self.p["types"] or {}).items():
            v = get_path(r, f)
            if v not in (None, ""):
                try:
                    cast(v, t)
                except (TypeError, ValueError):
                    errs.append(f"{f}: not {t}")
        for f, (lo, hi) in (self.p["ranges"] or {}).items():
            v = get_path(r, f)
            if v in (None, ""):
                continue
            try:
                x = float(v)
                if lo is not None and x < lo:
                    errs.append(f"{f}: {v} is below the minimum {lo}")
                elif hi is not None and x > hi:
                    errs.append(f"{f}: {v} is above the maximum {hi}")
            except (TypeError, ValueError):
                errs.append(f"{f}: not a number")
        for f, ok in (self.p["allowed"] or {}).items():
            v = get_path(r, f)
            if v not in (None, "") and v not in ok:
                errs.append(f"{f}: {v!r} not allowed")
        for f, rx in (self.p["patterns"] or {}).items():
            v = get_path(r, f)
            if v not in (None, "") and not re.fullmatch(rx, str(v)):
                errs.append(f"{f}: does not match {rx}")
        return errs

    def process(self, item, ctx):
        st = {"rows": 0, "bad": 0, "first": None}

        def checked():
            for i, r in enumerate(self.rows(item, ctx)):
                st["rows"] += 1
                errs = self._errors(r)
                if errs:
                    st["bad"] += 1
                    st["first"] = st["first"] or f"row {i}: {'; '.join(errs)}"
                    if self.p["on_invalid"] == "drop":
                        continue
                    if self.p["on_invalid"] == "mark":
                        r = {**r, "_errors": errs}
                yield r
            if st["bad"] and self.p["on_invalid"] == "fail":  # raised inside the write: the output is discarded
                raise ValueError(f"{st['bad']} of {st['rows']} rows are invalid; first: {st['first']}")

        return self.emit(item, ctx, checked(), lambda n: {"invalid": st["bad"], "valid": st["rows"] - st["bad"]})
