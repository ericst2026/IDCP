"""Search engines over their REST API (no extra driver): Elasticsearch 7/8/9, OpenSearch 1/2/3, Apache Solr.

Elasticsearch/OpenSearch reads use *sliced scroll*: the index is split into N slices (by document id hash),
each slice is one item and is read completely by one worker, so pages never overlap or shift.
"""

from __future__ import annotations

import hashlib
import json
import math
import re

from .base import Connector, ConnectorError, bool_setting, field, json_value, key_of, require, timed

CAT = "Search"
AUTH = "Authentication"


def _http_fields(default_url: str) -> list[dict]:
    return [field("url", "Server URL", required=True, placeholder=default_url, help="Several nodes: separate with commas (the first that answers is used)"),
            field("auth", "Authentication", "select", section=AUTH, default="basic",
                  options=[{"value": "none", "label": "None"}, {"value": "basic", "label": "User name and password"},
                           {"value": "api_key", "label": "API key"}, {"value": "bearer", "label": "Bearer token"}]),
            field("username", "User name", section=AUTH, show_if={"auth": "basic"}),
            field("password", "Password", "password", section=AUTH, secret=True, show_if={"auth": "basic"}),
            field("api_key", "API key (base64 id:key)", "password", section=AUTH, secret=True, show_if={"auth": "api_key"}),
            field("token", "Token", "password", section=AUTH, secret=True, show_if={"auth": "bearer"}),
            field("verify_tls", "Verify TLS certificate", "boolean", section=AUTH, default=True),
            field("ca_cert", "CA certificate (PEM)", "file", section=AUTH, accept=".pem,.crt")]


class _Http(Connector):
    def __init__(self, cfg, storage=None):
        super().__init__(cfg, storage)
        self._c = None

    def url_mode(self):
        return False

    @property
    def http(self):
        if self._c is None:
            httpx = require("httpx")
            headers = {"Content-Type": "application/json"}
            auth = None
            mode = self.s.get("auth") or "none"
            if mode == "basic" and self.s.get("username"):
                auth = (self.s["username"], self.s.get("password") or "")
            elif mode == "api_key" and self.s.get("api_key"):
                headers["Authorization"] = f"ApiKey {self.s['api_key']}"
            elif mode == "bearer" and self.s.get("token"):
                headers["Authorization"] = f"Bearer {self.s['token']}"
            verify: object = bool_setting(self.s.get("verify_tls"), True)
            if self.s.get("ca_cert"):
                import ssl

                verify = ssl.create_default_context(cadata=self.s["ca_cert"])
            base = str(self.s.get("url") or "").split(",")[0].strip().rstrip("/")
            if not base:
                raise ConnectorError("set the server URL")
            self._c = httpx.Client(base_url=base, headers=headers, auth=auth, verify=verify, timeout=60)
        return self._c

    def close(self):
        if self._c is not None:
            self._c.close()
            self._c = None

    def call(self, method: str, path: str, **kw):
        r = self.http.request(method, path, **kw)
        if r.status_code >= 400:
            raise ConnectorError(f"{method} {path}: HTTP {r.status_code}: {r.text[:300]}")
        return r.json() if r.content else {}


class Elasticsearch(_Http):
    kind, label, category = "elasticsearch", "Elasticsearch", CAT
    description = "Elasticsearch 7, 8, 9 and Elastic Cloud."
    capabilities = {"records", "write", "browse", "incremental"}
    requires = ["httpx"]
    target_label = "Index (or pattern)"
    query_label = "Query DSL (JSON), e.g. {\"match\": {\"status\": \"paid\"}}"
    fields = _http_fields("http://elasticsearch:9200")

    def test(self):
        return timed(lambda: {"server": self.call("GET", "/").get("version", {}).get("number")})

    def browse(self, path=None):
        if not path:
            rows = self.call("GET", "/_cat/indices", params={"format": "json", "h": "index,docs.count,store.size"})
            return [{"name": r["index"], "kind": "index", "path": r["index"], "target": r["index"],
                     "detail": f"{r.get('docs.count')} docs, {r.get('store.size')}"} for r in sorted(rows, key=lambda r: r["index"]) if not r["index"].startswith(".")]
        m = self.call("GET", f"/{path}/_mapping")
        props = next(iter(m.values()), {}).get("mappings", {}).get("properties", {})
        return [{"name": k, "kind": "field", "path": f"{path}/{k}", "detail": v.get("type", "object")} for k, v in props.items()]

    def _query(self, spec) -> dict:
        q = json_value(spec.get("query") or spec.get("filter")) or {"match_all": {}}
        if isinstance(q, str):
            q = {"query_string": {"query": q}}
        if isinstance(q, dict) and "query" in q and len(q) == 1:
            q = q["query"]
        wm, since, until = spec.get("watermark_field"), spec.get("since"), spec.get("until")
        rng = {**({"gt": since} if since is not None else {}), **({"lte": until} if until is not None else {})}
        if wm and rng:
            q = {"bool": {"must": [q], "filter": [{"range": {wm: rng}}]}}
        return q

    def max_watermark(self, spec):
        r = self.call("POST", f"/{spec['target']}/_search", json={"size": 0, "query": self._query({**spec, "until": None}),
                                                                   "aggs": {"m": {"max": {"field": spec["watermark_field"]}}}})
        m = r.get("aggregations", {}).get("m", {})
        return m.get("value_as_string", m.get("value"))

    def partitions(self, spec):
        q = self._query(spec)
        n = self.call("POST", f"/{spec['target']}/_count", json={"query": q}).get("count", 0)
        if not n:
            return []
        slices = max(1, min(1024, math.ceil(n / max(1, int(spec.get("page_size") or 1000)))))
        return [{"i": spec["target"], "q": q, "s": s, "n": slices, "c": spec.get("columns") or None} for s in range(slices)]

    def read(self, part):
        body: dict = {"query": part["q"], "size": 1000, "sort": ["_doc"]}
        if part["n"] > 1:
            body["slice"] = {"id": part["s"], "max": part["n"]}
        if part.get("c"):
            body["_source"] = part["c"]
        r = self.call("POST", f"/{part['i']}/_search", params={"scroll": "5m"}, json=body)
        rows, sid = [], r.get("_scroll_id")
        try:
            while True:
                hits = r.get("hits", {}).get("hits", [])
                if not hits:
                    break
                rows += [{"_id": h["_id"], "_index": h["_index"], **(h.get("_source") or {})} for h in hits]
                if part.get("limit") and len(rows) >= int(part["limit"]):
                    return rows[: int(part["limit"])]
                r = self.call("POST", "/_search/scroll", json={"scroll": "5m", "scroll_id": sid})
                sid = r.get("_scroll_id", sid)
        finally:
            if sid:
                try:
                    self.http.request("DELETE", "/_search/scroll", json={"scroll_id": sid})
                except Exception:  # noqa: BLE001
                    pass
        return rows

    def sample(self, spec, limit=20):
        r = self.call("POST", f"/{spec['target']}/_search", json={"query": self._query(spec), "size": limit})
        return [{"_id": h["_id"], "_index": h["_index"], **(h.get("_source") or {})} for h in r["hits"]["hits"]]

    def write(self, spec, rows):
        if not rows:
            return 0
        lines = []
        for r in rows:
            doc = {k: v for k, v in r.items() if k not in ("_id", "_index")}
            rid = key_of(r, spec.get("key")) or r.get("_id")
            lines.append(json.dumps({"index": {"_index": spec["target"], **({"_id": str(rid)} if rid is not None else {})}}))
            lines.append(json.dumps(doc, ensure_ascii=False, default=str))
        res = self.http.post("/_bulk", content="\n".join(lines) + "\n", headers={"Content-Type": "application/x-ndjson"}, params={"refresh": "false"})
        if res.status_code >= 400:
            raise ConnectorError(f"bulk write failed: HTTP {res.status_code}: {res.text[:300]}")
        body = res.json()
        if body.get("errors"):
            errs = [i["index"]["error"] for i in body["items"] if i.get("index", {}).get("error")]
            raise ConnectorError(f"{len(errs)} documents failed: {json.dumps(errs[0])[:300]}")
        return len(rows)


class OpenSearch(Elasticsearch):
    kind, label = "opensearch", "OpenSearch"
    description = "OpenSearch 1-3 and Amazon OpenSearch Service."
    fields = _http_fields("https://opensearch:9200")


class Solr(_Http):
    kind, label, category = "solr", "Apache Solr", CAT
    description = "Apache Solr 8/9 collections."
    capabilities = {"stream", "write", "browse", "incremental"}
    requires = ["httpx"]
    target_label = "Collection"
    query_label = "Solr query (q), e.g. status:paid"
    fields = _http_fields("http://solr:8983/solr")

    def test(self):
        return timed(lambda: {"server": self.call("GET", "/admin/info/system", params={"wt": "json"}).get("lucene", {}).get("solr-spec-version")})

    def browse(self, path=None):
        try:   # SolrCloud
            names = self.call("GET", "/admin/collections", params={"action": "LIST", "wt": "json"}).get("collections", [])
        except ConnectorError:   # standalone Solr: cores
            names = sorted(self.call("GET", "/admin/cores", params={"action": "STATUS", "wt": "json"}).get("status", {}))
        return [{"name": c, "kind": "collection", "path": c, "target": c} for c in names]

    @staticmethod
    def _term(v) -> str:
        s = str(v)
        if re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?", s):
            s += "Z"   # Solr dates are UTC with a Z
        return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'

    def pages(self, spec):
        cursor = "*"
        size = max(1, int(spec.get("page_size") or 1000))
        q = spec.get("query") or "*:*"
        fq = []
        if spec.get("watermark_field") and spec.get("since") is not None:
            fq.append(f"{spec['watermark_field']}:{{{self._term(spec['since'])} TO *]")
        pages = 0
        while True:
            r = self.call("GET", f"/{spec['target']}/select", params={"q": q, "fq": fq, "rows": size, "sort": "id asc", "cursorMark": cursor, "wt": "json"})
            docs = r.get("response", {}).get("docs", [])
            if docs:
                yield docs
            pages += 1
            nxt = r.get("nextCursorMark")
            if not docs or nxt == cursor or (spec.get("max_pages") and pages >= int(spec["max_pages"])):
                return
            cursor = nxt

    def write(self, spec, rows):
        self.call("POST", f"/{spec['target']}/update", params={"commitWithin": 5000}, json=rows)
        return len(rows)


def stable_id(value) -> str:
    return hashlib.sha1(str(value).encode()).hexdigest()


CONNECTORS = [Elasticsearch, OpenSearch, Solr]
