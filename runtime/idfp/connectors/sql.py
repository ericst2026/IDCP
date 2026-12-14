"""Relational databases and SQL warehouses through SQLAlchemy (one implementation, a subclass per database).

Reading (`target` = table, or `query` = any SELECT):
  * with a numeric `partition_by` column (or a single-column integer primary key, found automatically):
    the value range is split into pages of ~page_size rows, read in parallel  (WHERE col >= lo AND col < hi)
  * otherwise: ORDER BY + LIMIT/OFFSET pages
  * `watermark_field`: only rows with a value greater than the last run's maximum are read
Writing: insert or upsert by key (PostgreSQL/SQLite: ON CONFLICT, MySQL/MariaDB: ON DUPLICATE KEY, others:
delete-then-insert of the batch's keys in one transaction, so a retried batch never duplicates rows).
The table is created from the first batch when it does not exist (create_if_missing).
"""

from __future__ import annotations

import json
import math
import os
import threading
from typing import Any

from .base import Connector, ConnectorError, field, host_fields, require, timed, to_jsonable, conn_string_field, bool_setting

ADV = "Options"


def _no_read_timeout(dbapi_conn, _record) -> None:
    """MySQL/MariaDB: the read/write timeouts guard the handshake only; queries may then take as long as they need."""
    for attr in ("_read_timeout", "_write_timeout"):
        if hasattr(dbapi_conn, attr):
            setattr(dbapi_conn, attr, None)


def _need_file(path: str) -> None:
    if not os.path.isfile(path):
        raise ConnectorError(f"database file not found: {path} (it must be at this path on the API host and every Ray node)")


def _long_text():
    """Text of any length in each database: PostgreSQL/SQLite text, MySQL/MariaDB LONGTEXT (TEXT stops at 64 KB),
    SQL Server NVARCHAR(max), Oracle CLOB."""
    sa = require("sqlalchemy")
    from sqlalchemy.dialects import mysql

    return sa.Text().with_variant(mysql.LONGTEXT(), "mysql", "mariadb").with_variant(sa.UnicodeText(), "mssql")


def _db_error(exc: Exception, what: str) -> ConnectorError:
    """A database error as one readable line: the driver's own message (first line), never the statement's values."""
    orig = getattr(exc, "orig", None) or exc
    msg = str(orig).strip().splitlines()[0] if str(orig).strip() else type(orig).__name__
    return ConnectorError(f"{what}: {type(orig).__name__}: {msg[:500]}")


class SqlConnector(Connector):
    category = "Relational databases"
    capabilities = {"records", "write", "incremental", "browse"}
    requires = ["sqlalchemy"]
    target_label = "Table"
    query_label = "SQL query (SELECT ...)"
    scan_kind = "tables"
    driver = ""              # SQLAlchemy drivername, e.g. postgresql+psycopg
    url_aliases: dict = {}   # scheme typed by users -> SQLAlchemy drivername
    upsert_style = "delete_insert"   # on_conflict | duplicate_key | delete_insert
    default_schema_hint = ""

    def __init__(self, cfg, storage=None):
        super().__init__(cfg, storage)
        self._engine = None
        self._lock = threading.Lock()

    # ------------------------------------------------------------ engine
    def url(self):
        sa = require("sqlalchemy")
        if self.url_mode():
            raw = str(self.s[self.url_field]).strip()
            scheme, sep, rest = raw.partition("://")
            # a wrong scheme would load another database's driver ("No module named 'MySQLdb'"): say what is expected
            if self.url_aliases and (not sep or scheme.split("+")[0].lower() not in self.url_aliases):
                raise ConnectorError(f"a {self.label} connection string starts with {self.url_scheme}:// (e.g. {self.url_example})")
            if scheme in self.url_aliases:
                raw = f"{self.url_aliases[scheme]}://{rest}"
            try:
                url = sa.engine.make_url(raw)
                url.port  # noqa: B018 - parsed lazily: a bad port fails here
            except Exception as exc:  # noqa: BLE001 - never echo the string: it holds the password
                port = rest.split("@")[-1].split("/")[0].rpartition(":")[2] if sep else ""
                why = f"invalid port {port!r}" if port and not port.isdigit() else "it cannot be read"
                raise ConnectorError(f"the connection string is not valid: {why} (e.g. {self.url_example})") from None
            return url
        return sa.engine.URL.create(self.driver, username=self.s.get("username") or None, password=self.s.get("password") or None,
                                    host=self.s.get("host") or None, port=int(self.s["port"]) if self.s.get("port") else None,
                                    database=self.s.get("database") or None, query=self.url_query())

    def url_query(self) -> dict:
        extra = self.s.get("params") or ""
        out: dict = {}
        for part in str(extra).replace("\n", "&").split("&"):
            if "=" in part:
                k, v = part.split("=", 1)
                out[k.strip()] = v.strip()
        return out

    def engine_kwargs(self) -> dict:
        return {}

    @property
    def engine(self):
        with self._lock:
            if self._engine is None:
                sa = require("sqlalchemy")
                for pkg in self.requires[1:]:
                    mod = pkg.split("[")[0].replace("-", "_")
                    require({"snowflake_sqlalchemy": "snowflake.sqlalchemy", "databricks_sqlalchemy": "databricks.sqlalchemy"}.get(mod, mod), pkg)
                # hide_parameters: database errors must not carry row values (personal data) into item errors
                kw = {"pool_pre_ping": True, "hide_parameters": True, **self.engine_kwargs()}
                url = self.url()
                t = int(self.s.get("connect_timeout") or 15)
                # PyMySQL's connect_timeout covers only the TCP connect: the server greeting is read with read_timeout
                # (forever when something else answers on the port); _no_read_timeout lifts it once connected
                my = {"connect_timeout": t, "read_timeout": t, "write_timeout": t}
                timeout_arg = {"postgresql": {"connect_timeout": t}, "cockroachdb": {"connect_timeout": t}, "mysql": my, "mariadb": my,
                               "mssql": {"login_timeout": t, "timeout": 600}, "oracle": {"tcp_connect_timeout": t}}.get(url.get_backend_name())
                if timeout_arg:
                    kw["connect_args"] = {**timeout_arg, **kw.get("connect_args", {})}
                if not url.drivername.startswith(("sqlite", "duckdb")):
                    # the form's default (8); SQLAlchemy may open max_overflow more while every pooled one is busy
                    kw.setdefault("pool_size", int(self.limits.get("max_connections") or 8))
                    kw.setdefault("max_overflow", 2)
                self._engine = sa.create_engine(url, **kw)
                if url.get_backend_name() in ("mysql", "mariadb"):
                    sa.event.listen(self._engine, "connect", _no_read_timeout)
            return self._engine

    def close(self):
        if self._engine is not None:
            self._engine.dispose()
            self._engine = None

    # ------------------------------------------------------------ SQL helpers for designers (ctx.datasource(...))
    def query(self, sql: str, params: dict | None = None, limit: int | None = None) -> list[dict]:
        sa = require("sqlalchemy")
        with self.engine.connect() as c:
            res = c.execute(sa.text(sql), params or {})
            rows = res.fetchmany(limit) if limit else res.fetchall()
            return [to_jsonable(dict(r._mapping)) for r in rows]

    def execute(self, sql: str, params: dict | list | None = None) -> int:
        sa = require("sqlalchemy")
        with self.engine.begin() as c:
            return c.execute(sa.text(sql), params or {}).rowcount

    # ------------------------------------------------------------ test / browse
    def test(self):
        sa = require("sqlalchemy")

        def go():
            with self.engine.connect() as c:
                c.execute(sa.text(self.ping_sql()))
                info = c.dialect.server_version_info
            return {"server": ".".join(map(str, info)) if info else c.dialect.name}

        try:
            return timed(go)
        except sa.exc.DBAPIError as exc:
            err = _db_error(exc, "no connection")
            if "timed out" in str(err) or "timeout" in str(err).lower():
                t = int(self.s.get("connect_timeout") or 15)
                err = ConnectorError(f"no {self.label} server answered within {t} s (check host and port): {err}")
            raise err from None

    def ping_sql(self) -> str:
        return "SELECT 1"

    def _q(self, name: str) -> str:
        prep = self.engine.dialect.identifier_preparer
        return ".".join(prep.quote(p) for p in str(name).split("."))

    def browse(self, path=None):
        sa = require("sqlalchemy")
        insp = sa.inspect(self.engine)
        parts = [p for p in (path or "").split("/") if p]
        if not parts:
            try:
                schemas = insp.get_schema_names()
            except NotImplementedError:
                schemas = []
            default = insp.default_schema_name
            hide = {"information_schema", "pg_catalog", "pg_toast", "sys", "INFORMATION_SCHEMA", "mysql", "performance_schema",
                    "guest", "db_owner", "db_accessadmin", "db_securityadmin", "db_ddladmin", "db_backupoperator", "db_datareader",
                    "db_datawriter", "db_denydatareader", "db_denydatawriter"}
            schemas = [s for s in schemas if s not in hide and not s.startswith("pg_temp") and not s.startswith("pg_toast")]
            schemas = self.user_schemas(schemas)
            if len(schemas) <= 1:
                return self._tables(insp, schemas[0] if schemas else default)
            return [{"name": s, "kind": "schema", "path": s, "detail": "default" if s == default else ""} for s in schemas]
        if len(parts) == 1:
            return self._tables(insp, parts[0])
        schema, table = parts[0], parts[1]
        return [{"name": c["name"], "kind": "column", "path": f"{schema}/{table}/{c['name']}", "detail": str(c["type"])}
                for c in insp.get_columns(table, schema=schema)]

    def user_schemas(self, schemas: list[str]) -> list[str]:
        """Schemas worth showing when browsing (system schemas dropped). Dialects with many built-in schemas override this."""
        return schemas

    def _tables(self, insp, schema):
        out = [{"name": t, "kind": "table", "path": f"{schema}/{t}", "target": self._target(schema, t, insp)} for t in insp.get_table_names(schema=schema)]
        try:
            out += [{"name": v, "kind": "view", "path": f"{schema}/{v}", "target": self._target(schema, v, insp)} for v in insp.get_view_names(schema=schema)]
        except NotImplementedError:
            pass
        return out

    def _target(self, schema, table, insp) -> str:
        return table if not schema or schema == insp.default_schema_name else f"{schema}.{table}"

    # ------------------------------------------------------------ reading
    def _from(self, spec: dict) -> str:
        if spec.get("query"):
            return f"({str(spec['query']).strip().rstrip(';')}) q"
        if not spec.get("target"):
            raise ConnectorError("set a table (target) or a SQL query")
        return self._q(spec["target"])

    def _where(self, spec: dict, params: dict) -> list[str]:
        w = []
        if spec.get("filter"):
            w.append(f"({spec['filter']})")
        if spec.get("watermark_field") and spec.get("since") is not None:
            w.append(f"{self._q(spec['watermark_field'])} > :_since")
            params["_since"] = spec["since"]
        if spec.get("watermark_field") and spec.get("until") is not None:
            w.append(f"{self._q(spec['watermark_field'])} <= :_until")
            params["_until"] = spec["until"]
        return w

    def max_watermark(self, spec):
        sa = require("sqlalchemy")
        params: dict = {}
        where = self._where({**spec, "until": None}, params)
        stmt = sa.select(sa.text(f"MAX({self._q(spec['watermark_field'])})")).select_from(sa.text(self._from(spec)))
        for w in where:
            stmt = stmt.where(sa.text(w))
        with self.engine.connect() as c:
            return to_jsonable(c.execute(stmt, params).scalar())

    def _select(self, spec: dict, where: list[str], order: str | None, limit=None, offset=None):
        sa = require("sqlalchemy")
        cols = spec.get("columns") or []
        cols = [sa.literal_column(self._q(c)) for c in cols] if cols else [sa.literal_column("*")]
        stmt = sa.select(*cols).select_from(sa.text(self._from(spec)))
        for w in where:
            stmt = stmt.where(sa.text(w))
        if order:
            stmt = stmt.order_by(sa.text(self._q(order)))
        if limit:
            stmt = stmt.limit(limit)
        if offset:
            stmt = stmt.offset(offset)
        return stmt

    def _auto_partition_column(self, spec: dict) -> str | None:
        if spec.get("partition_by"):
            return spec["partition_by"]
        if spec.get("query") or not spec.get("target"):
            return None
        sa = require("sqlalchemy")
        try:
            schema, _, table = spec["target"].rpartition(".")
            insp = sa.inspect(self.engine)
            pk = insp.get_pk_constraint(table, schema=schema or None).get("constrained_columns") or []
            if len(pk) == 1:
                col = next((c for c in insp.get_columns(table, schema=schema or None) if c["name"] == pk[0]), None)
                if col is not None and getattr(col["type"], "python_type", None) is int:
                    return pk[0]
        except Exception:  # noqa: BLE001 - partitioning falls back to pages
            return None
        return None

    def partitions(self, spec):
        sa = require("sqlalchemy")
        size = max(1, int(spec.get("page_size") or 1000))
        params: dict = {}
        where = self._where(spec, params)
        base = {"t": spec.get("target"), "q": spec.get("query"), "c": spec.get("columns") or None, "f": spec.get("filter") or None,
                "wf": spec.get("watermark_field") or None, "s": spec.get("since"), "u": spec.get("until")}
        col = self._auto_partition_column(spec)
        with self.engine.connect() as c:
            if col:
                qc = self._q(col)
                stmt = sa.select(sa.text(f"MIN({qc}), MAX({qc}), COUNT(*)")).select_from(sa.text(self._from(spec)))
                for w in where:
                    stmt = stmt.where(sa.text(w))
                lo, hi, n = c.execute(stmt, params).one()
                if n and isinstance(lo, (int, float)) and isinstance(hi, (int, float)):
                    pages = max(1, math.ceil(n / size))
                    step = max(1, math.ceil((hi - lo + 1) / pages))
                    out, start = [], lo
                    while start <= hi:
                        out.append({**base, "pc": col, "lo": start, "hi": start + step})
                        start += step
                    return out
                if not n:
                    return []
            stmt = sa.select(sa.func.count()).select_from(sa.text(self._from(spec)))
            for w in where:
                stmt = stmt.where(sa.text(w))
            n = c.execute(stmt, params).scalar() or 0
        order = spec.get("order_by") or col or spec.get("watermark_field") or self._first_column(spec)
        return [{**base, "o": order, "off": off, "lim": size} for off in range(0, n, size)]

    def _first_column(self, spec) -> str | None:
        sa = require("sqlalchemy")
        with self.engine.connect() as c:
            res = c.execute(self._select({**spec, "columns": spec.get("columns")}, [], None, limit=1))
            keys = list(res.keys())
        return keys[0] if keys else None

    def read(self, part):
        spec = {"target": part.get("t"), "query": part.get("q"), "columns": part.get("c"), "filter": part.get("f"),
                "watermark_field": part.get("wf"), "since": part.get("s"), "until": part.get("u")}
        params: dict = {}
        where = self._where(spec, params)
        if "pc" in part:
            qc = self._q(part["pc"])
            where += [f"{qc} >= :_lo", f"{qc} < :_hi"]
            params.update(_lo=part["lo"], _hi=part["hi"])
            stmt = self._select(spec, where, part["pc"], limit=part.get("limit"))
        else:
            stmt = self._select(spec, where, part.get("o"), limit=part.get("limit") or part.get("lim"), offset=part.get("off"))
        with self.engine.connect() as c:
            return [to_jsonable(dict(r._mapping)) for r in c.execute(stmt, params)]

    def sample(self, spec, limit=20):
        params: dict = {}
        stmt = self._select(spec, self._where(spec, params), None, limit=limit)
        with self.engine.connect() as c:
            return [to_jsonable(dict(r._mapping)) for r in c.execute(stmt, params)]

    # ------------------------------------------------------------ writing
    def _table(self, name: str, rows: list[dict], create: bool, key: list | None = None):
        sa = require("sqlalchemy")
        schema, _, table = name.rpartition(".")
        d = self.engine.dialect
        if getattr(d, "requires_name_normalize", False):
            # Oracle (and Snowflake): ORDERS and orders are the same unquoted table; SQLAlchemy spells it lower case.
            table = d.normalize_name(table) or table
            schema = (d.normalize_name(schema) or schema) if schema else schema
        md = sa.MetaData()
        insp = sa.inspect(self.engine)
        if not insp.has_table(table, schema=schema or None):
            if not create:
                raise ConnectorError(f"table {name!r} does not exist")
            cols = []
            sample = {}
            for r in rows:
                for k, v in r.items():
                    if sample.get(k) is None or (isinstance(v, float) and type(sample[k]) is int):
                        sample[k] = v  # 12 and 12.5 in one column: a float column
            for k, v in sample.items():
                # text without a length limit (later rows may be much longer than the first ones); key columns
                # need a bounded type to be indexed
                t = (sa.Boolean if isinstance(v, bool) else sa.BigInteger if isinstance(v, int) else sa.Float if isinstance(v, float)
                     else sa.String(255) if k in (key or []) else _long_text())
                cols.append(sa.Column(k, t, primary_key=k in (key or []), autoincrement=False))
            tbl = sa.Table(table, md, *cols, schema=schema or None)
            try:
                tbl.create(self.engine)
            except Exception as exc:  # noqa: BLE001 - fine when another worker created it first
                if not sa.inspect(self.engine).has_table(table, schema=schema or None):
                    raise _db_error(exc, f"could not create table {name!r}") from None
            md = sa.MetaData()
        return sa.Table(table, md, schema=schema or None, autoload_with=self.engine)

    def write(self, spec, rows):
        sa = require("sqlalchemy")
        if not rows:
            return 0
        if not spec.get("target"):
            raise ConnectorError("set the target table")
        tbl = self._table(spec["target"], rows, bool_setting(spec.get("create_if_missing"), True), list(spec.get("key") or []))
        cols = {c.name for c in tbl.columns}
        clean = [{k: (json.dumps(v, ensure_ascii=False, default=str) if isinstance(v, (dict, list)) else v)
                  for k, v in r.items() if k in cols} for r in rows]
        key = [k for k in (spec.get("key") or []) if k in cols]
        mode = spec.get("mode") or ("upsert" if key else "insert")
        try:
            with self.engine.begin() as c:
                if mode != "upsert" or not key:
                    c.execute(tbl.insert(), clean)
                    return len(clean)
                return self._upsert(c, tbl, clean, key)
        except sa.exc.DBAPIError as exc:
            raise _db_error(exc, f"writing to {spec['target']!r} failed") from None

    def _upsert(self, c, tbl, rows, key):
        sa = require("sqlalchemy")
        style = self.upsert_style
        if style == "on_conflict":
            mod = __import__(f"sqlalchemy.dialects.{'postgresql' if 'postgres' in c.dialect.name or c.dialect.name == 'cockroachdb' else 'sqlite'}", fromlist=["insert"])
            stmt = mod.insert(tbl)
            upd = {col.name: stmt.excluded[col.name] for col in tbl.columns if col.name not in key and col.name in rows[0]}
            stmt = stmt.on_conflict_do_update(index_elements=key, set_=upd) if upd else stmt.on_conflict_do_nothing(index_elements=key)
            c.execute(stmt, rows)
            return len(rows)
        if style == "duplicate_key":
            from sqlalchemy.dialects.mysql import insert as my_insert

            stmt = my_insert(tbl)
            upd = {col.name: stmt.inserted[col.name] for col in tbl.columns if col.name not in key and col.name in rows[0]}
            c.execute(stmt.on_duplicate_key_update(**upd) if upd else stmt.prefix_with("IGNORE"), rows)
            return len(rows)
        # delete the batch's keys, then insert (one transaction)
        for r in rows:
            c.execute(tbl.delete().where(sa.and_(*[tbl.c[k] == r.get(k) for k in key])))
        c.execute(tbl.insert(), rows)
        return len(rows)


def _sql(kind, label, description, driver, port, *, requires=(), scheme=None, aliases=None, example="", upsert="delete_insert",
         extra_fields=(), database_label="Database", category="Relational databases", user=True):
    fields = [conn_string_field(example=example)] if scheme else []
    fields += host_fields(port, user=user, database=database_label)
    fields += [field("params", "Extra connection parameters", "textarea", section=ADV,
                     help="One per line: name=value (e.g. sslmode=require)"),
               field("connect_timeout", "Connect timeout (seconds)", "number", section=ADV, default=15), *extra_fields]
    return type(kind.title().replace("_", ""), (SqlConnector,), {
        "kind": kind, "label": label, "description": description, "driver": driver, "category": category,
        "requires": ["sqlalchemy", *requires], "url_scheme": scheme, "url_example": example,
        "url_aliases": aliases or {}, "upsert_style": upsert, "fields": fields,
    })


Postgres = _sql("postgresql", "PostgreSQL", "PostgreSQL and compatibles (Supabase, Aurora, TimescaleDB, YugabyteDB).",
                "postgresql+psycopg", 5432, requires=["psycopg[binary]"], scheme="postgresql",
                aliases={"postgres": "postgresql+psycopg", "postgresql": "postgresql+psycopg"},
                example="postgresql://user:password@host:5432/db", upsert="on_conflict")
Cockroach = _sql("cockroachdb", "CockroachDB", "CockroachDB (PostgreSQL wire protocol).",
                 "cockroachdb+psycopg", 26257, requires=["psycopg[binary]", "sqlalchemy-cockroachdb"], scheme="cockroachdb",
                 aliases={"cockroachdb": "cockroachdb+psycopg", "postgresql": "cockroachdb+psycopg", "postgres": "cockroachdb+psycopg"},
                 example="cockroachdb://user:password@host:26257/defaultdb?sslmode=require", upsert="on_conflict")
Redshift = _sql("redshift", "Amazon Redshift", "Amazon Redshift and Redshift Serverless.", "postgresql+psycopg", 5439,
                requires=["psycopg[binary]"], scheme="redshift", aliases={"redshift": "postgresql+psycopg", "postgresql": "postgresql+psycopg"},
                example="redshift://user:password@cluster.region.redshift.amazonaws.com:5439/dev", category="Analytics & warehouses")
MySQL = _sql("mysql", "MySQL", "MySQL 5.7+/8, Aurora MySQL, PlanetScale, TiDB.", "mysql+pymysql", 3306, requires=["pymysql"],
             scheme="mysql", aliases={"mysql": "mysql+pymysql"}, example="mysql://user:password@host:3306/db", upsert="duplicate_key")
MariaDB = _sql("mariadb", "MariaDB", "MariaDB 10+/11.", "mysql+pymysql", 3306, requires=["pymysql"], scheme="mariadb",
               aliases={"mariadb": "mysql+pymysql", "mysql": "mysql+pymysql"}, example="mariadb://user:password@host:3306/db", upsert="duplicate_key")
MSSQL = _sql("mssql", "Microsoft SQL Server", "SQL Server 2017+ and Azure SQL.", "mssql+pymssql", 1433,
             requires=["pymssql"], scheme="mssql", aliases={"mssql": "mssql+pymssql", "sqlserver": "mssql+pymssql"},
             example="mssql://user:password@host:1433/db")


class Oracle(SqlConnector):
    kind, label = "oracle", "Oracle Database"
    description = "Oracle Database 12c+ and Autonomous Database."
    driver = "oracle+oracledb"
    requires = ["sqlalchemy", "oracledb"]
    url_scheme, url_example = "oracle", "oracle://user:password@host:1521/?service_name=FREEPDB1"
    url_aliases = {"oracle": "oracle+oracledb"}
    fields = [conn_string_field(example=url_example),
              field("host", "Host", required=True, url_part=True), field("port", "Port", "number", default=1521, url_part=True),
              field("service_name", "Service name", url_part=True, placeholder="FREEPDB1"),
              field("username", "User name", section="Authentication", url_part=True),
              field("password", "Password", "password", section="Authentication", secret=True, url_part=True),
              field("params", "Extra connection parameters", "textarea", section=ADV, help="One per line: name=value"),
              field("connect_timeout", "Connect timeout (seconds)", "number", section=ADV, default=15)]

    def url_query(self):
        q = super().url_query()
        if self.s.get("service_name"):
            q["service_name"] = self.s["service_name"]
        return q

    def ping_sql(self):
        return "SELECT 1 FROM DUAL"

    def user_schemas(self, schemas):
        # Oracle ships ~30 built-in schemas (SYS, SYSTEM, APEX_*, DBSNMP …); show only the ones people created.
        sa = require("sqlalchemy")
        try:
            with self.engine.connect() as c:
                own = {r[0] for r in c.execute(sa.text("SELECT username FROM all_users WHERE oracle_maintained = 'N'"))}
        except Exception:  # noqa: BLE001 - before 12c there is no oracle_maintained column
            return schemas
        d = self.engine.dialect
        own = {d.normalize_name(u) for u in own}
        return [s for s in schemas if s in own]


class SQLite(SqlConnector):
    kind, label = "sqlite", "SQLite"
    description = "A SQLite file in a shared folder (e.g. /data/hot). Not on S3/MinIO."
    driver = "sqlite"
    upsert_style = "on_conflict"
    fields = [field("path", "Database file", required=True, placeholder="/data/hot/app.db",
                    help="Same path on the API host and every Ray node.")]

    def url(self):
        sa = require("sqlalchemy")
        return sa.engine.URL.create("sqlite", database=self.s.get("path"))

    @property
    def engine(self):
        # SQLite creates a missing file on connect: only a write with create_if_missing may do that
        path = self.s.get("path")
        if self._engine is None and path and path != ":memory:" and not getattr(self, "_may_create", False):
            _need_file(path)
        return super().engine

    def ping_sql(self):
        return "SELECT count(*) FROM sqlite_master"  # reads the file: "file is not a database" for anything else

    def write(self, spec, rows):
        self._may_create = bool_setting(spec.get("create_if_missing"), True)
        return super().write(spec, rows)


class DuckDB(SqlConnector):
    kind, label = "duckdb", "DuckDB"
    category = "Analytics & warehouses"
    description = "DuckDB file or in-memory SQL over Parquet/CSV (also on S3)."
    requires = ["sqlalchemy", "duckdb", "duckdb-engine"]
    upsert_style = "on_conflict"
    fields = [field("path", "Database file", placeholder=":memory: or /data/hot/warehouse.duckdb", default=":memory:",
                    help=":memory:, or a path that is the same on every node"),
              field("read_only", "Open read-only", "boolean", default=True, section=ADV,
                    help="Several workers can read one file at once; writing needs read-only off and one writer"),
              field("init_sql", "Run on connect", "textarea", section=ADV, placeholder="INSTALL httpfs; LOAD httpfs; SET s3_endpoint='minio:9000';")]

    def url(self):
        sa = require("sqlalchemy")
        return sa.engine.URL.create("duckdb", database=self.s.get("path") or ":memory:")

    def engine_kwargs(self):
        return {"connect_args": {"read_only": self._read_only()}}

    def _read_only(self) -> bool:
        return bool_setting(self.s.get("read_only"), True) and (self.s.get("path") or ":memory:") != ":memory:"

    def test(self):
        if (self.s.get("path") or ":memory:") != ":memory:":
            _need_file(self.s["path"])  # a test must not create the file
        return super().test()

    def user_schemas(self, schemas):
        """duckdb_engine lists every attached database's schemas as database.schema, DuckDB's own system and temp too:
        keep the user's, this file's as plain schema names."""
        sa = require("sqlalchemy")
        with self.engine.connect() as c:
            current = c.execute(sa.text("SELECT current_database()")).scalar()
        out: list[str] = []
        for s in schemas:
            db, _, schema = s.rpartition(".")
            if db in ("system", "temp"):
                continue
            s = schema if db in ("", current) else s
            if s not in out:
                out.append(s)
        return out

    def scan_keys(self, schema, names):
        """Primary and foreign keys from duckdb_constraints() (duckdb_engine's PostgreSQL queries for them fail on
        DuckDB) -> ({table: {constrained_columns}}, {table: [{constrained_columns, referred_*}]})."""
        sa = require("sqlalchemy")
        db, _, sch = schema.rpartition(".")
        q = ("SELECT table_name, constraint_type, constraint_column_names, referenced_table, referenced_column_names "
             "FROM duckdb_constraints() WHERE schema_name = :s AND database_name = coalesce(:d, current_database()) "
             "AND constraint_type IN ('PRIMARY KEY', 'FOREIGN KEY')")
        pks: dict = {n: {"constrained_columns": []} for n in names}
        fks: dict = {n: [] for n in names}
        with self.engine.connect() as c:
            for t, typ, cols, ref, ref_cols in c.execute(sa.text(q), {"s": sch, "d": db or None}):
                if t not in pks:
                    continue
                if typ == "PRIMARY KEY":
                    pks[t] = {"constrained_columns": list(cols or [])}
                else:
                    fks[t].append({"constrained_columns": list(cols or []), "referred_schema": schema, "referred_table": ref,
                                   "referred_columns": list(ref_cols or [])})
        return pks, fks

    def write(self, spec, rows):
        if self._read_only():
            raise ConnectorError(f"data source {self.name!r} opens its DuckDB file read-only: turn off Open read-only (Options) to write to it")
        return super().write(spec, rows)

    @property
    def engine(self):
        eng = super().engine
        if self.s.get("init_sql") and not getattr(self, "_init_done", False):
            from sqlalchemy import event

            @event.listens_for(eng, "connect")
            def _init(dbapi_conn, _):  # noqa: ANN001
                cur = dbapi_conn.cursor()
                for stmt in str(self.s["init_sql"]).split(";"):
                    if stmt.strip():
                        cur.execute(stmt)
            self._init_done = True
        return eng


Trino = _sql("trino", "Trino / Presto", "Trino or Presto (Starburst).", "trino", 8080,
             requires=["trino"], scheme="trino", aliases={"trino": "trino", "presto": "trino"},
             example="trino://user@host:8080/catalog/schema", database_label="Catalog/schema", category="Analytics & warehouses")


class Snowflake(SqlConnector):
    kind, label = "snowflake", "Snowflake"
    category = "Analytics & warehouses"
    description = "Snowflake warehouses."
    requires = ["sqlalchemy", "snowflake-sqlalchemy"]
    url_scheme, url_example = "snowflake", "snowflake://user:password@account/db/schema?warehouse=WH&role=ROLE"
    fields = [conn_string_field(example=url_example),
              field("account", "Account identifier", required=True, url_part=True, placeholder="xy12345.eu-central-1"),
              field("database", "Database", url_part=True), field("schema", "Schema", url_part=True),
              field("warehouse", "Warehouse", url_part=True), field("role", "Role", url_part=True),
              field("username", "User name", section="Authentication", url_part=True),
              field("password", "Password", "password", section="Authentication", secret=True, url_part=True)]

    def url(self):
        sa = require("sqlalchemy")
        if self.url_mode():
            return sa.engine.make_url(self.s[self.url_field])
        db = "/".join(x for x in (self.s.get("database"), self.s.get("schema")) if x)
        q = {k: self.s[k] for k in ("warehouse", "role") if self.s.get(k)}
        return sa.engine.URL.create("snowflake", username=self.s.get("username"), password=self.s.get("password"),
                                    host=self.s.get("account"), database=db or None, query=q)


class BigQuery(SqlConnector):
    kind, label = "bigquery", "Google BigQuery"
    category = "Analytics & warehouses"
    description = "Google BigQuery datasets."
    requires = ["sqlalchemy", "sqlalchemy-bigquery"]
    fields = [field("project", "Project ID", required=True), field("dataset", "Default dataset"),
              field("location", "Location", placeholder="EU"),
              field("credentials_json", "Service account key (JSON)", "file", section="Authentication", secret=True, accept=".json",
                    help="Leave empty to use the nodes' default credentials")]

    def url(self):
        sa = require("sqlalchemy")
        return sa.engine.make_url(f"bigquery://{self.s.get('project')}/{self.s.get('dataset') or ''}".rstrip("/"))

    def engine_kwargs(self):
        kw: dict[str, Any] = {}
        if self.s.get("credentials_json"):
            kw["credentials_info"] = json.loads(self.s["credentials_json"])
        if self.s.get("location"):
            kw["location"] = self.s["location"]
        return kw


class Databricks(SqlConnector):
    kind, label = "databricks", "Databricks SQL"
    category = "Analytics & warehouses"
    description = "Databricks SQL warehouses (Unity Catalog)."
    requires = ["sqlalchemy", "databricks-sqlalchemy"]
    fields = [field("host", "Server hostname", required=True, placeholder="adb-123.4.azuredatabricks.net"),
              field("http_path", "HTTP path", required=True, placeholder="/sql/1.0/warehouses/abc"),
              field("catalog", "Catalog"), field("schema", "Schema", default="default"),
              field("token", "Access token", "password", section="Authentication", secret=True, required=True)]

    def url(self):
        sa = require("sqlalchemy")
        q = {"http_path": self.s.get("http_path"), **({"catalog": self.s["catalog"]} if self.s.get("catalog") else {}),
             **({"schema": self.s["schema"]} if self.s.get("schema") else {})}
        return sa.engine.URL.create("databricks", username="token", password=self.s.get("token"), host=self.s.get("host"), query=q)


class GenericSql(SqlConnector):
    kind, label = "sqlalchemy", "Other SQL database (SQLAlchemy URL)"
    description = "Any database with a SQLAlchemy dialect (Db2, SAP HANA, Teradata, ...)."
    url_scheme, url_example = "sqlalchemy", "dialect+driver://user:password@host:port/database"
    fields = [field("url", "SQLAlchemy URL", "password", required=True, secret=True, placeholder=url_example),
              field("upsert", "Upsert method", "select", section=ADV, default="delete_insert",
                    options=[{"value": "delete_insert", "label": "Delete then insert (any database)"},
                             {"value": "on_conflict", "label": "INSERT ... ON CONFLICT"}, {"value": "duplicate_key", "label": "ON DUPLICATE KEY UPDATE"}])]

    def url_mode(self):
        return True

    def url(self):
        self.upsert_style = self.s.get("upsert") or "delete_insert"
        return super().url()


CONNECTORS = [Postgres, MySQL, MariaDB, MSSQL, Oracle, SQLite, Cockroach, GenericSql, DuckDB, Trino, Redshift, Snowflake, BigQuery, Databricks]


class ClickHouse(Connector):
    """ClickHouse over its HTTP interface (clickhouse-connect): no SQLAlchemy dialect needed."""

    kind, label, category = "clickhouse", "ClickHouse", "Analytics & warehouses"
    description = "ClickHouse server or Cloud. Upserts need ReplacingMergeTree."
    capabilities = {"records", "write", "incremental", "browse"}
    requires = ["clickhouse-connect"]
    target_label = "Table"
    scan_kind = "tables"
    query_label = "SQL query (SELECT ...)"
    fields = [field("host", "Host", required=True), field("port", "HTTP port", "number", default=8123),
              field("database", "Database", default="default"), field("secure", "Use HTTPS", "boolean"),
              field("username", "User name", section="Authentication", default="default"),
              field("password", "Password", "password", section="Authentication", secret=True)]

    def __init__(self, cfg, storage=None):
        super().__init__(cfg, storage)
        self._c = None

    @property
    def client(self):
        if self._c is None:
            cc = require("clickhouse_connect", "clickhouse-connect")
            self._c = cc.get_client(host=self.s.get("host"), port=int(self.s.get("port") or 8123), username=self.s.get("username") or "default",
                                    password=self.s.get("password") or "", database=self.s.get("database") or "default",
                                    secure=bool_setting(self.s.get("secure")))
        return self._c

    def close(self):
        if self._c is not None:
            self._c.close()
            self._c = None

    def _q(self, name):
        return ".".join(f"`{p.replace('`', '``')}`" for p in str(name).split("."))

    def query(self, sql, params=None, limit=None):
        r = self.client.query(sql, parameters=params or {})
        rows = [dict(zip(r.column_names, row)) for row in r.result_rows]
        return to_jsonable(rows[:limit] if limit else rows)

    def test(self):
        return timed(lambda: {"server": self.client.server_version})

    def browse(self, path=None):
        if not path:
            return [{"name": r["name"], "kind": "table", "path": r["name"], "target": r["name"], "detail": f"{r['engine']}, {r['total_rows']} rows"}
                    for r in self.query("SELECT name, engine, total_rows FROM system.tables WHERE database = currentDatabase() ORDER BY name")]
        return [{"name": r["name"], "kind": "column", "path": f"{path}/{r['name']}", "detail": r["type"]}
                for r in self.query("SELECT name, type FROM system.columns WHERE database = currentDatabase() AND table = {t:String}", {"t": path})]

    def _from(self, spec):
        if spec.get("query"):
            return f"({str(spec['query']).strip().rstrip(';')})"
        return self._q(spec["target"])

    def _where(self, spec, params):
        w = []
        if spec.get("filter"):
            w.append(f"({spec['filter']})")
        wf = spec.get("watermark_field")
        if wf and spec.get("since") is not None:
            w.append(f"{self._q(wf)} > {{since:String}}")
            params["since"] = str(spec["since"])
        if wf and spec.get("until") is not None:
            w.append(f"{self._q(wf)} <= {{until:String}}")
            params["until"] = str(spec["until"])
        return (" WHERE " + " AND ".join(w)) if w else ""

    def max_watermark(self, spec):
        params: dict = {}
        r = self.query(f"SELECT max({self._q(spec['watermark_field'])}) AS m, count() AS n FROM {self._from(spec)}{self._where({**spec, 'until': None}, params)}", params)
        return r[0]["m"] if r and r[0]["n"] else None

    def partitions(self, spec):
        params: dict = {}
        n = self.query(f"SELECT count() AS n FROM {self._from(spec)}{self._where(spec, params)}", params)[0]["n"]
        size = max(1, int(spec.get("page_size") or 1000))
        order = spec.get("order_by") or spec.get("partition_by") or spec.get("watermark_field") or None
        base = {k: spec.get(k) for k in ("target", "query", "filter", "watermark_field", "since", "until", "columns")}
        return [{**base, "o": order, "off": o, "lim": size} for o in range(0, n, size)]

    def read(self, part):
        params: dict = {}
        cols = ", ".join(self._q(c) for c in part["columns"]) if part.get("columns") else "*"
        order = f" ORDER BY {self._q(part['o'])}" if part.get("o") else " ORDER BY tuple()"
        lim = int(part.get("limit") or part["lim"])
        return self.query(f"SELECT {cols} FROM {self._from(part)}{self._where(part, params)}{order} LIMIT {lim} OFFSET {int(part['off'])}", params)

    def sample(self, spec, limit=20):
        params: dict = {}
        return self.query(f"SELECT * FROM {self._from(spec)}{self._where(spec, params)} LIMIT {int(limit)}", params)

    def write(self, spec, rows):
        if not rows:
            return 0
        cols = [r["name"] for r in self.query("SELECT name FROM system.columns WHERE database = currentDatabase() AND table = {t:String}", {"t": spec["target"]})]
        if not cols:
            if not bool_setting(spec.get("create_if_missing"), True):
                raise ConnectorError(f"table {spec['target']!r} does not exist")
            sample = {k: v for r in rows for k, v in r.items() if v is not None}
            typ = lambda v: "Bool" if isinstance(v, bool) else "Int64" if isinstance(v, int) else "Float64" if isinstance(v, float) else "String"  # noqa: E731
            key = spec.get("key") or []
            engine = f"ReplacingMergeTree ORDER BY ({', '.join(self._q(k) for k in key)})" if key else "MergeTree ORDER BY tuple()"
            ddl = ", ".join(f"{self._q(k)} Nullable({typ(v)})" if k not in key else f"{self._q(k)} {typ(v)}" for k, v in sample.items())
            self.client.command(f"CREATE TABLE IF NOT EXISTS {self._q(spec['target'])} ({ddl}) ENGINE = {engine}")
            cols = list(sample)
        data = [[(json.dumps(r.get(c), ensure_ascii=False, default=str) if isinstance(r.get(c), (dict, list)) else r.get(c)) for c in cols] for r in rows]
        self.client.insert(spec["target"], data, column_names=cols)
        return len(rows)


CONNECTORS.insert(CONNECTORS.index(DuckDB) + 1, ClickHouse)
