"""Shared test helpers."""

from __future__ import annotations

import hashlib
import io
import os
import tempfile
import zipfile

os.environ.setdefault("IDFP_PACKAGE_CACHE", tempfile.mkdtemp(prefix="idfp-pkg-"))

_PKGS: dict[str, dict] = {}


def std_op(name: str, op: str | None = None) -> dict:
    """A standard operator as the platform publishes it: a package holding its module source (absolute
    imports), placed in the worker package cache, so tests load it through the real package path."""
    want = f"{name}:{op or ''}"
    if want not in _PKGS:
        import yaml

        from idfp.runtime.loader import cache_root, safe_extract

        # exactly what the server installs: the seed package folder, zipped
        folder = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "seed", "operators", name)
        d = yaml.safe_load(open(os.path.join(folder, "operator.yaml"), encoding="utf-8"))
        entry = next(o for o in d["operators"] if o["name"] == (op or d["operators"][0]["name"]))  # op: another operator of the package
        module, cls = entry["entry"].split(":")
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as zf:
            for base, dirs, files in os.walk(folder):
                dirs[:] = [x for x in dirs if x != "__pycache__"]
                for f in files:
                    full = os.path.join(base, f)
                    zf.write(full, os.path.relpath(full, folder).replace(os.sep, "/"))
        _PKGS[want] = package_op(buf.getvalue(), op or name, d["version"], module, cls)
    return _PKGS[want]


def package_op(data: bytes, name: str, version: str, module: str, cls: str) -> dict:
    """An operator from package bytes, placed in the worker package cache (as a worker downloads it)."""
    from idfp.runtime.loader import cache_root, safe_extract

    sha = hashlib.sha256(data).hexdigest()
    root = os.path.join(cache_root(), sha)
    os.makedirs(root, exist_ok=True)
    safe_extract(data, root)
    open(os.path.join(root, ".complete"), "w").close()
    return {"source": "package", "name": name, "version": version, "sha256": sha, "module": module, "class": cls}
