"""Build the curator_text operator package from an NVIDIA NeMo Curator source zip.

Everything here is static: nothing from the zip is imported or run on the API host (like `inspect`).

1. Find nemo_curator/package_info.py (the Curator version) and the text stages, nemo_curator/stages/text/
   {filters, modifiers, utils}.
2. Take every module of those folders except the package __init__ files (they import the ProcessingStage wrappers)
   and the ProcessingStage wrappers themselves (score_filter.py, modifier.py): IDCP's operators take their place.
3. Rewrite each module so it runs inside the operator package:
   - imports of nemo_curator.stages.text.* become relative imports;
   - loguru becomes the standard logging module (logger.success -> info, logger.trace -> debug);
   - a module that needs another part of NeMo Curator (nemo_curator.tasks, nemo_curator.backends, ...) is left
     out, and so is every module that imports it.
4. Find the filters (subclasses of DocumentFilter: score_document + keep_document) and the modifiers (subclasses
   of DocumentModifier: modify_document), their arguments and defaults, and the libraries each needs.
5. Write the package: IDCP's six operators (template/), _curator/ with the rewritten modules, catalog.json and
   NVIDIA's LICENSE, and operator.yaml with the lists, the version and what changed since the previous import.
"""

from __future__ import annotations

import ast
import hashlib
import io
import json
import os
import re
import sys
import zipfile

TEXT = "nemo_curator/stages/text/"
PARTS = ("filters/", "modifiers/", "utils/")
INTERNAL = "nemo_curator.stages.text."
WRAPPERS = {
    "filters/score_filter.py": "NeMo Curator's ProcessingStage for filters: curator_text_filter takes its place",
    "modifiers/modifier.py": "NeMo Curator's ProcessingStage for modifiers: curator_text_modify takes its place",
}
# Libraries installed on the Ray workers (docker/ray.Dockerfile, and what Ray brings). Keep in step with that file:
# a filter whose module needs anything else is imported but reported as not available.
WORKER_LIBS = {
    "regex", "ftfy", "fasttext", "bs4", "comment_parser", "magic", "sentencepiece", "numpy", "pandas", "pyarrow",
    "requests", "yaml", "fsspec", "s3fs", "httpx", "pymongo", "pypdf", "platformdirs", "packaging", "filelock",
}
LOGURU_ONLY = ("opt", "bind", "catch", "add", "remove", "contextualize", "patch", "level")
MAX_FILE = 2 * 1024 * 1024
TEMPLATE = os.path.join(os.path.dirname(__file__), "template")
PACKAGE = "curator_text"
ZIP_TIME = (2020, 1, 1, 0, 0, 0)  # fixed, so the same input always gives the same package bytes


class CuratorImportError(ValueError):
    """The zip cannot be imported: the message says why, for the person who uploaded it."""


# ---------------------------------------------------------------- reading the zip

def _read_version(src: str) -> tuple[tuple[int, int, int], str]:
    vals = {}
    for node in ast.parse(src).body:
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            try:
                vals[node.targets[0].id] = ast.literal_eval(node.value)
            except ValueError:
                pass
    try:
        nums = tuple(int(vals[k]) for k in ("MAJOR", "MINOR", "PATCH"))
    except (KeyError, TypeError, ValueError) as e:
        raise CuratorImportError("nemo_curator/package_info.py: MAJOR, MINOR and PATCH not found") from e
    pre = str(vals.get("PRE_RELEASE") or "")
    return nums, f"{nums[0]}.{nums[1]}.{nums[2]}{pre}"


def read_zip(data: bytes) -> dict:
    """{version, version_tuple, files: {path under stages/text: source}, license} from a Curator source zip."""
    try:
        z = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as e:
        raise CuratorImportError("not a zip file") from e
    names = [n for n in z.namelist() if not n.endswith("/")]
    infos = [n for n in names if n.endswith("nemo_curator/package_info.py")]
    if not infos:
        raise CuratorImportError("not a NeMo Curator source zip: nemo_curator/package_info.py is missing "
                                 "(download the source code zip of a release, e.g. Curator-1.4.0.zip)")
    info = min(infos, key=len)
    root = info[: -len("nemo_curator/package_info.py")]
    nums, version = _read_version(z.read(info).decode("utf-8"))
    files = {}
    for n in names:
        rel = n[len(root + TEXT):] if n.startswith(root + TEXT) else None
        if not rel or not rel.endswith(".py") or not rel.startswith(PARTS):
            continue
        if z.getinfo(n).file_size > MAX_FILE:
            raise CuratorImportError(f"{TEXT}{rel} is larger than 2 MB")
        files[rel] = z.read(n).decode("utf-8").replace("\r\n", "\n")
    if not files:
        raise CuratorImportError(f"{TEXT} not found in the zip: this Curator release has another layout "
                                 "(IDCP imports Curator 1.0 and later)")
    lic = next((root + n for n in ("LICENSE", "LICENSE.txt", "LICENSE.md") if root + n in names), None)
    return {"version": version, "version_tuple": nums, "files": files,
            "license": z.read(lic).decode("utf-8", "replace") if lic else ""}


# ---------------------------------------------------------------- analysing the modules

def _mod(rel: str) -> str:
    return rel[:-3].replace("/", ".")


def _rel_import(src_rel: str, target_mod: str) -> str:
    """The relative module path from file `src_rel` to dotted `target_mod` (both under stages/text)."""
    src_dir = src_rel.split("/")[:-1]
    target = target_mod.split(".")
    common = 0
    while common < len(src_dir) and common < len(target) - 1 and src_dir[common] == target[common]:
        common += 1
    return "." * (len(src_dir) - common + 1) + ".".join(target[common:])


def _top_names(tree: ast.Module) -> set[str]:
    out = set()
    for node in tree.body:
        if isinstance(node, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
            out.add(node.name)
        elif isinstance(node, (ast.Assign, ast.AnnAssign)):
            for t in node.targets if isinstance(node, ast.Assign) else [node.target]:
                if isinstance(t, ast.Name):
                    out.add(t.id)
    return out


def _guarded(tree: ast.Module) -> set[int]:
    """ids of import nodes inside try: ... except ImportError (optional libraries)."""
    out = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Try) and any(
            h.type is None or "ImportError" in ast.unparse(h.type) or "ModuleNotFoundError" in ast.unparse(h.type)
            for h in node.handlers
        ):
            for sub in node.body:
                for n in ast.walk(sub):
                    if isinstance(n, (ast.Import, ast.ImportFrom)):
                        out.add(id(n))
    return out


def _module_level_imports(tree: ast.Module):
    """Import nodes that run when the module is imported (not inside a function or class body method)."""
    stack = list(tree.body)
    while stack:
        node = stack.pop()
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            yield node
        elif isinstance(node, (ast.If, ast.Try, ast.With)):
            for field in ("body", "orelse", "finalbody", "handlers"):
                for sub in getattr(node, field, []) or []:
                    stack.extend(sub.body if isinstance(sub, ast.ExceptHandler) else [sub])


def analyse(files: dict[str, str]) -> dict:
    """Rewrite the modules and find what each needs. -> {modules: {rel: {...}}, excluded: [{file, reason}], warnings}"""
    stdlib = set(sys.stdlib_module_names)
    candidates = {rel: src for rel, src in files.items()
                  if not rel.endswith("__init__.py") and rel not in WRAPPERS}
    excluded = [{"file": rel, "reason": why} for rel, why in WRAPPERS.items() if rel in files]
    have = {_mod(rel): rel for rel in candidates}
    trees, info = {}, {}
    for rel, src in sorted(candidates.items()):
        try:
            trees[rel] = ast.parse(src)
        except SyntaxError as e:
            excluded.append({"file": rel, "reason": f"cannot be read: {e.msg} (line {e.lineno})"})
    top_names = {_mod(rel): _top_names(t) for rel, t in trees.items()}
    warnings = []

    for rel, tree in trees.items():
        src_lines = candidates[rel].split("\n")
        guarded = _guarded(tree)
        module_level = {id(n) for n in _module_level_imports(tree)}
        needs, optional, internal, outside, problems = set(), set(), set(), set(), []
        edits = []  # (first line, last line, replacement lines)
        for node in ast.walk(tree):
            if not isinstance(node, (ast.Import, ast.ImportFrom)):
                continue
            at_load = id(node) in module_level and id(node) not in guarded
            indent = " " * node.col_offset
            if isinstance(node, ast.ImportFrom) and node.level:
                problems.append(f"relative import on line {node.lineno}")  # Curator uses absolute imports
                continue
            mods = [a.name for a in node.names] if isinstance(node, ast.Import) else [node.module or ""]
            for m in mods:
                first = m.split(".")[0]
                if first == "nemo_curator":
                    if isinstance(node, ast.Import):
                        problems.append(f"`import {m}` on line {node.lineno}")
                        continue
                    if not m.startswith(INTERNAL):
                        (outside.add(m) if at_load else warnings.append(
                            f"{rel}: line {node.lineno} imports {m} when it runs (not part of the text stages): that code path fails"))
                        continue
                    target = m[len(INTERNAL):]
                    lines = []
                    if target in have:
                        internal.add(target) if at_load else None
                        names = ", ".join(a.name + (f" as {a.asname}" if a.asname else "") for a in node.names)
                        lines.append(f"{indent}from {_rel_import(rel, target)} import {names}")
                    else:  # a package: find the module that defines each name
                        for a in node.names:
                            sub = f"{target}.{a.name}"
                            owner = sub if sub in have else next(
                                (mm for mm in sorted(have) if mm.startswith(target + ".") and a.name in top_names.get(mm, ())), None)
                            if owner is None:
                                (outside.add(f"{m}.{a.name}") if at_load else warnings.append(
                                    f"{rel}: line {node.lineno} imports {a.name} from {m}, which the import leaves out"))
                                continue
                            internal.add(owner) if at_load else None
                            alias = f" as {a.asname}" if a.asname else ""
                            if owner == sub:
                                parent = _rel_import(rel, target + "._")[:-1] or "."
                                lines.append(f"{indent}from {parent.rstrip('.') if parent.strip('.') else parent} import {a.name}{alias}")
                            else:
                                lines.append(f"{indent}from {_rel_import(rel, owner)} import {a.name}{alias}")
                    edits.append((node.lineno, node.end_lineno, lines or [f"{indent}pass"]))
                elif first == "loguru":
                    if isinstance(node, ast.ImportFrom) and [a.name for a in node.names] == ["logger"]:
                        name = node.names[0].asname or "logger"
                        edits.append((node.lineno, node.end_lineno,
                                      [f"{indent}import logging", f"{indent}{name} = logging.getLogger(__name__)"]))
                    else:
                        problems.append(f"loguru used as `{ast.unparse(node)}` (line {node.lineno})")
                elif first and first not in stdlib:
                    (needs if at_load else optional).add(first)
        for name in LOGURU_ONLY:
            if re.search(rf"\blogger\.{name}\(", candidates[rel]):
                problems.append(f"loguru's logger.{name}() has no standard-logging equivalent")
        out_lines = list(src_lines)
        for first, last, repl in sorted(edits, key=lambda e: -e[0]):
            out_lines[first - 1:last] = repl
        code = "\n".join(out_lines)
        code = re.sub(r"\blogger\.success\(", "logger.info(", code)
        code = re.sub(r"\blogger\.trace\(", "logger.debug(", code)
        info[rel] = {"module": _mod(rel), "needs": needs, "optional": optional, "internal": internal,
                     "outside": outside, "problems": problems, "code": code}

    # leave out what cannot run, then everything that imports it
    out = {rel for rel, m in info.items() if m["outside"] or m["problems"]}
    for rel in sorted(out):
        m = info[rel]
        reason = (f"needs {', '.join(sorted(m['outside']))} (not part of the text stages)" if m["outside"]
                  else "; ".join(m["problems"]))
        excluded.append({"file": rel, "reason": reason})
    changed = True
    while changed:
        changed = False
        for rel, m in info.items():
            if rel in out:
                continue
            bad = sorted(t for t in m["internal"] if have[t] in out or have[t] not in info)
            if bad:
                out.add(rel)
                excluded.append({"file": rel, "reason": f"imports {', '.join(bad)}, which is left out"})
                changed = True
    modules = {rel: m for rel, m in info.items() if rel not in out}

    # libraries a module needs, also through the modules it imports
    def all_needs(rel, seen=None):
        seen = seen or set()
        if rel in seen:
            return set()
        seen.add(rel)
        res = set(modules[rel]["needs"])
        for t in modules[rel]["internal"]:
            res |= all_needs(have[t], seen)
        return res

    for rel, m in modules.items():
        m["all_needs"] = sorted(all_needs(rel))
        m["missing"] = sorted(set(m["all_needs"]) - WORKER_LIBS)
        # check the rewritten code still parses and imports nothing of nemo_curator
        tree = ast.parse(m["code"])
        assert not any(isinstance(n, ast.ImportFrom) and (n.module or "").startswith("nemo_curator") for n in ast.walk(tree)), rel
        m["tree"] = tree
    return {"modules": modules, "excluded": sorted(excluded, key=lambda e: e["file"]), "warnings": warnings, "have": have}


# ---------------------------------------------------------------- finding the filters and modifiers

def _literal(node):
    try:
        return {"default": ast.literal_eval(node)}
    except (ValueError, SyntaxError, TypeError):
        return {"default": None, "expr": ast.unparse(node)}


def _init_args(fn: ast.FunctionDef) -> list[dict]:
    a = fn.args
    pos = a.posonlyargs + a.args
    defaults = [None] * (len(pos) - len(a.defaults)) + list(a.defaults)
    out = []
    for arg, d in list(zip(pos, defaults))[1:]:  # skip self
        e = {"name": arg.arg, "type": ast.unparse(arg.annotation) if arg.annotation else ""}
        e.update(_literal(d) if d is not None else {"required": True})
        out.append(e)
    for arg, d in zip(a.kwonlyargs, a.kw_defaults):
        e = {"name": arg.arg, "type": ast.unparse(arg.annotation) if arg.annotation else ""}
        e.update(_literal(d) if d is not None else {"required": True})
        out.append(e)
    if a.kwarg:
        out.append({"name": "**" + a.kwarg.arg, "type": "", "default": None})
    return out


def _doc(cls: ast.ClassDef) -> str:
    d = ast.get_docstring(cls) or ""
    first = d.strip().split("\n\n")[0]
    return " ".join(first.split())[:300]


def find_classes(an: dict) -> tuple[list[dict], dict]:
    modules, have = an["modules"], an["have"]
    classes = {}  # (module, name) -> ClassDef
    aliases = {}  # module -> {local name: (module, name)}
    for rel, m in modules.items():
        mod = m["module"]
        aliases[mod] = {}
        for node in m["tree"].body:
            if isinstance(node, ast.ClassDef):
                classes[(mod, node.name)] = node
        for node in ast.walk(m["tree"]):
            if isinstance(node, ast.ImportFrom) and node.level:
                base = rel.split("/")[:-1][: len(rel.split("/")) - node.level] if node.level > 1 else rel.split("/")[:-1]
                target = ".".join(base + ([node.module] if node.module else []))
                for a in node.names:
                    owner = target if target in have else f"{target}.{a.name}"
                    aliases[mod][a.asname or a.name] = (owner, a.name)

    def resolve(mod: str, name: str):
        if (mod, name) in classes:
            return (mod, name)
        if name in aliases.get(mod, {}):
            tmod, tname = aliases[mod][name]
            return resolve(tmod, tname) if (tmod, tname) != (mod, name) else None
        return None

    def bases(key):
        mod, _ = key
        out = []
        for b in classes[key].bases:
            r = resolve(mod, ast.unparse(b).split(".")[-1])
            if r:
                out.append(r)
        return out

    def lineage(key, seen=()):
        if key in seen:
            return []
        res = [key]
        for b in bases(key):
            res += lineage(b, seen + (key,))
        return res

    def methods(key):
        return {n.name for n in classes[key].body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))}

    def abstract(key):
        return any(isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and any(
            ast.unparse(d).split(".")[-1] == "abstractmethod" for d in n.decorator_list) for n in classes[key].body)

    roots = {}
    for kind, base, required in (("filter", "DocumentFilter", {"score_document", "keep_document"}),
                                 ("modifier", "DocumentModifier", {"modify_document"})):
        found = sorted(k for k in classes if k[1] == base)
        if not found:
            raise CuratorImportError(f"the base class {base} was not found in {TEXT}: NeMo Curator changed its layout, "
                                     "and IDCP's importer must be updated for this release")
        key = found[0]
        if not required <= methods(key):
            raise CuratorImportError(f"{base} no longer defines {', '.join(sorted(required - methods(key)))}: "
                                     "NeMo Curator changed how filters work, and IDCP's operators must be updated")
        roots[kind] = key

    out, seen = [], {}
    for key in sorted(classes):
        mod, name = key
        if name.startswith("_") or key in roots.values() or abstract(key):
            continue
        line = lineage(key)
        kind = next((k for k, root in roots.items() if root in line[1:]), None)
        if not kind:
            continue
        init = next((classes[k] for k in line for n in classes[k].body
                     if isinstance(n, ast.FunctionDef) and n.name == "__init__"), None)
        fn = next(n for n in init.body if isinstance(n, ast.FunctionDef) and n.name == "__init__") if init else None
        rel = have[mod]
        m = modules[rel]
        group = rel.split("/")[-2] if rel.count("/") >= 2 else rel.split("/")[-1][:-3]
        src = ast.get_source_segment(m["code"], classes[key]) or ast.unparse(classes[key])
        entry = {"name": name, "kind": kind, "module": mod, "group": group, "doc": _doc(classes[key]),
                 "sha": hashlib.sha256(src.encode()).hexdigest()[:16],
                 "args": _init_args(fn) if fn else [], "needs": m["all_needs"], "missing": m["missing"],
                 "available": not m["missing"]}
        if (kind, name) in seen:
            an["warnings"].append(f"{kind} {name} is defined in {seen[(kind, name)]} and in {mod}: the first one is used")
            continue
        seen[(kind, name)] = mod
        out.append(entry)
    return out, roots


# ---------------------------------------------------------------- comparing with the previous import

def _args_map(c):
    return {a["name"]: a.get("expr") or json.dumps(a.get("default")) if not a.get("required") else "(required)" for a in c["args"]}


def compare(prev: dict | None, catalog: dict) -> dict:
    if not prev or not prev.get("classes"):
        return {"first": True}
    old = {(c["kind"], c["name"]): c for c in prev["classes"]}
    new = {(c["kind"], c["name"]): c for c in catalog["classes"]}
    old_sha = {k: v.get("sha") for k, v in (prev.get("modules") or {}).items()}
    new_sha = {k: v.get("sha") for k, v in catalog["modules"].items()}
    args, code = [], []
    for key in sorted(set(old) & set(new)):
        a, b = _args_map(old[key]), _args_map(new[key])
        diffs = [f"+{n}" for n in b if n not in a] + [f"-{n}" for n in a if n not in b] + \
                [f"{n} {a[n]} → {b[n]}" for n in b if n in a and a[n] != b[n]]
        if diffs:
            args.append({"kind": key[0], "name": key[1], "changes": diffs})
        if old[key].get("sha") != new[key].get("sha"):
            code.append({"kind": key[0], "name": key[1], "module": new[key]["module"]})
    return {
        "first": False,
        "previous": prev.get("curator_version"),
        "added": [{"kind": k, "name": n} for k, n in sorted(set(new) - set(old))],
        "removed": [{"kind": k, "name": n} for k, n in sorted(set(old) - set(new))],
        "args": args,
        "code": code,
        "files_changed": sorted(m for m in new_sha if m in old_sha and old_sha[m] != new_sha[m]),
        "files_added": sorted(set(new_sha) - set(old_sha)),
        "files_removed": sorted(set(old_sha) - set(new_sha)),
        "became_unavailable": sorted(c["name"] for k, c in new.items() if not c["available"] and old.get(k, {}).get("available")),
    }


def _names(items, limit=12):
    names = [i["name"] if isinstance(i, dict) else i for i in items]
    return ", ".join(names[:limit]) + (f" and {len(names) - limit} more" if len(names) > limit else "")


def changelog(version: str, catalog: dict, diff: dict, note: str = "") -> str:
    f = sum(c["kind"] == "filter" for c in catalog["classes"])
    m = sum(c["kind"] == "modifier" for c in catalog["classes"])
    parts = [f"{version}: imported from NeMo Curator {catalog['curator_version']}"
             + (f" (previous import: {diff['previous']})" if not diff.get("first") else "")
             + f", {f} filters and {m} modifiers."]
    if note:
        parts.append(note)
    if not diff.get("first"):
        if diff["added"]:
            parts.append(f"New: {_names(diff['added'])}.")
        if diff["removed"]:
            parts.append(f"Removed: {_names(diff['removed'])}.")
        if diff["args"]:
            parts.append("Arguments changed: " + "; ".join(f"{a['name']} ({', '.join(a['changes'])})" for a in diff["args"][:8]) + ".")
        if diff["code"]:
            parts.append(f"Code changed: {_names(diff['code'])}.")
        shared = [f for f in diff["files_changed"] if not any(c["module"] == f for c in catalog["classes"])]
        if shared:
            parts.append(f"Shared code changed: {_names(shared)}.")
        if not (diff["added"] or diff["removed"] or diff["args"] or diff["code"] or diff["files_changed"]):
            parts.append("The Curator code is the same as in the previous import.")
    return " ".join(parts)[:3000]


# ---------------------------------------------------------------- writing the package

def _list_text(classes: list[dict], kind: str) -> str:
    groups = {}
    for c in classes:
        if c["kind"] == kind:
            groups.setdefault(c["group"], []).append(c)
    out = []
    for g, cs in groups.items():
        names = []
        for c in cs:
            names.append(c["name"] + (f" *(needs {', '.join(c['missing'])}: not installed on the workers)*" if c["missing"] else ""))
        out.append(f"{g} ({', '.join(names)})")
    return "; ".join(out)


def _template_files() -> dict[str, str]:
    out = {}
    for dirpath, _, names in os.walk(TEMPLATE):
        for n in names:
            if n.endswith((".pyc",)):
                continue
            full = os.path.join(dirpath, n)
            rel = os.path.relpath(full, TEMPLATE).replace(os.sep, "/")
            with open(full, encoding="utf-8") as fh:
                out[rel] = fh.read().replace("\r\n", "\n")
    return out


def _curator_init(version: str, filters: list[str], modifiers: list[str], roots: dict, excluded: list[dict]) -> str:
    left = "\n".join(f"  - {e['file']}: {e['reason']}" for e in excluded) or "  (nothing)"
    fmod, fname = roots["filter"]
    mmod, mname = roots["modifier"]
    return (
        f'"""NVIDIA NeMo Curator {version}: the text filters and modifiers (nemo_curator/stages/text), imported by IDCP.\n\n'
        "Apache License 2.0 (see LICENSE); the files keep NVIDIA's copyright headers. Generated by IDCP's NeMo Curator\n"
        "import (Operators -> Import NeMo Curator): do not edit, the next import replaces this folder.\n\n"
        "Changes made by the import: imports of nemo_curator.stages.text made relative; loguru replaced by the standard\n"
        "logging module; package __init__ files left empty. Left out:\n"
        f'{left}\n"""\n\n'
        f'CURATOR_VERSION = "{version}"\n'
        f"FILTER_MODULES = {json.dumps(filters)}\n"
        f"MODIFIER_MODULES = {json.dumps(modifiers)}\n\n"
        f"from .{fmod} import {fname}  # noqa: E402\n"
        f"from .{mmod} import {mname}  # noqa: E402\n"
    )


def _zip(files: dict[str, str]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for path in sorted(files):
            zi = zipfile.ZipInfo(path, ZIP_TIME)
            zi.compress_type = zipfile.ZIP_DEFLATED
            zi.external_attr = 0o644 << 16
            z.writestr(zi, files[path].encode("utf-8"))
    return buf.getvalue()


def next_version(nums: tuple[int, int, int], taken: set[str]) -> str:
    """The package version follows NeMo Curator's (1.4.0 -> 1.4.0); a re-import of the same release takes the
    next free patch number (1.4.1), because versions are immutable."""
    major, minor, patch = nums
    while f"{major}.{minor}.{patch}" in taken:
        patch += 1
    return f"{major}.{minor}.{patch}"


def build(data: bytes, previous: dict | None = None, taken: list[str] | None = None, allow_older: bool = False) -> dict:
    """-> {version, curator_version, package (bytes), catalog, diff, changelog, excluded, warnings}"""
    z = read_zip(data)
    prev_nums = tuple(previous.get("curator_version_tuple") or ()) if previous else ()
    if prev_nums and tuple(z["version_tuple"]) < prev_nums and not allow_older:
        raise CuratorImportError(
            f"this zip is NeMo Curator {z['version']}, older than the imported {previous.get('curator_version')}: "
            "importing it would go back to older code. Tick “Allow an older release” to do it anyway")
    an = analyse(z["files"])
    classes, roots = find_classes(an)
    if not any(c["kind"] == "filter" for c in classes):
        raise CuratorImportError("no filters found: NeMo Curator changed its layout, and IDCP's importer must be updated")
    modules = an["modules"]
    used, todo = set(), [an["have"][c["module"]] for c in classes]
    while todo:
        rel = todo.pop()
        if rel not in used:
            used.add(rel)
            todo += [an["have"][t] for t in modules[rel]["internal"]]
    for rel in sorted(set(modules) - used):
        an["excluded"].append({"file": rel, "reason": "no filter or modifier uses it"})
        del modules[rel]
    an["excluded"].sort(key=lambda e: e["file"])
    filter_mods = sorted({c["module"] for c in classes if c["kind"] == "filter"})
    modifier_mods = sorted({c["module"] for c in classes if c["kind"] == "modifier"})

    files = {}
    for rel, m in modules.items():
        files[f"{PACKAGE}/_curator/{rel}"] = m["code"]
        parts = rel.split("/")[:-1]
        for i in range(1, len(parts) + 1):
            files.setdefault(f"{PACKAGE}/_curator/{'/'.join(parts[:i])}/__init__.py", "")
    files[f"{PACKAGE}/_curator/__init__.py"] = _curator_init(z["version"], filter_mods, modifier_mods, roots, an["excluded"])
    if z["license"]:
        files[f"{PACKAGE}/_curator/LICENSE"] = z["license"]
    template = _template_files()
    yaml_tmpl = template.pop("operator.yaml")
    for rel, text in template.items():
        files[rel] = text
    # the build hash: what the package does, without its version number (same hash = nothing to publish)
    build_sha = hashlib.sha256(json.dumps(sorted(files.items())).encode() + yaml_tmpl.encode()).hexdigest()[:16]

    catalog = {
        "curator_version": z["version"], "curator_version_tuple": list(z["version_tuple"]), "build": build_sha,
        "classes": classes, "excluded": an["excluded"], "warnings": an["warnings"],
        "modules": {m["module"]: {"sha": hashlib.sha256(m["code"].encode()).hexdigest()[:16], "needs": m["all_needs"],
                                  "optional": sorted(m["optional"])} for m in modules.values()},
    }
    diff = compare(previous, catalog)
    if previous and previous.get("build") == build_sha:
        raise CuratorImportError(f"nothing to import: NeMo Curator {z['version']} is already imported "
                                 f"(version {previous.get('package_version')}), with the same code")
    version = next_version(z["version_tuple"], set(taken or []))
    if previous and previous.get("package_version") and not allow_older:
        prev_pkg = tuple(int(x) for x in re.findall(r"\d+", previous["package_version"])[:3])
        if tuple(int(x) for x in version.split(".")) < prev_pkg:
            raise CuratorImportError(
                f"this import would be version {version}, below the current {previous['package_version']}: "
                "tick “Allow an older release” to add it anyway (it will not become the latest)")
    note = ""
    if previous and previous.get("curator_version") == z["version"]:
        note = "Same NeMo Curator release as before, imported again with IDCP's updated operators."
    log = changelog(version, catalog, diff, note)
    catalog["package_version"] = version
    files[f"{PACKAGE}/_curator/catalog.json"] = json.dumps(catalog, indent=1, ensure_ascii=False) + "\n"
    for rel in list(files):
        if rel.endswith(".py") and not rel.startswith(f"{PACKAGE}/_curator/"):
            files[rel] = files[rel].replace("__VERSION__", version)
    fcount = sum(c["kind"] == "filter" for c in classes)
    files["operator.yaml"] = (yaml_tmpl.replace("__VERSION__", version)
                              .replace("__CURATOR_VERSION__", z["version"])
                              .replace("__CHANGELOG__", json.dumps(log, ensure_ascii=False))
                              .replace("__FILTER_COUNT__", str(fcount))
                              .replace("__FILTER_LIST__", _list_text(classes, "filter"))
                              .replace("__MODIFIER_LIST__", _list_text(classes, "modifier")))
    return {"version": version, "curator_version": z["version"], "package": _zip(files), "catalog": catalog,
            "diff": diff, "changelog": log, "excluded": an["excluded"], "warnings": an["warnings"],
            "files": len(files)}


def report(res: dict) -> dict:
    """What the person sees before importing (JSON-safe; no package bytes)."""
    cl = res["catalog"]["classes"]
    return {
        "version": res["version"], "curator_version": res["curator_version"], "changelog": res["changelog"],
        "filters": [{k: c[k] for k in ("name", "group", "available", "missing")} for c in cl if c["kind"] == "filter"],
        "modifiers": [{k: c[k] for k in ("name", "group", "available", "missing")} for c in cl if c["kind"] == "modifier"],
        "excluded": res["excluded"], "warnings": res["warnings"], "diff": res["diff"], "files": res["files"],
        "size": len(res["package"]),
    }
