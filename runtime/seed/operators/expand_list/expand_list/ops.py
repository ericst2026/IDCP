"""expand_list: Turn a list file (JSON, JSONL or CSV of paths) into one item per entry."""

from __future__ import annotations
import csv
import io
import json
import os
from flowsdk import NewItem, Operator, param
from idfp.storage import make_uri, split_uri


class ExpandList(Operator):
    """A list file (JSON list, JSONL or CSV of paths / {key, uri} objects) -> one item per entry."""

    name = "expand_list"
    version = "1.0.0"
    category = "control"
    description = "Turn a list file (JSON, JSONL or CSV of paths) into one item per entry."
    shape = "split"
    input_kind = "text"
    params = {
        "backend": param("", description="Backend for relative paths in the list (empty: entries are full idfp:// URIs)"),
        "strip_ext": param(True, description="Drop the extension from derived keys"),
    }

    def process(self, text, ctx):
        text = text.strip()
        if text.startswith("["):
            entries = json.loads(text)
        elif text.startswith("{"):
            entries = [json.loads(line) for line in text.splitlines() if line.strip()]
        else:
            entries = [row[0] for row in csv.reader(io.StringIO(text)) if row and row[0].strip()]
        for e in entries:
            if isinstance(e, dict):
                path, key, meta = e.get("uri") or e.get("path"), e.get("key"), {k: v for k, v in e.items() if k not in ("uri", "path", "key")}
            else:
                path, key, meta = str(e).strip(), None, {}
            uri = path if path.startswith(("idfp://", "mongo://")) else make_uri(self.p["backend"], path)
            if key is None:
                rel = split_uri(uri)[1] if uri.startswith("idfp://") else path
                key = os.path.splitext(rel)[0] if self.p["strip_ext"] else rel
            yield NewItem(key=key, uri=uri, meta={**meta, "ext": os.path.splitext(path)[1].lower()})
