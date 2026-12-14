"""Connectors against real servers (docker compose --profile connectors up -d). Each test is skipped when its
server is not reachable, so this file is safe to run anywhere.

Every records connector goes through the same contract check: test -> write (twice, upserting) -> partitions ->
read everything back -> watermark window -> browse -> preview.
"""

from __future__ import annotations

import socket
import time
import uuid

import pytest

from idfp import connectors


def _up(port: int, host: str = "127.0.0.1") -> bool:
    try:
        with socket.create_connection((host, port), timeout=1):
            return True
    except OSError:
        return False


def need(port):
    return pytest.mark.skipif(not _up(port), reason=f"no server on localhost:{port}")


ROWS = [{"id": i, "name": f"назва-{i}", "amount": round(i * 1.25, 2), "updated_at": f"2026-11-{1 + i:02d}T00:00:00"} for i in range(23)]


def _retry(fn, tries=30, wait=2.0):
    last = None
    for _ in range(tries):
        try:
            return fn()
        except Exception as exc:  # noqa: BLE001 - servers still starting
            last = exc
            time.sleep(wait)
    raise last


def browse_finds(c, target) -> bool:
    """The target shows up when browsing from the top (descending one level into schemas / namespaces)."""
    short = target.split(".")[-1].split("/")[-1].lower()  # Oracle / Snowflake report unquoted names in another case
    entries = c.browse(None)
    if any(short in str(e.get("target") or e["name"]).lower() for e in entries):
        return True
    for e in entries:
        if e.get("kind") in ("schema", "namespace", "database", "keyspace") and any(
                short in str(x.get("target") or x["name"]).lower() for x in c.browse(e["path"])):
            return True
    return False


def contract(cfg, target, *, key=("id",), page=7, watermark=True, rows=ROWS, compare="id", settle=None, upsert=True, tries=30):
    c = connectors.build(cfg)
    try:
        assert _retry(c.test, tries=tries)["state"] == "up"
        assert c.write({"target": target, "key": list(key)}, rows) == len(rows)
        if upsert:
            assert c.write({"target": target, "key": list(key)}, rows[:5]) == 5   # upsert: no duplicates
        if settle:
            settle(c)
        parts = c.partitions({"target": target, "page_size": page})
        got = [r for p in parts for r in c.read(p)]
        assert sorted(int(r[compare]) for r in got) == [r[compare] for r in rows], (len(got), parts[:2])
        if watermark:
            spec = {"target": target, "page_size": 50, "watermark_field": "updated_at", "since": "2026-11-15T00:00:00"}
            until = c.max_watermark(spec)
            assert str(until).startswith("2026-11-23")
            newer = [r for p in c.partitions({**spec, "until": until}) for r in c.read(p)]
            assert sorted(int(r[compare]) for r in newer) == [r[compare] for r in rows if r["updated_at"] > "2026-11-15T00:00:00"]
        assert browse_finds(c, target), c.browse(None)
        assert c.preview({"target": target}, 3)["rows"]
        return c
    finally:
        c.close()


def _t(prefix):
    return f"{prefix}_{uuid.uuid4().hex[:8]}"


def rm_cold(path):
    """Delete a test folder from the cold MinIO bucket (localhost:9300)."""
    import s3fs

    fs = s3fs.S3FileSystem(key="idfp-cold", secret="idfp-cold-secret", client_kwargs={"endpoint_url": "http://localhost:9300"})
    if fs.exists(f"cold/{path}"):
        fs.rm(f"cold/{path}", recursive=True)


@need(27432)
def test_postgres():
    contract({"name": "pg", "connector": "postgresql", "settings": {"host": "localhost", "port": 27432, "database": "shop",
                                                                    "username": "idfp", "password": "idfp-pg", "_mode": "fields"}}, _t("orders"))
    # the same database through a connection string
    c = connectors.build({"name": "pg2", "connector": "postgresql", "settings": {"url": "postgres://idfp:idfp-pg@localhost:27432/shop"}})
    assert c.test()["state"] == "up"
    c.close()


@need(27306)
def test_mariadb():
    contract({"name": "maria", "connector": "mariadb", "settings": {"url": "mariadb://idfp:idfp-maria@localhost:27306/shop"}}, _t("orders"))


@need(27433)
def test_mssql():
    c = connectors.build({"name": "ms", "connector": "mssql", "settings": {"host": "localhost", "port": 27433, "username": "sa",
                                                                          "password": "Idfp-Test-2026!", "database": "master"}})
    _retry(c.test, tries=40)
    c.close()
    contract({"name": "ms", "connector": "mssql", "settings": {"host": "localhost", "port": 27433, "username": "sa",
                                                              "password": "Idfp-Test-2026!", "database": "master"}}, _t("orders"))


@need(27123)
def test_clickhouse():
    def settle(c):
        c.client.command(f"OPTIMIZE TABLE {c._q(target)} FINAL")
    target = _t("orders")
    contract({"name": "ch", "connector": "clickhouse", "settings": {"host": "localhost", "port": 27123, "database": "shop",
                                                                    "username": "idfp", "password": "idfp-ch"}}, target, settle=settle)


@need(27017 + 10)
def test_mongodb():
    contract({"name": "m", "connector": "mongodb", "settings": {"uri": "mongodb://localhost:27027", "database": "idfp_conn_test"}},
             _t("orders"))
    # fields mode
    c = connectors.build({"name": "m2", "connector": "mongodb", "settings": {"host": "localhost:27027", "database": "idfp_conn_test", "_mode": "fields"}})
    assert c.test()["state"] == "up"
    c.close()


@need(27200)
def test_elasticsearch():
    def settle(c):
        c.call("POST", f"/{target}/_refresh")
    target = _t("orders")
    contract({"name": "es", "connector": "elasticsearch", "settings": {"url": "http://localhost:27200", "auth": "none"}}, target,
             settle=settle, page=5)


@need(27201)
def test_opensearch():
    def settle(c):
        c.call("POST", f"/{target}/_refresh")
    target = _t("orders")
    contract({"name": "os", "connector": "opensearch", "settings": {"url": "http://localhost:27201", "auth": "none"}}, target,
             settle=settle, page=5)


@need(27379)
def test_valkey():
    c = connectors.build({"name": "v", "connector": "redis", "settings": {"url": "redis://:idfp-valkey@localhost:27379/0"}})
    p = _t("ord")
    assert c.test()["state"] == "up"
    assert c.write({"target": p + ":{id}"}, ROWS) == len(ROWS)
    parts = c.partitions({"target": p + ":*", "page_size": 10})
    got = [r for part in parts for r in c.read(part)]
    assert sorted(r["id"] for r in got) == list(range(23))
    q = _t("queue")
    c.write({"target": q, "mode": "rpush"}, ROWS[:12])
    pages = list(c.pages({"target": q, "page_size": 5}))
    assert [len(x) for x in pages] == [5, 5, 2] and c.r.llen(q) == 0
    c.close()


@need(27672)
def test_rabbitmq():
    import pika

    c = connectors.build({"name": "r", "connector": "rabbitmq", "settings": {"url": "amqp://idfp:idfp-rabbit@localhost:27672/%2F"}})
    _retry(c.test)
    q = _t("jobs")
    conn = c._conn()
    conn.channel().queue_declare(queue=q, durable=True)
    conn.close()
    assert c.write({"target": q}, ROWS[:11]) == 11
    it = c.pages({"target": q, "page_size": 4})
    first = next(it)
    assert len(first) == 4
    it.close()  # interrupted before the page was stored: those messages must come back
    got = [r for page in c.pages({"target": q, "page_size": 4}) for r in page]
    assert sorted(r["id"] for r in got) == list(range(11))
    assert c.browse(q)[0]["detail"].startswith("0 messages")
    del pika


@need(27092)
def test_kafka():
    c = connectors.build({"name": "k", "connector": "kafka", "settings": {"bootstrap_servers": "localhost:27092"}})
    _retry(c.test)
    topic = _t("events")
    from kafka.admin import KafkaAdminClient, NewTopic

    adm = KafkaAdminClient(bootstrap_servers="localhost:27092")
    adm.create_topics([NewTopic(topic, num_partitions=3, replication_factor=1)])
    adm.close()
    assert c.write({"target": topic, "key": ["id"]}, ROWS) == len(ROWS)
    parts = _retry(lambda: c.partitions({"target": topic, "page_size": 4}) or (_ for _ in ()).throw(RuntimeError("no offsets yet")))
    got = [r for p in parts for r in c.read(p)]
    assert sorted(r["value"]["id"] for r in got) == list(range(23))
    wm = {}
    for p in parts:
        for k, v in p["wm"].items():
            wm[k] = max(wm.get(k, 0), v)
    c.write({"target": topic, "key": ["id"]}, [{"id": 100}, {"id": 101}])
    later = c.partitions({"target": topic, "page_size": 4, "since": wm})
    assert sorted(r["value"]["id"] for p in later for r in c.read(p)) == [100, 101]


@need(27333)
def test_qdrant():
    rows = [{"id": i, "vector": [float(i), 1.0, 0.5], "title": f"doc {i}", "updated_at": f"2026-11-{1 + i:02d}"} for i in range(23)]
    c = connectors.build({"name": "q", "connector": "qdrant", "settings": {"url": "http://localhost:27333"}})
    t = _t("docs")
    assert c.write({"target": t, "key": ["id"]}, rows) == 23
    parts = c.partitions({"target": t, "page_size": 6})
    got = [r for p in parts for r in c.read(p)]
    assert len(parts) == 4 and sorted(r["id"] for r in got) == list(range(23))
    assert any(e["target"] == t for e in c.browse())


@need(27022)
def test_sftp():
    c = connectors.build({"name": "s", "connector": "sftp", "settings": {"host": "localhost", "port": 27022, "username": "idfp",
                                                                          "password": "idfp-sftp", "path": "/upload"}})
    _retry(c.test)
    d = _t("in")
    c.write_bytes(f"{d}/a/scan.pdf", b"%PDF")
    c.write({"target": f"{d}/tables", "format": "csv"}, ROWS)
    files = c.list_files(d)
    assert sorted(f["rel"].split("/")[0] for f in files) == ["a", "tables"]
    assert c.read_bytes(f"{d}/a/scan.pdf") == b"%PDF"
    rows = [r for p in c.partitions({"path": f"{d}/tables"}) for r in c.read(p)]
    assert len(rows) == 23


@need(9300)
def test_s3_minio(request):
    c = connectors.build({"name": "s3", "connector": "s3", "settings": {"endpoint_url": "http://localhost:9300", "bucket": "cold",
                                                                        "prefix": "conn-test", "access_key": "idfp-cold", "secret_key": "idfp-cold-secret"}})
    assert c.test()["state"] == "up"
    d = _t("x")
    request.addfinalizer(lambda: rm_cold(f"conn-test/{d}"))  # leave nothing in the cold bucket: scans would list it
    c.write_bytes(f"{d}/deep/one.txt", "привіт".encode())
    c.write({"target": f"{d}/t", "format": "parquet"}, ROWS)
    assert [f["rel"] for f in c.list_files(d, ["**/*.txt"])] == ["deep/one.txt"]
    assert c.read_bytes(f"{d}/deep/one.txt").decode() == "привіт"
    assert sum(len(c.read(p)) for p in c.partitions({"path": f"{d}/t"})) == 23
