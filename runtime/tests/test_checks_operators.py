"""Quality checks (idfp.profile), the static reader of operator declarations, and fixes in seed operators."""

from __future__ import annotations

import glob
import json
import os

import pytest
import yaml

from conftest import std_op
from idfp.profile import is_table, run_job
from idfp.records import read_rows, write_rows
from idfp.runtime.host import run_batch
from idfp.runtime.loader import inspect_source, load_class
from idfp.storage import Storage, make_uri

SEED = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "seed", "operators")
CSV = b"id,category,amount,email,tags\n1,books,5,a@x.io,\n2,toys,20,b@x.io,\n3,books,30,,\n4,toys,abc,d@x.io,\n"


@pytest.fixture()
def backends(tmp_path):
    out = {}
    for name in ("cold", "warm"):
        os.makedirs(tmp_path / name)
        out[name] = {"name": name, "kind": "posix", "posix": {"path": str(tmp_path / name)}}
    return out


@pytest.fixture()
def st(backends):
    return Storage(backends)


def _put(st, path, data: bytes) -> str:
    uri = make_uri("cold", path)
    st.write_atomic(uri, data)
    return uri


def _checks(st, items, *checks):
    job = {"id": "j", "items": items, "checks": [{"check": c, "args": a} for c, a in checks]}
    return run_job(job, st, {})["checks"]


# ---------------------------------------------------------------- profile.py: quality checks


def test_unreadable_items_make_every_check_not_checked(st):
    csv = _put(st, "in/orders.csv", CSV)
    pdfs = [_put(st, f"in/doc{i}.pdf", b"%PDF-1.4 not rows") for i in range(2)]
    checks = (("min_rows", {"min": 1}), ("not_null", {"field": "id"}), ("max_drop_ratio", {}))

    got = _checks(st, [csv, *pdfs], *checks)
    assert [c["status"] for c in got] == ["error"] * 3
    assert got[0]["detail"] == "2 of 3 items could not be read as rows (not a table: .pdf)"

    got = _checks(st, pdfs, *checks)  # a step of only PDFs: no "0 of 0 rows" pass, no plain min_rows failure
    assert {c["status"] for c in got} == {"error"} and got[1]["detail"].startswith("2 of 2 items could not be read")

    broken = _put(st, "in/broken.jsonl", b'{"id": 1}\n{"id": \n')
    got = _checks(st, [csv, broken], *checks)
    assert {c["status"] for c in got} == {"error"}
    assert got[0]["detail"].startswith("1 of 2 items could not be read as rows (failed to read: ")

    scalar = _put(st, "in/one.json", b'"just text"')
    assert _checks(st, [csv, scalar], ("min_rows", {}))[0]["status"] == "error"

    got = _checks(st, [csv, _put(st, "in/more.jsonl", b'{"id": 9}\n')], *checks)  # all readable: judged as before
    assert [c["status"] for c in got] == ["pass", "pass", "baseline"]


def test_files_of_a_file_data_source_are_tables_only_by_extension(st):
    from idfp.connectors.base import part_uri

    pdfs = [part_uri("files-src", {"path": f"docs/report-{i}.pdf"}) for i in range(3)]
    assert not any(is_table(u) for u in pdfs)
    assert is_table(part_uri("files-src", {"path": "docs/rows.jsonl"}))
    assert is_table(part_uri("files-src", {"file": "docs/rows.csv", "fmt": "csv"}))  # a records partition of a file
    assert is_table(part_uri("pg", {"table": "orders", "offset": 0}))  # a database partition
    got = _checks(st, pdfs, ("min_rows", {"min": 1}))[0]  # PDFs are not read as text lines
    assert got["status"] == "error" and got["detail"] == "3 of 3 items could not be read as rows (not a table: .pdf)"


def test_max_pii_ignores_digit_runs_inside_hashes(st):
    rows = [{"email": "7bdfb2d36d4f5e514ef1698696303544ebbc0a"}, {"card": "pay with 4111 1111 1111 1111 now"}]
    uri = _put(st, "in/hashes.jsonl", write_rows(rows, "jsonl"))
    assert _checks(st, [uri], ("max_pii", {"field": "email"}))[0]["status"] == "pass"
    assert _checks(st, [uri], ("max_pii", {"field": "card"}))[0]["status"] == "fail"


def test_min_rows_honours_zero(st):
    empty = _put(st, "in/empty.jsonl", b"")
    assert _checks(st, [empty], ("min_rows", {"min": 0}))[0]["status"] == "pass"
    assert _checks(st, [empty], ("min_rows", {}))[0]["status"] == "fail"  # no minimum given: at least 1
    assert _checks(st, [empty], ("min_rows", {"min": 1}))[0]["status"] == "fail"


def test_max_pii_scans_text_inside_lists_and_objects(st):
    chat = [{"id": 1, "messages": [{"role": "user", "content": "mail me at someone@example.org"}]},
            {"id": 2, "messages": [{"role": "user", "content": "hello"}]}]
    uri = _put(st, "in/chat.jsonl", write_rows(chat, "jsonl"))
    got = _checks(st, [uri], ("max_pii", {}), ("max_pii", {"field": "messages"}), ("max_pii", {"field": "messages", "ratio": 0.5}))
    assert [c["status"] for c in got] == ["fail", "fail", "pass"]
    assert got[0]["detail"] == "1 of 2 rows with personal data (50.00 %)"
    clean = _put(st, "in/clean.jsonl", write_rows([{"messages": [{"role": "user", "content": "hi"}], "n": 5}], "jsonl"))
    assert [c["status"] for c in _checks(st, [clean], ("max_pii", {}), ("max_pii", {"field": "messages"}))] == ["pass", "pass"]


@pytest.mark.parametrize("check", ["range", "unique", "in_set", "not_null", "max_empty", "text_length", "chat_format"])
def test_misspelt_field_is_an_error(st, check):
    uri = _put(st, "in/orders.csv", CSV)
    got = _checks(st, [uri], (check, {"field": "amout", "min": 0, "values": ["x"]}))[0]
    assert got["status"] == "error"
    assert got["detail"] == 'field "amout" not found in the data (fields: amount, category, email, id, tags)'


def test_field_present_but_sometimes_empty_is_judged(st):
    uri = _put(st, "in/rows.jsonl", write_rows([{"a": 1, "email": "x"}, {"a": 2}, {"a": 3, "email": ""}], "jsonl"))
    got = _checks(st, [uri], ("not_null", {"field": "email"}), ("range", {"field": "a", "min": 0}), ("not_null", {"field": "b"}))
    assert got[0]["status"] == "fail" and got[0]["detail"].startswith("2 of 3 rows empty")
    assert got[1]["status"] == "pass"
    assert got[2]["status"] == "error" and got[2]["detail"] == 'field "b" not found in the data (fields: a, email)'
    empty = _put(st, "in/none.jsonl", b"")  # no rows at all: nothing says the field is wrong
    assert _checks(st, [empty], ("not_null", {"field": "b"}))[0]["status"] == "pass"


# ---------------------------------------------------------------- loader.py: static reading of declarations


def test_unreadable_params_value_is_refused():
    src = '''from flowsdk import Operator, param

COMMON = {"time", "name"}


class FixOcr(Operator):
    name = "fix_ocr"
    params = {
        "keep": param(True, description="ok"),
        "dictionary": param(sorted(COMMON), description="words"),
    }
'''
    with pytest.raises(ValueError, match=r"params\['dictionary'\] \(line 10\): only plain values, param\(\.\.\.\) and module-level constants"):
        inspect_source(src)
    with pytest.raises(ValueError, match=r"params \(line 4\)"):
        inspect_source("from flowsdk import Operator\nclass A(Operator):\n    name = 'a'\n    params = make()\n")
    meta = inspect_source("from flowsdk import Operator\nclass A(Operator):\n    name = 'a'\n    version = make()\n    def process(self, v, ctx):\n        return v\n")
    assert "version" not in meta  # other attributes stay lenient


def _seed_entries():
    for path in sorted(glob.glob(os.path.join(SEED, "*", "operator.yaml"))):
        pkg = yaml.safe_load(open(path, encoding="utf-8"))
        for op in pkg["operators"]:
            yield pkg["name"], op["entry"]


@pytest.mark.parametrize("package,entry", list(_seed_entries()))
def test_every_seed_operator_is_read_statically(package, entry):
    module, cls_name = entry.split(":")
    code = open(os.path.join(SEED, package, *module.split(".")) + ".py", encoding="utf-8").read()
    meta = inspect_source(code, cls_name)
    cls = load_class({**std_op(package), "module": module, "class": cls_name})
    assert meta.get("params", {}) == (getattr(cls, "params", None) or {})  # every parameter, as the class declares it
    for attr in ("version", "output_ext", "shape", "input_kind"):
        if attr in meta:
            assert meta[attr] == getattr(cls, attr), attr


# ---------------------------------------------------------------- seed operators


def _run(backends, st, op: dict, params: dict, uri: str, **step):
    spec = {"run_id": "r1", "step_id": op["class"], "run_root": make_uri("warm", "runs/r1"), "storage": backends, "datasources": {},
            "run_params": {}, "step": {"operator": op, "params": params, "signature": f"{op['class']}-{json.dumps(params, sort_keys=True)}", **step}}
    res = run_batch(spec, [{"key": "t", "uri": uri, "meta": {}}], storage=st)[0]
    assert res["status"] == "done", res.get("error")
    return res


def test_sort_records_puts_empty_values_last(backends, st):
    rows = [{"id": 1, "v": 5}, {"id": 2, "v": ""}, {"id": 3, "v": 30}, {"id": 4}, {"id": 5, "v": 7}]
    uri = _put(st, "in/v.jsonl", write_rows(rows, "jsonl"))
    op = std_op("sort_records")
    for params, want in [({"by": ["v"]}, [1, 5, 3, 2, 4]), ({"by": ["v"], "descending": True}, [3, 5, 1]),
                         ({"by": ["v"], "descending": True, "limit": 4}, [3, 5, 1])]:
        got = [r["id"] for r in read_rows(st.read_bytes(_run(backends, st, op, params, uri)["output_uri"]))]
        assert got[:3] == want[:3] and set(got[3:]) <= {2, 4}, (params, got)
        if not params.get("limit"):
            assert len(got) == 5


def test_rows_to_items_declares_what_it_writes(backends, st):
    uri = _put(st, "in/orders.csv", CSV)
    op = std_op("rows_to_items")
    res = _run(backends, st, op, {"key_field": ""}, uri, shape="split")
    assert all(c["uri"].endswith(".json") for c in res["children"])
    assert load_class(op).output_ext == ".json"
