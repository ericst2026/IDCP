"""Data source connectors (see base.py for the contract).

    CATALOG        {kind: Connector class}, every connector the platform knows
    catalog()      [describe()] for the UI gallery and per-connector forms
    connect(cfg)   a cached connector instance for a registered data source {name, connector, settings, limits}

Drivers are imported lazily inside each connector, so a missing driver only affects that connector
(the catalog reports `installed: false`).

Connectors not yet tested against a real service (UNTESTED) are hidden from the catalog, so nobody can register
them, and untested capabilities (UNTESTED_CAPABILITIES) are switched off. Set IDFP_UNTESTED_CONNECTORS=1 to show
them, e.g. to run tests/test_connectors_cloud.py. Once a connector passes, remove it from these lists.
"""

from __future__ import annotations

import json
import os
import threading
from typing import Any
from urllib.parse import parse_qs, quote, unquote, urlencode

from .base import Connector, ConnectorError, is_file_part, parse_part_uri, part_uri, to_jsonable  # noqa: F401
from . import apis, files, hubs, lake, nosql, search, sql, streams, vector

CATALOG: dict[str, type[Connector]] = {}
for _mod in (sql, nosql, search, vector, files, lake, streams, apis, hubs):
    for _cls in _mod.CONNECTORS:
        CATALOG[_cls.kind] = _cls

CATEGORY_ORDER = ["Relational databases", "Analytics & warehouses", "NoSQL & key-value", "Search", "Vector databases",
                  "Files & object storage", "Datasets & lakehouse", "Data hubs & catalogs", "Streams & queues", "APIs & SaaS"]


# Cloud services whose tests (tests/test_connectors_cloud.py) have not run against a real account yet.
UNTESTED = {"snowflake", "bigquery", "databricks", "redshift", "salesforce", "google_sheets", "pinecone"}
# Capabilities whose live test has not run yet (Hugging Face: reading is tested, uploading is not).
UNTESTED_CAPABILITIES = {"huggingface": {"upload", "write"}}


def untested_enabled() -> bool:
    return os.environ.get("IDFP_UNTESTED_CONNECTORS", "").strip().lower() in ("1", "true", "yes")


def capability_enabled(kind: str, capability: str) -> bool:
    return untested_enabled() or capability not in UNTESTED_CAPABILITIES.get(kind, set())


def catalog() -> list[dict]:
    show = untested_enabled()
    out = []
    for cls in CATALOG.values():
        if cls.kind in UNTESTED and not show:
            continue
        d = cls.describe()
        if not show and cls.kind in UNTESTED_CAPABILITIES:
            d["capabilities"] = [c for c in d["capabilities"] if c not in UNTESTED_CAPABILITIES[cls.kind]]
        out.append(d)
    order = {c: i for i, c in enumerate(CATEGORY_ORDER)}
    return sorted(out, key=lambda d: (order.get(d["category"], 99), d["label"].lower()))


_POOL: dict[str, Connector] = {}
_POOL_LOCK = threading.Lock()


def build(cfg: dict, storage=None) -> Connector:
    kind = cfg.get("connector")
    cls = CATALOG.get(kind)
    if cls is None:
        raise ConnectorError(f"unknown connector {kind!r}")
    if kind in UNTESTED and not untested_enabled():
        raise ConnectorError(f"the {cls.label} connector is turned off until it has been tested (IDFP_UNTESTED_CONNECTORS=1 turns it on)")
    return cls(cfg, storage)


def connect(cfg: dict, storage=None) -> Connector:
    """Connections are cached per process (one connector per data source and settings)."""
    key = json.dumps({"n": cfg.get("name"), "c": cfg.get("connector"), "s": cfg.get("settings")}, sort_keys=True, default=str)
    with _POOL_LOCK:
        if key not in _POOL:
            _POOL[key] = build(cfg, storage)
        conn = _POOL[key]
    if storage is not None and conn.storage is None:
        conn.storage = storage
    return conn


def close_all() -> None:
    with _POOL_LOCK:
        for c in _POOL.values():
            try:
                c.close()
            except Exception:  # noqa: BLE001
                pass
        _POOL.clear()


# ---------------------------------------------------------------- legacy mongo:// items (mongo_find, v1 flows)

def partition_uri(datasource: str, collection: str, **query: Any) -> str:
    q = {k: (json.dumps(v) if isinstance(v, (dict, list)) else v) for k, v in query.items() if v is not None}
    return f"mongo://{quote(datasource, safe='')}/{quote(collection, safe='')}?{urlencode(q)}"


def parse_partition_uri(uri: str) -> dict:
    rest = uri[len("mongo://"):]
    head, _, query = rest.partition("?")
    ds, _, coll = head.partition("/")
    q = {k: v[0] for k, v in parse_qs(query).items()}
    out: dict[str, Any] = {"datasource": unquote(ds), "collection": unquote(coll)}
    for k in ("skip", "limit"):
        if k in q:
            out[k] = int(q[k])
    for k in ("filter", "sort", "projection"):
        if k in q:
            out[k] = json.loads(q[k])
    return out


def read_uri(uri: str, datasources: dict, storage=None, limit: int | None = None) -> Any:
    """Rows (records partition) or bytes (file) behind a ds:// or mongo:// item URI."""
    if uri.startswith("mongo://"):
        p = parse_partition_uri(uri)
        conn = connect(datasources[p["datasource"]], storage)
        return conn.find(p["collection"], p.get("filter"), p.get("skip", 0), limit or p.get("limit", 0), p.get("sort"), p.get("projection"))
    name, part = parse_part_uri(uri)
    if name not in datasources:
        raise ConnectorError(f"data source {name!r} is not available to this run")
    conn = connect(datasources[name], storage)
    if is_file_part(part):
        return conn.read_bytes(part["path"])
    if limit:
        part = {**part, "limit": limit}
    return conn.read(part)
