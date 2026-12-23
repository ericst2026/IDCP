"""Task enumeration and reading of input shards. (From topic_classify; in IDCP the files are read through IDCP
storage: `storage` and the task's `uri`. The splitting and reading logic is unchanged.)

A *task* is the unit of scheduling: a contiguous range of parquet row groups
(~100K docs by default) or one whole jsonl file. Workers never receive single
documents from the scheduler -- they pull a task, read it sequentially from
the shared filesystem and form GPU batches locally.

Task ``path`` is stored *relative to the data root* and resolved by each worker
with ``--data-root`` (env ``DATA_ROOT``), so the same queue/manifest works when the
corpus lives at a different place on each node (e.g. staged to local NVMe).
Absolute paths (manifests made by older versions) are used as-is.
"""

from __future__ import annotations

import gzip
import io
import os

import pyarrow as pa
import pyarrow.parquet as pq

DEFAULT_DATA_ROOT = "data"

PARQUET_EXT = (".parquet",)
JSONL_EXT = (".jsonl.zstd", ".jsonl.zst", ".jsonl.gz", ".json.gz", ".jsonl", ".json")
_ALL_EXT = sorted(PARQUET_EXT + JSONL_EXT, key=len, reverse=True)


def detect_format(path: str) -> str | None:
    p = path.lower()
    if p.endswith(PARQUET_EXT):
        return "parquet"
    if p.endswith(JSONL_EXT):
        return "jsonl"
    return None


def strip_ext(rel: str) -> str:
    low = rel.lower()
    for e in _ALL_EXT:
        if low.endswith(e):
            return rel[: -len(e)]
    return rel


def list_input_files(root: str) -> list[str]:
    out = []
    for dirpath, _, files in os.walk(root, followlinks=True):
        for f in files:
            if detect_format(f):
                out.append(os.path.join(dirpath, f))
    out.sort()
    return out


def resolve_data_root(root: str | None = None) -> str:
    """Explicit arg > $DATA_ROOT > ./data, returned as an absolute path."""
    return os.path.abspath(root or os.environ.get("DATA_ROOT") or DEFAULT_DATA_ROOT)


def task_path(task: dict, data_root: str | None = None) -> str:
    """Absolute path of a task's input file (relative task paths are joined to the data root)."""
    p = task["path"]
    if os.path.isabs(p):
        return p
    return os.path.join(resolve_data_root(data_root), p)


def file_tasks(root: str, path: str, target_rows: int, storage=None, uri: str | None = None, size: int | None = None) -> list[dict]:
    """Split one input file into tasks. ``path`` in each task is relative to ``root``.
    IDCP: with ``storage``, ``path`` is already relative (the file's path under the listed folder) and the file is
    ``uri`` in IDCP storage; each task gets that uri."""
    rel = path if storage is not None else os.path.relpath(path, root).replace(os.sep, "/")
    base = strip_ext(rel)
    fmt = detect_format(path)
    if fmt == "parquet":
        if storage is not None:
            with storage.open(uri, "rb", block_size=256 * 1024) as fh:  # the footer only
                md = pq.ParquetFile(fh).metadata
        else:
            md = pq.ParquetFile(path).metadata
        tasks, start, rows, offset = [], 0, 0, 0
        for i in range(md.num_row_groups):
            rows += md.row_group(i).num_rows
            if rows >= target_rows or i == md.num_row_groups - 1:
                tasks.append(
                    dict(
                        id=f"{rel}:{start}-{i + 1}",
                        path=rel,
                        fmt="parquet",
                        rg=[start, i + 1],
                        row_offset=offset,
                        rows=rows,
                        out=f"{base}/rg{start:05d}-{i + 1:05d}.parquet",
                        **({"uri": uri} if uri else {}),
                    )
                )
                offset += rows
                start, rows = i + 1, 0
        return tasks
    # jsonl: no random access, one task per file (convert to parquet first if files are huge)
    return [
        dict(
            id=rel,
            path=rel,
            fmt="jsonl",
            rg=None,
            row_offset=0,
            rows=-1,
            bytes=size if size is not None else os.path.getsize(path),
            out=f"{base}.parquet",
            **({"uri": uri} if uri else {}),
        )
    ]


def _open_text(path: str, storage=None, uri: str | None = None):
    p = path.lower()
    raw = (lambda: storage.open(uri, "rb")) if storage is not None else (lambda: open(path, "rb"))
    if p.endswith((".zst", ".zstd")):
        import zstandard

        fh = raw()
        reader = zstandard.ZstdDecompressor(max_window_size=2**31).stream_reader(fh, closefd=True)
        return io.TextIOWrapper(reader, encoding="utf-8", errors="replace")
    if p.endswith(".gz"):
        return gzip.open(raw(), "rt", encoding="utf-8", errors="replace")
    return io.TextIOWrapper(raw(), encoding="utf-8", errors="replace")


def _read_jsonl(path: str, columns: list[str], storage=None, uri: str | None = None) -> pa.Table:
    try:
        import orjson

        loads = orjson.loads
    except ImportError:  # pragma: no cover
        import json

        loads = json.loads
    cols: dict[str, list] = {c: [] for c in columns}
    with _open_text(path, storage, uri) as fh:
        for line in fh:
            if not line.strip():
                continue
            rec = loads(line)
            for c in columns:
                cols[c].append(rec.get(c))
    present = {c: v for c, v in cols.items() if any(x is not None for x in v) or not v}
    return pa.table(present) if present else pa.table({})


def read_task(task: dict, columns: list[str], data_root: str | None = None, storage=None) -> pa.Table:
    """Read only the needed columns of a task. Missing columns are silently dropped.
    IDCP: with ``storage``, the task's file is its ``uri`` in IDCP storage."""
    if storage is not None:
        uri, path = task["uri"], task["path"]
        if task["fmt"] == "parquet":
            with storage.open(uri, "rb") as fh:
                pf = pq.ParquetFile(fh, memory_map=False)
                names = set(pf.schema_arrow.names)
                cols = [c for c in columns if c in names]
                a, b = task["rg"]
                return pf.read_row_groups(list(range(a, b)), columns=cols, use_threads=False)
        return _read_jsonl(path, columns, storage, uri)
    path = task_path(task, data_root)
    if task["fmt"] == "parquet":
        pf = pq.ParquetFile(path, memory_map=False)
        names = set(pf.schema_arrow.names)
        cols = [c for c in columns if c in names]
        a, b = task["rg"]
        return pf.read_row_groups(list(range(a, b)), columns=cols, use_threads=False)
    return _read_jsonl(path, columns)
