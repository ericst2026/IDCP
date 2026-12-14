"""NoSQL and key-value stores: MongoDB, Redis/Valkey, Cassandra/ScyllaDB, DynamoDB, Neo4j."""

from __future__ import annotations

import datetime as dt
import json
import math
from decimal import Decimal
from typing import Any

from .base import (Connector, ConnectorError, bool_setting, chunks, field, json_value, key_of, require, timed, to_jsonable,
                   conn_string_field)

CAT = "NoSQL & key-value"
ADV = "Options"


# ====================================================================== MongoDB

class MongoDB(Connector):
    kind, label, category = "mongodb", "MongoDB", CAT
    description = "MongoDB, Atlas, DocumentDB, Cosmos DB (Mongo API)."
    capabilities = {"records", "write", "incremental", "browse"}
    requires = ["pymongo"]
    target_label = "Collection"
    scan_kind = "collections"
    query_label = "Filter (JSON, e.g. {\"status\": \"paid\"})"
    url_scheme, url_field, url_example = "mongodb", "uri", "mongodb://user:password@host:27017/?authSource=admin"
    fields = [conn_string_field(example=url_example, key="uri"),
              field("host", "Host(s)", url_part=True, placeholder="host1:27017,host2:27017", required=True),
              field("username", "User name", section="Authentication", url_part=True),
              field("password", "Password", "password", section="Authentication", secret=True, url_part=True),
              field("auth_source", "Authentication database", section="Authentication", default="admin", url_part=True),
              field("tls", "Use TLS", "boolean", section="Authentication", url_part=True),
              field("replica_set", "Replica set", section=ADV, url_part=True),
              field("database", "Database", required=True, help="Collections are read and written in this database")]

    def __init__(self, cfg, storage=None):
        super().__init__(cfg, storage)
        self._client = None

    @property
    def client(self):
        if self._client is None:
            pymongo = require("pymongo")
            if self.url_mode() or (self.s.get("uri") and not self.s.get("host")):
                self._client = pymongo.MongoClient(self.s["uri"], serverSelectionTimeoutMS=8000,
                                                   maxPoolSize=int(self.limits.get("max_connections") or 20))
            else:
                self.need("host")
                kw: dict[str, Any] = {}
                if self.s.get("username"):
                    kw.update(username=self.s["username"], password=self.s.get("password"), authSource=self.s.get("auth_source") or "admin")
                if bool_setting(self.s.get("tls")):
                    kw["tls"] = True
                if self.s.get("replica_set"):
                    kw["replicaSet"] = self.s["replica_set"]
                self._client = pymongo.MongoClient(f"mongodb://{self.s['host']}", serverSelectionTimeoutMS=8000, **kw)
        return self._client

    @property
    def db(self):
        if not self.s.get("database"):
            raise ConnectorError("set the database")
        return self.client[self.s["database"]]

    def close(self):
        if self._client is not None:
            self._client.close()
            self._client = None

    def test(self):
        return timed(lambda: {"server": self.client.server_info().get("version")})

    def ping(self) -> dict:  # v1 name
        try:
            return self.test()
        except Exception as exc:  # noqa: BLE001
            return {"state": "down", "error": f"{type(exc).__name__}: {exc}"[:400]}

    def browse(self, path=None):
        parts = [p for p in (path or "").split("/") if p]
        if not parts:
            if not self.s.get("database"):
                return [{"name": n, "kind": "database", "path": n} for n in self.client.list_database_names()]
            return [{"name": n, "kind": "collection", "path": n, "target": n} for n in sorted(self.db.list_collection_names())]
        doc = self.db[parts[-1]].find_one() or {}
        return [{"name": k, "kind": "field", "path": f"{parts[-1]}/{k}", "detail": type(v).__name__} for k, v in doc.items()]

    # -------- v1 helpers (mongo_find / mongo_upsert, ctx.datasource(...) in existing step logic)
    def count(self, collection: str, filter: dict | None = None) -> int:
        return self.db[collection].count_documents(filter or {})

    def find(self, collection: str, filter: dict | None = None, skip: int = 0, limit: int = 0,
             sort: list | None = None, projection: dict | None = None) -> list[dict]:
        cur = self.db[collection].find(filter or {}, projection).sort(sort or [("_id", 1)])
        if skip:
            cur = cur.skip(skip)
        if limit:
            cur = cur.limit(limit)
        return [to_jsonable(d) for d in cur]

    def query_one(self, collection: str, filter: dict) -> dict | None:
        d = self.db[collection].find_one(filter)
        return to_jsonable(d) if d else None

    def max_value(self, collection: str, field_name: str, filter: dict | None = None):
        d = self.db[collection].find_one(filter or {}, sort=[(field_name, -1)], projection={field_name: 1})
        return to_jsonable(d.get(field_name)) if d else None

    def upsert(self, collection: str, rows: list[dict], key: list[str]) -> int:
        from pymongo import ReplaceOne

        pairs = []
        for r in rows:
            r = {k: v for k, v in r.items() if k != "_id"} if "_id" not in key else dict(r)
            pairs.append(({k: r.get(k) for k in key}, r))
        if not pairs:
            return 0
        try:
            res = self.db[collection].bulk_write([ReplaceOne(f, r, upsert=True) for f, r in pairs], ordered=False)
            return res.upserted_count + res.modified_count
        except TypeError:  # drivers/mocks without the newer bulk options: one by one, same result
            n = 0
            for f, r in pairs:
                res = self.db[collection].replace_one(f, r, upsert=True)
                n += (1 if res.upserted_id is not None else 0) + res.modified_count
            return n

    def insert(self, collection: str, rows: list[dict]) -> int:
        if not rows:
            return 0
        return len(self.db[collection].insert_many([dict(r) for r in rows]).inserted_ids)

    # -------- connector contract
    def _filter(self, spec) -> dict:
        from bson import json_util

        f = spec.get("filter") or spec.get("query") or {}
        f = json_util.loads(f) if isinstance(f, str) and f.strip() else (dict(f) if isinstance(f, dict) else {})
        wm, since, until = spec.get("watermark_field"), spec.get("since"), spec.get("until")
        if wm and (since is not None or until is not None):
            sample = self.db[spec["target"]].find_one({wm: {"$ne": None}}, {wm: 1})
            dated = sample is not None and isinstance(sample.get(wm), dt.datetime)
            conv = (lambda v: dt.datetime.fromisoformat(v.replace("Z", "+00:00")) if dated and isinstance(v, str) else v)
            cond = {}
            if since is not None:
                cond["$gt"] = conv(since)
            if until is not None:
                cond["$lte"] = conv(until)
            f[wm] = cond
        return f

    def max_watermark(self, spec):
        wm = spec["watermark_field"]
        d = self.db[spec["target"]].find_one({**self._filter({**spec, "until": None}), wm: {"$ne": None}}, {wm: 1}, sort=[(wm, -1)])
        return to_jsonable(d.get(wm)) if d else None

    def partitions(self, spec):
        from bson import json_util

        if not spec.get("target"):
            raise ConnectorError("set the collection (target)")
        size = max(1, int(spec.get("page_size") or 1000))
        f = self._filter(spec)
        coll = self.db[spec["target"]]
        # one pass over _id only: every size-th id starts a page (key ranges, not skip: stable and fast to read)
        bounds = []
        for i, d in enumerate(coll.find(f, {"_id": 1}).sort([("_id", 1)])):
            if i % size == 0:
                bounds.append(d["_id"])
        cols = spec.get("columns") or None
        out = []
        for i, lo in enumerate(bounds):
            hi = bounds[i + 1] if i + 1 < len(bounds) else None
            out.append({"t": spec["target"], "f": json_util.dumps(f), "lo": json_util.dumps(lo),
                        "hi": json_util.dumps(hi) if hi is not None else None, "c": cols})
        return out

    def read(self, part):
        from bson import json_util

        f = json_util.loads(part["f"]) if part.get("f") else {}
        rng: dict = {"$gte": json_util.loads(part["lo"])}
        if part.get("hi"):
            rng["$lt"] = json_util.loads(part["hi"])
        f = {"$and": [f, {"_id": rng}]} if f else {"_id": rng}
        proj = {c: 1 for c in part["c"]} if part.get("c") else None
        cur = self.db[part["t"]].find(f, proj).sort([("_id", 1)])
        if part.get("limit"):
            cur = cur.limit(int(part["limit"]))
        return [to_jsonable(d) for d in cur]

    def sample(self, spec, limit=20):
        proj = {c: 1 for c in spec["columns"]} if spec.get("columns") else None
        return [to_jsonable(d) for d in self.db[spec["target"]].find(self._filter(spec), proj).limit(limit)]

    def write(self, spec, rows):
        if not spec.get("target"):
            raise ConnectorError("set the collection (target)")
        key = list(spec.get("key") or [])
        if (spec.get("mode") or ("upsert" if key else "insert")) == "upsert" and key:
            self.upsert(spec["target"], rows, key)
            return len(rows)
        return self.insert(spec["target"], rows)


# ====================================================================== Redis / Valkey

class Redis(Connector):
    kind, label, category = "redis", "Redis / Valkey", CAT
    description = "Redis, Valkey, KeyDB, Dragonfly: keys, hashes, lists, streams."
    capabilities = {"records", "stream", "write", "browse"}
    requires = ["redis"]
    target_label = "Key pattern"
    query_label = "Key pattern (e.g. orders:*); for draining: a list key"
    url_scheme, url_example = "redis", "redis://:password@host:6379/0  (rediss:// for TLS)"
    fields = [conn_string_field(example=url_example),
              field("host", "Host", required=True, url_part=True), field("port", "Port", "number", default=6379, url_part=True),
              field("db", "Database number", "number", default=0, url_part=True),
              field("username", "User name (ACL)", section="Authentication", url_part=True),
              field("password", "Password", "password", section="Authentication", secret=True, url_part=True),
              field("tls", "Use TLS", "boolean", section="Authentication", url_part=True)]

    def __init__(self, cfg, storage=None):
        super().__init__(cfg, storage)
        self._r = None

    @property
    def r(self):
        if self._r is None:
            redis = require("redis")
            if self.url_mode():
                self._r = redis.Redis.from_url(self.s["url"], decode_responses=True, socket_timeout=15)
            else:
                self.need("host")
                self._r = redis.Redis(host=self.s["host"], port=int(self.s.get("port") or 6379), db=int(self.s.get("db") or 0),
                                      username=self.s.get("username") or None, password=self.s.get("password") or None,
                                      ssl=bool_setting(self.s.get("tls")), decode_responses=True, socket_timeout=15)
        return self._r

    def close(self):
        if self._r is not None:
            self._r.close()
            self._r = None

    def test(self):
        return timed(lambda: {"server": self.r.info("server").get("redis_version") or self.r.info().get("valkey_version")})

    def browse(self, path=None):
        pattern = (path or "") + "*" if not (path or "").endswith("*") else path
        keys = []
        for k in self.r.scan_iter(match=pattern, count=500):
            keys.append(k)
            if len(keys) >= 200:
                break
        return [{"name": k, "kind": self.r.type(k), "path": k, "target": k} for k in sorted(keys)]

    def _value(self, k: str, t: str):
        if t == "string":
            return json_value(self.r.get(k))
        if t == "hash":
            return {a: json_value(b) for a, b in self.r.hgetall(k).items()}
        if t == "list":
            return [json_value(v) for v in self.r.lrange(k, 0, -1)]
        if t == "set":
            return sorted(self.r.smembers(k))
        if t == "zset":
            return [{"member": m, "score": s} for m, s in self.r.zrange(k, 0, -1, withscores=True)]
        if t == "stream":
            return [{"id": i, **f} for i, f in self.r.xrange(k)]
        if t == "ReJSON-RL":
            return self.r.execute_command("JSON.GET", k)
        return None

    def partitions(self, spec):
        pattern = spec.get("target") or spec.get("query") or "*"
        size = max(1, int(spec.get("page_size") or 200))
        keys = sorted(self.r.scan_iter(match=pattern, count=1000))
        return [{"keys": page} for page in chunks(keys, size)]

    def read(self, part):
        keys = part["keys"][: int(part["limit"])] if part.get("limit") else part["keys"]
        pipe = self.r.pipeline()
        for k in keys:
            pipe.type(k)
        types = pipe.execute()
        rows = []
        for k, t in zip(keys, types):
            v = self._value(k, t)
            rows.append({"key": k, **v} if isinstance(v, dict) else {"key": k, "value": v})
        return rows

    def sample(self, spec, limit=20):
        keys = []
        for k in self.r.scan_iter(match=spec.get("target") or "*", count=500):
            keys.append(k)
            if len(keys) >= limit:
                break
        return self.read({"keys": keys})

    def reads_as_stream(self, spec):
        # one list key (no pattern) is a queue: drained with LPOP (max_items); other keys are read as rows
        key = spec.get("target") or spec.get("query") or ""
        return bool(key) and not any(ch in key for ch in "*?[") and self.r.type(key) == "list"

    def pages(self, spec):
        """Drain a list (LPOP): the popped page is requested only after the previous one is stored."""
        key = spec.get("target") or spec.get("query")
        size = max(1, int(spec.get("page_size") or 500))
        max_items = int(spec.get("max_items") or 0)
        taken = 0
        while True:
            n = size if not max_items else min(size, max_items - taken)
            if n <= 0:
                return
            vals = self.r.lpop(key, n) or []
            if not vals:
                return
            taken += len(vals)
            yield [v if isinstance(v, dict) else {"value": v} for v in (json_value(x) for x in vals)]

    def write(self, spec, rows):
        target = spec.get("target") or ""
        mode = spec.get("mode") or "set"
        pipe = self.r.pipeline()
        for r in rows:
            k = target.format(**{kk: vv for kk, vv in r.items() if isinstance(kk, str)}) if "{" in target else (
                f"{target}{key_of(r, spec.get('key'))}" if spec.get("key") and mode in ("set", "hset", "upsert") else target)
            if mode in ("set", "upsert", "insert"):
                pipe.set(k, json.dumps(r, ensure_ascii=False, default=str))
            elif mode == "hset":
                pipe.hset(k, mapping={a: (json.dumps(b, default=str) if isinstance(b, (dict, list)) else b) for a, b in r.items() if b is not None})
            elif mode == "rpush":
                pipe.rpush(k, json.dumps(r, ensure_ascii=False, default=str))
            elif mode == "xadd":
                pipe.xadd(k, {a: (json.dumps(b, default=str) if isinstance(b, (dict, list)) else str(b)) for a, b in r.items()})
            else:
                raise ConnectorError(f"unknown write mode {mode!r} (set, hset, rpush, xadd)")
        pipe.execute()
        return len(rows)


# ====================================================================== Cassandra / ScyllaDB

def cassandra_connection_class():
    """libev when the driver was built with it (Linux wheels), else asyncio: Python 3.12 removed asyncore, the driver's old default."""
    try:
        from cassandra.io.libevreactor import LibevConnection

        return LibevConnection
    except Exception:  # noqa: BLE001 - DependencyException / ImportError
        from cassandra.io.asyncioreactor import AsyncioConnection

        return AsyncioConnection


class Cassandra(Connector):
    kind, label, category = "cassandra", "Apache Cassandra / ScyllaDB", CAT
    description = "Cassandra, ScyllaDB, Astra."
    capabilities = {"records", "write", "browse"}
    requires = ["cassandra-driver"]
    target_label = "Table"
    scan_kind = "tables"
    query_label = "CQL WHERE condition (optional)"
    fields = [field("contact_points", "Contact points", required=True, placeholder="node1,node2"),
              field("port", "Port", "number", default=9042),
              field("keyspace", "Keyspace", required=True),
              field("local_dc", "Local data center", section=ADV),
              field("consistency", "Consistency", "select", section=ADV, default="LOCAL_QUORUM",
                    options=["ONE", "LOCAL_ONE", "LOCAL_QUORUM", "QUORUM", "ALL"]),
              field("username", "User name", section="Authentication"),
              field("password", "Password", "password", section="Authentication", secret=True),
              field("ca_cert", "CA certificate (PEM, for TLS)", "file", section="Authentication", secret=False, accept=".pem,.crt")]

    def __init__(self, cfg, storage=None):
        super().__init__(cfg, storage)
        self._session = self._cluster = None

    @property
    def session(self):
        if self._session is None:
            require("cassandra", "cassandra-driver")
            from cassandra.auth import PlainTextAuthProvider
            from cassandra.cluster import Cluster
            from cassandra.query import dict_factory

            kw: dict[str, Any] = {"port": int(self.s.get("port") or 9042), "connection_class": cassandra_connection_class()}
            if self.s.get("username"):
                kw["auth_provider"] = PlainTextAuthProvider(self.s["username"], self.s.get("password"))
            if self.s.get("local_dc"):
                from cassandra.policies import DCAwareRoundRobinPolicy

                kw["load_balancing_policy"] = DCAwareRoundRobinPolicy(local_dc=self.s["local_dc"])
            if self.s.get("ca_cert"):
                import ssl

                ctx = ssl.create_default_context(cadata=self.s["ca_cert"])
                kw["ssl_context"] = ctx
            self._cluster = Cluster([h.strip() for h in str(self.s.get("contact_points")).split(",") if h.strip()], **kw)
            self._session = self._cluster.connect(self.s.get("keyspace") or None)
            self._session.row_factory = dict_factory
            from cassandra import ConsistencyLevel

            self._session.default_consistency_level = getattr(ConsistencyLevel, self.s.get("consistency") or "LOCAL_QUORUM")
        return self._session

    def close(self):
        if self._cluster is not None:
            self._cluster.shutdown()
            self._cluster = self._session = None

    def test(self):
        return timed(lambda: {"server": self.session.execute("SELECT release_version FROM system.local").one()["release_version"]})

    def browse(self, path=None):
        meta = self.session.cluster.metadata.keyspaces[self.s["keyspace"]]
        parts = [p for p in (path or "").split("/") if p]
        if not parts:
            return [{"name": t, "kind": "table", "path": t, "target": t} for t in sorted(meta.tables)]
        t = meta.tables[parts[0]]
        pk = {c.name for c in t.partition_key}
        return [{"name": c, "kind": "column", "path": f"{parts[0]}/{c}", "detail": f"{col.cql_type}{' (partition key)' if c in pk else ''}"}
                for c, col in t.columns.items()]

    def partitions(self, spec):
        t = self.session.cluster.metadata.keyspaces[self.s["keyspace"]].tables.get(spec.get("target"))
        if t is None:
            raise ConnectorError(f"table {spec.get('target')!r} not found")
        pk = [c.name for c in t.partition_key]
        est = 0
        try:
            r = self.session.execute("SELECT partitions_count FROM system.size_estimates WHERE keyspace_name=%s AND table_name=%s",
                                     (self.s["keyspace"], spec["target"]))
            est = sum(x["partitions_count"] for x in r)
        except Exception:  # noqa: BLE001
            pass
        n = max(1, min(4096, math.ceil(est / max(1, int(spec.get("page_size") or 1000))))) if est else 16
        lo, hi = -(2 ** 63), 2 ** 63 - 1
        step = (hi - lo) // n
        bounds = [lo + i * step for i in range(n)] + [hi]
        return [{"t": spec["target"], "pk": pk, "lo": bounds[i], "hi": bounds[i + 1], "first": i == 0, "w": spec.get("filter") or None,
                 "c": spec.get("columns") or None} for i in range(n)]

    def read(self, part):
        tok = f"token({', '.join(part['pk'])})"
        cols = ", ".join(part["c"]) if part.get("c") else "*"
        cond = f"{tok} >= %s AND {tok} <= %s" if part.get("first") else f"{tok} > %s AND {tok} <= %s"
        where = f"{cond} AND {part['w']} ALLOW FILTERING" if part.get("w") else cond
        q = f"SELECT {cols} FROM {part['t']} WHERE {where}" + (f" LIMIT {int(part['limit'])}" if part.get("limit") else "")
        return [to_jsonable(r) for r in self.session.execute(q, (part["lo"], part["hi"]))]

    def sample(self, spec, limit=20):
        cols = ", ".join(spec["columns"]) if spec.get("columns") else "*"
        return [to_jsonable(r) for r in self.session.execute(f"SELECT {cols} FROM {spec['target']} LIMIT {int(limit)}")]

    def _create(self, name, rows, key):
        if not key:
            raise ConnectorError(f"table {name!r} does not exist: set key (the primary key columns) to create it")
        sample: dict = {}
        for r in rows:
            for k, v in r.items():
                if sample.get(k) is None:
                    sample[k] = v
        typ = lambda v: ("boolean" if isinstance(v, bool) else "bigint" if isinstance(v, int) else "double" if isinstance(v, float)  # noqa: E731
                         else "text")
        cols = ", ".join(f'"{k}" {typ(v)}' for k, v in sample.items())
        self.session.execute(f'CREATE TABLE IF NOT EXISTS {name} ({cols}, PRIMARY KEY ({", ".join(chr(34) + k + chr(34) for k in key)}))')
        self.session.cluster.refresh_table_metadata(self.s["keyspace"], name)
        return self.session.cluster.metadata.keyspaces[self.s["keyspace"]].tables.get(name)

    def write(self, spec, rows):
        if not rows:
            return 0
        t = self.session.cluster.metadata.keyspaces[self.s["keyspace"]].tables.get(spec.get("target"))
        if t is None:
            if not bool_setting(spec.get("create_if_missing"), True):
                raise ConnectorError(f"table {spec.get('target')!r} not found")
            t = self._create(spec["target"], rows, list(spec.get("key") or []))
        cols = [c for c in t.columns if any(c in r for r in rows)]
        quoted = ", ".join(f'"{c}"' for c in cols)
        stmt = self.session.prepare(f"INSERT INTO {spec['target']} ({quoted}) VALUES ({', '.join('?' for _ in cols)})")
        from cassandra.concurrent import execute_concurrent_with_args

        val = lambda v: json.dumps(v, ensure_ascii=False, default=str) if isinstance(v, (dict, list)) else v  # noqa: E731
        execute_concurrent_with_args(self.session, stmt, [tuple(val(r.get(c)) for c in cols) for r in rows], concurrency=32)
        return len(rows)


# ====================================================================== DynamoDB

class DynamoDB(Connector):
    kind, label, category = "dynamodb", "Amazon DynamoDB", CAT
    description = "Amazon DynamoDB (also DynamoDB Local)."
    capabilities = {"records", "write", "browse"}
    requires = ["boto3"]
    target_label = "Table"
    scan_kind = "tables"
    query_label = "Filter expression (optional)"
    fields = [field("region", "Region"),
              field("endpoint_url", "Endpoint URL", section=ADV, help="Only for DynamoDB Local, Alternator or a VPC endpoint"),
              field("access_key", "Access key ID", section="Authentication", help="Empty: the nodes' IAM role / environment"),
              field("secret_key", "Secret access key", "password", section="Authentication", secret=True),
              field("session_token", "Session token", "password", section="Authentication", secret=True)]

    def _client(self, what="resource"):
        boto3 = require("boto3")
        kw = {"region_name": self.s.get("region") or "us-east-1"}
        if self.s.get("endpoint_url"):
            kw["endpoint_url"] = self.s["endpoint_url"]
        if self.s.get("access_key"):
            kw.update(aws_access_key_id=self.s["access_key"], aws_secret_access_key=self.s.get("secret_key"),
                      aws_session_token=self.s.get("session_token") or None)
        return getattr(boto3, what)("dynamodb", **kw)

    def test(self):
        return timed(lambda: {"tables": len(self._client("client").list_tables(Limit=100).get("TableNames", []))})

    def browse(self, path=None):
        if path:
            t = self._client("client").describe_table(TableName=path)["Table"]
            return [{"name": a["AttributeName"], "kind": "key", "path": f"{path}/{a['AttributeName']}", "detail": a["KeyType"]} for a in t["KeySchema"]]
        names, kw = [], {}
        c = self._client("client")
        while True:
            r = c.list_tables(**kw)
            names += r.get("TableNames", [])
            if "LastEvaluatedTableName" not in r:
                break
            kw["ExclusiveStartTableName"] = r["LastEvaluatedTableName"]
        return [{"name": n, "kind": "table", "path": n, "target": n} for n in names]

    def partitions(self, spec):
        t = self._client("client").describe_table(TableName=spec["target"])["Table"]
        n = max(1, min(1000, math.ceil((t.get("ItemCount") or 0) / max(1, int(spec.get("page_size") or 1000)))))
        return [{"t": spec["target"], "seg": i, "segs": n, "f": spec.get("filter") or None} for i in range(n)]

    def read(self, part):
        table = self._client().Table(part["t"])
        kw: dict[str, Any] = {"Segment": part["seg"], "TotalSegments": part["segs"]}
        if part.get("f"):
            from boto3.dynamodb.conditions import Attr  # noqa: F401 - documented use

            kw["FilterExpression"] = part["f"]
        rows = []
        while True:
            r = table.scan(**kw)
            rows += r.get("Items", [])
            if part.get("limit") and len(rows) >= int(part["limit"]):
                return to_jsonable(rows[: int(part["limit"])])
            if "LastEvaluatedKey" not in r:
                return to_jsonable(rows)
            kw["ExclusiveStartKey"] = r["LastEvaluatedKey"]

    def sample(self, spec, limit=20):
        return to_jsonable(self._client().Table(spec["target"]).scan(Limit=limit).get("Items", []))

    def _ensure_table(self, name, key, sample):
        c = self._client("client")
        try:
            c.describe_table(TableName=name)
            return
        except c.exceptions.ResourceNotFoundException:
            pass
        if not key:
            raise ConnectorError(f"table {name!r} does not exist: set key (partition key[, sort key]) to create it")
        attr_type = lambda v: "N" if isinstance(v, (int, float)) and not isinstance(v, bool) else "S"  # noqa: E731
        c.create_table(TableName=name, BillingMode="PAY_PER_REQUEST",
                       KeySchema=[{"AttributeName": k, "KeyType": "HASH" if i == 0 else "RANGE"} for i, k in enumerate(key[:2])],
                       AttributeDefinitions=[{"AttributeName": k, "AttributeType": attr_type(sample.get(k))} for k in key[:2]])
        c.get_waiter("table_exists").wait(TableName=name)

    def write(self, spec, rows):
        if not rows:
            return 0
        if bool_setting(spec.get("create_if_missing"), True):
            self._ensure_table(spec["target"], list(spec.get("key") or []), rows[0])
        table = self._client().Table(spec["target"])
        with table.batch_writer(overwrite_by_pkeys=spec.get("key") or None) as b:
            for r in rows:
                b.put_item(Item=json.loads(json.dumps(r, default=str), parse_float=Decimal))
        return len(rows)


# ====================================================================== Neo4j

class Neo4j(Connector):
    kind, label, category = "neo4j", "Neo4j", CAT
    description = "Neo4j and AuraDB: nodes by label or Cypher."
    capabilities = {"records", "write", "browse"}
    requires = ["neo4j"]
    target_label = "Node label"
    scan_kind = "collections"
    query_label = "Cypher query returning rows (ORDER BY for stable pages)"
    url_scheme, url_example = "neo4j", "neo4j://host:7687  (neo4j+s:// for TLS)"
    fields = [field("url", "Server URI", required=True, placeholder=url_example),
              field("database", "Database", default="neo4j"),
              field("username", "User name", section="Authentication", default="neo4j"),
              field("password", "Password", "password", section="Authentication", secret=True)]

    def url_mode(self):
        return False

    def __init__(self, cfg, storage=None):
        super().__init__(cfg, storage)
        self._d = None

    @property
    def driver(self):
        if self._d is None:
            neo4j = require("neo4j")
            self._d = neo4j.GraphDatabase.driver(self.s["url"], auth=(self.s.get("username"), self.s.get("password")) if self.s.get("username") else None)
        return self._d

    def close(self):
        if self._d is not None:
            self._d.close()
            self._d = None

    def run(self, cypher: str, **params) -> list[dict]:
        with self.driver.session(database=self.s.get("database") or None) as s:
            return [to_jsonable(self._plain(r.data())) for r in s.run(cypher, **params)]

    @staticmethod
    def _plain(d):
        return d

    def test(self):
        def go():
            self.driver.verify_connectivity()
            return {}
        return timed(go)

    def browse(self, path=None):
        if not path:
            labels = [r["label"] for r in self.run("CALL db.labels() YIELD label RETURN label ORDER BY label")]
            return [{"name": lbl, "kind": "label", "path": lbl, "target": lbl} for lbl in labels]
        keys = self.run(f"MATCH (n:`{path}`) WITH n LIMIT 100 UNWIND keys(n) AS k RETURN DISTINCT k ORDER BY k")
        return [{"name": r["k"], "kind": "property", "path": f"{path}/{r['k']}"} for r in keys]

    def _query(self, spec) -> str:
        if spec.get("query"):
            return str(spec["query"]).strip().rstrip(";")
        return f"MATCH (n:`{spec['target']}`) RETURN n {{.*, _id: elementId(n)}} AS row ORDER BY elementId(n)"

    def partitions(self, spec):
        q = self._query(spec)
        n = self.run(f"CALL {{ {q} }} RETURN count(*) AS n")[0]["n"]
        size = max(1, int(spec.get("page_size") or 1000))
        return [{"q": q, "skip": s, "lim": size, "label": bool(not spec.get("query"))} for s in range(0, n, size)]

    def read(self, part):
        rows = self.run(f"{part['q']} SKIP $s LIMIT $l", s=part["skip"], l=int(part.get("limit") or part["lim"]))
        return [r["row"] for r in rows] if part.get("label") else rows

    def sample(self, spec, limit=20):
        rows = self.run(f"{self._query(spec)} LIMIT $l", l=limit)
        return [r["row"] for r in rows] if not spec.get("query") else rows

    def write(self, spec, rows):
        key = list(spec.get("key") or [])
        label = spec.get("target")
        if not label:
            raise ConnectorError("set the node label (target)")
        if key:
            match = ", ".join(f"`{k}`: row.`{k}`" for k in key)
            q = f"UNWIND $rows AS row MERGE (n:`{label}` {{{match}}}) SET n += row"
        else:
            q = f"UNWIND $rows AS row CREATE (n:`{label}`) SET n = row"
        clean = [{k: (json.dumps(v, default=str) if isinstance(v, dict) else v) for k, v in r.items()} for r in rows]
        with self.driver.session(database=self.s.get("database") or None) as s:
            s.run(q, rows=clean).consume()
        return len(rows)


CONNECTORS = [MongoDB, Redis, Cassandra, DynamoDB, Neo4j]
