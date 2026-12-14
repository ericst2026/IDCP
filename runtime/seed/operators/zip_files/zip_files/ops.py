"""zip_files: Bundle all items into one .zip (paths = item keys). Streamed: files of any size."""

from __future__ import annotations
import os
import tempfile
import zipfile
from flowsdk import Operator, param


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


class ZipFiles(Operator):
    name = "zip_files"
    version = "1.0.0"
    category = "aggregate"
    description = "Bundle all items into one .zip (paths = item keys). Streamed: files of any size."
    shape = "aggregate"
    input_kind = "file"
    output_ext = ".zip"
    params = {"max_mb": param(2048, description="Fail when the members add up to more than this")}

    def process(self, group, ctx):
        from idfp.storage import uri_ext

        limit = self.p["max_mb"] * 1024 * 1024

        def fill(fh):
            total, n = 0, 0
            with zipfile.ZipFile(fh, "w", zipfile.ZIP_DEFLATED, allowZip64=True) as zf:
                for it in group.items():
                    if not it.uri:
                        continue
                    ext = (it.meta or {}).get("ext") or uri_ext(it.uri) or ""
                    name = it.key if os.path.splitext(it.key)[1] else f"{it.key}{ext}"
                    with it.open("rb") as src, zf.open(name, "w", force_zip64=True) as dst:
                        while chunk := src.read(8 << 20):
                            total += len(chunk)
                            if total > limit:
                                raise ValueError(f"members exceed {self.p['max_mb']} MB")
                            dst.write(chunk)
                    n += 1
            return {"files": n, "bytes": total}

        return _store_temp(ctx, ctx.output_uri(group.key, ".zip"), fill, ".zip")
