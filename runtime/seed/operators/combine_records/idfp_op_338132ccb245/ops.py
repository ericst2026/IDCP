"""combine_records: Union the rows of all items into one table (optionally sorted). Any size: runs in parallel slices."""

from __future__ import annotations
from flowsdk import Operator, param
from idfp.records import EXT, SPILL_EXT, RowSpill, TableWriter, get_path, iter_rows, merge_sorted, read_spill, sort_rows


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
    """Sort rows by fields; numbers (also numeric text) before other text, empty values last (also when descending: the
    key is then used with reverse=True, so the empty flag is inverted)."""
    def key(r):
        out = []
        for f in fields:
            v = get_path(r, f)
            n = _as_number(v)
            out.append(((v is None or v == "") != descending, 0 if n is not None else 1, n if n is not None else str(v)))
        return out
    return key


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


class CombineRecords(Operator):
    name = "combine_records"
    version = "1.0.1"
    category = "aggregate"
    description = "Union the rows of all items into one table (optionally sorted). Any size: runs in parallel slices."
    shape = "aggregate"
    input_kind = "file"
    output_ext = ".jsonl"
    params = {
        "sort_by": param([], description="Fields to sort by (empty: item order)"),
        "descending": param(False, description="Largest first"),
        "source_field": param("", description="Add a field holding each row's item key (empty: no)"),
        "format": param("jsonl", description="Output format", enum=["jsonl", "json", "csv", "parquet"]),
    }

    def _key(self):
        return sort_key(self.p["sort_by"], bool(self.p["descending"])) if self.p["sort_by"] else None

    def partial(self, group, ctx):
        rows = _rows(group, ctx, self.p["source_field"])
        if self._key():
            rows = sort_rows(rows, key=self._key(), reverse=bool(self.p["descending"]))
        return RowSpill().write_all(rows).store(ctx, ctx.output_uri(group.key, SPILL_EXT))

    def combine(self, parts, ctx):
        sources = [lambda s=s: read_spill(s) for s in parts.states()]
        if self._key():  # each slice is sorted: merge them
            rows = merge_sorted(sources, key=self._key(), reverse=bool(self.p["descending"]))
        else:
            rows = (r for open_ in sources for r in open_())
        return _write_table(ctx, parts.key, self.p["format"], rows, items=parts.count)
