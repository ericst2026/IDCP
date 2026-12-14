"""merge_text: Join the children of one parent into one text file, in order (e.g. chunks -> document)."""

from __future__ import annotations
import json
from flowsdk import Operator, param


def _member_text(raw: bytes, field: str) -> str:
    text = raw.decode("utf-8")
    try:
        value = json.loads(text)
    except ValueError:
        return text
    if isinstance(value, dict):
        return str(value.get(field, ""))
    return text


class MergeText(Operator):
    name = "merge_text"
    version = "1.0.0"
    category = "control"
    description = "Join the children of one parent into one text file, in order (e.g. chunks -> document)."
    shape = "merge"
    input_kind = "file"
    output_ext = ".md"
    params = {
        "field": param("text", description="Field to take from JSON members"),
        "separator": param("\n\n", description="Text placed between members"),
        "ext": param(".md", description="Output extension"),
    }

    def __init__(self, **values):
        super().__init__(**values)
        self.output_ext = self.p["ext"] or ".md"

    def process(self, group, ctx):
        parts = [_member_text(ctx.storage.read_bytes(u), self.p["field"]) for u in (group.meta or {}).get("members") or [] if u]
        return self.p["separator"].join(parts)
