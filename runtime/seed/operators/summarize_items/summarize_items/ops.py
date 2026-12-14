"""summarize_items: One summary of the items: count, total size, and the totals of their numeric fields. Runs in parallel slices."""

from __future__ import annotations
from flowsdk import Operator, param


class CountItems(Operator):
    name = "summarize_items"
    version = "1.0.0"
    category = "aggregate"
    description = "One summary of the items: count, total size, and the totals of their numeric fields. Runs in parallel slices."
    shape = "aggregate"
    input_kind = "file"
    output_ext = ".json"
    params = {"fields": param([], description="Numeric item fields to total (empty: all)")}

    def partial(self, group, ctx):
        n, sums = 0, {}
        for it in group.items():
            n += 1
            for k, v in {**(it.meta or {}), **(it.fields or {})}.items():
                if isinstance(v, (int, float)) and not isinstance(v, bool) and (not self.p["fields"] or k in self.p["fields"]) and k != "idx":
                    sums[k] = sums.get(k, 0) + v
        return {"n": n, "sums": sums}

    def combine(self, parts, ctx):
        n, sums = 0, {}
        for st in parts.states():
            n += st["n"]
            for k, v in st["sums"].items():
                sums[k] = sums.get(k, 0) + v
        return {"group": parts.value if parts.by else "all", "items": n, **{f"total_{k}": v for k, v in sorted(sums.items())}}
