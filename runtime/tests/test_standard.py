"""The standard operator library, loaded the way workers load it (as packages)."""

from __future__ import annotations

import io
import json
import os
import zipfile

import pytest

from conftest import std_op
from idfp.records import condition, read_rows, write_rows
from idfp.runtime.host import run_batch
from idfp.storage import Storage, make_uri


@pytest.fixture()
def backends(tmp_path):
    out = {}
    for name in ("cold", "warm"):
        os.makedirs(tmp_path / name)
        out[name] = {"name": name, "kind": "posix", "posix": {"path": str(tmp_path / name)}}
    return out


def _spec(backends, step_id, op, params, **step):
    return {"run_id": "r1", "step_id": step_id, "run_root": make_uri("warm", "runs/r1"), "storage": backends, "datasources": {},
            "run_params": {"min": 10}, "step": {"operator": std_op(op), "params": params, "signature": f"{step_id}-{op}-{json.dumps(params, sort_keys=True)}-{step.get('shape')}", **step}}


CSV = b"id,category,amount,email,tags\n1,books,5,a@x.io,\n2,toys,20,b@x.io,\n3,books,30,,\n4,toys,abc,d@x.io,\n"


def _one(backends, st, op, params, uri, key="t", **step):
    res = run_batch(_spec(backends, op, op, params, **step), [{"key": key, "uri": uri, "meta": {}}], storage=st)[0]
    assert res["status"] == "done", res.get("error")
    return res


def test_record_formats_round_trip():
    rows = [{"a": 1, "b": "x", "c": None}, {"a": 2, "b": "y", "c": 1.5}]
    for fmt in ("jsonl", "json", "parquet"):
        assert read_rows(write_rows(rows, fmt), fmt) == rows
    assert read_rows(write_rows(rows, "csv")) == [{"a": "1", "b": "x", "c": ""}, {"a": "2", "b": "y", "c": "1.5"}]
    assert read_rows(b"a;b\n1;2\n") == [{"a": "1", "b": "2"}]  # delimiter sniffed


def test_condition_syntax():
    t = condition("amount > 10 and category == 'books' or category in ['toys', 'games'] and amount >= params.min", {"min": 25})
    assert t({"amount": 30, "category": "books"}) and not t({"amount": 5, "category": "books"})
    assert t({"amount": "40", "category": "toys"}) and not t({"amount": 20, "category": "toys"})  # CSV text compared as a number
    assert condition("name contains 'bob'")({"name": "bobby"}) and condition("a.b == 1")({"a": {"b": 1}})
    with pytest.raises(ValueError):
        condition("amount >>> 3")


def test_map_record_operators(backends):
    st = Storage(backends)
    src = make_uri("cold", "in/orders.csv")
    st.write_atomic(src, CSV)

    res = _one(backends, st, "filter_records", {"where": "amount >= params.min", "format": "json"}, src)
    assert res["output_uri"].endswith(".json") and res["fields"]["rows"] == 2 and res["fields"]["dropped"] == 2
    assert [r["id"] for r in json.loads(st.read_bytes(res["output_uri"]))] == ["2", "3"]

    res = _one(backends, st, "reshape_records", {"select": ["id", "amount", "email"], "rename": {"email": "mail"},
                                                 "cast": {"id": "int"}, "defaults": {"email": "unknown"}}, src)
    rows = read_rows(st.read_bytes(res["output_uri"]))
    assert rows[2] == {"id": 3, "amount": "30", "mail": "unknown"}

    res = _one(backends, st, "validate_records", {"required": ["email"], "types": {"amount": "float"}, "on_invalid": "mark"}, src)
    assert res["fields"]["invalid"] == 2 and res["fields"]["valid"] == 2
    bad = run_batch(_spec(backends, "v2", "validate_records", {"types": {"amount": "float"}}), [{"key": "t", "uri": src}], storage=st)[0]
    assert bad["status"] == "failed" and "row 3: amount: not float" in bad["error"]

    res = _one(backends, st, "derive_fields", {"fields": {"label": "{category}-{id}"}}, src)
    assert read_rows(st.read_bytes(res["output_uri"]))[0]["label"] == "books-1"

    res = _one(backends, st, "mask_fields", {"fields": ["email"], "method": "last4"}, src)
    assert read_rows(st.read_bytes(res["output_uri"]))[0]["email"] == "**x.io"

    res = _one(backends, st, "sort_records", {"by": ["amount"], "descending": True, "limit": 2}, src)
    assert [r["id"] for r in read_rows(st.read_bytes(res["output_uri"]))] == ["4", "3"]  # text after numbers, reversed

    res = _one(backends, st, "convert_records", {"format": "parquet"}, src)
    assert res["output_uri"].endswith(".parquet") and len(read_rows(st.read_bytes(res["output_uri"]))) == 4

    nested = make_uri("cold", "in/nested.jsonl")
    st.write_atomic(nested, b'{"id": 1, "user": {"name": "a", "geo": {"cc": "de"}}, "items": [1, 2]}\n')
    res = _one(backends, st, "flatten_records", {"explode": ["items"]}, nested)
    assert read_rows(st.read_bytes(res["output_uri"])) == [{"id": 1, "user.name": "a", "user.geo.cc": "de", "items": 1},
                                                            {"id": 1, "user.name": "a", "user.geo.cc": "de", "items": 2}]

    a = _one(backends, st, "sample_records", {"rows": 2, "seed": 7}, src)
    b = _one(backends, st, "sample_records", {"rows": 2, "seed": 7}, src, key="t")
    assert a["output_sha"] == b["output_sha"] and a["fields"]["rows"] == 2


def test_split_operators(backends):
    st = Storage(backends)
    src = make_uri("cold", "in/orders.csv")
    st.write_atomic(src, CSV)
    res = _one(backends, st, "split_records", {"rows_per_item": 3}, src, shape="split")
    assert [c["key"] for c in res["children"]] == ["t/0000", "t/0001"]
    assert len(read_rows(st.read_bytes(res["children"][0]["uri"]))) == 3
    res = _one(backends, st, "split_records", {"by": "category", "format": "csv"}, src, shape="split")
    assert sorted(c["key"] for c in res["children"]) == ["t/books", "t/toys"] and res["children"][0]["meta"]["category"] in ("books", "toys")
    res = _one(backends, st, "rows_to_items", {"key_field": "email"}, src, shape="split")
    assert [c["key"] for c in res["children"]] == ["t/a@x.io", "t/b@x.io", "t/000002", "t/d@x.io"]
    assert json.loads(st.read_bytes(res["children"][1]["uri"]))["amount"] == "20"


class FakeApi:
    """The control plane's members endpoint: items of the input step, in key order, a page at a time."""

    def __init__(self, members):
        self.members_ = sorted(members, key=lambda m: m["key"])

    def members(self, run_id, step_id, group, after=None, limit=500):
        rows = [m for m in self.members_ if (group == "all" or m["meta"].get("category") == group) and (after is None or m["key"] > after)]
        return rows[:limit]

    def package_bytes(self, sha):
        raise AssertionError("packages are cached in tests")


def test_aggregate_operators(backends):
    st = Storage(backends)
    members = []
    for i, (category, amount) in enumerate([("books", 5), ("toys", 20), ("books", 30), ("toys", 7), ("books", 5)]):
        uri = make_uri("warm", f"runs/r1/read/p{i}.jsonl")
        st.write_atomic(uri, write_rows([{"id": i, "category": category, "amount": amount}, {"id": 100 + i, "category": category, "amount": 1}], "jsonl"))
        members.append({"key": f"p{i}", "uri": uri, "meta": {"category": category}, "fields": {"rows": 2}})
    api = FakeApi(members)
    agg = {"shape": "aggregate", "inputs": ["read"]}

    def run(op, params, key="all", meta=None):
        out = run_batch(_spec(backends, op, op, params, **agg), [{"key": key, "uri": None, "meta": meta or {"count": len(members)}}], storage=st, api=api)[0]
        assert out["status"] == "done", out.get("error")
        return out

    res = run("aggregate_records", {"by": ["category"], "metrics": {"n": "count", "total": "sum:amount", "top": "max:amount", "ids": "distinct:id"}})
    got = {r["category"]: r for r in read_rows(st.read_bytes(res["output_uri"]))}
    assert got["books"] == {"category": "books", "n": 6, "total": 43, "top": 30, "ids": 6} and got["toys"]["total"] == 29
    assert res["fields"]["groups"] == 2

    res = run("aggregate_records", {"metrics": {"avg": "avg:amount"}}, key="books", meta={"count": 3, "group_by": "category", "group_value": "books"})
    assert read_rows(st.read_bytes(res["output_uri"])) == [{"avg": 43 / 6}]

    res = run("combine_records", {"sort_by": ["amount"], "source_field": "from", "format": "csv"})
    rows = read_rows(st.read_bytes(res["output_uri"]))
    assert res["output_uri"].endswith("all.csv") and len(rows) == 10 and rows[-1] == {"id": "2", "category": "books", "amount": "30", "from": "p2"}

    res = run("dedupe_records", {"by": ["category", "amount"]})
    assert res["fields"]["rows"] == 6 and res["fields"]["duplicates"] == 4

    res = run("summarize_items", {})
    assert json.loads(st.read_bytes(res["output_uri"])) == {"group": "all", "items": 5, "total_rows": 10}

    res = run("zip_files", {})
    with zipfile.ZipFile(io.BytesIO(st.read_bytes(res["output_uri"]))) as zf:
        assert zf.namelist() == ["p0.jsonl", "p1.jsonl", "p2.jsonl", "p3.jsonl", "p4.jsonl"]

    res = run("concat_text", {"separator": "\n", "header": "# {key}\n", "field": "x"})
    assert st.read_text(res["output_uri"]).startswith("# p0\n{")


class SliceApi:
    """Members per item key, as the ledger serves them: a slice's members, or a combine item's slices."""

    def __init__(self, by_key):
        self.by_key = by_key

    def members(self, run_id, step_id, key, after=None, limit=500):
        return [m for m in self.by_key[key] if after is None or m["key"] > after][:limit]


@pytest.mark.parametrize("op,params", [
    ("aggregate_records", {"by": ["category"], "metrics": {"n": "count", "total": "sum:amount", "lo": "min:amount", "first": "first:id", "last": "last:id", "ids": "distinct:id"}}),
    ("combine_records", {"sort_by": ["amount", "id"], "format": "parquet"}),
    ("combine_records", {"source_field": "from"}),
    ("dedupe_records", {"by": ["category", "amount"], "keep": "last"}),
    ("concat_text", {"separator": "\n--\n"}),
    ("summarize_items", {}),
])
def test_parallel_slices_equal_one_task(backends, op, params):
    """partial() on two slices on different workers + combine() gives what one task over everything gives."""
    st = Storage(backends)
    members = []
    for i, (category, amount) in enumerate([("books", 5), ("toys", 20), ("books", 30), ("toys", 7), ("books", 5)]):
        uri = make_uri("warm", f"runs/r1/read/p{i}.jsonl")
        st.write_atomic(uri, write_rows([{"id": i, "category": category, "amount": amount}, {"id": 100 + i, "category": category, "amount": 1}], "jsonl"))
        members.append({"key": f"p{i}", "uri": uri, "meta": {"category": category}, "fields": {"rows": 2}})
    agg = {"shape": "aggregate", "inputs": ["read"]}
    spec = _spec(backends, "agg", op, params, **agg)

    def go(api, key, meta):
        out = run_batch(spec, [{"key": key, "uri": None, "meta": meta}], storage=st, api=api)[0]
        assert out["status"] == "done", out.get("error")
        return out

    whole = go(SliceApi({"all": members}), "all", {"count": 5, "phase": "whole"})
    slices = {"all/p-p0": members[:2], "all/p-p2": members[2:]}
    parts = []
    for k, ms in slices.items():
        r = go(SliceApi(slices), k, {"phase": "partial", "count": len(ms), "group_key": "all"})
        parts.append({"key": k, "uri": r["output_uri"], "meta": {}, "fields": r["fields"]})
    combined = go(SliceApi({"all": parts}), "all", {"phase": "combine", "count": 5, "parts": 2})
    assert st.read_bytes(combined["output_uri"]) == st.read_bytes(whole["output_uri"])
    assert {k: v for k, v in combined["fields"].items()} == {k: v for k, v in whole["fields"].items()}


def test_streaming_helpers(tmp_path):
    import random

    from idfp.records import TableWriter, dedupe_rows, sort_rows

    rnd = random.Random(1)
    rows = [{"k": rnd.randint(0, 50), "i": i} for i in range(5000)]
    key = lambda r: r["k"]  # noqa: E731
    assert list(sort_rows(iter(rows), key=key, chunk_rows=300)) == sorted(rows, key=key)  # external merge sort: stable
    assert list(sort_rows(iter(rows), key=key, reverse=True, chunk_rows=300)) == sorted(rows, key=key, reverse=True)
    for keep in ("first", "last"):
        want = {}
        for r in rows:
            if keep == "last" or r["k"] not in want:
                want[r["k"]] = r
        stats = {}
        got = list(dedupe_rows(iter(rows), key, keep, stats, buckets=4))
        assert got == sorted(want.values(), key=lambda r: r["i"]) and stats["rows"] == 5000

    w = TableWriter("parquet", group_rows=2)  # a later row group with text in a number column
    w.write_all([{"a": "x", "n": 1}, {"a": "y", "n": 2}, {"a": 3, "n": 3}])
    w.close()
    import pyarrow.parquet as pq

    assert pq.read_table(w.path).to_pylist()[2] == {"a": "3", "n": 3}
    os.remove(w.path)


def test_content_operators(backends):
    st = Storage(backends)
    txt = make_uri("cold", "in/a.txt")
    st.write_atomic(txt, "Ｈｅｌｌｏ\u0007   world\r\n\n\n\nbye".encode())
    res = _one(backends, st, "clean_text", {}, txt)
    assert st.read_text(res["output_uri"]) == "Hello world\n\nbye\n"

    res = _one(backends, st, "file_info", {}, txt)
    info = json.loads(st.read_bytes(res["output_uri"]))
    assert info["is_text"] and info["lines"] == 5 and info["mime"] == "text/plain" and res["fields"]["size"] == info["size"]

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("docs/one.txt", "1")
        zf.writestr("docs/two.md", "2")
        zf.writestr("__MACOSX/docs/._one.txt", "x")
    arc = make_uri("cold", "in/bundle.zip")
    st.write_atomic(arc, buf.getvalue())
    res = _one(backends, st, "unzip_files", {"include": ["**/*.txt", "**/*.md"]}, arc, key="bundle", shape="split")
    assert [c["key"] for c in res["children"]] == ["bundle/docs/one", "bundle/docs/two"]
    assert st.read_text(res["children"][1]["uri"]) == "2"


def test_split_parquet(backends, tmp_path):
    import pyarrow as pa
    import pyarrow.parquet as pq

    st = Storage(backends)
    table = pa.table({"id": list(range(10_000)), "text": [f"row {i} " * 5 for i in range(10_000)]})
    local = tmp_path / "big.parquet"
    pq.write_table(table, local, row_group_size=10_000)  # one row group: split by rows, not by row groups
    src = make_uri("cold", "in/big.parquet")
    st.write_file_atomic(src, str(local))
    res = _one(backends, st, "split_parquet", {"rows_per_piece": 3000}, src, shape="split")
    kids = res["children"]
    assert [c["key"] for c in kids] == ["t/00000", "t/00001", "t/00002", "t/00003"]
    assert [c["meta"]["rows"] for c in kids] == [3000, 3000, 3000, 1000]
    back = pa.concat_tables(pq.read_table(io.BytesIO(st.read_bytes(c["uri"]))) for c in kids)
    assert back.schema.equals(table.schema) and back.column("id").to_pylist() == list(range(10_000))
    # by size: a target larger than the file passes it on as it is (no copy)
    res = _one(backends, st, "split_parquet", {"target_mb": 1024}, src, shape="split")
    assert [(c["key"], c["uri"], c["meta"]["copied"]) for c in res["children"]] == [("t", src, False)]
    # by size: a tiny target gives several pieces
    res = _one(backends, st, "split_parquet", {"target_mb": 1, "rows_per_piece": 0}, src, shape="split")
    assert sum(c["meta"]["rows"] for c in res["children"]) == 10_000
    # by size, when the pieces compress better than the source: the first piece is measured and the rest come out near the target
    import random
    rnd = random.Random(7)
    loose = pa.table({"id": list(range(200_000)), "text": ["%032x" % rnd.getrandbits(128) for _ in range(200_000)]})
    local2 = tmp_path / "loose.parquet"
    pq.write_table(loose, local2, compression="none")
    src2 = make_uri("cold", "in/loose.parquet")
    st.write_file_atomic(src2, str(local2))
    res = _one(backends, st, "split_parquet", {"target_mb": 1, "compression": "zstd"}, src2, shape="split")
    kids = res["children"]
    assert sum(c["meta"]["rows"] for c in kids) == 200_000
    sizes = [len(st.read_bytes(c["uri"])) / (1024 * 1024) for c in kids[1:-1]]
    assert sizes and all(0.8 < s < 1.2 for s in sizes), sizes


def _parquet_folder(st, tmp_path, files):
    """Parquet files under cold:in/tbl/ (rows per file, rows per row group); returns all rows' ids in order."""
    import pyarrow as pa
    import pyarrow.parquet as pq

    ids, start = [], 0
    for n, (rows, rg) in enumerate(files):
        t = pa.table({"id": list(range(start, start + rows)), "text": [f"row {i} " * 8 for i in range(start, start + rows)]})
        local = tmp_path / f"f{n}.parquet"
        pq.write_table(t, local, row_group_size=rg, compression="snappy")
        st.write_file_atomic(make_uri("cold", f"in/tbl/f{n:02d}.parquet"), str(local))
        ids += list(range(start, start + rows))
        start += rows
    return ids


def _source(backends, op, params, pkg="split_parquet"):
    from idfp.runtime.host import list_partition, list_partitions

    spec = {"run_id": "r1", "step_id": "list", "run_root": make_uri("warm", "runs/r1"), "storage": backends, "datasources": {},
            "run_params": {}, "step": {"operator": std_op(pkg, op), "params": params, "signature": f"list-{op}", "shape": "source"}}
    return [it for p in list_partitions(spec) for it in list_partition(spec, p)]


def test_parquet_plan_numbered_split_into_output_folder(backends, tmp_path):
    import pyarrow as pa
    import pyarrow.parquet as pq

    st = Storage(backends)
    ids = _parquet_folder(st, tmp_path, [(25_000, 5_000), (4_000, 4_000), (31_000, 10_000)])
    files = _source(backends, "parquet_plan", {"backend": "cold", "prefix": "in/tbl", "rows_per_piece": 10_000})
    assert [f["key"] for f in files] == ["f00", "f01", "f02"]
    assert [(f["meta"]["plan"]["first"], f["meta"]["plan"]["parts"]) for f in files] == [(0, 3), (3, 1), (4, 4)]
    out = {"backend": "warm", "path": "tables/tbl"}
    kids = []
    for f in files:  # each file on its own (in a run: in parallel), the numbers come from the plan
        res = run_batch(_spec(backends, "split", "split_parquet", {}, shape="split", output=out),
                        [{"key": f["key"], "uri": f["uri"], "meta": f["meta"]}], storage=st)[0]
        assert res["status"] == "done", res.get("error")
        kids += res["children"]
    assert [c["key"] for c in kids] == [f"part-{n:06d}" for n in range(8)]
    assert all(c["uri"] == make_uri("warm", f"tables/tbl/r1/{c['key']}.parquet") for c in kids)  # the output folder, not runs/
    back = pa.concat_tables(pq.read_table(io.BytesIO(st.read_bytes(c["uri"]))) for c in kids)
    assert back.column("id").to_pylist() == ids
    assert pq.ParquetFile(io.BytesIO(st.read_bytes(kids[0]["uri"]))).metadata.row_group(0).column(0).compression == "SNAPPY"  # "same"
    # by size: the plan works the rows per piece out from each file's compressed size
    files = _source(backends, "parquet_plan", {"backend": "cold", "prefix": "in/tbl", "target_mb": 0.05})
    assert sum(f["meta"]["plan"]["parts"] for f in files) == files[-1]["meta"]["plan"]["first"] + files[-1]["meta"]["plan"]["parts"]


def test_parquet_slices_virtual_split(backends, tmp_path):
    import pyarrow.parquet as pq

    st = Storage(backends)
    ids = _parquet_folder(st, tmp_path, [(25_000, 5_000), (4_000, 4_000), (31_000, 10_000)])
    rg = pq.ParquetFile(io.BytesIO(st.read_bytes(make_uri("cold", "in/tbl/f00.parquet")))).metadata.row_group(0)
    one = sum(rg.column(c).total_compressed_size for c in range(rg.num_columns)) / (1024 * 1024)
    slices = _source(backends, "parquet_slices", {"backend": "cold", "prefix": "in/tbl", "target_mb": one * 2.5})
    assert [s["key"] for s in slices] == [f"part-{n:06d}" for n in range(len(slices))]
    assert [s["meta"]["slice"]["row_groups"] for s in slices if s["meta"]["source_key"] == "f00"] == [[0, 2], [2, 4], [4, 5]]
    assert all(s["uri"].startswith(make_uri("cold", "in/tbl/")) for s in slices)  # nothing copied
    # a table operator reads only its slice's row groups: the slices together are the table, once
    got = []
    for s in slices:
        res = run_batch(_spec(backends, "keep", "filter_records", {"where": "id >= 0"}),
                        [{"key": s["key"], "uri": s["uri"], "meta": s["meta"]}], storage=st)[0]
        assert res["status"] == "done", res.get("error")
        rows = read_rows(st.read_bytes(res["output_uri"]), "jsonl")
        assert len(rows) == s["meta"]["rows"]
        got += [r["id"] for r in rows]
    assert got == ids


def test_storage_fast_copy_hard_link(backends):
    st = Storage(backends)
    src, dst = make_uri("cold", "a/x.bin"), make_uri("cold", "b/y.bin")
    st.write_atomic(src, b"data")
    assert st.copy(src, dst).startswith("link:") and st.read_bytes(dst) == b"data"


def test_publish_files_layout(backends):
    st = Storage(backends)
    src = make_uri("warm", "runs/r1/split/part-00000/00003.parquet")
    st.write_atomic(src, b"piece")
    # tree (default): the folders of the key, under <path>/<run id>/
    res = _one(backends, st, "publish_files", {"backend": "cold", "path": "pub"}, src, key="part-00000/00003")
    assert res["output_uri"] == make_uri("cold", "pub/r1/part-00000/00003.parquet")
    # flat: one folder, the key's "/" written as "-"
    res = _one(backends, st, "publish_files", {"backend": "cold", "path": "pub-flat", "layout": "flat"}, src, key="part-00000/00003")
    assert res["output_uri"] == make_uri("cold", "pub-flat/r1/part-00000-00003.parquet")
    assert st.read_bytes(res["output_uri"]) == b"piece"
