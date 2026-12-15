"""Scan a data source or storage backend: what it holds, structure only (plans/metadata-and-search.md, "Scan").

    python -m idfp.helper scan     stdin: {datasource: cfg} | {backend: name, storage: {name: cfg}}, plus
                                          include, exclude, skip, depth, limits   ->  {kind, items, truncated, errors, ...}

What is read (never row values, except the small samples below, which are reduced to names and types here):
  * SQL databases: tables and views, columns, types, nullability, primary and foreign keys, table and column
    comments, estimated rows and size (from the database's own statistics, where it keeps them);
  * MongoDB: collections and views, indexes, estimated documents and size; the fields are guessed from a sample
    of documents (field name, the types seen, the share of documents that have it);
  * file sources and storage backends: folders (the first `depth` levels become found folders) with their file
    counts, sizes and types; columns from one sample file per folder (Parquet: the footer; CSV and JSON Lines:
    the first 64 KB);
  * Cassandra: the keyspace's tables and materialized views from the driver's schema metadata (partition and
    clustering keys, secondary indexes, comments); DynamoDB: tables, key schema, secondary indexes, item count and
    size, the other attributes guessed from a sample of items; Neo4j: node labels and relationship types with their
    counts, constraints and the properties of a sample;
  * Delta and Iceberg: tables and their schema, comments, key and partition columns, rows and size from the table
    metadata (no data file is read);
  * vector databases (Qdrant, Milvus, Weaviate, Chroma, Pinecone): collections with their vectors (size, metric),
    counts and the payload / metadata fields (from the schema, or a sample of records without their vectors).

Not scanned: Redis, message queues and streams, search engines, APIs and data hubs.

The work is capped, so a huge database or bucket cannot make a scan run for hours (LIMITS; a capped scan says
`truncated`). System schemas, system collections and hidden folders are always skipped; `include` / `exclude`
are glob patterns on the full name (schema.table, folder/sub) or the last part (table, folder):
`*` any characters but /, `**` any, `?` one.
"""

from __future__ import annotations

import csv
import datetime as dt
import io
import json
import posixpath
import re
import time
from typing import Any

LIMITS = {
    "max_seconds": 900,        # the whole scan
    "max_items": 5000,         # found tables, collections or folders
    "max_columns": 1000,       # per table
    "sample_docs": 100,        # MongoDB: documents sampled per collection
    "walk_extra_levels": 4,    # folders: levels listed below the found folders (their file counts)
    "max_folders": 5000,       # folders listed
    "max_entries": 10000,      # entries read from one folder listing
    "sample_bytes": 65536,     # CSV / JSON Lines: bytes read from the sample file
    "sample_rows": 50,         # CSV / JSON Lines: rows used to guess the types
}
DEFAULT_DEPTH = 2

SYSTEM_SCHEMAS = {"information_schema", "pg_catalog", "pg_toast", "sys", "mysql", "performance_schema", "guest", "db_owner",
                  "db_accessadmin", "db_securityadmin", "db_ddladmin", "db_backupoperator", "db_datareader", "db_datawriter",
                  "db_denydatareader", "db_denydatawriter", "crdb_internal", "pg_extension", "system"}
DATA_FORMATS = {".parquet": "parquet", ".pq": "parquet", ".orc": "orc", ".csv": "csv", ".tsv": "tsv", ".jsonl": "jsonl", ".ndjson": "jsonl"}
PARTITION = re.compile(r"^[^=/]+=[^/]*$")  # Hive-style partition folders (date=2024-01-01): part of their parent


class Budget:
    def __init__(self, limits: dict):
        self.limits = {**LIMITS, **{k: v for k, v in (limits or {}).items() if v}}
        self.deadline = time.time() + float(self.limits["max_seconds"])
        self.truncated = False

    def over(self) -> bool:
        if time.time() > self.deadline:
            self.truncated = True
        return self.truncated


# ---------------------------------------------------------------- patterns

def _patterns(v) -> list[str]:
    if not v:
        return []
    if isinstance(v, str):
        v = re.split(r"[\n,]", v)
    return [p.strip() for p in v if str(p).strip()]


def matches(full: str, patterns: list[str], last: str | None = None) -> bool:
    """A pattern matches the full name (schema.table, folder/sub) or its last part (table, sub)."""
    from .storage import glob_regex

    last = last if last is not None else full.rstrip("/").split("/")[-1]
    return any(glob_regex(p).match(full) or glob_regex(p).match(last) for p in patterns)


def wanted(full: str, include: list[str], exclude: list[str], last: str | None = None) -> bool:
    if exclude and matches(full, exclude, last):
        return False
    return not include or matches(full, include, last)


# ---------------------------------------------------------------- types of sampled values

def type_name(v: Any) -> str:
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "boolean"
    if isinstance(v, int):
        return "integer"
    if isinstance(v, float):
        return "number"
    if isinstance(v, str):
        return "string"
    if isinstance(v, (dt.datetime, dt.date)):
        return "date"
    if isinstance(v, dict):
        return "object"
    if isinstance(v, (list, tuple)):
        return "array"
    if isinstance(v, (bytes, bytearray)):
        return "binary"
    n = type(v).__name__
    return {"ObjectId": "objectId", "Decimal128": "decimal", "Decimal": "decimal", "Timestamp": "date", "Binary": "binary", "UUID": "uuid"}.get(n, n.lower())


def guess_fields(docs: list[dict], max_columns: int, depth: int = 3) -> list[dict]:
    """Fields seen in sampled documents: [{name, type, types, share}], nested objects as a.b (up to `depth` levels)."""
    seen: dict[str, dict] = {}
    order: list[str] = []

    def walk(d: dict, prefix: str, level: int, keys: set):
        for k, v in d.items():
            name = f"{prefix}{k}"
            if name not in seen:
                if len(seen) >= max_columns:
                    continue
                seen[name] = {}
                order.append(name)
            t = type_name(v)
            seen[name][t] = seen[name].get(t, 0) + 1
            keys.add(name)
            if isinstance(v, dict) and level < depth:
                walk(v, f"{name}.", level + 1, keys)

    present: dict[str, int] = {}
    for d in docs:
        keys: set = set()
        if isinstance(d, dict):
            walk(d, "", 1, keys)
        for k in keys:
            present[k] = present.get(k, 0) + 1
    n = max(1, len(docs))
    out = []
    for name in order:
        types = sorted(t for t in seen[name] if t != "null")
        if "integer" in types and "number" in types:
            types.remove("integer")
        out.append({"name": name, "type": "|".join(types) or "null", "share": round(present.get(name, 0) / n, 4)})
    return out


def _cell_type(s: str) -> str:
    s = s.strip()
    if s == "":
        return "null"
    if s.lower() in ("true", "false"):
        return "boolean"
    if re.fullmatch(r"[+-]?\d+", s):
        return "integer"
    if re.fullmatch(r"[+-]?(\d+\.\d*|\.\d+|\d+)([eE][+-]?\d+)?", s):
        return "number"
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?", s):
        return "date"
    return "string"


def csv_columns(head: bytes, delimiter: str, max_rows: int, max_columns: int) -> list[dict]:
    text = head.decode("utf-8", errors="replace").lstrip("﻿")
    lines = text.splitlines()
    if len(head) >= LIMITS["sample_bytes"] and len(lines) > 1:
        lines = lines[:-1]  # the last line may be cut
    rows = list(csv.reader(lines[: max_rows + 1], delimiter=delimiter))
    if not rows:
        return []
    names = [h.strip() or f"column_{i + 1}" for i, h in enumerate(rows[0])][:max_columns]
    out = []
    for i, name in enumerate(names):
        types = {_cell_type(r[i]) for r in rows[1:] if i < len(r)} - {"null"}
        if "integer" in types and "number" in types:
            types.discard("integer")
        t = "|".join(sorted(types)) if len(types) <= 2 else "string"
        out.append({"name": name, "type": t or "null"})
    return out


def jsonl_columns(head: bytes, max_rows: int, max_columns: int) -> list[dict]:
    docs = []
    for line in head.decode("utf-8", errors="replace").splitlines():
        if len(docs) >= max_rows:
            break
        line = line.strip()
        if not line:
            continue
        try:
            d = json.loads(line)
        except ValueError:
            continue  # the cut last line
        if isinstance(d, dict):
            docs.append(d)
    return guess_fields(docs, max_columns, depth=2)


def parquet_columns(fh, max_columns: int) -> tuple[list[dict], int | None]:
    import pyarrow.parquet as pq

    pf = pq.ParquetFile(fh)
    cols = [{"name": f.name, "type": str(f.type), "nullable": bool(f.nullable)} for f in pf.schema_arrow][:max_columns]
    return cols, pf.metadata.num_rows if pf.metadata is not None else None


def orc_columns(fh, max_columns: int) -> tuple[list[dict], int | None]:
    from .records import orc_module

    f = orc_module().ORCFile(fh)
    cols = [{"name": c.name, "type": str(c.type), "nullable": bool(c.nullable)} for c in f.schema][:max_columns]
    return cols, f.nrows


# ---------------------------------------------------------------- SQL databases

def _stats_sql(conn, sa) -> dict:
    """{(schema, table): {rows, bytes}} from the database's own statistics (no table is read). Best effort."""
    name = conn.engine.dialect.name
    q = {
        "postgresql": "SELECT n.nspname, c.relname, c.reltuples, pg_total_relation_size(c.oid) FROM pg_class c "
                      "JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r', 'p', 'm')",
        "cockroachdb": "SELECT schema_name, table_name, estimated_row_count, NULL FROM [SHOW TABLES] WHERE type = 'table'",
        "mysql": "SELECT table_schema, table_name, table_rows, data_length + index_length FROM information_schema.tables "
                 "WHERE table_type = 'BASE TABLE'",
        "mariadb": "SELECT table_schema, table_name, table_rows, data_length + index_length FROM information_schema.tables "
                   "WHERE table_type = 'BASE TABLE'",
        "mssql": "SELECT s.name, t.name, (SELECT SUM(p.rows) FROM sys.partitions p WHERE p.object_id = t.object_id AND p.index_id IN (0, 1)), "
                 "(SELECT SUM(a.total_pages) * 8192 FROM sys.partitions p JOIN sys.allocation_units a ON a.container_id = p.partition_id "
                 "WHERE p.object_id = t.object_id) FROM sys.tables t JOIN sys.schemas s ON s.schema_id = t.schema_id",
        "oracle": "SELECT owner, table_name, num_rows, NULL FROM all_tables",
        "duckdb": "SELECT schema_name, table_name, estimated_size, NULL FROM duckdb_tables() WHERE database_name = current_database()",
    }.get(name)
    if not q:
        return {}
    out = {}
    try:
        with conn.engine.connect() as c:
            for s, t, rows, size in c.execute(sa.text(q)):
                if name == "oracle":
                    s, t = conn.engine.dialect.normalize_name(s), conn.engine.dialect.normalize_name(t)
                rows = int(rows) if rows is not None and float(rows) >= 0 else None
                out[(s, t)] = {"rows": rows, "bytes": int(size) if size is not None else None}
    except Exception:  # noqa: BLE001 - statistics are a nice-to-have
        return {}
    return out


def _multi(insp, method: str, schema: str, names: list[str], kind) -> dict | None:
    fn = getattr(insp, method, None)
    if fn is None:
        return None
    try:
        got = fn(schema=schema, filter_names=names, kind=kind)
    except Exception:  # noqa: BLE001 - not there, or the dialect's query fails on this database (DuckDB keys): one by one
        return None
    return {t: v for (s, t), v in got.items()}


def scan_sql(conn, include, exclude, budget: Budget) -> dict:
    from .connectors.base import require

    sa = require("sqlalchemy")
    from sqlalchemy.engine.reflection import ObjectKind

    insp = sa.inspect(conn.engine)
    default = insp.default_schema_name
    try:
        schemas = insp.get_schema_names()
    except NotImplementedError:
        schemas = []
    # the last part: DuckDB names schemas database.schema
    schemas = [s for s in schemas if s and s.lower().split(".")[-1] not in SYSTEM_SCHEMAS and not s.lower().startswith(("pg_temp", "pg_toast"))]
    schemas = conn.user_schemas(schemas) or [default]
    stats = _stats_sql(conn, sa)
    lim = budget.limits
    items, errors = [], []
    for schema in schemas:
        if budget.over():
            break
        try:
            try:
                views = list(insp.get_view_names(schema=schema))
            except NotImplementedError:
                views = []
            # some dialects (CockroachDB) list views among the tables too
            objects = [(t, "table") for t in insp.get_table_names(schema=schema) if t not in set(views)] + [(v, "view") for v in views]
        except Exception as exc:  # noqa: BLE001 - one schema we may not read: the others still count
            errors.append({"path": schema, "error": _err(exc)})
            continue
        objects = [(n, k) for n, k in objects if wanted(f"{schema}.{n}" if schema else n, include, exclude, n)]
        if len(items) + len(objects) > lim["max_items"]:
            objects = objects[: max(0, lim["max_items"] - len(items))]
            budget.truncated = True
        names = [n for n, _ in objects]
        if not names:
            continue
        cols = _multi(insp, "get_multi_columns", schema, names, ObjectKind.ANY)
        # a connector may read the keys itself where the dialect cannot (DuckDB): {table: pk}, {table: [fk]}
        keys = _safe(lambda: conn.scan_keys(schema, names), None) if hasattr(conn, "scan_keys") else None
        pks, fks = keys or (_multi(insp, "get_multi_pk_constraint", schema, names, ObjectKind.ANY) or {},
                            _multi(insp, "get_multi_foreign_keys", schema, names, ObjectKind.ANY) or {})
        comments = _multi(insp, "get_multi_table_comment", schema, names, ObjectKind.ANY) or {}
        for name, obj in objects:
            if budget.over():
                break
            try:
                c = cols.get(name) if cols is not None else insp.get_columns(name, schema=schema)
                if c is None:
                    c = insp.get_columns(name, schema=schema)
                pk = pks.get(name) if name in pks else _safe(lambda: insp.get_pk_constraint(name, schema=schema), {})
                fk = fks.get(name) if name in fks else _safe(lambda: insp.get_foreign_keys(name, schema=schema), [])
                cm = comments.get(name) if name in comments else _safe(lambda: insp.get_table_comment(name, schema=schema), {})
            except Exception as exc:  # noqa: BLE001
                errors.append({"path": f"{schema}.{name}", "error": _err(exc)})
                continue
            pk_cols = set((pk or {}).get("constrained_columns") or [])
            fk_of = {}
            for f in fk or []:
                ref = ".".join(x for x in (f.get("referred_schema"), f.get("referred_table")) if x)
                for a, b in zip(f.get("constrained_columns") or [], f.get("referred_columns") or []):
                    fk_of[a] = f"{ref}.{b}"
            columns = []
            for col in (c or [])[: lim["max_columns"]]:
                try:
                    typ = str(col["type"])
                except Exception:  # noqa: BLE001 - a type SQLAlchemy cannot print
                    typ = type(col.get("type")).__name__
                columns.append({"name": col["name"], "type": typ, "nullable": bool(col.get("nullable", True)),
                                **({"pk": True} if col["name"] in pk_cols else {}),
                                **({"fk": fk_of[col["name"]]} if col["name"] in fk_of else {}),
                                **({"comment": str(col["comment"])[:2000]} if col.get("comment") else {})})
            target = name if not schema or schema == default else f"{schema}.{name}"
            st = stats.get((schema, name)) or {}
            items.append({"path": target, "name": name, "schema": schema or "", "object": obj,
                          "comment": str((cm or {}).get("text") or "")[:5000], "columns": columns,
                          "column_count": len(c or []), "rows": st.get("rows"), "bytes": st.get("bytes"),
                          "aliases": [f"{schema}.{name}"] if schema and schema == default else []})
    return {"kind": "tables", "default_schema": default or "", "items": items, "errors": errors}


def scan_clickhouse(conn, include, exclude, budget: Budget) -> dict:
    lim = budget.limits
    tables = conn.query("SELECT name, engine, total_rows, total_bytes, comment FROM system.tables "
                        "WHERE database = currentDatabase() AND NOT is_temporary ORDER BY name")
    cols = conn.query("SELECT table, name, type, comment, is_in_primary_key FROM system.columns "
                      "WHERE database = currentDatabase() ORDER BY table, position")
    by: dict[str, list] = {}
    for c in cols:
        by.setdefault(c["table"], []).append(c)
    items = []
    for t in tables:
        if not wanted(t["name"], include, exclude):
            continue
        if len(items) >= lim["max_items"] or budget.over():
            budget.truncated = True
            break
        cs = by.get(t["name"], [])
        items.append({"path": t["name"], "name": t["name"], "schema": "", "object": "view" if "View" in str(t["engine"]) else "table",
                      "comment": str(t.get("comment") or "")[:5000], "rows": t.get("total_rows"), "bytes": t.get("total_bytes"),
                      "column_count": len(cs),
                      "columns": [{"name": c["name"], "type": c["type"], "nullable": "Nullable(" in str(c["type"]),
                                   **({"pk": True} if c.get("is_in_primary_key") else {}),
                                   **({"comment": str(c["comment"])[:2000]} if c.get("comment") else {})} for c in cs[: lim["max_columns"]]]})
    return {"kind": "tables", "items": items, "errors": []}


# ---------------------------------------------------------------- MongoDB

def scan_mongo(conn, include, exclude, budget: Budget) -> dict:
    lim = budget.limits
    db = conn.db
    items, errors = [], []
    infos = sorted(db.list_collections(), key=lambda i: i["name"])
    for info in infos:
        name, typ = info["name"], info.get("type", "collection")
        if name.startswith("system.") or typ not in ("collection", "view", "timeseries") or not wanted(name, include, exclude):
            continue
        if len(items) >= lim["max_items"] or budget.over():
            budget.truncated = True
            break
        coll = db[name]
        try:
            rows = size = None
            indexes = []
            if typ != "view":
                rows = coll.estimated_document_count()
                stats = _safe(lambda: db.command("collStats", name), {})
                size = stats.get("size")
                indexes = [{"name": ix.get("name"), "keys": [[k, v if isinstance(v, (int, str)) else str(v)] for k, v in (ix.get("key") or {}).items()],
                            **({"unique": True} if ix.get("unique") else {})} for ix in coll.list_indexes()]
            n = int(lim["sample_docs"])
            docs = list(coll.aggregate([{"$sample": {"size": n}}])) if typ != "view" and rows and rows > n else list(coll.find().limit(n))
            fields = guess_fields(docs, lim["max_columns"])
            fields.sort(key=lambda f: (f["name"] != "_id", -f["share"]))
            unique = {ix["keys"][0][0] for ix in indexes if len(ix["keys"]) == 1 and (ix.get("unique") or ix["name"] == "_id_")}
            for f in fields:
                if f["name"] == "_id":
                    f["pk"] = True
                elif f["name"] in unique:
                    f["unique"] = True
            items.append({"path": name, "name": name, "schema": "", "object": "view" if typ == "view" else "collection", "comment": "",
                          "columns": fields, "column_count": len(fields), "rows": rows, "bytes": size, "indexes": indexes,
                          "sampled": len(docs)})
        except Exception as exc:  # noqa: BLE001
            errors.append({"path": name, "error": _err(exc)})
    return {"kind": "collections", "items": items, "errors": errors}


# ---------------------------------------------------------------- folders (file data sources, storage backends)

class Lister:
    """list(rel) -> [{rel, dir, size}]; open(rel) -> binary file. Over a file connector or a storage backend."""

    def __init__(self, fs, root: str, rel_of, full_of):
        self.fs, self.root, self.rel_of, self.full_of = fs, root, rel_of, full_of

    def list(self, rel: str, max_entries: int) -> tuple[list[dict], bool]:
        try:
            listing = self.fs.ls(self.full_of(rel), detail=True)
        except FileNotFoundError:
            return [], False
        out = []
        for info in listing[:max_entries]:
            r = self.rel_of(str(info["name"]).replace("\\", "/")).strip("/")
            if r == rel.strip("/") or not r:
                continue
            out.append({"rel": r, "dir": info.get("type") == "directory", "size": int(info.get("size") or 0)})
        return out, len(listing) > max_entries

    def open(self, rel: str):
        return self.fs.open(self.full_of(rel), "rb")


def connector_lister(conn) -> Lister:
    return Lister(conn.fs, conn.full(""), conn.rel, conn.full)


def storage_lister(storage, backend: str) -> Lister:
    fs, root, cfg = storage.resolve(f"idfp://{backend}/")
    root = root.replace("\\", "/").rstrip("/")
    strip = root.lstrip("/") if cfg["kind"] == "s3" else root

    def rel_of(full):
        f = full.replace("\\", "/")
        f2 = f.lstrip("/") if cfg["kind"] == "s3" else f
        return f2[len(strip):].lstrip("/") if f2.startswith(strip) else f2

    def full_of(rel):
        return f"{root}/{rel.strip('/')}" if rel.strip("/") else root

    return Lister(fs, root, rel_of, full_of)


def _ext(rel: str) -> str:
    base = posixpath.basename(rel).lower()
    if base.endswith(".gz"):
        base = base[:-3]
    return posixpath.splitext(base)[1] or "(none)"


def scan_folders(lister: Lister, include, exclude, skip: list[str], depth: int, budget: Budget, root: bool = False) -> dict:
    """The folders below the lister's root, as found folders. `root`: the top folder itself is found too when it holds
    files of its own (a file data source whose path is the folder of files; a storage backend's top is not a dataset)."""
    lim = budget.limits
    depth = max(1, min(int(depth or DEFAULT_DEPTH), 5))
    walk_depth = depth + int(lim["walk_extra_levels"])
    skip_set = {s.strip("/").lower() for s in skip if s and s.strip("/")}
    folders: dict[str, dict] = {}   # rel -> {files, bytes, types, samples, folders, level, cut}
    queue = [("", 0)]
    listed = 0
    errors = []
    while queue:
        rel, level = queue.pop(0)
        if budget.over() or listed >= lim["max_folders"]:
            budget.truncated = True
            for r, lv in [(rel, level), *queue]:
                if r in folders:
                    folders[r]["cut"] = True
            break
        listed += 1
        try:
            entries, cut = lister.list(rel, int(lim["max_entries"]))
        except Exception as exc:  # noqa: BLE001
            errors.append({"path": rel or "/", "error": _err(exc)})
            continue
        me = folders.setdefault(rel, {"files": 0, "bytes": 0, "types": {}, "samples": [], "folders": 0, "level": level, "cut": False})
        me["cut"] = me["cut"] or cut
        for e in sorted(entries, key=lambda x: x["rel"]):
            name = posixpath.basename(e["rel"])
            if name.startswith("."):
                continue  # hidden files and folders
            if e["dir"]:
                if e["rel"].lower() in skip_set or (exclude and matches(e["rel"], exclude)):
                    continue
                me["folders"] += 1
                if level + 1 <= walk_depth:
                    folders.setdefault(e["rel"], {"files": 0, "bytes": 0, "types": {}, "samples": [], "folders": 0, "level": level + 1, "cut": False})
                    queue.append((e["rel"], level + 1))
                else:
                    me["cut"] = True
                continue
            me["files"] += 1
            me["bytes"] += e["size"]
            x = _ext(e["rel"])
            me["types"][x] = me["types"].get(x, 0) + 1
            if x in DATA_FORMATS and len(me["samples"]) < 3 and not e["rel"].lower().endswith(".gz"):
                me["samples"].append(e["rel"])
    # roll every folder up into its ancestors
    totals = {r: {"files": f["files"], "bytes": f["bytes"], "types": dict(f["types"]), "samples": list(f["samples"]), "folders": f["folders"], "cut": f["cut"]}
              for r, f in folders.items()}
    for r in sorted(folders, key=lambda x: -x.count("/")):
        if not r:
            continue
        parent = posixpath.dirname(r)
        if parent not in totals:
            continue
        t, p = totals[r], totals[parent]
        p["files"] += t["files"]
        p["bytes"] += t["bytes"]
        for k, v in t["types"].items():
            p["types"][k] = p["types"].get(k, 0) + v
        if len(p["samples"]) < 3:
            p["samples"] += t["samples"][: 3 - len(p["samples"])]
        p["cut"] = p["cut"] or t["cut"]
    items = []
    for r in sorted(totals):
        f = folders[r]
        top = not r
        if top and not (root and f["files"]):
            continue
        if f["level"] > depth or any(PARTITION.match(part) for part in r.split("/")):
            continue
        t = totals[r]
        if not t["files"] or (not top and not wanted(r, include, exclude)):
            continue
        if len(items) >= lim["max_items"]:
            budget.truncated = True
            break
        item = {"path": r, "name": posixpath.basename(r) or "/", "schema": posixpath.dirname(r), "object": "folder", "comment": "",
                "files": {"count": t["files"], "bytes": t["bytes"], "folders": t["folders"],
                          "types": dict(sorted(t["types"].items(), key=lambda kv: -kv[1])[:20])},
                "bytes": t["bytes"], "rows": None, "columns": [], "column_count": 0, "partial": t["cut"]}
        if t["samples"] and not budget.over():
            _sample_columns(lister, t["samples"], item, lim, errors)
        items.append(item)
    # every folder seen down to the found levels, also empty ones: a dataset on one of them is not Gone
    seen = [r for r, f in folders.items() if (r or root) and f["level"] <= depth][:20000]
    return {"kind": "folders", "depth": depth, "items": items, "folders": seen, "errors": errors, "folders_listed": listed}


def _sample_columns(lister: Lister, samples: list[str], item: dict, lim: dict, errors: list) -> None:
    """Columns of the folder's data files, from one sample file of the most common data format."""
    counts: dict[str, int] = {}
    for x, n in item["files"]["types"].items():
        if x in DATA_FORMATS:
            counts[DATA_FORMATS[x]] = counts.get(DATA_FORMATS[x], 0) + n
    if not counts:
        return
    fmt = max(counts, key=counts.get)
    rel = next((s for s in samples if DATA_FORMATS.get(_ext(s)) == fmt), None)
    if not rel:
        return
    try:
        with lister.open(rel) as fh:
            if fmt in ("parquet", "orc"):
                cols, rows = (parquet_columns if fmt == "parquet" else orc_columns)(fh, lim["max_columns"])
                item["sample_rows"] = rows
            else:
                head = fh.read(int(lim["sample_bytes"]))
                cols = (jsonl_columns(head, lim["sample_rows"], lim["max_columns"]) if fmt == "jsonl"
                        else csv_columns(head, "\t" if fmt == "tsv" else _sniff(head), lim["sample_rows"], lim["max_columns"]))
        item.update(columns=cols, column_count=len(cols), sample_file=rel, sample_format=fmt)
    except Exception as exc:  # noqa: BLE001 - a broken sample file: the folder still counts
        errors.append({"path": rel, "error": _err(exc)})


def _sniff(head: bytes) -> str:
    first = head.split(b"\n", 1)[0].decode("utf-8", errors="replace")
    return max([",", ";", "\t", "|"], key=first.count) if first else ","


# ---------------------------------------------------------------- wide-column, key-value and graph databases

CASSANDRA_SYSTEM = ("system", "system_auth", "system_schema", "system_distributed", "system_traces", "system_views",
                    "system_virtual_schema", "dse_", "solr_admin", "cfs", "opscenter")


def _over_items(items: list, budget: Budget) -> bool:
    if len(items) >= budget.limits["max_items"] or budget.over():
        budget.truncated = True
        return True
    return False


def scan_cassandra(conn, include, exclude, budget: Budget) -> dict:
    """The data source's keyspace from the driver's schema metadata (no table is read): tables and materialized
    views, columns with their CQL types, partition and clustering keys, secondary indexes, the table comment; the
    estimated partitions and size from system.size_estimates."""
    lim = budget.limits
    session = conn.session
    ks_name = conn.s.get("keyspace")
    ks = session.cluster.metadata.keyspaces.get(ks_name)
    if ks is None:
        raise ValueError(f"keyspace {ks_name!r} not found")
    est: dict[str, dict] = {}
    try:
        for r in session.execute("SELECT table_name, partitions_count, mean_partition_size FROM system.size_estimates WHERE keyspace_name = %s", (ks_name,)):
            e = est.setdefault(r["table_name"], {"rows": 0, "bytes": 0})
            e["rows"] += int(r["partitions_count"] or 0)
            e["bytes"] += int(r["partitions_count"] or 0) * int(r["mean_partition_size"] or 0)
    except Exception:  # noqa: BLE001 - estimates are a nice-to-have
        est = {}
    items = []
    objects = [(n, t, "table") for n, t in sorted(ks.tables.items())] + [(n, v, "view") for n, v in sorted(getattr(ks, "views", {}).items())]
    for name, t, obj in objects:
        if not wanted(f"{ks_name}.{name}", include, exclude, name):
            continue
        if _over_items(items, budget):
            break
        part = [c.name for c in t.partition_key]
        clus = [c.name for c in t.clustering_key]
        columns = []
        for cname, c in list(t.columns.items())[: lim["max_columns"]]:
            key = "partition" if cname in part else "clustering" if cname in clus else None
            columns.append({"name": cname, "type": str(c.cql_type), "nullable": key is None,
                            **({"pk": True, "key": key} if key else {}), **({"static": True} if getattr(c, "is_static", False) else {})})
        indexes = [{"name": n, "keys": [[str(ix.index_options.get("target", "")), ix.kind]]} for n, ix in sorted(getattr(t, "indexes", {}).items())]
        e = est.get(name) or {}
        items.append({"path": name, "name": name, "schema": ks_name, "object": obj, "comment": str((t.options or {}).get("comment") or "")[:5000],
                      "columns": columns, "column_count": len(t.columns), "rows": e.get("rows") if e.get("rows") else None,
                      "bytes": e.get("bytes") or None, **({"indexes": indexes} if indexes else {}),
                      **({"aliases": [f"{ks_name}.{name}"]} if obj == "table" else {})})
    return {"kind": "tables", "default_schema": ks_name, "items": items, "errors": []}


def _dynamo_plain(v):
    """DynamoDB numbers come as Decimal: whole ones are integers here (for the type guess only)."""
    import decimal

    if isinstance(v, decimal.Decimal):
        return int(v) if v == v.to_integral_value() else float(v)
    if isinstance(v, dict):
        return {k: _dynamo_plain(x) for k, x in v.items()}
    if isinstance(v, list):
        return [_dynamo_plain(x) for x in v]
    if isinstance(v, (set, frozenset)):
        return list(v)
    return v


def scan_dynamodb(conn, include, exclude, budget: Budget) -> dict:
    """Tables with their key schema, secondary indexes and DynamoDB's own item count and size (DescribeTable, updated
    about every six hours); the other attributes are guessed from a sample of items (one Scan page)."""
    lim = budget.limits
    client = conn._client("client")
    names, kw = [], {}
    while True:
        r = client.list_tables(**kw)
        names += r.get("TableNames", [])
        if "LastEvaluatedTableName" not in r or len(names) >= lim["max_items"]:
            break
        kw["ExclusiveStartTableName"] = r["LastEvaluatedTableName"]
    resource = conn._client()
    items, errors = [], []
    types = {"S": "string", "N": "number", "B": "binary"}
    for name in names:
        if not wanted(name, include, exclude):
            continue
        if _over_items(items, budget):
            break
        try:
            t = client.describe_table(TableName=name)["Table"]
            attr = {a["AttributeName"]: types.get(a["AttributeType"], a["AttributeType"]) for a in t.get("AttributeDefinitions", [])}
            keys = [(k["AttributeName"], k["KeyType"]) for k in t.get("KeySchema", [])]
            sample = [_dynamo_plain(x) for x in resource.Table(name).scan(Limit=int(lim["sample_docs"])).get("Items", [])]
            fields = {f["name"]: f for f in guess_fields(sample, lim["max_columns"])}
            columns = [{"name": k, "type": attr.get(k, "string"), "nullable": False, "pk": True, "key": "partition" if kt == "HASH" else "sort"}
                       for k, kt in keys]
            columns += [f for n, f in fields.items() if n not in dict(keys)]
            indexes = [{"name": ix["IndexName"], "keys": [[k["AttributeName"], k["KeyType"]] for k in ix.get("KeySchema", [])],
                        "type": typ} for typ, lst in (("global", t.get("GlobalSecondaryIndexes") or []), ("local", t.get("LocalSecondaryIndexes") or []))
                       for ix in lst]
            items.append({"path": name, "name": name, "schema": "", "object": "table", "comment": "", "columns": columns[: lim["max_columns"]],
                          "column_count": len(columns), "rows": t.get("ItemCount"), "bytes": t.get("TableSizeBytes"),
                          **({"indexes": indexes} if indexes else {}), "sampled": len(sample)})
        except Exception as exc:  # noqa: BLE001
            errors.append({"path": name, "error": _err(exc)})
    return {"kind": "tables", "items": items, "errors": errors}


def scan_neo4j(conn, include, exclude, budget: Budget) -> dict:
    """Node labels and relationship types with their counts (Neo4j's count store), uniqueness and key constraints
    (SHOW CONSTRAINTS) and the properties guessed from a sample of nodes or relationships."""
    lim = budget.limits
    n = int(lim["sample_docs"])
    db = conn.s.get("database") or None
    items, errors = [], []
    with conn.driver.session(database=db) as s:
        labels = [r["label"] for r in s.run("CALL db.labels() YIELD label RETURN label ORDER BY label")]
        rels = [r["relationshipType"] for r in s.run("CALL db.relationshipTypes() YIELD relationshipType RETURN relationshipType ORDER BY relationshipType")]
        keyed: dict[tuple[str, str], str] = {}
        try:
            for c in s.run("SHOW CONSTRAINTS YIELD type, labelsOrTypes, properties RETURN type, labelsOrTypes, properties"):
                for lt in c["labelsOrTypes"] or []:
                    for p in c["properties"] or []:
                        keyed[(lt, p)] = "pk" if "KEY" in str(c["type"]) else "unique" if "UNIQUE" in str(c["type"]) else "required"
        except Exception:  # noqa: BLE001 - before Neo4j 4.2
            pass
        for kind, names in (("node", labels), ("relationship", rels)):
            for name in names:
                path = name if kind == "node" else f"[:{name}]"
                if not wanted(path, include, exclude, name):
                    continue
                if _over_items(items, budget):
                    break
                q = f"`{name.replace('`', '``')}`"
                try:
                    if kind == "node":
                        count = s.run(f"MATCH (x:{q}) RETURN count(x) AS n").single()["n"]
                        docs = [r["p"] for r in s.run(f"MATCH (x:{q}) WITH x LIMIT $n RETURN properties(x) AS p", n=n)]
                    else:
                        count = s.run(f"MATCH ()-[x:{q}]->() RETURN count(x) AS n").single()["n"]
                        docs = [r["p"] for r in s.run(f"MATCH ()-[x:{q}]->() WITH x LIMIT $n RETURN properties(x) AS p", n=n)]
                    fields = guess_fields(docs, lim["max_columns"], depth=1)
                    for f in fields:
                        k = keyed.get((name, f["name"]))
                        if k == "pk":
                            f.update(pk=True, nullable=False)
                        elif k == "unique":
                            f["unique"] = True
                        elif k == "required":
                            f["nullable"] = False
                    items.append({"path": path, "name": name, "schema": "", "object": kind, "comment": "", "columns": fields,
                                  "column_count": len(fields), "rows": count, "bytes": None, "sampled": len(docs)})
                except Exception as exc:  # noqa: BLE001
                    errors.append({"path": path, "error": _err(exc)})
    return {"kind": "collections", "items": items, "errors": errors}


# ---------------------------------------------------------------- lakehouse tables (Delta, Iceberg)

def _delta_fs(conn):
    """(fsspec filesystem, root path without scheme) for the Delta data source's base location."""
    import fsspec

    base = str(conn.s.get("base_uri") or "").rstrip("/")
    proto, sep, rest = base.partition("://")
    if not sep:
        return fsspec.filesystem("file"), base
    if proto in ("s3", "s3a"):
        kw: dict = {}
        if conn.s.get("access_key"):
            kw.update(key=conn.s["access_key"], secret=conn.s.get("secret_key") or "")
        ck = {**({"endpoint_url": conn.s["endpoint_url"]} if conn.s.get("endpoint_url") else {}),
              **({"region_name": conn.s["region"]} if conn.s.get("region") else {})}
        if ck:
            kw["client_kwargs"] = ck
        return fsspec.filesystem("s3", **kw), rest
    if proto == "file":
        return fsspec.filesystem("file"), rest
    return fsspec.filesystem(proto), rest   # Azure, GCS: the environment's credentials


def scan_delta(conn, include, exclude, budget: Budget) -> dict:
    """Delta tables below the base location (folders with a _delta_log, down to `depth` levels): the schema, the
    description, the partition columns and the rows and size from the table log (no data file is read)."""
    lim = budget.limits
    fs, root = _delta_fs(conn)
    root = root.rstrip("/")
    tables, queue, listed = [], [("", 0)], 0
    depth = 3
    errors: list = []
    while queue:
        rel, level = queue.pop(0)
        if budget.over() or listed >= lim["max_folders"] or len(tables) >= lim["max_items"]:
            budget.truncated = True
            break
        listed += 1
        try:
            entries = fs.ls(f"{root}/{rel}".rstrip("/") if rel else root, detail=True)
        except FileNotFoundError:
            continue
        except Exception as exc:  # noqa: BLE001
            errors.append({"path": rel or "/", "error": _err(exc)})
            continue
        dirs = sorted(posixpath.basename(str(e["name"]).rstrip("/")) for e in entries if e.get("type") == "directory")
        if "_delta_log" in dirs and rel:
            tables.append(rel)
            continue
        for d in dirs:
            if d.startswith((".", "_")) or PARTITION.match(d):
                continue
            sub = f"{rel}/{d}" if rel else d
            if level + 1 <= depth and not (exclude and matches(sub, exclude)):
                queue.append((sub, level + 1))
    items = []
    for rel in tables:
        if not wanted(rel, include, exclude):
            continue
        if _over_items(items, budget):
            break
        try:
            t = conn.table(rel)
            md = t.metadata()
            part = set(md.partition_columns or [])
            columns = []
            for f in t.schema().fields[: lim["max_columns"]]:
                meta = f.metadata or {}
                cm = meta.get("comment") if isinstance(meta, dict) else None
                columns.append({"name": f.name, "type": str(f.type) if not hasattr(f.type, "type") else str(f.type.type),
                                "nullable": bool(f.nullable), **({"partition": True} if f.name in part else {}),
                                **({"comment": str(cm)[:2000]} if cm else {})})
            rows = size = None
            try:
                import pyarrow as pa

                acts = pa.table(t.get_add_actions(flatten=True))
                if "num_records" in acts.column_names:
                    rows = int(sum(x or 0 for x in acts.column("num_records").to_pylist()))
                if "size_bytes" in acts.column_names:
                    size = int(sum(x or 0 for x in acts.column("size_bytes").to_pylist()))
            except Exception:  # noqa: BLE001 - statistics are a nice-to-have
                pass
            items.append({"path": rel, "name": rel, "schema": "", "object": "table", "comment": str(md.description or "")[:5000],
                          "columns": columns, "column_count": len(t.schema().fields), "rows": rows, "bytes": size, "version": t.version()})
        except Exception as exc:  # noqa: BLE001
            errors.append({"path": rel, "error": _err(exc)})
    return {"kind": "tables", "items": items, "errors": errors}


def scan_iceberg(conn, include, exclude, budget: Budget) -> dict:
    """Iceberg tables of every namespace of the catalog (nested ones too): the schema with its field docs, the
    identifier (key) fields, the partition fields, the table comment and the rows and size of the current snapshot
    (from the table metadata; no data file is read)."""
    lim = budget.limits
    cat = conn.catalog()
    items, errors = [], []
    queue = [tuple(ns) for ns in cat.list_namespaces()]
    seen: set = set()
    while queue:
        ns = queue.pop(0)
        if ns in seen:
            continue
        seen.add(ns)
        if budget.over():
            break
        try:
            queue += [tuple(x) for x in cat.list_namespaces(ns) if tuple(x) != ns]
        except Exception:  # noqa: BLE001 - catalogs without nested namespaces
            pass
        try:
            idents = cat.list_tables(ns)
        except Exception as exc:  # noqa: BLE001
            errors.append({"path": ".".join(ns), "error": _err(exc)})
            continue
        for ident in idents:
            schema, name = ".".join(ident[:-1]), ident[-1]
            full = f"{schema}.{name}"
            if not wanted(full, include, exclude, name):
                continue
            if _over_items(items, budget):
                break
            try:
                t = cat.load_table(ident)
                sc = t.schema()
                keys = set(sc.identifier_field_ids or [])
                spec = t.spec()
                parts = {sc.find_field(f.source_id).name for f in spec.fields} if spec and spec.fields else set()
                columns = [{"name": f.name, "type": str(f.field_type), "nullable": not f.required, **({"pk": True} if f.field_id in keys else {}),
                            **({"partition": True} if f.name in parts else {}), **({"comment": str(f.doc)[:2000]} if f.doc else {})}
                           for f in sc.fields[: lim["max_columns"]]]
                snap = t.current_snapshot()
                summ = (snap.summary.additional_properties if snap and snap.summary else {}) or {}
                num = lambda k: int(summ[k]) if str(summ.get(k, "")).isdigit() else None  # noqa: E731
                items.append({"path": full, "name": name, "schema": schema, "object": "table",
                              "comment": str((t.properties or {}).get("comment") or "")[:5000], "columns": columns, "column_count": len(sc.fields),
                              "rows": num("total-records") if snap else 0, "bytes": num("total-files-size") if snap else 0})
            except Exception as exc:  # noqa: BLE001
                errors.append({"path": full, "error": _err(exc)})
    return {"kind": "tables", "items": items, "errors": errors}


# ---------------------------------------------------------------- vector databases

def _vector_col(name: str, size, metric=None) -> dict:
    t = f"vector({size})" if size else "vector"
    return {"name": name, "type": f"{t} {metric}".strip() if metric else t, "nullable": False, "vector": True}


def _collection(name, columns, rows, sampled=None, comment="", nbytes=None) -> dict:
    # a payload field named like the point's id (the connectors keep the row's own id there): one column, as read
    seen: set = set()
    columns = [c for c in columns if not (c["name"] in seen or seen.add(c["name"]))]
    return {"path": name, "name": name, "schema": "", "object": "collection", "comment": str(comment or "")[:5000], "columns": columns,
            "column_count": len(columns), "rows": rows, "bytes": nbytes, **({"sampled": sampled} if sampled is not None else {})}


def scan_qdrant(conn, include, exclude, budget: Budget) -> dict:
    """Collections: the vectors (size, distance; named vectors too), the points count, the indexed payload fields,
    and the payload fields guessed from a sample of points (no vectors are read)."""
    lim = budget.limits
    items, errors = [], []
    for c in sorted(conn.call("GET", "/collections")["collections"], key=lambda c: c["name"]):
        name = c["name"]
        if not wanted(name, include, exclude):
            continue
        if _over_items(items, budget):
            break
        try:
            info = conn.call("GET", f"/collections/{name}")
            vec = ((info.get("config") or {}).get("params") or {}).get("vectors") or {}
            vecs = [("vector", vec)] if "size" in vec else [(f"vector.{k}", v) for k, v in vec.items()]
            pts = conn.call("POST", f"/collections/{name}/points/scroll", json={"limit": int(lim["sample_docs"]), "with_payload": True, "with_vector": False})["points"]
            fields = guess_fields([p.get("payload") or {} for p in pts], lim["max_columns"])
            indexed = info.get("payload_schema") or {}
            for f in fields:
                if f["name"] in indexed:
                    f["indexed"] = True
            have = {f["name"] for f in fields}
            fields += [{"name": k, "type": str(v.get("data_type")), "share": 0, "indexed": True} for k, v in indexed.items() if k not in have]
            id_type = "|".join(sorted({type_name(p["id"]) for p in pts})) or "integer|uuid"
            columns = [{"name": "id", "type": id_type.replace("string", "uuid"), "nullable": False, "pk": True},
                       *[_vector_col(n, v.get("size"), v.get("distance")) for n, v in vecs], *fields]
            items.append(_collection(name, columns[: lim["max_columns"]], info.get("points_count"), len(pts)))
        except Exception as exc:  # noqa: BLE001
            errors.append({"path": name, "error": _err(exc)})
    return {"kind": "collections", "items": items, "errors": errors}


def scan_milvus(conn, include, exclude, budget: Budget) -> dict:
    """Collections from their schema (fields, types, the primary key, vector dimensions, descriptions) and their
    row count (collection statistics). Dynamic fields are not listed: they would need reading rows."""
    lim = budget.limits
    cl = conn.client
    items, errors = [], []
    for name in sorted(cl.list_collections()):
        if not wanted(name, include, exclude):
            continue
        if _over_items(items, budget):
            break
        try:
            d = cl.describe_collection(name)
            metric = {}
            for ix in _safe(lambda: cl.list_indexes(name), []) or []:
                info = _safe(lambda: cl.describe_index(name, ix), {}) or {}
                if info.get("field_name") and info.get("metric_type"):
                    metric[info["field_name"]] = info["metric_type"]
            columns = []
            for f in d.get("fields", [])[: lim["max_columns"]]:
                typ = getattr(f.get("type"), "name", str(f.get("type"))).lower()
                params = f.get("params") or {}
                if "dim" in params:
                    typ = f"{typ}({params['dim']}){' ' + metric[f['name']] if f['name'] in metric else ''}"
                elif "max_length" in params:
                    typ = f"{typ}({params['max_length']})"
                columns.append({"name": f["name"], "type": typ, "nullable": bool(f.get("nullable", False)),
                                **({"pk": True} if f.get("is_primary") else {}), **({"vector": True} if "vector" in typ else {}),
                                **({"comment": str(f["description"])[:2000]} if f.get("description") else {})})
            if d.get("enable_dynamic_field"):
                columns.append({"name": "$meta", "type": "json (dynamic fields)", "nullable": True})
            stats = _safe(lambda: cl.get_collection_stats(name), {})
            rows = stats.get("row_count")
            items.append(_collection(name, columns, int(rows) if rows is not None else None, comment=d.get("description") or ""))
        except Exception as exc:  # noqa: BLE001
            errors.append({"path": name, "error": _err(exc)})
    return {"kind": "collections", "items": items, "errors": errors}


def scan_weaviate(conn, include, exclude, budget: Budget) -> dict:
    """Collections from their configuration (properties, data types, descriptions, vectorizer), the object count
    (aggregate) and the vector size from one object."""
    lim = budget.limits
    client = conn.client
    items, errors = [], []
    configs = client.collections.list_all(simple=False)
    for name in sorted(configs):
        if not wanted(name, include, exclude):
            continue
        if _over_items(items, budget):
            break
        try:
            cfg = configs[name]
            coll = client.collections.get(name)
            columns = [{"name": "id", "type": "uuid", "nullable": False, "pk": True}]
            size = None
            one = _safe(lambda: coll.query.fetch_objects(limit=1, include_vector=True).objects, [])
            vecs = one[0].vector if one else {}
            for vname, v in (vecs.items() if isinstance(vecs, dict) else [("default", vecs)]):
                size = len(v) if isinstance(v, (list, tuple)) else None
                columns.append(_vector_col("vector" if vname == "default" else f"vector.{vname}", size))
            if not one:
                columns.append(_vector_col("vector", None))
            for p in (cfg.properties or [])[: lim["max_columns"]]:
                dtype = getattr(p.data_type, "value", str(p.data_type))
                # the Weaviate connector stores a row's own id as source_id (reserved names): read back as id
                pname = p.name[len("source_"):] if p.name.startswith("source_") and p.name[len("source_"):] in ("id", "_id", "_additional") else p.name
                desc = "" if str(p.description or "").startswith("This property was generated by Weaviate's auto-schema") else p.description
                columns.append({"name": pname, "type": str(dtype), "nullable": True, **({"comment": str(desc)[:2000]} if desc else {})})
            total = _safe(lambda: coll.aggregate.over_all(total_count=True).total_count, None)
            items.append(_collection(name, columns, total, comment=cfg.description or ""))
        except Exception as exc:  # noqa: BLE001
            errors.append({"path": name, "error": _err(exc)})
    return {"kind": "collections", "items": items, "errors": errors}


def scan_chroma(conn, include, exclude, budget: Budget) -> dict:
    """Collections: the count, the vector size and the metadata fields guessed from a sample of records."""
    lim = budget.limits
    client = conn.client
    items, errors = [], []
    names = sorted(c if isinstance(c, str) else c.name for c in client.list_collections())
    for name in names:
        if not wanted(name, include, exclude):
            continue
        if _over_items(items, budget):
            break
        try:
            c = client.get_collection(name)
            r = c.get(limit=int(lim["sample_docs"]), include=["metadatas", "embeddings"])
            embs = r.get("embeddings")
            size = len(embs[0]) if embs is not None and len(embs) else None
            metas = [m or {} for m in (r.get("metadatas") or [])]
            space = (c.metadata or {}).get("hnsw:space") or _safe(lambda: c.configuration_json["hnsw"]["space"], None)
            columns = [{"name": "id", "type": "string", "nullable": False, "pk": True}, _vector_col("vector", size, space),
                       {"name": "document", "type": "string", "nullable": True}, *guess_fields(metas, lim["max_columns"])]
            items.append(_collection(name, columns, c.count(), len(r.get("ids") or [])))
        except Exception as exc:  # noqa: BLE001
            errors.append({"path": name, "error": _err(exc)})
    return {"kind": "collections", "items": items, "errors": errors}


def scan_pinecone(conn, include, exclude, budget: Budget) -> dict:
    """Indexes: dimension and metric, the vector count, and the metadata fields guessed from a sample of vectors of
    the data source's namespace (serverless indexes; a pod index lists no ids and shows no metadata fields)."""
    lim = budget.limits
    pc = conn.pc
    ns = conn.s.get("namespace") or ""
    items, errors = [], []
    for d in sorted(pc.list_indexes(), key=lambda x: x.name):
        name = d.name
        if not wanted(name, include, exclude):
            continue
        if _over_items(items, budget):
            break
        try:
            idx = pc.Index(name)
            stats = idx.describe_index_stats()
            count = (stats.namespaces.get(ns).vector_count if ns and stats.namespaces and ns in stats.namespaces else stats.total_vector_count)
            metas: list = []
            try:
                page = next(iter(idx.list(namespace=ns, limit=min(100, int(lim["sample_docs"])))), [])
                if page:
                    metas = [v.metadata or {} for v in idx.fetch(ids=list(page), namespace=ns).vectors.values()]
            except Exception:  # noqa: BLE001 - pod indexes cannot list ids
                pass
            columns = [{"name": "id", "type": "string", "nullable": False, "pk": True}, _vector_col("vector", d.dimension, d.metric),
                       *guess_fields(metas, lim["max_columns"])]
            items.append(_collection(name, columns, count, len(metas)))
        except Exception as exc:  # noqa: BLE001
            errors.append({"path": name, "error": _err(exc)})
    return {"kind": "collections", "items": items, "errors": errors}


# ---------------------------------------------------------------- entry point

def _safe(fn, default):
    try:
        return fn()
    except Exception:  # noqa: BLE001
        return default


def _err(exc: Exception) -> str:
    orig = getattr(exc, "orig", None) or exc
    msg = str(orig).strip().splitlines()[0] if str(orig).strip() else ""
    return f"{type(orig).__name__}: {msg}"[:500]


# the connectors with their own scan; the SQL family is scan_sql, file connectors scan_folders
SCANNERS = {"clickhouse": scan_clickhouse, "mongodb": scan_mongo, "cassandra": scan_cassandra, "dynamodb": scan_dynamodb, "neo4j": scan_neo4j,
            "delta": scan_delta, "iceberg": scan_iceberg, "qdrant": scan_qdrant, "milvus": scan_milvus, "weaviate": scan_weaviate,
            "chroma": scan_chroma, "pinecone": scan_pinecone}


def scan_kind(conn) -> str | None:
    return getattr(type(conn), "scan_kind", None)


def run(req: dict) -> dict:
    """Never raises: {error} when the source cannot be scanned at all."""
    from . import connectors
    from .storage import Storage

    t0 = time.time()
    budget = Budget(req.get("limits") or {})
    include, exclude = _patterns(req.get("include")), _patterns(req.get("exclude"))
    conn = None
    try:
        storage = Storage(req.get("storage") or {})
        if req.get("backend"):
            res = scan_folders(storage_lister(storage, req["backend"]), include, exclude, req.get("skip") or [], req.get("depth"), budget)
        else:
            conn = connectors.build(req["datasource"], storage)
            kind = scan_kind(conn)
            if conn.kind in SCANNERS:
                res = SCANNERS[conn.kind](conn, include, exclude, budget)
            elif kind == "tables":
                res = scan_sql(conn, include, exclude, budget)
            elif kind == "folders":
                res = scan_folders(connector_lister(conn), include, exclude, req.get("skip") or [], req.get("depth"), budget, root=True)
            else:
                return {"unsupported": True, "error": f"{conn.label} data sources are not scanned"}
    except Exception as exc:  # noqa: BLE001 - reported on the scan job
        return {"error": _err(exc), "took_ms": int((time.time() - t0) * 1000)}
    finally:
        if conn is not None:
            _safe(conn.close, None)
    from .connectors.base import to_jsonable

    res["items"] = to_jsonable(res["items"])
    return {**res, "errors": res.get("errors", [])[:50], "truncated": budget.truncated, "took_ms": int((time.time() - t0) * 1000), "limits": budget.limits}
