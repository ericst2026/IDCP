"""join_records: Join each row with the matching rows of another step's table (the step's lookup, match all)."""

from __future__ import annotations
from flowsdk import Operator, param
from idfp.records import EXT, TableWriter, fmt_of, get_path, iter_rows
from idfp.storage import uri_ext


class JoinRecords(Operator):
    name = "join_records"
    version = "1.0.0"
    category = "records"
    description = "Join each row with the matching rows of another step's table (the step's lookup, match all): inner or left join."
    input_kind = "file"
    output_ext = ".jsonl"
    params = {
        "on": param("", description="The field both tables share (or set left_on and right_on)"),
        "left_on": param("", description="The field of this step's rows (empty: on)"),
        "right_on": param("", description="The field of the lookup table's rows (empty: on)"),
        "how": param("inner", description="inner: only rows with a match; left: every row, empty right fields when none", enum=["inner", "left"]),
        "columns": param([], description="The lookup table's fields to add (empty: all but its key)"),
        "suffix": param("_right", description="Added to a lookup field whose name the row already has"),
        "format": param("same", description="Output format (same: the input's; database rows: jsonl)", enum=["same", "jsonl", "json", "csv", "parquet"]),
    }

    def _keys(self) -> tuple[str, str]:
        left = str(self.p["left_on"] or self.p["on"] or "").strip()
        right = str(self.p["right_on"] or self.p["on"] or "").strip()
        if not left or not right:
            raise ValueError("join_records: set `on` (the field both tables share), or `left_on` and `right_on`")
        return left, right

    def process(self, item, ctx):
        from flowsdk import Lookup

        if not isinstance(getattr(ctx, "lookup", None), Lookup):
            raise ValueError("join_records needs the table to join with: on the Inputs tab, choose it as Lookup with match all")
        left_on, right_on = self._keys()
        # the right-hand table: read once per worker (ctx.lookup keeps it), indexed by the join field as text
        right = ctx.lookup.index(right_on)
        columns = list(self.p["columns"] or [])
        if not columns:  # every field of the lookup rows but the key, in first-seen order
            seen: dict = {}
            for r in ctx.lookup.records():
                for k in r:
                    seen.setdefault(k, None)
            columns = [k for k in seen if k != right_on]
        how, suffix = self.p["how"], str(self.p["suffix"] or "_right")
        if how not in ("inner", "left"):
            raise ValueError(f"join_records: how must be inner or left, not {how!r}")
        stats = {"matched": 0, "unmatched": 0}
        names: dict = {}  # lookup field -> output name, decided on the first row (the same for every row)

        def joined():
            for row in iter_rows(item, ctx):
                if not names:
                    names.update({c: (f"{c}{suffix}" if c in row else c) for c in columns})
                v = get_path(row, left_on)
                matches = right.get(str(v)) if v is not None and v != "" else None
                if matches:
                    stats["matched"] += 1
                    for m in matches:  # several rows with the key: one output row each, as in SQL
                        yield {**row, **{names[c]: m.get(c) for c in columns}}
                else:
                    stats["unmatched"] += 1
                    if how == "left":
                        yield {**row, **{names[c]: None for c in columns}}

        fmt = self.p["format"]
        if fmt == "same":
            fmt = fmt_of(uri_ext(item.uri or "")) or "jsonl"
        w = TableWriter(fmt)
        try:
            w.write_all(joined())
        except BaseException:
            w.discard()
            raise
        return w.store(ctx, ctx.output_uri(item.key, EXT[fmt]), **stats)
