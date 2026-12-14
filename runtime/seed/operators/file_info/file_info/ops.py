"""file_info: Describe each file: size, SHA-256, type, lines of text, table details (Parquet), and optionally every record."""

from __future__ import annotations
import hashlib
import json
import mimetypes
import os
import tempfile
from flowsdk import Operator, param


def _sniff(head: bytes) -> str | None:
    for magic, mime in ((b"%PDF", "application/pdf"), (b"\x89PNG", "image/png"), (b"\xff\xd8\xff", "image/jpeg"),
                        (b"GIF8", "image/gif"), (b"PK\x03\x04", "application/zip"), (b"PAR1", "application/vnd.apache.parquet"),
                        (b"\x1f\x8b", "application/gzip"), (b"II*\x00", "image/tiff"), (b"MM\x00*", "image/tiff")):
        if head.startswith(magic):
            return mime
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp"
    return None


class _Blank(dict):
    def __missing__(self, key):
        return ""


def _parquet(item) -> dict:
    """What the Parquet footer tells (nothing else is read)."""
    import pyarrow.parquet as pq

    with item.open("rb") as fh:
        pf = pq.ParquetFile(fh)
        md = pf.metadata
        first = md.row_group(0) if md.num_row_groups else None
        return {"records": md.num_rows, "row_groups": md.num_row_groups, "columns": md.num_columns,
                "created_by": md.created_by, "format_version": md.format_version,
                "compression": sorted({first.column(i).compression for i in range(first.num_columns)}) if first else [],
                "schema": [{"name": f.name, "type": str(f.type)} for f in pf.schema_arrow]}


class FileInfo(Operator):
    """One JSON per file. Tables (Parquet, CSV, JSON Lines, JSON) can also list every record with all its fields
    (`records: true`): long text fields are summarised as {chars, preview}, and `record_link` can point each record
    to a file written by another step (e.g. records_to_files). Streamed: files of any size."""

    name = "file_info"
    version = "1.0.0"
    category = "files"
    description = "Describe each file: size, SHA-256, type, lines of text, table details (Parquet), and optionally every record."
    input_kind = "file"
    output_ext = ".json"
    params = {
        "records": param(False, description="Tables: also list every record with its fields"),
        "summarize_fields": param(["text"], description="Long fields stored as {chars, preview} in the record list"),
        "preview_chars": param(200, description="Characters kept of a summarised field"),
        "record_link": param("", description="Optional path per record, e.g. {run_root}/to_md/{key}/{id}.md ({index}, {key}, {run_root}, any field)"),
    }

    def process(self, item, ctx):
        from idfp.runtime.host import Written

        h, size, head, last, newlines, binary = hashlib.sha256(), 0, b"", b"", 0, False
        with item.open("rb") as fh:
            while chunk := fh.read(1 << 20):
                head = head or chunk[:64]
                last = chunk[-1:]
                h.update(chunk)
                size += len(chunk)
                newlines += chunk.count(b"\n")
                binary = binary or b"\x00" in chunk
        name = (item.meta or {}).get("name") or os.path.basename(item.uri or item.key)
        sniffed = _sniff(head)
        is_text = not binary and not sniffed
        mime = sniffed or mimetypes.guess_type(name)[0] or ("text/plain" if is_text else "application/octet-stream")
        out = {"key": item.key, "name": name, "uri": item.uri, "size": size, "sha256": h.hexdigest(), "mime": mime,
               "ext": os.path.splitext(name)[1].lower(), "is_text": is_text}
        if is_text:
            out["lines"] = newlines + (1 if size and last != b"\n" else 0)
        if head.startswith(b"PAR1"):
            out["table"] = _parquet(item)
        if not self.p["records"]:
            return out
        # every record, streamed into a local file, then one upload
        summarize, n, link = set(self.p["summarize_fields"] or []), int(self.p["preview_chars"]), self.p["record_link"]
        fd, path = tempfile.mkstemp(suffix=".json", prefix="idfp-info-")
        count = 0
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(json.dumps(out, ensure_ascii=False, default=str)[:-1] + ', "records": [')
                for r in item.rows():
                    entry = {"index": count}
                    for k, v in r.items():
                        entry[k] = {"chars": len(v), "preview": v[:n]} if k in summarize and isinstance(v, str) else v
                    if link:
                        entry["link"] = link.format_map(_Blank({**{k: v for k, v in r.items() if not isinstance(v, (dict, list))},
                                                                "index": count, "key": item.key, "run_root": ctx.run_root}))
                    fh.write(("," if count else "") + "\n  " + json.dumps(entry, ensure_ascii=False, default=str))
                    count += 1
                fh.write("\n]}\n")
            uri = ctx.output_uri(item.key, ".json")
            sha = ctx.storage.write_file_atomic(uri, path)
        finally:
            if os.path.exists(path):
                os.remove(path)
        return Written(uri=uri, sha=sha, fields={"size": size, "records": count})
