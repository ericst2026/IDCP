"""Data hubs and catalogs.

    DataHub (datahubproject.io / Acryl)   metadata catalog: datasets, schemas, owners, tags as rows; and the actual
                                          rows of a catalogued dataset, read through the data source registered for
                                          its platform (platform map, e.g. {"postgres": "warehouse-pg"})
    CKAN                                  open-data portals (data.gov, data.europa.eu, ...): resources as files,
                                          DataStore tables as paged rows
    Data Package                          Frictionless data packages (datahub.io/core/..., any datapackage.json)
Hugging Face Hub datasets are in files.py.
"""

from __future__ import annotations

import csv
import io
import json
import posixpath
from urllib.parse import urljoin

from .base import Connector, ConnectorError, bool_setting, field, json_value, require, timed, to_jsonable

CAT = "Data hubs & catalogs"
AUTH = "Authentication"


def _client(base: str, headers: dict | None = None, verify=True):
    httpx = require("httpx")
    return httpx.Client(base_url=base.rstrip("/"), headers=headers or {}, timeout=60, follow_redirects=True, verify=verify)


def _rows_from_bytes(data: bytes, fmt: str) -> list[dict]:
    fmt = (fmt or "").lower().lstrip(".")
    if fmt in ("json", "geojson"):
        v = json.loads(data)
        if isinstance(v, dict):
            v = v.get("data") or v.get("features") or v.get("rows") or [v]
        return [r if isinstance(r, dict) else {"value": r} for r in v]
    if fmt in ("jsonl", "ndjson"):
        return [json.loads(x) for x in data.decode("utf-8-sig").splitlines() if x.strip()]
    if fmt in ("parquet",):
        pq = require("pyarrow.parquet", "pyarrow")
        return pq.read_table(io.BytesIO(data)).to_pylist()
    text = data.decode("utf-8-sig", errors="replace")
    return list(csv.DictReader(io.StringIO(text), delimiter="\t" if fmt == "tsv" else ","))


# ====================================================================== DataHub

GQL_SEARCH = """
query search($input: SearchAcrossEntitiesInput!) {
  searchAcrossEntities(input: $input) {
    start count total
    searchResults { entity { urn type
      ... on Dataset {
        name
        platform { name }
        properties { name description qualifiedName customProperties { key value } }
        editableProperties { description }
        subTypes { typeNames }
        tags { tags { tag { name } } }
        ownership { owners { owner { ... on CorpUser { username } ... on CorpGroup { name } } } }
        schemaMetadata { fields { fieldPath nativeDataType description nullable } }
      }
      ... on Dashboard { platform { name } properties { name description externalUrl } tags { tags { tag { name } } } }
      ... on Chart { platform { name } properties { name description externalUrl } tags { tags { tag { name } } } }
      ... on DataFlow { platform { name } properties { name description externalUrl } }
      ... on DataJob { properties { name description externalUrl } }
      ... on GlossaryTerm { properties { name description } }
      ... on Container { platform { name } properties { name description } }
      ... on MLModel { name platform { name } properties { description } }
    } }
  }
}"""


class DataHub(Connector):
    kind, label, category = "datahub", "DataHub (metadata catalog)", CAT
    description = "DataHub catalog: datasets, GraphQL queries, dataset rows."
    capabilities = {"records", "browse"}
    requires = ["httpx"]
    target_label = "Dataset URN or name (empty: the catalog itself)"
    query_label = "Search text (e.g. orders, * for everything) or a full GraphQL query"
    fields = [field("url", "GMS / frontend URL", required=True, placeholder="http://datahub-gms:8080  or  https://acme.acryl.io/gms"),
              field("token", "Personal access token", "password", section=AUTH, secret=True),
              field("platform_map", "Platform → data source", "textarea", section="Reading datasets",
                    placeholder='{"postgres": "warehouse-pg", "s3": "lake-s3", "kafka": "events"}',
                    help="To read a dataset's rows, its platform must map to a registered data source"),
              field("entity_types", "Entity types to search", "text", section="Reading the catalog", default="DATASET",
                    help="Comma-separated: DATASET, DASHBOARD, CHART, DATA_FLOW, DATA_JOB, GLOSSARY_TERM, CONTAINER, MLMODEL"),
              field("verify_tls", "Verify TLS certificate", "boolean", section=AUTH, default=True)]

    def __init__(self, cfg, storage=None):
        super().__init__(cfg, storage)
        self._c = None

    @property
    def http(self):
        if self._c is None:
            h = {"Content-Type": "application/json", **({"Authorization": f"Bearer {self.s['token']}"} if self.s.get("token") else {})}
            self._c = _client(str(self.s.get("url")), h, bool_setting(self.s.get("verify_tls"), True))
        return self._c

    def gql(self, query: str, variables: dict) -> dict:
        r = self.http.post("/api/graphql", json={"query": query, "variables": variables})
        if r.status_code >= 400:
            raise ConnectorError(f"DataHub GraphQL: HTTP {r.status_code}: {r.text[:300]}")
        body = r.json()
        if body.get("errors"):
            raise ConnectorError(f"DataHub GraphQL: {body['errors'][0].get('message')}")
        return body["data"]

    def types(self, spec: dict | None = None) -> list[str]:
        raw = ((spec or {}).get("options") or {}).get("entity_types") or self.s.get("entity_types") or "DATASET"
        return [t.strip().upper() for t in (raw if isinstance(raw, list) else str(raw).split(",")) if t.strip()]

    def search(self, query: str, start: int, count: int, platform: str | None = None, types: list[str] | None = None) -> dict:
        inp: dict = {"types": types or ["DATASET"], "query": query or "*", "start": start, "count": count}
        if platform:
            inp["orFilters"] = [{"and": [{"field": "platform", "values": [f"urn:li:dataPlatform:{platform}"]}]}]
        return self.gql(GQL_SEARCH, {"input": inp})["searchAcrossEntities"]

    @staticmethod
    def _row(e: dict) -> dict:
        p = e.get("properties") or {}
        return {
            "urn": e["urn"], "type": e.get("type"), "name": p.get("name") or e.get("name"), "external_url": p.get("externalUrl"), "qualified_name": p.get("qualifiedName") or e.get("name"),
            "platform": (e.get("platform") or {}).get("name"),
            "description": (e.get("editableProperties") or {}).get("description") or p.get("description"),
            "subtypes": (e.get("subTypes") or {}).get("typeNames") or [],
            "tags": [t["tag"]["name"] for t in ((e.get("tags") or {}).get("tags") or [])],
            "owners": [o["owner"].get("username") or o["owner"].get("name") for o in ((e.get("ownership") or {}).get("owners") or [])],
            "fields": [{"name": f["fieldPath"], "type": f.get("nativeDataType"), "description": f.get("description")}
                       for f in ((e.get("schemaMetadata") or {}).get("fields") or [])],
            "custom_properties": {kv["key"]: kv["value"] for kv in (p.get("customProperties") or [])},
        }

    def test(self):
        return timed(lambda: {"datasets": self.search("*", 0, 1).get("total")})

    def browse(self, path=None):
        res = self.search(path or "*", 0, 100, types=self.types())
        return [{"name": r["qualified_name"] or r["name"], "kind": "dataset", "path": r["urn"], "target": r["urn"],
                 "detail": " · ".join(x for x in (r["type"], r["platform"]) if x)} for r in (self._row(x["entity"]) for x in res["searchResults"])]

    # -------- datasets behind the catalog
    def resolve(self, target: str) -> tuple[Connector, str]:
        """Dataset URN (or name) -> (connector of the mapped data source, the dataset's name there)."""
        res = None if target.startswith("urn:") else self.search(target, 0, 1)
        if target.startswith("urn:li:dataset:"):
            inner = target[len("urn:li:dataset:("):-1]
            platform_urn, name, _env = inner.split(",", 2)
            platform = platform_urn.rsplit(":", 1)[-1]
        else:
            hits = res["searchResults"] if res else []
            if not hits:
                raise ConnectorError(f"dataset {target!r} not found in DataHub")
            row = self._row(hits[0]["entity"])
            platform, name = row["platform"], row["qualified_name"] or row["name"]
        mapping = json_value(self.s.get("platform_map")) or {}
        ds = mapping.get(platform)
        if not ds:
            raise ConnectorError(f"no data source mapped for DataHub platform {platform!r} (set 'Platform → data source')")
        if self.storage is None or ds not in getattr(self.storage, "datasources", {}):
            raise ConnectorError(f"data source {ds!r} (mapped from {platform!r}) is not available")
        from . import connect

        return connect(self.storage.datasources[ds], self.storage), name

    @staticmethod
    def _is_graphql(q) -> bool:
        q = str(q or "").lstrip()
        return q.startswith(("query", "{"))

    def partitions(self, spec):
        target = spec.get("target")
        if self._is_graphql(spec.get("query")):
            opts = spec.get("options") or {}
            return [{"gql": spec["query"], "vars": opts.get("variables") or {}, "path": opts.get("records_path") or "",
                     "count": max(1, int(spec.get("page_size") or 100))}]
        if target:
            conn, name = self.resolve(target)
            name = spec.get("options", {}).get("name") or name
            # SQL platforms: db.schema.table -> schema.table (the data source already selects the database)
            if "records" in conn.capabilities and name.count(".") >= 2 and conn.category in ("Relational databases", "Analytics & warehouses"):
                name = ".".join(name.split(".")[-2:])
            parts = conn.partitions({**spec, "target": name})
            return [{"via": conn.name, "part": p} for p in parts]
        types = self.types(spec)
        res = self.search(spec.get("query") or "*", 0, 0, types=types)
        size = max(1, min(1000, int(spec.get("page_size") or 200)))
        return [{"q": spec.get("query") or "*", "start": s, "count": size, "types": types} for s in range(0, min(res.get("total") or 0, 10000), size)]

    def _graphql_rows(self, part) -> list[dict]:
        """Any GraphQL query; rows are found at records_path (default: the first list in the result). Queries using
        $start/$count are paged until a short page."""
        from .apis import dig

        def first_list(v):
            if isinstance(v, list):
                return v
            if isinstance(v, dict):
                for x in v.values():
                    got = first_list(x)
                    if got is not None:
                        return got
            return None

        paged = "$start" in part["gql"]
        start, rows = 0, []
        while True:
            variables = {**part["vars"], **({"start": start, "count": part["count"]} if paged else {})}
            data = self.gql(part["gql"], variables)
            got = dig(data, part["path"]) if part.get("path") else first_list(data)
            got = got if isinstance(got, list) else ([got] if got else [data])
            rows += [g if isinstance(g, dict) else {"value": g} for g in got]
            if part.get("limit") and len(rows) >= int(part["limit"]):
                return rows[: int(part["limit"])]
            if not paged or len(got) < part["count"]:
                return rows
            start += part["count"]

    def read(self, part):
        if "gql" in part:
            return self._graphql_rows(part)
        if "via" in part:
            from . import connect

            conn = connect(self.storage.datasources[part["via"]], self.storage)
            return conn.read({**part["part"], **({"limit": part["limit"]} if part.get("limit") else {})})
        res = self.search(part["q"], part["start"], int(part.get("limit") or part["count"]), types=part.get("types"))
        return [self._row(x["entity"]) for x in res["searchResults"]]

    def sample(self, spec, limit=20):
        if self._is_graphql(spec.get("query")):
            return self.read({**self.partitions(spec)[0], "limit": limit})
        if spec.get("target"):
            conn, name = self.resolve(spec["target"])
            return conn.sample({**spec, "target": name}, limit)
        return self.read({"q": spec.get("query") or "*", "start": 0, "count": limit, "types": self.types(spec)})


# ====================================================================== CKAN

class Ckan(Connector):
    kind, label, category = "ckan", "CKAN open-data portal", CAT
    description = "CKAN open-data portals (data.gov, data.europa.eu, ...)."
    capabilities = {"files", "records", "browse"}
    requires = ["httpx"]
    target_label = "Resource id (rows) / dataset name (files)"
    query_label = "DataStore filters (JSON), e.g. {\"year\": 2024}"
    fields = [field("url", "Portal URL", required=True, placeholder="https://catalog.data.gov"),
              field("api_key", "API token", "password", section=AUTH, secret=True, help="Only for private datasets")]

    def __init__(self, cfg, storage=None):
        super().__init__(cfg, storage)
        self._c = None

    @property
    def http(self):
        if self._c is None:
            self._c = _client(str(self.s.get("url")), {"Authorization": self.s["api_key"]} if self.s.get("api_key") else {})
        return self._c

    def action(self, name: str, **params):
        r = self.http.get(f"/api/3/action/{name}", params={k: (json.dumps(v) if isinstance(v, (dict, list)) else v) for k, v in params.items()})
        body = r.json() if r.headers.get("content-type", "").startswith("application/json") else {}
        if r.status_code >= 400 or not body.get("success"):
            raise ConnectorError(f"CKAN {name}: HTTP {r.status_code}: {json.dumps(body.get('error') or r.text[:300])[:300]}")
        return body["result"]

    def test(self):
        return timed(lambda: {"version": self.action("status_show").get("ckan_version")})

    def browse(self, path=None):
        if not path:
            res = self.action("package_search", rows=100, sort="metadata_modified desc")
            return [{"name": p.get("title") or p["name"], "kind": "dataset", "path": p["name"], "target": p["name"],
                     "detail": f"{p.get('num_resources', 0)} resources"} for p in res["results"]]
        if path.startswith("?"):
            res = self.action("package_search", q=path[1:], rows=100)
            return [{"name": p.get("title") or p["name"], "kind": "dataset", "path": p["name"], "target": p["name"]} for p in res["results"]]
        pkg = self.action("package_show", id=path.split("/")[0])
        return [{"name": r.get("name") or r["id"], "kind": "table" if r.get("datastore_active") else "file",
                 "path": f"{pkg['name']}/{r['id']}", "target": r["id"], "detail": (r.get("format") or "").upper()} for r in pkg["resources"]]

    def list_files(self, path, include=None, exclude=None):
        from ..storage import glob_match

        pkg = self.action("package_show", id=str(path).strip("/").split("/")[0])
        out = []
        for r in pkg["resources"]:
            ext = posixpath.splitext(r.get("url") or "")[1] or (f".{r['format'].lower()}" if r.get("format") else "")
            rel = f"{(r.get('name') or r['id']).replace('/', '_')}{'' if (r.get('name') or '').lower().endswith(ext.lower()) else ext}"
            if not glob_match(rel, include) or (exclude and glob_match(rel, exclude)):
                continue
            out.append({"path": f"{pkg['name']}/{r['id']}", "rel": rel, "size": int(r.get("size") or 0),
                        "fingerprint": r.get("hash") or r.get("last_modified") or r.get("metadata_modified") or r["id"]})
        return out

    def read_bytes(self, path):
        rid = str(path).rstrip("/").split("/")[-1]
        url = self.action("resource_show", id=rid)["url"]
        r = self.http.get(url)
        if r.status_code >= 400:
            raise ConnectorError(f"download failed: HTTP {r.status_code}")
        return r.content

    def partitions(self, spec):
        rid = spec.get("target")
        if not rid:
            raise ConnectorError("set the resource id (target)")
        res = self.action("resource_show", id=rid)
        size = max(1, int(spec.get("page_size") or 1000))
        filters = json_value(spec.get("query") or spec.get("filter")) or None
        if res.get("datastore_active"):
            total = self.action("datastore_search", resource_id=rid, limit=0, **({"filters": filters} if filters else {}))["total"]
            return [{"r": rid, "off": o, "lim": size, "f": filters} for o in range(0, total, size)]
        return [{"r": rid, "download": True, "fmt": res.get("format") or posixpath.splitext(res.get("url") or "")[1]}]

    def read(self, part):
        if part.get("download"):
            rows = _rows_from_bytes(self.read_bytes(part["r"]), part.get("fmt") or "csv")
            return to_jsonable(rows[: int(part["limit"])] if part.get("limit") else rows)
        res = self.action("datastore_search", resource_id=part["r"], offset=part["off"], limit=int(part.get("limit") or part["lim"]),
                          **({"filters": part["f"]} if part.get("f") else {}))
        return [{k: v for k, v in r.items() if k != "_id"} | {"_id": r.get("_id")} for r in res["records"]]


# ====================================================================== Data Package (datahub.io, Frictionless)

class DataPackage(Connector):
    kind, label, category = "datapackage", "Data Package (datahub.io, Frictionless)", CAT
    description = "Frictionless Data Packages (datahub.io)."
    capabilities = {"files", "records", "browse"}
    stable_partitions = False
    requires = ["httpx"]
    target_label = "Resource name"
    fields = [field("url", "Package URL", required=True, placeholder="https://datahub.io/core/gdp",
                    help="A dataset page, or the URL of its datapackage.json / datapackage.yml"),
              field("token", "Access token", "password", section=AUTH, secret=True)]

    def __init__(self, cfg, storage=None):
        super().__init__(cfg, storage)
        self._c = None
        self._pkg = None
        self._url = ""

    @property
    def http(self):
        if self._c is None:
            self._c = _client("", {"Authorization": f"Bearer {self.s['token']}"} if self.s.get("token") else {})
        return self._c

    def _candidates(self) -> list[str]:
        u = str(self.s.get("url") or "").strip()
        if u.lower().endswith((".json", ".yml", ".yaml")):
            return [u]
        base = u.rstrip("/")
        # datahub.io serves its packages at <dataset>/_r/-/datapackage.yml; other hosts use datapackage.json
        return [f"{base}/datapackage.json", f"{base}/datapackage.yml", f"{base}/_r/-/datapackage.yml", f"{base}/_r/-/datapackage.json"]

    def _pkg_url(self) -> str:
        self.package()
        return self._url

    def package(self) -> dict:
        if self._pkg is None:
            status = None
            for u in self._candidates():
                r = self.http.get(u)
                status = r.status_code
                if status >= 400:
                    continue
                if u.lower().endswith((".yml", ".yaml")) or "yaml" in r.headers.get("content-type", ""):
                    import yaml

                    self._pkg = yaml.safe_load(r.text) or {}
                else:
                    self._pkg = r.json()
                self._url = str(r.url)
                break
            else:
                raise ConnectorError(f"no datapackage.json / datapackage.yml at {self.s.get('url')} (HTTP {status})")
        return self._pkg

    def _resource(self, name: str) -> dict:
        for r in self.package().get("resources", []):
            if r.get("name") == name or r.get("path") == name:
                return r
        raise ConnectorError(f"resource {name!r} not in the package")

    def _urls(self, res: dict) -> list[str]:
        paths = res.get("path") or res.get("url") or []
        paths = paths if isinstance(paths, list) else [paths]
        return [urljoin(self._pkg_url(), p) for p in paths]

    def test(self):
        return timed(lambda: {"resources": len(self.package().get("resources", []))})

    def browse(self, path=None):
        return [{"name": r.get("name"), "kind": "table" if r.get("schema") or str(r.get("format", "")).lower() in ("csv", "json") else "file",
                 "path": r.get("name"), "target": r.get("name"), "detail": (r.get("format") or "").upper()} for r in self.package().get("resources", [])]

    def list_files(self, path, include=None, exclude=None):
        from ..storage import glob_match

        out = []
        for r in self.package().get("resources", []):
            for u in self._urls(r):
                rel = posixpath.basename(u.split("?")[0])
                if glob_match(rel, include) and not (exclude and glob_match(rel, exclude)):
                    out.append({"path": u, "rel": rel, "size": int(r.get("bytes") or 0), "fingerprint": r.get("hash") or u})
        return out

    def read_bytes(self, path):
        if not str(path).startswith(("http://", "https://")):   # a resource name (from browse)
            path = self._urls(self._resource(str(path)))[0]
        r = self.http.get(path)
        if r.status_code >= 400:
            raise ConnectorError(f"download failed: HTTP {r.status_code}")
        return r.content

    def partitions(self, spec):
        names = [spec["target"]] if spec.get("target") else [r.get("name") for r in self.package().get("resources", [])]
        out = []
        for n in names:
            res = self._resource(n)
            for u in self._urls(res):
                out.append({"res": n, "u": u, "fmt": res.get("format") or posixpath.splitext(u.split("?")[0])[1]})
        return out

    def read(self, part):
        rows = _rows_from_bytes(self.read_bytes(part["u"]), part.get("fmt") or "csv")
        return to_jsonable(rows[: int(part["limit"])] if part.get("limit") else rows)


CONNECTORS = [DataHub, Ckan, DataPackage]
