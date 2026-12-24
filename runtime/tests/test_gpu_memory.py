"""resources.gpu_memory_gb: the worker checks the free memory of the GPU Ray gave it before the operator's setup."""

from __future__ import annotations

import subprocess

import pytest

from idfp.runtime import host


def _smi(monkeypatch, out: str | None, seen: list | None = None):
    def run(cmd, **kw):
        if seen is not None:
            seen.append(cmd)
        if out is None:
            raise FileNotFoundError("nvidia-smi")
        return subprocess.CompletedProcess(cmd, 0, stdout=out, stderr="")
    monkeypatch.setattr(host.subprocess, "run", run)


def _step(**res):
    return {"operator_resources": {"num_gpus": 1}, "resources": res}


def test_enough_free_memory_passes(monkeypatch):
    seen = []
    monkeypatch.setenv("CUDA_VISIBLE_DEVICES", "1")
    _smi(monkeypatch, "1, NVIDIA GeForce RTX 4090, 20480, 24564\n", seen)
    host.check_gpu_memory(_step(gpu_memory_gb=16))
    assert "--id=1" in seen[0]  # only the GPU Ray gave this task


def test_too_little_free_memory_stops_with_a_clear_message(monkeypatch):
    monkeypatch.setenv("CUDA_VISIBLE_DEVICES", "0")
    monkeypatch.setenv("NODE_IP", "10.0.0.3")
    _smi(monkeypatch, "0, NVIDIA GeForce RTX 4090, 4096, 24564\n")
    with pytest.raises(host.GpuMemoryShort, match=r"GPU 0 .* on 10\.0\.0\.3 has 4\.0 GB free of 24\.0 GB.*needs 16 GB"):
        host.check_gpu_memory(_step(gpu_memory_gb=16))


def test_not_checked_without_the_setting_or_a_gpu(monkeypatch):
    seen = []
    _smi(monkeypatch, "0, X, 0, 24564\n", seen)
    host.check_gpu_memory(_step())  # no gpu_memory_gb
    host.check_gpu_memory({"resources": {"num_gpus": 0, "gpu_memory_gb": 8}})  # no GPU reserved
    assert seen == []


def test_no_visible_gpu_or_no_nvidia_smi(monkeypatch):
    monkeypatch.setenv("CUDA_VISIBLE_DEVICES", "")
    with pytest.raises(host.GpuMemoryShort, match="no GPU is visible"):
        host.check_gpu_memory(_step(gpu_memory_gb=8))
    monkeypatch.setenv("CUDA_VISIBLE_DEVICES", "0")
    _smi(monkeypatch, None)
    host.check_gpu_memory(_step(gpu_memory_gb=8))  # cannot be read: warned, not refused


def test_setup_is_not_run_when_memory_is_short(monkeypatch):
    calls = []

    class Op:
        def __init__(self, **kw):
            pass

        def setup(self, ctx):
            calls.append("setup")

    monkeypatch.setattr(host, "load_class", lambda op, fetch: Op)
    monkeypatch.setenv("CUDA_VISIBLE_DEVICES", "0")
    _smi(monkeypatch, "0, GPU, 1024, 24564\n")
    spec = {"run_id": "r1", "step_id": "s", "step": {**_step(gpu_memory_gb=8), "operator": {}, "signature": "x"}}
    with pytest.raises(host.GpuMemoryShort):
        host.get_operator(spec, ctx=None)
    assert calls == []


def test_failed_items_get_the_plain_message(monkeypatch):
    class Op:
        def __init__(self, **kw):
            pass

        def setup(self, ctx):
            pass

    monkeypatch.setattr(host, "load_class", lambda op, fetch: Op)
    monkeypatch.setenv("CUDA_VISIBLE_DEVICES", "0")
    _smi(monkeypatch, "0, GPU, 1024, 24564\n")
    spec = {"run_id": "r2", "step_id": "s", "storage": {}, "step": {**_step(gpu_memory_gb=8), "operator": {}, "signature": "y"}}
    monkeypatch.setattr(host, "Storage", lambda *a, **k: None)
    monkeypatch.setattr(host, "Context", lambda *a, **k: None)
    out = host.run_batch(spec, [{"key": "a"}, {"key": "b"}])
    assert [o["status"] for o in out] == ["failed", "failed"]
    assert out[0]["error"].startswith("GPU 0 (GPU)") and "Traceback" not in out[0]["error"]
