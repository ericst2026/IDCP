"""sample_records: Take a repeatable random sample of rows (a count or a fraction)."""

from __future__ import annotations
import random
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


class SampleRecords(_Table):
    output_ext = '.jsonl'
    name = "sample_records"
    version = "1.0.0"
    category = "records"
    description = "Take a repeatable random sample of rows (a count or a fraction)."
    params = {
        "rows": param(100, description="How many rows (used when fraction is 0)"),
        "fraction": param(0.0, description="Share of rows, e.g. 0.1"),
        "seed": param(42, description="Same seed = same sample"),
        "format": param("jsonl", description="Output format", enum=["jsonl", "json", "csv", "parquet"]),
    }

    def process(self, item, ctx):
        total = sum(1 for _ in self.rows(item, ctx))  # pass 1: count (the same sample as reading it whole)
        n = round(total * self.p["fraction"]) if self.p["fraction"] else min(int(self.p["rows"]), total)
        keep = set(random.Random(f"{self.p['seed']}:{item.key}").sample(range(total), n))
        return self.emit(item, ctx, (r for i, r in enumerate(self.rows(item, ctx)) if i in keep))
