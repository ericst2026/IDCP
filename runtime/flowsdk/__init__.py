"""flowsdk — the only module flow designers import when writing step logic.

Step logic is a Python class written for ONE worker handling ONE item or ONE batch. It contains no Ray
code: the platform's generic runtime imports the class, creates many copies of it on any node, reads
inputs, calls your methods, writes outputs and tracks every item (pause/resume, retries, cache).

    from flowsdk import Operator

    class ChunkScore(Operator):
        input_kind, output_ext = "json", ".json"

        def setup(self, ctx):                     # once per worker: load models, open clients
            self.model = load_scorer()

        def process_batch(self, chunks, ctx):     # chunks are already read by the platform
            scores = self.model.predict([c["text"] for c in chunks])
            return [{**c, "score": float(s)} for c, s in zip(chunks, scores)]

Rules (the contract): declare inputs/outputs/params/resources; work on one unit; no hidden state
between units (only read-only setup); write only by returning values (or ctx helpers); be idempotent;
yield from long units; declare shared limits.
"""

from __future__ import annotations

import threading
from dataclasses import dataclass, field
from typing import Any, ClassVar, Iterator

__all__ = ["Operator", "SourceOperator", "NewItem", "Item", "Group", "Lookup", "Output", "param", "spawn_target"]

SDK_VERSION = "0.1.0"


def param(default: Any = None, *, type: str | None = None, description: str = "", enum: list | None = None) -> dict:
    """Declare one parameter: `params = {"max_chars": param(3000, description="...")}`."""
    spec: dict[str, Any] = {"default": default, "description": description}
    spec["type"] = type or _infer_type(default)
    if enum:
        spec["enum"] = enum
    return spec


def _infer_type(value: Any) -> str:
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, int):
        return "integer"
    if isinstance(value, float):
        return "number"
    if isinstance(value, list):
        return "array"
    if isinstance(value, dict):
        return "object"
    return "string"


class Operator:
    """Base class for step logic. The platform creates one instance per worker process or actor.

    Class attributes (all optional):
      name, version, description, category  — shown in the registry / palette
      shape       "map"    1 item in  -> 1 output
                  "split"  1 item in  -> N child items (process() yields dicts, or NewItem references)
                  "merge"  all children of one parent -> 1 output (built-in `merge_*` operators)
                  "aggregate" the whole input step -> 1 output per group (process() receives a Group);
                           runs once the input step is complete; the flow step may set `group_by: <field>`
                  "source" produces items (see SourceOperator)
                  "sink"   writes items somewhere outside the run (publish, upload, database)
      input_kind  "file"   an Item handle (lazy: .read_bytes(), .read_text(), .local_path(), .open())
                  "text"   the input decoded as UTF-8 text
                  "json"   the input parsed as JSON (dict or list)
                  "records" a list of dicts (JSON list / JSONL / a database partition)
      output_ext  extension of the stored output (".json", ".md", ".pdf", ...)
      resources   e.g. {"num_cpus": 1, "num_gpus": 1} — the flow step can override; "gpu_memory_gb": 16
                  checks the GPU has that much free before setup() (it may be shared with other programs)
      params      {"name": param(default, description=...)} — the flow step sets values
      deterministic  False for steps whose output varies run to run (LLMs); the cache is then off
                     unless the flow step says `cache: true`

    Implement ONE of:
      def process(self, value, ctx) -> output            (split: yield dicts / NewItem)
      def process_batch(self, values, ctx) -> list[output]   (same length and order as values)

    Aggregates over huge inputs may implement, instead of (or as well as) process, the parallel pair:
      def partial(self, group, ctx) -> state      one slice of the group (about `part_size` members, many slices
                                                  run at once on different workers); state: a JSON value, or a
                                                  file (Written / Output) for big states
      def combine(self, parts, ctx) -> output     once all slices are done; parts.states() yields each slice's
                                                  state in member order (JSON values, or Item handles for files)
    Only the slice whose members changed is computed again on an incremental run.

    Return values: str -> stored as text; bytes -> stored as-is; dict/list -> stored as JSON;
    Output(data, fields=..., ext=...) -> data stored as above, with its own extension and item fields.
    Small numeric/boolean fields of a returned dict (e.g. {"score": 0.62}) become item "fields" that
    flow conditions (`when: score < 0.7`) can use.
    """

    name: ClassVar[str] = ""
    version: ClassVar[str] = "0.1.0"
    description: ClassVar[str] = ""
    category: ClassVar[str] = "general"
    shape: ClassVar[str] = "map"
    input_kind: ClassVar[str] = "file"
    output_ext: ClassVar[str] = ".json"
    resources: ClassVar[dict] = {}
    params: ClassVar[dict] = {}
    deterministic: ClassVar[bool] = True

    def __init__(self, **values: Any):
        unknown = set(values) - set(self.params) - {"_step", "_run"}
        if unknown and self.params:
            raise ValueError(f"{type(self).__name__}: unknown parameter(s) {sorted(unknown)}")
        self.p: dict[str, Any] = {k: (spec.get("default") if isinstance(spec, dict) else spec) for k, spec in self.params.items()}
        self.p.update({k: v for k, v in values.items() if k in self.params or not k.startswith("_")})

    def setup(self, ctx) -> None:
        """Called once per worker process / actor before any work: load models, open clients."""

    @classmethod
    def describe(cls) -> dict:
        return {
            "name": cls.name,
            "version": cls.version,
            "description": cls.description,
            "category": cls.category,
            "shape": cls.shape,
            "input_kind": cls.input_kind,
            "output_ext": cls.output_ext,
            "resources": cls.resources,
            "params": cls.params,
            "deterministic": cls.deterministic,
            "level": 2 if hasattr(cls, "process_batch") else 1,
            "parallel": callable(getattr(cls, "partial", None)) and callable(getattr(cls, "combine", None)),
        }


class SourceOperator(Operator):
    """Produces items. The platform calls partitions() once, then list(partition) for each partition in
    parallel; every yielded NewItem becomes one work item of the source step."""

    shape: ClassVar[str] = "source"
    input_kind: ClassVar[str] = "none"

    def partitions(self, ctx) -> list:
        return [None]

    def list(self, partition, ctx):
        raise NotImplementedError


@dataclass
class NewItem:
    """An item reference: `key` is unique within the step (usually a relative path without extension),
    `uri` points at its data (idfp://<backend>/<path>, mongo://..., or None), `meta` holds small facts
    (size, page count, ...). `fingerprint` (e.g. etag/size+mtime) lets the platform skip unchanged items.
    `fields` are small values conditions and group_by can use, as if a step had returned them."""

    key: str
    uri: str | None = None
    meta: dict = field(default_factory=dict)
    fingerprint: str | None = None
    fields: dict = field(default_factory=dict)


@dataclass
class Output:
    """Return this instead of a plain value to choose the stored file's extension per item and/or to attach
    `fields` (small facts such as {"rows": 120}) that flow conditions can use. `data` is stored like any
    return value: bytes as-is, str as text, dict/list as JSON."""

    data: Any
    fields: dict = field(default_factory=dict)
    ext: str | None = None


@dataclass
class Item:
    """Handle to one unit of input, given to operators with input_kind="file". Nothing is read until asked."""

    key: str
    uri: str | None = None
    meta: dict = field(default_factory=dict)
    parent: str | None = None
    fields: dict = field(default_factory=dict)
    _storage: Any = None

    def read_bytes(self) -> bytes:
        return self._storage.read_bytes(self.uri)

    def read_text(self) -> str:
        return self.read_bytes().decode("utf-8")

    def read_json(self):
        import json

        return json.loads(self.read_bytes())

    def local_path(self) -> str:
        """A real file path (downloaded to a node-local cache if needed) for libraries that need one."""
        return self._storage.local_copy(self.uri)

    def open(self, mode: str = "rb"):
        return self._storage.open(self.uri, mode)

    def rows(self) -> Iterator[dict]:
        """The item's rows streamed a few at a time (CSV, JSON Lines, Parquet, JSON, database partitions): for
        tables larger than memory. Write big outputs with flowsdk.TableWriter."""
        from idfp.records import iter_rows

        return iter_rows(self, _StorageCtx(self._storage))


@dataclass
class Group:
    """Given to aggregate operators: one group of the input step's finished items (all of them, or those with one
    value of the step's `group_by` field). Members are streamed in key order a page at a time, so a group can hold
    millions of items without loading them at once.

        class Totals(Operator):
            shape, input_kind, output_ext = "aggregate", "records", ".json"

            def process(self, group, ctx):
                total = sum(r["amount"] for r in group.records())
                return {"group": group.value, "items": group.count, "total": total}
    """

    key: str
    count: int = 0
    by: str | None = None
    value: Any = None
    _pages: Any = None  # callable(after_key) -> list of member dicts
    _load: Any = None  # callable(Item) -> the member's value for the operator's input_kind
    _storage: Any = None
    _states: Any = None  # combine of a group computed in one slice: its state, already in memory

    def items(self) -> Iterator[Item]:
        """Member handles (lazy, like the Item a map step gets)."""
        after = None
        while True:
            page = self._pages(after)
            for m in page:
                yield Item(key=m["key"], uri=m.get("uri"), meta=m.get("meta") or {}, parent=m.get("parent"),
                           fields=m.get("fields") or {}, _storage=self._storage)
            if not page or len(page) < GROUP_PAGE:
                return
            after = page[-1]["key"]

    def values(self) -> Iterator[Any]:
        """Each member read as the operator's input_kind (text, json, records list, or the Item for "file")."""
        for it in self.items():
            yield self._load(it)

    def records(self) -> Iterator[dict]:
        """Every row of every member (JSON, JSON Lines, CSV, Parquet, database partitions), streamed: one member is
        never read whole, so members may be larger than memory."""
        for it in self.items():
            if it.uri:
                yield from it.rows()

    def states(self) -> Iterator[Any]:
        """In combine(): each slice's partial() result in member order: JSON values as values, files as Items."""
        if self._states is not None:
            yield from self._states
            return
        for it in self.items():
            yield it.read_json() if str(it.uri or "").endswith(".json") else it


LOOKUP_MAX_ROWS = 500_000  # the same limits the ledger checks before the step starts (lookup match all)
LOOKUP_MAX_BYTES = 200 * 1024 * 1024


class Lookup:
    """ctx.lookup of a step with `lookup: {step: ..., match: all}`: every finished item of the lookup step, the same
    for every item of the step. Loaded once per worker process and kept (not per batch), so read it freely:

        class AddCustomer(Operator):
            input_kind = "records"

            def process(self, orders, ctx):
                customers = ctx.lookup.index("customer_id")     # {"17": [row, ...]}, built once per worker
                return [{**o, **(customers.get(str(o["customer_id"])) or [{}])[0]} for o in orders]

    items() / get(key) / keys() give Item handles (key, uri, fields, meta; read them like any Item); records() every
    row of every item (tables: CSV, JSON, JSONL, Parquet, database partitions), read once; index(field) those rows by
    one field's value as text. The rows are held in memory: at most LOOKUP_MAX_ROWS rows and LOOKUP_MAX_BYTES of
    files."""

    def __init__(self, step: str, pages, storage):
        self.step = step  # the lookup step's id
        self._pages = pages  # callable(after_key) -> one page of item dicts, key order
        self._storage = storage
        self._items: list | None = None
        self._rows: list | None = None
        self._index: dict = {}
        self._lock = threading.RLock()  # a worker may run several batches at once

    def items(self) -> list:
        with self._lock:
            if self._items is None:
                out, after = [], None
                while True:
                    page = self._pages(after)
                    out += [Item(key=m["key"], uri=m.get("uri"), meta=m.get("meta") or {}, fields=m.get("fields") or {},
                                 _storage=self._storage) for m in page]
                    if not page or len(page) < GROUP_PAGE:
                        break
                    after = page[-1]["key"]
                self._items = out
            return self._items

    def __iter__(self):
        return iter(self.items())

    def __len__(self) -> int:
        return len(self.items())

    def keys(self) -> list[str]:
        return [it.key for it in self.items()]

    def get(self, key: str):
        """The item with this key, or None."""
        with self._lock:
            if "\0keys" not in self._index:
                self._index["\0keys"] = {it.key: it for it in self.items()}
            return self._index["\0keys"].get(str(key))

    def records(self) -> list[dict]:
        """Every row of every item, in key order: read once per worker, then kept."""
        with self._lock:
            if self._rows is None:
                size = 0
                for it in self.items():
                    if it.uri and not it.uri.startswith(("ds://", "mongo://")):
                        try:
                            size += int(self._storage.info(it.uri).get("size") or 0)
                        except Exception:  # noqa: BLE001 - the size is a guard, not needed to read
                            pass
                if size > LOOKUP_MAX_BYTES:
                    raise ValueError(f"lookup {self.step!r} is too large to load: {size // 2**20} MB (at most {LOOKUP_MAX_BYTES // 2**20} MB); use match field")
                rows: list[dict] = []
                for it in self.items():
                    if not it.uri:
                        continue
                    for r in it.rows():
                        rows.append(r)
                        if len(rows) > LOOKUP_MAX_ROWS:
                            raise ValueError(f"lookup {self.step!r} is too large to load: more than {LOOKUP_MAX_ROWS} rows; use match field")
                self._rows = rows
            return self._rows

    def index(self, field: str) -> dict[str, list[dict]]:
        """records() by the value of `field` (as text, so 17 and "17" meet), each value's rows in order. Rows without
        the field are left out. Built once per field."""
        with self._lock:
            if field not in self._index:
                from idfp.records import get_path

                idx: dict[str, list[dict]] = {}
                for r in self.records():
                    v = get_path(r, field)
                    if v is not None and v != "":
                        idx.setdefault(str(v), []).append(r)
                self._index[field] = idx
            return self._index[field]


def spawn_target(fn):
    """The target for a child process an operator starts with multiprocessing "spawn":
    ``mp.get_context("spawn").Process(target=spawn_target(work), args=(...))``.

    The platform loads an operator package under a private module name, so a spawned child could not import the
    function by its name. The wrapper remembers where the package is and loads it the same way in the child."""
    import sys

    module = fn.__module__
    top = module.split(".")[0]
    pkg = sys.modules.get(top)
    return _SpawnTarget(module, fn.__qualname__, top, list(getattr(pkg, "__path__", None) or []),
                        getattr(pkg, "__file__", None))


class _SpawnTarget:
    def __init__(self, module: str, qualname: str, top: str, path: list, init: str | None):
        self.module, self.qualname, self.top, self.path, self.init = module, qualname, top, path, init

    def __call__(self, *args, **kwargs):
        import importlib
        import importlib.util
        import sys
        import types

        if self.top not in sys.modules and self.path:
            if self.init:
                spec = importlib.util.spec_from_file_location(self.top, self.init, submodule_search_locations=self.path)
                pkg = importlib.util.module_from_spec(spec)
                sys.modules[self.top] = pkg
                spec.loader.exec_module(pkg)
            else:  # a folder without __init__.py
                pkg = types.ModuleType(self.top)
                pkg.__path__ = self.path
                sys.modules[self.top] = pkg
        fn = importlib.import_module(self.module)
        for part in self.qualname.split("."):
            fn = getattr(fn, part)
        return fn(*args, **kwargs)


class _StorageCtx:
    """The little of a step context that reading rows needs (Item.rows outside an operator call)."""

    def __init__(self, storage):
        self.storage = storage
        self._datasources = getattr(storage, "datasources", None) or {}


def __getattr__(name: str):
    if name == "TableWriter":  # write tables larger than memory: rows go to a local file, then one upload
        from idfp.records import TableWriter

        return TableWriter
    raise AttributeError(name)


GROUP_PAGE = 500

