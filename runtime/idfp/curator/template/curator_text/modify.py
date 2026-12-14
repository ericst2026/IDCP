"""curator_text_modify: NeMo Curator's text modifiers (imported into _curator/) on the rows of a table.

Each modifier rewrites a row's text exactly as in NeMo Curator (modify_document): fix broken Unicode, normalise
newlines, remove URLs, quotation marks, Markdown, boilerplate lines, or cut a slice. Several run in order, in one
pass. Tables of any size: rows are streamed.
"""

from __future__ import annotations

from flowsdk import Operator, param
from idfp.records import EXT, TableWriter, iter_rows

from ._curator import MODIFIER_MODULES, DocumentModifier
from ._support import load_classes, unavailable


def _specs(value, known, missing=None) -> list[tuple[str, dict]]:
    """The `modifiers` parameter: ["UrlRemover", {"name": "Slicer", "args": {...}}, ...] -> [(name, args)]."""
    if isinstance(value, (str, dict)):
        value = [value]
    out = []
    for m in value or []:
        name, args = (m, {}) if isinstance(m, str) else (m.get("name", ""), m.get("args") or {})
        if name not in known:
            raise ValueError(unavailable("curator_text_modify", "modifier", name, known, missing))
        out.append((name, args))
    if not out:
        raise ValueError('curator_text_modify: set `modifiers`, e.g. ["UnicodeReformatter"]')
    return out


class CuratorModify(Operator):
    name = "curator_text_modify"
    version = "__VERSION__"
    category = "records"
    input_kind = "file"
    output_ext = ".jsonl"
    description = "NeMo Curator text modifiers (fix Unicode, normalise newlines, remove URLs / quotes / Markdown / boilerplate) on the rows of a table."
    params = {
        "modifiers": param(["UnicodeReformatter", "NewlineNormalizer"], description='Modifiers in order: names, or {"name": ..., "args": {...}} (see the operator description for the list)'),
        "text_field": param("text", description="The column holding the text"),
        "output_field": param("", description="Write the result to this column (empty: replace the text)"),
        "format": param("jsonl", description="Output format", enum=["jsonl", "json", "csv", "parquet"]),
    }

    def setup(self, ctx):
        known, missing = load_classes(__package__, MODIFIER_MODULES, DocumentModifier)
        self.modifiers = [(name, known[name](**args)) for name, args in _specs(self.p["modifiers"], known, missing)]

    def process(self, item, ctx):
        field = self.p["text_field"]
        out_field = self.p["output_field"] or field
        counts = {"rows": 0, "changed": 0}

        def rows():
            for r in iter_rows(item, ctx):
                counts["rows"] += 1
                before = r.get(field)
                text = original = "" if before is None else str(before)
                for _, m in self.modifiers:
                    text = m.modify_document(text)
                if text != original:  # compared as text: a number the modifiers leave alone is not a change
                    counts["changed"] += 1
                r[out_field] = text
                yield r

        fmt = self.p["format"]
        w = TableWriter(fmt)
        try:
            w.write_all(rows())
        except BaseException:
            w.discard()
            raise
        return w.store(ctx, ctx.output_uri(item.key, EXT[fmt]), **counts)
