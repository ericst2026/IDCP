"""list_files: List files under a storage prefix at any depth (one item per file; key = relative path)."""

from __future__ import annotations
import os
from flowsdk import NewItem, SourceOperator, param
from idfp.storage import glob_match, make_uri, split_uri


class ListFiles(SourceOperator):
    """Walks every depth under backend/prefix. One item per file; the key is the relative path (without
    extension by default), so every later step mirrors the input folder tree."""
    input_kind = 'none'

    name = "list_files"
    version = "1.0.0"
    category = "source"
    description = "List files under a storage prefix at any depth (one item per file; key = relative path)."
    params = {
        "backend": param("cold", description="Storage backend name"),
        "prefix": param("", description="Folder inside the backend, e.g. scans/"),
        "include": param(["**/*"], description="Glob patterns to include (** = any depth)"),
        "exclude": param([], description="Glob patterns to exclude"),
        "strip_ext": param(True, description="Drop the file extension from item keys"),
    }

    def _root(self) -> str:
        return make_uri(self.p["backend"], self.p["prefix"].strip("/"))

    def partitions(self, ctx):
        """One partition per top-level sub-folder (listed in parallel) plus one for files at the root."""
        subs = ctx.storage.subdirs(self._root())
        return [None] + [split_uri(s)[1] for s in subs]

    def list(self, partition, ctx):
        root = self._root()
        root_path = split_uri(root)[1].strip("/")
        if partition is None:
            found = ctx.storage.files(root)
        else:
            found = ctx.storage.find(make_uri(self.p["backend"], partition), None)
            sub = partition.strip("/")[len(root_path):].strip("/") if root_path else partition.strip("/")
            found = [{**f, "rel": f"{sub}/{f['rel']}"} for f in found]
        found = [f for f in found if glob_match(f["rel"], self.p["include"]) and not (self.p["exclude"] and glob_match(f["rel"], self.p["exclude"]))]
        for f in found:
            rel = f["rel"]
            base, ext = os.path.splitext(rel)
            yield NewItem(key=base if self.p["strip_ext"] else rel, uri=f["uri"], fingerprint=f["fingerprint"],
                          meta={"size": f["size"], "ext": ext.lower(), "name": os.path.basename(rel)})
