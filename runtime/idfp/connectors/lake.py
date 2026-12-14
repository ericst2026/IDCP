"""Lakehouse table formats: Delta Lake (deltalake, no Spark) and Apache Iceberg (pyiceberg)."""

from __future__ import annotations

from typing import Any

from .base import Connector, ConnectorError, field, require, timed, to_jsonable

CAT = "Datasets & lakehouse"
AUTH = "Authentication"


class Delta(Connector):
    stable_partitions = True
    kind, label, category = "delta", "Delta Lake", CAT
    description = "Delta Lake tables on S3, Azure, GCS or a shared folder."
    capabilities = {"records", "write", "browse", "incremental"}
    requires = ["deltalake", "pyarrow"]
    target_label = "Table path (inside the base location)"
    scan_kind = "tables"
    query_label = "Row filter, e.g. year = 2024 (optional)"
    fields = [field("base_uri", "Base location", required=True, placeholder="s3://lake/tables  or  /data/hot/lake"),
              field("endpoint_url", "S3 endpoint URL", section=AUTH, placeholder="http://minio:9000"),
              field("region", "Region", section=AUTH),
              field("access_key", "Access key ID", section=AUTH),
              field("secret_key", "Secret access key", "password", section=AUTH, secret=True),
              field("extra_options", "Other storage options (JSON)", "textarea", section="Options", secret=True,
                    help="deltalake storage_options, e.g. Azure or GCS credentials")]

    def opts(self) -> dict:
        import json

        o: dict[str, Any] = {}
        if self.s.get("access_key"):
            o.update(AWS_ACCESS_KEY_ID=self.s["access_key"], AWS_SECRET_ACCESS_KEY=self.s.get("secret_key") or "")
        if self.s.get("endpoint_url"):
            o.update(AWS_ENDPOINT_URL=self.s["endpoint_url"], AWS_ALLOW_HTTP="true", AWS_S3_ALLOW_UNSAFE_RENAME="true")
        if self.s.get("region"):
            o["AWS_REGION"] = self.s["region"]
        if self.s.get("extra_options"):
            o.update(json.loads(self.s["extra_options"]))
        return o

    def uri(self, target: str | None) -> str:
        base = str(self.s.get("base_uri") or "").rstrip("/")
        return f"{base}/{str(target or '').strip('/')}" if target else base

    def table(self, target, version=None):
        dl = require("deltalake")
        return dl.DeltaTable(self.uri(target), version=version, storage_options=self.opts())

    def test(self):
        def go():
            fsspec = require("fsspec")
            base = self.uri(None)
            if "://" not in base:
                return {"folder": fsspec.filesystem("file").exists(base)}
            return {}
        return timed(go)

    def browse(self, path=None):
        if path:
            t = self.table(path)
            return [{"name": f.name, "kind": "column", "path": f"{path}/{f.name}", "detail": str(f.type)} for f in t.schema().fields] + [
                {"name": "version", "kind": "info", "path": path, "detail": str(t.version())}]
        base = self.uri(None)
        if "://" in base and not base.startswith("file://"):
            return []
        import os

        return [{"name": d, "kind": "table", "path": d, "target": d} for d in sorted(os.listdir(base))
                if os.path.isdir(os.path.join(base, d, "_delta_log"))]

    def partitions(self, spec):
        t = self.table(spec["target"])
        v = t.version()
        files = t.file_uris()
        return [{"t": spec["target"], "v": v, "file": f, "c": spec.get("columns") or None, "f": spec.get("filter") or spec.get("query") or None,
                 "wf": spec.get("watermark_field") or None, "s": spec.get("since")} for f in files]

    def read(self, part):
        pc = require("pyarrow.compute", "pyarrow")
        ds = self.table(part["t"], part["v"]).to_pyarrow_dataset()
        frag = next((fr for fr in ds.get_fragments() if fr.path.split("/")[-1] == part["file"].split("/")[-1]), None)
        if frag is None:
            raise ConnectorError(f"data file {part['file']} not found in version {part['v']}")
        tbl = frag.to_table(schema=ds.schema, columns=part.get("c"))
        if part.get("wf") and part.get("s") is not None:
            tbl = tbl.filter(pc.greater(tbl[part["wf"]], part["s"]))
        if part.get("f"):
            import duckdb  # filter expressions as SQL (optional)

            tbl = duckdb.sql(f"SELECT * FROM tbl WHERE {part['f']}").arrow()  # noqa: S608
        rows = tbl.to_pylist()
        return to_jsonable(rows[: int(part["limit"])] if part.get("limit") else rows)

    def sample(self, spec, limit=20):
        return to_jsonable(self.table(spec["target"]).to_pyarrow_dataset().head(limit).to_pylist())

    def write(self, spec, rows):
        dl = require("deltalake")
        pa = require("pyarrow")
        if not rows:
            return 0
        data = pa.Table.from_pylist([to_jsonable(r) for r in rows])
        uri = self.uri(spec["target"])
        key = list(spec.get("key") or [])
        try:
            t = dl.DeltaTable(uri, storage_options=self.opts())
        except Exception:  # noqa: BLE001 - table does not exist yet
            t = None
        if t is None or not key or (spec.get("mode") or "upsert") == "insert":
            dl.write_deltalake(uri, data, mode="append", storage_options=self.opts(), schema_mode="merge")
            return len(rows)
        pred = " AND ".join(f"t.`{k}` = s.`{k}`" for k in key)
        t.merge(data, predicate=pred, source_alias="s", target_alias="t").when_matched_update_all().when_not_matched_insert_all().execute()
        return len(rows)


class Iceberg(Connector):
    kind, label, category = "iceberg", "Apache Iceberg", CAT
    description = "Apache Iceberg tables through a catalog (REST, Glue, Hive, SQL)."
    capabilities = {"stream", "write", "browse", "incremental"}
    requires = ["pyiceberg", "pyarrow"]
    target_label = "Table (namespace.table)"
    scan_kind = "tables"
    query_label = "Row filter, e.g. year = 2024 (optional)"
    fields = [field("catalog_type", "Catalog type", "select", default="rest", options=["rest", "hive", "glue", "sql", "dynamodb"]),
              field("uri", "Catalog URI", placeholder="http://iceberg-rest:8181"),
              field("warehouse", "Warehouse", placeholder="s3://lake/warehouse"),
              field("token", "Catalog token", "password", section=AUTH, secret=True),
              field("s3_endpoint", "S3 endpoint", section=AUTH),
              field("access_key", "S3 access key", section=AUTH),
              field("secret_key", "S3 secret key", "password", section=AUTH, secret=True),
              field("extra_properties", "Other catalog properties (JSON)", "textarea", section="Options", secret=True)]

    def catalog(self):
        import json

        require("pyiceberg")
        from pyiceberg.catalog import load_catalog

        props: dict[str, Any] = {"type": self.s.get("catalog_type") or "rest"}
        for k, p in (("uri", "uri"), ("warehouse", "warehouse"), ("token", "token"), ("s3_endpoint", "s3.endpoint"),
                     ("access_key", "s3.access-key-id"), ("secret_key", "s3.secret-access-key")):
            if self.s.get(k):
                props[p] = self.s[k]
        if self.s.get("extra_properties"):
            props.update(json.loads(self.s["extra_properties"]))
        return load_catalog(self.name, **props)

    def test(self):
        return timed(lambda: {"namespaces": len(self.catalog().list_namespaces())})

    def browse(self, path=None):
        cat = self.catalog()
        if not path:
            return [{"name": ".".join(ns), "kind": "namespace", "path": ".".join(ns)} for ns in cat.list_namespaces()]
        return [{"name": ".".join(t), "kind": "table", "path": ".".join(t), "target": ".".join(t)} for t in cat.list_tables(path)]

    def pages(self, spec):
        t = self.catalog().load_table(spec["target"])
        flt = spec.get("query") or spec.get("filter") or "True"
        if spec.get("watermark_field") and spec.get("since") is not None:
            flt = f"({flt}) AND {spec['watermark_field']} > '{spec['since']}'" if flt != "True" else f"{spec['watermark_field']} > '{spec['since']}'"
        reader = t.scan(row_filter=flt, selected_fields=tuple(spec.get("columns") or ("*",))).to_arrow_batch_reader()
        size = max(1, int(spec.get("page_size") or 1000))
        page, n = [], 0
        for batch in reader:
            page += batch.to_pylist()
            while len(page) >= size:
                yield to_jsonable(page[:size])
                page, n = page[size:], n + 1
                if spec.get("max_pages") and n >= int(spec["max_pages"]):
                    return
        if page:
            yield to_jsonable(page)

    def write(self, spec, rows):
        """Append, or upsert by `key`. A missing namespace and table are created from the rows' columns."""
        pa = require("pyarrow")
        if not rows:
            return 0
        cat = self.catalog()
        target = spec["target"]
        if "." not in target:
            raise ConnectorError("the table is namespace.table")
        try:
            t = cat.load_table(target)
        except Exception:  # noqa: BLE001 - NoSuchTableError
            if (spec.get("create_if_missing") is False) or str(spec.get("create_if_missing")).lower() == "false":
                raise
            cat.create_namespace_if_not_exists(target.rsplit(".", 1)[0])
            t = cat.create_table_if_not_exists(target, schema=pa.Table.from_pylist([to_jsonable(r) for r in rows]).schema)
        data = pa.Table.from_pylist([to_jsonable(r) for r in rows], schema=t.schema().as_arrow())
        if spec.get("key") and (spec.get("mode") or "upsert") == "upsert":
            t.upsert(data, join_cols=list(spec["key"]))
        else:
            t.append(data)
        return len(rows)


CONNECTORS = [Delta, Iceberg]
