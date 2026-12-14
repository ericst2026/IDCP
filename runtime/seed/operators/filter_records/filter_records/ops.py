"""filter_records: Keep the rows matching a condition, e.g. amount > 100 and status == 'paid'."""

from __future__ import annotations
from flowsdk import Operator, param
from idfp.records import EXT, TableWriter, condition, iter_rows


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


class FilterRecords(_Table):
    output_ext = '.jsonl'
    name = "filter_records"
    version = "1.0.0"
    category = "records"
    description = "Keep the rows matching a condition, e.g. amount > 100 and status == 'paid'."
    params = {
        "where": param("", description="Condition: field < value, joined with and / or; also in [..], contains"),
        "keep": param(True, description="Keep matching rows (off: drop them)"),
        "format": param("jsonl", description="Output format", enum=["jsonl", "json", "csv", "parquet"]),
    }

    def process(self, item, ctx):
        if not str(self.p["where"]).strip():
            raise ValueError("filter_records: set `where`")
        test = condition(self.p["where"], ctx.params)
        seen = [0]

        def kept():
            for r in self.rows(item, ctx):
                seen[0] += 1
                if test(r) == bool(self.p["keep"]):
                    yield r

        return self.emit(item, ctx, kept(), lambda n: {"dropped": seen[0] - n})
