"""datasource_read: Read rows from any data source (database, warehouse, search index, topic, API, files as tables). One item per partition."""

from __future__ import annotations
import hashlib
import json
import os
from flowsdk import NewItem, SourceOperator, param
from idfp import connectors
from idfp.storage import join


def _spec(p: dict, extra: dict | None = None) -> dict:
    spec = {k: v for k, v in p.items() if not k.startswith("_") and k not in ("datasource", "options") and v not in (None, "", [], {})}
    spec.update(p.get("options") or {})
    if p.get("_since") is not None:
        spec["since"] = p["_since"]
    return {**spec, **(extra or {})}


def _max(vals):
    vals = [v for v in vals if v is not None]
    return max(vals) if vals else None


class DatasourceRead(SourceOperator):
    """Reads rows from any registered data source. Each item is one partition (a page of rows, a key range,
    an offset range of a topic, a Parquet row group, ...). With a watermark, the next run reads only newer rows."""
    input_kind = 'none'

    name = "datasource_read"
    version = "1.0.1"
    category = "source"
    description = "Read rows from any data source (database, warehouse, search index, topic, API, files as tables). One item per partition."
    params = {
        "datasource": param("", description="Registered data source name"),
        "target": param("", description="Table / collection / index / topic / endpoint / folder (depends on the connector)"),
        "query": param("", description="Optional query: SQL, filter JSON, Cypher, SOQL, ... (depends on the connector)"),
        "filter": param("", description="Optional extra condition (SQL WHERE text, filter JSON, ...)"),
        "columns": param([], description="Only these columns/fields (empty: all)"),
        "page_size": param(1000, description="Rows per item"),
        "watermark_field": param("", description="Column such as updated_at: the next run reads only newer rows"),
        "incremental": param(False, description="Continue from the last run without a watermark column (Kafka offsets, mail UIDs)"),
        "partition_by": param("", description="Numeric column to split ranges on (databases; default: the integer primary key)"),
        "format": param("auto", description="Files as tables: auto, parquet, csv, tsv, jsonl, json, xlsx"),
        "include": param([], description="Files as tables: glob patterns of files to read"),
        "max_items": param(0, description="Queues: stop after this many messages (0 = until empty)"),
        "max_pages": param(0, description="APIs: stop after this many pages (0 = all)"),
        "options": param({}, description="Connector-specific extras (JSON)"),
        "_since": param(None, description="(set by the platform) last watermark value"),
    }

    def list(self, partition, ctx):
        ds = self.p["datasource"]
        conn = ctx.datasource(ds)
        spec = _spec(self.p)
        wf = spec.get("watermark_field")
        incremental = bool(wf or self.p.get("incremental"))
        # a connector may read some targets in order instead (a Redis list key is drained like a queue)
        as_stream = conn.reads_as_stream(spec) if hasattr(conn, "reads_as_stream") else "records" not in conn.capabilities
        if "records" in conn.capabilities and not as_stream:
            until = None
            if wf and hasattr(conn, "max_watermark"):
                until = conn.max_watermark(spec)
                if until is None:
                    return
                spec["until"] = until
            parts = conn.partitions(spec)
            stable = getattr(conn, "stable_partitions", False)
            for i, part in enumerate(parts):
                key = self._key(part, i)
                meta = {"partition": i}
                if incremental:
                    meta["wm"] = part.get("wm", until)
                fp = part.get("fp") or (json.dumps(part, sort_keys=True, default=str) if stable else f"{ctx.run_id}:{i}")
                yield NewItem(key=key, uri=connectors.part_uri(ds, part), meta=meta, fingerprint=hashlib.sha256(fp.encode()).hexdigest()[:24])
            return
        if "stream" in conn.capabilities:
            base = join(ctx.run_root, ctx.step_id, "_pages")
            for i, rows in enumerate(conn.pages(spec)):
                data = "".join(json.dumps(r, ensure_ascii=False, default=str) + "\n" for r in rows).encode("utf-8")
                uri = join(base, f"page-{i:06d}.jsonl")
                sha = ctx.storage.write_atomic(uri, data)
                meta = {"rows": len(rows), "page": i}
                if incremental and wf:
                    meta["wm"] = _max(r.get(wf) for r in rows)
                yield NewItem(key=f"page-{i:06d}", uri=uri, meta=meta, fingerprint=sha)
            return
        raise ValueError(f"data source {ds!r} ({conn.label}) cannot be read as rows; use datasource_files for files")

    @staticmethod
    def _key(part: dict, i: int) -> str:
        if part.get("file"):
            base = os.path.splitext(part["file"])[0]
            return f"{base}/rg-{part['rg']:04d}" if "rg" in part else base
        if "topic" in part:
            return f"p{part['p']:03d}/{part['s']:012d}"
        return f"part-{i:06d}"
