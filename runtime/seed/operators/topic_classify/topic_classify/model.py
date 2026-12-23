"""Model loading -- always from a local directory, never from the Hub. (From topic_classify; IDCP adds\nrestore_buffers for transformers 5. In IDCP the directory is the model folder copied from IDCP storage.)

WebOrganizer/TopicClassifier-NoURL is a gte-base-en-v1.5 backbone (Alibaba-NLP/new-impl,
remote code) with a 24-way topic head. ``scripts/download_model.py`` puts weights,
tokenizer and that remote code into one directory (default ``<repo>/model``).

The backbone natively supports *unpadding* (``unpad_inputs=True``) + xformers
memory-efficient attention: padding tokens are removed before the transformer layers,
so padding costs ~nothing and attention is O(L) memory. This is the single biggest
speed-up and is enabled whenever xformers is importable.
"""

from __future__ import annotations

import os

import torch

from . import DEFAULT_MODEL


def resolve_model_dir(path: str | None = None, need: str = "config.json") -> str:
    """Explicit path > $TC_MODEL > <repo>/model. Must be a local directory containing ``need``."""
    d = os.path.abspath(os.path.expanduser(path or os.environ.get("TC_MODEL") or DEFAULT_MODEL))
    if not os.path.isfile(os.path.join(d, need)):
        raise FileNotFoundError(
            f"no model at {d!r} ({need} missing). Run: python scripts/download_model.py --out {d}"
        )
    return d


def xformers_available() -> bool:
    try:
        import xformers.ops  # noqa: F401

        return True
    except Exception:  # noqa: BLE001
        return False


def load_config(path: str | None = None):
    from transformers import AutoConfig

    return AutoConfig.from_pretrained(resolve_model_dir(path), trust_remote_code=True, local_files_only=True)


def prepare_remote_code(path: str | None = None) -> None:
    """Copy the model's remote code (configuration.py, modeling.py) into HF_MODULES_CACHE without
    building the model. Run once per node before starting the GPU workers."""
    from transformers.dynamic_module_utils import get_class_from_dynamic_module

    d = resolve_model_dir(path)
    for ref in load_config(d).auto_map.values():
        get_class_from_dynamic_module(ref if isinstance(ref, str) else ref[0], d, local_files_only=True)


def load_tokenizer(path: str | None = None):
    from transformers import AutoTokenizer

    # trust_remote_code: config.json has an auto_map, without it transformers stops to ask on stdin
    return AutoTokenizer.from_pretrained(
        resolve_model_dir(path, need="tokenizer_config.json"), use_fast=True, local_files_only=True, trust_remote_code=True
    )


def check_transformers_version() -> None:
    """Kept for reference: the original refused transformers 5, whose loader leaves the remote code's non-persistent
    buffers uninitialized ('index out of bounds' on CPU, a CUDA gather assert on GPU). IDCP's GPU image has
    transformers 5, so load_model() rebuilds those buffers instead (restore_buffers)."""


def restore_buffers(model, dtype: torch.dtype) -> int:
    """IDCP: under transformers 5, recompute the gte remote code's non-persistent buffers exactly as its constructors
    do under transformers 4 (where from_pretrained builds the model with the load dtype as torch's default dtype):
    rotary inv_freq / cos_cached / sin_cached, and the embeddings' position_ids. Returns how many modules were fixed."""
    import transformers

    if int(transformers.__version__.split(".")[0]) < 5:
        return 0  # transformers 4 builds them itself
    fixed = 0
    prev = torch.get_default_dtype()
    torch.set_default_dtype(dtype)
    try:
        for m in model.modules():
            kind = type(m).__name__
            if kind == "NTKScalingRotaryEmbedding":
                m.__init__(m.dim, m.max_position_embeddings, m.base, device="cpu", scaling_factor=m.scaling_factor,
                           mixed_b=m.mixed_b)
                fixed += 1
            elif kind == "RotaryEmbedding":
                m.__init__(m.dim, m.max_position_embeddings, m.base, device="cpu")
                fixed += 1
            elif kind == "NewEmbeddings" and "position_ids" in m._buffers:
                m.register_buffer("position_ids", torch.arange(model.config.max_position_embeddings), persistent=False)
                fixed += 1
    finally:
        torch.set_default_dtype(prev)
    return fixed


def load_model(name: str | None, device: torch.device, mem_eff: bool, compile_model: bool = False):
    from transformers import AutoModelForSequenceClassification

    kwargs = dict(trust_remote_code=True, local_files_only=True, torch_dtype=torch.bfloat16)
    kwargs.update(use_memory_efficient_attention=mem_eff, unpad_inputs=mem_eff)
    model = AutoModelForSequenceClassification.from_pretrained(resolve_model_dir(name), **kwargs)
    restore_buffers(model, torch.bfloat16)  # IDCP: transformers 5 (see restore_buffers)
    model = model.to(device=device, dtype=torch.bfloat16).eval()
    for p in model.parameters():
        p.requires_grad_(False)
    if compile_model:
        model = torch.compile(model, dynamic=True)
    cfg = model.config
    labels = [cfg.id2label[i] for i in range(cfg.num_labels)]
    return model, labels
