"""datasource_write: Write rows to any data source: insert or upsert by key (databases, indexes, vector stores), publish (topics, queues), files."""

from __future__ import annotations
import re
from flowsdk import Operator, param


def _spec(p: dict, extra: dict | None = None) -> dict:
    spec = {k: v for k, v in p.items() if not k.startswith("_") and k not in ("datasource", "options") and v not in (None, "", [], {})}
    spec.update(p.get("options") or {})
    if p.get("_since") is not None:
        spec["since"] = p["_since"]
    return {**spec, **(extra or {})}


class _Blank(dict):
    def __missing__(self, key):
        return ""


class DatasourceWrite(Operator):
    """Writes each input's rows to a data source, a batch at a time (inputs of any size). Upserts by key are
    idempotent, so a retried batch never duplicates rows; plain inserts and queue publishing are at-least-once.
    `target` may be a template: {file} (the item key, / as __), {name} (its last part), {key}, or an item meta value,
    e.g. "{file}" writes each input file to its own collection."""

    name = "datasource_write"
    version = "1.1.1"
    category = "sink"
    description = "Write rows to any data source: insert or upsert by key (databases, indexes, vector stores), publish (topics, queues), files."
    shape = "sink"
    input_kind = "file"
    output_ext = ".json"
    deterministic = False
    params = {
        "datasource": param("", description="Registered data source name"),
        "target": param("", description="Table / collection / index / topic / queue / folder; a template like {file} gives one per input"),
        "mode": param("", description="upsert or insert (default: upsert when key is set); Redis: set, hset, rpush, xadd"),
        "key": param([], description="Fields identifying a row (upsert, document ids, message keys)"),
        "row_number_field": param("", description="Add each row's position in its input item (from 0 in every item) under this name (e.g. _row)"),
        "item_field": param("", description="Add the input item's key under this name (e.g. _item): with row_number_field, a key unique across items"),
        "batch": param(1000, description="Rows written per request"),
        "create_if_missing": param(True, description="Databases: create the table from the first rows"),
        "vector_field": param("vector", description="Vector databases: the embedding field"),
        "format": param("jsonl", description="File data sources: jsonl, csv or parquet"),
        "options": param({}, description="Connector-specific extras (JSON)"),
    }

    def target(self, item) -> str:
        t = str(self.p["target"] or "")
        if "{" not in t:
            return t
        file = re.sub(r"[^\w-]+", "_", item.key.replace("/", "__"))
        values = {**{k: v for k, v in (item.meta or {}).items() if isinstance(v, (str, int, float))},
                  "file": file, "name": re.sub(r"[^\w-]+", "_", item.key.rsplit("/", 1)[-1]), "key": item.key}
        return t.format_map(_Blank(values))[:120]

    def process(self, item, ctx):
        conn = ctx.datasource(self.p["datasource"])
        target, num, size = self.target(item), self.p["row_number_field"], max(1, int(self.p["batch"]))
        extra = {self.p["item_field"]: item.key} if self.p.get("item_field") else {}
        spec = _spec({**self.p, "target": target})
        written, batch = 0, []
        for i, r in enumerate(item.rows() if item.uri else []):  # streamed: never the whole input in memory
            batch.append({**r, **extra, num: i} if num else {**r, **extra} if extra else r)
            if len(batch) >= size:
                written += conn.write(spec, batch)
                batch = []
        if batch:
            written += conn.write(spec, batch)
        return {"target": target, "written": written}
