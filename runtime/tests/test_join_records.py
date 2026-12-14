"""Lookups in operator code (ctx.lookup) and the join_records standard operator that uses lookup match all."""

from __future__ import annotations

import json
import os

import pytest

import flowsdk
from conftest import package_op, std_op
from idfp.records import read_rows
from idfp.runtime import host
from idfp.runtime.host import run_batch
from idfp.storage import Storage, make_uri


@pytest.fixture()
def backends(tmp_path):
    out = {}
    for name in ("cold", "warm"):
        os.makedirs(tmp_path / name)
        out[name] = {"name": name, "kind": "posix", "posix": {"path": str(tmp_path / name)}}
    return out


class _Api:
    """The control plane's lookup endpoint: the lookup step's finished items, key order, a page at a time."""

    def __init__(self, items):
        self.items = sorted(items, key=lambda m: m["key"])
        self.calls = 0

    def lookup_items(self, run_id, step_id, after=None, limit=500):
        self.calls += 1
        return [m for m in self.items if after is None or m["key"] > after][:limit]


ORDERS = b"order_id,customer_id,amount,name\no-1,c1,10,first\no-2,c2,20,second\no-3,c9,30,third\no-4,,40,fourth\n"
CUSTOMERS = [{"customer_id": "c1", "name": "Alpha Ltd", "segment": "enterprise"},
             {"customer_id": "c2", "name": "Beta Co", "segment": "smb"},
             {"customer_id": "c2", "name": "Beta Co (old)", "segment": "smb"}]


def _join(backends, st, params, api, run="r-join", fmt_uri=None):
    host._LOOKUPS.clear()
    spec = {"run_id": run, "step_id": "join", "run_root": make_uri("warm", f"runs/{run}"), "storage": backends, "datasources": {},
            "run_params": {}, "step": {"operator": std_op("join_records"), "params": params, "signature": f"join-{json.dumps(params, sort_keys=True)}",
                                       "lookup": {"step": "customers", "match": "all"}}}
    res = run_batch(spec, [{"key": "orders", "uri": fmt_uri, "meta": {}}], storage=st, api=api)[0]
    assert res["status"] == "done", res.get("error")
    return res, read_rows(st.read_bytes(res["output_uri"]))


def _setup(backends):
    st = Storage(backends)
    orders = make_uri("cold", "in/orders.csv")
    st.write_atomic(orders, ORDERS)
    right = make_uri("warm", "runs/r-join/customers/all.jsonl")
    st.write_atomic(right, "".join(json.dumps(r) + "\n" for r in CUSTOMERS).encode())
    return st, orders, _Api([{"key": "all", "uri": right, "fields": {"rows": 3}, "meta": {}}])


def test_join_inner_and_left_with_name_clash(backends):
    st, orders, api = _setup(backends)
    res, rows = _join(backends, st, {"on": "customer_id"}, api, fmt_uri=orders)
    # inner: c9 and the empty key have no customer; c2 has two rows -> two output rows; `name` clashes -> name_right
    assert [r["order_id"] for r in rows] == ["o-1", "o-2", "o-2"]
    assert rows[0] == {"order_id": "o-1", "customer_id": "c1", "amount": "10", "name": "first", "name_right": "Alpha Ltd", "segment": "enterprise"}
    assert res["output_uri"].endswith(".csv")  # same format as the input
    assert res["fields"]["matched"] == 2 and res["fields"]["unmatched"] == 2 and res["fields"]["rows"] == 3

    res, rows = _join(backends, st, {"on": "customer_id", "how": "left", "columns": ["segment"], "format": "jsonl"}, api, fmt_uri=orders)
    assert [r["order_id"] for r in rows] == ["o-1", "o-2", "o-2", "o-3", "o-4"]
    assert rows[3]["segment"] is None and "name_right" not in rows[0]
    assert res["output_uri"].endswith(".jsonl")


def test_join_left_on_right_on_and_suffix(backends):
    st = Storage(backends)
    left = make_uri("cold", "in/orders.jsonl")
    st.write_atomic(left, b'{"order_id": "o-1", "cust": 17, "segment": "x"}\n{"order_id": "o-2", "cust": 18, "segment": "y"}\n')
    right = make_uri("warm", "runs/r-join/customers/all.json")
    st.write_atomic(right, json.dumps([{"id": "17", "segment": "enterprise"}]).encode())
    api = _Api([{"key": "all", "uri": right, "fields": {}, "meta": {}}])
    res, rows = _join(backends, st, {"left_on": "cust", "right_on": "id", "how": "left", "suffix": "_crm"}, api, fmt_uri=left)
    # 17 (a number) meets "17" (text); the right key `id` is not copied; `segment` clashes -> segment_crm
    assert rows == [{"order_id": "o-1", "cust": 17, "segment": "x", "segment_crm": "enterprise"},
                    {"order_id": "o-2", "cust": 18, "segment": "y", "segment_crm": None}]


def test_join_needs_a_match_all_lookup_and_a_key(backends):
    st, orders, api = _setup(backends)
    spec = {"run_id": "r2", "step_id": "join", "run_root": make_uri("warm", "runs/r2"), "storage": backends, "datasources": {}, "run_params": {},
            "step": {"operator": std_op("join_records"), "params": {"on": "customer_id"}, "signature": "j-nolookup"}}
    res = run_batch(spec, [{"key": "orders", "uri": orders}], storage=st)[0]
    assert res["status"] == "failed" and "match all" in res["error"]
    spec["step"] = {**spec["step"], "params": {}, "signature": "j-nokey", "lookup": {"step": "customers", "match": "all"}}
    res = run_batch(spec, [{"key": "orders", "uri": orders}], storage=st, api=api)[0]
    assert res["status"] == "failed" and "set `on`" in res["error"]


def test_lookup_all_is_loaded_once_per_worker(backends):
    st, orders, api = _setup(backends)
    _join(backends, st, {"on": "customer_id"}, api, fmt_uri=orders)
    calls = api.calls
    spec = {"run_id": "r-join", "step_id": "join", "run_root": make_uri("warm", "runs/r-join"), "storage": backends, "datasources": {},
            "run_params": {}, "step": {"operator": std_op("join_records"), "params": {"on": "customer_id"}, "signature": 'join-{"on": "customer_id"}',
                                       "lookup": {"step": "customers", "match": "all"}}}
    for key in ("a", "b"):  # more batches of the same step: no new reads of the lookup side
        assert run_batch(spec, [{"key": key, "uri": orders}], storage=st, api=api)[0]["status"] == "done"
    assert api.calls == calls


def test_lookup_all_row_limit(backends, monkeypatch):
    st, orders, api = _setup(backends)
    monkeypatch.setattr(flowsdk, "LOOKUP_MAX_ROWS", 2)
    host._LOOKUPS.clear()
    spec = {"run_id": "r3", "step_id": "join", "run_root": make_uri("warm", "runs/r3"), "storage": backends, "datasources": {}, "run_params": {},
            "step": {"operator": std_op("join_records"), "params": {"on": "customer_id"}, "signature": "j-limit", "lookup": {"step": "customers", "match": "all"}}}
    res = run_batch(spec, [{"key": "orders", "uri": orders}], storage=st, api=api)[0]
    assert res["status"] == "failed" and "too large" in res["error"]


SEES = b'''from flowsdk import Operator
class Sees(Operator):
    input_kind = "none"
    def process(self, item, ctx):
        return {"key": item.key, "lookup": ctx.lookup}
'''

SEES_BATCH = b'''from flowsdk import Operator
class SeesBatch(Operator):
    input_kind = "none"
    def process_batch(self, items, ctx):
        return [{"key": it.key, "lookup": lk} for it, lk in zip(items, ctx.lookups)]
'''


def _pkg(src: bytes, name: str, cls: str) -> dict:
    import io
    import zipfile

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr(f"{name}/__init__.py", "")
        zf.writestr(f"{name}/ops.py", src)
    return package_op(buf.getvalue(), name, "1.0.0", f"{name}.ops", cls)


@pytest.mark.parametrize("src,name,cls", [(SEES, "sees_one", "Sees"), (SEES_BATCH, "sees_batch", "SeesBatch")])
def test_ctx_lookup_per_item_for_group_and_field(backends, src, name, cls):
    st = Storage(backends)
    for lookup in ("threshold", {"step": "customers", "match": "field", "on": "customer_id"}):
        spec = {"run_id": "r4", "step_id": "s", "run_root": make_uri("warm", "runs/r4"), "storage": backends, "datasources": {}, "run_params": {},
                "step": {"operator": _pkg(src, name, cls), "params": {}, "signature": f"{name}-{json.dumps(lookup)}", "lookup": lookup}}
        raw = [{"key": "a", "uri": None, "lookup": {"threshold": 0.5}}, {"key": "b", "uri": None, "lookup": {}}, {"key": "c", "uri": None}]
        out = run_batch(spec, raw, storage=st)
        got = [json.loads(st.read_bytes(r["output_uri"])) for r in out]
        assert [g["lookup"] for g in got] == [{"threshold": 0.5}, {}, {}]
