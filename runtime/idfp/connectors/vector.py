"""Vector databases. Rows look like {id, vector, document?, ...payload fields}.

Writing: `key` names the id field (strings that aren't valid ids become a stable UUID), `vector_field` the
embedding (default "vector"). PostgreSQL + pgvector works through the PostgreSQL connector.
"""

from __future__ import annotations

import json
import uuid

from .base import Connector, ConnectorError, bool_setting, field, json_value, key_of, require, timed, to_jsonable

CAT = "Vector databases"
AUTH = "Authentication"
NS = uuid.UUID("6f1b5a1e-3c55-4c55-9a4c-1df9f0d6a001")


def point_id(value, numeric_ok=True):
    if value is None:
        return str(uuid.uuid4())
    if numeric_ok and isinstance(value, int) and value >= 0:
        return value
    s = str(value)
    try:
        return str(uuid.UUID(s))
    except ValueError:
        return str(uuid.uuid5(NS, s))


def _split(row: dict, spec: dict):
    vf = spec.get("vector_field") or "vector"
    key = spec.get("key") or []
    key = [key] if isinstance(key, str) else list(key)
    rid = row.get(key[0]) if len(key) == 1 else key_of(row, key) if key else row.get("id")
    vec = row.get(vf)
    payload = {k: v for k, v in row.items() if k != vf}   # original id fields stay in the payload
    return rid, vec, payload


# ====================================================================== Qdrant (REST)

class Qdrant(Connector):
    kind, label, category = "qdrant", "Qdrant", CAT
    description = "Qdrant, self-hosted or Cloud."
    capabilities = {"records", "write", "browse"}
    requires = ["httpx"]
    target_label = "Collection"
    scan_kind = "collections"
    query_label = "Filter (JSON, Qdrant filter syntax)"
    fields = [field("url", "URL", required=True, placeholder="http://qdrant:6333"),
              field("api_key", "API key", "password", section=AUTH, secret=True),
              field("with_vectors", "Read vectors too", "boolean", section="Options", default=False),
              field("distance", "Distance for new collections", "select", section="Options", default="Cosine",
                    options=["Cosine", "Dot", "Euclid", "Manhattan"])]

    def url_mode(self):
        return False

    def __init__(self, cfg, storage=None):
        super().__init__(cfg, storage)
        self._c = None

    @property
    def http(self):
        if self._c is None:
            httpx = require("httpx")
            h = {"api-key": self.s["api_key"]} if self.s.get("api_key") else {}
            self._c = httpx.Client(base_url=str(self.s.get("url")).rstrip("/"), headers=h, timeout=60)
        return self._c

    def close(self):
        if self._c is not None:
            self._c.close()
            self._c = None

    def call(self, method, path, **kw):
        r = self.http.request(method, path, **kw)
        if r.status_code >= 400:
            raise ConnectorError(f"{method} {path}: HTTP {r.status_code}: {r.text[:300]}")
        return r.json().get("result")

    def test(self):
        return timed(lambda: {"collections": len(self.call("GET", "/collections")["collections"])})

    def browse(self, path=None):
        if not path:
            return [{"name": c["name"], "kind": "collection", "path": c["name"], "target": c["name"]} for c in self.call("GET", "/collections")["collections"]]
        info = self.call("GET", f"/collections/{path}")
        return [{"name": "points", "kind": "info", "path": path, "detail": str(info.get("points_count"))},
                {"name": "vectors", "kind": "info", "path": path, "detail": json.dumps(info.get("config", {}).get("params", {}).get("vectors"))}]

    def _filter(self, spec):
        f = json_value(spec.get("filter") or spec.get("query")) or None
        wm, since = spec.get("watermark_field"), spec.get("since")
        if wm and since is not None:
            cond = {"key": wm, "range": {"gt": since}}
            f = {**(f or {}), "must": [*((f or {}).get("must") or []), cond]}
        return f

    def partitions(self, spec):
        """One pass over ids only, remembering where every page starts."""
        size = max(1, int(spec.get("page_size") or 1000))
        f = self._filter(spec)
        starts, offset = [], None
        while True:
            body = {"limit": size, "with_payload": False, "with_vector": False, **({"filter": f} if f else {}), **({"offset": offset} if offset is not None else {})}
            r = self.call("POST", f"/collections/{spec['target']}/points/scroll", json=body)
            if not r["points"]:
                break
            starts.append(r["points"][0]["id"])
            offset = r.get("next_page_offset")
            if offset is None:
                break
        return [{"t": spec["target"], "o": s, "lim": size, "f": f} for s in starts]

    def read(self, part):
        body = {"limit": int(part.get("limit") or part["lim"]), "offset": part["o"], "with_payload": True,
                "with_vector": bool_setting(self.s.get("with_vectors")), **({"filter": part["f"]} if part.get("f") else {})}
        r = self.call("POST", f"/collections/{part['t']}/points/scroll", json=body)
        return [{"id": p["id"], **(p.get("payload") or {}), **({"vector": p["vector"]} if p.get("vector") is not None else {}), "_point_id": p["id"]}
                for p in r["points"]]

    def sample(self, spec, limit=20):
        return self.read({"t": spec["target"], "o": None, "lim": limit, "f": self._filter(spec)})

    def write(self, spec, rows):
        if not rows:
            return 0
        pts = []
        for r in rows:
            rid, vec, payload = _split(r, spec)
            if vec is None:
                raise ConnectorError(f"row has no {spec.get('vector_field') or 'vector'!r} field")
            pts.append({"id": point_id(rid), "vector": vec, "payload": to_jsonable(payload)})
        exists = self.http.get(f"/collections/{spec['target']}").status_code == 200
        if not exists:
            vec = pts[0]["vector"]
            params = {"size": len(vec), "distance": self.s.get("distance") or "Cosine"} if isinstance(vec, list) else {
                k: {"size": len(v), "distance": self.s.get("distance") or "Cosine"} for k, v in vec.items()}
            self.http.put(f"/collections/{spec['target']}", json={"vectors": params})
        self.call("PUT", f"/collections/{spec['target']}/points", params={"wait": "true"}, json={"points": pts})
        return len(pts)


# ====================================================================== Milvus / Zilliz

class Milvus(Connector):
    kind, label, category = "milvus", "Milvus / Zilliz Cloud", CAT
    description = "Milvus 2.4+ and Zilliz Cloud."
    capabilities = {"stream", "write", "browse"}
    requires = ["pymilvus"]
    target_label = "Collection"
    scan_kind = "collections"
    query_label = "Boolean filter expression, e.g. year > 2020"
    fields = [field("uri", "URI", required=True, placeholder="http://milvus:19530"),
              field("db_name", "Database", default="default"),
              field("token", "Token (user:password or API key)", "password", section=AUTH, secret=True)]

    def url_mode(self):
        return False

    def __init__(self, cfg, storage=None):
        super().__init__(cfg, storage)
        self._c = None

    @property
    def client(self):
        if self._c is None:
            pm = require("pymilvus")
            self._c = pm.MilvusClient(uri=self.s.get("uri"), token=self.s.get("token") or "", db_name=self.s.get("db_name") or "default")
        return self._c

    def close(self):
        if self._c is not None:
            self._c.close()
            self._c = None

    def test(self):
        return timed(lambda: {"collections": len(self.client.list_collections())})

    def browse(self, path=None):
        if not path:
            return [{"name": c, "kind": "collection", "path": c, "target": c} for c in self.client.list_collections()]
        d = self.client.describe_collection(path)
        return [{"name": f["name"], "kind": "field", "path": f"{path}/{f['name']}", "detail": str(f.get("type"))} for f in d.get("fields", [])]

    def pages(self, spec):
        expr = spec.get("query") or spec.get("filter") or ""
        if spec.get("watermark_field") and spec.get("since") is not None:
            since = spec["since"]
            cond = f"{spec['watermark_field']} > {json.dumps(since)}"
            expr = f"({expr}) and {cond}" if expr else cond
        it = self.client.query_iterator(spec["target"], batch_size=max(1, int(spec.get("page_size") or 1000)), filter=expr,
                                        output_fields=spec.get("columns") or ["*"])
        n = 0
        try:
            while True:
                page = it.next()
                if not page:
                    return
                yield to_jsonable([dict(r) for r in page])
                n += 1
                if spec.get("max_pages") and n >= int(spec["max_pages"]):
                    return
        finally:
            it.close()

    def write(self, spec, rows):
        """Upsert rows. A missing collection is created: primary key = `key` (default "id"), the vector field sized from the
        first row, and every other field stored as a dynamic field."""
        if not rows:
            return 0
        vf = spec.get("vector_field") or "vector"
        key = spec.get("key") or ["id"]
        pk = key[0] if isinstance(key, list) else key
        if any(r.get(vf) is None for r in rows):
            raise ConnectorError(f"every row needs a {vf!r} field")
        if not self.client.has_collection(spec["target"]):
            first = rows[0].get(pk)
            self.client.create_collection(spec["target"], dimension=len(rows[0][vf]), primary_field_name=pk, vector_field_name=vf,
                                          id_type="int" if isinstance(first, int) else "string", max_length=512, auto_id=False,
                                          enable_dynamic_field=True, metric_type=spec.get("metric") or "COSINE")
        data = [to_jsonable({**r, pk: r.get(pk) if isinstance(r.get(pk), int) else str(r.get(pk))}) for r in rows]
        self.client.upsert(spec["target"], data)
        return len(rows)


# ====================================================================== Weaviate

WV_RESERVED = {"id", "_id", "_additional"}   # Weaviate property names a row may not use: stored as source_<name>


class Weaviate(Connector):
    kind, label, category = "weaviate", "Weaviate", CAT
    description = "Weaviate 1.23+, self-hosted or Cloud."
    capabilities = {"stream", "write", "browse"}
    requires = ["weaviate-client"]
    target_label = "Collection"
    scan_kind = "collections"
    fields = [field("http_host", "HTTP host", required=True, placeholder="weaviate"),
              field("http_port", "HTTP port", "number", default=8080),
              field("grpc_host", "gRPC host", placeholder="(same as HTTP host)"),
              field("grpc_port", "gRPC port", "number", default=50051),
              field("secure", "Use TLS", "boolean", default=False),
              field("api_key", "API key", "password", section=AUTH, secret=True)]

    def __init__(self, cfg, storage=None):
        super().__init__(cfg, storage)
        self._c = None

    @property
    def client(self):
        if self._c is None:
            wv = require("weaviate", "weaviate-client")
            from weaviate.classes.init import Auth

            sec = bool_setting(self.s.get("secure"))
            self._c = wv.connect_to_custom(http_host=self.s["http_host"], http_port=int(self.s.get("http_port") or 8080), http_secure=sec,
                                           grpc_host=self.s.get("grpc_host") or self.s["http_host"], grpc_port=int(self.s.get("grpc_port") or 50051),
                                           grpc_secure=sec, auth_credentials=Auth.api_key(self.s["api_key"]) if self.s.get("api_key") else None)
        return self._c

    def close(self):
        if self._c is not None:
            self._c.close()
            self._c = None

    def test(self):
        return timed(lambda: {"ready": self.client.is_ready()})

    def browse(self, path=None):
        return [{"name": n, "kind": "collection", "path": n, "target": n} for n in self.client.collections.list_all()]

    def pages(self, spec):
        coll = self.client.collections.get(spec["target"])
        size = max(1, int(spec.get("page_size") or 1000))
        page, n = [], 0
        for o in coll.iterator(include_vector=bool(spec.get("with_vectors"))):
            props = to_jsonable(o.properties)
            back = {k[len("source_"):]: props.pop(k) for k in [k for k in props if k[len("source_"):] in WV_RESERVED and k.startswith("source_")]}
            vec = o.vector.get("default") if isinstance(o.vector, dict) else o.vector
            page.append({"id": back.pop("id", str(o.uuid)), **back, **props, "_uuid": str(o.uuid), **({"vector": vec} if vec else {})})
            if len(page) >= size:
                yield page
                page, n = [], n + 1
                if spec.get("max_pages") and n >= int(spec["max_pages"]):
                    return
        if page:
            yield page

    def write(self, spec, rows):
        coll = self.client.collections.get(spec["target"])
        with coll.batch.dynamic() as b:
            for r in rows:
                rid, vec, payload = _split(r, spec)
                props = {(f"source_{k}" if k in WV_RESERVED else k): v for k, v in to_jsonable(payload).items()}
                b.add_object(properties=props, vector=vec, uuid=point_id(rid, numeric_ok=False))
        failed = coll.batch.failed_objects
        if failed:
            raise ConnectorError(f"{len(failed)} objects failed: {failed[0].message}")
        return len(rows)


# ====================================================================== Pinecone

class Pinecone(Connector):
    kind, label, category = "pinecone", "Pinecone", CAT
    description = "Pinecone serverless indexes."
    capabilities = {"stream", "write", "browse"}
    requires = ["pinecone"]
    target_label = "Index"
    scan_kind = "collections"
    fields = [field("api_key", "API key", "password", section=AUTH, secret=True, required=True),
              field("namespace", "Namespace", default="")]

    def __init__(self, cfg, storage=None):
        super().__init__(cfg, storage)
        self._pc = None

    @property
    def pc(self):
        if self._pc is None:
            pinecone = require("pinecone")
            self._pc = pinecone.Pinecone(api_key=self.s.get("api_key"))
        return self._pc

    def test(self):
        return timed(lambda: {"indexes": len(self.pc.list_indexes().names())})

    def browse(self, path=None):
        return [{"name": n, "kind": "index", "path": n, "target": n} for n in self.pc.list_indexes().names()]

    def pages(self, spec):
        idx = self.pc.Index(spec["target"])
        ns = self.s.get("namespace") or ""
        n = 0
        for ids in idx.list(namespace=ns):
            vecs = idx.fetch(ids=list(ids), namespace=ns).vectors
            yield [{"id": k, "vector": list(v.values), **(v.metadata or {})} for k, v in vecs.items()]
            n += 1
            if spec.get("max_pages") and n >= int(spec["max_pages"]):
                return

    def write(self, spec, rows):
        idx = self.pc.Index(spec["target"])
        vecs = []
        for r in rows:
            rid, vec, payload = _split(r, spec)
            vecs.append({"id": str(rid), "values": vec, "metadata": {k: v for k, v in to_jsonable(payload).items() if v is not None}})
        idx.upsert(vectors=vecs, namespace=self.s.get("namespace") or "")
        return len(vecs)


# ====================================================================== Chroma

class Chroma(Connector):
    kind, label, category = "chroma", "Chroma", CAT
    description = "Chroma server."
    capabilities = {"records", "write", "browse"}
    requires = ["chromadb-client"]
    target_label = "Collection"
    scan_kind = "collections"
    fields = [field("host", "Host", required=True, placeholder="chroma"), field("port", "Port", "number", default=8000),
              field("ssl", "Use TLS", "boolean", default=False),
              field("tenant", "Tenant", section="Options", default="default_tenant"),
              field("database", "Database", section="Options", default="default_database"),
              field("token", "Auth token", "password", section=AUTH, secret=True)]

    def __init__(self, cfg, storage=None):
        super().__init__(cfg, storage)
        self._c = None

    @property
    def client(self):
        if self._c is None:
            chromadb = require("chromadb", "chromadb-client")
            headers = {"Authorization": f"Bearer {self.s['token']}"} if self.s.get("token") else None
            self._c = chromadb.HttpClient(host=self.s["host"], port=int(self.s.get("port") or 8000), ssl=bool_setting(self.s.get("ssl")),
                                          headers=headers, tenant=self.s.get("tenant") or "default_tenant",
                                          database=self.s.get("database") or "default_database")
        return self._c

    def test(self):
        return timed(lambda: {"heartbeat": self.client.heartbeat()})

    def browse(self, path=None):
        cols = self.client.list_collections()
        names = [c if isinstance(c, str) else c.name for c in cols]
        return [{"name": n, "kind": "collection", "path": n, "target": n} for n in names]

    def partitions(self, spec):
        n = self.client.get_collection(spec["target"]).count()
        size = max(1, int(spec.get("page_size") or 1000))
        return [{"t": spec["target"], "off": o, "lim": size, "w": json_value(spec.get("filter")) or None} for o in range(0, n, size)]

    def read(self, part):
        c = self.client.get_collection(part["t"])
        r = c.get(limit=int(part.get("limit") or part["lim"]), offset=part["off"], where=part.get("w") or None,
                  include=["documents", "metadatas", "embeddings"])
        embs = r.get("embeddings")
        out = []
        for i, rid in enumerate(r["ids"]):
            row = {"id": rid, "document": (r.get("documents") or [None] * len(r["ids"]))[i], **((r.get("metadatas") or [{}] * len(r["ids"]))[i] or {})}
            if embs is not None and len(embs) > i:
                row["vector"] = [float(x) for x in embs[i]]
            out.append(row)
        return out

    def write(self, spec, rows):
        c = self.client.get_or_create_collection(spec["target"])
        ids, vecs, docs, metas = [], [], [], []
        for r in rows:
            rid, vec, payload = _split(r, spec)
            ids.append(str(rid))
            vecs.append(vec)
            docs.append(payload.pop("document", None))
            metas.append({k: v for k, v in to_jsonable(payload).items() if isinstance(v, (str, int, float, bool))} or None)
        c.upsert(ids=ids, embeddings=vecs if all(v is not None for v in vecs) else None,
                 documents=docs if any(d is not None for d in docs) else None, metadatas=metas)
        return len(ids)


CONNECTORS = [Qdrant, Milvus, Weaviate, Pinecone, Chroma]
