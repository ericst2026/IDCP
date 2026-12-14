"""Runtime tests: static inspection, the helper CLI, storage globbing, and the generic host running step logic
on local folders. Whole flows (Node control plane + this runtime) are tested in server/test."""

import json
import os
import subprocess
import sys

import pytest

from idfp.runtime.host import list_partition, list_partitions, run_batch
from idfp.runtime.loader import inspect_source
from conftest import std_op
from idfp.storage import Storage, glob_match, make_uri

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


@pytest.fixture()
def backends(tmp_path):
    out = {}
    for name in ("cold", "warm", "hot"):
        os.makedirs(tmp_path / name)
        out[name] = {"name": name, "kind": "posix", "posix": {"path": str(tmp_path / name)}}
    return out


def _spec(backends, step_id, step):
    return {"run_id": "r1", "step_id": step_id, "run_root": make_uri("warm", "runs/r1"), "step": step,
            "storage": backends, "datasources": {}, "run_params": {}}


def test_glob():
    assert glob_match("a.pdf", "**/*.pdf") and glob_match("x/y/a.PDF", "**/*.pdf")
    assert not glob_match("x/a.txt", "**/*.pdf")
    assert glob_match("x/a.pdf", "x/*.pdf") and not glob_match("x/y/a.pdf", "x/*.pdf")


def test_inspect_source_never_executes_code():
    src = '''
from flowsdk import Operator, param
import os
os.system("echo should-never-run")
class Chunk(Operator):
    shape, input_kind = "split", "text"
    params = {"max_chars": param(500, description="size")}
    def process(self, t, ctx):
        yield {"text": t}
'''
    meta = inspect_source(src)
    assert meta["class"] == "Chunk" and meta["shape"] == "split" and meta["input_kind"] == "text"
    assert meta["params"]["max_chars"]["default"] == 500


def test_inspect_source_refuses_what_a_run_would_refuse():
    head = "from flowsdk import Operator, SourceOperator\n"
    with pytest.raises(ValueError, match="no `process` method"):
        inspect_source(head + "class A(Operator):\n    pass\n")
    with pytest.raises(ValueError, match="shape 'bogus' is not one of"):
        inspect_source(head + "class A(Operator):\n    shape = 'bogus'\n    def process(self, v, ctx):\n        return v\n")
    with pytest.raises(ValueError, match="input_kind 'weird' is not one of"):
        inspect_source(head + "class A(Operator):\n    input_kind = 'weird'\n    def process(self, v, ctx):\n        return v\n")
    with pytest.raises(ValueError, match="no `list` method"):
        inspect_source(head + "class S(SourceOperator):\n    pass\n")
    # inherited from a class in the same code, the parallel pair, or a base from elsewhere (cannot tell): accepted
    inspect_source(head + "class B(Operator):\n    def process(self, v, ctx):\n        return v\nclass A(B):\n    pass\n", "A")
    inspect_source(head + "class A(Operator):\n    shape = 'aggregate'\n    def partial(self, g, ctx):\n        pass\n    def combine(self, p, ctx):\n        pass\n")
    inspect_source("from other import Base\nclass A(Base):\n    pass\n", "A")


def test_helper_cli():
    env = {**os.environ, "PYTHONPATH": ROOT}
    out = subprocess.run([sys.executable, "-m", "idfp.helper", "inspect"], input=json.dumps(
        [{"id": "a", "code": "from flowsdk import Operator\nclass A(Operator):\n    output_ext = '.md'\n    def process(self, v, ctx):\n        return v\n"}, {"id": "b", "code": "def ("}]),
        capture_output=True, text=True, env=env, check=True)
    res = json.loads(out.stdout)
    assert res[0]["meta"]["output_ext"] == ".md" and "error" in res[1]
    seed = os.listdir(os.path.join(ROOT, "seed", "operators"))  # one package folder per seed operator
    assert {"list_files", "stage", "merge_text", "records_to_files", "publish_files"} <= set(seed)


SPLIT = '''from flowsdk import Operator
class Words(Operator):
    shape, input_kind = "split", "text"
    def process(self, text, ctx):
        for w in text.split():
            yield {"text": w}
'''
UPPER = '''from flowsdk import Operator
class Upper(Operator):
    input_kind, output_ext = "json", ".json"
    def process_batch(self, rows, ctx):
        if any(r["text"] == "boom" for r in rows):
            raise ValueError("bad batch")
        return [{**r, "text": r["text"].upper(), "n": len(r["text"])} for r in rows]
'''


def test_host_lists_splits_and_isolates_failures(backends):
    st = Storage(backends)
    st.write_atomic(make_uri("cold", "docs/a/one.txt"), b"hello big world")
    st.write_atomic(make_uri("cold", "docs/top.txt"), b"boom ok")
    lst = _spec(backends, "list", {"operator": std_op("list_files"),
                                     "params": {"backend": "cold", "prefix": "docs", "include": ["**/*.txt"]}, "signature": "s1"})
    items = [i for p in list_partitions(lst) for i in list_partition(lst, p)]
    assert sorted(i["key"] for i in items) == ["a/one", "top"]

    split = _spec(backends, "words", {"operator": {"source": "inline", "name": "w", "version": "1", "code": SPLIT},
                                        "shape": "split", "params": {}, "signature": "s2"})
    res = run_batch(split, [{"key": i["key"], "uri": i["uri"], "meta": i["meta"]} for i in items], storage=st)
    one = next(r for r in res if r["key"] == "a/one")
    assert one["status"] == "done" and [c["key"] for c in one["children"]] == ["a/one/0000", "a/one/0001", "a/one/0002"]

    upper = _spec(backends, "upper", {"operator": {"source": "inline", "name": "u", "version": "1", "code": UPPER},
                                        "params": {}, "signature": "s3"})
    kids = [c for r in res for c in r["children"]]
    out = run_batch(upper, [{"key": c["key"], "uri": c["uri"], "meta": c["meta"], "parent": c["key"].rsplit("/", 1)[0]} for c in kids], storage=st)
    by_key = {r["key"]: r for r in out}
    assert by_key["top/0000"]["status"] == "failed" and "bad batch" in by_key["top/0000"]["error"]  # only the bad item
    assert by_key["a/one/0001"]["status"] == "done" and by_key["a/one/0001"]["fields"]["n"] == 3
    assert json.loads(st.read_text(by_key["a/one/0001"]["output_uri"]))["text"] == "BIG"


def test_package_submodule_with_relative_import(tmp_path, monkeypatch):
    """A package operator whose module sits in a folder (pkg.mod) loads as a real submodule: relative imports work,
    and a failed import leaves nothing half-loaded behind."""
    import hashlib
    import io
    import zipfile
    from idfp.runtime import loader

    def pack(files):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as zf:
            for name, text in files.items():
                zf.writestr(name, text)
        return buf.getvalue()

    monkeypatch.setenv("IDFP_PACKAGE_CACHE", str(tmp_path))
    good = pack({"pkg/__init__.py": "", "pkg/_helpers.py": "N = 7\n",
                 "pkg/mod.py": "from flowsdk import Operator\nfrom ._helpers import N\n\nclass Thing(Operator):\n    n = N\n"})
    sha = hashlib.sha256(good).hexdigest()
    cls = loader.load_class({"source": "package", "name": "pkg", "version": "1", "class": "Thing", "module": "pkg.mod",
                             "sha256": sha}, lambda s: good)
    assert cls.n == 7

    bad = pack({"pkg/__init__.py": "", "pkg/mod.py": "import not_a_real_module_xyz\nclass Thing: pass\n"})
    bsha = hashlib.sha256(bad).hexdigest()
    op = {"source": "package", "name": "pkg", "version": "2", "class": "Thing", "module": "pkg.mod", "sha256": bsha}
    for _ in range(2):  # the second try fails the same way (not "class not found")
        with pytest.raises(ModuleNotFoundError):
            loader.load_class(op, lambda s: bad)
