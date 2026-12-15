"""The data source scan (idfp/scan.py): structure only, system objects skipped, patterns, folders and their samples."""

from __future__ import annotations

import os
import sqlite3

import pyarrow as pa
import pyarrow.parquet as pq

from idfp.scan import csv_columns, guess_fields, jsonl_columns, matches, run, wanted


def test_patterns_match_full_name_or_last_part():
    assert matches("public.orders", ["public.*"], "orders")
    assert matches("public.tmp_x", ["TMP_*"], "tmp_x")
    assert not matches("sales.orders", ["public.*"], "orders")
    assert matches("raw/2024/logs", ["logs"])
    assert wanted("a/b", [], ["b"]) is False
    assert wanted("a/b", ["a/*"], []) is True
    assert wanted("a", ["a/*"], []) is False


def test_sql_tables_views_keys_and_exclude(tmp_path):
    db = str(tmp_path / "shop.db")
    c = sqlite3.connect(db)
    c.execute("create table customers (id integer primary key, email text not null)")
    c.execute("create table orders (id integer primary key, customer_id integer references customers(id), amount real)")
    c.execute("create table tmp_load (a int)")
    c.execute("create view v_orders as select * from orders")
    c.execute("insert into customers values (1, 'someone@example.org')")
    c.commit()
    c.close()
    r = run({"datasource": {"name": "t", "connector": "sqlite", "settings": {"path": db}}, "exclude": ["tmp_*"]})
    assert not r.get("error"), r
    by = {i["path"]: i for i in r["items"]}
    assert set(by) == {"customers", "orders", "v_orders"}
    assert by["v_orders"]["object"] == "view"
    orders = {c["name"]: c for c in by["orders"]["columns"]}
    assert orders["id"].get("pk") is True
    assert orders["customer_id"]["fk"].endswith("customers.id")
    assert by["customers"]["aliases"] == ["main.customers"]
    assert "someone@example.org" not in str(r), "a scan never reads row values"


def test_folders_counts_partitions_hidden_and_samples(tmp_path):
    root = tmp_path / "f"
    (root / "sales" / "date=2024-01-01").mkdir(parents=True)
    (root / "sales" / "date=2024-01-02").mkdir(parents=True)
    (root / "logs").mkdir()
    (root / ".hidden").mkdir()
    (root / "runs" / "r1").mkdir(parents=True)
    (root / "empty").mkdir()
    (root / "sales" / "date=2024-01-01" / "a.csv").write_text("id,amount,day\n1,2.5,2024-01-01\n2,3,2024-01-01\n")
    (root / "sales" / "date=2024-01-02" / "b.csv").write_text("id,amount,day\n3,1,2024-01-02\n")
    (root / "logs" / "x.jsonl").write_text('{"a": 1, "b": {"c": "x"}}\n{"a": 2}\n')
    (root / ".hidden" / "h.csv").write_text("a\n1\n")
    (root / "runs" / "r1" / "o.csv").write_text("a\n1\n")
    (root / "pq").mkdir()
    pq.write_table(pa.table({"k": [1, 2], "v": ["a", "b"]}), str(root / "pq" / "p.parquet"))
    r = run({"datasource": {"name": "f", "connector": "folder", "settings": {"path": str(root).replace(os.sep, "/")}}, "skip": ["runs"]})
    assert not r.get("error"), r
    by = {i["path"]: i for i in r["items"]}
    assert set(by) == {"sales", "logs", "pq"}, "partitions roll up into their folder; hidden, skipped and empty folders are no found folders"
    assert by["sales"]["files"]["count"] == 2
    assert [c["name"] for c in by["sales"]["columns"]] == ["id", "amount", "day"]
    assert {c["name"]: c["type"] for c in by["sales"]["columns"]}["day"] == "date"
    assert {c["name"]: c["share"] for c in by["logs"]["columns"]}["b.c"] == 0.5
    assert by["pq"]["columns"][0] == {"name": "k", "type": "int64", "nullable": True}
    assert "empty" in r["folders"], "an empty folder is seen (a dataset on it is not gone)"


def test_type_guessing():
    assert guess_fields([{"a": 1}, {"a": 1.5, "b": None}], 10) == [{"name": "a", "type": "number", "share": 1.0}, {"name": "b", "type": "null", "share": 0.5}]
    assert csv_columns(b"x;y\n1;true\n", ";", 10, 10) == [{"name": "x", "type": "integer"}, {"name": "y", "type": "boolean"}]
    assert jsonl_columns(b'{"a": "x"}\n{"a": "y", "b"', 10, 10) == [{"name": "a", "type": "string", "share": 1.0}]


def test_unsupported_and_unreachable():
    assert run({"datasource": {"name": "q", "connector": "redis", "settings": {"host": "127.0.0.1"}}}).get("unsupported")
    r = run({"datasource": {"name": "x", "connector": "sqlite", "settings": {"path": "/no/such/file.db"}}})
    assert r["error"]


# ---------------------------------------------------------------------------------------------------------------
# Regressions found scanning every engine (each SQL engine, wide-column, graph, lakehouse and vector databases)

def test_views_listed_among_tables_once(tmp_path, monkeypatch):
    """CockroachDB's dialect lists views among the tables too: one found object, a view."""
    from sqlalchemy.engine.reflection import Inspector

    db = str(tmp_path / "v.db")
    c = sqlite3.connect(db)
    c.execute("create table orders (id integer primary key)")
    c.execute("create view v_orders as select id from orders")
    c.commit()
    c.close()
    plain = Inspector.get_table_names
    monkeypatch.setattr(Inspector, "get_table_names", lambda self, schema=None, **kw: plain(self, schema, **kw) + ["v_orders"])
    r = run({"datasource": {"name": "t", "connector": "sqlite", "settings": {"path": db}}})
    assert [(i["path"], i["object"]) for i in r["items"]] == [("orders", "table"), ("v_orders", "view")]


def test_duckdb_schemas_keys_and_comments(tmp_path):
    """duckdb_engine lists system.main / temp.main and fails reading keys (REGCLASS): the file's own schemas only,
    keys from duckdb_constraints(), comments and estimated rows."""
    import duckdb

    db = str(tmp_path / "shop.duckdb")
    c = duckdb.connect(db)
    c.execute("create table customers (id integer primary key, email varchar not null)")
    c.execute("create table orders (id integer primary key, customer_id integer references customers(id))")
    c.execute("create schema sales")
    c.execute("create table sales.items (sku varchar primary key)")
    c.execute("create view v_orders as select id from orders")
    c.execute("comment on table customers is 'People who buy'")
    c.execute("comment on column customers.email is 'Contact address'")
    c.execute("insert into customers values (1, 'a'), (2, 'b')")
    c.close()
    r = run({"datasource": {"name": "d", "connector": "duckdb", "settings": {"path": db}}})
    assert not r.get("error"), r
    by = {i["path"]: i for i in r["items"]}
    assert set(by) == {"customers", "orders", "v_orders", "sales.items"}, "no system / temp schema objects"
    cols = {x["name"]: x for x in by["orders"]["columns"]}
    assert cols["id"].get("pk") and cols["customer_id"]["fk"].endswith("customers.id")
    assert by["sales.items"]["columns"][0].get("pk") is True
    assert by["customers"]["comment"] == "People who buy"
    assert {x["name"]: x.get("comment") for x in by["customers"]["columns"]}["email"] == "Contact address"
    assert by["customers"]["rows"] == 2


def test_delta_tables_below_the_base(tmp_path):
    import deltalake as dl

    base = tmp_path / "lake"
    sch = pa.schema([pa.field("id", pa.int64(), nullable=False, metadata={"comment": "Order number"}), pa.field("status", pa.string())])
    dl.write_deltalake(str(base / "orders"), pa.table({"id": [1, 2, 3], "status": ["paid", "open", "paid"]}, schema=sch),
                       partition_by=["status"], description="Orders placed")
    dl.write_deltalake(str(base / "sales" / "items"), pa.table({"sku": ["a", "b"]}))
    dl.write_deltalake(str(base / "tmp_load"), pa.table({"a": [1]}))
    (base / "notes").mkdir()
    (base / "notes" / "a.csv").write_text("a\n1\n")
    r = run({"datasource": {"name": "dl", "connector": "delta", "settings": {"base_uri": base.as_posix()}}, "exclude": ["tmp_*"]})
    assert not r.get("error"), r
    by = {i["path"]: i for i in r["items"]}
    assert set(by) == {"orders", "sales/items"}, "folders without a _delta_log are no tables"
    o = by["orders"]
    assert (o["rows"], o["comment"]) == (3, "Orders placed") and o["bytes"] > 0
    cols = {c["name"]: c for c in o["columns"]}
    assert cols["id"] == {"name": "id", "type": "long", "nullable": False, "comment": "Order number"}
    assert cols["status"].get("partition") is True
    assert by["sales/items"]["rows"] == 2


def test_iceberg_namespaces_keys_and_docs(tmp_path):
    from pyiceberg.partitioning import PartitionField, PartitionSpec
    from pyiceberg.schema import Schema
    from pyiceberg.transforms import IdentityTransform
    from pyiceberg.types import LongType, NestedField, StringType

    from idfp import connectors

    (tmp_path / "wh").mkdir()
    cfg = {"name": "ice", "connector": "iceberg", "settings": {"catalog_type": "sql", "uri": f"sqlite:///{tmp_path.as_posix()}/cat.db",
                                                               "warehouse": (tmp_path / "wh").as_posix()}}
    cat = connectors.build(cfg).catalog()
    cat.create_namespace("shop")
    sc = Schema(NestedField(1, "id", LongType(), required=True, doc="Order number"), NestedField(2, "status", StringType()), identifier_field_ids=[1])
    t = cat.create_table("shop.orders", schema=sc, properties={"comment": "Orders placed"},
                         partition_spec=PartitionSpec(PartitionField(source_id=2, field_id=1000, transform=IdentityTransform(), name="status")))
    t.append(pa.table({"id": [1, 2], "status": ["paid", "open"]}, schema=sc.as_arrow()))
    cat.create_namespace("shop.sales")
    cat.create_table("shop.sales.items", schema=Schema(NestedField(1, "sku", StringType())))
    cat.create_table("shop.tmp_load", schema=Schema(NestedField(1, "a", LongType())))
    r = run({"datasource": cfg, "exclude": ["tmp_*"]})
    assert not r.get("error"), r
    by = {i["path"]: i for i in r["items"]}
    assert set(by) == {"shop.orders", "shop.sales.items"}
    o = by["shop.orders"]
    assert (o["schema"], o["name"], o["rows"], o["comment"]) == ("shop", "orders", 2, "Orders placed")
    cols = {c["name"]: c for c in o["columns"]}
    assert cols["id"] == {"name": "id", "type": "long", "nullable": False, "pk": True, "comment": "Order number"}
    assert cols["status"].get("partition") is True


def test_vector_collection_columns_from_payload_sample():
    """Qdrant: the point id, the vector (size, distance) and the payload fields of a sample; a payload field named id
    (the connector keeps the row's own id there) is the id column, not a second one."""
    from idfp.scan import Budget, scan_qdrant

    class FakeQdrant:
        def call(self, method, path, **kw):
            if path == "/collections":
                return {"collections": [{"name": "products"}, {"name": "tmp_x"}]}
            if path == "/collections/products":
                return {"points_count": 2, "config": {"params": {"vectors": {"size": 3, "distance": "Cosine"}}},
                        "payload_schema": {"category": {"data_type": "keyword"}, "brand": {"data_type": "keyword"}}}
            if path.endswith("/points/scroll"):
                assert kw["json"]["with_vector"] is False, "a scan never reads the vectors"
                return {"points": [{"id": 1, "payload": {"id": 1, "category": "tools", "price": 1.5}}, {"id": 2, "payload": {"id": 2, "category": "parts"}}]}
            raise AssertionError(path)

    r = scan_qdrant(FakeQdrant(), [], ["tmp_*"], Budget({}))
    (it,) = r["items"]
    assert (it["path"], it["object"], it["rows"]) == ("products", "collection", 2)
    cols = {c["name"]: c for c in it["columns"]}
    assert [c["name"] for c in it["columns"]] == ["id", "vector", "category", "price", "brand"]
    assert cols["id"]["pk"] and cols["vector"]["type"] == "vector(3) Cosine"
    assert cols["category"]["indexed"] and cols["price"]["share"] == 0.5 and cols["brand"]["share"] == 0


# ---------------------------------------------------------------------------------------------------------------
# Live: each engine's test container (docker compose --profile connectors / c-db / c-misc / c-milvus up -d t-...).
# Skipped when the container is not up. Each creates a small schema, scans it and removes it.

import socket  # noqa: E402
import time  # noqa: E402
import uuid  # noqa: E402

import pytest  # noqa: E402


def _up(port: int) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=1):
            return True
    except OSError:
        return False


def need(port):
    return pytest.mark.skipif(not _up(port), reason=f"no server on localhost:{port}")


def _retry(fn, tries=60, wait=2.0):
    for i in range(tries):
        try:
            return fn()
        except Exception:  # noqa: BLE001 - servers still starting
            if i == tries - 1:
                raise
            time.sleep(wait)


def _sql_schema(url, ddl, drop):
    import sqlalchemy as sa

    eng = sa.create_engine(url, isolation_level="AUTOCOMMIT")

    def go(stmts, ignore):
        with eng.connect() as c:
            for s in stmts:
                try:
                    c.execute(sa.text(s))
                except Exception:  # noqa: BLE001
                    if not ignore:
                        raise
    _retry(lambda: go(drop, True), tries=40)
    go(ddl, False)
    return lambda: (go(drop, True), eng.dispose())


def _by(r):
    assert not r.get("error"), r
    return {i["path"]: i for i in r["items"]}


@need(27432)
def test_live_postgres_keys_comments_rows():
    s = f"scan_{uuid.uuid4().hex[:6]}"
    done = _sql_schema("postgresql+psycopg://idfp:idfp-pg@localhost:27432/shop", [
        f"CREATE SCHEMA {s}", f"CREATE TABLE {s}.customers (id int PRIMARY KEY, email text NOT NULL)",
        f"CREATE TABLE {s}.orders (id int PRIMARY KEY, customer_id int REFERENCES {s}.customers(id))",
        f"CREATE VIEW {s}.v_orders AS SELECT id FROM {s}.orders", f"COMMENT ON TABLE {s}.customers IS 'People who buy'",
        f"COMMENT ON COLUMN {s}.customers.email IS 'Contact address'", f"INSERT INTO {s}.customers VALUES (1, 'a'), (2, 'b')", f"ANALYZE {s}.customers"],
        [f"DROP SCHEMA IF EXISTS {s} CASCADE"])
    try:
        by = _by(run({"datasource": {"name": "pg", "connector": "postgresql", "settings": {"url": "postgres://idfp:idfp-pg@localhost:27432/shop"}},
                      "include": [f"{s}.*"]}))
        assert set(by) == {f"{s}.customers", f"{s}.orders", f"{s}.v_orders"}
        c = by[f"{s}.customers"]
        assert (c["comment"], c["rows"]) == ("People who buy", 2) and c["bytes"] > 0
        assert {x["name"]: x for x in c["columns"]}["email"] == {"name": "email", "type": "TEXT", "nullable": False, "comment": "Contact address"}
        assert {x["name"]: x for x in by[f"{s}.orders"]["columns"]}["customer_id"]["fk"] == f"{s}.customers.id"
    finally:
        done()


@need(27257)
def test_live_cockroach_views_once_and_comments():
    t = f"scan_{uuid.uuid4().hex[:6]}"
    done = _sql_schema("cockroachdb+psycopg://root@localhost:27257/defaultdb?sslmode=disable", [
        f"CREATE TABLE {t} (id INT PRIMARY KEY, name STRING NOT NULL)", f"CREATE VIEW v_{t} AS SELECT id FROM {t}",
        f"COMMENT ON TABLE {t} IS 'People who buy'", f"COMMENT ON COLUMN {t}.name IS 'Shown name'"],
        [f"DROP VIEW IF EXISTS v_{t}", f"DROP TABLE IF EXISTS {t}"])
    try:
        by = _by(run({"datasource": {"name": "c", "connector": "cockroachdb", "settings": {"url": "cockroachdb://root@localhost:27257/defaultdb?sslmode=disable"}},
                      "include": [f"*{t}"]}))
        assert {p: i["object"] for p, i in by.items()} == {t: "table", f"v_{t}": "view"}
        assert by[t]["comment"] == "People who buy" and by[t]["columns"][1]["comment"] == "Shown name"
        assert by[t]["rows"] is not None, "CockroachDB's estimated row count (SHOW TABLES)"
        assert not any(i["schema"] in ("crdb_internal", "pg_extension", "information_schema", "pg_catalog") for i in by.values())
    finally:
        done()


@need(27433)
def test_live_mssql_comments_and_size():
    t = f"scan_{uuid.uuid4().hex[:6]}"
    done = _sql_schema("mssql+pymssql://sa:Idfp-Test-2026!@localhost:27433/master", [
        f"CREATE TABLE dbo.{t} (id INT NOT NULL PRIMARY KEY, email NVARCHAR(100) NOT NULL)", f"INSERT INTO dbo.{t} VALUES (1, 'a'), (2, 'b')",
        f"EXEC sp_addextendedproperty 'MS_Description', 'People who buy', 'SCHEMA', 'dbo', 'TABLE', '{t}'",
        f"EXEC sp_addextendedproperty 'MS_Description', 'Contact address', 'SCHEMA', 'dbo', 'TABLE', '{t}', 'COLUMN', 'email'"],
        [f"DROP TABLE IF EXISTS dbo.{t}"])
    try:
        by = _by(run({"datasource": {"name": "ms", "connector": "mssql", "settings": {"host": "localhost", "port": 27433, "username": "sa",
                                                                                     "password": "Idfp-Test-2026!", "database": "master", "_mode": "fields"}},
                      "include": [t]}))
        i = by[t]
        assert (i["rows"], i["comment"]) == (2, "People who buy") and i["bytes"] > 0
        assert i["columns"][1]["comment"] == "Contact address" and i["columns"][0]["pk"]
    finally:
        done()


@need(27123)
def test_live_clickhouse_nullable_and_comments():
    import clickhouse_connect

    t = f"scan_{uuid.uuid4().hex[:6]}"
    cl = _retry(lambda: clickhouse_connect.get_client(host="localhost", port=27123, username="idfp", password="idfp-ch", database="shop"))
    cl.command(f"CREATE TABLE {t} (id UInt32 COMMENT 'Order number', status LowCardinality(Nullable(String))) ENGINE = MergeTree ORDER BY id "
               "COMMENT 'Orders placed'")
    try:
        by = _by(run({"datasource": {"name": "ch", "connector": "clickhouse", "settings": {"host": "localhost", "port": 27123, "database": "shop",
                                                                                           "username": "idfp", "password": "idfp-ch"}}, "include": [t]}))
        cols = {c["name"]: c for c in by[t]["columns"]}
        assert by[t]["comment"] == "Orders placed" and cols["id"] == {"name": "id", "type": "UInt32", "nullable": False, "pk": True, "comment": "Order number"}
        assert cols["status"]["nullable"] is True
    finally:
        cl.command(f"DROP TABLE IF EXISTS {t}")
        cl.close()


@need(27042)
def test_live_cassandra_keys_and_comment():
    from cassandra.cluster import Cluster

    from idfp.connectors.nosql import cassandra_connection_class

    ks = f"scan_{uuid.uuid4().hex[:6]}"
    def connect():
        cl = Cluster(["127.0.0.1"], port=27042, connection_class=cassandra_connection_class())
        return cl, cl.connect()
    cl, s = _retry(connect, tries=90)   # a cluster whose first connect failed is shut down: a new one each try
    s.execute(f"CREATE KEYSPACE {ks} WITH replication = {{'class': 'SimpleStrategy', 'replication_factor': 1}}")
    try:
        s.execute(f"CREATE TABLE {ks}.orders (customer_id int, day date, id int, amount decimal, PRIMARY KEY ((customer_id), day, id)) "
                  "WITH comment = 'Orders placed'")
        s.execute(f"CREATE TABLE {ks}.tmp_load (a int PRIMARY KEY)")
        by = _by(run({"datasource": {"name": "cas", "connector": "cassandra", "settings": {"contact_points": "127.0.0.1", "port": 27042, "keyspace": ks,
                                                                                          "consistency": "ONE"}}, "exclude": ["tmp_*"]}))
        assert set(by) == {"orders"} and by["orders"]["schema"] == ks and by["orders"]["comment"] == "Orders placed"
        cols = {c["name"]: c for c in by["orders"]["columns"]}
        assert (cols["customer_id"]["key"], cols["day"]["key"], cols["amount"]["nullable"]) == ("partition", "clustering", True)
    finally:
        s.execute(f"DROP KEYSPACE IF EXISTS {ks}")
        cl.shutdown()


@need(27800)
def test_live_dynamodb_keys_indexes_and_sampled_attributes():
    import boto3

    c = boto3.client("dynamodb", region_name="us-east-1", endpoint_url="http://localhost:27800", aws_access_key_id="local", aws_secret_access_key="local")
    t = f"scan_{uuid.uuid4().hex[:6]}"
    _retry(lambda: c.create_table(TableName=t, BillingMode="PAY_PER_REQUEST",
                                  KeySchema=[{"AttributeName": "customer_id", "KeyType": "HASH"}, {"AttributeName": "order_id", "KeyType": "RANGE"}],
                                  AttributeDefinitions=[{"AttributeName": "customer_id", "AttributeType": "N"}, {"AttributeName": "order_id", "AttributeType": "S"}]))
    try:
        for i in range(2):
            c.put_item(TableName=t, Item={"customer_id": {"N": str(i)}, "order_id": {"S": f"o{i}"}, "amount": {"N": "10.5"},
                                          **({"meta": {"M": {"channel": {"S": "web"}}}} if i else {})})
        by = _by(run({"datasource": {"name": "d", "connector": "dynamodb", "settings": {"region": "us-east-1", "endpoint_url": "http://localhost:27800",
                                                                                       "access_key": "local", "secret_key": "local"}}, "include": [t]}))
        cols = {x["name"]: x for x in by[t]["columns"]}
        assert [x["name"] for x in by[t]["columns"]][:2] == ["customer_id", "order_id"]
        assert cols["customer_id"]["type"] == "number" and cols["order_id"]["key"] == "sort"
        assert cols["amount"]["type"] == "number" and cols["meta.channel"]["share"] == 0.5 and by[t]["rows"] == 2
    finally:
        c.delete_table(TableName=t)


@need(27687)
def test_live_neo4j_labels_and_relationships():
    import neo4j

    tag = uuid.uuid4().hex[:6]
    lbl, rel = f"ScanCustomer{tag}", f"SCAN_PLACED_{tag}"
    d = neo4j.GraphDatabase.driver("neo4j://localhost:27687", auth=("neo4j", "idfp-neo4j"))
    q = lambda c: d.execute_query(c)  # noqa: E731
    _retry(lambda: q("RETURN 1"), tries=60)
    q(f"CREATE CONSTRAINT c_{tag} FOR (x:{lbl}) REQUIRE x.id IS UNIQUE")
    q(f"UNWIND range(1, 3) AS i CREATE (:{lbl} {{id: i, since: date('2026-01-01')}})")
    q(f"MATCH (c:{lbl} {{id: 1}}) CREATE (c)-[:{rel} {{channel: 'web'}}]->(:{lbl} {{id: 9}})")
    try:
        by = _by(run({"datasource": {"name": "n", "connector": "neo4j", "settings": {"url": "neo4j://localhost:27687", "username": "neo4j",
                                                                                    "password": "idfp-neo4j"}}, "include": [f"*{tag}*"]}))
        assert {p: i["object"] for p, i in by.items()} == {lbl: "node", f"[:{rel}]": "relationship"}
        assert by[lbl]["rows"] == 4 and {c["name"]: c for c in by[lbl]["columns"]}["id"]["unique"] is True
        assert [c["name"] for c in by[f"[:{rel}]"]["columns"]] == ["channel"]
    finally:
        q(f"MATCH (x:{lbl}) DETACH DELETE x")
        q(f"DROP CONSTRAINT c_{tag} IF EXISTS")
        d.close()


def _vec_rows(n=3):
    return [{"id": i, "vector": [float(i) + 1.0, 1.0, 0.5], "name": f"item {i}", "price": i * 1.5} for i in range(n)]


def _vec_scan(cfg, target, write_target=None):
    from idfp import connectors

    c = connectors.build(cfg)
    _retry(c.test, tries=60)
    c.write({"target": write_target or target, "key": ["id"]}, _vec_rows())
    c.close()
    return _by(run({"datasource": cfg, "include": [target]}))[target]


@need(27333)
def test_live_qdrant_collection():
    import httpx

    t = f"scan_{uuid.uuid4().hex[:6]}"
    try:
        it = _vec_scan({"name": "q", "connector": "qdrant", "settings": {"url": "http://localhost:27333"}}, t)
        assert it["rows"] == 3 and [c["name"] for c in it["columns"]] == ["id", "vector", "name", "price"]
        assert it["columns"][1]["type"] == "vector(3) Cosine"
    finally:
        httpx.delete(f"http://localhost:27333/collections/{t}")


@need(27801)
def test_live_chroma_collection():
    import chromadb

    t = f"scan_{uuid.uuid4().hex[:6]}"
    try:
        it = _vec_scan({"name": "c", "connector": "chroma", "settings": {"host": "localhost", "port": 27801}}, t)
        assert it["rows"] == 3 and [c["name"] for c in it["columns"]] == ["id", "vector", "document", "name", "price"]
        assert it["columns"][1]["type"].startswith("vector(3)")
    finally:
        chromadb.HttpClient(host="localhost", port=27801).delete_collection(t)


@need(27880)
def test_live_weaviate_collection():
    import weaviate

    t = f"Scan{uuid.uuid4().hex[:6]}"
    try:
        it = _vec_scan({"name": "w", "connector": "weaviate", "settings": {"http_host": "localhost", "http_port": 27880, "grpc_port": 27051}}, t)
        assert it["rows"] == 3 and it["columns"][1] == {"name": "vector", "type": "vector(3)", "nullable": False, "vector": True}
        names = [c["name"] for c in it["columns"]]
        assert names.count("id") == 1 and {"name", "price"} <= set(names), "the row's own id (stored as source_id) is the id column"
        assert not any("auto-schema" in str(c.get("comment")) for c in it["columns"])
    finally:
        with weaviate.connect_to_custom(http_host="localhost", http_port=27880, http_secure=False, grpc_host="localhost", grpc_port=27051,
                                        grpc_secure=False) as c:
            c.collections.delete(t)


@need(27530)
def test_live_milvus_collection():
    from pymilvus import DataType, MilvusClient

    t = f"scan_{uuid.uuid4().hex[:6]}"
    c = _retry(lambda: MilvusClient(uri="http://localhost:27530"), tries=90)
    sc = MilvusClient.create_schema(auto_id=False, enable_dynamic_field=True, description="Things the shop sells")
    sc.add_field("id", DataType.INT64, is_primary=True, description="Product number")
    sc.add_field("vector", DataType.FLOAT_VECTOR, dim=3)
    ip = c.prepare_index_params()
    ip.add_index(field_name="vector", index_type="AUTOINDEX", metric_type="COSINE")
    c.create_collection(t, schema=sc, index_params=ip)
    try:
        c.insert(t, [{"id": r["id"], "vector": r["vector"], "name": r["name"]} for r in _vec_rows()])
        c.flush(t)
        it = _by(run({"datasource": {"name": "m", "connector": "milvus", "settings": {"uri": "http://localhost:27530"}}, "include": [t]}))[t]
        assert (it["rows"], it["comment"]) == (3, "Things the shop sells")
        assert it["columns"] == [{"name": "id", "type": "int64", "nullable": False, "pk": True, "comment": "Product number"},
                                 {"name": "vector", "type": "float_vector(3) COSINE", "nullable": False, "vector": True},
                                 {"name": "$meta", "type": "json (dynamic fields)", "nullable": True}]
    finally:
        c.drop_collection(t)
        c.close()


def test_files_at_the_top_of_a_file_data_source_are_a_found_folder(tmp_path):
    root = tmp_path / "top"
    (root / "sub").mkdir(parents=True)
    (root / "a.csv").write_text("id,name\n1,x\n")
    (root / "sub" / "b.csv").write_text("id,name\n2,y\n")
    r = run({"datasource": {"name": "top", "connector": "folder", "settings": {"path": str(root).replace(os.sep, "/")}}})
    assert not r.get("error"), r
    by = {i["path"]: i for i in r["items"]}
    assert set(by) == {"", "sub"}, "the top folder holds files of its own: it is found too, with everything below it"
    assert by[""]["name"] == "/" and by[""]["files"]["count"] == 2
    assert [c["name"] for c in by[""]["columns"]] == ["id", "name"]
    assert "" in r["folders"]


def test_a_top_folder_without_files_of_its_own_is_not_found(tmp_path):
    root = tmp_path / "top"
    (root / "sub").mkdir(parents=True)
    (root / "sub" / "b.csv").write_text("id\n2\n")
    r = run({"datasource": {"name": "top", "connector": "folder", "settings": {"path": str(root).replace(os.sep, "/")}}})
    assert {i["path"] for i in r["items"]} == {"sub"}
