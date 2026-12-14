"""datasource_files: List files in a file data source at any depth (one item per file, read lazily by the workers)."""

from __future__ import annotations
import os
from flowsdk import NewItem, SourceOperator, param
from idfp import connectors


class DatasourceFiles(SourceOperator):
    """Lists files of a file data source (S3, GCS, Azure, SFTP, SMB, HDFS, WebDAV, Hugging Face, ...). One item per
    file; the key is the relative path, so later steps mirror the folder tree. Workers read the bytes on demand."""
    input_kind = 'none'

    name = "datasource_files"
    version = "1.0.0"
    category = "source"
    description = "List files in a file data source at any depth (one item per file, read lazily by the workers)."
    params = {
        "datasource": param("", description="Registered data source name"),
        "path": param("", description="Folder inside the data source"),
        "include": param(["**/*"], description="Glob patterns to include (** = any depth)"),
        "exclude": param([], description="Glob patterns to exclude"),
        "strip_ext": param(True, description="Drop the file extension from item keys"),
    }

    def list(self, partition, ctx):
        ds = self.p["datasource"]
        conn = ctx.datasource(ds)
        for f in conn.list_files(self.p["path"], self.p["include"] or None, self.p["exclude"] or None):
            rel = f["rel"]
            base, ext = os.path.splitext(rel)
            yield NewItem(key=base if self.p["strip_ext"] else rel, uri=connectors.part_uri(ds, {"path": f["path"]}),
                          fingerprint=f["fingerprint"], meta={"size": f["size"], "ext": ext.lower(), "name": os.path.basename(rel)})
