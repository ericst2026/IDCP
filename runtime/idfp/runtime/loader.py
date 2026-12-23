"""Loading step logic: operator packages (uploaded, created in the editor, or the standard library the platform
publishes at startup) and inline code.

The host knows only method names (setup / process / process_batch / partitions / list); it never knows
what an operator does. Packages are downloaded once per node (sha256-verified), unpacked into a cache
and imported under a version-unique module name, so several versions can coexist in one process.
"""

from __future__ import annotations

import ast
import hashlib
import importlib.util
import io
import os
import sys
import threading
import types
import zipfile
from typing import Any

from flowsdk import Operator

_LOCK = threading.Lock()
_CLASSES: dict[str, type] = {}


def cache_root() -> str:
    return os.environ.get("IDFP_PACKAGE_CACHE") or os.path.join(os.path.expanduser("~"), ".cache", "idfp", "packages")


def safe_extract(data: bytes, dest: str) -> None:
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        for info in zf.infolist():
            name = info.filename.replace("\\", "/")
            if name.startswith("/") or ".." in name.split("/"):
                raise ValueError(f"unsafe path in package: {name}")
        zf.extractall(dest)


def load_class(op: dict, fetch_package=None) -> type:
    """op = {"source": "package"|"inline", "name", "version", "class", "module", "sha256", "code"}"""
    key = f"{op.get('source')}:{op.get('name')}:{op.get('version')}:{op.get('sha256') or ''}:{op.get('class') or ''}"
    with _LOCK:
        if key in _CLASSES:
            return _CLASSES[key]
        src = op.get("source")
        if src == "builtin":  # locked by a platform before operators lived in MongoDB
            raise ValueError(f"{op.get('name')}: this run was locked to the removed built-in library; re-run it on the current version")
        if src == "inline":
            cls = _load_inline(op)
        elif src == "package":
            cls = _load_package(op, fetch_package)
        else:
            raise ValueError(f"unknown operator source {src!r}")
        _CLASSES[key] = cls
        return cls


def _load_inline(op: dict) -> type:
    code = op["code"]
    digest = hashlib.sha256(code.encode()).hexdigest()[:12]
    mod = types.ModuleType(f"idfp_inline_{digest}")
    mod.__file__ = f"<inline step logic {op.get('name')}>"
    exec(compile(code, mod.__file__, "exec"), mod.__dict__)  # noqa: S102 - inline step logic runs on workers by design
    return _pick_class(mod, op.get("class"))


def _load_package(op: dict, fetch_package) -> type:
    sha = op["sha256"]
    root = os.path.join(cache_root(), sha)
    if not os.path.exists(os.path.join(root, ".complete")):
        if fetch_package is None:
            raise RuntimeError("operator package not cached and no way to download it")
        data = fetch_package(sha)
        if hashlib.sha256(data).hexdigest() != sha:
            raise ValueError(f"package checksum mismatch for {op.get('name')}@{op.get('version')}")
        tmp = f"{root}.tmp-{os.getpid()}"
        os.makedirs(tmp, exist_ok=True)
        safe_extract(data, tmp)
        open(os.path.join(tmp, ".complete"), "w").close()
        try:
            os.replace(tmp, root)
        except OSError:
            pass  # another process finished first
    module = op["module"]
    # import the package's top folder under a private name (two versions of one package can be loaded side by side),
    # then the module inside it as a real submodule, so its relative imports (from ._helpers import ...) work
    parts = module.split(".")
    top_alias = f"idfp_pkg_{sha[:10]}_{parts[0]}"
    full = ".".join([top_alias, *parts[1:]])
    if full in sys.modules:
        return _pick_class(sys.modules[full], op.get("class"))
    if top_alias not in sys.modules:
        top_dir = os.path.join(root, parts[0])
        if os.path.isdir(top_dir) and not os.path.exists(os.path.join(top_dir, "__init__.py")):
            pkg = types.ModuleType(top_alias)  # a folder without __init__.py: a bare namespace for its modules
            pkg.__path__ = [top_dir]
            sys.modules[top_alias] = pkg
            spec = None
        elif os.path.isdir(top_dir):
            spec = importlib.util.spec_from_file_location(top_alias, os.path.join(top_dir, "__init__.py"), submodule_search_locations=[top_dir])
        else:
            spec = importlib.util.spec_from_file_location(top_alias, top_dir + ".py")
        if top_alias not in sys.modules:
            if spec is None or spec.loader is None:
                raise ImportError(f"cannot import {module} from package {op.get('name')}")
            mod = importlib.util.module_from_spec(spec)
            sys.modules[top_alias] = mod
            try:
                spec.loader.exec_module(mod)
            except BaseException:
                sys.modules.pop(top_alias, None)  # never leave a half-imported module behind (the retry would miss classes)
                raise
    try:
        mod = importlib.import_module(full) if len(parts) > 1 else sys.modules[top_alias]
    except BaseException:
        for k in [k for k in sys.modules if k == full or k.startswith(full + ".")]:
            sys.modules.pop(k, None)
        raise
    return _pick_class(mod, op.get("class"))


def _pick_class(mod: types.ModuleType, name: str | None) -> type:
    if name:
        cls = getattr(mod, name, None)
        if cls is None:
            raise ImportError(f"class {name!r} not found")
        return cls
    found = [v for v in vars(mod).values() if isinstance(v, type) and issubclass(v, Operator)
             and v.__module__ == mod.__name__ and v is not Operator]
    if len(found) != 1:
        raise ImportError(f"expected exactly one Operator subclass, found {[c.__name__ for c in found]}; name it with `class`")
    return found[0]


# ---------------------------------------------------------------- static inspection (server side, no execution)

_ATTRS = ("name", "version", "description", "category", "shape", "input_kind", "output_ext", "resources", "params", "deterministic")


def inspect_source(code: str, class_name: str | None = None) -> dict:
    """Read an inline class's declarations WITHOUT executing it (ast + literal_eval). Used by the control
    plane, which must know a step's shape/input kind but never runs designer code itself."""
    tree = ast.parse(code)
    classes = [n for n in tree.body if isinstance(n, ast.ClassDef)]
    target = None
    if class_name:
        target = next((c for c in classes if c.name == class_name), None)
        if target is None:
            raise ValueError(f"class {class_name!r} not found in inline code")
    else:
        cands = [c for c in classes if any(_base_name(b) in ("Operator", "SourceOperator") for b in c.bases)]
        if len(cands) != 1:
            raise ValueError("inline code must define exactly one class deriving from Operator (or name it with `class`)")
        target = cands[0]
    # module-level constants (FORMATS = [...]) may be used in the declarations: resolve them, still without running code
    consts: dict[str, Any] = {}
    for node in tree.body:
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            try:
                consts[node.targets[0].id] = _literal(node.value, consts)
            except (ValueError, SyntaxError, TypeError):
                pass
    by_name = {c.name: c for c in classes}
    out: dict[str, Any] = {"class": target.name, **_declared(target, by_name, consts)}
    methods = {n.name for n in target.body if isinstance(n, ast.FunctionDef)}
    if {"partial", "combine"} <= methods:
        out["parallel"] = True  # an aggregate that runs in slices on many workers, then combines them
    # what a run would refuse is reported at Check / publish, not at the first run
    for key, allowed in (("shape", _SHAPES), ("input_kind", _INPUT_KINDS)):
        if key in out and out[key] not in allowed:
            raise ValueError(f"{key} {out[key]!r} is not one of: {', '.join(allowed)}")
    have = _methods(target, by_name)
    if have is not None:
        source = out.get("shape") == "source"
        if source and "list" not in have:
            raise ValueError(f"class {target.name} has no `list` method (a SourceOperator yields its items from list)")
        if not source and not ({"process", "process_batch"} & have or {"partial", "combine"} <= have):
            raise ValueError(f"class {target.name} has no `process` method (or process_batch)")
    return out


def _declared(target: ast.ClassDef, by_name: dict, consts: dict, seen: frozenset = frozenset()) -> dict[str, Any]:
    """A class's declarations (params, shape, ...), with those of its base classes in the same file under them:
    `class OcrfixShardStep(OcrfixStep)` keeps OcrfixStep's params unless it sets its own."""
    out: dict[str, Any] = {}
    for b in reversed(target.bases):  # the first base wins, as in Python's lookup: apply it last
        base = by_name.get(_base_name(b))
        if base is not None and base.name not in seen | {target.name}:
            out.update(_declared(base, by_name, consts, seen | {target.name}))
    if any(_base_name(b) == "SourceOperator" for b in target.bases):
        out["shape"] = "source"
    out.pop("has_batch", None)
    for node in target.body:
        targets: list[str] = []
        value = None
        if isinstance(node, ast.Assign):
            value = node.value
            for t in node.targets:
                if isinstance(t, ast.Name):
                    targets.append(t.id)
                elif isinstance(t, ast.Tuple) and isinstance(value, ast.Tuple):
                    for tt, vv in zip(t.elts, value.elts):
                        if isinstance(tt, ast.Name) and tt.id == "params":
                            out["params"] = _params(vv, consts)
                        elif isinstance(tt, ast.Name) and tt.id in _ATTRS:
                            try:
                                out[tt.id] = _literal(vv, consts)
                            except ValueError:
                                pass
                    targets = []
        elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
            targets, value = [node.target.id], node.value
        for t in targets:
            if t == "params" and value is not None:
                out["params"] = _params(value, consts)
            elif t in _ATTRS and value is not None:
                try:
                    out[t] = _literal(value, consts)
                except ValueError:
                    pass
        if isinstance(node, ast.FunctionDef) and node.name == "process_batch":
            out["has_batch"] = True
    if "process_batch" in (_methods(target, by_name) or set()):
        out["has_batch"] = True  # also when a base class in this file has it
    return out


_SHAPES = ("map", "split", "merge", "aggregate", "source", "sink")
_INPUT_KINDS = ("file", "text", "json", "records", "none")


def _methods(cls: ast.ClassDef, local: dict, seen: frozenset = frozenset()) -> set | None:
    """Method names of a class and its bases defined in the same code; None when a base lives elsewhere (cannot tell)."""
    names = {n.name for n in cls.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))}
    names |= {t.id for n in cls.body if isinstance(n, ast.Assign) for t in n.targets if isinstance(t, ast.Name)}
    for b in cls.bases:
        base = _base_name(b)
        if base in ("Operator", "SourceOperator"):
            continue
        if base not in local or base in seen:
            return None
        more = _methods(local[base], local, seen | {cls.name})
        if more is None:
            return None
        names |= more
    return names


_STATIC = "only plain values, param(...) and module-level constants can be read without running the code"


def _params(node: ast.expr, consts: dict) -> Any:
    """The `params` declaration. Unlike the other attributes it must be read completely: dropped, the operator would
    register without parameters and every flow setting one would fail with "unknown parameter(s)"."""
    if isinstance(node, ast.Dict):
        for k, v in zip(node.keys, node.values):
            if k is None:
                raise ValueError(f"params (line {v.lineno}): **{ast.unparse(v)} cannot be read; {_STATIC}")
            try:
                _literal(v, consts)
            except (ValueError, TypeError, SyntaxError):
                try:
                    name = repr(_literal(k, consts))
                except (ValueError, TypeError, SyntaxError):
                    name = ast.unparse(k)
                raise ValueError(f"params[{name}] (line {v.lineno}): {_STATIC}") from None
    try:
        return _literal(node, consts)
    except (ValueError, TypeError, SyntaxError):
        raise ValueError(f"params (line {node.lineno}): {_STATIC}") from None


def _literal(node: ast.expr, consts: dict | None = None) -> Any:
    """literal_eval plus `param(default, description=...)` calls (the flowsdk helper) and names of module-level
    constants, still without execution."""
    consts = consts or {}
    if isinstance(node, ast.Name) and node.id in consts:
        return consts[node.id]
    if isinstance(node, ast.Call) and _base_name(node.func) == "param":
        from flowsdk import param

        args = [_literal(a, consts) for a in node.args]
        kwargs = {k.arg: _literal(k.value, consts) for k in node.keywords if k.arg}
        return param(*args, **kwargs)
    if isinstance(node, ast.Dict):
        return {_literal(k, consts): _literal(v, consts) for k, v in zip(node.keys, node.values) if k is not None}
    if isinstance(node, (ast.List, ast.Tuple)):
        items = [_literal(e, consts) for e in node.elts]
        return items if isinstance(node, ast.List) else tuple(items)
    return ast.literal_eval(node)


def _base_name(b: ast.expr) -> str:
    if isinstance(b, ast.Name):
        return b.id
    if isinstance(b, ast.Attribute):
        return b.attr
    return ""
