"""curator_text_add_id: a stable ID per row (same item, same row -> same ID, so re-runs agree)."""
from __future__ import annotations

from flowsdk import Operator, param
from idfp.records import EXT, TableWriter, iter_rows

FORMATS = ["jsonl", "json", "csv", "parquet"]


def store(ctx, key, fmt, rows, **fields):
    w = TableWriter(fmt)
    try:
        w.write_all(rows)
    except BaseException:
        w.discard()
        raise
    return w.store(ctx, ctx.output_uri(key, EXT[fmt]), **fields)


class AddId(Operator):
    name = "curator_text_add_id"
    version = "__VERSION__"
    category = "records"
    input_kind = "file"
    output_ext = ".jsonl"
    params = {
        "id_field": param("id", description="The column to write the ID to"),
        "prefix": param("", description="Text before every ID, e.g. the dataset name"),
        "overwrite": param(False, description="Replace an ID the row already has"),
        "format": param("jsonl", description="Output format", enum=FORMATS),
    }

    def process(self, item, ctx):
        f, pre = self.p["id_field"], self.p["prefix"]

        def rows():
            for n, r in enumerate(iter_rows(item, ctx)):
                if self.p["overwrite"] or r.get(f) in (None, ""):
                    r[f] = f"{pre}{item.key}-{n}"
                yield r

        return store(ctx, item.key, self.p["format"], rows())
