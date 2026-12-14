"""Regression tests: ray_actors replicas that cannot start, operator instance eviction, table columns that
first appear in later rows, and neighbour context for split children reused from an earlier run."""

from __future__ import annotations

import gc
import io
import json
import os
import sys
import weakref
from concurrent.futures import Future

import pytest

from conftest import std_op
from idfp.records import TableWriter, read_rows, write_rows
from idfp.runtime import driver, host
from idfp.runtime.host import run_batch
from idfp.storage import Storage, make_uri


@pytest.fixture()
def backends(tmp_path):
    out = {}
    for name in ("cold", "warm"):
        os.makedirs(tmp_path / name)
        out[name] = {"name": name, "kind": "posix", "posix": {"path": str(tmp_path / name)}}
    return out


# ---------------------------------------------------------------- 1. ray_actors replicas that cannot start

class _Ref:
    def __init__(self, actor, value):
        self.actor, self.value = actor, value

    @property
    def done(self):
        return self.actor.started or self.actor.dead


class _Method:
    def __init__(self, actor, fn):
        self.actor, self.fn = actor, fn

    def remote(self, *args):
        return _Ref(self.actor, self.fn(*args))


class _Actor:
    def __init__(self, started: bool):
        self.started, self.dead = started, False
        self.ready = _Method(self, lambda: True)
        self.run = _Method(self, lambda items: [{"key": it["key"], "status": "done"} for it in items])


class _FakeRay:
    """Just enough of Ray: refs resolve once their actor has started (or died)."""

    def __init__(self, nodes, plan=()):
        self._nodes, self.plan, self.created = nodes, list(plan), []
        ray = self

        class OperatorHost:
            @staticmethod
            def options(**opts):
                class _H:
                    @staticmethod
                    def remote(spec):
                        a = _Actor(ray.plan.pop(0) if ray.plan else True)
                        ray.created.append(a)
                        return a
                return _H

        self.remotes = {"OperatorHost": OperatorHost}

    def nodes(self):
        return self._nodes

    def wait(self, refs, num_returns=1, timeout=None):
        return [r for r in refs if r.done], [r for r in refs if not r.done]

    def get(self, ref):
        if ref.actor.dead:
            raise RuntimeError("ActorDiedError")
        return ref.value

    def kill(self, actor, no_restart=False):
        actor.dead = True

    def put(self, value):
        return value


def _backend(monkeypatch, nodes, plan=()):
    fake = _FakeRay(nodes, plan)
    monkeypatch.setitem(sys.modules, "ray", fake)
    monkeypatch.setattr(host, "ray_remotes", lambda: fake.remotes)
    return driver.RayBackend(driver.LocalBackend(workers=1)), fake


def _step(**kw):
    return {"strategy": "ray_actors", "operator": {}, **kw}


def _cpus(n):
    return [{"Alive": True, "Resources": {"CPU": float(n), "memory": 8e9}}]


def test_ray_actors_creates_only_the_replicas_that_fit(monkeypatch):
    be, fake = _backend(monkeypatch, _cpus(2))
    step = _step(replicas=4)
    assert be.capacity("s", step, 0) == 1
    be.assign("s", step, {"step": step}, [{"key": "a"}])
    assert len(fake.created) == 2
    (sid, level, msg), = be.take_notes()
    assert level == "warn" and "only 2 of 4 replicas could start" in msg and "lower Replicas" in msg
    assert be.capacity("s", step, 1) == 1  # the other started replica (the first one runs the first batch)


def test_ray_actors_none_fit_fails_the_items_permanently(monkeypatch):
    be, fake = _backend(monkeypatch, _cpus(8))
    step = _step(replicas=2, resources={"num_gpus": 1})
    handle, slot = be.assign("s", step, {"step": step}, [{"key": "a"}, {"key": "b"}])
    assert not fake.created and isinstance(handle, Future) and handle in be.wait([handle], 0)
    res = be.result(handle)
    assert [r["status"] for r in res] == ["failed", "failed"] and all(r["permanent"] for r in res)
    assert "only 0 of 2 replicas could start (not enough CPUs/GPUs" in res[0]["error"]
    assert be.take_notes()[0][1] == "error"
    assert be.capacity("s", step, 0) > 0  # the rest of the step fails fast too: the run cannot hang


def test_ray_actors_start_timeout_moves_work_to_started_replicas(monkeypatch):
    monkeypatch.setattr(driver, "ACTOR_START_SECONDS", 0.0)
    be, fake = _backend(monkeypatch, _cpus(8), plan=[False, True, True])  # the first replica is never placed
    step = _step(replicas=3)
    first, slot = be.assign("s", step, {"step": step}, [{"key": "a"}])
    assert slot is fake.created[0]
    assert be.capacity("s", step, 1) == 2  # timed out: the stuck replica is given up, the two started ones get work
    assert fake.created[0].dead and "only 2 of 3 replicas could start" in be.take_notes()[0][2]

    # the batch queued on the stuck replica fails with the clear message (and is retried by the ledger), not forever
    assert first in be.wait([first], 0)
    with pytest.raises(RuntimeError):
        be.result(first)
    assert "only 2 of 3" in be.lost_reason(slot)
    assert be.crashed("s", slot, {"step": step}) is None and len(fake.created) == 3  # not replaced

    h, s2 = be.assign("s", step, {"step": step}, [{"key": "b"}])
    assert s2.started and be.result(h) == [{"key": "b", "status": "done"}]
    be.free("s", s2)
    assert be.capacity("s", step, 0) == 2


def test_ray_actors_no_replica_started_fails_the_step(monkeypatch):
    monkeypatch.setattr(driver, "ACTOR_START_SECONDS", 0.0)
    be, fake = _backend(monkeypatch, _cpus(8), plan=[False, False])
    step = _step(replicas=2)
    be.assign("s", step, {"step": step}, [{"key": "a"}])
    assert be.capacity("s", step, 1) == 15
    handle, _ = be.assign("s", step, {"step": step}, [{"key": "b"}])
    res = be.result(handle)
    assert res[0]["permanent"] and "only 0 of 2 replicas could start" in res[0]["error"]


def test_ray_actors_wait_while_another_step_holds_the_cluster(monkeypatch):
    monkeypatch.setattr(driver, "ACTOR_START_SECONDS", 0.0)
    be, fake = _backend(monkeypatch, _cpus(8), plan=[True, False])
    a, b = _step(replicas=1), _step(replicas=1)
    be.assign("a", a, {"step": a}, [{"key": "x"}])  # step a's replica holds the CPUs b needs
    be.assign("b", b, {"step": b}, [{"key": "y"}])
    assert be.capacity("b", b, 1) == 0 and not fake.created[1].dead and not be.take_notes()
    be.release_step("a")
    be.owner.clear()
    be.capacity("b", b, 1)
    assert fake.created[1].dead  # nothing else of the run is running: now it is given up


def test_driver_reports_the_clear_reason_for_a_given_up_replica(monkeypatch):
    monkeypatch.setattr(driver, "ACTOR_START_SECONDS", 0.0)
    be, fake = _backend(monkeypatch, _cpus(8), plan=[False, True])
    step = _step(replicas=2)
    reported = []

    class Api:
        def report(self, run_id, sid, worker, results):
            reported.extend(results)
            return {"retry": len(results)}

    d = object.__new__(driver.Driver)
    d.api, d.run_id, d.worker, d.backend, d.logbuf = Api(), "r", "w", be, []
    d.specs, d.in_flight = {"s": {"step": step}}, {}
    handle, slot = be.assign("s", step, {"step": step}, [{"key": "a"}])
    d.in_flight[handle] = ("s", slot, [{"key": "a"}], "batch")
    be.capacity("s", step, 1)
    d._collect(handle)
    assert reported[0]["status"] == "failed" and reported[0]["error"].startswith("ray_actors: only 1 of 2 replicas")


# ---------------------------------------------------------------- 2. operator instances are evicted

KEEP = '''from flowsdk import Operator
class Keep(Operator):
    input_kind = "none"
    def process(self, v, ctx):
        return {"ok": 1}
'''


def _op_spec(backends, run_id):
    return {"run_id": run_id, "step_id": "s", "run_root": make_uri("warm", f"runs/{run_id}"), "storage": backends,
            "datasources": {}, "run_params": {},
            "step": {"operator": {"source": "inline", "name": "keep", "version": "1", "code": KEEP}, "params": {}, "signature": "k"}}


def test_operator_instances_are_bounded_and_busy_ones_kept(backends, monkeypatch):
    monkeypatch.setattr(host, "MAX_OPERATORS", 2)
    monkeypatch.setattr(host, "_INSTANCES", type(host._INSTANCES)())
    monkeypatch.setattr(host, "_IN_USE", {})
    st = Storage(backends)
    for run in ("r1", "r2", "r3"):
        assert run_batch(_op_spec(backends, run), [{"key": "a"}], storage=st)[0]["status"] == "done"
    assert [k.split(":")[0] for k in host._INSTANCES] == ["r2", "r3"]  # the oldest run's instance is gone
    assert not host._IN_USE

    spec4 = _op_spec(backends, "r4")
    held = host.get_operator(spec4, host.Context(spec4, st), hold=True)  # a batch is running on it
    gone = weakref.ref(host._INSTANCES[next(iter(host._INSTANCES))])
    for run in ("r5", "r6"):
        run_batch(_op_spec(backends, run), [{"key": "a"}], storage=st)
    gc.collect()
    assert gone() is None  # an evicted instance (and what it loaded) is freed
    assert "r4:s:k" in host._INSTANCES and host._INSTANCES["r4:s:k"] is held  # busy: never evicted
    host.release_operator(spec4)
    run_batch(_op_spec(backends, "r7"), [{"key": "a"}], storage=st)
    assert [k.split(":")[0] for k in host._INSTANCES] == ["r6", "r7"]


# ---------------------------------------------------------------- 3. table columns that appear in later rows

ROWS = [{"id": 1, "name": "a"}, {"id": 2, "name": "b", "_errors": ["name: too short"]}, {"id": 3, "late": 1.5}]


def _parquet_rows(data_or_path):
    import pyarrow.parquet as pq

    src = io.BytesIO(data_or_path) if isinstance(data_or_path, bytes) else data_or_path
    return pq.read_table(src).to_pylist()


@pytest.mark.parametrize("fmt", ["csv", "parquet"])
def test_table_writer_keeps_fields_of_later_rows(fmt):
    w = TableWriter(fmt, group_rows=1)  # every row its own group: columns and types meet across groups
    w.write_all(ROWS)
    w.close()
    try:
        got = read_rows(open(w.path, "rb").read(), fmt)
    finally:
        os.remove(w.path)
    if fmt == "csv":
        assert list(got[0]) == ["id", "name", "_errors", "late"]
        assert got[1]["_errors"] == '["name: too short"]' and got[2]["late"] == "1.5" and got[0]["late"] == ""
    else:
        assert got == [{"id": 1, "name": "a", "_errors": None, "late": None},
                       {"id": 2, "name": "b", "_errors": ["name: too short"], "late": None},
                       {"id": 3, "name": None, "_errors": None, "late": 1.5}]
    assert got == read_rows(write_rows(ROWS, fmt), fmt)  # the in-memory writer agrees


def test_write_rows_parquet_keeps_late_columns_and_jsonl_is_unchanged():
    assert _parquet_rows(write_rows(ROWS, "parquet"))[2]["late"] == 1.5
    assert write_rows(ROWS, "jsonl") == b"".join(json.dumps(r).encode() + b"\n" for r in ROWS)
    w = TableWriter("jsonl")
    w.write_all(ROWS)
    w.close()
    assert open(w.path, "rb").read() == write_rows(ROWS, "jsonl")
    os.remove(w.path)
    w = TableWriter("parquet")  # no rows: still a valid (empty) table
    w.close()
    assert _parquet_rows(w.path) == []
    os.remove(w.path)


def test_table_writer_text_column_only_where_types_clash():
    w = TableWriter("parquet", group_rows=2)
    w.write_all([{"a": None, "n": 1}, {"a": 2, "n": 2}, {"a": "x", "n": 3, "d": {"k": 1}}])
    w.close()
    assert _parquet_rows(w.path) == [{"a": None, "n": 1, "d": None}, {"a": "2", "n": 2, "d": None}, {"a": "x", "n": 3, "d": {"k": 1}}]
    os.remove(w.path)


@pytest.mark.parametrize("fmt", ["csv", "parquet"])
def test_validate_records_mark_keeps_errors_when_first_row_is_valid(backends, fmt):
    st = Storage(backends)
    src = make_uri("cold", "in/orders.csv")
    st.write_atomic(src, b"id,amount,email\n1,5,a@x.io\n2,abc,b@x.io\n3,7,\n")
    spec = {"run_id": "r1", "step_id": "v", "run_root": make_uri("warm", "runs/r1"), "storage": backends, "datasources": {},
            "run_params": {}, "step": {"operator": std_op("validate_records"), "signature": f"v-{fmt}",
                                       "params": {"required": ["email"], "types": {"amount": "float"}, "on_invalid": "mark", "format": fmt}}}
    res = run_batch(spec, [{"key": "t", "uri": src, "meta": {}}], storage=st)[0]
    assert res["status"] == "done", res.get("error")
    rows = read_rows(st.read_bytes(res["output_uri"]), fmt)
    assert "_errors" in rows[0] and "amount: not float" in str(rows[1]["_errors"]) and "email: required" in str(rows[2]["_errors"])


# ---------------------------------------------------------------- 4. neighbour context of reused split children

SPLIT = '''from flowsdk import Operator
class Words(Operator):
    shape, input_kind = "split", "text"
    def process(self, text, ctx):
        for w in text.split():
            yield {"text": w}
'''
SCORE = '''from flowsdk import Operator
class Score(Operator):
    input_kind, output_ext = "json", ".json"
    def process(self, v, ctx):
        return {**v, "score": len(v["text"])}
'''
NEAR = '''from flowsdk import Operator
class Near(Operator):
    input_kind, output_ext = "json", ".json"
    def process(self, v, ctx):
        return {"text": v["text"], "prev": v["context"]["prev"], "next": v["context"]["next"]}
'''


def _ctx_spec(backends, run_id, step_id, code, **step):
    return {"run_id": run_id, "step_id": step_id, "run_root": make_uri("warm", f"runs/{run_id}"), "storage": backends,
            "datasources": {}, "run_params": {},
            "step": {"operator": {"source": "inline", "name": step_id, "version": "1", "code": code}, "params": {},
                     "signature": f"{run_id}-{step_id}", **step}}


def _near(backends, st, run_id, items):
    spec = _ctx_spec(backends, run_id, "near", NEAR, context={"from": "chunk", "window": 1})
    out = run_batch(spec, items, storage=st)
    assert all(r["status"] == "done" for r in out), out
    return {r["key"]: json.loads(st.read_bytes(r["output_uri"])) for r in out}


def test_context_finds_siblings_of_children_reused_from_an_earlier_run(backends):
    st = Storage(backends)
    doc = make_uri("cold", "in/doc.txt")
    st.write_atomic(doc, b"one two three")
    # run r1 split the document; its children (meta included) are what the cache hands to later runs
    kids = run_batch(_ctx_spec(backends, "r1", "chunk", SPLIT, shape="split"), [{"key": "doc", "uri": doc}], storage=st)[0]["children"]
    assert kids[1]["meta"]["split_dir"] == make_uri("warm", "runs/r1/chunk/doc")

    # run r2 reused the split: chunk -> score -> near run in r2, but the chunk files live in r1
    scored = run_batch(_ctx_spec(backends, "r2", "score", SCORE),
                       [{"key": c["key"], "uri": c["uri"], "meta": c["meta"], "parent": "doc"} for c in kids], storage=st)
    got = _near(backends, st, "r2", [{"key": r["key"], "uri": r["output_uri"], "meta": kids[i]["meta"], "parent": "doc"}
                                      for i, r in enumerate(scored)])
    assert got["doc/0001"] == {"text": "two", "prev": ["one"], "next": ["three"]}

    # a cache entry made before split_dir existed: the item that is the split's own output still finds its siblings
    old = [{"key": c["key"], "uri": c["uri"], "meta": {"idx": c["meta"]["idx"]}, "parent": "doc"} for c in kids]
    assert _near(backends, st, "r3", old)["doc/0002"] == {"text": "three", "prev": ["two"], "next": []}


def test_context_still_works_within_one_run(backends):
    st = Storage(backends)
    doc = make_uri("cold", "in/doc.txt")
    st.write_atomic(doc, b"a b c")
    kids = run_batch(_ctx_spec(backends, "r1", "chunk", SPLIT, shape="split"), [{"key": "doc", "uri": doc}], storage=st)[0]["children"]
    scored = run_batch(_ctx_spec(backends, "r1", "score", SCORE),
                       [{"key": c["key"], "uri": c["uri"], "meta": {"idx": c["meta"]["idx"]}, "parent": "doc"} for c in kids], storage=st)
    got = _near(backends, st, "r1", [{"key": r["key"], "uri": r["output_uri"], "meta": {"idx": i}, "parent": "doc"}
                                      for i, r in enumerate(scored)])  # no split_dir: this run's folder, as before
    assert got["doc/0000"] == {"text": "a", "prev": [], "next": ["b"]}


# ---------------------------------------------------------------- control plane outages (api_client, driver)

def _client(handler, retry_seconds):
    import httpx

    from idfp.runtime import api_client

    c = api_client.ApiClient("http://api.invalid", "t", retry_seconds=retry_seconds)
    c.http = httpx.Client(base_url="http://api.invalid", transport=httpx.MockTransport(handler))
    return c


def test_api_client_rides_out_a_short_outage(monkeypatch):
    import httpx

    from idfp.runtime import api_client

    monkeypatch.setattr(api_client.time, "sleep", lambda s: None)
    calls = {"n": 0}

    def handler(request):
        calls["n"] += 1
        if calls["n"] <= 6:  # name resolution fails, then the API restarts (503), then it answers
            if calls["n"] <= 4:
                raise httpx.ConnectError("[Errno -3] Temporary failure in name resolution", request=request)
            return httpx.Response(503, text="restarting")
        return httpx.Response(200, json={"open_steps": []})

    assert _client(handler, 300).heartbeat("r1", "w") == {"open_steps": []}
    assert calls["n"] == 7


def test_api_client_gives_up_with_control_plane_unreachable(monkeypatch):
    import httpx

    from idfp.runtime import api_client

    now = {"t": 0.0}
    monkeypatch.setattr(api_client.time, "monotonic", lambda: now["t"])
    monkeypatch.setattr(api_client.time, "sleep", lambda s: now.__setitem__("t", now["t"] + s))

    def handler(request):
        raise httpx.ConnectError("down", request=request)

    with pytest.raises(api_client.ControlPlaneUnreachable):
        _client(handler, 60).heartbeat("r1", "w")
    assert now["t"] >= 60  # it kept trying for the whole budget

    # a 4xx is the caller's mistake: no retry; a 500 only briefly
    hits = {"n": 0}

    def bad(request):
        hits["n"] += 1
        return httpx.Response(400 if request.url.path.endswith("claim") else 500, json={"error": "x"})

    with pytest.raises(httpx.HTTPStatusError):
        _client(bad, 300).claim("r1", "s", 1, "w")
    assert hits["n"] == 1
    now["t"] = 0.0
    with pytest.raises(RuntimeError) as e:
        _client(bad, 300).heartbeat("r1", "w")
    assert not isinstance(e.value, api_client.ControlPlaneUnreachable)
    assert now["t"] < 60


def test_driver_leaves_the_run_running_when_the_control_plane_is_unreachable():
    from idfp.runtime.api_client import ControlPlaneUnreachable

    class Api:
        def __init__(self):
            self.statuses = []

        def context(self, run_id):
            return {"run_root": "idfp://cold/runs/r1", "steps": {}, "storage": {}, "params": {}}

        def set_status(self, run_id, status, error=None):
            self.statuses.append(status)

        def heartbeat(self, run_id, worker):
            raise ControlPlaneUnreachable("control plane unreachable for 300 s")

        def log(self, run_id, entries):
            raise ControlPlaneUnreachable("down")

        def release(self, run_id, worker):
            self.statuses.append("released")

    api = Api()
    with pytest.raises(ControlPlaneUnreachable):
        driver.Driver(api, "r1", use_ray=False).run()
    assert api.statuses == ["running"]  # not failed: the API starts a new driver once this one is gone
