"""File systems and object stores through fsspec: one implementation, a subclass per system.

Every file connector can
  * list files (any depth, include/exclude globs) -> one item per file, read lazily by the workers
    (item URI  ds://<data source>?p={"path": "<relative path>"}),
  * receive files (upload sink),
  * read structured files as rows: Parquet (one item per row group), CSV/TSV, JSON Lines, JSON, Excel,
  * write rows as files (JSON Lines, CSV or Parquet; the name is the content hash, so a retried batch
    overwrites itself instead of duplicating).
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import os
import posixpath
from typing import Any

from ..records import orc_module

from .base import Connector, ConnectorError, bool_setting, field, require, timed, to_jsonable

CAT = "Files & object storage"
AUTH = "Authentication"
ADV = "Options"
STRUCTURED = {".parquet": "parquet", ".pq": "parquet", ".orc": "orc", ".csv": "csv", ".tsv": "tsv", ".jsonl": "jsonl", ".ndjson": "jsonl",
              ".json": "json", ".xlsx": "xlsx"}


def _glob_match(rel, patterns):
    from ..storage import glob_match

    return glob_match(rel, patterns)


class FileConnector(Connector):
    category = CAT
    capabilities = {"files", "upload", "records", "write", "browse"}
    requires = ["fsspec"]
    target_label = "Folder or file"
    query_label = ""
    scan_kind = "folders"
    protocol = "file"

    def __init__(self, cfg, storage=None):
        super().__init__(cfg, storage)
        self._fs = None

    def url_mode(self):
        return False

    # ------------------------------------------------------------ filesystem
    def fs_kwargs(self) -> dict:
        return {}

    def root(self) -> str:
        return ""

    @property
    def fs(self):
        if self._fs is None:
            fsspec = require("fsspec")
            self._fs = fsspec.filesystem(self.protocol, skip_instance_cache=True, **self.fs_kwargs())
        return self._fs

    def full(self, path: str | None) -> str:
        root = self.root().rstrip("/")
        rel = str(path or "").strip("/")
        if ".." in rel.split("/"):
            raise ConnectorError("'..' is not allowed in paths")
        return f"{root}/{rel}" if root and rel else (root or rel)

    def rel(self, full: str) -> str:
        root = self.root().strip("/")
        full = full.replace("\\", "/")
        f = full.lstrip("/")
        return f[len(root):].lstrip("/") if root and f.startswith(root) else f

    def close(self):
        self._fs = None

    # ------------------------------------------------------------ files
    def test(self):
        def go():
            try:
                return {"entries": len(self.fs.ls(self.full(""), detail=False))}
            except FileNotFoundError:
                # an empty prefix in object storage does not exist until something is written: check the bucket
                top = self.root().strip("/").split("/")[0]
                if top and top != self.root().strip("/") and self.fs.exists(top):
                    return {"entries": 0, "note": "the folder is empty"}
                raise
        return timed(go)

    def browse(self, path=None):
        out = []
        try:
            listing = self.fs.ls(self.full(path), detail=True)
        except FileNotFoundError:
            return []
        for info in sorted(listing, key=lambda i: (i.get("type") != "directory", i["name"])):
            rel = self.rel(info["name"])
            is_dir = info.get("type") == "directory"
            out.append({"name": posixpath.basename(rel.rstrip("/")) or rel, "kind": "folder" if is_dir else "file", "path": rel,
                        "detail": "" if is_dir or info.get("size") is None else f"{info['size']} B", "target": rel})  # unknown: no "0 B"
            if len(out) >= 500:
                break
        return out

    def list_files(self, path, include=None, exclude=None):
        base = self.full(path)
        if self._isfile(base):
            info = self.fs.info(base)
            found = {base: info}
            prefix = posixpath.dirname(base.rstrip("/"))
        else:
            try:
                found = self.fs.find(base, detail=True)
            except FileNotFoundError:
                found = {}
            prefix = base.rstrip("/")
        keep = {}
        for p, info in sorted(found.items()):
            if info.get("type") == "directory":
                continue
            pl, pre = p.replace("\\", "/").lstrip("/"), prefix.lstrip("/")
            sub = pl[len(pre):].lstrip("/") if pre and pl.startswith(pre) else (pl if not pre else posixpath.basename(pl))
            if _glob_match(sub, include) and not (exclude and _glob_match(sub, exclude)):
                keep[p] = (sub, info)
        details = self._details({p: info for p, (_, info) in keep.items()})
        out = []
        for p, (sub, _) in keep.items():
            info = details.get(p) or {}
            size = int(info.get("size") or 0)
            tag = str(info.get("ETag") or info.get("etag") or info.get("md5Hash") or info.get("blob_id") or "").strip('"')
            mtime = (info.get("mtime") or info.get("LastModified") or info.get("last_modified") or info.get("Last-Modified")
                     or info.get("updated") or info.get("modify") or "")
            # nothing that changes with the content: never reuse a cached result for it (a constant would hide changes)
            fp = tag or (f"{size}-{mtime}" if mtime else f"{size}-unknown-{os.urandom(8).hex()}")
            out.append({"path": self.rel(p.replace("\\", "/")), "rel": sub, "size": size, "fingerprint": fp})
        return out

    def _details(self, found: dict) -> dict:
        """Size, date or tag of listed files, where the listing lacks them (web folders). Default: the listing's."""
        return found

    def _isfile(self, full):
        return self.fs.isfile(full)

    def read_bytes(self, path):
        return self.fs.cat_file(self.full(path))

    def open(self, path, mode="rb"):
        return self.fs.open(self.full(path), mode)

    def _make_parent(self, full):
        if self.protocol in ("file", "sftp", "ftp", "smb", "webdav", "webhdfs"):
            parent = posixpath.dirname(full)
            if parent:
                missing = []
                if self.protocol == "file":
                    d = parent
                    while d and d != "/" and not os.path.isdir(d):
                        missing.append(d)
                        d = os.path.dirname(d)
                try:
                    self.fs.makedirs(parent, exist_ok=True)
                except Exception:  # noqa: BLE001 - some servers create parents on write
                    pass
                for d in reversed(missing):
                    self._share(d)

    def _share(self, path):
        """A folder or file written by the API's helper (root) gets the owner and group of its folder, so the Ray
        workers (another user) can write there too; folders also get the folder's permissions."""
        if self.protocol != "file" or not hasattr(os, "geteuid") or os.geteuid() != 0:
            return
        try:
            st = os.stat(os.path.dirname(path.rstrip("/")) or "/")
            os.chown(path, st.st_uid, st.st_gid)
            if os.path.isdir(path):
                os.chmod(path, st.st_mode & 0o7777)
            else:
                os.chmod(path, 0o664)
        except OSError:
            pass

    def write_bytes(self, path, data):
        full = self.full(path)
        self._make_parent(full)
        self.fs.pipe_file(full, data)
        self._share(full)

    def file_exists(self, path):
        try:
            return bool(self.fs.exists(self.full(path)))
        except Exception:  # noqa: BLE001 - treated as absent; the write reports real problems
            return False

    def write_stream(self, path, src):
        """Copy in 1 MB pieces, never the whole file in memory."""
        full = self.full(path)
        self._make_parent(full)
        n = 0
        with self.fs.open(full, "wb") as fh:
            while True:
                chunk = src.read(1 << 20)
                if not chunk:
                    break
                fh.write(chunk)
                n += len(chunk)
        self._share(full)
        return n

    # ------------------------------------------------------------ structured files as rows
    @staticmethod
    def _fmt(path: str, fmt: str | None) -> str | None:
        if fmt and fmt != "auto":
            return fmt
        p = path.lower()
        for suffix in (".gz", ".zst", ".bz2"):
            if p.endswith(suffix):
                p = p[: -len(suffix)]
        return STRUCTURED.get(os.path.splitext(p)[1])

    def partitions(self, spec):
        base = spec.get("path") or spec.get("target") or ""
        include = spec.get("include") or None
        files = self.list_files(base, include, spec.get("exclude"))
        out = []
        for f in files:
            fmt = self._fmt(f["path"], spec.get("format"))
            if not fmt:
                continue
            cols = spec.get("columns") or None
            if fmt == "parquet":
                pq = require("pyarrow.parquet", "pyarrow")
                with self.open(f["path"]) as fh:
                    groups = pq.ParquetFile(fh).metadata.num_row_groups
                out += [{"file": f["path"], "fmt": fmt, "rg": i, "c": cols, "fp": f["fingerprint"]} for i in range(groups)]
            elif fmt == "orc":  # one partition per stripe, like Parquet's row groups
                require("pyarrow")
                orc = orc_module()
                with self.open(f["path"]) as fh:
                    stripes = orc.ORCFile(fh).nstripes
                out += [{"file": f["path"], "fmt": fmt, "rg": i, "c": cols, "fp": f["fingerprint"]} for i in range(max(stripes, 1))]
            else:
                out.append({"file": f["path"], "fmt": fmt, "c": cols, "fp": f["fingerprint"]})
        return out

    def read(self, part):
        fmt, path, limit = part["fmt"], part["file"], part.get("limit")
        cols = part.get("c")
        comp = "infer" if any(path.lower().endswith(s) for s in (".gz", ".zst", ".bz2")) else None
        if fmt == "parquet":
            pq = require("pyarrow.parquet", "pyarrow")
            with self.open(path) as fh:
                rows = pq.ParquetFile(fh).read_row_group(int(part.get("rg") or 0), columns=cols).to_pylist()
        elif fmt == "orc":
            require("pyarrow")
            orc = orc_module()
            with self.open(path) as fh:
                f = orc.ORCFile(fh)
                rows = f.read_stripe(int(part.get("rg") or 0), columns=cols).to_pylist() if f.nstripes else []
        elif fmt == "xlsx":
            openpyxl = require("openpyxl")
            wb = openpyxl.load_workbook(io.BytesIO(self.read_bytes(path)), read_only=True, data_only=True)
            ws = wb.worksheets[0]
            it = ws.iter_rows(values_only=True)
            head = [str(h) for h in next(it, [])]
            rows = [dict(zip(head, r)) for r in it]
        else:
            with self.fs.open(self.full(path), "rb", compression=comp) as fh:
                text = io.TextIOWrapper(fh, encoding="utf-8-sig")
                if fmt in ("csv", "tsv"):
                    rows = list(csv.DictReader(text, delimiter="\t" if fmt == "tsv" else ","))
                elif fmt == "jsonl":
                    rows = [json.loads(line) for line in text if line.strip()]
                else:
                    data = json.load(text)
                    if isinstance(data, dict):
                        rows = data.get("data") or data.get("rows") or [data]
                    else:
                        rows = data if isinstance(data, list) else [data]
        if cols and fmt not in ("parquet", "orc"):
            rows = [{c: r.get(c) for c in cols} for r in rows]
        rows = [r if isinstance(r, dict) else {"value": r} for r in rows]
        return to_jsonable(rows[: int(limit)] if limit else rows)

    def sample(self, spec, limit=20):
        parts = self.partitions(spec)
        return self.read({**parts[0], "limit": limit}) if parts else []

    def preview(self, spec, limit=20):
        """Rows when the folder holds tables (CSV, Parquet, ...), else the file list (PDFs, images, ...)."""
        base = spec.get("path") or spec.get("target") or ""
        rows = self.sample({**spec, "path": base}, limit) if "records" in self.capabilities else []
        files = self.list_files(base, spec.get("include"), spec.get("exclude"))
        if rows:
            return {"kind": "records", "rows": to_jsonable(rows[:limit]), "files": files[:2000], "total": len(files)}
        return {"kind": "files", "files": files[:2000], "total": len(files)}

    def write(self, spec, rows):
        if not rows:
            return 0
        fmt = (spec.get("format") or "jsonl").lower()
        if fmt == "auto":
            fmt = "jsonl"
        if fmt == "parquet":
            pa = require("pyarrow")
            pq = require("pyarrow.parquet", "pyarrow")
            buf = io.BytesIO()
            pq.write_table(pa.Table.from_pylist([to_jsonable(r) for r in rows]), buf)
            data, ext = buf.getvalue(), ".parquet"
        elif fmt in ("csv", "tsv"):
            buf = io.StringIO()
            cols = list(dict.fromkeys(k for r in rows for k in r))
            w = csv.DictWriter(buf, cols, delimiter="\t" if fmt == "tsv" else ",")
            w.writeheader()
            w.writerows({k: (json.dumps(v, ensure_ascii=False) if isinstance(v, (dict, list)) else v) for k, v in r.items()} for r in rows)
            data, ext = buf.getvalue().encode("utf-8"), f".{fmt}"
        else:
            data, ext = "".join(json.dumps(r, ensure_ascii=False, default=str) + "\n" for r in rows).encode("utf-8"), ".jsonl"
        name = f"{spec.get('prefix') or 'part'}-{hashlib.sha256(data).hexdigest()[:20]}{ext}"
        self.write_bytes(posixpath.join(str(spec.get("target") or spec.get("path") or "").strip("/"), name), data)
        return len(rows)


# ====================================================================== concrete file systems

class Folder(FileConnector):
    kind, label = "folder", "Mounted folder (NFS, SMB mount, BeeGFS, 3FS, Lustre)"
    description = "A folder mounted at the same path on every node (NFS, BeeGFS, 3FS)."
    fields = [field("path", "Folder path", required=True, placeholder="/mnt/share/data",
                    help="Same path on the API host and every Ray node")]

    def root(self):
        return str(self.s.get("path") or "").replace("\\", "/").rstrip("/")

    def rel(self, full):
        root = self.root()
        full = full.replace("\\", "/")
        return full[len(root):].lstrip("/") if full.startswith(root) else full


class S3(FileConnector):
    kind, label = "s3", "Amazon S3 / S3-compatible"
    description = "Amazon S3 and S3-compatible storage (MinIO, Ceph, R2, Wasabi)."
    protocol = "s3"
    requires = ["s3fs"]
    fields = [field("bucket", "Bucket", required=True), field("prefix", "Folder inside the bucket", placeholder="raw/"),
              field("endpoint_url", "Endpoint URL", placeholder="https://minio.example.com:9000", help="Empty for AWS S3"),
              field("region", "Region"),
              field("access_key", "Access key ID", section=AUTH, help="Empty: the nodes' IAM role / environment"),
              field("secret_key", "Secret access key", "password", section=AUTH, secret=True),
              field("session_token", "Session token", "password", section=AUTH, secret=True),
              field("anon", "Public bucket (no credentials)", "boolean", section=AUTH),
              field("path_style", "Path-style addressing", "boolean", section=ADV, default=True)]

    def fs_kwargs(self):
        kw: dict[str, Any] = {"anon": bool_setting(self.s.get("anon")), "use_listings_cache": False,
                              "client_kwargs": {"region_name": self.s.get("region") or "us-east-1"}}
        if self.s.get("endpoint_url"):
            kw["endpoint_url"] = self.s["endpoint_url"]
        if self.s.get("access_key"):
            kw.update(key=self.s["access_key"], secret=self.s.get("secret_key"), token=self.s.get("session_token") or None)
        if bool_setting(self.s.get("path_style"), True):
            kw["config_kwargs"] = {"s3": {"addressing_style": "path"}}
        return kw

    def root(self):
        return f"{self.s.get('bucket')}/{str(self.s.get('prefix') or '').strip('/')}".rstrip("/")


class GCS(FileConnector):
    kind, label = "gcs", "Google Cloud Storage"
    description = "Google Cloud Storage buckets."
    protocol = "gcs"
    requires = ["gcsfs"]
    fields = [field("bucket", "Bucket", required=True), field("prefix", "Folder inside the bucket"),
              field("project", "Project ID"),
              field("credentials_json", "Service account key (JSON)", "file", section=AUTH, secret=True, accept=".json",
                    help="Empty: the nodes' default credentials"),
              field("anon", "Public bucket (no credentials)", "boolean", section=AUTH),
              field("endpoint_url", "Endpoint URL", section=ADV, placeholder="https://storage.googleapis.com",
                    help="Only for a private endpoint or an emulator (fake-gcs-server)")]

    def fs_kwargs(self):
        kw: dict[str, Any] = {}
        if self.s.get("project"):
            kw["project"] = self.s["project"]
        if self.s.get("credentials_json"):
            kw["token"] = json.loads(self.s["credentials_json"])
        elif bool_setting(self.s.get("anon")):
            kw["token"] = "anon"
        if self.s.get("endpoint_url"):
            kw["endpoint_url"] = self.s["endpoint_url"].rstrip("/")
        return kw

    @property
    def fs(self):
        if self._fs is None and self.s.get("endpoint_url"):
            # gcsfs >= 2026 defaults to an "extended" filesystem that first asks Google's gRPC Storage Control API for the
            # bucket type; a private endpoint or an emulator can't answer it (each call stalls on retries). Use the plain one.
            require("gcsfs")
            from gcsfs.core import GCSFileSystem

            self._fs = GCSFileSystem(skip_instance_cache=True, **self.fs_kwargs())
        return super().fs

    def root(self):
        return f"{self.s.get('bucket')}/{str(self.s.get('prefix') or '').strip('/')}".rstrip("/")


class Azure(FileConnector):
    kind, label = "azure_blob", "Azure Blob Storage / ADLS Gen2"
    description = "Azure Blob Storage and Data Lake Gen2."
    protocol = "abfs"
    requires = ["adlfs"]
    fields = [field("account_name", "Storage account", required=True), field("container", "Container", required=True),
              field("prefix", "Folder inside the container"),
              field("auth", "Authentication", "select", section=AUTH, default="account_key",
                    options=[{"value": "account_key", "label": "Account key"}, {"value": "sas", "label": "SAS token"},
                             {"value": "connection_string", "label": "Connection string"},
                             {"value": "service_principal", "label": "Service principal"}, {"value": "default", "label": "Managed identity / environment"}]),
              field("account_key", "Account key", "password", section=AUTH, secret=True, show_if={"auth": "account_key"}),
              field("sas_token", "SAS token", "password", section=AUTH, secret=True, show_if={"auth": "sas"}),
              field("connection_string", "Connection string", "password", section=AUTH, secret=True, show_if={"auth": "connection_string"}),
              field("tenant_id", "Tenant ID", section=AUTH, show_if={"auth": "service_principal"}),
              field("client_id", "Client ID", section=AUTH, show_if={"auth": "service_principal"}),
              field("client_secret", "Client secret", "password", section=AUTH, secret=True, show_if={"auth": "service_principal"})]

    def fs_kwargs(self):
        a = self.s.get("auth") or "account_key"
        kw: dict[str, Any] = {"account_name": self.s.get("account_name")}
        if a == "account_key":
            kw["account_key"] = self.s.get("account_key")
        elif a == "sas":
            kw["sas_token"] = self.s.get("sas_token")
        elif a == "connection_string":
            kw = {"connection_string": self.s.get("connection_string")}
        elif a == "service_principal":
            kw.update(tenant_id=self.s.get("tenant_id"), client_id=self.s.get("client_id"), client_secret=self.s.get("client_secret"))
        else:
            kw["anon"] = False
        return kw

    def root(self):
        return f"{self.s.get('container')}/{str(self.s.get('prefix') or '').strip('/')}".rstrip("/")


class WebHDFS(FileConnector):
    kind, label = "hdfs", "HDFS (WebHDFS / HttpFS)"
    description = "Hadoop HDFS through WebHDFS or HttpFS."
    protocol = "webhdfs"
    requires = ["requests"]
    fields = [field("host", "NameNode / HttpFS host", required=True), field("port", "Port", "number", default=9870),
              field("path", "Base folder", default="/"), field("use_https", "Use HTTPS", "boolean"),
              field("user", "User name", section=AUTH, help="Simple authentication (user.name)"),
              field("token", "Delegation token", "password", section=AUTH, secret=True)]

    def fs_kwargs(self):
        kw = {"host": self.s.get("host"), "port": int(self.s.get("port") or 9870), "use_https": bool_setting(self.s.get("use_https"))}
        if self.s.get("user"):
            kw["user"] = self.s["user"]
        if self.s.get("token"):
            kw["token"] = self.s["token"]
        return kw

    def root(self):
        return "/" + str(self.s.get("path") or "/").strip("/")


class SFTP(FileConnector):
    kind, label = "sftp", "SFTP / SSH"
    description = "Files over SSH (SFTP)."
    protocol = "sftp"
    requires = ["paramiko"]
    fields = [field("host", "Host", required=True), field("port", "Port", "number", default=22),
              field("path", "Base folder", default="/", placeholder="/home/data"),
              field("username", "User name", section=AUTH, required=True),
              field("auth", "Sign in with", "select", section=AUTH, default="password",
                    options=[{"value": "password", "label": "Password"}, {"value": "key", "label": "Private key"}]),
              field("password", "Password", "password", section=AUTH, secret=True, show_if={"auth": "password"}),
              field("private_key", "Private key (PEM / OpenSSH)", "file", section=AUTH, secret=True, show_if={"auth": "key"}),
              field("passphrase", "Key passphrase", "password", section=AUTH, secret=True, show_if={"auth": "key"}),
              field("known_host_check", "Verify host key", "boolean", section=ADV, default=False)]

    def fs_kwargs(self):
        kw: dict[str, Any] = {"host": self.s.get("host"), "port": int(self.s.get("port") or 22), "username": self.s.get("username"),
                              "timeout": 30, "look_for_keys": False, "allow_agent": False}
        if (self.s.get("auth") or "password") == "key" and self.s.get("private_key"):
            kw["pkey"] = self._pkey()
        else:
            kw["password"] = self.s.get("password")
        return kw

    def _pkey(self):
        paramiko = require("paramiko")
        text, pw = str(self.s["private_key"]), self.s.get("passphrase") or None
        for cls in (getattr(paramiko, n) for n in ("Ed25519Key", "ECDSAKey", "RSAKey") if hasattr(paramiko, n)):
            try:
                return cls.from_private_key(io.StringIO(text), password=pw)
            except Exception:  # noqa: BLE001 - try the next key type
                continue
        raise ConnectorError("could not read the private key (Ed25519, ECDSA or RSA)")

    def root(self):
        return "/" + str(self.s.get("path") or "/").strip("/")


class FTP(FileConnector):
    kind, label = "ftp", "FTP / FTPS"
    description = "FTP and FTPS servers."
    protocol = "ftp"
    fields = [field("host", "Host", required=True), field("port", "Port", "number", default=21),
              field("path", "Base folder", default="/"), field("tls", "Use TLS (FTPS)", "boolean"),
              field("username", "User name", section=AUTH, default="anonymous"),
              field("password", "Password", "password", section=AUTH, secret=True)]

    def fs_kwargs(self):
        return {"host": self.s.get("host"), "port": int(self.s.get("port") or 21), "username": self.s.get("username") or "anonymous",
                "password": self.s.get("password") or "", "tls": bool_setting(self.s.get("tls")), "timeout": 30,
                "use_listings_cache": False}

    def root(self):
        return "/" + str(self.s.get("path") or "/").strip("/")


class SMB(FileConnector):
    kind, label = "smb", "Windows share (SMB / CIFS)"
    description = "Windows shares and NAS over SMB 2/3."
    protocol = "smb"
    requires = ["smbprotocol"]
    fields = [field("host", "Server", required=True), field("port", "Port", "number", default=445),
              field("share", "Share", required=True), field("path", "Folder inside the share"),
              field("username", "User name", section=AUTH, placeholder="DOMAIN\\user or user"),
              field("password", "Password", "password", section=AUTH, secret=True)]

    def fs_kwargs(self):
        return {"host": self.s.get("host"), "port": int(self.s.get("port") or 445), "username": self.s.get("username") or None,
                "password": self.s.get("password") or None}

    def root(self):
        return f"/{self.s.get('share')}/{str(self.s.get('path') or '').strip('/')}".rstrip("/")


class WebDAV(FileConnector):
    kind, label = "webdav", "WebDAV (Nextcloud, ownCloud, SharePoint via WebDAV)"
    description = "WebDAV: Nextcloud, ownCloud, NAS devices."
    protocol = "webdav"
    requires = ["webdav4"]
    fields = [field("base_url", "Server URL", required=True, placeholder="https://cloud.example.com/remote.php/dav/files/me"),
              field("path", "Base folder"),
              field("username", "User name", section=AUTH), field("password", "Password / app token", "password", section=AUTH, secret=True)]

    @property
    def fs(self):
        if self._fs is None:
            mod = require("webdav4.fsspec", "webdav4")
            auth = (self.s["username"], self.s.get("password") or "") if self.s.get("username") else None
            self._fs = mod.WebdavFileSystem(self.s.get("base_url"), auth=auth, follow_redirects=True)
            # Apache mod_dav (and many NAS devices) answers PROPFIND on a folder path without "/" with 301; webdav4
            # does not follow redirects for PROPFIND (exists/info), so folders would look missing
            client = self._fs.client
            plain = client.propfind
            client.propfind = lambda path, data=None, headers=None, follow_redirects=True: plain(path, data, headers, True)
        return self._fs

    def root(self):
        return str(self.s.get("path") or "").strip("/")


class HttpFiles(FileConnector):
    kind, label = "http_files", "Web folder (HTTP/HTTPS)"
    description = "Files on a web server with folder listings. Read only."
    protocol = "http"
    capabilities = {"files", "records", "browse"}
    requires = ["aiohttp"]
    fields = [field("base_url", "Base URL", required=True, placeholder="https://data.example.org/files/"),
              field("headers", "Extra headers (JSON)", "textarea", section=AUTH, secret=True, placeholder='{"Authorization": "Bearer ..."}')]

    def fs_kwargs(self):
        h = json.loads(self.s["headers"]) if self.s.get("headers") else {}
        return {"client_kwargs": {"headers": h}} if h else {}

    def root(self):
        return str(self.s.get("base_url") or "").rstrip("/")

    def full(self, path):
        rel = str(path or "").strip("/")
        if not rel:
            return self.root() + "/"
        url = f"{self.root()}/{rel}"
        # A folder must be addressed with a trailing slash: listings use relative links, and without the slash the
        # server's redirect page would be taken for a file.
        if str(path).endswith("/") or self._is_dir(url):
            return url + "/"
        return url

    def _isfile(self, full):
        return not full.endswith("/") and self.fs.isfile(full)

    def _details(self, found):
        """Folder listings give no size or date: ask the server (HEAD: Content-Length, ETag, Last-Modified), a few
        files at a time, so a changed file gets a new fingerprint."""
        from concurrent.futures import ThreadPoolExecutor

        def head(url):
            try:
                return {**found[url], **self.fs.info(url)}
            except Exception:  # noqa: BLE001 - unknown: the file is never reused from the cache
                return found[url]

        todo = [u for u, i in found.items() if i.get("size") is None or not (i.get("ETag") or i.get("Last-Modified"))]
        with ThreadPoolExecutor(max_workers=8) as pool:
            return {**found, **dict(zip(todo, pool.map(head, todo)))}

    def _is_dir(self, url):
        cache = self.__dict__.setdefault("_dirs", {})
        if url not in cache:
            try:
                cache[url] = bool(self.fs.ls(url + "/", detail=False))
            except Exception:  # noqa: BLE001 - 404 and friends: not a folder
                cache[url] = False
        return cache[url]

    def rel(self, full):
        return full[len(self.root()):].strip("/") if full.startswith(self.root()) else full


class HuggingFace(FileConnector):
    kind, label = "huggingface", "Hugging Face Hub (datasets and models)"
    category = "Datasets & lakehouse"
    description = "Hugging Face Hub datasets and models. Read only for now."
    protocol = "hf"
    capabilities = {"files", "records", "browse", "upload", "write"}
    requires = ["huggingface_hub"]
    target_label = "Folder or file inside the repository"
    fields = [field("repo_id", "Repository", required=True, placeholder="nvidia/Nemotron-Post-Training-Dataset-v1"),
              field("repo_type", "Type", "select", default="dataset", options=["dataset", "model", "space"]),
              field("revision", "Revision (branch, tag or commit)", default="main"),
              field("token", "Access token", "password", section=AUTH, secret=True, help="Needed for gated or private repositories"),
              field("endpoint", "Hub endpoint (mirror)", section=ADV, placeholder="https://huggingface.co")]

    @property
    def fs(self):
        if self._fs is None:
            hf = require("huggingface_hub")
            kw: dict[str, Any] = {"token": self.s.get("token") or None}
            if self.s.get("endpoint"):
                kw["endpoint"] = self.s["endpoint"]
            self._fs = hf.HfFileSystem(**kw)
        return self._fs

    def _check_upload(self):
        from . import capability_enabled

        if not capability_enabled(self.kind, "upload"):
            raise ConnectorError("uploading to Hugging Face is turned off until it has been tested (IDFP_UNTESTED_CONNECTORS=1 turns it on)")

    def write_bytes(self, path, data):
        self._check_upload()
        return super().write_bytes(path, data)

    def write_stream(self, path, src):
        self._check_upload()
        data = src.read()
        super().write_bytes(path, data)
        return len(data)

    def write(self, spec, rows):
        self._check_upload()
        return super().write(spec, rows)

    def root(self):
        t = self.s.get("repo_type") or "dataset"
        prefix = {"dataset": "datasets/", "space": "spaces/"}.get(t, "")
        rev = self.s.get("revision") or "main"
        return f"{prefix}{self.s.get('repo_id')}@{rev.replace('/', '%2F')}" if rev != "main" else f"{prefix}{self.s.get('repo_id')}"


CONNECTORS = [S3, GCS, Azure, Folder, SFTP, FTP, SMB, WebDAV, WebHDFS, HttpFiles, HuggingFace]
