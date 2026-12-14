"""The rest of the connectors against real servers (docker compose profiles c-db, c-misc, c-oracle, c-milvus, c-hdfs; see
docker-compose.yml) and real public services (CKAN, Data Package, Hugging Face: needs internet). Every test is skipped when
its server is not reachable.
"""

from __future__ import annotations

import os
import pathlib
import smtplib
import socket
import time
import uuid
from email.message import EmailMessage

import pytest

from idfp import connectors
from test_connectors_live import ROWS, _retry, _t, _up, contract, need, rm_cold

HTTP_DIR = pathlib.Path(__file__).resolve().parents[2] / "docker" / "test" / "http"
VEC = [{**r, "vector": [float(r["id"]) + 1.0, 1.0, 0.5]} for r in ROWS]


def online(host="huggingface.co"):
    try:
        socket.create_connection((host, 443), timeout=3).close()
        return True
    except OSError:
        return False


need_net = pytest.mark.skipif(not online(), reason="no internet")


def stream_contract(cfg, target, *, rows=ROWS, key=("id",), page=7, settle=None, watermark=False, upsert=True, tries=30):
    """test -> write (twice: upsert) -> read every page -> optional watermark window -> preview."""
    c = connectors.build(cfg)
    try:
        assert _retry(c.test, tries=tries)["state"] == "up"
        assert c.write({"target": target, "key": list(key)}, rows) == len(rows)
        if upsert:
            assert c.write({"target": target, "key": list(key)}, rows[:5]) == 5
        if settle:
            settle(c)
        pages = list(c.pages({"target": target, "page_size": page}))
        got = [r for p in pages for r in p]
        assert sorted(int(r["id"]) for r in got) == sorted(int(r["id"]) for r in rows), [len(p) for p in pages]
        assert max(len(p) for p in pages) <= page
        if watermark:
            newer = [r for p in c.pages({"target": target, "page_size": 50, "watermark_field": "updated_at", "since": "2026-11-15T00:00:00"})
                     for r in p]
            assert sorted(int(r["id"]) for r in newer) == sorted(int(r["id"]) for r in rows if r["updated_at"] > "2026-11-15T00:00:00")
        if not c.destructive:
            assert c.preview({"target": target}, 3)["rows"]
        return c
    finally:
        c.close()


def files_contract(c, d):
    """write files -> list at any depth -> read back -> structured files as rows (CSV, Parquet) -> browse -> preview."""
    assert _retry(c.test)["state"] == "up"
    c.write_bytes(f"{d}/a/b/scan.pdf", b"%PDF-1.7 test")
    c.write_bytes(f"{d}/заметка.txt", "привіт".encode())
    c.write({"target": f"{d}/csv", "format": "csv"}, ROWS)
    c.write({"target": f"{d}/pq", "format": "parquet"}, ROWS)
    files = c.list_files(d)
    rels = sorted(f["rel"] for f in files)
    assert len(rels) == 4 and "a/b/scan.pdf" in rels and "заметка.txt" in rels, rels
    assert all(f["fingerprint"] for f in files)
    assert [f["rel"] for f in c.list_files(d, ["**/*.pdf"])] == ["a/b/scan.pdf"]
    assert c.read_bytes(f"{d}/a/b/scan.pdf") == b"%PDF-1.7 test"
    assert c.read_bytes(f"{d}/заметка.txt").decode() == "привіт"
    for sub in ("csv", "pq"):
        rows = [r for p in c.partitions({"path": f"{d}/{sub}"}) for r in c.read(p)]
        assert sorted(int(r["id"]) for r in rows) == list(range(23)), sub
    names = [e["name"] for e in c.browse(d)]
    assert "a" in names and "csv" in names, names
    pv = c.preview({"path": f"{d}/csv"})
    assert pv["kind"] == "records" and len(pv["rows"]) == 20                # a folder of tables previews as rows
    pv = c.preview({"path": f"{d}/a"})
    assert pv["kind"] == "files" and pv["total"] == 1                       # a folder of PDFs as files


# ====================================================================== c-db: databases and search

@need(27307)
def test_mysql():
    contract({"name": "my", "connector": "mysql", "settings": {"url": "mysql://idfp:idfp-mysql@localhost:27307/shop"}}, _t("orders"), tries=40)


@need(27257)
def test_cockroachdb():
    cfg = {"name": "crdb", "connector": "cockroachdb", "settings": {"host": "localhost", "port": 27257, "database": "defaultdb",
                                                                    "username": "root", "params": "sslmode=disable", "_mode": "fields"}}
    contract(cfg, _t("orders"))
    c = connectors.build({"name": "crdb2", "connector": "cockroachdb",
                          "settings": {"url": "cockroachdb://root@localhost:27257/defaultdb?sslmode=disable"}})
    assert c.test()["state"] == "up"
    c.close()


@need(27080)
def test_trino():
    # the memory catalog has no UPDATE/DELETE: write appends only
    contract({"name": "tr", "connector": "trino", "settings": {"host": "localhost", "port": 27080, "database": "memory/default",
                                                               "username": "idfp", "_mode": "fields"}},
             _t("orders"), key=(), upsert=False, tries=60)


@need(27042)
def test_cassandra():
    def ks():
        from cassandra.cluster import Cluster

        from idfp.connectors.nosql import cassandra_connection_class

        cl = Cluster(["127.0.0.1"], port=27042, connection_class=cassandra_connection_class())
        s = cl.connect()
        s.execute("CREATE KEYSPACE IF NOT EXISTS idfp WITH replication = {'class': 'SimpleStrategy', 'replication_factor': 1}")
        cl.shutdown()
    _retry(ks, tries=60)
    contract({"name": "cas", "connector": "cassandra", "settings": {"contact_points": "127.0.0.1", "port": 27042, "keyspace": "idfp",
                                                                    "consistency": "ONE"}},
             _t("orders"), watermark=False)


@need(27800)
def test_dynamodb():
    contract({"name": "ddb", "connector": "dynamodb", "settings": {"region": "us-east-1", "endpoint_url": "http://localhost:27800",
                                                                   "access_key": "local", "secret_key": "local"}},
             _t("orders"), watermark=False)


@need(27687)
def test_neo4j():
    contract({"name": "neo", "connector": "neo4j", "settings": {"url": "neo4j://localhost:27687", "username": "neo4j", "password": "idfp-neo4j"}},
             f"Order_{uuid.uuid4().hex[:6]}", watermark=False, tries=40)
    c = connectors.build({"name": "neo", "connector": "neo4j", "settings": {"url": "neo4j://localhost:27687", "username": "neo4j",
                                                                            "password": "idfp-neo4j"}})
    rows = [r for p in c.partitions({"query": "UNWIND range(1, 10) AS x RETURN x ORDER BY x", "page_size": 4}) for r in c.read(p)]
    assert [r["x"] for r in rows] == list(range(1, 11))
    c.close()


@need(27983)
def test_solr():
    base = "http://localhost:27983/solr"
    c = connectors.build({"name": "solr", "connector": "solr", "settings": {"url": base, "auth": "none"}})
    _retry(c.test, tries=40)
    c.call("POST", "/orders/update", params={"commit": "true"}, json={"delete": {"query": "*:*"}})
    rows = [{**r, "id": str(r["id"])} for r in ROWS]
    stream_contract({"name": "solr", "connector": "solr", "settings": {"url": base, "auth": "none"}}, "orders", rows=rows,
                    settle=lambda c: c.call("GET", "/orders/update", params={"commit": "true"}), watermark=True)
    assert any(e["target"] == "orders" for e in c.browse(None))
    c.close()


# ====================================================================== c-misc: vector stores

@need(27880)
def test_weaviate():
    cfg = {"name": "wv", "connector": "weaviate", "settings": {"http_host": "localhost", "http_port": 27880, "grpc_port": 27051}}
    target = f"Orders_{uuid.uuid4().hex[:6]}"
    c = stream_contract(cfg, target, rows=VEC, page=7)
    c = connectors.build(cfg)
    assert any(e["target"].lower() == target.lower() for e in c.browse(None))
    first = next(c.pages({"target": target, "page_size": 30, "with_vectors": True}))
    assert len(first) == 23 and all(r["vector"] for r in first) and all(r["_uuid"] for r in first)
    c.close()


@need(27801)
def test_chroma():
    contract({"name": "ch", "connector": "chroma", "settings": {"host": "localhost", "port": 27801}}, _t("docs"), rows=VEC, watermark=False)


@need(27530)
def test_milvus():
    cfg = {"name": "mv", "connector": "milvus", "settings": {"uri": "http://localhost:27530"}}
    stream_contract(cfg, _t("docs"), rows=VEC, tries=60)


# ====================================================================== c-misc: files and object storage

AZURITE = ("DefaultEndpointsProtocol=http;AccountName=devstoreaccount1;"
           "AccountKey=Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==;"
           "BlobEndpoint=http://127.0.0.1:27010/devstoreaccount1;")


@need(27010)
def test_azure_blob():
    c = connectors.build({"name": "az", "connector": "azure_blob", "settings": {"account_name": "devstoreaccount1", "container": "idfp",
                                                                                "auth": "connection_string", "connection_string": AZURITE}})
    if not c.fs.exists("idfp"):
        c.fs.mkdir("idfp")
    files_contract(c, _t("in"))
    c.close()


@need(27443)
def test_gcs():
    c = connectors.build({"name": "gcs", "connector": "gcs", "settings": {"bucket": "idfp-test", "project": "idfp", "anon": True,
                                                                          "endpoint_url": "http://localhost:27443"}})
    if not c.fs.exists("idfp-test"):
        c.fs.mkdir("idfp-test")
    files_contract(c, _t("in"))
    c.close()


@need(27021)
def test_ftp():
    c = connectors.build({"name": "ftp", "connector": "ftp", "settings": {"host": "localhost", "port": 27021, "username": "idfp",
                                                                          "password": "idfp-ftp", "path": "/home/idfp"}})
    files_contract(c, _t("in"))
    c.close()


@need(27445)
def test_smb():
    c = connectors.build({"name": "smb", "connector": "smb", "settings": {"host": "localhost", "port": 27445, "share": "Data",
                                                                          "username": "idfp", "password": "idfp-smb"}})
    files_contract(c, _t("in"))
    c.close()


@need(27808)
def test_webdav():
    c = connectors.build({"name": "dav", "connector": "webdav", "settings": {"base_url": "http://localhost:27808", "username": "idfp",
                                                                             "password": "idfp-dav"}})
    files_contract(c, _t("in"))
    c.close()


@need(27870)
def test_hdfs():
    c = connectors.build({"name": "hdfs", "connector": "hdfs", "settings": {"host": "localhost", "port": 27870, "path": "/idfp", "user": "idfp"}})
    _retry(lambda: c.fs.makedirs("/idfp", exist_ok=True), tries=40)
    files_contract(c, _t("in"))
    c.close()


@need(27081)
def test_http_files():
    d = _t("pub")
    (HTTP_DIR / d / "2026" / "11").mkdir(parents=True)
    (HTTP_DIR / d / "2026" / "11" / "orders.csv").write_text("id,name\n1,a\n2,b\n3,c\n", encoding="utf-8")
    (HTTP_DIR / d / "readme.txt").write_text("hello", encoding="utf-8")
    c = connectors.build({"name": "web", "connector": "http_files", "settings": {"base_url": "http://localhost:27081"}})
    assert c.test()["state"] == "up"
    files = c.list_files(d)
    assert sorted(f["rel"] for f in files) == ["2026/11/orders.csv", "readme.txt"], files
    assert c.read_bytes(f"{d}/readme.txt") == b"hello"
    rows = [r for p in c.partitions({"path": d}) for r in c.read(p)]
    assert [r["name"] for r in rows] == ["a", "b", "c"]
    assert any(e["name"] == d for e in c.browse(None))
    c.close()


# ====================================================================== lakehouse

def _lake_contract(cfg, target):
    c = connectors.build(cfg)
    assert c.write({"target": target, "key": ["id"]}, ROWS[:15]) == 15        # creates the table
    assert c.write({"target": target, "key": ["id"]}, ROWS[10:]) == 13        # 5 updated, 8 new
    return c


def test_delta_local(tmp_path):
    c = _lake_contract({"name": "dl", "connector": "delta", "settings": {"base_uri": str(tmp_path).replace("\\", "/")}}, "orders")
    parts = c.partitions({"target": "orders"})
    got = [r for p in parts for r in c.read(p)]
    assert sorted(r["id"] for r in got) == list(range(23))
    newer = [r for p in c.partitions({"target": "orders", "watermark_field": "updated_at", "since": "2026-11-15T00:00:00"}) for r in c.read(p)]
    assert sorted(r["id"] for r in newer) == list(range(15, 23))
    assert [e["name"] for e in c.browse(None)] == ["orders"]
    assert c.preview({"target": "orders"}, 3)["rows"]


@need(9300)
def test_delta_on_minio():
    cfg = {"name": "dl", "connector": "delta", "settings": {"base_uri": "s3://cold/delta-test", "endpoint_url": "http://localhost:9300",
                                                            "access_key": "idfp-cold", "secret_key": "idfp-cold-secret"}}
    t = _t("orders")
    try:
        c = _lake_contract(cfg, t)
        got = [r for p in c.partitions({"target": t}) for r in c.read(p)]
        assert sorted(r["id"] for r in got) == list(range(23))
    finally:
        rm_cold(f"delta-test/{t}")  # leave nothing in the cold bucket: scans would list it


def test_iceberg_sql_catalog(tmp_path):
    wh = tmp_path / "wh"
    wh.mkdir()
    cfg = {"name": "ice", "connector": "iceberg", "settings": {"catalog_type": "sql", "uri": f"sqlite:///{tmp_path.as_posix()}/cat.db",
                                                               "warehouse": wh.as_posix()}}
    _iceberg(cfg)


@need(27181)
def test_iceberg_rest_catalog_on_minio():
    cfg = {"name": "ice", "connector": "iceberg", "settings": {"catalog_type": "rest", "uri": "http://localhost:27181",
                                                               "s3_endpoint": "http://localhost:9300", "access_key": "idfp-cold",
                                                               "secret_key": "idfp-cold-secret",
                                                               "extra_properties": '{"s3.region": "us-east-1", "s3.path-style-access": "true"}'}}
    _iceberg(cfg)


def _iceberg(cfg):
    target = f"idfp.{_t('orders')}"
    c = stream_contract(cfg, target, watermark=True, upsert=False)
    c = connectors.build(cfg)
    assert c.write({"target": target, "key": ["id"]}, [{**ROWS[0], "name": "змінено"}]) == 1   # upsert
    rows = [r for p in c.pages({"target": target, "page_size": 100}) for r in p]
    assert len(rows) == 23 and next(r for r in rows if r["id"] == 0)["name"] == "змінено"
    assert any(e["target"] == target for e in c.browse("idfp"))


# ====================================================================== queues and mail

@need(27324)
def test_sqs():
    import boto3

    q = _t("jobs")
    boto3.client("sqs", region_name="us-east-1", endpoint_url="http://localhost:27324", aws_access_key_id="x",
                 aws_secret_access_key="x").create_queue(QueueName=q)
    cfg = {"name": "sqs", "connector": "sqs", "settings": {"endpoint_url": "http://localhost:27324", "access_key": "x", "secret_key": "x"}}
    stream_contract(cfg, q, upsert=False)
    c = connectors.build(cfg)
    assert list(c.pages({"target": q, "page_size": 5})) == []          # drained
    assert any(e["target"] == q for e in c.browse(None))


@need(27883)
def test_mqtt():
    topic = f"idfp/{uuid.uuid4().hex[:8]}/orders"
    cid = f"idfp-test-{uuid.uuid4().hex[:6]}"
    cfg = {"name": "mq", "connector": "mqtt", "settings": {"host": "localhost", "port": 27883, "client_id": cid, "collect_seconds": 1, "qos": "1"}}
    c = connectors.build(cfg)
    assert c.test()["state"] == "up"
    assert list(c.pages({"target": topic + "/#"})) == []                # registers the persistent session
    pub = connectors.build({"name": "pub", "connector": "mqtt", "settings": {"host": "localhost", "port": 27883, "qos": "1"}})
    assert pub.write({"target": topic + "/{id}"}, ROWS) == 23           # published while the flow was not running
    got = [r for p in c.pages({"target": topic + "/#", "page_size": 10}) for r in p]
    assert sorted(r["value"]["id"] for r in got) == list(range(23))
    assert got[0]["topic"].startswith(topic)


@need(27143)
def test_imap():
    box = f"idfp{uuid.uuid4().hex[:6]}@idfp.local"   # GreenMail creates a mailbox per address on first delivery

    def send(n, attach=False):
        m = EmailMessage()
        m["From"], m["To"], m["Subject"] = "invoices@example.com", box, f"Рахунок {n}"
        m.set_content(f"Invoice number {n}")
        if attach:
            m.add_attachment(b"%PDF-1.7", maintype="application", subtype="pdf", filename=f"inv-{n}.pdf")
        with smtplib.SMTP("localhost", 27025) as s:
            s.send_message(m)
    for n in range(3):
        send(n, attach=n == 1)
    cfg = {"name": "mail", "connector": "imap", "settings": {"host": "localhost", "port": 27143, "ssl": False, "username": box,
                                                             "password": box, "include_attachments": True}}
    c = connectors.build(cfg)
    assert _retry(c.test)["state"] == "up"
    time.sleep(1)
    parts = c.partitions({"target": "INBOX", "page_size": 2})
    rows = [r for p in parts for r in c.read(p)]
    assert sorted(r["subject"] for r in rows) == ["Рахунок 0", "Рахунок 1", "Рахунок 2"]
    assert next(r for r in rows if r["subject"] == "Рахунок 1")["attachments"][0]["filename"] == "inv-1.pdf"
    assert "Invoice number" in rows[0]["text"]
    last = max(p["wm"] for p in parts)
    send(3)
    time.sleep(1)
    new = [r for p in c.partitions({"target": "INBOX", "since": last}) for r in c.read(p)]
    assert [r["subject"] for r in new] == ["Рахунок 3"]
    assert any(e["name"] == "INBOX" for e in c.browse(None))


# ====================================================================== GraphQL (Hasura over t-postgres)

@need(27180)
def test_graphql_hasura():
    import httpx

    t = _t("gql_orders")
    pg = connectors.build({"name": "pg", "connector": "postgresql", "settings": {"url": "postgresql://idfp:idfp-pg@localhost:27432/shop"}})
    pg.execute(f"CREATE TABLE {t} (order_id int PRIMARY KEY, name text, amount float)")
    pg.close()
    admin = {"x-hasura-admin-secret": "idfp-hasura"}
    r = _retry(lambda: httpx.post("http://localhost:27180/v1/metadata", headers=admin, timeout=30,
                                  json={"type": "pg_track_table", "args": {"source": "default", "table": t}}).raise_for_status())
    del r
    settings = {"base_url": "http://localhost:27180/v1beta1/relay", "auth": "header", "key_name": "x-hasura-admin-secret",
                "api_key": "idfp-hasura", "page_info_path": f"data.{t}_connection.pageInfo"}
    c = connectors.build({"name": "gql", "connector": "graphql", "settings": settings})
    assert c.test()["state"] == "up"
    mutation = f"mutation($rows: [{t}_insert_input!]!) {{ insert_{t}(objects: $rows) {{ affected_rows }} }}"
    rows = [{"order_id": r["id"], "name": r["name"], "amount": r["amount"]} for r in ROWS]
    assert c.write({"query": mutation, "batch_size": 10}, rows) == 23
    with pytest.raises(Exception, match="Uniqueness violation|unique"):
        c.write({"query": mutation}, rows[:1])                          # GraphQL errors are not swallowed
    query = (f"query($first: Int!, $after: String) {{ {t}_connection(first: $first, after: $after, order_by: {{order_id: asc}}) "
             "{ edges { node { order_id name amount } } pageInfo { hasNextPage endCursor } } }")
    pages = list(c.pages({"query": query, "target": f"data.{t}_connection.edges", "page_size": 6}))
    assert [len(p) for p in pages] == [6, 6, 6, 5]
    assert [r["order_id"] for p in pages for r in p] == list(range(23))


# ====================================================================== Oracle (c-oracle)

@need(27521)
def test_oracle():
    cfg = {"name": "ora", "connector": "oracle", "settings": {"host": "localhost", "port": 27521, "service_name": "FREEPDB1",
                                                              "username": "idfp", "password": "idfp-ora", "_mode": "fields"}}
    contract(cfg, _t("orders").upper(), tries=90)


# ====================================================================== public services (internet)

@need_net
def test_huggingface_public_dataset():
    c = connectors.build({"name": "hf", "connector": "huggingface", "settings": {"repo_id": "cornell-movie-review-data/rotten_tomatoes"}})
    assert c.test()["state"] == "up"
    files = c.list_files("", ["**/*.parquet"])
    assert {f["rel"].split("/")[-1].split(".")[0].split("-")[0] for f in files} >= {"train", "test", "validation"}, files
    test_file = next(f["path"] for f in files if "test" in f["rel"])
    parts = c.partitions({"path": test_file})
    rows = c.read({**parts[0], "limit": 5})
    assert len(rows) == 5 and {"text", "label"} <= set(rows[0])
    assert sum(len(c.read(p)) for p in parts) == 1066


@pytest.mark.skipif(not os.environ.get("HF_TOKEN") or not os.environ.get("HF_WRITE_REPO"), reason="HF_TOKEN / HF_WRITE_REPO not set")
def test_huggingface_upload(monkeypatch):
    import huggingface_hub as hf

    monkeypatch.setenv("IDFP_UNTESTED_CONNECTORS", "1")  # uploading is switched off until this passes

    hf.create_repo(os.environ["HF_WRITE_REPO"], repo_type="dataset", private=True, exist_ok=True, token=os.environ["HF_TOKEN"])
    c = connectors.build({"name": "hfw", "connector": "huggingface", "settings": {"repo_id": os.environ["HF_WRITE_REPO"], "token": os.environ["HF_TOKEN"]}})
    d = _t("idfp")
    c.write({"target": d, "format": "parquet"}, ROWS)
    assert sum(len(c.read(p)) for p in c.partitions({"path": d})) == 23


CKAN_DEMO = "https://demo.ckan.org"   # the CKAN project's public demo portal: CKAN with DataStore tables


@pytest.mark.skipif(not online("demo.ckan.org"), reason="no internet")
def test_ckan_public_portal():
    c = connectors.build({"name": "ckan", "connector": "ckan", "settings": {"url": CKAN_DEMO}})
    assert c.test()["state"] == "up" and c.test()["version"]
    datasets = c.browse(None)
    assert datasets
    with_files = None
    for ds in datasets[:40]:                       # a DataStore table, if the portal has one, and a dataset with files
        resources = c.browse(ds["path"])
        table = next((r for r in resources if r["kind"] == "table"), None)
        if table:                                  # the demo portal may have no DataStore tables: then only files are checked
            parts = c.partitions({"target": table["target"], "page_size": 50})
            assert c.read({**parts[0], "limit": 5})
            if len(parts) > 1:
                assert c.read(parts[1])[0]["_id"] == 51          # pages continue where the last one stopped
        if with_files is None and c.list_files(ds["path"]):
            with_files = ds
    assert with_files, "no dataset with files among the first datasets"
    files = c.list_files(with_files["path"])
    assert all(f["path"].startswith(with_files["path"]) for f in files)


@pytest.mark.skipif(not online("datahub.io"), reason="no internet")
def test_datapackage_public():
    c = connectors.build({"name": "dp", "connector": "datapackage", "settings": {"url": "https://datahub.io/core/s-and-p-500-companies"}})
    assert c.test()["state"] == "up"
    tables = [e for e in c.browse(None) if e["kind"] == "table"]
    assert tables
    sizes = {}
    for t in tables:                               # the list of companies (the package also has a summary per sector)
        rows = [r for p in c.partitions({"target": t["target"]}) for r in c.read(p)]
        sizes[t["target"]] = (len(rows), set(rows[0]) if rows else set())
    assert any(n > 200 and {"Symbol"} <= cols for n, cols in sizes.values()), sizes


@need(27081)
def test_datapackage_local():
    d = _t("pkg")
    (HTTP_DIR / d / "data").mkdir(parents=True)
    (HTTP_DIR / d / "data" / "orders.csv").write_text("id,name\n" + "".join(f"{i},n{i}\n" for i in range(23)), encoding="utf-8")
    (HTTP_DIR / d / "datapackage.json").write_text(
        '{"name": "orders", "resources": [{"name": "orders", "path": "data/orders.csv", "format": "csv", "schema": {"fields": []}}]}',
        encoding="utf-8")
    c = connectors.build({"name": "dp", "connector": "datapackage", "settings": {"url": f"http://localhost:27081/{d}"}})
    assert [e["name"] for e in c.browse(None)] == ["orders"]
    rows = [r for p in c.partitions({"target": "orders"}) for r in c.read(p)]
    assert sorted(int(r["id"]) for r in rows) == list(range(23))
    assert [f["rel"] for f in c.list_files("")] == ["orders.csv"]


def test_sqlalchemy_generic_url(tmp_path):
    cfg = {"name": "gen", "connector": "sqlalchemy", "settings": {"url": f"sqlite:///{tmp_path.as_posix()}/g.db", "upsert": "on_conflict"}}
    contract(cfg, "orders")


del _up


# ====================================================================== DataHub (real quickstart)
# datahub docker quickstart with DATAHUB_MAPPED_GMS_PORT=28080 DATAHUB_MAPPED_FRONTEND_PORT=29002 (see README).

DH_GMS = os.environ.get("DATAHUB_GMS", "http://localhost:28080")
DH_FRONTEND = os.environ.get("DATAHUB_FRONTEND", "http://localhost:29002")


def _dh_token() -> str | None:
    """Sign in to the frontend as the quickstart user and mint a personal access token (None when auth is off)."""
    import httpx

    with httpx.Client(base_url=DH_FRONTEND, timeout=30) as h:
        r = h.post("/logIn", json={"username": "datahub", "password": "datahub"})
        if r.status_code >= 400:
            return None
        q = ('mutation { createAccessToken(input: {type: PERSONAL, actorUrn: "urn:li:corpuser:datahub", duration: ONE_HOUR, '
             'name: "idfp-live-test"}) { accessToken } }')
        r = h.post("/api/v2/graphql", json={"query": q})
        return ((r.json().get("data") or {}).get("createAccessToken") or {}).get("accessToken")


def _dh_emit(token, urn, aspect, value):
    import json

    import httpx

    body = {"proposal": {"entityType": "dataset", "entityUrn": urn, "changeType": "UPSERT", "aspectName": aspect,
                         "aspect": {"value": json.dumps(value), "contentType": "application/json"}}}
    h = {"X-RestLi-Protocol-Version": "2.0.0", **({"Authorization": f"Bearer {token}"} if token else {})}
    r = httpx.post(f"{DH_GMS}/aspects?action=ingestProposal", json=body, headers=h, timeout=30)
    assert r.status_code < 300, r.text[:500]


@need(28080)
@need(27432)
def test_datahub_real():
    from idfp.storage import Storage

    pg = {"name": "pg", "connector": "postgresql", "settings": {"host": "localhost", "port": 27432, "database": "shop",
                                                                "username": "idfp", "password": "idfp-pg", "_mode": "fields"}}
    table = _t("dh_orders")
    p = connectors.build(pg)
    assert p.write({"target": f"public.{table}", "key": ["id"]}, ROWS[:12]) == 12
    p.close()

    token = _dh_token()
    urn = f"urn:li:dataset:(urn:li:dataPlatform:postgres,shop.public.{table},PROD)"
    _dh_emit(token, urn, "datasetProperties", {"name": table, "qualifiedName": f"shop.public.{table}", "description": "IDFP live test",
                                               "customProperties": {"team": "idfp"}})
    _dh_emit(token, urn, "schemaMetadata", {
        "schemaName": table, "platform": "urn:li:dataPlatform:postgres", "version": 0, "hash": "",
        "platformSchema": {"com.linkedin.schema.MySqlDDL": {"tableSchema": ""}},
        "fields": [{"fieldPath": "id", "nativeDataType": "bigint", "type": {"type": {"com.linkedin.schema.NumberType": {}}}},
                   {"fieldPath": "name", "nativeDataType": "varchar", "type": {"type": {"com.linkedin.schema.StringType": {}}}}]})
    _dh_emit(token, urn, "globalTags", {"tags": [{"tag": "urn:li:tag:idfp-test"}]})
    _dh_emit(token, urn, "ownership", {"owners": [{"owner": "urn:li:corpuser:ana", "type": "DATAOWNER"}],
                                       "lastModified": {"time": 0, "actor": "urn:li:corpuser:datahub"}})

    hub = {"name": "hub", "connector": "datahub", "settings": {"url": DH_GMS, "token": token or "", "platform_map": '{"postgres": "pg"}'}}
    c = connectors.build(hub, Storage({}, datasources={"pg": pg, "hub": hub}))
    assert c.test()["state"] == "up"

    # 1) the catalog as rows (search is indexed asynchronously: wait for it)
    def found():
        rows = [r for part in c.partitions({"query": table, "page_size": 50}) for r in c.read(part)]
        hit = [r for r in rows if r["urn"] == urn]
        assert hit and hit[0]["tags"] and hit[0]["owners"] and hit[0]["fields"], rows
        return hit[0]
    row = _retry(found, tries=40, wait=3)
    assert row["platform"] == "postgres" and row["tags"] == ["idfp-test"] and row["owners"] == ["ana"]
    assert {f["name"] for f in row["fields"]} == {"id", "name"} and row["custom_properties"] == {"team": "idfp"}
    assert any(e["target"] == urn for e in c.browse(table))
    assert c.test()["datasets"] >= 1

    # 2) any GraphQL query, paged with $start/$count
    q = ('query($start: Int, $count: Int) { search(input: {type: DATASET, query: "%s", start: $start, count: $count}) '
         '{ searchResults { entity { urn } } } }' % table)
    got = [r for part in c.partitions({"query": q, "page_size": 5}) for r in c.read(part)]
    assert any(r.get("entity", {}).get("urn") == urn for r in got), got

    # 3) the dataset's real rows, read through the data source mapped to its platform
    parts = c.partitions({"target": urn, "page_size": 5})
    rows = [r for part in parts for r in c.read(part)]
    assert len(parts) == 3 and sorted(int(r["id"]) for r in rows) == list(range(12))
    assert len(c.preview({"target": urn}, 4)["rows"]) == 4
    c.close()
