"""Data source connectors and the records operators that use them: readable errors, no personal data in errors,
tests that never create files, pages of rows readable as files, empty dedupe keys."""

from __future__ import annotations

import json
import os
import sqlite3

import pytest

from conftest import std_op
from idfp import connectors
from idfp.connectors import ConnectorError
from idfp.records import read_rows, write_rows
from idfp.runtime.host import run_batch
from idfp.storage import Storage, make_uri, uri_ext


def _sqlite(path) -> dict:
    return {"name": "lite", "connector": "sqlite", "settings": {"path": str(path)}}


def test_sqlite_test_needs_a_real_database_file(tmp_path):
    with pytest.raises(ConnectorError, match="not found"):
        connectors.build(_sqlite(tmp_path / "missing.db")).test()
    assert not (tmp_path / "missing.db").exists()
    (tmp_path / "text.db").write_bytes(b"this is no database " * 50)
    with pytest.raises(ConnectorError, match="file is not a database"):
        connectors.build(_sqlite(tmp_path / "text.db")).test()


def test_sql_created_table_holds_long_text_and_errors_hide_rows(tmp_path):
    c = connectors.build(_sqlite(tmp_path / "new.db"))
    long = "x" * 5000
    assert c.write({"target": "people", "key": ["id"]}, [{"id": "a", "note": "short", "email": "someone@example.org"}]) == 1
    assert c.write({"target": "people", "key": ["id"]}, [{"id": "b", "note": long, "email": None}]) == 1   # longer than the first rows
    types = {col["name"]: str(col["type"]) for col in __import__("sqlalchemy").inspect(c.engine).get_columns("people")}
    assert types["note"] == "TEXT" and types["id"].startswith("VARCHAR")
    # a plain insert of an existing key fails: the message says why, without the rows' values
    with pytest.raises(ConnectorError) as e:
        c.write({"target": "people", "mode": "insert"}, [{"id": "a", "note": "again", "email": "private@example.org"}])
    assert "UNIQUE" in str(e.value) and "private@example.org" not in str(e.value) and "again" not in str(e.value)
    c.close()


def test_sql_table_creation_error_is_reported(tmp_path):
    path = tmp_path / "ro.db"
    with sqlite3.connect(path) as db:
        db.execute("CREATE TABLE t (a)")
    os.chmod(path, 0o444)
    try:
        c = connectors.build(_sqlite(path))
        with pytest.raises(ConnectorError, match="could not create table 'copy'.*readonly"):
            c.write({"target": "copy"}, [{"a": 1}])
        c.close()
    finally:
        os.chmod(path, 0o644)


def test_duckdb_read_only_write_says_so(tmp_path):
    c = connectors.build({"name": "duck", "connector": "duckdb", "settings": {"path": str(tmp_path / "w.duckdb")}})
    with pytest.raises(ConnectorError, match="read-only"):
        c.write({"target": "t"}, [{"a": 1}])


@pytest.mark.parametrize("url,msg", [
    ("postgres://user@:abc/shop", "invalid port 'abc'"),
    ("mysql://user:secret@db:5432/shop", "starts with postgresql://"),
    ("db.example.com:5432", "starts with postgresql://"),
])
def test_connection_string_errors_are_readable(url, msg):
    c = connectors.build({"name": "pg", "connector": "postgresql", "settings": {"_mode": "url", "url": url}})
    with pytest.raises(ConnectorError, match=msg) as e:
        c.url()
    assert "secret" not in str(e.value)


def test_every_connector_has_used_by_option():
    for d in connectors.catalog():
        f = [x for x in d["fields"] if x["key"] == "used_by"]
        assert len(f) == 1 and f[0]["default"] == "everyone", d["kind"]


def test_rows_page_reads_as_json_lines_file(tmp_path):
    path = tmp_path / "shop.db"
    with sqlite3.connect(path) as db:
        db.execute("CREATE TABLE orders (id INTEGER PRIMARY KEY, name TEXT)")
        db.executemany("INSERT INTO orders VALUES (?, ?)", [(i, f"n{i}") for i in range(5)])
    cfg = _sqlite(path)
    part = connectors.build(cfg).partitions({"target": "orders", "page_size": 10})[0]
    uri = connectors.part_uri("lite", part)
    st = Storage({}, datasources={"lite": cfg})
    assert uri_ext(uri) == ".jsonl"
    lines = st.read_text(uri).splitlines()
    assert [json.loads(x)["name"] for x in lines] == [f"n{i}" for i in range(5)]
    with st.open(uri, "rb") as fh:
        assert fh.read().count(b"\n") == 5


@pytest.fixture()
def backends(tmp_path):
    os.makedirs(tmp_path / "warm")
    return {"warm": {"name": "warm", "kind": "posix", "posix": {"path": str(tmp_path / "warm")}}}


class _Api:
    def __init__(self, members):
        self.members_ = members

    def members(self, run_id, step_id, group, after=None, limit=500):
        return [m for m in self.members_ if after is None or m["key"] > after][:limit]

    def package_bytes(self, sha):
        raise AssertionError("packages are cached in tests")


def _run(backends, op, params, members, **step):
    st = Storage(backends)
    spec = {"run_id": "r1", "step_id": op, "run_root": make_uri("warm", "runs/r1"), "storage": backends, "datasources": {},
            "run_params": {}, "step": {"operator": std_op(op), "params": params, "signature": f"{op}-{json.dumps(params, sort_keys=True)}", **step}}
    out = run_batch(spec, [{"key": "all", "uri": None, "meta": {"count": len(members)}}], storage=st, api=_Api(members))[0]
    return st, out


def test_dedupe_keeps_rows_without_key(backends):
    st = Storage(backends)
    uri = make_uri("warm", "runs/r1/read/p0.jsonl")
    rows = [{"id": 1, "email": "a@x.io"}, {"id": 2, "email": "a@x.io"}, {"id": 3, "email": ""}, {"id": 4}, {"id": 5, "email": None}]
    st.write_atomic(uri, write_rows(rows, "jsonl"))
    members = [{"key": "p0", "uri": uri, "meta": {}, "fields": {"rows": 5}}]
    agg = {"shape": "aggregate", "inputs": ["read"]}
    st, out = _run(backends, "dedupe_records", {"by": ["email"]}, members, **agg)
    assert out["status"] == "done", out.get("error")
    assert [r["id"] for r in read_rows(st.read_bytes(out["output_uri"]))] == [1, 3, 4, 5]
    st, out = _run(backends, "dedupe_records", {"by": ["email"], "keep_empty": False}, members, **agg)
    assert [r["id"] for r in read_rows(st.read_bytes(out["output_uri"]))] == [1, 3, 4]  # "" and a missing value differ


def test_derive_fields_and_validate_messages(backends):
    st = Storage(backends)
    uri = make_uri("warm", "runs/r1/in/t.jsonl")
    st.write_atomic(uri, write_rows([{"value": "abc", "amount": -2}], "jsonl"))
    spec = {"run_id": "r1", "step_id": "d", "run_root": make_uri("warm", "runs/r1"), "storage": backends, "datasources": {}, "run_params": {},
            "step": {"operator": std_op("derive_fields"), "params": {"fields": {"x": "{value.product_id}"}}, "signature": "d1"}}
    res = run_batch(spec, [{"key": "t", "uri": uri, "meta": {}}], storage=st)[0]
    assert res["status"] == "failed" and "dots are not allowed" in res["error"] and "AttributeError" not in res["error"]
    spec = {**spec, "step_id": "v", "step": {"operator": std_op("validate_records"), "params": {"ranges": {"amount": [0, None]}, "on_invalid": "mark"}, "signature": "v1"}}
    res = run_batch(spec, [{"key": "t", "uri": uri, "meta": {}}], storage=st)[0]
    assert res["status"] == "done", res.get("error")
    assert read_rows(st.read_bytes(res["output_uri"]))[0]["_errors"] == ["amount: -2 is below the minimum 0"]


def test_only_path_partitions_are_files():
    assert connectors.is_file_part({"path": "docs/a.pdf"})
    assert not connectors.is_file_part({"gql": "{ orders { id } }", "vars": {}, "path": "data.orders"})  # GraphQL rows
    assert not connectors.is_file_part({"file": "x.parquet", "path": "x.parquet", "rg": 0})
    assert uri_ext(connectors.part_uri("api", {"gql": "q", "path": "data.items"})) == ".jsonl"
