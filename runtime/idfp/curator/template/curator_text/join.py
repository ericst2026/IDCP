"""curator_text_join: the segments of each document back into one row (the reverse of curator_text_split)."""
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


class Join(Operator):
    name = "curator_text_join"
    version = "__VERSION__"
    category = "records"
    input_kind = "file"
    output_ext = ".jsonl"
    params = {
        "document_id_field": param("id", description="The column that says which document a segment belongs to"),
        "separator": param("\n\n", description="Put this between the segments"),
        "text_field": param("text", description="The column holding the text"),
        "segment_id_field": param("segment_id", description="The column with the segment order (removed after joining)"),
        "format": param("jsonl", description="Output format", enum=FORMATS),
    }

    def process(self, item, ctx):
        did, tf, sf = self.p["document_id_field"], self.p["text_field"], self.p["segment_id_field"]
        docs: dict = {}  # document id -> [(segment id, row)]; the segments of one item fit in memory
        for r in iter_rows(item, ctx):
            if r.get(did) is None or r.get(did) == "":
                docs[object()] = r  # no document ID: not a segment, passes through unchanged as its own row
            else:
                docs.setdefault(r.get(did), []).append((int(r.get(sf) or 0), r))

        def rows():
            for parts in docs.values():
                if isinstance(parts, dict):
                    yield parts
                    continue
                parts.sort(key=lambda p: p[0])
                first = {k: v for k, v in parts[0][1].items() if k != sf}
                first[tf] = self.p["separator"].join(str(p[1].get(tf) or "") for p in parts)
                yield first

        return store(ctx, item.key, self.p["format"], rows(), documents=len(docs))
