"""rows_to_items: Make one item per row (as JSON), e.g. one request per customer."""

from __future__ import annotations
import json
import re
from flowsdk import NewItem, Operator, param
from idfp.records import EXT, TableWriter, get_path, iter_rows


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


class RowsToItems(_Table):
    output_ext = '.json'
    name = "rows_to_items"
    version = "1.0.1"
    category = "records"
    description = "Make one item per row (as JSON), e.g. one request per customer."
    shape = "split"
    params = {"key_field": param("", description="Field used as the item key (empty: row number)")}

    def process(self, item, ctx):
        from idfp.storage import join

        for i, r in enumerate(self.rows(item, ctx)):
            name = safe_name(get_path(r, self.p["key_field"], "")) if self.p["key_field"] else ""
            key = f"{item.key}/{name or f'{i:06d}'}"
            uri = join(ctx.run_root, ctx.step_id, f"{key}.json")
            data = json.dumps(r, ensure_ascii=False, default=str).encode("utf-8")
            yield NewItem(key=key, uri=uri, fingerprint=ctx.storage.write_atomic(uri, data), meta={"idx": i, "ext": ".json"})
