"""convert_records: Convert a table between CSV, JSON, JSON Lines and Parquet."""

from __future__ import annotations
from flowsdk import Operator, param
from idfp.records import EXT, TableWriter, iter_rows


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


class ConvertRecords(_Table):
    output_ext = '.jsonl'
    name = "convert_records"
    version = "1.0.0"
    category = "records"
    description = "Convert a table between CSV, JSON, JSON Lines and Parquet."
    params = {"format": param("parquet", description="Output format", enum=["jsonl", "json", "csv", "parquet"])}

    def process(self, item, ctx):
        return self.emit(item, ctx, self.rows(item, ctx))
