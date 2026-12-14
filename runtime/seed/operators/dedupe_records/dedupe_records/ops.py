"""dedupe_records: Remove duplicate rows across all items (by key fields or whole rows). Any size: runs in parallel slices."""

from __future__ import annotations
import itertools
from flowsdk import Operator, param
from idfp.records import EXT, SPILL_EXT, RowSpill, TableWriter, dedupe_rows, get_path, iter_rows, read_spill


def _rows(group, ctx, source_field: str = ""):
    """Every row of every member of a group (or slice), streamed."""
    for it in group.items():
        if not it.uri:
            continue
        for r in iter_rows(it, ctx):
            yield {**r, source_field: it.key} if source_field else r


class DedupeRecords(Operator):
    name = "dedupe_records"
    version = "1.0.1"
    category = "aggregate"
    description = "Remove duplicate rows across all items (by key fields or whole rows). Any size: runs in parallel slices."
    shape = "aggregate"
    input_kind = "file"
    output_ext = ".jsonl"
    params = {
        "by": param([], description="Fields that identify a row (empty: the whole row)"),
        "keep": param("first", description="Which duplicate to keep (items in key order)", enum=["first", "last"]),
        "keep_empty": param(True, description="Keep every row whose `by` fields are all empty (false: they count as one value, only one is kept)"),
        "format": param("jsonl", description="Output format", enum=["jsonl", "json", "csv", "parquet"]),
    }

    def _keyfn(self):
        by = self.p["by"] or []
        if not by:
            return lambda r: r
        if not self.p.get("keep_empty", True):
            return lambda r: [get_path(r, f) for f in by]
        # rows with no key at all are not duplicates of each other (like NULL in SQL): each gets a key of its own
        # (a dict: never equal to a real key, which is a list)
        own = itertools.count()

        def key(r):
            k = [get_path(r, f) for f in by]
            return k if any(v not in (None, "") for v in k) else {"no key": next(own)}
        return key

    def partial(self, group, ctx):
        # de-duplicate the slice first (less to move); its kept rows stay at their positions, so the combine
        # of all slices keeps the same rows a single pass would
        stats: dict = {}
        spill = RowSpill().write_all(dedupe_rows(_rows(group, ctx), self._keyfn(), self.p["keep"], stats))
        return spill.store(ctx, ctx.output_uri(group.key, SPILL_EXT), duplicates=stats.get("rows", 0) - spill.rows)

    def combine(self, parts, ctx):
        states = list(parts.states())
        before = sum(int((s.fields or {}).get("duplicates") or 0) for s in states)
        stats: dict = {}
        rows = dedupe_rows((r for s in states for r in read_spill(s)), self._keyfn(), self.p["keep"], stats)
        w = TableWriter(self.p["format"])
        try:
            w.write_all(rows)
        except BaseException:
            w.discard()
            raise
        return w.store(ctx, ctx.output_uri(parts.key, EXT[self.p["format"]]), duplicates=before + stats.get("rows", 0) - w.rows)
