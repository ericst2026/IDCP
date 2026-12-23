"""Reading and writing tables of records (list of dicts) in the formats flows meet most: JSON, JSON Lines, CSV,
Parquet. Used by the operator host (input_kind "records") and by the built-in record operators."""

from __future__ import annotations

import base64
import csv
import hashlib
import heapq
import io
import json
import os
import re
import struct
import tempfile
from typing import Any, Callable, Iterable, Iterator

FORMATS = ("jsonl", "json", "csv", "parquet")
EXT = {"jsonl": ".jsonl", "json": ".json", "csv": ".csv", "parquet": ".parquet"}


def orc_module():
    """pyarrow.orc. ORC's library looks up time zones in the IANA files (/usr/share/zoneinfo, or TZDIR), even for a file
    without time stamps: where there are none (Windows, slim containers), it is pointed at the tzdata package's copy."""
    if not os.environ.get("TZDIR") and not os.path.isfile("/usr/share/zoneinfo/GMT"):
        try:
            import tzdata

            os.environ["TZDIR"] = os.path.join(os.path.dirname(tzdata.__file__), "zoneinfo")
        except ImportError:
            pass
    import pyarrow.orc as orc

    return orc


def fmt_of(ext_or_name: str | None) -> str | None:
    """'.csv' / 'x.parquet' / 'jsonl' -> the format name, None when unknown. ORC is read, never written (FORMATS)."""
    e = str(ext_or_name or "").lower().rsplit(".", 1)[-1]
    return {"ndjson": "jsonl", "jsonl": "jsonl", "json": "json", "csv": "csv", "tsv": "csv", "parquet": "parquet", "pq": "parquet",
            "orc": "orc"}.get(e)


def read_rows(data: bytes, fmt: str | None = None) -> list[dict]:
    """Bytes -> rows. Without a format: Parquet or ORC by their magic bytes, else JSON / JSON Lines, else CSV."""
    if fmt is None:
        if data[:4] == b"PAR1":
            fmt = "parquet"
        elif data[:3] == b"ORC":
            fmt = "orc"
        else:
            head = data.lstrip()[:1]
            fmt = "json" if head == b"[" else "jsonl" if head == b"{" else "csv"
    if fmt == "parquet":
        import pyarrow.parquet as pq

        return pq.read_table(io.BytesIO(data)).to_pylist()
    if fmt == "orc":
        return orc_module().ORCFile(io.BytesIO(data)).read().to_pylist()
    text = data.decode("utf-8-sig")
    if fmt == "csv":
        sample = text[:4096]
        try:
            dialect = csv.Sniffer().sniff(sample, delimiters=",;\t|") if sample.strip() else csv.excel
        except csv.Error:
            dialect = csv.excel
        return [dict(r) for r in csv.DictReader(io.StringIO(text), dialect=dialect)]
    text = text.strip()
    if not text:
        return []
    if fmt == "json" or text.startswith("["):
        value = json.loads(text)
        return value if isinstance(value, list) else [value]
    if text.startswith("{") and "\n" not in text:
        return [json.loads(text)]
    return [json.loads(line) for line in text.splitlines() if line.strip()]


def _plain(v: Any) -> Any:
    if isinstance(v, (dict, list)):
        return json.dumps(v, ensure_ascii=False, default=str)
    return v


def write_rows(rows: Iterable[dict], fmt: str = "jsonl") -> bytes:
    rows = list(rows)
    if fmt == "jsonl":
        return "".join(json.dumps(r, ensure_ascii=False, default=str) + "\n" for r in rows).encode("utf-8")
    if fmt == "json":
        return json.dumps(rows, ensure_ascii=False, default=str).encode("utf-8")
    columns: list[str] = []
    for r in rows:
        for k in r:
            if k not in columns:
                columns.append(k)
    if fmt == "csv":
        buf = io.StringIO()
        w = csv.DictWriter(buf, fieldnames=columns, extrasaction="ignore", lineterminator="\n")
        w.writeheader()
        for r in rows:
            w.writerow({k: _plain(r.get(k)) for k in columns})
        return buf.getvalue().encode("utf-8")
    if fmt == "parquet":
        out = io.BytesIO()
        _write_parquet(out, columns, lambda: [rows] if rows else [])
        return out.getvalue()
    raise ValueError(f"unknown format {fmt!r} (one of {', '.join(FORMATS)})")


def _write_parquet(dest, columns: list[str], groups: Callable[[], Iterable[list[dict]]]) -> None:
    """Rows (in groups, read twice) -> one Parquet file with every column of every row (missing values null).
    A column whose values do not share one type (e.g. numbers and text) is stored as text."""
    import pyarrow as pa
    import pyarrow.parquet as pq

    text = lambda v: None if v is None else str(_plain(v))  # noqa: E731
    bad = (pa.ArrowException, TypeError, ValueError, OverflowError)
    as_text: set[str] = set()
    types = {k: pa.null() for k in columns}
    for g in groups():  # pass 1: each column's type over all rows
        for k in columns:
            if k in as_text:
                continue
            try:
                t = pa.array([r.get(k) for r in g]).type
                types[k] = pa.unify_schemas([pa.schema([(k, types[k])]), pa.schema([(k, t)])], promote_options="permissive").field(k).type
            except bad:
                as_text.add(k)

    def column(g: list[dict], k: str):
        if k in as_text:
            return pa.array([text(r.get(k)) for r in g], pa.string())
        try:
            return pa.array([r.get(k) for r in g], types[k])
        except bad:
            raise _TextColumn(k) from None

    while True:  # pass 2: write; a column that still does not fit its type is redone as text
        schema = pa.schema([(k, pa.string() if k in as_text else types[k]) for k in columns])
        if hasattr(dest, "seek"):
            dest.seek(0)
            dest.truncate()
        try:
            with pq.ParquetWriter(dest, schema) as w:
                for g in groups():
                    w.write_table(pa.Table.from_arrays([column(g, k) for k in columns], schema=schema))
            return
        except _TextColumn as e:
            as_text.add(e.column)


class _TextColumn(Exception):
    def __init__(self, column: str):
        self.column = column


# ---------------------------------------------------------------- virtual slices (parquet_slices)

def row_groups_of(item) -> list[int] | None:
    """The row groups of its Parquet file a virtual slice stands for (parquet_slices: meta.slice = {uri, row_groups:
    [first, end)}), None for a whole file. Only while the item still points at that file: an item a later step made
    from the slice has its own file (and carries the slice's meta along), so it is read whole."""
    sl = (getattr(item, "meta", None) or {}).get("slice")
    if isinstance(sl, dict) and sl.get("row_groups") and sl.get("uri") == getattr(item, "uri", None):
        first, end = sl["row_groups"]
        return list(range(int(first), int(end)))
    return None


# ---------------------------------------------------------------- streaming (tables larger than memory)

def iter_rows(item, ctx, batch: int = 10_000):
    """The rows of one item, a few at a time: CSV and JSON Lines line by line, Parquet one record batch at a
    time, ORC one stripe at a time. A JSON array file and database partitions are read whole (partitions are already page-sized)."""
    from . import connectors
    from .storage import uri_ext

    uri = item.uri or ""
    if uri.startswith(("mongo://", "ds://")):
        got = connectors.read_uri(uri, getattr(ctx, "_datasources", {}) or {}, ctx.storage)
        yield from (read_rows(bytes(got)) if isinstance(got, (bytes, bytearray)) else got)
        return
    fmt = fmt_of(uri_ext(uri))
    with ctx.storage.open(uri, "rb") as raw:
        sample = raw.read(8192)
        raw.seek(0)
        if fmt is None:
            head = sample.removeprefix(b"\xef\xbb\xbf").lstrip()[:1]
            fmt = ("parquet" if sample[:4] == b"PAR1" else "orc" if sample[:3] == b"ORC" else "json" if head == b"["
                   else "jsonl" if head == b"{" else "csv")
        if fmt == "parquet":
            import pyarrow.parquet as pq

            for b in pq.ParquetFile(raw).iter_batches(batch_size=batch, row_groups=row_groups_of(item)):  # a slice: its row groups only
                yield from b.to_pylist()
            return
        if fmt == "orc":
            f = orc_module().ORCFile(raw)
            for i in range(f.nstripes):
                stripe = f.read_stripe(i)
                for at in range(0, stripe.num_rows, batch):
                    yield from stripe.slice(at, batch).to_pylist()
            return
        text = io.TextIOWrapper(raw, encoding="utf-8-sig", newline="")
        try:
            if fmt == "csv":
                peek = sample.decode("utf-8-sig", errors="ignore")
                try:
                    dialect = csv.Sniffer().sniff(peek[:4096], delimiters=",;\t|") if peek.strip() else csv.excel
                except csv.Error:
                    dialect = csv.excel
                yield from (dict(r) for r in csv.DictReader(text, dialect=dialect))
            elif fmt == "json":
                yield from read_rows(text.read().encode("utf-8"), "json")
            else:
                for line in text:
                    if line.strip():
                        yield json.loads(line)
        finally:
            text.detach()  # the `with` closes the file itself


class TableWriter:
    """Write rows to a local temporary file in a table format without holding them all: JSON Lines line by line,
    JSON as a streamed array. CSV and Parquet need every column up front (rows may add fields late, e.g. `_errors`),
    so their rows go to a local spill first and the file is written at close(), Parquet in row groups.
    `store(ctx, uri)` uploads it as the result."""

    def __init__(self, fmt: str = "jsonl", group_rows: int = 50_000):
        if fmt not in FORMATS:
            raise ValueError(f"format must be one of {', '.join(FORMATS)}")
        self.fmt, self.group_rows, self.rows, self.closed = fmt, group_rows, 0, False
        fd, self.path = tempfile.mkstemp(suffix=EXT[fmt], prefix="idfp-table-")
        os.close(fd)
        self._columns: dict[str, None] = {}  # every field seen, in first-seen order
        self._spill = RowSpill() if fmt in ("csv", "parquet") else None
        self._fh = None if self._spill else open(self.path, "w", encoding="utf-8", newline="")
        if fmt == "json":
            self._fh.write("[")

    def write(self, row: dict) -> None:
        if self.fmt == "jsonl":
            self._fh.write(json.dumps(row, ensure_ascii=False, default=str) + "\n")
        elif self.fmt == "json":
            self._fh.write(("," if self.rows else "") + json.dumps(row, ensure_ascii=False, default=str))
        else:
            self._spill.write(row)
            for k in row:
                if k not in self._columns:
                    self._columns[k] = None
        self.rows += 1

    def write_all(self, rows) -> None:
        for r in rows:
            self.write(r)

    def _groups(self):
        buf: list[dict] = []
        for r in self._spill:
            buf.append(r)
            if len(buf) >= self.group_rows:
                yield buf
                buf = []
        if buf:
            yield buf

    def close(self) -> None:
        if self.closed:
            return
        self.closed = True
        if self._spill is None:
            if self.fmt == "json":
                self._fh.write("]")
            self._fh.close()
            return
        try:
            cols = list(self._columns)
            if self.fmt == "csv":
                with open(self.path, "w", encoding="utf-8", newline="") as fh:
                    if cols:  # no rows: an empty file
                        w = csv.DictWriter(fh, fieldnames=cols, lineterminator="\n")
                        w.writeheader()
                        for r in self._spill:
                            w.writerow({k: _plain(r.get(k)) for k in cols})
            else:
                _write_parquet(self.path, cols, self._groups)
        finally:
            self._spill.remove()

    def discard(self) -> None:
        try:
            self.close()
        finally:
            if os.path.exists(self.path):
                os.remove(self.path)

    def store(self, ctx, uri: str, **fields):
        """Close, upload to `uri`, remove the temp file; returns the step result (with a `rows` field)."""
        from .runtime.host import Written

        try:
            self.close()
            sha = ctx.storage.write_file_atomic(uri, self.path)
        finally:
            if os.path.exists(self.path):
                os.remove(self.path)
        return Written(uri=uri, sha=sha, fields={"rows": self.rows, **fields})


# ---------------------------------------------------------------- spill files: rows on local disk, any size

SPILL_EXT = ".spill"


def _tag(o):
    """JSON for the values JSON lacks, so rows keep their types through a spill (dates from Parquet, ...)."""
    from datetime import date, datetime, time
    from decimal import Decimal

    if isinstance(o, datetime):
        return {"$dt": o.isoformat()}
    if isinstance(o, date):
        return {"$date": o.isoformat()}
    if isinstance(o, time):
        return {"$time": o.isoformat()}
    if isinstance(o, Decimal):
        return {"$dec": str(o)}
    if isinstance(o, (bytes, bytearray)):
        return {"$b64": base64.b64encode(bytes(o)).decode("ascii")}
    if isinstance(o, (set, frozenset)):
        return list(o)
    if hasattr(o, "tolist"):  # numpy scalars and arrays
        return o.tolist()
    return str(o)


def _untag(d: dict):
    if len(d) == 1:
        (k, v), = d.items()
        if k in ("$dt", "$date", "$time", "$dec", "$b64") and isinstance(v, str):
            from datetime import date, datetime, time
            from decimal import Decimal

            return {"$dt": datetime.fromisoformat, "$date": date.fromisoformat, "$time": time.fromisoformat,
                    "$dec": Decimal, "$b64": base64.b64decode}[k](v)
    return d


class RowSpill:
    """Rows in a local scratch file (JSON Lines that keep dates, decimals and bytes). Iterate it to read the rows
    back (any number of times); `store` uploads it as a step result (e.g. a partial state); `remove` deletes it."""

    def __init__(self):
        fd, self.path = tempfile.mkstemp(suffix=SPILL_EXT, prefix="idfp-spill-")
        self._fh = os.fdopen(fd, "w", encoding="utf-8", newline="\n")
        self.rows = 0

    def write(self, row) -> None:
        self._fh.write(json.dumps(row, ensure_ascii=False, default=_tag) + "\n")
        self.rows += 1

    def write_all(self, rows) -> "RowSpill":
        for r in rows:
            self.write(r)
        return self

    def close(self) -> None:
        if not self._fh.closed:
            self._fh.close()

    def __iter__(self) -> Iterator:
        self.close()
        with open(self.path, encoding="utf-8") as fh:
            for line in fh:
                yield json.loads(line, object_hook=_untag)

    def remove(self) -> None:
        self.close()
        if os.path.exists(self.path):
            os.remove(self.path)

    def store(self, ctx, uri: str, **fields):
        from .runtime.host import Written

        try:
            self.close()
            sha = ctx.storage.write_file_atomic(uri, self.path)
        finally:
            self.remove()
        return Written(uri=uri, sha=sha, fields={"rows": self.rows, **fields})


def read_spill(item) -> Iterator:
    """The rows of a stored spill file (an Item), streamed."""
    with item.open("rb") as raw:
        text = io.TextIOWrapper(raw, encoding="utf-8", newline="")
        try:
            for line in text:
                if line.strip():
                    yield json.loads(line, object_hook=_untag)
        finally:
            text.detach()


def merge_sorted(sources: list[Callable[[], Iterable]], key=None, reverse: bool = False, fan_in: int = 64) -> Iterator:
    """Merge already sorted row streams (callables that open them) into one sorted stream. At most `fan_in` are
    open at once: more are merged in rounds through local spill files. Stable: equal rows keep source order."""
    temps: list[RowSpill] = []
    try:
        while len(sources) > fan_in:
            nxt = []
            for i in range(0, len(sources), fan_in):
                s = RowSpill().write_all(heapq.merge(*(f() for f in sources[i:i + fan_in]), key=key, reverse=reverse))
                s.close()
                temps.append(s)
                nxt.append(s.__iter__)
            sources = nxt
        yield from heapq.merge(*(f() for f in sources), key=key, reverse=reverse)
    finally:
        for s in temps:
            s.remove()


def sort_rows(rows: Iterable[dict], key=None, reverse: bool = False, chunk_rows: int = 200_000) -> Iterator:
    """Sort any number of rows: in memory when they fit in `chunk_rows`, else as sorted runs on local disk merged
    back (external merge sort). Stable, like sorted()."""
    buf: list = []
    runs: list[RowSpill] = []
    try:
        for r in rows:
            buf.append(r)
            if len(buf) >= chunk_rows:
                buf.sort(key=key, reverse=reverse)
                runs.append(RowSpill().write_all(buf))
                buf = []
        buf.sort(key=key, reverse=reverse)
        if not runs:
            yield from buf
            return
        if buf:
            runs.append(RowSpill().write_all(buf))
            buf = []
        yield from merge_sorted([s.__iter__ for s in runs], key=key, reverse=reverse)
    finally:
        for s in runs:
            s.remove()


_SEEN = struct.Struct("<16sQ")  # 128-bit row-key hash, row number


def dedupe_rows(rows: Iterable[dict], keyfn: Callable[[dict], Any], keep: str = "first", stats: dict | None = None,
                buckets: int = 32) -> Iterator:
    """Drop duplicate rows (same keyfn(row)), keeping the first or last of each, in the original row order, with
    memory bounded by the largest of `buckets` hash buckets instead of the whole input:
    pass 1 copies the rows to a local spill and writes (key hash, row number) to the bucket of each hash; each
    bucket then keeps one row number per hash; pass 2 streams the spill and emits the kept row numbers."""
    from array import array

    spill = RowSpill()
    files = [tempfile.TemporaryFile() for _ in range(buckets)]
    try:
        n = 0
        for r in rows:
            spill.write(r)
            k = json.dumps(keyfn(r), sort_keys=True, ensure_ascii=False, default=_tag).encode("utf-8")
            h = hashlib.blake2b(k, digest_size=16).digest()
            files[h[0] % buckets].write(_SEEN.pack(h, n))
            n += 1
        if stats is not None:
            stats["rows"] = n
        counts = []
        for f in files:
            f.seek(0)
            best: dict = {}
            for h, seq in _SEEN.iter_unpack(f.read()):
                if keep == "last" or h not in best:
                    best[h] = seq
            kept = array("Q", sorted(best.values()))
            f.seek(0)
            f.truncate()
            kept.tofile(f)
            f.flush()
            counts.append(len(kept))
            del best

        def numbers(f, count):
            f.seek(0)
            while count:
                a = array("Q")
                a.fromfile(f, min(count, 65536))
                count -= len(a)
                yield from a

        wanted = heapq.merge(*(numbers(f, c) for f, c in zip(files, counts)))
        nxt = next(wanted, None)
        for i, r in enumerate(spill):
            if nxt is None:
                break
            if i == nxt:
                yield r
                nxt = next(wanted, None)
    finally:
        spill.remove()
        for f in files:
            f.close()


# ---------------------------------------------------------------- helpers for record operators

def load_rows(item, ctx) -> list[dict]:
    """The rows of one item: a database partition (ds://, mongo://) or a JSON / JSONL / CSV / Parquet file."""
    from . import connectors
    from .storage import uri_ext

    uri = item.uri or ""
    if uri.startswith(("mongo://", "ds://")):
        got = connectors.read_uri(uri, getattr(ctx, "_datasources", {}) or {}, ctx.storage)
        return read_rows(bytes(got)) if isinstance(got, (bytes, bytearray)) else list(got)
    rgs = row_groups_of(item)
    if rgs is not None:  # a virtual slice: read only its row groups, not the whole file
        import pyarrow.parquet as pq

        with ctx.storage.open(uri, "rb") as fh:
            return pq.ParquetFile(fh).read_row_groups(rgs).to_pylist()
    return read_rows(item.read_bytes(), fmt_of(uri_ext(uri)))


def table(rows: list[dict], fmt: str, **fields):
    """An operator result holding a table: stored in `fmt`, with a `rows` field for flow conditions."""
    from flowsdk import Output

    if fmt not in FORMATS:
        raise ValueError(f"format must be one of {', '.join(FORMATS)}")
    return Output(write_rows(rows, fmt), {"rows": len(rows), **fields}, EXT[fmt])


def get_path(row: dict, path: str, default: Any = None) -> Any:
    """row["a"]["b"] for "a.b" (a literal "a.b" key wins)."""
    if path in row:
        return row[path]
    cur: Any = row
    for part in path.split("."):
        if isinstance(cur, dict) and part in cur:
            cur = cur[part]
        else:
            return default
    return cur


_CLAUSE = re.compile(r"^\s*([A-Za-z_][\w.]*)\s*(<=|>=|==|!=|<|>|\bnot in\b|\bin\b|\bcontains\b)\s*(.+?)\s*$")
_OPS = {"<": lambda a, b: a < b, "<=": lambda a, b: a <= b, ">": lambda a, b: a > b, ">=": lambda a, b: a >= b,
        "==": lambda a, b: a == b, "!=": lambda a, b: a != b, "in": lambda a, b: a in b, "not in": lambda a, b: a not in b,
        "contains": lambda a, b: b in a}


def _value(raw: str, params: dict) -> Any:
    r = raw.strip()
    if r.startswith("params."):
        return params.get(r[7:])
    if r.startswith("["):
        return json.loads(r.replace("'", '"'))
    if len(r) >= 2 and r[0] == r[-1] and r[0] in "'\"":
        return r[1:-1]
    low = r.lower()
    if low in ("true", "false"):
        return low == "true"
    if low in ("null", "none"):
        return None
    try:
        return int(r)
    except ValueError:
        pass
    try:
        return float(r)
    except ValueError:
        raise ValueError(f"cannot read value {r!r} (quote text: 'abc')") from None


class ConditionError(ValueError):
    """A condition that cannot be read; `pos` is where in the text (0-based) the bad clause starts."""

    def __init__(self, message: str, pos: int = 0):
        super().__init__(message)
        self.pos = pos


def parse_condition(text: str, params: dict | None = None, allow_params: bool = True) -> list[list[tuple]]:
    """'a > 1 and b == "x" or c in [1, 2]' -> [[(path, op, value), ...], ...]: alternatives (or) of clauses (and).
    Raises ConditionError with the position of the clause it cannot read."""
    params = params or {}
    src = str(text)
    alternatives = []
    for alt, at in _pieces(src, r"\s+or\s+", 0):
        clauses = []
        for part, pos in _pieces(alt, r"\s+and\s+", at):
            m = _CLAUSE.match(part)
            lead = pos + len(part) - len(part.lstrip())
            if not m:
                raise ConditionError(f"cannot parse condition {part.strip()!r} at position {lead + 1} (expected: field < value)", lead)
            raw = m.group(3)
            if not allow_params and raw.strip().startswith("params."):
                raise ConditionError(f"{raw.strip()} at position {lead + 1}: flow parameters are not available here", lead)
            try:
                value = _value(raw, params)
            except (ValueError, json.JSONDecodeError) as exc:
                raise ConditionError(f"{exc} at position {lead + 1}", lead) from None
            clauses.append((m.group(1), m.group(2), value))
        alternatives.append(clauses)
    return alternatives


def _pieces(text: str, sep: str, offset: int):
    """text split on the separator (case-insensitive), with each piece's position in the whole condition."""
    start = 0
    for m in re.finditer(sep, text, flags=re.I):
        yield text[start:m.start()], offset + start
        start = m.end()
    yield text[start:], offset + start


def test_condition(alternatives: list[list[tuple]], row: dict) -> bool:
    """Whether a row meets a parsed condition (see parse_condition): a missing value fails every comparison except
    == and !=; a number compared with text (CSV) reads the text as a number."""
    for clauses in alternatives:
        ok = True
        for path, op, want in clauses:
            got = get_path(row, path)
            if got is None and op not in ("==", "!="):
                ok = False
                break
            try:
                if isinstance(want, (int, float)) and not isinstance(want, bool) and isinstance(got, str):
                    got = float(got)  # CSV values arrive as text
                if not _OPS[op](got, want):
                    ok = False
                    break
            except (TypeError, ValueError):
                ok = False
                break
        if ok:
            return True
    return False


def condition(text: str, params: dict | None = None):
    """'amount > 100 and status == "paid"' -> a predicate over rows. Same syntax as a step's `when:`, plus
    `in [..]`, `not in [..]` and `contains`; `or` between clause groups."""
    alternatives = parse_condition(str(text).strip(), params)
    return lambda row: test_condition(alternatives, row)


def cast(value: Any, kind: str) -> Any:
    if value is None or value == "":
        return None
    kind = kind.lower()
    if kind in ("int", "integer"):
        return int(float(value))
    if kind in ("float", "number", "double"):
        return float(value)
    if kind in ("str", "string", "text"):
        return value if isinstance(value, str) else json.dumps(value, ensure_ascii=False) if isinstance(value, (dict, list)) else str(value)
    if kind in ("bool", "boolean"):
        return value if isinstance(value, bool) else str(value).strip().lower() in ("1", "true", "yes", "y", "t")
    if kind in ("date", "datetime"):
        from datetime import datetime

        d = value if isinstance(value, datetime) else datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return d.date().isoformat() if kind == "date" else d.isoformat()
    if kind == "json":
        return value if isinstance(value, (dict, list)) else json.loads(value)
    raise ValueError(f"unknown type {kind!r} (int, float, str, bool, date, datetime, json)")
