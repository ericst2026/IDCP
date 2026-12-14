"""chunk_threshold: a quality threshold from the scores of the chunks (e.g. md_chunker + chunk_score).

An aggregate: with the step's group_by set to `doc` it gives one threshold per document; without group_by, one for
all chunks. The threshold is the average of the top N scores (the best chunks show what "good" looks like for
that document), so a later step can treat the chunks well below it as weak.
"""

import json

from flowsdk import Operator, param


class ChunkThreshold(Operator):
    """Threshold per document (group_by: doc) or for all chunks: the average of the top N chunk scores."""
    shape = "aggregate"
    input_kind = "json"
    output_ext = ".json"
    params = {
        "field": param("score", description="The field holding each chunk's score"),
        "top_n": param(2, description="How many of the best scores to average (0: all of them)"),
        "factor": param(1.0, description="Multiply the average by this (e.g. 0.9: a little below the best chunks)"),
    }

    def process(self, group, ctx):
        field = self.p["field"]
        scores = []
        for it in group.items():
            value = (it.fields or {}).get(field)  # small numbers are item fields: no file to read
            if value is None and it.uri:
                value = json.loads(ctx.storage.read_text(it.uri)).get(field)
            if isinstance(value, (int, float)):
                scores.append(float(value))
        top_n = int(self.p["top_n"])
        top = sorted(scores, reverse=True)[:top_n] if top_n > 0 else scores
        threshold = round(sum(top) / len(top) * float(self.p["factor"]), 4) if top else None
        return {
            "group": group.value,      # the document when the step groups by doc
            "threshold": threshold,
            "top": top,
            "chunks": len(scores),
        }
