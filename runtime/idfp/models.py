"""Models for step logic: where a model's files are on this worker, and which device runs it.

Workers often have no internet, so a model's files are kept in IDCP storage (for example the folder
idfp://cold/models/all-MiniLM-L6-v2, uploaded once from a computer that has the model) and copied to each worker
machine the first time a step there needs them. The copy lives in ctx.model_cache; it is reused by every later step and
run on that machine until the files in storage change (then a new copy is made). A Ray image may also hold models
in /opt/idcp-models (BUILT_IN below): such a copy is used as long as it matches the files in storage.

    from idfp.models import device, local_model

    def setup(self, ctx):
        path = local_model(ctx, self.p["model"])      # a local folder with the model's files
        self.model = SentenceTransformer(path, device=device(self.p["device"]))
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import time

try:  # one copy per machine at a time, also when several actors of a step start together (Linux workers)
    import fcntl
except ImportError:  # pragma: no cover - Windows development machines
    fcntl = None

COMPLETE = ".complete"
# models built into a Ray image: <folder>/<name>/ as a copy in the model cache is (<name> as there, without -<sig>; its
# .complete file holds the signature). Used when it matches the files in storage, so a worker copies nothing.
BUILT_IN = os.environ.get("IDFP_MODELS_BUILT_IN", "/opt/idcp-models")


def _signature(folder: str) -> str | None:
    try:
        with open(os.path.join(folder, COMPLETE)) as f:
            return f.read().strip()
    except OSError:
        return None


def device(choice: str | None = "auto") -> str:
    """The torch device for a step: auto = the GPU Ray gave this worker, else the CPU."""
    import torch

    choice = (choice or "auto").strip().lower()
    if choice == "auto":
        return "cuda" if torch.cuda.is_available() else "cpu"
    if choice.startswith("cuda") and not torch.cuda.is_available():
        raise RuntimeError(
            "device cuda was asked for, but this worker sees no GPU: give the step 1 GPU per task (Execution tab) "
            "so Ray places it on a GPU worker, or set device to auto or cpu")
    return choice


def local_model(ctx, ref: str) -> str:
    """A local folder with the model's files.

    ref is a folder in IDCP storage (idfp://<backend>/<folder>: copied once to this machine), a folder that already
    exists on the workers, or a model name the library downloads itself (that needs internet on the workers)."""
    ref = (ref or "").strip()
    if not ref:
        raise ValueError("no model given: set the step's model parameter")
    if not ref.startswith("idfp://"):
        return ref  # a local folder, or a name for the library to download
    files = ctx.storage.find(ref.rstrip("/"))
    name = ref[len("idfp://"):].strip("/").replace("/", "__")
    built_in = os.path.join(BUILT_IN, name)
    if not files and _signature(built_in):
        return built_in  # not in storage (yet), but the image has it
    if not files:
        raise FileNotFoundError(
            f"model {ref}: no files there. Upload the model's folder to IDCP storage first (Storage page, or "
            f"install/ray-cluster.md: models for GPU operators)")
    sig = hashlib.sha256(json.dumps(sorted((f["rel"], f["fingerprint"]) for f in files)).encode()).hexdigest()[:12]
    if _signature(built_in) == sig:
        return built_in  # the image has these very files: nothing to copy
    dest = os.path.join(ctx.model_cache, f"{name}-{sig}")
    if os.path.exists(os.path.join(dest, COMPLETE)):
        return dest
    os.makedirs(ctx.model_cache, exist_ok=True)
    with open(dest + ".lock", "w") as lock:
        if fcntl is not None:
            fcntl.flock(lock, fcntl.LOCK_EX)  # another actor on this machine may be copying it right now
        if os.path.exists(os.path.join(dest, COMPLETE)):
            return dest
        started, size = time.time(), 0
        part = dest + ".part"
        shutil.rmtree(part, ignore_errors=True)
        for f in files:
            target = os.path.join(part, *f["rel"].split("/"))
            os.makedirs(os.path.dirname(target), exist_ok=True)
            with ctx.storage.open(f["uri"], "rb") as src, open(target, "wb") as out:
                shutil.copyfileobj(src, out, 8 << 20)
            size += int(f.get("size") or 0)
        with open(os.path.join(part, COMPLETE), "w") as done:
            done.write(sig)
        shutil.rmtree(dest, ignore_errors=True)
        os.replace(part, dest)
        _forget_older(ctx.model_cache, name, keep=dest)
        ctx.log.info("model %s: copied %d files (%.1f MB) to %s in %.1f s", ref, len(files), size / 1e6, dest,
                     time.time() - started)
    return dest


def _forget_older(cache: str, name: str, keep: str) -> None:
    """Remove earlier copies of the same model (its files in storage changed since)."""
    for entry in os.listdir(cache):
        path = os.path.join(cache, entry)
        if entry.startswith(name + "-") and path != keep and os.path.isdir(path) and not entry.endswith(".part"):
            shutil.rmtree(path, ignore_errors=True)
