"""mask_fields: Hide personal data: hash, redact or keep the last 4 characters."""

from __future__ import annotations
import hashlib
from flowsdk import Operator, param
from idfp.records import EXT, TableWriter, iter_rows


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


class MaskFields(_Table):
    output_ext = '.jsonl'
    name = "mask_fields"
    version = "1.0.0"
    category = "records"
    description = "Hide personal data: hash, redact or keep the last 4 characters."
    params = {
        "fields": param([], description="Fields to mask"),
        "method": param("hash", description="hash (sha256, same input = same output), redact, or last4", enum=["hash", "redact", "last4"]),
        "salt": param("", description="Added before hashing"),
        "format": param("jsonl", description="Output format", enum=["jsonl", "json", "csv", "parquet"]),
    }

    def _mask(self, v):
        if v in (None, ""):
            return v
        s = str(v)
        if self.p["method"] == "redact":
            return "***"
        if self.p["method"] == "last4":
            return "*" * max(0, len(s) - 4) + s[-4:]
        return hashlib.sha256((self.p["salt"] + s).encode()).hexdigest()

    def process(self, item, ctx):
        def mask(r):
            r = dict(r)
            for f in self.p["fields"] or []:
                if f in r:
                    r[f] = self._mask(r[f])
            return r

        return self.emit(item, ctx, (mask(r) for r in self.rows(item, ctx)))
