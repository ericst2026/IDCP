"""Profiles and quality checks over the rows of a run's items (the data catalog: schemas and quality checks).

Called by the control plane after a run (`python -m idfp.helper profile`), never by designer code. One job is one
dataset or one step's output: its items are read with records.iter_rows (CSV, JSON Lines, Parquet, JSON, database
partitions). Without checks only a sample is read (`rows_per_item` rows of at most `max_items` items); with checks
every row is read once, and the profile and every check are computed in that same pass.

    job:    {id, items: [uri], checks: [{check, args, severity, warn}], rows_per_item, max_items}
            or {id, source: {kind: table|folder|files, ...}, checks}: a whole dataset as it is now (run_source_job)
    result: {id: {rows, sampled, items_read, items_failed, items_not_table, fields: {name: {types: {t: n}, empty: n, seen: n}},
                  checks: [{check, args, severity, status: pass|fail|error|baseline, observed, detail, level}]}}

A check with a warning limit (`warn: {min | max | ratio}`) is judged at both levels in the same pass: the result's
severity is the level that was hit (error first). `expr_row` / `expr_agg` are the expression rules of the Check rules
page (idfp/checkexpr.py: parsed, never run as code).

Checks are only judged on complete data: if any item could not be read as rows (not a table, e.g. a PDF, or a
damaged file), every check of the job reports status "error" instead of passing on the rows that were read.
"""

from __future__ import annotations

import hashlib
import json
import re
from typing import Any

from .storage import uri_ext

TABLE_EXTS = {".json", ".jsonl", ".ndjson", ".csv", ".tsv", ".parquet", ".orc"}
UNIQUE_CAP = 5_000_000  # distinct values kept for `unique` (beyond: the check reports an error rather than eat memory)
NEEDS_FIELD = {"not_null", "unique", "in_set", "range", "text_length", "chat_format", "max_empty"}
TEXT_DEPTH = 8  # how deep max_pii looks for text inside lists and objects (chat messages, nested records)
CHAT_ROLES = {"system", "user", "assistant", "tool", "function", "developer"}
EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[a-zA-Z]{2,}")
# a phone number written as one: +CC and/or groups split by spaces, dots, dashes or brackets (not dates or ids)
PHONE = re.compile(r"(?<![\w-])(?:\+\d{1,3}(?:[\s.-]?\d){8,12}(?![\w-])|(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?)?\d{2,4}[\s.-]\d{3,4}[\s.-]\d{3,4}(?![\w-]))")
# not inside a longer word: digit runs within hex hashes or ids (a masked e-mail's SHA-256) are no card numbers
CARD = re.compile(r"(?<![\w-])(?:\d[ -]?){12,18}\d(?![\w-])")


def _luhn(digits: str) -> bool:
    total = 0
    for i, ch in enumerate(reversed(digits)):
        d = int(ch)
        if i % 2:
            d = d * 2 - 9 if d > 4 else d * 2
        total += d
    return total % 10 == 0


def has_pii(text: str) -> bool:
    """An e-mail address, a phone number or a payment card number (Luhn-valid) in the text."""
    if EMAIL.search(text) or PHONE.search(text):
        return True
    return any(_luhn(re.sub(r"\D", "", m.group(0))) for m in CARD.finditer(text))


def type_of(v: Any) -> str:
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "boolean"
    if isinstance(v, int):
        return "integer"
    if isinstance(v, float):
        return "number"
    if isinstance(v, str):
        return "string"
    if isinstance(v, (list, tuple)):
        return "array"
    if isinstance(v, dict):
        return "object"
    return type(v).__name__.lower()  # datetime, date, Decimal, bytes, ObjectId...


def is_empty(v: Any) -> bool:
    return v is None or (isinstance(v, str) and not v.strip()) or (isinstance(v, (list, dict)) and not v)


def texts_in(v: Any, depth: int = 0):
    """The strings in a value, also inside lists and objects (to TEXT_DEPTH levels)."""
    if isinstance(v, str):
        yield v
    elif isinstance(v, (list, tuple, dict)) and depth < TEXT_DEPTH:
        for x in v.values() if isinstance(v, dict) else v:
            yield from texts_in(x, depth + 1)


class _Ctx:
    def __init__(self, storage, datasources):
        self.storage = storage
        self._datasources = datasources


def is_table(uri: str) -> bool:
    """Whether an item holds rows: a database partition, or a table file (also one inside a file data source,
    ds://<source>?p={"path": ...}, which is a file like any other: a PDF there has no rows)."""
    if uri.startswith("mongo://"):
        return True
    if uri.startswith("ds://"):
        from .connectors.base import parse_part_uri

        if set(parse_part_uri(uri)[1]) != {"path"}:  # a records partition (of a table, a query, a table file)
            return True
    return uri_ext(uri) in TABLE_EXTS


def _rows_of(uri: str, ctx):
    from .records import iter_rows

    class _It:
        pass

    it = _It()
    it.uri = uri
    if uri.startswith(("ds://", "mongo://")):
        yield from iter_rows(it, ctx)
        return
    if uri_ext(uri) == ".json":  # one JSON value per item: a list of rows, or one row
        data = json.loads(ctx.storage.read_bytes(uri))
        if isinstance(data, list):
            yield from (r if isinstance(r, dict) else {"value": r} for r in data)
        elif isinstance(data, dict):
            yield data
        else:
            raise ValueError(f"not a table: one JSON {type_of(data)}")
        return
    yield from iter_rows(it, ctx)


def _num(v):
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return v
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


LIMIT_KEYS = ("min", "max", "ratio")
ROW_RULES = ("not_null", "unique", "in_set", "range", "text_length", "chat_format", "max_empty", "max_pii", "expr_row")
WHAT = {"not_null": "empty", "unique": "duplicate", "in_set": "not allowed", "range": "out of range",
        "text_length": "too short or too long", "chat_format": "not a valid chat", "max_empty": "empty",
        "max_pii": "with personal data", "expr_row": "not meeting the condition"}


def levels_of(spec: dict) -> list[dict]:
    """A check's limits: [error limits], or with a warning limit [error limits, warning limits] (the warning's own
    min / max / ratio over the error's)."""
    a = spec.get("args") or {}
    w = {k: v for k, v in (spec.get("warn") or {}).items() if k in LIMIT_KEYS and v not in (None, "")}
    return [a, {**a, **w}] if w else [a]


def _pct(x: float) -> str:
    return f"{100 * x:.2f} %"


def verdict(spec: dict, failed: list[bool]) -> dict:
    """status and severity from whether each level failed: with a warning limit, the level that was hit."""
    sev = spec.get("severity") or "error"
    if len(failed) > 1:
        if failed[0]:
            return {"status": "fail", "severity": "error", "level": "error"}
        if failed[1]:
            return {"status": "fail", "severity": "warn", "level": "warn"}
        return {"status": "pass", "severity": "error"}
    return {"status": "fail" if failed[0] else "pass", "severity": sev}


def judge_rows(spec: dict, bad: list[int], seen: int) -> dict:
    """The result of a row rule from its bad-row counts per level (error, warning) out of `seen` rows."""
    n = spec.get("check")
    lv = levels_of(spec)
    shares = [b / seen if seen else 0.0 for b in bad]
    failed = [shares[i] > float(lv[i].get("ratio") or 0) for i in range(len(lv))]
    detail = f"{bad[0]} of {seen} rows {WHAT[n]} ({_pct(shares[0])})"
    if len(lv) > 1:
        if bad[1] != bad[0]:
            detail += f", {bad[1]} outside the warning limits ({_pct(shares[1])})"
        detail += f"; error above {_pct(float(lv[0].get('ratio') or 0))}, warning above {_pct(float(lv[1].get('ratio') or 0))}"
    return {**verdict(spec, failed), "observed": round(shares[0], 6), "bad": bad[0], "detail": detail}


def judge_count(spec: dict, rows: int) -> dict:
    """min_rows: the row count against the minimum (and a warning minimum)."""
    lv = levels_of(spec)
    want = [int(x.get("min")) if x.get("min") not in (None, "") else 1 for x in lv]
    detail = f"{rows} rows (at least {want[0]}" + (f"; warning below {want[1]})" if len(lv) > 1 else ")")
    return {**verdict(spec, [rows < w for w in want]), "observed": rows, "detail": detail}


def judge_expression(spec: dict, node, values: dict) -> dict:
    from .checkexpr import describe, evaluate

    ok = bool(evaluate(node, values))
    return {**verdict(spec, [not ok]), "detail": f"{describe(values)}: {'true' if ok else 'false'}"}


def _out(spec: dict) -> dict:
    out = {"check": spec.get("check"), "args": spec.get("args") or {}, "severity": spec.get("severity") or "error"}
    if spec.get("warn"):
        out["warn"] = spec["warn"]
    return out


def _fields_of(spec: dict) -> list[str]:
    """The fields an expression rule reads (top-level names), to tell a misspelt one from an empty one."""
    from .checkexpr import aggregates, parse_dataset, parse_row

    a = spec.get("args") or {}
    try:
        if spec.get("check") == "expr_row":
            conds = [parse_row(a.get("expression"))]
            plain = []
        else:
            aggs = aggregates(parse_dataset(a.get("expression")))
            conds = [x[2] for x in aggs if x[1] == "share"]
            plain = [x[2] for x in aggs if x[1] not in ("share", "count")]
    except ValueError:
        return []
    names = plain + [path for alts in conds for clauses in alts for path, _, _ in clauses]
    return sorted({str(x).split(".")[0] for x in names})


class _Check:
    """One check: fed every row, then judged."""

    def __init__(self, spec: dict):
        from .checkexpr import Aggregator, parse_dataset, parse_row

        self.spec = spec
        self.name = spec.get("check")
        self.a = spec.get("args") or {}
        self.levels = levels_of(spec)
        self.bad = [0] * len(self.levels)
        self.seen = 0
        self.values: set | None = set() if self.name == "unique" else None
        self.overflow = False
        self.field = self.a.get("field")
        self.present = False  # the field was a key of at least one row
        self.error = ""
        self.cond = None
        self.agg = None
        self.expr_fields = _fields_of(spec) if self.name in ("expr_row", "expr_agg") else []
        self.expr_seen: set = set()
        try:
            if self.name == "expr_row":
                self.cond = parse_row(self.a.get("expression"))
            elif self.name == "expr_agg":
                self.agg = Aggregator(parse_dataset(self.a.get("expression")))
        except ValueError as exc:
            self.error = f"the rule's expression cannot be read: {exc}"

    def _all(self, hit: bool) -> None:
        if hit:
            self.bad = [b + 1 for b in self.bad]

    def row(self, r: dict) -> None:
        n, a, f = self.name, self.a, self.field
        if n in ("min_rows", "max_drop_ratio") or self.error:
            return
        if n in ("expr_row", "expr_agg"):
            for x in self.expr_fields:
                if x in r:
                    self.expr_seen.add(x)
            if n == "expr_agg":
                self.agg.row(r)
                return
            from .records import test_condition

            self.seen += 1
            self._all(not test_condition(self.cond, r))
            return
        if f and f in r:
            self.present = True
        if n == "max_pii":
            if not f:
                texts = texts_in(r)
            else:
                v = r.get(f)
                texts = texts_in(v) if isinstance(v, (str, list, tuple, dict)) else [str(v or "")]
            self.seen += 1
            self._all(any(has_pii(t) for t in texts if t))
            return
        v = r.get(f) if f else None
        self.seen += 1
        if n in ("not_null", "max_empty"):
            self._all(is_empty(v))
        elif n == "unique":
            if is_empty(v) or self.overflow:
                return
            h = hashlib.blake2b(json.dumps(v, sort_keys=True, default=str).encode(), digest_size=12).digest()
            if h in self.values:
                self._all(True)
            else:
                self.values.add(h)
                if len(self.values) > UNIQUE_CAP:
                    self.overflow, self.values = True, None
        elif n == "in_set":
            allowed = {str(x) for x in a.get("values") or []}
            self._all((not is_empty(v)) and str(v) not in allowed)
        elif n == "range":
            x = _num(v)
            if x is None:
                return
            for i, lv in enumerate(self.levels):  # a warning range is narrower: counted on its own
                lo, hi = _num(lv.get("min")), _num(lv.get("max"))
                self.bad[i] += (lo is not None and x < lo) or (hi is not None and x > hi)
        elif n == "text_length":
            length = len(v) if isinstance(v, str) else 0
            for i, lv in enumerate(self.levels):
                lo, hi = _num(lv.get("min")), _num(lv.get("max"))
                self.bad[i] += (lo is not None and length < lo) or (hi is not None and length > hi)
        elif n == "chat_format":
            ok = isinstance(v, list) and v and all(isinstance(m, dict) and m.get("role") in CHAT_ROLES and isinstance(m.get("content"), (str, list)) for m in v)
            self._all(not ok)

    def result(self, rows: int, fields=(), unreadable: str = "") -> dict:
        """`fields`: the field names seen in the data; `unreadable`: why some items could not be read (no verdict then)."""
        n = self.name
        out = _out(self.spec)
        if unreadable:
            return {**out, "status": "error", "detail": unreadable}
        if self.error:
            return {**out, "status": "error", "detail": self.error}
        if n == "min_rows":
            return {**out, **judge_count(self.spec, rows)}
        if n == "max_drop_ratio":
            return {**out, "status": "baseline", "observed": rows}  # judged by the server against the previous version
        if n in NEEDS_FIELD and not self.field:
            return {**out, "status": "error", "detail": "this check needs a field"}
        if n == "unique" and self.overflow:
            return {**out, "status": "error", "detail": f"more than {UNIQUE_CAP} distinct values: not checked"}
        if n not in ROW_RULES and n != "expr_agg":
            return {**out, "status": "error", "detail": f"unknown check {n!r}"}
        names = sorted(fields)
        shown = ", ".join(names[:10]) + ("…" if len(names) > 10 else "")
        missing = [x for x in self.expr_fields if x not in self.expr_seen] if n in ("expr_row", "expr_agg") and rows else []
        if missing:  # a misspelt field must not pass (or fail) as if it were empty
            return {**out, "status": "error", "detail": f'field "{missing[0]}" not found in the data (fields: {shown})'}
        if n == "expr_agg":
            try:
                return {**out, **judge_expression(self.spec, self.agg.node, self.agg.values())}
            except ValueError as exc:
                return {**out, "status": "error", "detail": f"not checked: {exc}"}
        if self.field and self.seen and not self.present:
            return {**out, "status": "error", "detail": f'field "{self.field}" not found in the data (fields: {shown})'}
        return {**out, **judge_rows(self.spec, self.bad, self.seen)}


def run_job(job: dict, storage, datasources: dict) -> dict:
    ctx = _Ctx(storage, datasources)
    checks = [_Check(c) for c in job.get("checks") or []]
    full = bool(checks)
    per_item = int(job.get("rows_per_item") or 1000)
    given = [u for u in job.get("items") or [] if u]
    items = [u for u in given if is_table(u)]
    not_table = sorted({uri_ext(u) or "no extension" for u in given if u not in items})
    skipped = len(given) - len(items)
    if not full:
        items = items[: int(job.get("max_items") or 20)]
    fields: dict[str, dict] = {}
    rows = profiled = 0
    read = failed = 0
    errors = []
    for uri in items:
        try:
            k = 0
            for r in _rows_of(uri, ctx):
                if not isinstance(r, dict):
                    r = {"value": r}
                rows += 1
                if k < per_item:  # the profile: a sample of each item is enough to know the fields
                    profiled += 1
                    for name, v in r.items():
                        f = fields.setdefault(str(name), {"types": {}, "empty": 0, "seen": 0})
                        t = type_of(v)
                        f["types"][t] = f["types"].get(t, 0) + 1
                        f["seen"] += 1
                        f["empty"] += is_empty(v)
                elif not full:
                    break
                for c in checks:
                    c.row(r)
                k += 1
            read += 1
        except Exception as exc:  # noqa: BLE001 - one unreadable item does not stop the others
            failed += 1
            if len(errors) < 3:
                errors.append(f"{uri}: {type(exc).__name__}: {exc}"[:300])
    unreadable = ""
    if skipped or failed:  # rows are missing: no check can be judged on what was read
        why = ([f"not a table: {', '.join(not_table)}"] if not_table else []) + ([f"failed to read: {errors[0]}"] if errors else [])
        unreadable = f"{skipped + failed} of {len(given)} items could not be read as rows ({'; '.join(why)})"
    return {"rows": rows, "profiled": profiled, "sampled": not full, "items": len(items), "items_read": read,
            "items_failed": failed, "items_not_table": skipped, "errors": errors, "fields": fields,
            "checks": [c.result(rows, fields, unreadable) for c in checks]}


# ---------------------------------------------------------------- a whole dataset (check scope "dataset", Check now)

SQL_RULES = {"min_rows", "max_drop_ratio", "not_null", "max_empty", "unique", "in_set", "range", "text_length", "expr_row", "expr_agg"}
PART_ROWS = 10_000  # rows per partition when a table is read rather than checked inside its database


def run_source_job(job: dict, storage, datasources: dict) -> dict:
    """The checks of one dataset over all of its data now (not one run's rows):
    source {kind: table, datasource, target} | {kind: folder, backend, prefix} | {kind: files, datasource, path}.
    A table of an SQL database is checked inside the database (COUNT, SUM(CASE ...), COUNT(DISTINCT ...)): nothing
    is read. Rules SQL cannot answer (chat_format, max_pii, a range over a text column) and other sources read the
    rows, one partition at a time."""
    from . import connectors
    from .connectors.sql import SqlConnector
    from .storage import make_uri

    src = job.get("source") or {}
    checks = job.get("checks") or []
    kind = src.get("kind")
    if kind == "folder":
        items = [f["uri"] for f in storage.find(make_uri(src["backend"], src.get("prefix") or ""))]
        return {**run_job({**job, "items": items}, storage, datasources), "scope": "dataset", "items_listed": len(items)}
    if src.get("datasource") not in datasources:
        raise connectors.ConnectorError(f"data source {src.get('datasource')!r} is not registered")
    conn = connectors.connect(datasources[src["datasource"]], storage)
    if kind == "files":
        items = [connectors.part_uri(src["datasource"], {"path": f["path"]}) for f in conn.list_files(src.get("path") or "")]
        return {**run_job({**job, "items": items}, storage, datasources), "scope": "dataset", "items_listed": len(items)}
    if kind != "table":
        raise ValueError(f"unknown dataset kind {kind!r}")
    results: dict[int, dict] = {}
    rows = None
    if isinstance(conn, SqlConnector):
        results, rows = sql_checks(conn, src["target"], checks)
    rest = [i for i in range(len(checks)) if i not in results]
    out = {"rows": rows, "scope": "dataset", "in_database": sorted(results), "fields": {}}
    if rest:
        if "records" not in conn.capabilities:
            for i in rest:
                results[i] = {**_out(checks[i]), "status": "error", "detail": f"{conn.label} cannot be read as rows: not checked"}
        else:
            items = [connectors.part_uri(src["datasource"], p) for p in conn.partitions({"target": src["target"], "page_size": PART_ROWS})]
            got = run_job({**job, "items": items, "checks": [checks[i] for i in rest]}, storage, datasources)
            for k, i in enumerate(rest):
                results[i] = got["checks"][k]
            out.update({k: got[k] for k in ("profiled", "items", "items_read", "items_failed", "errors", "fields")})
            rows = got["rows"] if rows is None else rows
    out["rows"] = rows or 0
    out["checks"] = [results[i] for i in range(len(checks))]
    return out


def sql_checks(conn, target: str, checks: list[dict]) -> tuple[dict, int | None]:
    """The checks SQL can answer, inside the database: ({index: result}, row count). Rules it cannot answer are left
    out (the caller reads rows for them); a missing table or column, or a database error, is a result "error"."""
    from .checkexpr import aggregates, parse_dataset, parse_row, sql_aggregate, sql_condition, sql_count_if, sql_empty

    sa = __import__("sqlalchemy")
    schema, _, table = str(target).rpartition(".")
    prep = conn.engine.dialect.identifier_preparer
    source = sa.text(conn._q(target))
    try:
        cols = {c["name"]: c for c in sa.inspect(conn.engine).get_columns(table, schema=schema or None)}
    except Exception as exc:  # noqa: BLE001 - no such table, no permission
        msg = f"table {target!r} cannot be read: {type(exc).__name__}: {str(exc).splitlines()[0][:300]}"
        return {i: {**_out(c), "status": "error", "detail": msg} for i, c in enumerate(checks)}, None

    def ptype(name):
        try:
            return cols[name]["type"].python_type
        except (KeyError, NotImplementedError):
            return None

    column = lambda name: sa.literal_column(prep.quote(name))  # noqa: E731
    shown = ", ".join(sorted(cols)[:10]) + ("…" if len(cols) > 10 else "")

    def one(*exprs):
        with conn.engine.connect() as c:
            return c.execute(sa.select(*exprs).select_from(source)).one()

    def length(c):
        fn = sa.func.length if conn.engine.dialect.name in ("sqlite", "duckdb") else sa.func.len if conn.engine.dialect.name == "mssql" else sa.func.char_length
        return sa.func.coalesce(fn(c), 0)

    try:
        rows = int(one(sa.func.count())[0] or 0)
    except Exception as exc:  # noqa: BLE001
        msg = f"the table cannot be counted: {type(exc).__name__}: {str(exc).splitlines()[0][:300]}"
        return {i: {**_out(c), "status": "error", "detail": msg} for i, c in enumerate(checks)}, None
    out: dict[int, dict] = {}
    for i, spec in enumerate(checks):
        n = spec.get("check")
        a = spec.get("args") or {}
        f = a.get("field")
        if n not in SQL_RULES:
            continue
        try:
            if n == "min_rows":
                out[i] = {**_out(spec), **judge_count(spec, rows)}
                continue
            if n == "max_drop_ratio":
                out[i] = {**_out(spec), "status": "baseline", "observed": rows}
                continue
            if n in ("expr_row", "expr_agg"):
                missing = [x for x in _fields_of(spec) if x not in cols]
                if missing:
                    out[i] = {**_out(spec), "status": "error", "detail": f'field "{missing[0]}" not found in the table (columns: {shown})'}
                    continue
                if n == "expr_row":
                    met = int(one(sql_count_if(sa, sql_condition(sa, parse_row(a.get("expression")), column)))[0] or 0)
                    out[i] = {**_out(spec), **judge_rows(spec, [rows - met] * len(levels_of(spec)), rows)}
                    continue
                node = parse_dataset(a.get("expression"))
                aggs = aggregates(node)
                got = one(*[sql_aggregate(sa, x, column).label(f"a{k}") for k, x in enumerate(aggs)]) if aggs else []
                values = {}
                for k, x in enumerate(aggs):
                    v = got[k]
                    v = float(v) if v is not None and not isinstance(v, (int, float)) else v  # Decimal
                    if x[1] == "share":
                        v = round(v / rows, 6) if rows else None
                    values[x[3]] = v
                out[i] = {**_out(spec), **judge_expression(spec, node, values)}
                continue
            if not f or f not in cols:
                if f:
                    out[i] = {**_out(spec), "status": "error", "detail": f'field "{f}" not found in the table (columns: {shown})'}
                continue  # no field: the row reader says so
            c = column(f)
            lv = levels_of(spec)
            if n in ("not_null", "max_empty"):
                bad = int(one(sql_count_if(sa, sql_empty(sa, c)))[0] or 0)
                out[i] = {**_out(spec), **judge_rows(spec, [bad] * len(lv), rows)}
            elif n == "unique":
                filled, distinct = one(sql_count_if(sa, sa.not_(sql_empty(sa, c))), sa.func.count(sa.distinct(sa.case((sa.not_(sql_empty(sa, c)), c), else_=None))))
                bad = int(filled or 0) - int(distinct or 0)
                out[i] = {**_out(spec), **judge_rows(spec, [bad] * len(lv), rows)}
            elif n == "in_set":
                allowed = [str(x) for x in a.get("values") or []]
                bad = int(one(sql_count_if(sa, sa.and_(sa.not_(sql_empty(sa, c)), sa.cast(c, sa.String).not_in(allowed))))[0] or 0)
                out[i] = {**_out(spec), **judge_rows(spec, [bad] * len(lv), rows)}
            elif n == "range":
                if ptype(f) not in (int, float) and not (ptype(f) and ptype(f).__name__ == "Decimal"):
                    continue  # text or unknown: numbers written as text are read row by row
                bads = []
                for x in lv:
                    lo, hi = _num(x.get("min")), _num(x.get("max"))
                    conds = ([c < lo] if lo is not None else []) + ([c > hi] if hi is not None else [])
                    bads.append(int(one(sql_count_if(sa, sa.or_(*conds)))[0] or 0) if conds else 0)
                out[i] = {**_out(spec), **judge_rows(spec, bads, rows)}
            elif n == "text_length":
                ln = length(c) if ptype(f) is str else sa.literal(0)  # a value that is not text counts as length 0
                bads = []
                for x in lv:
                    lo, hi = _num(x.get("min")), _num(x.get("max"))
                    conds = ([ln < lo] if lo is not None else []) + ([ln > hi] if hi is not None else [])
                    bads.append(int(one(sql_count_if(sa, sa.or_(*conds)))[0] or 0) if conds else 0)
                out[i] = {**_out(spec), **judge_rows(spec, bads, rows)}
        except Exception as exc:  # noqa: BLE001 - one check's SQL error does not stop the others
            first = str(exc).splitlines()[0] if str(exc) else ""
            out[i] = {**_out(spec), "status": "error", "detail": f"not checked: the database answered {type(exc).__name__}: {first[:300]}"}
    for r in out.values():
        r["in_database"] = True
    return out, rows


def run(req: dict) -> dict:
    from .storage import Storage

    storage = Storage(req.get("storage") or {}, datasources=req.get("datasources") or {})
    out = {}
    for job in req.get("jobs") or []:
        try:
            if job.get("source"):
                out[job["id"]] = run_source_job(job, storage, req.get("datasources") or {})
            else:
                out[job["id"]] = run_job(job, storage, req.get("datasources") or {})
        except Exception as exc:  # noqa: BLE001
            out[job["id"]] = {"error": f"{type(exc).__name__}: {exc}"[:1000]}
    return out
