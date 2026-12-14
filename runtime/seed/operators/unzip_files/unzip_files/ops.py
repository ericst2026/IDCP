"""unzip_files: Unpack .zip archives: one item per file inside."""

from __future__ import annotations
import os
import zipfile
from flowsdk import NewItem, Operator, param


class UnzipFiles(Operator):
    """Members are written into the run's work area and passed on as items (key = archive key / member path)."""

    name = "unzip_files"
    version = "1.0.0"
    category = "files"
    description = "Unpack .zip archives: one item per file inside."
    shape = "split"
    input_kind = "file"
    params = {
        "include": param(["**/*"], description="Glob patterns of members to keep"),
        "max_mb": param(4096, description="Fail when the unpacked files add up to more than this"),
        "strip_ext": param(True, description="Drop the extension from item keys"),
    }

    def process(self, item, ctx):
        from idfp.storage import glob_match, join

        total = 0
        with zipfile.ZipFile(item.local_path()) as zf:  # zip needs a seekable file
            for info in zf.infolist():
                path = info.filename.replace("\\", "/")
                if info.is_dir() or path.startswith("/") or ".." in path.split("/") or path.startswith("__MACOSX/"):
                    continue
                if not glob_match(path, self.p["include"]):
                    continue
                total += info.file_size
                if total > self.p["max_mb"] * 1024 * 1024:
                    raise ValueError(f"archive expands beyond {self.p['max_mb']} MB")
                base, ext = os.path.splitext(path)
                key = f"{item.key}/{base if self.p['strip_ext'] else path}"
                uri = join(ctx.run_root, ctx.step_id, f"{item.key}/{path}")
                with zf.open(info) as member:  # streamed: members of any size
                    sha = ctx.storage.write_stream(uri, member)
                yield NewItem(key=key, uri=uri, fingerprint=sha, meta={"size": info.file_size, "ext": ext.lower(), "name": os.path.basename(path)})
