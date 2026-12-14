"""Loading the NeMo Curator classes imported into _curator/ (shared by curator_text_filter and curator_text_modify)."""

from __future__ import annotations

import importlib
import inspect
import json
import os

_CATALOG = os.path.join(os.path.dirname(__file__), "_curator", "catalog.json")


def load_classes(package: str, modules: list[str], base: type) -> tuple[dict[str, type], dict[str, str]]:
    """Every concrete subclass of `base` in `modules`, by its Curator name, and {module: error} for the modules
    that could not be imported (a library they need is not installed on this worker)."""
    found, missing = {}, {}
    for m in modules:
        try:
            module = importlib.import_module(f"{package}._curator.{m}")
        except Exception as e:  # noqa: BLE001 - a missing library (ImportError) or a module that fails at import
            missing[m] = f"{type(e).__name__}: {e}"
            continue
        for name, cls in vars(module).items():
            if (inspect.isclass(cls) and issubclass(cls, base) and cls is not base and cls.__module__ == module.__name__
                    and not inspect.isabstract(cls)):
                found.setdefault(name, cls)
    return found, missing


def catalog() -> dict:
    try:
        with open(_CATALOG, encoding="utf-8") as f:
            return json.load(f)
    except OSError:
        return {}


def unavailable(operator: str, kind: str, name: str, known: dict, missing: dict) -> str:
    """The error for a name that is not loaded: unknown, or known but its module could not be imported here."""
    entry = next((c for c in catalog().get("classes", []) if c.get("name") == name), None)
    if entry and entry.get("module") in missing:
        return (f'{operator}: {kind} "{name}" cannot run on this worker ({missing[entry["module"]]}). '
                f"It needs: {', '.join(entry.get('needs') or []) or 'a library that is not installed'}.")
    return f'{operator}: unknown {kind} "{name}". Available: {", ".join(sorted(known))}'
