"""curator_text_exact_dedup: drop rows whose text is exactly the same as an earlier row's, across all items.

Like NeMo Curator's exact deduplication: the MD5 of the text identifies a document. An aggregate in parallel slices
(partial / combine), with spilling to disk, so tables of any size work.
"""

from __future__ import annotations

import hashlib

from flowsdk import Operator, param
from idfp.records import EXT, SPILL_EXT, RowSpill, TableWriter, dedupe_rows, iter_rows, read_spill


class ExactDedup(Operator):
    name = "curator_text_exact_dedup"
    version = "__VERSION__"
    category = "aggregate"
    shape = "aggregate"
    input_kind = "file"
    output_ext = ".jsonl"
    params = {
        "text_field": param("text", description="The column holding the text"),
        "keep": param("first", description="Which copy to keep (items in key order)", enum=["first", "last"]),
        "add_hash": param(False, description="Keep the MD5 of the text as a column _hash"),
        "format": param("jsonl", description="Output format", enum=["jsonl", "json", "csv", "parquet"]),
    }

    def _rows(self, group, ctx):
        tf = self.p["text_field"]
        for it in group.items():
            if not it.uri:
                continue
            for r in iter_rows(it, ctx):
                r["_hash"] = hashlib.md5(str(r.get(tf) or "").encode("utf-8")).hexdigest()
                yield r

    def partial(self, group, ctx):
        stats: dict = {}
        spill = RowSpill().write_all(dedupe_rows(self._rows(group, ctx), lambda r: r["_hash"], self.p["keep"], stats))
        return spill.store(ctx, ctx.output_uri(group.key, SPILL_EXT), duplicates=stats.get("rows", 0) - spill.rows)

    def combine(self, parts, ctx):
        states = list(parts.states())
        before = sum(int((s.fields or {}).get("duplicates") or 0) for s in states)
        stats: dict = {}
        rows = dedupe_rows((r for s in states for r in read_spill(s)), lambda r: r["_hash"], self.p["keep"], stats)
        keep_hash = bool(self.p["add_hash"])
        w = TableWriter(self.p["format"])
        try:
            w.write_all(r if keep_hash else {k: v for k, v in r.items() if k != "_hash"} for r in rows)
        except BaseException:
            w.discard()
            raise
        return w.store(ctx, ctx.output_uri(parts.key, EXT[self.p["format"]]), duplicates=before + stats.get("rows", 0) - w.rows)
