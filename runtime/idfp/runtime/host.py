"""The generic operator host — written once, runs ANY step logic.

run_batch(spec, items):  read inputs (in parallel) -> call process / process_batch -> write outputs
atomically -> one status per item. A failing batch is retried item by item so only the bad item fails.
Ray wrappers (tasks, actors, listing tasks) are thin shells around these functions; the same functions
run in-process when Ray is not used (strategy `local`, development, tests).
"""

from __future__ import annotations

import hashlib
import inspect
import json
import logging
import os
import socket
import subprocess
import threading
import time
import traceback
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass
from typing import Any

from flowsdk import GROUP_PAGE, Group, Item, Lookup, NewItem, Output

from .. import connectors
from ..storage import Storage, join, make_uri
from .loader import load_class

log = logging.getLogger("idfp.host")


def step_dir(spec: dict) -> str:
    """Where a step writes its files: its output folder when the flow sets one (`output: {backend, path}`, the
    files then go to <backend>:<path>/<run id>/, outside the run's work area, kept by the run cleanup), else
    the run's work area <run root>/<step id>/."""
    out = (spec.get("step") or {}).get("output") or {}
    if out.get("backend") and str(out.get("path") or "").strip("/"):
        return join(make_uri(out["backend"], str(out["path"]).strip("/")), spec["run_id"])
    return join(spec["run_root"], spec["step_id"])


@dataclass
class Written:
    """Returned by operators that write their output themselves (e.g. publish to another location)."""

    uri: str
    sha: str | None = None
    fields: dict | None = None


class Context:
    """`ctx` given to step logic. Everything an operator may touch goes through here."""

    def __init__(self, spec: dict, storage: Storage, api=None):
        self.run_id: str = spec["run_id"]
        self.step_id: str = spec["step_id"]
        self.run_root: str = spec["run_root"]
        self.step_dir: str = step_dir(spec)  # where this step's files go (its output folder, or <run root>/<step id>)
        self.storage = storage
        self.params: dict = spec.get("run_params") or {}
        self.model_cache = os.environ.get("IDFP_MODEL_CACHE", os.path.join(os.path.expanduser("~"), ".cache", "idfp", "models"))
        self.log = logging.getLogger(f"idfp.step.{self.step_id}")
        self._datasources: dict = spec.get("datasources") or {}
        self._search_node: dict | None = spec.get("search_node")  # content search indexing only (address, sign-in)
        step_ds = spec["step"].get("datasource") or (spec["step"].get("params") or {}).get("datasource")
        self._allowed = set(spec["step"].get("uses") or []) | ({step_ds} if isinstance(step_ds, str) and step_ds else set())
        self.api = api
        if api is not None and hasattr(api, "reader"):
            api.reader = {"run": self.run_id, "step": self.step_id}  # lineage: which run read which asset version
        self.step = spec["step"]
        # the step's lookup: match all -> the whole lookup side (a Lookup, the same for every item, also in setup);
        # group / field -> the current item's result (a dict), set before each process() call; with process_batch,
        # ctx.lookups holds one per value, in order
        self.lookup: Any = lookup_table(spec, storage, api) if lookup_match(spec["step"]) == "all" else None
        self.lookups: list | None = None

    def secret(self, name: str) -> str:
        val = os.environ.get(f"IDFP_SECRET_{name.upper()}")
        if val is None:
            raise KeyError(f"secret {name!r} is not available to this step")
        return val

    def datasource(self, name: str):
        """Direct access to a registered data source; the step must declare it in `uses`."""
        if name not in self._allowed:
            raise PermissionError(f"step {self.step_id} must declare data source {name!r} in `uses`")
        if name not in self._datasources:
            raise KeyError(f"data source {name!r} is not registered")
        return connectors.connect(self._datasources[name], self.storage)

    def output_uri(self, key: str, ext: str) -> str:
        return join(self.step_dir, f"{key}{ext}")

    def seed(self, key: str) -> int:
        return int(hashlib.sha256(f"{self.run_id}|{self.step_id}|{key}".encode()).hexdigest()[:8], 16)


# ---------------------------------------------------------------- lookups (another step's finished result)

def lookup_match(step: dict) -> str | None:
    """The step's lookup mode: `lookup: threshold` is match group; {step, match} names it (None: no lookup)."""
    lk = step.get("lookup")
    if not lk:
        return None
    return "group" if isinstance(lk, str) else (lk.get("match") or "group")


# match all: the lookup side is loaded once per worker process and shared by every batch of the step (within a run it
# no longer changes: the step starts only once its lookup step has finished). The last few are kept.
_LOOKUPS: OrderedDict[tuple, Lookup] = OrderedDict()
_LOOKUP_LOCK = threading.Lock()
MAX_LOOKUPS = 2


def lookup_table(spec: dict, storage: Storage, api) -> Lookup:
    lk_step = spec["step"]["lookup"]["step"]
    if api is None:  # fails only when the code reads it
        def no_api(after):
            raise RuntimeError("lookup match all reads the lookup step through the control plane (no API client given)")
        return Lookup(lk_step, no_api, storage)
    key = (spec["run_id"], spec["step_id"])
    with _LOOKUP_LOCK:
        if key not in _LOOKUPS:
            _LOOKUPS[key] = Lookup(lk_step, lambda after: api.lookup_items(spec["run_id"], spec["step_id"], after, GROUP_PAGE), storage)
            while len(_LOOKUPS) > MAX_LOOKUPS:
                _LOOKUPS.popitem(last=False)
        _LOOKUPS.move_to_end(key)
        return _LOOKUPS[key]


# ---------------------------------------------------------------- operator instances (one per process)

# Workers live for many batches, of many steps: keep at most this many set-up instances per process (least
# recently used idle ones go first), so finished steps and runs do not keep their models in memory.
MAX_OPERATORS = max(1, int(os.environ.get("IDFP_MAX_OPERATORS", "4")))

_INSTANCES: OrderedDict[str, Any] = OrderedDict()  # least recently used first
_IN_USE: dict[str, int] = {}  # batches running on an instance (never evicted then)
_INST_LOCK = threading.Lock()


class GpuMemoryShort(RuntimeError):
    """The GPU Ray gave this task has less free memory than the step's resources.gpu_memory_gb."""


def _gpus_seen() -> list[dict] | None:
    """Free and total memory of each GPU this process may use (Ray sets CUDA_VISIBLE_DEVICES), read with nvidia-smi.
    None: cannot be read here (no nvidia-smi, or it failed). Programs outside Ray count too: that is the point."""
    cmd = ["nvidia-smi", "--query-gpu=index,name,memory.free,memory.total", "--format=csv,noheader,nounits"]
    ids = os.environ.get("CUDA_VISIBLE_DEVICES")
    if ids is not None:
        if not ids.strip():
            return []
        cmd.append(f"--id={ids.strip()}")
    try:
        out = subprocess.run(cmd, capture_output=True, text=True, timeout=20, check=True).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    gpus = []
    for line in out.strip().splitlines():
        parts = [p.strip() for p in line.split(",")]
        if len(parts) == 4:
            try:
                gpus.append({"index": parts[0], "name": parts[1], "free": float(parts[2]) / 1024, "total": float(parts[3]) / 1024})
            except ValueError:
                continue
    return gpus


def check_gpu_memory(step: dict) -> None:
    """Before setup: a step with resources.gpu_memory_gb (and a GPU) needs that many GB free on each GPU it got.
    Ray counts GPUs, not their memory: another program on the machine may be using the GPU it hands out."""
    res = {**(step.get("operator_resources") or {}), **(step.get("resources") or {})}
    need = float(res.get("gpu_memory_gb") or 0)
    if need <= 0 or float(res.get("num_gpus") or 0) <= 0:
        return
    gpus = _gpus_seen()
    node = os.environ.get("NODE_IP") or socket.gethostname()
    if gpus is None:
        log.warning("gpu_memory_gb: cannot read GPU memory on %s (no nvidia-smi): not checked", node)
        return
    if not gpus:
        raise GpuMemoryShort(f"the step needs {need:g} GB of GPU memory (resources.gpu_memory_gb), but no GPU is visible on {node}")
    for g in gpus:
        if g["free"] < need:
            raise GpuMemoryShort(
                f"GPU {g['index']} ({g['name']}) on {node} has {g['free']:.1f} GB free of {g['total']:.1f} GB, "
                f"but the step needs {need:g} GB (resources.gpu_memory_gb). Another program is using this GPU: "
                "run again when it is free, or lower GPU memory")


def _key(spec: dict) -> str:
    return f"{spec['run_id']}:{spec['step_id']}:{spec['step'].get('signature')}"


def get_operator(spec: dict, ctx: Context, fetch_package=None, hold: bool = False):
    """The step's operator instance in this process (set up once). hold=True marks it in use until release_operator."""
    step = spec["step"]
    key = _key(spec)
    with _INST_LOCK:
        if key not in _INSTANCES:
            cls = load_class(step["operator"], fetch_package)
            inst = cls(**(step.get("params") or {}))
            check_gpu_memory(step)
            inst.setup(ctx)
            _INSTANCES[key] = inst
        _INSTANCES.move_to_end(key)
        if hold:
            _IN_USE[key] = _IN_USE.get(key, 0) + 1
        inst = _INSTANCES[key]
        _evict()
        return inst


def release_operator(spec: dict) -> None:
    key = _key(spec)
    with _INST_LOCK:
        n = _IN_USE.get(key, 0) - 1
        if n > 0:
            _IN_USE[key] = n
        else:
            _IN_USE.pop(key, None)
        _evict()


def _evict() -> None:
    """Drop idle instances beyond MAX_OPERATORS, oldest use first (caller holds the lock)."""
    for key in list(_INSTANCES):
        if len(_INSTANCES) <= MAX_OPERATORS:
            return
        if not _IN_USE.get(key):
            del _INSTANCES[key]


def _fetcher(api):
    return (lambda sha: api.package_bytes(sha)) if api is not None else None


# ---------------------------------------------------------------- inputs

def _read_records(storage: Storage, spec: dict, item: Item) -> list[dict]:
    """A records input: database partitions (ds://, mongo://) or a file in JSON, JSON Lines, CSV or Parquet (a virtual
    slice of a Parquet file: only its row groups)."""
    from ..records import fmt_of, read_rows, row_groups_of
    from ..storage import uri_ext

    uri = item.uri
    if uri.startswith(("mongo://", "ds://")):
        got = connectors.read_uri(uri, spec.get("datasources") or {}, storage)
        if not isinstance(got, (bytes, bytearray)):
            return got
        return read_rows(bytes(got))
    rgs = row_groups_of(item)
    if rgs is not None:
        import pyarrow.parquet as pq

        with storage.open(uri, "rb") as fh:
            return pq.ParquetFile(fh).read_row_groups(rgs).to_pylist()
    return read_rows(storage.read_bytes(uri), fmt_of(uri_ext(uri)))


def _load_one(storage: Storage, spec: dict, kind: str, item: Item):
    if kind in ("file", "none") or not item.uri:
        return item
    if kind == "text":
        return storage.read_text(item.uri)
    if kind == "json":
        return json.loads(storage.read_bytes(item.uri))
    if kind == "records":
        return _read_records(storage, spec, item)
    raise ValueError(f"unknown input_kind {kind!r}")


def _siblings_dir(spec: dict, item: Item, frm: str) -> str:
    """Where the `from` split wrote this item's siblings. Children reused from the cache live in the run that
    made them, not this one: use the folder recorded with the child (meta.split_dir), else the item's own file
    when it is the split's output, else this run's folder."""
    tail = "/" + join(frm, item.parent)
    for d in ((item.meta or {}).get("split_dir"), (item.uri or "").rsplit("/", 1)[0]):
        if isinstance(d, str) and d.endswith(tail):
            return d
    return join(spec["run_root"], frm, item.parent)


def _neighbours(storage: Storage, spec: dict, item: Item) -> dict:
    ctxdef = spec["step"].get("context") or {}
    width = int(ctxdef.get("window", 1))
    idx = (item.meta or {}).get("idx")
    out: dict = {"prev": [], "next": []}
    if idx is None or item.parent is None:
        return out
    base = _siblings_dir(spec, item, ctxdef["from"])
    for d in range(1, width + 1):
        for side, j in (("prev", idx - d), ("next", idx + d)):
            uri = join(base, f"{j:04d}.json")
            if j >= 0 and storage.exists(uri):
                try:
                    out[side].append(json.loads(storage.read_bytes(uri)).get("text", ""))
                except Exception:  # noqa: BLE001 - context is best effort
                    pass
    out["prev"].reverse()
    return out


def load_input(storage: Storage, spec: dict, op, item: Item, api=None):
    kind = getattr(op, "input_kind", "file")
    if spec["step"].get("shape") == "aggregate":
        if api is None:
            raise RuntimeError("aggregate steps read their members through the control plane (no API client given)")
        meta = item.meta or {}
        return Group(key=item.key, count=int(meta.get("count") or 0), by=meta.get("group_by"), value=meta.get("group_value"),
                     _pages=lambda after: api.members(spec["run_id"], spec["step_id"], item.key, after, GROUP_PAGE),
                     _load=lambda it: _load_one(storage, spec, "file" if kind == "none" else kind, it), _storage=storage)
    ins = (item.meta or {}).get("inputs")
    # zip join: {input_step: value}; only on the joining step itself (the item's meta is passed on to later steps)
    if isinstance(ins, dict) and len(ins) > 1 and len(spec["step"].get("inputs") or []) > 1:
        return {name: _load_one(storage, spec, kind, Item(key=item.key, uri=u, meta=item.meta, parent=item.parent, _storage=storage))
                for name, u in ins.items()}
    value = _load_one(storage, spec, kind, item)
    if spec["step"].get("context") and isinstance(value, dict):
        value = {**value, "context": _neighbours(storage, spec, item)}
    return value


# ---------------------------------------------------------------- outputs

def encode(value: Any) -> bytes:
    if isinstance(value, bytes):
        return value
    if isinstance(value, str):
        return value.encode("utf-8")
    return json.dumps(value, ensure_ascii=False, default=str).encode("utf-8")


def scalar_fields(value: Any) -> dict:
    if not isinstance(value, dict):
        return {}
    return {k: v for k, v in value.items() if isinstance(v, (int, float, bool)) or (isinstance(v, str) and len(v) <= 64 and k not in ("text",))}


def _ext(op, item: Item) -> str:
    ext = getattr(op, "output_ext", ".json") or ".json"
    if ext == "same":
        from ..storage import uri_ext

        ext = (item.meta or {}).get("ext") or uri_ext(item.uri) or ".bin"
    return ext


def commit(storage: Storage, spec: dict, op, item: Item, value: Any) -> dict:
    """Write an operator's return value and describe the result for the ledger."""
    shape = spec["step"].get("shape", "map")
    if shape == "split":
        children = []
        for i, child in enumerate(value if value is not None else []):
            if isinstance(child, NewItem):  # a reference (e.g. expand a list file): nothing to write
                children.append({"key": child.key, "uri": child.uri, "meta": child.meta or {},
                                 "sha": child.fingerprint or child.uri, "fields": child.fields or {}})
                continue
            if not isinstance(child, dict):
                child = {"value": child}
            child = {**child, "doc": item.key, "idx": i}
            ckey = f"{item.key}/{i:04d}"
            uri = join(step_dir(spec), f"{ckey}.json")
            sha = storage.write_atomic(uri, encode(child))
            # split_dir travels with the child (and its cache entry) so a later step's context finds the siblings
            meta = {"idx": i, "split_dir": join(step_dir(spec), item.key)}
            children.append({"key": ckey, "uri": uri, "meta": meta, "sha": sha, "fields": scalar_fields(child)})
        return {"status": "done", "output_uri": None, "output_sha": specsha(children), "fields": {"children": len(children)}, "children": children}
    if isinstance(value, Written):
        return {"status": "done", "output_uri": value.uri, "output_sha": value.sha, "fields": value.fields or {}}
    if isinstance(value, Output):
        uri = join(step_dir(spec), f"{item.key}{value.ext or _ext(op, item)}")
        sha = storage.write_atomic(uri, encode(value.data))
        return {"status": "done", "output_uri": uri, "output_sha": sha, "fields": {**scalar_fields(value.data), **(value.fields or {})}}
    if isinstance(value, dict):
        value = {k: v for k, v in value.items() if k != "context"}
    uri = join(step_dir(spec), f"{item.key}{_ext(op, item)}")
    sha = storage.write_atomic(uri, encode(value))
    return {"status": "done", "output_uri": uri, "output_sha": sha, "fields": scalar_fields(value)}


def specsha(children: list) -> str:
    return hashlib.sha256("|".join(str(c.get("sha")) for c in children).encode()).hexdigest()


# ---------------------------------------------------------------- one batch: the heart of it

_IO = ThreadPoolExecutor(16)


class _LoadFailed:
    def __init__(self, exc: BaseException):
        self.exc = exc


def _failed(item: Item, exc: BaseException) -> dict:
    if isinstance(exc, GpuMemoryShort):  # a plain message for people: no traceback to read through
        return {"key": item.key, "status": "failed", "error": str(exc)}
    return {"key": item.key, "status": "failed", "error": "".join(traceback.format_exception(exc))[-4000:]}


def _materialize(value: Any) -> Any:
    """Generators (split operators) must run inside the guarded call, not later."""
    if inspect.isgenerator(value):
        return list(value)
    return value


def _state(storage: Storage, spec: dict, op, key: str, value: Any) -> Any:
    """A partial() result as combine() sees it through parts.states(): JSON values as values, files as Items."""
    if isinstance(value, Written):
        return Item(key=key, uri=value.uri, fields=value.fields or {}, _storage=storage)
    if isinstance(value, (Output, bytes, str)):
        r = commit(storage, spec, op, Item(key=key, _storage=storage), value)
        uri = r["output_uri"]
        return json.loads(storage.read_bytes(uri)) if uri.endswith(".json") else Item(key=key, uri=uri, fields=r["fields"], _storage=storage)
    return json.loads(json.dumps(value, ensure_ascii=False, default=str))  # the same value a stored state gives


def _call(op, value: Any, item: Item, ctx: Context, storage: Storage, spec: dict) -> Any:
    """process(), or for a parallel aggregate the phase the ledger asked for (meta.phase):
    partial = one slice of a group; combine = the slices' states into the output; whole = both in one task
    (a group small enough for one slice)."""
    if spec["step"].get("shape") != "aggregate":
        return op.process(value, ctx)
    phase = (item.meta or {}).get("phase")
    parallel = callable(getattr(op, "partial", None)) and callable(getattr(op, "combine", None))
    if phase == "partial":
        out = op.partial(value, ctx)
        return out if isinstance(out, (Output, Written)) else Output(out, ext=".json")  # a state is JSON unless a file
    if phase == "combine":
        return op.combine(value, ctx)
    if parallel and (phase == "whole" or not callable(getattr(op, "process", None))):
        part = Group(key=f"{item.key}/p-whole", count=value.count, by=value.by, value=value.value,
                     _pages=value._pages, _load=value._load, _storage=storage)
        state = _state(storage, spec, op, part.key, op.partial(part, ctx))
        return op.combine(Group(key=item.key, count=value.count, by=value.by, value=value.value, _storage=storage, _states=[state]), ctx)
    return op.process(value, ctx)


def run_batch(spec: dict, raw_items: list[dict], storage: Storage | None = None, api=None) -> list[dict]:
    storage = storage or Storage(spec["storage"], datasources=spec.get("datasources"))
    ctx = Context(spec, storage, api)
    started = time.time()
    try:
        op = get_operator(spec, ctx, _fetcher(api), hold=True)
    except Exception as exc:  # noqa: BLE001 - setup failure fails the whole batch
        items = [Item(key=r["key"]) for r in raw_items]
        return [_failed(it, exc) for it in items]
    try:
        return _run(spec, raw_items, storage, ctx, op, api, started)
    finally:
        release_operator(spec)


def _run(spec: dict, raw_items: list[dict], storage: Storage, ctx: Context, op, api, started: float) -> list[dict]:
    items = [Item(key=r["key"], uri=r.get("uri"), meta=r.get("meta") or {}, parent=r.get("parent"), _storage=storage) for r in raw_items]
    results: list = [None] * len(items)

    def try_load(it: Item):
        try:
            return load_input(storage, spec, op, it, api)
        except Exception as exc:  # noqa: BLE001
            return _LoadFailed(exc)

    inputs = list(_IO.map(try_load, items))
    good = []
    for i, x in enumerate(inputs):
        if isinstance(x, _LoadFailed):
            results[i] = _failed(items[i], x.exc)
        else:
            good.append(i)

    def finish(i: int, value: Any) -> dict:
        try:
            r = commit(storage, spec, op, items[i], value)
            return {"key": items[i].key, **r}
        except Exception as exc:  # noqa: BLE001
            return _failed(items[i], exc)

    # lookup match group / field: each item's own result (the ledger stored it with the item); match all keeps the table
    own_lookup = lookup_match(spec["step"]) in ("group", "field")

    def use_lookup(idx: list[int]) -> None:
        if own_lookup:
            ctx.lookups = [raw_items[i].get("lookup") or {} for i in idx]
            ctx.lookup = ctx.lookups[0] if len(idx) == 1 else None

    if hasattr(op, "process_batch") and good:
        try:
            use_lookup(good)
            outs = op.process_batch([inputs[i] for i in good], ctx)
            outs = list(outs)
            if len(outs) != len(good):
                raise ValueError(f"process_batch returned {len(outs)} results for {len(good)} inputs")
            for i, out in zip(good, outs):
                results[i] = finish(i, out)
        except Exception:  # noqa: BLE001 - redo item by item so only the bad item fails
            for i in good:
                if results[i] is None:
                    try:
                        use_lookup([i])
                        results[i] = finish(i, list(op.process_batch([inputs[i]], ctx))[0])
                    except Exception as exc:  # noqa: BLE001
                        results[i] = _failed(items[i], exc)
    else:
        for i in good:
            try:
                use_lookup([i])
                results[i] = finish(i, _materialize(_call(op, inputs[i], items[i], ctx, storage, spec)))
            except Exception as exc:  # noqa: BLE001
                results[i] = _failed(items[i], exc)

    per_item = int((time.time() - started) * 1000 / max(1, len(items)))
    for r in results:
        r.setdefault("duration_ms", per_item)
    return results


def list_partitions(spec: dict, api=None) -> list:
    storage = Storage(spec["storage"], datasources=spec.get("datasources"))
    ctx = Context(spec, storage, api)
    op = get_operator(spec, ctx, _fetcher(api))
    return list(op.partitions(ctx))


def list_partition(spec: dict, partition, api=None) -> list[dict]:
    storage = Storage(spec["storage"], datasources=spec.get("datasources"))
    ctx = Context(spec, storage, api)
    op = get_operator(spec, ctx, _fetcher(api))
    out = []
    for n in op.list(partition, ctx):
        if not isinstance(n, NewItem):
            n = NewItem(**n)
        out.append(asdict(n))
    return out


# ---------------------------------------------------------------- Ray wrappers (created lazily)

_RAY: dict = {}


def ray_remotes():
    """Ray remote functions/classes around the functions above. Imported only where Ray is used."""
    if _RAY:
        return _RAY
    import ray

    from .api_client import ApiClient

    def _api():
        url, token = os.environ.get("IDFP_API_URL"), os.environ.get("IDFP_WORKER_TOKEN")
        return ApiClient(url, token) if url else None

    @ray.remote
    def run_batch_task(spec, items):
        return run_batch(spec, items, api=_api())

    @ray.remote
    class OperatorHost:
        """strategy ray_actors: one long-lived worker per slot; setup() (e.g. model load) runs once."""

        def __init__(self, spec):
            self.spec = spec
            self.api = _api()
            self.storage = Storage(spec["storage"], datasources=spec.get("datasources"))
            try:
                get_operator(spec, Context(spec, self.storage, self.api), _fetcher(self.api))
            except GpuMemoryShort as exc:
                # the replica stays: each batch checks again (run_batch sets up when it can) and, while the GPU
                # is still short, fails its items with this plain message instead of "worker crashed"
                log.warning("%s", exc)

        def ready(self):
            """Resolves once __init__ (operator setup) is done: the driver hands batches only to started replicas."""
            return True

        def run(self, items):
            return run_batch(self.spec, items, storage=self.storage, api=self.api)

    @ray.remote
    def partitions_task(spec):
        return list_partitions(spec, api=_api())

    @ray.remote
    def list_task(spec, partition):
        return list_partition(spec, partition, api=_api())

    _RAY.update(run_batch_task=run_batch_task, OperatorHost=OperatorHost, partitions_task=partitions_task, list_task=list_task)
    return _RAY
