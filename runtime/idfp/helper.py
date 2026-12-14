"""Small CLI the Node control plane calls for things only Python can do. It never runs designer code.

    python -m idfp.helper inspect             stdin: [{"id", "code", "class"}]  ->  [{"id", "meta"} | {"id", "error"}]
    python -m idfp.helper describe-connectors ->  [{kind, label, category, fields, capabilities, installed, ...}]
    python -m idfp.helper datasource          stdin: {action: test|browse|preview|read-uri, cfg, datasources, path, spec, uri, limit}
                                              or {action: check-expr, kind: row|dataset, expression} -> {ok} | {error, pos}
    python -m idfp.helper serve               the same, one JSON request per stdin line -> one JSON answer per line

    python -m idfp.helper datasource-upload   stdin: one JSON line {cfg, path, replace}, then the bytes  ->  {path, bytes}
    python -m idfp.helper profile             stdin: {storage, datasources, jobs: [...]}  ->  {job id: profile, checks}
    python -m idfp.helper scan                stdin: {datasource: cfg} | {backend, storage}, include, exclude, skip, depth
                                              ->  {kind, items, errors, truncated, took_ms} | {error}  (idfp/scan.py)
    python -m idfp.helper content-estimate    stdin: {source, storage, datasources, sample, cpus}  ->  rows or files, columns, index size,
                                              time (idfp/content.py, content search)
    python -m idfp.helper content-check       stdin: {storage, datasources, datasets: [{urn, source, updated}]}  ->  {urn: {fp}}
    python -m idfp.helper curator-import      stdin: {zip (base64), previous, taken, allow_older}  ->  {report, package (base64)} | {error}

`inspect` reads class declarations (shape, input_kind, params, ...) with `ast` + literal_eval only.
"""

from __future__ import annotations

import inspect as pyinspect
import json
import re
import sys


def _inspect(items: list[dict]) -> list[dict]:
    from .runtime.loader import inspect_source

    out = []
    for it in items:
        try:
            out.append({"id": it.get("id"), "meta": inspect_source(it.get("code") or "", it.get("class") or None)})
        except (SyntaxError, ValueError) as exc:
            out.append({"id": it.get("id"), "error": f"{type(exc).__name__}: {exc}"})
    return out


def _datasource(req: dict) -> dict:
    """Test, browse or preview a data source (saved or still being edited) for the UI. Never raises."""
    import time
    import traceback

    from . import connectors
    from .storage import Storage

    t = time.time()
    if req.get("action") == "check-expr":  # a check rule's expression, parsed (never run) when it is saved
        from .checkexpr import validate

        return validate(req.get("kind") or "", req.get("expression") or "")
    try:
        storage = Storage(req.get("storage") or {}, datasources=req.get("datasources") or {})
        action = req.get("action")
        if action == "read-uri":
            got = connectors.read_uri(req["uri"], req.get("datasources") or {}, storage, limit=int(req.get("limit") or 20))
            if isinstance(got, (bytes, bytearray)):
                data = bytes(got[: int(req.get("max_bytes") or 65536)])
                text = data.decode("utf-8", errors="replace")
                if "\ufffd" in text or b"\x00" in data:
                    return {"kind": "binary", "bytes": len(got), "truncated": len(got) > len(data)}
                return {"kind": "text", "text": text, "truncated": len(got) > len(data)}
            return {"kind": "records", "rows": connectors.to_jsonable(got[: int(req.get("limit") or 20)])}
        conn = connectors.build(req["cfg"], storage)
        try:
            if action == "test":
                return conn.test()
            if action == "browse":
                return {"entries": conn.browse(req.get("path") or None)}
            if action == "preview":
                return conn.preview(req.get("spec") or {}, int(req.get("limit") or 20))
            return {"error": f"unknown action {action!r}"}
        finally:
            conn.close()
    except Exception as exc:  # noqa: BLE001 - reported to the UI
        msg = f"{type(exc).__name__}: {exc}"
        return {"state": "down", "error": msg[:1500], "latency_ms": int((time.time() - t) * 1000),
                "trace": traceback.format_exc()[-1500:] if req.get("debug") else None}


def _datasource_download(req: dict) -> None:
    """Stream one file of a file data source to stdout (raw bytes). Errors go to stderr with exit code 3."""
    from . import connectors
    from .storage import Storage

    try:
        conn = connectors.build(req["cfg"], Storage(req.get("storage") or {}))
        out = sys.stdout.buffer
        if hasattr(conn, "open") and "files" in conn.capabilities and conn.kind not in ("ckan", "datapackage"):
            with conn.open(req["path"], "rb") as fh:
                while True:
                    chunk = fh.read(1 << 20)
                    if not chunk:
                        break
                    out.write(chunk)
        else:
            out.write(conn.read_bytes(req["path"]))
        out.flush()
        conn.close()
    except Exception as exc:  # noqa: BLE001 - reported to the API
        sys.stderr.write(f"{type(exc).__name__}: {exc}"[:1500])
        sys.exit(3)


def _datasource_upload() -> None:
    """Write one file into a file data source. stdin: one line of JSON {cfg, path, replace, storage}, then the file's
    bytes (streamed). stdout: {"path", "bytes"}. Errors go to stderr: exit 4 when the file exists, 3 otherwise."""
    from . import connectors
    from .storage import Storage

    src = sys.stdin.buffer
    req = json.loads(src.readline().decode("utf-8"))
    try:
        conn = connectors.build(req["cfg"], Storage(req.get("storage") or {}))
        if "upload" not in conn.capabilities:
            raise connectors.ConnectorError(f"{conn.label} cannot receive files")
        if not req.get("replace") and conn.file_exists(req["path"]):
            sys.stderr.write(f"{req['path']} already exists")
            sys.exit(4)
        n = conn.write_stream(req["path"], src)
        conn.close()
    except Exception as exc:  # noqa: BLE001 - reported to the API
        sys.stderr.write(f"{type(exc).__name__}: {exc}"[:1500])
        sys.exit(3)
    sys.stdout.write(json.dumps({"path": req["path"], "bytes": n}))


def _curator_import(req: dict) -> dict:
    """Build the curator_text package from a NeMo Curator source zip (static: nothing from the zip runs here)."""
    import base64

    from .curator.importer import CuratorImportError, build, report

    try:
        res = build(base64.b64decode(req["zip"]), req.get("previous"), req.get("taken") or [], bool(req.get("allow_older")))
    except CuratorImportError as e:
        return {"error": str(e)}
    return {"report": report(res), "package": base64.b64encode(res["package"]).decode("ascii")}


def _serve() -> None:
    """Answer data source actions (the `datasource` command) one per line, for as long as stdin is open: the API keeps
    a few of these waiting, so Test / Explore / preview do not pay Python's start-up and imports each time."""
    import os

    from . import connectors  # imported once, up front

    out = os.fdopen(os.dup(1), "w", encoding="utf-8")
    os.dup2(2, 1)  # whatever a driver prints goes to stderr, never into the answers
    sys.stdout = sys.stderr
    for line in sys.stdin:
        if not line.strip():
            continue
        try:
            result = _datasource(json.loads(line))
        except Exception as exc:  # noqa: BLE001 - a bad request line; _datasource itself never raises
            result = {"state": "down", "error": f"{type(exc).__name__}: {exc}"[:1500]}
        connectors.close_all()  # read-uri pools connections: none stay open between requests
        out.write(json.dumps(result, default=str) + "\n")
        out.flush()


def main() -> None:
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "serve":
        _serve()
        return
    if cmd == "inspect":
        result = _inspect(json.loads(sys.stdin.buffer.read().decode("utf-8")))
    elif cmd == "describe-connectors":
        from .connectors import catalog

        result = catalog()
    elif cmd == "datasource":
        result = _datasource(json.loads(sys.stdin.buffer.read().decode("utf-8")))
    elif cmd == "profile":
        from .profile import run

        result = run(json.loads(sys.stdin.buffer.read().decode("utf-8")))
    elif cmd == "scan":
        from .scan import run as scan

        req, out = json.loads(sys.stdin.buffer.read().decode("utf-8")), sys.stdout
        sys.stdout = sys.stderr  # whatever a driver prints goes to stderr, never into the answer
        try:
            result = scan(req)
        finally:
            sys.stdout = out
    elif cmd in ("content-estimate", "content-check"):
        from . import content

        req, out = json.loads(sys.stdin.buffer.read().decode("utf-8")), sys.stdout
        sys.stdout = sys.stderr  # whatever a driver prints goes to stderr, never into the answer
        try:
            result = content.estimate(req) if cmd == "content-estimate" else content.check(req)
        finally:
            sys.stdout = out
    elif cmd == "curator-import":
        result = _curator_import(json.loads(sys.stdin.buffer.read().decode("utf-8")))
    elif cmd == "datasource-upload":
        _datasource_upload()
        return
    elif cmd == "datasource-download":
        _datasource_download(json.loads(sys.stdin.buffer.read().decode("utf-8")))
        return
    else:
        print(json.dumps({"error": f"unknown command {cmd!r}"}))
        sys.exit(2)
    sys.stdout.write(json.dumps(result, default=str))


if __name__ == "__main__":
    main()
