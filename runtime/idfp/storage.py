"""One storage API for S3-compatible object storage and shared POSIX filesystems.

Every location is written as  idfp://<backend>/<path>  where <backend> is a registered storage backend
(cold, warm, hot, ...). The backend's settings (endpoint, bucket, credentials or mount path) come from
the control plane, so step logic and the runtime never hard-code endpoints. Used by the API server and by
workers on Ray nodes alike.
"""

from __future__ import annotations

import hashlib
import logging
import io
import json
import os
import re
import threading
from functools import lru_cache
from typing import Any

import fsspec

SCHEME = "idfp://"


def make_uri(backend: str, path: str) -> str:
    return f"{SCHEME}{backend}/{path.lstrip('/')}"


def split_uri(uri: str) -> tuple[str, str]:
    if not uri.startswith(SCHEME):
        raise ValueError(f"not an idfp:// URI: {uri!r}")
    rest = uri[len(SCHEME):]
    backend, _, path = rest.partition("/")
    return backend, path


def uri_ext(uri: str | None) -> str:
    """File extension of an item URI (idfp://..., or the file path inside a ds:// URI)."""
    if not uri:
        return ""
    if uri.startswith("ds://"):
        from .connectors.base import is_file_part, parse_part_uri

        part = parse_part_uri(uri)[1]
        if not is_file_part(part):
            return ".jsonl"  # a page of rows (datasource_read): read as a file, it is JSON Lines
        uri = str(part.get("path") or "")
    return os.path.splitext(uri.split("?")[0])[1]


def join(uri: str, *parts: str) -> str:
    out = uri.rstrip("/")
    for p in parts:
        p = str(p).strip("/")
        if p:
            out += "/" + p
    return out


@lru_cache(maxsize=512)
def glob_regex(pattern: str) -> re.Pattern:
    """`**` matches any depth (including none), `*` within one folder, `?` one character."""
    out, i = "", 0
    while i < len(pattern):
        c = pattern[i]
        if pattern.startswith("**/", i):
            out += "(?:.*/)?"
            i += 3
        elif pattern.startswith("**", i):
            out += ".*"
            i += 2
        elif c == "*":
            out += "[^/]*"
            i += 1
        elif c == "?":
            out += "[^/]"
            i += 1
        else:
            out += re.escape(c)
            i += 1
    return re.compile(f"^{out}$", re.IGNORECASE)


def glob_match(rel: str, patterns: list[str] | str | None) -> bool:
    if not patterns:
        return True
    if isinstance(patterns, str):
        patterns = [patterns]
    return any(glob_regex(p).match(rel) for p in patterns)


class Storage:
    """Resolves idfp:// URIs using a {backend_name: config} map.

    config: {"name", "tier", "kind": "s3"|"posix", "s3": {"endpoint","bucket","access_key","secret_key","region"},
             "posix": {"path"}}
    """

    def __init__(self, backends: dict[str, dict], cache_dir: str | None = None, datasources: dict | None = None):
        self.backends = backends
        self.datasources = datasources or {}
        self.cache_dir = cache_dir or os.environ.get("IDFP_CACHE_DIR") or os.path.join(os.path.expanduser("~"), ".cache", "idfp", "inputs")
        self._fs: dict[str, Any] = {}
        self._lock = threading.Lock()

    # ------------------------------------------------------------ resolution

    def cfg(self, backend: str) -> dict:
        try:
            return self.backends[backend]
        except KeyError:
            raise KeyError(f"unknown storage backend {backend!r}") from None

    def _filesystem(self, backend: str):
        with self._lock:
            if backend not in self._fs:
                cfg = self.cfg(backend)
                if cfg["kind"] == "s3":
                    s3 = cfg.get("s3") or {}
                    self._fs[backend] = fsspec.filesystem(
                        "s3",
                        key=s3.get("access_key"),
                        secret=s3.get("secret_key"),
                        endpoint_url=s3.get("endpoint"),
                        client_kwargs={"region_name": s3.get("region") or "us-east-1"},
                        use_listings_cache=False,
                        skip_instance_cache=True,
                    )
                else:
                    self._fs[backend] = fsspec.filesystem("file")
            return self._fs[backend]

    def resolve(self, uri: str) -> tuple[Any, str, dict]:
        backend, path = split_uri(uri)
        cfg = self.cfg(backend)
        fs = self._filesystem(backend)
        if cfg["kind"] == "s3":
            full = f"{cfg['s3']['bucket']}/{path}".rstrip("/")
        else:
            full = os.path.join(cfg["posix"]["path"], *[p for p in path.split("/") if p]).replace("\\", "/")
        return fs, full, cfg

    def _to_uri(self, backend: str, cfg: dict, full_path: str) -> str:
        if cfg["kind"] == "s3":
            prefix = cfg["s3"]["bucket"] + "/"
            rel = full_path[len(prefix):] if full_path.startswith(prefix) else full_path
        else:
            root = cfg["posix"]["path"].replace("\\", "/").rstrip("/")
            rel = full_path.replace("\\", "/")
            rel = rel[len(root):] if rel.startswith(root) else rel
        return make_uri(backend, rel.lstrip("/"))

    # ------------------------------------------------------------ reading

    # ds://<data source>?p={"path": ...}: a file inside a file data source (S3, SFTP, SMB, Hugging Face, ...)
    def _ds_file(self, uri: str):
        from . import connectors

        name, part = connectors.parse_part_uri(uri)
        if name not in self.datasources:
            raise KeyError(f"data source {name!r} is not available to this run")
        if not connectors.is_file_part(part):
            raise ValueError(f"{uri} is not a file")
        return connectors.connect(self.datasources[name], self), part["path"]

    def _ds_rows(self, uri: str) -> bytes | None:
        """A page of rows (ds://<data source>?p={...} without a path, made by datasource_read) as JSON Lines, so file
        and text operators can read it too; None for a file."""
        from . import connectors

        name, part = connectors.parse_part_uri(uri)
        if connectors.is_file_part(part):
            return None
        if name not in self.datasources:
            raise KeyError(f"data source {name!r} is not available to this run")
        rows = connectors.connect(self.datasources[name], self).read(part)
        return "".join(json.dumps(r, ensure_ascii=False, default=str) + "\n" for r in connectors.to_jsonable(rows)).encode("utf-8")

    def read_bytes(self, uri: str) -> bytes:
        if uri.startswith("ds://"):
            rows = self._ds_rows(uri)
            if rows is not None:
                return rows
            conn, path = self._ds_file(uri)
            return conn.read_bytes(path)
        fs, path, _ = self.resolve(uri)
        return fs.cat_file(path)

    def read_text(self, uri: str) -> str:
        return self.read_bytes(uri).decode("utf-8")

    def exists(self, uri: str) -> bool:
        if uri.startswith("ds://"):
            conn, path = self._ds_file(uri)
            return conn.fs.exists(conn.full(path))
        fs, path, _ = self.resolve(uri)
        return fs.exists(path)

    def open(self, uri: str, mode: str = "rb", **kw):
        """Open a file. kw goes to fsspec (e.g. block_size=256 * 1024 to read only a Parquet footer from S3, not 5 MB)."""
        if uri.startswith("ds://"):
            rows = self._ds_rows(uri) if "r" in mode else None
            if rows is not None:
                return io.BytesIO(rows) if "b" in mode else io.StringIO(rows.decode("utf-8"))
            conn, path = self._ds_file(uri)
            return conn.open(path, mode)
        fs, path, cfg = self.resolve(uri)
        if "w" in mode and cfg["kind"] != "s3":
            os.makedirs(os.path.dirname(path), exist_ok=True)
        return fs.open(path, mode, **kw)

    def info(self, uri: str) -> dict:
        if uri.startswith("ds://"):
            conn, path = self._ds_file(uri)
            return conn.fs.info(conn.full(path))
        fs, path, _ = self.resolve(uri)
        return fs.info(path)

    def local_copy(self, uri: str) -> str:
        """A real file path, for libraries that need one. Object-storage files are cached per node."""
        if uri.startswith("ds://"):
            conn, path = self._ds_file(uri)
            if conn.protocol == "file":
                return conn.full(path)
            ext = os.path.splitext(path)[1]
            local = os.path.join(self.cache_dir, hashlib.sha1(uri.encode()).hexdigest() + ext)
            if not os.path.exists(local):
                os.makedirs(self.cache_dir, exist_ok=True)
                tmp = f"{local}.part-{os.getpid()}"
                with open(tmp, "wb") as f:
                    f.write(conn.read_bytes(path))
                os.replace(tmp, local)
            return local
        fs, path, cfg = self.resolve(uri)
        if cfg["kind"] != "s3":
            return path
        ext = os.path.splitext(path)[1]
        local = os.path.join(self.cache_dir, hashlib.sha1(uri.encode()).hexdigest() + ext)
        if not os.path.exists(local):
            os.makedirs(self.cache_dir, exist_ok=True)
            tmp = f"{local}.part-{os.getpid()}"
            fs.get_file(path, tmp)
            os.replace(tmp, local)
        return local

    def find(self, prefix_uri: str, include: list[str] | str | None = None, exclude: list[str] | str | None = None, limit: int | None = None) -> list[dict]:
        """All files under prefix_uri at any depth: [{uri, rel, size, fingerprint}] sorted by rel."""
        backend, _ = split_uri(prefix_uri)
        fs, path, cfg = self.resolve(prefix_uri)
        if not fs.exists(path):
            return []
        found = fs.find(path, detail=True)
        base = path.rstrip("/") + "/"
        out = []
        for p, info in sorted(found.items()):
            p = p.replace("\\", "/")
            if info.get("type") == "directory":
                continue
            rel = p[len(base):] if p.startswith(base) else os.path.basename(p)
            if not glob_match(rel, include) or (exclude and glob_match(rel, exclude)):
                continue
            size = int(info.get("size") or 0)
            etag = str(info.get("ETag") or info.get("etag") or "").strip('"')
            mtime = info.get("mtime") or info.get("LastModified") or ""
            out.append({"uri": self._to_uri(backend, cfg, p), "rel": rel, "size": size, "fingerprint": etag or f"{size}-{mtime}"})
            if limit and len(out) >= limit:
                break
        return out

    def files(self, prefix_uri: str) -> list[dict]:
        """Files directly inside prefix_uri (not recursive): [{uri, rel, size, fingerprint}]."""
        backend, _ = split_uri(prefix_uri)
        fs, path, cfg = self.resolve(prefix_uri)
        if not fs.exists(path):
            return []
        out = []
        for e in fs.ls(path, detail=True):
            if e.get("type") == "directory":
                continue
            p = e["name"].replace("\\", "/")
            size = int(e.get("size") or 0)
            etag = str(e.get("ETag") or "").strip('"')
            out.append({"uri": self._to_uri(backend, cfg, p), "rel": os.path.basename(p), "size": size,
                        "fingerprint": etag or f"{size}-{e.get('mtime') or e.get('LastModified') or ''}"})
        return sorted(out, key=lambda f: f["rel"])

    def subdirs(self, prefix_uri: str) -> list[str]:
        backend, _ = split_uri(prefix_uri)
        fs, path, cfg = self.resolve(prefix_uri)
        if not fs.exists(path):
            return []
        return [self._to_uri(backend, cfg, e["name"].replace("\\", "/")) for e in fs.ls(path, detail=True) if e.get("type") == "directory"]

    # ------------------------------------------------------------ writing

    def write_atomic(self, uri: str, data: bytes) -> str:
        """Write so that readers never see a half-written file. Returns the sha256 of the data."""
        fs, path, cfg = self.resolve(uri)
        if cfg["kind"] == "s3":
            fs.pipe_file(path, data)  # a single PUT: the object appears whole or not at all
        else:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            tmp = f"{path}.tmp-{os.getpid()}-{threading.get_ident()}"
            with open(tmp, "wb") as f:
                f.write(data)
            os.replace(tmp, path)
        return hashlib.sha256(data).hexdigest()

    def write_file_atomic(self, uri: str, local_path: str) -> str:
        """Like write_atomic, from a local file of any size (streamed; S3 uses a multipart upload, which appears
        only when complete). Returns the sha256 of the file."""
        h = hashlib.sha256()
        with open(local_path, "rb") as f:
            while chunk := f.read(1 << 20):
                h.update(chunk)
        fs, path, cfg = self.resolve(uri)
        if cfg["kind"] == "s3":
            fs.put_file(local_path, path)
        else:
            import shutil

            os.makedirs(os.path.dirname(path), exist_ok=True)
            tmp = f"{path}.tmp-{os.getpid()}-{threading.get_ident()}"
            shutil.copyfile(local_path, tmp)
            os.replace(tmp, path)
        return h.hexdigest()

    def copy(self, src_uri: str, dst_uri: str) -> str:
        """Copy a file of any size. The fastest way that works: on shared folders of one file system a hard link (a
        second name for the same data: instant, no extra space; files are never changed in place, so this is safe),
        on one S3 server a server-side copy (no data through this machine), else streamed (constant memory).
        Returns the sha256 of the data, or for a fast copy an id of the source's content (link:/s3copy:...)."""
        fast = self._fast_copy(src_uri, dst_uri)
        if fast:
            return fast
        with self.open(src_uri, "rb") as src:
            return self.write_stream(dst_uri, src)

    def _fast_copy(self, src_uri: str, dst_uri: str) -> str | None:
        """A hard link or a server-side copy when source and target allow it; None: copy the bytes."""
        if src_uri.startswith("ds://") or dst_uri.startswith("ds://"):
            return None
        sfs, spath, scfg = self.resolve(src_uri)
        dfs, dpath, dcfg = self.resolve(dst_uri)
        try:
            if scfg["kind"] != "s3" and dcfg["kind"] != "s3":
                os.makedirs(os.path.dirname(dpath), exist_ok=True)
                tmp = f"{dpath}.tmp-{os.getpid()}-{threading.get_ident()}"
                os.link(spath, tmp)  # fails across file systems (or where links are not allowed): then copied
                os.replace(tmp, dpath)
                st = os.stat(dpath)
                return f"link:{st.st_size}-{st.st_mtime_ns}"
            if scfg["kind"] == "s3" and dcfg["kind"] == "s3":
                a, b = scfg["s3"], dcfg["s3"]
                if (a.get("endpoint"), a.get("access_key")) != (b.get("endpoint"), b.get("access_key")):
                    return None  # another server or account: the bytes must travel
                info = sfs.info(spath)
                sfs.copy(spath, dpath)  # CopyObject, or a multipart copy above 5 GB: the server copies
                return f"s3copy:{info.get('ETag') or info.get('size')}".replace('"', "")
        except Exception as e:  # noqa: BLE001 - any refusal (permissions, another file system, the server): copy the bytes
            logging.getLogger("idfp.storage").info("fast copy %s -> %s not possible (%s): copying the bytes", src_uri, dst_uri, e)
            if scfg["kind"] != "s3" and dcfg["kind"] != "s3":
                try:
                    os.remove(f"{dpath}.tmp-{os.getpid()}-{threading.get_ident()}")
                except OSError:
                    pass
        return None

    def write_stream(self, uri: str, src, chunk: int = 8 << 20) -> str:
        """Write everything read from a file object, streamed and hashed on the way. Like write_atomic, readers
        never see half a file: S3 completes the multipart upload only at the end (aborted on error); a posix target
        is written to a temporary name and renamed. Returns the sha256 of the data."""
        h = hashlib.sha256()
        fs, path, cfg = self.resolve(uri)
        if cfg["kind"] == "s3":
            out = fs.open(path, "wb")
            try:
                while data := src.read(chunk):
                    h.update(data)
                    out.write(data)
            except BaseException:
                if hasattr(out, "discard"):
                    out.discard()  # abort the multipart upload: nothing appears
                raise
            out.close()
        else:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            tmp = f"{path}.tmp-{os.getpid()}-{threading.get_ident()}"
            try:
                with open(tmp, "wb") as out:
                    while data := src.read(chunk):
                        h.update(data)
                        out.write(data)
                os.replace(tmp, path)
            finally:
                if os.path.exists(tmp):
                    os.remove(tmp)
        return h.hexdigest()

    def delete(self, uri: str) -> None:
        fs, path, _ = self.resolve(uri)
        if fs.exists(path):
            fs.rm(path, recursive=True)

    def check(self, backend: str) -> dict:
        """Health check: can we reach the backend's root?"""
        import time

        started = time.time()
        try:
            fs, path, cfg = self.resolve(make_uri(backend, ""))
            if cfg["kind"] == "s3":
                fs.ls(cfg["s3"]["bucket"])
            else:
                os.makedirs(path, exist_ok=True)
                fs.ls(path)
            return {"state": "up", "latency_ms": int((time.time() - started) * 1000)}
        except Exception as exc:  # noqa: BLE001 - reported to the UI
            return {"state": "down", "error": f"{type(exc).__name__}: {exc}"[:500]}
