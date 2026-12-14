"""NeMo Curator import (idfp.curator.importer): a small stand-in for a Curator source zip, built here, goes through
the same steps as a real release, and the package it gives runs through the real worker path."""

from __future__ import annotations

import io
import json
import zipfile

import pytest
import yaml

from conftest import package_op
from idfp.curator.importer import CuratorImportError, build, report
from idfp.records import read_rows, write_rows
from idfp.runtime.host import run_batch
from idfp.runtime.loader import inspect_source
from idfp.storage import Storage, make_uri

T = "nemo_curator/stages/text/"

DOC_FILTER = '''
from abc import ABC, abstractmethod


class DocumentFilter(ABC):
    def __init__(self):
        self._name = self.__class__.__name__

    @abstractmethod
    def score_document(self, text: str): ...

    @abstractmethod
    def keep_document(self, score) -> bool: ...
'''
DOC_MODIFIER = '''
from abc import ABC, abstractmethod


class DocumentModifier(ABC):
    @abstractmethod
    def modify_document(self, text: str) -> str: ...
'''
WORDS = '''
from loguru import logger

from nemo_curator.stages.text.filters.doc_filter import DocumentFilter
from nemo_curator.stages.text.utils.constants import SPLIT


class WordCountFilter(DocumentFilter):
    """Keeps documents with a word count in a range."""

    def __init__(self, min_words: int = 2, max_words: int = 100, lang: str = "en"):
        super().__init__()
        self._min, self._max = min_words, max_words

    def score_document(self, text: str) -> int:
        logger.success("scored")
        return len([w for w in SPLIT.split(text) if w])

    def keep_document(self, score: int) -> bool:
        return __MIN_CHECK__ and score <= self._max
'''
TOKENS = '''
from transformers import AutoTokenizer

from nemo_curator.stages.text.filters.doc_filter import DocumentFilter


class TokenCountFilter(DocumentFilter):
    def score_document(self, text): return len(text)
    def keep_document(self, score): return True
'''
NEWLINES = '''
import re

from nemo_curator.stages.text.modifiers.doc_modifier import DocumentModifier


class NewlineNormalizer(DocumentModifier):
    """Turns 3 or more newlines into 2."""

    def modify_document(self, text: str) -> str:
        return re.sub(r"\\n{3,}", "\\n\\n", text)
'''
FILES = {
    "nemo_curator/package_info.py": 'MAJOR = 9\nMINOR = 1\nPATCH = 0\nPRE_RELEASE = ""\n',
    "LICENSE": "Apache License 2.0 (stand-in)\n",
    T + "filters/__init__.py": "from .score_filter import ScoreFilter\n",
    T + "filters/doc_filter.py": DOC_FILTER,
    T + "filters/score_filter.py": "from nemo_curator.stages.base import ProcessingStage\n\nclass ScoreFilter(ProcessingStage): ...\n",
    T + "filters/heuristic/__init__.py": "from .string import WordCountFilter\n",
    T + "filters/heuristic/string.py": WORDS,
    T + "filters/token/token_count.py": TOKENS,
    T + "filters/gpu/gpu.py": "from nemo_curator.tasks import DocumentBatch\nfrom nemo_curator.stages.text.filters.doc_filter import DocumentFilter\n\nclass GpuFilter(DocumentFilter):\n    def score_document(self, t): return 0\n    def keep_document(self, s): return True\n",
    T + "filters/gpu/uses_gpu.py": "from nemo_curator.stages.text.filters.gpu.gpu import GpuFilter\n\nclass OtherFilter(GpuFilter): ...\n",
    T + "modifiers/__init__.py": "from .modifier import Modify\n",
    T + "modifiers/doc_modifier.py": DOC_MODIFIER,
    T + "modifiers/modifier.py": "from nemo_curator.stages.base import ProcessingStage\n",
    T + "modifiers/string/newline_normalizer.py": NEWLINES,
    T + "utils/constants.py": "import re\n\nSPLIT = re.compile(r'\\s+')\n",
    T + "utils/text.py": "import cudf\n",
}


def curator_zip(version=(9, 1, 0), min_check="score >= self._min", root="Curator-x/", extra=None) -> bytes:
    files = {**FILES, **(extra or {})}
    files["nemo_curator/package_info.py"] = f'MAJOR = {version[0]}\nMINOR = {version[1]}\nPATCH = {version[2]}\nPRE_RELEASE = ""\n'
    files[T + "filters/heuristic/string.py"] = WORDS.replace("__MIN_CHECK__", min_check)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for path, text in files.items():
            z.writestr(root + path, text.replace("\n", "\r\n"))  # Windows line endings, as in some release zips
    return buf.getvalue()


def _files(pkg: bytes) -> dict[str, str]:
    z = zipfile.ZipFile(io.BytesIO(pkg))
    return {n: z.read(n).decode("utf-8") for n in z.namelist()}


def test_build_rewrites_and_reports():
    res = build(curator_zip())
    assert res["version"] == "9.1.0" and res["curator_version"] == "9.1.0"
    files = _files(res["package"])
    words = files["curator_text/_curator/filters/heuristic/string.py"]
    assert "from ..doc_filter import DocumentFilter" in words
    assert "from ...utils.constants import SPLIT" in words
    assert "logger = logging.getLogger(__name__)" in words and "logger.info(" in words and "loguru" not in words
    assert "\r" not in words
    assert all("nemo_curator" not in t for n, t in files.items() if n.endswith(".py") and "/_curator/" in n and not n.endswith("_curator/__init__.py"))
    excluded = {e["file"]: e["reason"] for e in res["excluded"]}
    assert "ProcessingStage" in excluded["filters/score_filter.py"]
    assert "nemo_curator.tasks" in excluded["filters/gpu/gpu.py"]
    assert "left out" in excluded["filters/gpu/uses_gpu.py"]
    assert excluded["utils/text.py"] == "no filter or modifier uses it"
    assert "curator_text/_curator/utils/text.py" not in files
    rep = report(res)
    assert [f["name"] for f in rep["filters"]] == ["WordCountFilter", "TokenCountFilter"]
    token = next(f for f in rep["filters"] if f["name"] == "TokenCountFilter")
    assert not token["available"] and token["missing"] == ["transformers"]
    assert [m["name"] for m in rep["modifiers"]] == ["NewlineNormalizer"]
    cat = json.loads(files["curator_text/_curator/catalog.json"])
    wc = next(c for c in cat["classes"] if c["name"] == "WordCountFilter")
    assert [(a["name"], a["default"]) for a in wc["args"]] == [("min_words", 2), ("max_words", 100), ("lang", "en")]
    man = yaml.safe_load(files["operator.yaml"])
    assert man["version"] == "9.1.0" and "9.1.0" in man["description"]
    assert "WordCountFilter" in man["operators"][0]["description"] and "needs transformers" in man["operators"][0]["description"]
    assert files["curator_text/_curator/LICENSE"].startswith("Apache")


def test_every_operator_is_read_statically_with_the_package_version():
    files = _files(build(curator_zip())["package"])
    man = yaml.safe_load(files["operator.yaml"])
    assert len(man["operators"]) == 6
    for o in man["operators"]:
        module, cls = o["entry"].split(":")
        meta = inspect_source(files[module.replace(".", "/") + ".py"], cls)
        assert meta["version"] == "9.1.0", o["name"]


def test_versions_and_comparison():
    first = build(curator_zip())
    prev = first["catalog"]
    with pytest.raises(CuratorImportError, match="nothing to import"):
        build(curator_zip(), prev, ["9.1.0"])
    newer = build(curator_zip((9, 2, 0), "score > self._min"), prev, ["9.1.0"])
    assert newer["version"] == "9.2.0"
    assert [c["name"] for c in newer["diff"]["code"]] == ["WordCountFilter"]
    assert "Code changed: WordCountFilter" in newer["changelog"] and "previous import: 9.1.0" in newer["changelog"]
    again = build(curator_zip((9, 2, 0), "score >= self._min + 0"), newer["catalog"], ["9.1.0", "9.2.0"])
    assert again["version"] == "9.2.1"  # same release imported again: next free patch number
    with pytest.raises(CuratorImportError, match="older than the imported 9.2.0"):
        build(curator_zip((9, 0, 0)), newer["catalog"], ["9.1.0", "9.2.0"])
    with pytest.raises(CuratorImportError, match="below the current"):
        build(curator_zip((9, 0, 0)), newer["catalog"], ["9.1.0", "9.2.0"], allow_older=False) if False else \
            build(curator_zip((9, 1, 0), "score >= self._min - 0"), {**newer["catalog"], "curator_version_tuple": [9, 0, 0]}, ["9.1.0", "9.2.0"])
    older = build(curator_zip((9, 0, 0)), newer["catalog"], ["9.1.0", "9.2.0"], allow_older=True)
    assert older["version"] == "9.0.0"


def test_not_a_curator_zip():
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("hello/readme.md", "hi")
    with pytest.raises(CuratorImportError, match="package_info.py is missing"):
        build(buf.getvalue())
    with pytest.raises(CuratorImportError, match="not a zip"):
        build(b"nope")


def test_changed_base_class_is_refused():
    broken = DOC_FILTER.replace("def keep_document", "def keep")
    with pytest.raises(CuratorImportError, match="no longer defines keep_document"):
        build(curator_zip(extra={T + "filters/doc_filter.py": broken}))


# ---------------------------------------------------------------- the imported package on the worker path

@pytest.fixture(scope="module")
def pkg():
    res = build(curator_zip())
    return res["package"], res["version"]


@pytest.fixture()
def backends(tmp_path):
    out = {}
    for name in ("cold", "warm"):
        (tmp_path / name).mkdir()
        out[name] = {"name": name, "kind": "posix", "posix": {"path": str(tmp_path / name)}}
    return out


def _run(pkg, backends, module, cls, params, rows):
    st = Storage(backends)
    uri = make_uri("cold", "in/t.jsonl")
    st.write_atomic(uri, write_rows(rows, "jsonl"))
    op = package_op(pkg[0], cls, pkg[1], f"curator_text.{module}", cls)
    spec = {"run_id": "r1", "step_id": cls, "run_root": make_uri("warm", "runs/r1"), "storage": backends, "datasources": {},
            "run_params": {}, "step": {"operator": op, "params": params, "signature": f"{cls}-{json.dumps(params, sort_keys=True)}"}}
    res = run_batch(spec, [{"key": "t", "uri": uri, "meta": {}}], storage=st)[0]
    assert res["status"] == "done", res.get("error")
    return res, read_rows(st.read_bytes(res["output_uri"]))


def test_imported_filter_runs(pkg, backends):
    rows = [{"text": "one"}, {"text": "two words"}, {"text": "three words here"}]
    res, out = _run(pkg, backends, "filter", "CuratorFilter", {"filters": [{"name": "WordCountFilter", "args": {"min_words": 2}}]}, rows)
    assert [r["text"] for r in out] == ["two words", "three words here"]
    assert res["fields"]["dropped_WordCountFilter"] == 1


def test_filter_that_cannot_run_here_says_why(pkg, backends):
    st = Storage(backends)
    uri = make_uri("cold", "in/t.jsonl")
    st.write_atomic(uri, write_rows([{"text": "x"}], "jsonl"))
    op = package_op(pkg[0], "CuratorFilter", pkg[1], "curator_text.filter", "CuratorFilter")
    spec = {"run_id": "r1", "step_id": "f", "run_root": make_uri("warm", "runs/r1"), "storage": backends, "datasources": {},
            "run_params": {}, "step": {"operator": op, "params": {"filters": ["TokenCountFilter"]}, "signature": "tc"}}
    res = run_batch(spec, [{"key": "t", "uri": uri, "meta": {}}], storage=st)[0]
    assert res["status"] != "done"
    assert "cannot run on this worker" in res["error"] and "transformers" in res["error"]


def test_curator_join_passes_rows_without_id_through(pkg, backends):
    rows = [{"id": "d1", "segment_id": 1, "text": "b"}, {"text": "lonely one"}, {"id": "d1", "segment_id": 0, "text": "a"},
            {"id": "", "text": "lonely two", "segment_id": 3}, {"id": "d2", "segment_id": 0, "text": "c"}]
    res, got = _run(pkg, backends, "join", "Join", {}, rows)
    assert got == [{"id": "d1", "text": "a\n\nb"}, {"text": "lonely one"}, {"id": "", "text": "lonely two", "segment_id": 3},
                   {"id": "d2", "text": "c"}]
    assert res["fields"]["documents"] == 4


def test_curator_modify_counts_only_changed_text(pkg, backends):
    rows = [{"text": "a\n\n\n\nb"}, {"text": "plain"}, {"text": 5}, {"other": 1}]
    res, got = _run(pkg, backends, "modify", "CuratorModify", {"modifiers": ["NewlineNormalizer"]}, rows)
    assert res["fields"]["rows"] == 4 and res["fields"]["changed"] == 1
    assert got[0]["text"] == "a\n\nb"
