"""Connector framework. A connector reaches one kind of external system (a data source).

Each connector class declares:
  kind, label, category, description      shown in the UI gallery
  fields                                  its own settings form: [{key, label, type, section, required,
                                          secret, default, options, show_if, help, placeholder}]
                                          types: text, number, password, textarea, select, boolean, file
  url_scheme                              set when the connector accepts a connection string (the UI then
                                          offers "Connection string" mode and can fill the fields from it)
  url_field                               the setting holding the connection string ("url"; MongoDB: "uri").
                                          Fields marked url_part=True are replaced by it in connection-string mode.
  capabilities                            records  (partitioned reads: partitions() + read(), replayable)
                                          stream   (sequential reads: pages(), snapshot into the run's work area)
                                          write    (write rows)    files (list/read files)    upload (write files)
                                          incremental (watermark)  browse
  destructive                             stream reads consume data (queues): acked only after the snapshot is stored
  query_label                             what "query" means for this connector (SQL, filter JSON, Cypher, ...)
  requires                                pip packages it needs (imported lazily)

and implements what its capabilities promise:
  test() -> dict
  browse(path) -> [{name, kind, path}]
  records:  partitions(spec) -> [part]; read(part) -> [row]
  stream:   pages(spec) -> iterator of [row] (the next page is requested only after the previous one is stored)
  write:    write(spec, rows) -> int
  files:    list_files(path, include, exclude) -> [{path, size, fingerprint}]; read_bytes(path) -> bytes
  upload:   write_bytes(path, data)

`spec` holds the step's read/write params: target, query, filter, columns, page_size, watermark_field,
since (last watermark), partition_by, format, include, exclude, mode, key, options.

Partitions are small JSON dicts; the platform turns each into one work item addressed as
ds://<data source>?p=<partition JSON>.
"""

from __future__ import annotations

import base64
import datetime as dt
import decimal
import json
import uuid
from typing import Any, ClassVar
from urllib.parse import quote, unquote


class ConnectorError(Exception):
    pass


def field(key: str, label: str | None = None, type: str = "text", section: str = "Connection", **kw: Any) -> dict:
    return {"key": key, "label": label or key.replace("_", " ").capitalize(), "type": type, "section": section, **kw}


def to_jsonable(value: Any) -> Any:
    """Make database values JSON-serialisable (dates, decimals, ObjectId, bytes, ...)."""
    if isinstance(value, dict):
        return {str(k): to_jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [to_jsonable(v) for v in value]
    if isinstance(value, (dt.datetime, dt.date, dt.time)):
        return value.isoformat()
    if isinstance(value, decimal.Decimal):
        return float(value)
    if isinstance(value, (bytes, bytearray, memoryview)):
        return base64.b64encode(bytes(value)).decode()
    if isinstance(value, (uuid.UUID, dt.timedelta)):
        return str(value)
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    return str(value)


def part_uri(datasource: str, part: dict) -> str:
    return f"ds://{quote(datasource, safe='')}?p={quote(json.dumps(part, sort_keys=True, default=str), safe='')}"


def is_file_part(part: dict) -> bool:
    """A file inside a file data source ({"path"} only: datasource_files, datasource_upload); every other partition
    is a page of rows (a GraphQL partition also has a "path": where the rows are in the answer)."""
    return set(part) == {"path"}


def parse_part_uri(uri: str) -> tuple[str, dict]:
    rest = uri[len("ds://"):]
    name, _, query = rest.partition("?")
    payload = query[2:] if query.startswith("p=") else "{}"
    return unquote(name), json.loads(unquote(payload))


def require(module: str, package: str | None = None):
    try:
        return __import__(module, fromlist=["_"])
    except ImportError:
        raise ConnectorError(f"driver not installed: pip install {package or module}") from None


# Every data source: who may use it in flows. Checked when a run starts (the control plane); code in a run's workers can
# read the settings of the data sources its flow names, so a sensitive one can be kept to runs admins start.
USED_BY = field("used_by", "Who may use it in flows", "select", section="Options", default="everyone",
                options=[{"value": "everyone", "label": "Everyone who runs flows"},
                         {"value": "admins", "label": "Only runs started by an admin"}],
                help="A step's code can read the settings (passwords too) of the data sources its flow names. Admins only: "
                     "runs started by others, and schedules of versions they published, cannot use this data source.")


class Connector:
    kind: ClassVar[str] = ""
    label: ClassVar[str] = ""
    category: ClassVar[str] = "Other"
    description: ClassVar[str] = ""
    fields: ClassVar[list] = []
    url_scheme: ClassVar[str | None] = None
    url_example: ClassVar[str] = ""
    url_field: ClassVar[str] = "url"
    query_label: ClassVar[str] = ""
    destructive: ClassVar[bool] = False
    stable_partitions: ClassVar[bool] = False   # a partition always holds the same data (offset ranges, file versions)
    capabilities: ClassVar[set] = set()
    requires: ClassVar[list] = []
    target_label: ClassVar[str] = "Table"
    scan_kind: ClassVar[str | None] = None   # what a scan reads (idfp/scan.py): tables | collections | folders; None: not scanned

    def __init__(self, cfg: dict, storage=None):
        self.cfg = cfg
        self.name = cfg.get("name", "?")
        defaults = {f["key"]: f.get("default") for f in self.fields if "default" in f}
        self.s: dict = {**defaults, **{k: v for k, v in (cfg.get("settings") or {}).items() if v not in (None, "")}}
        self.limits = cfg.get("limits") or {}
        self.storage = storage

    @classmethod
    def describe(cls) -> dict:
        return {
            "kind": cls.kind, "label": cls.label, "category": cls.category, "description": cls.description,
            "fields": [*cls.fields, USED_BY], "url_scheme": cls.url_scheme, "url_example": cls.url_example, "url_field": cls.url_field,
            "query_label": cls.query_label, "destructive": cls.destructive,
            "capabilities": sorted(cls.capabilities), "requires": cls.requires, "target_label": cls.target_label,
            "scan": cls.scan_kind, "secret_keys": [f["key"] for f in cls.fields if f.get("secret")],
            "installed": cls.installed(),
        }

    @classmethod
    def installed(cls) -> bool:
        for pkg in cls.requires:
            mod = pkg.split("[")[0].split("=")[0].split(">")[0].replace("-", "_")
            mod = {"psycopg_binary": "psycopg", "kafka_python": "kafka", "clickhouse_connect": "clickhouse_connect",
                   "duckdb_engine": "duckdb_engine", "snowflake_sqlalchemy": "snowflake.sqlalchemy",
                   "sqlalchemy_bigquery": "sqlalchemy_bigquery", "google_auth": "google.auth", "smbprotocol": "smbclient",
                   "oracledb": "oracledb", "pymssql": "pymssql", "pymysql": "pymysql", "paramiko": "paramiko",
                   "redis": "redis", "pika": "pika", "pyarrow": "pyarrow", "deltalake": "deltalake", "trino": "trino",
                   "databricks_sqlalchemy": "databricks.sqlalchemy", "cassandra_driver": "cassandra", "weaviate_client": "weaviate",
                   "chromadb_client": "chromadb", "simple_salesforce": "simple_salesforce", "huggingface_hub": "huggingface_hub",
                   "google_cloud_pubsub": "google.cloud.pubsub", "paho_mqtt": "paho.mqtt.client",
                   "openpyxl": "openpyxl"}.get(mod, mod)
            try:
                __import__(mod)
            except Exception:  # noqa: BLE001 - missing, or installed but incompatible
                return False
        return True

    def url_mode(self) -> bool:
        """True when the connection string should be used instead of the individual fields."""
        if not self.url_scheme or not self.s.get(self.url_field):
            return False
        mode = self.s.get("_mode")
        return mode != "fields"

    def need(self, *keys: str) -> None:
        missing = [k for k in keys if not self.s.get(k)]
        if missing:
            raise ConnectorError(f"missing setting(s): {', '.join(missing)}")

    # ------------------------------------------------------------ to implement per capability
    def test(self) -> dict:
        raise NotImplementedError

    def browse(self, path: str | None = None) -> list[dict]:
        return []

    def partitions(self, spec: dict) -> list[dict]:
        raise ConnectorError(f"{self.label} cannot be read as rows")

    def read(self, part: dict) -> list[dict]:
        raise ConnectorError(f"{self.label} cannot be read as rows")

    def write(self, spec: dict, rows: list[dict]) -> int:
        raise ConnectorError(f"{self.label} cannot be written to")

    def list_files(self, path: str, include=None, exclude=None) -> list[dict]:
        raise ConnectorError(f"{self.label} does not hold files")

    def read_bytes(self, path: str) -> bytes:
        raise ConnectorError(f"{self.label} does not hold files")

    def write_bytes(self, path: str, data: bytes) -> None:
        raise ConnectorError(f"{self.label} cannot receive files")

    def file_exists(self, path: str) -> bool:
        return False

    def write_stream(self, path: str, src) -> int:
        """Write a file from a readable binary stream; returns the bytes written. Default: whole file in memory."""
        data = src.read()
        self.write_bytes(path, data)
        return len(data)

    def pages(self, spec: dict):
        raise ConnectorError(f"{self.label} cannot be read as a stream")

    def reads_as_stream(self, spec: dict) -> bool:
        """Whether datasource_read takes pages() (read in order, e.g. draining a queue) rather than partitions()."""
        return "stream" in self.capabilities and "records" not in self.capabilities

    def close(self) -> None:
        pass

    # ------------------------------------------------------------ helpers
    def sample(self, spec: dict, limit: int = 20) -> list[dict]:
        """The first rows of a read (preview). Connectors override this when partitioning is expensive."""
        parts = self.partitions({**spec, "page_size": limit})
        return self.read({**parts[0], "limit": limit}) if parts else []

    def preview(self, spec: dict, limit: int = 20) -> dict:
        if "records" in self.capabilities and (spec.get("target") or spec.get("query") or spec.get("path")):
            return {"kind": "records", "rows": to_jsonable(self.sample(spec, limit)[:limit])}
        if "stream" in self.capabilities and (spec.get("target") or spec.get("query")):
            if self.destructive:
                return {"kind": "browse", "entries": self.browse(spec.get("target")),
                        "note": "Reading consumes messages, so preview shows counts only."}
            for page in self.pages({**spec, "page_size": limit, "max_pages": 1}):
                return {"kind": "records", "rows": to_jsonable(page[:limit])}
            return {"kind": "records", "rows": []}
        if "files" in self.capabilities:
            files = self.list_files(spec.get("path") or spec.get("target") or "", spec.get("include"), spec.get("exclude"))
            return {"kind": "files", "files": files[:2000], "total": len(files)}
        return {"kind": "browse", "entries": self.browse(spec.get("path"))}


def timed(fn) -> dict:
    """Run a connectivity check and report {state, latency_ms, ...}."""
    import time

    t = time.time()
    extra = fn() or {}
    return {"state": "up", "latency_ms": int((time.time() - t) * 1000), **extra}


def json_value(v: Any) -> Any:
    """Decode a JSON-looking string (settings typed into a textarea), else return it as is."""
    if isinstance(v, str) and v.strip()[:1] in ("{", "["):
        try:
            return json.loads(v)
        except ValueError:
            return v
    return v


def key_of(row: dict, key: list[str] | str | None) -> str | None:
    if not key:
        return None
    keys = [key] if isinstance(key, str) else list(key)
    return "|".join(str(row.get(k)) for k in keys)


def chunks(seq: list, n: int):
    n = max(1, int(n))
    for i in range(0, len(seq), n):
        yield seq[i:i + n]


def bool_setting(v: Any, default: bool = False) -> bool:
    if v is None or v == "":
        return default
    if isinstance(v, bool):
        return v
    return str(v).lower() in ("1", "true", "yes", "on")


# common fields shared by many connectors
def host_fields(port: int, *, user: bool = True, database: str | None = "Database", user_label: str = "User name") -> list[dict]:
    out = [field("host", "Host", required=True, url_part=True, placeholder="db.example.com"),
           field("port", "Port", "number", default=port, url_part=True)]
    if database:
        out.append(field("database", database, url_part=True))
    if user:
        out += [field("username", user_label, section="Authentication", url_part=True),
                field("password", "Password", "password", section="Authentication", secret=True, url_part=True)]
    return out


def conn_string_field(label: str = "Connection string", example: str = "", key: str = "url") -> dict:
    return field(key, label, "password", section="Connection string", secret=True, url_only=True, placeholder=example)
