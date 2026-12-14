"""split_records: Split a table into items: chunks of N rows, or one item per value of a field."""

from __future__ import annotations
import re
from flowsdk import NewItem, Operator, param
from idfp.records import EXT, TableWriter, get_path, iter_rows, sort_rows


def safe_name(value) -> str:
    """A value usable as one part of an item key (no path separators, never . or ..)."""
    s = re.sub(r"[\\/]+", "_", str(value if value is not None else "")).strip()
    return "" if s in (".", "..") else s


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


class SplitRecords(_Table):
    """Chunks are written by the operator itself and passed on as item references (NewItem)."""
    output_ext = '.jsonl'

    name = "split_records"
    version = "1.0.0"
    category = "records"
    description = "Split a table into items: chunks of N rows, or one item per value of a field."
    shape = "split"
    params = {
        "rows_per_item": param(1000, description="Rows per chunk (when `by` is empty)"),
        "by": param("", description="Field: one item per distinct value"),
        "format": param("jsonl", description="Output format", enum=["jsonl", "json", "csv", "parquet"]),
    }

    def process(self, item, ctx):
        from idfp.storage import join

        # streamed: one chunk file is written at a time, so the table may be larger than memory. By value, the rows
        # are first sorted by that value on local disk (stable: each chunk keeps the rows' order).
        fmt, by = self.p["format"], self.p["by"]
        size = max(1, int(self.p["rows_per_item"]))
        if by:
            value = lambda r: str(get_path(r, by, "") if get_path(r, by, "") is not None else "")  # noqa: E731
            rows = ((safe_name(value(r)) or "(empty)", r) for r in sort_rows(self.rows(item, ctx), key=value))
        else:
            rows = ((f"{i // size:04d}", r) for i, r in enumerate(self.rows(item, ctx)))
        w, name = None, None

        def close():
            key = f"{item.key}/{name}"
            done = w.store(ctx, join(ctx.run_root, ctx.step_id, f"{key}{EXT[fmt]}"))
            return NewItem(key=key, uri=done.uri, fingerprint=done.sha, meta={"rows": w.rows, "ext": EXT[fmt], "parent_key": item.key,
                                                                             **({by: name} if by else {})})

        try:
            for n, r in rows:
                if n != name:
                    if w is not None:
                        yield close()
                    w, name = TableWriter(fmt), n
                w.write(r)
            if w is not None:
                yield close()
                w = None
        finally:
            if w is not None and not w.closed:
                w.discard()
