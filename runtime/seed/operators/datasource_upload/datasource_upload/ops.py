"""datasource_upload: Upload each input file to a file data source (S3, SFTP, SMB, WebDAV, Hugging Face, ...)."""

from __future__ import annotations
import hashlib
from flowsdk import Operator, param
from idfp import connectors
from idfp.storage import join, uri_ext


class DatasourceUpload(Operator):
    """Puts each input file into a file data source as <path>/<run id>/<key><ext> (or without the run folder)."""

    name = "datasource_upload"
    version = "1.0.0"
    category = "sink"
    description = "Upload each input file to a file data source (S3, SFTP, SMB, WebDAV, Hugging Face, ...)."
    shape = "sink"
    input_kind = "file"
    output_ext = "same"
    deterministic = False
    params = {
        "datasource": param("", description="Registered data source name"),
        "path": param("published", description="Folder inside the data source"),
        "run_folder": param(True, description="Put each run's files in a folder named after the run"),
        "ext": param("", description="Extension to use (empty: keep the input's)"),
    }

    def process(self, item, ctx):
        from idfp.runtime.host import Written

        ds = self.p["datasource"]
        ext = self.p["ext"] or uri_ext(item.uri) or (item.meta or {}).get("ext") or ""
        parts = [self.p["path"].strip("/")] + ([ctx.run_id] if self.p["run_folder"] else []) + [f"{item.key}{ext}"]
        dst = "/".join(p for p in parts if p)
        data = item.read_bytes()
        ctx.datasource(ds).write_bytes(dst, data)
        return Written(uri=connectors.part_uri(ds, {"path": dst}), sha=hashlib.sha256(data).hexdigest(), fields={"uploaded": True})
