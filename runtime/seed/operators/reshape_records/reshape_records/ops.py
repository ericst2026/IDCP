"""reshape_records: Select, drop, rename and cast fields; fill defaults."""

from __future__ import annotations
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


class ReshapeRecords(_Table):
    output_ext = '.jsonl'
    name = "reshape_records"
    version = "1.0.0"
    category = "records"
    description = "Select, drop, rename and cast fields; fill defaults."
    params = {
        "select": param([], description="Fields to keep, in order (empty: all)"),
        "drop": param([], description="Fields to remove"),
        "rename": param({}, description="{old: new}"),
        "cast": param({}, description="{field: int | float | str | bool | date | datetime | json}"),
        "defaults": param({}, description="{field: value} for missing or empty fields"),
        "format": param("jsonl", description="Output format", enum=["jsonl", "json", "csv", "parquet"]),
    }

    def process(self, item, ctx):
        sel, drop = self.p["select"] or [], self.p["drop"] or []
        ren, types, dflt = self.p["rename"] or {}, self.p["cast"] or {}, self.p["defaults"] or {}
        return self.emit(item, ctx, (self._one(r, sel, drop, ren, types, dflt) for r in self.rows(item, ctx)))

    @staticmethod
    def _one(r, sel, drop, ren, types, dflt):
        row = {k: get_path(r, k) for k in sel} if sel else dict(r)
        for k in drop:
            row.pop(k, None)
        for k, v in dflt.items():
            if row.get(k) in (None, ""):
                row[k] = v
        for k, t in types.items():
            if k in row:
                try:
                    row[k] = cast(row[k], t)
                except (TypeError, ValueError) as exc:
                    raise ValueError(f"field {k!r}: cannot cast {row[k]!r} to {t}") from exc
        return {ren.get(k, k): v for k, v in row.items()}
