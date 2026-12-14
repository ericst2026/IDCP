"""merge_json: Collect the children of one parent into one JSON list, in order."""

from __future__ import annotations
import json
from flowsdk import Operator


class MergeJson(Operator):
    name = "merge_json"
    version = "1.0.0"
    category = "control"
    description = "Collect the children of one parent into one JSON list, in order."
    shape = "merge"
    input_kind = "file"
    output_ext = ".json"

    def process(self, group, ctx):
        out = []
        for u in (group.meta or {}).get("members") or []:
            if not u:
                continue
            raw = ctx.storage.read_bytes(u)
            try:
                out.append(json.loads(raw))
            except ValueError:
                out.append(raw.decode("utf-8", "replace"))
        return out
