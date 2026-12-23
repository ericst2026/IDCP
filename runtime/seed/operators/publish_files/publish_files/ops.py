"""publish_files: Publish each input file to <backend>/<path>/<run id>/ (a versioned result folder).

layout "tree" keeps the folders of the item keys (<key><ext>: a key a/b/c gives the file a/b/c.parquet); "flat" puts
every file directly in the run's folder, the key's "/" written as "-" (a-b-c.parquet): one folder, one table, as most
tools read it (pyarrow, Spark, DuckDB, IDCP's folder scan).
"""

from __future__ import annotations
from flowsdk import Operator, param
from idfp.storage import join, make_uri, uri_ext


class PublishFiles(Operator):
    """Copies results to a target location (e.g. the hot tier) as a new version folder per run."""

    name = "publish_files"
    version = "1.1.0"
    category = "sink"
    description = "Publish each input file to <backend>/<path>/<run id>/: in the folders of its key (tree), or all in one folder (flat)."
    shape = "sink"
    input_kind = "file"
    output_ext = "same"
    params = {
        "backend": param("hot", description="Target storage backend"),
        "path": param("published", description="Folder inside the target backend"),
        "ext": param("", description="Extension to use (empty: keep the input's)"),
        "layout": param("tree", enum=["tree", "flat"],
                        description="tree: keep the folders of the item keys (a/b → a/b.parquet); flat: every file in one folder, "
                                    "the key's / written as - (a/b → a-b.parquet), e.g. the pieces of one table from split_parquet"),
    }

    def process(self, item, ctx):
        from idfp.runtime.host import Written

        ext = self.p["ext"] or uri_ext(item.uri) or (item.meta or {}).get("ext") or ""
        name = item.key.strip("/").replace("/", "-") if self.p["layout"] == "flat" else item.key
        dst = join(make_uri(self.p["backend"], self.p["path"]), ctx.run_id, f"{name}{ext}")
        sha = ctx.storage.copy(item.uri, dst)  # streamed: any size
        return Written(uri=dst, sha=sha, fields={"published": True})
