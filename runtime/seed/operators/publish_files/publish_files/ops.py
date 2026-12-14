"""publish_files: Publish each input file to <backend>/<path>/<run id>/<key><ext> (a versioned result folder)."""

from __future__ import annotations
from flowsdk import Operator, param
from idfp.storage import join, make_uri, uri_ext


class PublishFiles(Operator):
    """Copies results to a target location (e.g. the hot tier) as a new version folder per run."""

    name = "publish_files"
    version = "1.0.0"
    category = "sink"
    description = "Publish each input file to <backend>/<path>/<run id>/<key><ext> (a versioned result folder)."
    shape = "sink"
    input_kind = "file"
    output_ext = "same"
    params = {
        "backend": param("hot", description="Target storage backend"),
        "path": param("published", description="Folder inside the target backend"),
        "ext": param("", description="Extension to use (empty: keep the input's)"),
    }

    def process(self, item, ctx):
        from idfp.runtime.host import Written

        ext = self.p["ext"] or uri_ext(item.uri) or (item.meta or {}).get("ext") or ""
        dst = join(make_uri(self.p["backend"], self.p["path"]), ctx.run_id, f"{item.key}{ext}")
        sha = ctx.storage.copy(item.uri, dst)  # streamed: any size
        return Written(uri=dst, sha=sha, fields={"published": True})
