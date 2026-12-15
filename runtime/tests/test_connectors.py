"""Connector tests that need no external servers: the catalog, SQLite, DuckDB, files as tables, REST paging,
DataHub (mock GraphQL server), and the generic datasource_* operators running in the operator host."""

from __future__ import annotations

import json
import os
import sqlite3
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from idfp import connectors
from idfp.runtime.host import list_partition, list_partitions, run_batch
from idfp.storage import Storage, make_uri
from conftest import std_op


# ---------------------------------------------------------------- catalog

def test_untested_connectors_are_hidden(monkeypatch, tmp_path):
    monkeypatch.delenv("IDFP_UNTESTED_CONNECTORS", raising=False)
    kinds = {c["kind"]: c for c in connectors.catalog()}
    assert not set(kinds) & connectors.UNTESTED
    assert "upload" not in kinds["huggingface"]["capabilities"] and "write" not in kinds["huggingface"]["capabilities"]
    assert "files" in kinds["huggingface"]["capabilities"]  # reading stays
    with pytest.raises(connectors.ConnectorError, match="turned off"):
        connectors.build({"name": "sf", "connector": "snowflake", "settings": {}})
    hf = connectors.build({"name": "hf", "connector": "huggingface", "settings": {"repo_id": "x/y"}})
    with pytest.raises(connectors.ConnectorError, match="turned off"):
        hf.write_bytes("a.txt", b"x")
    monkeypatch.setenv("IDFP_UNTESTED_CONNECTORS", "1")
    kinds = {c["kind"]: c for c in connectors.catalog()}
    assert connectors.UNTESTED <= set(kinds) and "upload" in kinds["huggingface"]["capabilities"]


def test_catalog_is_consistent(monkeypatch):
    monkeypatch.setenv("IDFP_UNTESTED_CONNECTORS", "1")  # check the hidden ones too
    cat = connectors.catalog()
    assert len(cat) >= 50
    kinds = [c["kind"] for c in cat]
    assert len(kinds) == len(set(kinds))
    for c in cat:
        keys = [f["key"] for f in c["fields"]]
        assert len(keys) == len(set(keys)), c["kind"]
        assert c["label"] and c["description"] and c["capabilities"], c["kind"]
        for f in c["fields"]:
            assert f["type"] in ("text", "number", "password", "textarea", "select", "boolean", "file"), (c["kind"], f)
            if f.get("show_if"):
                assert set(f["show_if"]) <= set(keys), (c["kind"], f["key"])
        if c["url_scheme"]:
            assert c["url_field"] in keys, c["kind"]
        assert set(c["secret_keys"]) <= set(keys)
    by = {c["kind"]: c for c in cat}
    assert "uri" in by["mongodb"]["secret_keys"] and "password" in by["postgresql"]["secret_keys"]
    assert {"datahub", "huggingface", "kafka", "s3", "qdrant"} <= set(by)


# ---------------------------------------------------------------- SQL (SQLite, DuckDB)

def _rows(n, start=0):
    return [{"id": i, "name": f"név-{i}", "amount": i * 1.5, "updated_at": f"2026-11-{1 + i % 28:02d}T00:00:00", "tags": ["a", "b"]}
            for i in range(start, start + n)]


def test_sqlite_write_upsert_partitions_watermark(tmp_path):
    cfg = {"name": "лайт", "connector": "sqlite", "settings": {"path": str(tmp_path / "shop.db")}}
    c = connectors.build(cfg)
    # a test never creates the file (SQLite would, on connect): down until the database exists
    with pytest.raises(connectors.ConnectorError, match="not found"):
        c.test()
    assert not (tmp_path / "shop.db").exists()
    with sqlite3.connect(tmp_path / "shop.db") as db:
        db.execute("CREATE TABLE orders (id INTEGER PRIMARY KEY, name TEXT, amount REAL, updated_at TEXT, tags TEXT)")
    assert c.test()["state"] == "up"
    assert c.write({"target": "orders", "key": ["id"]}, _rows(25)) == 25
    assert c.write({"target": "orders", "key": ["id"]}, _rows(5)) == 5          # upsert: no duplicates
    parts = c.partitions({"target": "orders", "page_size": 10})
    assert len(parts) == 3 and all("pc" in p for p in parts)                      # integer primary key -> ranges
    got = [r for p in parts for r in c.read(p)]
    assert sorted(r["id"] for r in got) == list(range(25))
    assert json.loads(got[0]["tags"]) == ["a", "b"]
    spec = {"target": "orders", "watermark_field": "updated_at", "since": "2026-11-20T00:00:00", "page_size": 100}
    until = c.max_watermark(spec)
    assert until == "2026-11-25T00:00:00"
    newer = [r for p in c.partitions({**spec, "until": until}) for r in c.read(p)]
    assert newer and all(r["updated_at"] > "2026-11-20T00:00:00" for r in newer)
    # a SQL query instead of a table; offset pages
    q = c.partitions({"query": "SELECT id, amount FROM orders WHERE amount > 10", "page_size": 7})
    assert sum(len(c.read(p)) for p in q) == len([i for i in range(25) if i * 1.5 > 10])
    # a missing table is created from the first rows
    assert c.write({"target": "новая", "key": ["id"]}, _rows(3)) == 3
    assert {e["name"] for e in c.browse()} >= {"orders", "новая"}
    assert c.preview({"target": "orders"}, 5)["rows"][0]["id"] == 0
    c.close()


def test_duckdb_reads_parquet(tmp_path):
    pa = pytest.importorskip("pyarrow")
    pq = pytest.importorskip("pyarrow.parquet")
    pytest.importorskip("duckdb_engine")
    pq.write_table(pa.Table.from_pylist(_rows(30)), tmp_path / "o.parquet")
    c = connectors.build({"name": "duck", "connector": "duckdb", "settings": {"path": ":memory:"}})
    q = f"SELECT * FROM read_parquet('{(tmp_path / 'o.parquet').as_posix()}')"
    parts = c.partitions({"query": q, "page_size": 8, "order_by": "id"})
    assert len(parts) == 4 and sum(len(c.read(p)) for p in parts) == 30


# ---------------------------------------------------------------- files as tables

def test_folder_files_and_structured_rows(tmp_path):
    pa = pytest.importorskip("pyarrow")
    pq = pytest.importorskip("pyarrow.parquet")
    root = tmp_path / "share"
    (root / "a" / "b").mkdir(parents=True)
    (root / "a" / "x.csv").write_text("id,name\n1,один\n2,два\n", encoding="utf-8")
    (root / "a" / "b" / "y.jsonl").write_text('{"id": 3}\n{"id": 4}\n', encoding="utf-8")
    pq.write_table(pa.Table.from_pylist(_rows(10)), root / "z.parquet", row_group_size=4)
    (root / "a" / "b" / "scan.pdf").write_bytes(b"%PDF-1.4")
    c = connectors.build({"name": "share", "connector": "folder", "settings": {"path": str(root)}})
    files = c.list_files("", ["**/*"])
    assert sorted(f["path"] for f in files) == ["a/b/scan.pdf", "a/b/y.jsonl", "a/x.csv", "z.parquet"]
    assert c.read_bytes("a/b/scan.pdf") == b"%PDF-1.4"
    parts = c.partitions({"path": ""})
    assert sum(1 for p in parts if p["fmt"] == "parquet") == 3                   # one item per row group
    rows = [r for p in parts for r in c.read(p)]
    assert len(rows) == 2 + 2 + 10 and {"id": "1", "name": "один"} in rows
    n = c.write({"target": "out", "format": "parquet"}, _rows(5))
    assert n == 5 and len(c.list_files("out")) == 1
    c.write({"target": "out", "format": "parquet"}, _rows(5))                    # same rows -> same file name
    assert len(c.list_files("out")) == 1
    with pytest.raises(connectors.ConnectorError):
        c.read_bytes("../outside.txt")


def test_orc_files_are_tables_one_item_per_stripe(tmp_path):
    pa = pytest.importorskip("pyarrow")
    from idfp.records import orc_module

    orc = orc_module()
    root = tmp_path / "share"
    root.mkdir()
    orc.write_table(pa.Table.from_pylist(_rows(10)), root / "t.orc")
    c = connectors.build({"name": "share", "connector": "folder", "settings": {"path": str(root)}})
    parts = c.partitions({"path": ""})
    assert parts and all(p["fmt"] == "orc" for p in parts)
    rows = [r for p in parts for r in c.read(p)]
    assert len(rows) == 10 and rows[0] == _rows(10)[0]
    assert c.read({**parts[0], "c": ["id"], "limit": 3}) == [{"id": r["id"]} for r in _rows(3)]


# ---------------------------------------------------------------- HTTP servers (REST, DataHub)

class _Server:
    def __init__(self, handler):
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self):
        self.httpd.shutdown()


def _json_handler(fn):
    class H(BaseHTTPRequestHandler):
        def _send(self, body, code=200):
            data = json.dumps(body).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):  # noqa: N802
            self._send(*fn("GET", self.path, None, self.headers))

        def do_POST(self):  # noqa: N802
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"null")
            self._send(*fn("POST", self.path, body, self.headers))

        def log_message(self, *a):
            pass
    return H


def test_rest_api_paging_and_auth():
    from urllib.parse import parse_qs, urlparse

    seen = []

    def api(method, path, body, headers):
        u = urlparse(path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        seen.append(headers.get("Authorization"))
        if method == "POST":
            return {"ok": len(body)}, 201
        page = int(q.get("page", 1))
        items = [{"id": (page - 1) * 3 + i} for i in range(3)] if page <= 3 else []
        return {"data": {"items": items}}, 200

    srv = _Server(_json_handler(api))
    try:
        c = connectors.build({"name": "api", "connector": "http", "settings": {
            "base_url": srv.url, "auth": "bearer", "token": "t0k", "records_path": "data.items", "paging": "page", "size_param": "size"}})
        pages = list(c.pages({"target": "/orders", "page_size": 3}))
        assert [len(p) for p in pages] == [3, 3, 3] and pages[2][-1]["id"] == 8
        assert set(seen) == {"Bearer t0k"}
        assert c.write({"target": "/orders"}, [{"a": 1}] * 5) == 5
        assert c.preview({"target": "/orders"}, 2)["rows"] == [{"id": 0}, {"id": 1}]
    finally:
        srv.close()


def test_datahub_catalog_graphql_and_dataset_rows(tmp_path):
    datasets = [{"urn": f"urn:li:dataset:(urn:li:dataPlatform:sqlite,shop.main.orders{i},PROD)", "type": "DATASET", "name": f"orders{i}",
                 "platform": {"name": "sqlite"}, "properties": {"name": f"orders{i}", "description": "Orders", "qualifiedName": f"orders{i}",
                                                                 "customProperties": [{"key": "team", "value": "sales"}]},
                 "tags": {"tags": [{"tag": {"name": "pii"}}]}, "ownership": {"owners": [{"owner": {"username": "ana"}}]},
                 "schemaMetadata": {"fields": [{"fieldPath": "id", "nativeDataType": "INTEGER", "description": None}]}} for i in range(5)]

    def gql(method, path, body, headers):
        assert path == "/api/graphql" and headers.get("Authorization") == "Bearer pat"
        q, v = body["query"], body["variables"]
        if "searchAcrossEntities" in q:
            inp = v["input"]
            hits = datasets[inp["start"]: inp["start"] + inp["count"]]
            return {"data": {"searchAcrossEntities": {"start": inp["start"], "count": len(hits), "total": len(datasets),
                                                      "searchResults": [{"entity": e} for e in hits]}}}, 200
        # a custom query, paged with $start/$count
        hits = datasets[v["start"]: v["start"] + v["count"]]
        return {"data": {"listDatasets": {"datasets": [{"urn": e["urn"]} for e in hits]}}}, 200

    srv = _Server(_json_handler(gql))
    db = tmp_path / "shop.db"
    with sqlite3.connect(db) as conn:
        conn.execute("CREATE TABLE orders3 (id INTEGER PRIMARY KEY, total REAL)")
        conn.executemany("INSERT INTO orders3 VALUES (?, ?)", [(i, i * 2.0) for i in range(12)])
    try:
        sources = {"shop-db": {"name": "shop-db", "connector": "sqlite", "settings": {"path": str(db)}}}
        cfg = {"name": "hub", "connector": "datahub", "settings": {"url": srv.url, "token": "pat", "platform_map": '{"sqlite": "shop-db"}'}}
        c = connectors.build(cfg, Storage({}, datasources={**sources, "hub": cfg}))
        assert c.test()["datasets"] == 5
        # 1) the catalog itself: one row per dataset with schema, owners, tags
        parts = c.partitions({"query": "*", "page_size": 2})
        rows = [r for p in parts for r in c.read(p)]
        assert len(parts) == 3 and len(rows) == 5
        assert rows[0]["owners"] == ["ana"] and rows[0]["tags"] == ["pii"] and rows[0]["fields"][0]["name"] == "id"
        assert rows[0]["custom_properties"] == {"team": "sales"}
        # 2) any GraphQL query: its result becomes rows (paged by $start/$count)
        q = "query($start: Int, $count: Int) { listDatasets(input: {start: $start, count: $count}) { datasets { urn } } }"
        gq = c.partitions({"query": q, "page_size": 2})
        assert len(c.read(gq[0])) == 5
        # 3) a catalogued dataset's real rows, read through the mapped data source
        dparts = c.partitions({"target": datasets[3]["urn"], "page_size": 5})
        assert all("via" in p for p in dparts)
        assert sorted(r["id"] for p in dparts for r in c.read(p)) == list(range(12))
        assert {e["target"] for e in c.browse()} == {d["urn"] for d in datasets}
    finally:
        srv.close()


# ---------------------------------------------------------------- generic operators in the host

@pytest.fixture()
def backends(tmp_path):
    out = {}
    for name in ("cold", "warm"):
        os.makedirs(tmp_path / name)
        out[name] = {"name": name, "kind": "posix", "posix": {"path": str(tmp_path / name)}}
    return out


def _spec(backends, datasources, step_id, op, params, **kw):
    return {"run_id": "r1", "step_id": step_id, "run_root": make_uri("warm", "runs/r1"), "storage": backends, "datasources": datasources,
            "run_params": {}, "step": {"operator": std_op(op), "params": params,
                                       "signature": f"{step_id}-sig", **kw}}


def test_datasource_operators_end_to_end(tmp_path, backends):
    src_db, dst_db = tmp_path / "src.db", tmp_path / "dst.db"
    with sqlite3.connect(src_db) as conn:
        conn.execute("CREATE TABLE orders (id INTEGER PRIMARY KEY, name TEXT, updated_at TEXT)")
        conn.executemany("INSERT INTO orders VALUES (?, ?, ?)", [(i, f"o{i}", f"2026-11-{1 + i:02d}") for i in range(20)])
    share = tmp_path / "share"
    (share / "in" / "sub").mkdir(parents=True)
    (share / "in" / "sub" / "a.txt").write_text("hello")
    ds = {"src": {"name": "src", "connector": "sqlite", "settings": {"path": str(src_db)}},
          "dst": {"name": "dst", "connector": "sqlite", "settings": {"path": str(dst_db)}},
          "share": {"name": "share", "connector": "folder", "settings": {"path": str(share)}}}

    read = _spec(backends, ds, "read", "datasource_read", {"datasource": "src", "target": "orders", "page_size": 6,
                                                            "watermark_field": "updated_at", "_since": "2026-11-05"})
    items = [i for p in list_partitions(read) for i in list_partition(read, p)]
    assert len(items) == 3 and all(i["uri"].startswith("ds://src?p=") for i in items)
    assert {i["meta"]["wm"] for i in items} == {"2026-11-20"}

    write = _spec(backends, ds, "write", "datasource_write", {"datasource": "dst", "target": "orders_copy", "key": ["id"]},
                  shape="sink")
    write["step"]["shape"] = "sink"
    res = run_batch(write, [{"key": i["key"], "uri": i["uri"], "meta": i["meta"]} for i in items])
    assert all(r["status"] == "done" for r in res), res
    with sqlite3.connect(dst_db) as conn:
        assert conn.execute("SELECT COUNT(*), MIN(id) FROM orders_copy").fetchone() == (15, 5)

    files = _spec(backends, ds, "files", "datasource_files", {"datasource": "share", "path": "in"})
    fitems = [i for p in list_partitions(files) for i in list_partition(files, p)]
    assert [i["key"] for i in fitems] == ["sub/a"]
    up = _spec(backends, ds, "up", "datasource_upload", {"datasource": "share", "path": "out"})
    up["step"]["shape"] = "sink"
    res = run_batch(up, [{"key": i["key"], "uri": i["uri"], "meta": i["meta"]} for i in fitems])
    assert res[0]["status"] == "done", res
    assert (share / "out" / "r1" / "sub" / "a.txt").read_text() == "hello"
    st = Storage(backends, datasources=ds)
    assert st.read_text(fitems[0]["uri"]) == "hello" and os.path.exists(st.local_copy(fitems[0]["uri"]))
