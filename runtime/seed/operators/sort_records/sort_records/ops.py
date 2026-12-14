"""sort_records: Sort rows by one or more fields."""

from __future__ import annotations
from flowsdk import Operator, param
from idfp.records import EXT, TableWriter, get_path, iter_rows, sort_rows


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


def _as_number(v):
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return v
    try:
        return float(v)  # CSV numbers arrive as text
    except (TypeError, ValueError):
        return None


def sort_key(fields: list[str], descending: bool = False):
    """Sort rows by fields; numbers (also numeric text) before other text, empty values last (also when descending:
    the key is then used with reverse=True, so the empty flag is inverted)."""
    def key(r):
        out = []
        for f in fields:
            v = get_path(r, f)
            n = _as_number(v)
            out.append(((v is None or v == "") != descending, 0 if n is not None else 1, n if n is not None else str(v)))
        return out
    return key


class SortRecords(_Table):
    output_ext = '.jsonl'
    name = "sort_records"
    version = "1.0.1"
    category = "records"
    description = "Sort rows by one or more fields."
    params = {
        "by": param([], description="Fields to sort by"),
        "descending": param(False, description="Largest first"),
        "limit": param(0, description="Keep only the first N rows (0: all)"),
        "format": param("jsonl", description="Output format", enum=["jsonl", "json", "csv", "parquet"]),
    }

    def process(self, item, ctx):
        import heapq

        desc, limit = bool(self.p["descending"]), int(self.p["limit"] or 0)
        key = sort_key(self.p["by"] or [], desc)
        if limit:  # top N: only N rows in memory
            rows = (heapq.nlargest if desc else heapq.nsmallest)(limit, self.rows(item, ctx), key=key)
        else:  # external merge sort: any size
            rows = sort_rows(self.rows(item, ctx), key=key, reverse=desc)
        return self.emit(item, ctx, rows)
