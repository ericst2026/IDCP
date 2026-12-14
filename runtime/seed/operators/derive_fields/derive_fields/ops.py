"""derive_fields: Add fields from templates, e.g. {full_name: '{first} {last}'}."""

from __future__ import annotations
from flowsdk import Operator, param
from idfp.records import EXT, TableWriter, cast, iter_rows


class _Table(Operator):
    category = "records"
    input_kind = "file"
    output_ext = ".jsonl"

    def rows(self, item, ctx):
        """The item's rows, streamed: files larger than memory are fine."""
        return iter_rows(item, ctx)

    def emit(self, item, ctx, rows, fields=None, fmt: str | None = None):
        """Stream rows into the output table (no list in memory); `fields` may be a callable run after the rows."""
        fmt = fmt or self.p["format"]
        w = TableWriter(fmt)
        try:
            w.write_all(rows)
        except BaseException:
            w.discard()
            raise
        return w.store(ctx, ctx.output_uri(item.key, EXT[fmt]), **((fields(w.rows) if callable(fields) else fields) or {}))


class _SafeDict(dict):
    def __missing__(self, key):
        return ""


class DeriveFields(_Table):
    output_ext = '.jsonl'
    name = "derive_fields"
    version = "1.0.1"
    category = "records"
    description = "Add fields from templates, e.g. {full_name: '{first} {last}'}."
    params = {
        "fields": param({}, description="{new_field: template}; {name} inserts a field, plain text is a constant"),
        "types": param({}, description="Optional {new_field: type} to cast the result"),
        "format": param("jsonl", description="Output format", enum=["jsonl", "json", "csv", "parquet"]),
    }

    def process(self, item, ctx):
        def derive(r):
            row = dict(r)
            flat = _SafeDict({k.replace(".", "_"): v for k, v in _flatten(r).items()} | {k: v for k, v in r.items()})
            for k, tpl in (self.p["fields"] or {}).items():
                v = _fill(k, tpl, flat) if isinstance(tpl, str) else tpl
                row[k] = cast(v, self.p["types"][k]) if k in (self.p["types"] or {}) else v
            return row

        return self.emit(item, ctx, (derive(r) for r in self.rows(item, ctx)))


def _fill(name: str, tpl: str, flat: dict) -> str:
    """One template, with a readable error instead of Python's (e.g. "'str' object has no attribute 'name'")."""
    try:
        return tpl.format_map(flat)
    except (AttributeError, IndexError, KeyError, TypeError, ValueError) as exc:
        hint = ("dots are not allowed in a field name: write {customer_name} for customer.name"
                if isinstance(exc, AttributeError) else "for a literal brace write {{ or }}" if isinstance(exc, ValueError)
                else "use plain field names in braces, e.g. {first}")
        raise ValueError(f"field {name!r}: template {tpl!r} cannot be filled ({hint})") from None


def _flatten(row: dict, prefix: str = "", sep: str = ".") -> dict:
    out: dict = {}
    for k, v in row.items():
        key = f"{prefix}{sep}{k}" if prefix else str(k)
        if isinstance(v, dict) and v:
            out.update(_flatten(v, key, sep))
        else:
            out[key] = v
    return out
