"""flatten_records: Flatten nested objects into a.b columns; explode list fields into rows."""

from __future__ import annotations
from flowsdk import Operator, param
from idfp.records import EXT, TableWriter, get_path, iter_rows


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


def _flatten(row: dict, prefix: str = "", sep: str = ".") -> dict:
    out: dict = {}
    for k, v in row.items():
        key = f"{prefix}{sep}{k}" if prefix else str(k)
        if isinstance(v, dict) and v:
            out.update(_flatten(v, key, sep))
        else:
            out[key] = v
    return out


class FlattenRecords(_Table):
    output_ext = '.jsonl'
    name = "flatten_records"
    version = "1.0.0"
    category = "records"
    description = "Flatten nested objects into a.b columns; explode list fields into rows."
    params = {
        "explode": param([], description="List fields to explode: one row per element"),
        "separator": param(".", description="Joins nested names"),
        "format": param("jsonl", description="Output format", enum=["jsonl", "json", "csv", "parquet"]),
    }

    def process(self, item, ctx):
        def explode(rows, f):
            for r in rows:
                vals = get_path(r, f)
                if isinstance(vals, list) and vals:
                    yield from ({**r, f: v} for v in vals)
                else:
                    yield r

        rows = self.rows(item, ctx)
        for f in self.p["explode"] or []:
            rows = explode(rows, f)
        return self.emit(item, ctx, (_flatten(r, sep=self.p["separator"]) for r in rows))
