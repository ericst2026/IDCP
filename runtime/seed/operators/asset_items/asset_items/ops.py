"""asset_items: Read an exported dataset - the items of one of its versions (latest by default), exported by another flow."""

from __future__ import annotations
from flowsdk import NewItem, SourceOperator, param


class AssetItems(SourceOperator):
    input_kind = 'none'
    name = "asset_items"
    version = "1.0.2"
    category = "source"
    description = "Read an exported dataset - the items of one of its versions (latest by default), exported by another flow."
    params = {
        "asset": param("", description="Exported dataset name"),
        "version": param("latest", description="Version number or 'latest'"),
        "page_size": param(2000, description="Items per listing page"),
    }

    def partitions(self, ctx):
        first = ctx.api.asset_items(self.p["asset"], self.p["version"], 0, 1)
        total, size = int(first.get("total", 0)), int(self.p["page_size"])
        return list(range(0, total, size))

    def list(self, skip, ctx):
        page = ctx.api.asset_items(self.p["asset"], self.p["version"], skip, int(self.p["page_size"]))
        for it in page.get("items", []):
            n = NewItem(key=it["key"], uri=it.get("output_uri"), meta=it.get("meta") or {}, fingerprint=it.get("output_sha"))
            n.fields = it.get("fields") or {}  # the producer's fields (set after: a worker with an older SDK ignores them)
            yield n
