"""records_to_files: One file per record of a table (Parquet, CSV, JSON Lines, JSON), in a folder named after the table file."""

from __future__ import annotations
import json
import re
from flowsdk import Operator, param


class _Blank(dict):
    def __missing__(self, key):
        return ""


def _safe(name: str) -> str:
    return re.sub(r"[^\w.-]+", "_", name).strip("._")[:120]


class RecordsToFiles(Operator):
    """Writes every record as its own file: <step>/<table key>/<name><ext>. The name comes from `name_template`
    (record fields in braces; a record lacking them is named record-<position>). The body is the `body_field`
    (e.g. Markdown text); records without it are written as a JSON block. The other fields can go on top as front
    matter. Returns an index of the files. Streamed: tables of any size."""

    name = "records_to_files"
    version = "1.0.0"
    category = "records"
    description = "Write every record of a table as its own file (e.g. Markdown), in a folder named after the table file."
    input_kind = "file"
    output_ext = ".json"
    params = {
        "name_template": param("{id}", description="File name from record fields, e.g. {id} or {category}-{index}"),
        "body_field": param("text", description="Field holding the file's content"),
        "ext": param(".md", description="Extension of the files"),
        "front_matter": param(True, description="Put the record's other fields at the top (--- key: value ---)"),
    }

    def process(self, item, ctx):
        files, total = [], 0
        body_field, ext = self.p["body_field"], self.p["ext"] or ".md"
        for i, r in enumerate(item.rows()):
            fields = {k: v for k, v in r.items() if not isinstance(v, (dict, list))}
            name = _safe(self.p["name_template"].format_map(_Blank({**fields, "index": i}))) or f"record-{i:06d}"
            body = r.get(body_field)
            if not isinstance(body, str):  # e.g. chat records (`messages`): the record as JSON
                body = "```json\n" + json.dumps(r, ensure_ascii=False, indent=2, default=str) + "\n```\n"
            top = ""
            if self.p["front_matter"]:
                top = "---\n" + "".join(f"{k}: {json.dumps(v, ensure_ascii=False, default=str)}\n" for k, v in r.items() if k != body_field) + "---\n\n"
            data = (top + body).encode("utf-8")
            ctx.storage.write_atomic(ctx.output_uri(f"{item.key}/{name}", ext), data)
            files.append({"index": i, "file": name + ext, "bytes": len(data)})
            total += len(data)
        return {"folder": ctx.output_uri(item.key, "/"), "files": len(files), "bytes": total, "list": files}
