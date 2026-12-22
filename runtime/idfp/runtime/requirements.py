"""Checking an operator's Python requirements against the worker image (and the package index).

    python -m idfp.runtime.requirements            stdin: {"requirements": [...]}  ->  one JSON answer
    python -m idfp.runtime.requirements --b64 X    the same, input base64-encoded (as a Ray job: no stdin);
                                                    the answer is printed on a line starting with "IDFP_REQCHECK "

The server runs it when a version is published (on the Ray head: it has the same Python packages as the workers),
and the driver uses image_covers() to skip Ray's per-node pip install when the image already has everything.

For each requirement:
    image     the worker image already has a version that fits: nothing is installed
    install   not in the image (or another version): pip installs it on each worker the first time a step needs it
    clash     it would change a package Ray or IDCP itself depends on (numpy, pyarrow, ...): refused
    missing   the package index has no version that fits: refused
    invalid   not a plain "name==version" style requirement: refused
    skipped   its environment marker does not apply to the workers (e.g. ; sys_platform == "win32")

Packages come from the index pip is configured with on the Ray nodes (PIP_INDEX_URL, pip.conf): in a company
network, its internal package server.
"""

from __future__ import annotations

import base64
import json
import os
import re
import subprocess
import sys
from functools import lru_cache
from importlib import metadata

from packaging.requirements import InvalidRequirement, Requirement
from packaging.utils import canonicalize_name

# Packages Ray and the IDCP runtime run on: an operator may use them, but never install another version of them
# (Ray's own pins in docker/ray.Dockerfile plus what the worker process imports).
PROTECTED = {canonicalize_name(n) for n in (
    "ray", "grpcio", "protobuf", "pyarrow", "numpy", "pydantic", "pydantic-core", "msgpack", "aiohttp", "click",
    "pyyaml", "packaging", "requests", "fsspec", "s3fs", "httpx", "pymongo", "pandas",
)}
RESOLVE_SECONDS = 120
BLOCKING = ("invalid", "clash", "missing", "conflict")
# pip could not talk to the package index (then "no matching distribution" says nothing about the packages)
UNREACHABLE = (r"(NewConnectionError|ConnectTimeout|ReadTimeout|Max retries|timed out|Name or service not known"
               r"|Temporary failure in name|ProxyError|SSLError|not a trusted or secure host)")


@lru_cache(maxsize=4096)
def installed(name: str) -> str | None:
    try:
        return metadata.version(name)
    except metadata.PackageNotFoundError:
        return None


def _image_status(text: str) -> dict:
    row: dict = {"requirement": text}
    try:
        req = Requirement(text)
    except InvalidRequirement as e:
        return {**row, "status": "invalid", "message": f"not a valid requirement: {e}"}
    if req.url:
        return {**row, "status": "invalid", "message": "a link or file is not allowed: write name==version (packages come from the package index)"}
    name = canonicalize_name(req.name)
    row["name"] = name
    if req.marker is not None and not req.marker.evaluate():
        return {**row, "status": "skipped", "message": "its marker does not apply to the workers"}
    have = installed(name)
    row["installed"] = have
    if have is not None and req.specifier.contains(have, prereleases=True) and not req.extras:
        return {**row, "status": "image"}
    if name in PROTECTED and have is not None:
        if req.specifier.contains(have, prereleases=True):  # only extras missing: their packages are checked by pip
            return {**row, "status": "install"}
        return {**row, "status": "clash",
                "message": f"the worker image has {name} {have}, which Ray and IDCP need: use a version that fits {have}, or ask an admin to change the image"}
    return {**row, "status": "install"}


def image_covers(reqs: list[str]) -> bool:
    """True when the worker image already satisfies every requirement (nothing to install)."""
    return all(_image_status(r)["status"] in ("image", "skipped") for r in reqs)


DEFAULT_INDEX = "https://pypi.org/simple"


@lru_cache(maxsize=1)
def _index_url() -> str:
    """Where pip takes packages from on this node: PIP_INDEX_URL, else pip.conf, else pypi.org."""
    url = os.environ.get("PIP_INDEX_URL") or ""
    if not url:
        try:
            url = subprocess.run([sys.executable, "-m", "pip", "config", "get", "global.index-url"],
                                 capture_output=True, text=True, timeout=20).stdout.strip()
        except Exception:  # noqa: BLE001
            url = ""
    return url or DEFAULT_INDEX


def _index() -> str:
    """The index address to show people (password hidden)."""
    url = _index_url()
    return re.sub(r"//[^/@]*@", "//***@", url) + (" (pip's default)" if url == DEFAULT_INDEX and not os.environ.get("PIP_INDEX_URL") else "")


def _probe_index() -> str | None:
    """None when the package index answers like a pip index; else why not (for people)."""
    url = _index_url().rstrip("/") + "/"
    where = _index()
    trusted = {h.strip() for h in re.split(r"[\s,]+", os.environ.get("PIP_TRUSTED_HOST", "")) if h.strip()}
    host = re.sub(r"^\w+://([^/@]*@)?", "", url).split("/")[0]
    if url.startswith("http://") and host not in trusted and host.split(":")[0] not in trusted:
        return (f"the package index {where} uses plain http, so pip ignores it: "
                f"an admin sets IDCP_PIP_TRUSTED_HOST={host.split(':')[0]} (see Running on Ray)")
    try:
        import httpx
        with httpx.Client(timeout=15, follow_redirects=True, verify=os.environ.get("PIP_CERT") or True) as c:
            # the index page can list every package (tens of MB): only its status is read
            with c.stream("GET", url, headers={"Accept": "application/vnd.pypi.simple.v1+json, text/html;q=0.1"}) as r:
                pass
    except Exception as e:  # noqa: BLE001
        return f"could not reach the package index {where}: {type(e).__name__}: {str(e)[:200]}"
    if r.status_code in (401, 403):
        return f"the package index {where} refused access (HTTP {r.status_code}): check the user name and password in its address"
    if r.status_code >= 400:
        return f"the package index {where} answered HTTP {r.status_code}: check its address (it should end in /simple)"
    return None


def _resolve(reqs: list[str]) -> dict:
    """Ask pip what it would install (resolving dependencies against the package index), installing nothing."""
    cmd = [sys.executable, "-m", "pip", "install", "--dry-run", "--quiet", "--no-input", "--disable-pip-version-check",
           "--timeout", "15", "--retries", "1", "--report", "-", *reqs]
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=RESOLVE_SECONDS)
    except subprocess.TimeoutExpired:
        return {"error": f"the package index did not answer within {RESOLVE_SECONDS} s"}
    if p.returncode == 0:
        try:
            report = json.loads(p.stdout)
        except ValueError:
            return {"error": "pip gave no report"}
        return {"install": [{"name": canonicalize_name(i["metadata"]["name"]), "version": i["metadata"]["version"]}
                            for i in report.get("install", [])]}
    err = "\n".join(ln for ln in p.stderr.splitlines() if ln.strip() and not ln.startswith("WARNING: Retrying"))
    return {"pip_error": err[-1500:] or f"pip failed (exit {p.returncode})", "raw": p.stderr}


def check(reqs: list[str]) -> dict:
    rows = [_image_status(str(r).strip()) for r in reqs if str(r).strip()]
    out = {"index": _index(), "items": rows, "install": [], "error": None}
    todo = [r["requirement"] for r in rows if r["status"] == "install"]
    problem = _probe_index() if todo else None
    if problem:  # the index itself is not usable: say so, and do not call packages missing
        out["error"] = problem + " — the packages were not checked there"
    elif todo:
        res = _resolve(todo)
        if "install" in res:
            out["install"] = res["install"]
            for pkg in res["install"]:  # a dependency would replace a package Ray needs
                have = installed(pkg["name"])
                if pkg["name"] in PROTECTED and have is not None and have != pkg["version"]:
                    rows.append({"requirement": f"{pkg['name']}=={pkg['version']}", "name": pkg["name"], "installed": have, "status": "clash",
                                 "message": f"needed by these requirements, but the worker image has {pkg['name']} {have}, which Ray and IDCP need: "
                                            "pick versions that work with it, or ask an admin to change the image"})
        elif "pip_error" in res:
            msg = res["pip_error"]
            notfound = set(re.findall(r"No matching distribution found for ([^\s]+)", msg))
            if re.search(UNREACHABLE, res.get("raw", "")):
                out["error"] = f"could not reach the package index ({out['index']}): the packages were not checked there"
            elif notfound:
                for r in rows:
                    if r["requirement"] in notfound or r.get("name") in {canonicalize_name(re.split(r"[<>=!~\[; ]", n)[0]) for n in notfound}:
                        r["status"], r["message"] = "missing", "the package index has no version that fits"
                if not any(r["status"] == "missing" for r in rows):
                    rows.append({"requirement": ", ".join(sorted(notfound)), "status": "missing", "message": "a dependency is not in the package index"})
            elif "ResolutionImpossible" in msg or "conflict" in msg.lower():
                rows.append({"requirement": ", ".join(todo), "status": "conflict", "message": msg})
            else:
                rows.append({"requirement": ", ".join(todo), "status": "conflict", "message": msg})
        else:
            out["error"] = res["error"]
    out["image_only"] = not todo
    out["ok"] = not any(r["status"] in BLOCKING for r in rows)
    return out


def main() -> None:
    if len(sys.argv) > 2 and sys.argv[1] == "--b64":
        req = json.loads(base64.b64decode(sys.argv[2]).decode("utf-8"))
        print("IDFP_REQCHECK " + json.dumps(check(list(req.get("requirements") or []))), flush=True)
    else:
        req = json.loads(sys.stdin.buffer.read().decode("utf-8") or "{}")
        print(json.dumps(check(list(req.get("requirements") or []))), flush=True)


if __name__ == "__main__":
    main()
