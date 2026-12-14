"""concat_text: Join the text of all items into one file, in key order. Any size: runs in parallel slices."""

from __future__ import annotations
import json
import os
import shutil
import tempfile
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


def _store_temp(ctx, uri: str, fill, suffix: str = "", **fields):
    """Write a local temporary file with fill(binary file) -> extra fields, upload it, remove it."""
    from idfp.runtime.host import Written

    fd, path = tempfile.mkstemp(suffix=suffix, prefix="idfp-out-")
    try:
        with os.fdopen(fd, "wb") as fh:
            extra = fill(fh) or {}
        sha = ctx.storage.write_file_atomic(uri, path)
    finally:
        if os.path.exists(path):
            os.remove(path)
    return Written(uri=uri, sha=sha, fields={**fields, **extra})


class ConcatText(Operator):
    name = "concat_text"
    version = "1.0.0"
    category = "aggregate"
    description = "Join the text of all items into one file, in key order. Any size: runs in parallel slices."
    shape = "aggregate"
    input_kind = "file"
    output_ext = ".txt"
    params = {
        "separator": param("\n\n", description="Text placed between items"),
        "header": param("", description="Text before each item; {key} inserts the item key"),
        "field": param("text", description="Field to take when an item is JSON"),
        "ext": param(".txt", description="Output extension"),
    }

    def __init__(self, **values):
        super().__init__(**values)
        self.output_ext = self.p["ext"] or ".txt"

    def partial(self, group, ctx):
        sep = self.p["separator"].encode("utf-8")

        def fill(fh):
            n = 0
            for it in group.items():
                if not it.uri:
                    continue
                text = _member_text(it.read_bytes(), self.p["field"])  # one item at a time
                if n:
                    fh.write(sep)
                fh.write(((self.p["header"].replace("{key}", it.key) if self.p["header"] else "") + text).encode("utf-8"))
                n += 1
            return {"pieces": n}

        return _store_temp(ctx, ctx.output_uri(group.key, ".txt"), fill, ".txt")

    def combine(self, parts, ctx):
        sep = self.p["separator"].encode("utf-8")

        def fill(fh):
            n = 0
            for it in parts.states():
                if not (it.fields or {}).get("pieces"):
                    continue
                if n:
                    fh.write(sep)
                with it.open("rb") as src:  # streamed
                    shutil.copyfileobj(src, fh, 8 << 20)
                n += 1
            return {}

        return _store_temp(ctx, ctx.output_uri(parts.key, self.output_ext), fill, self.output_ext, items=parts.count)
