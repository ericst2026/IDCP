"""curator_text_split: one row per text segment (e.g. paragraphs), numbered by segment_id."""
from __future__ import annotations

from flowsdk import Operator, param
from idfp.records import EXT, TableWriter, iter_rows

FORMATS = ["jsonl", "json", "csv", "parquet"]


def store(ctx, key, fmt, rows, fields):
    """Write the rows, then the item fields: `fields` is read after the rows were streamed (counts made while writing)."""
    w = TableWriter(fmt)
    try:
        w.write_all(rows)
    except BaseException:
        w.discard()
        raise
    return w.store(ctx, ctx.output_uri(key, EXT[fmt]), **fields)


class Split(Operator):
    name = "curator_text_split"
    version = "__VERSION__"
    category = "records"
    input_kind = "file"
    output_ext = ".jsonl"
    params = {
        "separator": param("\n\n", description="Split the text where this appears (default: blank lines = paragraphs)"),
        "text_field": param("text", description="The column holding the text"),
        "segment_id_field": param("segment_id", description="The column numbering the segments of a document (0, 1, ...)"),
        "format": param("jsonl", description="Output format", enum=FORMATS),
    }

    def process(self, item, ctx):
        sep, tf, sf = self.p["separator"], self.p["text_field"], self.p["segment_id_field"]
        counts = {"documents": 0, "segments": 0}

        def rows():
            for r in iter_rows(item, ctx):
                counts["documents"] += 1
                for i, part in enumerate(str(r.get(tf) or "").split(sep)):
                    counts["segments"] += 1
                    yield {**r, tf: part, sf: i}

        return store(ctx, item.key, self.p["format"], rows(), counts)
